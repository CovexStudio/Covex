//! covenant_claim.rs.
//!
//! Claim a covenant that already sits on Kaspa so its claimer can give it a website.
//! A claim is a RECORD that one wallet proved a cryptographic link to one P2SH coin. It never
//! moves a coin, never takes a key and never changes the script. Two proofs exist, and nothing
//! else is accepted:
//!
//!   key     the redeem script (hash checked against the coin's P2SH) pushes a 32 byte x only
//!           key, and the claimer signs a single use challenge with exactly that key.
//!   source  the script pushes no 32 byte value a wallet could sign for, and the claimer submits
//!           SilverScript source plus constructor values that recompile on the pinned silverc to
//!           the same code (byte for byte, or the same code with a different state span). The
//!           claimer still signs the challenge, so the record names who made it.
//!
//! The coin must be unspent on this server's own Kaspa node when the claim is made. First valid
//! claim wins; only the same wallet may later change the site. Storage is a JSON file in the
//! service's own data dir (no DB migration). Holds no key, sends nothing.
//!
//! claimcid: a stateful covenant moves to a new script hash on every state
//! change, but its covenant id never changes. A claim may therefore carry `covenant_id`, and every
//! read or site write accepts EITHER the original 64 hex script hash (the storage key, unchanged,
//! so every old record stays readable) OR the 64 hex covenant id. The newest live coin is found
//! from the lineage index (genesis_record::read_current) and, failing that, from the node's own
//! covenant ids at the addresses already known for the claim. The record also keeps a site
//! `subtitle` and `theme`. Nothing here moves a coin or holds a key.

use crate::chess_tables::{ChessChain, NodeChain};
use axum::{
    extract::{Path, Query},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
    Extension, Json, Router,
};
use kaspa_addresses::{Address, Prefix, Version};
use kaspa_rpc_core::api::rpc::RpcApi;
use kaspa_wrpc_client::KaspaRpcClient;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::Arc;

const STORE_DIR_DEFAULT: &str = "/srv/covex/data/claims";
const MAX_REDEEM_BYTES: usize = 20_000;
const MAX_SOURCE_BYTES: usize = 64 * 1024;
const MAX_SITE_BYTES: usize = 32 * 1024;
const MAX_CLAIMS: usize = 20_000;
/// Site themes a claimer may pick. Anything else stores as "" (the default look).
pub const THEMES: [&str; 5] = ["obsidian", "mint", "midnight", "amber", "emerald"];

fn store_dir() -> String {
    std::env::var("COVEX_CLAIMS_DIR").unwrap_or_else(|_| STORE_DIR_DEFAULT.to_string())
}

fn store_lock() -> &'static tokio::sync::Mutex<()> {
    static L: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();
    L.get_or_init(|| tokio::sync::Mutex::new(()))
}

fn load_store() -> BTreeMap<String, Value> {
    let p = format!("{}/claims.json", store_dir());
    match std::fs::read(&p) {
        Ok(b) => serde_json::from_slice(&b).unwrap_or_default(),
        Err(_) => BTreeMap::new(),
    }
}

fn save_store(map: &BTreeMap<String, Value>, event: &Value) -> Result<(), String> {
    let dir = store_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("claim store: {e}"))?;
    let tmp = format!("{dir}/claims.json.tmp");
    let fin = format!("{dir}/claims.json");
    let body = serde_json::to_vec_pretty(map).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, body).map_err(|e| format!("claim store: {e}"))?;
    std::fs::rename(&tmp, &fin).map_err(|e| format!("claim store: {e}"))?;
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(format!("{dir}/claims.log.jsonl"))
    {
        let _ = writeln!(f, "{}", event);
    }
    Ok(())
}

fn bad(status: StatusCode, code: &str, msg: impl Into<String>) -> Response {
    (
        status,
        Json(json!({ "ok": false, "code": code, "error": msg.into() })),
    )
        .into_response()
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

pub fn is_hex64(s: &str) -> bool {
    s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit())
}

fn hex_clean(s: &str) -> String {
    s.trim().trim_start_matches("0x").to_ascii_lowercase()
}

pub fn script_hash_of(redeem: &[u8]) -> String {
    hex::encode(crate::covenant_builder::blake2b256(redeem))
}

pub fn p2sh_address_of_hash(hash_hex: &str) -> Option<String> {
    let h = hex::decode(hash_hex).ok()?;
    if h.len() != 32 {
        return None;
    }
    Some(Address::new(Prefix::Mainnet, Version::ScriptHash, &h).to_string())
}

/// Resolve what the caller typed to a P2SH script hash: a kaspa:p... address or a 64 hex
/// script hash. Returns (hash, address).
pub fn resolve_target(q: &str) -> Result<(String, String), String> {
    let t = q.trim();
    if t.starts_with("kaspa:") || t.starts_with("kaspatest:") {
        let a = Address::try_from(t).map_err(|e| format!("not a Kaspa address: {e}"))?;
        if a.prefix != Prefix::Mainnet {
            return Err("this address is not a mainnet address".into());
        }
        if a.version != Version::ScriptHash {
            return Err("this is a wallet address, not a covenant. A covenant lives at a P2SH address that starts with kaspa:p".into());
        }
        let h = hex::encode(a.payload.as_slice());
        let addr = a.to_string();
        return Ok((h, addr));
    }
    let h = hex_clean(t);
    if is_hex64(&h) {
        let addr = p2sh_address_of_hash(&h).ok_or("bad hash")?;
        return Ok((h, addr));
    }
    Err("paste a P2SH address (kaspa:p...) or a 64 character script hash".into())
}

/// Every data push of a script, in order. Malformed tails stop the walk (they are reported by
/// the caller as "no keys"). Non push opcodes are skipped.
pub fn script_pushes(script: &[u8]) -> Vec<(usize, Vec<u8>)> {
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < script.len() {
        let op = script[i];
        let (len, hdr) = match op {
            0x01..=0x4b => (op as usize, 1usize),
            0x4c => {
                if i + 1 >= script.len() {
                    break;
                }
                (script[i + 1] as usize, 2)
            }
            0x4d => {
                if i + 2 >= script.len() {
                    break;
                }
                (
                    u16::from_le_bytes([script[i + 1], script[i + 2]]) as usize,
                    3,
                )
            }
            0x4e => {
                if i + 4 >= script.len() {
                    break;
                }
                (
                    u32::from_le_bytes([script[i + 1], script[i + 2], script[i + 3], script[i + 4]])
                        as usize,
                    5,
                )
            }
            _ => {
                i += 1;
                continue;
            }
        };
        let start = i + hdr;
        let end = start.saturating_add(len);
        if end > script.len() {
            break;
        }
        out.push((i, script[start..end].to_vec()));
        i = end;
    }
    out
}

/// 32 byte pushes that are valid x only secp256k1 points: the only values a wallet could ever
/// sign for. A hash that is not a curve point can never be matched by a signature.
pub fn named_keys(script: &[u8]) -> Vec<(usize, String)> {
    let mut seen = std::collections::BTreeSet::new();
    let mut out = Vec::new();
    for (off, data) in script_pushes(script) {
        if data.len() == 32 && secp256k1::XOnlyPublicKey::from_slice(&data).is_ok() {
            let h = hex::encode(&data);
            if seen.insert(h.clone()) {
                out.push((off, h));
            }
        }
    }
    out
}

pub fn claim_message(hash: &str, nonce: &str) -> String {
    format!("covex-claim:{hash}:{nonce}")
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ClaimOutput {
    tx_id: String,
    index: u32,
}

impl ClaimOutput {
    fn valid(&self) -> bool {
        is_hex64(&self.tx_id) && self.tx_id == self.tx_id.to_ascii_lowercase()
    }

    fn matches(&self, coin: &Value) -> bool {
        coin["tx_id"] == self.tx_id && coin["index"].as_u64() == Some(u64::from(self.index))
    }
}

fn proof_challenge(hash: &str, nonce: &str, output: Option<&ClaimOutput>) -> (String, String) {
    match output {
        Some(point) => {
            let binding = format!("claim-output:{hash}:{}:{}", point.tx_id, point.index);
            (format!("covex-{binding}:{nonce}"), binding)
        }
        None => (claim_message(hash, nonce), format!("claim:{hash}")),
    }
}

pub fn site_message(hash: &str, digest: &str, nonce: &str) -> String {
    format!("covex-claim-site:{hash}:{digest}:{nonce}")
}

fn sha256_hex(b: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(b))
}

/// The site settings a claimer may store. Anything else is dropped. Text is trimmed and capped,
/// and an em or en dash is refused outright (site copy rule).
pub fn clean_site(v: &Value) -> Result<Value, String> {
    let s = |k: &str, max: usize| -> Result<String, String> {
        let t = v
            .get(k)
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if t.contains('\u{2014}') || t.contains('\u{2013}') {
            return Err(format!("{k}: dashes are not allowed in site copy"));
        }
        Ok(t.chars().take(max).collect())
    };
    let name = s("name", 80)?;
    let description = s("description", 600)?;
    let subtitle = s("subtitle", 180)?;
    let theme = s("theme", 24)?.to_ascii_lowercase();
    let theme = if THEMES.contains(&theme.as_str()) {
        theme
    } else {
        String::new()
    };
    let accent = s("accent", 7)?;
    let accent = if accent.len() == 7
        && accent.starts_with('#')
        && accent[1..].chars().all(|c| c.is_ascii_hexdigit())
    {
        accent
    } else {
        String::new()
    };
    let listed = v.get("listed").and_then(|x| x.as_bool()).unwrap_or(false);
    let label_map = |k: &str| -> Result<Value, String> {
        let mut m = serde_json::Map::new();
        if let Some(o) = v.get(k).and_then(|x| x.as_object()) {
            for (kk, vv) in o.iter().take(64) {
                let key: String = kk
                    .chars()
                    .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
                    .take(64)
                    .collect();
                let val = vv.as_str().unwrap_or("").trim();
                if val.contains('\u{2014}') || val.contains('\u{2013}') {
                    return Err(format!("{k}: dashes are not allowed in site copy"));
                }
                if !key.is_empty() && !val.is_empty() {
                    m.insert(key, Value::String(val.chars().take(120).collect()));
                }
            }
        }
        Ok(Value::Object(m))
    };
    let hidden: Vec<Value> = v
        .get("hidden_entries")
        .and_then(|x| x.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|e| e.as_str())
                .take(64)
                .map(|e| {
                    Value::String(
                        e.chars()
                            .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
                            .take(64)
                            .collect(),
                    )
                })
                .collect()
        })
        .unwrap_or_default();
    let out = json!({
        "name": name,
        "description": description,
        "subtitle": subtitle,
        "theme": theme,
        "accent": accent,
        "listed": listed,
        "entry_labels": label_map("entry_labels")?,
        "readout_labels": label_map("readout_labels")?,
        "hidden_entries": hidden,
    });
    let mut out = out;
    // UI Studio design: structured data only. Keys are plain words, strings are
    // capped text with no dashes, no markup and no script links. Kept only when it has content, so
    // a site saved without one has exactly the digest it always had.
    if let Some(d) = v.get("design") {
        let clean = clean_design(d, 0)?;
        if clean.as_object().map(|o| !o.is_empty()).unwrap_or(false) {
            out["design"] = clean;
        }
    }
    if serde_json::to_vec(&out)
        .map(|b| b.len())
        .unwrap_or(usize::MAX)
        > MAX_SITE_BYTES
    {
        return Err("site settings are too large".into());
    }
    Ok(out)
}

/// Sanitize the UI Studio design tree: objects, arrays, short strings, numbers and booleans.
pub fn clean_design(v: &Value, depth: usize) -> Result<Value, String> {
    if depth > 6 {
        return Ok(Value::Null);
    }
    Ok(match v {
        Value::Object(o) => {
            let mut m = serde_json::Map::new();
            for (k, x) in o.iter().take(64) {
                let key: String = k
                    .chars()
                    .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
                    .take(64)
                    .collect();
                if key.is_empty() {
                    continue;
                }
                let c = clean_design(x, depth + 1)?;
                if !c.is_null() {
                    m.insert(key, c);
                }
            }
            Value::Object(m)
        }
        Value::Array(a) => Value::Array(
            a.iter()
                .take(24)
                .map(|x| clean_design(x, depth + 1))
                .collect::<Result<Vec<_>, _>>()?
                .into_iter()
                .filter(|x| !x.is_null())
                .collect(),
        ),
        Value::String(t) => {
            if t.contains('\u{2014}') || t.contains('\u{2013}') {
                return Err("design: dashes are not allowed in site copy".into());
            }
            let low = t.to_ascii_lowercase();
            if low.contains("javascript:")
                || low.contains("data:")
                || low.contains('<')
                || low.contains('>')
            {
                return Ok(Value::Null);
            }
            let t: String = t
                .chars()
                .filter(|c| !c.is_control() || *c == '\n')
                .take(600)
                .collect();
            Value::String(t.trim().to_string())
        }
        Value::Number(_) | Value::Bool(_) => v.clone(),
        Value::Null => Value::Null,
    })
}

async fn live_coins(client: &KaspaRpcClient, addr: &str) -> Result<Vec<Value>, String> {
    let a = Address::try_from(addr).map_err(|e| e.to_string())?;
    let utxos = client
        .get_utxos_by_addresses(vec![a])
        .await
        .map_err(|e| format!("node read failed: {e}"))?;
    let mut v: Vec<Value> = utxos
        .iter()
        .map(|u| {
            json!({
                "tx_id": u.outpoint.transaction_id.to_string(),
                "index": u.outpoint.index,
                "value_sompi": u.utxo_entry.amount,
                "block_daa_score": u.utxo_entry.block_daa_score,
            })
        })
        .collect();
    v.sort_by_key(|c| std::cmp::Reverse(c["value_sompi"].as_u64().unwrap_or(0)));
    Ok(v)
}

// Retain the numeric wire format where JavaScript can read it exactly.
fn wire_amount(value: u64) -> Value {
    if value > 9_007_199_254_740_991 {
        json!(value.to_string())
    } else {
        json!(value)
    }
}

fn exact_balance(coins: &mut [Value]) -> Option<Value> {
    let mut total = 0u64;
    let mut seen = std::collections::HashSet::new();
    for coin in coins {
        let tx = coin["tx_id"].as_str()?;
        let index = u32::try_from(coin["index"].as_u64()?).ok()?;
        let value = coin["value_sompi"].as_u64()?;
        if !is_hex64(tx) || value == 0 || !seen.insert((tx.to_string(), index)) {
            return None;
        }
        total = total.checked_add(value)?;
        coin["value_sompi"] = wire_amount(value);
    }
    Some(wire_amount(total))
}

fn tag_covenants(coins: &mut [Value], ids: &std::collections::HashMap<(String, u32), String>) {
    for coin in coins {
        let Some(tx) = coin["tx_id"].as_str() else {
            continue;
        };
        let Some(index) = coin["index"].as_u64().and_then(|n| u32::try_from(n).ok()) else {
            continue;
        };
        if let Some(id) = ids.get(&(tx.to_ascii_lowercase(), index)) {
            coin["covenant_id"] = json!(id);
        }
    }
}

fn select_claim_coin<'a>(
    coins: &'a [Value],
    output: Option<&ClaimOutput>,
    cid: Option<&str>,
) -> Result<&'a Value, &'static str> {
    let mut eligible = coins.iter().filter(|coin| {
        output.is_none_or(|point| point.valid() && point.matches(coin))
            && cid.is_none_or(|id| coin["covenant_id"].as_str() == Some(id))
    });
    let selected = eligible.next().ok_or("output_mismatch")?;
    if eligible.next().is_some() {
        return Err("ambiguous_output");
    }
    Ok(selected)
}

fn public_claim(c: &Value, with_source: bool) -> Value {
    let mut c = c.clone();
    if let Some(o) = c.as_object_mut() {
        o.remove("proof_signature");
        if let Some(coin) = o.get_mut("coin_at_claim") {
            if let Some(value) = coin["value_sompi"].as_u64() {
                coin["value_sompi"] = wire_amount(value);
            }
        }
        // Old records predate subtitle and theme: read them as empty, never as missing.
        if let Some(site) = o.get_mut("site").and_then(|x| x.as_object_mut()) {
            site.entry("subtitle").or_insert_with(|| json!(""));
            site.entry("theme").or_insert_with(|| json!(""));
        }
        if !with_source {
            o.remove("source");
            o.remove("constructor_args");
        }
    }
    c
}

/// Find the storage key of a claim from what the caller typed: the script hash the record is
/// stored under (always wins, so old records resolve exactly as before), else a record whose
/// `covenant_id` is this id, else a record whose newest known script hash is this one.
pub fn find_key(map: &BTreeMap<String, Value>, typed: &str) -> Option<String> {
    let k = hex_clean(typed);
    if !is_hex64(&k) {
        return None;
    }
    if map.contains_key(&k) {
        return Some(k);
    }
    if let Some((key, _)) = map
        .iter()
        .find(|(_, v)| v["covenant_id"].as_str() == Some(k.as_str()))
    {
        return Some(key.clone());
    }
    map.iter()
        .find(|(_, v)| v["latest_script_hash"].as_str() == Some(k.as_str()))
        .map(|(key, _)| key.clone())
}

/// Only by covenant id (the by-cid route).
pub fn find_key_by_cid(map: &BTreeMap<String, Value>, cid: &str) -> Option<String> {
    let k = hex_clean(cid);
    if !is_hex64(&k) {
        return None;
    }
    map.iter()
        .find(|(_, v)| v["covenant_id"].as_str() == Some(k.as_str()))
        .map(|(key, _)| key.clone())
}

/// Where a claim's newest coin was last seen to be.
#[derive(Clone, Debug, PartialEq)]
pub struct LiveRef {
    pub covenant_id: Option<String>,
    pub script_hash: String,
    pub address: String,
    pub coin: Option<(String, u32)>,
    /// lineage = the lineage index coin is unspent; node = the node shows a coin with this
    /// covenant id at a known address; address = no covenant id on the claim, the stored address
    /// is used as before; none = covenant id known but no live coin found; unavailable = the node
    /// could not be read.
    pub status: &'static str,
}

fn stored_latest(rec: &Value) -> (String, String) {
    let h = rec["latest_script_hash"]
        .as_str()
        .or(rec["script_hash"].as_str())
        .unwrap_or("")
        .to_string();
    let a = rec["latest_address"]
        .as_str()
        .or(rec["address"].as_str())
        .unwrap_or("")
        .to_string();
    (h, a)
}

/// Resolve the newest live coin of a claim. `current` is the lineage index entry for the claim's
/// covenant id (the caller reads it), `hints` are extra addresses to try first. Reads the chain
/// only; never writes.
pub async fn resolve_live(
    chain: &dyn ChessChain,
    rec: &Value,
    current: Option<crate::genesis_record::CurrentCoin>,
    hints: &[String],
) -> LiveRef {
    let (sh, sa) = stored_latest(rec);
    let cid = rec["covenant_id"]
        .as_str()
        .filter(|c| is_hex64(c))
        .map(|c| c.to_ascii_lowercase());
    let Some(cid) = cid else {
        return LiveRef {
            covenant_id: None,
            script_hash: sh,
            address: sa,
            coin: None,
            status: "address",
        };
    };
    if let Some(c) = current.filter(|c| c.covenant_id == cid) {
        if let Ok(u) = chain.utxos(&c.address).await {
            let mut matches = u
                .iter()
                .filter(|x| x.tx_id == c.tx_id && x.index == c.index);
            if matches
                .next()
                .is_some_and(|coin| coin.amount == c.value_sompi && coin.amount > 0)
                && matches.next().is_none()
            {
                // The address is the P2SH of the coin's real lock, so its hash is the one to trust.
                // The lineage index can carry a redeem that does not hash to that address (seen on a
                // second call of a stateful counter, 2026-12-02), so a redeem is only a fallback.
                let hash = resolve_target(&c.address)
                    .ok()
                    .map(|x| x.0)
                    .or_else(|| {
                        // An empty redeem (a coin followed by the lineage rule before its script was
                        // known) decodes fine and hashes to the hash of nothing: never use that.
                        hex::decode(hex_clean(&c.redeem_hex))
                            .ok()
                            .filter(|b| !b.is_empty())
                            .map(|b| script_hash_of(&b))
                    })
                    .unwrap_or_default();
                return LiveRef {
                    covenant_id: Some(cid),
                    script_hash: hash,
                    address: c.address.clone(),
                    coin: Some((c.tx_id.clone(), c.index)),
                    status: "lineage",
                };
            }
        }
    }
    let mut cands: Vec<String> = Vec::new();
    for a in hints.iter().cloned().chain([
        sa.clone(),
        rec["address"].as_str().unwrap_or("").to_string(),
    ]) {
        let a = a.trim().to_string();
        if !a.is_empty() && !cands.contains(&a) {
            cands.push(a);
        }
    }
    let mut unavailable = false;
    for a in cands.iter().take(6) {
        let utxos = match chain.utxos(a).await {
            Ok(u) => u,
            Err(_) => {
                unavailable = true;
                continue;
            }
        };
        if utxos.is_empty() {
            continue;
        }
        let Some(ids) = chain.covenant_ids(a).await else {
            unavailable = true;
            continue;
        };
        let mut hit = utxos
            .iter()
            .filter(|u| ids.get(&(u.tx_id.clone(), u.index)) == Some(&cid));
        if let Some(u) = hit.next() {
            if hit.next().is_some() || u.amount == 0 {
                return LiveRef {
                    covenant_id: Some(cid),
                    script_hash: sh,
                    address: sa,
                    coin: None,
                    status: "unavailable",
                };
            }
            let hash = resolve_target(a).ok().map(|x| x.0).unwrap_or_default();
            return LiveRef {
                covenant_id: Some(cid),
                script_hash: hash,
                address: a.clone(),
                coin: Some((u.tx_id.clone(), u.index)),
                status: "node",
            };
        }
    }
    LiveRef {
        covenant_id: Some(cid),
        script_hash: sh,
        address: sa,
        coin: None,
        status: if unavailable { "unavailable" } else { "none" },
    }
}

/// Copy a resolved live coin onto the record. True when anything changed.
pub fn apply_live(rec: &mut Value, live: &LiveRef) -> bool {
    if live.status != "lineage" && live.status != "node" {
        return false;
    }
    let coin = live
        .coin
        .as_ref()
        .map(|(t, i)| json!({"tx_id": t, "index": i}))
        .unwrap_or(Value::Null);
    let same = rec["latest_script_hash"].as_str() == Some(live.script_hash.as_str())
        && rec["latest_address"].as_str() == Some(live.address.as_str())
        && rec["latest_coin"] == coin;
    if same {
        return false;
    }
    // A stored newest redeem only stays while it still hashes to the live script.
    if let Some(h) = rec["latest_script_hex"].as_str() {
        if hex::decode(hex_clean(h))
            .ok()
            .map(|b| script_hash_of(&b))
            .as_deref()
            != Some(live.script_hash.as_str())
        {
            rec.as_object_mut().map(|o| o.remove("latest_script_hex"));
        }
    }
    rec["latest_script_hash"] = json!(live.script_hash);
    rec["latest_address"] = json!(live.address);
    rec["latest_coin"] = coin;
    rec["latest_seen_at"] = json!(now());
    true
}

/// Check a visitor supplied redeem against the live script hash. Ok(clean hex) or Err(reason).
pub fn check_script_hex(script_hex: &str, live_hash: &str) -> Result<String, &'static str> {
    let h = hex_clean(script_hex);
    let bytes = match hex::decode(&h) {
        Ok(b) if !b.is_empty() && b.len() <= 10_000 => b,
        _ => return Err("script_hex must be the redeem script as hex"),
    };
    if script_hash_of(&bytes) != live_hash.to_ascii_lowercase() {
        return Err("script_hex does not hash to the live coin's script hash");
    }
    Ok(h)
}

/// Store the newest redeem on the record. True when it changed.
pub fn apply_script_hex(rec: &mut Value, hex_clean_value: &str) -> bool {
    if rec["latest_script_hex"].as_str() == Some(hex_clean_value) {
        return false;
    }
    rec["latest_script_hex"] = json!(hex_clean_value);
    true
}

/// The stored newest redeem, only when it hashes to `latest_hash`.
pub fn live_script_hex(rec: &Value, latest_hash: &str) -> Value {
    match rec["latest_script_hex"].as_str() {
        Some(h)
            if hex::decode(hex_clean(h))
                .ok()
                .map(|b| script_hash_of(&b))
                .as_deref()
                == Some(latest_hash) =>
        {
            json!(h)
        }
        _ => Value::Null,
    }
}

/// Attach a covenant id (and the genesis tx, when given) to a record that lacks one.
fn attach_cid(rec: &mut Value, cid: &str, genesis: Option<&str>, hash: &str, addr: &str) {
    rec["covenant_id"] = json!(cid);
    if let Some(g) = genesis {
        rec["genesis_tx_id"] = json!(g);
    }
    if rec["latest_script_hash"].is_null() {
        rec["latest_script_hash"] = json!(hash);
        rec["latest_address"] = json!(addr);
    }
    rec["updated_at"] = json!(now());
}

/// Put a newest redeem (hex, already checked against the live address by the caller) on the record
/// when it hashes to `live_hash` and is not there yet.
async fn persist_script_hex(key: &str, hex_value: &str, live_hash: &str) {
    if check_script_hex(hex_value, live_hash).is_err() {
        return;
    }
    let _g = store_lock().lock().await;
    let mut map = load_store();
    let Some(mut rec) = map.get(key).cloned() else {
        return;
    };
    if rec["latest_script_hash"].as_str() == Some(live_hash)
        && apply_script_hex(&mut rec, hex_value)
    {
        map.insert(key.to_string(), rec);
        let ev = json!({"at": now(), "event": "script_hex", "script_hash": key, "latest_script_hash": live_hash, "source": "lineage-index"});
        let _ = save_store(&map, &ev);
    }
}

async fn persist_live(key: &str, live: &LiveRef) {
    if live.status != "lineage" && live.status != "node" {
        return;
    }
    let _g = store_lock().lock().await;
    let mut map = load_store();
    let Some(mut rec) = map.get(key).cloned() else {
        return;
    };
    if apply_live(&mut rec, live) {
        map.insert(key.to_string(), rec);
        let ev = json!({"at": now(), "event": "advance", "script_hash": key, "latest_script_hash": live.script_hash, "status": live.status});
        let _ = save_store(&map, &ev);
    }
}

/// Known redeem bytes for a script hash, from Covex's own records: a deploy or claim row, an
/// event instance (current or genesis coin) or an event receipt. Returns (redeem hex, record).
/// The bytes are only used after their hash is checked against the P2SH.
async fn known_redeem_rec(
    db: &crate::db::Db,
    coins: &[Value],
    hash: &str,
) -> Option<(String, Value)> {
    let ok = |r: &str| !r.is_empty() && hex::decode(r).is_ok_and(|b| script_hash_of(&b) == hash);
    for coin in coins.iter().take(8) {
        let Some(tx) = coin["tx_id"].as_str().filter(|s| is_hex64(s)) else {
            continue;
        };
        let Some(index) = coin["index"].as_u64().and_then(|n| u32::try_from(n).ok()) else {
            continue;
        };
        let value = &coin["value_sompi"];
        let Some(amount) = value
            .as_u64()
            .or_else(|| value.as_str()?.parse().ok())
            .filter(|n| *n > 0)
        else {
            continue;
        };
        if let Some(row) = crate::db::get_p2sh_covenant(db, tx).await {
            let r = hex_clean(&row.redeem_script_hex);
            if row.outpoint_index == index
                && row.amount_sompi == amount
                && row.spent_tx_id.is_none()
                && matches!(row.network.as_str(), "mainnet" | "mainnet-1")
                && p2sh_address_of_hash(hash).as_deref() == Some(row.p2sh_address.as_str())
                && ok(&r)
            {
                return Some((
                    r,
                    json!({"origin": "deploy", "redeem_kind": row.redeem_kind,
                    "tx_id": tx, "index": index}),
                ));
            }
        }
        let (Ok(index), Ok(amount)) = (i32::try_from(index), i64::try_from(amount)) else {
            continue;
        };
        // A successor's script, index and amount belong together. Match the
        // genesis tuple separately, even if both share a transaction hash.
        let inst: Option<(String, String, String, Option<String>)> = sqlx::query_as(
            "SELECT kind, covenant_id,
                    CASE WHEN last_tx_id = $1 AND last_index = $2 AND last_value_sompi = $3
                         THEN COALESCE(last_redeem_hex, redeem_hex) ELSE redeem_hex END,
                    ctor_json
             FROM app.event_template_instances
             WHERE (last_tx_id = $1 AND last_index = $2 AND last_value_sompi = $3)
                OR (genesis_tx_id = $1 AND outpoint_index = $2 AND value_sompi = $3)
             ORDER BY seq DESC LIMIT 1",
        )
        .bind(tx)
        .bind(index)
        .bind(amount)
        .fetch_optional(db)
        .await
        .ok()
        .flatten();
        let same_id = |id: &str| coin["covenant_id"].as_str().is_none_or(|found| found == id);
        if let Some((kind, cid, script, ctor)) = inst {
            let r = hex_clean(&script);
            if ok(&r) && same_id(&cid) {
                let args: Option<Value> =
                    ctor.as_deref().and_then(|t| serde_json::from_str(t).ok());
                return Some((
                    r,
                    json!({"origin": "event", "kind": kind, "covenant_id": cid,
                    "ctor": args, "tx_id": tx, "index": index}),
                ));
            }
        }
        let receipt: Option<(String, String, String)> = sqlx::query_as(
            "SELECT kind, covenant_id, redeem_hex FROM app.event_template_receipts
             WHERE tx_id = $1 AND outpoint_index = $2 AND value_sompi = $3",
        )
        .bind(tx)
        .bind(index)
        .bind(amount)
        .fetch_optional(db)
        .await
        .ok()
        .flatten();
        if let Some((kind, cid, script)) = receipt {
            let r = hex_clean(&script);
            if ok(&r) && same_id(&cid) {
                return Some((
                    r,
                    json!({"origin": "event_receipt", "kind": kind,
                    "covenant_id": cid, "tx_id": tx, "index": index}),
                ));
            }
        }
    }
    None
}

async fn known_redeem(db: &crate::db::Db, coins: &[Value], hash: &str) -> Option<String> {
    known_redeem_rec(db, coins, hash).await.map(|x| x.0)
}

#[derive(Deserialize)]
struct LookupQuery {
    q: String,
}

/// GET /claim/lookup?q=<kaspa:p address | script hash>
async fn lookup_handler(
    Extension(db): Extension<crate::db::Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Query(q): Query<LookupQuery>,
) -> Response {
    let (hash, addr) = match resolve_target(&q.q) {
        Ok(x) => x,
        Err(e) => return bad(StatusCode::BAD_REQUEST, "bad_target", e),
    };
    let mut coins = match live_coins(&client, &addr).await {
        Ok(c) => c,
        Err(e) => return bad(StatusCode::SERVICE_UNAVAILABLE, "node_unavailable", e),
    };
    let Some(balance) = exact_balance(&mut coins) else {
        return bad(
            StatusCode::SERVICE_UNAVAILABLE,
            "invalid_coins",
            "The node returned inconsistent coin data. Read the address again.",
        );
    };
    if !coins.is_empty() {
        if let Some(ids) = NodeChain(client.clone()).covenant_ids(&addr).await {
            tag_covenants(&mut coins, &ids);
        }
    }
    let covenant_id = match coins.as_slice() {
        [one] => one["covenant_id"].as_str().map(str::to_owned),
        _ => None,
    };
    let claim = {
        let map = load_store();
        let key = find_key(&map, &hash).or_else(|| {
            covenant_id
                .as_deref()
                .and_then(|c| find_key_by_cid(&map, c))
        });
        key.and_then(|k| map.get(&k).map(|c| public_claim(c, false)))
    };
    let rec = known_redeem_rec(&db, &coins, &hash).await;
    let covex_record = rec.as_ref().map(|x| x.1.clone());
    let redeem = claim
        .as_ref()
        .and_then(|c| {
            [c["latest_script_hex"].as_str(), c["redeem_hex"].as_str()]
                .into_iter()
                .flatten()
                .map(hex_clean)
                .find(|s| !s.is_empty() && hex::decode(s).is_ok_and(|b| script_hash_of(&b) == hash))
        })
        .or_else(|| rec.map(|x| x.0));
    let keys: Vec<Value> = redeem
        .as_deref()
        .and_then(|r| hex::decode(r).ok())
        .map(|b| {
            named_keys(&b)
                .into_iter()
                .map(|(o, k)| json!({"offset": o, "xonly_hex": k}))
                .collect()
        })
        .unwrap_or_default();
    Json(json!({
        "ok": true,
        "script_hash": hash,
        "address": addr,
        "coins": coins,
        "balance_sompi": balance,
        "on_chain": !coins.is_empty(),
        "covenant_id": covenant_id,
        "redeem_hex": redeem,
        "named_keys": keys,
        "claim": claim,
        "covex_record": covex_record,
        "read_from": "this server's own Kaspa node (unspent coins at the P2SH address)",
    }))
    .into_response()
}

/// GET /claim/challenge/:hash  (?purpose=site&digest=<sha256 of the site json>)
#[derive(Deserialize)]
struct ChallengeQuery {
    purpose: Option<String>,
    digest: Option<String>,
    tx_id: Option<String>,
    index: Option<u32>,
}

async fn challenge_handler(Path(hash): Path<String>, Query(q): Query<ChallengeQuery>) -> Response {
    let hash = hex_clean(&hash);
    if !is_hex64(&hash) {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_target",
            "script hash must be 64 hex",
        );
    }
    let nonce = uuid::Uuid::new_v4().to_string();
    let (message, binding) = match q.purpose.as_deref() {
        Some("site") => {
            let d = hex_clean(q.digest.as_deref().unwrap_or(""));
            if !is_hex64(&d) {
                return bad(
                    StatusCode::BAD_REQUEST,
                    "bad_digest",
                    "digest must be the sha256 of the site settings",
                );
            }
            (
                site_message(&hash, &d, &nonce),
                format!("claim-site:{hash}:{d}"),
            )
        }
        Some("output") => {
            let (Some(tx_id), Some(index)) = (q.tx_id, q.index) else {
                return bad(
                    StatusCode::BAD_REQUEST,
                    "bad_output",
                    "Supply the transaction and output index.",
                );
            };
            let output = ClaimOutput { tx_id, index };
            if !output.valid() {
                return bad(
                    StatusCode::BAD_REQUEST,
                    "bad_output",
                    "Invalid output transaction.",
                );
            }
            proof_challenge(&hash, &nonce, Some(&output))
        }
        _ if q.tx_id.is_some() || q.index.is_some() => {
            return bad(
                StatusCode::BAD_REQUEST,
                "bad_output",
                "An output requires an output challenge.",
            )
        }
        _ => proof_challenge(&hash, &nonce, None),
    };
    crate::record_ownership_nonce(&nonce, &binding);
    Json(json!({ "ok": true, "nonce": nonce, "message": message, "ttl_secs": 300 })).into_response()
}

#[derive(Deserialize)]
struct ProveRequest {
    target: String,
    #[serde(default)]
    outpoint: Option<ClaimOutput>,
    #[serde(default)]
    redeem_hex: Option<String>,
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    constructor_args: Option<Value>,
    signer_address: String,
    signature: String,
    nonce: String,
    #[serde(default)]
    site: Option<Value>,
    /// 64 hex covenant id of the coin being claimed. Checked against the node when given.
    #[serde(default)]
    covenant_id: Option<String>,
    /// The transaction that created the covenant (recorded, 64 hex).
    #[serde(default)]
    genesis_tx_id: Option<String>,
}

/// Recompile `source` with `ctor` and compare it to `redeem`. Returns (exact, compiled_hex,
/// compiler info) or a refusal.
async fn source_check(
    source: &str,
    ctor: Option<&Value>,
    redeem: Option<&[u8]>,
) -> Result<(bool, Vec<u8>, Value), String> {
    if source.len() > MAX_SOURCE_BYTES {
        return Err("source too large (max 64 KB)".into());
    }
    let _permit = crate::take_compile_slot()
        .await
        .map_err(|_| "the compiler is busy, try again in a moment".to_string())?;
    let src = source.to_string();
    let ctor = ctor.cloned();
    let out =
        tokio::task::spawn_blocking(move || crate::compiler::compile_source(&src, ctor.as_ref()))
            .await
            .map_err(|_| "compiler unavailable".to_string())?
            .map_err(|e| {
                let s = e.to_string();
                s.strip_prefix("COMPILE_FAILED_DIAG:")
                    .unwrap_or(&s)
                    .to_string()
            })?;
    if out.language != "silverscript" {
        return Err("only SilverScript source can verify a covenant".into());
    }
    let bc = out.bytecode.clone();
    let contract = out
        .abi_json
        .get("contracts")
        .and_then(|c| c.as_object())
        .and_then(|m| m.values().next())
        .cloned()
        .unwrap_or(Value::Null);
    let span = contract
        .pointer("/compiled/state_span")
        .cloned()
        .unwrap_or(Value::Null);
    let info = json!({
        "contract": out.contract_name,
        "compiler_version": out.abi_json.get("compiler_version").cloned().unwrap_or(Value::Null),
        "state_span": span,
    });
    let Some(r) = redeem else {
        return Ok((true, bc, info));
    };
    if r == bc.as_slice() {
        return Ok((true, bc, info));
    }
    // Same code, other state: prefix and suffix around the state span equal, same length.
    let off = span
        .get("offset")
        .and_then(|x| x.as_u64())
        .map(|x| x as usize);
    let len = span.get("len").and_then(|x| x.as_u64()).map(|x| x as usize);
    if let (Some(o), Some(n)) = (off, len) {
        if n > 0
            && r.len() == bc.len()
            && o + n <= bc.len()
            && r[..o] == bc[..o]
            && r[o + n..] == bc[o + n..]
        {
            return Ok((false, bc, info));
        }
    }
    Err("this source and these constructor values do not compile to the script on chain".into())
}

/// POST /claim/prove
async fn prove_handler(
    Extension(db): Extension<crate::db::Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Json(req): Json<ProveRequest>,
) -> Response {
    let (hash, addr) = match resolve_target(&req.target) {
        Ok(x) => x,
        Err(e) => return bad(StatusCode::BAD_REQUEST, "bad_target", e),
    };
    let signer = req.signer_address.trim().to_string();
    let sig = req.signature.trim().to_string();
    let nonce = req.nonce.trim().to_string();
    if req.outpoint.as_ref().is_some_and(|point| !point.valid()) {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_output",
            "Invalid claim output.",
        );
    }
    if signer.is_empty() || sig.is_empty() || nonce.is_empty() {
        return bad(
            StatusCode::BAD_REQUEST,
            "unsigned",
            "a claim must be signed by your wallet",
        );
    }
    let signer_addr = match Address::try_from(signer.as_str()) {
        Ok(a) if a.version == Version::PubKey && a.prefix == Prefix::Mainnet => a,
        _ => {
            return bad(
                StatusCode::BAD_REQUEST,
                "bad_signer",
                "the signer must be a mainnet Kaspa wallet address (kaspa:q...)",
            )
        }
    };
    let signer_xonly = hex::encode(signer_addr.payload.as_slice());

    // 1. The redeem bytes: supplied, or compiled from the source.
    let supplied: Option<Vec<u8>> = match req
        .redeem_hex
        .as_deref()
        .map(hex_clean)
        .filter(|s| !s.is_empty())
    {
        Some(h) => match hex::decode(&h) {
            Ok(b) if !b.is_empty() && b.len() <= MAX_REDEEM_BYTES => Some(b),
            _ => {
                return bad(
                    StatusCode::BAD_REQUEST,
                    "bad_redeem",
                    "redeem script must be hex, at most 20000 bytes",
                )
            }
        },
        None => None,
    };
    let source = req
        .source
        .as_deref()
        .map(|s| s.to_string())
        .filter(|s| !s.trim().is_empty());
    let mut source_info = Value::Null;
    let mut source_exact = false;
    let redeem: Vec<u8> = if let Some(src) = source.as_deref() {
        match source_check(src, req.constructor_args.as_ref(), supplied.as_deref()).await {
            Ok((exact, compiled, info)) => {
                source_exact = exact;
                source_info = info;
                supplied.clone().unwrap_or(compiled)
            }
            Err(e) => return bad(StatusCode::UNPROCESSABLE_ENTITY, "source_mismatch", e),
        }
    } else if let Some(r) = supplied.clone() {
        r
    } else {
        // Fall back to Covex's own record for this coin.
        let coins = live_coins(&client, &addr).await.unwrap_or_default();
        match known_redeem(&db, &coins, &hash).await.and_then(|h| hex::decode(h).ok()) {
            Some(r) => r,
            None => return bad(StatusCode::BAD_REQUEST, "need_script", "Covex has no copy of this covenant's script. Paste its redeem script or its SilverScript source."),
        }
    };

    // 2. The bytes must be the coin's script.
    if script_hash_of(&redeem) != hash {
        if source.is_some() && supplied.is_none() {
            return bad(StatusCode::UNPROCESSABLE_ENTITY, "source_mismatch", "this source and these constructor values compile, but not to the script at this address");
        }
        return bad(
            StatusCode::UNPROCESSABLE_ENTITY,
            "hash_mismatch",
            "this script does not hash to the covenant's P2SH address",
        );
    }

    // 3. The coin must be on chain now.
    let mut coins = match live_coins(&client, &addr).await {
        Ok(c) => c,
        Err(e) => return bad(StatusCode::SERVICE_UNAVAILABLE, "node_unavailable", e),
    };
    if coins.is_empty() {
        return bad(StatusCode::CONFLICT, "not_on_chain", "the node shows no unspent coin at this address. A covenant can be claimed only while it holds a coin.");
    }

    // 3b. The covenant id: the one the caller names must be the node's own id for a coin here;
    // require a unique match even when a legacy client supplied no output.
    let genesis_tx: Option<String> = match req
        .genesis_tx_id
        .as_deref()
        .map(hex_clean)
        .filter(|s| !s.is_empty())
    {
        Some(g) if is_hex64(&g) => Some(g),
        Some(_) => {
            return bad(
                StatusCode::BAD_REQUEST,
                "bad_genesis_tx",
                "genesis_tx_id must be 64 hex",
            )
        }
        None => None,
    };
    let want_cid: Option<String> = match req
        .covenant_id
        .as_deref()
        .map(hex_clean)
        .filter(|s| !s.is_empty())
    {
        Some(c) if is_hex64(&c) => Some(c),
        Some(_) => {
            return bad(
                StatusCode::BAD_REQUEST,
                "bad_covenant_id",
                "covenant_id must be 64 hex",
            )
        }
        None => None,
    };
    if exact_balance(&mut coins).is_none() {
        return bad(
            StatusCode::SERVICE_UNAVAILABLE,
            "invalid_coins",
            "The coin list changed. Read the address again.",
        );
    }
    if let Some(ids) = NodeChain(client.clone()).covenant_ids(&addr).await {
        tag_covenants(&mut coins, &ids);
    } else if want_cid.is_some() {
        return bad(
            StatusCode::SERVICE_UNAVAILABLE,
            "covenant_unverified",
            "The node could not verify the covenant id. Try again.",
        );
    }
    let selected = match select_claim_coin(&coins, req.outpoint.as_ref(), want_cid.as_deref()) {
        Ok(one) => one,
        Err("ambiguous_output") => {
            return bad(
                StatusCode::CONFLICT,
                "ambiguous_output",
                "Choose one specific unspent output at this address.",
            )
        }
        Err(_) if want_cid.is_some() => {
            return bad(
                StatusCode::UNPROCESSABLE_ENTITY,
                "covenant_id_mismatch",
                "The selected output does not match this covenant id.",
            )
        }
        Err(_) => {
            return bad(
                StatusCode::CONFLICT,
                "output_mismatch",
                "The selected output is no longer available. Read the address again.",
            )
        }
    };
    let cid = selected["covenant_id"].as_str().map(str::to_owned);

    // 4. Which proof applies. A key named by the script is the strongest proof. Source alone is
    // accepted too, but when the script pushes any value a wallet could hold a key for, a source
    // claim stays provisional: a wallet that signs with one of those keys may take it over.
    let keys = named_keys(&redeem);
    let (mode, key_offset) = match keys.iter().find(|(_, k)| *k == signer_xonly) {
        Some((o, _)) => ("key", Some(*o)),
        None if source.is_some() => ("source", None),
        None if !keys.is_empty() => return bad(StatusCode::FORBIDDEN, "key_not_in_script", "the connected wallet's key is not one of the keys this covenant's script names. Connect the wallet that holds one of them, or prove the covenant with its SilverScript source."),
        None => return bad(StatusCode::FORBIDDEN, "keyless_needs_source", "this script names no key, so it can only be claimed with its SilverScript source and constructor values"),
    };
    let provisional = mode == "source" && !keys.is_empty();

    // 5. The signature over this server's challenge, single use.
    let (message, binding) = proof_challenge(&hash, &nonce, req.outpoint.as_ref());
    match crate::kaspa_msg::verify_message(&signer, &message, &sig) {
        Ok(true) => {}
        _ => {
            return bad(
                StatusCode::FORBIDDEN,
                "bad_signature",
                "the signature does not match this wallet and this challenge",
            )
        }
    }
    if !crate::consume_ownership_nonce(&nonce, &binding) {
        return bad(
            StatusCode::FORBIDDEN,
            "stale_challenge",
            "this challenge expired or was already used. Start the proof again.",
        );
    }

    let site = match req.site.as_ref().map(clean_site).transpose() {
        Ok(s) => s.unwrap_or_else(|| clean_site(&json!({})).unwrap()),
        Err(e) => return bad(StatusCode::BAD_REQUEST, "bad_site", e),
    };

    // 6. Record, first valid claim wins.
    let _g = store_lock().lock().await;
    let mut map = load_store();
    let mut took_over: Option<String> = None;
    // A stateful covenant that moved: its covenant id finds the claim made at an older hash.
    let prev_key: Option<String> = if map.contains_key(&hash) {
        Some(hash.clone())
    } else {
        cid.as_deref().and_then(|c| find_key_by_cid(&map, c))
    };
    let store_key = prev_key.clone().unwrap_or_else(|| hash.clone());
    if let Some(prev) = prev_key.as_ref().and_then(|k| map.get(k)) {
        if prev["covenant_id"]
            .as_str()
            .is_some_and(|id| Some(id) != cid.as_deref())
        {
            return bad(
                StatusCode::CONFLICT,
                "covenant_id_mismatch",
                "The existing claim names another covenant. Recheck its current output.",
            );
        }
        let by = prev["claimer_address"].as_str().unwrap_or("").to_string();
        let prev_source = prev["proof"].as_str() == Some("source");
        let prev_provisional = prev["provisional"].as_bool().unwrap_or(false);
        // A key proof replaces a provisional source claim. Nothing else replaces a claim.
        let mine = by == signer;
        // The claimer may attach a verified source later (a key claim made from bytes only).
        if mine && source.is_some() && prev["source"].is_null() {
            let mut rec = prev.clone();
            rec["source"] = json!(source);
            rec["source_sha256"] = json!(source.as_deref().map(|s| sha256_hex(s.as_bytes())));
            rec["source_matches"] = json!(if source_exact { "exact" } else { "code" });
            rec["source_compile"] = source_info.clone();
            rec["constructor_args"] = json!(req.constructor_args);
            rec["updated_at"] = json!(now());
            if rec["covenant_id"].is_null() {
                if let Some(c) = cid.as_deref() {
                    attach_cid(&mut rec, c, genesis_tx.as_deref(), &hash, &addr);
                }
            }
            map.insert(store_key.clone(), rec.clone());
            let ev = json!({"at": now(), "event": "source_added", "script_hash": store_key, "by": signer});
            if let Err(e) = save_store(&map, &ev) {
                return bad(StatusCode::INTERNAL_SERVER_ERROR, "store_error", e);
            }
            return Json(
                json!({ "ok": true, "code": "source_added", "claim": public_claim(&rec, true) }),
            )
            .into_response();
        }
        // The claimer may attach the covenant id later (a claim made before ids were recorded).
        if mine && prev["covenant_id"].is_null() && cid.is_some() {
            let mut rec = prev.clone();
            attach_cid(
                &mut rec,
                cid.as_deref().unwrap_or(""),
                genesis_tx.as_deref(),
                &hash,
                &addr,
            );
            map.insert(store_key.clone(), rec.clone());
            let ev = json!({"at": now(), "event": "covenant_id_added", "script_hash": store_key, "by": signer});
            if let Err(e) = save_store(&map, &ev) {
                return bad(StatusCode::INTERNAL_SERVER_ERROR, "store_error", e);
            }
            return Json(json!({ "ok": true, "code": "covenant_id_added", "claim": public_claim(&rec, true) })).into_response();
        }
        if !(mode == "key" && prev_source && prev_provisional) {
            return Json(json!({
                "ok": false,
                "code": if mine { "already_yours" } else { "already_claimed" },
                "error": if mine { "you already claimed this covenant" } else { "this covenant was already claimed by another wallet" },
                "claim": public_claim(prev, false),
            }))
            .into_response();
        }
        took_over = Some(by);
    }
    if map.len() >= MAX_CLAIMS {
        return bad(
            StatusCode::SERVICE_UNAVAILABLE,
            "store_full",
            "the claim store is full",
        );
    }
    let src_sha = source.as_deref().map(|s| sha256_hex(s.as_bytes()));
    let rec = json!({
        "script_hash": hash,
        "address": addr,
        "redeem_hex": hex::encode(&redeem),
        "proof": mode,
        "provisional": provisional,
        "replaced_claimer": took_over,
        "key_xonly_hex": if mode == "key" { Value::String(signer_xonly.clone()) } else { Value::Null },
        "key_offset": key_offset,
        "named_keys": keys.iter().map(|(o, k)| json!({"offset": o, "xonly_hex": k})).collect::<Vec<_>>(),
        "claimer_address": signer,
        "source": source,
        "source_sha256": src_sha,
        "source_matches": if source.is_some() { Value::String(if source_exact { "exact".into() } else { "code".into() }) } else { Value::Null },
        "source_compile": source_info,
        "constructor_args": req.constructor_args,
        "coin_at_claim": selected,
        "claimed_at": now(),
        "updated_at": now(),
        "site": site,
        "proof_message": message,
        "proof_signature": sig,
        "covenant_id": cid,
        "genesis_tx_id": genesis_tx,
        "latest_script_hash": hash,
        "latest_address": addr,
        "latest_coin": {"tx_id": selected["tx_id"], "index": selected["index"]},
    });
    map.insert(store_key.clone(), rec.clone());
    let ev = json!({"at": now(), "event": if took_over.is_some() { "claim_takeover" } else { "claim" }, "script_hash": hash, "by": signer, "proof": mode, "provisional": provisional});
    if let Err(e) = save_store(&map, &ev) {
        return bad(StatusCode::INTERNAL_SERVER_ERROR, "store_error", e);
    }
    tracing::info!("covenant claimed {} by {} proof={}", hash, signer, mode);
    Json(json!({ "ok": true, "claim": public_claim(&rec, true) })).into_response()
}

#[derive(Deserialize)]
struct SiteRequest {
    site: Value,
    signer_address: String,
    signature: String,
    nonce: String,
}

/// POST /claim/site/:hash  the claimer changes the site settings (signed, single use).
async fn site_handler(Path(typed): Path<String>, Json(req): Json<SiteRequest>) -> Response {
    // `typed` is a script hash or a covenant id. The signed message names exactly what was typed;
    // the record is stored under its original script hash.
    let typed = hex_clean(&typed);
    if !is_hex64(&typed) {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_target",
            "give the 64 hex script hash or covenant id",
        );
    }
    let site = match clean_site(&req.site) {
        Ok(s) => s,
        Err(e) => return bad(StatusCode::BAD_REQUEST, "bad_site", e),
    };
    let digest = sha256_hex(&serde_json::to_vec(&site).unwrap_or_default());
    let signer = req.signer_address.trim();
    let _g = store_lock().lock().await;
    let mut map = load_store();
    let Some(hash) = find_key(&map, &typed) else {
        return bad(
            StatusCode::NOT_FOUND,
            "not_claimed",
            "this covenant is not claimed yet",
        );
    };
    let Some(prev) = map.get(&hash).cloned() else {
        return bad(
            StatusCode::NOT_FOUND,
            "not_claimed",
            "this covenant is not claimed yet",
        );
    };
    if prev["claimer_address"].as_str().unwrap_or("") != signer {
        return bad(
            StatusCode::FORBIDDEN,
            "not_claimer",
            "only the wallet that claimed this covenant can change its site",
        );
    }
    match crate::kaspa_msg::verify_message(
        signer,
        &site_message(&typed, &digest, req.nonce.trim()),
        req.signature.trim(),
    ) {
        Ok(true) => {}
        _ => {
            return bad(
                StatusCode::FORBIDDEN,
                "bad_signature",
                "the signature does not match this wallet and these settings",
            )
        }
    }
    if !crate::consume_ownership_nonce(req.nonce.trim(), &format!("claim-site:{typed}:{digest}")) {
        return bad(
            StatusCode::FORBIDDEN,
            "stale_challenge",
            "this challenge expired or was already used. Save again.",
        );
    }
    let mut rec = prev;
    rec["site"] = site;
    rec["updated_at"] = json!(now());
    map.insert(hash.clone(), rec.clone());
    let ev =
        json!({"at": now(), "event": "site", "script_hash": hash, "by": signer, "digest": digest});
    if let Err(e) = save_store(&map, &ev) {
        return bad(StatusCode::INTERNAL_SERVER_ERROR, "store_error", e);
    }
    Json(json!({ "ok": true, "claim": public_claim(&rec, true) })).into_response()
}

/// GET /claim/site/:hash/digest?... helper: the digest the client must sign for given settings.
async fn site_digest_handler(Json(site): Json<Value>) -> Response {
    match clean_site(&site) {
        Ok(s) => {
            let d = sha256_hex(&serde_json::to_vec(&s).unwrap_or_default());
            Json(json!({ "ok": true, "site": s, "digest": d })).into_response()
        }
        Err(e) => bad(StatusCode::BAD_REQUEST, "bad_site", e),
    }
}

/// GET /claims  every claim, newest first, without sources. ?listed=1 keeps only listed ones.
#[derive(Deserialize)]
struct ListQuery {
    listed: Option<String>,
    claimer: Option<String>,
}

async fn list_handler(Query(q): Query<ListQuery>) -> Response {
    // claim gaps: this list is public, so it only ever holds claims the claimer
    // chose to show. An unlisted claim is reachable only by its own address or script hash.
    let _ = q.listed.as_deref();
    let mut v: Vec<Value> = load_store()
        .values()
        .filter(|c| {
            c.pointer("/site/listed")
                .and_then(|x| x.as_bool())
                .unwrap_or(false)
        })
        .filter(|c| {
            q.claimer
                .as_deref()
                .map(|a| c["claimer_address"].as_str() == Some(a.trim()))
                .unwrap_or(true)
        })
        .map(|c| {
            let mut p = public_claim(c, false);
            if let Some(o) = p.as_object_mut() {
                o.remove("redeem_hex");
                o.remove("proof_message");
            }
            p
        })
        .collect();
    v.sort_by_key(|c| std::cmp::Reverse(c["claimed_at"].as_i64().unwrap_or(0)));
    Json(json!({ "ok": true, "claims": v })).into_response()
}

// Keep the claim available for recovery during a node outage. A complete
// read of an empty address is the only empty read worth zero.
fn claim_read_balance(coins: &mut [Value], node_error: &Value, status: &str) -> Option<Value> {
    let balance = exact_balance(coins)?;
    if node_error.is_null() && status != "unavailable" {
        Some(balance)
    } else {
        Some(Value::Null)
    }
}

/// Shared body of GET /claims/:key and GET /claims/by-cid/:cid. Resolves the newest live coin
/// (when the claim has a covenant id) so a moved covenant never leaves the site on a spent hash.
async fn claim_response(
    db: &crate::db::Db,
    client: &Arc<KaspaRpcClient>,
    key: String,
    c: Value,
    hints: &[String],
) -> Response {
    let live = if c["covenant_id"].as_str().is_some() {
        let cid = c["covenant_id"].as_str().unwrap_or("").to_ascii_lowercase();
        let current = crate::genesis_record::read_current(db, &cid)
            .await
            .ok()
            .flatten();
        // The newest redeem the lineage index holds, only when it hashes to the coin's own address.
        let index_redeem = current
            .as_ref()
            .filter(|x| crate::genesis_record::redeem_matches(&x.redeem_hex, &x.address))
            .map(|x| (x.address.clone(), hex_clean(&x.redeem_hex)));
        let l = resolve_live(&NodeChain(client.clone()), &c, current, hints).await;
        persist_live(&key, &l).await;
        if let Some((addr, rx)) = index_redeem {
            if l.status == "lineage" && l.address == addr {
                persist_script_hex(&key, &rx, &l.script_hash).await;
            }
        }
        Some(l)
    } else {
        None
    };
    let c = if live
        .as_ref()
        .map(|l| l.status == "lineage" || l.status == "node")
        .unwrap_or(false)
    {
        let mut c2 = load_store().get(&key).cloned().unwrap_or_else(|| c.clone());
        if let Some(l) = &live {
            apply_live(&mut c2, l);
        }
        c2
    } else {
        c
    };
    let (latest_hash, latest_addr) = match &live {
        Some(l) if l.status == "lineage" || l.status == "node" => {
            (l.script_hash.clone(), l.address.clone())
        }
        _ => stored_latest(&c),
    };
    let (mut coins, node_error) = match live_coins(client, &latest_addr).await {
        Ok(v) => (v, Value::Null),
        Err(e) => (vec![], Value::String(e)),
    };
    let status = live.as_ref().map(|l| l.status).unwrap_or("address");
    let Some(balance) = claim_read_balance(&mut coins, &node_error, status) else {
        return bad(
            StatusCode::SERVICE_UNAVAILABLE,
            "invalid_coins",
            "The node returned inconsistent coin data. Read the address again.",
        );
    };
    Json(json!({
        "ok": true,
        "claim": public_claim(&c, true),
        "key": key,
        "covenant_id": c["covenant_id"],
        "latest_script_hash": latest_hash,
        "latest_script_hex": live_script_hex(&c, &latest_hash),
        "latest_address": latest_addr,
        "live_status": status,
        "coins": coins,
        "balance_sompi": balance,
        "node_error": node_error,
    }))
    .into_response()
}

/// GET /claims/:key  one claim with its source and live coins. `key` is the script hash the claim
/// was made at or its covenant id.
async fn one_handler(
    Extension(db): Extension<crate::db::Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(typed): Path<String>,
) -> Response {
    let typed = hex_clean(&typed);
    if !is_hex64(&typed) {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_target",
            "give the 64 hex script hash or covenant id",
        );
    }
    let map = load_store();
    let Some(key) = find_key(&map, &typed) else {
        return bad(
            StatusCode::NOT_FOUND,
            "not_claimed",
            "nobody has claimed this covenant on Covex",
        );
    };
    let c = map.get(&key).cloned().unwrap_or(Value::Null);
    drop(map);
    claim_response(&db, &client, key, c, &[]).await
}

/// GET /claims/by-cid/:cid  the claim for a covenant id, 404 when unknown.
async fn by_cid_handler(
    Extension(db): Extension<crate::db::Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(cid): Path<String>,
) -> Response {
    let cid = hex_clean(&cid);
    if !is_hex64(&cid) {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_target",
            "the covenant id must be 64 hex",
        );
    }
    let map = load_store();
    let Some(key) = find_key_by_cid(&map, &cid) else {
        return bad(
            StatusCode::NOT_FOUND,
            "not_claimed",
            "nobody has claimed a covenant with this id on Covex",
        );
    };
    let c = map.get(&key).cloned().unwrap_or(Value::Null);
    drop(map);
    claim_response(&db, &client, key, c, &[]).await
}

#[derive(Deserialize)]
struct AdvanceRequest {
    /// Where the covenant moved to: a kaspa:p address or its 64 hex script hash.
    #[serde(default)]
    address: Option<String>,
    #[serde(default)]
    script_hash: Option<String>,
    /// The redeem script of the new coin, as hex. Checked against the live coin's script hash.
    #[serde(default)]
    script_hex: Option<String>,
}

/// POST /claims/by-cid/:cid/advance  tell the server where a moved covenant is now. Nothing is
/// trusted: the node must show an unspent coin with this exact covenant id at that address, and
/// only then is the claim's latest coin updated. No signature needed, nothing can be taken over.
async fn advance_handler(
    Extension(db): Extension<crate::db::Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(cid): Path<String>,
    Json(req): Json<AdvanceRequest>,
) -> Response {
    let cid = hex_clean(&cid);
    if !is_hex64(&cid) {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_target",
            "the covenant id must be 64 hex",
        );
    }
    let typed = req
        .address
        .as_deref()
        .or(req.script_hash.as_deref())
        .unwrap_or("");
    let addr = match resolve_target(typed) {
        Ok((_, a)) => a,
        Err(e) => return bad(StatusCode::BAD_REQUEST, "bad_target", e),
    };
    let map = load_store();
    let Some(key) = find_key_by_cid(&map, &cid) else {
        return bad(
            StatusCode::NOT_FOUND,
            "not_claimed",
            "nobody has claimed a covenant with this id on Covex",
        );
    };
    let c = map.get(&key).cloned().unwrap_or(Value::Null);
    drop(map);
    let chain = NodeChain(client.clone());
    let l = resolve_live(&chain, &c, None, std::slice::from_ref(&addr)).await;
    if (l.status != "node" && l.status != "lineage") || l.address != addr {
        return bad(
            StatusCode::CONFLICT,
            "not_live_here",
            "the node shows no unspent coin with this covenant id at that address",
        );
    }
    let mut c = c;
    let mut store_hex = None;
    if let Some(sx) = req.script_hex.as_deref().filter(|x| !x.trim().is_empty()) {
        match check_script_hex(sx, &l.script_hash) {
            Ok(h) => store_hex = Some(h),
            Err(m) => return bad(StatusCode::UNPROCESSABLE_ENTITY, "bad_script_hex", m),
        }
    }
    persist_live(&key, &l).await;
    if let (Some(h), Some((ctx, cidx))) = (store_hex.as_deref(), l.coin.as_ref()) {
        // The lineage index keeps the same newest redeem, so the next visitor (and the keeper's
        // coin record) has it too. Checked against the coin's address inside.
        let _ = crate::genesis_record::set_redeem(&db, &cid, ctx, *cidx, &l.address, h).await;
    }
    if let Some(h) = store_hex {
        let _g = store_lock().lock().await;
        let mut map = load_store();
        if let Some(mut rec) = map.get(&key).cloned() {
            if apply_script_hex(&mut rec, &h) {
                map.insert(key.clone(), rec.clone());
                let ev = json!({"at": now(), "event": "script_hex", "script_hash": key, "latest_script_hash": l.script_hash});
                let _ = save_store(&map, &ev);
            }
            c = rec;
        }
    }
    claim_response(&db, &client, key, c, &[addr]).await
}

pub fn routes() -> Router {
    Router::new()
        .route("/claim/lookup", get(lookup_handler))
        .route("/claim/challenge/:hash", get(challenge_handler))
        .route("/claim/prove", post(prove_handler))
        .route("/claim/site/:hash", post(site_handler).put(site_handler))
        .route("/claim/site-digest", post(site_digest_handler))
        .route("/claims", get(list_handler))
        .route("/claims/by-cid/:cid", get(by_cid_handler))
        .route("/claims/by-cid/:cid/advance", post(advance_handler))
        .route("/claims/:hash", get(one_handler))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claim_read_balance_distinguishes_empty_from_unavailable() {
        assert_eq!(
            claim_read_balance(&mut [], &Value::Null, "address"),
            Some(json!(0))
        );
        assert_eq!(
            claim_read_balance(&mut [], &json!("node offline"), "address"),
            Some(Value::Null)
        );
        assert_eq!(
            claim_read_balance(&mut [], &Value::Null, "unavailable"),
            Some(Value::Null)
        );
        let output = json!({"tx_id":"83".repeat(32),"index":3,"value_sompi":9007199254740993_u64});
        let mut coins = [output.clone()];
        assert_eq!(
            claim_read_balance(&mut coins, &Value::Null, "lineage"),
            Some(json!("9007199254740993"))
        );
        assert_eq!(coins[0]["value_sompi"], "9007199254740993");
        assert!(
            claim_read_balance(&mut [output.clone(), output], &Value::Null, "lineage").is_none()
        );
    }

    #[test]
    fn pushes_and_keys() {
        // OP_DATA_32 <G x> OP_CHECKSIG, plus a 32 byte non point push and a pushdata1.
        let g = hex::decode("79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798")
            .unwrap();
        let mut s = vec![0x20];
        s.extend(&g);
        s.push(0xac);
        s.push(0x20);
        s.extend([0u8; 32]);
        s.extend([0x4c, 0x02, 0xaa, 0xbb]);
        let p = script_pushes(&s);
        assert_eq!(p.len(), 3);
        let k = named_keys(&s);
        assert_eq!(k.len(), 1);
        assert_eq!(k[0].1, hex::encode(&g));
        assert_eq!(k[0].0, 0);
    }

    #[test]
    fn truncated_script_does_not_panic() {
        assert!(script_pushes(&[0x20, 1, 2]).is_empty());
        assert!(script_pushes(&[0x4d, 0xff]).is_empty());
    }

    #[test]
    fn targets() {
        let h = "aa".repeat(32);
        let (hh, a) = resolve_target(&h).unwrap();
        assert_eq!(hh, h);
        assert!(a.starts_with("kaspa:p"));
        let (h2, _) = resolve_target(&a).unwrap();
        assert_eq!(h2, h);
        assert!(resolve_target("hello").is_err());
    }

    #[test]
    fn site_rules() {
        assert!(clean_site(&json!({"name": "A \u{2014} B"})).is_err());
        let s = clean_site(&json!({"name": "  Vault  ", "accent": "#49EACB", "listed": true, "x": 1, "entry_labels": {"withdraw": "Take out", "bad key!": "x"}})).unwrap();
        assert_eq!(s["name"], "Vault");
        assert_eq!(s["listed"], true);
        assert!(s.get("x").is_none());
        assert_eq!(s["entry_labels"]["withdraw"], "Take out");
        assert_eq!(s["entry_labels"]["badkey"], "x");
        assert_eq!(clean_site(&json!({"accent": "red"})).unwrap()["accent"], "");
    }

    #[test]
    fn messages() {
        assert_eq!(claim_message("ab", "n"), "covex-claim:ab:n");
        assert_eq!(site_message("ab", "d", "n"), "covex-claim-site:ab:d:n");
    }

    // ── claimcid ───────────────────────────────────────────────────────────

    use crate::chess_tables::{BoxFut, Utxo};
    use std::collections::HashMap;

    struct FakeChain {
        utxos: HashMap<String, Vec<Utxo>>,
        ids: HashMap<String, HashMap<(String, u32), String>>,
        down: bool,
    }
    impl ChessChain for FakeChain {
        fn utxos<'a>(&'a self, address: &'a str) -> BoxFut<'a, Result<Vec<Utxo>, String>> {
            Box::pin(async move {
                if self.down {
                    return Err("down".into());
                }
                Ok(self.utxos.get(address).cloned().unwrap_or_default())
            })
        }
        fn covenant_ids<'a>(
            &'a self,
            address: &'a str,
        ) -> BoxFut<'a, Option<HashMap<(String, u32), String>>> {
            Box::pin(async move {
                if self.down {
                    None
                } else {
                    self.ids.get(address).cloned()
                }
            })
        }
    }

    const CID: &str = "cd00000000000000000000000000000000000000000000000000000000000001";
    const OLD: &str = "aa00000000000000000000000000000000000000000000000000000000000001";
    const NEW: &str = "bb00000000000000000000000000000000000000000000000000000000000002";

    fn store() -> BTreeMap<String, Value> {
        let mut m = BTreeMap::new();
        // an old record: no covenant_id, subtitle or theme
        m.insert("d9".repeat(32), json!({"script_hash": "d9".repeat(32), "address": "kaspa:old", "site": {"name": "Old", "accent": ""}}));
        m.insert(
            OLD.to_string(),
            json!({"script_hash": OLD, "address": "kaspa:a1", "covenant_id": CID, "site": {}}),
        );
        m
    }

    #[test]
    fn find_key_accepts_script_hash_or_covenant_id() {
        let m = store();
        let legacy = "d9".repeat(32);
        assert_eq!(find_key(&m, &legacy).as_deref(), Some(legacy.as_str()));
        assert_eq!(
            find_key(&m, &format!("0x{}", legacy.to_uppercase())).as_deref(),
            Some(legacy.as_str())
        );
        assert_eq!(find_key(&m, OLD).as_deref(), Some(OLD));
        assert_eq!(find_key(&m, CID).as_deref(), Some(OLD));
        assert_eq!(find_key(&m, "zz"), None);
        assert_eq!(find_key(&m, &"ee".repeat(32)), None);
        // by-cid only matches covenant ids, never a script hash
        assert_eq!(find_key_by_cid(&m, CID).as_deref(), Some(OLD));
        assert_eq!(find_key_by_cid(&m, OLD), None);
        assert_eq!(find_key_by_cid(&m, &"d9".repeat(32)), None);
        // a moved covenant: its newest hash finds the same record
        let mut m2 = m.clone();
        m2.get_mut(OLD).unwrap()["latest_script_hash"] = json!(NEW);
        assert_eq!(find_key(&m2, NEW).as_deref(), Some(OLD));
    }

    #[test]
    fn old_records_read_with_empty_subtitle_and_theme() {
        let m = store();
        let p = public_claim(&m["d9".repeat(32).as_str()], true);
        assert_eq!(p["site"]["subtitle"], "");
        assert_eq!(p["site"]["theme"], "");
        assert_eq!(p["site"]["name"], "Old");
        assert!(p.get("covenant_id").is_none());
        let (h, a) = stored_latest(&m["d9".repeat(32).as_str()]);
        assert_eq!(
            (h.as_str(), a.as_str()),
            (
                "d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9",
                "kaspa:old"
            )
        );
    }

    #[test]
    fn design_is_kept_clean_and_optional() {
        let plain = clean_site(&json!({"name": "V"})).unwrap();
        assert!(plain.get("design").is_none());
        assert!(clean_site(&json!({"name": "V", "design": {}}))
            .unwrap()
            .get("design")
            .is_none());
        let s = clean_site(&json!({"name": "V", "design": {
            "style": {"preset": "paper", "accent": "#B4532A"},
            "links": [{"label": "Docs", "url": "https://example.org"}, {"label": "x", "url": "javascript:alert(1)"}],
            "sections": [{"type": "info", "body": "<b>hi</b>"}, {"type": "steps", "items": [{"title": "One", "body": "Two"}]}],
            "bad key!": "ok"
        }})).unwrap();
        assert_eq!(s["design"]["style"]["preset"], "paper");
        assert_eq!(s["design"]["links"][0]["url"], "https://example.org");
        assert!(s["design"]["links"][1].get("url").is_none());
        assert!(s["design"]["sections"][0].get("body").is_none());
        assert_eq!(s["design"]["badkey"], "ok");
        assert!(clean_site(&json!({"design": {"footer": "a \u{2014} b"}})).is_err());
    }

    #[test]
    fn subtitle_and_theme_rules() {
        let s =
            clean_site(&json!({"name": "V", "subtitle": "  A calm vault  ", "theme": "Midnight"}))
                .unwrap();
        assert_eq!(s["subtitle"], "A calm vault");
        assert_eq!(s["theme"], "midnight");
        for t in THEMES {
            assert_eq!(clean_site(&json!({"theme": t})).unwrap()["theme"], t);
        }
        assert_eq!(clean_site(&json!({"theme": "neon"})).unwrap()["theme"], "");
        assert_eq!(clean_site(&json!({"theme": 5})).unwrap()["theme"], "");
        assert_eq!(clean_site(&json!({})).unwrap()["theme"], "");
        assert_eq!(clean_site(&json!({})).unwrap()["subtitle"], "");
        assert!(clean_site(&json!({"subtitle": "one \u{2014} two"})).is_err());
        assert!(clean_site(&json!({"subtitle": "one \u{2013} two"})).is_err());
        let long = "x".repeat(400);
        assert_eq!(
            clean_site(&json!({"subtitle": long})).unwrap()["subtitle"]
                .as_str()
                .unwrap()
                .chars()
                .count(),
            180
        );
        // existing fields unchanged
        let s = clean_site(&json!({"name": "N", "description": "D", "accent": "#49EACB", "listed": true, "entry_labels": {"a": "b"}, "readout_labels": {"c": "d"}, "hidden_entries": ["e"]})).unwrap();
        assert_eq!(
            (
                s["name"].as_str(),
                s["description"].as_str(),
                s["accent"].as_str(),
                s["listed"].as_bool()
            ),
            (Some("N"), Some("D"), Some("#49EACB"), Some(true))
        );
        assert_eq!(s["entry_labels"]["a"], "b");
        assert_eq!(s["readout_labels"]["c"], "d");
        assert_eq!(s["hidden_entries"][0], "e");
    }

    fn addr_for(b: u8) -> (String, String) {
        let h = hex::encode([b; 32]);
        (h.clone(), p2sh_address_of_hash(&h).unwrap())
    }

    #[test]
    fn one_claim_output_binds_the_node_id_value_and_challenge() {
        let tx = "ab".repeat(32);
        let other_id = "ef".repeat(32);
        let mut coins = vec![
            json!({"tx_id": tx, "index": 0, "value_sompi": 9_007_199_254_740_993u64}),
            json!({"tx_id": tx, "index": 7, "value_sompi": 100_000_001}),
        ];
        assert_eq!(exact_balance(&mut coins), Some(json!("9007199354740994")));
        assert_eq!(coins[0]["value_sompi"], "9007199254740993");
        assert_eq!(coins[1]["value_sompi"], 100_000_001);
        tag_covenants(
            &mut coins,
            &HashMap::from([
                ((tx.clone(), 7), CID.to_string()),
                ((tx.clone(), 0), other_id.clone()),
            ]),
        );
        let output = ClaimOutput {
            tx_id: tx.clone(),
            index: 7,
        };
        let sibling = ClaimOutput {
            index: 0,
            tx_id: tx.clone(),
        };
        for _ in 0..2 {
            assert_eq!(
                select_claim_coin(&coins, None, None),
                Err("ambiguous_output")
            );
            assert_eq!(
                select_claim_coin(&coins, Some(&output), Some(&other_id)),
                Err("output_mismatch")
            );
            assert_eq!(
                select_claim_coin(&coins, Some(&output), None).unwrap()["index"],
                7
            );
            assert_eq!(
                select_claim_coin(&coins, None, Some(CID)).unwrap()["index"],
                7
            );
            assert_eq!(
                select_claim_coin(&coins, Some(&output), Some(CID)).unwrap()["value_sompi"],
                100_000_001
            );
            coins.reverse();
        }
        let (proof, binding) = proof_challenge(CID, "nonce", Some(&output));
        assert_eq!(proof, format!("covex-claim-output:{CID}:{tx}:7:nonce"));
        for alternative in [Some(&sibling), None] {
            let (other, key) = proof_challenge(CID, "nonce", alternative);
            assert_ne!(other, proof);
            assert_ne!(key, binding);
        }
        coins.pop();
        assert_eq!(
            select_claim_coin(&coins, Some(&output), None),
            Err("output_mismatch")
        );
        assert_eq!(select_claim_coin(&coins, None, None).unwrap()["index"], 0);
    }

    #[test]
    fn inconsistent_coin_reads_and_invalid_output_indices_fail_closed() {
        let tx = "ab".repeat(32);
        let one = json!({"tx_id": tx, "index": 1, "value_sompi": 1});
        let max = json!({"tx_id": tx, "index": 7, "value_sompi": u64::MAX});
        assert_eq!(
            exact_balance(&mut [max.clone()]),
            Some(json!(u64::MAX.to_string()))
        );
        assert!(exact_balance(&mut [one.clone(), max]).is_none());
        assert!(exact_balance(&mut [one.clone(), one]).is_none());
        for index in [json!(-1), json!(4294967296u64), json!("7"), Value::Null] {
            assert!(
                serde_json::from_value::<ClaimOutput>(json!({"tx_id": tx, "index": index}))
                    .is_err()
            );
        }
    }

    #[tokio::test]
    async fn output_challenge_rejects_missing_transaction_or_index_and_cannot_be_reused() {
        let tx = "bb".repeat(32);
        for (hash, index, status) in [
            (None, Some(0), StatusCode::BAD_REQUEST),
            (Some(tx.clone()), None, StatusCode::BAD_REQUEST),
            (Some("short".to_string()), Some(1), StatusCode::BAD_REQUEST),
            (Some(tx.clone()), Some(7), StatusCode::OK),
        ] {
            let response = challenge_handler(
                Path(CID.to_string()),
                Query(ChallengeQuery {
                    purpose: Some("output".into()),
                    tx_id: hash,
                    index,
                    digest: None,
                }),
            )
            .await;
            assert_eq!(response.status(), status);
            if status == StatusCode::OK {
                let body = axum::body::to_bytes(response.into_body(), 4096)
                    .await
                    .unwrap();
                let parsed: Value = serde_json::from_slice(&body).unwrap();
                let nonce = parsed["nonce"].as_str().unwrap();
                let binding = format!("claim-output:{CID}:{tx}:7");
                assert_eq!(parsed["message"], format!("covex-{binding}:{nonce}"));
                assert!(crate::consume_ownership_nonce(nonce, &binding));
                assert!(!crate::consume_ownership_nonce(nonce, &binding));
            }
        }
    }

    #[sqlx::test(migrations = false)]
    async fn stored_metadata_requires_the_matching_origin_and_value(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = pool_opts
            .max_connections(1)
            .connect_with(conn_opts.options([("search_path", "app,public")]))
            .await
            .unwrap();
        sqlx::query("CREATE SCHEMA IF NOT EXISTS app")
            .execute(&pool)
            .await
            .unwrap();
        crate::db::apply_test_migrations(&pool).await;
        sqlx::raw_sql(crate::event_templates::DDL)
            .execute(&pool)
            .await
            .unwrap();
        let hash = script_hash_of(&[0x51]);
        let addr = p2sh_address_of_hash(&hash).unwrap();
        let tx = "ab".repeat(32);
        crate::db::insert_p2sh_covenant(
            &pool,
            &tx,
            "mainnet-1",
            &addr,
            "51",
            "example",
            100_000_001,
            7,
            "owner",
        )
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO app.event_template_instances
            (kind,template_hash,genesis_tx_id,outpoint_index,covenant_id,redeem_hex,value_sompi,
             last_tx_id,last_index,last_redeem_hex,last_value_sompi)
            VALUES ('event','hash',$1,3,$2,'51',100000003,$1,4,'51',100000004)",
        )
        .bind(&tx)
        .bind(CID)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO app.event_template_receipts
            (kind,covenant_id,tx_id,outpoint_index,redeem_hex,value_sompi)
            VALUES ('receipt',$1,$2,5,'51',100000005)",
        )
        .bind(CID)
        .bind(&tx)
        .execute(&pool)
        .await
        .unwrap();
        for (index, amount, origin) in [
            (7, 100_000_001, "deploy"),
            (3, 100_000_003, "event"),
            (4, 100_000_004, "event"),
            (5, 100_000_005, "event_receipt"),
        ] {
            for (n, value, valid) in [
                (0, amount, false),
                (index, amount + 1, false),
                (index, amount, true),
            ] {
                let coins = [json!({"tx_id": tx, "index": n, "value_sompi": value})];
                let rec = known_redeem_rec(&pool, &coins, &hash).await;
                assert_eq!(rec.is_some(), valid, "{origin} index {n} amount {value}");
                if let Some((_, info)) = rec {
                    assert_eq!(info["origin"], origin);
                }
            }
        }
    }

    #[tokio::test]
    async fn a_shared_lock_with_two_matching_outputs_never_implies_the_largest() {
        let (hash, address) = addr_for(1);
        let rec = json!({"script_hash": hash, "address": address, "covenant_id": CID});
        let tx = "11".repeat(32);
        let utxos = HashMap::from([(
            address.clone(),
            vec![
                Utxo {
                    tx_id: tx.clone(),
                    index: 1,
                    amount: 300_000_001,
                },
                Utxo {
                    tx_id: tx.clone(),
                    index: 7,
                    amount: 100_000_000,
                },
            ],
        )]);
        let ids = HashMap::from([(
            address.clone(),
            HashMap::from([
                ((tx.clone(), 1), CID.to_string()),
                ((tx.clone(), 7), CID.to_string()),
            ]),
        )]);
        let chain = FakeChain {
            utxos,
            ids,
            down: false,
        };
        let ambiguous = resolve_live(&chain, &rec, None, &[]).await;
        assert_eq!(ambiguous.status, "unavailable");
        assert!(ambiguous.coin.is_none());
        let current = crate::genesis_record::CurrentCoin {
            covenant_id: CID.into(),
            tx_id: tx.clone(),
            index: 7,
            redeem_hex: "51".into(),
            address,
            value_sompi: 100_000_000,
        };
        let verified = resolve_live(&chain, &rec, Some(current.clone()), &[]).await;
        assert_eq!(verified.coin, Some((tx, 7)));
        let wrong_value = crate::genesis_record::CurrentCoin {
            value_sompi: 100_000_001,
            ..current
        };
        assert!(resolve_live(&chain, &rec, Some(wrong_value), &[])
            .await
            .coin
            .is_none());
    }

    #[tokio::test]
    async fn resolve_live_follows_the_covenant_id() {
        let (h1, a1) = addr_for(1);
        let (h2, a2) = addr_for(2);
        let rec = json!({"script_hash": h1, "address": a1, "covenant_id": CID});
        // state moved to a2: the node shows the id there only
        let tx = "11".repeat(32);
        let mut utxos = HashMap::new();
        utxos.insert(
            a2.clone(),
            vec![Utxo {
                tx_id: tx.clone(),
                index: 0,
                amount: 5,
            }],
        );
        let mut ids = HashMap::new();
        ids.insert(
            a2.clone(),
            HashMap::from([((tx.clone(), 0u32), CID.to_string())]),
        );
        let chain = FakeChain {
            utxos,
            ids,
            down: false,
        };
        // 1. nothing known at a1, no hint: none
        let l = resolve_live(&chain, &rec, None, &[]).await;
        assert_eq!(l.status, "none");
        assert_eq!(l.script_hash, h1);
        // 2. a hint (advance) finds it
        let l = resolve_live(&chain, &rec, None, &[a2.clone()]).await;
        assert_eq!(
            (l.status, l.script_hash.as_str(), l.address.as_str()),
            ("node", h2.as_str(), a2.as_str())
        );
        assert_eq!(l.coin, Some((tx.clone(), 0)));
        // 3. a hint carrying a different covenant id is refused
        let other = json!({"script_hash": h1, "address": a1, "covenant_id": "ee".repeat(32)});
        assert_eq!(
            resolve_live(&chain, &other, None, &[a2.clone()])
                .await
                .status,
            "none"
        );
        // 4. the lineage index coin wins when unspent
        let cur = crate::genesis_record::CurrentCoin {
            covenant_id: CID.into(),
            tx_id: tx.clone(),
            index: 0,
            redeem_hex: "51".into(),
            address: a2.clone(),
            value_sompi: 5,
        };
        let l = resolve_live(&chain, &rec, Some(cur.clone()), &[]).await;
        assert_eq!(l.status, "lineage");
        assert_eq!(l.address, a2);
        // the redeem recorded in the lineage index (0x51 here) does not hash to a2, so the address wins
        assert_eq!(l.script_hash, h2);
        // 4b. a coin followed before its script was known has an EMPTY redeem: that must never be turned
        // into the hash of nothing (the bug behind the counter that "stopped hashing" after call 2)
        let cur_empty = crate::genesis_record::CurrentCoin {
            covenant_id: CID.into(),
            tx_id: tx.clone(),
            index: 0,
            redeem_hex: String::new(),
            address: "kaspa:not-a-p2sh".into(),
            value_sompi: 5,
        };
        let mut u2 = HashMap::new();
        u2.insert(
            "kaspa:not-a-p2sh".to_string(),
            vec![Utxo {
                tx_id: tx.clone(),
                index: 0,
                amount: 5,
            }],
        );
        let chain_odd = FakeChain {
            utxos: u2,
            ids: HashMap::new(),
            down: false,
        };
        let l = resolve_live(&chain_odd, &rec, Some(cur_empty), &[]).await;
        assert_eq!(l.status, "lineage");
        assert_eq!(
            l.script_hash, "",
            "no redeem and no resolvable address: no hash, not the hash of an empty script"
        );
        assert_ne!(l.script_hash, script_hash_of(&[]));
        // 5. a spent lineage coin falls through to the node search
        let spent = crate::genesis_record::CurrentCoin { index: 9, ..cur };
        assert_eq!(
            resolve_live(&chain, &rec, Some(spent), &[]).await.status,
            "none"
        );
        // 6. a record with no covenant id keeps the old behaviour: its own address, no chain read
        let old = json!({"script_hash": h1, "address": a1});
        let l = resolve_live(&chain, &old, None, &[a2.clone()]).await;
        assert_eq!(
            (l.status, l.script_hash.as_str(), l.address.as_str()),
            ("address", h1.as_str(), a1.as_str())
        );
        // 7. node down is reported, not guessed
        let down = FakeChain {
            utxos: HashMap::new(),
            ids: HashMap::new(),
            down: true,
        };
        assert_eq!(
            resolve_live(&down, &rec, None, &[]).await.status,
            "unavailable"
        );
    }

    #[test]
    fn apply_live_updates_latest_only_when_live() {
        let (h2, a2) = addr_for(2);
        let mut rec = json!({"script_hash": "aa", "address": "kaspa:a1", "covenant_id": CID});
        let none = LiveRef {
            covenant_id: Some(CID.into()),
            script_hash: "aa".into(),
            address: "kaspa:a1".into(),
            coin: None,
            status: "none",
        };
        assert!(!apply_live(&mut rec, &none));
        assert!(rec["latest_script_hash"].is_null());
        let live = LiveRef {
            covenant_id: Some(CID.into()),
            script_hash: h2.clone(),
            address: a2.clone(),
            coin: Some(("11".repeat(32), 0)),
            status: "node",
        };
        assert!(apply_live(&mut rec, &live));
        assert_eq!(rec["latest_script_hash"], json!(h2));
        assert_eq!(rec["script_hash"], "aa"); // the storage key never changes
        assert!(!apply_live(&mut rec, &live)); // idempotent
    }

    #[test]
    fn script_hex_is_checked_against_the_live_hash_and_stored() {
        let redeem = hex::encode([0x51u8, 0x52, 0x93]);
        let hash = script_hash_of(&hex::decode(&redeem).unwrap());
        assert_eq!(
            check_script_hex(&redeem.to_uppercase(), &hash).unwrap(),
            redeem
        );
        assert!(check_script_hex(&redeem, &"00".repeat(32)).is_err());
        assert!(check_script_hex("zz", &hash).is_err());
        assert!(check_script_hex("", &hash).is_err());
        let mut rec = json!({"script_hash": "aa", "address": "kaspa:a1", "covenant_id": CID});
        assert!(apply_script_hex(&mut rec, &redeem));
        assert!(!apply_script_hex(&mut rec, &redeem));
        assert_eq!(live_script_hex(&rec, &hash), json!(redeem));
        assert!(live_script_hex(&rec, &"11".repeat(32)).is_null());
        // a coin that moved on drops the stale hex
        let live = LiveRef {
            covenant_id: Some(CID.into()),
            script_hash: "22".repeat(32),
            address: "kaspa:a9".into(),
            coin: Some(("33".repeat(32), 0)),
            status: "node",
        };
        assert!(apply_live(&mut rec, &live));
        assert!(rec["latest_script_hex"].is_null());
        // the same hash keeps it
        let mut rec2 = json!({"script_hash": "aa", "covenant_id": CID});
        apply_script_hex(&mut rec2, &redeem);
        let same = LiveRef {
            covenant_id: Some(CID.into()),
            script_hash: hash.clone(),
            address: "kaspa:a2".into(),
            coin: Some(("44".repeat(32), 0)),
            status: "node",
        };
        apply_live(&mut rec2, &same);
        assert_eq!(rec2["latest_script_hex"], json!(redeem));
    }

    #[test]
    fn attach_cid_keeps_existing_latest() {
        let mut rec = json!({"script_hash": "aa", "address": "kaspa:a1"});
        attach_cid(&mut rec, CID, Some(&"77".repeat(32)), "aa", "kaspa:a1");
        assert_eq!(rec["covenant_id"], CID);
        assert_eq!(rec["genesis_tx_id"], "77".repeat(32));
        assert_eq!(rec["latest_script_hash"], "aa");
    }
}
