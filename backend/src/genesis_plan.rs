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

use crate::toccata_oracle::{private_io, ToccataExecOutcome};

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

const MAX_PAYLOAD: usize = 32_000; // every plan must fit the 64 KiB signed RPC reply
const INVALID_PLAN: &str = "The engine did not return a matching version 1 funding plan.";
const UNAVAILABLE: &str = "The local funding engine is unavailable. No transaction was submitted.";

struct Funding<'a> {
    req: &'a GenesisDeployRequest,
    outpoint: [u8; 32],
    redeem: Vec<u8>,
    spender: [u8; 34],
    payload: Vec<u8>,
    signature: Option<[u8; 64]>,
}

fn decode(raw: &str) -> Option<Vec<u8>> {
    let raw = raw.trim();
    hex::decode(
        raw.strip_prefix("0x")
            .or_else(|| raw.strip_prefix("0X"))
            .unwrap_or(raw),
    )
    .ok()
}

fn bytes<const N: usize>(raw: &str) -> Option<[u8; N]> {
    decode(raw)?.try_into().ok()
}

fn push_blob(wire: &mut Vec<u8>, data: &[u8]) {
    wire.extend_from_slice(&(data.len() as u32).to_le_bytes());
    wire.extend_from_slice(data);
}

impl<'a> Funding<'a> {
    fn new(req: &'a GenesisDeployRequest) -> Result<Self, String> {
        let outpoint = bytes(&req.outpoint_hex).ok_or("The outpoint must be 32 bytes of hex.")?;
        let redeem = decode(&req.redeem_hex).ok_or("The redeem must be hex.")?;
        crate::disassembler::validate_deployable_redeem(&redeem)?;
        let spender: [u8; 34] = bytes(&req.spender_script_hex)
            .filter(|script: &[u8; 34]| script[0] == 0x20 && script[33] == 0xac)
            .ok_or("Funding requires a 34-byte P2PK locking script.")?;
        let floor = crate::covenant_builder::DUST_THRESHOLD;
        if req.stake_sompi < floor || (req.change_sompi != 0 && req.change_sompi < floor) {
            return Err(format!("Each output must be at least {floor} sompi."));
        }
        let total = req.stake_sompi.checked_add(req.change_sompi);
        if req.input_amount > kaspa_consensus_core::constants::MAX_SOMPI
            || !total.is_some_and(|sum| sum < req.input_amount)
        {
            return Err("The input must cover the stake, change and a positive fee within the supply limit.".into());
        }
        let payload = match req
            .payload_hex
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(data) => decode(data).ok_or("The payload must be hex.")?,
            None => {
                let mut data = vec![0xaa, 0x20];
                data.extend_from_slice(&crate::covenant_builder::blake2b256(&redeem));
                data.extend_from_slice(&redeem);
                data
            }
        };
        if payload.is_empty() || payload.len() > MAX_PAYLOAD {
            return Err(format!(
                "The payload must fit the local plan limit of 1 to {MAX_PAYLOAD} bytes."
            ));
        }
        let signature = match (req.pubkey_hex.as_deref(), req.signature_hex.as_deref()) {
            (None, None) => None,
            (Some(key), Some(sig)) => {
                if bytes::<32>(key).as_ref().map(|k| k.as_slice()) != Some(&spender[1..33]) {
                    return Err("The funding public key must match the P2PK locking script.".into());
                }
                Some(bytes(sig).ok_or("The funding signature must be 64 bytes of hex.")?)
            }
            _ => {
                return Err("Provide both a funding public key and signature, or omit both.".into())
            }
        };
        Ok(Self {
            req,
            outpoint,
            redeem,
            spender,
            payload,
            signature,
        })
    }

    /// The private GD01 frame is decoded by toccata-exec/genesis.rs.
    fn frame(&self) -> Vec<u8> {
        let r = self.req;
        let mut b = b"GD01".to_vec();
        b.extend_from_slice(&self.outpoint);
        b.extend_from_slice(&r.outpoint_index.to_le_bytes());
        for v in [
            r.input_amount,
            r.stake_sompi,
            r.change_sompi,
            r.lock_time,
            r.block_daa_score.unwrap_or(DEFAULT_DAA),
        ] {
            b.extend_from_slice(&v.to_le_bytes());
        }
        b.extend_from_slice(&self.spender);
        push_blob(&mut b, &self.redeem);
        push_blob(&mut b, &self.payload);
        b.push(u8::from(self.signature.is_some()));
        if let Some(signature) = self.signature {
            b.extend_from_slice(&self.spender[1..33]);
            b.extend_from_slice(&signature);
        }
        b
    }

    // The backend's pre-Toccata types cannot decode v1. Check the entire
    // canonical workflow-serializer RPC frame for this one supported shape.
    // Finding the id somewhere in the payload is never evidence of a binding.
    fn matches_rpc(&self, encoded: &str, id: &[u8], signature: &[u8; 64]) -> bool {
        fn none(b: &mut Vec<u8>) {
            push_blob(b, &[0]);
        }
        fn output(value: u64, script: &[u8], binding: Option<&[u8]>) -> Vec<u8> {
            let mut out = vec![2]; // RpcTransactionOutput format
            out.extend_from_slice(&value.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            push_blob(&mut out, script);
            none(&mut out); // verbose data
            if let Some(id) = binding {
                let mut covenant = vec![1, 0, 0]; // format 1, authorizing input 0
                covenant.extend_from_slice(id);
                let mut some = vec![1];
                push_blob(&mut some, &covenant);
                push_blob(&mut out, &some);
            } else {
                none(&mut out);
            }
            out
        }
        let r = self.req;
        let mut point = vec![1];
        point.extend_from_slice(&self.outpoint);
        point.extend_from_slice(&r.outpoint_index.to_le_bytes());
        let mut input = vec![2];
        push_blob(&mut input, &point);
        let mut witness = vec![65];
        witness.extend_from_slice(signature);
        witness.push(1); // SIGHASH_ALL
        push_blob(&mut input, &witness);
        input.extend_from_slice(&[0; 9]); // sequence and legacy sigop count
        none(&mut input);
        input.extend_from_slice(&crate::toccata_oracle::P2PK_COMPUTE_BUDGET.to_le_bytes());
        let mut inputs = 1u32.to_le_bytes().to_vec();
        push_blob(&mut inputs, &input);
        let mut outputs = (1u32 + u32::from(r.change_sompi != 0))
            .to_le_bytes()
            .to_vec();
        let lock = crate::covenant_builder::p2sh_script_pubkey(&self.redeem);
        push_blob(
            &mut outputs,
            &output(r.stake_sompi, lock.script(), Some(id)),
        );
        if r.change_sompi != 0 {
            push_blob(&mut outputs, &output(r.change_sompi, &self.spender, None));
        }
        let mut expected = vec![1, 0, 1, 0]; // format 1, tx version 1
        push_blob(&mut expected, &inputs);
        push_blob(&mut expected, &outputs);
        expected.extend_from_slice(&r.lock_time.to_le_bytes());
        expected.extend_from_slice(&[0; 28]); // native subnetwork and gas
        push_blob(&mut expected, &self.payload);
        expected.extend_from_slice(&0u64.to_le_bytes()); // storage mass
        none(&mut expected);
        encoded == hex::encode(expected)
    }

    fn validate(&self, raw: &[u8]) -> Result<Value, &'static str> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Plan {
            covenant_id: String,
            sighash: String,
            version: u16,
            submit: bool,
            submitted: bool,
            broadcast: bool,
            outputs: usize,
            payload_len: usize,
            change_bound: bool,
            #[serde(default)]
            wire_contains_id: bool,
            #[serde(default)]
            wire_hex: String,
        }
        let p: Plan = serde_json::from_slice(raw).map_err(|_| INVALID_PLAN)?;
        let digest =
            |s: &str| s.len() == 64 && s.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'));
        if !digest(&p.covenant_id)
            || !digest(&p.sighash)
            || p.version != 1
            || p.submit
            || p.submitted
            || p.broadcast
            || p.change_bound
            || p.outputs != 1 + usize::from(self.req.change_sompi != 0)
            || p.payload_len != self.payload.len()
            || p.wire_contains_id != self.signature.is_some()
            || p.wire_hex.is_empty() != self.signature.is_none()
        {
            return Err(INVALID_PLAN);
        }
        let mut plan = json!({
            "success": true, "version": 1, "covenant_id": p.covenant_id, "covenantId": p.covenant_id, "sighash": p.sighash,
            "outputs": p.outputs, "payload_len": p.payload_len, "change_bound": false,
            "submit": false, "submitted": false, "broadcast": false, "exec_verified": false,
            "reason": "Local version 1 funding plan only. The first output binds the returned covenant id. Chain state and fee sufficiency remain unverified. Nothing was submitted.",
        });
        if let Some(signature) = &self.signature {
            let id = hex::decode(&p.covenant_id).map_err(|_| INVALID_PLAN)?;
            if !self.matches_rpc(&p.wire_hex, &id, signature) {
                return Err(INVALID_PLAN);
            }
            // The announced digest must also be the one approved by this
            // funding key. Never attach a different digest to a valid wire.
            let key = secp256k1::XOnlyPublicKey::from_slice(&self.spender[1..33])
                .map_err(|_| INVALID_PLAN)?;
            let msg = secp256k1::Message::from_digest(bytes(&p.sighash).ok_or(INVALID_PLAN)?);
            let sig =
                secp256k1::schnorr::Signature::from_slice(signature).map_err(|_| INVALID_PLAN)?;
            secp256k1::SECP256K1
                .verify_schnorr(&sig, &msg, &key)
                .map_err(|_| INVALID_PLAN)?;
            plan["wire_hex"] = json!(p.wire_hex);
            plan["wire_contains_id"] = json!(true);
        }
        crate::toccata_oracle::add_funding_budget(&mut plan);
        Ok(plan)
    }

    fn prepare(&self) -> Result<Value, &'static str> {
        let binary = std::env::var("COVEX_TOCCATA_EXEC").map_err(|_| UNAVAILABLE)?;
        let path = std::path::Path::new(binary.trim());
        match private_io::run(path, "genesis-deploy", &self.frame()) {
            ToccataExecOutcome::Finished(out) if out.status.success() && out.stderr.is_empty() => {
                self.validate(&out.stdout)
            }
            ToccataExecOutcome::Finished(out)
                if out.status.code() == Some(1)
                    && out.stdout.is_empty()
                    && out.stderr == b"invalid funding signature\n" =>
            {
                Err("The funding signature does not match this plan.")
            }
            ToccataExecOutcome::TimedOut => {
                Err("The local funding engine timed out. No transaction was submitted.")
            }
            _ => Err(UNAVAILABLE),
        }
    }
}

fn refusal(reason: &str) -> Value {
    json!({
        "success": false, "submit": false, "submitted": false,
        "broadcast": false, "exec_verified": false, "reason": reason,
    })
}

pub fn prepare_genesis_deploy(req: &GenesisDeployRequest) -> Value {
    match Funding::new(req) {
        Ok(funding) => funding.prepare().unwrap_or_else(refusal),
        Err(reason) => refusal(&reason),
    }
}

pub async fn prepare_genesis_deploy_handler(Json(req): Json<GenesisDeployRequest>) -> Json<Value> {
    Json(
        tokio::task::spawn_blocking(move || prepare_genesis_deploy(&req))
            .await
            .unwrap_or_else(|_| refusal(UNAVAILABLE)),
    )
}

#[cfg(test)]
fn hex_of(bytes: &[u8]) -> String {
    hex::encode(bytes)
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

    fn funding_fixture() -> GenesisDeployRequest {
        GenesisDeployRequest {
            outpoint_hex: "21".repeat(32),
            outpoint_index: 7,
            input_amount: 10_000_000,
            stake_sompi: 9_000_000,
            change_sompi: 900_000,
            lock_time: 0,
            redeem_hex: "760481876f37876375516951676a68".into(),
            spender_script_hex: spender(&[0xdb; 32]),
            payload_hex: Some("00".into()),
            block_daa_score: None,
            pubkey_hex: None,
            signature_hex: None,
        }
    }

    #[test]
    fn genesis_requires_one_funding_key_and_complete_signature_pair() {
        let rejected = |r: &GenesisDeployRequest| {
            assert!(Funding::new(r).is_err());
            let plan = prepare_genesis_deploy(r);
            for flag in [
                "success",
                "submit",
                "submitted",
                "broadcast",
                "exec_verified",
            ] {
                assert_eq!(plan[flag], false);
            }
            assert!(plan.get("sighash").is_none() && plan.get("wire_hex").is_none());
        };
        let mut r = funding_fixture();
        assert!(Funding::new(&r).is_ok());
        r.signature_hex = Some("00".repeat(64));
        rejected(&r);
        for key in ["db".repeat(31), "da".repeat(32), "zz".repeat(32)] {
            r.pubkey_hex = Some(key);
            rejected(&r);
        }
        r.pubkey_hex = Some("db".repeat(32));
        for sig in [
            None,
            Some("00".repeat(63)),
            Some("00".repeat(65)),
            Some("xx".repeat(64)),
        ] {
            r.signature_hex = sig;
            rejected(&r);
        }
        r = funding_fixture();
        r.spender_script_hex = "51".into();
        rejected(&r);
        r = funding_fixture();
        r.outpoint_hex = format!("0x0x{}", r.outpoint_hex);
        rejected(&r);
        r = funding_fixture();
        r.payload_hex = Some("aa".repeat(MAX_PAYLOAD + 1));
        rejected(&r);
        for (amount, stake, change) in [
            (20_000, 10_000, 10_000),
            (0, 10_000, 0),
            (20_000, 9_999, 0),
            (20_000, 10_000, 9_999),
            (u64::MAX, u64::MAX, 10_000),
        ] {
            r = funding_fixture();
            (r.input_amount, r.stake_sompi, r.change_sompi) = (amount, stake, change);
            rejected(&r);
        }
    }

    #[test]
    fn genesis_engine_reply_must_be_only_a_matching_preview() {
        let r = funding_fixture();
        let funding = Funding::new(&r).unwrap();
        let valid = json!({
            "version":1,"submit":false,"submitted":false,"broadcast":false,
            "outputs":2,"payload_len":1,"change_bound":false,
            "covenant_id":"65".repeat(32),"sighash":"3a".repeat(32)
        });
        let validate = |v: &Value| funding.validate(v.to_string().as_bytes());
        assert!(validate(&valid).is_ok());
        for (name, value) in [
            ("version", json!(0)),
            ("version", json!("1")),
            ("submit", json!(true)),
            ("submitted", json!(true)),
            ("broadcast", json!(true)),
            ("outputs", json!(1)),
            ("payload_len", json!(2)),
            ("change_bound", json!(true)),
            ("exec_verified", json!(true)),
            ("wire_hex", json!("00")),
            ("wire_contains_id", json!(true)),
            ("sighash", json!("zz".repeat(32))),
            ("covenant_id", json!("65".repeat(31))),
            ("reason", json!("unexpected diagnostic")),
        ] {
            let mut altered = valid.clone();
            altered[name] = value;
            assert!(validate(&altered).is_err(), "{name}");
        }
        let repeated = valid.to_string().replacen('{', r#"{"submit":false,"#, 1);
        assert!(funding.validate(repeated.as_bytes()).is_err());
        assert!(funding.validate(format!("{valid}x").as_bytes()).is_err());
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

        // The entire RPC envelope must describe the reviewed plan. Merely
        // retaining an id somewhere in the transaction is insufficient.
        let funding = Funding::new(&signed).unwrap();
        assert!(funding.matches_rpc(&hex::encode(&wire), &id_bytes, &signature));
        for i in 0..wire.len() {
            let mut altered = wire.clone();
            altered[i] ^= 1;
            assert!(
                !funding.matches_rpc(&hex::encode(&altered), &id_bytes, &signature),
                "byte {i}"
            );
        }
        let mut replayed = wire;
        replayed.extend_from_slice(&id_bytes);
        assert!(!funding.matches_rpc(&hex::encode(replayed), &id_bytes, &signature));

        let mut engine_reply = json!({
            "version":1,"submit":false,"submitted":false,"broadcast":false,
            "outputs":2,"payload_len":body["payload_len"],"change_bound":false,
            "covenant_id":id,"sighash":sighash,
            "wire_hex":body["wire_hex"],"wire_contains_id":true
        });
        assert!(funding
            .validate(engine_reply.to_string().as_bytes())
            .is_ok());
        engine_reply["sighash"] = json!("00".repeat(32));
        assert!(funding
            .validate(engine_reply.to_string().as_bytes())
            .is_err());

        // Reusing the synthetic witness against another coin or value fails.
        signed.outpoint_index += 1;
        let rejected = prepare_genesis_deploy(&signed);
        assert_eq!(rejected["success"], false);
        assert!(rejected.get("wire_hex").is_none());
        signed.outpoint_index -= 1;
        signed.input_amount += 1;
        assert_eq!(prepare_genesis_deploy(&signed)["success"], false);
    }
}
