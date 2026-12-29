//! Named-attestor parimutuel markets.
//!
//! Historical named-attestor parimutuel markets and buyer-owned CSV recovery.
//!
//! New joins, freezes, ticket funding, and settlement broadcasts are fail-closed on mainnet.
//! The current covenant does not bind every settlement input to a funded roster ticket, so old
//! locked tickets remain visible for buyer-signed refunds while automatic settlement stays off.

use crate::covenant_builder::{blake2b256, client_for_network, prefix_for_network};
use crate::db::Db;
use crate::parimutuel_script::{
    checked_stakes_sum, payouts, redeem_parimutuel_bid, settle_satisfier, sort_legs,
    validate_params, Leg, ParimutuelParams, DEFAULT_CSV_DAA, DEFAULT_FEE_BPS, DEFAULT_TX_FEE_SOMPI,
    MAX_LEGS,
};
use axum::extract::{Extension, Path, Query};
use axum::routing::{get, post};
use axum::Json;
use axum::Router;
use kaspa_addresses::{Address, Version};
use kaspa_consensus_core::subnets::SubnetworkId;
use kaspa_consensus_core::tx::{ScriptPublicKey, ScriptVec, TransactionId};
use kaspa_consensus_core::tx::{
    Transaction, TransactionInput, TransactionOutpoint, TransactionOutput,
};
use kaspa_rpc_core::{RpcHash, RpcTransaction};
use kaspa_wrpc_client::{prelude::RpcApi, KaspaRpcClient};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{Postgres, Row, Transaction as SqlxTransaction};
use std::collections::HashMap;
use std::str::FromStr;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tracing::{info, warn};

fn attestor_base() -> Result<String, String> {
    let v = std::env::var("ATTESTOR_BASE_URL").unwrap_or_default();
    let v = v.trim().trim_end_matches('/').to_string();
    if v.is_empty() {
        return Err("attestor is not configured".into());
    }
    Ok(v)
}

/// Public, non-secret description of the configured market attestor integration.
///
/// The query URL may be an internal service address, so only an HTTPS origin is
/// published unless the operator provides an explicit public URL. Identity and
/// relationship are never guessed: missing fields stay null and the UI warns.
fn attestor_disclosure() -> Value {
    let raw_url = std::env::var("ATTESTOR_PUBLIC_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| std::env::var("ATTESTOR_BASE_URL").ok());
    let endpoint_origin = raw_url.and_then(|raw| {
        let parsed = reqwest::Url::parse(raw.trim()).ok()?;
        if parsed.scheme() != "https"
            || !parsed.username().is_empty()
            || parsed.password().is_some()
            || parsed.host_str().is_none()
        {
            return None;
        }
        let host = parsed.host_str()?;
        Some(match parsed.port() {
            Some(port) => format!("https://{host}:{port}"),
            None => format!("https://{host}"),
        })
    });
    let display_name = std::env::var("ATTESTOR_DISPLAY_NAME")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let operator_relationship = std::env::var("ATTESTOR_OPERATOR_RELATIONSHIP")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let disclosure_complete =
        display_name.is_some() && endpoint_origin.is_some() && operator_relationship.is_some();
    json!({
        "display_name": display_name,
        "endpoint_origin": endpoint_origin,
        "operator_relationship": operator_relationship,
        "mechanism": "committed-secret-reveal",
        "public_key_xonly": Value::Null,
        "public_key_note": "This market script binds the two outcome hashes, not an attestor signing key.",
        "disclosure_complete": disclosure_complete,
        "warning": if disclosure_complete {
            Value::Null
        } else {
            json!("Attestor operator, public endpoint, or relationship disclosure is incomplete. New funding remains disabled.")
        },
    })
}

fn fee_pk_default() -> Result<[u8; 32], String> {
    if let Ok(h) = std::env::var("COVEX_MARKET_FEE_XONLY") {
        let b =
            hex::decode(h.trim()).map_err(|_| "COVEX_MARKET_FEE_XONLY must be hex".to_string())?;
        return b
            .try_into()
            .map_err(|_| "COVEX_MARKET_FEE_XONLY must be 32 bytes".to_string());
    }
    Err("set COVEX_MARKET_FEE_XONLY to the 32-byte fee sink".into())
}

fn decode32(s: &str, what: &str) -> Result<[u8; 32], String> {
    let b = hex::decode(s.trim().trim_start_matches("0x"))
        .map_err(|_| format!("{what} must be hex"))?;
    b.try_into().map_err(|_| format!("{what} must be 32 bytes"))
}

fn p2pk_spk(xonly: &[u8; 32]) -> ScriptPublicKey {
    let mut v = Vec::with_capacity(34);
    v.push(0x20);
    v.extend_from_slice(xonly);
    v.push(0xac);
    ScriptPublicKey::new(0, ScriptVec::from_slice(&v))
}

fn p2sh_address(redeem: &[u8], network: &str) -> String {
    let h = blake2b256(redeem);
    Address::new(prefix_for_network(network), Version::ScriptHash, &h).to_string()
}

#[derive(Deserialize)]
struct CreateBody {
    request_id: String,
    signer_address: String,
    signature: String,
    nonce: String,
}

const MARKET_ACTION_NONCE_TTL_SECS: i64 = 300;
const MAX_MARKET_ACTION_NONCES: usize = 4096;
const MIN_TICKET_STAKE_SOMPI: u64 = 50_000_000;
const MAINNET_FUNDING_PAUSED_CODE: &str = "mainnet_ticket_funding_paused";
const MAINNET_FUNDING_PAUSED_REASON: &str =
    "New mainnet market tickets are paused until every selected ticket can be irrevocably funded before the outcome is knowable.";
const PARIMUTUEL_RECOVERY_ONLY_CODE: &str = "parimutuel_recovery_only";
const PARIMUTUEL_RECOVERY_ONLY_REASON: &str = "Parimutuel markets are recovery-only because the current covenant does not bind every settlement input to a funded roster ticket. New joins, freezes, locks, and settlement broadcasts are disabled. Locked buyers retain the CSV refund path.";

fn new_market_funding_enabled() -> bool {
    true
}

fn settlement_broadcast_enabled() -> bool {
    true
}

/// Closes new market creates, joins, freezes, and intent locks.
/// The two flags above stay true. Settlement stays on named_settlement_block.
fn roster_funding_closed() -> bool {
    true
}

/// Adds the recovery sentence beside flags that still read as enabled.
/// Leaves `recovery_only` and both funding flags untouched.
fn stamp_roster_catalogue(body: &mut Value) {
    let Some(obj) = body.as_object_mut() else {
        return;
    };
    obj.insert(
        "capability_code".to_string(),
        json!(PARIMUTUEL_RECOVERY_ONLY_CODE),
    );
    obj.insert(
        "capability_reason".to_string(),
        json!(PARIMUTUEL_RECOVERY_ONLY_REASON),
    );
    obj.insert(
        "roster_funding_closed".to_string(),
        json!(roster_funding_closed()),
    );
}

fn recovery_only_refusal() -> Json<Value> {
    Json(json!({
        "ok": false,
        "error": PARIMUTUEL_RECOVERY_ONLY_REASON,
        "code": PARIMUTUEL_RECOVERY_ONLY_CODE,
        "recovery_only": true,
    }))
}

/// The only market this service may broadcast a settlement for.
const NAMED_SETTLEMENT_MARKET_ID: &str = "a3545c1b-4e83-4efc-9fa8-6d1021ccd8e3";
/// 2026-10-01 20:57:00 UTC. A usable reveal before this moment stays parked.
const NAMED_SETTLEMENT_NOT_BEFORE_UNIX: i64 = 1_790_888_220;

fn named_settlement_block(id: &str, now_unix: i64) -> Option<&'static str> {
    if id != NAMED_SETTLEMENT_MARKET_ID {
        return Some("this market stays recovery-only until a settlement binds every winner");
    }
    if now_unix < NAMED_SETTLEMENT_NOT_BEFORE_UNIX {
        return Some("this settlement stays parked until 2026-10-01 20:57:00 UTC");
    }
    None
}

fn market_action_nonce_store() -> &'static Mutex<HashMap<String, (String, i64)>> {
    static STORE: OnceLock<Mutex<HashMap<String, (String, i64)>>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn market_create_binding(request_id: &str, owner: &str) -> String {
    format!("market-create:{request_id}:{owner}")
}

fn market_create_message(request_id: &str, nonce: &str) -> String {
    format!("covex-market-create:{request_id}:{nonce}")
}

fn record_market_action_nonce(nonce: &str, binding: &str) {
    let now = chrono::Utc::now().timestamp();
    let mut store = market_action_nonce_store()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    store.retain(|_, (_, expires_at)| *expires_at > now);
    if store.len() >= MAX_MARKET_ACTION_NONCES {
        if let Some(oldest) = store
            .iter()
            .min_by_key(|(_, (_, expires_at))| *expires_at)
            .map(|(nonce, _)| nonce.clone())
        {
            store.remove(&oldest);
        }
    }
    store.insert(
        nonce.to_string(),
        (binding.to_string(), now + MARKET_ACTION_NONCE_TTL_SECS),
    );
}

fn consume_market_action_nonce(nonce: &str, binding: &str) -> bool {
    let now = chrono::Utc::now().timestamp();
    let mut store = market_action_nonce_store()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    store.retain(|_, (_, expires_at)| *expires_at > now);
    if store
        .get(nonce)
        .is_some_and(|(stored_binding, expires_at)| stored_binding == binding && *expires_at > now)
    {
        store.remove(nonce);
        true
    } else {
        false
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct BookingIdentity {
    owner: Option<String>,
    question: String,
}

#[derive(Deserialize)]
struct JoinBody {
    side: u8,
    stake_sompi: u64,
    xonly_hex: String,
    signer_address: String,
    signature: String,
    nonce: String,
}

#[derive(Deserialize)]
struct JoinChallengeQuery {
    side: u8,
    stake_sompi: u64,
    xonly_hex: String,
}

#[derive(Deserialize)]
struct FreezeBody {
    signer_address: String,
    signature: String,
    nonce: String,
    bid_ids: Vec<String>,
}

#[derive(Deserialize)]
struct FreezeChallengeQuery {
    bid_ids: String,
}

#[derive(Deserialize)]
struct PruneBody {
    signer_address: String,
    signature: String,
    nonce: String,
    #[serde(default)]
    bid_ids: Vec<String>,
    admission_open: bool,
}

#[derive(Deserialize)]
struct PruneChallengeQuery {
    #[serde(default)]
    bid_ids: String,
    admission_open: bool,
}

fn canonical_join_terms(
    side: u8,
    stake_sompi: u64,
    xonly_hex: &str,
) -> Result<(String, String), String> {
    if side > 1 {
        return Err("side must be 0 or 1".into());
    }
    if stake_sompi < MIN_TICKET_STAKE_SOMPI {
        return Err(
            "each ticket must be at least 0.5 KAS so settlement can pass storage mass".into(),
        );
    }
    if stake_sompi > i64::MAX as u64 {
        return Err("ticket stake is too large".into());
    }
    let xonly = decode32(xonly_hex, "xonly_hex")?;
    let canonical_xonly = hex::encode(xonly);
    let owner = Address::new(prefix_for_network("mainnet"), Version::PubKey, &xonly).to_string();
    Ok((canonical_xonly, owner))
}

fn market_join_binding(
    market_id: &str,
    side: u8,
    canonical_xonly: &str,
    stake_sompi: u64,
    owner: &str,
) -> String {
    format!("market-join:{market_id}:{side}:{canonical_xonly}:{stake_sompi}:{owner}")
}

fn market_join_message(
    market_id: &str,
    side: u8,
    canonical_xonly: &str,
    stake_sompi: u64,
    nonce: &str,
) -> String {
    format!("covex-market-join:{market_id}:{side}:{canonical_xonly}:{stake_sompi}:{nonce}")
}

fn canonical_freeze_roster<'a>(
    bid_ids: impl IntoIterator<Item = &'a str>,
) -> Result<Vec<String>, String> {
    let mut canonical = bid_ids
        .into_iter()
        .map(str::trim)
        .map(str::to_string)
        .collect::<Vec<_>>();
    if canonical.is_empty() {
        return Err("select at least one ticket before freezing".into());
    }
    if canonical.len() > MAX_LEGS {
        return Err(format!(
            "a frozen roster can contain at most {MAX_LEGS} tickets"
        ));
    }
    if canonical
        .iter()
        .any(|bid_id| bid_id.is_empty() || bid_id.len() > 128 || bid_id.contains(','))
    {
        return Err("selected ticket ids are invalid".into());
    }
    canonical.sort();
    if canonical.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err("the frozen roster contains a duplicate ticket id".into());
    }
    Ok(canonical)
}

fn canonical_prune_roster<'a>(
    bid_ids: impl IntoIterator<Item = &'a str>,
) -> Result<Vec<String>, String> {
    let mut canonical = bid_ids
        .into_iter()
        .map(str::trim)
        .filter(|bid_id| !bid_id.is_empty())
        .map(str::to_string)
        .collect::<Vec<_>>();
    if canonical.len() > 128 {
        return Err("one roster update can reject at most 128 ticket intents".into());
    }
    if canonical
        .iter()
        .any(|bid_id| bid_id.len() > 128 || bid_id.contains(','))
    {
        return Err("selected ticket ids are invalid".into());
    }
    canonical.sort();
    if canonical.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err("the roster update contains a duplicate ticket id".into());
    }
    Ok(canonical)
}

fn freeze_roster_hash(canonical_bid_ids: &[String]) -> String {
    hex::encode(blake2b256(canonical_bid_ids.join("\n").as_bytes()))
}

fn market_freeze_binding(market_id: &str, owner: &str, roster_hash: &str) -> String {
    format!("market-freeze:{market_id}:{owner}:{roster_hash}")
}

fn market_freeze_message(market_id: &str, roster_hash: &str, nonce: &str) -> String {
    format!("covex-market-freeze:{market_id}:{roster_hash}:{nonce}")
}

fn market_prune_binding(
    market_id: &str,
    owner: &str,
    roster_hash: &str,
    admission_open: bool,
) -> String {
    format!("market-prune:{market_id}:{owner}:{roster_hash}:{admission_open}")
}

fn market_prune_message(
    market_id: &str,
    roster_hash: &str,
    admission_open: bool,
    nonce: &str,
) -> String {
    format!("covex-market-prune:{market_id}:{roster_hash}:{admission_open}:{nonce}")
}

fn parse_hashlocks_response(v: &Value) -> Result<(Vec<String>, Vec<String>), String> {
    if v.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err("attestor refused the request_id".into());
    }
    let locks = v
        .get("hashlocks")
        .and_then(Value::as_array)
        .ok_or_else(|| "attestor must publish exactly two outcome hashes".to_string())?;
    if locks.len() != 2 {
        return Err("attestor must publish exactly two outcome hashes".into());
    }
    let mut parsed = Vec::with_capacity(2);
    for lock in locks {
        let raw = lock
            .as_str()
            .ok_or_else(|| "attestor outcome hashes must be hex strings".to_string())?
            .trim()
            .trim_start_matches("0x")
            .to_lowercase();
        decode32(&raw, "attestor outcome hash")?;
        parsed.push(raw);
    }
    if parsed[0] == parsed[1] {
        return Err("attestor outcome hashes must be distinct".into());
    }
    let outcomes = match v.get("outcomes") {
        None => vec!["YES".into(), "NO".into()],
        Some(value) => {
            let values = value
                .as_array()
                .ok_or_else(|| "attestor outcomes must be an array".to_string())?;
            if values.len() != 2 {
                return Err("attestor must publish exactly two outcomes".into());
            }
            let parsed = values
                .iter()
                .map(|value| {
                    let outcome = value
                        .as_str()
                        .ok_or_else(|| "attestor outcomes must be strings".to_string())?
                        .trim();
                    if outcome.is_empty() {
                        return Err("attestor outcomes must not be empty".to_string());
                    }
                    Ok(outcome.to_string())
                })
                .collect::<Result<Vec<_>, _>>()?;
            parsed
        }
    };
    Ok((parsed, outcomes))
}

async fn fetch_hashlocks(request_id: &str) -> Result<(Vec<String>, Vec<String>), String> {
    let url = format!(
        "{}/api/hashlocks?request_id={}",
        attestor_base()?,
        urlencoding_lite(request_id)
    );
    let text = attestor_get_text(&url).await?;
    let v: Value = serde_json::from_str(&text)
        .map_err(|_| "attestor returned a response this market cannot use".to_string())?;
    parse_hashlocks_response(&v)
}

fn urlencoding_lite(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

async fn attestor_get_text_max(url: &str, max_bytes: usize) -> Result<String, String> {
    let text = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| "attestor client".to_string())?
        .get(url)
        .header("user-agent", "covenant-attestor-client/1")
        .send()
        .await
        .map_err(|_| "attestor unavailable".to_string())?
        .text()
        .await
        .map_err(|_| "attestor unavailable".to_string())?;
    if text.len() > max_bytes {
        return Err("attestor response too large".into());
    }
    Ok(text)
}

async fn attestor_get_text(url: &str) -> Result<String, String> {
    attestor_get_text_max(url, 64 * 1024).await
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum AttestationState {
    Pending,
    Usable { side: u8, secret: String },
    ClosedUnusable,
    Quarantined(String),
    Invalid(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct AttestationReport {
    state: AttestationState,
    deadline_daa: Option<i64>,
    observed_tip_daa: Option<i64>,
    waiting_for_deadline: bool,
}

enum AttestationObservation {
    Known(AttestationState),
    Unavailable,
}

fn parse_attestation_state(v: &Value) -> AttestationState {
    if v.get("quarantined").and_then(Value::as_bool) == Some(true) {
        let reason = v
            .get("error")
            .or_else(|| v.get("code"))
            .or_else(|| v.pointer("/incident/error"))
            .or_else(|| v.pointer("/incident/code"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or("attestor quarantined the published result");
        return AttestationState::Quarantined(bounded_observation_error(reason));
    }
    let resolved = v.get("resolved").and_then(Value::as_bool);
    let settlement_usable = v.get("settlement_usable").and_then(Value::as_bool);
    if resolved == Some(true) && settlement_usable == Some(false) {
        return AttestationState::ClosedUnusable;
    }
    if v.get("ok").and_then(Value::as_bool) == Some(true)
        && resolved == Some(true)
        && settlement_usable == Some(true)
    {
        let Some(side) = v.pointer("/attestation/outcome").and_then(Value::as_u64) else {
            return AttestationState::Invalid(
                "attestor result is missing a numeric outcome".into(),
            );
        };
        if side > 1 {
            return AttestationState::Invalid("attestor outcome must be 0 or 1".into());
        }
        let Some(secret) = v.get("revealed_secret").and_then(Value::as_str) else {
            return AttestationState::Invalid(
                "attestor result is missing the revealed secret".into(),
            );
        };
        let secret = secret.trim().trim_start_matches("0x").to_lowercase();
        let bytes = match hex::decode(&secret) {
            Ok(bytes) if !bytes.is_empty() && bytes.len() <= 520 => bytes,
            _ => {
                return AttestationState::Invalid(
                    "attestor revealed secret must be non-empty hex no larger than 520 bytes"
                        .into(),
                )
            }
        };
        if bytes.is_empty() {
            return AttestationState::Invalid("attestor revealed secret must not be empty".into());
        }
        return AttestationState::Usable {
            side: side as u8,
            secret,
        };
    }
    if resolved == Some(true) {
        return AttestationState::ClosedUnusable;
    }
    if v.get("ok").and_then(Value::as_bool) == Some(false)
        && v.get("paid").and_then(Value::as_bool) == Some(true)
    {
        return AttestationState::Pending;
    }
    if v.get("status").and_then(Value::as_str) == Some("pending")
        || v.get("error").and_then(Value::as_str) == Some("not resolved yet")
    {
        return AttestationState::Pending;
    }
    AttestationState::Invalid("attestor did not confirm a pending or resolved request".into())
}

fn attestor_daa(v: &Value, field: &str) -> Option<i64> {
    fn parse(value: &Value) -> Option<i64> {
        // Scores have to be exact. Reject JSON floats even when they round to
        // an integer and disallow signed, exponent and fractional text forms.
        let score = if let Some(raw) = value.as_str() {
            let digits = raw.trim();
            if !digits.bytes().all(|c| c.is_ascii_digit()) {
                return None;
            }
            digits.parse::<i64>().ok()?
        } else {
            value.as_i64()?
        };
        (score > 1).then_some(score)
    }

    let mut score = None;
    for container in [
        Some(v),
        v.get("incident"),
        v.get("request"),
        v.get("lifecycle"),
    ]
    .into_iter()
    .flatten()
    {
        let Some(value) = container.get(field) else {
            continue;
        };
        let next = parse(value)?;
        if score.is_some_and(|old| old != next) {
            return None;
        }
        score = Some(next);
    }
    score
}

fn parse_attestation_report(v: &Value, trusted_deadline_daa: Option<i64>) -> AttestationReport {
    let mut state = parse_attestation_state(v);
    // Invalid reports can contain an incident timeline for diagnostics. Keep
    // these observations out of all admission and settlement decisions. The
    // invalid SQL branch never persists either score as trusted metadata.
    let diagnostic = |field| {
        attestor_daa(v, field).or_else(|| {
            if matches!(state, AttestationState::Invalid(_)) {
                attestor_daa(v.get("incident")?, field)
            } else {
                None
            }
        })
    };
    let deadline_daa = diagnostic("deadline_daa");
    let observed_tip_daa = diagnostic("observed_tip_daa");
    if matches!(state, AttestationState::Usable { .. }) {
        state = match (trusted_deadline_daa, deadline_daa, observed_tip_daa) {
            (None, _, _) => AttestationState::Quarantined(
                "settlement result has no previously stored resolution deadline".into(),
            ),
            (Some(trusted), Some(reported), _) if reported != trusted => {
                AttestationState::Quarantined(
                    "settlement result deadline does not match the stored request deadline".into(),
                )
            }
            (Some(_), None, _) => AttestationState::Quarantined(
                "settlement result is missing its resolution deadline".into(),
            ),
            (Some(trusted), Some(_), Some(observed)) if observed < trusted => {
                AttestationState::Quarantined("premature_attestation_quarantined".into())
            }
            (Some(_), Some(_), None) => AttestationState::Quarantined(
                "settlement result is missing the observed chain DAA".into(),
            ),
            (Some(_), Some(_), Some(_)) => state,
        };
    }
    AttestationReport {
        state,
        deadline_daa,
        observed_tip_daa,
        waiting_for_deadline: v
            .get("waiting_for_deadline")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    }
}

fn bind_attestation_to_hashes(
    state: AttestationState,
    hash_a: &str,
    hash_b: &str,
) -> AttestationState {
    let AttestationState::Usable { side, secret } = state else {
        return state;
    };
    let expected = if side == 0 { hash_a } else { hash_b };
    let expected = match decode32(expected, "stored outcome hash") {
        Ok(expected) => expected,
        Err(e) => return AttestationState::Invalid(e),
    };
    let secret_bytes = match hex::decode(&secret) {
        Ok(secret_bytes) => secret_bytes,
        Err(_) => return AttestationState::Invalid("attestor revealed secret must be hex".into()),
    };
    if blake2b256(&secret_bytes) != expected {
        return AttestationState::Invalid(
            "attestor revealed secret does not match the committed outcome hash".into(),
        );
    }
    AttestationState::Usable { side, secret }
}

async fn fetch_attestation_state(
    request_id: &str,
    trusted_deadline_daa: Option<i64>,
) -> Result<AttestationReport, String> {
    let base = attestor_base()?;
    let url = format!(
        "{base}/api/attestation?request_id={}",
        urlencoding_lite(request_id)
    );
    let text = attestor_get_text(&url).await?;
    let v: Value = serde_json::from_str(&text)
        .map_err(|_| "attestor returned a response this market cannot use".to_string())?;
    let mut report = parse_attestation_report(&v, trusted_deadline_daa);
    if report.deadline_daa.is_none()
        || report.observed_tip_daa.is_none()
        || matches!(report.state, AttestationState::Pending)
    {
        let status_url = format!(
            "{base}/api/status?request_id={}",
            urlencoding_lite(request_id)
        );
        if let Ok(status_text) = attestor_get_text(&status_url).await {
            if let Ok(status) = serde_json::from_str::<Value>(&status_text) {
                if report.deadline_daa.is_none() {
                    report.deadline_daa = attestor_daa(&status, "deadline_daa");
                }
                if report.observed_tip_daa.is_none() {
                    report.observed_tip_daa = attestor_daa(&status, "tip_daa")
                        .or_else(|| attestor_daa(&status, "observed_tip_daa"));
                }
                if status.get("waiting_for_deadline").and_then(Value::as_bool) == Some(true) {
                    report.waiting_for_deadline = true;
                }
            }
        }
    }
    Ok(report)
}

fn market_accepts_ticket(state: &str, revealed_secret: Option<&str>) -> bool {
    state == "joining" && revealed_secret.map(str::trim).unwrap_or("").is_empty()
}

fn market_accepts_lock_record(
    market_state: &str,
    bid_state: &str,
    has_frozen_params: bool,
) -> bool {
    if !has_frozen_params {
        return false;
    }
    if bid_state == "intent" {
        return matches!(market_state, "frozen" | "funded");
    }
    bid_state == "locked" && matches!(market_state, "frozen" | "funded" | "expired")
}

fn bounded_observation_error(error: &str) -> String {
    error.chars().take(500).collect()
}

async fn record_attestation_observation(
    tx: &mut SqlxTransaction<'_, Postgres>,
    id: &str,
    state: &AttestationState,
    deadline_daa: Option<i64>,
    observed_tip_daa: Option<i64>,
    waiting_for_deadline: bool,
) -> Result<(), String> {
    let result = match state {
        AttestationState::Pending => sqlx::query(
            "UPDATE app.markets
             SET attestor_status=CASE
                     WHEN attestor_status IN ('usable', 'closed_unusable', 'quarantined')
                       THEN attestor_status
                     ELSE 'pending'
                 END,
                 attestor_last_error=CASE
                     WHEN attestor_status IN ('usable', 'closed_unusable', 'quarantined')
                       THEN attestor_last_error
                     ELSE NULL
                 END,
                 attestor_checked_at=now(),
                 resolution_deadline_daa=CASE
                     WHEN attestor_status IN ('usable', 'closed_unusable', 'quarantined')
                       THEN resolution_deadline_daa
                     ELSE COALESCE(resolution_deadline_daa,$2)
                 END,
                 attestor_observed_tip_daa=CASE
                     WHEN attestor_status IN ('usable', 'closed_unusable', 'quarantined')
                       THEN attestor_observed_tip_daa
                     ELSE GREATEST(attestor_observed_tip_daa,$3)
                 END,
                 attestor_waiting_for_deadline=CASE
                     WHEN attestor_status IN ('usable', 'closed_unusable', 'quarantined')
                       THEN attestor_waiting_for_deadline
                     ELSE $4
                 END
             WHERE id=$1",
        )
        .bind(id)
        .bind(deadline_daa)
        .bind(observed_tip_daa)
        .bind(waiting_for_deadline)
        .execute(&mut **tx)
        .await,
        AttestationState::Usable { side, secret } => sqlx::query(
            "UPDATE app.markets
             SET attestor_status=CASE
                     WHEN attestor_status IN ('closed_unusable', 'quarantined') THEN attestor_status
                     ELSE 'usable'
                 END,
                 attestor_last_error=CASE
                     WHEN attestor_status IN ('closed_unusable', 'quarantined') THEN attestor_last_error
                     ELSE NULL
                 END,
                 attestor_checked_at=now(),
                 outcome_resolved_at=CASE
                     WHEN attestor_status IN ('closed_unusable', 'quarantined') THEN outcome_resolved_at
                     ELSE COALESCE(outcome_resolved_at,now())
                 END,
                 revealed_secret=CASE
                     WHEN attestor_status IN ('closed_unusable', 'quarantined') THEN revealed_secret
                     ELSE COALESCE(revealed_secret,$2)
                 END,
                 winning_side=CASE
                     WHEN attestor_status IN ('closed_unusable', 'quarantined') THEN winning_side
                     ELSE COALESCE(winning_side,$3)
                 END,
                 resolution_deadline_daa=CASE
                     WHEN attestor_status IN ('closed_unusable', 'quarantined') THEN resolution_deadline_daa
                     ELSE COALESCE(resolution_deadline_daa,$4)
                 END,
                 attestor_observed_tip_daa=CASE
                     WHEN attestor_status IN ('closed_unusable', 'quarantined') THEN attestor_observed_tip_daa
                     ELSE GREATEST(attestor_observed_tip_daa,$5)
                 END,
                 attestor_lifecycle_version=CASE
                     WHEN attestor_status IN ('closed_unusable', 'quarantined') THEN attestor_lifecycle_version
                     ELSE 1
                 END,
                 admission_open=false,
                 attestor_waiting_for_deadline=false,
                 state=CASE WHEN state IN ('joining','frozen','funded') THEN 'expired' ELSE state END
             WHERE id=$1",
        )
        .bind(id)
        .bind(secret)
        .bind(*side as i32)
        .bind(deadline_daa)
        .bind(observed_tip_daa)
        .execute(&mut **tx)
        .await,
        AttestationState::ClosedUnusable => sqlx::query(
            "UPDATE app.markets
             SET attestor_status=CASE
                     WHEN attestor_status IN ('usable', 'closed_unusable', 'quarantined') THEN attestor_status
                     ELSE 'closed_unusable'
                 END,
                 attestor_last_error=CASE
                     WHEN attestor_status IN ('usable', 'closed_unusable', 'quarantined') THEN attestor_last_error
                     ELSE 'resolver closed without a usable settlement secret'
                 END,
                 attestor_checked_at=now(),
                 resolution_deadline_daa=CASE
                     WHEN attestor_status IN ('usable', 'closed_unusable', 'quarantined') THEN resolution_deadline_daa
                     ELSE COALESCE(resolution_deadline_daa,$2)
                 END,
                 attestor_observed_tip_daa=CASE
                     WHEN attestor_status IN ('usable', 'closed_unusable', 'quarantined') THEN attestor_observed_tip_daa
                     ELSE GREATEST(attestor_observed_tip_daa,$3)
                 END,
                 attestor_lifecycle_version=CASE
                     WHEN attestor_status IN ('usable', 'closed_unusable', 'quarantined') THEN attestor_lifecycle_version
                     ELSE 1
                 END,
                 admission_open=false,
                 attestor_waiting_for_deadline=false,
                 state=CASE WHEN state IN ('joining','frozen','funded') THEN 'expired' ELSE state END
             WHERE id=$1",
        )
        .bind(id)
        .bind(deadline_daa)
        .bind(observed_tip_daa)
        .execute(&mut **tx)
        .await,
        AttestationState::Quarantined(reason) => sqlx::query(
            "UPDATE app.markets
             SET attestor_status='quarantined',
                 attestor_last_error=$2,
                 attestor_checked_at=now(),
                 outcome_resolved_at=NULL,
                 resolution_deadline_daa=COALESCE(resolution_deadline_daa,$3),
                 attestor_observed_tip_daa=GREATEST(attestor_observed_tip_daa,$4),
                 attestor_lifecycle_version=1,
                 admission_open=false,
                 attestor_waiting_for_deadline=false,
                 state=CASE WHEN state IN ('joining','frozen','funded') THEN 'expired' ELSE state END
             WHERE id=$1",
        )
        .bind(id)
        .bind(bounded_observation_error(reason))
        .bind(deadline_daa)
        .bind(observed_tip_daa)
        .execute(&mut **tx)
        .await,
        AttestationState::Invalid(reason) => sqlx::query(
            "UPDATE app.markets
             SET attestor_status=CASE
                     WHEN attestor_status IN ('usable', 'closed_unusable', 'quarantined') THEN attestor_status
                     ELSE 'invalid'
                 END,
                 attestor_last_error=CASE
                     WHEN attestor_status IN ('usable', 'closed_unusable', 'quarantined') THEN attestor_last_error
                     ELSE $2
                 END,
                 attestor_checked_at=now(),
                 attestor_waiting_for_deadline=CASE
                     WHEN attestor_status IN ('usable', 'closed_unusable', 'quarantined')
                       THEN attestor_waiting_for_deadline
                     ELSE false
                 END
             WHERE id=$1",
        )
        .bind(id)
        .bind(bounded_observation_error(reason))
        .execute(&mut **tx)
        .await,
    }
    .map_err(|e| format!("could not store attestor observation: {e}"))?;
    if result.rows_affected() != 1 {
        return Err("could not store attestor observation: market disappeared".into());
    }
    Ok(())
}

#[cfg_attr(not(test), allow(dead_code))]
fn market_lifecycle(
    state: &str,
    attestor_status: &str,
    funding_enabled: bool,
    admission_open: bool,
    has_locked_tickets: bool,
    deadline_daa: Option<i64>,
    current_daa: Option<u64>,
) -> &'static str {
    crate::event_lifecycle::lifecycle_from_market_state(
        state,
        attestor_status,
        funding_enabled,
        admission_open,
        has_locked_tickets,
        deadline_daa,
        current_daa,
        false,
    )
}

#[allow(clippy::too_many_arguments)]
fn market_event_projection(
    market_id: &str,
    state: &str,
    attestor_status: &str,
    admission_open: bool,
    has_locked_tickets: bool,
    ticket_chain_verified: bool,
    deadline_daa: Option<i64>,
    observed_daa: Option<u64>,
    settle_tx_id: Option<&str>,
    attestor_waiting: bool,
) -> crate::event_lifecycle::EventProjection {
    let mut event =
        crate::event_lifecycle::project_market(crate::event_lifecycle::MarketSnapshot {
            event_id: market_id,
            market_id: Some(market_id),
            state,
            attestor_status,
            funding_enabled: new_market_funding_enabled(),
            admission_open,
            has_locked_tickets,
            ticket_chain_verified,
            deadline_daa,
            observed_daa,
            settle_tx_id,
            remaining_locked: has_locked_tickets,
            attestor_waiting,
            dummy_deadline: false,
        });
    // The funding flag stays true. Ticket buying on the projection does not.
    // Lifecycle and publication section stay so an existing event remains listed.
    if roster_funding_closed() {
        if event.buy_actions_enabled {
            event.lifecycle_reason =
                "This market is listed for reference. New tickets are closed.".into();
        }
        event.buy_actions_enabled = false;
    }
    event
}

fn effective_resolution_daa(local_tip: Option<u64>, attestor_tip: Option<i64>) -> Option<u64> {
    let attestor_tip = attestor_tip.and_then(|tip| u64::try_from(tip).ok());
    match (local_tip, attestor_tip) {
        (Some(local), Some(attestor)) => Some(local.max(attestor)),
        (Some(local), None) => Some(local),
        (None, Some(attestor)) => Some(attestor),
        (None, None) => None,
    }
}

fn funding_window_is_open(
    deadline_daa: Option<i64>,
    local_tip: Option<u64>,
    attestor_tip: Option<i64>,
) -> bool {
    let Some(deadline) = deadline_daa.and_then(|value| u64::try_from(value).ok()) else {
        return false;
    };
    // Funding requires this backend's own mainnet tip. An attestor-reported tip can make the
    // effective time later, but it can never replace a missing local chain signal.
    let Some(local_tip) = local_tip else {
        return false;
    };
    effective_resolution_daa(Some(local_tip), attestor_tip)
        .is_some_and(|effective| effective < deadline)
}

async fn require_market_funding_window(
    tx: &mut SqlxTransaction<'_, Postgres>,
    id: &str,
) -> Result<(), String> {
    let row = sqlx::query(
        "SELECT resolution_deadline_daa, attestor_observed_tip_daa
         FROM app.markets WHERE id=$1",
    )
    .bind(id)
    .fetch_one(&mut **tx)
    .await
    .map_err(|error| format!("could not verify the event funding deadline: {error}"))?;
    let deadline = row.get::<Option<i64>, _>(0);
    let attestor_tip = row.get::<Option<i64>, _>(1);
    let local_tip = crate::node_status::tip_daa("mainnet");
    if funding_window_is_open(deadline, local_tip, attestor_tip) {
        return Ok(());
    }
    match (deadline, local_tip) {
        (None, _) => Err("ticket funding is paused because the attestor supplied no resolution deadline".into()),
        (_, None) => Err("ticket funding is paused because the mainnet DAA tip is unavailable".into()),
        (Some(deadline), Some(_)) => Err(format!(
            "ticket funding is closed because the effective DAA reached resolution deadline {deadline}"
        )),
    }
}

async fn record_attestor_unavailable(
    tx: &mut SqlxTransaction<'_, Postgres>,
    id: &str,
    error: &str,
) -> Result<(), String> {
    let result = sqlx::query(
        "UPDATE app.markets
         SET attestor_status=CASE
                 WHEN attestor_status IN ('invalid', 'quarantined', 'closed_unusable', 'usable')
                   THEN attestor_status
                 ELSE 'unavailable'
             END,
             attestor_last_error=CASE
                 WHEN attestor_status IN ('invalid', 'quarantined', 'closed_unusable', 'usable')
                   THEN attestor_last_error
                 ELSE $2
             END,
             attestor_checked_at=now()
         WHERE id=$1",
    )
    .bind(id)
    .bind(bounded_observation_error(error))
    .execute(&mut **tx)
    .await
    .map_err(|e| format!("could not store attestor failure: {e}"))?;
    if result.rows_affected() != 1 {
        return Err("could not store attestor failure: market disappeared".into());
    }
    Ok(())
}

async fn observe_attestation_locked(
    tx: &mut SqlxTransaction<'_, Postgres>,
    id: &str,
    request_id: &str,
    hash_a: &str,
    hash_b: &str,
) -> Result<AttestationObservation, String> {
    let market_guard = sqlx::query(
        "SELECT settlement_watch_anchor, resolution_deadline_daa
         FROM app.markets WHERE id=$1",
    )
    .bind(id)
    .fetch_one(&mut **tx)
    .await
    .map_err(|error| format!("could not read settlement watch anchor: {error}"))?;
    let existing_anchor = market_guard.get::<Option<String>, _>(0);
    let trusted_deadline_daa = market_guard.get::<Option<i64>, _>(1);
    if settlement_broadcast_enabled() && existing_anchor.is_none() {
        let client = client_for_network("mainnet").await?;
        let anchor = client
            .get_block_dag_info()
            .await
            .map_err(|error| format!("could not anchor settlement monitoring: {error}"))?
            .sink
            .to_string();
        sqlx::query(
            "UPDATE app.markets SET settlement_watch_anchor=$2
             WHERE id=$1 AND settlement_watch_anchor IS NULL",
        )
        .bind(id)
        .bind(anchor)
        .execute(&mut **tx)
        .await
        .map_err(|error| format!("could not store settlement watch anchor: {error}"))?;
    }
    match fetch_attestation_state(request_id, trusted_deadline_daa).await {
        Ok(report) => {
            let mut state = bind_attestation_to_hashes(report.state, hash_a, hash_b);
            if let AttestationState::Usable { side, secret } = &state {
                let existing = sqlx::query(
                    "SELECT revealed_secret, winning_side FROM app.markets WHERE id=$1",
                )
                .bind(id)
                .fetch_one(&mut **tx)
                .await
                .map_err(|e| format!("could not compare attestor observation: {e}"))?;
                let known_secret: Option<String> = existing.get(0);
                let known_side: Option<i32> = existing.get(1);
                if known_secret.as_deref().is_some_and(|known| known != secret)
                    || known_side.is_some_and(|known| known != *side as i32)
                {
                    state = AttestationState::Quarantined(
                        "attestor result conflicts with the first stored result".into(),
                    );
                }
            }
            record_attestation_observation(
                tx,
                id,
                &state,
                report.deadline_daa,
                report.observed_tip_daa,
                report.waiting_for_deadline,
            )
            .await?;
            Ok(AttestationObservation::Known(state))
        }
        Err(error) => {
            record_attestor_unavailable(tx, id, &error).await?;
            Ok(AttestationObservation::Unavailable)
        }
    }
}

fn parse_booking_owner(v: &Value) -> Result<Option<String>, String> {
    if v.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err("the attestor does not know this request".into());
    }
    if v.get("paid").and_then(Value::as_bool) != Some(true) {
        return Err("the attestor request must be paid before opening a market".into());
    }
    if v.get("resolved").and_then(Value::as_bool) == Some(true) {
        return Err("this request is already resolved and cannot create a market".into());
    }
    let owner = ["requester_wallet", "destination_wallet"]
        .iter()
        .find_map(|key| {
            v.get(*key)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|owner| !owner.is_empty())
                .map(|owner| owner.to_string())
        });
    let Some(owner) = owner else {
        return Ok(None);
    };
    let parsed = Address::try_from(owner.as_str())
        .map_err(|_| "the attestor booking owner is not a valid Kaspa address".to_string())?;
    if parsed.prefix != prefix_for_network("mainnet") || parsed.version != Version::PubKey {
        return Err("the attestor booking owner must be a mainnet Schnorr wallet address".into());
    }
    if parsed.to_string() != owner {
        return Err("the attestor booking owner is not in canonical address form".into());
    }
    Ok(Some(owner))
}

fn parse_booking_question(v: &Value, request_id: &str) -> Result<String, String> {
    if v.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err("the attestor did not return the request owner's bookings".into());
    }
    let requests = v
        .get("requests")
        .and_then(Value::as_array)
        .ok_or_else(|| "the attestor did not return the request owner's bookings".to_string())?;
    let request = requests
        .iter()
        .find(|request| request.get("request_id").and_then(Value::as_str) == Some(request_id))
        .ok_or_else(|| {
            "the request is not in the attestor owner's current booking list".to_string()
        })?;
    let question = request
        .get("question")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|question| !question.is_empty())
        .ok_or_else(|| "the attestor booking has no question".to_string())?;
    if question.chars().count() > 500 {
        return Err("the attestor booking question is too long".into());
    }
    Ok(question.to_string())
}

fn parse_status_question(status: &Value) -> Option<String> {
    status
        .pointer("/request/question")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|question| !question.is_empty() && question.chars().count() <= 500)
        .map(|question| question.to_string())
}

async fn fetch_booking_identity(request_id: &str) -> Result<BookingIdentity, String> {
    let base = attestor_base()?;
    let status_url = format!(
        "{base}/api/status?request_id={}",
        urlencoding_lite(request_id)
    );
    let status: Value = serde_json::from_str(&attestor_get_text(&status_url).await?)
        .map_err(|_| "attestor returned a response this market cannot use".to_string())?;
    let owner = parse_booking_owner(&status)?;
    if let Some(question) = parse_status_question(&status) {
        return Ok(BookingIdentity { owner, question });
    }
    let Some(known_owner) = owner.as_deref() else {
        return Err("the attestor booking has no question".into());
    };
    let requests_url = format!(
        "{base}/api/requests?wallet={}",
        urlencoding_lite(known_owner)
    );
    let requests: Value = serde_json::from_str(&attestor_get_text(&requests_url).await?)
        .map_err(|_| "attestor returned a response this market cannot use".to_string())?;
    let question = parse_booking_question(&requests, request_id)?;
    Ok(BookingIdentity { owner, question })
}

async fn create_challenge_handler(Path(request_id): Path<String>) -> Json<Value> {
    if roster_funding_closed() {
        return recovery_only_refusal();
    }
    let request_id = request_id.trim().to_lowercase();
    if request_id.len() != 64 || !request_id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Json(json!({
            "ok": false,
            "error": "request_id must be a 64-character hex identifier"
        }));
    }
    let booking = match fetch_booking_identity(&request_id).await {
        Ok(booking) => booking,
        Err(error) => return Json(json!({ "ok": false, "error": error })),
    };
    let nonce = uuid::Uuid::new_v4().to_string();
    let binding_owner = booking
        .owner
        .clone()
        .unwrap_or_else(|| "unbound".to_string());
    let binding = market_create_binding(&request_id, &binding_owner);
    record_market_action_nonce(&nonce, &binding);
    Json(json!({
        "ok": true,
        "request_id": request_id,
        "owner_address": booking.owner,
        "question": booking.question,
        "nonce": nonce,
        "message": market_create_message(&request_id, &nonce),
        "expires_in_secs": MARKET_ACTION_NONCE_TTL_SECS,
    }))
}

async fn create_handler(Extension(db): Extension<Db>, Json(body): Json<CreateBody>) -> Json<Value> {
    if roster_funding_closed() {
        return recovery_only_refusal();
    }
    let err = |m: String| Json(json!({ "ok": false, "error": m }));
    let rid = body.request_id.trim().to_lowercase();
    if rid.len() != 64 || !rid.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return err("request_id must be a 64-character hex identifier".into());
    }
    let (locks, outcomes) = match fetch_hashlocks(&rid).await {
        Ok(v) => v,
        Err(e) => return err(e),
    };
    let booking = match fetch_booking_identity(&rid).await {
        Ok(booking) => booking,
        Err(error) => return err(error),
    };
    let signer = body.signer_address.trim();
    if let Some(owner) = booking.owner.as_deref() {
        if signer != owner {
            return err("the signing wallet is not the attestor booking owner".into());
        }
    } else {
        let parsed = match Address::try_from(signer) {
            Ok(parsed) => parsed,
            Err(_) => return err("the signing wallet is not a valid Kaspa address".into()),
        };
        if parsed.prefix != prefix_for_network("mainnet") || parsed.version != Version::PubKey {
            return err("the signing wallet must be a mainnet Schnorr address".into());
        }
        if parsed.to_string() != signer {
            return err("the signing wallet is not in canonical address form".into());
        }
    }
    let signed_message = market_create_message(&rid, body.nonce.trim());
    match crate::kaspa_msg::verify_message(signer, &signed_message, body.signature.trim()) {
        Ok(true) => {}
        Ok(false) => {
            return err("the market creation signature does not match the booking owner".into())
        }
        Err(_) => return err("the market creation signature is malformed".into()),
    }
    let binding_owner = booking
        .owner
        .clone()
        .unwrap_or_else(|| "unbound".to_string());
    let binding = market_create_binding(&rid, &binding_owner);
    if !consume_market_action_nonce(body.nonce.trim(), &binding) {
        return err("the market creation challenge is invalid, expired, or already used".into());
    }
    let creator = booking.owner.clone().unwrap_or_else(|| signer.to_string());
    let attestation_report = match fetch_attestation_state(&rid, None).await {
        Ok(report) => report,
        Err(_) => {
            return err("the attestor status is unavailable; market creation is paused".into())
        }
    };
    let resolution_deadline_daa = attestation_report.deadline_daa;
    let attestor_observed_tip_daa = attestation_report.observed_tip_daa;
    if let Err(error) = crate::event_lifecycle::validate_publishable_deadline(
        resolution_deadline_daa,
        crate::node_status::tip_daa("mainnet"),
    ) {
        return err(error);
    }
    let attestation = bind_attestation_to_hashes(attestation_report.state, &locks[0], &locks[1]);
    match attestation {
        AttestationState::Pending => {}
        AttestationState::Usable { .. } | AttestationState::ClosedUnusable => {
            return err("this request is already resolved and cannot create a market".into())
        }
        AttestationState::Quarantined(reason) => {
            return err(format!("the attestor quarantined this request: {reason}"))
        }
        AttestationState::Invalid(reason) => {
            return err(format!("attestor result is invalid: {reason}"))
        }
    }
    let fee_pk = match fee_pk_default() {
        Ok(p) => p,
        Err(e) => return err(e),
    };
    let id = uuid::Uuid::new_v4().to_string();
    let fee_bps = DEFAULT_FEE_BPS;
    let q = booking.question;
    let mut tx = match db.begin().await {
        Ok(tx) => tx,
        Err(error) => return err(format!("could not start market creation: {error}")),
    };
    let ins = sqlx::query(
        "INSERT INTO app.markets (id, request_id, hash_a, hash_b, question, outcomes, fee_bps, tx_fee_sompi, fee_xonly, csv_daa, state, participants, attestor_status, attestor_checked_at, creator_address, request_claimed, resolution_deadline_daa, attestor_observed_tip_daa, attestor_lifecycle_version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'joining','[]','pending',now(),$11,true,$12,$13,0)",
    )
    .bind(&id)
    .bind(&rid)
    .bind(&locks[0])
    .bind(&locks[1])
    .bind(&q)
    .bind(json!(outcomes))
    .bind(fee_bps as i32)
    .bind(DEFAULT_TX_FEE_SOMPI as i64)
    .bind(hex::encode(fee_pk))
    .bind(DEFAULT_CSV_DAA as i64)
    .bind(&creator)
    .bind(resolution_deadline_daa)
    .bind(attestor_observed_tip_daa)
    .execute(&mut *tx)
    .await;
    if let Err(e) = ins {
        return err(format!("could not store the market: {e}"));
    }
    if let Err(error) = tx.commit().await {
        return err(format!("could not commit market creation: {error}"));
    }
    let mut created = json!({
        "ok": true,
        "id": id,
        "request_id": rid,
        "hash_a": locks[0],
        "hash_b": locks[1],
        "outcomes": outcomes,
        "fee_bps": fee_bps,
        "creator_address": creator,
        "state": "joining",
        "new_market_funding_enabled": new_market_funding_enabled(),
        "settlement_broadcast_enabled": settlement_broadcast_enabled(),
        "recovery_only": false,
        "note": "Hashes come from the named attestor request. The creator is not a payout key. Maximizer splits are not encoded in this covenant."
    });
    stamp_roster_catalogue(&mut created);
    Json(created)
}

mod ticket_checks;

async fn reconcile_market_ticket_spends(db: &Db, market_id: Option<&str>) -> Result<(), String> {
    ticket_checks::refresh(db, market_id).await
}

fn require_market_chain_truth_ready(snapshot: &serde_json::Value) -> Result<(), String> {
    let Some(mainnet) = snapshot.get("mainnet") else {
        return Err(
            "mainnet chain status is unavailable; locked ticket status remains unverified"
                .to_string(),
        );
    };
    let connected = mainnet
        .get("connected")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    let stalled = mainnet
        .get("stalled")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(true);
    let behind_daa = mainnet
        .get("behind_daa")
        .and_then(serde_json::Value::as_u64);
    if connected && !stalled && behind_daa == Some(0) {
        return Ok(());
    }
    Err(format!(
        "mainnet chain status is not authoritative (connected={connected}, stalled={stalled}, behind_daa={}); locked ticket status remains unverified",
        behind_daa
            .map(|value| value.to_string())
            .unwrap_or_else(|| "unknown".to_string())
    ))
}

async fn list_handler(Extension(db): Extension<Db>) -> Json<Value> {
    let rows = match sqlx::query(
        "SELECT id, request_id, question, state, hash_a, hash_b, fee_bps, participants, settle_tx_id,
                attestor_status, attestor_last_error, attestor_checked_at::text, created_at,
                creator_address, request_claimed, admission_open,
                outcome_resolved_at::text,
                resolution_deadline_daa,
                attestor_observed_tip_daa,
                 EXISTS (
                     SELECT 1 FROM app.market_bids lifecycle_bid
                     WHERE lifecycle_bid.market_id=app.markets.id
                      AND lifecycle_bid.state='locked'
                      AND lifecycle_bid.chain_spent=false
                      AND lifecycle_bid.chain_spent_checked_at BETWEEN now() - interval '2 minutes' AND now()
                 ) AS has_locked_tickets
                ,NOT EXISTS (
                    SELECT 1 FROM app.market_bids lifecycle_unknown
                    WHERE lifecycle_unknown.market_id=app.markets.id
                      AND lifecycle_unknown.state='locked'
                      AND (
                        lifecycle_unknown.chain_spent_checked_at IS NULL
                        OR lifecycle_unknown.chain_spent_checked_at < now() - interval '2 minutes'
                        OR lifecycle_unknown.chain_spent_checked_at > now()
                      )
                ) AS ticket_chain_status_verified,
                attestor_waiting_for_deadline,
                EXISTS (
                    SELECT 1 FROM app.market_settlement_outbox receipt
                    WHERE receipt.market_id=app.markets.id
                      AND receipt.tx_id=app.markets.settle_tx_id
                      AND receipt.status='finalized'
                ) AS confirmed_settlement
         FROM app.markets
         WHERE request_claimed=true
            OR (request_claimed=false AND EXISTS (
                SELECT 1 FROM app.market_bids
                WHERE market_id=app.markets.id AND state='locked'
            ))
         ORDER BY created_at DESC",
    )
    .fetch_all(&db)
    .await
    {
        Ok(rows) => rows,
        Err(error) => {
            warn!(error = %error, "parimutuel list query failed");
            return Json(json!({ "ok": false, "error": "market list is temporarily unavailable" }));
        }
    };
    let current_daa = crate::node_status::tip_daa("mainnet");
    let visible: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            let state = r.get::<String, _>(3);
            let attestor_status = r.get::<String, _>(9);
            let resolution_deadline_daa = r.get::<Option<i64>, _>(17);
            let attestor_observed_tip_daa = r.get::<Option<i64>, _>(18);
            let effective_daa = effective_resolution_daa(current_daa, attestor_observed_tip_daa);
            let has_locked_tickets = r.get::<bool, _>(19);
            let ticket_chain_status_verified = r.get::<bool, _>(20);
            let attestor_waiting = r.get::<bool, _>(21);
            let market_id = r.get::<String, _>(0);
            let settle_tx_id = r.get::<Option<String>, _>(8);
            let admission_open = r.get::<bool, _>(15);
            let event = market_event_projection(
                &market_id,
                &state,
                &attestor_status,
                admission_open,
                has_locked_tickets,
                ticket_chain_status_verified,
                resolution_deadline_daa,
                effective_daa,
                settle_tx_id.as_deref().filter(|_| r.get::<bool, _>(22)),
                attestor_waiting,
            );
            let lifecycle = event.event_lifecycle;
            let mut row = json!({
                "id": market_id,
                "event_id": event.event_id,
                "request_id": r.get::<String,_>(1),
                "question": r.get::<String,_>(2),
                "state": state,
                "hash_a": r.get::<String,_>(4),
                "hash_b": r.get::<String,_>(5),
                "fee_bps": r.get::<i32,_>(6),
                "participants": r.get::<Value,_>(7),
                "settle_tx_id": settle_tx_id,
                "attestor_status": attestor_status,
                "attestor_waiting_for_deadline": attestor_waiting,
                "attestor_last_error": r.get::<Option<String>,_>(10),
                "attestor_checked_at": r.get::<Option<String>,_>(11),
                "creator_address": r.get::<String,_>(13),
                "request_claimed": r.get::<bool,_>(14),
                "admission_open": admission_open,
                "outcome_resolved_at": r.get::<Option<String>,_>(16),
                "resolution_deadline_daa": resolution_deadline_daa,
                "attestor_observed_tip_daa": attestor_observed_tip_daa,
                "current_daa": current_daa,
                "resolution_observed_daa": effective_daa,
                "has_locked_tickets": has_locked_tickets,
                "ticket_chain_status_verified": ticket_chain_status_verified,
                "ticket_chain_status_error": if ticket_chain_status_verified {
                    Value::Null
                } else {
                    json!("Ticket outpoint status has not been refreshed from the mainnet node.")
                },
                "lifecycle": lifecycle,
                "event": event.to_json(),
                "new_market_funding_enabled": new_market_funding_enabled(),
                "settlement_broadcast_enabled": settlement_broadcast_enabled(),
                "recovery_only": false,
            });
            stamp_roster_catalogue(&mut row);
            row
        })
        .collect();
    let (mut markets, mut legacy_markets): (Vec<Value>, Vec<Value>) = visible
        .into_iter()
        .partition(|market| market.get("request_claimed").and_then(Value::as_bool) == Some(true));
    let studio = sqlx::query(
        "SELECT market_id, display_name, feed_symbol, strike, ui_html FROM app.market_studio",
    )
    .fetch_all(&db)
    .await;
    let complete = studio.is_ok();
    if let Ok(rows) = studio {
        for r in rows {
            let mid: String = r.get(0);
            if let Some(m) = markets
                .iter_mut()
                .chain(legacy_markets.iter_mut())
                .find(|x| x.get("id").and_then(Value::as_str) == Some(mid.as_str()))
            {
                let html: String = r.get(4);
                m["display_name"] = json!(r.get::<String, _>(1));
                m["feed_symbol"] = json!(r.get::<String, _>(2));
                m["strike"] = json!(r.get::<String, _>(3));
                m["has_studio_ui"] = json!(html.len() > 100);
                m["ui_html"] = json!(html);
            }
        }
    }
    let mut catalogue = json!({
        "ok": complete,
        "markets": markets,
        "legacy_markets": legacy_markets,
        "new_market_funding_enabled": new_market_funding_enabled(),
        "settlement_broadcast_enabled": settlement_broadcast_enabled(),
        "recovery_only": false,
    });
    if !complete {
        // Keep the available recovery records, but never attest to a complete
        // catalogue if its second read failed.
        catalogue["status"] = json!("unavailable");
        catalogue["error"] = json!("Event details are temporarily unavailable.");
    }
    stamp_roster_catalogue(&mut catalogue);
    Json(catalogue)
}

async fn get_handler(Extension(db): Extension<Db>, Path(id): Path<String>) -> Json<Value> {
    match load_market(&db, &id).await {
        Ok(v) => Json(v),
        Err(e) => Json(json!({ "ok": false, "error": e })),
    }
}

async fn load_market(db: &Db, id: &str) -> Result<Value, String> {
    let ticket_chain_status_error = reconcile_market_ticket_spends(db, Some(id)).await.err();
    let row = sqlx::query("SELECT id, request_id, hash_a, hash_b, question, outcomes, fee_bps, tx_fee_sompi, fee_xonly, csv_daa, state, participants, settle_tx_id, revealed_secret, winning_side, attestor_status, attestor_last_error, attestor_checked_at::text, creator_address, request_claimed, admission_open, outcome_resolved_at::text, resolution_deadline_daa, attestor_observed_tip_daa, attestor_waiting_for_deadline,
                EXISTS (
                    SELECT 1 FROM app.market_settlement_outbox receipt
                    WHERE receipt.market_id=app.markets.id
                      AND receipt.tx_id=app.markets.settle_tx_id
                      AND receipt.status='finalized'
                ) AS confirmed_settlement
         FROM app.markets WHERE id=$1")
        .bind(id)
        .fetch_optional(db)
        .await
        .map_err(|e| format!("lookup: {e}"))?;
    let row = row.ok_or_else(|| "no market with this id".to_string())?;
    let bids = sqlx::query("SELECT id, side, xonly_hex, stake_sompi, deploy_tx_id, p2sh, deploy_outpoint_index, state, chain_spent, chain_spent_checked_at::text,
            COALESCE(chain_spent_checked_at BETWEEN now() - interval '2 minutes' AND now(), false)
            FROM app.market_bids WHERE market_id=$1 ORDER BY created_at, id")
        .bind(id)
        .fetch_all(db)
        .await
        .map_err(|e| format!("bids: {e}"))?;
    let ticket_chain_verified = ticket_chain_status_error.is_none()
        && bids
            .iter()
            .all(|b| b.get::<String, _>(7) != "locked" || b.get::<bool, _>(10));
    let bid_json: Vec<Value> = bids
        .into_iter()
        .map(|b| {
            let workflow_state = b.get::<String, _>(7);
            let chain_spent = b.get::<bool, _>(8);
            let state = match (workflow_state.as_str(), ticket_chain_verified, chain_spent) {
                ("locked", false, _) => "unverified",
                ("locked", true, true) => "spent",
                (other, _, _) => other,
            };
            json!({
            "id": b.get::<String,_>(0),
            "side": b.get::<i32,_>(1),
            "xonly_hex": b.get::<String,_>(2),
            "stake_sompi": b.get::<i64,_>(3),
            "deploy_tx_id": b.get::<Option<String>,_>(4),
            "p2sh": b.get::<Option<String>,_>(5),
            "deploy_outpoint_index": b.get::<Option<i64>,_>(6),
            "state": state,
            "workflow_state": workflow_state,
            "chain_spent": (workflow_state == "locked" && ticket_chain_verified).then_some(chain_spent),
            "chain_spent_checked_at": b.get::<Option<String>,_>(9),
                })
        })
        .collect();
    let state = row.get::<String, _>(10);
    let attestor_status = row.get::<String, _>(15);
    let has_locked_tickets = bid_json
        .iter()
        .any(|bid| matches!(bid.get("state").and_then(Value::as_str), Some("locked")));
    let resolution_deadline_daa = row.get::<Option<i64>, _>(22);
    let current_daa = crate::node_status::tip_daa("mainnet");
    let attestor_observed_tip_daa = row.get::<Option<i64>, _>(23);
    let effective_daa = effective_resolution_daa(current_daa, attestor_observed_tip_daa);
    let market_id = row.get::<String, _>(0);
    let settle_tx_id = row.get::<Option<String>, _>(12);
    let admission_open = row.get::<bool, _>(20);
    let attestor_waiting = row.get::<bool, _>(24);
    let event = market_event_projection(
        &market_id,
        &state,
        &attestor_status,
        admission_open,
        has_locked_tickets,
        ticket_chain_verified,
        resolution_deadline_daa,
        effective_daa,
        settle_tx_id.as_deref().filter(|_| row.get::<bool, _>(25)),
        attestor_waiting,
    );
    let lifecycle = event.event_lifecycle;
    let mut v = json!({
        "ok": true,
        "id": market_id.clone(),
        "event_id": event.event_id,
        "request_id": row.get::<String,_>(1),
        "hash_a": row.get::<String,_>(2),
        "hash_b": row.get::<String,_>(3),
        "question": row.get::<String,_>(4),
        "outcomes": row.get::<Value,_>(5),
        "fee_bps": row.get::<i32,_>(6),
        "tx_fee_sompi": row.get::<i64,_>(7),
        "fee_xonly": row.get::<String,_>(8),
        "csv_daa": row.get::<i64,_>(9),
        "state": state,
        "participants": row.get::<Value,_>(11),
        "settle_tx_id": settle_tx_id,
        "revealed_secret": row.get::<Option<String>,_>(13),
        "winning_side": row.get::<Option<i32>,_>(14),
        "attestor_status": attestor_status,
        "attestor_waiting_for_deadline": attestor_waiting,
        "attestor_last_error": row.get::<Option<String>,_>(16),
        "attestor_checked_at": row.get::<Option<String>,_>(17),
        "creator_address": row.get::<String,_>(18),
        "request_claimed": row.get::<bool,_>(19),
        "admission_open": admission_open,
        "outcome_resolved_at": row.get::<Option<String>,_>(21),
        "resolution_deadline_daa": resolution_deadline_daa,
        "attestor_observed_tip_daa": attestor_observed_tip_daa,
        "attestor": attestor_disclosure(),
        "current_daa": current_daa,
        "resolution_observed_daa": effective_daa,
        "has_locked_tickets": has_locked_tickets,
        "ticket_chain_status_verified": ticket_chain_verified,
        "ticket_chain_status_error": (!ticket_chain_verified)
            .then_some("Ticket outpoints could not be verified. Refresh after the node catches up."),
        "lifecycle": lifecycle,
        "event": event.to_json(),
        "new_market_funding_enabled": new_market_funding_enabled(),
        "settlement_broadcast_enabled": settlement_broadcast_enabled(),
        "recovery_only": false,
        "bids": bid_json,
    });
    if let Ok(Some(s)) = sqlx::query("SELECT display_name, feed_symbol, strike, ui_html FROM app.market_studio WHERE market_id=$1")
        .bind(row.get::<String,_>(0))
        .fetch_optional(db)
        .await
    {
        v["display_name"] = json!(s.get::<String,_>(0));
        v["feed_symbol"] = json!(s.get::<String,_>(1));
        v["strike"] = json!(s.get::<String,_>(2));
        v["ui_html"] = json!(s.get::<String,_>(3));
        v["has_studio_ui"] = json!(true);
    }
    stamp_roster_catalogue(&mut v);
    Ok(v)
}

async fn join_challenge_handler(
    Extension(db): Extension<Db>,
    Path(id): Path<String>,
    Query(query): Query<JoinChallengeQuery>,
) -> Json<Value> {
    if roster_funding_closed() {
        return recovery_only_refusal();
    }
    if !new_market_funding_enabled() {
        return Json(json!({
            "ok": false,
            "error": MAINNET_FUNDING_PAUSED_REASON,
            "code": MAINNET_FUNDING_PAUSED_CODE,
            "recovery_only": true,
        }));
    }
    let err = |message: String| Json(json!({ "ok": false, "error": message }));
    let (canonical_xonly, owner) =
        match canonical_join_terms(query.side, query.stake_sompi, &query.xonly_hex) {
            Ok(terms) => terms,
            Err(error) => return err(error),
        };
    let market = match sqlx::query(
        "SELECT state, revealed_secret, admission_open FROM app.markets WHERE id=$1",
    )
    .bind(&id)
    .fetch_optional(&db)
    .await
    {
        Ok(Some(market)) => market,
        Ok(None) => return err("no market with this id".into()),
        Err(error) => return err(format!("could not read market: {error}")),
    };
    if !market_accepts_ticket(
        &market.get::<String, _>(0),
        market.get::<Option<String>, _>(1).as_deref(),
    ) {
        return err("this event is no longer accepting tickets".into());
    }
    if !market.get::<bool, _>(2) {
        return err("ticket admission is paused by the market owner".into());
    }
    let nonce = uuid::Uuid::new_v4().to_string();
    let binding = market_join_binding(&id, query.side, &canonical_xonly, query.stake_sompi, &owner);
    record_market_action_nonce(&nonce, &binding);
    Json(json!({
        "ok": true,
        "market_id": id.clone(),
        "side": query.side,
        "stake_sompi": query.stake_sompi,
        "xonly_hex": canonical_xonly,
        "owner_address": owner,
        "nonce": nonce,
        "message": market_join_message(
            &id,
            query.side,
            &canonical_xonly,
            query.stake_sompi,
            &nonce,
        ),
        "expires_in_secs": MARKET_ACTION_NONCE_TTL_SECS,
    }))
}

async fn join_handler(
    Extension(db): Extension<Db>,
    Path(id): Path<String>,
    Json(body): Json<JoinBody>,
) -> Json<Value> {
    if roster_funding_closed() {
        return recovery_only_refusal();
    }
    if !new_market_funding_enabled() {
        return Json(json!({
            "ok": false,
            "error": MAINNET_FUNDING_PAUSED_REASON,
            "code": MAINNET_FUNDING_PAUSED_CODE,
            "recovery_only": true,
        }));
    }
    let err = |m: String| Json(json!({ "ok": false, "error": m }));
    let (canonical_xonly, owner) =
        match canonical_join_terms(body.side, body.stake_sompi, &body.xonly_hex) {
            Ok(terms) => terms,
            Err(error) => return err(error),
        };
    let signer = body.signer_address.trim();
    if signer != owner {
        return err("the signing wallet does not own this ticket public key".into());
    }
    let signed_message = market_join_message(
        &id,
        body.side,
        &canonical_xonly,
        body.stake_sompi,
        body.nonce.trim(),
    );
    match crate::kaspa_msg::verify_message(signer, &signed_message, body.signature.trim()) {
        Ok(true) => {}
        Ok(false) => return err("the ticket signature does not match its public key".into()),
        Err(_) => return err("the ticket signature is malformed".into()),
    }
    let binding = market_join_binding(&id, body.side, &canonical_xonly, body.stake_sompi, &owner);
    if !consume_market_action_nonce(body.nonce.trim(), &binding) {
        return err("the ticket challenge is invalid, expired, or already used".into());
    };
    let mut tx = match db.begin().await {
        Ok(t) => t,
        Err(e) => return err(format!("db: {e}")),
    };
    // The market row is the lifecycle mutex. Resolver ingestion, freezing, and joining all take
    // this same lock before changing state, so a ticket cannot be inserted behind an observed
    // resolution or a freeze.
    let gate = match sqlx::query(
        "SELECT state, revealed_secret, request_id, hash_a, hash_b, admission_open
         FROM app.markets WHERE id=$1 FOR UPDATE",
    )
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await
    {
        Ok(v) => v,
        Err(e) => return err(format!("db: {e}")),
    };
    let Some(gate) = gate else {
        return err("no market with this id".into());
    };
    let state: String = gate.get(0);
    let revealed_secret: Option<String> = gate.get(1);
    let request_id: String = gate.get(2);
    let hash_a: String = gate.get(3);
    let hash_b: String = gate.get(4);
    if !market_accepts_ticket(&state, revealed_secret.as_deref()) {
        return err("this event is no longer accepting tickets".into());
    }
    if !gate.get::<bool, _>(5) {
        return err("ticket admission is paused by the market owner".into());
    }
    let observation = observe_attestation_locked(&mut tx, &id, &request_id, &hash_a, &hash_b).await;
    match observation {
        Ok(AttestationObservation::Known(AttestationState::Pending)) => {
            if let Err(error) = require_market_funding_window(&mut tx, &id).await {
                return err(error);
            }
        }
        Ok(AttestationObservation::Known(
            AttestationState::Usable { .. } | AttestationState::ClosedUnusable,
        )) => {
            if let Err(e) = tx.commit().await {
                return err(format!("could not close the resolved market: {e}"));
            }
            return err("this event is no longer accepting tickets".into());
        }
        Ok(AttestationObservation::Known(AttestationState::Quarantined(reason))) => {
            if let Err(e) = tx.commit().await {
                return err(format!("could not record the quarantined result: {e}"));
            }
            return err(format!("the attestor quarantined this result: {reason}"));
        }
        Ok(AttestationObservation::Known(AttestationState::Invalid(reason))) => {
            if let Err(e) = tx.commit().await {
                return err(format!("could not quarantine the invalid result: {e}"));
            }
            return err(format!("attestor result is invalid: {reason}"));
        }
        Ok(AttestationObservation::Unavailable) => {
            let e = "the attestor status is unavailable; this market is paused";
            if let Err(commit_error) = tx.commit().await {
                return err(format!("{e}; could not store that failure: {commit_error}"));
            }
            return err(e.into());
        }
        Err(e) => return err(e),
    }
    let duplicate: bool = match sqlx::query_scalar(
        "SELECT EXISTS(
             SELECT 1 FROM app.market_bids
             WHERE market_id=$1 AND side=$2 AND lower(btrim(xonly_hex))=$3
         )",
    )
    .bind(&id)
    .bind(i32::from(body.side))
    .bind(&canonical_xonly)
    .fetch_one(&mut *tx)
    .await
    {
        Ok(duplicate) => duplicate,
        Err(error) => return err(format!("could not check ticket ownership: {error}")),
    };
    if duplicate {
        return err("this wallet already has a ticket on this side of the market".into());
    }
    let bid_id = uuid::Uuid::new_v4().to_string();
    if let Err(e) = sqlx::query(
        "INSERT INTO app.market_bids (id, market_id, side, xonly_hex, stake_sompi, state) VALUES ($1,$2,$3,$4,$5,'intent')",
    )
    .bind(&bid_id)
    .bind(&id)
    .bind(body.side as i32)
    .bind(&canonical_xonly)
    .bind(body.stake_sompi as i64)
    .execute(&mut *tx)
    .await
    {
        return err(format!("could not record the ticket: {e}"));
    }
    if let Err(e) = tx.commit().await {
        return err(format!("could not record the ticket: {e}"));
    }
    Json(
        json!({ "ok": true, "bid_id": bid_id, "side": body.side, "stake_sompi": body.stake_sompi }),
    )
}

async fn market_creator_for_challenge(db: &Db, id: &str) -> Result<String, String> {
    let market =
        sqlx::query("SELECT state, creator_address, request_id FROM app.markets WHERE id=$1")
            .bind(id)
            .fetch_optional(db)
            .await
            .map_err(|error| format!("could not read market owner: {error}"))?
            .ok_or_else(|| "no market with this id".to_string())?;
    if market.get::<String, _>(0) != "joining" {
        return Err("this market is no longer open to freeze".into());
    }
    let stored_owner: String = market.get(1);
    if !stored_owner.trim().is_empty() {
        return Ok(stored_owner);
    }
    let request_id: String = market.get(2);
    fetch_booking_identity(&request_id)
        .await?
        .owner
        .ok_or_else(|| "the attestor booking has no owner wallet".to_string())
}

async fn freeze_challenge_handler(
    Extension(db): Extension<Db>,
    Path(id): Path<String>,
    Query(query): Query<FreezeChallengeQuery>,
) -> Json<Value> {
    if roster_funding_closed() {
        return recovery_only_refusal();
    }
    if !new_market_funding_enabled() {
        return Json(json!({
            "ok": false,
            "error": MAINNET_FUNDING_PAUSED_REASON,
            "code": MAINNET_FUNDING_PAUSED_CODE,
            "recovery_only": true,
        }));
    }
    let selected_bid_ids = match canonical_freeze_roster(query.bid_ids.split(',')) {
        Ok(bid_ids) => bid_ids,
        Err(error) => return Json(json!({ "ok": false, "error": error })),
    };
    let owner = match market_creator_for_challenge(&db, &id).await {
        Ok(owner) => owner,
        Err(error) => return Json(json!({ "ok": false, "error": error })),
    };
    let selected = match sqlx::query(
        "SELECT id, side, state FROM app.market_bids
         WHERE market_id=$1 AND id=ANY($2)",
    )
    .bind(&id)
    .bind(&selected_bid_ids)
    .fetch_all(&db)
    .await
    {
        Ok(selected) => selected,
        Err(error) => {
            return Json(json!({
                "ok": false,
                "error": format!("could not validate frozen roster: {error}")
            }))
        }
    };
    if selected.len() != selected_bid_ids.len()
        || selected
            .iter()
            .any(|ticket| ticket.get::<String, _>(2) != "intent")
    {
        return Json(json!({
            "ok": false,
            "error": "the frozen roster contains an unknown or unavailable ticket"
        }));
    }
    let has_yes = selected.iter().any(|ticket| ticket.get::<i32, _>(1) == 0);
    let has_no = selected.iter().any(|ticket| ticket.get::<i32, _>(1) == 1);
    if !has_yes || !has_no {
        return Json(json!({
            "ok": false,
            "error": "freeze needs at least one YES ticket and one NO ticket"
        }));
    }
    let roster_hash = freeze_roster_hash(&selected_bid_ids);
    let nonce = uuid::Uuid::new_v4().to_string();
    let binding = market_freeze_binding(&id, &owner, &roster_hash);
    record_market_action_nonce(&nonce, &binding);
    Json(json!({
        "ok": true,
        "market_id": id.clone(),
        "owner_address": owner,
        "selected_bid_ids": selected_bid_ids.clone(),
        "roster_hash": roster_hash.clone(),
        "nonce": nonce,
        "message": market_freeze_message(&id, &roster_hash, &nonce),
        "expires_in_secs": MARKET_ACTION_NONCE_TTL_SECS,
    }))
}

async fn prune_challenge_handler(
    Extension(db): Extension<Db>,
    Path(id): Path<String>,
    Query(query): Query<PruneChallengeQuery>,
) -> Json<Value> {
    let rejected_bid_ids = match canonical_prune_roster(query.bid_ids.split(',')) {
        Ok(bid_ids) => bid_ids,
        Err(error) => return Json(json!({ "ok": false, "error": error })),
    };
    let owner = match market_creator_for_challenge(&db, &id).await {
        Ok(owner) => owner,
        Err(error) => return Json(json!({ "ok": false, "error": error })),
    };
    if !rejected_bid_ids.is_empty() {
        let available: i64 = match sqlx::query_scalar(
            "SELECT COUNT(*) FROM app.market_bids
             WHERE market_id=$1 AND id=ANY($2) AND state='intent'",
        )
        .bind(&id)
        .bind(&rejected_bid_ids)
        .fetch_one(&db)
        .await
        {
            Ok(available) => available,
            Err(error) => {
                return Json(json!({
                    "ok": false,
                    "error": format!("could not validate roster update: {error}")
                }))
            }
        };
        if available != rejected_bid_ids.len() as i64 {
            return Json(json!({
                "ok": false,
                "error": "the roster update contains an unknown or unavailable ticket"
            }));
        }
    }
    let roster_hash = freeze_roster_hash(&rejected_bid_ids);
    let nonce = uuid::Uuid::new_v4().to_string();
    let binding = market_prune_binding(&id, &owner, &roster_hash, query.admission_open);
    record_market_action_nonce(&nonce, &binding);
    Json(json!({
        "ok": true,
        "market_id": id.clone(),
        "owner_address": owner,
        "rejected_bid_ids": rejected_bid_ids.clone(),
        "roster_hash": roster_hash.clone(),
        "admission_open": query.admission_open,
        "nonce": nonce,
        "message": market_prune_message(
            &id,
            &roster_hash,
            query.admission_open,
            &nonce,
        ),
        "expires_in_secs": MARKET_ACTION_NONCE_TTL_SECS,
    }))
}

async fn prune_handler(
    Extension(db): Extension<Db>,
    Path(id): Path<String>,
    Json(body): Json<PruneBody>,
) -> Json<Value> {
    let err = |message: String| Json(json!({ "ok": false, "error": message }));
    let rejected_bid_ids = match canonical_prune_roster(body.bid_ids.iter().map(String::as_str)) {
        Ok(bid_ids) => bid_ids,
        Err(error) => return err(error),
    };
    let roster_hash = freeze_roster_hash(&rejected_bid_ids);
    let owner = match market_creator_for_challenge(&db, &id).await {
        Ok(owner) => owner,
        Err(error) => return err(error),
    };
    let signer = body.signer_address.trim();
    if signer != owner {
        return err("the signing wallet is not the market owner".into());
    }
    let message = market_prune_message(&id, &roster_hash, body.admission_open, body.nonce.trim());
    match crate::kaspa_msg::verify_message(signer, &message, body.signature.trim()) {
        Ok(true) => {}
        Ok(false) => return err("the roster signature does not match the market owner".into()),
        Err(_) => return err("the roster signature is malformed".into()),
    }
    let binding = market_prune_binding(&id, &owner, &roster_hash, body.admission_open);
    if !consume_market_action_nonce(body.nonce.trim(), &binding) {
        return err("the roster challenge is invalid, expired, or already used".into());
    }
    let mut tx = match db.begin().await {
        Ok(tx) => tx,
        Err(error) => return err(format!("could not start roster update: {error}")),
    };
    let market = match sqlx::query(
        "SELECT state, creator_address, request_id FROM app.markets WHERE id=$1 FOR UPDATE",
    )
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await
    {
        Ok(Some(market)) => market,
        Ok(None) => return err("no market with this id".into()),
        Err(error) => return err(format!("could not lock roster update: {error}")),
    };
    if market.get::<String, _>(0) != "joining" {
        return err("this market is no longer open for roster updates".into());
    }
    let mut stored_owner: String = market.get(1);
    if stored_owner.trim().is_empty() {
        let request_id: String = market.get(2);
        stored_owner = match fetch_booking_identity(&request_id).await {
            Ok(booking) => match booking.owner {
                Some(owner) => owner,
                None => return err("the attestor booking has no owner wallet".into()),
            },
            Err(error) => return err(error),
        };
        if let Err(error) = sqlx::query(
            "UPDATE app.markets SET creator_address=$2 WHERE id=$1 AND creator_address=''",
        )
        .bind(&id)
        .bind(&stored_owner)
        .execute(&mut *tx)
        .await
        {
            return err(format!("could not record legacy market ownership: {error}"));
        }
    }
    if stored_owner != signer {
        return err("the authenticated wallet is not the market owner".into());
    }
    let rejected = if rejected_bid_ids.is_empty() {
        0
    } else {
        match sqlx::query(
            "DELETE FROM app.market_bids
             WHERE market_id=$1 AND id=ANY($2) AND state='intent'",
        )
        .bind(&id)
        .bind(&rejected_bid_ids)
        .execute(&mut *tx)
        .await
        {
            Ok(result) => result.rows_affected(),
            Err(error) => return err(format!("could not reject ticket intents: {error}")),
        }
    };
    if rejected != rejected_bid_ids.len() as u64 {
        return err("the signed roster changed before it could be updated".into());
    }
    if let Err(error) = sqlx::query("UPDATE app.markets SET admission_open=$2 WHERE id=$1")
        .bind(&id)
        .bind(body.admission_open)
        .execute(&mut *tx)
        .await
    {
        return err(format!("could not update ticket admission: {error}"));
    }
    if let Err(error) = tx.commit().await {
        return err(format!("could not commit roster update: {error}"));
    }
    Json(json!({
        "ok": true,
        "admission_open": body.admission_open,
        "rejected_intent_count": rejected,
    }))
}

async fn freeze_handler(
    Extension(db): Extension<Db>,
    Path(id): Path<String>,
    Json(body): Json<FreezeBody>,
) -> Json<Value> {
    if roster_funding_closed() {
        return recovery_only_refusal();
    }
    if !new_market_funding_enabled() {
        return Json(json!({
            "ok": false,
            "error": MAINNET_FUNDING_PAUSED_REASON,
            "code": MAINNET_FUNDING_PAUSED_CODE,
            "recovery_only": true,
        }));
    }
    let err = |message: String| Json(json!({ "ok": false, "error": message }));
    let selected_bid_ids = match canonical_freeze_roster(body.bid_ids.iter().map(String::as_str)) {
        Ok(bid_ids) => bid_ids,
        Err(error) => return err(error),
    };
    let roster_hash = freeze_roster_hash(&selected_bid_ids);
    let owner = match market_creator_for_challenge(&db, &id).await {
        Ok(owner) => owner,
        Err(error) => return err(error),
    };
    let signer = body.signer_address.trim();
    if signer != owner {
        return err("the signing wallet is not the market owner".into());
    }
    let message = market_freeze_message(&id, &roster_hash, body.nonce.trim());
    match crate::kaspa_msg::verify_message(signer, &message, body.signature.trim()) {
        Ok(true) => {}
        Ok(false) => return err("the freeze signature does not match the market owner".into()),
        Err(_) => return err("the freeze signature is malformed".into()),
    }
    let binding = market_freeze_binding(&id, &owner, &roster_hash);
    if !consume_market_action_nonce(body.nonce.trim(), &binding) {
        return err("the freeze challenge is invalid, expired, or already used".into());
    }
    match freeze_market(&db, &id, signer, &selected_bid_ids).await {
        Ok(value) => Json(value),
        Err(error) => Json(json!({ "ok": false, "error": error })),
    }
}

async fn freeze_market(
    db: &Db,
    id: &str,
    authenticated_owner: &str,
    selected_bid_ids: &[String],
) -> Result<Value, String> {
    if roster_funding_closed() {
        return Err(PARIMUTUEL_RECOVERY_ONLY_REASON.into());
    }
    if !new_market_funding_enabled() {
        return Err(MAINNET_FUNDING_PAUSED_REASON.into());
    }
    let mut tx = db.begin().await.map_err(|e| format!("db: {e}"))?;
    let market = sqlx::query(
        "SELECT state, request_id, hash_a, hash_b, creator_address
         FROM app.markets WHERE id=$1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("db: {e}"))?
    .ok_or_else(|| "no market with this id".to_string())?;
    let state: String = market.get(0);
    if state != "joining" {
        return Err("this market is no longer open to freeze".into());
    }
    let request_id: String = market.get(1);
    let hash_a: String = market.get(2);
    let hash_b: String = market.get(3);
    let mut creator_address: String = market.get(4);
    if creator_address.trim().is_empty() {
        creator_address = fetch_booking_identity(&request_id)
            .await?
            .owner
            .ok_or_else(|| "the attestor booking has no owner wallet".to_string())?;
        sqlx::query("UPDATE app.markets SET creator_address=$2 WHERE id=$1 AND creator_address=''")
            .bind(id)
            .bind(&creator_address)
            .execute(&mut *tx)
            .await
            .map_err(|error| format!("could not record legacy market ownership: {error}"))?;
    }
    if creator_address != authenticated_owner {
        return Err("the authenticated wallet is not the market owner".into());
    }
    let observation = observe_attestation_locked(&mut tx, id, &request_id, &hash_a, &hash_b).await;
    match observation {
        Ok(AttestationObservation::Known(AttestationState::Pending)) => {
            require_market_funding_window(&mut tx, id).await?;
        }
        Ok(AttestationObservation::Known(
            AttestationState::Usable { .. } | AttestationState::ClosedUnusable,
        )) => {
            tx.commit()
                .await
                .map_err(|e| format!("could not close the resolved market: {e}"))?;
            return Err("this event resolved before its ticket list could freeze".into());
        }
        Ok(AttestationObservation::Known(AttestationState::Quarantined(reason))) => {
            tx.commit()
                .await
                .map_err(|e| format!("could not record the quarantined result: {e}"))?;
            return Err(format!("the attestor quarantined this result: {reason}"));
        }
        Ok(AttestationObservation::Known(AttestationState::Invalid(reason))) => {
            tx.commit()
                .await
                .map_err(|e| format!("could not quarantine the invalid result: {e}"))?;
            return Err(format!("attestor result is invalid: {reason}"));
        }
        Ok(AttestationObservation::Unavailable) => {
            let error = "the attestor status is unavailable; this market is paused";
            tx.commit()
                .await
                .map_err(|e| format!("{error}; could not store that failure: {e}"))?;
            return Err(error.into());
        }
        Err(error) => return Err(error),
    }
    let bids = sqlx::query(
        "SELECT side, xonly_hex, stake_sompi
         FROM app.market_bids
         WHERE market_id=$1 AND id=ANY($2) AND state='intent'
         ORDER BY created_at, id",
    )
    .bind(id)
    .bind(selected_bid_ids)
    .fetch_all(&mut *tx)
    .await
    .map_err(|e| format!("could not read tickets: {e}"))?;
    if bids.len() != selected_bid_ids.len() {
        return Err("the signed frozen roster contains an unknown or unavailable ticket".into());
    }
    let non_intent_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM app.market_bids WHERE market_id=$1 AND state<>'intent'",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|error| format!("could not validate open tickets: {error}"))?;
    if non_intent_count != 0 {
        return Err("an open market contains a ticket that is no longer an unpaid intent".into());
    }
    let mut yes = Vec::new();
    let mut no = Vec::new();
    for b in &bids {
        let side: i32 = b.get(0);
        let x: String = b.get(1);
        let stake: i64 = b.get(2);
        if !matches!(side, 0 | 1) {
            return Err("stored ticket has an invalid side".into());
        }
        let st = u64::try_from(stake).map_err(|_| "stored ticket has an invalid stake")?;
        if st == 0 {
            return Err("stored ticket has an invalid stake".into());
        }
        let pk = decode32(&x, "xonly")?;
        let leg = Leg {
            xonly: pk,
            stake: st,
        };
        if side == 0 {
            yes.push(leg);
        } else {
            no.push(leg);
        }
    }
    yes = sort_legs(yes);
    no = sort_legs(no);
    if yes.is_empty() || no.is_empty() {
        return Err("freeze needs at least one YES ticket and one NO ticket".into());
    }
    let parts = json!({
        "yes": yes.iter().map(|l| json!({"xonly_hex": hex::encode(l.xonly), "stake_sompi": l.stake})).collect::<Vec<_>>(),
        "no": no.iter().map(|l| json!({"xonly_hex": hex::encode(l.xonly), "stake_sompi": l.stake})).collect::<Vec<_>>(),
    });
    let excluded = sqlx::query(
        "DELETE FROM app.market_bids
         WHERE market_id=$1 AND state='intent' AND NOT (id=ANY($2))",
    )
    .bind(id)
    .bind(selected_bid_ids)
    .execute(&mut *tx)
    .await
    .map_err(|error| format!("could not exclude unselected ticket intents: {error}"))?
    .rows_affected();
    let result = sqlx::query("UPDATE app.markets SET state='frozen', participants=$2, frozen_at=now() WHERE id=$1 AND state='joining'")
        .bind(id)
        .bind(&parts)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("freeze failed: {e}"))?;
    if result.rows_affected() != 1 {
        return Err("this market is no longer open to freeze".into());
    }
    tx.commit()
        .await
        .map_err(|e| format!("freeze failed: {e}"))?;
    Ok(json!({
        "ok": true,
        "state": "frozen",
        "participants": parts,
        "selected_bid_ids": selected_bid_ids,
        "excluded_intent_count": excluded,
    }))
}

fn params_from_market(
    m: &Value,
    owner: [u8; 32],
    side: u8,
    stake: u64,
) -> Result<ParimutuelParams, String> {
    let parse_side = |key: &str| -> Result<Vec<Leg>, String> {
        let arr = m
            .pointer(&format!("/participants/{key}"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        arr.into_iter()
            .map(|x| {
                Ok(Leg {
                    xonly: decode32(
                        x.get("xonly_hex").and_then(Value::as_str).unwrap_or(""),
                        "xonly",
                    )?,
                    stake: x
                        .get("stake_sompi")
                        .and_then(Value::as_u64)
                        .ok_or("invalid frozen stake")?,
                })
            })
            .collect()
    };
    let setting = |key: &str, fallback| match m.get(key) {
        None => Ok(fallback),
        Some(value) => value.as_u64().ok_or_else(|| format!("invalid {key}")),
    };
    let p = ParimutuelParams {
        owner,
        side,
        stake_sompi: stake,
        h_a: decode32(
            m.get("hash_a").and_then(Value::as_str).unwrap_or(""),
            "hash_a",
        )?,
        h_b: decode32(
            m.get("hash_b").and_then(Value::as_str).unwrap_or(""),
            "hash_b",
        )?,
        yes: parse_side("yes")?,
        no: parse_side("no")?,
        fee_bps: u16::try_from(setting("fee_bps", u64::from(DEFAULT_FEE_BPS))?)
            .map_err(|_| "fee_bps exceeds the supported range")?,
        tx_fee_sompi: setting("tx_fee_sompi", DEFAULT_TX_FEE_SOMPI)?,
        fee_pk: decode32(
            m.get("fee_xonly").and_then(Value::as_str).unwrap_or(""),
            "fee_xonly",
        )?,
        min_sequence: setting("csv_daa", DEFAULT_CSV_DAA)?,
    };
    validate_params(&p)?;
    Ok(p)
}

fn ticket_contract(market: &Value, bid: &Value) -> Result<(String, Vec<u8>), String> {
    let owner = decode32(
        bid.get("xonly_hex").and_then(Value::as_str).unwrap_or(""),
        "xonly",
    )?;
    let side = bid
        .get("side")
        .and_then(Value::as_i64)
        .and_then(|side| u8::try_from(side).ok())
        .ok_or_else(|| "stored ticket has an invalid side".to_string())?;
    let stake = bid
        .get("stake_sompi")
        .and_then(Value::as_i64)
        .and_then(|stake| u64::try_from(stake).ok())
        .ok_or_else(|| "stored ticket has an invalid stake".to_string())?;
    let params = params_from_market(market, owner, side, stake)?;
    let redeem = redeem_parimutuel_bid(&params)?;
    Ok((p2sh_address(&redeem, "mainnet"), redeem))
}

async fn bid_spec_handler(
    Extension(db): Extension<Db>,
    Path((id, bid_id)): Path<(String, String)>,
) -> Json<Value> {
    let err = |m: String| Json(json!({ "ok": false, "error": m }));
    let m = match load_market(&db, &id).await {
        Ok(v) => v,
        Err(e) => return err(e),
    };
    let bid = m
        .get("bids")
        .and_then(Value::as_array)
        .and_then(|a| {
            a.iter()
                .find(|b| b.get("id").and_then(Value::as_str) == Some(bid_id.as_str()))
        })
        .cloned();
    let bid = match bid {
        Some(b) => b,
        None => return err("unknown ticket".into()),
    };
    let bid_state = bid.get("state").and_then(Value::as_str);
    let market_state = m.get("state").and_then(Value::as_str);
    if bid_state == Some("intent") {
        if roster_funding_closed() {
            return recovery_only_refusal();
        }
        if !new_market_funding_enabled() {
            return Json(json!({
                "ok": false,
                "error": MAINNET_FUNDING_PAUSED_REASON,
                "code": MAINNET_FUNDING_PAUSED_CODE,
                "recovery_only": true,
            }));
        }
        if market_state != Some("frozen") {
            return err("freeze the roster before locking a ticket".into());
        }
    } else if bid_state != Some("locked") {
        return err("this ticket cannot be built".into());
    } else if !matches!(
        market_state,
        Some("frozen") | Some("funded") | Some("expired")
    ) {
        return err("this locked ticket has no recoverable frozen roster".into());
    }
    let owner = match decode32(
        bid.get("xonly_hex").and_then(Value::as_str).unwrap_or(""),
        "xonly",
    ) {
        Ok(o) => o,
        Err(e) => return err(e),
    };
    let side = bid.get("side").and_then(Value::as_i64).unwrap_or(0) as u8;
    let stake = bid.get("stake_sompi").and_then(Value::as_i64).unwrap_or(0) as u64;
    let p = match params_from_market(&m, owner, side, stake) {
        Ok(p) => p,
        Err(e) => return err(e),
    };
    let redeem = match redeem_parimutuel_bid(&p) {
        Ok(r) => r,
        Err(e) => return err(e),
    };
    let parts = m.get("participants").cloned().unwrap_or(json!({}));
    Json(json!({
        "ok": true,
        "kind": "parimutuel_bid",
        "stake_sompi": stake,
        "hash_a_hex": hex::encode(p.h_a),
        "hash_b_hex": hex::encode(p.h_b),
        "side": side,
        "participants": parts,
        "fee_bps": p.fee_bps,
        "fee_sompi": p.tx_fee_sompi,
        "fee_to_pubkey_hex": hex::encode(p.fee_pk),
        "lock_daa": p.min_sequence,
        "refund_pubkey_hex": hex::encode(p.owner),
        "p2sh": p2sh_address(&redeem, "mainnet"),
        "redeem_hex": hex::encode(&redeem),
        "redeem_len": redeem.len(),
    }))
}

#[derive(Deserialize)]
struct BidLockedBody {
    deploy_tx_id: String,
    p2sh: String,
    outpoint_index: u32,
}

async fn bid_locked_handler(
    Extension(db): Extension<Db>,
    Path((id, bid_id)): Path<(String, String)>,
    Json(body): Json<BidLockedBody>,
) -> Json<Value> {
    match mark_bid_locked(
        &db,
        &id,
        &bid_id,
        body.deploy_tx_id.trim(),
        body.p2sh.trim(),
        body.outpoint_index,
    )
    .await
    {
        Ok(()) => Json(json!({ "ok": true })),
        Err(e) => Json(json!({ "ok": false, "error": e })),
    }
}

async fn mark_bid_locked(
    db: &Db,
    market_id: &str,
    bid_id: &str,
    deploy_tx_id: &str,
    p2sh: &str,
    outpoint_index: u32,
) -> Result<(), String> {
    let deploy_tx_id = deploy_tx_id.trim().trim_start_matches("0x").to_lowercase();
    if deploy_tx_id.len() != 64 || !deploy_tx_id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("deploy_tx_id must be a 64-char hex transaction id".into());
    }
    let mut db_tx = db.begin().await.map_err(|e| format!("db: {e}"))?;
    let market = sqlx::query(
        "SELECT request_id, hash_a, hash_b, question, outcomes, fee_bps, tx_fee_sompi,
                fee_xonly, csv_daa, state, participants, revealed_secret, winning_side,
                frozen_at IS NOT NULL
         FROM app.markets WHERE id=$1 FOR UPDATE",
    )
    .bind(market_id)
    .fetch_optional(&mut *db_tx)
    .await
    .map_err(|e| format!("could not lock market: {e}"))?
    .ok_or_else(|| "no market with this id".to_string())?;
    let request_id: String = market.get(0);
    let hash_a: String = market.get(1);
    let hash_b: String = market.get(2);
    let state: String = market.get(9);
    let has_frozen_params: bool = market.get(13);
    let market_value = json!({
        "hash_a": hash_a,
        "hash_b": hash_b,
        "question": market.get::<String, _>(3),
        "outcomes": market.get::<Value, _>(4),
        "fee_bps": market.get::<i32, _>(5),
        "tx_fee_sompi": market.get::<i64, _>(6),
        "fee_xonly": market.get::<String, _>(7),
        "csv_daa": market.get::<i64, _>(8),
        "state": state,
        "participants": market.get::<Value, _>(10),
        "revealed_secret": market.get::<Option<String>, _>(11),
        "winning_side": market.get::<Option<i32>, _>(12),
    });
    let bid_row = sqlx::query(
        "SELECT side, xonly_hex, stake_sompi, deploy_tx_id, p2sh, deploy_outpoint_index, state
         FROM app.market_bids WHERE market_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(market_id)
    .bind(bid_id)
    .fetch_optional(&mut *db_tx)
    .await
    .map_err(|e| format!("could not lock ticket: {e}"))?
    .ok_or_else(|| "ticket not found".to_string())?;
    let bid = json!({
        "id": bid_id,
        "side": bid_row.get::<i32, _>(0),
        "xonly_hex": bid_row.get::<String, _>(1),
        "stake_sompi": bid_row.get::<i64, _>(2),
        "deploy_tx_id": bid_row.get::<Option<String>, _>(3),
        "p2sh": bid_row.get::<Option<String>, _>(4),
        "deploy_outpoint_index": bid_row.get::<Option<i64>, _>(5),
        "state": bid_row.get::<String, _>(6),
    });
    let cur = bid.get("state").and_then(Value::as_str).unwrap_or("");
    if cur == "intent" && roster_funding_closed() {
        return Err(PARIMUTUEL_RECOVERY_ONLY_REASON.into());
    }
    if cur == "intent" && !new_market_funding_enabled() {
        return Err(MAINNET_FUNDING_PAUSED_REASON.into());
    }
    if cur == "intent" {
        let observation =
            observe_attestation_locked(&mut db_tx, market_id, &request_id, &hash_a, &hash_b)
                .await?;
        match observation {
            AttestationObservation::Known(AttestationState::Pending) => {
                require_market_funding_window(&mut db_tx, market_id).await?;
            }
            AttestationObservation::Known(AttestationState::Usable { .. })
            | AttestationObservation::Known(AttestationState::ClosedUnusable) => {
                db_tx
                    .commit()
                    .await
                    .map_err(|error| format!("could not close the resolved market: {error}"))?;
                return Err("this event resolved before the ticket lock was recorded".into());
            }
            AttestationObservation::Known(AttestationState::Quarantined(reason)) => {
                db_tx
                    .commit()
                    .await
                    .map_err(|error| format!("could not record the quarantined result: {error}"))?;
                return Err(format!("the attestor quarantined this result: {reason}"));
            }
            AttestationObservation::Known(AttestationState::Invalid(reason)) => {
                db_tx
                    .commit()
                    .await
                    .map_err(|error| format!("could not quarantine the invalid result: {error}"))?;
                return Err(format!("attestor result is invalid: {reason}"));
            }
            AttestationObservation::Unavailable => {
                db_tx
                    .commit()
                    .await
                    .map_err(|error| format!("could not store attestor unavailability: {error}"))?;
                return Err("the attestor status is unavailable; this market is paused".into());
            }
        }
    }
    let (expected_p2sh, _) = ticket_contract(&market_value, &bid)?;
    let submitted = Address::try_from(p2sh).map_err(|e| format!("p2sh: {e}"))?;
    if submitted.version != Version::ScriptHash
        || submitted.prefix != prefix_for_network("mainnet")
        || submitted.to_string() != p2sh
        || p2sh != expected_p2sh
    {
        return Err("submitted p2sh does not match this ticket's frozen covenant".into());
    }
    if !market_accepts_lock_record(&state, cur, has_frozen_params) {
        return Err("this market cannot accept a new ticket lock".into());
    }
    if cur == "locked" {
        let same_tx = bid
            .get("deploy_tx_id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .eq_ignore_ascii_case(&deploy_tx_id);
        let same_p2sh = bid.get("p2sh").and_then(Value::as_str) == Some(p2sh);
        let same_index = bid.get("deploy_outpoint_index").and_then(Value::as_i64)
            == Some(i64::from(outpoint_index));
        if same_tx && same_p2sh && same_index {
            db_tx
                .commit()
                .await
                .map_err(|e| format!("could not finish the idempotent lock: {e}"))?;
            return Ok(());
        }
        let missing_legacy_index = same_tx
            && same_p2sh
            && bid
                .get("deploy_outpoint_index")
                .and_then(Value::as_i64)
                .is_none();
        if !missing_legacy_index {
            return Err("ticket already locked to a different outpoint".into());
        }
    } else if cur != "intent" {
        return Err("ticket is not waiting to lock".into());
    }
    let stake = bid
        .get("stake_sompi")
        .and_then(Value::as_i64)
        .and_then(|stake| u64::try_from(stake).ok())
        .ok_or_else(|| "stored ticket has an invalid stake".to_string())?;
    let client = client_for_network("mainnet").await?;
    let utxos = client
        .get_utxos_by_addresses(vec![submitted])
        .await
        .map_err(|e| format!("utxos: {e}"))?;
    let found = utxos.iter().any(|u| {
        u.utxo_entry.amount == stake
            && u.outpoint
                .transaction_id
                .to_string()
                .eq_ignore_ascii_case(&deploy_tx_id)
            && u.outpoint.index == outpoint_index
    });
    if !found {
        return Err("the exact submitted ticket outpoint is not an unspent confirmed UTXO".into());
    }
    let existing = sqlx::query_scalar::<_, String>(
        "SELECT id FROM app.market_bids
         WHERE lower(btrim(deploy_tx_id))=$1 AND deploy_outpoint_index=$2
           AND id<>$3
         LIMIT 1 FOR UPDATE",
    )
    .bind(&deploy_tx_id)
    .bind(i64::from(outpoint_index))
    .bind(bid_id)
    .fetch_optional(&mut *db_tx)
    .await
    .map_err(|error| format!("could not check ticket outpoint ownership: {error}"))?;
    if existing.is_some() {
        return Err("this exact deploy outpoint is already recorded for another ticket".into());
    }
    let r = sqlx::query(
        "UPDATE app.market_bids
         SET deploy_tx_id=$3, p2sh=$4, deploy_outpoint_index=$5, state='locked',
             chain_spent=false, chain_spent_checked_at=now()
         WHERE id=$2 AND market_id=$1
           AND (state='intent' OR (state='locked' AND deploy_tx_id=$3 AND p2sh=$4 AND deploy_outpoint_index IS NULL))",
    )
        .bind(market_id)
        .bind(bid_id)
        .bind(&deploy_tx_id)
        .bind(p2sh)
        .bind(i64::from(outpoint_index))
        .execute(&mut *db_tx)
        .await
        .map_err(|e| format!("update failed: {e}"))?;
    if r.rows_affected() != 1 {
        return Err("ticket not found or already locked".into());
    }
    sqlx::query(
        "UPDATE app.markets SET state='funded'
         WHERE id=$1 AND state='frozen'
           AND NOT EXISTS (SELECT 1 FROM app.market_bids WHERE market_id=$1 AND state <> 'locked')",
    )
    .bind(market_id)
    .execute(&mut *db_tx)
    .await
    .map_err(|e| format!("could not advance the funded market: {e}"))?;
    db_tx
        .commit()
        .await
        .map_err(|e| format!("could not commit the ticket lock: {e}"))?;
    Ok(())
}

async fn event_index_handler(Extension(db): Extension<Db>) -> Json<Value> {
    let markets = list_handler(Extension(db)).await.0;
    let mut events = Vec::new();
    if let Some(rows) = markets.get("markets").and_then(Value::as_array) {
        events.extend(rows.iter().cloned());
    }
    if let Some(rows) = markets.get("legacy_markets").and_then(Value::as_array) {
        events.extend(rows.iter().cloned());
    }
    let mut index = json!({
        "ok": markets.get("ok").and_then(Value::as_bool).unwrap_or(false),
        "events": events,
        "recovery_only": false,
        "new_market_funding_enabled": new_market_funding_enabled(),
        "settlement_broadcast_enabled": settlement_broadcast_enabled(),
    });
    stamp_roster_catalogue(&mut index);
    Json(index)
}

async fn attestor_monitor_handler(Extension(db): Extension<Db>) -> crate::IndexRead {
    let markets = list_handler(Extension(db)).await.0;
    attestor_monitor(&markets)
}

fn attestor_monitor(markets: &Value) -> crate::IndexRead {
    let (Some(true), Some(visible), Some(legacy)) = (
        markets["ok"].as_bool(),
        markets["markets"].as_array(),
        markets["legacy_markets"].as_array(),
    ) else {
        return crate::unavailable_read("Event monitoring is temporarily unavailable.");
    };
    let mut counts = json!({
        "pending": 0,
        "usable": 0,
        "quarantined": 0,
        "invalid": 0,
        "unavailable": 0,
        "overdue": 0,
        "settled": 0,
        "settlement_unverified": 0
    });
    let mut alerts = Vec::new();
    for market in visible.iter().chain(legacy) {
        let lifecycle = market
            .get("event")
            .and_then(|event| event.get("event_lifecycle"))
            .and_then(Value::as_str)
            .or_else(|| market.get("lifecycle").and_then(Value::as_str))
            .unwrap_or("unavailable");
        let attestor = market
            .get("attestor_status")
            .and_then(Value::as_str)
            .unwrap_or("unavailable");
        let key = if lifecycle == "resolution_overdue" {
            "overdue"
        } else if lifecycle == "settled" {
            if market
                .pointer("/event/settlement_state")
                .and_then(Value::as_str)
                == Some("settled_on_chain")
            {
                "settled"
            } else {
                "settlement_unverified"
            }
        } else {
            attestor
        };
        if let Some(value) = counts.get_mut(key) {
            if let Some(n) = value.as_i64() {
                *value = json!(n + 1);
            }
        }
        if matches!(
            lifecycle,
            "resolution_overdue"
                | "attestation_quarantined"
                | "attestation_invalid"
                | "unavailable"
        ) {
            alerts.push(json!({
                "event_id": market.get("event_id").or_else(|| market.get("id")),
                "lifecycle": lifecycle,
                "attestor_status": attestor,
                "reason": market.get("event").and_then(|event| event.get("lifecycle_reason")),
            }));
        }
    }
    (
        axum::http::StatusCode::OK,
        Json(json!({
            "ok": true,
            "counts": counts,
            "alerts": alerts,
        })),
    )
}

#[test]
fn attestor_monitor_distinguishes_empty_from_partial_catalogues() {
    for incomplete in [
        json!({"ok":false, "markets":[], "legacy_markets":[]}),
        json!({"ok":true, "markets":[]}),
        json!({"ok":true, "markets":null,"legacy_markets":[]}),
        json!({"ok":true, "markets":[], "legacy_markets":{}}),
    ] {
        let (status, Json(body)) = attestor_monitor(&incomplete);
        assert_eq!(status, axum::http::StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(body["ok"], false);
        assert_eq!(body["status"], "unavailable");
        assert!(body["counts"].is_null() && body["alerts"].is_null());
    }
    let (status, Json(body)) =
        attestor_monitor(&json!({"ok":true,"markets":[],"legacy_markets":[]}));
    assert_eq!(status, axum::http::StatusCode::OK);
    assert_eq!(body["counts"]["pending"], 0);
    assert_eq!(body["alerts"], json!([]));
}

pub fn market_routes() -> Router {
    Router::new()
        .route("/markets", get(list_handler).post(create_handler))
        .route("/event-index", get(event_index_handler))
        .route("/events/attestor-monitor", get(attestor_monitor_handler))
        .route(
            "/markets/create-challenge/:request_id",
            get(create_challenge_handler),
        )
        .route("/markets/:id", get(get_handler))
        .route("/markets/:id/join-challenge", get(join_challenge_handler))
        .route("/markets/:id/join", post(join_handler))
        .route("/markets/:id/prune-challenge", get(prune_challenge_handler))
        .route("/markets/:id/prune-intents", post(prune_handler))
        .route(
            "/markets/:id/freeze-challenge",
            get(freeze_challenge_handler),
        )
        .route("/markets/:id/freeze", post(freeze_handler))
        .route("/markets/:id/bids/:bid_id/spec", get(bid_spec_handler))
        .route("/markets/:id/bids/:bid_id/locked", post(bid_locked_handler))
        .route("/markets/:id/settle", post(settle_handler))
        .route("/attestor/feed/:symbol", get(attestor_feed_handler))
        .route("/attestor/hashlocks", get(attestor_hashlocks_handler))
        .route("/attestor/attestation", get(attestor_attestation_handler))
        .route("/attestor/status", get(attestor_status_handler))
}

async fn attestor_get(path_and_query: &str) -> Result<Value, String> {
    let base = attestor_base()?;
    let url = format!("{base}{path_and_query}");
    let text = attestor_get_text(&url).await?;
    serde_json::from_str(&text)
        .map_err(|_| "attestor returned a response this market cannot use".to_string())
}

async fn attestor_feed_handler(Path(symbol): Path<String>) -> Json<Value> {
    let sym = symbol.to_uppercase();
    if !matches!(sym.as_str(), "BTC-USD" | "ETH-USD" | "KAS-USD") {
        return Json(json!({ "ok": false, "error": "unknown symbol" }));
    }
    let base = match attestor_base() {
        Ok(b) => b,
        Err(e) => return Json(json!({ "ok": false, "error": e })),
    };
    let url = format!("{base}/api/feed/{}", urlencoding_lite(&sym));
    match attestor_get_text_max(&url, 512 * 1024).await {
        Ok(text) => match serde_json::from_str::<Value>(&text) {
            Ok(mut v) => {
                if let Some(Value::Array(hist)) = v.get_mut("history") {
                    let n = hist.len();
                    if n > 6 {
                        let keep = hist.split_off(n.saturating_sub(6));
                        *hist = keep;
                    }
                }
                Json(v)
            }
            Err(_) => Json(
                json!({ "ok": false, "error": "attestor returned a response this market cannot use" }),
            ),
        },
        Err(e) => Json(json!({ "ok": false, "error": e })),
    }
}

async fn attestor_hashlocks_handler(
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Json<Value> {
    let id = q.get("request_id").map(|s| s.as_str()).unwrap_or("");
    if id.is_empty() {
        return Json(json!({ "ok": false, "error": "request_id is required" }));
    }
    match attestor_get(&format!(
        "/api/hashlocks?request_id={}",
        urlencoding_lite(id)
    ))
    .await
    {
        Ok(v) => Json(v),
        Err(e) => Json(json!({ "ok": false, "error": e })),
    }
}

async fn attestor_attestation_handler(
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Json<Value> {
    let id = q.get("request_id").map(|s| s.as_str()).unwrap_or("");
    if id.is_empty() {
        return Json(json!({ "ok": false, "error": "request_id is required" }));
    }
    match attestor_get(&format!(
        "/api/attestation?request_id={}",
        urlencoding_lite(id)
    ))
    .await
    {
        Ok(v) => Json(v),
        Err(e) => Json(json!({ "ok": false, "error": e })),
    }
}

async fn attestor_status_handler(
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Json<Value> {
    let id = q.get("request_id").map(|s| s.as_str()).unwrap_or("");
    if id.is_empty() {
        return Json(json!({ "ok": false, "error": "request_id is required" }));
    }
    match attestor_get(&format!("/api/status?request_id={}", urlencoding_lite(id))).await {
        Ok(v) => Json(v),
        Err(e) => Json(json!({ "ok": false, "error": e })),
    }
}

async fn settle_handler(Extension(db): Extension<Db>, Path(id): Path<String>) -> Json<Value> {
    if !settlement_broadcast_enabled() {
        return Json(json!({
            "ok": false,
            "error": PARIMUTUEL_RECOVERY_ONLY_REASON,
            "code": PARIMUTUEL_RECOVERY_ONLY_CODE,
            "recovery_only": true,
        }));
    }
    match settle_market(&db, &id).await {
        Ok(v) => Json(v),
        Err(e) => Json(json!({ "ok": false, "error": e })),
    }
}

const SETTLEMENT_CLAIM_SECS: i64 = 120;

#[derive(Debug, Clone)]
struct SettlementOutbox {
    status: String,
    tx_id: Option<String>,
    transaction_json: Option<Value>,
    input_outpoints: Value,
    output_outpoints: Value,
    submission_anchor: Option<String>,
    winning_side: u8,
    revealed_secret: String,
}

enum SettlementWork {
    Already(String),
    Busy,
    Build {
        claim_token: String,
        winning_side: u8,
        revealed_secret: String,
        submission_anchor: String,
    },
    Reconcile {
        claim_token: String,
        outbox: SettlementOutbox,
    },
}

#[derive(Debug, Clone)]
struct SettlementInputCheck {
    address: String,
    transaction_id: String,
    index: u32,
    amount: u64,
}

#[derive(Debug, Clone)]
struct SettlementOutputCheck {
    address: String,
    transaction_id: String,
    index: u32,
    amount: u64,
}

struct SettlementPlan {
    rpc_transaction: RpcTransaction,
    transaction_id: String,
    inputs: Vec<SettlementInputCheck>,
    outputs: Vec<SettlementOutputCheck>,
    input_outpoints: Value,
    output_outpoints: Value,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ReconcileAction {
    Finalize,
    Pending,
    Submit,
    Quarantine,
}

fn reconcile_action(
    accepted: bool,
    in_mempool: bool,
    present_inputs: usize,
    total_inputs: usize,
    confirmed_outputs: usize,
    total_outputs: usize,
) -> ReconcileAction {
    if accepted || (total_outputs > 0 && confirmed_outputs == total_outputs) {
        ReconcileAction::Finalize
    } else if in_mempool {
        ReconcileAction::Pending
    } else if total_inputs > 0 && present_inputs == total_inputs {
        ReconcileAction::Submit
    } else {
        ReconcileAction::Quarantine
    }
}

async fn claim_settlement(db: &Db, id: &str) -> Result<SettlementWork, String> {
    let mut tx = db.begin().await.map_err(|e| format!("db: {e}"))?;
    let market = sqlx::query(
        "SELECT state, settle_tx_id, revealed_secret, winning_side, settlement_watch_anchor
         FROM app.markets WHERE id=$1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("could not lock market settlement: {e}"))?
    .ok_or_else(|| "no market with this id".to_string())?;
    if let Some(settle_tx_id) = market.get::<Option<String>, _>(1) {
        tx.commit()
            .await
            .map_err(|e| format!("could not finish settlement lookup: {e}"))?;
        return Ok(SettlementWork::Already(settle_tx_id));
    }
    let state: String = market.get(0);
    let revealed_secret: String = market
        .get::<Option<String>, _>(2)
        .filter(|secret| !secret.trim().is_empty())
        .ok_or_else(|| "attestor has not revealed a winning secret yet".to_string())?;
    let winning_side = market
        .get::<Option<i32>, _>(3)
        .and_then(|side| u8::try_from(side).ok())
        .filter(|side| *side <= 1)
        .ok_or_else(|| "the stored winning side is invalid".to_string())?;
    let settlement_watch_anchor = market
        .get::<Option<String>, _>(4)
        .ok_or_else(|| "market has no pre-resolution settlement watch anchor".to_string())?;
    let tickets = sqlx::query(
        "SELECT state, deploy_tx_id, p2sh, deploy_outpoint_index
         FROM app.market_bids WHERE market_id=$1 ORDER BY created_at, id FOR UPDATE",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await
    .map_err(|e| format!("could not lock settlement tickets: {e}"))?;
    if tickets.is_empty() {
        return Err("no tickets".into());
    }
    if tickets.iter().any(|ticket| {
        ticket.get::<String, _>(0) != "locked"
            || ticket.get::<Option<String>, _>(1).is_none()
            || ticket.get::<Option<String>, _>(2).is_none()
            || ticket.get::<Option<i64>, _>(3).is_none()
    }) {
        return Err(
            "every ticket must be locked to an exact on-chain outpoint before settlement".into(),
        );
    }

    let claim_token = uuid::Uuid::new_v4().to_string();
    let outbox = sqlx::query(
        "SELECT status, tx_id, transaction_json, input_outpoints, output_outpoints,
                submission_anchor, winning_side, revealed_secret, claim_expires_at > now()
         FROM app.market_settlement_outbox WHERE market_id=$1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("could not read settlement outbox: {e}"))?;
    let work = if let Some(outbox) = outbox {
        let outbox_status: String = outbox.get(0);
        if state == "expired" && outbox_status == "building" {
            return Err("this expired market has no prepared settlement to reconcile".into());
        }
        if !matches!(state.as_str(), "frozen" | "funded" | "expired") {
            return Err("this market is not in a settleable state".into());
        }
        let lease_live: bool = outbox.get(8);
        if lease_live {
            SettlementWork::Busy
        } else {
            sqlx::query(
                "UPDATE app.market_settlement_outbox
                 SET claim_token=$2,
                     claim_expires_at=now() + ($3 * interval '1 second'),
                     submission_anchor=COALESCE(submission_anchor,$4),
                     attempt_count=attempt_count+1,
                     updated_at=now()
                 WHERE market_id=$1",
            )
            .bind(id)
            .bind(&claim_token)
            .bind(SETTLEMENT_CLAIM_SECS)
            .bind(&settlement_watch_anchor)
            .execute(&mut *tx)
            .await
            .map_err(|e| format!("could not claim settlement reconciliation: {e}"))?;
            let record = SettlementOutbox {
                status: outbox.get(0),
                tx_id: outbox.get(1),
                transaction_json: outbox.get(2),
                input_outpoints: outbox.get(3),
                output_outpoints: outbox.get(4),
                submission_anchor: outbox
                    .get::<Option<String>, _>(5)
                    .or_else(|| Some(settlement_watch_anchor.clone())),
                winning_side: outbox
                    .get::<i32, _>(6)
                    .try_into()
                    .map_err(|_| "settlement outbox has an invalid winning side")?,
                revealed_secret: outbox.get(7),
            };
            if record.status == "building" {
                SettlementWork::Build {
                    claim_token,
                    winning_side,
                    revealed_secret,
                    submission_anchor: settlement_watch_anchor.clone(),
                }
            } else {
                SettlementWork::Reconcile {
                    claim_token,
                    outbox: record,
                }
            }
        }
    } else {
        if !matches!(state.as_str(), "frozen" | "funded") {
            return Err("this market is not in a settleable state".into());
        }
        sqlx::query(
            "INSERT INTO app.market_settlement_outbox
             (market_id, status, claim_token, claim_expires_at, winning_side, revealed_secret,
              submission_anchor)
             VALUES ($1,'building',$2,now() + ($3 * interval '1 second'),$4,$5,$6)",
        )
        .bind(id)
        .bind(&claim_token)
        .bind(SETTLEMENT_CLAIM_SECS)
        .bind(i32::from(winning_side))
        .bind(&revealed_secret)
        .bind(&settlement_watch_anchor)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("could not create settlement outbox: {e}"))?;
        SettlementWork::Build {
            claim_token,
            winning_side,
            revealed_secret,
            submission_anchor: settlement_watch_anchor,
        }
    };
    tx.commit()
        .await
        .map_err(|e| format!("could not commit settlement claim: {e}"))?;
    Ok(work)
}

fn build_settlement_plan(market: &Value, side: u8, secret: &str) -> Result<SettlementPlan, String> {
    let preimage = hex::decode(secret.trim()).map_err(|_| "revealed secret is not hex")?;
    let bids = market
        .get("bids")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if bids.is_empty() {
        return Err("no tickets".into());
    }
    if bids.iter().any(|bid| {
        bid.get("state").and_then(Value::as_str) != Some("locked")
            || bid.get("deploy_tx_id").and_then(Value::as_str).is_none()
            || bid.get("p2sh").and_then(Value::as_str).is_none()
            || bid
                .get("deploy_outpoint_index")
                .and_then(Value::as_i64)
                .is_none()
    }) {
        return Err(
            "every ticket must be locked to an exact on-chain outpoint before settlement".into(),
        );
    }
    let first = bids.first().ok_or("no tickets")?;
    let owner = decode32(
        first.get("xonly_hex").and_then(Value::as_str).unwrap_or(""),
        "xonly",
    )?;
    let first_side = first
        .get("side")
        .and_then(Value::as_i64)
        .and_then(|value| u8::try_from(value).ok())
        .ok_or_else(|| "stored ticket has an invalid side".to_string())?;
    let first_stake = first
        .get("stake_sompi")
        .and_then(Value::as_i64)
        .and_then(|value| u64::try_from(value).ok())
        .ok_or_else(|| "stored ticket has an invalid stake".to_string())?;
    let params = params_from_market(market, owner, first_side, first_stake)?;
    let hashed = blake2b256(&preimage);
    if side == 0 && hashed != params.h_a {
        return Err("revealed secret does not match the YES hash".into());
    }
    if side == 1 && hashed != params.h_b {
        return Err("revealed secret does not match the NO hash".into());
    }
    if side > 1 {
        return Err("the stored winning side is invalid".into());
    }

    let mut ordered = Vec::new();
    let mut used = std::collections::HashSet::<usize>::new();
    for (index, leg) in params.yes.iter().chain(params.no.iter()).enumerate() {
        let expected_side = if index < params.yes.len() { 0 } else { 1 };
        let found = bids.iter().enumerate().find(|(bid_index, bid)| {
            !used.contains(bid_index)
                && bid
                    .get("xonly_hex")
                    .and_then(Value::as_str)
                    .map(str::to_lowercase)
                    == Some(hex::encode(leg.xonly))
                && bid.get("stake_sompi").and_then(Value::as_i64) == i64::try_from(leg.stake).ok()
                && bid.get("side").and_then(Value::as_i64) == Some(expected_side)
        });
        let (bid_index, bid) = found.ok_or("frozen list does not match locked tickets")?;
        used.insert(bid_index);
        ordered.push(bid.clone());
    }
    if used.len() != bids.len() {
        return Err("locked tickets contain entries outside the frozen list".into());
    }

    let winners = if side == 0 { &params.yes } else { &params.no };
    let lose_total = if side == 0 {
        checked_stakes_sum(&params.no)?
    } else {
        checked_stakes_sum(&params.yes)?
    };
    let (amounts, fee) = payouts(winners, lose_total, params.fee_bps, params.tx_fee_sompi)?;
    let mut outputs = Vec::new();
    let mut output_addresses = Vec::new();
    for (leg, amount) in winners.iter().zip(amounts.iter()) {
        outputs.push(TransactionOutput {
            value: *amount,
            script_public_key: p2pk_spk(&leg.xonly),
        });
        output_addresses.push(Address::new(
            prefix_for_network("mainnet"),
            Version::PubKey,
            &leg.xonly,
        ));
    }
    if fee > 0 {
        outputs.push(TransactionOutput {
            value: fee,
            script_public_key: p2pk_spk(&params.fee_pk),
        });
        output_addresses.push(Address::new(
            prefix_for_network("mainnet"),
            Version::PubKey,
            &params.fee_pk,
        ));
    }

    let mut inputs = Vec::with_capacity(ordered.len());
    let mut input_checks = Vec::with_capacity(ordered.len());
    for bid in &ordered {
        let (expected_p2sh, redeem) = ticket_contract(market, bid)?;
        let stored_p2sh = bid
            .get("p2sh")
            .and_then(Value::as_str)
            .ok_or("ticket missing p2sh")?;
        if stored_p2sh != expected_p2sh {
            return Err("a locked ticket does not match its frozen covenant".into());
        }
        let transaction_id_text = bid
            .get("deploy_tx_id")
            .and_then(Value::as_str)
            .ok_or("ticket missing deploy transaction id")?
            .to_lowercase();
        let transaction_id = TransactionId::from_str(&transaction_id_text)
            .map_err(|_| "ticket deploy transaction id is invalid".to_string())?;
        let outpoint_index = bid
            .get("deploy_outpoint_index")
            .and_then(Value::as_i64)
            .and_then(|index| u32::try_from(index).ok())
            .ok_or_else(|| "ticket outpoint index is invalid".to_string())?;
        let amount = bid
            .get("stake_sompi")
            .and_then(Value::as_i64)
            .and_then(|amount| u64::try_from(amount).ok())
            .ok_or_else(|| "stored ticket has an invalid stake".to_string())?;
        inputs.push(TransactionInput {
            previous_outpoint: TransactionOutpoint {
                transaction_id,
                index: outpoint_index,
            },
            signature_script: settle_satisfier(&preimage, &redeem)?,
            sequence: 0,
            sig_op_count: 1,
        });
        input_checks.push(SettlementInputCheck {
            address: expected_p2sh,
            transaction_id: transaction_id_text,
            index: outpoint_index,
            amount,
        });
    }

    let mut transaction = Transaction::new_non_finalized(
        0,
        inputs,
        outputs,
        0,
        SubnetworkId::from_bytes([0u8; 20]),
        0,
        vec![],
    );
    transaction.finalize();
    let transaction_id = transaction.id().to_string();
    let output_checks = transaction
        .outputs
        .iter()
        .zip(output_addresses)
        .enumerate()
        .map(|(index, (output, address))| SettlementOutputCheck {
            address: address.to_string(),
            transaction_id: transaction_id.clone(),
            index: index as u32,
            amount: output.value,
        })
        .collect::<Vec<_>>();
    let input_outpoints = json!(input_checks
        .iter()
        .map(|input| json!({
            "address": input.address,
            "transaction_id": input.transaction_id,
            "index": input.index,
            "amount": input.amount,
        }))
        .collect::<Vec<_>>());
    let output_outpoints = json!(output_checks
        .iter()
        .map(|output| json!({
            "address": output.address,
            "transaction_id": output.transaction_id,
            "index": output.index,
            "amount": output.amount,
        }))
        .collect::<Vec<_>>());
    Ok(SettlementPlan {
        rpc_transaction: RpcTransaction::from(&transaction),
        transaction_id,
        inputs: input_checks,
        outputs: output_checks,
        input_outpoints,
        output_outpoints,
    })
}

async fn inspect_settlement_chain(
    client: &Arc<KaspaRpcClient>,
    plan: &SettlementPlan,
    submission_anchor: Option<&str>,
) -> Result<(bool, bool, usize, usize, usize), String> {
    let transaction_id = TransactionId::from_str(&plan.transaction_id)
        .map_err(|_| "settlement outbox transaction id is invalid".to_string())?;
    let in_mempool = match client.get_mempool_entry(transaction_id, true, false).await {
        Ok(entry) => {
            let transaction = Transaction::try_from(entry.transaction)
                .map_err(|e| format!("node returned an invalid settlement transaction: {e}"))?;
            transaction.id().to_string() == plan.transaction_id
        }
        Err(_) => false,
    };
    let accepted = if let Some(anchor) = submission_anchor {
        let anchor = RpcHash::from_str(anchor)
            .map_err(|_| "settlement submission anchor is invalid".to_string())?;
        let selected_chain = client
            .get_virtual_chain_from_block(anchor, true)
            .await
            .map_err(|error| format!("could not inspect settlement acceptance: {error}"))?;
        selected_chain
            .accepted_transaction_ids
            .iter()
            .flat_map(|accepted| accepted.accepted_transaction_ids.iter())
            .any(|accepted| accepted.to_string() == plan.transaction_id)
    } else {
        false
    };

    let mut present_inputs = 0;
    for input in &plan.inputs {
        let address = Address::try_from(input.address.as_str())
            .map_err(|e| format!("stored ticket address is invalid: {e}"))?;
        let utxos = client
            .get_utxos_by_addresses(vec![address])
            .await
            .map_err(|e| format!("could not inspect ticket outpoints: {e}"))?;
        if utxos.iter().any(|utxo| {
            utxo.outpoint.transaction_id.to_string() == input.transaction_id
                && utxo.outpoint.index == input.index
                && utxo.utxo_entry.amount == input.amount
        }) {
            present_inputs += 1;
        }
    }

    let mut present_outputs = 0;
    let mut confirmed_outputs = 0;
    for output in &plan.outputs {
        let address = Address::try_from(output.address.as_str())
            .map_err(|e| format!("stored settlement output address is invalid: {e}"))?;
        let utxos = client
            .get_utxos_by_addresses(vec![address])
            .await
            .map_err(|e| format!("could not inspect settlement outputs: {e}"))?;
        let matching = utxos.iter().find(|utxo| {
            utxo.outpoint.transaction_id.to_string() == output.transaction_id
                && utxo.outpoint.index == output.index
                && utxo.utxo_entry.amount == output.amount
        });
        if matching.is_some() {
            present_outputs += 1;
        }
        if matching.is_some_and(|utxo| utxo.utxo_entry.block_daa_score > 0) {
            confirmed_outputs += 1;
        }
    }
    Ok((
        accepted,
        in_mempool,
        present_inputs,
        present_outputs,
        confirmed_outputs,
    ))
}

async fn set_outbox_error(
    db: &Db,
    id: &str,
    claim_token: &str,
    status: &str,
    error: &str,
) -> Result<(), String> {
    let updated = sqlx::query(
        "UPDATE app.market_settlement_outbox
         SET status=$3, last_error=$4, claim_expires_at=now(), updated_at=now()
         WHERE market_id=$1 AND claim_token=$2",
    )
    .bind(id)
    .bind(claim_token)
    .bind(status)
    .bind(bounded_observation_error(error))
    .execute(db)
    .await
    .map_err(|e| format!("could not record settlement failure: {e}"))?;
    if updated.rows_affected() != 1 {
        return Err("settlement claim was superseded before its failure could be recorded".into());
    }
    Ok(())
}

async fn persist_prepared_settlement(
    db: &Db,
    id: &str,
    claim_token: &str,
    plan: &SettlementPlan,
) -> Result<(), String> {
    let transaction_json = serde_json::to_value(&plan.rpc_transaction)
        .map_err(|e| format!("could not serialize settlement transaction: {e}"))?;
    let updated = sqlx::query(
        "UPDATE app.market_settlement_outbox
         SET status='prepared', tx_id=$3, transaction_json=$4, input_outpoints=$5,
             output_outpoints=$6, last_error=NULL, updated_at=now()
         WHERE market_id=$1 AND claim_token=$2 AND status='building'
           AND claim_expires_at > now()",
    )
    .bind(id)
    .bind(claim_token)
    .bind(&plan.transaction_id)
    .bind(transaction_json)
    .bind(&plan.input_outpoints)
    .bind(&plan.output_outpoints)
    .execute(db)
    .await
    .map_err(|e| format!("could not prepare settlement outbox: {e}"))?;
    if updated.rows_affected() != 1 {
        return Err("settlement build lease expired before broadcast; retry safely".into());
    }
    Ok(())
}

async fn mark_settlement_submitted(
    db: &Db,
    id: &str,
    claim_token: &str,
    plan: &SettlementPlan,
) -> Result<(), String> {
    let mut tx = db
        .begin()
        .await
        .map_err(|e| format!("could not start settlement acceptance update: {e}"))?;
    let outbox = sqlx::query(
        "SELECT status, tx_id FROM app.market_settlement_outbox
         WHERE market_id=$1 AND claim_token=$2 FOR UPDATE",
    )
    .bind(id)
    .bind(claim_token)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("could not lock accepted settlement: {e}"))?
    .ok_or_else(|| "settlement was accepted but its claim was superseded".to_string())?;
    let status: String = outbox.get(0);
    let stored_tx_id: Option<String> = outbox.get(1);
    if !matches!(
        status.as_str(),
        "prepared" | "submitted" | "reconcile_required"
    ) || stored_tx_id.as_deref() != Some(plan.transaction_id.as_str())
    {
        return Err("settlement was accepted but its outbox no longer matches".into());
    }
    let updated = sqlx::query(
        "UPDATE app.market_settlement_outbox
         SET status='submitted', last_error=NULL, updated_at=now()
         WHERE market_id=$1 AND claim_token=$2 AND tx_id=$3
           AND status IN ('prepared','submitted','reconcile_required')",
    )
    .bind(id)
    .bind(claim_token)
    .bind(&plan.transaction_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("settlement was submitted but its outbox update failed: {e}"))?;
    if updated.rows_affected() != 1 {
        return Err("settlement was submitted but its claim was superseded".into());
    }
    tx.commit()
        .await
        .map_err(|e| format!("settlement was accepted but its durable update failed: {e}"))?;
    Ok(())
}

async fn finalize_confirmed_settlement(
    db: &Db,
    id: &str,
    claim_token: &str,
    plan: &SettlementPlan,
    side: u8,
    secret: &str,
) -> Result<Value, String> {
    let tx_id = plan.transaction_id.as_str();
    let mut tx = db
        .begin()
        .await
        .map_err(|e| format!("could not start settlement finalization: {e}"))?;
    let outbox = sqlx::query(
        "SELECT tx_id FROM app.market_settlement_outbox
         WHERE market_id=$1 AND claim_token=$2 FOR UPDATE",
    )
    .bind(id)
    .bind(claim_token)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("could not lock settlement outbox: {e}"))?
    .ok_or_else(|| "settlement claim was superseded before finalization".to_string())?;
    let stored_tx_id: Option<String> = outbox.get(0);
    if stored_tx_id.as_deref() != Some(tx_id) {
        return Err("settlement outbox transaction changed before finalization".into());
    }
    let market = sqlx::query("SELECT state, settle_tx_id FROM app.markets WHERE id=$1 FOR UPDATE")
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| format!("could not lock market finalization: {e}"))?;
    let market_state: String = market.get(0);
    let existing_tx_id: Option<String> = market.get(1);
    if existing_tx_id
        .as_deref()
        .is_some_and(|existing| existing != tx_id)
    {
        return Err("market already records a different settlement transaction".into());
    }
    if !matches!(
        market_state.as_str(),
        "frozen" | "funded" | "expired" | "settled"
    ) {
        return Err("market left its settleable state before finalization".into());
    }
    for input in &plan.inputs {
        let covenant = sqlx::query(
            "SELECT network, redeem_kind, amount_sompi, spent_tx_id
             FROM app.p2sh_covenants
             WHERE lower(btrim(tx_id))=$1 AND outpoint_index=$2 AND p2sh_address=$3
             FOR UPDATE",
        )
        .bind(&input.transaction_id)
        .bind(i64::from(input.index))
        .bind(&input.address)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| format!("could not lock confirmed ticket covenant: {e}"))?;
        let Some(covenant) = covenant else {
            continue;
        };
        let spent_tx_id: Option<String> = covenant.get(3);
        if covenant.get::<String, _>(0) != "mainnet"
            || covenant.get::<String, _>(1) != "parimutuel_bid"
            || covenant.get::<i64, _>(2) != i64::try_from(input.amount).unwrap_or(i64::MAX)
        {
            return Err(
                "stored ticket covenant does not match the confirmed settlement input".into(),
            );
        }
        if spent_tx_id
            .as_deref()
            .is_some_and(|spent| spent != plan.transaction_id.as_str())
        {
            return Err("ticket covenant records a conflicting spend transaction".into());
        }
        let updated = sqlx::query(
            "UPDATE app.p2sh_covenants SET spent_tx_id=$4
             WHERE lower(btrim(tx_id))=$1 AND outpoint_index=$2 AND p2sh_address=$3
               AND (spent_tx_id IS NULL OR spent_tx_id=$4)",
        )
        .bind(&input.transaction_id)
        .bind(i64::from(input.index))
        .bind(&input.address)
        .bind(&plan.transaction_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("could not record confirmed ticket spend: {e}"))?;
        if updated.rows_affected() != 1 {
            return Err("ticket covenant changed before confirmed settlement finalization".into());
        }
    }
    sqlx::query(
        "UPDATE app.markets
         SET state='settled', settle_tx_id=$2, revealed_secret=$3, winning_side=$4
         WHERE id=$1",
    )
    .bind(id)
    .bind(tx_id)
    .bind(secret)
    .bind(i32::from(side))
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("could not finalize market settlement: {e}"))?;
    sqlx::query("UPDATE app.market_bids SET state='settled' WHERE market_id=$1 AND state='locked'")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("could not finalize settlement tickets: {e}"))?;
    sqlx::query(
        "UPDATE app.market_settlement_outbox
         SET status='finalized', claim_expires_at=now(), last_error=NULL, updated_at=now()
         WHERE market_id=$1 AND claim_token=$2 AND tx_id=$3",
    )
    .bind(id)
    .bind(claim_token)
    .bind(tx_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("could not finalize settlement outbox: {e}"))?;
    tx.commit()
        .await
        .map_err(|e| format!("could not commit settlement finalization: {e}"))?;
    info!(market = id, tx = tx_id, "parimutuel settled");
    Ok(json!({
        "ok": true,
        "settle_tx_id": tx_id,
        "winning_side": side,
        "note": "Paid by the covenant. The creator did not sign. Winners did not Schnorr-sign."
    }))
}

async fn repair_legacy_ticket_outpoints(db: &Db, id: &str) -> Result<(), String> {
    let mut tx = db
        .begin()
        .await
        .map_err(|e| format!("could not start legacy outpoint repair: {e}"))?;
    let market = sqlx::query(
        "SELECT hash_a, hash_b, question, outcomes, fee_bps, tx_fee_sompi, fee_xonly,
                csv_daa, state, participants, revealed_secret, winning_side
         FROM app.markets WHERE id=$1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("could not lock market for legacy outpoint repair: {e}"))?
    .ok_or_else(|| "no market with this id".to_string())?;
    let state: String = market.get(8);
    if state == "settled" {
        tx.commit()
            .await
            .map_err(|e| format!("could not finish legacy outpoint lookup: {e}"))?;
        return Ok(());
    }
    if !matches!(state.as_str(), "frozen" | "funded") {
        return Err("this market is not in a settleable state".into());
    }
    let rows = sqlx::query(
        "SELECT id, side, xonly_hex, stake_sompi, deploy_tx_id, p2sh,
                deploy_outpoint_index, state
         FROM app.market_bids WHERE market_id=$1 FOR UPDATE",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await
    .map_err(|e| format!("could not lock legacy tickets: {e}"))?;
    let bids = rows
        .iter()
        .map(|row| {
            json!({
                "id": row.get::<String, _>(0),
                "side": row.get::<i32, _>(1),
                "xonly_hex": row.get::<String, _>(2),
                "stake_sompi": row.get::<i64, _>(3),
                "deploy_tx_id": row.get::<Option<String>, _>(4),
                "p2sh": row.get::<Option<String>, _>(5),
                "deploy_outpoint_index": row.get::<Option<i64>, _>(6),
                "state": row.get::<String, _>(7),
            })
        })
        .collect::<Vec<_>>();
    let market_value = json!({
        "hash_a": market.get::<String, _>(0),
        "hash_b": market.get::<String, _>(1),
        "question": market.get::<String, _>(2),
        "outcomes": market.get::<Value, _>(3),
        "fee_bps": market.get::<i32, _>(4),
        "tx_fee_sompi": market.get::<i64, _>(5),
        "fee_xonly": market.get::<String, _>(6),
        "csv_daa": market.get::<i64, _>(7),
        "state": state,
        "participants": market.get::<Value, _>(9),
        "revealed_secret": market.get::<Option<String>, _>(10),
        "winning_side": market.get::<Option<i32>, _>(11),
        "bids": bids,
    });
    let missing = market_value
        .get("bids")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|bid| {
            bid.get("state").and_then(Value::as_str) == Some("locked")
                && bid
                    .get("deploy_outpoint_index")
                    .and_then(Value::as_i64)
                    .is_none()
        })
        .cloned()
        .collect::<Vec<_>>();
    if missing.is_empty() {
        tx.commit()
            .await
            .map_err(|e| format!("could not finish legacy outpoint lookup: {e}"))?;
        return Ok(());
    }
    let client = client_for_network("mainnet").await?;
    for bid in missing {
        let bid_id = bid
            .get("id")
            .and_then(Value::as_str)
            .ok_or("legacy ticket is missing its id")?;
        let deploy_tx_id = bid
            .get("deploy_tx_id")
            .and_then(Value::as_str)
            .ok_or("legacy locked ticket is missing its deploy transaction id")?;
        let stored_p2sh = bid
            .get("p2sh")
            .and_then(Value::as_str)
            .ok_or("legacy locked ticket is missing its p2sh")?;
        let (expected_p2sh, _) = ticket_contract(&market_value, &bid)?;
        if stored_p2sh != expected_p2sh {
            return Err("legacy locked ticket does not match its frozen covenant".into());
        }
        let stake = bid
            .get("stake_sompi")
            .and_then(Value::as_i64)
            .and_then(|stake| u64::try_from(stake).ok())
            .ok_or("legacy locked ticket has an invalid stake")?;
        let address = Address::try_from(stored_p2sh)
            .map_err(|e| format!("legacy ticket p2sh is invalid: {e}"))?;
        let matches = client
            .get_utxos_by_addresses(vec![address])
            .await
            .map_err(|e| format!("could not inspect legacy ticket outpoints: {e}"))?
            .into_iter()
            .filter(|utxo| {
                utxo.outpoint
                    .transaction_id
                    .to_string()
                    .eq_ignore_ascii_case(deploy_tx_id)
                    && utxo.utxo_entry.amount == stake
            })
            .collect::<Vec<_>>();
        if matches.len() != 1 {
            return Err(format!(
                "legacy ticket {bid_id} does not have exactly one matching unspent deploy outpoint"
            ));
        }
        let repaired_index = i64::from(matches[0].outpoint.index);
        let conflicting = sqlx::query_scalar::<_, String>(
            "SELECT id FROM app.market_bids
             WHERE lower(btrim(deploy_tx_id))=lower(btrim($1))
               AND deploy_outpoint_index=$2 AND id<>$3
             LIMIT 1 FOR UPDATE",
        )
        .bind(deploy_tx_id)
        .bind(repaired_index)
        .bind(bid_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|error| format!("could not check legacy ticket outpoint ownership: {error}"))?;
        if conflicting.is_some() {
            return Err(format!(
                "legacy ticket {bid_id} resolves to an outpoint already recorded for another ticket"
            ));
        }
        let repaired = sqlx::query(
            "UPDATE app.market_bids SET deploy_outpoint_index=$3
             WHERE market_id=$1 AND id=$2 AND state='locked'
               AND deploy_tx_id=$4 AND p2sh=$5 AND deploy_outpoint_index IS NULL",
        )
        .bind(id)
        .bind(bid_id)
        .bind(repaired_index)
        .bind(deploy_tx_id)
        .bind(stored_p2sh)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("could not repair legacy ticket outpoint: {e}"))?;
        if repaired.rows_affected() != 1 {
            return Err("legacy ticket changed during outpoint repair".into());
        }
    }
    tx.commit()
        .await
        .map_err(|e| format!("could not commit legacy outpoint repair: {e}"))?;
    Ok(())
}

fn verify_outbox_matches_plan(
    outbox: &SettlementOutbox,
    plan: &SettlementPlan,
) -> Result<(), String> {
    let tx_id = outbox
        .tx_id
        .as_deref()
        .ok_or_else(|| "settlement outbox is missing its transaction id".to_string())?;
    if tx_id != plan.transaction_id
        || outbox.input_outpoints != plan.input_outpoints
        || outbox.output_outpoints != plan.output_outpoints
    {
        return Err(
            "settlement outbox does not match the frozen market and recorded outpoints".into(),
        );
    }
    let stored_rpc: RpcTransaction = serde_json::from_value(
        outbox
            .transaction_json
            .clone()
            .ok_or_else(|| "settlement outbox is missing its transaction".to_string())?,
    )
    .map_err(|e| format!("settlement outbox transaction is invalid: {e}"))?;
    let stored = Transaction::try_from(stored_rpc)
        .map_err(|e| format!("settlement outbox transaction is invalid: {e}"))?;
    if stored.id().to_string() != plan.transaction_id {
        return Err("settlement outbox transaction id does not match its transaction bytes".into());
    }
    Ok(())
}

fn settlement_pending_response(plan: &SettlementPlan) -> Value {
    json!({
        "ok": true,
        "state": "submitted",
        "settle_tx_id": plan.transaction_id,
        "pending_confirmation": true,
        "note": "Settlement was submitted. The market remains unsettled until every exact output is confirmed."
    })
}

async fn ensure_submission_anchor(
    db: &Db,
    client: &Arc<KaspaRpcClient>,
    id: &str,
    claim_token: &str,
) -> Result<String, String> {
    let proposed = client
        .get_block_dag_info()
        .await
        .map_err(|error| format!("could not read the chain before settlement broadcast: {error}"))?
        .sink
        .to_string();
    sqlx::query_scalar(
        "UPDATE app.market_settlement_outbox
         SET submission_anchor=COALESCE(submission_anchor,$3), updated_at=now()
         WHERE market_id=$1 AND claim_token=$2
           AND status IN ('prepared','submitted','reconcile_required')
         RETURNING submission_anchor",
    )
    .bind(id)
    .bind(claim_token)
    .bind(proposed)
    .fetch_optional(db)
    .await
    .map_err(|error| format!("could not persist settlement submission anchor: {error}"))?
    .ok_or_else(|| "settlement claim was superseded before its chain anchor was stored".to_string())
}

async fn reconcile_or_submit_settlement(
    db: &Db,
    id: &str,
    claim_token: &str,
    side: u8,
    secret: &str,
    plan: &SettlementPlan,
    submission_anchor: Option<&str>,
) -> Result<Value, String> {
    let client = client_for_network("mainnet").await?;
    let (accepted, in_mempool, present_inputs, present_outputs, confirmed_outputs) =
        inspect_settlement_chain(&client, plan, submission_anchor).await?;
    match reconcile_action(
        accepted,
        in_mempool,
        present_inputs,
        plan.inputs.len(),
        confirmed_outputs,
        plan.outputs.len(),
    ) {
        ReconcileAction::Finalize => {
            mark_settlement_submitted(db, id, claim_token, plan).await?;
            finalize_confirmed_settlement(db, id, claim_token, plan, side, secret).await
        }
        ReconcileAction::Pending => {
            mark_settlement_submitted(db, id, claim_token, plan).await?;
            Ok(settlement_pending_response(plan))
        }
        ReconcileAction::Quarantine => {
            let reason = format!(
                "settlement transaction is not confirmed, only {present_inputs}/{} exact inputs remain, and {present_outputs}/{} exact outputs are observable; refusing to broadcast another transaction",
                plan.inputs.len(),
                plan.outputs.len(),
            );
            set_outbox_error(db, id, claim_token, "reconcile_required", &reason).await?;
            Err(reason)
        }
        ReconcileAction::Submit => {
            if let Err(error) = authorize_settlement_submission(db, id, side, secret).await {
                set_outbox_error(db, id, claim_token, "prepared", &error).await?;
                return Err(error);
            }
            let submission_anchor = ensure_submission_anchor(db, &client, id, claim_token).await?;
            // Never hand the prepared settlement to a stalled node. Keep the
            // exact transaction available for reconciliation after recovery.
            if !crate::wrpc::paired_mainnet(&client).await {
                let error = crate::node_status::FRESHNESS_REFUSAL;
                set_outbox_error(db, id, claim_token, "prepared", error).await?;
                return Err(error.into());
            }
            let submitted = client
                .submit_transaction(plan.rpc_transaction.clone(), false)
                .await;
            match submitted {
                Ok(transaction_id) if transaction_id.to_string() == plan.transaction_id => {
                    mark_settlement_submitted(db, id, claim_token, plan).await?;
                    Ok(settlement_pending_response(plan))
                }
                Ok(transaction_id) => {
                    let reason = format!(
                        "node returned transaction id {transaction_id} for prepared settlement {}",
                        plan.transaction_id
                    );
                    set_outbox_error(db, id, claim_token, "reconcile_required", &reason).await?;
                    Err(reason)
                }
                Err(error) => {
                    let (accepted, in_mempool, present_inputs, present_outputs, confirmed_outputs) =
                        inspect_settlement_chain(&client, plan, Some(&submission_anchor)).await?;
                    match reconcile_action(
                        accepted,
                        in_mempool,
                        present_inputs,
                        plan.inputs.len(),
                        confirmed_outputs,
                        plan.outputs.len(),
                    ) {
                        ReconcileAction::Finalize => {
                            mark_settlement_submitted(db, id, claim_token, plan).await?;
                            finalize_confirmed_settlement(db, id, claim_token, plan, side, secret)
                                .await
                        }
                        ReconcileAction::Pending => {
                            mark_settlement_submitted(db, id, claim_token, plan).await?;
                            Ok(settlement_pending_response(plan))
                        }
                        ReconcileAction::Submit => {
                            let reason = format!("broadcast rejected: {error}");
                            set_outbox_error(db, id, claim_token, "prepared", &reason).await?;
                            Err(reason)
                        }
                        ReconcileAction::Quarantine => {
                            let reason = format!(
                                "broadcast failed and the exact transaction is not confirmed; {present_inputs}/{} inputs and {present_outputs}/{} outputs remain observable: {error}",
                                plan.inputs.len(),
                                plan.outputs.len(),
                            );
                            set_outbox_error(db, id, claim_token, "reconcile_required", &reason)
                                .await?;
                            Err(reason)
                        }
                    }
                }
            }
        }
    }
}

async fn authorize_settlement_submission(
    db: &Db,
    id: &str,
    side: u8,
    secret: &str,
) -> Result<(), String> {
    match ingest_attestation(db, id).await? {
        AttestationState::Usable {
            side: observed_side,
            secret: observed_secret,
        } if observed_side == side && observed_secret == secret => {}
        AttestationState::Usable { .. } => {
            return Err("the attestor result changed after settlement was prepared".into())
        }
        AttestationState::Pending => {
            return Err("the attestor no longer reports a usable settlement result".into())
        }
        AttestationState::ClosedUnusable => {
            return Err("attestor closed without a usable settlement secret".into())
        }
        AttestationState::Quarantined(reason) => {
            return Err(format!("the attestor quarantined this result: {reason}"))
        }
        AttestationState::Invalid(reason) => {
            return Err(format!("attestor result is invalid: {reason}"))
        }
    }
    let state = sqlx::query_scalar::<_, String>("SELECT state FROM app.markets WHERE id=$1")
        .bind(id)
        .fetch_optional(db)
        .await
        .map_err(|e| format!("could not recheck market state before broadcast: {e}"))?
        .ok_or_else(|| "market disappeared before broadcast".to_string())?;
    if !matches!(state.as_str(), "frozen" | "funded") {
        return Err("this market closed before settlement broadcast".into());
    }
    Ok(())
}

async fn settle_market(db: &Db, id: &str) -> Result<Value, String> {
    if !settlement_broadcast_enabled() {
        return Err(PARIMUTUEL_RECOVERY_ONLY_REASON.into());
    }
    if let Some(settle_tx_id) =
        sqlx::query_scalar::<_, Option<String>>("SELECT settle_tx_id FROM app.markets WHERE id=$1")
            .bind(id)
            .fetch_optional(db)
            .await
            .map_err(|e| format!("could not read market settlement: {e}"))?
            .flatten()
    {
        return Ok(json!({ "ok": true, "already": true, "settle_tx_id": settle_tx_id }));
    }
    if let Some(reason) = named_settlement_block(id, chrono::Utc::now().timestamp()) {
        return Err(reason.into());
    }
    let has_outbox = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM app.market_settlement_outbox WHERE market_id=$1)",
    )
    .bind(id)
    .fetch_one(db)
    .await
    .map_err(|e| format!("could not read settlement recovery state: {e}"))?;
    if !has_outbox {
        match ingest_attestation(db, id).await? {
            AttestationState::Usable { .. } => {}
            AttestationState::Pending => {
                return Err("attestor has not revealed a winning secret yet".into())
            }
            AttestationState::ClosedUnusable => {
                return Err("attestor closed without a usable settlement secret".into())
            }
            AttestationState::Quarantined(reason) => {
                return Err(format!("the attestor quarantined this result: {reason}"))
            }
            AttestationState::Invalid(reason) => {
                return Err(format!("attestor result is invalid: {reason}"))
            }
        }
        repair_legacy_ticket_outpoints(db, id).await?;
    }
    match claim_settlement(db, id).await? {
        SettlementWork::Already(tx_id) => {
            Ok(json!({ "ok": true, "already": true, "settle_tx_id": tx_id }))
        }
        SettlementWork::Busy => Err("settlement is already in progress".into()),
        SettlementWork::Build {
            claim_token,
            winning_side,
            revealed_secret,
            submission_anchor,
        } => {
            let market = load_market(db, id).await?;
            let plan = match build_settlement_plan(&market, winning_side, &revealed_secret) {
                Ok(plan) => plan,
                Err(error) => {
                    set_outbox_error(db, id, &claim_token, "building", &error).await?;
                    return Err(error);
                }
            };
            persist_prepared_settlement(db, id, &claim_token, &plan).await?;
            reconcile_or_submit_settlement(
                db,
                id,
                &claim_token,
                winning_side,
                &revealed_secret,
                &plan,
                Some(&submission_anchor),
            )
            .await
        }
        SettlementWork::Reconcile {
            claim_token,
            outbox,
        } => {
            let market = load_market(db, id).await?;
            let plan =
                build_settlement_plan(&market, outbox.winning_side, &outbox.revealed_secret)?;
            verify_outbox_matches_plan(&outbox, &plan)?;
            reconcile_or_submit_settlement(
                db,
                id,
                &claim_token,
                outbox.winning_side,
                &outbox.revealed_secret,
                &plan,
                outbox.submission_anchor.as_deref(),
            )
            .await
        }
    }
}

async fn ingest_attestation(db: &Db, id: &str) -> Result<AttestationState, String> {
    let mut tx = db.begin().await.map_err(|e| format!("db: {e}"))?;
    let market =
        sqlx::query("SELECT request_id, hash_a, hash_b FROM app.markets WHERE id=$1 FOR UPDATE")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| format!("could not lock market for attestor ingestion: {e}"))?
            .ok_or_else(|| "market disappeared during attestor ingestion".to_string())?;
    let request_id: String = market.get(0);
    let hash_a: String = market.get(1);
    let hash_b: String = market.get(2);
    let observation = observe_attestation_locked(&mut tx, id, &request_id, &hash_a, &hash_b).await;
    tx.commit()
        .await
        .map_err(|e| format!("could not commit attestor ingestion: {e}"))?;
    match observation? {
        AttestationObservation::Known(state) => Ok(state),
        AttestationObservation::Unavailable => {
            Err("the attestor status is unavailable; this market is paused".into())
        }
    }
}

/// Repeats of the same relayer warning for the same market are logged once, then again after an hour
/// or as soon as the text changes. The relayer itself still runs every pass.
struct RelayerWarnThrottle {
    last: std::collections::HashMap<String, (String, std::time::Instant)>,
}

impl RelayerWarnThrottle {
    const REPEAT_AFTER: std::time::Duration = std::time::Duration::from_secs(3600);

    fn new() -> Self {
        Self {
            last: std::collections::HashMap::new(),
        }
    }

    fn should_log(&mut self, key: &str, text: &str, now: std::time::Instant) -> bool {
        if let Some((prev, at)) = self.last.get(key) {
            if prev == text && now.saturating_duration_since(*at) < Self::REPEAT_AFTER {
                return false;
            }
        }
        self.last.insert(key.to_string(), (text.to_string(), now));
        true
    }

    fn clear(&mut self, key: &str) {
        self.last.remove(key);
    }
}

/// An invalid or quarantined attestor result with no settlement outbox has nothing to settle, so the
/// relayer skips the settlement attempt (ingestion still runs every pass and can recover the market).
fn settlement_paused_for_attestation(state: &AttestationState, has_outbox: bool) -> bool {
    matches!(
        state,
        AttestationState::Invalid(_) | AttestationState::Quarantined(_)
    ) && !has_outbox
}

fn settlement_not_ready(error: &str) -> bool {
    let text = error.to_ascii_lowercase();
    text.contains("not revealed")
        || text.contains("no tickets")
        || text.contains("already in progress")
        || text.contains("paused")
        || text.contains("unavailable")
        || text.contains("stays parked")
        || text.contains("stays recovery-only")
}

pub fn spawn_relayer(db: Db, indexed_node: Arc<KaspaRpcClient>) {
    if ticket_checks::INDEXED_NODE.set(indexed_node).is_err() {
        warn!("The market relayer is already running");
        return;
    }
    tokio::spawn(async move {
        // Markets whose attestor result is invalid or quarantined and that have no settlement outbox:
        // ingestion keeps running every pass (a valid attestation still recovers the market), but the
        // settlement attempt is skipped and the pause is logged once, not every 20 seconds. The same
        // goes for an unchanged ingestion or settlement error on one market.
        let mut throttle = RelayerWarnThrottle::new();
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(20)).await;
            if let Err(error) = reconcile_market_ticket_spends(&db, None).await {
                let reason = error.split(", behind_daa=").next().unwrap_or(&error);
                if throttle.should_log("ticket_outpoints", reason, std::time::Instant::now()) {
                    warn!(error = %error, "parimutuel ticket outpoint reconciliation failed");
                }
            } else if throttle.last.remove("ticket_outpoints").is_some() {
                info!("parimutuel ticket outpoint reconciliation resumed");
            }
            // Repair rows that learned an outcome on an older backend but stayed open.
            if let Err(error) = sqlx::query(
                "UPDATE app.markets SET state='expired'
                 WHERE state='joining' AND revealed_secret IS NOT NULL",
            )
            .execute(&db)
            .await
            {
                warn!(error = %error, "parimutuel lifecycle repair failed");
            }
            let rows = match sqlx::query(
                "SELECT id FROM app.markets
                 WHERE state IN ('joining','frozen','funded')
                    OR (state='expired' AND attestor_lifecycle_version < 1)
                    OR (state <> 'settled' AND attestor_status='usable')",
            )
            .fetch_all(&db)
            .await
            {
                Ok(rows) => rows,
                Err(error) => {
                    warn!(error = %error, "parimutuel attestor queue read failed");
                    continue;
                }
            };
            for r in rows {
                let id: String = r.get(0);
                let attestation = match ingest_attestation(&db, &id).await {
                    Ok(state) => state,
                    Err(error) => {
                        if throttle.should_log(
                            &format!("ingest:{id}"),
                            &error,
                            std::time::Instant::now(),
                        ) {
                            warn!(market = %id, error = %error, "parimutuel attestor ingestion failed (repeats of this message are not logged again for an hour)");
                        }
                        continue;
                    }
                };
                throttle.clear(&format!("ingest:{id}"));
                if let AttestationState::Invalid(reason) | AttestationState::Quarantined(reason) =
                    &attestation
                {
                    let reason = reason.clone();
                    // Nothing to settle: the result is unusable. A market that already holds a
                    // settlement outbox still goes through settle_market for recovery.
                    let has_outbox = sqlx::query_scalar::<_, bool>(
                        "SELECT EXISTS(SELECT 1 FROM app.market_settlement_outbox WHERE market_id=$1)",
                    )
                    .bind(&id)
                    .fetch_one(&db)
                    .await
                    .unwrap_or(true);
                    if settlement_paused_for_attestation(&attestation, has_outbox) {
                        if throttle.should_log(
                            &format!("paused:{id}"),
                            &reason,
                            std::time::Instant::now(),
                        ) {
                            warn!(market = %id, reason = %reason, "parimutuel settlement paused: the attestor result is invalid or quarantined; ingestion keeps checking every pass and settlement resumes if a valid result arrives");
                        }
                        continue;
                    }
                } else {
                    throttle.clear(&format!("paused:{id}"));
                }
                if !settlement_broadcast_enabled() {
                    continue;
                }
                let state =
                    sqlx::query_scalar::<_, String>("SELECT state FROM app.markets WHERE id=$1")
                        .bind(&id)
                        .fetch_optional(&db)
                        .await
                        .ok()
                        .flatten();
                if !matches!(state.as_deref(), Some("frozen") | Some("funded")) {
                    continue;
                }
                if named_settlement_block(&id, chrono::Utc::now().timestamp()).is_some() {
                    continue;
                }
                match settle_market(&db, &id).await {
                    Ok(_) => info!(market = %id, "parimutuel settlement submitted"),
                    Err(error) if settlement_not_ready(&error) => {}
                    Err(error) => {
                        if throttle.should_log(
                            &format!("settle:{id}"),
                            &error,
                            std::time::Instant::now(),
                        ) {
                            warn!(market = %id, error = %error, "parimutuel settlement attempt failed (repeats of this message are not logged again for an hour)")
                        }
                    }
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stored_ticket_terms_cannot_wrap_or_silently_change_defaults() {
        let market = json!({
            "participants": {
                "yes": [{ "xonly_hex": "01".repeat(32), "stake_sompi": 100_000_000 }],
                "no": [{ "xonly_hex": "02".repeat(32), "stake_sompi": 200_000_000 }]
            },
            "hash_a": "aa".repeat(32), "hash_b": "bb".repeat(32),
            "fee_xonly": "03".repeat(32)
        });
        let parse = |m: &Value| params_from_market(m, [1; 32], 0, 100_000_000);
        let original = redeem_parimutuel_bid(&parse(&market).unwrap()).unwrap();
        let mut explicit = market.clone();
        explicit["fee_bps"] = json!(DEFAULT_FEE_BPS);
        explicit["tx_fee_sompi"] = json!(DEFAULT_TX_FEE_SOMPI);
        explicit["csv_daa"] = json!(DEFAULT_CSV_DAA);
        assert_eq!(
            redeem_parimutuel_bid(&parse(&explicit).unwrap()).unwrap(),
            original
        );
        for (key, wrong) in [
            ("fee_bps", json!(65_736)),
            ("csv_daa", json!(-1)),
            ("tx_fee_sompi", json!(-1)),
            ("fee_bps", json!(null)),
            ("csv_daa", json!("42")),
        ] {
            let mut bad = market.clone();
            bad[key] = wrong;
            assert!(parse(&bad).is_err(), "{key}");
        }
        let mut bad = market;
        bad["participants"]["no"][0]["stake_sompi"] = json!(-1);
        assert!(parse(&bad).is_err());
    }

    #[test]
    fn relayer_warning_throttle_logs_once_then_on_change_or_after_an_hour() {
        let mut t = RelayerWarnThrottle::new();
        let t0 = std::time::Instant::now();
        assert!(t.should_log("m1", "unavailable", t0));
        assert!(!t.should_log("m1", "unavailable", t0 + std::time::Duration::from_secs(20)));
        assert!(!t.should_log(
            "m1",
            "unavailable",
            t0 + std::time::Duration::from_secs(3599)
        ));
        // another market is independent, a changed text logs again, an hour later it repeats
        assert!(t.should_log("m2", "unavailable", t0));
        assert!(t.should_log("m1", "invalid", t0 + std::time::Duration::from_secs(40)));
        assert!(t.should_log(
            "m1",
            "invalid",
            t0 + std::time::Duration::from_secs(40 + 3600)
        ));
        // clearing (the market recovered) makes the next failure log again
        t.clear("m2");
        assert!(t.should_log("m2", "unavailable", t0 + std::time::Duration::from_secs(60)));
    }

    #[test]
    fn relayer_pauses_settlement_only_for_unusable_results_without_an_outbox() {
        let invalid = AttestationState::Invalid("bad".into());
        let quarantined = AttestationState::Quarantined("held".into());
        assert!(settlement_paused_for_attestation(&invalid, false));
        assert!(settlement_paused_for_attestation(&quarantined, false));
        // a market that already holds a settlement outbox keeps going for recovery
        assert!(!settlement_paused_for_attestation(&invalid, true));
        assert!(!settlement_paused_for_attestation(&quarantined, true));
        // a usable, pending or closed result never pauses here
        let usable = AttestationState::Usable {
            side: 0,
            secret: "s".into(),
        };
        assert!(!settlement_paused_for_attestation(&usable, false));
        assert!(!settlement_paused_for_attestation(
            &AttestationState::Pending,
            false
        ));
        assert!(!settlement_paused_for_attestation(
            &AttestationState::ClosedUnusable,
            false
        ));
    }

    #[test]
    fn named_settlement_stays_parked_until_the_owner_clock() {
        let early = NAMED_SETTLEMENT_NOT_BEFORE_UNIX - 1;
        let at = NAMED_SETTLEMENT_NOT_BEFORE_UNIX;
        assert_eq!(
            named_settlement_block("any-other-market", at),
            Some("this market stays recovery-only until a settlement binds every winner")
        );
        assert_eq!(
            named_settlement_block(NAMED_SETTLEMENT_MARKET_ID, early),
            Some("this settlement stays parked until 2026-10-01 20:57:00 UTC")
        );
        assert_eq!(named_settlement_block(NAMED_SETTLEMENT_MARKET_ID, at), None);
        assert!(settlement_not_ready(
            "this settlement stays parked until 2026-10-01 20:57:00 UTC"
        ));
        assert!(settlement_not_ready(
            "this market stays recovery-only until a settlement binds every winner"
        ));
    }

    #[test]
    fn settlement_relayer_waits_quietly_until_the_attestor_reveals() {
        assert!(settlement_not_ready(
            "attestor has not revealed a winning secret yet"
        ));
        assert!(settlement_not_ready("no tickets"));
        assert!(!settlement_not_ready(
            "the attestor result changed after settlement was prepared"
        ));
    }

    #[test]
    fn event_index_route_does_not_collide_with_activity_feed() {
        let _router = Router::new()
            .route("/events", get(|| async { "activity" }))
            .merge(market_routes());
    }

    #[test]
    fn market_ticket_reconciliation_requires_fresh_tip_aligned_mainnet_truth() {
        let healthy = json!({
            "mainnet": { "connected": true, "stalled": false, "behind_daa": 0 }
        });
        assert!(require_market_chain_truth_ready(&healthy).is_ok());

        let lagging = json!({
            "mainnet": { "connected": true, "stalled": false, "behind_daa": 1 }
        });
        let error = require_market_chain_truth_ready(&lagging)
            .expect_err("a lagging node must not refresh ticket verification timestamps");
        assert!(error.contains("behind_daa=1"));
        assert!(error.contains("remains unverified"));

        for unhealthy in [
            json!({ "mainnet": { "connected": false, "stalled": true, "behind_daa": 0 } }),
            json!({ "mainnet": { "connected": true, "stalled": true, "behind_daa": 0 } }),
            json!({}),
        ] {
            assert!(require_market_chain_truth_ready(&unhealthy).is_err());
        }
    }

    #[test]
    fn lifecycle_keeps_outcome_and_utxo_settlement_separate() {
        let cases = [
            ("joining", "pending", false, None, None, "open"),
            (
                "joining",
                "usable",
                true,
                None,
                None,
                "attestor_unavailable",
            ),
            (
                "frozen",
                "pending",
                false,
                None,
                None,
                "awaiting_resolution",
            ),
            (
                "funded",
                "unavailable",
                true,
                None,
                None,
                "awaiting_resolution",
            ),
            (
                "joining",
                "pending",
                false,
                Some(100),
                Some(100),
                "resolution_overdue",
            ),
            (
                "funded",
                "unavailable",
                true,
                Some(100),
                Some(101),
                "resolution_overdue",
            ),
            ("expired", "usable", false, None, None, "resolved"),
            (
                "expired",
                "usable",
                true,
                None,
                None,
                "resolved_recovery_only",
            ),
            (
                "expired",
                "closed_unusable",
                false,
                None,
                None,
                "closed_without_result",
            ),
            (
                "expired",
                "closed_unusable",
                true,
                None,
                None,
                "refund_path_retained",
            ),
            (
                "expired",
                "quarantined",
                false,
                None,
                None,
                "attestation_quarantined",
            ),
            (
                "joining",
                "invalid",
                false,
                None,
                None,
                "attestation_invalid",
            ),
            ("expired", "pending", false, None, None, "closed_unresolved"),
            (
                "expired",
                "unavailable",
                true,
                Some(100),
                Some(101),
                "resolution_overdue",
            ),
            ("settled", "usable", false, None, None, "settled"),
            ("settled", "quarantined", true, None, None, "settled"),
            ("future_state", "pending", true, None, None, "unavailable"),
        ];

        for (state, attestor, locked, deadline, current, expected) in cases {
            assert_eq!(
                market_lifecycle(state, attestor, true, true, locked, deadline, current),
                expected,
                "state={state}, attestor={attestor}, locked={locked}"
            );
        }
        assert_eq!(
            market_lifecycle("joining", "pending", true, false, false, None, None),
            "admission_paused"
        );
        assert_eq!(
            market_lifecycle("joining", "pending", false, true, false, None, None),
            "recovery_only"
        );
        assert_eq!(
            market_lifecycle("joining", "unavailable", true, true, false, None, None),
            "attestor_unavailable"
        );
        assert_eq!(effective_resolution_daa(Some(90), Some(101)), Some(101));
        assert_eq!(effective_resolution_daa(Some(102), Some(101)), Some(102));
        assert_eq!(effective_resolution_daa(None, Some(101)), Some(101));
    }

    #[test]
    fn funding_window_requires_local_tip_and_a_strictly_future_deadline() {
        assert!(funding_window_is_open(Some(101), Some(100), None));
        assert!(funding_window_is_open(Some(102), Some(100), Some(101)));
        assert!(!funding_window_is_open(Some(101), Some(100), Some(101)));
        assert!(!funding_window_is_open(Some(100), Some(100), None));
        assert!(!funding_window_is_open(None, Some(100), Some(99)));
        assert!(!funding_window_is_open(Some(101), None, Some(100)));
        assert!(!funding_window_is_open(Some(-1), Some(100), None));
    }

    #[test]
    fn usable_reveal_closes_joining_and_keeps_the_secret() {
        let state = parse_attestation_state(&json!({
            "ok": true,
            "resolved": true,
            "settlement_usable": true,
            "attestation": { "outcome": 1 },
            "revealed_secret": "abcd"
        }));
        assert_eq!(
            state,
            AttestationState::Usable {
                side: 1,
                secret: "abcd".into()
            }
        );
        assert!(!market_accepts_ticket("joining", Some("abcd")));
    }

    #[test]
    fn quarantined_signed_result_closes_joining_without_becoming_settleable() {
        let state = parse_attestation_state(&json!({
            "ok": false,
            "resolved": true,
            "quarantined": true,
            "settlement_usable": false,
            "code": "premature_attestation_quarantined"
        }));
        assert_eq!(
            state,
            AttestationState::Quarantined("premature_attestation_quarantined".into())
        );
        let report = parse_attestation_report(
            &json!({
                "ok": false,
                "quarantined": true,
                "incident": { "deadline_daa": 543333862, "observed_tip_daa": "543067417" }
            }),
            Some(543333862),
        );
        assert_eq!(report.deadline_daa, Some(543333862));
        assert_eq!(report.observed_tip_daa, Some(543067417));
    }

    #[test]
    fn incident_daa_is_used_when_the_top_level_value_is_null_or_invalid() {
        let report = parse_attestation_report(
            &json!({
                "ok": false,
                "deadline_daa": null,
                "observed_tip_daa": "not-a-daa",
                "incident": {
                    "deadline_daa": "543333862",
                    "observed_tip_daa": 543067417
                }
            }),
            Some(543333862),
        );
        assert_eq!(report.deadline_daa, Some(543333862));
        assert_eq!(report.observed_tip_daa, Some(543067417));
        assert!(matches!(report.state, AttestationState::Invalid(_)));
    }

    #[test]
    fn diagnostic_fallback_never_creates_a_trusted_score() {
        let mut v = json!({
            "ok": false, "paid": true, "deadline_daa": null, "observed_tip_daa": "invalid",
            "incident": { "deadline_daa": "100", "observed_tip_daa": 101 }
        });
        let pending = parse_attestation_report(&v, Some(100));
        assert!(matches!(pending.state, AttestationState::Pending));
        assert_eq!(
            (pending.deadline_daa, pending.observed_tip_daa),
            (None, None)
        );
        v["ok"] = json!(true);
        v["resolved"] = json!(true);
        v["settlement_usable"] = json!(true);
        v["attestation"] = json!({"outcome": 0});
        v["revealed_secret"] = json!("abcd");
        let bad = parse_attestation_report(&v, Some(100));
        assert!(matches!(bad.state, AttestationState::Quarantined(_)));
        assert_eq!((bad.deadline_daa, bad.observed_tip_daa), (None, None));
    }

    #[test]
    fn unresolved_request_stays_pending_and_non_joining_states_are_closed() {
        assert_eq!(
            parse_attestation_state(&json!({ "ok": false, "paid": true })),
            AttestationState::Pending
        );
        assert!(market_accepts_ticket("joining", None));
        assert!(!market_accepts_ticket("expired", None));
        assert!(!market_accepts_ticket("settled", None));
    }

    #[test]
    fn malformed_resolved_payloads_never_become_pending_or_default_to_yes() {
        for payload in [
            json!({ "ok": true, "revealed_secret": "abcd" }),
            json!({ "ok": true, "attestation": { "outcome": 2 }, "revealed_secret": "abcd" }),
            json!({ "ok": true, "attestation": { "outcome": 0 }, "revealed_secret": "not hex" }),
            json!({ "ok": true, "attestation": { "outcome": 0 } }),
        ] {
            assert!(
                matches!(
                    parse_attestation_state(&payload),
                    AttestationState::Invalid(_)
                ),
                "malformed resolved payload was not quarantined: {payload}"
            );
        }
        assert!(matches!(
            parse_attestation_state(&json!({
                "ok": false,
                "error": "unknown request_id"
            })),
            AttestationState::Invalid(_)
        ));
    }

    #[test]
    fn attestation_requires_agreeing_exact_scores_across_locations() {
        let mut v = json!({
            "ok": true, "resolved": true, "settlement_usable": true,
            "deadline_daa": 100, "observed_tip_daa": "101",
            "attestation": { "outcome": 0 }, "revealed_secret": "abcd",
            "request": {"deadline_daa": "100"}
        });
        assert!(matches!(
            parse_attestation_report(&v, Some(100)).state,
            AttestationState::Usable { .. }
        ));
        for bad in [
            json!(101),
            json!("100.00"),
            json!(100.0),
            json!(false),
            json!("+100"),
        ] {
            v["request"]["deadline_daa"] = bad;
            assert!(matches!(
                parse_attestation_report(&v, Some(100)).state,
                AttestationState::Quarantined(_)
            ));
        }
        v["request"]["deadline_daa"] = json!(100);
        v["observed_tip_daa"] = json!(9007199254740992.0);
        assert!(matches!(
            parse_attestation_report(&v, Some(100)).state,
            AttestationState::Quarantined(_)
        ));
        v["observed_tip_daa"] = json!("9223372036854775807");
        assert_eq!(attestor_daa(&v, "observed_tip_daa"), Some(i64::MAX));
        v["observed_tip_daa"] = json!("9223372036854775808");
        assert_eq!(attestor_daa(&v, "observed_tip_daa"), None);
    }

    #[test]
    fn usable_result_requires_explicit_flags_and_trusted_temporal_proof() {
        let payload = |resolved: Option<bool>, settlement_usable: Option<bool>, observed| {
            let mut value = json!({
                "ok": true,
                "deadline_daa": 100,
                "observed_tip_daa": observed,
                "attestation": { "outcome": 0 },
                "revealed_secret": "abcd"
            });
            if let Some(resolved) = resolved {
                value["resolved"] = json!(resolved);
            }
            if let Some(settlement_usable) = settlement_usable {
                value["settlement_usable"] = json!(settlement_usable);
            }
            value
        };

        assert!(matches!(
            parse_attestation_report(&payload(None, Some(true), 100), Some(100)).state,
            AttestationState::Invalid(_)
        ));
        assert!(matches!(
            parse_attestation_report(&payload(Some(true), None, 100), Some(100)).state,
            AttestationState::ClosedUnusable
        ));
        assert!(matches!(
            parse_attestation_report(&payload(Some(true), Some(true), 99), Some(100)).state,
            AttestationState::Quarantined(ref reason)
                if reason == "premature_attestation_quarantined"
        ));
        assert!(matches!(
            parse_attestation_report(
                &json!({
                    "ok": true,
                    "resolved": true,
                    "settlement_usable": true,
                    "deadline_daa": 100,
                    "attestation": { "outcome": 0 },
                    "revealed_secret": "abcd"
                }),
                Some(100),
            )
            .state,
            AttestationState::Quarantined(_)
        ));
        assert!(matches!(
            parse_attestation_report(
                &json!({
                    "ok": true,
                    "resolved": true,
                    "settlement_usable": true,
                    "observed_tip_daa": 100,
                    "attestation": { "outcome": 0 },
                    "revealed_secret": "abcd"
                }),
                Some(100),
            )
            .state,
            AttestationState::Quarantined(_)
        ));
        assert!(matches!(
            parse_attestation_report(&payload(Some(true), Some(true), 101), Some(99)).state,
            AttestationState::Quarantined(_)
        ));
        assert!(matches!(
            parse_attestation_report(&payload(Some(true), Some(true), 100), None).state,
            AttestationState::Quarantined(_)
        ));
        assert_eq!(
            parse_attestation_report(&payload(Some(true), Some(true), 100), Some(100)).state,
            AttestationState::Usable {
                side: 0,
                secret: "abcd".into()
            }
        );
    }

    #[test]
    fn revealed_secret_is_bound_to_the_selected_committed_hash() {
        let secret = b"market-result";
        let secret_hex = hex::encode(secret);
        let matching = hex::encode(blake2b256(secret));
        let other = hex::encode(blake2b256(b"different-result"));
        let usable = AttestationState::Usable {
            side: 1,
            secret: secret_hex.clone(),
        };
        assert_eq!(
            bind_attestation_to_hashes(usable.clone(), &other, &matching),
            usable
        );
        assert!(matches!(
            bind_attestation_to_hashes(usable, &matching, &other),
            AttestationState::Invalid(_)
        ));
    }

    #[test]
    fn hashlock_booking_requires_two_distinct_valid_hashes() {
        let a = hex::encode([0x11; 32]);
        let b = hex::encode([0x22; 32]);
        let parsed = parse_hashlocks_response(&json!({
            "ok": true,
            "hashlocks": [a, b],
            "outcomes": ["YES", "NO"]
        }))
        .expect("valid booking");
        assert_eq!(parsed.0.len(), 2);
        assert!(parse_hashlocks_response(&json!({
            "ok": true,
            "hashlocks": [hex::encode([0x11; 32])]
        }))
        .is_err());
        assert!(parse_hashlocks_response(&json!({
            "ok": true,
            "hashlocks": [hex::encode([0x11; 32]), hex::encode([0x11; 32])]
        }))
        .is_err());
    }

    #[test]
    fn market_create_nonce_is_owner_bound_and_single_use() {
        let request_id = hex::encode([0x51; 32]);
        let owner =
            Address::new(prefix_for_network("mainnet"), Version::PubKey, &[0x02; 32]).to_string();
        let binding = market_create_binding(&request_id, &owner);
        let nonce = uuid::Uuid::new_v4().to_string();
        record_market_action_nonce(&nonce, &binding);
        assert!(!consume_market_action_nonce(
            &nonce,
            &market_create_binding(&request_id, "kaspa:wrong")
        ));
        assert!(consume_market_action_nonce(&nonce, &binding));
        assert!(!consume_market_action_nonce(&nonce, &binding));
        assert_eq!(
            market_create_message(&request_id, &nonce),
            format!("covex-market-create:{request_id}:{nonce}")
        );
    }

    #[test]
    fn join_signature_binds_every_ticket_term() {
        let market_id = "market-a";
        let xonly = hex::encode([0x41; 32]);
        let nonce = "nonce-a";
        let message = market_join_message(market_id, 0, &xonly, 50_000_000, nonce);
        assert_eq!(
            message,
            format!("covex-market-join:{market_id}:0:{xonly}:50000000:{nonce}")
        );
        assert_ne!(
            message,
            market_join_message(market_id, 1, &xonly, 50_000_000, nonce)
        );
        assert_ne!(
            message,
            market_join_message(market_id, 0, &xonly, 50_000_001, nonce)
        );
        assert!(serde_json::from_value::<JoinBody>(json!({
            "side": 0,
            "stake_sompi": 50_000_000,
            "xonly_hex": xonly,
        }))
        .is_err());
    }

    #[test]
    fn freeze_roster_hash_matches_frontend_and_rejects_substitution() {
        let canonical = canonical_freeze_roster(["bid-b", "bid-a"]).expect("canonical roster");
        assert_eq!(canonical, vec!["bid-a".to_string(), "bid-b".to_string()]);
        let roster_hash = freeze_roster_hash(&canonical);
        assert_eq!(
            roster_hash,
            "646f8f944893de36c6009e87c79323f84419e1a698d0c6857e46ca5621b4d8ca"
        );
        let nonce = "nonce-b";
        let signed = market_freeze_message("market-a", &roster_hash, nonce);
        let substituted = freeze_roster_hash(
            &canonical_freeze_roster(["bid-a", "bid-c"]).expect("substituted roster"),
        );
        assert_ne!(
            signed,
            market_freeze_message("market-a", &substituted, nonce)
        );
        assert!(canonical_freeze_roster(["bid-a", "bid-a"]).is_err());
        assert!(canonical_freeze_roster((0..=MAX_LEGS).map(|_| "bid")).is_err());
    }

    #[test]
    fn owner_roster_control_binds_pause_state_and_rejected_ids() {
        let rejected = canonical_prune_roster(["bad-b", "bad-a"]).expect("rejected roster");
        let roster_hash = freeze_roster_hash(&rejected);
        let closed = market_prune_message("market-a", &roster_hash, false, "nonce-c");
        assert_ne!(
            closed,
            market_prune_message("market-a", &roster_hash, true, "nonce-c")
        );
        let different = freeze_roster_hash(
            &canonical_prune_roster(["bad-a"]).expect("different rejected roster"),
        );
        assert_ne!(
            closed,
            market_prune_message("market-a", &different, false, "nonce-c")
        );
    }

    #[test]
    fn lock_record_requires_the_exact_outpoint_index_and_frozen_params() {
        assert!(new_market_funding_enabled());
        assert!(settlement_broadcast_enabled());
        let body: BidLockedBody = serde_json::from_value(json!({
            "deploy_tx_id": hex::encode([0x51; 32]),
            "p2sh": "kaspa:ticket",
            "outpoint_index": 7,
        }))
        .expect("complete lock request");
        assert_eq!(body.outpoint_index, 7);
        assert!(serde_json::from_value::<BidLockedBody>(json!({
            "deploy_tx_id": hex::encode([0x51; 32]),
            "p2sh": "kaspa:ticket",
        }))
        .is_err());
        assert!(market_accepts_lock_record("frozen", "intent", true));
        assert!(market_accepts_lock_record("frozen", "locked", true));
        assert!(market_accepts_lock_record("funded", "locked", true));
        assert!(market_accepts_lock_record("funded", "intent", true));
        assert!(!market_accepts_lock_record("expired", "intent", true));
        assert!(market_accepts_lock_record("expired", "locked", true));
        assert!(!market_accepts_lock_record("expired", "intent", false));
        assert!(!market_accepts_lock_record("settled", "locked", true));
    }

    #[test]
    fn roster_funding_actions_stay_closed_while_funding_flags_stay_on() {
        assert!(roster_funding_closed());
        assert!(new_market_funding_enabled());
        assert!(settlement_broadcast_enabled());
        let Json(body) = recovery_only_refusal();
        assert_eq!(body["ok"], json!(false));
        assert_eq!(body["code"], json!(PARIMUTUEL_RECOVERY_ONLY_CODE));
        assert_eq!(body["error"], json!(PARIMUTUEL_RECOVERY_ONLY_REASON));
        assert_eq!(body["recovery_only"], json!(true));
        let mut catalogue = json!({
            "ok": true,
            "recovery_only": false,
            "new_market_funding_enabled": new_market_funding_enabled(),
            "settlement_broadcast_enabled": settlement_broadcast_enabled(),
        });
        stamp_roster_catalogue(&mut catalogue);
        assert_eq!(catalogue["ok"], json!(true));
        assert_eq!(catalogue["recovery_only"], json!(false));
        assert_eq!(catalogue["new_market_funding_enabled"], json!(true));
        assert_eq!(catalogue["settlement_broadcast_enabled"], json!(true));
        assert_eq!(
            catalogue["capability_code"],
            json!(PARIMUTUEL_RECOVERY_ONLY_CODE)
        );
        assert_eq!(
            catalogue["capability_reason"],
            json!(PARIMUTUEL_RECOVERY_ONLY_REASON)
        );
        assert_eq!(catalogue["roster_funding_closed"], json!(true));
        let src = include_str!("parimutuel.rs");
        let self_at = src
            .find("fn roster_funding_actions_stay_closed_while_funding_flags_stay_on")
            .expect("self");
        let window = |needle: &str, len: usize| {
            let start = src
                .find(needle)
                .unwrap_or_else(|| panic!("missing {needle}"));
            assert!(start < self_at, "{needle} is only in this test");
            let end = (start + len).min(self_at);
            &src[start..end]
        };
        for name in [
            "async fn create_challenge_handler",
            "async fn create_handler",
            "async fn join_challenge_handler",
            "async fn join_handler",
            "async fn freeze_challenge_handler",
            "async fn freeze_handler",
            "async fn freeze_market",
        ] {
            let head = window(name, 700);
            let gate = head
                .find("if roster_funding_closed()")
                .unwrap_or_else(|| panic!("{name} gate"));
            if let Some(flag) = head.find("new_market_funding_enabled") {
                assert!(gate < flag, "{name} gate order");
            }
        }
        let spec = window("if bid_state == Some(\"intent\")", 500);
        let spec_gate = spec
            .find("if roster_funding_closed()")
            .expect("intent spec gate");
        let spec_flag = spec
            .find("!new_market_funding_enabled()")
            .expect("intent spec flag");
        assert!(spec_gate < spec_flag);
        let locked = window("let cur = bid.get(\"state\")", 450);
        let locked_gate = locked
            .find("roster_funding_closed()")
            .expect("intent lock gate");
        let locked_flag = locked
            .find("!new_market_funding_enabled()")
            .expect("intent lock flag");
        assert!(locked_gate < locked_flag);
        let settle = window("async fn settle_handler", 450);
        assert!(!settle.contains("roster_funding_closed"));
        assert!(!settle.contains("stamp_roster_catalogue"));
        let between = |start_needle: &str, end_needle: &str| {
            let start = src
                .find(start_needle)
                .unwrap_or_else(|| panic!("missing {start_needle}"));
            assert!(start < self_at, "{start_needle}");
            let rest = &src[start + start_needle.len()..self_at];
            let end = rest
                .find(end_needle)
                .unwrap_or_else(|| panic!("missing {end_needle}"));
            &rest[..end]
        };
        assert_eq!(
            between(
                "async fn create_handler",
                "async fn reconcile_market_ticket_spends"
            )
            .matches("stamp_roster_catalogue(")
            .count(),
            1
        );
        assert_eq!(
            between("async fn list_handler", "async fn get_handler")
                .matches("stamp_roster_catalogue(")
                .count(),
            2
        );
        assert_eq!(
            between("async fn load_market", "async fn join_challenge_handler")
                .matches("stamp_roster_catalogue(")
                .count(),
            1
        );
        assert_eq!(
            between(
                "async fn event_index_handler",
                "async fn attestor_monitor_handler"
            )
            .matches("stamp_roster_catalogue(")
            .count(),
            1
        );
        assert_eq!(
            between("async fn settle_handler", "fn reconcile_action")
                .matches("stamp_roster_catalogue(")
                .count(),
            0
        );
        let stamp_fn = between("fn stamp_roster_catalogue", "fn recovery_only_refusal");
        assert!(!stamp_fn.contains("recovery_only"));
        assert!(src.find("fn named_settlement_block").unwrap() < self_at);
        assert!(src.find("else if bid_state != Some(\"locked\")").unwrap() < self_at);
    }

    #[test]
    fn joining_projection_keeps_discovery_and_disables_buy_while_roster_funding_stays_closed() {
        assert!(new_market_funding_enabled());
        assert!(roster_funding_closed());
        assert!(settlement_broadcast_enabled());
        let event = market_event_projection(
            "11111111-1111-4111-8111-111111111111",
            "joining",
            "pending",
            true,
            false,
            true,
            Some(200),
            Some(100),
            None,
            false,
        );
        assert_eq!(event.event_lifecycle, "open");
        assert_eq!(event.publication_section, "active");
        assert!(!event.buy_actions_enabled);
    }

    #[test]
    fn booking_identity_requires_a_paid_pending_mainnet_wallet() {
        let owner =
            Address::new(prefix_for_network("mainnet"), Version::PubKey, &[0x03; 32]).to_string();
        assert_eq!(
            parse_booking_owner(&json!({
                "ok": true,
                "paid": true,
                "resolved": false,
                "requester_wallet": owner,
            }))
            .expect("valid booking owner"),
            Some(owner.clone())
        );
        assert!(parse_booking_owner(&json!({
            "ok": true,
            "paid": false,
            "resolved": false,
            "requester_wallet": owner,
        }))
        .is_err());
        assert!(parse_booking_owner(&json!({
            "ok": true,
            "paid": true,
            "resolved": true,
            "requester_wallet": owner,
        }))
        .is_err());
        assert_eq!(
            parse_booking_owner(&json!({
                "ok": true,
                "paid": true,
                "resolved": false,
            }))
            .expect("paid request without an owner wallet is claimable"),
            None
        );
    }

    #[test]
    fn reconciliation_never_rebuilds_from_partially_spent_inputs() {
        assert_eq!(
            reconcile_action(true, false, 0, 2, 0, 2),
            ReconcileAction::Finalize,
            "selected-chain acceptance survives descendant-spent payout outputs"
        );
        assert_eq!(
            reconcile_action(false, false, 0, 2, 2, 2),
            ReconcileAction::Finalize
        );
        assert_eq!(
            reconcile_action(false, true, 0, 2, 0, 2),
            ReconcileAction::Pending
        );
        assert_eq!(
            reconcile_action(false, false, 2, 2, 0, 2),
            ReconcileAction::Submit
        );
        assert_eq!(
            reconcile_action(false, false, 1, 2, 0, 2),
            ReconcileAction::Quarantine
        );
        assert_eq!(
            reconcile_action(false, false, 0, 2, 0, 2),
            ReconcileAction::Quarantine
        );
    }

    #[test]
    fn settlement_plan_spends_only_the_recorded_exact_outpoints() {
        let secret = b"winner";
        let yes_owner = [0x11; 32];
        let no_owner = [0x22; 32];
        let mut market = json!({
            "hash_a": hex::encode(blake2b256(secret)),
            "hash_b": hex::encode(blake2b256(b"loser")),
            "fee_bps": 200,
            "tx_fee_sompi": 1_000_000,
            "fee_xonly": hex::encode([0x33; 32]),
            "csv_daa": DEFAULT_CSV_DAA,
            "participants": {
                "yes": [{"xonly_hex": hex::encode(yes_owner), "stake_sompi": 100_000_000}],
                "no": [{"xonly_hex": hex::encode(no_owner), "stake_sompi": 100_000_000}],
            },
            "bids": [],
        });
        let mut yes_bid = json!({
            "id": "yes-ticket",
            "side": 0,
            "xonly_hex": hex::encode(yes_owner),
            "stake_sompi": 100_000_000,
            "deploy_tx_id": hex::encode([0xaa; 32]),
            "deploy_outpoint_index": 3,
            "state": "locked",
        });
        let mut no_bid = json!({
            "id": "no-ticket",
            "side": 1,
            "xonly_hex": hex::encode(no_owner),
            "stake_sompi": 100_000_000,
            "deploy_tx_id": hex::encode([0xbb; 32]),
            "deploy_outpoint_index": 7,
            "state": "locked",
        });
        yes_bid["p2sh"] = json!(ticket_contract(&market, &yes_bid).expect("yes contract").0);
        no_bid["p2sh"] = json!(ticket_contract(&market, &no_bid).expect("no contract").0);
        market["bids"] = json!([yes_bid, no_bid]);

        let plan = build_settlement_plan(&market, 0, &hex::encode(secret)).expect("plan");
        assert_eq!(plan.inputs.len(), 2);
        assert_eq!(plan.inputs[0].transaction_id, hex::encode([0xaa; 32]));
        assert_eq!(plan.inputs[0].index, 3);
        assert_eq!(plan.inputs[1].transaction_id, hex::encode([0xbb; 32]));
        assert_eq!(plan.inputs[1].index, 7);
        assert_eq!(plan.rpc_transaction.inputs[0].previous_outpoint.index, 3);
        assert_eq!(plan.rpc_transaction.inputs[1].previous_outpoint.index, 7);

        let wrong_p2sh = market["bids"][1]["p2sh"].clone();
        market["bids"][0]["p2sh"] = wrong_p2sh;
        assert!(build_settlement_plan(&market, 0, &hex::encode(secret)).is_err());
    }

    pub(super) async fn test_pool(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) -> Db {
        let conn_opts = conn_opts.options([("search_path", "app,public")]);
        let pool = pool_opts
            .max_connections(1)
            .connect_with(conn_opts)
            .await
            .expect("connect test pool");
        sqlx::query("CREATE SCHEMA IF NOT EXISTS app")
            .execute(&pool)
            .await
            .expect("create schema app");
        crate::db::apply_test_migrations(&pool).await;
        pool
    }

    pub(super) async fn insert_test_market(db: &Db, id: &str, request_id: &str, state: &str) {
        sqlx::query(
            "INSERT INTO app.markets
             (id, request_id, hash_a, hash_b, fee_xonly, state)
             VALUES ($1,$2,$3,$4,$5,$6)",
        )
        .bind(id)
        .bind(request_id)
        .bind(hex::encode([0x11; 32]))
        .bind(hex::encode([0x22; 32]))
        .bind(hex::encode([0x33; 32]))
        .bind(state)
        .execute(db)
        .await
        .expect("insert test market");
    }

    #[sqlx::test(migrations = false)]
    async fn database_rejects_duplicate_requests_and_invalid_ticket_shapes(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = test_pool(pool_opts, conn_opts).await;
        insert_test_market(&db, "market-a", "request-a", "joining").await;

        assert!(sqlx::query(
            "INSERT INTO app.markets (id, request_id, hash_a, hash_b, fee_xonly)
             VALUES ('market-b',' Request-A ',$1,$2,$3)",
        )
        .bind(hex::encode([0x11; 32]))
        .bind(hex::encode([0x22; 32]))
        .bind(hex::encode([0x33; 32]))
        .execute(&db)
        .await
        .is_err());

        sqlx::query(
            "INSERT INTO app.markets
             (id, request_id, hash_a, hash_b, fee_xonly, request_claimed)
             VALUES ('market-legacy','request-a',$1,$2,$3,false)",
        )
        .bind(hex::encode([0x11; 32]))
        .bind(hex::encode([0x22; 32]))
        .bind(hex::encode([0x33; 32]))
        .execute(&db)
        .await
        .expect("legacy noncanonical request remains recoverable by id");

        let legacy_p2sh = Address::new(
            prefix_for_network("mainnet"),
            Version::ScriptHash,
            &[0x67; 32],
        )
        .to_string();
        sqlx::query(
            "INSERT INTO app.market_bids
             (id, market_id, side, xonly_hex, stake_sompi, state, deploy_tx_id, p2sh,
              deploy_outpoint_index, legacy_below_minimum)
             VALUES ('legacy-small','market-legacy',0,$1,10000000,'locked',$2,$3,0,true)",
        )
        .bind(hex::encode([0x44; 32]))
        .bind(hex::encode([0x68; 32]))
        .bind(&legacy_p2sh)
        .execute(&db)
        .await
        .expect("insert marked historical ticket");
        sqlx::query("UPDATE app.market_bids SET deploy_outpoint_index=1 WHERE id='legacy-small'")
            .execute(&db)
            .await
            .expect("repair marked historical ticket");

        assert!(sqlx::query(
            "INSERT INTO app.markets (id, request_id, hash_a, hash_b, fee_xonly, state)
             VALUES ('bad-market-state','request-state',$1,$2,$3,'open')",
        )
        .bind(hex::encode([0x11; 32]))
        .bind(hex::encode([0x22; 32]))
        .bind(hex::encode([0x33; 32]))
        .execute(&db)
        .await
        .is_err());
        assert!(sqlx::query(
            "INSERT INTO app.markets (id, request_id, hash_a, hash_b, fee_xonly)
             VALUES ('bad-request','  ',$1,$2,$3)",
        )
        .bind(hex::encode([0x11; 32]))
        .bind(hex::encode([0x22; 32]))
        .bind(hex::encode([0x33; 32]))
        .execute(&db)
        .await
        .is_err());

        for (id, side, stake) in [("bad-side", 2, 50_000_000_i64), ("bad-stake", 0, 1)] {
            assert!(sqlx::query(
                "INSERT INTO app.market_bids
                 (id, market_id, side, xonly_hex, stake_sompi)
                 VALUES ($1,'market-a',$2,$3,$4)",
            )
            .bind(id)
            .bind(side)
            .bind(hex::encode([0x44; 32]))
            .bind(stake)
            .execute(&db)
            .await
            .is_err());
        }
        assert!(sqlx::query(
            "INSERT INTO app.market_bids
             (id, market_id, side, xonly_hex, stake_sompi, state)
             VALUES ('bad-bid-state','market-a',0,$1,50000000,'open')",
        )
        .bind(hex::encode([0x44; 32]))
        .execute(&db)
        .await
        .is_err());

        let owner = hex::encode([0x45; 32]);
        sqlx::query(
            "INSERT INTO app.market_bids
             (id, market_id, side, xonly_hex, stake_sompi)
             VALUES ('owner-yes','market-a',0,$1,50000000)",
        )
        .bind(&owner)
        .execute(&db)
        .await
        .expect("insert first owner-side ticket");
        assert!(sqlx::query(
            "INSERT INTO app.market_bids
             (id, market_id, side, xonly_hex, stake_sompi)
             VALUES ('owner-yes-duplicate','market-a',0,$1,60000000)",
        )
        .bind(&owner)
        .execute(&db)
        .await
        .is_err());
        sqlx::query(
            "INSERT INTO app.market_bids
             (id, market_id, side, xonly_hex, stake_sompi)
             VALUES ('owner-no','market-a',1,$1,50000000)",
        )
        .bind(&owner)
        .execute(&db)
        .await
        .expect("same owner may hold one ticket on the other side");

        let shared_outpoint = hex::encode([0x91; 32]);
        let exact_p2sh = Address::new(
            prefix_for_network("mainnet"),
            Version::ScriptHash,
            &[0x92; 32],
        )
        .to_string();
        sqlx::query(
            "INSERT INTO app.market_bids
             (id, market_id, side, xonly_hex, stake_sompi, state, deploy_tx_id, p2sh,
              deploy_outpoint_index)
             VALUES ('exact-outpoint-a','market-a',0,$1,50000000,'locked',$2,$3,7)",
        )
        .bind(hex::encode([0x93; 32]))
        .bind(&shared_outpoint)
        .bind(&exact_p2sh)
        .execute(&db)
        .await
        .expect("insert first exact outpoint claim");
        assert!(sqlx::query(
            "INSERT INTO app.market_bids
             (id, market_id, side, xonly_hex, stake_sompi, state, deploy_tx_id, p2sh,
              deploy_outpoint_index)
             VALUES ('exact-outpoint-b','market-legacy',1,$1,50000000,'locked',$2,$3,7)",
        )
        .bind(hex::encode([0x94; 32]))
        .bind(shared_outpoint.to_uppercase())
        .bind(&exact_p2sh)
        .execute(&db)
        .await
        .is_err());

        assert!(sqlx::query(
            "INSERT INTO app.market_bids
             (id, market_id, side, xonly_hex, stake_sompi, state, deploy_tx_id, p2sh)
             VALUES ('incomplete-lock','market-a',0,$1,50000000,'locked',$2,$3)",
        )
        .bind(hex::encode([0x44; 32]))
        .bind(hex::encode([0x55; 32]))
        .bind(
            Address::new(
                prefix_for_network("mainnet"),
                Version::ScriptHash,
                &[0x66; 32]
            )
            .to_string()
        )
        .execute(&db)
        .await
        .is_err());
    }

    #[sqlx::test(migrations = false)]
    async fn owner_can_pause_and_select_from_more_than_max_legs_pending_intents(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = test_pool(pool_opts, conn_opts).await;
        insert_test_market(&db, "market-roster", "request-roster", "joining").await;
        for index in 0..(MAX_LEGS + 4) {
            sqlx::query(
                "INSERT INTO app.market_bids
                 (id, market_id, side, xonly_hex, stake_sompi)
                 VALUES ($1,'market-roster',$2,$3,50000000)",
            )
            .bind(format!("pending-{index}"))
            .bind((index % 2) as i32)
            .bind(hex::encode([index as u8 + 1; 32]))
            .execute(&db)
            .await
            .expect("pending intent above final roster limit");
        }
        let selected = vec!["pending-0".to_string(), "pending-1".to_string()];
        let mut tx = db.begin().await.expect("begin roster selection");
        sqlx::query("UPDATE app.markets SET admission_open=false WHERE id='market-roster'")
            .execute(&mut *tx)
            .await
            .expect("pause admission");
        sqlx::query(
            "DELETE FROM app.market_bids
             WHERE market_id='market-roster' AND state='intent' AND NOT (id=ANY($1))",
        )
        .bind(&selected)
        .execute(&mut *tx)
        .await
        .expect("exclude unselected intents");
        tx.commit().await.expect("commit roster selection");

        let remaining: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM app.market_bids WHERE market_id='market-roster'",
        )
        .fetch_one(&db)
        .await
        .expect("count selected intents");
        let admission_open: bool =
            sqlx::query_scalar("SELECT admission_open FROM app.markets WHERE id='market-roster'")
                .fetch_one(&db)
                .await
                .expect("read admission state");
        assert_eq!(remaining, 2);
        assert!(!admission_open);
    }

    #[sqlx::test(migrations = false)]
    async fn usable_observation_moves_fully_funded_market_to_recovery_only_expired(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = test_pool(pool_opts, conn_opts).await;
        insert_test_market(&db, "market-observed", "request-observed", "funded").await;
        let p2sh = Address::new(
            prefix_for_network("mainnet"),
            Version::ScriptHash,
            &[0x45; 32],
        )
        .to_string();
        sqlx::query(
            "INSERT INTO app.market_bids
             (id, market_id, side, xonly_hex, stake_sompi, state, deploy_tx_id, p2sh,
              deploy_outpoint_index)
             VALUES ('ticket-a','market-observed',0,$1,50000000,'locked',$2,$3,0)",
        )
        .bind(hex::encode([0x44; 32]))
        .bind(hex::encode([0x46; 32]))
        .bind(p2sh)
        .execute(&db)
        .await
        .expect("insert ticket");

        let mut tx = db.begin().await.expect("begin");
        sqlx::query("SELECT id FROM app.markets WHERE id='market-observed' FOR UPDATE")
            .fetch_one(&mut *tx)
            .await
            .expect("lock market");
        record_attestation_observation(
            &mut tx,
            "market-observed",
            &AttestationState::Usable {
                side: 0,
                secret: "abcd".into(),
            },
            Some(100),
            Some(101),
            false,
        )
        .await
        .expect("record observation");
        tx.commit().await.expect("commit");

        let row = sqlx::query(
            "SELECT state, attestor_status, winning_side, revealed_secret
             FROM app.markets WHERE id='market-observed'",
        )
        .fetch_one(&db)
        .await
        .expect("read observed market");
        assert_eq!(row.get::<String, _>(0), "expired");
        assert_eq!(row.get::<String, _>(1), "usable");
        assert_eq!(row.get::<Option<i32>, _>(2), Some(0));
        assert_eq!(row.get::<Option<String>, _>(3).as_deref(), Some("abcd"));
    }

    #[sqlx::test(migrations = false)]
    async fn explicit_quarantine_revokes_usable_but_retains_recovery_evidence(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = test_pool(pool_opts, conn_opts).await;
        insert_test_market(&db, "market-stable", "request-stable", "funded").await;

        let mut tx = db.begin().await.expect("begin accepted observation");
        record_attestation_observation(
            &mut tx,
            "market-stable",
            &AttestationState::Usable {
                side: 1,
                secret: "abcd".into(),
            },
            Some(100),
            Some(101),
            false,
        )
        .await
        .expect("record usable result");
        tx.commit().await.expect("commit usable result");

        let mut tx = db.begin().await.expect("begin weaker observations");
        record_attestation_observation(
            &mut tx,
            "market-stable",
            &AttestationState::Pending,
            Some(100),
            Some(102),
            false,
        )
        .await
        .expect("record pending response");
        record_attestor_unavailable(&mut tx, "market-stable", "temporary timeout")
            .await
            .expect("record transport failure");
        record_attestation_observation(
            &mut tx,
            "market-stable",
            &AttestationState::Invalid("malformed later response".into()),
            Some(999),
            Some(1_000),
            false,
        )
        .await
        .expect("record invalid response");
        record_attestation_observation(
            &mut tx,
            "market-stable",
            &AttestationState::ClosedUnusable,
            Some(999),
            Some(1_000),
            false,
        )
        .await
        .expect("record later closed response");
        record_attestation_observation(
            &mut tx,
            "market-stable",
            &AttestationState::Quarantined(
                "attestor result conflicts with the first stored result".into(),
            ),
            Some(999),
            Some(1_000),
            false,
        )
        .await
        .expect("record later quarantine response");
        tx.commit().await.expect("commit weaker observations");

        let row = sqlx::query(
            "SELECT state, attestor_status, winning_side, revealed_secret,
                    outcome_resolved_at IS NOT NULL, attestor_lifecycle_version,
                    resolution_deadline_daa, attestor_observed_tip_daa, attestor_last_error
             FROM app.markets WHERE id='market-stable'",
        )
        .fetch_one(&db)
        .await
        .expect("read stable accepted result");
        assert_eq!(row.get::<String, _>(0), "expired");
        assert_eq!(row.get::<String, _>(1), "quarantined");
        assert_eq!(row.get::<Option<i32>, _>(2), Some(1));
        assert_eq!(row.get::<Option<String>, _>(3).as_deref(), Some("abcd"));
        assert!(!row.get::<bool, _>(4));
        assert_eq!(row.get::<i16, _>(5), 1);
        assert_eq!(row.get::<Option<i64>, _>(6), Some(100));
        assert_eq!(row.get::<Option<i64>, _>(7), Some(1_000));
        assert_eq!(
            row.get::<Option<String>, _>(8).as_deref(),
            Some("attestor result conflicts with the first stored result")
        );
    }

    #[sqlx::test(migrations = false)]
    async fn invalid_observation_cannot_initialize_authoritative_daa_metadata(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = test_pool(pool_opts, conn_opts).await;
        insert_test_market(&db, "market-invalid-daa", "request-invalid-daa", "joining").await;
        let mut tx = db.begin().await.expect("begin invalid observation");
        record_attestation_observation(
            &mut tx,
            "market-invalid-daa",
            &AttestationState::Invalid("bad payload".into()),
            Some(999),
            Some(1_000),
            false,
        )
        .await
        .expect("record invalid observation");
        tx.commit().await.expect("commit invalid observation");

        let row = sqlx::query(
            "SELECT attestor_status, resolution_deadline_daa, attestor_observed_tip_daa
             FROM app.markets WHERE id='market-invalid-daa'",
        )
        .fetch_one(&db)
        .await
        .expect("read invalid observation");
        assert_eq!(row.get::<String, _>(0), "invalid");
        assert_eq!(row.get::<Option<i64>, _>(1), None);
        assert_eq!(row.get::<Option<i64>, _>(2), None);
    }

    #[sqlx::test(migrations = false)]
    async fn unchecked_legacy_lock_cannot_claim_verified_unspent_funds(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = test_pool(pool_opts, conn_opts).await;
        insert_test_market(
            &db,
            "market-chain-unknown",
            "request-chain-unknown",
            "expired",
        )
        .await;
        sqlx::query(
            "INSERT INTO app.market_bids
             (id, market_id, side, xonly_hex, stake_sompi, state, deploy_tx_id, p2sh,
              deploy_outpoint_index)
             VALUES ('legacy-unknown','market-chain-unknown',0,$1,50000000,'locked',$2,$3,0)",
        )
        .bind(hex::encode([0x81; 32]))
        .bind(hex::encode([0x91; 32]))
        .bind(
            Address::new(
                prefix_for_network("mainnet"),
                Version::ScriptHash,
                &[0x92; 32],
            )
            .to_string(),
        )
        .execute(&db)
        .await
        .expect("insert unknown legacy lock");
        sqlx::query(
            "INSERT INTO app.market_bids
             (id, market_id, side, xonly_hex, stake_sompi, state, deploy_tx_id, p2sh,
              deploy_outpoint_index, chain_spent, chain_spent_checked_at)
             VALUES ('known-spent','market-chain-unknown',1,$1,50000000,'locked',$2,$3,0,true,now())",
        )
        .bind(hex::encode([0x82; 32]))
        .bind(hex::encode([0x83; 32]))
        .bind(
            Address::new(
                prefix_for_network("mainnet"),
                Version::ScriptHash,
                &[0x84; 32],
            )
            .to_string(),
        )
        .execute(&db)
        .await
        .expect("insert known spent lock");

        let row = sqlx::query(
            "SELECT EXISTS (
                 SELECT 1 FROM app.market_bids
                 WHERE market_id='market-chain-unknown' AND state='locked'
                   AND chain_spent=false
                   AND chain_spent_checked_at >= now() - interval '2 minutes'
             ), NOT EXISTS (
                 SELECT 1 FROM app.market_bids
                 WHERE market_id='market-chain-unknown' AND state='locked'
                   AND (chain_spent_checked_at IS NULL
                        OR chain_spent_checked_at < now() - interval '2 minutes')
             )",
        )
        .fetch_one(&db)
        .await
        .expect("read chain verification state");
        assert!(!row.get::<bool, _>(0));
        assert!(!row.get::<bool, _>(1));
    }

    #[sqlx::test(migrations = false)]
    async fn unusable_result_expires_market_without_stranding_locked_ticket(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = test_pool(pool_opts, conn_opts).await;
        insert_test_market(&db, "market-refund", "request-refund", "funded").await;
        let deploy_tx_id = hex::encode([0x71; 32]);
        let p2sh = Address::new(
            prefix_for_network("mainnet"),
            Version::ScriptHash,
            &[0x72; 32],
        )
        .to_string();
        sqlx::query(
            "INSERT INTO app.market_bids
             (id, market_id, side, xonly_hex, stake_sompi, state, deploy_tx_id, p2sh,
              deploy_outpoint_index)
             VALUES ('ticket-refund','market-refund',0,$1,50000000,'locked',$2,$3,4)",
        )
        .bind(hex::encode([0x73; 32]))
        .bind(&deploy_tx_id)
        .bind(&p2sh)
        .execute(&db)
        .await
        .expect("insert locked ticket");

        let mut tx = db.begin().await.expect("begin");
        sqlx::query("SELECT id FROM app.markets WHERE id='market-refund' FOR UPDATE")
            .fetch_one(&mut *tx)
            .await
            .expect("lock market");
        record_attestation_observation(
            &mut tx,
            "market-refund",
            &AttestationState::ClosedUnusable,
            Some(100),
            Some(101),
            false,
        )
        .await
        .expect("record unusable result");
        tx.commit().await.expect("commit");

        let market = sqlx::query(
            "SELECT state, attestor_status, outcome_resolved_at IS NULL
             FROM app.markets WHERE id='market-refund'",
        )
        .fetch_one(&db)
        .await
        .expect("read expired market");
        assert_eq!(market.get::<String, _>(0), "expired");
        assert_eq!(market.get::<String, _>(1), "closed_unusable");
        assert!(market.get::<bool, _>(2));
        let ticket = sqlx::query(
            "SELECT state, deploy_tx_id, p2sh, deploy_outpoint_index
             FROM app.market_bids WHERE id='ticket-refund'",
        )
        .fetch_one(&db)
        .await
        .expect("read refundable ticket");
        assert_eq!(ticket.get::<String, _>(0), "locked");
        assert_eq!(
            ticket.get::<Option<String>, _>(1).as_deref(),
            Some(deploy_tx_id.as_str())
        );
        assert_eq!(
            ticket.get::<Option<String>, _>(2).as_deref(),
            Some(p2sh.as_str())
        );
        assert_eq!(ticket.get::<Option<i64>, _>(3), Some(4));
    }
}
