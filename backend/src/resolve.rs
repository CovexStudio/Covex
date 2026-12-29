//! resolve.rs - one smart-resolve endpoint that powers BOTH the explorer search bar
//! and AI/API callers. It classifies a free-form query (a KNS.kas domain, a dotk.k
//! name or subname, a Kaspa address, a covenant id / txid, or a plain keyword).
//!.kas ownership comes from the KNS public API..k ownership comes from the dotk
//! mainnet directory. A subname payee is the parent owner's card entry, and the note
//! says so: the chain does not prove that entry.
//!
//! This is a READ-ONLY resolution path. It never touches funds, never signs, and never
//! mutates state. The only outbound calls are the KNS GET and the dotk GET. Both are
//! bounded (timeout) and FAIL-CLOSED: any network error, unexpected status, registry
//! mismatch, or missing owner yields resolved:false with an honest note, never a panic
//! and never a fabricated address. A failed lookup never substitutes a similar name.
//!
//! KNS API (verified live):
//! GET https://api.knsdomains.org/{net}/api/v1/{urlencoded-domain}/owner
//! -> {"success":true,"data":{"owner":"kaspa:qpz2...","asset":"name.kas",...}}
//!   net = "mainnet" for mainnet, "tn10" for testnet-10. testnet-12 has NO KNS index.

use axum::{
    extract::{Path, Query},
    routing::get,
    Extension, Json, Router,
};
use serde_json::json;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use kaspa_addresses::{Address, Prefix, Version};

use crate::db;

/// How long a successful KNS resolution is trusted from memory before we re-fetch.
/// Ownership can transfer, so this is deliberately short; it exists only to avoid
/// hammering KNS when the same domain is typed repeatedly in the search bar.
const KNS_CACHE_TTL: Duration = Duration::from_secs(300);

/// Hard ceiling on the outbound KNS GET. A slow/hung KNS must never stall our worker.
const KNS_TIMEOUT: Duration = Duration::from_secs(5);

/// The classified shape of a query, independent of any network call. Pure, testable.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QueryKind {
    Kns,
    Dotk,
    Address,
    Txid,
    Keyword,
}

impl QueryKind {
    pub fn as_str(self) -> &'static str {
        match self {
            QueryKind::Kns => "kns",
            QueryKind::Dotk => "dotk",
            QueryKind::Address => "address",
            QueryKind::Txid => "txid",
            QueryKind::Keyword => "keyword",
        }
    }
}

/// Network hint derived purely from an address prefix. None when the query is not an
/// address (or the prefix is unrecognized).
pub fn address_network_hint(trimmed: &str) -> Option<&'static str> {
    let lower = trimmed.to_lowercase();
    if lower.starts_with("kaspatest:") {
        Some("testnet")
    } else if lower.starts_with("kaspa:") {
        Some("mainnet")
    } else {
        None
    }
}

/// True when the (already trimmed+lowercased) query looks like a txid or covenant id:
/// it contains a ':' (covenant id form like txid:vout) OR it is exactly 64 hex chars.
fn looks_like_txid(lc: &str) -> bool {
    if lc.contains(':') {
        return true;
    }
    lc.len() == 64 && lc.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Pure classifier: given a raw query, return its kind. No network, no DB, no panics.
/// The ordering matters:.kas wins first (so `alice.kas` is never a.k name), then a
///.k name or subname, then address prefixes, then txid/covenant shapes, else keyword.
/// An invalid.k spelling is still Dotk, so the handler can say why instead of
/// searching it as a keyword.
pub fn classify_query(raw: &str) -> QueryKind {
    let trimmed = raw.trim();
    let lc = trimmed.to_lowercase();
    if lc.ends_with(".kas") && lc.len() > 4 {
        return QueryKind::Kns;
    }
    if dotk_attempt(raw) {
        return QueryKind::Dotk;
    }
    if address_network_hint(trimmed).is_some() {
        return QueryKind::Address;
    }
    if looks_like_txid(&lc) {
        return QueryKind::Txid;
    }
    QueryKind::Keyword
}

/// The KNS net path segment for a given Covex network label. MAINNET ONLY (owner directive
/// 2026-08-10): the tn10 segment this used to emit is gone with the rest of the testnet
/// support; only mainnet resolves. Pure and testable.
pub fn kns_net_for(network: &str) -> Result<&'static str, &'static str> {
    match network {
        "mainnet" => Ok("mainnet"),
        _ => Err("KNS resolution is mainnet-only on this service"),
    }
}

/// Normalize the optional ?network= param. MAINNET ONLY: every
/// label, including the testnet ones this used to pass through, normalizes to mainnet. The
/// resolve endpoint is a read-only convenience and stays forgiving, and on a product with one
/// network there is exactly one thing to forgive toward.
fn normalize_network(raw: Option<&str>) -> String {
    let _ = raw;
    "mainnet".to_string()
}

/// A resolved KNS owner, what we cache and return.
#[derive(Clone)]
struct KnsHit {
    name: String,
    owner: String,
}

/// In-memory TTL cache keyed by "net|domain". Successful resolutions only; failures are
/// never cached (so a transient KNS outage does not poison a domain for 5 minutes).
fn kns_cache() -> &'static Mutex<HashMap<String, (KnsHit, Instant)>> {
    use std::sync::OnceLock;
    static CACHE: OnceLock<Mutex<HashMap<String, (KnsHit, Instant)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cache_get(key: &str) -> Option<KnsHit> {
    let map = kns_cache().lock().ok()?;
    let (hit, at) = map.get(key)?;
    if at.elapsed() < KNS_CACHE_TTL {
        Some(hit.clone())
    } else {
        None
    }
}

fn cache_put(key: String, hit: KnsHit) {
    if let Ok(mut map) = kns_cache().lock() {
        // Crude unbounded-growth guard: the search bar can only mint so many distinct
        //.kas keys before this is just noise, so clear wholesale past a generous cap.
        if map.len() > 10_000 {
            map.clear();
        }
        map.insert(key, (hit, Instant::now()));
    }
}

/// Base URL for the KNS API. KNS_API_BASE overrides it (default the public host).
/// No trailing slash is assumed; we always join with a leading slash below.
pub fn kns_api_base() -> String {
    std::env::var("KNS_API_BASE")
        .ok()
        .map(|s| s.trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "https://api.knsdomains.org".to_string())
}

/// Percent-encode a single path segment (the domain). KNS domains are normally simple
/// (`name.kas`), but a user could paste odd characters; we encode anything that is not a
/// conservative unreserved set so the URL is always well-formed and we never inject a
/// path separator. Lowercase ASCII letters, digits, '.', '-', '_', and '~' pass through.
fn encode_segment(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        let unreserved = b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_' | b'~');
        if unreserved {
            out.push(b as char);
        } else {
            out.push('%');
            out.push_str(&format!("{:02X}", b));
        }
    }
    out
}

/// Outcome of an attempted KNS resolution. This is the one fn that touches the network.
/// Deliberately NOT exercised by the unit tests (no live calls in tests).
struct KnsResolution {
    hit: Option<KnsHit>,
    note: Option<String>,
}

/// Fetch (or serve from cache) the owner of a.kas domain on the given KNS net.
/// FAIL-CLOSED: every error path returns hit=None plus an honest note. Never panics.
async fn resolve_kns(domain_lc: &str, kns_net: &str) -> KnsResolution {
    let cache_key = format!("{kns_net}|{domain_lc}");
    if let Some(hit) = cache_get(&cache_key) {
        return KnsResolution {
            hit: Some(hit),
            note: None,
        };
    }

    let url = format!(
        "{}/{}/api/v1/{}/owner",
        kns_api_base(),
        kns_net,
        encode_segment(domain_lc)
    );

    // A fresh, short-lived client per call keeps state out of AppState; reqwest reuses
    // the process-wide rustls/connection machinery, so this stays cheap for a read path.
    let client = match reqwest::Client::builder().timeout(KNS_TIMEOUT).build() {
        Ok(c) => c,
        Err(_) => {
            return KnsResolution {
                hit: None,
                note: Some("KNS lookup could not be initialized".to_string()),
            }
        }
    };

    let resp = match client.get(&url).send().await {
        Ok(r) => r,
        Err(_) => {
            return KnsResolution {
                hit: None,
                note: Some("KNS lookup failed (network error or timeout)".to_string()),
            }
        }
    };

    if !resp.status().is_success() {
        // 404 from KNS means "no such name"; anything else is an upstream problem. Either
        // way the honest answer is: not resolved.
        let code = resp.status().as_u16();
        let note = if code == 404 {
            "KNS has no owner record for this name".to_string()
        } else {
            format!("KNS lookup returned status {code}")
        };
        return KnsResolution {
            hit: None,
            note: Some(note),
        };
    }

    let body: serde_json::Value = match resp.json().await {
        Ok(v) => v,
        Err(_) => {
            return KnsResolution {
                hit: None,
                note: Some("KNS returned an unparseable response".to_string()),
            }
        }
    };

    let success = body
        .get("success")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let owner = body
        .get("data")
        .and_then(|d| d.get("owner"))
        .and_then(|o| o.as_str())
        .map(|s| s.to_string());

    match (success, owner) {
        (true, Some(owner)) if !owner.is_empty() => {
            // KNS echoes the asset/name; fall back to the queried domain if absent.
            let name = body
                .get("data")
                .and_then(|d| d.get("asset"))
                .and_then(|a| a.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or(domain_lc)
                .to_string();
            let hit = KnsHit { name, owner };
            cache_put(cache_key, hit.clone());
            KnsResolution {
                hit: Some(hit),
                note: None,
            }
        }
        _ => KnsResolution {
            hit: None,
            note: Some("KNS has no owner record for this name".to_string()),
        },
    }
}

/// Mainnet registry the dotk reader is built against. Answers from any other registry
/// are refused. This is the id in @dotk/sdk mainnet genesis, confirmed on the live
/// directory. It is not fetched from the service we are judging.
const DOTK_REGISTRY_ID: &str = "ee2128c03dfac7f6d74734bb3c879bd999434c47a55945b8a6daae2a1e4a21de";

const DOTK_TIMEOUT: Duration = Duration::from_secs(5);

const DOTK_NOT_A_NAME: &str = "That is not a .k name. A name is 1 to 32 letters, digits, or hyphens, and it cannot start or end with a hyphen.";
const DOTK_BAD_PARENT: &str =
    "That is not a .k name. The parent under a label cannot be k, and it must be a name.";
const DOTK_BAD_LABEL: &str = "That is not a .k name. Each part of the label is a name, none of them is k, and the label is at most 64 bytes.";

/// A parsed.k query. `label` is None for a bare name such as `alice.k`.
#[derive(Debug, Clone, PartialEq, Eq)]
struct DotkQuery {
    kind: &'static str,
    parent: String,
    label: Option<String>,
    display: String,
}

/// True when the query is trying to be a.k name: it ends in `.k`, it is longer than
/// the bare suffix, and it is not a `.kas` name. Grammar failures stay inside this
/// bucket so they are explained rather than keyword-searched.
fn dotk_attempt(raw: &str) -> bool {
    let s = ascii_lower_trim(raw);
    s.ends_with(".k") && s.len() > 2 && !s.ends_with(".kas")
}

fn ascii_lower_trim(raw: &str) -> String {
    raw.trim()
        .chars()
        .map(|c| {
            if c.is_ascii_uppercase() {
                c.to_ascii_lowercase()
            } else {
                c
            }
        })
        .collect()
}

fn valid_dotk_name(s: &str) -> bool {
    let b = s.as_bytes();
    if b.is_empty() || b.len() > 32 {
        return false;
    }
    if !b.iter().all(|c| c.is_ascii_alphanumeric() || *c == b'-') {
        return false;
    }
    b[0] != b'-' && *b.last().unwrap_or(&b'-') != b'-'
}

fn valid_dotk_label(label: &str) -> bool {
    if label.is_empty() || label.len() > 64 {
        return false;
    }
    label
        .split('.')
        .all(|seg| valid_dotk_name(seg) && seg != "k")
}

/// Parse a.k name or subname. `Ok(None)` means this is not a.k attempt.
/// `Err` is an attempt whose spelling the covenant would refuse.
fn parse_dotk(raw: &str) -> Result<Option<DotkQuery>, &'static str> {
    if !dotk_attempt(raw) {
        return Ok(None);
    }
    let s = ascii_lower_trim(raw);
    let body = &s[..s.len() - 2];
    if !body.contains('.') {
        if !valid_dotk_name(body) {
            return Err(DOTK_NOT_A_NAME);
        }
        return Ok(Some(DotkQuery {
            kind: "name",
            parent: body.to_string(),
            label: None,
            display: format!("{body}.k"),
        }));
    }
    let at = body.rfind('.').unwrap_or(0);
    let label = &body[..at];
    let parent = &body[at + 1..];
    if !valid_dotk_name(parent) || parent == "k" {
        return Err(DOTK_BAD_PARENT);
    }
    if !valid_dotk_label(label) {
        return Err(DOTK_BAD_LABEL);
    }
    Ok(Some(DotkQuery {
        kind: "subname",
        parent: parent.to_string(),
        label: Some(label.to_string()),
        display: format!("{label}.{parent}.k"),
    }))
}

/// Directory base with no `/v1` segment. `DOTK_API_BASE` overrides the public host.
/// A value that already ends in `/v1` has that segment removed, because this code
/// appends it. Empty or whitespace falls back to the mainnet directory.
fn dotk_api_base() -> String {
    let raw = std::env::var("DOTK_API_BASE").unwrap_or_default();
    let trimmed = raw.trim().trim_end_matches('/');
    let base = if trimmed.is_empty() {
        "https://api.dotk.name"
    } else if let Some(stripped) = trimmed.strip_suffix("/v1") {
        stripped.trim_end_matches('/')
    } else {
        trimmed
    };
    if base.is_empty() {
        "https://api.dotk.name".to_string()
    } else {
        base.to_string()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OwnerFault {
    Covenant,
    Curve,
    Other,
}

fn dotk_point(scheme: u8, owner: &[u8]) -> bool {
    if owner.len() != 32 {
        return false;
    }
    let mut compressed = [0u8; 33];
    compressed[0] = 0x02 | (scheme & 1);
    compressed[1..].copy_from_slice(owner);
    secp256k1::PublicKey::from_slice(&compressed).is_ok()
}

/// Address a stored owner pair pays, derived the same way the dotk reader does.
/// Scheme 0x04 has no address. Key schemes must be points. Script hashes are not
/// tested against the curve.
fn dotk_owner_address(scheme: u8, owner: &[u8]) -> Result<String, OwnerFault> {
    if owner.len() != 32 || owner.iter().all(|b| *b == 0) {
        return Err(OwnerFault::Other);
    }
    let (version, payload) = match scheme {
        0x00 => {
            if !dotk_point(scheme, owner) {
                return Err(OwnerFault::Curve);
            }
            (Version::PubKey, owner.to_vec())
        }
        0x03 => (Version::ScriptHash, owner.to_vec()),
        0x04 => return Err(OwnerFault::Covenant),
        0x85 | 0x86 => {
            if !dotk_point(scheme, owner) {
                return Err(OwnerFault::Curve);
            }
            let mut payload = Vec::with_capacity(33);
            payload.push(0x02 | (scheme & 1));
            payload.extend_from_slice(owner);
            (Version::PubKeyECDSA, payload)
        }
        _ => return Err(OwnerFault::Other),
    };
    let text = Address::new(Prefix::Mainnet, version, &payload).to_string();
    if text.starts_with("kaspa:") {
        Ok(text)
    } else {
        Err(OwnerFault::Other)
    }
}

fn owner_fault_note(fault: OwnerFault, subname: bool) -> &'static str {
    match (fault, subname) {
        (OwnerFault::Covenant, false) => "A covenant holds this name, and it has no address.",
        (OwnerFault::Covenant, true) => "The label names a covenant, which has no address.",
        (OwnerFault::Curve, _) => "The owner key is not on the curve.",
        (OwnerFault::Other, _) => "The name service did not name an address.",
    }
}

struct DotkHit {
    name: String,
    owner: String,
    kind: &'static str,
    parent: String,
    label: Option<String>,
    entry: bool,
    note: Option<String>,
}

fn dotk_miss(note: impl Into<String>) -> (Option<DotkHit>, Option<String>) {
    (None, Some(note.into()))
}

fn payee_from_opaque(opaque: &str) -> Result<String, OwnerFault> {
    let bytes = hex::decode(opaque.trim()).map_err(|_| OwnerFault::Other)?;
    if bytes.len() != 35 || bytes[0] != 0x58 || bytes[1] != 0x21 {
        return Err(OwnerFault::Other);
    }
    dotk_owner_address(bytes[2], &bytes[3..])
}

async fn fetch_dotk_name(parent: &str) -> Result<serde_json::Value, String> {
    let url = format!("{}/v1/names/{}", dotk_api_base(), encode_segment(parent));
    let client = reqwest::Client::builder()
        .timeout(DOTK_TIMEOUT)
        .build()
        .map_err(|_| "The .k lookup could not be initialized".to_string())?;
    let resp = client
        .get(&url)
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|_| "The .k lookup failed (network error or timeout)".to_string())?;
    let status = resp.status();
    let bytes = resp
        .bytes()
        .await
        .map_err(|_| "The name service returned an unparseable response".to_string())?;
    if bytes.len() > 1_048_576 {
        return Err("The name service returned a response that is too large.".to_string());
    }
    let body: serde_json::Value = serde_json::from_slice(&bytes)
        .map_err(|_| "The name service returned an unparseable response".to_string())?;
    if status.as_u16() == 404 {
        let code = body.get("code").and_then(|v| v.as_str()).unwrap_or("");
        if code == "not_found" {
            return Err("not_found".to_string());
        }
        return Err(format!(
            "The name service returned status {}",
            status.as_u16()
        ));
    }
    if !status.is_success() {
        return Err(format!(
            "The name service returned status {}",
            status.as_u16()
        ));
    }
    Ok(body)
}

fn registry_ok(body: &serde_json::Value) -> Result<(), String> {
    let id = body
        .get("registryCovenantId")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if id.is_empty() {
        return Err("The name service answered without a registry id.".to_string());
    }
    if id.to_ascii_lowercase() != DOTK_REGISTRY_ID {
        return Err(
            "The name service named a different registry. Nothing was resolved.".to_string(),
        );
    }
    Ok(())
}

/// Read-only.k resolution. Successful payees are cached. Failures are not.
async fn resolve_dotk(query: &DotkQuery) -> (Option<DotkHit>, Option<String>) {
    let cache_key = format!("dotk|{}", query.display);
    if let Some(hit) = cache_get(&cache_key) {
        return (
            Some(DotkHit {
                name: query.display.clone(),
                owner: hit.owner,
                kind: query.kind,
                parent: query.parent.clone(),
                label: query.label.clone(),
                entry: query.label.is_some(),
                note: query.label.as_ref().map(|_| {
                    "This address is the parent owner's entry for the label. The chain does not prove that entry.".to_string()
                }),
            }),
            query.label.as_ref().map(|_| {
                "This address is the parent owner's entry for the label. The chain does not prove that entry.".to_string()
            }),
        );
    }

    let body = match fetch_dotk_name(&query.parent).await {
        Ok(v) => v,
        Err(err) if err == "not_found" => {
            return if query.label.is_some() {
                dotk_miss("The parent name is not registered, so this label has no payee.")
            } else {
                dotk_miss("No .k name is registered under that spelling.")
            };
        }
        Err(err) => return dotk_miss(err),
    };
    if let Err(note) = registry_ok(&body) {
        return dotk_miss(note);
    }
    let answered = body.get("name").and_then(|v| v.as_str()).unwrap_or("");
    if answered != query.parent {
        return dotk_miss("The name service answered for a different name.");
    }
    let scheme = body
        .get("ownerType")
        .and_then(|v| v.as_u64())
        .unwrap_or(u64::MAX);
    if scheme > u64::from(u8::MAX) {
        return dotk_miss("The name service did not name an address.");
    }
    let scheme = scheme as u8;
    let owner_hex = body.get("owner").and_then(|v| v.as_str()).unwrap_or("");
    let owner_bytes = match hex::decode(owner_hex) {
        Ok(b) => b,
        Err(_) => return dotk_miss("The name service did not name an address."),
    };
    if scheme == 0x04 {
        return if query.label.is_some() {
            dotk_miss("A covenant holds the parent, so this label has no payee.")
        } else {
            dotk_miss("A covenant holds this name, and it has no address.")
        };
    }
    let derived = match dotk_owner_address(scheme, &owner_bytes) {
        Ok(addr) => addr,
        Err(fault) => return dotk_miss(owner_fault_note(fault, false)),
    };
    if let Some(api_addr) = body.get("address").and_then(|v| v.as_str()) {
        if !api_addr.is_empty() && api_addr != derived {
            return dotk_miss("The name service address does not match the owner payload.");
        }
    }

    if query.label.is_none() {
        let hit = DotkHit {
            name: query.display.clone(),
            owner: derived.clone(),
            kind: "name",
            parent: query.parent.clone(),
            label: None,
            entry: false,
            note: None,
        };
        cache_put(
            cache_key,
            KnsHit {
                name: hit.name.clone(),
                owner: derived,
            },
        );
        return (Some(hit), None);
    }

    let label = query.label.clone().unwrap_or_default();
    let card = match body.get("card") {
        Some(v) if !v.is_null() => v,
        _ => return dotk_miss("The parent has no card, so this label has no payee."),
    };
    let records = match card.get("records").and_then(|v| v.as_object()) {
        Some(map) => map,
        None => {
            return dotk_miss("The parent's card could not be read, so this label has no payee.")
        }
    };
    let key = format!("sub:{label}");
    let value = match records.get(&key) {
        Some(v) => v,
        None => return dotk_miss("The parent's card has no entry for this label."),
    };
    let opaque = value.get("opaque").and_then(|v| v.as_str()).unwrap_or("");
    if opaque.is_empty() {
        return dotk_miss("The label does not name an address.");
    }
    let payee = match payee_from_opaque(opaque) {
        Ok(addr) => addr,
        Err(OwnerFault::Covenant) => {
            return dotk_miss("The label names a covenant, which has no address.");
        }
        Err(fault) => return dotk_miss(owner_fault_note(fault, true)),
    };
    let note = "This address is the parent owner's entry for the label. The chain does not prove that entry.";
    let hit = DotkHit {
        name: query.display.clone(),
        owner: payee.clone(),
        kind: "subname",
        parent: query.parent.clone(),
        label: Some(label),
        entry: true,
        note: Some(note.to_string()),
    };
    cache_put(
        cache_key,
        KnsHit {
            name: hit.name.clone(),
            owner: payee,
        },
    );
    (Some(hit), Some(note.to_string()))
}

fn dotk_json(hit: &DotkHit) -> serde_json::Value {
    json!({
        "name": hit.name,
        "kind": hit.kind,
        "parent": hit.parent,
        "label": hit.label,
        "owner": hit.owner,
        "entry": hit.entry,
    })
}

/// GET /resolve/{query}?network=mainnet|testnet-10|testnet-12  (default mainnet)
/// Returns the exact smart-resolve contract the frontend codes to.
async fn resolve_handler(
    Extension(db): Extension<db::Db>,
    Path(query): Path<String>,
    Query(params): Query<HashMap<String, String>>,
) -> Json<serde_json::Value> {
    let network = normalize_network(params.get("network").map(|s| s.as_str()));
    let trimmed = query.trim().to_string();
    let lc = trimmed.to_lowercase();
    let kind = classify_query(&trimmed);

    // Defaults for the contract; each branch fills what it can.
    let mut resolved = false;
    let mut address: Option<String> = None;
    let mut covenant_id: Option<String> = None;
    let mut network_hint: Option<&'static str> = None;
    let mut kns: Option<serde_json::Value> = None;
    let mut dotk: Option<serde_json::Value> = None;
    let mut note: Option<String> = None;

    match kind {
        QueryKind::Dotk => match parse_dotk(&trimmed) {
            Err(reason) => {
                note = Some(reason.to_string());
            }
            Ok(Some(parsed)) => {
                let (hit, hit_note) = resolve_dotk(&parsed).await;
                match hit {
                    Some(hit) => {
                        resolved = true;
                        address = Some(hit.owner.clone());
                        dotk = Some(dotk_json(&hit));
                        note = hit_note.or(hit.note);
                    }
                    None => {
                        dotk = Some(json!({
                            "name": parsed.display,
                            "kind": parsed.kind,
                            "parent": parsed.parent,
                            "label": parsed.label,
                            "owner": null,
                            "entry": parsed.label.is_some(),
                        }));
                        note = hit_note;
                    }
                }
            }
            Ok(None) => {
                note = Some(DOTK_NOT_A_NAME.to_string());
            }
        },
        QueryKind::Kns => match kns_net_for(&network) {
            Ok(kns_net) => {
                let res = resolve_kns(&lc, kns_net).await;
                match res.hit {
                    Some(hit) => {
                        resolved = true;
                        address = Some(hit.owner.clone());
                        kns = Some(json!({ "name": hit.name, "owner": hit.owner }));
                    }
                    None => {
                        note = res.note;
                    }
                }
            }
            Err(unsupported) => {
                // testnet-12 (or any non-KNS net): honest, fail-closed, no call made.
                note = Some(unsupported.to_string());
            }
        },
        QueryKind::Address => {
            resolved = true;
            address = Some(trimmed.clone());
            network_hint = address_network_hint(&trimmed);
        }
        QueryKind::Txid => {
            // Optionally upgrade to a known covenant. Read-only lookup; matches the
            // idiom in covenant_actions_handler (get_covenant_by_txid locks its own
            // pooled connection). Any error/None simply leaves it classified as a txid,
            // so the handler never panics on a DB hiccup. Kaspa txids are canonical
            // lowercase hex, so look up the lowercased form to rescue an uppercase paste.
            if let Ok(Some(c)) = db::get_covenant_by_txid(&db, &lc).await {
                covenant_id = Some(c.tx_id.clone());
                resolved = true;
                // Surface the covenant's network so callers do not have to guess.
                note = Some(format!("indexed covenant ({})", c.network));
            }
        }
        QueryKind::Keyword => {
            note = Some("free-text keyword; try the /covenants?q= search".to_string());
        }
    }

    // The type string is "covenant" only when we actually matched an indexed covenant
    // (a txid that resolved in the DB); otherwise it is the classified kind.
    let type_str = if covenant_id.is_some() {
        "covenant"
    } else {
        kind.as_str()
    };

    Json(json!({
        "query": query,
        "type": type_str,
        "resolved": resolved,
        "address": address,
        "covenant_id": covenant_id,
        "network": network,
        "network_hint": network_hint,
        "kns": kns,
        "dotk": dotk,
        "note": note,
    }))
}

pub fn resolve_routes() -> Router {
    Router::new().route("/resolve/:query", get(resolve_handler))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_kaspa_address_with_mainnet_hint() {
        assert_eq!(classify_query("kaspa:qpz2abc"), QueryKind::Address);
        assert_eq!(address_network_hint("kaspa:qpz2abc"), Some("mainnet"));
    }

    #[test]
    fn classifies_kaspatest_address_with_testnet_hint() {
        assert_eq!(classify_query("kaspatest:qpz2abc"), QueryKind::Address);
        assert_eq!(address_network_hint("kaspatest:qpz2abc"), Some("testnet"));
    }

    #[test]
    fn address_prefix_is_case_insensitive_and_trimmed() {
        assert_eq!(classify_query("  KASPA:QPZ2  "), QueryKind::Address);
        assert_eq!(
            address_network_hint("  KASPA:QPZ2  ".trim()),
            Some("mainnet")
        );
    }

    #[test]
    fn classifies_64_hex_as_txid() {
        let h = "a".repeat(64);
        assert_eq!(classify_query(&h), QueryKind::Txid);
        // Uppercase hex also counts (we lowercase first).
        assert_eq!(classify_query(&"AB".repeat(32)), QueryKind::Txid);
    }

    #[test]
    fn classifies_colon_id_as_txid() {
        // A covenant id form (txid:vout) contains a colon and is not an address prefix.
        assert_eq!(classify_query("deadbeef:0"), QueryKind::Txid);
    }

    #[test]
    fn classifies_kas_domain_as_kns() {
        assert_eq!(classify_query("binance06.kas"), QueryKind::Kns);
        assert_eq!(classify_query("  Binance06.KAS  "), QueryKind::Kns);
        // A.kas name is not a.k name, even though it contains the letter k.
        assert_eq!(classify_query("alice.kas"), QueryKind::Kns);
        assert!(parse_dotk("alice.kas").unwrap().is_none());
    }

    #[test]
    fn classifies_dotk_names_and_subnames() {
        assert_eq!(classify_query("kaspa.k"), QueryKind::Dotk);
        assert_eq!(classify_query("  Bob.Alice.K  "), QueryKind::Dotk);
        assert_eq!(classify_query(".k"), QueryKind::Keyword);
        assert_eq!(classify_query("alice.k.k"), QueryKind::Dotk);

        let name = parse_dotk("kaspa.k").unwrap().unwrap();
        assert_eq!(name.kind, "name");
        assert_eq!(name.parent, "kaspa");
        assert_eq!(name.label, None);
        assert_eq!(name.display, "kaspa.k");

        let sub = parse_dotk("  Bob.Alice.K  ").unwrap().unwrap();
        assert_eq!(sub.kind, "subname");
        assert_eq!(sub.parent, "alice");
        assert_eq!(sub.label.as_deref(), Some("bob"));
        assert_eq!(sub.display, "bob.alice.k");

        let nested = parse_dotk("dev.team.alice.k").unwrap().unwrap();
        assert_eq!(nested.parent, "alice");
        assert_eq!(nested.label.as_deref(), Some("dev.team"));

        assert_eq!(parse_dotk("alice.k.k").unwrap_err(), DOTK_BAD_PARENT);
        assert_eq!(parse_dotk("-a.k").unwrap_err(), DOTK_NOT_A_NAME);
        assert_eq!(parse_dotk("a-.k").unwrap_err(), DOTK_NOT_A_NAME);
        assert!(parse_dotk(".k").unwrap().is_none());
        assert_eq!(
            parse_dotk(&format!("{}.k", "a".repeat(33))).unwrap_err(),
            DOTK_NOT_A_NAME
        );
        assert_eq!(
            parse_dotk(&format!("{}.alice.k", "b".repeat(65))).unwrap_err(),
            DOTK_BAD_LABEL
        );
    }

    #[test]
    fn dotk_schnorr_owner_encodes_the_live_kaspa_name() {
        let owner = hex::decode("afedc538d90586a465c05d9501a2072e00b1498119090faf7f1b6fa7e86661bc")
            .unwrap();
        let addr = dotk_owner_address(0x00, &owner).unwrap();
        assert_eq!(
            addr,
            "kaspa:qzh7m3fcmyzcdfr9cpwe2qdzquhqpv2fsyvsjra00udklflgvesmcwusm546u"
        );
        let mut opaque = vec![0x58, 0x21, 0x00];
        opaque.extend_from_slice(&owner);
        assert_eq!(payee_from_opaque(&hex::encode(opaque)).unwrap(), addr);
    }

    #[test]
    fn dotk_covenant_owner_has_no_address() {
        let owner = [0x11u8; 32];
        assert!(matches!(
            dotk_owner_address(0x04, &owner),
            Err(OwnerFault::Covenant)
        ));
        assert!(matches!(
            dotk_owner_address(0x00, &[0u8; 32]),
            Err(OwnerFault::Other)
        ));
    }

    #[test]
    fn dotk_base_has_no_version_segment() {
        // Default or DOTK_API_BASE. The version segment is appended by the caller,
        // so the base itself must not already end in /v1.
        let base = dotk_api_base();
        assert!(!base.is_empty());
        assert!(!base.ends_with("/v1"));
        assert!(!base.ends_with('/'));
    }

    #[test]
    fn bare_kas_suffix_is_not_kns() {
        // ".kas" alone (len == 4) is not a domain; falls through to keyword.
        assert_eq!(classify_query(".kas"), QueryKind::Keyword);
    }

    #[test]
    fn classifies_plain_word_as_keyword() {
        assert_eq!(classify_query("chess"), QueryKind::Keyword);
        // 63 or 65 hex chars is NOT a 64-hex txid, and has no colon -> keyword.
        assert_eq!(classify_query(&"a".repeat(63)), QueryKind::Keyword);
        assert_eq!(classify_query(&"a".repeat(65)), QueryKind::Keyword);
        // Non-hex 64-char string is not a txid either.
        assert_eq!(classify_query(&"z".repeat(64)), QueryKind::Keyword);
    }

    /// MAINNET ONLY: mainnet maps, and every other label (including the tn10 segment this
    /// used to serve) errors.
    #[test]
    fn kns_net_mapping_is_mainnet_only() {
        assert_eq!(kns_net_for("mainnet"), Ok("mainnet"));
        for net in ["testnet-10", "tn10", "testnet-12", "dogecoin"] {
            assert!(kns_net_for(net).is_err(), "{net} must not map");
        }
    }

    /// MAINNET ONLY: every ?network= label normalizes to mainnet, including the testnet
    /// labels this used to pass through.
    #[test]
    fn network_normalization_is_mainnet_only() {
        for raw in [
            None,
            Some(""),
            Some("mainnet"),
            Some("testnet-10"),
            Some("tn10"),
            Some("testnet-12"),
            Some("tn12"),
            Some("bogus"),
        ] {
            assert_eq!(normalize_network(raw), "mainnet", "{raw:?} must normalize");
        }
    }

    #[test]
    fn encode_segment_passes_simple_and_escapes_unsafe() {
        assert_eq!(encode_segment("binance06.kas"), "binance06.kas");
        assert_eq!(encode_segment("a-b_c.kas"), "a-b_c.kas");
        // A path separator or space must be percent-encoded, never injected raw.
        assert_eq!(encode_segment("a/b"), "a%2Fb");
        assert_eq!(encode_segment("a b"), "a%20b");
    }
}
