//! Public covenant execution for one named entry.
//! execute_replay is not used. Nothing is broadcast.

use serde::Deserialize;
use serde_json::{json, Value};

const HOLD_TAG: &str = "04c5350aa3";
const SIM_ID: &str = "0707070707070707070707070707070707070707070707070707070707070707";
const ACCEPTED_REDEEM_SHA256: &str = "d4a4694f5898e25bf35eeb1dff4725f922abb908dfb656acf7b415f5f1fbbd2c";
const KEEP_WITNESS: &str = "08e80300000000000004249d2ebf";
const LOWER_WITNESS: &str = "08840300000000000004249d2ebf";
const KEEP_SIGHASH: &str = "a545773b86944ddf787184738a3d76509112ad56180479af9c7eaac78d88b3ca";
const LOWER_SIGHASH: &str = "06b1c8a9435bb3703a39c3bc925b13a2ef9417981c90b0fe763d5263c8d94830";
const BINDING_REASON: &str = "The public REST broadcast output has amount and scriptPublicKey only. A covenant binding on that body is ignored, so this route does not submit through it. No transaction id was created.";

#[derive(serde::Deserialize, Default)]
pub struct CovenantPostRequest {
    #[serde(default)]
    pub entry: Option<String>,
    #[serde(default)]
    pub script_hex: Option<String>,
    #[serde(default)]
    pub signature: Option<String>,
    #[serde(default)]
    pub witness_hex: Option<String>,
    #[serde(default)]
    pub sighash_hex: Option<String>,
}

fn clean_hex(value: &str) -> String {
    value.chars().filter(|c| !c.is_whitespace()).collect::<String>().to_ascii_lowercase()
}

fn post_closed(reason: &str) -> Value {
    json!({
        "success": false,
        "submitted": false,
        "broadcast": false,
        "indexed": false,
        "transactionId": null,
        "reason": reason,
    })
}

/// Decide a covenant post. This never calls the node and never writes an index row.
pub fn covenant_post(req: &CovenantPostRequest) -> Value {
    let entry = req.entry.as_deref().unwrap_or("").trim();
    if entry != "keep" && entry != "lower" {
        return post_closed("No engine accept for this entry. Not forwarded.");
    }
    if req.signature.as_deref().map(str::trim).unwrap_or("").is_empty() {
        return post_closed("A signature is required. Not forwarded.");
    }
    let script = clean_hex(req.script_hex.as_deref().unwrap_or(""));
    let bytes = match hex::decode(&script) {
        Ok(bytes) => bytes,
        Err(_) => return post_closed("The script is not hex. Not forwarded."),
    };
    let digest = hex::encode(sha256_bytes(&bytes));
    if digest != ACCEPTED_REDEEM_SHA256 {
        return post_closed("The script is not the engine-accepted amount-state redeem. Not forwarded.");
    }
    let witness = clean_hex(req.witness_hex.as_deref().unwrap_or(""));
    let sighash = clean_hex(req.sighash_hex.as_deref().unwrap_or(""));
    let (want_witness, want_sighash) = if entry == "keep" {
        (KEEP_WITNESS, KEEP_SIGHASH)
    } else {
        (LOWER_WITNESS, LOWER_SIGHASH)
    };
    if witness != want_witness || sighash != want_sighash {
        return post_closed("The transaction does not match the unsigned transaction for this entry. Not forwarded.");
    }
    json!({
        "success": false,
        "submitted": false,
        "broadcast": false,
        "indexed": false,
        "transactionId": null,
        "entry": entry,
        "reason": BINDING_REASON,
    })
}

fn sha256_bytes(bytes: &[u8]) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hasher.finalize().into()
}

#[derive(serde::Deserialize)]
pub struct CovenantExecRequest {
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub entry: Option<String>,
    #[serde(default)]
    pub constructor_args: Option<Value>,
    #[serde(default)]
    pub script_hex: Option<String>,
    #[serde(default)]
    pub proof_hex: Option<String>,
    #[serde(default)]
    pub extra_inputs: Option<bool>,
    /// Extra legs when `extra_inputs` is true. The compiled source is input 0.
    /// Each extra leg may name its own redeem, witness, amount, and covenant id.
    #[serde(default)]
    pub inputs: Option<Vec<CovenantInputIn>>,
    /// Touch or see beside the compiled amount-state lock. Not a general second input.
    #[serde(default)]
    pub amount_pair: Option<bool>,
    #[serde(default)]
    pub witness_hex: Option<String>,
    #[serde(default)]
    pub input_amount: Option<u64>,
    #[serde(default)]
    pub lock_time: Option<u64>,
    /// Joined runs only. Ask for the signature hash of every input instead of
    /// running the scripts. The witnesses may be empty on this call.
    #[serde(default)]
    pub joined_sighash: Option<bool>,
    #[serde(default)]
    pub tx_version: Option<u16>,
    #[serde(default)]
    pub pubkey_hex: Option<String>,
    #[serde(default)]
    pub signature_hex: Option<String>,
    #[serde(default)]
    pub outpoint_hex: Option<String>,
    /// Explicit websocket URL. Never read from the process environment.
    #[serde(default)]
    pub node_url: Option<String>,
    /// 32-byte covenant id hex. Absent means the local simulation id.
    #[serde(default)]
    pub covenant_id: Option<String>,
    #[serde(default)]
    pub outputs: Option<Vec<CovenantOutputIn>>,
}

#[derive(serde::Deserialize, Clone)]
pub struct CovenantOutputIn {
    /// Sompi. JSON may send a number or a decimal string.
    #[serde(deserialize_with = "sompi_from_json")]
    pub amount: u64,
    #[serde(default)]
    pub redeem_hex: Option<String>,
    /// Optional covenant id binding for this output. Absent means a plain script or key.
    #[serde(default)]
    pub covenant_id: Option<String>,
    /// Optional 32-byte x-only public key. Used when the output is a plain key, not a redeem.
    #[serde(default)]
    pub pubkey_hex: Option<String>,
}

fn sompi_from_json<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<u64, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    match value {
        serde_json::Value::Number(number) => number
            .as_u64()
            .ok_or_else(|| serde::de::Error::custom("the amount must be a whole number of sompi")),
        serde_json::Value::String(text) => {
            let text = text.trim();
            if text.is_empty() || !text.chars().all(|ch| ch.is_ascii_digit()) {
                return Err(serde::de::Error::custom("the amount must be a decimal string of sompi"));
            }
            text.parse::<u64>()
                .map_err(|_| serde::de::Error::custom("the amount must be a decimal string of sompi"))
        }
        _ => Err(serde::de::Error::custom("the amount must be a decimal string of sompi")),
    }
}

// The legacy VM wraps every output in P2SH. A key script inside that
// wrapper has different spending conditions from a plain key payment.
fn output_script(output: &CovenantOutputIn, fallback: &str, binding: Option<&str>) -> Result<String, String> {
    if output.pubkey_hex.is_some() {
        return Err("This simulator only builds script-hash outputs. Use a transaction scenario for a plain payment.".into());
    }
    if let Some(id) = &output.covenant_id {
        let id = clean_hex(id);
        if id.len() != 64 || binding != Some(id.as_str()) {
            return Err("This simulator cannot reproduce the requested output binding.".into());
        }
    }
    let script = clean_hex(output.redeem_hex.as_deref().unwrap_or(fallback));
    if script.is_empty() || hex::decode(&script).is_err() {
        return Err("An output redeem is not hex.".to_string());
    }
    Ok(script)
}

fn output_plan_rows(pairs: &[(u64, String)], outputs: &[CovenantOutputIn]) -> Vec<serde_json::Value> {
    pairs
        .iter()
        .enumerate()
        .map(|(index, (amount, script))| {
            let (covenant_id, pubkey_hex) = outputs
                .get(index)
                .map(|output| {
                    (
                        output.covenant_id.clone(),
                        output.pubkey_hex.as_deref().map(|key| clean_hex(key)),
                    )
                })
                .unwrap_or((None, None));
            json!({
                "amount": amount.to_string(),
                "redeem_hex": script,
                "covenant_id": covenant_id,
                "pubkey_hex": pubkey_hex,
            })
        })
        .collect()
}

#[derive(serde::Deserialize, Default, Clone)]
pub struct CovenantInputIn {
    #[serde(default)]
    pub amount: Option<u64>,
    #[serde(default)]
    pub redeem_hex: Option<String>,
    #[serde(default)]
    pub witness_hex: Option<String>,
    #[serde(default)]
    pub covenant_id: Option<String>,
}

pub fn compiler_busy_refusal() -> Value {
    refusal("The compiler is busy. Try again shortly. This call does not submit.")
}

pub fn refusal(reason: &str) -> Value {
    json!({
        "success": false,
        "engineAccepted": false,
        "exec_verified": false,
        "broadcast": false,
        "submitted": false,
        "indexed": false,
        "witnessHex": "",
        "reason": reason,
    })
}

fn first_tag(redeem: &[u8]) -> Result<[u8; 4], String> {
    let last = redeem.len().saturating_sub(6);
    for i in 0..=last {
        if redeem[i] == 0x76 && redeem[i + 1] == 0x04 {
            let mut tag = [0u8; 4];
            tag.copy_from_slice(&redeem[i + 2..i + 6]);
            return Ok(tag);
        }
    }
    Err("the redeem has no dispatch tag".to_string())
}

fn amount_witness(redeem: &[u8], amount: i64) -> Result<Vec<u8>, String> {
    amounts_witness(redeem, &[amount])
}

fn amounts_witness(redeem: &[u8], amounts: &[i64]) -> Result<Vec<u8>, String> {
    let tag = first_tag(redeem)?;
    let mut payload = Vec::with_capacity(amounts.len() * 8);
    for amount in amounts {
        payload.extend_from_slice(&amount.to_le_bytes());
    }
    if payload.is_empty() || payload.len() > 75 {
        return Err("the amount list does not fit one push".to_string());
    }
    let mut out = Vec::with_capacity(payload.len() + 6);
    out.push(payload.len() as u8);
    out.extend_from_slice(&payload);
    out.push(0x04);
    out.extend_from_slice(&tag);
    Ok(out)
}

fn with_state(redeem: &[u8], amount: i64) -> Vec<u8> {
    let mut out = redeem.to_vec();
    if out.len() >= 10 && out[1] == 8 {
        out[2..10].copy_from_slice(&amount.to_le_bytes());
    }
    out
}

fn hex_of(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn le64(value: u64) -> String {
    hex_of(&value.to_le_bytes())
}

fn le16(value: u16) -> String {
    hex_of(&value.to_le_bytes())
}

/// A covenant transaction may be submitted only when version 1 committed the
/// covenant id, the signature matches that sighash, and the outpoint is not
/// the local simulation id. This function does not connect to a node.
pub fn may_submit_covenant(version: u16, signature_matches: bool, simulation_outpoint: bool) -> bool {
    version == 1 && signature_matches && !simulation_outpoint
}

/// Whether the backend may spawn `covenant-submit`.
///
/// The node URL must be an argument. This function does not read the process
/// environment. A false result means the caller must not spawn the mode.
pub fn submit_call_decision(
    version: u16,
    signature_matches: bool,
    simulation_outpoint: bool,
    node_url: Option<&str>,
) -> bool {
    let url = node_url.unwrap_or("").trim();
    if !(url.starts_with("ws://") || url.starts_with("wss://")) {
        return false;
    }
    may_submit_covenant(version, signature_matches, simulation_outpoint)
}

const SIMULATION_COVENANT_ID: &str = "0707070707070707070707070707070707070707070707070707070707070707";

/// Whether `covenant-submit` may be spawned.
///
/// The local simulation id, 32 bytes of 07, is never submitted. A false
/// result means the caller must not spawn the mode. This function does not
/// spawn it and does not read the process environment.
pub fn may_spawn_covenant_submit(
    covenant_id: &str,
    version: u16,
    signature_matches: bool,
    simulation_outpoint: bool,
    node_url: Option<&str>,
) -> bool {
    let id = covenant_id.trim();
    if id.is_empty() || id.eq_ignore_ascii_case(SIMULATION_COVENANT_ID) {
        return false;
    }
    submit_call_decision(version, signature_matches, simulation_outpoint, node_url)
}

pub fn resolve_covenant_id(raw: Option<&str>) -> Result<String, String> {
    let trimmed = raw.unwrap_or("").trim();
    if trimmed.is_empty() {
        return Ok(SIMULATION_COVENANT_ID.to_string());
    }
    let id = trimmed.to_ascii_lowercase();
    if id.len() != 64 || !id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("the covenant id must be 32 bytes".to_string());
    }
    Ok(id)
}

/// An index row is allowed only for a real transaction id.
/// The local simulation id is never an index record. This function does not
/// write a database row.
pub fn index_row_for_submit(tx_id: &str, covenant_id: &str) -> Result<(), String> {
    let tx_id = tx_id.trim();
    let covenant_id = covenant_id.trim().to_ascii_lowercase();
    if covenant_id == SIMULATION_COVENANT_ID {
        return Err("the simulation id is not an index record".to_string());
    }
    if tx_id.len() != 64 || !tx_id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("the transaction id is not 32 bytes".to_string());
    }
    if tx_id.eq_ignore_ascii_case(&covenant_id) {
        return Err("the transaction id is not a covenant id".to_string());
    }
    Ok(())
}

fn signature_matches(sighash_hex: &str, pubkey_hex: &str, signature_hex: &str) -> bool {
    let Ok(message) = hex::decode(sighash_hex.trim()) else { return false };
    let Ok(pubkey) = hex::decode(pubkey_hex.trim()) else { return false };
    let Ok(signature) = hex::decode(signature_hex.trim()) else { return false };
    if message.len() != 32 || pubkey.len() != 32 || signature.len() != 64 {
        return false;
    }
    let Ok(key) = secp256k1::XOnlyPublicKey::from_slice(&pubkey) else { return false };
    let Ok(sig) = secp256k1::schnorr::Signature::from_slice(&signature) else { return false };
    let Ok(msg) = secp256k1::Message::from_digest_slice(&message) else { return false };
    sig.verify(&msg, &key).is_ok()
}

fn supplied_witness(req: &CovenantExecRequest, entry: &str, source: &str) -> Value {
    let witness = clean_hex(req.witness_hex.as_deref().unwrap_or(""));
    let outputs = req.outputs.as_deref().unwrap_or(&[]);
    if witness.is_empty() && outputs.is_empty() {
        return refusal("No tested witness for this entry. Covex does not invent one.");
    }
    if !witness.is_empty() && hex::decode(&witness).is_err() {
        return refusal("The witness is not hex. Covex does not invent one.");
    }
    if witness.len() > 200_000 || outputs.len() > 8 {
        return refusal("The witness or the output list is too large.");
    }
    let ctor = req.constructor_args.clone().unwrap_or_else(|| json!([]));
    let compiled = match crate::compiler::compile_silverscript(source, Some(&ctor)) {
        Ok(out) => out,
        Err(err) => return refusal(&err.to_string()),
    };
    let redeem = compiled.script_hex.trim().to_string();
    if hex::decode(&redeem).is_err() {
        return refusal("the compiler did not return hex");
    }
    let input_amount = req.input_amount.unwrap_or(1_000);
    let lock_time = req.lock_time.unwrap_or(0);
    let version = req.tx_version.unwrap_or(1);
    if version > 1 {
        return refusal("Transaction version must be 0 or 1. Version 1 commits the covenant id.");
    }
    let covenant_id = match resolve_covenant_id(req.covenant_id.as_deref()) {
        Ok(id) => id,
        Err(reason) => return refusal(&reason),
    };
    let mut pairs: Vec<(u64, String)> = Vec::new();
    if outputs.is_empty() {
        pairs.push((input_amount, redeem.clone()));
    } else {
        for output in outputs {
            match output_script(output, &redeem, Some(&covenant_id)) {
                Ok(script) => pairs.push((output.amount, script)),
                Err(err) => return refusal(&err),
            }
        }
    }
    let mut args = vec![redeem.clone(), covenant_id.clone(), le64(input_amount), le64(lock_time), le16(version)];
    if witness.is_empty() {
        for (amount, script) in &pairs {
            args.push(le64(*amount));
            args.push(script.clone());
        }
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        return match run_engine_mode("covenant-sighash", &refs) {
            Ok(hash) => {
                let sighash = hash.trim();
                let signed = match (
                    req.pubkey_hex.as_deref(),
                    req.signature_hex.as_deref(),
                ) {
                    (Some(pubkey), Some(signature)) if !pubkey.trim().is_empty() && !signature.trim().is_empty() => {
                        signature_matches(sighash, pubkey, signature)
                    }
                    _ => false,
                };
                let outpoint = clean_hex(req.outpoint_hex.as_deref().unwrap_or(""));
                let simulation_outpoint = outpoint.is_empty() || outpoint == "04".repeat(32);
                let node_url = req.node_url.as_deref().map(str::trim).filter(|url| !url.is_empty());
                match outpoint_sighash_mode(simulation_outpoint, node_url) {
                    "plan-then-submit" => {
                        return plan_then_maybe_submit(
                            entry,
                            &redeem,
                            version,
                            input_amount,
                            lock_time,
                            node_url.unwrap_or(""),
                            req.pubkey_hex.as_deref().unwrap_or(""),
                            req.signature_hex.as_deref().unwrap_or(""),
                            &outpoint,
                            &pairs,
                            &covenant_id,
                            sighash,
                            "",
                        );
                    }
                    // covenant-plan does not open a socket. This arm does not
                    // call covenant-submit.
                    "plan" => {
                        return plan_outpoint_sighash(
                            entry,
                            &redeem,
                            version,
                            input_amount,
                            lock_time,
                            req.pubkey_hex.as_deref().unwrap_or(""),
                            req.signature_hex.as_deref().unwrap_or(""),
                            &outpoint,
                            &pairs,
                            &covenant_id,
                        );
                    }
                    _ => {}
                }
                let may_submit = submit_call_decision(version, signed, simulation_outpoint, node_url);
                json!({
                    "success": true,
                    "entry": entry,
                    "engineAccepted": false,
                    "exec_verified": false,
                    "broadcast": false,
                    "submitted": false,
                    "indexed": false,
                    "covenantBound": version == 1,
                    "authorizingInput": 0,
                    "simulationOutpoint": simulation_outpoint,
                    "signatureMatches": signed,
                    "maySubmit": may_submit,
                    "covenantId": covenant_id,
                    "simulationCovenantId": covenant_id.eq_ignore_ascii_case(SIMULATION_COVENANT_ID),
                    "redeemHex": redeem,
                    "redeemBytes": redeem.len() / 2,
                    "witnessHex": "",
                    "sighashHex": sighash,
                    "lockTime": lock_time,
                    "txVersion": version,
                    "reason": if simulation_outpoint && covenant_id.eq_ignore_ascii_case(SIMULATION_COVENANT_ID) {
                        "The output carries the covenant id on authorizing input 0. The outpoint is the local simulation id, 32 bytes of 04. This route does not submit. Version 1 commits the covenant id. The covenant id is the local simulation id and is not an index record."
                    } else if simulation_outpoint {
                        "The output carries the covenant id on authorizing input 0. The outpoint is the local simulation id, 32 bytes of 04. This route does not submit. This covenant id is not the local simulation id. No node url was sent."
                    } else {
                        "An explicit node url is required. This route does not submit. The simulation id is not an index record."
                    },
                })
            }
            Err(err) => {
                let mut body = refusal(&err);
                body["entry"] = json!(entry);
                body["redeemBytes"] = json!(redeem.len() / 2);
                body
            }
        };
    }
    let mut spend = vec![redeem.clone(), witness.clone(), covenant_id.clone(), le64(input_amount), le64(lock_time), le16(version)];
    for (amount, script) in &pairs {
        spend.push(le64(*amount));
        spend.push(script.clone());
    }
    let refs: Vec<&str> = spend.iter().map(String::as_str).collect();
    match run_engine_mode("covenant-spend", &refs) {
        Ok(_) => {
            let outpoint = clean_hex(req.outpoint_hex.as_deref().unwrap_or(""));
            let simulation_outpoint = outpoint.is_empty() || outpoint == "04".repeat(32);
            let node_url = req.node_url.as_deref().map(str::trim).filter(|url| !url.is_empty());
            if outpoint_sighash_mode(simulation_outpoint, node_url) == "plan-then-submit" {
                return plan_then_maybe_submit(
                    entry,
                    &redeem,
                    version,
                    input_amount,
                    lock_time,
                    node_url.unwrap_or(""),
                    req.pubkey_hex.as_deref().unwrap_or(""),
                    req.signature_hex.as_deref().unwrap_or(""),
                    &outpoint,
                    &pairs,
                    &covenant_id,
                    "",
                    &witness,
                );
            }
            let simulation = covenant_id.eq_ignore_ascii_case(SIM_ID);
            json!({
            "success": true,
            "entry": entry,
            "engineAccepted": true,
            "exec_verified": false,
            "broadcast": false,
            "submitted": false,
            "indexed": false,
            "covenantId": covenant_id,
            "simulationCovenantId": simulation,
            "redeemHex": redeem,
            "redeemBytes": redeem.len() / 2,
            "witnessHex": witness,
            "lockTime": lock_time,
            "reason": if simulation {
                "The local engine accepted the supplied witness. This call does not broadcast it. The covenant id is the local simulation id and is not an index record."
            } else {
                "The local engine accepted this witness for this covenant id. This call does not submit. This id is not the local simulation id."
            },
            })
        }
        Err(err) => {
            let mut body = refusal(&err);
            body["entry"] = json!(entry);
            body["redeemHex"] = json!(redeem);
            body["redeemBytes"] = json!(redeem.len() / 2);
            body["witnessHex"] = json!("");
            body["covenantId"] = json!(covenant_id);
            body["simulationCovenantId"] = json!(covenant_id.eq_ignore_ascii_case(SIM_ID));
            body
        }
    }
}

fn plan_then_maybe_submit(
    entry: &str,
    redeem: &str,
    version: u16,
    input_amount: u64,
    lock_time: u64,
    node_url: &str,
    pubkey_hex: &str,
    signature_hex: &str,
    outpoint_hex: &str,
    pairs: &[(u64, String)],
    covenant_id: &str,
    fallback_sighash: &str,
    witness_hex: &str,
) -> Value {
    let (plan_pubkey, plan_signature) = plan_material(pubkey_hex, signature_hex);
    let mut args = submit_args(redeem, node_url, version, input_amount, lock_time, &plan_pubkey, &plan_signature, outpoint_hex, covenant_id, pairs, witness_hex);
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let plan = match run_engine_mode("covenant-plan", &refs) {
        Ok(text) => text,
        Err(err) => {
            let mut body = refusal(&err);
            body["entry"] = json!(entry);
            body["submitted"] = json!(false);
            body["indexed"] = json!(false);
            body["maySubmit"] = json!(false);
            body["indexAllowed"] = json!(false);
            return body;
        }
    };
    let signature_matches = plan.lines().any(|line| line.trim() == "signature_matches=true");
    let may_submit = plan.lines().any(|line| line.trim() == "may_submit=true");
    let covenant_id = plan_field(&plan, "covenant_id").unwrap_or_else(|| covenant_id.to_string());
    let covenant_id = covenant_id.as_str();
    let spawn = may_submit && may_spawn_covenant_submit(covenant_id, version, signature_matches, false, Some(node_url));
    if !spawn {
        let simulation_id = covenant_id.eq_ignore_ascii_case(SIMULATION_COVENANT_ID);
        return json!({
            "success": true,
            "entry": entry,
            "engineAccepted": false,
            "exec_verified": false,
            "broadcast": false,
            "submitted": false,
            "indexed": false,
            "signatureMatches": signature_matches,
            "maySubmit": false,
            "simulationOutpoint": false,
            "covenantId": covenant_id,
            "indexAllowed": false,
            "sighashHex": plan_field(&plan, "sighash").unwrap_or_else(|| fallback_sighash.to_string()),
            "reason": if simulation_id {
                "The covenant id is the local simulation id. This route does not submit it."
            } else {
                "The signature, version, or outpoint does not allow a submit. This route does not submit. The simulation id is not an index record."
            },
        });
    }
    args = submit_args(redeem, node_url, version, input_amount, lock_time, pubkey_hex, signature_hex, outpoint_hex, covenant_id, pairs, witness_hex);
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    match run_engine_mode("covenant-submit", &refs) {
        Ok(tx_id) => finish_submit(entry, tx_id.trim(), covenant_id, redeem, input_amount),
        Err(err) => {
            let mut body = refusal(&err);
            body["entry"] = json!(entry);
            body["submitted"] = json!(false);
            body["indexed"] = json!(false);
            body
        }
    }
}

/// Which sighash path a caller gets. `plan` never opens a socket.
/// `plan-then-submit` is the existing path and runs only when a node url
/// was supplied. This function does not spawn either mode.
pub fn outpoint_sighash_mode(simulation_outpoint: bool, node_url: Option<&str>) -> &'static str {
    if simulation_outpoint {
        return "simulation";
    }
    if node_url.unwrap_or("").trim().is_empty() {
        "plan"
    } else {
        "plan-then-submit"
    }
}

fn plan_material(pubkey_hex: &str, signature_hex: &str) -> (String, String) {
    let pubkey = clean_hex(pubkey_hex);
    let signature = clean_hex(signature_hex);
    let pubkey = if pubkey.len() == 64 && pubkey.chars().all(|c| c.is_ascii_hexdigit()) {
        pubkey
    } else {
        "00".repeat(32)
    };
    let signature = if signature.len() == 128 && signature.chars().all(|c| c.is_ascii_hexdigit()) {
        signature
    } else {
        "00".repeat(64)
    };
    (pubkey, signature)
}

/// Sighash for an outpoint other than the simulation id.
/// The url argument passed to the engine is empty. `covenant-plan` ignores
/// it and does not construct a client. This function does not call
/// `covenant-submit`.
fn plan_outpoint_sighash(
    entry: &str,
    redeem: &str,
    version: u16,
    input_amount: u64,
    lock_time: u64,
    pubkey_hex: &str,
    signature_hex: &str,
    outpoint_hex: &str,
    pairs: &[(u64, String)],
    covenant_id: &str,
) -> Value {
    let (pubkey, signature) = plan_material(pubkey_hex, signature_hex);
    let args = submit_args(
        redeem,
        "",
        version,
        input_amount,
        lock_time,
        &pubkey,
        &signature,
        outpoint_hex,
        covenant_id,
        pairs,
        "",
    );
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let plan = match run_engine_mode("covenant-plan", &refs) {
        Ok(text) => text,
        Err(err) => {
            let mut body = refusal(&err);
            body["entry"] = json!(entry);
            body["submitted"] = json!(false);
            body["indexed"] = json!(false);
            body["maySubmit"] = json!(false);
            body["indexAllowed"] = json!(false);
            return body;
        }
    };
    let signature_matches = plan.lines().any(|line| line.trim() == "signature_matches=true");
    let simulation_outpoint = plan.lines().any(|line| line.trim() == "simulation_outpoint=true");
    let sighash = plan_field(&plan, "sighash").unwrap_or_default();
    let covenant_id = plan_field(&plan, "covenant_id").unwrap_or_else(|| covenant_id.to_string());
    let may_submit = submit_call_decision(version, signature_matches, simulation_outpoint, None);
    json!({
        "success": true,
        "entry": entry,
        "engineAccepted": false,
        "exec_verified": false,
        "broadcast": false,
        "submitted": false,
        "indexed": false,
        "indexAllowed": false,
        "covenantBound": version == 1,
        "authorizingInput": 0,
        "simulationOutpoint": simulation_outpoint,
        "signatureMatches": signature_matches,
        "maySubmit": may_submit,
        "covenantId": covenant_id,
        "simulationCovenantId": covenant_id.eq_ignore_ascii_case(SIMULATION_COVENANT_ID),
        "redeemHex": redeem,
        "redeemBytes": redeem.len() / 2,
        "witnessHex": "",
        "sighashHex": sighash,
        "lockTime": lock_time,
        "txVersion": version,
        "reason": if covenant_id.eq_ignore_ascii_case(SIMULATION_COVENANT_ID) {
            "The sighash is for this outpoint. The covenant id is the local simulation id. This route does not submit. No node url was sent."
        } else {
            "The sighash is for this outpoint and this covenant id. This route does not submit. No node url was sent."
        },
    })
}

fn plan_field(plan: &str, key: &str) -> Option<String> {
    let prefix = format!("{key}=");
    plan.lines().find_map(|line| line.trim().strip_prefix(&prefix).map(|value| value.to_string()))
}

fn finish_submit(entry: &str, tx_id: &str, covenant_id: &str, redeem: &str, input_amount: u64) -> Value {
    let index_allowed = index_row_for_submit(tx_id, covenant_id).is_ok();
    json!({
        "success": true,
        "entry": entry,
        "engineAccepted": false,
        "exec_verified": false,
        "broadcast": false,
        "submitted": !tx_id.is_empty(),
        "indexed": false,
        "indexAllowed": index_allowed,
        "transactionId": tx_id,
        "covenantId": covenant_id,
        "redeemHex": redeem,
        "inputAmount": input_amount,
        "reason": if index_allowed {
            "The node accepted the transaction. The index row is allowed and has not been written yet."
        } else {
            "The node accepted the transaction. The simulation id is not an index record, so no index row was written."
        },
    })
}

fn submit_args(
    redeem: &str,
    node_url: &str,
    version: u16,
    input_amount: u64,
    lock_time: u64,
    pubkey_hex: &str,
    signature_hex: &str,
    outpoint_hex: &str,
    covenant_id: &str,
    pairs: &[(u64, String)],
    witness_hex: &str,
) -> Vec<String> {
    let mut args = vec![
        redeem.to_string(),
        node_url.to_string(),
        le16(version),
        clean_hex(pubkey_hex),
        clean_hex(signature_hex),
        clean_hex(outpoint_hex),
        le64(input_amount),
        le64(lock_time),
        covenant_id.to_string(),
    ];
    let witness_hex = clean_hex(witness_hex);
    if !witness_hex.is_empty() {
        args.push(format!("wit:{witness_hex}"));
    }
    for (amount, script) in pairs {
        args.push(le64(*amount));
        args.push(script.clone());
    }
    args
}

fn run_engine_mode(mode: &str, args: &[&str]) -> Result<String, String> {
    let outcome = crate::toccata_oracle::run_toccata_exec(mode, args);
    match outcome {
        crate::toccata_oracle::ToccataExecOutcome::Finished(output) if output.status.success() => {
            Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
        }
        crate::toccata_oracle::ToccataExecOutcome::Finished(output) => {
            let err = String::from_utf8_lossy(&output.stderr);
            let line = err.lines().find(|l| !l.trim().is_empty()).unwrap_or("engine rejected");
            Err(line.trim().to_string())
        }
        crate::toccata_oracle::ToccataExecOutcome::TimedOut => Err("engine timed out".to_string()),
        crate::toccata_oracle::ToccataExecOutcome::FailedToStart(err) => Err(err),
    }
}

fn run_joined_mode(mode: &str, args: &[&str]) -> Result<String, String> {
    let outcome = crate::toccata_oracle::run_joined_exec(mode, args);
    match outcome {
        crate::toccata_oracle::ToccataExecOutcome::Finished(output) if output.status.success() => {
            Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
        }
        crate::toccata_oracle::ToccataExecOutcome::Finished(output) => {
            let err = String::from_utf8_lossy(&output.stderr);
            let line = err.lines().find(|l| !l.trim().is_empty()).unwrap_or("engine rejected");
            Err(line.trim().to_string())
        }
        crate::toccata_oracle::ToccataExecOutcome::TimedOut => Err("engine timed out".to_string()),
        crate::toccata_oracle::ToccataExecOutcome::FailedToStart(err) => Err(err),
    }
}

fn run_engine(input: &[u8], witness: &[u8], output: &[u8], covenant_id: &str) -> Result<(), String> {
    let outcome = crate::toccata_oracle::run_toccata_exec(
        "covenant",
        &[&hex_of(input), &hex_of(witness), &hex_of(output), covenant_id],
    );
    match outcome {
        crate::toccata_oracle::ToccataExecOutcome::Finished(output) if output.status.success() => Ok(()),
        crate::toccata_oracle::ToccataExecOutcome::Finished(output) => {
            let err = String::from_utf8_lossy(&output.stderr);
            let line = err.lines().find(|l| !l.trim().is_empty()).unwrap_or("engine rejected");
            Err(line.trim().to_string())
        }
        crate::toccata_oracle::ToccataExecOutcome::TimedOut => Err("engine timed out".to_string()),
        crate::toccata_oracle::ToccataExecOutcome::FailedToStart(err) => Err(err),
    }
}

pub fn covenant_exec(req: &CovenantExecRequest) -> Value {
    if req.proof_hex.as_deref().map(str::trim).is_some_and(|p| !p.is_empty()) {
        return refusal(crate::zk_proof_gate::refusal_for_submitted_proof(
            req.proof_hex.as_deref().unwrap_or(""),
        ));
    }
    let source = req.source.clone().unwrap_or_default();
    if source.trim().is_empty() {
        if req.script_hex.as_deref().map(str::trim).is_some_and(|s| !s.is_empty()) {
            return refusal("hand-edited bytes are not accepted. Send the source.");
        }
        return refusal("missing source");
    }
    if let Some(reason) = crate::zk_proof_gate::refusal_for_source(&source) {
        return refusal(reason);
    }
    let entry = req.entry.clone().unwrap_or_default();
    let entry = entry.trim();
    if entry == "hold" {
        return json!({
            "success": true,
            "entry": "hold",
            "engineAccepted": false,
            "exec_verified": false,
            "broadcast": false,
            "submitted": false,
            "indexed": false,
            "witnessHex": HOLD_TAG,
            "reason": "This is the hold dispatch tag. It is not an engine accept.",
        });
    }
    if req.amount_pair == Some(true) {
        if req.extra_inputs == Some(true) {
            return refusal("Extra covenant inputs are refused. This pair is only the touch entry or the see entry beside the amount-state lock. This route does not submit.");
        }
        return amount_pair_spend(req, entry, &source);
    }
    if req.extra_inputs == Some(true) {
        return multi_input_spend(req, entry, &source);
    }
    if entry == "fanout" {
        return fanout_spend(req, &source);
    }
    if entry != "keep" && entry != "lower" {
        return supplied_witness(req, entry, &source);
    }
    let ctor = req.constructor_args.clone().unwrap_or_else(|| {
        serde_json::json!([
            {"kind":"int","value":4,"data":4},
            {"kind":"int","value":4,"data":4},
            {"kind":"int","value":1000,"data":1000}
        ])
    });
    let compiled = match crate::compiler::compile_silverscript(&source, Some(&ctor)) {
        Ok(out) => out,
        Err(err) => return refusal(&err.to_string()),
    };
    let redeem = match hex::decode(compiled.script_hex.trim()) {
        Ok(bytes) => bytes,
        Err(_) => return refusal("the compiler did not return hex"),
    };
    let covenant_id = match resolve_covenant_id(req.covenant_id.as_deref()) {
        Ok(id) => id,
        Err(err) => return refusal(&err),
    };
    let amount: i64 = if entry == "keep" { 1000 } else { 900 };
    let witness = match amount_witness(&redeem, amount) {
        Ok(bytes) => bytes,
        Err(err) => return refusal(&err),
    };
    let output = with_state(&redeem, amount);
    match run_engine(&redeem, &witness, &output, &covenant_id) {
        Ok(()) => {
            let simulation = covenant_id.eq_ignore_ascii_case(SIM_ID);
            json!({
            "success": true,
            "entry": entry,
            "engineAccepted": true,
            "exec_verified": false,
            "broadcast": false,
            "submitted": false,
            "indexed": false,
            "covenantId": covenant_id,
            "simulationCovenantId": simulation,
            "redeemHex": compiled.script_hex.trim(),
            "redeemBytes": redeem.len(),
            "witnessHex": hex_of(&witness),
            "reason": if simulation {
                "The local covenant engine accepted this entry. This call does not broadcast it. The covenant id is the local simulation id and is not an index record."
            } else {
                "The local engine accepted this amount program for this covenant id. This call does not submit. This id is not the local simulation id."
            },
            })
        }
        Err(err) => {
            let mut body = refusal(&err);
            body["entry"] = json!(entry);
            body["redeemHex"] = json!(compiled.script_hex.trim());
            body["redeemBytes"] = json!(redeem.len());
            body
        }
    }
}

fn catalog_source(marker: &str) -> String {
    let raw = include_str!("../../frontend/src/lib/covenantCatalog.js");
    let start = raw.find(marker).expect("catalog marker") + marker.len();
    let rest = &raw[start..];
    let end = rest.find("`;").expect("catalog end");
    rest[..end].to_string()
}

/// Two to eight covenant inputs on the public exec route. The script, not
/// this door, refuses a lone input or an unequal second input. This does
/// not submit and never sets exec_verified.
fn multi_input_spend(req: &CovenantExecRequest, entry: &str, source: &str) -> Value {
    let ctor = req.constructor_args.clone().unwrap_or_else(|| json!([]));
    let compiled = match crate::compiler::compile_silverscript(source, Some(&ctor)) {
        Ok(out) => out,
        Err(err) => return refusal(&err.to_string()),
    };
    let redeem = compiled.script_hex.trim().to_string();
    if hex::decode(&redeem).is_err() {
        return refusal("the compiler did not return hex");
    }
    let default_id = match resolve_covenant_id(req.covenant_id.as_deref()) {
        Ok(id) => id,
        Err(err) => return refusal(&err),
    };
    let default_witness = clean_hex(req.witness_hex.as_deref().unwrap_or(""));
    if !default_witness.is_empty() && hex::decode(&default_witness).is_err() {
        return refusal("The witness is not hex. Covex does not invent one.");
    }
    let default_amount = req.input_amount.unwrap_or(1_000);
    let want_sighash = req.joined_sighash == Some(true);
    let lock_time = req.lock_time.unwrap_or(0);
    let extras = req.inputs.as_deref().unwrap_or(&[]);
    if extras.len() + 1 > 8 {
        return refusal("This route accepts 2 to 8 covenant inputs.");
    }

    struct Leg {
        redeem: String,
        witness: String,
        amount: u64,
        covenant_id: String,
    }
    let mut legs: Vec<Leg> = Vec::new();
    legs.push(Leg {
        redeem: redeem.clone(),
        witness: default_witness,
        amount: default_amount,
        covenant_id: default_id.clone(),
    });
    for inp in extras {
        let r = clean_hex(inp.redeem_hex.as_deref().unwrap_or(&redeem));
        if hex::decode(&r).is_err() {
            return refusal("An input redeem is not hex.");
        }
        let w = clean_hex(inp.witness_hex.as_deref().unwrap_or(""));
        if w.is_empty() && !want_sighash {
            return refusal("No tested witness for this entry. Covex does not invent one.");
        }
        if hex::decode(&w).is_err() {
            return refusal("The witness is not hex. Covex does not invent one.");
        }
        let id = match resolve_covenant_id(inp.covenant_id.as_deref().or(req.covenant_id.as_deref())) {
            Ok(id) => id,
            Err(err) => return refusal(&err),
        };
        legs.push(Leg {
            redeem: r,
            witness: w,
            amount: inp.amount.unwrap_or(default_amount),
            covenant_id: id,
        });
    }
    if legs[0].witness.is_empty() && !want_sighash {
        return refusal("No tested witness for this entry. Covex does not invent one.");
    }

    let outputs = req.outputs.as_deref().unwrap_or(&[]);
    if outputs.len() > 8 {
        return refusal("The witness or the output list is too large.");
    }
    let Some(sum) = legs.iter().try_fold(0u64, |sum, leg| sum.checked_add(leg.amount)) else {
        return refusal("The input total exceeds the supported sompi range.");
    };
    let mut pairs: Vec<(u64, String)> = Vec::new();
    if outputs.is_empty() {
        pairs.push((sum, redeem.clone()));
    } else {
        for output in outputs {
            match output_script(output, &redeem, (legs.len() == 1).then_some(default_id.as_str())) {
                Ok(script) => pairs.push((output.amount, script)),
                Err(err) => return refusal(&err),
            }
        }
    }

    // The joined engine builds the transaction as the node would, with the lock
    // time on it. Without it a lock time or a signature could not be honoured, so
    // a joined run that needs either goes there. A plain run keeps the old path.
    let joined_args = |legs: &[Leg]| -> Vec<String> {
        let mut args = vec![hex_of(&[legs.len() as u8]), le64(lock_time)];
        for leg in legs {
            args.push(leg.redeem.clone());
            args.push(leg.witness.clone());
            args.push(le64(leg.amount));
            args.push(leg.covenant_id.clone());
        }
        for (amount, script) in &pairs {
            args.push(le64(*amount));
            args.push(script.clone());
        }
        args
    };
    if want_sighash {
        if legs.len() < 2 {
            return refusal("The joined sighash needs at least one extra input.");
        }
        let args = joined_args(&legs);
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        return match run_joined_mode("joined-sighash", &refs) {
            Ok(text) => {
                let hashes: Vec<String> = text.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect();
                if hashes.len() != legs.len() || hashes.iter().any(|h| h.len() != 64 || hex::decode(h).is_err()) {
                    return refusal("The engine did not return one sighash per input.");
                }
                json!({
                    "success": true,
                    "entry": entry,
                    "engineAccepted": false,
                    "joinedSighash": true,
                    "inputSighashes": hashes,
                    "sighashHex": hashes[0],
                    "exec_verified": false,
                    "broadcast": false,
                    "submitted": false,
                    "indexed": false,
                    "extra_inputs": true,
                    "inputCount": legs.len(),
                    "outputCount": pairs.len(),
                    "lockTime": lock_time,
                    "txVersion": 0,
                    "outputs": output_plan_rows(&pairs, outputs),
                    "covenantId": default_id,
                    "simulationCovenantId": default_id.eq_ignore_ascii_case(SIM_ID),
                    "redeemHex": redeem,
                    "reason": "One sighash for each input, in input order. Each signature covers the whole transaction: every input, every output and the lock time. Nothing was signed or sent.",
                })
            }
            Err(err) => {
                let mut body = refusal(&err);
                body["entry"] = json!(entry);
                body["extra_inputs"] = json!(true);
                body["joinedSighash"] = json!(true);
                body["exec_verified"] = json!(false);
                body["submitted"] = json!(false);
                body["broadcast"] = json!(false);
                body
            }
        };
    }

    let run = if legs.len() == 1 {
        let mut args = vec![
            redeem.clone(),
            legs[0].witness.clone(),
            default_id.clone(),
            le64(legs[0].amount),
            le64(req.lock_time.unwrap_or(0)),
            le16(req.tx_version.unwrap_or(1)),
        ];
        for (amount, script) in &pairs {
            args.push(le64(*amount));
            args.push(script.clone());
        }
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        run_engine_mode("covenant-spend", &refs)
    } else if lock_time > 0 || crate::toccata_oracle::joined_binary().is_some() {
        // One engine builds the sighash and checks the signature, so the two
        // always agree. With no joined engine installed a lock time is refused
        // here rather than ignored.
        let args = joined_args(&legs);
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        run_joined_mode("joined-spend", &refs)
    } else {
        let mut args = vec![hex_of(&[legs.len() as u8])];
        for leg in &legs {
            args.push(leg.redeem.clone());
            args.push(leg.witness.clone());
            args.push(le64(leg.amount));
            args.push(leg.covenant_id.clone());
        }
        for (amount, script) in &pairs {
            args.push(le64(*amount));
            args.push(script.clone());
        }
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        run_engine_mode("joined-inputs", &refs)
    };

    match run {
        Ok(_) => json!({
            "success": true,
            "entry": entry,
            "engineAccepted": true,
            "exec_verified": false,
            "broadcast": false,
            "submitted": false,
            "indexed": false,
            "extra_inputs": true,
            "inputCount": legs.len(),
            "outputCount": pairs.len(),
            "lockTime": lock_time,
            "lockTimeHonored": true,
            "outputs": output_plan_rows(&pairs, outputs),
            "covenantId": default_id,
            "simulationCovenantId": default_id.eq_ignore_ascii_case(SIM_ID),
            "redeemHex": redeem,
            "redeemBytes": hex::decode(&redeem).map(|b| b.len()).unwrap_or(0),
            "witnessHex": legs[0].witness,
            "reason": "The local covenant engine accepted this multi-input plan. This call does not broadcast it. This call does not submit.",
        }),
        Err(err) => {
            let mut body = refusal(&err);
            body["entry"] = json!(entry);
            body["extra_inputs"] = json!(true);
            body["inputCount"] = json!(legs.len());
            body["outputCount"] = json!(pairs.len());
            body["redeemHex"] = json!(redeem);
            body["covenantId"] = json!(default_id);
            body["simulationCovenantId"] = json!(default_id.eq_ignore_ascii_case(SIM_ID));
            body["exec_verified"] = json!(false);
            body["submitted"] = json!(false);
            body["broadcast"] = json!(false);
            body
        }
    }
}

/// Touch or see as input 1. Input 0 is the compiled amount-state lock.
/// amount_pair is not a general second input. This does not submit.
fn amount_pair_spend(req: &CovenantExecRequest, entry: &str, source: &str) -> Value {
    if entry != "touch" && entry != "see" {
        return refusal("This pair is only the touch entry or the see entry. This route does not submit.");
    }
    let witness_hex = clean_hex(req.witness_hex.as_deref().unwrap_or(""));
    if witness_hex.is_empty() {
        return refusal("No tested witness for this entry. Covex does not invent one.");
    }
    if hex::decode(&witness_hex).is_err() {
        return refusal("The witness is not hex. Covex does not invent one.");
    }
    let ctor = req.constructor_args.clone().unwrap_or_else(|| json!([]));
    let compiled = match crate::compiler::compile_silverscript(source, Some(&ctor)) {
        Ok(out) => out,
        Err(err) => return refusal(&err.to_string()),
    };
    let program_hex = compiled.script_hex.trim().to_string();
    let program = match hex::decode(&program_hex) {
        Ok(bytes) => bytes,
        Err(_) => return refusal("the compiler did not return hex"),
    };
    let amount_ctor = json!([
        {"kind":"int","value":4,"data":4},
        {"kind":"int","value":4,"data":4},
        {"kind":"int","value":1000,"data":1000}
    ]);
    let amount = match crate::compiler::compile_silverscript(
        &catalog_source("export const LINEAGE_SOURCE = `"),
        Some(&amount_ctor),
    ) {
        Ok(out) => out.script_hex.trim().to_string(),
        Err(err) => return refusal(&err.to_string()),
    };
    match run_engine_mode("amount-pair", &[&program_hex, &witness_hex, &amount]) {
        Ok(_) => {
            let label = if entry == "touch" { "Touch" } else { "Named see" };
            json!({
                "success": true,
                "entry": entry,
                "engineAccepted": true,
                "exec_verified": false,
                "broadcast": false,
                "submitted": false,
                "indexed": false,
                "amountPair": true,
                "covenantId": SIM_ID,
                "simulationCovenantId": true,
                "redeemHex": program_hex,
                "redeemBytes": program.len(),
                "witnessHex": witness_hex,
                "reason": format!("{label} accepted beside the amount-state lock. Input 0 is that lock. The covenant id is the local simulation id. This route does not submit."),
            })
        }
        Err(err) => {
            let mut body = refusal(&err);
            body["entry"] = json!(entry);
            body["amountPair"] = json!(true);
            body["redeemHex"] = json!(program_hex);
            body["redeemBytes"] = json!(program.len());
            body["witnessHex"] = json!("");
            body["covenantId"] = json!(SIM_ID);
            body["simulationCovenantId"] = json!(true);
            body["exec_verified"] = json!(false);
            body["submitted"] = json!(false);
            body["broadcast"] = json!(false);
            body
        }
    }
}

fn fanout_spend(req: &CovenantExecRequest, source: &str) -> Value {
    if req.extra_inputs == Some(true) {
        return refusal("Extra covenant inputs are refused. This fan-out uses one covenant input.");
    }
    let ctor = req.constructor_args.clone().unwrap_or_else(|| {
        serde_json::json!([
            {"kind":"int","value":4,"data":4},
            {"kind":"int","value":4,"data":4},
            {"kind":"int","value":1000,"data":1000}
        ])
    });
    let compiled = match crate::compiler::compile_silverscript(source, Some(&ctor)) {
        Ok(out) => out,
        Err(err) => return refusal(&err.to_string()),
    };
    let redeem = match hex::decode(compiled.script_hex.trim()) {
        Ok(bytes) => bytes,
        Err(_) => return refusal("the compiler did not return hex"),
    };
    let covenant_id = match resolve_covenant_id(req.covenant_id.as_deref()) {
        Ok(id) => id,
        Err(err) => return refusal(&err),
    };
    let witness = match amounts_witness(&redeem, &[400, 600]) {
        Ok(bytes) => bytes,
        Err(err) => return refusal(&err),
    };
    let left = with_state(&redeem, 400);
    let right = with_state(&redeem, 600);
    let pairs = [(400u64, hex_of(&left)), (600u64, hex_of(&right))];
    let mut spend = vec![
        compiled.script_hex.trim().to_string(),
        hex_of(&witness),
        covenant_id.clone(),
        le64(1_000),
        le64(0),
        le16(0),
    ];
    for (amount, script) in &pairs {
        spend.push(le64(*amount));
        spend.push(script.clone());
    }
    let refs: Vec<&str> = spend.iter().map(String::as_str).collect();
    match run_engine_mode("covenant-spend", &refs) {
        Ok(_) => {
            let simulation = covenant_id.eq_ignore_ascii_case(SIM_ID);
            json!({
                "success": true,
                "entry": "fanout",
                "engineAccepted": true,
                "exec_verified": false,
                "broadcast": false,
                "submitted": false,
                "indexed": false,
                "covenantId": covenant_id,
                "simulationCovenantId": simulation,
                "redeemHex": compiled.script_hex.trim(),
                "redeemBytes": redeem.len(),
                "witnessHex": hex_of(&witness),
                "outputCount": 2,
                "outputAmounts": [400, 600],
                "reason": if simulation {
                    "The local engine accepted this fan-out. This call does not broadcast it. The covenant id is the local simulation id and is not an index record."
                } else {
                    "The local engine accepted this fan-out for this covenant id. This call does not submit. This id is not the local simulation id."
                },
            })
        }
        Err(err) => {
            let mut body = refusal(&err);
            body["entry"] = json!("fanout");
            body["redeemBytes"] = json!(redeem.len());
            body
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        catalog_source, compiler_busy_refusal, covenant_exec, covenant_post, index_row_for_submit, may_spawn_covenant_submit, may_submit_covenant,
        outpoint_sighash_mode, resolve_covenant_id, submit_call_decision,
        CovenantExecRequest,
        CovenantOutputIn,
        CovenantPostRequest,
        KEEP_SIGHASH, KEEP_WITNESS,
    };

    #[test]
    fn legacy_outputs_never_substitute_a_key_or_binding() {
        let id = "11".repeat(32);
        let mut out = CovenantOutputIn { amount: 1, redeem_hex: None, covenant_id: Some(id.clone()), pubkey_hex: None };
        assert_eq!(super::output_script(&out, "51", Some(&id)).unwrap(), "51");
        assert!(super::output_script(&out, "51", Some(&"22".repeat(32))).is_err());
        assert!(super::output_script(&out, "51", None).is_err());
        out.pubkey_hex = Some("33".repeat(32));
        assert!(super::output_script(&out, "51", Some(&id)).is_err());
        out.covenant_id = None;
        assert!(super::output_script(&out, "51", None).is_err());
    }

    #[test]
    fn compiler_busy_does_not_submit() {
        let body = compiler_busy_refusal();
        assert_eq!(body["engineAccepted"], false);
        assert_eq!(body["submitted"], false);
        assert_eq!(body["broadcast"], false);
        assert_eq!(body["exec_verified"], false);
        assert_eq!(body["indexed"], false);
        let reason = body["reason"].as_str().unwrap_or("");
        assert!(reason.contains("does not submit"));
        assert!(reason.contains("busy"));
    }

    fn req(entry: &str, source: &str) -> CovenantExecRequest {
        CovenantExecRequest { joined_sighash: None,
            source: Some(source.to_string()),
            entry: Some(entry.to_string()),
            constructor_args: None,
            script_hex: None,
            proof_hex: None,
            extra_inputs: None,
            inputs: None,
            amount_pair: None,
            witness_hex: None,
            input_amount: None,
            lock_time: None,
            tx_version: None,
            pubkey_hex: None,
            signature_hex: None,
            outpoint_hex: None,
            node_url: None,
            covenant_id: None,
            outputs: None,
        }
    }

    fn lineage_source() -> String {
        let raw = include_str!("../../frontend/src/lib/covenantCatalog.js");
        let marker = "export const LINEAGE_SOURCE = `";
        let start = raw.find(marker).expect("lineage source") + marker.len();
        let rest = &raw[start..];
        let end = rest.find("`;").expect("lineage source end");
        rest[..end].to_string()
    }

    #[test]
    fn fanout_accepts_under_a_caller_covenant_id_without_submitting() {
        let mut request = req("fanout", &lineage_source());
        request.covenant_id = Some("c5".repeat(32));
        let body = covenant_exec(&request);
        assert_eq!(body["engineAccepted"], true, "{body}");
        assert_eq!(body["submitted"], false);
        assert_eq!(body["broadcast"], false);
        assert_eq!(body["indexed"], false);
        assert_eq!(body["exec_verified"], false);
        assert_eq!(body["redeemBytes"], 710);
        assert_eq!(body["outputCount"], 2);
        assert_eq!(body["covenantId"], "c5".repeat(32));
        assert_eq!(body["simulationCovenantId"], false);
        assert_eq!(body["witnessHex"], "109001000000000000580200000000000004249d2ebf");
        assert!(body["reason"].as_str().unwrap().contains("does not submit"));
        assert!(body.get("node_url").is_none());
    }

    #[test]
    fn lower_accepts_under_a_caller_covenant_id_without_submitting() {
        let source = lineage_source();
        let mut request = req("lower", &source);
        request.covenant_id = Some("c5".repeat(32));
        let body = covenant_exec(&request);
        assert_eq!(body["engineAccepted"], true);
        assert_eq!(body["submitted"], false);
        assert_eq!(body["broadcast"], false);
        assert_eq!(body["indexed"], false);
        assert_eq!(body["exec_verified"], false);
        assert_eq!(body["redeemBytes"], 710);
        assert_eq!(body["covenantId"], "c5".repeat(32));
        assert_eq!(body["simulationCovenantId"], false);
        assert_eq!(body["witnessHex"], "08840300000000000004249d2ebf");
        assert!(body["reason"].as_str().unwrap().contains("does not submit"));
        assert!(body.get("node_url").is_none());
        let mut simulation = req("keep", &source);
        simulation.covenant_id = None;
        let same = covenant_exec(&simulation);
        assert_eq!(same["engineAccepted"], true);
        assert_eq!(same["covenantId"], "07".repeat(32));
        assert_eq!(same["simulationCovenantId"], true);
        assert_eq!(same["submitted"], false);
        assert_eq!(same["broadcast"], false);
    }

    #[cfg(covex_private_sources)]
    #[test]
    fn claim_accepts_under_the_indexed_covenant_id_without_submitting() {
        let source = include_str!("../../covenant/chess/ChessTimeout.sil");
        let pubkey = "4f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa";
        let pubkey_bytes = (0..32)
            .map(|i| u8::from_str_radix(&pubkey[i * 2..i * 2 + 2], 16).unwrap())
            .collect::<Vec<_>>();
        let fee_key = vec![0x22u8; 32];
        let mut request = req("claim", source);
        request.constructor_args = Some(serde_json::json!([
            {"kind":"bytes","value":pubkey_bytes,"data":pubkey_bytes},
            {"kind":"int","value":100,"data":100},
            {"kind":"int","value":900,"data":900},
            {"kind":"int","value":100,"data":100},
            {"kind":"bytes","value":fee_key,"data":fee_key}
        ]));
        request.witness_hex = Some("41db6001a1d0d94ff753b72d23e5fc85f534d255c1c32da46a6dc54ba6d306e8636a92b3552667a41818b26e21abdb02eaa71dfe71b1b55a746be8f1779e2021c40104dd9ab092".into());
        request.covenant_id = Some("c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8".into());
        request.tx_version = Some(0);
        request.lock_time = Some(474_165_565);
        request.input_amount = Some(1000);
        request.outputs = Some(vec![
            CovenantOutputIn { amount: 900, redeem_hex: None, covenant_id: None, pubkey_hex: None },
            CovenantOutputIn { amount: 100, redeem_hex: Some("51".into()), covenant_id: None, pubkey_hex: None },
        ]);
        let body = covenant_exec(&request);
        assert_eq!(body["engineAccepted"], true, "{body}");
        assert_eq!(body["submitted"], false);
        assert_eq!(body["broadcast"], false);
        assert_eq!(body["indexed"], false);
        assert_eq!(body["exec_verified"], false);
        assert_eq!(body["redeemBytes"], 82);
        assert_eq!(body["covenantId"], "c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8");
        assert_eq!(body["simulationCovenantId"], false);
        assert!(body["reason"].as_str().unwrap().contains("does not submit"));
        assert!(body.get("node_url").is_none());
    }

    #[test]
    fn touch_refuses_under_a_caller_covenant_id_and_echoes_it() {
        let source = "pragma silverscript ^0.1.0;\n\ncontract Sibling(int marker) {\n    int tag = marker;\n\n    entry touch() {\n        byte[32] covid = OpInputCovenantId(this.activeInputIndex);\n        int n = OpCovInputCount(covid);\n        require(n >= 2);\n    }\n}\n";
        let id = "c5".repeat(32);
        let mut request = req("touch", source);
        request.witness_hex = Some("04e84db6b0".into());
        request.constructor_args = Some(serde_json::json!([
            {"kind":"int","value":1,"data":1}
        ]));
        request.covenant_id = Some(id.clone());
        request.tx_version = Some(0);
        request.input_amount = Some(1000);
        let body = covenant_exec(&request);
        assert_eq!(body["engineAccepted"], false, "{body}");
        assert_eq!(body["submitted"], false);
        assert_eq!(body["broadcast"], false);
        assert_eq!(body["indexed"], false);
        assert_eq!(body["exec_verified"], false);
        assert_eq!(body["covenantId"], id);
        assert_eq!(body["simulationCovenantId"], false);
        assert_eq!(body["witnessHex"], "");
        assert!(body["reason"].as_str().unwrap().contains("VerifyError"), "{body}");
        assert!(body.get("node_url").is_none());
        assert!(body.get("indexAllowed").is_none());
    }

    fn sibling_source() -> String {
        catalog_source("export const SIBLING_SOURCE = `")
    }

    fn named_source() -> String {
        catalog_source("export const NAMED_SOURCE = `")
    }

    #[test]
    fn touch_amount_pair_accepts_without_submitting() {
        let mut request = req("touch", &sibling_source());
        request.witness_hex = Some("04e84db6b0".into());
        request.constructor_args = Some(serde_json::json!([{"kind":"int","value":1,"data":1}]));
        request.amount_pair = Some(true);
        request.tx_version = Some(0);
        request.input_amount = Some(1000);
        request.covenant_id = Some("c5".repeat(32));
        let body = covenant_exec(&request);
        assert_eq!(body["engineAccepted"], true, "{body}");
        assert_eq!(body["exec_verified"], false);
        assert_eq!(body["submitted"], false);
        assert_eq!(body["broadcast"], false);
        assert_eq!(body["indexed"], false);
        assert_eq!(body["amountPair"], true);
        assert_eq!(body["simulationCovenantId"], true);
        assert_eq!(body["covenantId"], "07".repeat(32));
        assert_eq!(body["witnessHex"], "04e84db6b0");
        assert!(body["reason"].as_str().unwrap().contains("does not submit"));
        assert!(body["reason"].as_str().unwrap().contains("amount-state lock"));
        assert!(body.get("node_url").is_none());
    }

    #[test]
    fn see_amount_pair_accepts_without_submitting() {
        let lock = hex::decode("0000aa20be1d559d79f2df9040597055373c1ce8a70f0e2ad721d2985b36b60f732ce6db87").unwrap();
        let mut request = req("see", &named_source());
        request.witness_hex = Some("045374353e".into());
        request.constructor_args = Some(serde_json::json!([
            {"kind":"bytes","value":lock,"data":lock}
        ]));
        request.amount_pair = Some(true);
        request.tx_version = Some(0);
        request.input_amount = Some(1000);
        let body = covenant_exec(&request);
        assert_eq!(body["engineAccepted"], true, "{body}");
        assert_eq!(body["exec_verified"], false);
        assert_eq!(body["submitted"], false);
        assert_eq!(body["broadcast"], false);
        assert_eq!(body["amountPair"], true);
        assert_eq!(body["simulationCovenantId"], true);
        assert_eq!(body["redeemBytes"], 65);
        assert!(body["reason"].as_str().unwrap().contains("Named see accepted"));
        assert!(body["reason"].as_str().unwrap().contains("does not submit"));
    }

    #[test]
    fn amount_pair_does_not_open_extra_inputs_or_alone() {
        let mut extra = req("touch", &sibling_source());
        extra.witness_hex = Some("04e84db6b0".into());
        extra.constructor_args = Some(serde_json::json!([{"kind":"int","value":1,"data":1}]));
        extra.amount_pair = Some(true);
        extra.extra_inputs = Some(true);
        let refused = covenant_exec(&extra);
        assert_eq!(refused["engineAccepted"], false, "{refused}");
        assert_eq!(refused["submitted"], false);
        assert_eq!(refused["broadcast"], false);
        assert!(refused["reason"].as_str().unwrap().contains("Extra covenant inputs are refused"));
        let mut alone = req("alone", &sibling_source());
        alone.witness_hex = Some("04bbff5f2b".into());
        alone.constructor_args = Some(serde_json::json!([{"kind":"int","value":1,"data":1}]));
        alone.amount_pair = Some(true);
        let paired = covenant_exec(&alone);
        assert_eq!(paired["engineAccepted"], false, "{paired}");
        assert_eq!(paired["submitted"], false);
        assert_eq!(paired["broadcast"], false);
        assert_eq!(paired["exec_verified"], false);
        assert!(paired["reason"].as_str().unwrap().contains("only the touch entry or the see entry"), "{paired}");
    }

    #[test]
    fn ping_accepts_under_a_caller_covenant_id_without_submitting() {
        let source = "pragma silverscript ^0.1.0;\n\ncontract AgentProbe() {\n    entry ping() {\n        require(true);\n    }\n}\n";
        let mut request = req("ping", source);
        request.witness_hex = Some("0481876f37".into());
        request.covenant_id = Some("c5".repeat(32));
        request.tx_version = Some(1);
        request.input_amount = Some(1000);
        let body = covenant_exec(&request);
        assert_eq!(body["engineAccepted"], true);
        assert_eq!(body["submitted"], false);
        assert_eq!(body["broadcast"], false);
        assert_eq!(body["covenantId"], "c5".repeat(32));
        assert_eq!(body["simulationCovenantId"], false);
        assert!(body["reason"].as_str().unwrap().contains("does not submit"));
    }

    #[test]
    fn refuses_unknown_entries_and_hand_edited_bytes() {
        let missing = covenant_exec(&req("move", "contract X() { entry move() { require(true); } }"));
        assert_eq!(missing["engineAccepted"], false);
        assert_eq!(missing["witnessHex"], "");
        assert!(missing["reason"].as_str().unwrap().contains("does not invent"));
        let bare = CovenantExecRequest { joined_sighash: None,
            source: None,
            entry: Some("keep".into()),
            constructor_args: None,
            script_hex: Some("00".into()),
            proof_hex: None,
            extra_inputs: None,
            inputs: None,
            amount_pair: None,
            witness_hex: None,
            input_amount: None,
            lock_time: None,
            tx_version: None,
            pubkey_hex: None,
            signature_hex: None,
            outpoint_hex: None,
            node_url: None,
            covenant_id: None,
            outputs: None,
        };
        let edited = covenant_exec(&bare);
        assert!(edited["reason"].as_str().unwrap().contains("hand-edited"));
        let hold = covenant_exec(&req("hold", "contract H() { entry hold() { require(true); } }"));
        assert_eq!(hold["engineAccepted"], false);
        assert_eq!(hold["witnessHex"], "04c5350aa3");
        let mut bad = req("move", "contract X() { entry move() { require(true); } }");
        bad.witness_hex = Some("zz".into());
        let hexed = covenant_exec(&bad);
        assert_eq!(hexed["engineAccepted"], false);
        assert_eq!(hexed["broadcast"], false);
        assert!(hexed["reason"].as_str().unwrap().contains("not hex"));
        assert!(!may_submit_covenant(1, true, true));
        assert!(!may_submit_covenant(0, true, false));
        assert!(may_submit_covenant(1, true, false));
        assert!(!may_submit_covenant(1, false, false));
        assert!(index_row_for_submit(&"bb".repeat(32), &"07".repeat(32)).is_err());
        assert!(index_row_for_submit("abcd", &"aa".repeat(32)).is_err());
        assert!(index_row_for_submit(&"bb".repeat(32), &"aa".repeat(32)).is_ok());
        assert!(!submit_call_decision(1, true, true, Some("wss://node.example")));
        assert!(!submit_call_decision(1, true, false, None));
        assert!(!submit_call_decision(1, false, false, Some("wss://node.example")));
        assert!(submit_call_decision(1, true, false, Some("wss://node.example")));
        assert!(!submit_call_decision(1, true, false, Some("http://node.example")));
        assert_eq!(resolve_covenant_id(None).unwrap(), "07".repeat(32));
        assert!(resolve_covenant_id(Some("zz")).is_err());
        assert_eq!(resolve_covenant_id(Some(&"aa".repeat(32))).unwrap(), "aa".repeat(32));
        assert_eq!(outpoint_sighash_mode(true, None), "simulation");
        assert_eq!(outpoint_sighash_mode(false, None), "plan");
        assert_eq!(outpoint_sighash_mode(false, Some("")), "plan");
        assert_eq!(outpoint_sighash_mode(false, Some("wss://node.example")), "plan-then-submit");
        assert!(!may_spawn_covenant_submit(
            &"07".repeat(32),
            1,
            true,
            false,
            Some("wss://node.example"),
        ));
        assert!(!may_spawn_covenant_submit(&"aa".repeat(32), 1, true, false, None));
        assert!(!may_spawn_covenant_submit(
            &"aa".repeat(32),
            1,
            false,
            false,
            Some("wss://node.example"),
        ));
        assert!(!may_spawn_covenant_submit(
            &"aa".repeat(32),
            1,
            true,
            true,
            Some("wss://node.example"),
        ));
        assert!(!may_spawn_covenant_submit(
            &"aa".repeat(32),
            1,
            true,
            false,
            Some("http://node.example"),
        ));
        assert!(may_spawn_covenant_submit(
            &"aa".repeat(32),
            1,
            true,
            false,
            Some("wss://node.example"),
        ));
    }

    #[test]
    fn a_different_outpoint_uses_the_plan_sighash_and_does_not_submit() {
        let source = "pragma silverscript ^0.1.0;\ncontract Probe(){ entry main(){ require(true); } }\n";
        let mut same = req("move", source);
        same.tx_version = Some(1);
        same.input_amount = Some(1000);
        same.lock_time = Some(0);
        same.outputs = Some(vec![CovenantOutputIn { amount: 1000, redeem_hex: None, covenant_id: None, pubkey_hex: None }]);
        same.node_url = None;
        let simulation = covenant_exec(&same);
        assert_eq!(simulation["submitted"], false);
        assert_eq!(simulation["sighashHex"], "71a65dafe2a2bb2fd56c8bf95e974b33f27c1bb21dc32e7e8eca80d2cf7a6ba6");
        let mut moved = same;
        moved.outpoint_hex = Some("05".repeat(32));
        moved.node_url = None;
        let planned = covenant_exec(&moved);
        assert_eq!(planned["submitted"], false);
        assert_eq!(planned["indexed"], false);
        assert_eq!(planned["indexAllowed"], false);
        assert_eq!(planned["maySubmit"], false);
        assert_eq!(planned["broadcast"], false);
        assert_eq!(planned["simulationOutpoint"], false);
        assert_eq!(planned["signatureMatches"], false);
        assert_eq!(planned["simulationCovenantId"], false);
        assert_ne!(planned["covenantId"], "07".repeat(32));
        let sighash = planned["sighashHex"].as_str().unwrap();
        assert_eq!(sighash.len(), 64);
        assert_ne!(sighash, "71a65dafe2a2bb2fd56c8bf95e974b33f27c1bb21dc32e7e8eca80d2cf7a6ba6");
        assert!(planned["reason"].as_str().unwrap().contains("this outpoint"));
        assert!(!planned["reason"].as_str().unwrap().contains("covenant-submit"));
        let secret = secp256k1::SecretKey::from_slice(&[0x11u8; 32]).unwrap();
        let keypair = secp256k1::Keypair::from_secret_key(secp256k1::SECP256K1, &secret);
        let message = secp256k1::Message::from_digest_slice(&hex::decode(sighash).unwrap()).unwrap();
        let signature = keypair.sign_schnorr(message);
        moved.pubkey_hex = Some(hex::encode(keypair.x_only_public_key().0.serialize()));
        moved.signature_hex = Some(hex::encode(signature.as_ref()));
        moved.node_url = None;
        let matched = covenant_exec(&moved);
        assert_eq!(matched["signatureMatches"], true);
        assert_eq!(matched["sighashHex"], sighash);
        assert_eq!(matched["submitted"], false);
        assert_eq!(matched["maySubmit"], false);
        assert_eq!(matched["indexed"], false);
        assert_eq!(matched["simulationOutpoint"], false);
        assert_eq!(matched["simulationCovenantId"], false);
        assert_eq!(matched["covenantId"], planned["covenantId"]);
    }

    #[test]
    fn a_named_covenant_id_matches_its_outpoint_sighash_and_does_not_submit() {
        let source = "pragma silverscript ^0.1.0;\ncontract Probe(){ entry main(){ require(true); } }\n";
        let mut named = req("move", source);
        named.tx_version = Some(1);
        named.input_amount = Some(1000);
        named.lock_time = Some(0);
        named.outputs = Some(vec![CovenantOutputIn { amount: 1000, redeem_hex: None, covenant_id: None, pubkey_hex: None }]);
        named.outpoint_hex = Some("05".repeat(32));
        named.covenant_id = Some("aa".repeat(32));
        named.node_url = None;
        let planned = covenant_exec(&named);
        assert_ne!(planned["covenantId"], "aa".repeat(32));
        assert_eq!(planned["covenantId"].as_str().unwrap().len(), 64);
        assert_eq!(planned["simulationCovenantId"], false);
        assert_eq!(planned["simulationOutpoint"], false);
        assert_eq!(planned["submitted"], false);
        assert_eq!(planned["maySubmit"], false);
        assert_eq!(planned["indexed"], false);
        assert_eq!(planned["indexAllowed"], false);
        assert_eq!(planned["signatureMatches"], false);
        let sighash = planned["sighashHex"].as_str().unwrap();
        assert_eq!(sighash.len(), 64);
        assert_ne!(sighash, "71a65dafe2a2bb2fd56c8bf95e974b33f27c1bb21dc32e7e8eca80d2cf7a6ba6");
        assert!(planned["reason"].as_str().unwrap().contains("this covenant id"));
        assert!(!planned["reason"].as_str().unwrap().contains("covenant-submit"));
        let secret = secp256k1::SecretKey::from_slice(&[0x11u8; 32]).unwrap();
        let keypair = secp256k1::Keypair::from_secret_key(secp256k1::SECP256K1, &secret);
        let message = secp256k1::Message::from_digest_slice(&hex::decode(sighash).unwrap()).unwrap();
        let signature = keypair.sign_schnorr(message);
        named.pubkey_hex = Some(hex::encode(keypair.x_only_public_key().0.serialize()));
        named.signature_hex = Some(hex::encode(signature.as_ref()));
        named.node_url = None;
        let matched = covenant_exec(&named);
        assert_eq!(matched["signatureMatches"], true);
        assert_eq!(matched["covenantId"], planned["covenantId"]);
        assert_ne!(matched["covenantId"], "aa".repeat(32));
        assert_eq!(matched["simulationCovenantId"], false);
        assert_eq!(matched["submitted"], false);
        assert_eq!(matched["maySubmit"], false);
        assert_eq!(matched["indexed"], false);
    }

    #[test]
    fn post_refuses_without_forwarding_and_never_indexes_the_simulation_id() {
        let missing = covenant_post(&CovenantPostRequest {
            entry: Some("keep".into()),
            script_hex: Some("00".into()),
            signature: Some("aa".into()),
            witness_hex: Some(KEEP_WITNESS.into()),
            sighash_hex: Some(KEEP_SIGHASH.into()),
        });
        assert_eq!(missing["submitted"], false);
        assert!(missing["transactionId"].is_null());
        assert!(missing["reason"].as_str().unwrap().contains("Not forwarded"));
        let unsigned = covenant_post(&CovenantPostRequest {
            entry: Some("keep".into()),
            script_hex: None,
            signature: None,
            witness_hex: None,
            sighash_hex: None,
        });
        assert!(unsigned["reason"].as_str().unwrap().contains("signature is required"));
        assert_eq!(unsigned["indexed"], false);
        let other = covenant_post(&CovenantPostRequest {
            entry: Some("move".into()),
            signature: Some("aa".into()),
            ..CovenantPostRequest::default()
        });
        assert!(other["reason"].as_str().unwrap().contains("No engine accept"));
    }

    // The multi-coin engine ships as its own binary. These tests run it when the
    // build points COVEX_TOCCATA_JOINED at one; a plain `cargo test` skips them.
    use super::CovenantInputIn;
    use serde_json::{json, Value};

    fn joined_engine() -> Option<String> {
        std::env::var("COVEX_TEST_JOINED").ok().filter(|p| std::path::Path::new(p).is_file())
    }

    const PAIR_SOURCE: &str = "pragma silverscript ^0.1.0;\ncontract Pair(pubkey owner) {\n    entry spend(sig s) {\n        require(checkSig(s, owner));\n    }\n}\n";
    const LOCKED_SOURCE: &str = "pragma silverscript ^0.1.0;\ncontract Locked(temporal at) {\n    entry spend() {\n        require(tx.time >= at);\n    }\n}\n";

    fn key_pair(seed: u8) -> (secp256k1::Keypair, Vec<u8>) {
        let sk = secp256k1::SecretKey::from_slice(&[seed; 32]).unwrap();
        let kp = secp256k1::Keypair::from_secret_key(secp256k1::SECP256K1, &sk);
        let x = kp.x_only_public_key().0.serialize().to_vec();
        (kp, x)
    }

    fn pair_ctor(x: &[u8]) -> Value {
        json!([{"kind": "bytes", "value": x.to_vec()}])
    }

    fn sign_witness(kp: &secp256k1::Keypair, hash_hex: &str) -> String {
        let msg = secp256k1::Message::from_digest_slice(&hex::decode(hash_hex).unwrap()).unwrap();
        let sig = kp.sign_schnorr(msg);
        format!("41{}0104bf4a1660", hex::encode(sig.as_ref()))
    }

    #[test]
    fn joined_runs_sign_each_input_and_honour_the_lock_time() {
        let Some(bin) = joined_engine() else { return };
        std::env::set_var("COVEX_TOCCATA_JOINED", &bin);
        let (ka, xa) = key_pair(1);
        let (kb, xb) = key_pair(2);
        let redeem_b = crate::compiler::compile_silverscript(PAIR_SOURCE, Some(&pair_ctor(&xb))).unwrap().script_hex.trim().to_string();
        let build = |wit_a: &str, wit_b: &str, sighash: bool, lock: Option<u64>| {
            let mut r = req("spend", PAIR_SOURCE);
            r.constructor_args = Some(pair_ctor(&xa));
            r.extra_inputs = Some(true);
            r.covenant_id = Some("c5".repeat(32));
            r.witness_hex = Some(wit_a.to_string());
            r.inputs = Some(vec![CovenantInputIn {
                amount: Some(1_000),
                redeem_hex: Some(redeem_b.clone()),
                witness_hex: Some(wit_b.to_string()),
                covenant_id: None,
            }]);
            r.joined_sighash = Some(sighash);
            r.lock_time = lock;
            r
        };
        // pass 1: placeholder witnesses, one sighash per input
        let pre = covenant_exec(&build("", "", true, Some(0)));
        assert_eq!(pre["joinedSighash"], true, "{pre}");
        let hashes: Vec<String> = pre["inputSighashes"].as_array().unwrap().iter().map(|h| h.as_str().unwrap().to_string()).collect();
        assert_eq!(hashes.len(), 2);
        assert_ne!(hashes[0], hashes[1]);
        assert_eq!(pre["submitted"], false);
        // pass 2: each input signs its own hash
        let good = covenant_exec(&build(&sign_witness(&ka, &hashes[0]), &sign_witness(&kb, &hashes[1]), false, Some(0)));
        assert_eq!(good["engineAccepted"], true, "{good}");
        assert_eq!(good["inputCount"], 2);
        // the hashes swapped must fail
        let bad = covenant_exec(&build(&sign_witness(&ka, &hashes[1]), &sign_witness(&kb, &hashes[0]), false, Some(0)));
        assert_eq!(bad["engineAccepted"], false, "{bad}");
        // the lock time is part of what is signed
        let timed = covenant_exec(&build("", "", true, Some(700)));
        let timed_hashes: Vec<String> = timed["inputSighashes"].as_array().unwrap().iter().map(|h| h.as_str().unwrap().to_string()).collect();
        assert_ne!(timed_hashes[0], hashes[0]);
        assert_eq!(timed["lockTime"], 700);
        let stale = covenant_exec(&build(&sign_witness(&ka, &hashes[0]), &sign_witness(&kb, &hashes[1]), false, Some(700)));
        assert_eq!(stale["engineAccepted"], false, "{stale}");
        let fresh = covenant_exec(&build(&sign_witness(&ka, &timed_hashes[0]), &sign_witness(&kb, &timed_hashes[1]), false, Some(700)));
        assert_eq!(fresh["engineAccepted"], true, "{fresh}");
        assert_eq!(fresh["lockTime"], 700);
    }

    #[test]
    fn joined_runs_read_a_time_lock_from_the_request() {
        let Some(bin) = joined_engine() else { return };
        std::env::set_var("COVEX_TOCCATA_JOINED", &bin);
        let ctor = json!([{"kind": "int", "value": 500000001000u64, "data": 500000001000u64}]);
        let build = |lock: Option<u64>| {
            let mut r = req("spend", LOCKED_SOURCE);
            r.constructor_args = Some(ctor.clone());
            r.extra_inputs = Some(true);
            r.covenant_id = Some("c5".repeat(32));
            r.witness_hex = Some("0418fef14c".to_string());
            r.inputs = Some(vec![CovenantInputIn { amount: Some(1_000), redeem_hex: None, witness_hex: Some("0418fef14c".to_string()), covenant_id: None }]);
            r.lock_time = lock;
            r
        };
        let early = covenant_exec(&build(Some(500_000_000_999)));
        assert_eq!(early["engineAccepted"], false, "{early}");
        let on_time = covenant_exec(&build(Some(500_000_001_000)));
        assert_eq!(on_time["engineAccepted"], true, "{on_time}");
        let none = covenant_exec(&build(None));
        assert_eq!(none["engineAccepted"], false, "{none}");
    }
}
