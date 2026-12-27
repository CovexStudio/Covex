//! Unlock assembly for a compiled lock, plus sequence, lock time, and
//! compute budget on the spend plan.
//!
//! POST /covenant/p2sh/prepare-silverscript-spend (and the compiled kind on
//! prepare-spend) builds an unsigned one-input plan, assembles the unlock
//! tail, and, when a signature is supplied, checks that signature and
//! prepends it. The compiled lock kind is accepted. This route does not
//! submit, broadcast, or open a node socket.

mod meter;

use axum::extract::Json;
use kaspa_consensus_core::constants::MAX_SOMPI;
use kaspa_consensus_core::hashing::sighash::{calc_schnorr_signature_hash, SigHashReusedValues};
use kaspa_consensus_core::hashing::sighash_type::SIG_HASH_ALL;
use kaspa_consensus_core::subnets::SubnetworkId;
use kaspa_consensus_core::tx::{
    ScriptPublicKey, ScriptVec, SignableTransaction, Transaction, TransactionInput,
    TransactionOutpoint, TransactionOutput, UtxoEntry,
};
use kaspa_txscript::opcodes::codes::{OpCheckLockTimeVerify, OpCheckSequenceVerify};
use kaspa_txscript::script_builder::ScriptBuilder;
use secp256k1::{Message, XOnlyPublicKey};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::covenant_builder::{
    p2sh_script_pubkey, p2sh_sigscript, DUST_THRESHOLD, SPEND_MARKER_PAYLOAD,
};
use crate::protocol_limits;
#[cfg(test)]
use crate::toccata_oracle::{run_toccata_exec, ToccataExecOutcome};

const SILVERSCRIPT_REDEEM_MAX: usize = 19_966;
const SILVERSCRIPT_SCRIPT_LIMIT: usize = 250_000;
const COMPUTE_BUDGET_MAX: u16 = 65_535;

/// One typed argument for a compiled-lock unlock tail.
/// A signature is not an argument. The wallet prepends that push later.
#[derive(Clone, Debug, Deserialize)]
pub struct SilverscriptArg {
    pub name: String,
    #[serde(default, alias = "type")]
    pub type_name: String,
    #[serde(default)]
    pub value: String,
}

/// A signature and optional public key for one input.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InputSignature {
    #[serde(default)]
    pub pubkey_hex: Option<String>,
    #[serde(default)]
    pub signature_hex: Option<String>,
}

/// Unsigned one-input, one-output spend of a compiled lock.
/// Version 0. This sighash does not carry a covenant binding.
/// `submit` stays false. This value does not open a socket and does not take a key.
#[derive(Clone, Debug)]
pub struct SilverscriptSpendPlan {
    pub entry: String,
    pub version: u16,
    pub covenant_bound: bool,
    pub submit: bool,
    pub inputs: usize,
    pub outputs: usize,
    pub sighash: [u8; 32],
    pub unlock_tail: Vec<u8>,
    pub selector: [u8; 4],
    pub sequence: u64,
    pub lock_time: u64,
    pub sig_op_count: u8,
    pub input_amount_sompi: u64,
    pub output_amount_sompi: u64,
    pub payload: Vec<u8>,
    pub unsigned_tx: Transaction,
    entry_utxo: UtxoEntry,
    pub min_sequence: Option<u64>,
    pub min_lock_time: Option<u64>,
}

/// What the pure plan needs. There is no private key and no node URL.
pub struct SilverscriptSpendRequest {
    pub entry: String,
    pub dispatch_tag_hex: String,
    pub redeem: Vec<u8>,
    pub args: Vec<SilverscriptArg>,
    pub outpoint_id: [u8; 32],
    pub outpoint_index: u32,
    pub input_amount_sompi: u64,
    pub output_script: Vec<u8>,
    pub output_amount_sompi: u64,
    pub sequence: u64,
    pub lock_time: u64,
    pub block_daa_score: u64,
    pub is_coinbase: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PrepareCompiledRequest {
    pub redeem_hex: String,
    pub entry: String,
    #[serde(default)]
    pub dispatch_tag: String,
    #[serde(default)]
    pub args: Vec<SilverscriptArg>,
    #[serde(default)]
    pub entries: Option<Vec<Value>>,
    pub outpoint_hex: String,
    #[serde(default)]
    pub outpoint_index: u32,
    pub input_amount: u64,
    pub output_script_hex: String,
    pub output_amount: u64,
    #[serde(default)]
    pub sequence: u64,
    #[serde(default)]
    pub lock_time: u64,
    #[serde(default)]
    pub block_daa_score: Option<u64>,
    #[serde(default)]
    pub pubkey_hex: Option<String>,
    #[serde(default)]
    pub signature_hex: Option<String>,
    #[serde(default)]
    pub inputs: Option<Vec<InputSignature>>,
    #[serde(default)]
    pub compute_budget: Option<u16>,
    /// KX2: an outside signed Koracle round carried as entry arguments. When
    /// present the route checks the signature and that the arguments carry it.
    #[serde(default)]
    pub koracle: Option<KoracleRound>,
}

/// One signed Koracle KAS-USD round, as published on its feed and in the
/// Covex round archive. Numbers are whole numbers; the signature is 64 bytes.
#[derive(Clone, Debug, Deserialize)]
pub struct KoracleRound {
    pub price_e8: u64,
    pub conf_e8: u64,
    pub ts: u64,
    pub round: u64,
    pub signature: String,
    #[serde(default)]
    pub pubkey: Option<String>,
}

/// Koracle's published KAS-USD round key (x-only).
#[cfg(test)]
pub const KORACLE_PUBKEY_HEX: &str =
    "579fc9cd25c7f61a52f44739fbba5db6fa4bd8fd6e29737698324c518d83f2ac";

/// The exact message Koracle signs for a round, before hashing.
pub fn koracle_message(r: &KoracleRound) -> String {
    format!(
        "koracle-price:v2:KAS-USD:{}:{}:{}:{}",
        r.price_e8, r.conf_e8, r.ts, r.round
    )
}

/// Checks the round's BIP340 signature over blake2b-256 of the message, then
/// that the request arguments carry this round: every datasig argument is the
/// signature, and price_s, conf_s, ts_s and round_s (when named) are the
/// decimal bytes the contract rebuilds the message from.
pub fn check_koracle_round(r: &KoracleRound, args: &[SilverscriptArg]) -> Result<Value, String> {
    let named = r.pubkey.as_deref().map(str::trim).filter(|k| !k.is_empty());
    let candidates: Vec<String> = match named {
        // A named key must be one Koracle publishes as active or in grace
        // (koracle-keys:v1), or the built-in key kept through 5 January 2027.
        Some(k) => {
            let k = k.to_ascii_lowercase();
            if !crate::koracle_keys::is_accepted(&k) {
                return Err(
                    "The price feed key is neither active nor within its grace period.".to_string(),
                );
            }
            vec![k]
        }
        None => crate::koracle_keys::accepted_pubkeys(),
    };
    let sig = parse_even_hex(
        &r.signature,
        "The price round signature must be 64 bytes encoded as hex.",
    )?;
    if sig.len() != 64 {
        return Err("The price round signature must be 64 bytes encoded as hex.".to_string());
    }
    let message = koracle_message(r);
    let digest = blake2b_simd::Params::new()
        .hash_length(32)
        .hash(message.as_bytes());
    let msg = Message::from_digest_slice(digest.as_bytes())
        .map_err(|_| "The round digest is not 32 bytes.".to_string())?;
    let parsed = secp256k1::schnorr::Signature::from_slice(&sig)
        .map_err(|_| "The price round signature must be a 64-byte BIP340 signature.".to_string())?;
    let mut key: Option<Vec<u8>> = None;
    let mut key_error: Option<String> = None;
    for cand in &candidates {
        let bytes =
            match parse_even_hex(cand, "The price feed key must be 32 bytes encoded as hex.") {
                Ok(b) if b.len() == 32 => b,
                _ => {
                    key_error.get_or_insert(
                        "The price feed key must be 32 bytes encoded as hex.".to_string(),
                    );
                    continue;
                }
            };
        let pk = match XOnlyPublicKey::from_slice(&bytes) {
            Ok(pk) => pk,
            Err(_) => {
                key_error.get_or_insert(
                    "The price feed key is not a valid x-only public key.".to_string(),
                );
                continue;
            }
        };
        if secp256k1::SECP256K1
            .verify_schnorr(&parsed, &msg, &pk)
            .is_ok()
        {
            key = Some(bytes);
            break;
        }
    }
    let Some(key) = key else {
        return Err(key_error
            .unwrap_or_else(|| "The signature does not match this price round.".to_string()));
    };
    let mut carried = false;
    for arg in args {
        let t = arg.type_name.trim();
        let name = arg.name.trim();
        if t == "datasig" {
            let v = parse_even_hex(&arg.value, "A datasig argument is 64 bytes of hex.")?;
            if v != sig {
                return Err(format!(
                    "{name} must carry the signature for this price round."
                ));
            }
            carried = true;
        }
        let want = match name {
            "price_s" => Some(r.price_e8.to_string()),
            "conf_s" => Some(r.conf_e8.to_string()),
            "ts_s" => Some(r.ts.to_string()),
            "round_s" => Some(r.round.to_string()),
            _ => None,
        };
        if let (Some(want), "bytes") = (want, t) {
            let v = parse_even_hex(&arg.value, "A bytes argument is even hex.")?;
            if v != want.as_bytes() {
                return Err(format!("{name} does not match this signed price round."));
            }
        }
    }
    if !carried {
        return Err("No datasig argument carries the signature for this price round.".to_string());
    }
    Ok(json!({
        "verified": true,
        "pubkey": hex_of(&key),
        "message": message,
        "digest": hex_of(digest.as_bytes()),
        "round": r.round,
        "ts": r.ts,
        "price_e8": r.price_e8,
        "conf_e8": r.conf_e8,
    }))
}

/// Mounted once alongside the other P2SH routes in covenant_builder.
pub async fn prepare_silverscript_spend_handler(
    Json(req): Json<PrepareCompiledRequest>,
) -> Json<Value> {
    Json(prepare_compiled(&req).await)
}

pub async fn prepare_from_wallet_request(
    req: &crate::covenant_builder::WalletPrepareRequest,
) -> Value {
    let refusal = |reason: &str| {
        json!({
            "success": false,
            "submit": false,
            "submitted": false,
            "broadcast": false,
            "exec_verified": false,
            "lock_kind": "silverscript",
            "reason": reason,
        })
    };
    let redeem_hex = req
        .redeem_script_hex
        .as_deref()
        .unwrap_or("")
        .trim()
        .to_string();
    if redeem_hex.is_empty() {
        return refusal(
            "A compiled lock needs redeem_script_hex, the entry, the dispatch tag, and the output script. This call does not submit.",
        );
    }
    let Some(entry) = req
        .entry
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return refusal("A compiled lock needs the entry name.");
    };
    let Some(outpoint_hex) = req
        .outpoint_hex
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return refusal("A compiled lock needs outpoint_hex. This call does not look up a coin.");
    };
    let Some(output_script_hex) = req
        .output_script_hex
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return refusal("A compiled lock needs output_script_hex.");
    };
    let Some(input_amount) = req.input_amount else {
        return refusal("A compiled lock needs input_amount.");
    };
    let Some(output_amount) = req.output_amount else {
        return refusal("A compiled lock needs output_amount.");
    };
    let compiled = PrepareCompiledRequest {
        redeem_hex,
        entry: entry.to_string(),
        dispatch_tag: req.dispatch_tag.clone().unwrap_or_default(),
        args: req.args.clone().unwrap_or_default(),
        entries: req.entries.clone(),
        outpoint_hex: outpoint_hex.to_string(),
        outpoint_index: req.outpoint_index.unwrap_or(0),
        input_amount,
        output_script_hex: output_script_hex.to_string(),
        output_amount,
        sequence: req.sequence.unwrap_or(0),
        lock_time: req.lock_time.unwrap_or(0),
        block_daa_score: req.block_daa_score,
        pubkey_hex: req.pubkey_hex.clone(),
        signature_hex: req.signature_hex.clone(),
        inputs: req.inputs.clone(),
        compute_budget: req.compute_budget,
        koracle: req.koracle.clone(),
    };
    prepare_compiled(&compiled).await
}

pub async fn prepare_compiled(req: &PrepareCompiledRequest) -> Value {
    let refusal = |reason: &str| {
        json!({
            "success": false,
            "submit": false,
            "submitted": false,
            "broadcast": false,
            "exec_verified": false,
            "lock_kind": "silverscript",
            "reason": reason,
        })
    };
    let redeem = match parse_even_hex(&req.redeem_hex, "The redeem must be hex.") {
        Ok(bytes) => bytes,
        Err(err) => return refusal(&err),
    };
    if let Err(error) = crate::disassembler::validate_redeem(&redeem) {
        return refusal(&error);
    }
    let outpoint = match parse_even_hex(&req.outpoint_hex, "The outpoint must be 32 bytes of hex.")
    {
        Ok(bytes) if bytes.len() == 32 => {
            let mut id = [0u8; 32];
            id.copy_from_slice(&bytes);
            id
        }
        _ => return refusal("The outpoint must be 32 bytes of hex."),
    };
    let output_script = match parse_even_hex(
        &req.output_script_hex,
        "The output script is one element of at most 520 bytes.",
    ) {
        Ok(bytes) => bytes,
        Err(err) => return refusal(&err),
    };
    let plan_req = SilverscriptSpendRequest {
        entry: req.entry.clone(),
        dispatch_tag_hex: req.dispatch_tag.clone(),
        redeem,
        args: req.args.clone(),
        outpoint_id: outpoint,
        outpoint_index: req.outpoint_index,
        input_amount_sompi: req.input_amount,
        output_script,
        output_amount_sompi: req.output_amount,
        sequence: req.sequence,
        lock_time: req.lock_time,
        block_daa_score: req.block_daa_score.unwrap_or(1),
        is_coinbase: false,
    };
    let koracle = match req.koracle.as_ref() {
        Some(round) => match check_koracle_round(round, &req.args) {
            Ok(body) => Some(body),
            Err(err) => return refusal(&err),
        },
        None => None,
    };
    let signature_slot = req
        .entries
        .as_deref()
        .and_then(|entries| entries.iter().find(|e| entry_label(e) == req.entry.trim()))
        .and_then(|e| e.get("args").and_then(|a| a.as_array()))
        .map(|rows| {
            rows.iter()
                .any(|a| a.get("type").and_then(|t| t.as_str()).map(str::trim) == Some("sig"))
        });
    let plan = if let Some(entries) = req.entries.as_deref() {
        match silverscript_spend_for_entry(entries, plan_req) {
            Ok(plan) => plan,
            Err(err) => return refusal(&err),
        }
    } else {
        match silverscript_spend_plan(plan_req) {
            Ok(plan) => plan,
            Err(err) => return refusal(&err),
        }
    };
    let signatures = match collect_signatures(req) {
        Ok(signatures) => signatures,
        Err(reason) => return refusal(&reason),
    };
    if signature_slot == Some(false) && signatures.iter().any(|(_, signature)| signature.is_some())
    {
        return refusal("This entry does not take a wallet signature.");
    }
    match plan_to_json(&plan, &signatures, req.compute_budget, signature_slot).await {
        Ok(mut body) => {
            if let Some(k) = koracle {
                body["koracle"] = k;
            }
            if let Some(slot) = signature_slot {
                body["signature_slot"] = Value::Bool(slot);
                if !slot {
                    // No wallet signature in this entry: the unlock tail is the whole
                    // signature script (an outside datasig, if any, is already in it).
                    body["complete_signature_script_hex"] =
                        Value::String(hex_of(&plan.unlock_tail));
                }
            }
            body
        }
        Err(err) => refusal(&err),
    }
}

type InputMaterial = (Option<Vec<u8>>, Option<Vec<u8>>);

fn collect_signatures(req: &PrepareCompiledRequest) -> Result<Vec<InputMaterial>, String> {
    let (key, signature) = match req.inputs.as_deref() {
        Some(_) if req.pubkey_hex.is_some() || req.signature_hex.is_some() => {
            return Err(
                "Supply signature details once, either on the input or on the request.".into(),
            );
        }
        Some([row]) => (&row.pubkey_hex, &row.signature_hex),
        Some(_) => return Err("This spend needs exactly one input.".into()),
        None => (&req.pubkey_hex, &req.signature_hex),
    };
    let key = key
        .as_deref()
        .map(|h| parse_even_hex(h, "A public key must be hex."))
        .transpose()?;
    if key
        .as_ref()
        .is_some_and(|k| k.len() != 32 || XOnlyPublicKey::from_slice(k).is_err())
    {
        return Err("The input requires a valid 32-byte public key.".into());
    }
    let signature = signature
        .as_deref()
        .map(|h| parse_even_hex(h, "An input signature must be hex."))
        .transpose()?;
    Ok(vec![(key, signature)])
}

async fn plan_to_json(
    plan: &SilverscriptSpendPlan,
    signatures: &[InputMaterial],
    requested_budget: Option<u16>,
    signature_slot: Option<bool>,
) -> Result<Value, String> {
    if plan.unsigned_tx.version != plan.version
        || plan.inputs != plan.unsigned_tx.inputs.len()
        || plan.outputs != plan.unsigned_tx.outputs.len()
    {
        return Err("The preview does not match the unsigned transaction.".into());
    }
    if plan.submit {
        return Err("The funding plan must not submit.".to_string());
    }
    let mut signature_script = None;
    for (index, (pubkey, signature)) in signatures.iter().enumerate() {
        if index > 0 && (pubkey.is_some() || signature.is_some()) {
            return Err("This spend is one input.".to_string());
        }
        let Some(signature) = signature.as_ref() else {
            continue;
        };
        if let Some(pubkey) = pubkey.as_ref() {
            check_input_signature(&plan.sighash, pubkey, signature)?;
        } else {
            return Err(
                "A signature needs the matching public key so this route can check it.".to_string(),
            );
        }
        signature_script = Some(assemble_silverscript_unlock(&plan.unlock_tail, signature)?);
    }
    // Send all witnesses over bounded stdin. Even an unsigned tail can
    // contain private arguments. Never put those bytes in a process listing.
    // Unknown ABI entries are previews until a complete script is supplied.
    let complete = signature_script.is_some() || signature_slot == Some(false);
    let waiting = signature_slot == Some(true) && signature_script.is_none();
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    let estimate = if waiting {
        None
    } else {
        let _slot = SLOTS
            .try_acquire()
            .map_err(|_| "The script engine is busy. Please retry.")?;
        let witness = signature_script.as_deref().unwrap_or(&plan.unlock_tail);
        meter::measure(plan, witness).await
    };
    // A caller can set a ceiling, but cannot supply the engine measurement.
    // Preview without an estimator stays explicitly unpriced.
    let compute_budget = match (&estimate, requested_budget) {
        (Some(est), Some(limit)) if limit < est.compute_budget => {
            return Err("The compute budget is below the script cost.".to_string());
        }
        (Some(est), _) => Some(est.compute_budget),
        (None, Some(_)) => {
            return Err("The engine could not verify the requested compute budget.".to_string());
        }
        (None, None) if complete => {
            return Err(
                "The engine could not verify the compute budget for this input.".to_string(),
            );
        }
        (None, None) => None,
    };
    let limits = protocol_limits::protocol_limits();
    Ok(json!({
        "success": true,
        "lock_kind": "silverscript",
        "entry": plan.entry,
        "version": plan.version,
        "covenant_bound": plan.covenant_bound,
        "submit": false,
        "submitted": false,
        "broadcast": false,
        "exec_verified": false,
        "inputs": plan.inputs,
        "outputs": plan.outputs,
        "sighash": hex_of(&plan.sighash),
        "unlock_tail_hex": hex_of(&plan.unlock_tail),
        "dispatch_tag": hex_of(&plan.selector),
        "sequence": plan.sequence,
        "lock_time": plan.lock_time,
        "min_sequence": plan.min_sequence,
        "min_lock_time": plan.min_lock_time,
        "sig_op_count": plan.sig_op_count,
        "input_amount": plan.input_amount_sompi,
        "output_amount": plan.output_amount_sompi,
        "payload_hex": hex_of(&plan.payload),
        "signature_script_hex": signature_script.as_ref().map(|bytes| hex_of(bytes)),
        "compute_budget": compute_budget,
        "compute_budget_verified": estimate.is_some(),
        "compute_source": if estimate.is_some() { "transaction_replay" } else { "unavailable" },
        "compute_budget_max": estimate.as_ref().map_or(COMPUTE_BUDGET_MAX, |est| est.compute_budget_max),
        "script_units": estimate.as_ref().map(|est| est.script_units),
        "sig_ops_warning": estimate.as_ref().map(|est| est.sig_ops_warning),
        "compute_budget_grams": limits["compute_budget_grams"],
        "compute_budget_per_sigop": limits["compute_budget_per_sigop"],
        "reason": if estimate.is_some() {
            "The script ran within its limit using the supplied transaction details. This check does not confirm the coin is unspent. Nothing was submitted."
        } else if waiting {
            "Preview only. This entry needs a wallet signature before its cost can be verified. Nothing was submitted."
        } else {
            "Preview only. The engine could not verify the compute budget. Check the entry and its arguments."
        },
    }))
}

#[derive(Deserialize)]
struct BudgetEstimate {
    script_units: u64,
    compute_budget: u16,
    compute_budget_max: u16,
    sig_ops_warning: bool,
}

#[cfg(test)]
fn read_estimate(bytes: &[u8]) -> Result<BudgetEstimate, String> {
    let est: BudgetEstimate = serde_json::from_slice(bytes).map_err(|_| {
        "The engine returned an incomplete or invalid compute estimate.".to_string()
    })?;
    if est.compute_budget_max != COMPUTE_BUDGET_MAX {
        return Err("The engine uses a different compute budget limit.".to_string());
    }
    Ok(est)
}

impl SilverscriptSpendPlan {
    fn redeem_bytes(&self) -> Vec<u8> {
        // The redeem is the last push on the unlock tail.
        last_push(&self.unlock_tail).unwrap_or_default()
    }
}

// Keep independent regression vectors for the legacy estimator. Only
// synthetic test constants enter this CLI, never a request or a user's data.
#[cfg(test)]
fn engine_estimate(redeem: &[u8], satisfier: &[u8]) -> Result<BudgetEstimate, String> {
    let redeem_hex = hex_of(redeem);
    let mut args = vec![redeem_hex];
    if !satisfier.is_empty() {
        args.push(hex_of(satisfier));
    }
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    match run_toccata_exec("estimate-compute", &refs) {
        ToccataExecOutcome::Finished(output) if output.status.success() => {
            read_estimate(&output.stdout)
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

fn check_input_signature(
    sighash: &[u8; 32],
    pubkey: &[u8],
    signature: &[u8],
) -> Result<(), String> {
    if pubkey.len() != 32 {
        return Err("A public key is 32 bytes.".to_string());
    }
    if signature.len() != 64 {
        return Err("each signature must be a 64-byte BIP340 Schnorr signature".to_string());
    }
    let pk = XOnlyPublicKey::from_slice(pubkey)
        .map_err(|_| "The public key is not a valid x-only key.".to_string())?;
    let msg = Message::from_digest_slice(sighash)
        .map_err(|_| "The sighash is not a 32-byte message.".to_string())?;
    let sig = secp256k1::schnorr::Signature::from_slice(signature)
        .map_err(|_| "The signature is not a 64-byte BIP340 signature.".to_string())?;
    secp256k1::SECP256K1
        .verify_schnorr(&sig, &msg, &pk)
        .map_err(|_| "This signature does not match this input.".to_string())
}

fn script_data_push(data: &[u8]) -> Result<Vec<u8>, String> {
    let mut builder = ScriptBuilder::new();
    builder
        .add_data(data)
        .map_err(|e| format!("argument push: {e}"))?;
    Ok(builder.drain())
}

fn unprefix_hex(raw: &str) -> &str {
    let text = raw.trim();
    text.strip_prefix("0x")
        .or_else(|| text.strip_prefix("0X"))
        .unwrap_or(text)
}

fn parse_even_hex(raw: &str, what: &str) -> Result<Vec<u8>, String> {
    let text = unprefix_hex(raw);
    if text.is_empty()
        || !text.len().is_multiple_of(2)
        || !text.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(what.to_string());
    }
    hex::decode(text).map_err(|_| what.to_string())
}

fn parse_i64_decimal(raw: &str) -> Result<i64, String> {
    let text = raw.trim();
    let digits = text.strip_prefix('-').unwrap_or(text);
    if digits.is_empty()
        || !digits.bytes().all(|b| b.is_ascii_digit())
        || (digits.len() > 1 && digits.starts_with('0'))
    {
        return Err("An integer argument is a decimal string.".to_string());
    }
    text.parse::<i64>()
        .map_err(|_| "An integer argument does not fit.".to_string())
}

fn silverscript_arg_push(arg: &SilverscriptArg) -> Result<Vec<u8>, String> {
    let type_name = if arg.type_name.trim().is_empty() {
        ""
    } else {
        arg.type_name.trim()
    };
    match type_name {
        "sig" => Err("The signature slot belongs to the wallet.".to_string()),
        "int" => script_data_push(&parse_i64_decimal(&arg.value)?.to_le_bytes()),
        "bytes" => {
            let raw = parse_even_hex(&arg.value, "A bytes argument is even hex.")?;
            script_data_push(&raw)
        }
        "pubkey" => {
            let raw = parse_even_hex(&arg.value, "A public key argument is 32 bytes.")?;
            if raw.len() != 32 {
                return Err("A public key argument is 32 bytes.".to_string());
            }
            script_data_push(&raw)
        }
        // KX2: an outside signature (for example a Koracle round), not the wallet's.
        "datasig" => {
            let raw = parse_even_hex(&arg.value, "A datasig argument is 64 bytes of hex.")?;
            if raw.len() != 64 {
                return Err("A datasig argument is 64 bytes of hex.".to_string());
            }
            script_data_push(&raw)
        }
        _ => Err("This argument type is not in the unlock tail.".to_string()),
    }
}

/// Arguments, then the 4-byte selector, then the redeem push.
/// The signature is not here. Filling it later does not change the sighash.
fn silverscript_unlock_tail(
    args: &[SilverscriptArg],
    selector: &[u8; 4],
    redeem: &[u8],
) -> Result<Vec<u8>, String> {
    let mut tail = Vec::new();
    for arg in args {
        if arg.name.trim().is_empty() || arg.name.len() > 80 {
            return Err("An argument name is 1 to 80 characters.".to_string());
        }
        tail.extend(silverscript_arg_push(arg)?);
    }
    tail.extend(script_data_push(selector)?);
    let redeem_push = p2sh_sigscript(redeem.to_vec(), Vec::new())?;
    tail.extend(redeem_push);
    if tail.len() + 66 > SILVERSCRIPT_SCRIPT_LIMIT {
        return Err("This unlock tail does not fit a signature script.".to_string());
    }
    Ok(tail)
}

fn script_lock_mins(redeem: &[u8]) -> Result<(Option<u64>, Option<u64>), String> {
    let ops = script_ops(redeem)?;
    let mut min_sequence = None;
    let mut min_lock_time = None;
    let mut last_number: Option<u64> = None;
    for op in ops {
        match op {
            ScriptOp::Number(value) => last_number = Some(value),
            ScriptOp::Code(code) if code == OpCheckSequenceVerify => {
                // A sequence computed in the script (state or arithmetic) has no literal
                // floor to read here; the engine and the node still enforce it.
                let Some(value) = last_number else {
                    continue;
                };
                min_sequence = Some(min_sequence.map_or(value, |cur: u64| cur.max(value)));
                last_number = None;
            }
            ScriptOp::Code(code) if code == OpCheckLockTimeVerify => {
                // Same for a computed lock time (for example `tx.daa >= close_daa` read
                // from state): no literal floor, the engine and the node enforce it.
                let Some(value) = last_number else {
                    continue;
                };
                min_lock_time = Some(min_lock_time.map_or(value, |cur: u64| cur.max(value)));
                last_number = None;
            }
            ScriptOp::Code(_) => last_number = None,
        }
    }
    Ok((min_sequence, min_lock_time))
}

enum ScriptOp {
    Number(u64),
    Code(u8),
}

fn script_ops(script: &[u8]) -> Result<Vec<ScriptOp>, String> {
    let mut ops = Vec::new();
    let mut i = 0usize;
    while i < script.len() {
        let byte = script[i];
        if (1..=75).contains(&byte) {
            let end = i + 1 + byte as usize;
            if end > script.len() {
                return Err("The redeem is truncated.".to_string());
            }
            ops.push(push_number(&script[i + 1..end]));
            i = end;
        } else if byte == 0x4c {
            if i + 2 > script.len() {
                return Err("The redeem is truncated.".to_string());
            }
            let n = script[i + 1] as usize;
            let end = i + 2 + n;
            if end > script.len() {
                return Err("The redeem is truncated.".to_string());
            }
            ops.push(push_number(&script[i + 2..end]));
            i = end;
        } else if byte == 0x4d {
            if i + 3 > script.len() {
                return Err("The redeem is truncated.".to_string());
            }
            let n = u16::from_le_bytes([script[i + 1], script[i + 2]]) as usize;
            let end = i + 3 + n;
            if end > script.len() {
                return Err("The redeem is truncated.".to_string());
            }
            ops.push(push_number(&script[i + 3..end]));
            i = end;
        } else if byte == 0x00 {
            ops.push(ScriptOp::Number(0));
            i += 1;
        } else if (0x51..=0x60).contains(&byte) {
            ops.push(ScriptOp::Number(u64::from(byte - 0x50)));
            i += 1;
        } else {
            ops.push(ScriptOp::Code(byte));
            i += 1;
        }
    }
    Ok(ops)
}

fn push_number(bytes: &[u8]) -> ScriptOp {
    if bytes.is_empty() || bytes.len() > 8 {
        return ScriptOp::Code(0);
    }
    let mut raw = [0u8; 8];
    raw[..bytes.len()].copy_from_slice(bytes);
    if bytes.last().copied().unwrap_or(0) & 0x80 != 0 {
        return ScriptOp::Code(0);
    }
    ScriptOp::Number(u64::from_le_bytes(raw))
}

fn last_push(script: &[u8]) -> Option<Vec<u8>> {
    let mut i = 0usize;
    let mut last = None;
    while i < script.len() {
        let byte = script[i];
        if (1..=75).contains(&byte) {
            let end = i + 1 + byte as usize;
            if end > script.len() {
                return last;
            }
            last = Some(script[i + 1..end].to_vec());
            i = end;
        } else if byte == 0x4c && i + 2 <= script.len() {
            let n = script[i + 1] as usize;
            let end = i + 2 + n;
            if end > script.len() {
                return last;
            }
            last = Some(script[i + 2..end].to_vec());
            i = end;
        } else if byte == 0x4d && i + 3 <= script.len() {
            let n = u16::from_le_bytes([script[i + 1], script[i + 2]]) as usize;
            let end = i + 3 + n;
            if end > script.len() {
                return last;
            }
            last = Some(script[i + 3..end].to_vec());
            i = end;
        } else {
            i += 1;
        }
    }
    last
}

/// Build the unsigned plan. One input, one output, version 0, submit false.
pub fn silverscript_spend_plan(
    req: SilverscriptSpendRequest,
) -> Result<SilverscriptSpendPlan, String> {
    let entry = req.entry.trim();
    if entry.is_empty()
        || entry.len() > 80
        || !entry
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Err("The entry name is 1 to 80 letters, digits, or underscores.".to_string());
    }
    let tag_hex = unprefix_hex(&req.dispatch_tag_hex);
    if tag_hex.len() != 8 || !tag_hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("The dispatch tag is 8 hex characters.".to_string());
    }
    let tag_raw =
        hex::decode(tag_hex).map_err(|_| "The dispatch tag is 8 hex characters.".to_string())?;
    let mut selector = [0u8; 4];
    selector.copy_from_slice(&tag_raw);
    if req.redeem.is_empty() {
        return Err("The redeem is empty.".to_string());
    }
    if req.redeem.len() > SILVERSCRIPT_REDEEM_MAX {
        return Err("This redeem is past 19966 bytes.".to_string());
    }
    // Match the compiler's dispatch shape on instruction boundaries. A tag
    // inside pushed state or an unrelated constant cannot identify an entry.
    let ops = crate::toccata_oracle::parse_ops(&req.redeem).ok_or("The redeem is truncated.")?;
    let matches = ops
        .windows(4)
        .filter(|ops| {
            ops[0].0 == 0x76
                && ops[1] == (0x04, selector.as_slice())
                && ops[2].0 == 0x87
                && ops[3].0 == 0x63
        })
        .count();
    if matches != 1 {
        return Err("The dispatch tag must identify exactly one entry in this redeem.".to_string());
    }
    if req.output_script.is_empty() || req.output_script.len() > 520 {
        return Err("The output script is one element of at most 520 bytes.".to_string());
    }
    // Both preview routes use this plan. A positive fee also bounds the
    // single output once the input is within the consensus money range.
    if !(1..=MAX_SOMPI).contains(&req.input_amount_sompi) {
        return Err(format!("The input amount must be 1 to {MAX_SOMPI} sompi."));
    }
    if req.output_amount_sompi < DUST_THRESHOLD || req.output_amount_sompi >= req.input_amount_sompi
    {
        return Err(
            "The output amount leaves a fee and stays at or above the dust floor.".to_string(),
        );
    }
    let (min_sequence, min_lock_time) = script_lock_mins(&req.redeem)?;
    if let Some(min) = min_sequence {
        if req.sequence < min {
            return Err("The sequence is below the script.".to_string());
        }
    }
    if let Some(min) = min_lock_time {
        if req.lock_time < min {
            return Err("The lock time is below the script.".to_string());
        }
    }
    let unlock_tail = silverscript_unlock_tail(&req.args, &selector, &req.redeem)?;
    let unsigned_tx = Transaction::new_non_finalized(
        0,
        vec![TransactionInput {
            previous_outpoint: TransactionOutpoint {
                transaction_id: kaspa_hashes::Hash::from_bytes(req.outpoint_id),
                index: req.outpoint_index,
            },
            signature_script: vec![],
            sequence: req.sequence,
            sig_op_count: 1,
        }],
        vec![TransactionOutput {
            value: req.output_amount_sompi,
            script_public_key: ScriptPublicKey::new(0, ScriptVec::from_slice(&req.output_script)),
        }],
        req.lock_time,
        SubnetworkId::from_bytes([0u8; 20]),
        0,
        SPEND_MARKER_PAYLOAD.to_vec(),
    );
    if unsigned_tx.inputs.len() != 1 || unsigned_tx.outputs.len() != 1 || unsigned_tx.version != 0 {
        return Err("This spend is one input and one output.".to_string());
    }
    let entry_utxo = UtxoEntry {
        amount: req.input_amount_sompi,
        script_public_key: p2sh_script_pubkey(&req.redeem),
        block_daa_score: req.block_daa_score,
        is_coinbase: req.is_coinbase,
    };
    let signable = SignableTransaction::with_entries(unsigned_tx.clone(), vec![entry_utxo.clone()]);
    let mut reused = SigHashReusedValues::new();
    let sighash =
        calc_schnorr_signature_hash(&signable.as_verifiable(), 0, SIG_HASH_ALL, &mut reused);
    let mut sighash_bytes = [0u8; 32];
    sighash_bytes.copy_from_slice(&sighash.as_bytes());
    Ok(SilverscriptSpendPlan {
        entry: entry.to_string(),
        version: 0,
        covenant_bound: false,
        submit: false,
        inputs: 1,
        outputs: 1,
        sighash: sighash_bytes,
        unlock_tail,
        selector,
        sequence: req.sequence,
        lock_time: req.lock_time,
        sig_op_count: 1,
        input_amount_sompi: req.input_amount_sompi,
        output_amount_sompi: req.output_amount_sompi,
        payload: SPEND_MARKER_PAYLOAD.to_vec(),
        unsigned_tx,
        entry_utxo,
        min_sequence,
        min_lock_time,
    })
}

/// Prepend one 64-byte signature to the unlock tail.
/// The result is `<signature> <args> <selector> <redeem>`.
/// Checking the signature is the route's job, once a public key is supplied.
/// This does not open a socket and does not submit.
pub fn assemble_silverscript_unlock(tail: &[u8], signature: &[u8]) -> Result<Vec<u8>, String> {
    if signature.len() != 64 {
        return Err("each signature must be a 64-byte BIP340 Schnorr signature".to_string());
    }
    if tail.len() >= 66 && tail[0] == 0x41 && tail.get(65) == Some(&0x01) {
        return Err("this unlock already carries a signature".to_string());
    }
    if tail.len() + 66 > SILVERSCRIPT_SCRIPT_LIMIT {
        return Err("This unlock tail does not fit a signature script.".to_string());
    }
    let mut script = Vec::with_capacity(66 + tail.len());
    script.push(0x41);
    script.extend_from_slice(signature);
    script.push(SIG_HASH_ALL.to_u8());
    script.extend_from_slice(tail);
    Ok(script)
}

fn entry_label(entry: &Value) -> &str {
    entry
        .get("name")
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .trim()
}

fn entry_tag_hex(entry: &Value) -> Result<Option<String>, String> {
    match entry.get("dispatch_tag") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let text = raw.trim();
            if text.is_empty() {
                return Ok(None);
            }
            let text = unprefix_hex(text);
            if text.len() == 8 && text.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                Ok(Some(text.to_ascii_lowercase()))
            } else {
                Err("The dispatch tag is 8 hex characters.".to_string())
            }
        }
        Some(_) => Err("The dispatch tag is 8 hex characters.".to_string()),
    }
}

fn args_for_named_entry(
    entries: &[Value],
    entry_name: &str,
    supplied: &[SilverscriptArg],
) -> Result<(String, Vec<SilverscriptArg>), String> {
    let mut chosen: Option<&Value> = None;
    for entry in entries {
        if entry_label(entry) != entry_name {
            continue;
        }
        if chosen.is_some() {
            return Err("This entry name is repeated.".to_string());
        }
        chosen = Some(entry);
    }
    let Some(entry) = chosen else {
        return Err("This entry is not on the compile.".to_string());
    };
    let Some(tag) = entry_tag_hex(entry)? else {
        return Err("This entry has no dispatch tag.".to_string());
    };
    for other in entries {
        if entry_label(other) == entry_name {
            continue;
        }
        if entry_tag_hex(other)?.as_deref() == Some(tag.as_str()) {
            return Err("This dispatch tag is on more than one entry.".to_string());
        }
    }
    if supplied.iter().any(|arg| arg.type_name.trim() == "sig") {
        return Err("The signature slot belongs to the wallet.".to_string());
    }
    let listed = entry
        .get("args")
        .and_then(Value::as_array)
        .ok_or("The selected entry needs an argument list.")?;
    if listed.len() > 16 {
        return Err("This entry has too many arguments.".to_string());
    }
    let mut expected = Vec::new();
    let mut names = std::collections::HashSet::new();
    for (index, arg) in listed.iter().enumerate() {
        let name = arg
            .get("name")
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .trim();
        let type_name = arg
            .get("type")
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .trim();
        if name.is_empty() || name.len() > 80 {
            return Err("An argument name is 1 to 80 characters.".to_string());
        }
        if !names.insert(name) {
            return Err("An argument name is repeated in this entry.".to_string());
        }
        if arg
            .get("type_name")
            .is_some_and(|alias| alias.as_str().map(str::trim) != Some(type_name))
        {
            return Err("The entry has conflicting argument types.".to_string());
        }
        match type_name {
            // Assembly prepends exactly one wallet signature when requested.
            "sig" if index == 0 => continue,
            "sig" => return Err("Only the first argument can be a wallet signature.".to_string()),
            "int" | "bytes" | "pubkey" | "datasig" => {
                expected.push((name.to_string(), type_name.to_string()))
            }
            _ => return Err("This argument type is not in the unlock tail.".to_string()),
        }
    }
    if supplied.len() != expected.len() {
        return Err("The arguments do not match this entry.".to_string());
    }
    let mut args = Vec::with_capacity(expected.len());
    for (supplied_arg, (name, type_name)) in supplied.iter().zip(&expected) {
        if supplied_arg.name.trim() != name || supplied_arg.type_name.trim() != type_name {
            return Err("The arguments do not match this entry.".to_string());
        }
        args.push(SilverscriptArg {
            name: name.clone(),
            type_name: type_name.clone(),
            value: supplied_arg.value.clone(),
        });
    }
    Ok((tag, args))
}

/// Build the same unsigned plan, with the selector taken from this entry name.
pub fn silverscript_spend_for_entry(
    entries: &[Value],
    mut req: SilverscriptSpendRequest,
) -> Result<SilverscriptSpendPlan, String> {
    let entry_name = req.entry.trim();
    if entry_name.is_empty()
        || entry_name.len() > 80
        || !entry_name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
    {
        return Err("The entry name is 1 to 80 letters, digits, or underscores.".to_string());
    }
    let (tag, args) = args_for_named_entry(entries, entry_name, &req.args)?;
    let given = req.dispatch_tag_hex.trim();
    if !given.is_empty() && !unprefix_hex(given).eq_ignore_ascii_case(&tag) {
        return Err("The dispatch tag is not this entry.".to_string());
    }
    req.entry = entry_name.to_string();
    req.dispatch_tag_hex = tag;
    req.args = args;
    silverscript_spend_plan(req)
}

fn hex_of(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::covenant_builder::NONCUSTODIAL_WALLET_KINDS;
    use kaspa_consensus_core::tx::VerifiableTransaction;
    use kaspa_txscript::{caches::Cache, TxScriptEngine};
    use secp256k1::Keypair;

    fn test_keypair(seed: u8) -> Keypair {
        let sk = [seed.max(1); 32];
        Keypair::from_seckey_slice(secp256k1::SECP256K1, &sk).unwrap()
    }

    fn tools() -> bool {
        let path = std::env::var("COVEX_TOCCATA_EXEC").unwrap_or_default();
        !path.is_empty() && std::path::Path::new(&path).exists()
    }

    fn output_script() -> Vec<u8> {
        let mut script = vec![0x20];
        script.extend_from_slice(&[0x44u8; 32]);
        script.push(0xac);
        script
    }

    /// A compiled lock plans as one input and one output.
    /// The sighash is version 0 and does not carry a covenant binding.
    /// The unlock tail is the arguments, the selector, and the redeem.
    /// The compiled lock kind is accepted on the prepare route. This test does not submit.
    #[test]
    fn silverscript_spend_plan_is_one_input_and_does_not_submit() {
        assert!(
            !NONCUSTODIAL_WALLET_KINDS.contains(&"silverscript"),
            "silverscript stays off the broadcasting wallet list"
        );
        let kp = test_keypair(11);
        let xonly = kp.x_only_public_key().0.serialize();
        let tag = [0xaa, 0xbb, 0xcc, 0xdd];
        let mut redeem = vec![0x76, 0x04];
        redeem.extend_from_slice(&tag);
        redeem.extend_from_slice(&[0x87, 0x63, 0x75, 0x08]);
        redeem.extend_from_slice(&2i64.to_le_bytes());
        redeem.push(0x88);
        redeem.push(0x20);
        redeem.extend_from_slice(&xonly);
        redeem.extend_from_slice(&[0xac, 0x67, 0x6a, 0x68]);

        let req = |amount_out: u64, sequence: u64, lock_time: u64| SilverscriptSpendRequest {
            entry: "pay".into(),
            dispatch_tag_hex: "AABBCCDD".into(),
            redeem: redeem.clone(),
            args: vec![SilverscriptArg {
                name: "n".into(),
                type_name: "int".into(),
                value: "2".into(),
            }],
            outpoint_id: [0x3c; 32],
            outpoint_index: 0,
            input_amount_sompi: 10_000_000,
            output_script: output_script(),
            output_amount_sompi: amount_out,
            sequence,
            lock_time,
            block_daa_score: 1,
            is_coinbase: false,
        };

        let plan = silverscript_spend_plan(req(9_900_000, 0, 0)).expect("plan");
        assert_eq!(plan.entry, "pay");
        assert_eq!(plan.version, 0);
        assert!(!plan.covenant_bound);
        assert!(!plan.submit);
        assert_eq!(plan.inputs, 1);
        assert_eq!(plan.outputs, 1);
        assert_eq!(plan.unsigned_tx.inputs.len(), 1);
        assert_eq!(plan.unsigned_tx.outputs.len(), 1);
        assert!(plan.unsigned_tx.inputs[0].signature_script.is_empty());
        assert_eq!(plan.unsigned_tx.version, 0);
        assert_eq!(plan.payload, SPEND_MARKER_PAYLOAD);
        assert_eq!(plan.selector, tag);
        assert_eq!(plan.sig_op_count, 1);
        assert_eq!(plan.sequence, 0);
        assert_eq!(plan.lock_time, 0);
        assert_eq!(plan.output_amount_sompi, 9_900_000);
        let mut prefix = vec![0x08];
        prefix.extend_from_slice(&2i64.to_le_bytes());
        prefix.push(0x04);
        prefix.extend_from_slice(&tag);
        assert!(plan.unlock_tail.starts_with(&prefix));
        assert!(plan.unlock_tail.ends_with(&redeem));

        let other = silverscript_spend_plan(req(9_800_000, 0, 0)).unwrap();
        assert_ne!(plan.sighash, other.sighash);
        let sequenced = silverscript_spend_plan(req(9_900_000, 7, 0)).unwrap();
        assert_ne!(plan.sighash, sequenced.sighash);
        assert_eq!(sequenced.sequence, 7);
        let locked = silverscript_spend_plan(req(9_900_000, 0, 5)).unwrap();
        assert_ne!(plan.sighash, locked.sighash);
        assert_eq!(locked.lock_time, 5);

        let mut missing = req(9_900_000, 0, 0);
        missing.entry = String::new();
        assert!(silverscript_spend_plan(missing).is_err());
        let mut signed_arg = req(9_900_000, 0, 0);
        signed_arg.args[0].type_name = "sig".into();
        let refused = silverscript_spend_plan(signed_arg).unwrap_err();
        assert!(refused.contains("wallet"), "{refused}");
        let mut other_tag = req(9_900_000, 0, 0);
        other_tag.dispatch_tag_hex = "00112233".into();
        assert!(silverscript_spend_plan(other_tag).is_err());
        let mut no_fee = req(9_900_000, 0, 0);
        no_fee.output_amount_sompi = 10_000_000;
        assert!(silverscript_spend_plan(no_fee).is_err());
        assert!(assemble_silverscript_unlock(&plan.unlock_tail, &[0u8; 63]).is_err());
        let mut forged = vec![0x41];
        forged.extend_from_slice(&[0x11u8; 64]);
        forged.push(0x01);
        assert!(assemble_silverscript_unlock(&forged, &[0x22u8; 64]).is_err());

        let msg = secp256k1::Message::from_digest_slice(&plan.sighash).unwrap();
        let sig = kp.sign_schnorr(msg);
        let script = assemble_silverscript_unlock(&plan.unlock_tail, sig.as_ref()).unwrap();
        assert_eq!(
            &script[..66],
            {
                let mut head = vec![0x41];
                head.extend_from_slice(sig.as_ref());
                head.push(0x01);
                head
            }
            .as_slice()
        );
        assert!(script.ends_with(&redeem));
        check_input_signature(&plan.sighash, &xonly, sig.as_ref()).expect("honest signature");
        let wrong = test_keypair(12);
        let wrong_sig = wrong.sign_schnorr(msg);
        assert!(check_input_signature(&plan.sighash, &xonly, wrong_sig.as_ref()).is_err());

        let entries = vec![UtxoEntry {
            amount: plan.input_amount_sompi,
            script_public_key: p2sh_script_pubkey(&redeem),
            block_daa_score: 1,
            is_coinbase: false,
        }];
        let mut signable =
            SignableTransaction::with_entries(plan.unsigned_tx.clone(), entries.clone());
        let mut reused = SigHashReusedValues::new();
        let before =
            calc_schnorr_signature_hash(&signable.as_verifiable(), 0, SIG_HASH_ALL, &mut reused);
        assert_eq!(before.as_bytes(), plan.sighash);
        signable.tx.inputs[0].signature_script = script;
        let mut reused = SigHashReusedValues::new();
        let after =
            calc_schnorr_signature_hash(&signable.as_verifiable(), 0, SIG_HASH_ALL, &mut reused);
        assert_eq!(before.as_bytes(), after.as_bytes());

        let execute = |signed: &SignableTransaction| {
            let verifiable = signed.as_verifiable();
            let (input, entry) = verifiable.populated_inputs().next().unwrap();
            let mut reused = SigHashReusedValues::new();
            let cache = Cache::new(10_000);
            let mut engine = TxScriptEngine::from_transaction_input(
                &verifiable,
                input,
                0,
                entry,
                &mut reused,
                &cache,
            )
            .unwrap();
            engine.execute()
        };
        execute(&signable).expect("vendored engine accepts the assembled unlock");

        let wrong_script =
            assemble_silverscript_unlock(&plan.unlock_tail, wrong_sig.as_ref()).unwrap();
        let mut wrong_tx = SignableTransaction::with_entries(plan.unsigned_tx.clone(), entries);
        wrong_tx.tx.inputs[0].signature_script = wrong_script;
        assert!(execute(&wrong_tx).is_err());
    }

    #[test]
    fn silverscript_spend_for_entry_uses_that_entrys_selector() {
        let pay = [0xaa, 0xbb, 0xcc, 0xdd];
        let refund = [0x11, 0x22, 0x33, 0x44];
        let mut redeem = vec![0x76, 0x04];
        redeem.extend_from_slice(&pay);
        redeem.extend_from_slice(&[0x87, 0x63, 0x67, 0x76, 0x04]);
        redeem.extend_from_slice(&refund);
        redeem.extend_from_slice(&[0x87, 0x63, 0x68, 0x68]);
        let entries = serde_json::json!([
            {"name": "pay", "dispatch_tag": "aabbccdd", "args": [
                {"name": "s", "type": "sig"},
                {"name": "n", "type": "int"}
            ]},
            {"name": "refund", "dispatch_tag": "11223344", "args": []}
        ]);
        let list = entries.as_array().unwrap();
        let request =
            |entry: &str, tag: &str, args: Vec<SilverscriptArg>| SilverscriptSpendRequest {
                entry: entry.into(),
                dispatch_tag_hex: tag.into(),
                redeem: redeem.clone(),
                args,
                outpoint_id: [0x3c; 32],
                outpoint_index: 0,
                input_amount_sompi: 10_000_000,
                output_script: output_script(),
                output_amount_sompi: 9_900_000,
                sequence: 0,
                lock_time: 0,
                block_daa_score: 1,
                is_coinbase: false,
            };
        let int_arg = SilverscriptArg {
            name: "n".into(),
            type_name: "int".into(),
            value: "2".into(),
        };
        let pay_plan =
            silverscript_spend_for_entry(list, request("pay", "", vec![int_arg.clone()])).unwrap();
        assert_eq!(pay_plan.entry, "pay");
        assert_eq!(pay_plan.selector, pay);
        assert!(!pay_plan.covenant_bound);
        assert!(!pay_plan.submit);
        assert_eq!(pay_plan.inputs, 1);
        assert!(pay_plan.unsigned_tx.inputs[0].signature_script.is_empty());
        let mut pay_prefix = vec![0x08];
        pay_prefix.extend_from_slice(&2i64.to_le_bytes());
        pay_prefix.push(0x04);
        pay_prefix.extend_from_slice(&pay);
        assert!(pay_plan.unlock_tail.starts_with(&pay_prefix));
        assert!(!pay_plan.unlock_tail.starts_with(&[0x41]));

        let refund_plan =
            silverscript_spend_for_entry(list, request("refund", "", vec![])).unwrap();
        assert_eq!(refund_plan.selector, refund);
        assert_ne!(pay_plan.unlock_tail, refund_plan.unlock_tail);
        assert_eq!(pay_plan.sighash, refund_plan.sighash);
        let mut refund_prefix = vec![0x04];
        refund_prefix.extend_from_slice(&refund);
        assert!(refund_plan.unlock_tail.starts_with(&refund_prefix));

        let cased =
            silverscript_spend_for_entry(list, request("pay", "AABBCCDD", vec![int_arg.clone()]))
                .unwrap();
        assert_eq!(cased.selector, pay);
        assert_eq!(cased.sighash, pay_plan.sighash);
        let wrong_tag =
            silverscript_spend_for_entry(list, request("pay", "11223344", vec![int_arg.clone()]))
                .unwrap_err();
        assert!(wrong_tag.contains("not this entry"), "{wrong_tag}");
        assert!(silverscript_spend_for_entry(list, request("settle", "", vec![])).is_err());
        let renamed = SilverscriptArg {
            name: "x".into(),
            type_name: "int".into(),
            value: "2".into(),
        };
        assert!(silverscript_spend_for_entry(list, request("pay", "", vec![renamed])).is_err());
        let sig_value = SilverscriptArg {
            name: "s".into(),
            type_name: "sig".into(),
            value: String::new(),
        };
        assert!(silverscript_spend_for_entry(
            list,
            request("pay", "", vec![sig_value, int_arg.clone()])
        )
        .is_err());

        let repeated = serde_json::json!([
            {"name": "pay", "dispatch_tag": "aabbccdd", "args": [{"name": "n", "type": "int"}]},
            {"name": "pay", "dispatch_tag": "11223344", "args": []}
        ]);
        let err = silverscript_spend_for_entry(
            repeated.as_array().unwrap(),
            request("pay", "", vec![int_arg.clone()]),
        )
        .unwrap_err();
        assert!(err.contains("repeated"), "{err}");

        let shared = serde_json::json!([
            {"name": "pay", "dispatch_tag": "aabbccdd", "args": [{"name": "n", "type": "int"}]},
            {"name": "refund", "dispatch_tag": "AABBCCDD", "args": []}
        ]);
        let err = silverscript_spend_for_entry(
            shared.as_array().unwrap(),
            request("pay", "", vec![int_arg]),
        )
        .unwrap_err();
        assert!(err.contains("more than one entry"), "{err}");
        assert!(!NONCUSTODIAL_WALLET_KINDS.contains(&"silverscript"));
    }

    fn tagged_redeem(tag: [u8; 4], mid: &[u8]) -> Vec<u8> {
        let mut redeem = vec![0x76, 0x04];
        redeem.extend_from_slice(&tag);
        redeem.extend_from_slice(&[0x87, 0x63]);
        redeem.extend_from_slice(mid);
        redeem.extend_from_slice(&[0x67, 0x6a, 0x68]);
        redeem
    }

    fn base_req(redeem: Vec<u8>, sequence: u64, lock_time: u64) -> SilverscriptSpendRequest {
        SilverscriptSpendRequest {
            entry: "pay".into(),
            dispatch_tag_hex: "aabbccdd".into(),
            redeem,
            args: vec![],
            outpoint_id: [0x3c; 32],
            outpoint_index: 0,
            input_amount_sompi: 10_000_000,
            output_script: output_script(),
            output_amount_sompi: 9_900_000,
            sequence,
            lock_time,
            block_daa_score: 1,
            is_coinbase: false,
        }
    }

    #[test]
    fn compiled_amount_bounds_preserve_exact_fee_and_consensus_limit() {
        let prepare = |input, output| {
            let redeem = tagged_redeem([0xaa, 0xbb, 0xcc, 0xdd], &[0x75, 0x51]);
            let mut req = base_req(redeem, 0, 0);
            req.input_amount_sompi = input;
            req.output_amount_sompi = output;
            silverscript_spend_plan(req)
        };
        for (input, output) in [
            (DUST_THRESHOLD + 1, DUST_THRESHOLD),
            (MAX_SOMPI, MAX_SOMPI - 1),
        ] {
            let plan = prepare(input, output).expect("one sompi fee");
            assert_eq!(plan.entry_utxo.amount, input);
            assert_eq!(plan.unsigned_tx.outputs[0].value, output);
            assert_eq!(plan.input_amount_sompi - plan.output_amount_sompi, 1);
        }
        for (input, output) in [
            (0, DUST_THRESHOLD),
            (DUST_THRESHOLD + 1, DUST_THRESHOLD - 1),
            (MAX_SOMPI, MAX_SOMPI),
            (MAX_SOMPI - 1, MAX_SOMPI),
            (MAX_SOMPI + 1, DUST_THRESHOLD),
            (MAX_SOMPI + 1, MAX_SOMPI),
            (u64::MAX, u64::MAX - 1),
        ] {
            assert!(prepare(input, output).is_err(), "{input} -> {output}");
        }
    }

    #[tokio::test]
    async fn compiled_amount_bounds_refuse_before_a_digest_or_meter_reply() {
        let destination = kaspa_addresses::Address::new(
            kaspa_addresses::Prefix::Mainnet,
            kaspa_addresses::Version::PubKey,
            &[0x44; 32],
        );
        let body = json!({
            "entry":"pay", "dispatch_tag":"aabbccdd",
            "input_amount":MAX_SOMPI + 1, "output_amount":DUST_THRESHOLD,
            "outpoint_hex":"1a".repeat(32), "outpoint_index":7,
            "output_script_hex":hex::encode(kaspa_txscript::pay_to_address_script(&destination).script()),
            "entries":[{"name":"pay", "dispatch_tag":"aabbccdd",
                        "args":[{"name":"sig", "type":"sig"}]}]
        });
        let mut direct = body.clone();
        direct["redeem_hex"] = json!("7604aabbccdd87637551676a68");
        let mut wallet = body;
        wallet["redeem_script_hex"] = direct["redeem_hex"].clone();
        wallet["redeem_kind"] = json!("compiled");
        wallet["deploy_tx_id"] = direct["outpoint_hex"].clone();
        wallet["destination_addr"] = json!(destination.to_string());
        let mut valid = direct.clone();
        valid["input_amount"] = json!(MAX_SOMPI);
        valid["output_amount"] = json!(MAX_SOMPI - 1);
        let preview = prepare_compiled(&serde_json::from_value(valid).unwrap()).await;
        assert_eq!(preview["success"], true, "{preview}");
        assert_eq!(preview["input_amount"].as_u64(), Some(MAX_SOMPI));
        assert_eq!(preview["output_amount"].as_u64(), Some(MAX_SOMPI - 1));
        assert_eq!(preview["compute_budget_verified"], false);
        for result in [
            prepare_compiled(&serde_json::from_value(direct).unwrap()).await,
            prepare_from_wallet_request(&serde_json::from_value(wallet).unwrap()).await,
        ] {
            assert_eq!(result["success"], false, "{result}");
            assert!(result["reason"].as_str().unwrap().contains("sompi"));
            for flag in ["submit", "submitted", "broadcast", "exec_verified"] {
                assert_eq!(result[flag], false);
            }
            for key in [
                "sighash",
                "unlock_tail_hex",
                "compute_budget",
                "script_units",
            ] {
                assert!(result[key].is_null());
            }
        }
    }

    #[test]
    fn selector_requires_one_instruction_aligned_dispatch_branch() {
        let good = tagged_redeem([0xaa, 0xbb, 0xcc, 0xdd], &[0x51]);
        let prepare = |redeem| silverscript_spend_plan(base_req(redeem, 0, 0));
        assert!(prepare(good.clone()).is_ok());
        let mut stateful = vec![0x02, 0x11, 0x22, 0x75];
        stateful.extend(&good);
        assert!(prepare(stateful).is_ok());
        assert!(prepare(vec![4, 0xaa, 0xbb, 0xcc, 0xdd, 0x75, 0x51]).is_err());
        for mut pushed in [
            vec![8],
            vec![0x4c, 8],
            vec![0x4d, 8, 0],
            vec![0x4e, 8, 0, 0, 0],
        ] {
            pushed.extend_from_slice(&good[..8]);
            pushed.extend([0x75, 0x51]);
            assert!(prepare(pushed).is_err());
        }
        let mut duplicate = good.clone();
        duplicate.extend(good);
        assert!(prepare(duplicate).is_err());
    }

    #[test]
    fn hex_prefixes_are_optional_but_never_repeat_or_replace_a_value() {
        let request = |tag: &str| {
            let mut req = base_req(tagged_redeem([0xaa, 0xbb, 0xcc, 0xdd], &[0x51]), 0, 0);
            req.dispatch_tag_hex = tag.to_string();
            req
        };
        let entry = |tag: &str| json!({"name":"pay", "dispatch_tag":tag, "args":[]});
        for prefix in ["", "0x", "0X"] {
            let good = format!(" {prefix}AaBbCcDd ");
            assert_eq!(
                parse_even_hex(&good, "hex").unwrap(),
                [0xaa, 0xbb, 0xcc, 0xdd]
            );
            assert!(silverscript_spend_plan(request(&good)).is_ok());
            assert!(silverscript_spend_for_entry(&[entry(&good)], request("")).is_ok());
            assert!(silverscript_spend_for_entry(&[entry("aabbccdd")], request(&good)).is_ok());
        }
        for bad in [
            "0x",
            "0X",
            "0x0xaabbccdd",
            "0X0Xaabbccdd",
            "0x0Xaabbccdd",
            "0X0xaabbccdd",
        ] {
            assert!(parse_even_hex(bad, "hex").is_err(), "{bad}");
            assert!(silverscript_spend_plan(request(bad)).is_err(), "{bad}");
            assert!(silverscript_spend_for_entry(&[entry(bad)], request("")).is_err());
            assert!(silverscript_spend_for_entry(&[entry("aabbccdd")], request(bad)).is_err());
        }
    }

    #[test]
    fn selected_entry_requires_an_unambiguous_argument_and_wallet_slot_schema() {
        let schema = |args: Value| json!({"name":"pay", "dispatch_tag":"aabbccdd", "args":args});
        let check = |entry| args_for_named_entry(&[entry], "pay", &[]);
        let sig = json!({"name":"s", "type":"sig"});
        assert!(check(schema(json!([]))).is_ok());
        assert!(check(schema(json!([sig]))).is_ok());
        for malformed in [
            json!({"name":"pay","dispatch_tag":"aabbccdd"}),
            schema(Value::Null),
            schema(json!("sig")),
            schema(json!({})),
            schema(json!([sig, {"name":"second", "type":"sig"}])),
            schema(json!([{"name":"s", "type":"sig", "type_name":"bytes"}])),
        ] {
            assert!(check(malformed.clone()).is_err(), "{malformed}");
        }
        let n = json!({"name":"n", "type":"int"});
        let arg = SilverscriptArg {
            name: "n".into(),
            type_name: "int".into(),
            value: "1".into(),
        };
        let args = std::slice::from_ref(&arg);
        assert!(args_for_named_entry(&[schema(json!([sig, n]))], "pay", args).is_ok());
        assert!(args_for_named_entry(&[schema(json!([n, sig]))], "pay", args).is_err());
        assert!(args_for_named_entry(
            &[schema(json!([{"name":" n ", "type":"sig"}, n]))],
            "pay",
            args
        )
        .is_err());
        assert!(
            args_for_named_entry(&[schema(json!([n, n]))], "pay", &[arg.clone(), arg]).is_err()
        );
    }

    #[test]
    fn unexpected_input_signature_keys_do_not_deserialize_as_unsigned_inputs() {
        let input = |row| serde_json::from_value::<InputSignature>(row);
        assert!(input(json!({"pubkey_hex":"11", "signature_hex":"22"})).is_ok());
        for malformed in [
            json!({"signature":"22"}),
            json!({"signatureHex":"22", "pubkey_hex":"11"}),
            json!({"pubkey":"11", "signature_hex":"22"}),
            json!({"signature_hex":"22", "index":1}),
        ] {
            assert!(input(malformed.clone()).is_err(), "{malformed}");
        }
    }

    /// A sequence or lock time below the script is refused. The value that
    /// meets the script is covered by the sighash.
    #[test]
    fn a_sequence_or_lock_time_below_the_script_is_refused() {
        let tag = [0xaa, 0xbb, 0xcc, 0xdd];
        let mut csv = vec![0x08];
        csv.extend_from_slice(&100u64.to_le_bytes());
        csv.extend_from_slice(&[OpCheckSequenceVerify, 0x75, 0x51]);
        let csv_redeem = tagged_redeem(tag, &csv);
        let low = silverscript_spend_plan(base_req(csv_redeem.clone(), 99, 0)).unwrap_err();
        assert!(low.contains("sequence is below the script"), "{low}");
        let ok = silverscript_spend_plan(base_req(csv_redeem, 100, 0)).expect("sequence 100");
        assert_eq!(ok.sequence, 100);
        assert_eq!(ok.min_sequence, Some(100));
        assert_eq!(ok.unsigned_tx.inputs[0].sequence, 100);
        let higher = silverscript_spend_plan(base_req(
            tagged_redeem(tag, &{
                let mut mid = vec![0x08];
                mid.extend_from_slice(&100u64.to_le_bytes());
                mid.extend_from_slice(&[OpCheckSequenceVerify, 0x75, 0x51]);
                mid
            }),
            101,
            0,
        ))
        .expect("sequence 101");
        assert_ne!(ok.sighash, higher.sighash);

        let mut cltv = vec![0x08];
        cltv.extend_from_slice(&50u64.to_le_bytes());
        cltv.extend_from_slice(&[OpCheckLockTimeVerify, 0x75, 0x51]);
        let cltv_redeem = tagged_redeem(tag, &cltv);
        let early = silverscript_spend_plan(base_req(cltv_redeem.clone(), 0, 49)).unwrap_err();
        assert!(early.contains("lock time is below the script"), "{early}");
        let locked = silverscript_spend_plan(base_req(cltv_redeem, 0, 50)).expect("lock time 50");
        assert_eq!(locked.lock_time, 50);
        assert_eq!(locked.min_lock_time, Some(50));
        assert_eq!(locked.unsigned_tx.lock_time, 50);
        let later = silverscript_spend_plan(base_req(
            tagged_redeem(tag, &{
                let mut mid = vec![0x08];
                mid.extend_from_slice(&50u64.to_le_bytes());
                mid.extend_from_slice(&[OpCheckLockTimeVerify, 0x75, 0x51]);
                mid
            }),
            0,
            51,
        ))
        .expect("lock time 51");
        assert_ne!(locked.sighash, later.sighash);
        assert!(!ok.submit);
        assert!(!locked.submit);
    }

    #[test]
    fn only_a_complete_engine_estimate_can_supply_cost_and_warning() {
        let control = json!({
            "script_units": 35, "compute_budget": 0, "compute_budget_max": 65535,
            "sig_ops_warning": false, "used_sig_ops": 0, "scanned_sig_ops": 0
        });
        let decode = |row: &Value| read_estimate(&serde_json::to_vec(row).unwrap());
        assert_eq!(decode(&control).unwrap().compute_budget, 0);
        for key in [
            "compute_budget",
            "script_units",
            "compute_budget_max",
            "sig_ops_warning",
        ] {
            let mut row = control.clone();
            row.as_object_mut().unwrap().remove(key);
            assert!(decode(&row).is_err(), "missing {key}");
        }
        for (key, wrong) in [
            ("compute_budget", json!(65536)),
            ("compute_budget", json!(-1)),
            ("compute_budget", json!(0.0)),
            ("compute_budget_max", json!(1)),
            ("script_units", json!("35")),
            ("sig_ops_warning", json!(0)),
        ] {
            let mut row = control.clone();
            row[key] = wrong;
            assert!(decode(&row).is_err(), "invalid {key}");
        }
        let mut upper = control;
        upper["compute_budget"] = json!(65535);
        assert_eq!(decode(&upper).unwrap().compute_budget, u16::MAX);
        assert!(read_estimate(br#"{"compute_budget":0,"compute_budget":1,"compute_budget_max":65535,"script_units":35,"sig_ops_warning":false}"#).is_err());
    }

    #[tokio::test]
    async fn caller_budget_cannot_replace_a_failed_engine_measurement() {
        let tagged = tagged_redeem([0xaa, 0xbb, 0xcc, 0xdd], &[0x51]);
        let mut plan = silverscript_spend_plan(base_req(tagged, 0, 0)).expect("plan");
        // The pushed redeem contains an incomplete PUSHDATA1. The native
        // estimator refuses it, even if a caller provides the maximum budget.
        plan.unlock_tail = vec![1, 0x4c];
        let unknown = plan_to_json(&plan, &[], None, None)
            .await
            .expect("unsigned preview");
        assert!(unknown["script_units"].is_null());
        assert_eq!(unknown["compute_budget_verified"], false);
        assert!(unknown["reason"].as_str().unwrap().contains("Preview only"));
        assert!(unknown["compute_budget"].is_null());
        assert!(plan_to_json(&plan, &[], Some(u16::MAX), None)
            .await
            .is_err());
        plan.outputs += 1;
        assert!(plan_to_json(&plan, &[], None, None).await.is_err());
    }

    /// The compute budget follows the script cost, is at least that cost,
    /// and is at most 65535.
    #[tokio::test]
    async fn the_compute_budget_follows_the_script_cost_and_stays_at_most_65535() {
        if !tools() {
            eprintln!("skipping: COVEX_TOCCATA_EXEC is not set");
            return;
        }
        let true_est = engine_estimate(&[0x51], &[]).expect("OP_TRUE");
        assert_eq!(true_est.compute_budget, 0);
        assert!(true_est.script_units <= 9_999);
        assert!(true_est.compute_budget <= COMPUTE_BUDGET_MAX);

        // The 5000-byte hash case from the engine estimator, built by hand
        // because the vendored ScriptBuilder caps a push at 520 bytes.
        let mut satisfier = vec![0x4d, 0x88, 0x13];
        satisfier.extend(std::iter::repeat(0x11u8).take(5_000));
        let redeem = vec![
            kaspa_txscript::opcodes::codes::OpBlake2b,
            kaspa_txscript::opcodes::codes::OpDrop,
            kaspa_txscript::opcodes::codes::OpTrue,
        ];
        let hashed = engine_estimate(&redeem, &satisfier).expect("hash");
        assert_eq!(hashed.compute_budget, 1, "units {}", hashed.script_units);
        assert!(hashed.script_units > 9_999);
        assert!(hashed.compute_budget <= COMPUTE_BUDGET_MAX);

        let tag = [0xaa, 0xbb, 0xcc, 0xdd];
        let redeem = tagged_redeem(tag, &[0x51]);
        let plan = silverscript_spend_plan(base_req(redeem.clone(), 0, 0)).expect("plan");
        let body = plan_to_json(&plan, &[(None, None)], None, None)
            .await
            .expect("json");
        assert_eq!(body["success"], true, "{body}");
        assert_eq!(body["lock_kind"], "silverscript");
        assert_eq!(body["submit"], false);
        assert_eq!(body["submitted"], false);
        assert_eq!(body["broadcast"], false);
        assert_eq!(body["exec_verified"], false);
        assert_eq!(body["compute_budget_max"], 65535);
        if body["compute_budget"].is_number() {
            let budget = body["compute_budget"].as_u64().unwrap();
            assert!(budget <= 65535);
        }
        let low = plan_to_json(&plan, &[(None, None)], Some(0), None).await;
        // A covering budget of 0 is allowed when the script cost is 0.
        // A requested budget of 0 against a hash script (cost 1) is refused
        // above. The largest representable ceiling does not raise an OP_TRUE estimate.
        let huge = plan_to_json(&plan, &[(None, None)], Some(COMPUTE_BUDGET_MAX), None).await;
        if body["compute_budget"].as_u64() == Some(0) {
            assert!(low.is_ok());
            assert!(huge.is_ok());
        }
        let _ = low;
    }

    #[tokio::test]
    async fn no_wallet_entries_require_a_complete_replay_and_never_ask_for_a_signature() {
        let template = json!({
            "redeem_hex": "7604aabbccdd87637551676a68", "dispatch_tag": "aabbccdd",
            "entry": "pay", "outpoint_hex": "11".repeat(32),
            "input_amount": 2000000, "output_script_hex": "51", "output_amount": 1000000,
            "entries":[{"name":"pay", "dispatch_tag":"aabbccdd", "args":[]}]
        });
        let prepare =
            |row| async move { prepare_compiled(&serde_json::from_value(row).unwrap()).await };
        let mut malformed = template.clone();
        malformed["signature"] = json!("invalid");
        assert!(serde_json::from_value::<PrepareCompiledRequest>(malformed).is_err());
        let success = prepare(template.clone()).await;
        assert_eq!(success["success"], true, "{success}");
        assert_eq!(success["signature_slot"], false);
        assert!(success["complete_signature_script_hex"].is_string());
        assert_eq!(success["compute_source"], "transaction_replay");
        assert_eq!(success["compute_budget_verified"], true);
        assert_eq!(success["broadcast"], false);
        assert!(!success["reason"]
            .as_str()
            .unwrap()
            .to_lowercase()
            .contains("sign"));
        let mut false_branch = template.clone();
        false_branch["redeem_hex"] = json!("7604aabbccdd87637500676a68");
        let refused = prepare(false_branch).await;
        assert_eq!(refused["success"], false, "{refused}");
        assert!(refused["complete_signature_script_hex"].is_null());
        let mut pending = template;
        pending["entries"][0]["args"] = json!([{"name":"sig", "type":"sig"}]);
        let waiting = prepare(pending).await;
        assert_eq!(waiting["signature_slot"], true);
        assert_eq!(waiting["compute_budget_verified"], false);
        assert!(waiting["complete_signature_script_hex"].is_null());
        assert!(waiting["script_units"].is_null());
    }

    #[tokio::test]
    async fn supplied_input_material_cannot_silently_become_an_unsigned_preview() {
        let template = json!({
            "redeem_hex": "7604aabbccdd87637551676a68", "dispatch_tag": "aabbccdd",
            "entry": "pay", "outpoint_hex": "11".repeat(32),
            "input_amount": 2000000, "output_script_hex": "51", "output_amount": 1000000,
        });
        let prepare =
            |row| async move { prepare_compiled(&serde_json::from_value(row).unwrap()).await };
        assert_eq!(prepare(template.clone()).await["success"], true);
        let mut accepted = vec![];
        for extra in [
            json!({"signature_hex": "xyz"}),
            json!({"signature_hex": ""}),
            json!({"pubkey_hex": "abc"}),
            json!({"inputs":[{"signature_hex":"gg"}]}),
            json!({"inputs":[]}),
            json!({"inputs":[{},{}]}),
            json!({"signature_hex":"00".repeat(64), "inputs":[{}]}),
            json!({"pubkey_hex":"00".repeat(32), "inputs":[{}]}),
        ] {
            let mut row = template.clone();
            row.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            let result = prepare(row).await;
            if result["success"] != false
                || result["submit"] != false
                || result["broadcast"] != false
            {
                accepted.push(extra);
            }
        }
        assert!(accepted.is_empty(), "invalid inputs accepted: {accepted:?}");
    }

    #[tokio::test]
    async fn the_prepare_route_accepts_a_compiled_lock_and_checks_the_signature() {
        let kp = test_keypair(11);
        let xonly = kp.x_only_public_key().0.serialize();
        let tag = [0xaa, 0xbb, 0xcc, 0xdd];
        let mut redeem = vec![0x76, 0x04];
        redeem.extend_from_slice(&tag);
        redeem.extend_from_slice(&[0x87, 0x63, 0x75, 0x08]);
        redeem.extend_from_slice(&2i64.to_le_bytes());
        redeem.push(0x88);
        redeem.push(0x20);
        redeem.extend_from_slice(&xonly);
        redeem.extend_from_slice(&[0xac, 0x67, 0x6a, 0x68]);
        let req = PrepareCompiledRequest {
            redeem_hex: hex_of(&redeem),
            entry: "pay".into(),
            dispatch_tag: "AABBCCDD".into(),
            args: vec![SilverscriptArg {
                name: "n".into(),
                type_name: "int".into(),
                value: "2".into(),
            }],
            entries: None,
            outpoint_hex: "3c".repeat(32),
            outpoint_index: 0,
            input_amount: 10_000_000,
            output_script_hex: hex_of(&output_script()),
            output_amount: 9_900_000,
            sequence: 0,
            lock_time: 0,
            block_daa_score: Some(1),
            pubkey_hex: None,
            signature_hex: None,
            inputs: None,
            compute_budget: None,
            koracle: None,
        };
        let unsigned = prepare_compiled(&req).await;
        assert_eq!(unsigned["success"], true, "{unsigned}");
        assert_eq!(unsigned["lock_kind"], "silverscript");
        assert_eq!(unsigned["submit"], false);
        assert_eq!(unsigned["submitted"], false);
        assert_eq!(unsigned["broadcast"], false);
        assert_eq!(unsigned["exec_verified"], false);
        assert!(unsigned["signature_script_hex"].is_null());
        let sighash = unsigned["sighash"].as_str().unwrap();
        let msg = secp256k1::Message::from_digest_slice(&hex::decode(sighash).unwrap()).unwrap();
        let sig = kp.sign_schnorr(msg);
        let mut signed = req;
        signed.pubkey_hex = Some(hex_of(&xonly));
        signed.signature_hex = Some(hex_of(sig.as_ref()));
        let body = prepare_compiled(&signed).await;
        assert_eq!(body["success"], true, "{body}");
        assert!(body["signature_script_hex"]
            .as_str()
            .unwrap()
            .starts_with("41"));
        assert_eq!(body["sighash"], unsigned["sighash"]);
        assert_eq!(body["compute_source"], "transaction_replay");
        assert_eq!(body["compute_budget_verified"], true);
        let measured = body["script_units"].as_u64().unwrap();
        assert!((100_000..=109_999).contains(&measured));
        assert_eq!(body["compute_budget"], 10);
        assert_eq!(body["broadcast"], false);
        assert_eq!(body["submitted"], false);
        signed.compute_budget = Some(9);
        let under = prepare_compiled(&signed).await;
        assert_eq!(under["success"], false);
        assert!(under["reason"].as_str().unwrap().contains("below"));
        signed.compute_budget = Some(10);
        assert_eq!(prepare_compiled(&signed).await["success"], true);
        // Same valid transaction signature, wrong public key for the script.
        // The key supplied by the request verifies the signature but the exact
        // witness cannot satisfy the redeem. No ceiling can make it valid.
        let other = test_keypair(12);
        signed.signature_hex = Some(hex_of(other.sign_schnorr(msg).as_ref()));
        signed.pubkey_hex = Some(hex_of(&other.x_only_public_key().0.serialize()));
        signed.compute_budget = Some(u16::MAX);
        let rejected = prepare_compiled(&signed).await;
        assert_eq!(rejected["success"], false, "{rejected}");
        assert!(rejected["signature_script_hex"].is_null());
        signed.pubkey_hex = Some(hex_of(&xonly));
        let mut wrong = signed;
        let bad = test_keypair(12).sign_schnorr(msg);
        wrong.signature_hex = Some(hex_of(bad.as_ref()));
        let refused = prepare_compiled(&wrong).await;
        assert_eq!(refused["success"], false, "{refused}");
        assert_eq!(refused["submit"], false);
        let reason = refused["reason"].as_str().unwrap_or("");
        assert!(
            reason.contains("signature") || reason.contains("input"),
            "{reason}"
        );
    }
}

/// KX2: the propose entry of the KAS price event takes an outside Koracle
/// signature as an argument. The fixture is the signature script of mainnet
/// transaction 4283adae149ecacb63fae10325d44a2d81ba127f04f18157635461908badfb26,
/// which the node accepted for round 4442.
#[cfg(all(test, covex_private_sources))]
mod kx2_tests {
    use super::*;

    const ONCHAIN: &str = include_str!("../tests/fixtures/kx2_price_event_propose_sigscript.hex");
    const SIG: &str = "3f9d0c06f88007b83acf53740267d324a243482540c9f025be580ca2d76ca344e1c08979679662d8965848e04a39d807218a634b4360ccf959deddee6e3670bd";

    fn round() -> KoracleRound {
        KoracleRound {
            price_e8: 2766000,
            conf_e8: 2500,
            ts: 1795461528,
            round: 4442,
            signature: SIG.into(),
            pubkey: None,
        }
    }

    fn arg(name: &str, t: &str, value: String) -> SilverscriptArg {
        SilverscriptArg {
            name: name.into(),
            type_name: t.into(),
            value,
        }
    }

    fn dec(n: u64) -> String {
        hex_of(n.to_string().as_bytes())
    }

    fn request(
        args: Vec<SilverscriptArg>,
        koracle: Option<KoracleRound>,
    ) -> PrepareCompiledRequest {
        let onchain = hex::decode(ONCHAIN.trim()).unwrap();
        let redeem = last_push(&onchain).expect("redeem push");
        let redeem_push = p2sh_sigscript(redeem.clone(), Vec::new()).unwrap();
        let before = &onchain[..onchain.len() - redeem_push.len()];
        let tag = hex_of(&before[before.len() - 4..]);
        let entries = vec![json!({
            "name": "propose",
            "dispatch_tag": tag,
            "args": [
                {"name": "price_s", "type": "bytes"},
                {"name": "conf_s", "type": "bytes"},
                {"name": "ts_s", "type": "bytes"},
                {"name": "round_s", "type": "bytes"},
                {"name": "rs", "type": "datasig"}
            ]
        })];
        PrepareCompiledRequest {
            redeem_hex: hex_of(&redeem),
            entry: "propose".into(),
            dispatch_tag: tag,
            args,
            entries: Some(entries),
            outpoint_hex: "c3b1f7b45b1db65105b4a822e601953d0d19b26fc7c6a89505c8b6b28f76d6df".into(),
            outpoint_index: 0,
            input_amount: 328_000_000,
            output_script_hex: "aa20".to_string() + &"11".repeat(32) + "87",
            output_amount: 326_000_000,
            sequence: 0,
            lock_time: 0,
            block_daa_score: Some(600_409_900),
            pubkey_hex: None,
            signature_hex: None,
            inputs: None,
            compute_budget: Some(15),
            koracle,
        }
    }

    fn good_args() -> Vec<SilverscriptArg> {
        vec![
            arg("price_s", "bytes", dec(2766000)),
            arg("conf_s", "bytes", dec(2500)),
            arg("ts_s", "bytes", dec(1795461528)),
            arg("round_s", "bytes", dec(4442)),
            arg("rs", "datasig", SIG.into()),
        ]
    }

    #[test]
    fn koracle_round_4442_verifies() {
        let body = check_koracle_round(&round(), &good_args()).unwrap();
        assert_eq!(body["verified"], true);
        assert_eq!(
            body["message"],
            "koracle-price:v2:KAS-USD:2766000:2500:1795461528:4442"
        );
    }

    #[tokio::test]
    async fn propose_with_the_koracle_datasig_rebuilds_the_mainnet_signature_script() {
        let body = prepare_compiled(&request(good_args(), Some(round()))).await;
        assert_eq!(body["success"], true, "{body}");
        assert_eq!(body["koracle"]["verified"], true);
        assert_eq!(body["signature_slot"], false);
        assert_eq!(body["submit"], false);
        assert_eq!(body["broadcast"], false);
        let unlock = body["unlock_tail_hex"].as_str().unwrap();
        assert_eq!(unlock, ONCHAIN.trim());
        assert_eq!(
            body["complete_signature_script_hex"].as_str().unwrap(),
            ONCHAIN.trim()
        );
        // Without the round object the datasig still passes as an entry argument.
        let plain = prepare_compiled(&request(good_args(), None)).await;
        assert_eq!(plain["success"], true, "{plain}");
        assert!(plain.get("koracle").is_none());
    }

    #[tokio::test]
    async fn a_changed_digit_or_a_foreign_signature_is_refused() {
        let mut tampered = round();
        tampered.price_e8 += 1;
        let body = prepare_compiled(&request(good_args(), Some(tampered))).await;
        assert_eq!(body["success"], false);
        assert!(body["reason"]
            .as_str()
            .unwrap()
            .contains("does not match this round"));

        let mut args = good_args();
        args[0] = arg("price_s", "bytes", dec(2766001));
        let body = prepare_compiled(&request(args, Some(round()))).await;
        assert_eq!(body["success"], false);
        assert!(body["reason"].as_str().unwrap().contains("price_s"));

        let mut args = good_args();
        args[4] = arg("rs", "datasig", "00".repeat(64));
        let body = prepare_compiled(&request(args, Some(round()))).await;
        assert_eq!(body["success"], false);

        let mut args = good_args();
        args[4] = arg("rs", "datasig", "00".repeat(63));
        let body = prepare_compiled(&request(args, None)).await;
        assert_eq!(body["success"], false);
        assert!(
            body["reason"].as_str().unwrap().contains("64 bytes"),
            "{body}"
        );

        let mut args = good_args();
        args[4] = arg("rs", "sig", SIG.into());
        let body = prepare_compiled(&request(args, None)).await;
        assert_eq!(body["success"], false);
    }
}

/// Koracle key list (koracle-keys:v1): a round verifies under any accepted
/// Koracle key, and a named key must itself be accepted.
#[cfg(test)]
mod koracle_keys_round_tests {
    use super::*;

    // Archiver design vector, signed by 579fc9cd...83f2ac.
    const SIG: &str = "9c317bea2cb1c806ca1973c6aebd41bc7d607dd2ec7fbce06449da9f43367ff4807211e6572b6316718bbd5eefe63d36ebd0ea325c7d9452e996968df5fa074d";

    fn round(pubkey: Option<&str>) -> KoracleRound {
        KoracleRound {
            price_e8: 2822000,
            conf_e8: 2943,
            ts: 1795446605,
            round: 4296,
            signature: SIG.into(),
            pubkey: pubkey.map(str::to_string),
        }
    }

    fn args() -> Vec<SilverscriptArg> {
        let d = |n: u64| hex_of(n.to_string().as_bytes());
        vec![
            SilverscriptArg {
                name: "price_s".into(),
                type_name: "bytes".into(),
                value: d(2822000),
            },
            SilverscriptArg {
                name: "conf_s".into(),
                type_name: "bytes".into(),
                value: d(2943),
            },
            SilverscriptArg {
                name: "ts_s".into(),
                type_name: "bytes".into(),
                value: d(1795446605),
            },
            SilverscriptArg {
                name: "round_s".into(),
                type_name: "bytes".into(),
                value: d(4296),
            },
            SilverscriptArg {
                name: "rs".into(),
                type_name: "datasig".into(),
                value: SIG.into(),
            },
        ]
    }

    async fn assert_round_refusal(r: KoracleRound, args: Vec<SilverscriptArg>, reason: &str) {
        let request: PrepareCompiledRequest = serde_json::from_value(json!({
            "redeem_hex": "51", "entry": "propose", "outpoint_hex": "11".repeat(32),
            "input_amount": 2000000, "output_script_hex": "51", "output_amount": 1000000,
            "args": args.iter().map(|arg| json!({
                "name":arg.name, "type":arg.type_name, "value":arg.value,
            })).collect::<Vec<_>>(),
            "koracle": {
                "price_e8":r.price_e8, "conf_e8":r.conf_e8, "ts":r.ts, "round":r.round,
                "signature":r.signature, "pubkey":r.pubkey,
            }
        }))
        .unwrap();
        let reply = prepare_compiled(&request).await;
        assert_eq!(
            reply,
            json!({
                "success":false, "submit":false, "submitted":false, "broadcast":false,
                "exec_verified":false, "lock_kind":"silverscript", "reason":reason,
            })
        );
        assert!(!reply["reason"]
            .as_str()
            .unwrap()
            .to_ascii_lowercase()
            .contains("koracle"));
    }

    #[tokio::test]
    async fn public_diagnostic_refuses_unaccepted_keys_and_bad_round_signatures() {
        assert_round_refusal(
            round(Some(&"11".repeat(32))),
            args(),
            "The price feed key is neither active nor within its grace period.",
        )
        .await;
        for signature in ["invalid".to_string(), "00".repeat(63), "00".repeat(65)] {
            let mut r = round(None);
            r.signature = signature;
            assert_round_refusal(
                r,
                args(),
                "The price round signature must be 64 bytes encoded as hex.",
            )
            .await;
        }
        let mut r = round(None);
        r.price_e8 += 1;
        assert_round_refusal(r, args(), "The signature does not match this price round.").await;
    }

    #[tokio::test]
    async fn public_diagnostic_identifies_mismatched_round_arguments() {
        for index in 0..4 {
            let mut a = args();
            let reason = format!("{} does not match this signed price round.", a[index].name);
            a[index].value = hex_of(b"0");
            assert_round_refusal(round(None), a, &reason).await;
        }
        let mut a = args();
        a[4].value = "00".repeat(64);
        assert_round_refusal(
            round(None),
            a.clone(),
            "rs must carry the signature for this price round.",
        )
        .await;
        a.pop();
        assert_round_refusal(
            round(None),
            a,
            "No datasig argument carries the signature for this price round.",
        )
        .await;
    }

    #[test]
    fn round_verifies_with_no_named_key_against_the_accepted_keys() {
        let body = check_koracle_round(&round(None), &args()).unwrap();
        assert_eq!(body["verified"], true);
        assert_eq!(body["pubkey"], KORACLE_PUBKEY_HEX);
        assert_eq!(
            body["message"],
            "koracle-price:v2:KAS-USD:2822000:2943:1795446605:4296"
        );
    }

    #[test]
    fn round_verifies_with_the_published_key_named_in_any_case() {
        let body =
            check_koracle_round(&round(Some(&KORACLE_PUBKEY_HEX.to_uppercase())), &args()).unwrap();
        assert_eq!(body["pubkey"], KORACLE_PUBKEY_HEX);
    }

    #[test]
    fn a_named_key_koracle_does_not_publish_is_refused() {
        let err = check_koracle_round(&round(Some(&"11".repeat(32))), &args()).unwrap_err();
        assert_eq!(
            err,
            "The price feed key is neither active nor within its grace period."
        );
    }

    #[test]
    fn a_changed_round_is_still_refused() {
        let mut r = round(None);
        r.price_e8 += 1;
        let mut a = args();
        a[0].value = hex_of((2822001u64).to_string().as_bytes());
        assert!(check_koracle_round(&r, &a).is_err());
    }
}
