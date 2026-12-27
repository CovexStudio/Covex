//! Version-1 bound funding plan for a deploy output.
//!
//! POST /covenant/p2sh/prepare-genesis-deploy builds the plan through the
//! local engine. The output binding is in the signed hash and, when a
//! signature is supplied, in the would-be submit bytes. The returned
//! covenant id is that binding. This route does not submit, broadcast, or
//! open a node socket.

use axum::{routing::post, Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::toccata_oracle::{run_toccata_exec, ToccataExecOutcome};

const DEFAULT_DAA: u64 = 474_165_565;

#[derive(Deserialize)]
pub struct GenesisDeployRequest {
    pub outpoint_hex: String,
    #[serde(default)]
    pub outpoint_index: u32,
    pub input_amount: u64,
    pub stake_sompi: u64,
    #[serde(default)]
    pub change_sompi: u64,
    #[serde(default)]
    pub lock_time: u64,
    pub redeem_hex: String,
    pub spender_script_hex: String,
    #[serde(default)]
    pub payload_hex: Option<String>,
    #[serde(default)]
    pub block_daa_score: Option<u64>,
    #[serde(default)]
    pub pubkey_hex: Option<String>,
    #[serde(default)]
    pub signature_hex: Option<String>,
}

pub fn routes() -> Router {
    Router::new().route(
        "/covenant/p2sh/prepare-genesis-deploy",
        post(prepare_genesis_deploy_handler),
    )
}

pub fn prepare_genesis_deploy(req: &GenesisDeployRequest) -> Value {
    let refusal = |reason: &str| {
        json!({
            "success": false,
            "submit": false,
            "submitted": false,
            "broadcast": false,
            "exec_verified": false,
            "reason": reason,
        })
    };
    let outpoint = clean_hex(&req.outpoint_hex);
    if !hex::decode(&outpoint)
        .map(|b| b.len() == 32)
        .unwrap_or(false)
    {
        return refusal("The outpoint must be 32 bytes of hex.");
    }
    let redeem = clean_hex(&req.redeem_hex);
    let Ok(bytes) = hex::decode(&redeem) else {
        return refusal("The redeem must be hex.");
    };
    if let Err(reason) = crate::disassembler::validate_deployable_redeem(&bytes) {
        return refusal(&reason);
    }
    let spender = clean_hex(&req.spender_script_hex);
    if spender.is_empty() || hex::decode(&spender).is_err() {
        return refusal("The spender script must be hex.");
    }
    let payload = match req
        .payload_hex
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(hex) => {
            let cleaned = clean_hex(hex);
            if hex::decode(&cleaned).is_err() {
                return refusal("The payload must be hex.");
            }
            cleaned
        }
        None => default_payload(&redeem),
    };
    let daa = req.block_daa_score.unwrap_or(DEFAULT_DAA);
    let mut args = vec![
        outpoint,
        req.outpoint_index.to_string(),
        req.input_amount.to_string(),
        req.stake_sompi.to_string(),
        req.change_sompi.to_string(),
        req.lock_time.to_string(),
        redeem,
        spender,
        payload,
        daa.to_string(),
    ];
    if let (Some(pubkey), Some(signature)) =
        (req.pubkey_hex.as_deref(), req.signature_hex.as_deref())
    {
        let pubkey = clean_hex(pubkey);
        let signature = clean_hex(signature);
        if pubkey.is_empty() || signature.is_empty() {
            return refusal("A pubkey and a signature must both be hex.");
        }
        args.push(pubkey);
        args.push(signature);
    }
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    match run_engine("genesis-deploy", &refs) {
        Ok(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(mut body) => {
                let id = body
                    .get("covenant_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if id.len() != 64 || !id.chars().all(|ch| ch.is_ascii_hexdigit()) {
                    return refusal("The engine did not return a 32-byte covenant id.");
                }
                if body.get("submit") != Some(&json!(false)) {
                    return refusal("The funding plan must not submit.");
                }
                if let Some(wire) = body.get("wire_hex").and_then(|v| v.as_str()) {
                    if let Ok(bytes) = hex::decode(wire) {
                        let id_bytes = hex::decode(&id).unwrap_or_default();
                        if !bytes
                            .windows(32)
                            .any(|window| window == id_bytes.as_slice())
                        {
                            return refusal(
                                "The would-be submit bytes do not contain the returned id.",
                            );
                        }
                    } else {
                        return refusal("The would-be submit bytes are not hex.");
                    }
                }
                body["success"] = json!(true);
                body["covenantId"] = json!(id);
                body["exec_verified"] = json!(false);
                body["broadcast"] = json!(false);
                body["submitted"] = json!(false);
                body["submit"] = json!(false);
                body["reason"] = json!(
                    "The funding transaction is version 1. The output binding is the returned covenant id. This call does not submit."
                );
                body
            }
            Err(_) => refusal("The engine did not return a funding plan."),
        },
        Err(err) => refusal(&err),
    }
}

pub async fn prepare_genesis_deploy_handler(Json(req): Json<GenesisDeployRequest>) -> Json<Value> {
    Json(prepare_genesis_deploy(&req))
}

fn default_payload(redeem_hex: &str) -> String {
    let redeem = hex::decode(redeem_hex).unwrap_or_default();
    let hash = crate::covenant_builder::blake2b256(&redeem);
    let mut payload = Vec::with_capacity(2 + 32 + redeem.len());
    payload.extend_from_slice(&[0xaa, 0x20]);
    payload.extend_from_slice(&hash);
    payload.extend_from_slice(&redeem);
    hex_of(&payload)
}

fn run_engine(mode: &str, args: &[&str]) -> Result<String, String> {
    match run_toccata_exec(mode, args) {
        ToccataExecOutcome::Finished(output) if output.status.success() => {
            Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
        }
        ToccataExecOutcome::Finished(output) => {
            let err = String::from_utf8_lossy(&output.stderr);
            let line = err
                .lines()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("engine rejected");
            Err(line.trim().to_string())
        }
        ToccataExecOutcome::TimedOut => Err("engine timed out".to_string()),
        ToccataExecOutcome::FailedToStart(err) => Err(err),
    }
}

fn clean_hex(raw: &str) -> String {
    raw.trim().trim_start_matches("0x").to_ascii_lowercase()
}

fn hex_of(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tools() -> bool {
        let path = std::env::var("COVEX_TOCCATA_EXEC").unwrap_or_default();
        !path.is_empty() && std::path::Path::new(&path).exists()
    }

    fn spender(pubkey: &[u8; 32]) -> String {
        let mut script = Vec::with_capacity(34);
        script.push(0x20);
        script.extend_from_slice(pubkey);
        script.push(0xac);
        hex_of(&script)
    }

    #[test]
    fn op2_genesis_refuses_unavailable_programs_before_invoking_the_engine() {
        for byte in [0xa6u8, 0xdc, 0xe5] {
            let req = GenesisDeployRequest {
                outpoint_hex: "21".repeat(32),
                outpoint_index: 0,
                input_amount: 10_000_000,
                stake_sompi: 9_000_000,
                change_sompi: 900_000,
                lock_time: 0,
                redeem_hex: format!("0063{byte:02x}6851"),
                spender_script_hex: spender(&[0xdb; 32]),
                payload_hex: Some("00".into()),
                block_daa_score: None,
                pubkey_hex: None,
                signature_hex: None,
            };
            let plan = prepare_genesis_deploy(&req);
            assert_eq!(plan["success"], false, "{plan}");
            assert!(plan["reason"]
                .as_str()
                .unwrap()
                .contains(&format!("0x{byte:02x}")));
            assert!(plan.get("sighash").is_none());
        }
    }

    #[test]
    fn genesis_deploy_returns_the_bound_id_and_does_not_submit() {
        if !tools() {
            eprintln!("skipping: COVEX_TOCCATA_EXEC is not set");
            return;
        }
        let secret = [0x2a; 32];
        let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &secret).unwrap();
        let pubkey = kp.x_only_public_key().0.serialize();
        let redeem = "760481876f37876375516951676a68";
        let req = GenesisDeployRequest {
            outpoint_hex: "21".repeat(32),
            outpoint_index: 0,
            input_amount: 10_000_000,
            stake_sompi: 9_000_000,
            change_sompi: 900_000,
            lock_time: 0,
            redeem_hex: redeem.to_string(),
            spender_script_hex: spender(&pubkey),
            payload_hex: None,
            block_daa_score: Some(474_165_565),
            pubkey_hex: None,
            signature_hex: None,
        };
        let plan = prepare_genesis_deploy(&req);
        assert_eq!(plan["success"], true, "{plan}");
        assert_eq!(plan["version"], 1);
        assert_eq!(plan["submit"], false);
        assert_eq!(plan["submitted"], false);
        assert_eq!(plan["broadcast"], false);
        assert_eq!(plan["exec_verified"], false);
        let id = plan["covenant_id"].as_str().expect("id");
        assert_eq!(id.len(), 64);
        let sighash = plan["sighash"].as_str().expect("sighash");
        assert_eq!(sighash.len(), 64);
        let message =
            secp256k1::Message::from_digest_slice(&hex::decode(sighash).unwrap()).unwrap();
        let sig = kp.sign_schnorr(message);
        let mut signature = [0u8; 64];
        signature.copy_from_slice(sig.as_ref());
        let mut signed = req;
        signed.pubkey_hex = Some(hex_of(&pubkey));
        signed.signature_hex = Some(hex_of(&signature));
        let body = prepare_genesis_deploy(&signed);
        assert_eq!(body["success"], true, "{body}");
        assert_eq!(body["covenant_id"], id);
        assert_eq!(body["sighash"], sighash);
        assert_eq!(body["submit"], false);
        assert_eq!(body["submitted"], false);
        assert_eq!(body["wire_contains_id"], true);
        let wire = hex::decode(body["wire_hex"].as_str().unwrap()).unwrap();
        let id_bytes = hex::decode(id).unwrap();
        assert!(wire.windows(32).any(|window| window == id_bytes.as_slice()));
    }
}
