//! pending_spend.rs: a waiting room for partly signed spends.
//!
//! When more than one person must sign a spend, one person builds it and signs their own part in
//! Covex Wallet. The partly signed spend can wait here, so the others see it in their own Covex
//! Wallet session without passing a file or link around. This module only stores. It holds no
//! key, signs nothing, broadcasts nothing and decides nothing: every reader re-checks the whole
//! spend and every signature in its own browser, and a spend leaves the node only when someone
//! sends it from a wallet.
//!
//! What is stored: the unsigned transaction (as the wallets sign it), the list of signature
//! slots, and signatures. A signature is kept only if it verifies for the key of the slot it
//! claims, over the digest the sender names. Nobody can forge that without the signer's key, so a
//! stranger cannot fill a slot with junk. Spends expire after 72 hours (7 days at most) and
//! then disappear. A signer can retire a spend early by proving they hold a slot key.
//!
//!   POST /platform/pending                     { partial, digests, hours? }  create or join
//!   GET  /platform/pending/:id                 the stored spend
//!   POST /platform/pending/:id/signatures      { sigs, digests }             add signatures
//!   POST /platform/pending/:id/retire          { index, sig }                a signer closes it
//!   GET  /platform/pending?signer=&project=    summaries of live spends (one filter needed)
//!
//! Limits: unsigned part 192 KB, 200 slots, 1500 live spends, 300 per event, 60 per signer key,
//! 30 writes per hour per signer key.

use axum::{
    extract::{Path, Query},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::{Mutex, OnceLock};

pub const MAX_UNSIGNED: usize = 192 * 1024;
pub const MAX_SLOTS: usize = 200;
pub const MAX_LIVE: usize = 1500;
pub const MAX_PER_EVENT: usize = 300;
pub const MAX_PER_SIGNER: usize = 60;
pub const WRITES_PER_HOUR: usize = 30;
pub const DEFAULT_HOURS: i64 = 72;
pub const MAX_HOURS: i64 = 168;
const ID_KEY: &[u8] = b"CovexPartialSpend";
const HOUR_MS: i64 = 3_600_000;

#[derive(Clone, Debug)]
pub struct Entry {
    pub id: String,
    pub unsigned: String,
    pub sigs: BTreeMap<String, String>,
    pub created_ms: i64,
    pub updated_ms: i64,
    pub expires_ms: i64,
    pub project_id: String,
    pub signers: Vec<String>,
    pub slots: usize,
}

#[derive(Default)]
struct Store {
    loaded: bool,
    items: HashMap<String, Entry>,
    writes: HashMap<String, VecDeque<i64>>,
}

fn store() -> &'static Mutex<Store> {
    static S: OnceLock<Mutex<Store>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(Store::default()))
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn dir() -> String {
    format!(
        "{}/pending",
        std::env::var("COVEX_PLATFORM_DIR")
            .unwrap_or_else(|_| "/srv/covex/data/platform".to_string())
    )
}

fn low_hex(s: &str, len: usize) -> Option<String> {
    let s = s.trim().to_ascii_lowercase();
    (s.len() == len && s.bytes().all(|b| b.is_ascii_hexdigit())).then_some(s)
}

/// The id every holder of the same unsigned spend computes: blake2b-256 keyed "CovexPartialSpend".
pub fn partial_id(unsigned: &str) -> String {
    hex::encode(
        blake2b_simd::Params::new()
            .hash_length(32)
            .key(ID_KEY)
            .hash(unsigned.as_bytes())
            .as_bytes(),
    )
}

/// The x-only part of a slot signer (an ECDSA slot names the 33 byte compressed key).
fn key_x(signer: &str) -> String {
    if signer.len() == 66 {
        signer[2..].to_string()
    } else {
        signer.to_string()
    }
}

/// True when `sig` (64 bytes) is a valid signature by the slot's key over `digest` (32 bytes).
pub fn verify_sig(scheme: &str, signer: &str, sig_hex: &str, digest_hex: &str) -> bool {
    let (Some(sig_hex), Some(digest_hex)) = (low_hex(sig_hex, 128), low_hex(digest_hex, 64)) else {
        return false;
    };
    let (Ok(sig), Ok(digest), Ok(key)) = (
        hex::decode(&sig_hex),
        hex::decode(&digest_hex),
        hex::decode(signer),
    ) else {
        return false;
    };
    let secp = secp256k1::Secp256k1::verification_only();
    match scheme {
        "schnorr" => {
            let (Ok(s), Ok(k)) = (
                secp256k1::schnorr::Signature::from_slice(&sig),
                secp256k1::XOnlyPublicKey::from_slice(&key),
            ) else {
                return false;
            };
            let Ok(m) = secp256k1::Message::from_digest_slice(&digest) else {
                return false;
            };
            secp.verify_schnorr(&s, &m, &k).is_ok()
        }
        "ecdsa" => {
            let (Ok(s), Ok(k), Ok(m)) = (
                secp256k1::ecdsa::Signature::from_compact(&sig),
                secp256k1::PublicKey::from_slice(&key),
                secp256k1::Message::from_digest_slice(&digest),
            ) else {
                return false;
            };
            secp.verify_ecdsa(&m, &s, &k).is_ok()
        }
        _ => false,
    }
}

/// Reads the unsigned part far enough to store and list it. Errors are plain sentences.
pub fn check_unsigned(unsigned: &str) -> Result<(Value, Vec<Value>), String> {
    if unsigned.len() > MAX_UNSIGNED {
        return Err("This spend is too large to keep here.".into());
    }
    let u: Value =
        serde_json::from_str(unsigned).map_err(|_| "This spend is not readable.".to_string())?;
    if u["v"] != 1 {
        return Err("This is not a Covex partly signed spend.".into());
    }
    if u["network"] != "mainnet" {
        return Err("This spend is not for Kaspa mainnet.".into());
    }
    let inputs = u["tx"]["inputs"].as_array().map(|a| a.len()).unwrap_or(0);
    if inputs == 0 || !u["tx"]["outputs"].is_array() {
        return Err("This spend has no transaction.".into());
    }
    let slots = u["slots"].as_array().cloned().unwrap_or_default();
    if slots.is_empty() || slots.len() > MAX_SLOTS {
        return Err("This spend has no signature slots, or too many.".into());
    }
    for (k, s) in slots.iter().enumerate() {
        let input = s["input"].as_u64().unwrap_or(u64::MAX) as usize;
        let scheme = s["scheme"].as_str().unwrap_or("");
        let signer = s["signer"].as_str().unwrap_or("");
        let ok_key = match scheme {
            "schnorr" => low_hex(signer, 64).is_some(),
            "ecdsa" => low_hex(signer, 66)
                .map(|v| v.starts_with("02") || v.starts_with("03"))
                .unwrap_or(false),
            _ => false,
        };
        if input >= inputs || !ok_key || s["sighash"].as_u64().is_none() {
            return Err(format!("Signature slot {} is not valid.", k + 1));
        }
    }
    Ok((u, slots))
}

fn entry_from(id: &str, unsigned: &str, now: i64, hours: i64) -> Result<Entry, String> {
    let (u, slots) = check_unsigned(unsigned)?;
    let mut signers: Vec<String> = slots
        .iter()
        .filter_map(|s| s["signer"].as_str())
        .map(|s| key_x(&s.to_ascii_lowercase()))
        .collect();
    signers.sort();
    signers.dedup();
    Ok(Entry {
        id: id.to_string(),
        unsigned: unsigned.to_string(),
        sigs: BTreeMap::new(),
        created_ms: now,
        updated_ms: now,
        expires_ms: now + hours.clamp(1, MAX_HOURS) * HOUR_MS,
        project_id: u["meta"]["project_id"]
            .as_str()
            .unwrap_or("")
            .chars()
            .take(80)
            .collect(),
        signers,
        slots: slots.len(),
    })
}

/// Checks the signatures a sender offers. Returns (index, signature) pairs that verify, and how
/// many were refused. A signature counts only for the slot it names, with the digest it names.
pub fn accept_sigs(
    unsigned: &str,
    sigs: &Value,
    digests: &Value,
) -> (Vec<(String, String)>, usize) {
    let Ok((_, slots)) = check_unsigned(unsigned) else {
        return (vec![], 0);
    };
    let mut ok = vec![];
    let mut refused = 0usize;
    for (k, v) in sigs.as_object().into_iter().flatten() {
        let slot = k
            .parse::<usize>()
            .ok()
            .filter(|_| k.len() <= 3)
            .and_then(|i| slots.get(i));
        let digest = digests[k].as_str().unwrap_or("");
        match (slot, v.as_str()) {
            (Some(s), Some(sig))
                if verify_sig(
                    s["scheme"].as_str().unwrap_or(""),
                    s["signer"].as_str().unwrap_or(""),
                    sig,
                    digest,
                ) =>
            {
                ok.push((k.clone(), sig.to_ascii_lowercase()))
            }
            _ => refused += 1,
        }
    }
    (ok, refused)
}

fn signer_of_slot(unsigned: &str, index: &str) -> Option<String> {
    let (_, slots) = check_unsigned(unsigned).ok()?;
    let s = slots.get(index.parse::<usize>().ok()?)?;
    Some(key_x(&s["signer"].as_str()?.to_ascii_lowercase()))
}

fn ensure_loaded(s: &mut Store) {
    if s.loaded {
        return;
    }
    s.loaded = true;
    if let Ok(b) = std::fs::read(format!("{}/spends.json", dir())) {
        if let Ok(v) = serde_json::from_slice::<Vec<Value>>(&b) {
            for r in v {
                let (Some(id), Some(unsigned)) = (r["id"].as_str(), r["unsigned"].as_str()) else {
                    continue;
                };
                if let Ok(mut e) = entry_from(
                    id,
                    unsigned,
                    r["created_ms"].as_i64().unwrap_or(0),
                    DEFAULT_HOURS,
                ) {
                    e.updated_ms = r["updated_ms"].as_i64().unwrap_or(e.created_ms);
                    e.expires_ms = r["expires_ms"].as_i64().unwrap_or(0);
                    for (k, v) in r["sigs"].as_object().into_iter().flatten() {
                        if let Some(x) = v.as_str() {
                            e.sigs.insert(k.clone(), x.to_string());
                        }
                    }
                    s.items.insert(id.to_string(), e);
                }
            }
        }
    }
}

fn persist(s: &Store) -> Result<(), String> {
    let d = dir();
    std::fs::create_dir_all(&d).map_err(|e| format!("pending store: {e}"))?;
    let rows: Vec<Value> = s
        .items
        .values()
        .map(|e| json!({ "id": e.id, "unsigned": e.unsigned, "sigs": e.sigs, "created_ms": e.created_ms, "updated_ms": e.updated_ms, "expires_ms": e.expires_ms }))
        .collect();
    let tmp = format!("{d}/spends.json.tmp");
    std::fs::write(&tmp, serde_json::to_vec(&rows).map_err(|e| e.to_string())?)
        .map_err(|e| format!("pending store: {e}"))?;
    std::fs::rename(&tmp, format!("{d}/spends.json")).map_err(|e| format!("pending store: {e}"))
}

fn sweep(s: &mut Store, now: i64) {
    s.items.retain(|_, e| e.expires_ms > now);
    for q in s.writes.values_mut() {
        while q.front().map(|t| now - t > HOUR_MS).unwrap_or(false) {
            q.pop_front();
        }
    }
    s.writes.retain(|_, q| !q.is_empty());
}

fn admit_write(s: &mut Store, key: &str, now: i64) -> Result<(), String> {
    let q = s.writes.entry(key.to_string()).or_default();
    while q.front().map(|t| now - t > HOUR_MS).unwrap_or(false) {
        q.pop_front();
    }
    if q.len() >= WRITES_PER_HOUR {
        return Err("This key has put too many spends here this hour. Try again later.".into());
    }
    q.push_back(now);
    Ok(())
}

pub fn view(e: &Entry) -> Value {
    json!({
        "id": e.id,
        "unsigned": e.unsigned,
        "sigs": e.sigs,
        "created_ms": e.created_ms,
        "updated_ms": e.updated_ms,
        "expires_ms": e.expires_ms,
    })
}

pub fn summary(e: &Entry) -> Value {
    let u: Value = serde_json::from_str(&e.unsigned).unwrap_or(Value::Null);
    let meta = &u["meta"];
    json!({
        "id": e.id,
        "project_id": e.project_id,
        "project": meta["project"].as_str().unwrap_or(""),
        "entry": meta["entry"].as_str().unwrap_or(""),
        "note": meta["note"].as_str().unwrap_or(""),
        "made_by": meta["made_by"].as_str().unwrap_or(""),
        "slots": e.slots,
        "signed": e.sigs.len(),
        "signers": e.signers,
        "created_ms": e.created_ms,
        "updated_ms": e.updated_ms,
        "expires_ms": e.expires_ms,
        "size": e.unsigned.len(),
    })
}

// ---- Core operations (pure, used by the handlers and the tests) -----------------------------

pub enum Put {
    Created(Entry, usize),
    Joined(Entry, usize, usize),
}

fn put_inner(
    s: &mut Store,
    id: &str,
    unsigned: &str,
    sigs: &Value,
    digests: &Value,
    hours: i64,
    now: i64,
) -> Result<Put, String> {
    ensure_loaded(s);
    sweep(s, now);
    let (ok, refused) = accept_sigs(unsigned, sigs, digests);
    let existing = s.items.contains_key(id);
    if !existing {
        entry_from(id, unsigned, now, hours)?;
        if ok.is_empty() {
            return Err(if refused > 0 {
                "None of the signatures check out for this spend.".into()
            } else {
                "Put your own signature on the spend first. Covex keeps only spends that a signer has signed.".into()
            });
        }
    } else if ok.is_empty() && refused == 0 {
        // Nothing new to add. Joining without signatures is a plain read.
        let e = s.items.get(id).cloned().expect("exists");
        return Ok(Put::Joined(e, 0, 0));
    }
    let writer = ok
        .first()
        .and_then(|(k, _)| signer_of_slot(unsigned, k))
        .unwrap_or_default();
    if !ok.is_empty() {
        admit_write(s, &writer, now)?;
    }
    if !existing {
        if s.items.len() >= MAX_LIVE {
            return Err("Covex is holding as many waiting spends as it can right now. Share the link or file instead.".into());
        }
        let e = entry_from(id, unsigned, now, hours)?;
        if !e.project_id.is_empty()
            && s.items
                .values()
                .filter(|x| x.project_id == e.project_id)
                .count()
                >= MAX_PER_EVENT
        {
            return Err("This event already has as many waiting spends as Covex keeps.".into());
        }
        if s.items
            .values()
            .filter(|x| x.signers.contains(&writer))
            .count()
            >= MAX_PER_SIGNER
        {
            return Err("This key already has as many waiting spends as Covex keeps.".into());
        }
        s.items.insert(id.to_string(), e);
    }
    let e = s.items.get_mut(id).expect("inserted");
    let mut added = 0;
    for (k, v) in ok {
        if e.sigs.insert(k, v.clone()).as_deref() != Some(v.as_str()) {
            added += 1;
        }
    }
    e.updated_ms = now;
    let out = e.clone();
    Ok(if existing {
        Put::Joined(out, added, refused)
    } else {
        Put::Created(out, refused)
    })
}

/// What a signer signs (text, SHA-256 hash) to close a waiting spend. Computed here, never sent,
/// and tied to the spend id, so a signature stored with a spend can never be replayed to close it.
pub fn close_digest(id: &str) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(
        format!("Covex close waiting spend {id}").as_bytes(),
    ))
}

fn retire_inner(s: &mut Store, id: &str, index: &str, sig: &str, now: i64) -> Result<(), String> {
    ensure_loaded(s);
    sweep(s, now);
    let e = s
        .items
        .get(id)
        .ok_or("This spend is not here, or it has expired.")?;
    let (_, slots) = check_unsigned(&e.unsigned)?;
    let slot = index
        .parse::<usize>()
        .ok()
        .and_then(|i| slots.get(i))
        .ok_or("That is not a slot of this spend.")?;
    if !verify_sig(
        slot["scheme"].as_str().unwrap_or(""),
        slot["signer"].as_str().unwrap_or(""),
        sig,
        &close_digest(id),
    ) {
        return Err("Only a signer of this spend can close it.".into());
    }
    s.items.remove(id);
    Ok(())
}

// ---- HTTP -------------------------------------------------------------------------------------

fn bad(code: StatusCode, err: &str, msg: impl Into<String>) -> Response {
    (
        code,
        Json(json!({ "ok": false, "error": err, "message": msg.into() })),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct CreateBody {
    partial: Value,
    #[serde(default)]
    digests: Value,
    #[serde(default)]
    hours: Option<i64>,
}

async fn create_handler(Json(b): Json<CreateBody>) -> Response {
    let Some(id) = b.partial["id"].as_str().and_then(|s| low_hex(s, 64)) else {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_id",
            "The spend id is 64 hex characters.",
        );
    };
    let Some(unsigned) = b.partial["unsigned"].as_str() else {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_spend",
            "The spend has no unsigned part.",
        );
    };
    if b.partial["covex_partial"] != 1 {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_spend",
            "This is not a Covex partly signed spend.",
        );
    }
    if unsigned.len() > MAX_UNSIGNED {
        return bad(
            StatusCode::PAYLOAD_TOO_LARGE,
            "too_large",
            "This spend is too large to keep here. Share the link or file instead.",
        );
    }
    if partial_id(unsigned) != id {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_id",
            "The id does not match the spend.",
        );
    }
    let now = now_ms();
    let res = {
        let mut g = store().lock().unwrap_or_else(|p| p.into_inner());
        let r = put_inner(
            &mut g,
            &id,
            unsigned,
            &b.partial["sigs"],
            &b.digests,
            b.hours.unwrap_or(DEFAULT_HOURS),
            now,
        );
        if r.is_ok() {
            if let Err(e) = persist(&g) {
                tracing::warn!("{e}");
            }
        }
        r
    };
    match res {
        Ok(Put::Created(e, refused)) => Json(json!({ "ok": true, "created": true, "refused": refused, "spend": view(&e) })).into_response(),
        Ok(Put::Joined(e, added, refused)) => Json(json!({ "ok": true, "created": false, "added": added, "refused": refused, "spend": view(&e) })).into_response(),
        Err(m) => bad(StatusCode::BAD_REQUEST, "refused", m),
    }
}

async fn get_handler(Path(id): Path<String>) -> Response {
    let Some(id) = low_hex(&id, 64) else {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_id",
            "The spend id is 64 hex characters.",
        );
    };
    let now = now_ms();
    let mut g = store().lock().unwrap_or_else(|p| p.into_inner());
    ensure_loaded(&mut g);
    sweep(&mut g, now);
    match g.items.get(&id) {
        Some(e) => Json(json!({ "ok": true, "spend": view(e) })).into_response(),
        None => bad(
            StatusCode::NOT_FOUND,
            "gone",
            "This spend is not waiting here. It may have expired or been closed.",
        ),
    }
}

#[derive(Deserialize)]
pub struct SigBody {
    #[serde(default)]
    sigs: Value,
    #[serde(default)]
    digests: Value,
}

async fn sigs_handler(Path(id): Path<String>, Json(b): Json<SigBody>) -> Response {
    let Some(id) = low_hex(&id, 64) else {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_id",
            "The spend id is 64 hex characters.",
        );
    };
    let now = now_ms();
    let mut g = store().lock().unwrap_or_else(|p| p.into_inner());
    ensure_loaded(&mut g);
    sweep(&mut g, now);
    let Some(unsigned) = g.items.get(&id).map(|e| e.unsigned.clone()) else {
        return bad(
            StatusCode::NOT_FOUND,
            "gone",
            "This spend is not waiting here. It may have expired or been closed.",
        );
    };
    match put_inner(
        &mut g,
        &id,
        &unsigned,
        &b.sigs,
        &b.digests,
        DEFAULT_HOURS,
        now,
    ) {
        Ok(Put::Joined(e, added, refused)) => {
            if let Err(err) = persist(&g) {
                tracing::warn!("{err}");
            }
            Json(json!({ "ok": true, "added": added, "refused": refused, "spend": view(&e) }))
                .into_response()
        }
        Ok(Put::Created(..)) => bad(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
            "Unexpected state.",
        ),
        Err(m) => bad(StatusCode::BAD_REQUEST, "refused", m),
    }
}

#[derive(Deserialize)]
pub struct RetireBody {
    index: String,
    sig: String,
}

async fn retire_handler(Path(id): Path<String>, Json(b): Json<RetireBody>) -> Response {
    let Some(id) = low_hex(&id, 64) else {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_id",
            "The spend id is 64 hex characters.",
        );
    };
    let now = now_ms();
    let mut g = store().lock().unwrap_or_else(|p| p.into_inner());
    match retire_inner(&mut g, &id, &b.index, &b.sig, now) {
        Ok(()) => {
            if let Err(e) = persist(&g) {
                tracing::warn!("{e}");
            }
            Json(json!({ "ok": true })).into_response()
        }
        Err(m) => bad(StatusCode::BAD_REQUEST, "refused", m),
    }
}

#[derive(Deserialize)]
pub struct ListQuery {
    signer: Option<String>,
    project: Option<String>,
    limit: Option<usize>,
}

fn list_inner(
    s: &mut Store,
    signer: Option<&str>,
    project: Option<&str>,
    limit: usize,
    now: i64,
) -> Vec<Value> {
    ensure_loaded(s);
    sweep(s, now);
    let mut rows: Vec<&Entry> = s
        .items
        .values()
        .filter(|e| {
            signer
                .map(|k| e.signers.iter().any(|x| x == k))
                .unwrap_or(true)
        })
        .filter(|e| project.map(|p| e.project_id == p).unwrap_or(true))
        .collect();
    rows.sort_by(|a, b| b.updated_ms.cmp(&a.updated_ms).then(a.id.cmp(&b.id)));
    rows.into_iter().take(limit).map(summary).collect()
}

async fn list_handler(Query(q): Query<ListQuery>) -> Response {
    let signer = match q.signer.as_deref() {
        Some(s) => match low_hex(s, 64).or_else(|| low_hex(s, 66).map(|v| v[2..].to_string())) {
            Some(k) => Some(k),
            None => {
                return bad(
                    StatusCode::BAD_REQUEST,
                    "bad_signer",
                    "A signer is a 64 hex character key.",
                )
            }
        },
        None => None,
    };
    let project = q.project.as_deref().map(|p| p.trim().to_ascii_lowercase());
    if signer.is_none() && project.is_none() {
        return bad(
            StatusCode::BAD_REQUEST,
            "need_filter",
            "Ask for the spends of one signer or one event.",
        );
    }
    let now = now_ms();
    let mut g = store().lock().unwrap_or_else(|p| p.into_inner());
    let rows = list_inner(
        &mut g,
        signer.as_deref(),
        project.as_deref(),
        q.limit.unwrap_or(30).clamp(1, 50),
        now,
    );
    Json(json!({ "ok": true, "spends": rows, "now_ms": now })).into_response()
}

pub fn routes() -> Router {
    Router::new()
        .route("/platform/pending", get(list_handler).post(create_handler))
        .route("/platform/pending/:id", get(get_handler))
        .route("/platform/pending/:id/signatures", post(sigs_handler))
        .route("/platform/pending/:id/retire", post(retire_handler))
}

#[cfg(test)]
mod tests {
    use super::*;
    use secp256k1::{Keypair, Message, Secp256k1};

    fn kp(n: u8) -> Keypair {
        Keypair::from_seckey_slice(&Secp256k1::new(), &[n; 32]).unwrap()
    }
    fn xonly(k: &Keypair) -> String {
        hex::encode(k.x_only_public_key().0.serialize())
    }
    fn schnorr_sig(k: &Keypair, digest: &[u8; 32]) -> String {
        let secp = Secp256k1::new();
        hex::encode(
            secp.sign_schnorr_no_aux_rand(&Message::from_digest(*digest), k)
                .as_ref(),
        )
    }
    fn unsigned(a: &Keypair, b: &Keypair, project: &str) -> String {
        let u = json!({
            "v": 1, "network": "mainnet", "plan_inputs": 1,
            "tx": { "inputs": [{ "signatureScript": "00" }], "outputs": [{ "value": "1" }] },
            "slots": [
                { "input": 0, "signer": xonly(a), "scheme": "schnorr", "sighash": 1, "param": "a" },
                { "input": 0, "signer": xonly(b), "scheme": "schnorr", "sighash": 1, "param": "b" },
            ],
            "need": [],
            "meta": { "project_id": project, "project": "Test", "entry": "release", "note": "Pay the designer", "made_by": xonly(a) },
        });
        u.to_string()
    }
    const D: [u8; 32] = [7u8; 32];
    fn dh() -> String {
        hex::encode(D)
    }

    #[test]
    fn the_id_is_the_keyed_hash_of_the_unsigned_part() {
        let (a, b) = (kp(1), kp(2));
        let u = unsigned(&a, &b, "p");
        assert_eq!(partial_id(&u).len(), 64);
        assert_ne!(partial_id(&u), partial_id(&format!("{u} ")));
    }

    #[test]
    fn a_spend_needs_a_real_signature_to_be_kept_and_joins_by_id() {
        let (a, b) = (kp(1), kp(2));
        let u = unsigned(&a, &b, "evt");
        let id = partial_id(&u);
        let mut s = Store::default();
        s.loaded = true;
        let none = put_inner(&mut s, &id, &u, &json!({}), &json!({}), 72, 1000);
        assert!(none.is_err(), "a spend nobody signed is refused");
        let forged = json!({ "0": schnorr_sig(&b, &D) });
        assert!(
            put_inner(&mut s, &id, &u, &forged, &json!({ "0": dh() }), 72, 1000).is_err(),
            "slot 0 is a's key, b cannot fill it"
        );
        let good = json!({ "0": schnorr_sig(&a, &D) });
        let Put::Created(e, _) =
            put_inner(&mut s, &id, &u, &good, &json!({ "0": dh() }), 72, 1000).unwrap()
        else {
            panic!("created")
        };
        assert_eq!(e.sigs.len(), 1);
        let more = json!({ "1": schnorr_sig(&b, &D), "0": "00".repeat(64) });
        let Put::Joined(e2, added, refused) = put_inner(
            &mut s,
            &id,
            &u,
            &more,
            &json!({ "0": dh(), "1": dh() }),
            72,
            2000,
        )
        .unwrap() else {
            panic!("joined")
        };
        assert_eq!((added, refused, e2.sigs.len()), (1, 1, 2));
        assert_eq!(
            e2.sigs["0"], e.sigs["0"],
            "a junk signature never replaces a real one"
        );
    }

    #[test]
    fn spends_expire_and_listing_needs_a_filter_and_finds_by_signer() {
        let (a, b) = (kp(1), kp(2));
        let u = unsigned(&a, &b, "evt");
        let id = partial_id(&u);
        let mut s = Store::default();
        s.loaded = true;
        put_inner(
            &mut s,
            &id,
            &u,
            &json!({ "0": schnorr_sig(&a, &D) }),
            &json!({ "0": dh() }),
            1,
            0,
        )
        .unwrap();
        let rows = list_inner(&mut s, Some(&xonly(&b)), None, 30, 1000);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["note"], "Pay the designer");
        assert_eq!(rows[0]["signed"], 1);
        assert_eq!(
            list_inner(&mut s, Some(&xonly(&kp(9))), None, 30, 1000).len(),
            0
        );
        assert_eq!(list_inner(&mut s, None, Some("evt"), 30, 1000).len(), 1);
        assert_eq!(
            list_inner(&mut s, None, Some("evt"), 30, HOUR_MS + 1).len(),
            0,
            "gone after its hour"
        );
    }

    #[test]
    fn only_a_signer_can_retire_a_spend() {
        let (a, b) = (kp(1), kp(2));
        let u = unsigned(&a, &b, "evt");
        let id = partial_id(&u);
        let mut s = Store::default();
        s.loaded = true;
        put_inner(
            &mut s,
            &id,
            &u,
            &json!({ "0": schnorr_sig(&a, &D) }),
            &json!({ "0": dh() }),
            72,
            0,
        )
        .unwrap();
        let cd: [u8; 32] = hex::decode(close_digest(&id)).unwrap().try_into().unwrap();
        assert!(
            retire_inner(&mut s, &id, "1", &schnorr_sig(&kp(5), &cd), 1).is_err(),
            "a stranger cannot close it"
        );
        assert!(
            retire_inner(&mut s, &id, "1", &schnorr_sig(&b, &D), 1).is_err(),
            "a stored or replayed signature over another digest cannot close it"
        );
        assert!(retire_inner(&mut s, &id, "1", &schnorr_sig(&b, &cd), 1).is_ok());
        assert!(s.items.is_empty());
    }

    #[test]
    fn ecdsa_slots_verify_and_bad_shapes_are_refused() {
        let secp = Secp256k1::new();
        let sk = secp256k1::SecretKey::from_slice(&[3u8; 32]).unwrap();
        let pk = secp256k1::PublicKey::from_secret_key(&secp, &sk);
        let sig = secp
            .sign_ecdsa(&Message::from_digest(D), &sk)
            .serialize_compact();
        assert!(verify_sig(
            "ecdsa",
            &hex::encode(pk.serialize()),
            &hex::encode(sig),
            &dh()
        ));
        assert!(!verify_sig(
            "ecdsa",
            &hex::encode(pk.serialize()),
            &hex::encode(sig),
            &hex::encode([8u8; 32])
        ));
        assert!(!verify_sig("schnorr", "zz", &hex::encode(sig), &dh()));
        assert!(check_unsigned("{}").is_err());
        assert!(check_unsigned(&"x".repeat(MAX_UNSIGNED + 1)).is_err());
        assert!(check_unsigned(&json!({ "v": 1, "network": "testnet" }).to_string()).is_err());
    }

    #[test]
    fn a_key_can_only_write_so_often() {
        let mut s = Store::default();
        for _ in 0..WRITES_PER_HOUR {
            assert!(admit_write(&mut s, "k", 5).is_ok());
        }
        assert!(admit_write(&mut s, "k", 6).is_err());
        assert!(admit_write(&mut s, "k", 5 + HOUR_MS + 1).is_ok());
    }

    /// A spend made by the JS side (the real Covex partial format and its real digests) must be accepted as is.
    #[test]
    fn a_spend_made_by_the_site_kit_is_accepted_whole() {
        let fx: Value = serde_json::from_str(include_str!("pending_spend_fixture.json")).unwrap();
        let unsigned = fx["partial"]["unsigned"].as_str().unwrap();
        assert_eq!(partial_id(unsigned), fx["partial"]["id"].as_str().unwrap());
        check_unsigned(unsigned).expect("the site kit's spend is well formed");
        let (ok, refused) = accept_sigs(unsigned, &fx["partial"]["sigs"], &fx["digests"]);
        assert_eq!((ok.len(), refused), (1, 0));
        let (ok2, refused2) = accept_sigs(unsigned, &fx["seller_sigs"], &fx["seller_digests"]);
        assert!(
            ok2.len() >= 2 && refused2 == 0,
            "both signers' signatures verify: {} / {}",
            ok2.len(),
            refused2
        );
        // the same signature against another digest is refused
        let mut bad = fx["digests"].clone();
        bad["0"] = Value::String("00".repeat(32));
        assert_eq!(
            accept_sigs(unsigned, &fx["partial"]["sigs"], &bad).0.len(),
            0
        );
    }
}
