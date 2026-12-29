//! platform.rs: the generic creator platform.
//!
//! Hard rule: pure tools, no templates. Nothing here knows any game, market or event kind.
//! A creator publishes a PROJECT: their own SilverScript contracts (compiled here on the pinned
//! silverc), the root coins they funded from their own wallet, an optional site bundle (their own
//! HTML, CSS and JS, served under a sandboxing CSP), and an optional kind declaration that Explore
//! renders from the creator's declared fields. Every write is signed by the creator's wallet. The
//! server signs nothing, holds no key and moves no coin.
//!
//! Latest coin tracking (gap 8): a client that creates a stateful coin posts a hint (tx id, output
//! index, contract, state). The hint is accepted only when prefix || state || suffix of that
//! contract hashes to a coin that is unspent at that P2SH address on this server's node. The same
//! state also rides in the transaction payload (CVX1, parse_cvx1) so anyone can derive it from
//! chain data without this server.
//!
//! Storage: JSON files under COVEX_PLATFORM_DIR (default /srv/covex/data/platform), atomic writes,
//! plus an append only event log. No DB migration.

use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Path, Query},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Extension, Json, Router,
};
use kaspa_addresses::{Address, Prefix, Version};
use kaspa_wrpc_client::KaspaRpcClient;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::Digest;
use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

const DIR_DEFAULT: &str = "/srv/covex/data/platform";
// Runtime stream: the caps a large event meets. The chain limit is the
// transaction mass, not these numbers; they only keep one record and its indexing bounded.
pub const MAX_CONTRACTS: usize = 32;
pub const MAX_SOURCE_BYTES: usize = 64 * 1024;
pub const MAX_ROOTS: usize = 64;
pub const MAX_FIELDS: usize = 8;
// Runtime stream (G4): heavy multi-page sites. Text and code files up to 4 MB, media, models,
// WebAssembly and other binary data up to 12 MB, video up to 24 MB, 40 MB a site, 1000 files.
/// Per-site cap aligned with the MAX tier wallet allowance (500 MB decimal);
/// actual per-wallet tier quotas (5 / 25 / 125 / 500 MB) are enforced by wallet_storage.
pub const BUNDLE_MAX_TOTAL: usize = 500_000_000;
pub const BUNDLE_MAX_FILE: usize = 16 * 1024 * 1024;
/// Audio, images, fonts, 3D models, WebAssembly and binary data files.
pub const BUNDLE_MAX_MEDIA: usize = 100 * 1024 * 1024;
/// A video file in a site (mp4 or webm) may be larger than any other file.
pub const BUNDLE_MAX_VIDEO: usize = 250 * 1024 * 1024;
/// Every stored version of one event's site together (old versions stay inert on disk).
pub const SITE_VERSIONS_MAX_BYTES: usize = 2 * 1024 * 1024 * 1024;
/// Signed sizes of all uploads held in memory at once (begin to finish).
pub const UPLOADS_MAX_BYTES: usize = 600_000_000;

/// The size limit of one file in a site: video files get the largest, then media and binary data,
/// then text and code.
pub fn file_limit(path: &str) -> usize {
    match content_type(path) {
        Some(c) if c.starts_with("video/") => BUNDLE_MAX_VIDEO,
        Some(c)
            if c.starts_with("text/")
                || c == "application/json"
                || c == "image/svg+xml"
                || c == "model/gltf+json" =>
        {
            BUNDLE_MAX_FILE
        }
        Some(_) => BUNDLE_MAX_MEDIA,
        None => BUNDLE_MAX_FILE,
    }
}

/// "2 MB" or "12 MB" for the file's limit, for plain messages.
pub fn file_limit_text(path: &str) -> String {
    format!("{} MB", file_limit(path) / (1024 * 1024))
}

/// True when the first bytes are those of the video type the extension says (mp4: "ftyp" at byte 4,
/// webm: the EBML header 1A 45 DF A3).
pub fn video_bytes_ok(ct: &str, b: &[u8]) -> bool {
    match ct {
        "video/mp4" => b.len() > 12 && &b[4..8] == b"ftyp",
        "video/webm" => b.len() > 12 && b[..4] == [0x1a, 0x45, 0xdf, 0xa3],
        _ => true,
    }
}

/// True when a binary file starts the way its type says (G4). Text, images Covex served before
/// and plain binary data (.bin, .data) are not checked here. None: fine; Some(name): the type
/// whose header is missing.
pub fn magic_problem(ct: &str, b: &[u8]) -> Option<&'static str> {
    let starts = |m: &[u8]| b.len() >= m.len() && &b[..m.len()] == m;
    let ftyp = b.len() > 12 && &b[4..8] == b"ftyp";
    let ok = match ct {
        "application/wasm" => starts(b"\0asm"),
        "model/gltf-binary" => starts(b"glTF"),
        "image/avif" => ftyp,
        "audio/mp4" => ftyp,
        "audio/ogg" => starts(b"OggS"),
        "audio/flac" => starts(b"fLaC"),
        "audio/aac" => {
            b.len() > 2
                && (b[0] == 0xff && (b[1] & 0xf0) == 0xf0 || starts(b"ADIF") || starts(b"ID3"))
        }
        "font/woff" => starts(b"wOFF"),
        "font/woff2" => starts(b"wOF2"),
        "font/ttf" => starts(&[0, 1, 0, 0]) || starts(b"true"),
        "font/otf" => starts(b"OTTO"),
        "image/ktx2" => starts(&[0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb]),
        "image/x-icon" => starts(&[0, 0, 1, 0]) || starts(&[0x89, b'P', b'N', b'G']),
        _ => return None,
    };
    if ok {
        None
    } else {
        Some(match ct {
            "application/wasm" => "WebAssembly",
            "model/gltf-binary" => "glTF binary (.glb)",
            "image/avif" => "AVIF",
            "audio/mp4" => "M4A",
            "audio/ogg" => "Ogg",
            "audio/flac" => "FLAC",
            "audio/aac" => "AAC",
            "font/woff" => "WOFF",
            "font/woff2" => "WOFF2",
            "font/ttf" => "TrueType",
            "font/otf" => "OpenType",
            "image/ktx2" => "KTX2",
            _ => "icon",
        })
    }
}

/// One media file, with byte ranges: browsers ask for a piece of a video to start and to seek.
pub fn serve_bytes(headers: &axum::http::HeaderMap, bytes: Vec<u8>, ct: &'static str) -> Response {
    let total = bytes.len();
    let range = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| parse_range(v, total));
    let mut r = match range {
        Some(Ok((a, b))) => {
            let mut r = Response::new(Body::from(bytes[a..=b].to_vec()));
            *r.status_mut() = StatusCode::PARTIAL_CONTENT;
            r.headers_mut().insert(
                header::CONTENT_RANGE,
                HeaderValue::from_str(&format!("bytes {a}-{b}/{total}")).unwrap(),
            );
            r
        }
        Some(Err(())) => {
            let mut r = Response::new(Body::empty());
            *r.status_mut() = StatusCode::RANGE_NOT_SATISFIABLE;
            r.headers_mut().insert(
                header::CONTENT_RANGE,
                HeaderValue::from_str(&format!("bytes */{total}")).unwrap(),
            );
            r
        }
        None => Response::new(Body::from(bytes)),
    };
    site_headers(&mut r, ct);
    if ct.starts_with("video/") || ct.starts_with("audio/") {
        r.headers_mut()
            .insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    }
    r
}

/// "bytes=a-b", "bytes=a-" or "bytes=-n" for a body of `total` bytes. None: no range asked (or one
/// kind this does not serve, so the whole file goes out). Err: asked outside the file.
pub fn parse_range(v: &str, total: usize) -> Option<Result<(usize, usize), ()>> {
    let spec = v.trim().strip_prefix("bytes=")?;
    if spec.contains(',') || total == 0 {
        return None;
    }
    let (a, b) = spec.split_once('-')?;
    let (start, end) = if a.is_empty() {
        let n: usize = b.parse().ok()?;
        if n == 0 {
            return Some(Err(()));
        }
        (total.saturating_sub(n), total - 1)
    } else {
        let s: usize = a.parse().ok()?;
        let e = if b.is_empty() {
            total - 1
        } else {
            b.parse::<usize>().ok()?.min(total - 1)
        };
        (s, e)
    };
    if start >= total || start > end {
        return Some(Err(()));
    }
    Some(Ok((start, end)))
}
pub const BUNDLE_MAX_FILES: usize = 1000;
pub const MAX_PROJECTS: usize = 50_000;
// The site policy. Still a sandbox with an opaque origin: no allow-same-origin,
// no popups, no top navigation, so a site never reaches covex.studio cookies, storage, the wallet
// or any key. Added: WebAssembly ('wasm-unsafe-eval', not JS eval) and workers made from blob:
// URLs. connect-src stays 'none' here; a served file gets site_csp_for(), which lets fetch reach
// only that site version's own folder (no other Covex path, no outside network).
pub const SITE_CSP: &str = "sandbox allow-scripts allow-forms allow-pointer-lock; default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'none'; frame-src 'none'; worker-src blob:; child-src blob:; object-src 'none'; manifest-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self' https://covex.studio https://www.covex.studio";

/// The public folders one site version is reached at: the apex and www behind /api, and the API
/// host without it. Each ends in "/" so CSP matches that folder and everything inside it only.
pub fn bundle_bases(id: &str, ver: u64) -> Vec<String> {
    vec![
        format!("https://covex.studio/api/site-bundle/{id}/{ver}/"),
        format!("https://www.covex.studio/api/site-bundle/{id}/{ver}/"),
        format!("https://api.covex.studio/site-bundle/{id}/{ver}/"),
    ]
}

/// SITE_CSP with fetch allowed to the given folders (and to the page's own data: and blob: URLs).
/// Folders must be plain https URLs ending in "/"; anything else leaves connect-src 'none'.
pub fn site_csp_for(bases: &[String]) -> String {
    let ok = !bases.is_empty()
        && bases.iter().all(|b| {
            b.starts_with("https://")
                && b.ends_with('/')
                && b.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b":/._-".contains(&c))
        });
    if !ok {
        return SITE_CSP.to_string();
    }
    SITE_CSP.replace(
        "connect-src 'none'",
        &format!("connect-src {} data: blob:", bases.join(" ")),
    )
}

pub type BoxFut<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

// ── chain reads (behind a trait so tests use a fake) ─────────────────────────
#[derive(Clone, Debug)]
pub struct Coin {
    pub tx_id: String,
    pub index: u32,
    pub amount: u64,
}

pub trait PlatformChain: Send + Sync {
    fn utxos<'a>(&'a self, address: &'a str) -> BoxFut<'a, Result<Vec<Coin>, String>>;
    fn covenant_ids<'a>(
        &'a self,
        address: &'a str,
    ) -> BoxFut<'a, Option<HashMap<(String, u32), String>>>;
}

pub struct NodeReader(pub Arc<KaspaRpcClient>);

impl NodeReader {
    async fn observe(&self, address: &str) -> Result<crate::scale_cache::Utxos, String> {
        // one node read per address per 1.5 s, shared by every request (scale_cache.rs).
        crate::scale_cache::utxos(address, || async {
            use kaspa_rpc_core::api::rpc::RpcApi;
            let addr = Address::try_from(address).map_err(|e| e.to_string())?;
            if !self.0.is_connected() {
                return Err("The Kaspa node is not connected.".to_string());
            }
            let rows = tokio::time::timeout(
                Duration::from_secs(10),
                self.0.get_utxos_by_addresses(vec![addr]),
            )
            .await
            .map_err(|_| "The Kaspa node timed out.".to_string())?
            .map_err(|e| e.to_string())?;
            Ok(rows
                .into_iter()
                .map(crate::scale_cache::ObservedUtxo::from)
                .collect())
        })
        .await
    }
}

impl PlatformChain for NodeReader {
    fn utxos<'a>(&'a self, address: &'a str) -> BoxFut<'a, Result<Vec<Coin>, String>> {
        Box::pin(async move {
            let observations = self.observe(address).await?;
            Ok(observations
                .iter()
                .map(|u| Coin {
                    tx_id: u.tx_id.clone(),
                    index: u.index,
                    amount: u.amount,
                })
                .collect())
        })
    }
    fn covenant_ids<'a>(
        &'a self,
        address: &'a str,
    ) -> BoxFut<'a, Option<HashMap<(String, u32), String>>> {
        Box::pin(async move {
            let lines = crate::broadcast::covenant_id_lines(address).await?;
            Some(parse_covenant_lines(&lines))
        })
    }
}

pub fn parse_covenant_lines(lines: &str) -> HashMap<(String, u32), String> {
    let mut out = HashMap::new();
    for line in lines.lines() {
        let p: Vec<&str> = line.split_whitespace().collect();
        if p.len() < 3 || p.len() > 4 {
            continue;
        }
        if let (Some(i), true, true) = (p[1].parse::<u32>().ok(), is_hex64(p[0]), is_hex64(p[2])) {
            out.insert((p[0].to_ascii_lowercase(), i), p[2].to_ascii_lowercase());
        }
    }
    out
}

// ── small helpers ────────────────────────────────────────────────────────────
pub fn is_hex64(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}
fn hex_clean(s: &str) -> String {
    s.trim().trim_start_matches("0x").to_ascii_lowercase()
}
fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}
pub fn sha256_hex(b: &[u8]) -> String {
    hex::encode(sha2::Sha256::digest(b))
}
pub fn blake2b32(b: &[u8]) -> [u8; 32] {
    let h = blake2b_simd::Params::new().hash_length(32).hash(b);
    let mut o = [0u8; 32];
    o.copy_from_slice(h.as_bytes());
    o
}
pub fn p2sh_address(redeem: &[u8]) -> String {
    Address::new(Prefix::Mainnet, Version::ScriptHash, &blake2b32(redeem)).to_string()
}
fn bad(code: StatusCode, err: &str, msg: impl Into<String>) -> Response {
    (
        code,
        Json(json!({ "ok": false, "error": err, "message": msg.into() })),
    )
        .into_response()
}
/// Plain text: no control characters, no em or en dashes (copy rule), capped and trimmed.
pub fn clean_text(v: &Value, max: usize) -> String {
    let s: String = v
        .as_str()
        .unwrap_or("")
        .chars()
        .filter(|c| !c.is_control() || *c == '\n')
        .map(|c| {
            if c == '\u{2013}' || c == '\u{2014}' {
                ','
            } else {
                c
            }
        })
        .collect();
    s.trim().chars().take(max).collect()
}
fn xonly_of_address(addr: &str) -> Option<String> {
    let a = Address::try_from(addr.trim()).ok()?;
    (a.version == Version::PubKey && a.payload.len() == 32)
        .then(|| hex::encode(a.payload.as_slice()))
}

/// The platform data folder, for modules that keep their own files beside the stores.
pub fn data_dir() -> String {
    dir()
}
/// The stored project of an event, by its id.
pub fn project_json(id: &str) -> Option<Value> {
    load_arc("projects").get(&hex_clean(id)).cloned()
}
/// Every followed coin row of one event.
pub fn event_coin_rows(pid: &str) -> Vec<Value> {
    load_arc("coins")
        .values()
        .filter(|c| c["project_id"].as_str() == Some(pid))
        .cloned()
        .collect()
}

fn dir() -> String {
    std::env::var("COVEX_PLATFORM_DIR").unwrap_or_else(|_| DIR_DEFAULT.to_string())
}
fn lock() -> &'static tokio::sync::Mutex<()> {
    static L: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();
    L.get_or_init(|| tokio::sync::Mutex::new(()))
}
fn load(name: &str) -> BTreeMap<String, Value> {
    (*crate::scale_cache::store(&format!("{}/{name}.json", dir()))).clone()
}
/// the parsed store, shared until the next write (no copy).
fn load_arc(name: &str) -> Arc<BTreeMap<String, Value>> {
    crate::scale_cache::store(&format!("{}/{name}.json", dir()))
}
fn save(name: &str, map: &BTreeMap<String, Value>, event: &Value) -> Result<(), String> {
    let d = dir();
    std::fs::create_dir_all(&d).map_err(|e| format!("platform store: {e}"))?;
    let tmp = format!("{d}/{name}.json.tmp");
    std::fs::write(&tmp, serde_json::to_vec(map).map_err(|e| e.to_string())?)
        .map_err(|e| format!("platform store: {e}"))?;
    std::fs::rename(&tmp, format!("{d}/{name}.json"))
        .map_err(|e| format!("platform store: {e}"))?;
    crate::scale_cache::bump(); // cached chain reads made before this write are read again
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(format!("{d}/events.jsonl"))
    {
        let _ = writeln!(f, "{}", event);
    }
    Ok(())
}

// ── signed writes ────────────────────────────────────────────────────────────
/// The message a creator signs in Covex Wallet for one write. `digest` is the sha256 of the
/// normalized body the server will store, so the signature covers exactly what is kept.
pub fn write_message(purpose: &str, target: &str, digest: &str, nonce: &str) -> String {
    format!("Covex creator platform\npurpose: {purpose}\ntarget: {target}\ndigest: {digest}\nnonce: {nonce}")
}

#[derive(Deserialize)]
struct ChallengeQuery {
    purpose: String,
    target: String,
    digest: String,
}

async fn challenge_handler(Query(q): Query<ChallengeQuery>) -> Response {
    let purpose = q.purpose.trim();
    if purpose == "unlist" {
        return unlist_gone();
    }
    // the creator takes an event off Explore (hide) or puts it back (show).
    if purpose == "hide" || purpose == "show" {
        let target = hex_clean(&q.target);
        let digest = hex_clean(&q.digest);
        if !is_hex64(&target) || !is_hex64(&digest) {
            return bad(StatusCode::BAD_REQUEST, "bad_target", "target is the 64 hex event id, digest is the 64 hex digest of the record it signed last");
        }
        let nonce = uuid::Uuid::new_v4().to_string();
        crate::record_ownership_nonce(&nonce, &format!("platform:{purpose}:{target}:{digest}"));
        return Json(json!({ "ok": true, "nonce": nonce, "message": write_message(purpose, &target, &digest, &nonce), "ttl_secs": 300 })).into_response();
    }
    if purpose != "project" {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_purpose",
            "purpose is project: an event deploys in one signed step",
        );
    }
    let target = hex_clean(&q.target);
    let digest = hex_clean(&q.digest);
    if !(target == "new" || is_hex64(&target)) || !is_hex64(&digest) {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_target",
            "target is new or a 64 hex project id, digest is 64 hex",
        );
    }
    let nonce = uuid::Uuid::new_v4().to_string();
    crate::record_ownership_nonce(&nonce, &format!("platform:{purpose}:{target}:{digest}"));
    Json(json!({ "ok": true, "nonce": nonce, "message": write_message(purpose, &target, &digest, &nonce), "ttl_secs": 300 })).into_response()
}

fn check_signed(
    purpose: &str,
    target: &str,
    digest: &str,
    signer: &str,
    signature: &str,
    nonce: &str,
) -> Result<(), Box<Response>> {
    match crate::kaspa_msg::verify_message(
        signer,
        &write_message(purpose, target, digest, nonce),
        signature,
    ) {
        Ok(true) => {}
        _ => {
            return Err(Box::new(bad(
                StatusCode::FORBIDDEN,
                "bad_signature",
                "The signature does not match this wallet and this content.",
            )))
        }
    }
    if !crate::consume_ownership_nonce(nonce, &format!("platform:{purpose}:{target}:{digest}")) {
        return Err(Box::new(bad(
            StatusCode::FORBIDDEN,
            "stale_challenge",
            "This challenge expired or was already used. Sign again.",
        )));
    }
    Ok(())
}

// ── project records ──────────────────────────────────────────────────────────
pub const FORMATS: [&str; 7] = ["kas", "int", "daa", "duration_daa", "hex", "text", "enum"];

fn slug_ok(s: &str) -> bool {
    (3..=40).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !s.starts_with('-')
        && !s.ends_with('-')
}
fn name_ok(s: &str) -> bool {
    !s.is_empty() && s.len() <= 48 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

/// The part of a record the creator writes, normalized. Unknown keys are dropped. Compiles nothing.
pub fn normalize_record(raw: &Value) -> Result<Value, String> {
    let name = clean_text(&raw["name"], 80);
    if name.is_empty() {
        return Err("Give the project a name.".into());
    }
    let contracts_in = raw["contracts"].as_array().cloned().unwrap_or_default();
    if contracts_in.is_empty() || contracts_in.len() > MAX_CONTRACTS {
        return Err(format!("A project has 1 to {MAX_CONTRACTS} contracts."));
    }
    let mut contracts = vec![];
    let mut names = std::collections::HashSet::new();
    for c in &contracts_in {
        let n = c["name"].as_str().unwrap_or("").trim().to_string();
        if !name_ok(&n) || !names.insert(n.clone()) {
            return Err("Each contract needs a unique name of letters, digits and underscores (48 at most).".into());
        }
        let src = c["source"].as_str().unwrap_or("");
        if src.trim().is_empty() || src.len() > MAX_SOURCE_BYTES {
            return Err(format!("The source of {n} is empty or larger than 64 KB."));
        }
        let args = c.get("ctor_args").cloned().unwrap_or(json!([]));
        if !args.is_array() || args.as_array().map(|a| a.len()).unwrap_or(0) > 64 {
            return Err(format!("The constructor values of {n} must be a list."));
        }
        let mut row = json!({ "name": n, "source": src, "ctor_args": args });
        // A companion contract: its coins are made by another contract of the event and carry that
        // contract's covenant id (or point at it). It is compiled and shown with the event, and its
        // compiled code is served to the event's site, but Covex never follows, lists or roots its
        // coins. Kept only when set, so other records normalize exactly as before.
        let of = c["companion_of"].as_str().unwrap_or("").trim().to_string();
        if !of.is_empty() {
            row["companion_of"] = json!(of);
        }
        contracts.push(row);
    }
    let companions: std::collections::HashSet<String> = contracts
        .iter()
        .filter(|c| c.get("companion_of").is_some())
        .filter_map(|c| c["name"].as_str().map(String::from))
        .collect();
    for c in &contracts {
        if let Some(of) = c["companion_of"].as_str() {
            let n = c["name"].as_str().unwrap_or("");
            if of == n || !names.contains(of) || companions.contains(of) {
                return Err(format!("{n} is a companion of {of}, which must be another contract of the event that is not a companion itself."));
            }
        }
    }
    // Roots, the kind, the fee vault and steps name only contracts whose coins Covex follows.
    let names: std::collections::HashSet<String> = names.difference(&companions).cloned().collect();
    if names.is_empty() {
        return Err("At least one contract of the event holds its own coins, so not every contract can be a companion.".into());
    }
    let roots_in = raw["roots"].as_array().cloned().unwrap_or_default();
    if roots_in.is_empty() || roots_in.len() > MAX_ROOTS {
        return Err(format!(
            "A project has 1 to {MAX_ROOTS} root coins you funded."
        ));
    }
    let mut roots = vec![];
    for r in &roots_in {
        let contract = r["contract"].as_str().unwrap_or("").to_string();
        if !names.contains(&contract) {
            return Err(if companions.contains(&contract) {
                format!("{contract} is a companion contract, so it has no root coin of its own.")
            } else {
                "Each root names one of the project's contracts.".into()
            });
        }
        let txid = hex_clean(r["txid"].as_str().unwrap_or(""));
        let cid = hex_clean(r["covenant_id"].as_str().unwrap_or(""));
        let index = r["index"].as_u64().unwrap_or(u64::MAX);
        // A root is a covenant coin (with its covenant id) or a plain script coin (no covenant id,
        // claimed by the wallet that signs). Either way the server checks the coin on the node.
        if !is_hex64(&txid) || !(cid.is_empty() || is_hex64(&cid)) || index > 65535 {
            return Err("Each root needs its funding transaction id, output index and, for a covenant coin, its covenant id.".into());
        }
        // A root may be a covenant's current coin rather than its first one: then the creator
        // gives the coin's state and the server checks that exact coin on the node.
        let state_hex = hex_clean(r["state_hex"].as_str().unwrap_or(""));
        if !state_hex.len().is_multiple_of(2)
            || state_hex.len() > 16384
            || !state_hex.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("A root's state is even hex.".into());
        }
        let mut row =
            json!({ "contract": contract, "txid": txid, "index": index, "covenant_id": cid });
        if !state_hex.is_empty() {
            row["state_hex"] = json!(state_hex);
        }
        roots.push(row);
    }
    let kind = if raw["kind"].is_object() {
        Some(normalize_kind(&raw["kind"], &names)?)
    } else {
        None
    };
    let fee_vault = if raw["fee_vault"].is_object() {
        let c = raw["fee_vault"]["contract"]
            .as_str()
            .unwrap_or("")
            .to_string();
        let cid = hex_clean(raw["fee_vault"]["covenant_id"].as_str().unwrap_or(""));
        if !names.contains(&c) || !(cid.is_empty() || is_hex64(&cid)) {
            return Err("The fee vault names one of the project's contracts.".into());
        }
        Some(json!({ "contract": c, "covenant_id": cid }))
    } else {
        None
    };
    let steps = normalize_steps(&raw["steps"], &names)?;
    let attesters = normalize_attesters(&raw["attesters"])?;
    let ui = normalize_ui(&raw["ui"])?;
    let cover = normalize_cover(&raw["cover"])?;
    // //the creator's card. Kept only when given, so a record without one
    // normalizes (and digests) exactly as before.
    let card = normalize_card(&raw["card"])?;
    let mut out = json!({
        "name": name,
        "summary": clean_text(&raw["summary"], 280),
        // Every deployed event joins the one list. A creator cannot hide, pin or
        // place it; listed_now only waits for the deployed UI to pass review.
        "listed": true,
        "contracts": contracts,
        "roots": roots,
        "kind": kind,
        "fee_vault": fee_vault,
        "steps": steps,
        "attesters": attesters,
        "ui": ui,
        "cover": cover,
    });
    if let Some(v) = card["video"].as_str() {
        if ui["files"].get(v).is_none() {
            return Err(format!(
                "The cover video {v} is not one of the site files. Add it to the site first."
            ));
        }
    }
    if !card.is_null() {
        out["card"] = card;
    }
    Ok(out)
}

/// The event's UI and site: the creator's own files, declared in the signed record as an entry and
/// each file's size and sha256, so the one deploy signature covers the covenant, the UI and the
/// listing together. The files follow right after the deploy and must match exactly.
pub fn normalize_ui(raw: &Value) -> Result<Value, String> {
    if !raw.is_object() {
        return Err("An event deploys with its UI: pick the UI and site files in Studio.".into());
    }
    let entry = raw["entry"]
        .as_str()
        .unwrap_or("index.html")
        .trim()
        .to_string();
    let meta = check_meta(&entry, &raw["files"])?;
    let files: serde_json::Map<String, Value> = meta
        .iter()
        .map(|(p, (n, h))| (p.clone(), json!({ "size": n, "sha256": h })))
        .collect();
    Ok(json!({ "entry": entry, "files": files, "digest": manifest_digest_meta(&entry, &meta) }))
}

/// The optional card image, declared by its sha256 and type in the signed record.
pub fn normalize_cover(raw: &Value) -> Result<Value, String> {
    if raw.is_null() {
        return Ok(Value::Null);
    }
    let sha = hex_clean(raw["sha256"].as_str().unwrap_or(""));
    let t = raw["type"].as_str().unwrap_or("").trim().to_string();
    let size = raw["size"].as_u64().unwrap_or(0) as usize;
    let max = if t == "image/svg+xml" {
        SVG_COVER_MAX_BYTES
    } else {
        COVER_MAX_BYTES
    };
    if !is_hex64(&sha) || !COVER_TYPES.contains(&t.as_str()) || size == 0 || size > max {
        return Err(format!("The card image is a PNG, JPEG, WebP or GIF of at most {} KB, or a moving SVG of at most {} KB.", COVER_MAX_BYTES / 1024, SVG_COVER_MAX_BYTES / 1024));
    }
    Ok(json!({ "sha256": sha, "type": t, "size": size }))
}

pub fn normalize_kind(
    k: &Value,
    names: &std::collections::HashSet<String>,
) -> Result<Value, String> {
    let slug = k["slug"].as_str().unwrap_or("").trim().to_string();
    if !slug_ok(&slug) {
        return Err(
            "The kind needs a short name of 3 to 40 lowercase letters, digits and hyphens.".into(),
        );
    }
    let title = clean_text(&k["title"], 60);
    if title.is_empty() {
        return Err("The kind needs a title.".into());
    }
    let instance = k["instance"].as_str().unwrap_or("").to_string();
    if !names.contains(&instance) {
        return Err("The kind's instances must be coins of one of the project's contracts.".into());
    }
    let mut fields = vec![];
    for f in k["fields"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .take(MAX_FIELDS)
    {
        let key = f["key"].as_str().unwrap_or("").to_string();
        let from = f["from"].as_str().unwrap_or("").to_string();
        let format = f["format"].as_str().unwrap_or("text").to_string();
        if !name_ok(&key)
            || !(from == "value"
                || from == "age_daa"
                || from.strip_prefix("state:").map(name_ok).unwrap_or(false))
            || !FORMATS.contains(&format.as_str())
        {
            return Err("Each field needs a key, a source (value, age_daa or state:<field>) and a known format.".into());
        }
        let mut row = json!({ "key": key, "label": clean_text(&f["label"], 40), "from": from, "format": format });
        if format == "enum" {
            let mut m = serde_json::Map::new();
            for (ek, ev) in f["enum"]
                .as_object()
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .take(16)
            {
                if ek.len() <= 20 && ek.parse::<i64>().is_ok() {
                    m.insert(ek, json!(clean_text(&ev, 40)));
                }
            }
            row["enum"] = Value::Object(m);
        }
        fields.push(row);
    }
    let phases = if k["phases"].is_object() {
        let field = k["phases"]["field"].as_str().unwrap_or("").to_string();
        if !field.strip_prefix("state:").map(name_ok).unwrap_or(false) {
            return Err("Phases read one state field (state:<field>).".into());
        }
        let list = |n: &str| -> Value {
            json!(k["phases"][n]
                .as_array()
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .filter_map(|v| v.as_i64())
                .take(16)
                .collect::<Vec<_>>())
        };
        Some(
            json!({ "field": field, "open": list("open"), "live": list("live"), "done": list("done") }),
        )
    } else {
        None
    };
    Ok(
        json!({ "slug": slug, "title": title, "instance": instance, "fields": fields, "phases": phases, "action": clean_text(&k["action"], 40) }),
    )
}

// ── steps anyone can run (keeper rules) ──────────────────────────────────────
// A creator may declare, for an entry with no signature, when it is due and what outputs it must
// have. Rules are plain data: expressions over value, fee, tip_daa, coin_daa and state.<field>.
// The server only checks their shape; the covenant script is the only judge of a spend.
pub const MAX_STEPS: usize = 64;
const STEP_OPS: [&str; 6] = ["==", "!=", ">=", "<=", ">", "<"];

/// Syntax check of one rule expression (same grammar as keeper.js).
pub fn expr_ok(src: &str) -> bool {
    if src.trim().is_empty() || src.len() > 160 {
        return false;
    }
    #[derive(PartialEq, Clone)]
    enum T {
        N,
        Id,
        Fun,
        Op(char),
    }
    let b = src.as_bytes();
    let mut t = vec![];
    let mut i = 0;
    while i < b.len() {
        let c = b[i];
        if c.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if c.is_ascii_digit() {
            let st = i;
            while i < b.len() && b[i].is_ascii_digit() {
                i += 1;
            }
            if i - st > 19 {
                return false;
            }
            t.push(T::N);
            continue;
        }
        if c.is_ascii_alphabetic() || c == b'_' {
            let st = i;
            while i < b.len() && (b[i].is_ascii_alphanumeric() || b[i] == b'_' || b[i] == b'.') {
                i += 1;
            }
            let w = &src[st..i];
            match w {
                "value" | "fee" | "tip_daa" | "coin_daa" => t.push(T::Id),
                "min" | "max" => t.push(T::Fun),
                _ => match w.strip_prefix("state.") {
                    Some(f) if name_ok(f) && !f.contains('.') => t.push(T::Id),
                    _ => return false,
                },
            }
            continue;
        }
        if b"+-*/%(),".contains(&c) {
            t.push(T::Op(c as char));
            i += 1;
            continue;
        }
        return false;
    }
    fn sum(t: &[T], i: &mut usize, d: u32) -> bool {
        if d > 32 || !prod(t, i, d) {
            return false;
        }
        while matches!(t.get(*i), Some(T::Op('+')) | Some(T::Op('-'))) {
            *i += 1;
            if !prod(t, i, d) {
                return false;
            }
        }
        true
    }
    fn prod(t: &[T], i: &mut usize, d: u32) -> bool {
        if !atom(t, i, d) {
            return false;
        }
        while matches!(
            t.get(*i),
            Some(T::Op('*')) | Some(T::Op('/')) | Some(T::Op('%'))
        ) {
            *i += 1;
            if !atom(t, i, d) {
                return false;
            }
        }
        true
    }
    fn atom(t: &[T], i: &mut usize, d: u32) -> bool {
        let k = t.get(*i).cloned();
        *i += 1;
        match k {
            Some(T::N) | Some(T::Id) => true,
            Some(T::Op('-')) => atom(t, i, d + 1),
            Some(T::Op('(')) => {
                let ok = sum(t, i, d + 1);
                let close = t.get(*i) == Some(&T::Op(')'));
                *i += 1;
                ok && close
            }
            Some(T::Fun) => {
                if t.get(*i) != Some(&T::Op('(')) {
                    return false;
                }
                *i += 1;
                if !sum(t, i, d + 1) || t.get(*i) != Some(&T::Op(',')) {
                    return false;
                }
                *i += 1;
                if !sum(t, i, d + 1) || t.get(*i) != Some(&T::Op(')')) {
                    return false;
                }
                *i += 1;
                true
            }
            _ => false,
        }
    }
    let mut i = 0;
    sum(&t, &mut i, 0) && i == t.len()
}

fn hex_or_state(a: &str) -> bool {
    (a.len().is_multiple_of(2)
        && a.len() <= 520
        && a.bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)))
        || a.strip_prefix("state.").map(name_ok).unwrap_or(false)
}

/// Shape of the declared steps. Entry facts are checked after compiling (check_steps).
pub fn normalize_steps(
    raw: &Value,
    names: &std::collections::HashSet<String>,
) -> Result<Vec<Value>, String> {
    if !raw.is_null() && !raw.is_array() {
        return Err("Supply steps as an array.".into());
    }
    let list = raw.as_array().map(Vec::as_slice).unwrap_or_default();
    if list.len() > MAX_STEPS {
        return Err(format!("A project declares at most {MAX_STEPS} steps."));
    }
    let mut out = vec![];
    for r in list {
        let contract = r["contract"].as_str().unwrap_or("").to_string();
        let entry = r["entry"].as_str().unwrap_or("").to_string();
        if !names.contains(&contract) || !name_ok(&entry) {
            return Err(
                "Each step names one of the project contracts and one of its entries.".into(),
            );
        }
        // Never shorten a spending rule. Even one dropped condition or output changes its meaning.
        for (field, limit) in [("args", 16), ("when", 8), ("outputs", 8)] {
            if let Some(items) = r.get(field) {
                if !matches!(items.as_array(), Some(v) if v.len() <= limit) {
                    return Err(format!(
                        "Step {entry} needs an array of at most {limit} items for {field}."
                    ));
                }
            }
        }
        let args = r["args"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|a| {
                a.as_str()
                    .map(String::from)
                    .ok_or("Step arguments must be text.")
            })
            .collect::<Result<Vec<_>, _>>()?;
        if args.iter().any(|a| !(expr_ok(a) || hex_or_state(a))) {
            return Err(format!(
                "A value for {entry} is not a rule expression or hex."
            ));
        }
        let mut when = vec![];
        for w in r["when"].as_array().into_iter().flatten() {
            let (l, op, rt) = (
                w["left"].as_str().unwrap_or(""),
                w["op"].as_str().unwrap_or(""),
                w["right"].as_str().unwrap_or(""),
            );
            if !expr_ok(l) || !expr_ok(rt) || !STEP_OPS.contains(&op) {
                return Err(
                    "A step condition compares two rule expressions with ==, !=, >=, <=, > or <."
                        .into(),
                );
            }
            when.push(json!({ "left": l, "op": op, "right": rt }));
        }
        if when.is_empty() {
            return Err("A step needs at least one condition.".into());
        }
        let mut outputs = vec![];
        for o in r["outputs"].as_array().into_iter().flatten() {
            let to = o["to"].as_str().unwrap_or("");
            let to_ok = to == "self"
                || to.strip_prefix("state.").map(name_ok).unwrap_or(false)
                || to.strip_prefix("key:").map(is_hex64).unwrap_or(false)
                || to
                    .strip_prefix("script:")
                    .map(|h| {
                        !h.is_empty()
                            && h.len() <= 200
                            && h.len() % 2 == 0
                            && h.bytes()
                                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
                    })
                    .unwrap_or(false);
            let value = o["value"].as_str().unwrap_or("");
            if !to_ok || !expr_ok(value) {
                return Err("A step output goes to self, state.<key field>, key:<hex> or script:<hex>, with a rule expression for its value.".into());
            }
            let mut row = json!({ "to": to, "value": value });
            if to == "self" {
                let mut st = serde_json::Map::new();
                if let Some(state) = o.get("state") {
                    if !matches!(state.as_object(), Some(d) if d.len() <= 32) {
                        return Err("An output updates at most 32 named state fields.".into());
                    }
                }
                for (k, v) in o["state"].as_object().cloned().unwrap_or_default() {
                    let v = v.as_str().unwrap_or("").to_string();
                    if !name_ok(&k) || !expr_ok(&v) {
                        return Err(
                            "A step's new state sets named fields to rule expressions.".into()
                        );
                    }
                    st.insert(k, json!(v));
                }
                row["state"] = Value::Object(st);
            }
            if to != "self"
                && o.get("state")
                    .is_some_and(|s| !s.as_object().is_some_and(|v| v.is_empty()))
            {
                return Err("Only a successor output can update state.".into());
            }
            outputs.push(row);
        }
        if outputs.is_empty() {
            return Err("A step needs at least one output.".into());
        }
        let budget = r["budget"].as_u64().unwrap_or(0);
        let fee = match r.get("fee") {
            None => "0".to_string(),
            Some(value) => value
                .as_str()
                .map(String::from)
                .or_else(|| value.as_u64().map(|v| v.to_string()))
                .ok_or("A step fee must be a whole number of sompi.")?,
        };
        if !(1..=2000).contains(&budget)
            || fee.is_empty()
            || fee.len() > 12
            || !fee.bytes().all(|c| c.is_ascii_digit())
        {
            return Err(
                "A step needs a compute budget from 1 to 2000 and a whole sompi fee.".into(),
            );
        }
        let label = {
            let l = clean_text(&r["label"], 40);
            if l.is_empty() {
                entry.clone()
            } else {
                l
            }
        };
        let mut row = json!({ "label": label, "contract": contract, "entry": entry, "args": args, "when": when, "outputs": outputs, "budget": budget, "fee": fee });
        if r.get("lock_time").is_some_and(|lt| !lt.is_string()) {
            return Err("Supply the step lock time as a rule expression.".into());
        }
        if let Some(lt) = r["lock_time"].as_str().filter(|s| !s.is_empty()) {
            if !expr_ok(lt) {
                return Err("A step lock time is a rule expression.".into());
            }
            row["lock_time"] = json!(lt);
        }
        out.push(row);
    }
    Ok(out)
}

/// After compiling: every step entry exists, takes the declared number of values, and asks for no signature.
pub fn check_steps(rec: &Value, compiled: &Value) -> Result<(), String> {
    for s in rec["steps"].as_array().cloned().unwrap_or_default() {
        let (c, e) = (
            s["contract"].as_str().unwrap_or(""),
            s["entry"].as_str().unwrap_or(""),
        );
        let ent = &compiled[c]["entries"][e];
        if !ent.is_object() {
            return Err(format!("{c} has no entry {e}."));
        }
        let params = ent["params"].as_array().cloned().unwrap_or_default();
        if params.iter().any(|p| {
            matches!(
                p["type"]["kind"].as_str(),
                Some("sig") | Some("datasig") | Some("pubkey_sig")
            )
        }) {
            return Err(format!(
                "{e} needs a signature, so it cannot be a step anyone runs."
            ));
        }
        if params.len() != s["args"].as_array().map(|a| a.len()).unwrap_or(0) {
            return Err(format!("{e} takes {} values.", params.len()));
        }
    }
    Ok(())
}

// ── signed data from attesters (gap 6) ───────────────────────────────────────
// A creator may declare attesters their contracts trust: an x-only key, the hash the key signs
// (blake2b-256 or sha256 of the message bytes, BIP340 Schnorr), and optionally a public https
// source with the JSON paths where its items, messages and signatures sit, a message prefix and a
// field separator. On chain a contract checks the same thing with checkMsgSig(sig, blake2b(message),
// pubkey(key)) or sha256. Covex knows no attester: the server only fetches the declared source,
// keeps the items whose signature checks against the declared key, and returns them.
pub const MAX_ATTESTERS: usize = 8;
const FEED_MAX_BYTES: usize = 2 * 1024 * 1024;
const ATTEST_MAX_ITEMS: usize = 200;
pub const ATTEST_HASHES: [&str; 2] = ["blake2b256", "sha256"];

pub fn attest_digest_with(hash: &str, message: &[u8]) -> [u8; 32] {
    let mut out = [0u8; 32];
    if hash == "sha256" {
        use sha2::Digest;
        out.copy_from_slice(&sha2::Sha256::digest(message));
    } else {
        out.copy_from_slice(
            blake2b_simd::Params::new()
                .hash_length(32)
                .hash(message)
                .as_bytes(),
        );
    }
    out
}

/// True when `sig_hex` is a BIP340 signature by `pubkey_hex` over the declared hash of the message.
pub fn attest_ok_with(hash: &str, message: &[u8], sig_hex: &str, pubkey_hex: &str) -> bool {
    let (Ok(sig), Ok(pk)) = (hex::decode(sig_hex.trim()), hex::decode(pubkey_hex.trim())) else {
        return false;
    };
    let (Ok(sig), Ok(pk)) = (
        secp256k1::schnorr::Signature::from_slice(&sig),
        secp256k1::XOnlyPublicKey::from_slice(&pk),
    ) else {
        return false;
    };
    let msg = secp256k1::Message::from_digest(attest_digest_with(hash, message));
    secp256k1::SECP256K1.verify_schnorr(&sig, &msg, &pk).is_ok()
}

#[cfg(test)]
pub fn attest_ok(message: &str, sig_hex: &str, pubkey_hex: &str) -> bool {
    attest_ok_with("blake2b256", message.as_bytes(), sig_hex, pubkey_hex)
}

fn feed_url_ok(u: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(u) else {
        return false;
    };
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().map(|p| p == 443).unwrap_or(true)
        && url
            .host_str()
            .map(|h| {
                h.contains('.')
                    && h.parse::<std::net::IpAddr>().is_err()
                    && !h.ends_with(".local")
                    && !h.ends_with(".internal")
                    && !h.eq_ignore_ascii_case("localhost")
            })
            .unwrap_or(false)
        && u.len() <= 300
}

/// A dotted JSON path: names and array indexes, up to 8 parts, each 1 to 40 of [A-Za-z0-9_-].
fn json_path_ok(p: &str) -> bool {
    p.is_empty()
        || (p.len() <= 200
            && p.split('.').count() <= 8
            && p.split('.').all(|s| {
                (1..=40).contains(&s.len())
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            }))
}

fn json_at<'a>(v: &'a Value, path: &str) -> Option<&'a Value> {
    if path.is_empty() {
        return Some(v);
    }
    let mut cur = v;
    for part in path.split('.') {
        cur = match cur {
            Value::Object(m) => m.get(part)?,
            Value::Array(a) => a.get(part.parse::<usize>().ok()?)?,
            _ => return None,
        };
    }
    Some(cur)
}

/// A batch leaf: H(leaf_tag || message bytes) with the declared hash and tag.
pub fn batch_leaf(hash: &str, leaf_tag: &[u8], message: &[u8]) -> [u8; 32] {
    attest_digest_with(hash, &[leaf_tag, message].concat())
}

/// Folds a leaf up a proof: each step H(node_tag || left || right). A step is a 32 byte hex string
/// (its side then comes from bit n of the leaf index) or an object { hash, side: left | right }.
pub fn batch_fold(
    hash: &str,
    node_tag: &[u8],
    leaf: [u8; 32],
    proof: &[Value],
    index: Option<u64>,
) -> Option<[u8; 32]> {
    if proof.len() > 32 {
        return None;
    }
    let mut cur = leaf;
    for (n, step) in proof.iter().enumerate() {
        let (h, left) = match step {
            Value::String(h) => (h.as_str(), (index? >> n) & 1 == 1),
            Value::Object(o) => {
                let side = o
                    .get("side")
                    .or_else(|| o.get("position"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let left = match side.to_ascii_lowercase().as_str() {
                    "left" | "l" => true,
                    "right" | "r" => false,
                    _ => return None,
                };
                (o.get("hash").and_then(|v| v.as_str())?, left)
            }
            _ => return None,
        };
        let sib = hex::decode(h.trim()).ok().filter(|b| b.len() == 32)?;
        let body = if left {
            [node_tag, &sib[..], &cur[..]].concat()
        } else {
            [node_tag, &cur[..], &sib[..]].concat()
        };
        cur = attest_digest_with(hash, &body);
    }
    Some(cur)
}

/// The batch check of one item: the leaf folds to the declared root and the root carries a BIP340
/// signature by the key (over the root itself, or over the declared hash of the root bytes).
/// Paths are read in the item first, then in the whole document.
pub fn batch_ok(doc: &Value, row: &Value, a: &Value, msg: &str) -> Option<Value> {
    let b = a.get("batch")?;
    let hash = a["hash"].as_str().unwrap_or("blake2b256");
    let at = |p: &str| -> Option<Value> {
        if p.is_empty() {
            return None;
        }
        json_at(row, p).or_else(|| json_at(doc, p)).cloned()
    };
    let proof = at(b["proof_field"].as_str().unwrap_or(""))?;
    let proof = proof.as_array()?;
    let index = at(b["index_field"].as_str().unwrap_or("")).and_then(|v| v.as_u64());
    let root_hex = at(b["root_field"].as_str().unwrap_or(""))?
        .as_str()?
        .trim()
        .to_ascii_lowercase();
    let root = hex::decode(&root_hex).ok().filter(|r| r.len() == 32)?;
    let sfield = b["root_signature_field"]
        .as_str()
        .filter(|x| !x.is_empty())
        .unwrap_or(a["signature_field"].as_str().unwrap_or("signature"));
    let sig_hex = at(sfield)?.as_str()?.trim().to_ascii_lowercase();
    let leaf_tag = hex::decode(b["leaf_tag"].as_str().unwrap_or("00")).ok()?;
    let node_tag = hex::decode(b["node_tag"].as_str().unwrap_or("01")).ok()?;
    let leaf = batch_leaf(hash, &leaf_tag, msg.as_bytes());
    if batch_fold(hash, &node_tag, leaf, proof, index)? != root[..] {
        return None;
    }
    let digest: [u8; 32] = if b["root_signed_as"].as_str() == Some("hash") {
        attest_digest_with(hash, &root)
    } else {
        root.clone().try_into().ok()?
    };
    let (Ok(sig), Ok(pk)) = (
        hex::decode(&sig_hex),
        hex::decode(a["pubkey"].as_str().unwrap_or("")),
    ) else {
        return None;
    };
    let (Ok(sig), Ok(pk)) = (
        secp256k1::schnorr::Signature::from_slice(&sig),
        secp256k1::XOnlyPublicKey::from_slice(&pk),
    ) else {
        return None;
    };
    secp256k1::SECP256K1
        .verify_schnorr(&sig, &secp256k1::Message::from_digest(digest), &pk)
        .ok()?;
    Some(
        json!({ "root": root_hex, "root_signature": sig_hex, "leaf": hex::encode(leaf), "proof": proof, "index": index }),
    )
}

pub fn normalize_attesters(raw: &Value) -> Result<Vec<Value>, String> {
    let list = raw.as_array().cloned().unwrap_or_default();
    if list.len() > MAX_ATTESTERS {
        return Err(format!(
            "A project declares at most {MAX_ATTESTERS} attesters."
        ));
    }
    let mut out = vec![];
    let mut seen = std::collections::HashSet::new();
    for a in &list {
        let label = a["label"].as_str().unwrap_or("").trim().to_string();
        let pk = hex_clean(a["pubkey"].as_str().unwrap_or(""));
        let source = a["source_url"].as_str().unwrap_or("").trim().to_string();
        let hash = a["hash"]
            .as_str()
            .unwrap_or("blake2b256")
            .trim()
            .to_string();
        let items = a["items_path"].as_str().unwrap_or("").trim().to_string();
        let mfield = a["message_field"]
            .as_str()
            .unwrap_or("message")
            .trim()
            .to_string();
        let sfield = a["signature_field"]
            .as_str()
            .unwrap_or("signature")
            .trim()
            .to_string();
        let prefix = a["prefix"].as_str().unwrap_or("").to_string();
        let sep = a["separator"].as_str().unwrap_or("").to_string();
        let format = clean_text(&a["format"], 200);
        // Batch fields may sit flat on the attester or inside its "batch" object (the signed record form).
        let bf = |k: &str| -> Option<String> {
            a["batch"][k]
                .as_str()
                .or_else(|| a[k].as_str())
                .map(|x| x.trim().to_string())
        };
        let proof = bf("proof_field").unwrap_or_default();
        let index = bf("index_field").unwrap_or_default();
        let root = bf("root_field").unwrap_or_else(|| {
            if proof.is_empty() {
                String::new()
            } else {
                "root".into()
            }
        });
        let rsig = bf("root_signature_field").unwrap_or_default();
        let leaf_tag = hex_clean(&bf("leaf_tag").unwrap_or_else(|| "00".into()));
        let node_tag = hex_clean(&bf("node_tag").unwrap_or_else(|| "01".into()));
        let root_signed = bf("root_signed_as").unwrap_or_else(|| "raw".into());
        if !(1..=32).contains(&label.len())
            || !label
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
            || !seen.insert(label.clone())
        {
            return Err("Each attester needs a unique label of 1 to 32 lowercase letters, digits, dash or underscore.".into());
        }
        if !is_hex64(&pk)
            || secp256k1::XOnlyPublicKey::from_slice(&hex::decode(&pk).unwrap_or_default()).is_err()
        {
            return Err(format!(
                "The key of attester {label} is not a 32 byte x-only key."
            ));
        }
        if !ATTEST_HASHES.contains(&hash.as_str()) {
            return Err(format!(
                "Attester {label} signs blake2b256 or sha256 of the message."
            ));
        }
        if !source.is_empty() && !feed_url_ok(&source) {
            return Err(format!(
                "The source of attester {label} must be a public https address."
            ));
        }
        if !json_path_ok(&items)
            || mfield.is_empty()
            || !json_path_ok(&mfield)
            || sfield.is_empty()
            || !json_path_ok(&sfield)
        {
            return Err(format!("The paths of attester {label} are dotted names or indexes, such as data.items or round.signature."));
        }
        if prefix.len() > 120
            || sep.chars().count() > 1
            || prefix.chars().any(|c| c.is_control())
            || sep.chars().any(|c| c.is_control())
        {
            return Err(format!("Attester {label}: the prefix is at most 120 characters and the separator one character."));
        }
        let tag_ok = |t: &str| {
            t.len() <= 64 && t.len().is_multiple_of(2) && t.bytes().all(|c| c.is_ascii_hexdigit())
        };
        if !json_path_ok(&proof)
            || !json_path_ok(&index)
            || !json_path_ok(&root)
            || !json_path_ok(&rsig)
            || !tag_ok(&leaf_tag)
            || !tag_ok(&node_tag)
            || !["raw", "hash"].contains(&root_signed.as_str())
            || (!proof.is_empty() && root.is_empty())
        {
            return Err(format!("Attester {label}: a batch proof names its proof, root and optional index and root signature paths, leaf and node tags of up to 32 bytes of hex, and a root signed raw or hashed."));
        }
        let mut row = json!({ "label": label, "pubkey": pk, "hash": hash, "source_url": source, "items_path": items, "message_field": mfield, "signature_field": sfield, "prefix": prefix, "separator": sep, "format": format });
        if !proof.is_empty() {
            row["batch"] = json!({ "proof_field": proof, "index_field": index, "root_field": root, "root_signature_field": rsig, "leaf_tag": leaf_tag, "node_tag": node_tag, "root_signed_as": root_signed });
        }
        out.push(row);
    }
    Ok(out)
}

/// The verified items of a source document for one declared attester, in source order, deduplicated.
/// Items are the array at `items_path` (or the one object there); each item's message and signature
/// are read at the declared paths. `extra_prefix` narrows further (checked before the item limit).
pub fn verified_items(doc: &Value, a: &Value, extra_prefix: &str) -> Vec<Value> {
    let pubkey = a["pubkey"].as_str().unwrap_or("");
    let hash = a["hash"].as_str().unwrap_or("blake2b256");
    let mfield = a["message_field"].as_str().unwrap_or("message");
    let sfield = a["signature_field"].as_str().unwrap_or("signature");
    let prefix = a["prefix"].as_str().unwrap_or("");
    let sep = a["separator"].as_str().unwrap_or("");
    let rows: Vec<&Value> = match json_at(doc, a["items_path"].as_str().unwrap_or("")) {
        Some(Value::Array(l)) => l.iter().take(5000).collect(),
        Some(v @ Value::Object(_)) => vec![v],
        _ => vec![],
    };
    let mut seen = std::collections::HashSet::new();
    let mut out = vec![];
    for row in rows {
        let Some(msg) = json_at(row, mfield).and_then(|x| x.as_str()) else {
            continue;
        };
        if msg.is_empty()
            || msg.len() > 1024
            || !msg.starts_with(prefix)
            || !msg.starts_with(extra_prefix)
            || !seen.insert(msg.to_string())
        {
            continue;
        }
        let sig = json_at(row, sfield)
            .and_then(|x| x.as_str())
            .map(|x| x.trim().to_ascii_lowercase())
            .unwrap_or_default();
        let direct = sig.len() == 128 && attest_ok_with(hash, msg.as_bytes(), &sig, pubkey);
        let batch = if direct {
            None
        } else {
            batch_ok(doc, row, a, msg)
        };
        if direct || batch.is_some() {
            let mut item = json!({ "message": msg, "pubkey": pubkey, "hash": hash, "digest": hex::encode(attest_digest_with(hash, msg.as_bytes())), "message_hex": hex::encode(msg.as_bytes()) });
            if direct {
                item["signature"] = json!(sig);
            }
            if let Some(b) = batch {
                item["batch"] = b;
            }
            if let Some(c) = sep.chars().next() {
                item["parts_hex"] = json!(msg
                    .split(c)
                    .map(|p| hex::encode(p.as_bytes()))
                    .collect::<Vec<_>>());
            }
            out.push(item);
            if out.len() >= ATTEST_MAX_ITEMS {
                break;
            }
        }
    }
    out
}

fn ip_public(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(a) => {
            !(a.is_private()
                || a.is_loopback()
                || a.is_link_local()
                || a.is_broadcast()
                || a.is_documentation()
                || a.is_unspecified()
                || a.is_multicast()
                || a.octets()[0] == 100 && (a.octets()[1] & 0xc0) == 64
                || a.octets()[0] == 0
                || a.octets()[0] >= 240)
        }
        std::net::IpAddr::V6(a) => {
            !(a.is_loopback()
                || a.is_unspecified()
                || a.is_multicast()
                || (a.segments()[0] & 0xfe00) == 0xfc00
                || (a.segments()[0] & 0xffc0) == 0xfe80
                || a.to_ipv4_mapped().is_some())
        }
    }
}

type FeedCache = std::sync::Mutex<HashMap<String, (std::time::Instant, Value)>>;
fn feed_cache() -> &'static FeedCache {
    static C: std::sync::OnceLock<FeedCache> = std::sync::OnceLock::new();
    C.get_or_init(|| std::sync::Mutex::new(HashMap::new()))
}

/// Fetches a declared feed: https only, the host must resolve to public addresses only, the
/// connection is pinned to the checked address, no redirects, 6 s, 2 MB, JSON only, cached 10 s.
async fn fetch_feed(u: &str) -> Result<Value, String> {
    if let Some((at, v)) = feed_cache().lock().ok().and_then(|c| c.get(u).cloned()) {
        if at.elapsed() < Duration::from_secs(10) {
            return Ok(v);
        }
    }
    if !feed_url_ok(u) {
        return Err("The feed address is not a public https address.".into());
    }
    let url = reqwest::Url::parse(u).map_err(|_| "Bad feed address.".to_string())?;
    let host = url.host_str().unwrap_or("").to_string();
    let addrs: Vec<std::net::SocketAddr> = tokio::net::lookup_host((host.as_str(), 443))
        .await
        .map_err(|_| "The feed host does not resolve.".to_string())?
        .collect();
    if addrs.is_empty() || !addrs.iter().all(|a| ip_public(a.ip())) {
        return Err("The feed host must resolve to public addresses only.".into());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(6))
        .resolve(&host, addrs[0])
        .user_agent("covex-platform-attest/1")
        .build()
        .map_err(|_| "client".to_string())?;
    let mut resp = client
        .get(url)
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|_| "The feed did not answer.".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("The feed answered {}.", resp.status().as_u16()));
    }
    let mut body: Vec<u8> = vec![];
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|_| "The feed stopped.".to_string())?
    {
        body.extend_from_slice(&chunk);
        if body.len() > FEED_MAX_BYTES {
            return Err("The feed is larger than 2 MB.".into());
        }
    }
    let v: Value =
        serde_json::from_slice(&body).map_err(|_| "The feed is not JSON.".to_string())?;
    if let Ok(mut c) = feed_cache().lock() {
        if c.len() > 256 {
            c.clear();
        }
        c.insert(u.to_string(), (std::time::Instant::now(), v.clone()));
    }
    Ok(v)
}

#[derive(Deserialize)]
struct AttestQuery {
    prefix: Option<String>,
}

/// GET /platform/projects/:key/attestations/:label[?prefix=]  verified items from that attester's feed.
async fn attest_handler(
    Path((key, label)): Path<(String, String)>,
    Query(q): Query<AttestQuery>,
) -> Response {
    let prefix = q.prefix.unwrap_or_default();
    if prefix.len() > 120 {
        return bad(
            StatusCode::BAD_REQUEST,
            "prefix",
            "The prefix is at most 120 characters.",
        );
    }
    let Some(p) = find_project(&load_arc("projects"), &hex_clean(&key))
        .or_else(|| find_project(&load_arc("projects"), &key))
    else {
        return bad(
            StatusCode::NOT_FOUND,
            "no_project",
            "No project with this id.",
        );
    };
    let Some(a) = p["record"]["attesters"].as_array().and_then(|l| {
        l.iter()
            .find(|a| a["label"].as_str() == Some(label.as_str()))
            .cloned()
    }) else {
        return bad(
            StatusCode::NOT_FOUND,
            "no_attester",
            "This project declares no attester with that label.",
        );
    };
    let source = a["source_url"].as_str().unwrap_or("");
    if source.is_empty() {
        return bad(
            StatusCode::NOT_FOUND,
            "no_source",
            "This attester has no source address. The site must bring its own signed data.",
        );
    }
    match fetch_feed(source).await {
        Ok(doc) => {
            let items = verified_items(&doc, &a, &prefix);
            let mut r = Json(json!({ "ok": true, "label": label, "attester": a, "scheme": format!("bip340-{}", a["hash"].as_str().unwrap_or("blake2b256")), "items": items })).into_response();
            r.headers_mut().insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=10"),
            );
            r
        }
        Err(e) => bad(StatusCode::BAD_GATEWAY, "feed", e),
    }
}

/// GET /platform/by-claim/:hash  the project, if any, that took over a claimed covenant: one owned
/// by the claimer whose contracts compile to the claimed (or the latest claimed) script. Read only.
pub fn project_for_claim(projects: &BTreeMap<String, Value>, claim: &Value) -> Option<String> {
    let claimer = claim["claimer_address"]
        .as_str()
        .and_then(xonly_of_address)?;
    let hashes: Vec<&str> = [
        claim["script_hash"].as_str(),
        claim["latest_script_hash"].as_str(),
    ]
    .into_iter()
    .flatten()
    .collect();
    projects
        .values()
        .find(|p| {
            studio_publish_record(p)
                && p["owner_xonly"].as_str() == Some(claimer.as_str())
                && p["compiled"]
                    .as_object()
                    .map(|m| {
                        m.values().any(|c| {
                            c["script_hash"]
                                .as_str()
                                .map(|h| hashes.contains(&h))
                                .unwrap_or(false)
                        })
                    })
                    .unwrap_or(false)
        })
        .and_then(|p| p["id"].as_str().map(String::from))
}

pub fn load_claims() -> BTreeMap<String, Value> {
    let dir =
        std::env::var("COVEX_CLAIMS_DIR").unwrap_or_else(|_| "/srv/covex/data/claims".to_string());
    std::fs::read(format!("{dir}/claims.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// Claim step rule. A root whose script (or covenant) someone claimed may only be
/// deployed by that claimer. A plain script root (no covenant id) has nothing else that proves
/// it is yours, so it needs your own claim first.
pub fn root_claim_ok(
    claims: &BTreeMap<String, Value>,
    owner_xonly: &str,
    script_hash: &str,
    covenant_id: &str,
) -> Result<(), String> {
    let claim = claims
        .get(script_hash)
        .or_else(|| {
            claims
                .values()
                .find(|c| c["latest_script_hash"].as_str() == Some(script_hash))
        })
        .or_else(|| {
            if covenant_id.is_empty() {
                None
            } else {
                claims
                    .values()
                    .find(|c| c["covenant_id"].as_str() == Some(covenant_id))
            }
        });
    match claim {
        Some(c) => {
            let by = c["claimer_address"].as_str().and_then(xonly_of_address);
            if by.as_deref() == Some(owner_xonly) {
                Ok(())
            } else {
                Err("Another wallet claimed this covenant. Only its claimer can deploy it.".into())
            }
        }
        None if covenant_id.is_empty() => Err(
            "A coin with no covenant id needs your claim first. Use Claim an existing covenant."
                .into(),
        ),
        None => Ok(()),
    }
}

async fn by_claim_handler(Path(hash): Path<String>) -> Response {
    let h = hex_clean(&hash);
    if !is_hex64(&h) {
        return bad(
            StatusCode::BAD_REQUEST,
            "hash",
            "A claim is named by its 64 character script hash or covenant id.",
        );
    }
    let dir =
        std::env::var("COVEX_CLAIMS_DIR").unwrap_or_else(|_| "/srv/covex/data/claims".to_string());
    let claims: BTreeMap<String, Value> = std::fs::read(format!("{dir}/claims.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    // A claimed site lives under its covenant id when it has one, else its script hash.
    let claim = claims.get(&h).or_else(|| {
        claims
            .values()
            .find(|c| c["covenant_id"].as_str() == Some(h.as_str()))
    });
    let project = claim.and_then(|c| project_for_claim(&load("projects"), c));
    Json(json!({ "ok": true, "project": project })).into_response()
}

/// Compile every contract on the pinned silverc. Returns the server facts kept beside the record.
pub fn compile_contracts(rec: &Value) -> Result<Value, String> {
    let mut out = serde_json::Map::new();
    for c in rec["contracts"].as_array().cloned().unwrap_or_default() {
        let n = c["name"].as_str().unwrap_or("").to_string();
        let src = c["source"].as_str().unwrap_or("");
        let args = c["ctor_args"].clone();
        let args_opt = if args.as_array().map(|a| a.is_empty()).unwrap_or(true) {
            None
        } else {
            Some(&args)
        };
        let r = crate::compiler::compile_silverscript(src, args_opt).map_err(|e| {
            format!(
                "{n} does not compile on the pinned silverc: {}",
                e.to_string()
                    .replace("COMPILE_FAILED_DIAG:", "")
                    .chars()
                    .take(240)
                    .collect::<String>()
            )
        })?;
        let script = r.bytecode.clone();
        // The state span from silverc: code prefix || state || code suffix.
        let contract = r.abi_json["contracts"]
            .as_object()
            .and_then(|m| m.values().next())
            .cloned()
            .unwrap_or(json!({}));
        let span = &contract["compiled"]["state_span"];
        let (off, len) = (
            span["offset"].as_u64().unwrap_or(0) as usize,
            span["len"].as_u64().unwrap_or(0) as usize,
        );
        let (prefix, suffix) = if len > 0 && off + len <= script.len() {
            (
                hex::encode(&script[..off]),
                hex::encode(&script[off + len..]),
            )
        } else {
            (hex::encode(&script), String::new())
        };
        out.insert(
            n.clone(),
            json!({
                "contract_name": r.contract_name,
                "script_hex": r.script_hex,
                "script_hash": hex::encode(blake2b32(&script)),
                "address": p2sh_address(&script),
                "state_offset": off,
                "state_len": len,
                "code_prefix_hex": prefix,
                "code_suffix_hex": suffix,
                "template_hash": contract["compiled"]["template_hash"].clone(),
                "entries": contract["entries"].clone(),
                "state_fields": contract["runtime_state"]["fields"].clone(),
                "source_sha256": sha256_hex(src.as_bytes()),
                "compiler_sha256": crate::compiler::silverc_binary_sha256(),
            }),
        );
    }
    Ok(Value::Object(out))
}

/// Store key for a plain script root (it has no covenant id).
pub fn plain_key(txid: &str, index: u32) -> String {
    format!("plain:{txid}:{index}")
}

pub fn project_id(owner_xonly: &str, txid: &str, index: u64) -> String {
    sha256_hex(format!("covex-project:{owner_xonly}:{txid}:{index}").as_bytes())
}

#[derive(Deserialize)]
struct DigestBody {
    record: Value,
}

/// POST /platform/digest  the normalized record and the digest a creator signs.
async fn digest_handler(Json(b): Json<DigestBody>) -> Response {
    match normalize_record(&b.record) {
        Ok(r) => Json(json!({ "ok": true, "record": r, "digest": sha256_hex(&serde_json::to_vec(&r).unwrap_or_default()) })).into_response(),
        Err(e) => bad(StatusCode::BAD_REQUEST, "bad_record", e),
    }
}

#[derive(Deserialize)]
struct PublishBody {
    #[serde(default)]
    project_id: Option<String>,
    record: Value,
    signer_address: String,
    signature: String,
    nonce: String,
}

/// The UI state after a deploy: unchanged files keep their stored version, new files wait for upload.
pub fn next_ui(prev: &Value, rec: &Value) -> Value {
    let digest = rec["ui"]["digest"].as_str().unwrap_or("");
    // Only a passed review carries over. A flagged one is reviewed again when the owner deploys,
    // so a review rule that got more precise clears it without changing a file.
    if prev["ui"]["digest"].as_str() == Some(digest)
        && prev["ui"]["review"].as_str() == Some("passed")
    {
        return prev["ui"].clone();
    }
    json!({ "digest": digest, "entry": rec["ui"]["entry"], "review": "pending", "version": null, "flags": [] })
}

pub fn next_cover(prev: &Value, rec: &Value) -> Value {
    if rec["cover"].is_null() {
        return Value::Null;
    }
    let sha = rec["cover"]["sha256"].as_str().unwrap_or("");
    if prev["cover"]["sha256"].as_str() == Some(sha)
        && prev["cover"]["review"].as_str() == Some("passed")
    {
        return prev["cover"].clone();
    }
    json!({ "sha256": sha, "type": rec["cover"]["type"], "size": rec["cover"]["size"], "review": "pending" })
}

// A spent root can be retained during an interface update. A coin index
// alone is not evidence that a different project verified this exact lock.
fn retained_root(project: &Value, owner: &str, r: &Value, compiled: &Value) -> bool {
    let contract = r["contract"].as_str().unwrap_or("");
    let script = compiled["script_hex"].as_str().unwrap_or("");
    !script.is_empty()
        && project["owner_xonly"].as_str() == Some(owner)
        && project["record"]["roots"]
            .as_array()
            .is_some_and(|roots| roots.contains(r))
        && project["compiled"][contract]["script_hex"].as_str() == Some(script)
}

async fn publish(chain: &dyn PlatformChain, b: PublishBody) -> Response {
    let rec = match normalize_record(&b.record) {
        Ok(r) => r,
        Err(e) => return bad(StatusCode::BAD_REQUEST, "bad_record", e),
    };
    let digest = sha256_hex(&serde_json::to_vec(&rec).unwrap_or_default());
    let Some(owner) = xonly_of_address(&b.signer_address) else {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_signer",
            "Sign with a Covex Wallet (schnorr) address.",
        );
    };
    let target = b
        .project_id
        .as_deref()
        .map(hex_clean)
        .unwrap_or_else(|| "new".into());
    if let Err(r) = check_signed(
        "project",
        &target,
        &digest,
        b.signer_address.trim(),
        b.signature.trim(),
        b.nonce.trim(),
    ) {
        return *r;
    }
    let rec2 = rec.clone();
    let compiled = match tokio::task::spawn_blocking(move || compile_contracts(&rec2))
        .await
        .unwrap_or_else(|_| Err("compile task failed".into()))
    {
        Ok(c) => c,
        Err(e) => return bad(StatusCode::BAD_REQUEST, "compile_failed", e),
    };
    if let Err(e) = check_steps(&rec, &compiled) {
        return bad(StatusCode::BAD_REQUEST, "bad_step", e);
    }
    // Roots: each must be a coin of its contract's compiled script with the stated covenant id.
    let projects = load_arc("projects");
    let previous = b.project_id.as_ref().and_then(|_| projects.get(&target));
    let claims = load_claims();
    let mut state_roots: Vec<Value> = vec![];
    for r in rec["roots"].as_array().cloned().unwrap_or_default() {
        let c = &compiled[r["contract"].as_str().unwrap_or("")];
        let (txid, idx, cid) = (
            r["txid"].as_str().unwrap_or(""),
            r["index"].as_u64().unwrap_or(0) as u32,
            r["covenant_id"].as_str().unwrap_or(""),
        );
        let state_hex = r["state_hex"].as_str().unwrap_or("");
        let redeem = if state_hex.is_empty() {
            None
        } else {
            match hex::decode(state_hex)
                .ok()
                .and_then(|st| redeem_for(c, &st))
            {
                Some(rd) => Some(rd),
                None => {
                    return bad(
                        StatusCode::BAD_REQUEST,
                        "root_state",
                        format!(
                            "The state given for root {}:{} does not fit {}.",
                            &txid[..12.min(txid.len())],
                            idx,
                            r["contract"].as_str().unwrap_or("")
                        ),
                    )
                }
            }
        };
        let script_hash = match &redeem {
            Some(rd) => hex::encode(blake2b32(rd)),
            None => c["script_hash"].as_str().unwrap_or("").to_string(),
        };
        if let Err(e) = root_claim_ok(&claims, &owner, &script_hash, cid) {
            return bad(StatusCode::FORBIDDEN, "root_claim", e);
        }
        if previous.is_some_and(|p| retained_root(p, &owner, &r, c)) {
            continue;
        }
        match verify_root(chain, c, &r).await {
            Ok(Some(row)) => state_roots.push(row),
            Ok(None) => return bad(StatusCode::CONFLICT, "root_not_found", format!("The root coin {}:{} is not unspent at the address of {} with these constructor values{}.", &txid[..12.min(txid.len())], idx, r["contract"].as_str().unwrap_or(""), if redeem.is_some() { " and this state" } else { "" })),
            Err((code, err, msg)) => return bad(code, err, msg),
        }
    }
    let _g = lock().lock().await;
    let mut map = load("projects");
    let first = &rec["roots"][0];
    let id = match &b.project_id {
        Some(p) => {
            let p = hex_clean(p);
            let Some(prev) = map.get(&p) else {
                return bad(
                    StatusCode::NOT_FOUND,
                    "no_project",
                    "No project with this id.",
                );
            };
            // The owner and revision must still match after the asynchronous chain reads,
            // even on updates which supply a new set of funding outputs.
            if previous.is_none_or(|old| {
                old["revision"] != prev["revision"] || old["digest"] != prev["digest"]
            }) || !studio_publish_record(prev)
            {
                return bad(
                    StatusCode::CONFLICT,
                    "stale_project",
                    "This event changed during review. Reload its current version.",
                );
            }
            if prev["owner_xonly"].as_str() != Some(owner.as_str()) {
                return bad(
                    StatusCode::FORBIDDEN,
                    "not_owner",
                    "Only the wallet that published this project can change it.",
                );
            }
            p
        }
        None => project_id(
            &owner,
            first["txid"].as_str().unwrap_or(""),
            first["index"].as_u64().unwrap_or(0),
        ),
    };
    if b.project_id.is_none() && map.contains_key(&id) {
        return bad(
            StatusCode::CONFLICT,
            "exists",
            "This project is already published. Update it instead.",
        );
    }
    if map.len() >= MAX_PROJECTS && !map.contains_key(&id) {
        return bad(
            StatusCode::INSUFFICIENT_STORAGE,
            "full",
            "The project store is full.",
        );
    }
    if let Some(slug) = rec["kind"]["slug"].as_str() {
        if map
            .iter()
            .any(|(k, v)| k != &id && v["record"]["kind"]["slug"].as_str() == Some(slug))
        {
            return bad(
                StatusCode::CONFLICT,
                "slug_taken",
                "Another project already uses this kind name. Pick another.",
            );
        }
    }
    let prev = map.get(&id).cloned().unwrap_or(json!({}));
    let rev = prev["revision"].as_u64().unwrap_or(0) + 1;
    let entry = json!({
        "id": id,
        "owner_xonly": owner,
        "owner_address": b.signer_address.trim(),
        "record": rec,
        "compiled": compiled,
        "revision": rev,
        "digest": digest,
        "signature": b.signature.trim(),
        "signed_message": write_message("project", &target, &digest, b.nonce.trim()),
        "created_at": prev["created_at"].as_i64().unwrap_or(now()),
        "updated_at": now(),
        "site": prev.get("site").cloned().unwrap_or(json!({ "versions": [], "live": null })),
        "ui": next_ui(&prev, &rec),
        "cover": next_cover(&prev, &rec),
        "card_code": next_card_code(&prev, &rec),
        "hidden": prev["hidden"].as_bool().unwrap_or(false),
        "unlisted": prev.get("unlisted").cloned().unwrap_or(Value::Null),
        // an update keeps the creator's own choice to keep the event off Explore.
        "creator_hidden": prev.get("creator_hidden").cloned().unwrap_or(Value::Null),
    });
    map.insert(id.clone(), entry.clone());
    if let Err(e) = save(
        "projects",
        &map,
        &json!({"at": now(), "event": "project", "id": id, "rev": rev, "by": owner, "digest": digest}),
    ) {
        return bad(StatusCode::INTERNAL_SERVER_ERROR, "store", e);
    }
    // Retaining a previously verified root never reassigns its descendants.
    if !state_roots.is_empty() {
        let mut coins = load("coins");
        if put_roots(&mut coins, state_roots, &[], &id, &owner, &map) {
            let _ = save(
                "coins",
                &coins,
                &json!({"at": now(), "event": "state_roots", "id": id}),
            );
        }
    }
    Json(json!({ "ok": true, "project": public_project(&entry, true) })).into_response()
}

#[derive(Deserialize)]
pub struct UnlistBody {
    signer_address: String,
    signature: String,
    nonce: String,
}

/// the owner of an event takes it off the one list with one signed message
/// in Covex Wallet (purpose unlist, target the project id, digest the record it signed last).
/// Nobody else can, and it cannot move or pin anything: the event leaves the list for good, its
/// page and Details stay readable so every coin can still settle, refund and claim. A later
/// update keeps it unlisted.
/// events can never be hidden or unlisted. Every event published through Studio stays
/// on the list, in Open while it holds coins and in Spent once its coins are spent. The old owner
/// unlist is refused for everyone, and a stored `hidden` flag from before is ignored when listing.
fn unlist_gone() -> Response {
    bad(StatusCode::GONE, "unlist_removed", "Events cannot be unlisted or hidden. Every event published through Studio stays on the list, in Open or in Spent.")
}

pub async fn unlist(_key: &str, _b: UnlistBody) -> Response {
    unlist_gone()
}

async fn unlist_handler(Path(key): Path<String>, Json(b): Json<UnlistBody>) -> Response {
    unlist(&key, b).await
}

/// the wallet that published an event takes it off Explore, or
/// puts it back, with one Covex Wallet message signature (purpose hide or show, target the event
/// id, digest the record it signed last). No funds move. Taking it off is refused while anybody
/// other than the creator has put KAS into the event (creator_hide.rs decides that from the chain
/// history). Its page, Details and coins stay reachable at its own link, so everything can still
/// settle, refund and claim. The old unlist and the old stored hidden flag stay ignored.
pub async fn creator_visibility(
    chain: &dyn PlatformChain,
    key: &str,
    b: UnlistBody,
    show: bool,
) -> Response {
    let id = hex_clean(key);
    let Some(p) = find_project(&load_arc("projects"), &id) else {
        return bad(
            StatusCode::NOT_FOUND,
            "no_project",
            "No event with this id.",
        );
    };
    if !studio_publish_record(&p) {
        return bad(
            StatusCode::FORBIDDEN,
            "not_studio",
            "Only an event published through Studio can be taken off Explore or put back.",
        );
    }
    let signer = b.signer_address.trim().to_string();
    if xonly_of_address(&signer).as_deref() != p["owner_xonly"].as_str()
        || p["owner_xonly"].as_str().unwrap_or("").is_empty()
    {
        return bad(
            StatusCode::FORBIDDEN,
            "not_owner",
            "Only the wallet that published this event can take it off Explore or put it back.",
        );
    }
    let digest = p["digest"].as_str().unwrap_or("").to_string();
    let purpose = if show { "show" } else { "hide" };
    if let Err(r) = check_signed(
        purpose,
        &id,
        &digest,
        &signer,
        b.signature.trim(),
        b.nonce.trim(),
    ) {
        return *r;
    }
    if !show {
        let c = crate::creator_hide::check(chain, &p).await;
        if c["can_hide"].as_bool() != Some(true) {
            let code = if c["checked"].as_bool() == Some(true) {
                StatusCode::CONFLICT
            } else {
                StatusCode::SERVICE_UNAVAILABLE
            };
            let err = if code == StatusCode::CONFLICT {
                "others_paid_in"
            } else {
                "not_checked"
            };
            let mut r = json!({ "ok": false, "error": err, "message": c["reason"].clone() });
            r["check"] = c;
            return (code, Json(r)).into_response();
        }
    }
    let _g = lock().lock().await;
    let mut map = load("projects");
    let Some(entry) = map.get_mut(&id) else {
        return bad(
            StatusCode::NOT_FOUND,
            "no_project",
            "No event with this id.",
        );
    };
    if entry["digest"].as_str() != Some(digest.as_str()) {
        return bad(
            StatusCode::CONFLICT,
            "changed",
            "The event was updated meanwhile. Sign again.",
        );
    }
    entry["creator_hidden"] = if show {
        Value::Null
    } else {
        json!({ "at": now(), "by": signer, "signature": b.signature.trim(), "signed_message": write_message("hide", &id, &digest, b.nonce.trim()) })
    };
    let out = entry.clone();
    if let Err(e) = save(
        "projects",
        &map,
        &json!({"at": now(), "event": if show { "creator_show" } else { "creator_hide" }, "id": id, "by": p["owner_xonly"], "digest": digest}),
    ) {
        return bad(StatusCode::INTERNAL_SERVER_ERROR, "store", e);
    }
    Json(json!({ "ok": true, "project": public_project(&out, false) })).into_response()
}

async fn hide_handler(
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(key): Path<String>,
    Json(b): Json<UnlistBody>,
) -> Response {
    creator_visibility(&NodeReader(client), &key, b, false).await
}
async fn show_handler(
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(key): Path<String>,
    Json(b): Json<UnlistBody>,
) -> Response {
    creator_visibility(&NodeReader(client), &key, b, true).await
}
/// Read only: whether the creator could take this event off Explore right now, and why.
async fn hide_check_handler(
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(key): Path<String>,
) -> Response {
    match find_project(&load_arc("projects"), &key) {
        Some(p) => Json(crate::creator_hide::check(&NodeReader(client), &p).await).into_response(),
        None => bad(
            StatusCode::NOT_FOUND,
            "no_project",
            "No event with this id.",
        ),
    }
}

/// True while the creator's own signed hide keeps the event off Explore. If anybody other than the
/// creator has put KAS in since (through the event's own page), the event is back on Explore.
pub fn creator_hidden_now(p: &Value) -> bool {
    if !p["creator_hidden"].is_object() {
        return false;
    }
    let pid = p["id"].as_str().unwrap_or("");
    let items = crate::site_history::entries_snapshot(pid);
    !items.iter().any(crate::site_history::incomplete_amounts)
        && crate::creator_hide::outside_money(p["owner_address"].as_str().unwrap_or(""), &items)
            .is_empty()
}

// ---- Per-wallet reusable storage quota helpers ----------------------------------------------

fn platform_network() -> String {
    std::env::var("KASPA_NETWORK").unwrap_or_else(|_| "mainnet".to_string())
}

async fn resolve_wallet_tier(
    db: &crate::db::Db,
    address: &str,
    network: &str,
) -> Option<(Option<String>, &'static str, Option<i64>)> {
    // An unavailable membership record cannot establish a storage allowance.
    Some(
        match crate::db::get_paid_tier_status(db, address, network)
            .await
            .ok()?
        {
            crate::db::PaidTierStatus::Active {
                tier, expires_at, ..
            } => (Some(tier), "active", Some(expires_at)),
            crate::db::PaidTierStatus::Lapsed { expired_at, .. } => {
                (None, "lapsed", Some(expired_at))
            }
            crate::db::PaidTierStatus::Free => (None, "free", None),
        },
    )
}

fn tier_unavailable() -> Response {
    bad(
        StatusCode::SERVICE_UNAVAILABLE,
        "tier_unavailable",
        "We couldn’t verify the storage plan for this address. Try again later.",
    )
}

fn wallet_reserved_bytes(owner_address: &str, exclude_project: Option<&str>) -> u64 {
    let owner_low = owner_address.trim().to_ascii_lowercase();
    if owner_low.is_empty() {
        return 0;
    }
    let t = now();
    let u = uploads().lock().unwrap_or_else(|e| e.into_inner());
    u.values()
        .filter(|x| {
            x.current_at(t)
                && x.signer.trim().to_ascii_lowercase() == owner_low
                && exclude_project.is_none_or(|pid| x.project != pid)
        })
        .map(|x| x.meta.values().map(|(n, _)| *n as u64).sum::<u64>())
        .fold(0u64, u64::saturating_add)
}

fn quota_error_response(e: crate::wallet_storage::QuotaExceeded) -> Response {
    (StatusCode::PAYLOAD_TOO_LARGE, Json(e.to_json())).into_response()
}

#[derive(Deserialize)]
struct StorageQuery {
    address: String,
    network: Option<String>,
}

async fn storage_handler(
    Extension(db): Extension<crate::db::Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Query(q): Query<StorageQuery>,
) -> Response {
    let addr = q.address.trim();
    if addr.is_empty() {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_address",
            "address is required.",
        );
    }
    let network = q
        .network
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(platform_network);
    let owner_xonly = xonly_of_address(addr);
    let Some((tier, paid_status, expires_at)) = resolve_wallet_tier(&db, addr, &network).await
    else {
        return tier_unavailable();
    };
    let spent_ids =
        crate::removed_pages::spent_studio_project_ids(&crate::chain_reads::NodeChain(client))
            .await;
    let projects = load_arc("projects");
    let reserved = wallet_reserved_bytes(addr, None);
    let summary = crate::wallet_storage::summarize_wallet(
        &projects,
        &dir(),
        addr,
        owner_xonly.as_deref(),
        tier.as_deref(),
        &spent_ids,
        reserved,
    );
    Json(crate::wallet_storage::summary_to_json(
        addr,
        &network,
        paid_status,
        expires_at,
        &summary,
    ))
    .into_response()
}

async fn publish_handler(
    Extension(db): Extension<crate::db::Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Json(b): Json<PublishBody>,
) -> Response {
    // Enforce per-wallet reusable storage quota on publish/edit before storing.
    if let Ok(rec) = normalize_record(&b.record) {
        let owner_addr = b.signer_address.trim();
        let owner_xonly = xonly_of_address(owner_addr);
        let network = platform_network();
        let Some((tier, _, _)) = resolve_wallet_tier(&db, owner_addr, &network).await else {
            return tier_unavailable();
        };
        let spent_ids = crate::removed_pages::spent_studio_project_ids(
            &crate::chain_reads::NodeChain(client.clone()),
        )
        .await;
        let projects = load_arc("projects");
        let target_id = b.project_id.as_deref().map(hex_clean).unwrap_or_else(|| {
            let first = &rec["roots"][0];
            owner_xonly
                .as_deref()
                .map(|ox| {
                    project_id(
                        ox,
                        first["txid"].as_str().unwrap_or(""),
                        first["index"].as_u64().unwrap_or(0),
                    )
                })
                .unwrap_or_else(|| "new".into())
        });
        let mut proposed: Vec<crate::wallet_storage::AssetRef> = Vec::new();
        // Keep existing live site assets if updating an existing project (site files upload via site/begin).
        if let Some(prev) = projects.get(&target_id) {
            let (site_refs, _) = crate::wallet_storage::live_site_assets(prev, &target_id, &dir());
            proposed.extend(site_refs);
        }
        // Account for declared cover size (if new or existing)
        if let Some(cov_size) = rec["cover"]["size"].as_u64().filter(|&n| n > 0) {
            let sha = rec["cover"]["sha256"]
                .as_str()
                .unwrap_or("")
                .to_ascii_lowercase();
            let key = if sha.len() == 64 {
                sha
            } else {
                format!("cover:{target_id}")
            };
            proposed.push(crate::wallet_storage::AssetRef {
                key,
                size: cov_size,
            });
        } else if let Some(prev) = projects.get(&target_id) {
            if let (Some(c), _) = crate::wallet_storage::live_cover_asset(prev, &target_id) {
                proposed.push(c);
            }
        }
        // Account for declared custom card code size
        if let Some(card_size) = rec["card"]["code"]["size"].as_u64().filter(|&n| n > 0) {
            let sha = rec["card"]["code"]["sha256"]
                .as_str()
                .unwrap_or("")
                .to_ascii_lowercase();
            let key = if sha.len() == 64 {
                sha
            } else {
                format!("card:{target_id}")
            };
            proposed.push(crate::wallet_storage::AssetRef {
                key,
                size: card_size,
            });
        } else if let Some(prev) = projects.get(&target_id) {
            if let (Some(c), _) = crate::wallet_storage::live_card_asset(prev, &target_id) {
                proposed.push(c);
            }
        }
        let reserved = wallet_reserved_bytes(owner_addr, Some(&target_id));
        if let Err(e) = crate::wallet_storage::check_quota_for_update(
            &projects,
            &dir(),
            owner_addr,
            owner_xonly.as_deref(),
            tier.as_deref(),
            &spent_ids,
            &target_id,
            proposed,
            reserved,
        ) {
            return quota_error_response(e);
        }
    }
    publish(&NodeReader(client), b).await
}

/// What anybody may read. `full` keeps sources (they are public by design: anyone recompiles).
/// D4: automated review only. A project whose live site version was flagged stays off
/// Explore until its owner puts a version that passes live. No one at Covex clears flags.
pub fn live_flagged(p: &Value) -> bool {
    p["ui"]["review"].as_str() == Some("flagged")
}

/// An event is in the main list only when its owner listed it and its deployed UI passed the
/// automated review. There is no other list, and nothing a creator sends chooses a position.
pub fn listed_now(p: &Value) -> bool {
    listed_base(p) && !creator_hidden_now(p)
}

/// Listed apart from the creator's own hide: a Studio publish whose live UI passed review.
/// The event's own page and share card use this, so a hidden event stays reachable at its link.
pub fn listed_base(p: &Value) -> bool {
    studio_publish_record(p)
        && p["ui"]["review"].as_str() == Some("passed")
        && p["ui"]["version"].as_u64().is_some()
}

/// Covex lists only events published through Studio's one signed publish. A Studio
/// publish record carries the owner's signature over the "purpose: project" message for this id
/// (or "new" for a first publish). Only the signature calculation is cached.
/// Check the stored record and owner on every read, including cache hits.
pub fn studio_publish_record(p: &Value) -> bool {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    static CACHE: OnceLock<Mutex<HashMap<String, bool>>> = OnceLock::new();
    let id = p["id"].as_str().unwrap_or("");
    let sig = p["signature"].as_str().unwrap_or("");
    let msg = p["signed_message"].as_str().unwrap_or("");
    let owner_addr = p["owner_address"].as_str().unwrap_or("");
    if !is_hex64(id) || sig.is_empty() || owner_addr.is_empty() {
        return false;
    }
    let lines: Vec<&str> = msg.split('\n').collect();
    if lines.len() != 5 || lines[0] != "Covex creator platform" || lines[1] != "purpose: project" {
        return false;
    }
    let target = lines[2].strip_prefix("target: ").unwrap_or("");
    if !(target == "new" || target == id) {
        return false;
    }
    let digest = lines[3].strip_prefix("digest: ").unwrap_or("");
    if !is_hex64(digest) {
        return false;
    }
    if p["digest"].as_str() != Some(digest) || !p["record"].is_object() {
        return false;
    }
    let Ok(bytes) = serde_json::to_vec(&p["record"]) else {
        return false;
    };
    if sha256_hex(&bytes) != digest {
        return false;
    }
    let Some(owner) = xonly_of_address(owner_addr) else {
        return false;
    };
    if p["owner_xonly"].as_str() != Some(owner.as_str()) {
        return false;
    }
    if target == "new" {
        let root = &p["record"]["roots"][0];
        let (Some(txid), Some(index)) = (root["txid"].as_str(), root["index"].as_u64()) else {
            return false;
        };
        if !is_hex64(txid) || project_id(&owner, txid, index) != id {
            return false;
        }
    }
    let key = sha256_hex(&serde_json::to_vec(&(owner_addr, msg, sig)).expect("strings serialize"));
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(v) = cache.lock().ok().and_then(|c| c.get(&key).copied()) {
        return v;
    }
    let ok = matches!(
        crate::kaspa_msg::verify_message(owner_addr, msg, sig),
        Ok(true)
    );
    if let Ok(mut c) = cache.lock() {
        c.insert(key, ok);
    }
    ok
}

pub fn public_project(p: &Value, full: bool) -> Value {
    let mut v = p.clone();
    v["listed_now"] = json!(listed_now(p));
    v["creator_hidden_now"] = json!(creator_hidden_now(p));
    v["live_flagged"] = json!(live_flagged(p));
    if !full {
        if let Some(cs) = v
            .pointer_mut("/record/contracts")
            .and_then(|x| x.as_array_mut())
        {
            for c in cs {
                if let Some(o) = c.as_object_mut() {
                    o.remove("source");
                }
            }
        }
        if let Some(o) = v["compiled"].as_object_mut() {
            for c in o.values_mut() {
                if let Some(cc) = c.as_object_mut() {
                    cc.remove("script_hex");
                    cc.remove("code_prefix_hex");
                    cc.remove("code_suffix_hex");
                }
            }
        }
    }
    v
}

#[derive(Deserialize)]
struct ListQuery {
    owner: Option<String>,
    kind: Option<String>,
}

async fn list_handler(
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Query(q): Query<ListQuery>,
) -> Response {
    let map = load_arc("projects");
    let mut v: Vec<Value> = map
        .values()
        .filter(|p| studio_publish_record(p))
        .filter(|p| match &q.owner {
            Some(o) => {
                p["owner_address"].as_str() == Some(o.trim())
                    || p["owner_xonly"].as_str() == Some(o.trim())
            }
            None => listed_now(p),
        })
        .filter(|p| {
            q.kind
                .as_deref()
                .map(|k| p["record"]["kind"]["slug"].as_str() == Some(k))
                .unwrap_or(true)
        })
        .map(|p| public_project(p, false))
        .collect();
    // a Studio event whose coins are all spent shows no cover and no event anywhere.
    // The public list drops it; the owner's own list keeps it as plain history.
    if q.owner.is_none() {
        let spent =
            crate::removed_pages::spent_studio_project_ids(&crate::chain_reads::NodeChain(client))
                .await;
        v.retain(|p| !spent.contains(&p["id"].as_str().unwrap_or("").to_ascii_lowercase()));
    }
    v.sort_by_key(|p| std::cmp::Reverse(p["updated_at"].as_i64().unwrap_or(0)));
    Json(json!({ "ok": true, "projects": v })).into_response()
}

/// The public event list exactly as GET /platform/projects answers it without filters.
pub async fn public_projects(client: Arc<KaspaRpcClient>) -> Vec<Value> {
    let map = load_arc("projects");
    let mut v: Vec<Value> = map
        .values()
        .filter(|p| studio_publish_record(p))
        .filter(|p| listed_now(p))
        .map(|p| public_project(p, false))
        .collect();
    let spent =
        crate::removed_pages::spent_studio_project_ids(&crate::chain_reads::NodeChain(client))
            .await;
    v.retain(|p| !spent.contains(&p["id"].as_str().unwrap_or("").to_ascii_lowercase()));
    v.sort_by_key(|p| std::cmp::Reverse(p["updated_at"].as_i64().unwrap_or(0)));
    v
}

/// A key that changes with every write of the stores the Explore answers are built from.
pub fn store_key() -> String {
    let d = dir();
    let p = crate::scale_cache::store_with_hash(&format!("{d}/projects.json")).0;
    let c = crate::scale_cache::store_with_hash(&format!("{d}/coins.json")).0;
    format!("{d}:{p}:{c}")
}

/// The reviewed cover file of a listed event: (id, sha256, type, bytes), the same checks as the cover route.
pub async fn cover_file(p: &Value) -> Option<(String, String, String, Vec<u8>)> {
    if p["cover"]["review"].as_str() != Some("passed") {
        return None;
    }
    let (sha, t, id) = (
        p["cover"]["sha256"].as_str()?,
        p["cover"]["type"].as_str()?,
        p["id"].as_str()?,
    );
    let ct = COVER_TYPES.iter().find(|x| **x == t).copied()?;
    let ext = match ct {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/svg+xml" => "svg",
        "image/gif" => "gif",
        _ => "webp",
    };
    if !is_hex64(sha) || !is_hex64(id) {
        return None;
    }
    let b = display_file(
        id,
        format!("{}/covers/{id}/{sha}.{ext}", dir()),
        sha,
        Some(ct),
    )
    .await?;
    Some((id.to_string(), sha.to_string(), ct.to_string(), b))
}

/// Events are found by their id only.
/// No creator chosen name opens a path.
/// The followed coin records of one event (for the live socket, site_live.rs).
pub fn coin_rows_of(pid: &str) -> Vec<Value> {
    load("coins")
        .into_iter()
        .filter(|(_, c)| c["project_id"].as_str() == Some(pid))
        .map(|(k, mut c)| {
            if c["covenant_id"].as_str().is_none() {
                c["covenant_id"] = json!(k);
            }
            c
        })
        .collect()
}

/// Always bind cached metadata to the requested project and the creator's
/// signed record. Review state and the sequential revision are server fields.
fn signed_revision(p: &Value, id: &str) -> Option<u64> {
    if p["id"] != id || !studio_publish_record(p) {
        return None;
    }
    p["revision"].as_u64().filter(|n| *n > 0)
}

/// Read at most the approved length plus one byte. Hash the exact buffer
/// we return, including for range requests. Never block a Tokio worker on
/// hashing media. Limit concurrent buffers before opening files.
async fn verified_file(path: String, size: usize, digest: String) -> Result<Vec<u8>, StatusCode> {
    static BUDGET: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(256);
    let units = size.div_ceil(1024 * 1024).max(1);
    let permit = BUDGET
        .try_acquire_many(units as u32)
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    tokio::task::spawn_blocking(move || {
        use std::io::Read;
        let _hold = permit;
        let file = std::fs::File::open(path).map_err(|_| StatusCode::NOT_FOUND)?;
        if !file
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() == size as u64)
        {
            return Err(StatusCode::CONFLICT);
        }
        let mut bytes = Vec::with_capacity(size);
        file.take(size as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| StatusCode::CONFLICT)?;
        if bytes.len() != size || sha256_hex(&bytes) != digest {
            return Err(StatusCode::CONFLICT);
        }
        Ok(bytes)
    })
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
}

fn text_asset(ct: &str) -> bool {
    ct.starts_with("text/")
        || matches!(ct, "application/json" | "image/svg+xml" | "model/gltf+json")
}

/// The live reviewed version must still belong to this publication.
pub fn live_site_version(id: &str) -> Option<u64> {
    let projects = load_arc("projects");
    let p = projects.get(id)?;
    signed_revision(p, id)?;
    if p["ui"]["review"] != "passed" || p["ui"]["digest"] != p["record"]["ui"]["digest"] {
        return None;
    }
    p["ui"]["version"].as_u64()
}

async fn live_site_file(id: &str, ver: u64, path: &str) -> Result<Vec<u8>, StatusCode> {
    let expected = || {
        let projects = load_arc("projects");
        let p = projects.get(id)?;
        let revision = signed_revision(p, id)?;
        if p["ui"]["entry"] != p["record"]["ui"]["entry"] {
            return None;
        }
        let (size, digest) = source_file(p, ver, path, text_asset(content_type(path)?))?;
        Some((revision, size, digest))
    };
    let claim = expected().ok_or(StatusCode::NOT_FOUND)?;
    let full = format!("{}/sites/{id}/{ver}/files/{path}", dir());
    let bytes = verified_file(full, claim.1, claim.2.clone()).await?;
    if expected().as_ref() != Some(&claim) {
        return Err(StatusCode::CONFLICT);
    }
    Ok(bytes)
}

/// Absence of covex-data.json is allowed. Changed bytes cannot be treated as
/// absent configuration or rescued from a previous successful cached parse.
pub async fn live_site_data(id: &str) -> Option<Result<Option<Vec<u8>>, String>> {
    let ver = live_site_version(id)?;
    let file = crate::site_data::DATA_FILE;
    if load_arc("projects").get(id)?["record"]["ui"]["files"]
        .get(file)
        .is_none()
    {
        return Some(Ok(None));
    }
    Some(
        live_site_file(id, ver, file).await.map(Some).map_err(|_| {
            "The event data file could not be verified. Reload the event.".to_string()
        }),
    )
}

pub fn project_exists(id: &str) -> bool {
    load_arc("projects").contains_key(id)
}

fn find_project(map: &BTreeMap<String, Value>, key: &str) -> Option<Value> {
    let id = hex_clean(key);
    map.get(&id).filter(|p| p["id"] == id).cloned()
}

async fn one_handler(Path(key): Path<String>) -> Response {
    match find_project(&load_arc("projects"), &key) {
        Some(p) => Json(json!({ "ok": true, "project": public_project(&p, true) })).into_response(),
        None => bad(
            StatusCode::NOT_FOUND,
            "no_project",
            "No project with this id or kind name.",
        ),
    }
}

/// The public deploy history of one event, read from the platform's append only event log: every
/// signed deploy (revision, time, digest of the signed record) and every UI upload with its review
/// result. Read only; only these whitelisted fields leave the log. Details section.
pub fn history_rows(log: &str, id: &str) -> Vec<Value> {
    let mut out: Vec<Value> = vec![];
    for line in log.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if v["id"].as_str() != Some(id) {
            continue;
        }
        let mut row = serde_json::Map::new();
        for k in ["at", "event", "rev", "digest", "version", "flags", "review"] {
            if !v[k].is_null() {
                row.insert(k.to_string(), v[k].clone());
            }
        }
        out.push(Value::Object(row));
    }
    let skip = out.len().saturating_sub(200);
    out.split_off(skip)
}

async fn history_handler(Path(key): Path<String>) -> Response {
    match find_project(&load_arc("projects"), &key) {
        Some(p) => {
            let id = p["id"].as_str().unwrap_or("").to_string();
            let log =
                std::fs::read_to_string(format!("{}/events.jsonl", dir())).unwrap_or_default();
            Json(json!({ "ok": true, "project": id, "history": history_rows(&log, &id) }))
                .into_response()
        }
        None => bad(
            StatusCode::NOT_FOUND,
            "no_project",
            "No project with this id or kind name.",
        ),
    }
}

async fn kinds_handler() -> Response {
    let map = load("projects");
    let kinds: Vec<Value> = map
        .values()
        .filter(|p| listed_now(p))
        .filter_map(|p| p["record"]["kind"].as_object().map(|k| json!({ "project": p["id"], "kind": k, "name": p["record"]["name"], "owner_address": p["owner_address"], "live_version": p["site"]["live"] })))
        .collect();
    Json(json!({ "ok": true, "kinds": kinds })).into_response()
}

// ── site bundles (gap 1) ─────────────────────────────────────────────────────
pub fn content_type(path: &str) -> Option<&'static str> {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    Some(match ext.as_str() {
        "html" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "woff2" => "font/woff2",
        "mp3" => "audio/mpeg",
        "ogg" => "audio/ogg",
        "wav" => "audio/wav",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "txt" => "text/plain; charset=utf-8",
        // Runtime stream (G4): common web files for heavy sites, games and 3D.
        "wasm" => "application/wasm",
        "glb" => "model/gltf-binary",
        "gltf" => "model/gltf+json",
        "bin" | "data" => "application/octet-stream",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "ktx2" => "image/ktx2",
        "hdr" => "image/vnd.radiance",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "opus" => "audio/ogg",
        "oga" => "audio/ogg",
        "flac" => "audio/flac",
        "csv" => "text/csv; charset=utf-8",
        // Shaders, data and notes are served as plain text, so a browser never runs or renders them.
        "glsl" | "vert" | "frag" | "wgsl" | "xml" | "md" | "tsv" => "text/plain; charset=utf-8",
        "map" | "webmanifest" => "application/json",
        _ => return None,
    })
}

/// The type attribute of a script tag (lowercase, without parameters), "" when it has none.
pub fn script_type(tag: &str) -> String {
    let re = regex::Regex::new(r#"(?i)\stype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#).unwrap();
    re.captures(tag)
        .and_then(|c| c.get(1).or(c.get(2)).or(c.get(3)))
        .map(|m| {
            m.as_str()
                .split(';')
                .next()
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase()
        })
        .unwrap_or_default()
}

/// Script types a browser never runs as code, so their body may sit in the page (G4): shader
/// source, JSON data and JSON-LD. An import map is data too, but its body is checked on its own.
pub fn inert_script_type(t: &str) -> bool {
    t.starts_with("x-shader/")
        || t.starts_with("text/x-")
        || matches!(
            t,
            "application/json"
                | "application/ld+json"
                | "text/plain"
                | "text/template"
                | "text/html"
                | "x-template"
        )
}

/// True when an import map only maps names to files of this bundle (relative paths, no scheme,
/// no //) and holds nothing but "imports" and "scopes".
pub fn import_map_ok(body: &str) -> bool {
    let Ok(v) = serde_json::from_str::<Value>(body.trim()) else {
        return false;
    };
    let Some(o) = v.as_object() else { return false };
    if o.keys().any(|k| k != "imports" && k != "scopes") {
        return false;
    }
    fn local(s: &str) -> bool {
        let t = s.trim();
        !t.is_empty()
            && !t.starts_with("//")
            && !t.contains("..")
            && !regex::Regex::new(r"^[A-Za-z][A-Za-z0-9+.-]*:")
                .unwrap()
                .is_match(t)
    }
    fn map_ok(m: &Value) -> bool {
        m.as_object()
            .map(|m| {
                m.iter()
                    .all(|(k, v)| !k.contains("://") && v.as_str().map(local).unwrap_or(false))
            })
            .unwrap_or(false)
    }
    let imports = o.get("imports").map(map_ok).unwrap_or(true);
    let scopes = o
        .get("scopes")
        .map(|s| {
            s.as_object()
                .map(|m| m.iter().all(|(k, v)| local(k) && map_ok(v)))
                .unwrap_or(false)
        })
        .unwrap_or(true);
    imports && scopes
}

/// True when an HTML text has a <script> element that runs code without src: a JavaScript or
/// module body, a script with src and a body, or an import map that points outside the bundle.
pub fn has_inline_script(html: &str) -> bool {
    let low = html.to_ascii_lowercase();
    let mut at = 0;
    while let Some(i) = low[at..].find("<script") {
        let start = at + i;
        let Some(close) = low[start..].find('>') else {
            return true;
        };
        let tag = &low[start..start + close];
        let body_start = start + close + 1;
        let end = low[body_start..]
            .find("</script")
            .map(|e| body_start + e)
            .unwrap_or(low.len());
        let body = &low[body_start..end];
        static SOURCE: std::sync::LazyLock<regex::Regex> =
            std::sync::LazyLock::new(|| regex::Regex::new(r"\ssrc\s*=").unwrap());
        let src = SOURCE.is_match(tag);
        let t = script_type(tag);
        let inert = inert_script_type(&t) && !src;
        let map = t == "importmap" && !src && import_map_ok(&html[body_start..end]);
        if !inert && !map && (!src || !body.trim().is_empty()) {
            return true;
        }
        at = end.max(start + 7);
    }
    false
}

/// The HTML with outside links on <a> and <area> taken out of the source scan (G4): a link to a
/// website or an email address opens only through the Covex page's leaving sheet (the frame has
/// no popups or top navigation). src, action, poster and the rest stay bundle only.
pub fn without_outside_links(html: &str) -> String {
    let re =
        regex::Regex::new(r#"(?i)(<a(?:rea)?\b[^>]*?\s)href\s*=\s*(["']?)\s*(?:https?:|mailto:)"#)
            .unwrap();
    re.replace_all(html, "${1}x-outside-link=${2}").into_owned()
}

/// Standard base64 (with or without padding), no dependency.
pub fn b64_decode(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let mut buf = 0u32;
    let mut bits = 0u32;
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            b'\n' | b'\r' | b' ' => continue,
            _ => return None,
        } as u32;
        buf = (buf << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }
    Some(out)
}

pub fn path_ok(p: &str) -> bool {
    !p.is_empty()
        && p.len() <= 200
        && !p.starts_with('/')
        && !p.contains("..")
        && !p.contains("//")
        && p.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-/".contains(&b))
}

/// The automatic review. Err refuses the version; Ok(flags) stores it, and any flag keeps it from
/// going live until it is cleared.
pub fn review_bundle(
    files: &BTreeMap<String, Vec<u8>>,
    entry: &str,
) -> Result<Vec<String>, String> {
    if !files.contains_key(entry) || !entry.ends_with(".html") {
        return Err("The entry must be an .html file in the bundle.".into());
    }
    let ext_ref = regex::Regex::new(
        r#"(?i)(?:src|href|action|formaction|poster|data)\s*=\s*["']?\s*(?:[a-z][a-z0-9+.-]*:|//)"#,
    )
    .unwrap();
    let handler = regex::Regex::new(r#"(?i)<[^>]+\son[a-z]+\s*="#).unwrap();
    let css_url = regex::Regex::new(r#"(?i)url\(\s*["']?\s*(?:[a-z][a-z0-9+.-]*:|//)"#).unwrap();
    let css_import =
        regex::Regex::new(r#"(?i)@import\s+(?:url\()?\s*["']?\s*(?:[a-z][a-z0-9+.-]*:|//)"#)
            .unwrap();
    let phish = regex::Regex::new(r#"(?i)seed phrase|recovery (?:words|phrase)|private key|mnemonic|secret words|type\s*=\s*["']?password|["']type["']\s*,\s*["']password"#).unwrap();
    let mut flags = vec![];
    for (p, b) in files {
        let ct = content_type(p).ok_or_else(|| format!("{p}: this file type is not allowed."))?;
        if !video_bytes_ok(ct, b) {
            return Err(format!(
                "{p} is not a real {} file.",
                if ct == "video/mp4" { "MP4" } else { "WebM" }
            ));
        }
        if let Some(kind) = magic_problem(ct, b) {
            return Err(format!("{p} is not a real {kind} file."));
        }
        if ct.starts_with("text/")
            || ct == "application/json"
            || ct == "image/svg+xml"
            || ct == "model/gltf+json"
        {
            let t =
                std::str::from_utf8(b).map_err(|_| format!("{p}: text files must be UTF-8."))?;
            let strip_data = without_outside_links(&t.replace("data:image/", "data-image/"));
            if ct.starts_with("text/html") {
                if has_inline_script(t) {
                    return Err(format!("{p}: put scripts in .js files and load them with <script src>. Inline scripts are blocked."));
                }
                if handler.is_match(t) {
                    return Err(format!("{p}: inline event handlers (onclick and the like) are blocked. Use addEventListener in a .js file."));
                }
                if ext_ref.is_match(&strip_data) {
                    return Err(format!("{p}: sources must point inside the bundle. Only links (<a href>) may go to a website; they open through the Covex page."));
                }
            }
            if ct.starts_with("text/css")
                && (css_url.is_match(&strip_data) || css_import.is_match(t))
            {
                return Err(format!("{p}: CSS may only load files inside the bundle."));
            }
            static SVG_SCRIPT: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
                regex::Regex::new(r"(?i)<script|\son[a-z]+\s*=|<foreignobject").unwrap()
            });
            if ct == "image/svg+xml" && SVG_SCRIPT.is_match(t) {
                return Err(format!("{p}: SVG files may not carry scripts."));
            }
            let scanned = if ct.contains("javascript") {
                js_without_library_strings(t)
            } else {
                t.to_string()
            };
            if phish.is_match(&scanned) {
                flags.push(format!("{p}: asks for words a wallet secret uses"));
            }
        }
    }
    Ok(flags)
}

/// Words that turn a string into a request to the visitor. A library error or argument name never
/// asks; a phishing prompt does, so a string with one of these stays in the scan wherever it is.
fn asks_visitor(s: &str) -> bool {
    regex::Regex::new(
        r"(?i)\b(?:enter|type|paste|input|provide|share|send|import|restore|your|please)\b",
    )
    .unwrap()
    .is_match(s)
}

/// The scan text of a JavaScript file with library strings blanked: string literals inside an
/// Error(...) constructor (any name ending in Error) and a bare secret word passed as the first of
/// several call arguments (an assertion helper's argument name, such as abytes("private key", k, 32)).
/// HTML, CSS, any other string and any string that asks the visitor stay as they are.
pub fn js_without_library_strings(t: &str) -> String {
    let b = t.as_bytes();
    let mut out = b.to_vec();
    let err_call = regex::Regex::new(r"\b[A-Za-z0-9_$]*Error\s*\(").unwrap();
    for m in err_call.find_iter(t) {
        let mut i = m.end();
        let mut depth = 1usize;
        while i < b.len() && depth > 0 {
            match b[i] {
                b'(' => depth += 1,
                b')' => depth -= 1,
                q @ (b'"' | b'\'' | b'`') => {
                    let start = i + 1;
                    let mut j = start;
                    while j < b.len() && b[j] != q {
                        if b[j] == b'\\' {
                            j += 1;
                        }
                        j += 1;
                    }
                    let end = j.min(b.len());
                    if !asks_visitor(&t[start..end]) {
                        for byte in &mut out[start..end] {
                            if *byte != b'\n' {
                                *byte = b' ';
                            }
                        }
                    }
                    i = end;
                }
                _ => {}
            }
            i += 1;
        }
    }
    let label = regex::Regex::new(r#"(?i)\b([A-Za-z_$][A-Za-z0-9_$]*)\s*\(\s*(?:"\s*((?:private|secret) key|mnemonic|seed phrase|recovery (?:words|phrase)|secret words)\s*"|'\s*((?:private|secret) key|mnemonic|seed phrase|recovery (?:words|phrase)|secret words)\s*')\s*,"#).unwrap();
    const DOM: &[&str] = &[
        "prompt",
        "alert",
        "confirm",
        "setAttribute",
        "createElement",
        "createTextNode",
        "insertAdjacentHTML",
        "insertAdjacentText",
        "append",
        "prepend",
        "write",
        "writeln",
        "replaceWith",
        "after",
        "before",
        "setItem",
        "postMessage",
        "log",
        "info",
        "warn",
        "error",
    ];
    for c in label.captures_iter(t) {
        let callee = c.get(1).unwrap().as_str();
        if DOM.iter().any(|d| d.eq_ignore_ascii_case(callee)) {
            continue;
        }
        let w = c.get(2).or_else(|| c.get(3)).unwrap();
        out[w.start()..w.end()].fill(b' ');
    }
    String::from_utf8(out).unwrap_or_else(|_| t.to_string())
}

/// The manifest digest a creator signs: sha256 over "entry\n" then "path size sha256\n" per file
/// in path order. Clients compute the same (lib/platform/bundle.js).
pub fn manifest_digest(entry: &str, files: &BTreeMap<String, Vec<u8>>) -> String {
    let mut s = format!("{entry}\n");
    for (p, b) in files {
        s.push_str(&format!("{p} {} {}\n", b.len(), sha256_hex(b)));
    }
    sha256_hex(s.as_bytes())
}

/// Keeps one reviewed site version. The caller has already checked the owner's signature over
/// the manifest digest of exactly these files.
async fn store_site_version(
    upload: &Upload,
    files: &BTreeMap<String, Vec<u8>>,
    wallet_tier: Option<&str>,
    spent_ids: &std::collections::HashSet<String>,
) -> Response {
    let id = upload.project.as_str();
    let entry = upload.entry.as_str();
    let signature = upload.signature.as_str();
    let flags = match review_bundle(files, entry) {
        Ok(f) => f,
        Err(e) => return bad(StatusCode::BAD_REQUEST, "review", e),
    };
    let digest = manifest_digest(entry, files);
    let _g = lock().lock().await;
    let mut map = load("projects");
    let Some(mut p) = map.get(id).cloned() else {
        return bad(
            StatusCode::NOT_FOUND,
            "no_project",
            "No event with this id.",
        );
    };
    if !upload.current_at(now()) {
        return bad(
            StatusCode::GONE,
            "expired",
            "This upload expired. Start again.",
        );
    }
    if signed_revision(&p, id) != Some(upload.revision)
        || p["owner_address"] != upload.signer
        || p["signature"] != upload.signature
        || p["record"]["ui"]["entry"] != entry
        || upload_allowed(&p, &digest).is_err()
    {
        return bad(
            StatusCode::CONFLICT,
            "not_deployed",
            "Review the latest deployment before uploading this interface.",
        );
    }
    let owner_addr = p["owner_address"].as_str().unwrap_or("");
    if !owner_addr.is_empty() {
        let mut proposed: Vec<crate::wallet_storage::AssetRef> = files
            .iter()
            .filter(|(_, b)| !b.is_empty())
            .map(|(_, b)| crate::wallet_storage::AssetRef {
                key: sha256_hex(b),
                size: b.len() as u64,
            })
            .collect();
        if let (Some(c), _) = crate::wallet_storage::live_cover_asset(&p, id) {
            proposed.push(c);
        }
        if let (Some(c), _) = crate::wallet_storage::live_card_asset(&p, id) {
            proposed.push(c);
        }
        let reserved = wallet_reserved_bytes(owner_addr, Some(id));
        if let Err(e) = crate::wallet_storage::check_quota_for_update(
            &map,
            &dir(),
            owner_addr,
            p["owner_xonly"].as_str(),
            wallet_tier,
            spent_ids,
            id,
            proposed,
            reserved,
        ) {
            return quota_error_response(e);
        }
    }
    let versions = p["site"]["versions"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    if versions.len() >= 200 {
        return bad(
            StatusCode::INSUFFICIENT_STORAGE,
            "too_many_versions",
            "This project has 200 site versions already.",
        );
    }
    let kept: usize = versions
        .iter()
        .map(|v| v["size"].as_u64().unwrap_or(0) as usize)
        .sum();
    if kept + files.values().map(|b| b.len()).sum::<usize>() > SITE_VERSIONS_MAX_BYTES {
        return bad(
            StatusCode::INSUFFICIENT_STORAGE,
            "site_storage_full",
            "This event keeps 2 GB of site versions already.",
        );
    }
    let ver = versions
        .iter()
        .filter_map(|v| v["version"].as_u64())
        .max()
        .unwrap_or(0)
        + 1;
    let base = format!("{}/sites/{id}/{ver}", dir());
    for (path, bytes) in files {
        let full = format!("{base}/files/{path}");
        if let Some(parent) = std::path::Path::new(&full).parent() {
            if let Err(e) = std::fs::create_dir_all(parent) {
                return bad(StatusCode::INTERNAL_SERVER_ERROR, "store", e.to_string());
            }
        }
        if let Err(e) = std::fs::write(&full, bytes) {
            return bad(StatusCode::INTERNAL_SERVER_ERROR, "store", e.to_string());
        }
    }
    let manifest = json!({
        "version": ver, "entry": entry, "digest": digest, "flags": flags,
        "review": if flags.is_empty() { "passed" } else { "flagged" },
        "files": files.iter().map(|(p, b)| json!({ "path": p, "size": b.len(), "sha256": sha256_hex(b) })).collect::<Vec<_>>(),
        "size": files.values().map(|b| b.len()).sum::<usize>(),
        "uploaded_at": now(), "signature": signature,
    });
    let _ = std::fs::write(
        format!("{base}/manifest.json"),
        serde_json::to_vec(&manifest).unwrap_or_default(),
    );
    let mut vs = versions;
    vs.push(json!({ "version": ver, "digest": digest, "review": manifest["review"], "flags": flags, "size": manifest["size"], "entry": entry, "uploaded_at": now() }));
    p["site"]["versions"] = json!(vs);
    p["site"]["live"] = json!(ver);
    p["ui"] = json!({ "digest": digest, "entry": entry, "review": manifest["review"], "version": ver, "flags": flags });
    map.insert(id.to_string(), p.clone());
    if let Err(e) = save(
        "projects",
        &map,
        &json!({"at": now(), "event": "site", "id": id, "version": ver, "digest": digest, "flags": flags}),
    ) {
        return bad(StatusCode::INTERNAL_SERVER_ERROR, "store", e);
    }
    Json(json!({ "ok": true, "version": ver, "review": manifest["review"], "flags": flags, "digest": digest })).into_response()
}

// ---- Chunked site upload --------------------------------------------------------------------
// The public edge takes at most 1 MB per request, so a site goes up as: begin (the owner signs
// the manifest of paths, sizes and sha256), then chunks of at most 512 KB in order, then finish
// (every file must match its signed size and hash). Nothing is kept until finish passes review.

pub const CHUNK_MAX: usize = 512 * 1024;
const UPLOAD_TTL_SECS: i64 = 7200;
const UPLOADS_MAX: usize = 8;

pub struct Upload {
    revision: u64,
    project: String,
    entry: String,
    meta: BTreeMap<String, (usize, String)>,
    signer: String,
    signature: String,
    created: i64,
    got: BTreeMap<String, Vec<u8>>,
}

impl Upload {
    fn current_at(&self, at: i64) -> bool {
        self.created > 0 && at >= self.created && at - self.created < UPLOAD_TTL_SECS
    }
}

fn uploads() -> &'static std::sync::Mutex<HashMap<String, Upload>> {
    static U: std::sync::OnceLock<std::sync::Mutex<HashMap<String, Upload>>> =
        std::sync::OnceLock::new();
    U.get_or_init(|| std::sync::Mutex::new(HashMap::new()))
}

/// The manifest digest from paths, sizes and hashes alone (same text as manifest_digest).
pub fn manifest_digest_meta(entry: &str, meta: &BTreeMap<String, (usize, String)>) -> String {
    let mut s = format!("{entry}\n");
    for (p, (n, h)) in meta {
        s.push_str(&format!("{p} {n} {h}\n"));
    }
    sha256_hex(s.as_bytes())
}

pub fn check_meta(entry: &str, raw: &Value) -> Result<BTreeMap<String, (usize, String)>, String> {
    let obj = raw
        .as_object()
        .ok_or("files lists each path with its size and sha256.")?;
    if obj.is_empty() || obj.len() > BUNDLE_MAX_FILES {
        return Err(format!("A site has 1 to {BUNDLE_MAX_FILES} files."));
    }
    let mut out = BTreeMap::new();
    let mut total = 0usize;
    for (p, v) in obj {
        if !path_ok(p) {
            return Err(format!(
                "{p}: file names use letters, digits, dot, dash, underscore and folders."
            ));
        }
        if content_type(p).is_none() {
            return Err(format!("{p}: this file type is not allowed."));
        }
        let n = v["size"]
            .as_u64()
            .ok_or_else(|| format!("{p}: size is missing."))? as usize;
        let h = v["sha256"].as_str().unwrap_or("").to_ascii_lowercase();
        if !is_hex64(&h) {
            return Err(format!("{p}: sha256 must be 64 hex characters."));
        }
        if n > file_limit(p) {
            return Err(format!("{p} is larger than {}.", file_limit_text(p)));
        }
        total += n;
        out.insert(p.clone(), (n, h));
    }
    if total > BUNDLE_MAX_TOTAL {
        return Err(format!(
            "The site is larger than {} MB.",
            BUNDLE_MAX_TOTAL / 1_000_000
        ));
    }
    if !out.contains_key(entry) || !entry.ends_with(".html") {
        return Err("The entry must be an .html file in the bundle.".into());
    }
    Ok(out)
}

#[derive(Deserialize)]
struct BeginBody {
    entry: String,
    files: Value,
}

/// The upload that follows a deploy: the files must be exactly the UI the signed record declares
/// and still waiting, so no file reaches Covex without the owner's deploy signature over it.
pub fn upload_allowed(p: &Value, digest: &str) -> Result<(), String> {
    if p["record"]["ui"]["digest"].as_str() != Some(digest) {
        return Err(
            "These files are not the UI of the event's latest deploy. Deploy them from Studio."
                .into(),
        );
    }
    if p["ui"]["review"].as_str() != Some("pending") {
        return Err("This UI is already stored.".into());
    }
    Ok(())
}

async fn upload_begin_handler(
    Extension(db): Extension<crate::db::Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(id): Path<String>,
    Json(b): Json<BeginBody>,
) -> Response {
    let id = hex_clean(&id);
    let entry = b.entry.trim().to_string();
    let meta = match check_meta(&entry, &b.files) {
        Ok(m) => m,
        Err(e) => return bad(StatusCode::BAD_REQUEST, "bad_bundle", e),
    };
    let digest = manifest_digest_meta(&entry, &meta);
    let (revision, signature, owner_addr, owner_xonly, existing_cover, existing_card) = {
        let map = load("projects");
        let Some(p) = map.get(&id) else {
            return bad(
                StatusCode::NOT_FOUND,
                "no_project",
                "No event with this id.",
            );
        };
        let Some(revision) = signed_revision(p, &id) else {
            return bad(
                StatusCode::CONFLICT,
                "unverified",
                "The deployment could not be verified. Reload the event.",
            );
        };
        if let Err(e) = upload_allowed(p, &digest) {
            return bad(StatusCode::CONFLICT, "not_deployed", e);
        }
        let (cov, _) = crate::wallet_storage::live_cover_asset(p, &id);
        let (crd, _) = crate::wallet_storage::live_card_asset(p, &id);
        (
            revision,
            p["signature"].as_str().unwrap_or("").to_string(),
            p["owner_address"].as_str().unwrap_or("").to_string(),
            p["owner_xonly"].as_str().map(String::from),
            cov,
            crd,
        )
    };
    if !owner_addr.is_empty() {
        let network = platform_network();
        let Some((tier, _, _)) = resolve_wallet_tier(&db, &owner_addr, &network).await else {
            return tier_unavailable();
        };
        let spent_ids =
            crate::removed_pages::spent_studio_project_ids(&crate::chain_reads::NodeChain(client))
                .await;
        let projects = load_arc("projects");
        let mut proposed: Vec<crate::wallet_storage::AssetRef> = meta
            .iter()
            .filter(|(_, (n, _))| *n > 0)
            .map(|(_, (n, h))| crate::wallet_storage::AssetRef {
                key: h.clone(),
                size: *n as u64,
            })
            .collect();
        if let Some(c) = existing_cover {
            proposed.push(c);
        }
        if let Some(c) = existing_card {
            proposed.push(c);
        }
        let reserved = wallet_reserved_bytes(&owner_addr, Some(&id));
        if let Err(e) = crate::wallet_storage::check_quota_for_update(
            &projects,
            &dir(),
            &owner_addr,
            owner_xonly.as_deref(),
            tier.as_deref(),
            &spent_ids,
            &id,
            proposed,
            reserved,
        ) {
            return quota_error_response(e);
        }
    }
    let t = now();
    let up = sha256_hex(format!("upload:{id}:{digest}:{t}:{}", uuid::Uuid::new_v4()).as_bytes());
    let mut u = uploads().lock().unwrap_or_else(|e| e.into_inner());
    u.retain(|_, x| x.current_at(t));
    let held: usize = u
        .values()
        .map(|x| x.meta.values().map(|(n, _)| *n).sum::<usize>())
        .sum();
    let wants: usize = meta.values().map(|(n, _)| *n).sum();
    if u.len() >= UPLOADS_MAX || held + wants > UPLOADS_MAX_BYTES {
        return bad(
            StatusCode::TOO_MANY_REQUESTS,
            "busy",
            "Too many uploads are open right now. Try again in a few minutes.",
        );
    }
    u.insert(
        up.clone(),
        Upload {
            revision,
            project: id,
            entry,
            meta,
            signer: owner_addr,
            signature,
            created: t,
            got: BTreeMap::new(),
        },
    );
    Json(json!({ "ok": true, "upload": up, "digest": digest, "chunk_max": CHUNK_MAX, "expires_in": UPLOAD_TTL_SECS })).into_response()
}

#[derive(Deserialize)]
struct ChunkBody {
    path: String,
    offset: usize,
    data: String,
}

/// Adds one chunk. Pure so tests drive it without HTTP.
pub fn add_chunk(up: &mut Upload, path: &str, offset: usize, data: &[u8]) -> Result<usize, String> {
    let Some((size, _)) = up.meta.get(path) else {
        return Err(format!("{path} is not in the signed manifest."));
    };
    if data.is_empty() || data.len() > CHUNK_MAX {
        return Err(format!("A chunk holds 1 byte to {} KB.", CHUNK_MAX / 1024));
    }
    let cur = up.got.entry(path.to_string()).or_default();
    if offset != cur.len() {
        return Err(format!(
            "{path}: send the chunk at byte {} next.",
            cur.len()
        ));
    }
    if cur.len() + data.len() > *size {
        return Err(format!("{path} is longer than its signed size."));
    }
    cur.extend_from_slice(data);
    Ok(cur.len())
}

pub fn finish_files(up: &Upload) -> Result<BTreeMap<String, Vec<u8>>, String> {
    let mut out = BTreeMap::new();
    for (p, (n, h)) in &up.meta {
        let b = up.got.get(p).cloned().unwrap_or_default();
        if b.len() != *n || &sha256_hex(&b) != h {
            return Err(format!(
                "{p} did not arrive complete or does not match its signed hash."
            ));
        }
        out.insert(p.clone(), b);
    }
    Ok(out)
}

async fn upload_chunk_handler(Path(up): Path<String>, Json(b): Json<ChunkBody>) -> Response {
    let Some(data) = b64_decode(b.data.trim()) else {
        return bad(StatusCode::BAD_REQUEST, "bad_chunk", "data is base64.");
    };
    let mut u = uploads().lock().unwrap_or_else(|e| e.into_inner());
    let t = now();
    let Some(x) = u.get_mut(&hex_clean(&up)) else {
        return bad(
            StatusCode::NOT_FOUND,
            "no_upload",
            "This upload is unknown or expired. Start again.",
        );
    };
    if !x.current_at(t) {
        return bad(
            StatusCode::GONE,
            "expired",
            "This upload expired. Start again.",
        );
    }
    match add_chunk(x, b.path.trim(), b.offset, &data) {
        Ok(n) => Json(json!({ "ok": true, "received": n })).into_response(),
        Err(e) => bad(StatusCode::BAD_REQUEST, "bad_chunk", e),
    }
}

// Keep the bytes and their quota reservation in the shared table while the
// plan is read. A cancelled request or a temporary outage leaves a retryable
// upload with its original deadline. Only one successful check can take it.
struct UploadFinish {
    key: String,
    project: String,
    signer: String,
    revision: u64,
    created: i64,
}

impl UploadFinish {
    fn pending<'a>(
        table: &'a mut HashMap<String, Upload>,
        key: &str,
    ) -> Result<std::collections::hash_map::OccupiedEntry<'a, String, Upload>, Box<Response>> {
        let std::collections::hash_map::Entry::Occupied(entry) = table.entry(key.to_string())
        else {
            return Err(Box::new(bad(
                StatusCode::NOT_FOUND,
                "no_upload",
                "This upload is unknown or expired. Start again.",
            )));
        };
        if !entry.get().current_at(now()) {
            entry.remove();
            return Err(Box::new(bad(
                StatusCode::GONE,
                "expired",
                "This upload expired. Start again.",
            )));
        }
        Ok(entry)
    }

    fn inspect(key: String) -> Result<Self, Box<Response>> {
        let mut table = uploads().lock().unwrap_or_else(|e| e.into_inner());
        let entry = Self::pending(&mut table, &key)?;
        let x = entry.get();
        Ok(Self {
            key,
            project: x.project.clone(),
            signer: x.signer.clone(),
            revision: x.revision,
            created: x.created,
        })
    }

    fn take(self) -> Result<Upload, Box<Response>> {
        let mut table = uploads().lock().unwrap_or_else(|e| e.into_inner());
        let entry = Self::pending(&mut table, &self.key)?;
        let x = entry.get();
        if x.project != self.project
            || x.signer != self.signer
            || x.revision != self.revision
            || x.created != self.created
        {
            return Err(Box::new(bad(
                StatusCode::CONFLICT,
                "upload_changed",
                "The upload changed. Review the current deployment and try again.",
            )));
        }
        Ok(entry.remove())
    }
}

async fn upload_finish_handler(
    Extension(db): Extension<crate::db::Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(up): Path<String>,
) -> Response {
    let pending = match UploadFinish::inspect(hex_clean(&up)) {
        Ok(pending) => pending,
        Err(response) => return *response,
    };
    let network = platform_network();
    let owner_addr = if !pending.signer.is_empty() {
        pending.signer.clone()
    } else {
        load_arc("projects")
            .get(&pending.project)
            .and_then(|p| p["owner_address"].as_str())
            .unwrap_or("")
            .to_string()
    };
    let (tier, _, _) = if owner_addr.is_empty() {
        (None, "free", None)
    } else {
        let Some(plan) = resolve_wallet_tier(&db, &owner_addr, &network).await else {
            return tier_unavailable();
        };
        plan
    };
    let x = match pending.take() {
        Ok(upload) => upload,
        Err(response) => return *response,
    };
    let files = match finish_files(&x) {
        Ok(f) => f,
        Err(e) => return bad(StatusCode::BAD_REQUEST, "incomplete", e),
    };
    let spent_ids =
        crate::removed_pages::spent_studio_project_ids(&crate::chain_reads::NodeChain(client))
            .await;
    store_site_version(&x, &files, tier.as_deref(), &spent_ids).await
}

/// Retired: a site is never posted on its own. It is part of an event deploy.
async fn gone_handler() -> Response {
    bad(
        StatusCode::GONE,
        "retired",
        "Sites are not posted on their own. Deploy the covenant with its UI from Studio.",
    )
}

/// Creator HTML only ever renders inside the event page frame: a top level visit (or any request
/// that is not a frame load) to an HTML file of a bundle is refused. Other files load as usual.
pub fn frame_request_ok(path: &str, sec_fetch_dest: Option<&str>) -> bool {
    let html = matches!(content_type(path), Some(ct) if ct.starts_with("text/html"));
    !html || sec_fetch_dest == Some("iframe")
}

pub fn site_headers(resp: &mut Response, ct: &'static str) {
    let h = resp.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static(ct));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(SITE_CSP),
    );
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("*"),
    );
    h.insert(
        "cross-origin-resource-policy",
        HeaderValue::from_static("cross-origin"),
    );
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    h.insert("permissions-policy", HeaderValue::from_static("camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), hid=(), clipboard-read=(), display-capture=()"));
}

/// The branded Covex "Page not found" page, as one self contained HTML file (an
/// event link with an unknown ?page= value shows this page, not a bare line of server text).
/// It matches the app's not found page: the 404 glyph, the heading, the one line, the search box
/// and the two buttons. No script, so the creator site CSP (script-src 'self') is kept as is.
pub const PAGE_NOT_FOUND_HTML: &str = r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Covex</title>
<style>
html,body{margin:0;min-height:100%;background:#000;color:#fff;font-family:Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:48rem;margin:0 auto;padding:4rem 1rem 6rem;box-sizing:border-box}
.col{display:flex;flex-direction:column;align-items:center;text-align:center}
.code{font-size:clamp(88px,18vw,168px);font-weight:800;line-height:.9;letter-spacing:-.06em;background:linear-gradient(180deg,rgba(73,234,203,.9),rgba(92,200,255,.35) 70%,transparent);-webkit-background-clip:text;background-clip:text;color:transparent;user-select:none}
h1{margin:.5rem 0 0;font-size:clamp(2.5rem,5vw,4rem);font-weight:800;letter-spacing:-.03em;line-height:1.05;color:#fff}
h1 span{color:#49eacb}
.lede{margin:1rem auto 0;max-width:36rem;font-size:clamp(1rem,1.4vw,1.125rem);line-height:1.55;color:#fff}
.glass{margin-top:2rem;width:100%;max-width:32rem;box-sizing:border-box;padding:1rem;text-align:left;background:rgba(9,13,18,.62);border-radius:20px;box-shadow:inset 0 0 0 1px rgba(255,255,255,.08),inset 0 1px 0 rgba(255,255,255,.04),0 24px 60px -28px rgba(0,0,0,.85)}
.row{display:flex;gap:.5rem}
.field{position:relative;flex:1;min-width:0}
.field svg{position:absolute;left:.875rem;top:50%;transform:translateY(-50%);color:rgba(255,255,255,.45)}
input{width:100%;box-sizing:border-box;min-height:3rem;border:0;border-radius:.75rem;background:rgba(255,255,255,.04);padding:0 .75rem 0 2.5rem;font:inherit;font-size:15px;color:#fff;box-shadow:inset 0 0 0 1px rgba(255,255,255,.1);outline:none}
input::placeholder{color:rgba(255,255,255,.4)}
input:focus{box-shadow:inset 0 0 0 2px rgba(73,234,203,.6)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:48px;padding:0 22px;border-radius:14px;border:0;font:inherit;font-size:15px;font-weight:600;letter-spacing:-.01em;text-decoration:none;cursor:pointer;box-sizing:border-box}
.mint{background:#49eacb;color:#04120e;box-shadow:0 10px 30px -12px rgba(73,234,203,.65)}
.mint:hover{background:#6ff0d8}
.ghost{background:rgba(255,255,255,.04);color:#f5f7fa;box-shadow:inset 0 0 0 1px rgba(255,255,255,.14)}
.ghost:hover{background:rgba(255,255,255,.08)}
.actions{margin-top:2rem;display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:.75rem}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap}
@media (min-width:640px){.wrap{padding-top:6rem;padding-bottom:8rem}.glass{padding:1.25rem}}
</style>
</head>
<body>
<div class="wrap">
<div class="col">
<div class="code" aria-hidden="true">404</div>
<h1>Page not <span>found</span></h1>
<p class="lede">This page is not here. The link may be wrong, or the page may have moved.</p>
<div class="glass">
<form class="row" role="search" method="get" action="https://covex.studio/explore" target="_top">
<label for="nf-search" class="sr">Search covenants</label>
<div class="field">
<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"></circle><path d="m21 21-4.3-4.3"></path></svg>
<input id="nf-search" type="search" name="q" placeholder="Name or txid" autocomplete="off">
</div>
<button type="submit" class="btn mint">Search</button>
</form>
</div>
<div class="actions">
<a class="btn mint" href="https://covex.studio/" target="_top">Browse covenants</a>
<a class="btn ghost" href="https://covex.studio/sandbox" target="_top">Open Build</a>
</div>
</div>
</div>
</body>
</html>
"#;

/// True when a bundle path names an HTML page (the file an event link's ?page= value opens).
pub fn is_page_file(path: &str) -> bool {
    matches!(content_type(path), Some(ct) if ct.starts_with("text/html"))
}

fn plain_not_found() -> Response {
    (StatusCode::NOT_FOUND, "not found").into_response()
}

/// A missing file of a site bundle. Inside the event frame, a missing HTML page is the branded
/// "Page not found" page (still 404). Everything else keeps the plain answer.
fn bundle_not_found(path: &str, framed: bool) -> Response {
    if framed && is_page_file(path) && path_ok(path) {
        let mut r = Response::new(Body::from(PAGE_NOT_FOUND_HTML));
        *r.status_mut() = StatusCode::NOT_FOUND;
        site_headers(&mut r, "text/html; charset=utf-8");
        r.headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        return r;
    }
    plain_not_found()
}

// Only this public response can be read by a third-party event card. Do not
// pass through the full record, scripts, signer, project files or actions.
fn embed_response(p: &Value) -> Response {
    if !listed_now(p) {
        return plain_not_found();
    }
    let record = &p["record"];
    // Keep the original JSON shape. Project fields may only become text,
    // never arbitrary nested values from a damaged record.
    let contracts: Vec<_> = record["contracts"]
        .as_array()
        .into_iter()
        .flatten()
        .take(MAX_CONTRACTS)
        .map(|c| json!({"name": c["name"].as_str()}))
        .collect();
    let roots: Vec<_> = record["roots"]
        .as_array()
        .into_iter()
        .flatten()
        .take(MAX_ROOTS)
        .map(|c| json!({"contract": c["contract"].as_str()}))
        .collect();
    Json(json!({ "ok": true, "version":1, "project": {
        "id":p["id"], "listed_now":true,
        "record":{"name":clean_text(&record["name"],120),"summary":clean_text(&record["summary"],320),
                  "contracts":contracts,"roots":roots},
        "ui":{"version":p["ui"]["version"],"review":"passed"}
    }})).into_response()
}

fn card_headers(mut r: Response) -> Response {
    let h = r.headers_mut();
    h.insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("*"),
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(
        "x-robots-tag",
        HeaderValue::from_static("noindex, nofollow"),
    );
    h.insert(
        "cross-origin-resource-policy",
        HeaderValue::from_static("cross-origin"),
    );
    r
}

async fn embed_handler(
    Extension(db): Extension<crate::db::Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(id): Path<String>,
) -> Response {
    let result =
        crate::explore_bundle::public_card(db, client, &id.to_ascii_lowercase(), |p, _| {
            embed_response(p)
        })
        .await;
    card_headers(result.unwrap_or_else(|code| code.into_response()))
}

// A read-only view of the current published site. Keep executable HTML on the
// frame-only route. Never read an editor workspace or a pending upload.
fn source_file(p: &Value, ver: u64, path: &str, text: bool) -> Option<(usize, String)> {
    let ui = &p["record"]["ui"];
    let live = &p["ui"];
    if !path_ok(path)
        || live["version"].as_u64() != Some(ver)
        || live["review"] != "passed"
        || live["digest"] != ui["digest"]
    {
        return None;
    }
    let mime = content_type(path)?;
    if text != text_asset(mime) {
        return None;
    }
    let entry = ui["entry"].as_str()?;
    let meta = check_meta(entry, &ui["files"]).ok()?;
    if ui["digest"] != manifest_digest_meta(entry, &meta) {
        return None;
    }
    meta.get(path).cloned()
}

fn source_response(bytes: Vec<u8>, size: usize, digest: &str) -> Response {
    if bytes.len() != size || sha256_hex(&bytes) != digest {
        return bad(
            StatusCode::CONFLICT,
            "ui_changed",
            "Reload the event and check the file again.",
        );
    }
    (
        [
            (header::CONTENT_TYPE, "text/plain; charset=utf-8"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; frame-ancestors 'none'; sandbox",
            ),
            (header::CACHE_CONTROL, "no-store"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"studio-source.txt\"",
            ),
        ],
        bytes,
    )
        .into_response()
}

async fn source_handler(Path(fields): Path<(String, u64, String)>) -> Response {
    read_attachment(fields, true).await
}

async fn asset_handler(Path(fields): Path<(String, u64, String)>) -> Response {
    read_attachment(fields, false).await
}

async fn read_attachment((id, ver, path): (String, u64, String), text: bool) -> Response {
    static READS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    let Ok(permit) = READS.try_acquire() else {
        return bad(
            StatusCode::TOO_MANY_REQUESTS,
            "busy",
            "Retry the download in a moment.",
        );
    };
    if !is_hex64(&id) {
        return plain_not_found();
    }
    let expected = || {
        let projects = load_arc("projects");
        let p = projects.get(&id)?;
        Some((signed_revision(p, &id)?, source_file(p, ver, &path, text)?))
    };
    let Some((revision, (size, digest))) = expected() else {
        return plain_not_found();
    };
    let full = format!("{}/sites/{id}/{ver}/files/{path}", dir());
    use tokio::io::AsyncReadExt;
    let Ok(f) = tokio::fs::File::open(full).await else {
        return plain_not_found();
    };
    let mut bytes = Vec::new();
    if f.take(size as u64 + 1)
        .read_to_end(&mut bytes)
        .await
        .is_err()
        || expected() != Some((revision, (size, digest.clone())))
    {
        return plain_not_found();
    }
    let mut r = tokio::task::spawn_blocking(move || {
        let _hold = permit;
        source_response(bytes, size, &digest)
    })
    .await
    .unwrap_or_else(|_| plain_not_found());
    if !text && r.status().is_success() {
        r.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/octet-stream"),
        );
        r.headers_mut().insert(
            header::CONTENT_DISPOSITION,
            HeaderValue::from_static("attachment; filename=\"studio-asset.bin\""),
        );
    }
    r
}

async fn bundle_handler(
    Path((id, ver, path)): Path<(String, u64, String)>,
    headers: axum::http::HeaderMap,
) -> Response {
    let id = hex_clean(&id);
    let dest = headers.get("sec-fetch-dest").and_then(|v| v.to_str().ok());
    let framed = dest == Some("iframe");
    if !is_hex64(&id) || !path_ok(&path) {
        return bundle_not_found(&path, framed);
    }
    let Some(ct) = content_type(&path) else {
        return plain_not_found();
    };
    if !frame_request_ok(&path, dest) {
        return (
            StatusCode::FORBIDDEN,
            "This event UI opens only inside its event page on Covex.",
        )
            .into_response();
    }
    match live_site_file(&id, ver, &path).await {
        Ok(b) => {
            let mut r = serve_bytes(&headers, b, ct);
            // fetch() of this version's own files only (models, level data, audio, wasm).
            if let Ok(v) = HeaderValue::from_str(&site_csp_for(&bundle_bases(&id, ver))) {
                r.headers_mut().insert(header::CONTENT_SECURITY_POLICY, v);
            }
            r
        }
        Err(StatusCode::NOT_FOUND) => bundle_not_found(&path, framed),
        Err(code) => (
            code,
            [(header::CACHE_CONTROL, "no-store")],
            "Cannot verify the current event files. Reload the event.",
        )
            .into_response(),
    }
}

// ── project covers ───────────────────────────────────────────────────────────
// One image per project, shown on Explore cards and the project page. The owner signs the sha256
// of the exact bytes (purpose "cover"); signing the sha256 of nothing removes the cover. Automated
// review only (D4): PNG, JPEG or WebP whose bytes match the type, at most COVER_MAX_BYTES, at least
// 480 by 240 pixels, at most 4096 on a side, wider than tall and at most 3 times as wide.
pub const COVER_MAX_BYTES: usize = 600 * 1024;
pub const COVER_TYPES: [&str; 5] = [
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/gif",
    "image/svg+xml",
];
/// A moving card image: an SVG drawn with CSS or SMIL animation. Covex shows it as an
/// image (no script ever runs there) and fills the live tokens {{pot}}, {{open}}, {{live}}, {{done}}.
pub const SVG_COVER_MAX_BYTES: usize = 256 * 1024;
const SVG_ELEMENTS: &[&str] = &[
    "svg",
    "g",
    "defs",
    "symbol",
    "use",
    "path",
    "rect",
    "circle",
    "ellipse",
    "line",
    "polyline",
    "polygon",
    "text",
    "tspan",
    "textpath",
    "lineargradient",
    "radialgradient",
    "stop",
    "clippath",
    "mask",
    "pattern",
    "marker",
    "filter",
    "fegaussianblur",
    "fecolormatrix",
    "feoffset",
    "femerge",
    "femergenode",
    "feblend",
    "fecomposite",
    "feflood",
    "feturbulence",
    "fedisplacementmap",
    "femorphology",
    "fecomponenttransfer",
    "fefuncr",
    "fefuncg",
    "fefuncb",
    "fefunca",
    "fedropshadow",
    "fespecularlighting",
    "fediffuselighting",
    "fepointlight",
    "fedistantlight",
    "style",
    "title",
    "desc",
    "animate",
    "animatetransform",
    "animatemotion",
    "set",
    "mpath",
    "metadata",
];

/// The automated review of an SVG card image. Ok gives its viewBox width and height.
pub fn review_svg(b: &[u8]) -> Result<(u32, u32), String> {
    if b.is_empty() || b.len() > SVG_COVER_MAX_BYTES {
        return Err(format!(
            "A moving card image (SVG) is 1 byte to {} KB.",
            SVG_COVER_MAX_BYTES / 1024
        ));
    }
    let text = std::str::from_utf8(b).map_err(|_| "The SVG is not UTF-8 text.".to_string())?;
    if text.contains('\0') {
        return Err("The SVG holds a NUL byte.".into());
    }
    let lc = text.to_ascii_lowercase();
    let bare = lc
        .replace("http://www.w3.org/2000/svg", "")
        .replace("http://www.w3.org/1999/xlink", "");
    for bad in [
        "<!doctype",
        "<!entity",
        "javascript:",
        "vbscript:",
        "data:",
        "@import",
        "expression(",
        "<?xml-stylesheet",
        "://",
    ] {
        if bare.contains(bad) {
            return Err(format!("The SVG may not contain {bad}. It draws only from its own shapes, with nothing loaded from elsewhere."));
        }
    }
    // Every url( and href points inside the file (#id).
    let mut rest = bare.as_str();
    while let Some(i) = rest.find("url(") {
        let after = rest[i + 4..].trim_start_matches([' ', '"', '\'']);
        if !after.starts_with('#') {
            return Err("A url( in the SVG must point to an id inside it (#name).".into());
        }
        rest = &rest[i + 4..];
    }
    let bytes = lc.as_bytes();
    let mut i = 0usize;
    let mut first: Option<String> = None;
    let mut in_style = false;
    while let Some(off) = lc[i..].find('<') {
        let at = i + off;
        let tail = &lc[at..];
        if tail.starts_with("<!--") {
            let end = tail.find("-->").ok_or("An SVG comment is not closed.")?;
            i = at + end + 3;
            continue;
        }
        if tail.starts_with("<![cdata[") {
            if !in_style {
                return Err("CDATA is allowed only inside a style element.".into());
            }
            let end = tail.find("]]>").ok_or("A CDATA section is not closed.")?;
            i = at + end + 3;
            continue;
        }
        if tail.starts_with("<?xml") && first.is_none() {
            let end = tail
                .find("?>")
                .ok_or("The XML declaration is not closed.")?;
            i = at + end + 2;
            continue;
        }
        let close = tail.starts_with("</");
        let start = at + if close { 2 } else { 1 };
        let mut j = start;
        while j < bytes.len()
            && (bytes[j].is_ascii_alphanumeric()
                || bytes[j] == b':'
                || bytes[j] == b'_'
                || bytes[j] == b'-')
        {
            j += 1;
        }
        let name = &lc[start..j];
        if name.is_empty() {
            return Err("The SVG has a stray < character; write it as &lt;.".into());
        }
        let local = name.rsplit(':').next().unwrap_or(name);
        if !SVG_ELEMENTS.contains(&local) {
            return Err(format!("The SVG element <{name}> is not allowed. Shapes, text, gradients, filters, style and animation are."));
        }
        let end = lc[j..]
            .find('>')
            .map(|e| j + e)
            .ok_or("An SVG tag is not closed.")?;
        let tag = &lc[j..end];
        if !close {
            if first.is_none() {
                first = Some(local.to_string());
            }
            // No event handler attributes (onload=, onclick=, ...).
            let tb = tag.as_bytes();
            for k in 0..tb.len().saturating_sub(2) {
                if (tb[k] == b' '
                    || tb[k] == b'\n'
                    || tb[k] == b'\t'
                    || tb[k] == b'\r'
                    || tb[k] == b'/')
                    && tb[k + 1] == b'o'
                    && tb[k + 2] == b'n'
                {
                    let mut m = k + 3;
                    while m < tb.len() && tb[m].is_ascii_alphabetic() {
                        m += 1;
                    }
                    while m < tb.len() && tb[m] == b' ' {
                        m += 1;
                    }
                    if m > k + 3 && m < tb.len() && tb[m] == b'=' {
                        return Err("Event handler attributes (on...) are not allowed in an SVG card image.".into());
                    }
                }
            }
            for attr in ["href", "xlink:href"] {
                let mut r = tag;
                while let Some(h) = r.find(attr) {
                    let before_ok =
                        h == 0 || matches!(r.as_bytes()[h - 1], b' ' | b'\n' | b'\t' | b'\r');
                    let v = r[h + attr.len()..].trim_start();
                    if before_ok && v.starts_with('=') {
                        let val = v[1..].trim_start().trim_start_matches(['"', '\'']);
                        if !val.starts_with('#') {
                            return Err(
                                "An href in the SVG must point to an id inside it (#name).".into(),
                            );
                        }
                    }
                    r = &r[h + attr.len()..];
                }
            }
        }
        if local == "style" {
            in_style = !close && !tag.trim_end().ends_with('/');
        }
        i = end + 1;
    }
    if first.as_deref() != Some("svg") {
        return Err("The file is not an SVG: its first element must be <svg>.".into());
    }
    // Size from the viewBox of the root element.
    let root_at = lc.find("<svg").unwrap_or(0);
    let root_end = lc[root_at..]
        .find('>')
        .map(|e| root_at + e)
        .unwrap_or(lc.len());
    let root = &text[root_at..root_end];
    let vb_at = root
        .to_ascii_lowercase()
        .find("viewbox")
        .ok_or("The SVG needs a viewBox, for example viewBox=\"0 0 1200 630\".")?;
    let v = root[vb_at + 7..]
        .trim_start()
        .trim_start_matches('=')
        .trim_start();
    let q = v.chars().next().unwrap_or(' ');
    let inner: String = v.chars().skip(1).take_while(|c| *c != q).collect();
    let nums: Vec<f64> = inner
        .split([' ', ','])
        .filter(|x| !x.is_empty())
        .filter_map(|x| x.parse().ok())
        .collect();
    if nums.len() != 4 || !(nums[2] > 0.0 && nums[3] > 0.0) {
        return Err("The SVG viewBox needs four numbers, for example 0 0 1200 630.".into());
    }
    let (w, h) = (nums[2], nums[3]);
    if w < h || w > h * 3.0 {
        return Err(format!("A card image is wider than tall and at most 3 times as wide; this viewBox is {w} by {h}. 1200 by 630 works well."));
    }
    Ok((w.round().max(1.0) as u32, h.round().max(1.0) as u32))
}

fn u16be(b: &[u8], i: usize) -> Option<u32> {
    Some(u16::from_be_bytes([*b.get(i)?, *b.get(i + 1)?]) as u32)
}
fn u24le(b: &[u8], i: usize) -> Option<u32> {
    Some(u32::from_le_bytes([
        *b.get(i)?,
        *b.get(i + 1)?,
        *b.get(i + 2)?,
        0,
    ]))
}
fn u16le(b: &[u8], i: usize) -> Option<u32> {
    Some(u16::from_le_bytes([*b.get(i)?, *b.get(i + 1)?]) as u32)
}

/// The type and pixel size an image's own header declares, or None when it is not PNG, JPEG or WebP.
pub fn image_info(b: &[u8]) -> Option<(&'static str, u32, u32)> {
    if b.len() >= 24 && b.starts_with(b"\x89PNG\r\n\x1a\n") && &b[12..16] == b"IHDR" {
        let w = u32::from_be_bytes(b[16..20].try_into().ok()?);
        let h = u32::from_be_bytes(b[20..24].try_into().ok()?);
        return Some(("image/png", w, h));
    }
    if b.len() >= 4 && b[0] == 0xff && b[1] == 0xd8 && b[2] == 0xff {
        let mut i = 2usize;
        while i + 4 <= b.len() {
            if b[i] != 0xff {
                return None;
            }
            let m = b[i + 1];
            if m == 0xff {
                i += 1;
                continue;
            }
            if m == 0xd8 || m == 0x01 || (0xd0..=0xd7).contains(&m) {
                i += 2;
                continue;
            }
            let len = u16be(b, i + 2)? as usize;
            if len < 2 {
                return None;
            }
            if matches!(m, 0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf) {
                return Some(("image/jpeg", u16be(b, i + 7)?, u16be(b, i + 5)?));
            }
            if m == 0xda || m == 0xd9 {
                return None;
            }
            i += 2 + len;
        }
        return None;
    }
    if b.len() >= 10 && (b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a")) {
        return Some(("image/gif", u16le(b, 6)?, u16le(b, 8)?));
    }
    if b.len() >= 30 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        match &b[12..16] {
            b"VP8X" => return Some(("image/webp", u24le(b, 24)? + 1, u24le(b, 27)? + 1)),
            b"VP8L" if b.get(20) == Some(&0x2f) => {
                let v = u32::from_le_bytes(b[21..25].try_into().ok()?);
                return Some(("image/webp", (v & 0x3fff) + 1, ((v >> 14) & 0x3fff) + 1));
            }
            b"VP8 " if b.get(23..26) == Some(&[0x9d, 0x01, 0x2a][..]) => {
                return Some(("image/webp", u16le(b, 26)? & 0x3fff, u16le(b, 28)? & 0x3fff))
            }
            _ => return None,
        }
    }
    None
}

/// The automated cover review. Ok gives (type, width, height).
pub fn review_cover(declared: &str, b: &[u8]) -> Result<(&'static str, u32, u32), String> {
    if declared.trim() == "image/svg+xml" {
        let (w, h) = review_svg(b)?;
        return Ok(("image/svg+xml", w, h));
    }
    if b.is_empty() || b.len() > COVER_MAX_BYTES {
        return Err(format!(
            "A cover is 1 byte to {} KB.",
            COVER_MAX_BYTES / 1024
        ));
    }
    let Some((t, w, h)) = image_info(b) else {
        return Err("A cover is a PNG, JPEG, WebP, GIF or SVG image.".into());
    };
    if declared.trim() != t {
        return Err(format!("The file says {t}, not {}.", declared.trim()));
    }
    if w < 480 || h < 240 || w > 4096 || h > 4096 {
        return Err(format!("A cover is at least 480 by 240 pixels and at most 4096 on a side; this one is {w} by {h}."));
    }
    if w < h || w > h * 3 {
        return Err(format!("A cover is wider than tall and at most 3 times as wide; this one is {w} by {h}. 1600 by 1000 fills the card exactly."));
    }
    Ok((t, w, h))
}

#[derive(Deserialize)]
struct CoverBody {
    #[serde(rename = "type", default)]
    kind: String,
    /// base64 bytes of the image the deploy declared
    data: String,
}

fn current_upload_owner(id: &str) -> Option<(u64, String)> {
    let projects = load_arc("projects");
    let p = projects.get(id)?;
    Some((
        signed_revision(p, id)?,
        p["owner_address"].as_str()?.to_owned(),
    ))
}

/// The card image follows the deploy like the UI: it must be the exact bytes the signed record
/// names, and it passes the automated review or the card shows Covex's own art instead.
async fn cover_upload_handler(
    Extension(db): Extension<crate::db::Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(id): Path<String>,
    Json(b): Json<CoverBody>,
) -> Response {
    let id = hex_clean(&id);
    let Some(bytes) = b64_decode(b.data.trim()) else {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_cover",
            "The image is not base64.",
        );
    };
    let digest = sha256_hex(&bytes);
    let reviewed = review_cover(&b.kind, &bytes);
    let Some((revision, owner_hint)) = current_upload_owner(&id) else {
        return bad(
            StatusCode::NOT_FOUND,
            "no_project",
            "No signed event with this id.",
        );
    };
    let network = platform_network();
    let Some((tier, _, _)) = resolve_wallet_tier(&db, &owner_hint, &network).await else {
        return tier_unavailable();
    };
    let spent_ids =
        crate::removed_pages::spent_studio_project_ids(&crate::chain_reads::NodeChain(client))
            .await;
    let _g = lock().lock().await;
    let mut map = load("projects");
    let Some(mut p) = map.get(&id).cloned() else {
        return bad(
            StatusCode::NOT_FOUND,
            "no_project",
            "No event with this id.",
        );
    };
    if signed_revision(&p, &id) != Some(revision)
        || p["owner_address"] != owner_hint
        || p["record"]["cover"]["size"].as_u64() != Some(bytes.len() as u64)
        || p["record"]["cover"]["sha256"].as_str() != Some(digest.as_str())
        || p["cover"]["review"].as_str() != Some("pending")
    {
        return bad(
            StatusCode::CONFLICT,
            "not_deployed",
            "This image is not the card image of the event's latest deploy.",
        );
    }
    let owner_addr = p["owner_address"].as_str().unwrap_or("");
    if !owner_addr.is_empty() && reviewed.is_ok() {
        let (mut proposed, _) = crate::wallet_storage::live_site_assets(&p, &id, &dir());
        proposed.push(crate::wallet_storage::AssetRef {
            key: digest.clone(),
            size: bytes.len() as u64,
        });
        if let (Some(c), _) = crate::wallet_storage::live_card_asset(&p, &id) {
            proposed.push(c);
        }
        let reserved = wallet_reserved_bytes(owner_addr, Some(&id));
        if let Err(e) = crate::wallet_storage::check_quota_for_update(
            &map,
            &dir(),
            owner_addr,
            p["owner_xonly"].as_str(),
            tier.as_deref(),
            &spent_ids,
            &id,
            proposed,
            reserved,
        ) {
            return quota_error_response(e);
        }
    }
    match reviewed {
        Ok((t, w, h)) => {
            if p["record"]["cover"]["type"] != t {
                return bad(
                    StatusCode::CONFLICT,
                    "not_deployed",
                    "The image type differs from the signed cover.",
                );
            }
            let ext = match t {
                "image/png" => "png",
                "image/jpeg" => "jpg",
                "image/svg+xml" => "svg",
                "image/gif" => "gif",
                _ => "webp",
            };
            let base = format!("{}/covers/{id}", dir());
            if let Err(e) = std::fs::create_dir_all(&base)
                .and_then(|_| std::fs::write(format!("{base}/{digest}.{ext}"), &bytes))
            {
                return bad(StatusCode::INTERNAL_SERVER_ERROR, "store", e.to_string());
            }
            p["cover"] = json!({ "sha256": digest, "type": t, "width": w, "height": h, "size": bytes.len(), "review": "passed", "uploaded_at": now() });
        }
        Err(e) => {
            p["cover"] = json!({ "sha256": digest, "review": "rejected", "reason": e });
        }
    }
    let cover = p["cover"].clone();
    map.insert(id.clone(), p);
    if let Err(e) = save(
        "projects",
        &map,
        &json!({"at": now(), "event": "cover", "id": id, "digest": digest}),
    ) {
        return bad(StatusCode::INTERNAL_SERVER_ERROR, "store", e);
    }
    let ok = cover["review"].as_str() == Some("passed");
    (
        if ok {
            StatusCode::OK
        } else {
            StatusCode::BAD_REQUEST
        },
        Json(json!({ "ok": ok, "cover": cover, "message": cover["reason"] })),
    )
        .into_response()
}

/// Covers and code cards have separate storage from the site bundle. Match
/// both the reviewed descriptor and the current signed declaration.
async fn display_file(
    id: &str,
    path: String,
    sha: &str,
    cover_type: Option<&str>,
) -> Option<Vec<u8>> {
    let claim = || {
        let map = load_arc("projects");
        let p = map.get(id)?;
        let revision = signed_revision(p, id)?;
        let (live, declared, max) = if let Some(kind) = cover_type {
            let cover = &p["record"]["cover"];
            if cover["type"] != kind || p["cover"]["type"] != kind {
                return None;
            }
            (&p["cover"], cover, COVER_MAX_BYTES)
        } else {
            if p["record"]["card"]["mode"] != "code" {
                return None;
            }
            (
                &p["card_code"],
                &p["record"]["card"]["code"],
                CARD_CODE_MAX_BYTES,
            )
        };
        let size = usize::try_from(declared["size"].as_u64()?).ok()?;
        if live["review"] != "passed"
            || live["sha256"] != sha
            || declared["sha256"] != sha
            || live["size"] != declared["size"]
            || !(1..=max).contains(&size)
        {
            return None;
        }
        Some((revision, size))
    };
    let expected = claim()?;
    let bytes = verified_file(path, expected.1, sha.to_owned()).await.ok()?;
    (claim() == Some(expected)).then_some(bytes)
}

async fn cover_handler(Path(key): Path<String>) -> Response {
    let Some(p) = find_project(&load_arc("projects"), &key) else {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    };
    if p["cover"]["review"].as_str() != Some("passed") {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    }
    let (Some(sha), Some(t), Some(id)) = (
        p["cover"]["sha256"].as_str(),
        p["cover"]["type"].as_str(),
        p["id"].as_str(),
    ) else {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    };
    let Some(ct) = COVER_TYPES.iter().find(|x| **x == t).copied() else {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    };
    let ext = match ct {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/svg+xml" => "svg",
        "image/gif" => "gif",
        _ => "webp",
    };
    if !is_hex64(sha) || !is_hex64(id) {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    }
    match display_file(
        id,
        format!("{}/covers/{id}/{sha}.{ext}", dir()),
        sha,
        Some(t),
    )
    .await
    {
        Some(b) => {
            let mut r = Response::new(Body::from(b));
            let h = r.headers_mut();
            h.insert(header::CONTENT_TYPE, HeaderValue::from_static(ct));
            // An SVG keeps its own inline style and animation; nothing else (no script, no loads).
            h.insert(
                header::CONTENT_SECURITY_POLICY,
                HeaderValue::from_static(if ct == "image/svg+xml" {
                    "default-src 'none'; style-src 'unsafe-inline'; sandbox"
                } else {
                    "default-src 'none'; sandbox"
                }),
            );
            h.insert(
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            );
            h.insert(
                "cross-origin-resource-policy",
                HeaderValue::from_static("cross-origin"),
            );
            h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            r
        }
        None => (StatusCode::NOT_FOUND, "not found").into_response(),
    }
}

/// The cover video: only the one.mp4 or.webm file the signed card names, from the
/// event's current reviewed site. Byte ranges are served so phones can stream it.
async fn cover_video_handler(Path(key): Path<String>, headers: axum::http::HeaderMap) -> Response {
    let nf = || (StatusCode::NOT_FOUND, "not found").into_response();
    let Some(p) = find_project(&load_arc("projects"), &key) else {
        return nf();
    };
    let (Some(id), Some(v)) = (p["id"].as_str(), p["record"]["card"]["video"].as_str()) else {
        return nf();
    };
    let lc = v.to_ascii_lowercase();
    if !is_hex64(id)
        || !path_ok(v)
        || !(lc.ends_with(".mp4") || lc.ends_with(".webm"))
        || p["record"]["card"]["mode"].as_str() == Some("code")
    {
        return nf();
    }
    let Some(ver) = p["ui"]["version"].as_u64() else {
        return nf();
    };
    if p["ui"]["review"].as_str() != Some("passed") {
        return nf();
    }
    let ct: &'static str = if lc.ends_with(".mp4") {
        "video/mp4"
    } else {
        "video/webm"
    };
    match live_site_file(id, ver, v).await {
        Ok(b) => {
            let mut r = serve_bytes(&headers, b, ct);
            let h = r.headers_mut();
            h.insert(header::CONTENT_TYPE, HeaderValue::from_static(ct));
            h.insert(
                header::CONTENT_SECURITY_POLICY,
                HeaderValue::from_static("default-src 'none'; sandbox"),
            );
            h.insert(
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            );
            h.insert(
                "cross-origin-resource-policy",
                HeaderValue::from_static("cross-origin"),
            );
            h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            r
        }
        Err(_) => nf(),
    }
}

// ── creator cards ───────────────────────────────────
// The creator designs the Explore card. In "style" mode Covex draws it from the creator's choices
// (colours, button, background, cover crop, badge, hover, which figures to show). In "code" mode
// the creator's own HTML/CSS/SVG/JS card runs in the sealed creator frame (no network, no pointer
// events, no navigation) and reads its event's data through a read only API. In both modes Covex
// draws one thing on top: the action button into the event page. Colours are adjusted here so the
// button and title text always meet WCAG AA (4.5:1), and the button label and badge cannot pose as
// Covex. Everything is part of the signed record; the code file follows the deploy like the card
// image and passes an automated review.
// Runtime stream (G5): 512 KB of card code; graphics libraries and assets load from the event's
// own site files through {{site}}, so the card file itself stays small.
pub const CARD_CODE_MAX_BYTES: usize = 512 * 1024;
pub const CARD_SHOW: [&str; 6] = ["pot", "open", "live", "done", "coins", "tier"];
const CARD_BANNED: &[&str] = &[
    "covex",
    "official",
    "verified",
    "verify",
    "claimreward",
    "reward",
    "airdrop",
    "giveaway",
    "admin",
    "support",
    "moderator",
    "seedphrase",
    "recoveryphrase",
    "privatekey",
    "doubleyour",
    "freekas",
    "kaspateam",
];
pub const CARD_DEFAULT_ACCENT: &str = "#49eacb";
pub const CARD_DEFAULT_BG: &str = "#0a0d11";

pub fn parse_hex_color(s: &str) -> Option<[u8; 3]> {
    let t = s.trim().trim_start_matches('#');
    let full: String = match t.len() {
        3 => t.chars().flat_map(|c| [c, c]).collect(),
        6 => t.to_string(),
        _ => return None,
    };
    if !full.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let v = u32::from_str_radix(&full, 16).ok()?;
    Some([(v >> 16) as u8, (v >> 8) as u8, v as u8])
}
pub fn hex_of(c: [u8; 3]) -> String {
    format!("#{:02x}{:02x}{:02x}", c[0], c[1], c[2])
}
fn lin(c: u8) -> f64 {
    let s = c as f64 / 255.0;
    if s <= 0.03928 {
        s / 12.92
    } else {
        ((s + 0.055) / 1.055).powf(2.4)
    }
}
pub fn luminance(c: [u8; 3]) -> f64 {
    0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2])
}
pub fn contrast(a: [u8; 3], b: [u8; 3]) -> f64 {
    let (x, y) = (luminance(a), luminance(b));
    (x.max(y) + 0.05) / (x.min(y) + 0.05)
}
pub fn mix(a: [u8; 3], b: [u8; 3], t: f64) -> [u8; 3] {
    let m = |x: u8, y: u8| {
        ((x as f64) * (1.0 - t) + (y as f64) * t)
            .round()
            .clamp(0.0, 255.0) as u8
    };
    [m(a[0], b[0]), m(a[1], b[1]), m(a[2], b[2])]
}
/// The colour nearest to fg (mixed toward white on dark backgrounds, black on light ones, in 5%
/// steps) that reads at `min` against every one of `bgs`.
pub fn readable_on(fg: [u8; 3], bgs: &[[u8; 3]], min: f64) -> [u8; 3] {
    let ok = |c: [u8; 3]| bgs.iter().all(|b| contrast(c, *b) >= min);
    if ok(fg) {
        return fg;
    }
    let avg = bgs.iter().map(|b| luminance(*b)).sum::<f64>() / (bgs.len().max(1) as f64);
    let target = if avg < 0.18 {
        [255, 255, 255]
    } else {
        [0, 0, 0]
    };
    for i in 1..=20 {
        let c = mix(fg, target, i as f64 * 0.05);
        if ok(c) {
            return c;
        }
    }
    target
}
/// Black or white ink on a filled button, whichever reads better (always at least 4.58:1).
pub fn ink_on(bg: [u8; 3]) -> [u8; 3] {
    let (w, k) = ([255, 255, 255], [5, 5, 10]);
    if contrast(w, bg) >= contrast(k, bg) {
        w
    } else {
        k
    }
}
fn squash(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .map(|c| match c {
            '0' => 'o',
            '1' => 'i',
            '3' => 'e',
            '5' => 's',
            '7' => 't',
            '@' => 'a',
            c => c,
        })
        .collect()
}
/// '' when a creator's short text is fine, else the reason.
pub fn card_text_problem(s: &str, max: usize, what: &str) -> String {
    if s.chars().count() > max {
        return format!("The {what} is at most {max} characters.");
    }
    if s.chars()
        .any(|c| c.is_control() || matches!(c, '<' | '>' | '{' | '}' | '\u{2013}' | '\u{2014}'))
    {
        return format!("The {what} has a character that is not allowed.");
    }
    let q = squash(s);
    if let Some(w) = CARD_BANNED.iter().find(|w| q.contains(*w)) {
        return format!("The {what} cannot say \"{w}\": it must not look like a Covex notice.");
    }
    String::new()
}
fn card_text(v: &Value, max: usize, what: &str) -> Result<String, String> {
    let s: String = v
        .as_str()
        .unwrap_or("")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let p = card_text_problem(&s, max, what);
    if p.is_empty() {
        Ok(s)
    } else {
        Err(p)
    }
}
fn pick(v: &Value, allowed: &[&str], default: &str) -> Result<String, String> {
    match v.as_str().map(str::trim) {
        None | Some("") => Ok(default.to_string()),
        Some(s) if allowed.contains(&s) => Ok(s.to_string()),
        Some(s) => Err(format!(
            "\"{}\" is not one of {}.",
            s.chars().take(20).collect::<String>(),
            allowed.join(", ")
        )),
    }
}
fn color_or(v: &Value, default: &str, what: &str) -> Result<[u8; 3], String> {
    match v.as_str().map(str::trim) {
        None | Some("") => Ok(parse_hex_color(default).unwrap()),
        Some(s) => {
            parse_hex_color(s).ok_or_else(|| format!("The {what} is a hex colour like #49eacb."))
        }
    }
}
fn pct(v: &Value, default: u64) -> u64 {
    v.as_u64()
        .or_else(|| v.as_f64().map(|f| f.round().max(0.0) as u64))
        .unwrap_or(default)
        .min(100)
}

/// The creator's card, normalized and made readable. Null when the record has none.
pub fn normalize_card(raw: &Value) -> Result<Value, String> {
    if raw.is_null() {
        return Ok(Value::Null);
    }
    if !raw.is_object() {
        return Err("The card style is a set of choices.".into());
    }
    let mode = pick(&raw["mode"], &["style", "code"], "style")?;
    let accent = color_or(&raw["accent"], CARD_DEFAULT_ACCENT, "accent colour")?;
    let label = card_text(&raw["label"], 14, "button label")?;
    let button = pick(&raw["button"], &["filled", "outline", "soft"], "filled")?;
    let bg = pick(&raw["bg"], &["solid", "gradient", "cover"], "solid")?;
    let bg_a = color_or(&raw["bg_a"], CARD_DEFAULT_BG, "background colour")?;
    let bg_b = color_or(&raw["bg_b"], CARD_DEFAULT_BG, "second background colour")?;
    let angle = raw["angle"].as_u64().unwrap_or(180) % 360;
    let fit = pick(&raw["fit"], &["cover", "contain"], "cover")?;
    let title_in = color_or(&raw["title"], "#f5f7fa", "title colour")?;
    let badge = card_text(&raw["badge"], 12, "corner badge")?;
    let hover = pick(&raw["hover"], &["none", "lift", "glow"], "lift")?;
    let mut show: Vec<&str> = vec![];
    for s in raw["show"].as_array().cloned().unwrap_or_default() {
        let s = s.as_str().unwrap_or("");
        match CARD_SHOW.iter().find(|x| **x == s) {
            Some(x) if !show.contains(x) => show.push(x),
            Some(_) => {}
            None => return Err(format!("A card can show {}.", CARD_SHOW.join(", "))),
        }
    }
    show.sort_by_key(|s| CARD_SHOW.iter().position(|x| x == s));
    // The body background the text sits on: the colour(s), or a dark scrim over the cover.
    let body: Vec<[u8; 3]> = match bg.as_str() {
        "gradient" => vec![bg_a, bg_b],
        "cover" => vec![parse_hex_color(CARD_DEFAULT_BG).unwrap(), [24, 28, 36]],
        _ => vec![bg_a],
    };
    let button_fg = match button.as_str() {
        "filled" => ink_on(accent),
        _ => {
            let mut on = body.clone();
            if button == "soft" {
                on.extend(body.iter().map(|b| mix(*b, accent, 0.18)));
            }
            readable_on(accent, &on, 4.5)
        }
    };
    let title = readable_on(title_in, &body, 4.5);
    let mut out = json!({
        "mode": mode,
        "accent": hex_of(accent),
        "label": label,
        "button": button,
        "button_fg": hex_of(button_fg),
        "bg": bg,
        "bg_a": hex_of(bg_a),
        "bg_b": hex_of(bg_b),
        "angle": angle,
        "fit": fit,
        "focus_x": pct(&raw["focus_x"], 50),
        "focus_y": pct(&raw["focus_y"], 50),
        "title": hex_of(title),
        "badge": badge,
        "hover": hover,
        "show": show,
    });
    // A moving cover video: an MP4 or WebM file of the event's own site, played
    // muted and looped on the card over the card image. The record check below makes sure the
    // site really holds that file, so the one deploy signature covers its bytes too.
    let video = raw["video"].as_str().unwrap_or("").trim().to_string();
    if !video.is_empty() {
        let lc = video.to_ascii_lowercase();
        if video.len() > 160 || !path_ok(&video) || !(lc.ends_with(".mp4") || lc.ends_with(".webm"))
        {
            return Err(
                "The cover video is an .mp4 or .webm file of the event site, named by its path."
                    .into(),
            );
        }
        out["video"] = json!(video);
    }
    if mode == "code" {
        let sha = hex_clean(raw["code"]["sha256"].as_str().unwrap_or(""));
        let size = raw["code"]["size"].as_u64().unwrap_or(0) as usize;
        if !is_hex64(&sha) || size == 0 || size > CARD_CODE_MAX_BYTES {
            return Err(format!(
                "A custom card is one HTML file of at most {} KB, named by its sha256 and size.",
                CARD_CODE_MAX_BYTES / 1024
            ));
        }
        out["code"] = json!({ "sha256": sha, "size": size });
    }
    Ok(out)
}

/// The automated review of a custom card file. The frame it runs in (Covex's sealed creator
/// frame: sandbox without allow-same-origin, connect-src 'none', no popups, no forms) cannot reach
/// the network or navigate the page, so plain words such as "://" or "fetch(" inside a library
/// are harmless and pass. What is checked: size, text, and that every
/// element that would load something points at the event's own site files through {{site}}/
/// (or a data: URI for images and fonts). Markup that would embed other pages, submit forms,
/// change the base URL or move the page is refused.
pub fn review_card_code(b: &[u8]) -> Result<(), String> {
    if b.is_empty() || b.len() > CARD_CODE_MAX_BYTES {
        return Err(format!(
            "A custom card is 1 byte to {} KB.",
            CARD_CODE_MAX_BYTES / 1024
        ));
    }
    let text = std::str::from_utf8(b).map_err(|_| "The card is not UTF-8 text.".to_string())?;
    if text.contains('\0') {
        return Err("The card holds a NUL byte.".into());
    }
    let lc = text.to_ascii_lowercase();
    for (bad, why) in [
        ("javascript:", "javascript: links"),
        ("vbscript:", "vbscript: links"),
        ("<iframe", "frames"),
        ("<frame", "frames"),
        ("<object", "embedded objects"),
        ("<embed", "embedded objects"),
        ("<portal", "portals"),
        ("<fencedframe", "frames"),
        ("<base", "a base element"),
        ("<form", "forms"),
        ("http-equiv", "meta http-equiv"),
        ("top.location", "moving the page"),
        ("parent.location", "moving the page"),
    ] {
        if lc.contains(bad) {
            return Err(format!("A card may not use {why}."));
        }
    }
    // Markup and CSS that load something: only the event's own files ({{site}}/...), a path of
    // this card's frame, or data: for images and fonts. Strings inside scripts are not markup.
    let no_scripts = regex::Regex::new(r"(?is)<script\b[^>]*>.*?</script\s*>")
        .unwrap()
        .replace_all(text, |c: &regex::Captures| {
            let whole = c.get(0).unwrap().as_str();
            let open_end = whole.find('>').map(|i| i + 1).unwrap_or(whole.len());
            format!("{}</script>", &whole[..open_end])
        })
        .into_owned();
    let ns = no_scripts
        .replace("http://www.w3.org/2000/svg", "")
        .replace("http://www.w3.org/1999/xlink", "")
        .replace("http://www.w3.org/1999/xhtml", "");
    let attr = regex::Regex::new(r#"(?i)\s(?:src|href|xlink:href|poster|data|action|formaction|srcset)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#).unwrap();
    for c in attr.captures_iter(&ns) {
        let v = c
            .get(1)
            .or(c.get(2))
            .or(c.get(3))
            .map(|m| m.as_str().trim())
            .unwrap_or("");
        if !card_ref_ok(v) {
            return Err("A card loads only the event's own site files ({{site}}/path) or data: URIs. Put libraries, images and fonts in the site files.".into());
        }
    }
    let css = regex::Regex::new(r#"(?i)url\(\s*["']?\s*([^"')\s]*)"#).unwrap();
    for c in css.captures_iter(&ns) {
        if !card_ref_ok(c.get(1).map(|m| m.as_str()).unwrap_or("")) {
            return Err("CSS in a card loads only {{site}}/ files or data: URIs.".into());
        }
    }
    let import = regex::Regex::new(r#"(?i)@import\s+(?:url\()?\s*["']?\s*([^"')\s;]*)"#).unwrap();
    for c in import.captures_iter(&ns) {
        if !c
            .get(1)
            .map(|m| m.as_str().starts_with("{{site}}/"))
            .unwrap_or(false)
        {
            return Err("A card imports CSS only from {{site}}/ files.".into());
        }
    }
    let mut rest = lc.as_str();
    while let Some(i) = rest.find("<script") {
        let tag_end = rest[i..].find('>').map(|e| i + e).unwrap_or(rest.len());
        let tag = &rest[i..tag_end];
        static SOURCE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
            regex::Regex::new(r#"\ssrc\s*=\s*["']?\s*([^"'\s>]*)"#).unwrap()
        });
        if let Some(c) = SOURCE.captures(tag) {
            if !c
                .get(1)
                .map(|m| m.as_str().starts_with("{{site}}/") || m.as_str() == CARD_KIT_REF)
                .unwrap_or(false)
            {
                return Err("A card script with src loads one of the event's own site files, <script src=\"{{site}}/lib/three.module.js\">, or the Covex graphics kit, <script src=\"{{kit}}/gfx.js\">.".into());
            }
        }
        rest = &rest[tag_end..];
    }
    Ok(())
}

/// The one Covex file a card may load besides its own site files: the graphics kit.
pub const CARD_KIT_REF: &str = "{{kit}}/gfx.js";

/// A reference a card may load: the event's own site files, a fragment, or a data: image or font.
pub fn card_ref_ok(v: &str) -> bool {
    let t = v.trim().to_ascii_lowercase();
    if t.is_empty() || t.starts_with('#') {
        return true;
    }
    if t == CARD_KIT_REF {
        return true;
    }
    if t.starts_with("{{site}}/") {
        let rest = &v.trim()[9..];
        return !rest.contains("..") && !rest.contains("//") && !rest.contains(':');
    }
    t.starts_with("data:image/")
        || t.starts_with("data:font/")
        || t.starts_with("data:application/font")
        || t.starts_with("data:audio/")
}

pub fn next_card_code(prev: &Value, rec: &Value) -> Value {
    let Some(sha) = rec["card"]["code"]["sha256"].as_str() else {
        return Value::Null;
    };
    if prev["card_code"]["sha256"].as_str() == Some(sha)
        && prev["card_code"]["review"].as_str() == Some("passed")
    {
        return prev["card_code"].clone();
    }
    json!({ "sha256": sha, "size": rec["card"]["code"]["size"], "review": "pending" })
}

#[derive(Deserialize)]
struct CardCodeBody {
    /// base64 bytes of the card file the deploy declared
    data: String,
}

async fn card_code_upload_handler(
    Extension(db): Extension<crate::db::Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(id): Path<String>,
    Json(b): Json<CardCodeBody>,
) -> Response {
    let id = hex_clean(&id);
    let Some(bytes) = b64_decode(b.data.trim()) else {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_card",
            "The card file is not base64.",
        );
    };
    let digest = sha256_hex(&bytes);
    let reviewed = review_card_code(&bytes);
    let Some((revision, owner_hint)) = current_upload_owner(&id) else {
        return bad(
            StatusCode::NOT_FOUND,
            "no_project",
            "No signed event with this id.",
        );
    };
    let network = platform_network();
    let Some((tier, _, _)) = resolve_wallet_tier(&db, &owner_hint, &network).await else {
        return tier_unavailable();
    };
    let spent_ids =
        crate::removed_pages::spent_studio_project_ids(&crate::chain_reads::NodeChain(client))
            .await;
    let _g = lock().lock().await;
    let mut map = load("projects");
    let Some(mut p) = map.get(&id).cloned() else {
        return bad(
            StatusCode::NOT_FOUND,
            "no_project",
            "No event with this id.",
        );
    };
    if signed_revision(&p, &id) != Some(revision)
        || p["owner_address"] != owner_hint
        || p["record"]["card"]["code"]["size"].as_u64() != Some(bytes.len() as u64)
        || p["record"]["card"]["code"]["sha256"].as_str() != Some(digest.as_str())
        || p["card_code"]["review"].as_str() != Some("pending")
    {
        return bad(
            StatusCode::CONFLICT,
            "not_deployed",
            "This file is not the custom card of the event's latest deploy.",
        );
    }
    let owner_addr = p["owner_address"].as_str().unwrap_or("");
    if !owner_addr.is_empty() && reviewed.is_ok() {
        let (mut proposed, _) = crate::wallet_storage::live_site_assets(&p, &id, &dir());
        if let (Some(c), _) = crate::wallet_storage::live_cover_asset(&p, &id) {
            proposed.push(c);
        }
        proposed.push(crate::wallet_storage::AssetRef {
            key: digest.clone(),
            size: bytes.len() as u64,
        });
        let reserved = wallet_reserved_bytes(owner_addr, Some(&id));
        if let Err(e) = crate::wallet_storage::check_quota_for_update(
            &map,
            &dir(),
            owner_addr,
            p["owner_xonly"].as_str(),
            tier.as_deref(),
            &spent_ids,
            &id,
            proposed,
            reserved,
        ) {
            return quota_error_response(e);
        }
    }
    match reviewed {
        Ok(()) => {
            if !is_hex64(&id) {
                return bad(StatusCode::BAD_REQUEST, "bad_id", "Bad event id.");
            }
            let base = format!("{}/cards/{id}", dir());
            if let Err(e) = std::fs::create_dir_all(&base)
                .and_then(|_| std::fs::write(format!("{base}/{digest}.html"), &bytes))
            {
                return bad(StatusCode::INTERNAL_SERVER_ERROR, "store", e.to_string());
            }
            p["card_code"] = json!({ "sha256": digest, "size": bytes.len(), "review": "passed", "uploaded_at": now() });
        }
        Err(e) => {
            p["card_code"] = json!({ "sha256": digest, "review": "rejected", "reason": e });
        }
    }
    let card = p["card_code"].clone();
    map.insert(id.clone(), p);
    if let Err(e) = save(
        "projects",
        &map,
        &json!({"at": now(), "event": "card_code", "id": id, "digest": digest}),
    ) {
        return bad(StatusCode::INTERNAL_SERVER_ERROR, "store", e);
    }
    let ok = card["review"].as_str() == Some("passed");
    (
        if ok {
            StatusCode::OK
        } else {
            StatusCode::BAD_REQUEST
        },
        Json(json!({ "ok": ok, "card_code": card, "message": card["reason"] })),
    )
        .into_response()
}

/// The reviewed card file as plain text. Only Covex's card frame reads it (and runs it sealed);
/// opened directly it is text in a sandbox and never runs on this origin.
async fn card_code_handler(Path(key): Path<String>) -> Response {
    let Some(p) = find_project(&load_arc("projects"), &key) else {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    };
    let (Some("passed"), Some(sha), Some(id)) = (
        p["card_code"]["review"].as_str(),
        p["card_code"]["sha256"].as_str(),
        p["id"].as_str(),
    ) else {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    };
    if !is_hex64(sha) || !is_hex64(id) {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    }
    match display_file(id, format!("{}/cards/{id}/{sha}.html", dir()), sha, None).await {
        Some(b) => {
            let mut r = Response::new(Body::from(b));
            let h = r.headers_mut();
            h.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/plain; charset=utf-8"),
            );
            h.insert(
                header::CONTENT_SECURITY_POLICY,
                HeaderValue::from_static("default-src 'none'; sandbox"),
            );
            h.insert(
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            );
            h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            r
        }
        None => (StatusCode::NOT_FOUND, "not found").into_response(),
    }
}

// ── root and lineage indexing ──────────────────────────────────
// A deployed event's coins are its roots and every coin that descends from them by covenant id.
// Roots are indexed when the event is deployed (also a root funded long before the deploy), again
// on every read when one is missing (events deployed before this fix, a lost store), and a root
// already followed is taken into the event that deploys it. Descendants come from hints, and from
// the block walk: a transaction that spends a followed coin and creates a coin of one of the
// event's contracts (state from a CVX1 payload, or the contract's own compiled state) is followed.

/// The state baked into a contract's compiled script (the constructor's state), hex. Empty for a
/// contract that keeps no state.
pub fn compiled_state_hex(c: &Value) -> String {
    let script = c["script_hex"].as_str().unwrap_or("");
    let (pre, suf) = (
        c["code_prefix_hex"].as_str().unwrap_or("").len(),
        c["code_suffix_hex"].as_str().unwrap_or("").len(),
    );
    if c["state_len"].as_u64().unwrap_or(0) == 0
        || pre + suf > script.len()
        || !script.starts_with(c["code_prefix_hex"].as_str().unwrap_or(""))
    {
        return String::new();
    }
    script[pre..script.len() - suf].to_string()
}

/// Store key of a coin row: its covenant id, or plain:<txid>:<index> for a plain script coin.
pub fn coin_key(row: &Value) -> String {
    row["plain_key"]
        .as_str()
        .map(String::from)
        .unwrap_or_else(|| row["covenant_id"].as_str().unwrap_or("").to_string())
}

/// Checks one record root against the chain. Ok(Some(row)) when it is unspent at its contract's
/// address (with its state, if given) and carries the stated covenant id; Ok(None) when it is not
/// unspent there; Err for a node error or a covenant id that does not match.
pub async fn verify_root(
    chain: &dyn PlatformChain,
    c: &Value,
    r: &Value,
) -> Result<Option<Value>, (StatusCode, &'static str, String)> {
    let (txid, idx, cid) = (
        r["txid"].as_str().unwrap_or(""),
        r["index"].as_u64().unwrap_or(0) as u32,
        r["covenant_id"].as_str().unwrap_or(""),
    );
    let given = r["state_hex"].as_str().unwrap_or("");
    let redeem = if given.is_empty() {
        hex::decode(c["script_hex"].as_str().unwrap_or("")).unwrap_or_default()
    } else {
        match hex::decode(given).ok().and_then(|st| redeem_for(c, &st)) {
            Some(rd) => rd,
            None => {
                return Err((
                    StatusCode::BAD_REQUEST,
                    "root_state",
                    format!(
                        "The state given for root {}:{} does not fit {}.",
                        &txid[..12.min(txid.len())],
                        idx,
                        r["contract"].as_str().unwrap_or("")
                    ),
                ))
            }
        }
    };
    let addr = if given.is_empty() {
        c["address"]
            .as_str()
            .map(String::from)
            .unwrap_or_else(|| p2sh_address(&redeem))
    } else {
        p2sh_address(&redeem)
    };
    let utxos = chain
        .utxos(&addr)
        .await
        .map_err(|e| (StatusCode::SERVICE_UNAVAILABLE, "node", e))?;
    let Some(u) = utxos.iter().find(|u| u.tx_id == txid && u.index == idx) else {
        return Ok(None);
    };
    // A missing binding feed proves neither a plain coin nor the claimed
    // covenant. Keep old projects readable, but never index a new root on
    // the basis of its submitted ID alone.
    let ids = chain.covenant_ids(&addr).await.ok_or_else(|| (
        StatusCode::SERVICE_UNAVAILABLE, "root_binding_unavailable",
        "Cannot verify the root coin's covenant binding right now. Retry when the node is available.".to_string(),
    ))?;
    let on_chain = ids.get(&(txid.to_string(), idx)).map(String::as_str);
    if cid.is_empty() && on_chain.is_some() {
        return Err((
            StatusCode::CONFLICT,
            "root_cid",
            "This coin is a covenant coin. Give its covenant id.".into(),
        ));
    }
    if !cid.is_empty() && on_chain != Some(cid) {
        return Err((
            StatusCode::CONFLICT,
            "root_cid",
            "The root coin's covenant id on Kaspa is not the one given.".into(),
        ));
    }
    let state_hex = if given.is_empty() {
        compiled_state_hex(c)
    } else {
        given.to_string()
    };
    let mut row = json!({ "covenant_id": cid, "txid": txid, "index": idx, "value": u.amount, "address": addr, "contract": r["contract"], "state_hex": state_hex, "redeem_hex": hex::encode(&redeem), "parent_covenant_id": null, "seen_at": now(), "genesis_txid": txid, "history": [{ "txid": txid, "index": idx, "seen_at": now() }] });
    if cid.is_empty() {
        row["plain_key"] = json!(plain_key(txid, idx));
    }
    Ok(Some(row))
}

/// May event `id` take over a coin row that names `current` as its event? Only
/// a row with no event, a row of an event that no longer exists, or a row of the same owner.
fn may_take(current: &str, id: &str, owner: &str, projects: &BTreeMap<String, Value>) -> bool {
    current.is_empty()
        || current == id
        || projects
            .get(current)
            .map(|p| p["owner_xonly"].as_str() == Some(owner))
            .unwrap_or(true)
}

/// Puts verified root rows into the store under event `id`, takes the already followed roots in
/// `adopt` (and their descendants) into it, and returns whether anything changed.
pub fn put_roots(
    coins: &mut BTreeMap<String, Value>,
    rows: Vec<Value>,
    adopt: &[String],
    id: &str,
    owner: &str,
    projects: &BTreeMap<String, Value>,
) -> bool {
    let mut changed = false;
    for mut row in rows {
        let key = coin_key(&row);
        if key.is_empty() {
            continue;
        }
        if let Some(prev) = coins.get(&key) {
            if !may_take(
                prev["project_id"].as_str().unwrap_or(""),
                id,
                owner,
                projects,
            ) {
                continue;
            }
            // Same coin seen before: keep what the store already learned about its path.
            if prev["txid"] == row["txid"] && prev["index"] == row["index"] {
                if prev["project_id"].as_str() != Some(id) {
                    let mut p2 = prev.clone();
                    p2["project_id"] = json!(id);
                    coins.insert(key, p2);
                    changed = true;
                }
                continue;
            }
            if let Some(h) = prev["history"].as_array() {
                let mut hist = h.clone();
                hist.extend(row["history"].as_array().cloned().unwrap_or_default());
                row["history"] = json!(hist);
            }
        }
        row["project_id"] = json!(id);
        coins.insert(key, row);
        changed = true;
    }
    for key in adopt {
        if let Some(prev) = coins.get(key).cloned() {
            if prev["project_id"].as_str() != Some(id)
                && may_take(
                    prev["project_id"].as_str().unwrap_or(""),
                    id,
                    owner,
                    projects,
                )
            {
                let mut p2 = prev;
                p2["project_id"] = json!(id);
                coins.insert(key.clone(), p2);
                changed = true;
            }
        }
    }
    adopt_lineage(coins, id, owner, projects) || changed
}

/// Every coin whose parent covenant id is a coin of event `id` belongs to `id` too (unless another
/// owner's live event holds it). Repeats until nothing moves, so grandchildren follow.
pub fn adopt_lineage(
    coins: &mut BTreeMap<String, Value>,
    id: &str,
    owner: &str,
    projects: &BTreeMap<String, Value>,
) -> bool {
    let mut changed = false;
    for _ in 0..64 {
        let mine: std::collections::HashSet<String> = coins
            .iter()
            .filter(|(_, c)| c["project_id"].as_str() == Some(id))
            .map(|(k, _)| k.clone())
            .collect();
        let take: Vec<String> = coins
            .iter()
            .filter(|(_, c)| c["project_id"].as_str() != Some(id))
            .filter(|(_, c)| {
                c["parent_covenant_id"]
                    .as_str()
                    .map(|p| mine.contains(p))
                    .unwrap_or(false)
            })
            .filter(|(_, c)| may_take(c["project_id"].as_str().unwrap_or(""), id, owner, projects))
            .map(|(k, _)| k.clone())
            .collect();
        if take.is_empty() {
            break;
        }
        for k in take {
            if let Some(c) = coins.get_mut(&k) {
                c["project_id"] = json!(id);
            }
        }
        changed = true;
    }
    changed
}

/// The roots of a deployed event that the store does not follow under it yet.
pub fn missing_roots(coins: &BTreeMap<String, Value>, p: &Value) -> Vec<Value> {
    let pid = p["id"].as_str().unwrap_or("");
    p["record"]["roots"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|r| {
            let cid = r["covenant_id"].as_str().unwrap_or("");
            let key = if cid.is_empty() {
                plain_key(
                    r["txid"].as_str().unwrap_or(""),
                    r["index"].as_u64().unwrap_or(0) as u32,
                )
            } else {
                cid.to_string()
            };
            coins
                .get(&key)
                .map(|c| c["project_id"].as_str() != Some(pid))
                .unwrap_or(true)
        })
        .collect()
}

fn reindex_gate() -> &'static std::sync::Mutex<HashMap<String, i64>> {
    static G: std::sync::OnceLock<std::sync::Mutex<HashMap<String, i64>>> =
        std::sync::OnceLock::new();
    G.get_or_init(|| std::sync::Mutex::new(HashMap::new()))
}

/// Brings a deployed event's missing roots into the store (verified against the chain), at most
/// once a minute per event while something stays missing. Returns how many rows changed.
pub async fn reindex_roots(chain: &dyn PlatformChain, p: &Value) -> usize {
    let pid = p["id"].as_str().unwrap_or("").to_string();
    let owner = p["owner_xonly"].as_str().unwrap_or("").to_string();
    let missing = missing_roots(&load("coins"), p);
    if missing.is_empty() || pid.is_empty() {
        return 0;
    }
    {
        let mut g = reindex_gate().lock().unwrap_or_else(|e| e.into_inner());
        if g.get(&pid).map(|t| now() - t < 60).unwrap_or(false) {
            return 0;
        }
        g.insert(pid.clone(), now());
    }
    let mut rows = vec![];
    for r in &missing {
        let Some(c) = p["compiled"].get(r["contract"].as_str().unwrap_or("")) else {
            continue;
        };
        if let Ok(Some(row)) = verify_root(chain, c, r).await {
            rows.push(row);
        }
    }
    if rows.is_empty() {
        return 0;
    }
    let n = rows.len();
    let _g = lock().lock().await;
    let mut coins = load("coins");
    let projects = load("projects");
    if projects.get(&pid) != Some(p) {
        return 0;
    }
    if put_roots(&mut coins, rows, &[], &pid, &owner, &projects) {
        let _ = save(
            "coins",
            &coins,
            &json!({"at": now(), "event": "reindex_roots", "id": pid, "n": n}),
        );
        return n;
    }
    0
}

/// The contracts of event `p` whose coins are never followed: its companion contracts.
pub fn companion_names(p: &Value) -> std::collections::HashSet<String> {
    p["record"]["contracts"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .filter(|c| {
            c["companion_of"]
                .as_str()
                .map(|s| !s.is_empty())
                .unwrap_or(false)
        })
        .filter_map(|c| c["name"].as_str().map(String::from))
        .collect()
}

pub type LineageOutput = (u32, String, Vec<u8>, Vec<u8>, u64);

/// Shared immutable snapshots for resolving script collisions in mixed spends.
#[derive(Default)]
pub(crate) struct LineageOwners {
    pub(crate) coins: Arc<BTreeMap<String, Value>>,
    pub(crate) projects: Arc<BTreeMap<String, Value>>,
}

impl LineageOwners {
    pub(crate) fn current() -> Self {
        Self {
            coins: load_arc("coins"),
            projects: load_arc("projects"),
        }
    }
}

/// What one transaction that spends a coin of event `p` tells: the outputs that are coins of the
/// event's contracts, as (output index, contract, state, redeem, value). The state comes from a
/// CVX1 payload entry, or is the contract's compiled state when the output is that exact script.
/// Nothing is kept unless its P2SH script is exactly the output the transaction created.
pub fn lineage_outputs(p: &Value, tx: &crate::chain_discovery::TxView) -> Vec<LineageOutput> {
    let names: Vec<String> = p["record"]["contracts"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .filter_map(|c| c["name"].as_str().map(String::from))
        .collect();
    let p2sh = |rd: &[u8]| {
        let mut s = vec![0xaa, 0x20];
        s.extend_from_slice(&blake2b32(rd));
        s.push(0x87);
        s
    };
    let skip = companion_names(p);
    let mut out: Vec<LineageOutput> = vec![];
    if let Some(entries) = parse_cvx1(&tx.payload) {
        for (o, ci, st) in entries {
            let (Some(name), Some((value, spk))) =
                (names.get(ci as usize), tx.outputs.get(o as usize))
            else {
                continue;
            };
            if skip.contains(name) {
                continue;
            }
            let Some(rd) = p["compiled"].get(name).and_then(|c| redeem_for(c, &st)) else {
                continue;
            };
            if *spk == p2sh(&rd) && !out.iter().any(|x| x.0 == o as u32) {
                out.push((o as u32, name.clone(), st, rd, *value));
            }
        }
    }
    for (i, (value, spk)) in tx.outputs.iter().enumerate() {
        if out.iter().any(|x| x.0 == i as u32) {
            continue;
        }
        for name in names.iter().filter(|n| !skip.contains(*n)) {
            let Some(c) = p["compiled"].get(name) else {
                continue;
            };
            let Ok(rd) = hex::decode(c["script_hex"].as_str().unwrap_or("")) else {
                continue;
            };
            if !rd.is_empty() && *spk == p2sh(&rd) {
                let st = hex::decode(compiled_state_hex(c)).unwrap_or_default();
                out.push((i as u32, name.clone(), st, rd, *value));
                break;
            }
        }
    }
    out
}

/// Outpoint -> (store key, event id) of every followed covenant coin, cached by the store's mtime.
fn followed() -> Arc<HashMap<(String, u32), (String, String)>> {
    type Cache = (
        Option<std::time::SystemTime>,
        Arc<HashMap<(String, u32), (String, String)>>,
    );
    static C: std::sync::OnceLock<std::sync::Mutex<Cache>> = std::sync::OnceLock::new();
    let m = std::fs::metadata(format!("{}/coins.json", dir()))
        .and_then(|m| m.modified())
        .ok();
    let cell = C.get_or_init(|| std::sync::Mutex::new((None, Arc::new(HashMap::new()))));
    let mut g = cell.lock().unwrap_or_else(|e| e.into_inner());
    if m.is_some() && g.0 == m {
        return g.1.clone();
    }
    let mut map = HashMap::new();
    for (k, c) in load("coins") {
        let (Some(t), Some(i), Some(pid)) = (
            c["txid"].as_str(),
            c["index"].as_u64(),
            c["project_id"].as_str(),
        ) else {
            continue;
        };
        if !c["covenant_id"].as_str().unwrap_or("").is_empty() {
            map.insert((t.to_string(), i as u32), (k, pid.to_string()));
        }
    }
    *g = (m, Arc::new(map));
    g.1.clone()
}

/// Block walk hook (crawler): follows every followed coin of a deployed event into the coins its
/// spending transaction creates (same covenant id: the coin moved on; a new covenant id: a child
/// whose parent is the spent coin). The covenant id comes from the node's record of the new coin.
pub async fn observe_block(block: &kaspa_rpc_core::RpcBlock) {
    let fol = followed();
    if fol.is_empty() {
        return;
    }
    for tx in &block.transactions {
        let Some(v) = crate::chain_discovery::view_of(tx) else {
            continue;
        };
        let spent: Vec<(String, String)> = v
            .inputs
            .iter()
            .filter_map(|i| fol.get(i).cloned())
            .collect();
        if spent.is_empty() {
            continue;
        }
        for (_, pid) in &spent {
            crate::site_history::note(pid, &v.tx_id);
        }
        let projects = load("projects");
        let mut rows = vec![];
        for (spent_key, pid) in &spent {
            let Some(p) = projects.get(pid) else { continue };
            for (o, contract, st, rd, value) in lineage_outputs(p, &v) {
                let addr = p2sh_address(&rd);
                let Some(lines) = crate::broadcast::covenant_id_lines(&addr).await else {
                    continue;
                };
                let Some(cid) = parse_covenant_lines(&lines)
                    .get(&(v.tx_id.clone(), o))
                    .cloned()
                else {
                    continue;
                };
                let parent = if &cid == spent_key {
                    Value::Null
                } else {
                    json!(spent_key)
                };
                rows.push((cid, pid.clone(), json!({ "covenant_id": "", "txid": v.tx_id, "index": o, "value": value, "address": addr, "contract": contract, "state_hex": hex::encode(&st), "redeem_hex": hex::encode(&rd), "project_id": pid, "parent_covenant_id": parent, "seen_at": now() })));
            }
        }
        if rows.is_empty() {
            continue;
        }
        let _g = lock().lock().await;
        let mut coins = load("coins");
        let n = record_lineage(&mut coins, rows, &v.tx_id);
        if n == 0 {
            continue;
        }
        let _ = save(
            "coins",
            &coins,
            &json!({"at": now(), "event": "follow", "txid": v.tx_id, "n": n}),
        );
    }
}

fn record_lineage(
    coins: &mut BTreeMap<String, Value>,
    rows: Vec<(String, String, Value)>,
    txid: &str,
) -> usize {
    // The same redeem script can be deployed by several events. A script
    // match alone cannot move a known ID, or identify an ambiguous new child.
    let mut candidates = HashMap::new();
    for (cid, pid, row) in &rows {
        if !coins.contains_key(cid) {
            let parent = (pid.clone(), row["parent_covenant_id"].clone());
            let first = candidates
                .entry(cid.clone())
                .or_insert_with(|| Some(parent.clone()));
            if first.as_ref() != Some(&parent) {
                *first = None;
            }
        }
    }
    let mut n = 0;
    for (cid, pid, mut row) in rows {
        if candidates.get(&cid) == Some(&None) {
            continue;
        }
        row["covenant_id"] = json!(cid);
        let prev = coins.get(&cid).cloned();
        if prev.as_ref().is_some_and(|x| {
            x["project_id"].as_str() != Some(pid.as_str())
                || !row["parent_covenant_id"].is_null()
                || (x["txid"] == row["txid"] && x["index"] == row["index"])
        }) {
            continue;
        }
        if row["parent_covenant_id"].is_null() {
            row["parent_covenant_id"] = prev
                .as_ref()
                .map(|x| x["parent_covenant_id"].clone())
                .unwrap_or(Value::Null);
        }
        row["genesis_txid"] = prev
            .as_ref()
            .and_then(|x| x.get("genesis_txid").cloned())
            .unwrap_or(json!(txid));
        let mut hist = prev
            .as_ref()
            .and_then(|x| x["history"].as_array().cloned())
            .unwrap_or_default();
        hist.push(json!({ "txid": txid, "index": row["index"], "seen_at": now() }));
        if hist.len() > 64 {
            hist.drain(..hist.len() - 64);
        }
        row["history"] = json!(hist);
        coins.insert(cid, row);
        n += 1;
    }
    n
}

// ── latest coin tracking (gap 8) ─────────────────────────────────────────────
/// CVX1 payload: "CVX1" | u8 count | per entry: u16 output index | u16 contract index | u16 state
/// length | state bytes (little endian). Contract index is the position in the project's list.
pub fn parse_cvx1(payload: &[u8]) -> Option<Vec<(u16, u16, Vec<u8>)>> {
    if payload.len() < 5 || &payload[..4] != b"CVX1" {
        return None;
    }
    let n = payload[4] as usize;
    let mut at = 5;
    let mut out = vec![];
    for _ in 0..n {
        if at + 6 > payload.len() {
            return None;
        }
        let rd = |i: usize| u16::from_le_bytes([payload[i], payload[i + 1]]);
        let (o, c, l) = (rd(at), rd(at + 2), rd(at + 4) as usize);
        at += 6;
        if at + l > payload.len() {
            return None;
        }
        out.push((o, c, payload[at..at + l].to_vec()));
        at += l;
    }
    Some(out)
}

pub fn redeem_for(compiled: &Value, state: &[u8]) -> Option<Vec<u8>> {
    let len = compiled["state_len"].as_u64()? as usize;
    if len == 0 || state.len() != len {
        return None;
    }
    let mut r = hex::decode(compiled["code_prefix_hex"].as_str()?).ok()?;
    r.extend_from_slice(state);
    r.extend(hex::decode(compiled["code_suffix_hex"].as_str()?).ok()?);
    Some(r)
}

#[derive(Deserialize)]
pub struct HintBody {
    project_id: String,
    txid: String,
    #[serde(default)]
    outputs: Vec<HintOut>,
    #[serde(default)]
    payload_hex: Option<String>,
    #[serde(default)]
    parent_covenant_id: Option<String>,
}
#[derive(Deserialize, Clone)]
pub struct HintOut {
    index: u32,
    contract: String,
    state_hex: String,
}

// A participant may retry after losing an HTTP response. Only the exact
// same indexed observation is idempotent. The node checks still run first.
fn same_hint(previous: &Value, observed: &Value) -> bool {
    [
        "project_id",
        "contract",
        "covenant_id",
        "txid",
        "index",
        "value",
        "state_hex",
        "redeem_hex",
        "address",
        "parent_covenant_id",
    ]
    .iter()
    .all(|field| previous[*field] == observed[*field])
}

pub async fn hint(chain: &dyn PlatformChain, b: HintBody) -> Response {
    let pid = hex_clean(&b.project_id);
    let txid = hex_clean(&b.txid);
    if !is_hex64(&txid) {
        return bad(StatusCode::BAD_REQUEST, "bad_tx", "txid is 64 hex");
    }
    let Some(p) = load_arc("projects").get(&pid).cloned() else {
        return bad(
            StatusCode::NOT_FOUND,
            "no_project",
            "No project with this id.",
        );
    };
    let names: Vec<String> = p["record"]["contracts"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .filter_map(|c| c["name"].as_str().map(String::from))
        .collect();
    let mut outs = b.outputs.clone();
    if let Some(ph) = &b.payload_hex {
        if let Some(entries) = hex::decode(ph.trim()).ok().and_then(|x| parse_cvx1(&x)) {
            for (o, c, s) in entries {
                if let Some(n) = names.get(c as usize) {
                    outs.push(HintOut {
                        index: o as u32,
                        contract: n.clone(),
                        state_hex: hex::encode(s),
                    });
                }
            }
        }
    }
    if outs.is_empty() || outs.len() > 16 {
        return bad(
            StatusCode::BAD_REQUEST,
            "no_outputs",
            "Name 1 to 16 outputs, or pass a CVX1 payload.",
        );
    }
    let skip = companion_names(&p);
    let outs: Vec<HintOut> = outs
        .into_iter()
        .filter(|o| !skip.contains(&o.contract))
        .collect();
    if outs.is_empty() {
        return bad(StatusCode::BAD_REQUEST, "companion", "Those outputs are coins of a companion contract. Covex does not follow them on their own.");
    }
    let mut accepted = vec![];
    for o in outs {
        let Some(comp) = p["compiled"].get(&o.contract) else {
            return bad(
                StatusCode::BAD_REQUEST,
                "bad_contract",
                "That contract is not in this project.",
            );
        };
        let Some(state) = hex::decode(o.state_hex.trim()).ok() else {
            return bad(StatusCode::BAD_REQUEST, "bad_state", "state_hex is hex");
        };
        let Some(redeem) = redeem_for(comp, &state) else {
            return bad(
                StatusCode::BAD_REQUEST,
                "bad_state",
                "The state is not the length this contract keeps.",
            );
        };
        let addr = p2sh_address(&redeem);
        let utxos = match chain.utxos(&addr).await {
            Ok(u) => u,
            Err(e) => return bad(StatusCode::SERVICE_UNAVAILABLE, "node", e),
        };
        let Some(u) = utxos.iter().find(|u| u.tx_id == txid && u.index == o.index) else {
            return bad(StatusCode::CONFLICT, "not_unspent", "That output is not unspent at the address of this contract and state. Send the hint right after the transaction is accepted.");
        };
        let Some(cid) = chain
            .covenant_ids(&addr)
            .await
            .and_then(|m| m.get(&(txid.clone(), o.index)).cloned())
        else {
            return bad(
                StatusCode::CONFLICT,
                "no_covenant",
                "The output carries no covenant id on Kaspa.",
            );
        };
        accepted.push(json!({
            "covenant_id": cid, "txid": txid, "index": o.index, "value": u.amount, "address": addr,
            "contract": o.contract, "state_hex": hex::encode(&state), "redeem_hex": hex::encode(&redeem),
            "project_id": pid, "parent_covenant_id": b.parent_covenant_id.as_deref().map(hex_clean),
            "seen_at": now(),
        }));
    }
    let _g = lock().lock().await;
    let mut coins = load_arc("coins");
    let mut inserted = 0;
    for a in &mut accepted {
        let cid = a["covenant_id"].as_str().unwrap_or("").to_string();
        let prev = coins.get(&cid);
        if let Some(existing) = prev.filter(|p| same_hint(p, a)) {
            a["seen_at"] = existing["seen_at"].clone();
            continue;
        }
        let mut row = a.clone();
        row["genesis_txid"] = prev
            .and_then(|x| x.get("genesis_txid").cloned())
            .unwrap_or(json!(txid));
        let mut hist = prev
            .and_then(|x| x["history"].as_array().cloned())
            .unwrap_or_default();
        hist.push(json!({ "txid": txid, "index": a["index"], "seen_at": now() }));
        if hist.len() > 64 {
            hist.drain(..hist.len() - 64);
        }
        row["history"] = json!(hist);
        Arc::make_mut(&mut coins).insert(cid, row);
        inserted += 1;
    }
    if inserted != 0 {
        if let Err(e) = save(
            "coins",
            &coins,
            &json!({"at": now(), "event": "hint", "project": pid, "txid": txid, "n": inserted}),
        ) {
            return bad(StatusCode::INTERNAL_SERVER_ERROR, "store", e);
        }
    }
    Json(json!({ "ok": true, "coins": accepted })).into_response()
}

async fn hint_handler(
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Json(b): Json<HintBody>,
) -> Response {
    hint(&NodeReader(client), b).await
}

async fn live_of(chain: &dyn PlatformChain, c: &Value) -> Option<bool> {
    let addr = c["address"].as_str()?;
    let u = chain.utxos(addr).await.ok()?;
    Some(u.iter().any(|x| {
        Some(x.tx_id.as_str()) == c["txid"].as_str() && Some(x.index as u64) == c["index"].as_u64()
    }))
}

async fn coin_handler(
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(cid): Path<String>,
) -> Response {
    let cid = hex_clean(&cid);
    let Some(c) = load_arc("coins").get(&cid).cloned() else {
        return bad(
            StatusCode::NOT_FOUND,
            "unknown",
            "No hint for this covenant id yet.",
        );
    };
    let live = live_of(&NodeReader(client), &c).await;
    Json(json!({ "ok": true, "coin": c, "unspent": live })).into_response()
}

/// A preview may describe tracked outpoints only. Never combine this node
/// observation with a last-known child balance from a different observation.
pub(crate) async fn locked_of(chain: &dyn PlatformChain, rows: &[Value]) -> Option<(u64, usize)> {
    if rows.is_empty() || rows.len() > 200 {
        return None;
    }
    let mut seen = std::collections::HashSet::new();
    let mut by_addr: HashMap<&str, Vec<Coin>> = HashMap::new();
    let (mut sum, mut open) = (0u64, 0usize);
    for c in rows {
        let a = c["address"].as_str()?.trim();
        let tx = c["txid"].as_str()?.to_ascii_lowercase();
        let index = u32::try_from(c["index"].as_u64()?).ok()?;
        if a.is_empty() || !is_hex64(&tx) || !seen.insert((tx.clone(), index)) {
            return None;
        }
        if !by_addr.contains_key(a) {
            if by_addr.len() >= 16 {
                return None;
            }
            by_addr.insert(a, chain.utxos(a).await.ok()?);
        }
        let mut matches = by_addr
            .get(a)?
            .iter()
            .filter(|x| x.tx_id.eq_ignore_ascii_case(&tx) && x.index == index);
        if let Some(u) = matches.next() {
            if matches.next().is_some() {
                return None;
            }
            sum = sum.checked_add(u.amount)?;
            open += 1;
        }
    }
    // A zero here cannot establish the absence of other (child) outputs.
    (sum > 0).then_some((sum, open))
}

/// the last answer the node gave for each followed coin ("txid:index"), so a
/// failed node read never turns a live coin into a spent one in the instances answer.
static LAST_UNSPENT: std::sync::Mutex<Option<HashMap<String, bool>>> = std::sync::Mutex::new(None);

fn last_unspent_set(key: &str, live: bool) {
    let mut g = LAST_UNSPENT.lock().unwrap_or_else(|e| e.into_inner());
    g.get_or_insert_with(HashMap::new)
        .insert(key.to_string(), live);
}

fn last_unspent_get(key: &str) -> Option<bool> {
    let g = LAST_UNSPENT.lock().unwrap_or_else(|e| e.into_inner());
    g.as_ref().and_then(|m| m.get(key).copied())
}

#[derive(Deserialize)]
struct InstQuery {
    contract: Option<String>,
}

async fn instances_handler(
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(id): Path<String>,
    Query(q): Query<InstQuery>,
) -> Response {
    match instances_value(client, id, q.contract).await {
        Ok(body) => Json(body).into_response(),
        Err(r) => r,
    }
}

/// The instances answer as a value (for the Explore batch).
/// None means contradictory or unavailable data. Null means the node
/// actually returned a list without this outpoint. Never infer a score from
/// the age of the address, project, or a previous coin in the same covenant.
fn observed_instance(c: &Value, rows: &[crate::scale_cache::ObservedUtxo]) -> Option<Value> {
    let txid = c["txid"].as_str().filter(|s| is_hex64(s))?;
    let index = u32::try_from(c["index"].as_u64()?).ok()?;
    let mut matches = rows
        .iter()
        .filter(|u| u.index == index && u.tx_id.eq_ignore_ascii_case(txid));
    let Some(coin) = matches.next() else {
        return Some(Value::Null);
    };
    let expected = c["value"]
        .as_u64()
        .or_else(|| c["value"].as_str()?.parse().ok())?;
    if matches.next().is_some() || coin.amount != expected || coin.amount == 0 {
        return None;
    }
    let lock = coin.p2sh_hash?;
    if Address::new(Prefix::Mainnet, Version::ScriptHash, &lock).to_string()
        != c["address"].as_str()?
    {
        return None;
    }
    let daa = match coin.block_daa_score {
        0 | u64::MAX => None,
        n => Some(n.to_string()),
    };
    Some(json!({
        "txid": coin.tx_id,
        "index": coin.index,
        "value_sompi": coin.amount.to_string(),
        "block_daa_score": daa,
        "script_public_key_hex": format!("aa20{}87", hex::encode(lock))
    }))
}

pub async fn instances_value(
    client: Arc<KaspaRpcClient>,
    id: String,
    want: Option<String>,
) -> Result<Value, Response> {
    let id = hex_clean(&id);
    let Some(p) = find_project(&load_arc("projects"), &id) else {
        return Err(bad(
            StatusCode::NOT_FOUND,
            "no_project",
            "No project with this id.",
        ));
    };
    let pid = p["id"].as_str().unwrap_or("").to_string();
    // all of the event's coins unless ?contract= names one contract (Explore sums the
    // locked KAS of every coin; the event's own counts filter by its instance contract themselves).
    let chain = NodeReader(client);
    reindex_roots(&chain, &p).await;

    let store = load_arc("coins");
    let mut matching: Vec<_> = store
        .values()
        .filter(|c| c["project_id"].as_str() == Some(pid.as_str()))
        .filter(|c| {
            want.as_deref()
                .map(|w| c["contract"].as_str() == Some(w))
                .unwrap_or(true)
        })
        .collect();
    matching.sort_by_key(|c| std::cmp::Reverse(c["seen_at"].as_i64().unwrap_or(0)));
    let truncated = matching.len() > 200;
    // Keep heavyweight history and redeem scripts out of the list and the working set.
    let rows: Vec<Value> = matching
        .into_iter()
        .take(200)
        .map(|coin| {
            let mut row = serde_json::Map::new();
            if let Some(fields) = coin.as_object() {
                for (name, value) in fields {
                    if !matches!(
                        name.as_str(),
                        "redeem_hex" | "history" | "observation" | "unspent_from" | "unspent"
                    ) {
                        row.insert(name.clone(), value.clone());
                    }
                }
            }
            Value::Object(row)
        })
        .collect();
    drop(store);
    // Single flight per address. No detached work survives the request. The
    // overall deadline also bounds the time a busy node can delay this list.
    let mut by_addr = HashMap::new();
    let addresses: std::collections::BTreeSet<_> = rows
        .iter()
        .filter_map(|c| {
            c["address"]
                .as_str()
                .filter(|v| !v.is_empty())
                .map(String::from)
        })
        .collect();
    let mut jobs = tokio::task::JoinSet::new();
    let mut remaining = addresses.into_iter();
    let limit = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        while jobs.len() < 4 {
            let Some(address) = remaining.next() else {
                break;
            };
            let reader = NodeReader(chain.0.clone());
            jobs.spawn(async move {
                let found = reader.observe(&address).await.ok();
                (address, found)
            });
        }
        match tokio::time::timeout_at(limit, jobs.join_next()).await {
            Ok(Some(Ok((address, Some(found))))) => {
                by_addr.insert(address, found);
            }
            Ok(Some(_)) => continue,
            Ok(None) | Err(_) => break,
        }
    }
    drop(jobs);
    let mut failed = 0usize;
    let out: Vec<Value> = rows
        .into_iter()
        .map(|mut c| {
            let live = c["address"].as_str().and_then(|a| by_addr.get(a));
            let outpoint = c["txid"]
                .as_str()
                .filter(|txid| is_hex64(txid))
                .zip(c["index"].as_u64());
            let key =
                outpoint.map(|(txid, index)| format!("{}:{}", txid.to_ascii_lowercase(), index));
            match live.and_then(|rows| observed_instance(&c, rows)) {
                Some(observation) => {
                    let held = !observation.is_null();
                    if let Some(k) = &key {
                        last_unspent_set(k, held);
                    }
                    c["unspent"] = json!(held);
                    if held {
                        c["observation"] = observation;
                    }
                }
                None => {
                    failed += 1;
                    if let Some(known) = key.as_deref().and_then(last_unspent_get) {
                        c["unspent"] = json!(known);
                        c["unspent_from"] = json!("last_good");
                    } else {
                        c["unspent"] = Value::Null;
                    }
                }
            }
            c
        })
        .collect();
    // An unfiltered read (Explore card, the event's locked figure) also tells the
    // event's unspent child coins (ticket stubs, entry deposits): KAS the covenant still holds in
    // coins Covex does not follow on their own. A separate field, never instance rows, so reads
    // filtered by contract (gameplay) are byte for byte as before and skip this work.
    let mut body = json!({ "ok": true, "project": pid, "instances": out });
    if truncated {
        body["truncated"] = json!(true);
    }
    if failed > 0 {
        body["node_read"] = json!(false);
        body["failed_reads"] = json!(failed);
    }
    if want.is_none() {
        if let Some(a) = crate::child_coins::read(&chain, &p).await {
            body["children"] = a.to_json();
        }
    }
    Ok(body)
}

pub fn routes() -> Router {
    Router::new()
        .route("/platform/challenge", get(challenge_handler))
        .route("/platform/storage", get(storage_handler))
        .route("/platform/digest", post(digest_handler))
        .route(
            "/platform/projects",
            get(list_handler).post(publish_handler),
        )
        .route("/platform/projects/:key", get(one_handler))
        .route("/platform/projects/:key/history", get(history_handler))
        .route("/platform/projects/:key/unlist", post(unlist_handler))
        .route("/platform/projects/:key/hide", post(hide_handler))
        .route("/platform/projects/:key/show", post(show_handler))
        .route(
            "/platform/projects/:key/hide-check",
            get(hide_check_handler),
        )
        .route("/platform/projects/:key/instances", get(instances_handler))
        .route("/platform/kinds", get(kinds_handler))
        .route("/platform/site-digest", post(gone_handler))
        .route("/platform/projects/:key/site", post(gone_handler))
        .route("/platform/projects/:key/site/live", post(gone_handler))
        .route(
            "/platform/projects/:key/site/begin",
            post(upload_begin_handler),
        )
        .route(
            "/platform/uploads/:up/chunk",
            post(upload_chunk_handler).layer(DefaultBodyLimit::max(CHUNK_MAX * 2)),
        )
        .route("/platform/uploads/:up/finish", post(upload_finish_handler))
        .route("/platform/hints", post(hint_handler))
        .route("/platform/coins/:cid", get(coin_handler))
        .route(
            "/platform/projects/:key/attestations/:label",
            get(attest_handler),
        )
        .route(
            "/platform/projects/:key/cover",
            get(cover_handler)
                .post(cover_upload_handler)
                .layer(DefaultBodyLimit::max(1024 * 1024)),
        )
        .route(
            "/platform/projects/:key/cover-video",
            get(cover_video_handler),
        )
        .route(
            "/platform/projects/:key/card",
            get(card_code_handler)
                .post(card_code_upload_handler)
                .layer(DefaultBodyLimit::max(1024 * 1024)),
        )
        .route("/platform/by-claim/:hash", get(by_claim_handler))
        .route(
            "/platform/projects/:key/source/:ver/*path",
            get(source_handler),
        )
        .route(
            "/platform/projects/:key/asset/:ver/*path",
            get(asset_handler),
        )
        .route("/platform/projects/:key/embed", get(embed_handler))
        .route("/site-bundle/:id/:ver/*path", get(bundle_handler))
}

#[cfg(test)]
mod tests {
    mod event_capacity;
    #[tokio::test]
    async fn embed_only_exposes_public_summary_for_listed_events() {
        let id = "11".repeat(32);
        let mut p = signed_fixture(
            [4u8; 32],
            &id,
            serde_json::json!({"name":"Example","contracts":[{"name":"Sample","source":"omitted"}]}),
            false,
        );
        p["ui"] = serde_json::json!({"review":"passed","version":1});
        let r = super::card_headers(super::embed_response(&p));
        assert_eq!(r.status(), 200);
        assert_eq!(r.headers()["access-control-allow-origin"], "*");
        assert_eq!(r.headers()["cache-control"], "no-store");
        assert_eq!(r.headers()["x-robots-tag"], "noindex, nofollow");
        let b = axum::body::to_bytes(r.into_body(), 4096).await.unwrap();
        let v: serde_json::Value = serde_json::from_slice(&b).unwrap();
        assert_eq!(v["version"], 1);
        assert_eq!(
            v["project"]["record"]["contracts"][0],
            serde_json::json!({"name":"Sample"})
        );
        assert!(v["project"].get("signature").is_none());
        p["ui"]["review"] = serde_json::json!("flagged");
        assert_eq!(super::embed_response(&p).status(), 404);
    }

    #[test]
    fn public_source_matches_active_manifest_only() {
        let body = b"<html>Studio</html>";
        let digest = super::sha256_hex(body);
        let ui = super::normalize_ui(&serde_json::json!({"entry":"ui/index.html","files":{
            "ui/index.html":{"size":body.len(),"sha256":digest},
            "photo.png":{"size":4,"sha256":super::sha256_hex(b"test")}
        }}))
        .unwrap();
        let mut p = serde_json::json!({"record":{"ui":ui},"ui":{"version":7,"review":"passed","digest":ui["digest"]}});
        let get = |p: &serde_json::Value| super::source_file(p, 7, "ui/index.html", true);
        assert_eq!(get(&p), Some((body.len(), digest)));
        assert!(super::source_file(&p, 6, "ui/index.html", true).is_none());
        assert!(super::source_file(&p, 7, "ui/index.html", false).is_none());
        assert!(super::source_file(&p, 7, "photo.png", false).is_some());
        for path in ["photo.png", "index.html", "../index.html", "private.js"] {
            assert!(super::source_file(&p, 7, path, true).is_none());
        }
        p["ui"]["review"] = serde_json::json!("pending");
        assert!(get(&p).is_none());
        p["ui"]["review"] = serde_json::json!("passed");
        p["record"]["ui"]["files"]["photo.png"]["size"] = serde_json::json!(42);
        assert!(get(&p).is_none());
    }

    #[test]
    fn public_source_is_inert_and_byte_checked() {
        let b = b"<!doctype html>\r\n";
        let digest = super::sha256_hex(b);
        let r = super::source_response(b.to_vec(), b.len(), &digest);
        assert_eq!(r.status(), 200);
        assert_eq!(r.headers()["content-type"], "text/plain; charset=utf-8");
        assert_eq!(r.headers()["x-content-type-options"], "nosniff");
        assert!(r.headers()["content-security-policy"]
            .to_str()
            .unwrap()
            .contains("sandbox"));
        assert_eq!(
            super::source_response(b.to_vec(), b.len() + 1, &digest).status(),
            409
        );
        assert_eq!(
            super::source_response(vec![32; b.len()], b.len(), &digest).status(),
            409
        );
    }
    #[test]
    fn explore_fix_1216_last_unspent_memory() {
        super::last_unspent_set("ab:1", true);
        assert_eq!(super::last_unspent_get("ab:1"), Some(true));
        super::last_unspent_set("ab:1", false);
        assert_eq!(super::last_unspent_get("ab:1"), Some(false));
        assert_eq!(super::last_unspent_get("cd:0"), None);
    }
    #[test]
    fn video_files_are_site_files_with_their_own_limit() {
        assert_eq!(content_type("assets/a.mp4"), Some("video/mp4"));
        assert_eq!(content_type("assets/a.WEBM"), Some("video/webm"));
        assert_eq!(content_type("assets/a.mov"), None);
        assert_eq!(file_limit("assets/a.mp4"), BUNDLE_MAX_VIDEO);
        assert_eq!(file_limit("assets/a.png"), BUNDLE_MAX_MEDIA);
        assert_eq!(file_limit("assets/engine.wasm"), BUNDLE_MAX_MEDIA);
        assert_eq!(file_limit("app.js"), BUNDLE_MAX_FILE);
        assert_eq!(file_limit_text("a.webm"), "250 MB");
    }

    #[test]
    fn runtime_g4_web_files_are_site_files_with_real_headers() {
        for (p, ct) in [
            ("m.wasm", "application/wasm"),
            ("m.glb", "model/gltf-binary"),
            ("m.gltf", "model/gltf+json"),
            ("i.avif", "image/avif"),
            ("f.woff", "font/woff"),
            ("a.m4a", "audio/mp4"),
            ("a.ogg", "audio/ogg"),
            ("d.csv", "text/csv; charset=utf-8"),
            ("s.frag", "text/plain; charset=utf-8"),
            ("s.vert", "text/plain; charset=utf-8"),
            ("d.json", "application/json"),
            ("b.bin", "application/octet-stream"),
        ] {
            assert_eq!(content_type(p), Some(ct), "{p}");
        }
        for p in [
            "x.php", "x.exe", "x.sh", "x.htm", "x.xhtml", "x.svgz", "x.swf", "x.jar",
        ] {
            assert_eq!(content_type(p), None, "{p}");
        }
        let mut files = BTreeMap::new();
        files.insert(
            "index.html".to_string(),
            b"<!doctype html><title>x</title>".to_vec(),
        );
        files.insert("e.wasm".to_string(), b"\0asm\x01\0\0\0".to_vec());
        files.insert("m.glb".to_string(), b"glTF\x02\0\0\0".to_vec());
        files.insert("a.ogg".to_string(), b"OggS\0\x02".to_vec());
        files.insert("f.woff".to_string(), b"wOFF\0\x01".to_vec());
        files.insert("d.csv".to_string(), b"a,b\n1,2\n".to_vec());
        assert!(review_bundle(&files, "index.html").is_ok());
        files.insert("e.wasm".to_string(), b"<html>not wasm</html>".to_vec());
        assert!(review_bundle(&files, "index.html")
            .unwrap_err()
            .contains("not a real WebAssembly"));
        files.insert("e.wasm".to_string(), b"\0asm\x01\0\0\0".to_vec());
        files.insert("m.glb".to_string(), b"MZ executable".to_vec());
        assert!(review_bundle(&files, "index.html")
            .unwrap_err()
            .contains("glTF"));
    }

    #[test]
    fn runtime_g4_inert_scripts_import_maps_and_outside_links() {
        assert!(!has_inline_script(
            r#"<script type="x-shader/x-vertex">void main(){gl_Position=vec4(0.);}</script><script type="application/ld+json">{"@type":"Event"}</script>"#
        ));
        assert!(!has_inline_script(
            r#"<script type="importmap">{"imports":{"three":"./lib/three.module.js","three/addons/":"./lib/addons/"}}</script>"#
        ));
        assert!(has_inline_script(
            r#"<script type="importmap">{"imports":{"three":"https://cdn.example/three.js"}}</script>"#
        ));
        assert!(has_inline_script(
            r#"<script type="importmap">{"imports":{"x":"../../other/x.js"}}</script>"#
        ));
        assert!(has_inline_script(
            r#"<script type="module">import x from './a.js'</script>"#
        ));
        assert!(has_inline_script(r#"<script>alert(1)</script>"#));
        assert!(has_inline_script(
            r#"<script type="text/javascript">1</script>"#
        ));
        assert!(has_inline_script(
            r#"<script type="speculationrules">{"prefetch":[]}</script>"#
        ));
        let mut files = BTreeMap::new();
        files.insert("index.html".to_string(), br#"<a href="https://kaspa.stream/blocks">Explorer</a><a href='mailto:a@b.c'>Mail</a><img src="a.png">"#.to_vec());
        assert!(review_bundle(&files, "index.html").is_ok());
        for bad in [
            r#"<img src="https://e.x/a.png">"#,
            r#"<link rel=stylesheet href="https://e.x/a.css">"#,
            r#"<form action="https://e.x"></form>"#,
            r#"<video poster="//e.x/p.png"></video>"#,
            r#"<a href="javascript:alert(1)">x</a>"#,
        ] {
            files.insert("index.html".to_string(), bad.as_bytes().to_vec());
            assert!(review_bundle(&files, "index.html").is_err(), "{bad}");
        }
    }

    #[test]
    fn runtime_g3_site_policy_stays_sealed_and_fetch_is_scoped_to_its_own_folder() {
        let id = "ab".repeat(32);
        let p = site_csp_for(&bundle_bases(&id, 3));
        assert!(p.starts_with("sandbox allow-scripts allow-forms allow-pointer-lock;"));
        for no in [
            "allow-same-origin",
            "allow-top-navigation",
            "allow-popups",
            "allow-modals",
            "'unsafe-eval'",
            "connect-src 'self'",
            "connect-src *",
        ] {
            assert!(!p.contains(no), "{no}");
        }
        assert!(p.contains("script-src 'self' 'wasm-unsafe-eval';"));
        assert!(p.contains("worker-src blob:;"));
        assert!(p.contains(&format!("connect-src https://covex.studio/api/site-bundle/{id}/3/ https://www.covex.studio/api/site-bundle/{id}/3/ https://api.covex.studio/site-bundle/{id}/3/ data: blob:;")));
        assert!(!p.contains("/api/platform") && !p.contains("/api/covenant"));
        // Anything that is not a plain https folder leaves fetch closed.
        assert_eq!(
            site_csp_for(&["https://covex.studio/api/".into(), "https://x y/".into()]),
            SITE_CSP
        );
        assert_eq!(site_csp_for(&["https://covex.studio/api".into()]), SITE_CSP);
        assert_eq!(site_csp_for(&[]), SITE_CSP);
        assert!(SITE_CSP.contains("connect-src 'none'"));
    }

    #[test]
    fn runtime_g12_caps() {
        assert_eq!(
            (MAX_CONTRACTS, MAX_ROOTS, MAX_STEPS, BUNDLE_MAX_FILES),
            (32, 64, 64, 1000)
        );
    }

    #[test]
    fn video_bytes_must_match_the_type() {
        let mut mp4 = vec![0, 0, 0, 24];
        mp4.extend_from_slice(b"ftypisom\0\0\0\0");
        assert!(video_bytes_ok("video/mp4", &mp4));
        assert!(!video_bytes_ok(
            "video/mp4",
            b"not a video at all, just text"
        ));
        let mut webm = vec![0x1a, 0x45, 0xdf, 0xa3];
        webm.extend_from_slice(&[0u8; 12]);
        assert!(video_bytes_ok("video/webm", &webm));
        assert!(!video_bytes_ok("video/webm", &mp4));
        assert!(video_bytes_ok("image/png", b"x"));
        let mut files = BTreeMap::new();
        files.insert(
            "index.html".to_string(),
            b"<!doctype html><title>x</title>".to_vec(),
        );
        files.insert(
            "assets/a.mp4".to_string(),
            b"plain text pretending to be video".to_vec(),
        );
        assert!(review_bundle(&files, "index.html")
            .unwrap_err()
            .contains("not a real MP4"));
        files.insert("assets/a.mp4".to_string(), mp4);
        assert!(review_bundle(&files, "index.html").is_ok());
    }

    #[test]
    fn a_big_video_passes_the_manifest_check_but_a_big_image_does_not() {
        let h = "ab".repeat(32);
        let ok = json!({ "index.html": { "size": 10, "sha256": h }, "assets/v.mp4": { "size": 10 * 1024 * 1024, "sha256": h } });
        assert!(check_meta("index.html", &ok).is_ok());
        let big_video = json!({ "index.html": { "size": 10, "sha256": h }, "assets/v.mp4": { "size": BUNDLE_MAX_VIDEO + 1, "sha256": h } });
        assert!(check_meta("index.html", &big_video)
            .unwrap_err()
            .contains("250 MB"));
        let big_image = json!({ "index.html": { "size": 10, "sha256": h }, "assets/v.png": { "size": BUNDLE_MAX_MEDIA + 1, "sha256": h } });
        assert!(check_meta("index.html", &big_image)
            .unwrap_err()
            .contains("100 MB"));
        let big_js = json!({ "index.html": { "size": 10, "sha256": h }, "app.js": { "size": BUNDLE_MAX_FILE + 1, "sha256": h } });
        assert!(check_meta("index.html", &big_js)
            .unwrap_err()
            .contains("16 MB"));
        let too_much = json!({ "index.html": { "size": 10, "sha256": h }, "assets/a.mp4": { "size": 200 * 1024 * 1024, "sha256": h }, "assets/b.mp4": { "size": 200 * 1024 * 1024, "sha256": h }, "assets/c.mp4": { "size": 200 * 1024 * 1024, "sha256": h } });
        assert!(check_meta("index.html", &too_much)
            .unwrap_err()
            .contains("500 MB"));
    }

    #[test]
    fn byte_ranges_for_seeking() {
        assert_eq!(parse_range("bytes=0-99", 1000), Some(Ok((0, 99))));
        assert_eq!(parse_range("bytes=900-", 1000), Some(Ok((900, 999))));
        assert_eq!(parse_range("bytes=-100", 1000), Some(Ok((900, 999))));
        assert_eq!(parse_range("bytes=990-5000", 1000), Some(Ok((990, 999))));
        assert_eq!(parse_range("bytes=1000-", 1000), Some(Err(())));
        assert_eq!(parse_range("bytes=5-2", 1000), Some(Err(())));
        assert_eq!(parse_range("bytes=0-1,5-6", 1000), None);
        assert_eq!(parse_range("items=0-1", 1000), None);
        let mut h = axum::http::HeaderMap::new();
        h.insert(header::RANGE, HeaderValue::from_static("bytes=2-4"));
        let r = serve_bytes(&h, vec![0, 1, 2, 3, 4, 5, 6], "video/mp4");
        assert_eq!(r.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            r.headers().get(header::CONTENT_RANGE).unwrap(),
            "bytes 2-4/7"
        );
        assert_eq!(r.headers().get(header::ACCEPT_RANGES).unwrap(), "bytes");
        let full = serve_bytes(&axum::http::HeaderMap::new(), vec![1, 2, 3], "image/png");
        assert_eq!(full.status(), StatusCode::OK);
    }

    #[test]
    fn creator_card_t60u() {
        // No card: the record normalizes exactly as before (no key).
        let mut raw = json!({});
        assert!(normalize_card(&raw["card"]).unwrap().is_null());
        // Defaults and readable colours.
        let c = normalize_card(&json!({})).unwrap();
        assert_eq!(c["mode"], "style");
        assert_eq!(c["button"], "filled");
        assert_eq!(c["show"], json!([]));
        let fg = parse_hex_color(c["button_fg"].as_str().unwrap()).unwrap();
        assert!(contrast(fg, parse_hex_color(c["accent"].as_str().unwrap()).unwrap()) >= 4.5);
        // Any accent gets ink that reads at AA on a filled button.
        for hex in [
            "#777777", "#ff0000", "#00ff00", "#0000ff", "#ffff00", "#7f7f00", "#123", "#fff",
            "#000",
        ] {
            let c = normalize_card(&json!({ "accent": hex })).unwrap();
            let (a, f) = (
                parse_hex_color(c["accent"].as_str().unwrap()).unwrap(),
                parse_hex_color(c["button_fg"].as_str().unwrap()).unwrap(),
            );
            assert!(contrast(a, f) >= 4.5, "{hex}");
        }
        // Outline text on a dark body is lifted until it reads; title on a light gradient darkens.
        let c = normalize_card(&json!({ "accent": "#202040", "button": "outline" })).unwrap();
        assert!(
            contrast(
                parse_hex_color(c["button_fg"].as_str().unwrap()).unwrap(),
                parse_hex_color(CARD_DEFAULT_BG).unwrap()
            ) >= 4.5
        );
        let c = normalize_card(
            &json!({ "bg": "gradient", "bg_a": "#ffffff", "bg_b": "#eeeeee", "title": "#f0f0f0" }),
        )
        .unwrap();
        let t = parse_hex_color(c["title"].as_str().unwrap()).unwrap();
        assert!(contrast(t, [255, 255, 255]) >= 4.5 && contrast(t, [238, 238, 238]) >= 4.5);
        let c = normalize_card(&json!({ "button": "soft", "accent": "#3355ff" })).unwrap();
        assert!(
            contrast(
                parse_hex_color(c["button_fg"].as_str().unwrap()).unwrap(),
                parse_hex_color(CARD_DEFAULT_BG).unwrap()
            ) >= 4.5
        );
        // Labels and badges: presets, custom, length, impersonation.
        assert_eq!(
            normalize_card(&json!({ "label": "  Join   now " })).unwrap()["label"],
            "Join now"
        );
        assert!(normalize_card(&json!({ "label": "Fifteen chars!!" })).is_err());
        for bad in [
            "Covex",
            "C0VEX play",
            "Official",
            "Verified",
            "Claim reward",
            "Airdrop",
            "c-o-v-e-x",
        ] {
            assert!(normalize_card(&json!({ "label": bad })).is_err(), "{bad}");
            assert!(normalize_card(&json!({ "badge": bad })).is_err(), "{bad}");
        }
        assert!(normalize_card(&json!({ "badge": "Thirteen chrs" })).is_err());
        assert!(normalize_card(&json!({ "badge": "<b>" })).is_err());
        assert_eq!(
            normalize_card(&json!({ "badge": "Season 2" })).unwrap()["badge"],
            "Season 2"
        );
        // Choices and figures.
        assert!(normalize_card(&json!({ "button": "neon" })).is_err());
        assert!(normalize_card(&json!({ "hover": "spin" })).is_err());
        assert!(normalize_card(&json!({ "accent": "teal" })).is_err());
        // Every supported field must survive deduplication in canonical order.
        let repeated: Vec<_> = CARD_SHOW.iter().rev().chain(CARD_SHOW.iter()).collect();
        assert_eq!(
            normalize_card(&json!({ "show": repeated })).unwrap()["show"],
            json!(CARD_SHOW)
        );
        assert!(normalize_card(&json!({ "show": ["tvl"] })).is_err());
        let c = normalize_card(
            &json!({ "fit": "contain", "focus_x": 120, "focus_y": 12.4, "angle": 400 }),
        )
        .unwrap();
        assert_eq!(
            (
                c["focus_x"].as_u64(),
                c["focus_y"].as_u64(),
                c["angle"].as_u64()
            ),
            (Some(100), Some(12), Some(40))
        );
        // Code mode needs the file's sha256 and size.
        assert!(normalize_card(&json!({ "mode": "code" })).is_err());
        let c = normalize_card(
            &json!({ "mode": "code", "code": { "sha256": "ab".repeat(32), "size": 900 } }),
        )
        .unwrap();
        assert_eq!(c["code"]["size"], 900);
        assert!(normalize_card(&json!({ "mode": "code", "code": { "sha256": "ab".repeat(32), "size": CARD_CODE_MAX_BYTES + 1 } })).is_err());
        // Style mode drops any code.
        assert!(normalize_card(
            &json!({ "mode": "style", "code": { "sha256": "ab".repeat(32), "size": 900 } })
        )
        .unwrap()["code"]
            .is_null());
        // next_card_code follows the record.
        raw["card"] = json!({ "code": { "sha256": "cd".repeat(32), "size": 10 } });
        assert_eq!(next_card_code(&json!({}), &raw)["review"], "pending");
        let prev = json!({ "card_code": { "sha256": "cd".repeat(32), "review": "passed" } });
        assert_eq!(next_card_code(&prev, &raw)["review"], "passed");
        assert!(next_card_code(&prev, &json!({})).is_null());
    }

    #[test]
    fn creator_card_code_review_t61u() {
        let ok = br#"<!doctype html><style>body{margin:0;background:#111}@keyframes s{to{transform:rotate(1turn)}}</style>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle r="4" cx="5" cy="5"/></svg>
<img src="data:image/png;base64,AAAA"><p id="pot">{{pot}}</p>
<script>covexCard.on(function (d) { document.getElementById('pot').textContent = d.assets[0].text; });</script>"#;
        assert!(review_card_code(ok).is_ok());
        let bad = |s: &str| review_card_code(s.as_bytes()).is_err();
        assert!(bad("<img src='https://x.example/a.png'>"));
        assert!(bad("<img src=\"//x.example/a.png\">"));
        assert!(bad("<script src=\"/site-sdk/v1.js\"></script>"));
        assert!(bad("<iframe></iframe>"));
        assert!(bad("<form></form>"));
        assert!(bad("<link rel=stylesheet href=a.css>"));
        assert!(bad("<meta http-equiv=refresh content=0>"));
        // Runtime stream G5: the sealed frame has no network, so library words pass.
        assert!(review_card_code(b"<script>fetch('/api'); var u = 'https://threejs.org'; new WebSocket('x'); var h = location.href;</script>").is_ok());
        assert!(review_card_code(br#"<script type="module" src="{{site}}/cover/main.js"></script><img src="{{site}}/still.webp"><link rel=stylesheet href="{{site}}/c.css"><style>@font-face{src:url({{site}}/f.woff2)}</style>"#).is_ok());
        assert!(review_card_code(
            br#"<script src="{{kit}}/gfx.js"></script><canvas id=c></canvas>"#
        )
        .is_ok());
        assert!(bad("<script src=\"{{kit}}/other.js\"></script>"));
        assert!(bad("<script src=\"{{kit}}/../x.js\"></script>"));
        assert!(bad("<script src=\"{{site}}/../x.js\"></script>"));
        assert!(bad("<script src=\"{{site}}/https://x.js\"></script>"));
        assert!(bad("<img src=\"/api/site-bundle/x/1/a.png\">"));
        assert!(bad("<style>.a{background:url(https://e.x/a.png)}</style>"));
        assert!(bad("<script>top.location='x'</script>"));
        assert!(review_card_code(&vec![b'a'; 400 * 1024]).is_ok());
        assert!(bad("<a href='javascript:alert(1)'>x</a>"));
        assert!(bad("<style>@import 'x.css';</style>"));
        assert!(bad(""));
        assert!(review_card_code(&vec![b'a'; CARD_CODE_MAX_BYTES + 1]).is_err());
        assert!(review_card_code(&[0xff, 0xfe]).is_err());
    }

    #[test]
    fn svg_card_image_review_t36u() {
        let ok = br##"<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1200 630"><defs><linearGradient id="g"><stop offset="0" stop-color="#49eacb"/></linearGradient></defs><style><![CDATA[@media (prefers-reduced-motion: reduce){*{animation:none}} .a{fill:url(#g)}]]></style><rect class="a" width="1200" height="630"/><circle cx="10" cy="10" r="5"><animate attributeName="r" values="5;9;5" dur="2s" repeatCount="indefinite"/></circle><use href="#g"/><text x="20" y="40">{{pot}}</text><!-- note --></svg>"##;
        assert_eq!(
            review_cover("image/svg+xml", ok).unwrap(),
            ("image/svg+xml", 1200, 630)
        );
        let bad = |s: &str| review_cover("image/svg+xml", s.as_bytes()).is_err();
        assert!(
            bad(r##"<svg viewBox="0 0 1200 630"><script>alert(1)</script></svg>"##),
            "script"
        );
        assert!(
            bad(r##"<svg viewBox="0 0 1200 630"><foreignObject/></svg>"##),
            "foreignObject"
        );
        assert!(
            bad(r##"<svg viewBox="0 0 1200 630" onload="x()"/>"##),
            "handler"
        );
        assert!(
            bad(r##"<svg viewBox="0 0 1200 630"><rect onclick ="x()"/></svg>"##),
            "handler with space"
        );
        assert!(
            bad(r##"<svg viewBox="0 0 1200 630"><image href="https://e.x/a.png"/></svg>"##),
            "image"
        );
        assert!(
            bad(r##"<svg viewBox="0 0 1200 630"><use href="https://e.x/a.svg#x"/></svg>"##),
            "external use"
        );
        assert!(
            bad(r##"<svg viewBox="0 0 1200 630"><use xlink:href="data:x"/></svg>"##),
            "data use"
        );
        assert!(
            bad(r##"<svg viewBox="0 0 1200 630"><rect style="fill:url(http://e.x/f)"/></svg>"##),
            "external url"
        );
        assert!(
            bad(r##"<!DOCTYPE svg [<!ENTITY a "b">]><svg viewBox="0 0 1200 630"/>"##),
            "entity"
        );
        assert!(
            bad(r##"<svg viewBox="0 0 1200 630"><style>@import 'x.css';</style></svg>"##),
            "import"
        );
        assert!(bad(r##"<svg viewBox="0 0 600 900"/>"##), "taller than wide");
        assert!(
            bad(r##"<svg viewBox="0 0 4000 900"/>"##),
            "more than 3 to 1"
        );
        assert!(
            bad(r##"<html><svg viewBox="0 0 1200 630"/></html>"##),
            "not svg first"
        );
        assert!(
            bad(r##"<svg viewBox="0 0 1200 630"><a href="#x"><rect/></a></svg>"##),
            "a element"
        );
        let mut big = b"<svg viewBox='0 0 1200 630'>".to_vec();
        big.resize(SVG_COVER_MAX_BYTES + 1, b' ');
        assert!(review_cover("image/svg+xml", &big).is_err());
        assert!(normalize_cover(
            &json!({ "sha256": "ab".repeat(32), "type": "image/svg+xml", "size": 1000 })
        )
        .is_ok());
        assert!(normalize_cover(&json!({ "sha256": "ab".repeat(32), "type": "image/svg+xml", "size": SVG_COVER_MAX_BYTES + 1 })).is_err());
    }
    use super::*;

    fn files(list: &[(&str, &str)]) -> BTreeMap<String, Vec<u8>> {
        list.iter()
            .map(|(p, b)| (p.to_string(), b.as_bytes().to_vec()))
            .collect()
    }

    // A throwaway test signer: secret key 32 bytes of 0x07, generated for these tests only.
    const T_PK: &str = "989c0b76cb563971fdc9bef31ec06c3560f3249d6ee9e5d83c57625596e05f6f";
    const T_MSG: &str = "test-attest:v1:ALPHA:12345:1796406522:42";

    fn test_sign(hash: &str, msg: &str) -> String {
        let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &[7u8; 32]).unwrap();
        let m = secp256k1::Message::from_digest(attest_digest_with(hash, msg.as_bytes()));
        hex::encode(
            secp256k1::SECP256K1
                .sign_schnorr_no_aux_rand(&m, &kp)
                .as_ref(),
        )
    }

    #[test]
    fn any_declared_signer_checks_under_the_generic_scheme() {
        let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &[7u8; 32]).unwrap();
        assert_eq!(hex::encode(kp.x_only_public_key().0.serialize()), T_PK);
        let sig = test_sign("blake2b256", T_MSG);
        // The same bytes noble produces in the frontend test (aux 0).
        assert_eq!(sig, "7b6e775c3875e25b0f669fa6026c6b17a47128a7338536908dc96084e29cb57f90fe85542d5882e4afa601bd107c4612fc33514e3134a2dba1285203a21cb6b3");
        assert!(attest_ok(T_MSG, &sig, T_PK));
        assert!(!attest_ok(&T_MSG.replace("12345", "12346"), &sig, T_PK));
        assert!(!attest_ok(T_MSG, &sig, &"11".repeat(32)));
        let s256 = test_sign("sha256", T_MSG);
        assert!(attest_ok_with("sha256", T_MSG.as_bytes(), &s256, T_PK));
        assert!(!attest_ok_with("blake2b256", T_MSG.as_bytes(), &s256, T_PK));
    }

    fn png(w: u32, h: u32) -> Vec<u8> {
        let mut b = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        b.extend(w.to_be_bytes());
        b.extend(h.to_be_bytes());
        b.extend([8, 6, 0, 0, 0]);
        b
    }

    #[test]
    fn gif_covers_and_card_videos() {
        let mut g = b"GIF89a".to_vec();
        g.extend_from_slice(&1600u16.to_le_bytes());
        g.extend_from_slice(&1000u16.to_le_bytes());
        g.extend_from_slice(&[0u8; 20]);
        assert_eq!(
            review_cover("image/gif", &g).unwrap(),
            ("image/gif", 1600, 1000)
        );
        assert!(normalize_cover(
            &json!({ "sha256": "ab".repeat(32), "type": "image/gif", "size": 1000 })
        )
        .is_ok());
        assert_eq!(
            normalize_card(&json!({ "video": "media/cover.mp4" })).unwrap()["video"],
            "media/cover.mp4"
        );
        assert!(normalize_card(&json!({ "video": "cover.mov" })).is_err());
        assert!(normalize_card(&json!({ "video": "../x.mp4" })).is_err());
        assert!(normalize_card(&json!({})).unwrap().get("video").is_none());
    }

    #[test]
    fn covers_pass_only_real_images_of_the_allowed_size_and_shape() {
        assert_eq!(
            review_cover("image/png", &png(1200, 630)).unwrap(),
            ("image/png", 1200, 630)
        );
        assert!(review_cover("image/jpeg", &png(1200, 630))
            .unwrap_err()
            .contains("image/png"));
        assert!(review_cover("image/png", &png(400, 300)).is_err());
        assert!(
            review_cover("image/png", &png(600, 900)).is_err(),
            "taller than wide"
        );
        assert!(
            review_cover("image/png", &png(3000, 900)).is_err(),
            "more than 3 to 1"
        );
        assert!(review_cover("image/png", &png(5000, 2000)).is_err());
        assert!(
            review_cover(
                "image/svg+xml",
                b"<svg xmlns='http://www.w3.org/2000/svg' width='1200' height='630'/>"
            )
            .is_err(),
            "no viewBox"
        );
        assert!(
            review_cover(
                "image/png",
                b"<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1200 630'/>"
            )
            .is_err(),
            "declared png"
        );
        assert!(review_cover("image/png", &[0u8; 10]).is_err());
        let mut big = png(1200, 630);
        big.resize(COVER_MAX_BYTES + 1, 0);
        assert!(review_cover("image/png", &big).is_err());
        // JPEG: SOI, an APP0 segment, then SOF0 with height 630 and width 1200.
        let jpg = [
            vec![0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8],
            630u16.to_be_bytes().to_vec(),
            1200u16.to_be_bytes().to_vec(),
            vec![3; 12],
        ]
        .concat();
        assert_eq!(image_info(&jpg), Some(("image/jpeg", 1200, 630)));
        // WebP VP8X: canvas width and height minus one, 24 bit little endian.
        let mut webp = b"RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0\0\0\0\0".to_vec();
        webp.extend([0xaf, 0x04, 0x00, 0x75, 0x02, 0x00]);
        assert_eq!(image_info(&webp), Some(("image/webp", 1200, 630)));
    }

    fn sign_digest(d: [u8; 32]) -> String {
        let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &[7u8; 32]).unwrap();
        hex::encode(
            secp256k1::SECP256K1
                .sign_schnorr_no_aux_rand(&secp256k1::Message::from_digest(d), &kp)
                .as_ref(),
        )
    }

    #[test]
    fn batch_proofs_check_with_the_declared_tags_hash_and_paths() {
        for (hash, lt, nt, signed) in [
            ("blake2b256", "00", "01", "raw"),
            ("sha256", "6c", "6e6f6465", "hash"),
        ] {
            let msgs: Vec<String> = (0..4)
                .map(|i| format!("test-attest:v1:ALPHA:{}:1796406522:{}", 100 + i, i))
                .collect();
            let (lt_b, nt_b) = (hex::decode(lt).unwrap(), hex::decode(nt).unwrap());
            let leaves: Vec<[u8; 32]> = msgs
                .iter()
                .map(|m| batch_leaf(hash, &lt_b, m.as_bytes()))
                .collect();
            let node = |l: &[u8; 32], r: &[u8; 32]| {
                attest_digest_with(hash, &[&nt_b[..], &l[..], &r[..]].concat())
            };
            let (n01, n23) = (node(&leaves[0], &leaves[1]), node(&leaves[2], &leaves[3]));
            let root = node(&n01, &n23);
            if hash == "blake2b256" {
                assert_eq!(
                    hex::encode(root),
                    "41570c0cc1a1633dd54a0b3d29a727d99d224cb305a441e7a59d21d3aca80e93",
                    "the page test asserts the same root"
                );
            }
            let digest = if signed == "hash" {
                attest_digest_with(hash, &root)
            } else {
                root
            };
            let rsig = sign_digest(digest);
            // Item 2 with an object proof, item 1 with a plain list and an index.
            let doc = json!({ "batch": { "root": hex::encode(root), "sig": rsig }, "items": [
                { "line": msgs[2], "proof": [{ "hash": hex::encode(leaves[3]), "side": "right" }, { "hash": hex::encode(n01), "side": "left" }] },
                { "line": msgs[1], "n": 1, "proof": [hex::encode(leaves[0]), hex::encode(n23)] },
                { "line": msgs[3], "proof": [{ "hash": hex::encode(leaves[2]), "side": "right" }, { "hash": hex::encode(n01), "side": "left" }] }
            ] });
            let a = normalize_attesters(&json!([{ "label": "b", "pubkey": T_PK, "hash": hash, "items_path": "items", "message_field": "line", "proof_field": "proof", "index_field": "n", "root_field": "batch.root", "root_signature_field": "batch.sig", "leaf_tag": lt, "node_tag": nt, "root_signed_as": signed }])).unwrap().remove(0);
            let got = verified_items(&doc, &a, "");
            assert_eq!(got.len(), 2, "{hash}: the wrong side proof must fail");
            assert_eq!(got[0]["message"], msgs[2].as_str());
            assert_eq!(got[1]["batch"]["root"], hex::encode(root));
            // Another key, or other tags, verify nothing.
            let mut other = a.clone();
            other["batch"]["leaf_tag"] = json!("ff");
            assert!(verified_items(&doc, &other, "").is_empty());
        }
        let flat = normalize_attesters(&json!([{ "label": "b", "pubkey": T_PK, "proof_field": "p", "root_field": "r", "node_tag": "aa" }])).unwrap();
        assert_eq!(
            normalize_attesters(&json!(flat.clone())).unwrap(),
            flat,
            "the signed record form normalizes to itself"
        );
        assert_eq!(flat[0]["batch"]["node_tag"], "aa");
        assert!(normalize_attesters(
            &json!([{ "label": "b", "pubkey": T_PK, "proof_field": "p", "leaf_tag": "zz" }])
        )
        .is_err());
        assert!(normalize_attesters(&json!([{ "label": "b", "pubkey": T_PK, "proof_field": "p", "root_signed_as": "twice" }])).is_err());
    }

    #[test]
    fn items_are_read_at_the_paths_the_creator_declares() {
        let sig = test_sign("blake2b256", T_MSG);
        let other = test_sign("blake2b256", "other:1");
        let a = normalize_attesters(&json!([{ "label": "t", "pubkey": T_PK, "items_path": "data.rows", "message_field": "body.text", "signature_field": "proof.sig", "prefix": "test-attest:", "separator": ":" }])).unwrap().remove(0);
        let doc = json!({ "data": { "rows": [
            { "body": { "text": T_MSG }, "proof": { "sig": sig } },
            { "body": { "text": "other:1" }, "proof": { "sig": other } },
            { "body": { "text": T_MSG.replace("12345", "1") }, "proof": { "sig": sig } },
            { "body": { "text": T_MSG }, "proof": { "sig": sig } }
        ] } });
        let items = verified_items(&doc, &a, "");
        assert_eq!(
            items.len(),
            1,
            "prefix, bad signature and duplicate are dropped"
        );
        assert_eq!(items[0]["parts_hex"][3], json!(hex::encode("12345")));
        assert_eq!(verified_items(&doc, &a, "test-attest:v2:").len(), 0);
        // Default paths: a top level array of { message, signature }, no separator.
        let b = normalize_attesters(&json!([{ "label": "u", "pubkey": T_PK }]))
            .unwrap()
            .remove(0);
        let flat = json!([{ "message": T_MSG, "signature": sig }]);
        let got = verified_items(&flat, &b, "");
        assert_eq!(got.len(), 1);
        assert!(got[0].get("parts_hex").is_none());
        assert_eq!(
            verified_items(&flat, &json!({ "pubkey": "22".repeat(32) }), "").len(),
            0
        );
    }

    #[test]
    fn attesters_and_source_addresses() {
        assert!(normalize_attesters(&json!([{ "label": "signer-1", "pubkey": T_PK, "source_url": "https://data.example.org/signed.json", "hash": "sha256" }])).is_ok());
        for bad_url in [
            "http://data.example.org/x",
            "https://127.0.0.1/x",
            "https://localhost/x",
            "https://a.b:8443/x",
            "https://u:p@data.example.org/x",
            "https://box.internal/x",
        ] {
            assert!(
                normalize_attesters(
                    &json!([{ "label": "k", "pubkey": T_PK, "source_url": bad_url }])
                )
                .is_err(),
                "{bad_url}"
            );
        }
        assert!(
            normalize_attesters(&json!([{ "label": "k", "pubkey": "00".repeat(32) }])).is_err()
        );
        assert!(
            normalize_attesters(&json!([{ "label": "k", "pubkey": T_PK, "hash": "md5" }])).is_err()
        );
        assert!(normalize_attesters(
            &json!([{ "label": "k", "pubkey": T_PK, "items_path": "a..b" }])
        )
        .is_err());
        assert!(
            normalize_attesters(&json!([{ "label": "k", "pubkey": T_PK, "separator": "::" }]))
                .is_err()
        );
        assert!(!ip_public("10.0.0.1".parse().unwrap()));
        assert!(!ip_public("169.254.1.1".parse().unwrap()));
        assert!(!ip_public("100.64.0.1".parse().unwrap()));
        assert!(!ip_public("::ffff:127.0.0.1".parse().unwrap()));
        assert!(ip_public("104.21.1.1".parse().unwrap()));
    }

    #[tokio::test]
    async fn sources_must_be_public() {
        assert!(fetch_feed("https://localhost/x").await.is_err());
        assert!(fetch_feed("http://data.example.org/x").await.is_err());
    }

    /// The on-chain half: a contract compiled on the pinned silverc from
    ///   contract AttestCheck(byte[32] attester) { entry settle(byte[] message, datasig rs) {
    ///     require(checkMsgSig(rs, blake2b(message), pubkey(attester))); } }
    /// with attester = the throwaway test key accepts a message that key signed on toccata-exec
    /// (the mainnet rules) and refuses a changed one. The vendored 0.15 engine lacks opcodes silverc
    /// emits, so this runs only where toccata-exec is available (COVEX_TOCCATA_EXEC).
    #[test]
    fn toccata_accepts_a_signed_message_through_check_msg_sig() {
        let redeem = "760424bd218487637578825197009d75768201409d75765279aa20989c0b76cb563971fdc9bef31ec06c3560f3249d6ee9e5d83c57625596e05f6fd769757551676a68";
        let sig = test_sign("blake2b256", T_MSG);
        let push = |d: &[u8]| -> Vec<u8> {
            let mut o = if d.len() <= 75 {
                vec![d.len() as u8]
            } else {
                vec![0x4c, d.len() as u8]
            };
            o.extend_from_slice(d);
            o
        };
        let sat = |msg: &str| -> String {
            let mut v = push(msg.as_bytes());
            v.extend(push(&hex::decode(&sig).unwrap()));
            v.extend(push(&hex::decode("24bd2184").unwrap()));
            hex::encode(v)
        };
        if std::env::var("COVEX_TOCCATA_EXEC")
            .map(|v| v.trim().is_empty())
            .unwrap_or(true)
        {
            eprintln!("toccata-exec not configured; on-chain half not run here");
            return;
        }
        let ok = |msg: &str| matches!(crate::toccata_oracle::run_toccata_exec("p2sh", &[redeem, &sat(msg)]), crate::toccata_oracle::ToccataExecOutcome::Finished(o) if o.status.success());
        assert!(ok(T_MSG));
        assert!(!ok(&T_MSG.replace("12345", "99999")));
    }

    #[test]
    fn history_keeps_only_this_event_and_public_fields() {
        let log = concat!(
            "{\"at\":1,\"by\":\"aa\",\"digest\":\"d1\",\"event\":\"project\",\"id\":\"p1\",\"rev\":1}\n",
            "not json\n",
            "{\"at\":2,\"digest\":\"u1\",\"event\":\"site\",\"flags\":[],\"id\":\"p1\",\"version\":1,\"secret\":\"x\"}\n",
            "{\"at\":3,\"digest\":\"d2\",\"event\":\"project\",\"id\":\"p2\",\"rev\":1}\n"
        );
        let h = history_rows(log, "p1");
        assert_eq!(h.len(), 2);
        assert_eq!(h[0]["rev"], 1);
        assert!(h[0].get("by").is_none());
        assert_eq!(h[1]["version"], 1);
        assert!(h[1].get("secret").is_none());
        assert!(history_rows(log, "p3").is_empty());
    }

    #[test]
    fn every_contract_keeps_its_source() {
        // the Details section shows every contract's source, so a deploy must carry it.
        let mut r = deployable();
        r["contracts"][0]["source"] = json!("");
        assert!(normalize_record(&r).is_err());
        let mut r = deployable();
        r["contracts"][0].as_object_mut().unwrap().remove("source");
        assert!(normalize_record(&r).is_err());
        let ok = normalize_record(&deployable()).unwrap();
        assert!(ok["contracts"][0]["source"]
            .as_str()
            .map(|s| !s.is_empty())
            .unwrap_or(false));
    }

    fn test_ui() -> Value {
        json!({ "entry": "index.html", "files": { "index.html": { "size": 10, "sha256": "ab".repeat(32) }, "app.js": { "size": 5, "sha256": "cd".repeat(32) } } })
    }

    fn deployable() -> Value {
        json!({ "name": "Event", "listed": true, "contracts": [{ "name": "A", "source": "contract A() {}" }], "roots": [{ "contract": "A", "txid": "aa".repeat(32), "index": 0, "covenant_id": "bb".repeat(32) }], "ui": test_ui() })
    }

    #[test]
    fn every_deployed_event_joins_the_one_list_and_nothing_places_it() {
        let mut raw = deployable();
        raw["listed"] = json!(false);
        raw["path"] = json!("/my-own-page");
        raw["slot"] = json!(1);
        raw["position"] = json!(0);
        raw["featured"] = json!(true);
        raw["tier"] = json!("max");
        let rec = normalize_record(&raw).unwrap();
        assert_eq!(rec["listed"], json!(true));
        for k in [
            "path", "slot", "position", "featured", "tier", "url", "site",
        ] {
            assert!(
                rec.get(k).is_none(),
                "a creator field {k} must not survive normalization"
            );
        }
    }

    #[test]
    fn a_retained_root_requires_the_same_owner_outpoint_state_and_script() {
        let root = json!({"contract":"A","txid":"ab".repeat(32),"index":2,"covenant_id":"cd".repeat(32),"state_hex":"11"});
        let c = json!({"script_hex":"51"});
        let p = json!({"owner_xonly":"me","compiled":{"A":c},"record":{"roots":[root]}});
        assert!(retained_root(&p, "me", &root, &c));
        assert!(!retained_root(&p, "other", &root, &c));
        assert!(!retained_root(&p, "me", &root, &json!({"script_hex":"52"})));
        for (field, value) in [
            ("index", json!(1)),
            ("state_hex", json!("22")),
            ("covenant_id", json!("")),
        ] {
            let mut changed = root.clone();
            changed[field] = value;
            assert!(!retained_root(&p, "me", &changed, &c));
        }
    }

    #[test]
    fn claimed_roots_belong_to_their_claimer_and_plain_roots_need_a_claim() {
        // A public schnorr address (any one works for the rule).
        let mine = "kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm";
        let me = xonly_of_address(mine).expect("schnorr address");
        let mut claims = BTreeMap::new();
        claims.insert(
            "aa".repeat(32),
            json!({ "script_hash": "aa".repeat(32), "claimer_address": mine }),
        );
        assert!(root_claim_ok(&claims, &me, &"aa".repeat(32), "").is_ok());
        assert!(
            root_claim_ok(&claims, &"11".repeat(32), &"aa".repeat(32), "").is_err(),
            "someone else's claim"
        );
        assert!(
            root_claim_ok(&claims, &me, &"bb".repeat(32), "").is_err(),
            "a plain root with no claim"
        );
        assert!(
            root_claim_ok(&claims, &me, &"bb".repeat(32), &"cc".repeat(32)).is_ok(),
            "an unclaimed covenant coin"
        );
    }

    #[test]
    fn plain_script_roots_need_no_covenant_id_but_a_bad_one_is_refused() {
        let mut raw = deployable();
        raw["roots"][0]["covenant_id"] = json!("");
        let rec = normalize_record(&raw).unwrap();
        assert_eq!(rec["roots"][0]["covenant_id"], json!(""));
        raw["roots"][0]["covenant_id"] = json!("12");
        assert!(normalize_record(&raw).is_err());
        assert_eq!(
            plain_key(&"aa".repeat(32), 3),
            format!("plain:{}:3", "aa".repeat(32))
        );
    }

    #[test]
    fn flagged_live_version_keeps_the_project_off_explore() {
        let mut p = t273_signed_project([3u8; 32], &"ab".repeat(32), false);
        p["ui"]["review"] = json!("flagged");
        assert!(live_flagged(&p));
        assert!(!listed_now(&p));
        p["ui"] = json!({ "review": "passed", "version": 2 });
        assert!(listed_now(&p));
        let mut old = p["record"].clone();
        old["listed"] = json!(false);
        p = signed_fixture([3u8; 32], &"ab".repeat(32), old, false);
        assert!(
            listed_now(&p),
            "an old record flag cannot take a deployed event out of the one list"
        );
        let pending =
            json!({ "record": { "listed": true }, "ui": { "review": "pending", "version": null } });
        assert!(
            !listed_now(&pending),
            "an event whose UI has not arrived is not listed"
        );
        let no_ui = json!({ "record": { "listed": true }, "site": { "live": null } });
        assert!(!listed_now(&no_ui), "no event without its deployed UI");
    }

    #[test]
    fn no_standalone_site_every_ui_is_part_of_a_covenant_deploy() {
        // A record without UI is refused: the UI and site deploy with the covenant in one signature.
        let mut r = deployable();
        r.as_object_mut().unwrap().remove("ui");
        assert!(normalize_record(&r).unwrap_err().contains("UI"));
        // A UI without contracts and a funded root is not a record either.
        assert!(normalize_record(&json!({ "name": "Site", "ui": test_ui() })).is_err());
        // The record carries the manifest digest, so the deploy signature covers every file.
        let n = normalize_record(&deployable()).unwrap();
        let meta = check_meta("index.html", &test_ui()["files"]).unwrap();
        assert_eq!(n["ui"]["digest"], manifest_digest_meta("index.html", &meta));
        // Nothing a creator sends picks a URL, a slot or a position.
        let mut chosen = deployable();
        for k in [
            "path",
            "url",
            "slug_path",
            "slot",
            "position",
            "rank",
            "placement_rank",
            "creator_tier",
            "featured",
            "section",
            "tier",
            "id",
        ] {
            chosen[k] = json!("x");
        }
        let n2 = normalize_record(&chosen).unwrap();
        for k in [
            "path",
            "url",
            "slug_path",
            "slot",
            "position",
            "rank",
            "placement_rank",
            "creator_tier",
            "featured",
            "section",
            "tier",
            "id",
        ] {
            assert!(n2.get(k).is_none(), "{k} must not survive normalization");
        }
        assert_eq!(n2, n, "extra keys change nothing that is stored");
        // Events are found by id only, never by a creator chosen name.
        let mut map = BTreeMap::new();
        map.insert(
            "ee".repeat(32),
            json!({ "id": "ee".repeat(32), "record": { "kind": { "slug": "my-path" } } }),
        );
        assert!(find_project(&map, "my-path").is_none());
        assert!(find_project(&map, &"EE".repeat(32)).is_some());
    }

    #[test]
    fn uploads_follow_the_signed_deploy_only() {
        let n = normalize_record(&deployable()).unwrap();
        let d = n["ui"]["digest"].as_str().unwrap().to_string();
        let mut p = json!({ "record": n.clone(), "ui": next_ui(&json!({}), &n) });
        assert_eq!(p["ui"]["review"], "pending");
        assert!(upload_allowed(&p, &d).is_ok());
        assert!(
            upload_allowed(&p, &"00".repeat(32)).is_err(),
            "other files than the deployed UI are refused"
        );
        p["ui"] = json!({ "digest": d, "review": "passed", "version": 3 });
        assert!(
            upload_allowed(&p, &d).is_err(),
            "a stored UI is not replaced without a new deploy"
        );
        // A redeploy with the same files keeps the stored version; new files wait for upload.
        assert_eq!(next_ui(&p, &n)["version"], 3);
        let mut n2 = n.clone();
        n2["ui"]["digest"] = json!("11".repeat(32));
        assert_eq!(next_ui(&p, &n2)["review"], "pending");
    }

    #[test]
    fn creator_html_renders_only_inside_the_event_frame() {
        assert!(
            !frame_request_ok("index.html", Some("document")),
            "no top level page"
        );
        assert!(
            !frame_request_ok("index.html", None),
            "no request without a frame destination"
        );
        assert!(!frame_request_ok("a/b.html", Some("empty")));
        assert!(frame_request_ok("index.html", Some("iframe")));
        assert!(frame_request_ok("app.js", Some("script")));
        assert!(frame_request_ok("style.css", None));
        assert!(SITE_CSP
            .contains("frame-ancestors 'self' https://covex.studio https://www.covex.studio"));
        assert!(SITE_CSP.contains("sandbox allow-scripts"));
        assert!(
            !SITE_CSP.contains("allow-same-origin") && !SITE_CSP.contains("allow-top-navigation")
        );
    }

    #[test]
    fn card_images_are_declared_in_the_deploy() {
        assert!(normalize_cover(&Value::Null).unwrap().is_null());
        assert!(normalize_cover(
            &json!({ "sha256": "ab".repeat(32), "type": "image/png", "size": 1000 })
        )
        .is_ok());
        assert!(normalize_cover(
            &json!({ "sha256": "ab".repeat(32), "type": "image/png", "size": COVER_MAX_BYTES + 1 })
        )
        .is_err());
        let mut rec = normalize_record(&deployable()).unwrap();
        rec["cover"] = json!({ "sha256": "ab".repeat(32), "type": "image/png", "size": 1000 });
        assert_eq!(next_cover(&json!({}), &rec)["review"], "pending");
    }

    #[test]
    fn claim_moves_to_the_claimers_project_only() {
        let pid = "a1".repeat(32);
        let other_id = "b2".repeat(32);
        let mut first = t273_signed_project([3u8; 32], &pid, false);
        let mut second = t273_signed_project([4u8; 32], &other_id, false);
        first["compiled"] = json!({ "A": { "script_hash": "aa".repeat(32) } });
        second["compiled"] = json!({ "A": { "script_hash": "bb".repeat(32) } });
        let addr = first["owner_address"].clone();
        let projects = BTreeMap::from([(pid.clone(), first), (other_id, second)]);
        let claim = json!({ "claimer_address": addr, "script_hash": "aa".repeat(32) });
        assert_eq!(
            project_for_claim(&projects, &claim).as_deref(),
            Some(pid.as_str())
        );
        let other = json!({ "claimer_address": addr, "script_hash": "bb".repeat(32) });
        assert_eq!(
            project_for_claim(&projects, &other),
            None,
            "same code under another owner does not take a claim"
        );
        let moved = json!({ "claimer_address": addr, "script_hash": "cc".repeat(32), "latest_script_hash": "aa".repeat(32) });
        assert_eq!(
            project_for_claim(&projects, &moved).as_deref(),
            Some(pid.as_str())
        );
    }

    #[test]
    fn roots_may_carry_a_current_state() {
        let base = json!({ "name": "n", "contracts": [{ "name": "A", "source": "x" }], "roots": [{ "contract": "A", "txid": "11".repeat(32), "index": 0, "covenant_id": "22".repeat(32), "state_hex": "0a0b" }], "ui": test_ui() });
        let r = normalize_record(&base).unwrap();
        assert_eq!(r["roots"][0]["state_hex"], "0a0b");
        let mut bad1 = base.clone();
        bad1["roots"][0]["state_hex"] = json!("0a0");
        assert!(normalize_record(&bad1).is_err());
        let mut plain = base.clone();
        plain["roots"][0]
            .as_object_mut()
            .unwrap()
            .remove("state_hex");
        assert!(normalize_record(&plain).unwrap()["roots"][0]
            .get("state_hex")
            .is_none());
    }

    #[test]
    fn observed_instance_uses_only_exact_output_and_never_uses_an_invalid_score() {
        let lock = [20; 32];
        let txid = "f1".repeat(32);
        let c = json!({"address": Address::new(Prefix::Mainnet, Version::ScriptHash, &lock).to_string(),
            "txid":txid, "index":2, "value":9_007_199_254_740_993_u64});
        let mut original = crate::scale_cache::ObservedUtxo {
            tx_id: txid,
            index: 2,
            amount: 9_007_199_254_740_993,
            block_daa_score: 700,
            p2sh_hash: Some(lock),
        };
        let other = crate::scale_cache::ObservedUtxo {
            index: 1,
            block_daa_score: 50,
            ..original.clone()
        };
        let result = observed_instance(&c, &[other.clone(), original.clone()]).unwrap();
        assert_eq!(result["block_daa_score"], "700");
        assert_eq!(result["value_sompi"], "9007199254740993");
        assert_eq!(
            result["script_public_key_hex"],
            format!("aa20{}87", hex::encode(lock))
        );
        assert_eq!(observed_instance(&c, &[other]), Some(Value::Null));
        assert!(observed_instance(&c, &[original.clone(), original.clone()]).is_none());
        for score in [0, u64::MAX] {
            original.block_daa_score = score;
            assert!(
                observed_instance(&c, &[original.clone()]).unwrap()["block_daa_score"].is_null()
            );
        }
        original.amount += 1;
        assert!(observed_instance(&c, &[original.clone()]).is_none());
        original.amount -= 1;
        original.p2sh_hash = Some([21; 32]);
        assert!(observed_instance(&c, &[original]).is_none());
    }

    #[test]
    fn steps_never_drop_conditions_values_or_outputs() {
        let names = ["Box".to_string()].into_iter().collect();
        let base = json!({"contract":"Box","entry":"expire","when":[{"left":"tip_daa","op":">","right":"coin_daa"}],
            "outputs":[{"to":"self","value":"value - fee","state":{"count":"1"}}],"budget":30,"fee":"1000"});
        for (key, value) in [
            ("args", json!(vec!["1"; 17])),
            ("args", json!([null])),
            ("when", json!(vec![base["when"][0].clone(); 9])),
            ("outputs", json!(vec![base["outputs"][0].clone(); 9])),
            ("fee", json!(-1)),
            ("fee", json!(null)),
            ("lock_time", json!(1)),
        ] {
            let mut item = base.clone();
            item[key] = value;
            assert!(normalize_steps(&json!([item]), &names).is_err(), "{key}");
        }
        let mut item = base;
        for i in 0..31 {
            item["outputs"][0]["state"][format!("v{i}")] = json!("2");
        }
        let full = normalize_steps(&json!([item]), &names).unwrap();
        assert_eq!(
            full[0]["outputs"][0]["state"].as_object().unwrap().len(),
            32
        );
        item["outputs"][0]["state"]["extra"] = json!("2");
        assert!(normalize_steps(&json!([item]), &names).is_err());
    }

    #[test]
    fn step_rules_shape() {
        assert!(expr_ok("value - fee"));
        assert!(expr_ok("min(state.a, 3) * (tip_daa + 1) % 7"));
        assert!(!expr_ok("alert(1)"));
        assert!(!expr_ok("state.a.b"));
        assert!(!expr_ok("1 +"));
        assert!(!expr_ok("(1"));
        let names: std::collections::HashSet<String> = ["Box".to_string()].into_iter().collect();
        let ok = json!([{ "contract": "Box", "entry": "expire", "args": ["state.n + 1"], "when": [{ "left": "tip_daa", "op": ">=", "right": "state.deadline" }], "outputs": [{ "to": "state.owner", "value": "value - fee" }], "budget": 30, "fee": "100000" }]);
        let s = normalize_steps(&ok, &names).unwrap();
        assert_eq!(s[0]["label"], "expire");
        let mut bad1 = ok.clone();
        bad1[0]["outputs"][0]["to"] = json!("https://x");
        assert!(normalize_steps(&bad1, &names).is_err());
        let mut bad2 = ok.clone();
        bad2[0]["when"] = json!([]);
        assert!(normalize_steps(&bad2, &names).is_err());
        let rec = json!({ "steps": s });
        let comp_ok = json!({ "Box": { "entries": { "expire": { "params": [{ "name": "n", "type": { "kind": "int" } }] } } } });
        assert!(check_steps(&rec, &comp_ok).is_ok());
        let comp_sig = json!({ "Box": { "entries": { "expire": { "params": [{ "name": "s", "type": { "kind": "sig" } }] } } } });
        assert!(check_steps(&rec, &comp_sig).is_err());
    }

    #[test]
    fn chunked_upload_matches_signed_manifest() {
        let f = files(&[
            ("index.html", "<script src=\"a.js\"></script>"),
            ("a.js", "let x = 1;"),
        ]);
        let meta: BTreeMap<String, (usize, String)> = f
            .iter()
            .map(|(p, b)| (p.clone(), (b.len(), sha256_hex(b))))
            .collect();
        assert_eq!(
            manifest_digest_meta("index.html", &meta),
            manifest_digest("index.html", &f)
        );
        let raw = json!({ "index.html": { "size": meta["index.html"].0, "sha256": meta["index.html"].1 }, "a.js": { "size": meta["a.js"].0, "sha256": meta["a.js"].1 } });
        assert!(check_meta("index.html", &raw).is_ok());
        assert!(check_meta("a.js", &raw).is_err());
        assert!(check_meta(
            "index.html",
            &json!({ "../x.html": { "size": 1, "sha256": "00".repeat(32) } })
        )
        .is_err());
        let mut up = Upload {
            revision: 1,
            project: "p".into(),
            entry: "index.html".into(),
            meta,
            signer: String::new(),
            signature: String::new(),
            created: 0,
            got: BTreeMap::new(),
        };
        assert!(finish_files(&up).is_err());
        let a = f["a.js"].clone();
        assert!(add_chunk(&mut up, "a.js", 1, &a[..3]).is_err());
        assert_eq!(add_chunk(&mut up, "a.js", 0, &a[..3]).unwrap(), 3);
        assert!(add_chunk(&mut up, "zzz.js", 0, b"x").is_err());
        assert_eq!(add_chunk(&mut up, "a.js", 3, &a[3..]).unwrap(), a.len());
        assert!(add_chunk(&mut up, "a.js", a.len(), b"x").is_err());
        let h = f["index.html"].clone();
        add_chunk(&mut up, "index.html", 0, &h).unwrap();
        assert_eq!(finish_files(&up).unwrap(), f);
        up.got.get_mut("a.js").unwrap()[0] ^= 1;
        assert!(finish_files(&up).is_err());
    }

    fn pending_finish_upload(key: &str) -> i64 {
        let contents = b"<p>Upload recovery</p>";
        let created = now() - 3;
        let mut upload = Upload {
            project: key.to_string(),
            entry: "index.html".into(),
            signer: format!("synthetic-owner-{key}"),
            signature: "fixture".into(),
            created,
            revision: 1,
            meta: BTreeMap::from([("index.html".into(), (contents.len(), sha256_hex(contents)))]),
            got: BTreeMap::new(),
        };
        add_chunk(&mut upload, "index.html", 0, &contents[..6]).unwrap();
        add_chunk(&mut upload, "index.html", 6, &contents[6..]).unwrap();
        assert!(uploads()
            .lock()
            .unwrap()
            .insert(key.into(), upload)
            .is_none());
        created
    }

    #[tokio::test]
    async fn upload_finish_outage_preserves_bytes_deadline_and_reservation_for_retry() {
        let key = "a6".repeat(32);
        let owner = format!("synthetic-owner-{key}");
        let created = pending_finish_upload(&key);
        // A closed lazy pool fails at acquire. Neither client connects.
        let db = sqlx::postgres::PgPoolOptions::new()
            .connect_lazy_with(sqlx::postgres::PgConnectOptions::new());
        db.close().await;
        let client = crate::wrpc::direct_client("ws://127.0.0.1:17217").unwrap();
        let contents = b"<p>Upload recovery</p>";
        for _ in 0..2 {
            let response = upload_finish_handler(
                Extension(db.clone()),
                Extension(client.clone()),
                Path(key.clone()),
            )
            .await;
            assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
            assert_eq!(wallet_reserved_bytes(&owner, None), contents.len() as u64);
            let pending = uploads().lock().unwrap();
            let upload = pending.get(&key).expect("a failed check must be retryable");
            assert_eq!(upload.created, created);
            assert_eq!(finish_files(upload).unwrap()["index.html"], contents);
        }
        // Two successful plan reads can race after the outage clears.
        let first = UploadFinish::inspect(key.clone()).unwrap();
        let second = UploadFinish::inspect(key.clone()).unwrap();
        let upload = first.take().unwrap();
        assert_eq!(finish_files(&upload).unwrap()["index.html"], contents);
        assert_eq!(second.take().err().unwrap().status(), StatusCode::NOT_FOUND);
        assert_eq!(wallet_reserved_bytes(&owner, None), 0);
    }

    #[test]
    fn upload_finish_rechecks_deadline_and_identity_after_plan_read() {
        let key = "a7".repeat(32);
        pending_finish_upload(&key);
        let earlier = UploadFinish::inspect(key.clone()).unwrap();
        uploads().lock().unwrap().get_mut(&key).unwrap().revision += 1;
        assert_eq!(earlier.take().err().unwrap().status(), StatusCode::CONFLICT);
        let newer = UploadFinish::inspect(key.clone()).unwrap();
        uploads().lock().unwrap().get_mut(&key).unwrap().created = now() - UPLOAD_TTL_SECS;
        assert_eq!(newer.take().err().unwrap().status(), StatusCode::GONE);
        assert!(!uploads().lock().unwrap().contains_key(&key));
    }

    #[test]
    fn review_accepts_a_plain_site() {
        let f = files(&[("index.html", "<!doctype html><link rel=stylesheet href=\"s.css\"><script src=\"app.js\"></script><img src=\"a/b.png\">"), ("s.css", "body{background:url(a/b.png)}"), ("app.js", "document.body.textContent='hi'"), ("a/b.png", "x")]);
        assert_eq!(
            review_bundle(&f, "index.html").unwrap(),
            Vec::<String>::new()
        );
    }

    #[test]
    fn review_refuses_inline_script_handlers_and_external_urls() {
        assert!(review_bundle(
            &files(&[("index.html", "<script>alert(1)</script>")]),
            "index.html"
        )
        .is_err());
        assert!(review_bundle(
            &files(&[("index.html", "<button onclick=\"x()\">")]),
            "index.html"
        )
        .is_err());
        assert!(review_bundle(
            &files(&[(
                "index.html",
                "<script src=\"https://evil.example/x.js\"></script>"
            )]),
            "index.html"
        )
        .is_err());
        assert!(review_bundle(
            &files(&[("index.html", "<a href=\"//evil.example\">")]),
            "index.html"
        )
        .is_err());
        assert!(review_bundle(
            &files(&[("index.html", "<a href=\"javascript:x\">")]),
            "index.html"
        )
        .is_err());
        assert!(review_bundle(
            &files(&[
                ("index.html", "ok"),
                ("s.css", "@import 'https://x/y.css';")
            ]),
            "index.html"
        )
        .is_err());
        assert!(review_bundle(
            &files(&[("index.html", "ok"), ("i.svg", "<svg onload=\"x()\">")]),
            "index.html"
        )
        .is_err());
        assert!(review_bundle(
            &files(&[("index.html", "ok"), ("x.exe", "MZ")]),
            "index.html"
        )
        .is_err());
        assert!(review_bundle(&files(&[("app.js", "x")]), "index.html").is_err());
    }

    #[test]
    fn review_flags_secret_words() {
        let f = files(&[("index.html", "<p>Enter your seed phrase</p>")]);
        assert_eq!(review_bundle(&f, "index.html").unwrap().len(), 1);
    }

    #[test]
    fn a_flagged_ui_is_reviewed_again_on_an_unchanged_deploy() {
        let rec = json!({ "ui": { "digest": "d1", "entry": "index.html" } });
        let flagged =
            json!({ "ui": { "digest": "d1", "review": "flagged", "version": 1, "flags": ["x"] } });
        assert_eq!(next_ui(&flagged, &rec)["review"], "pending");
        let passed = json!({ "ui": { "digest": "d1", "review": "passed", "version": 1 } });
        assert_eq!(next_ui(&passed, &rec)["version"], 1);
    }

    #[test]
    fn review_passes_secp256k1_library_strings_in_js() {
        // The shapes a bundled noble-curves secp256k1 build carries.
        let lib = r#"function a(p){if(typeof p!="string")throw new Error("invalid private key");try{x()}catch(e){throw new Error("invalid private key, expected hex or "+x+" bytes, got "+typeof p)}return ue("private key",E,J,w),E}function E(v,S){if(w(v))throw new Error("first arg must be private key");if(m)throw new TypeError(`bad mnemonic`);abytes('secret key', k, 32)}"#;
        let f = files(&[
            (
                "index.html",
                "<!doctype html><script src=\"app.js\"></script>",
            ),
            ("app.js", lib),
        ]);
        assert_eq!(
            review_bundle(&f, "index.html").unwrap(),
            Vec::<String>::new()
        );
    }

    #[test]
    fn review_still_flags_ui_that_asks_for_a_secret() {
        let html = |b: &str| files(&[("index.html", b)]);
        let js = |b: &str| {
            files(&[
                ("index.html", "<script src=\"app.js\"></script>"),
                ("app.js", b),
            ])
        };
        assert_eq!(
            review_bundle(&html("<p>Enter your seed phrase</p>"), "index.html")
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            review_bundle(&html("<input type=\"password\" name=k>"), "index.html")
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            review_bundle(&html("<label>Private key</label><input>"), "index.html")
                .unwrap()
                .len(),
            1
        );
        for b in [
            "el.textContent = 'Paste your recovery phrase to continue';",
            "const i = document.createElement('input'); i.type = 'password';",
            "i.setAttribute('type', 'password');",
            "i.setAttribute('placeholder', 'private key');",
            "i.placeholder = \"mnemonic\";",
            "box.innerHTML = '<label>Seed phrase</label><input>';",
            "throw new Error('Please enter your seed phrase');",
            "show(\"Type your secret words\", 1);",
            "prompt('private key', '');",
        ] {
            assert_eq!(review_bundle(&js(b), "index.html").unwrap().len(), 1, "{b}");
        }
    }

    #[test]
    fn inline_script_detection_and_base64() {
        assert!(!has_inline_script(
            "<script src=\"a.js\"></script><script type=module src='b.js'></script>"
        ));
        assert!(has_inline_script("<script type=\"module\">x()</script>"));
        assert!(has_inline_script("<SCRIPT>x</SCRIPT>"));
        assert!(has_inline_script("<script src=a.js>x()</script>"));
        assert_eq!(b64_decode("aGVsbG8=").unwrap(), b"hello");
        assert_eq!(b64_decode("aGk").unwrap(), b"hi");
        assert!(b64_decode("a*b").is_none());
    }

    #[test]
    fn data_images_are_allowed() {
        let f = files(&[("index.html", "<img src=\"data:image/png;base64,AAAA\">")]);
        assert!(review_bundle(&f, "index.html").is_ok());
    }

    #[test]
    fn paths_and_types() {
        assert!(path_ok("a/b-c_d.js"));
        for bad in ["", "/a", "../a", "a/../b", "a//b", "a b", "a\\b"] {
            assert!(!path_ok(bad), "{bad}");
        }
        assert_eq!(
            content_type("x.mjs"),
            Some("text/javascript; charset=utf-8")
        );
        assert_eq!(content_type("x.php"), None);
    }

    #[test]
    fn csp_is_sandboxed_and_closed() {
        assert!(SITE_CSP.starts_with("sandbox allow-scripts"));
        assert!(!SITE_CSP.contains("allow-same-origin"));
        assert!(!SITE_CSP.contains("allow-top-navigation"));
        assert!(!SITE_CSP.contains("allow-popups"));
        assert!(SITE_CSP.contains("connect-src 'none'"));
        assert!(SITE_CSP.contains("form-action 'none'"));
    }

    #[test]
    fn manifest_digest_is_order_independent_of_input() {
        let a = files(&[("b.js", "2"), ("index.html", "1")]);
        let d = manifest_digest("index.html", &a);
        let mut s = String::from("index.html\n");
        s.push_str(&format!("b.js 1 {}\n", sha256_hex(b"2")));
        s.push_str(&format!("index.html 1 {}\n", sha256_hex(b"1")));
        assert_eq!(d, sha256_hex(s.as_bytes()));
    }

    #[test]
    fn cvx1_round_trip() {
        let mut p = b"CVX1".to_vec();
        p.push(2);
        p.extend([0, 0, 1, 0, 3, 0, 9, 8, 7]);
        p.extend([2, 0, 0, 0, 0, 0]);
        let e = parse_cvx1(&p).unwrap();
        assert_eq!(e, vec![(0, 1, vec![9, 8, 7]), (2, 0, vec![])]);
        assert!(parse_cvx1(b"CVX1\x01\x00").is_none());
        assert!(parse_cvx1(b"XXXX\x00").is_none());
    }

    #[test]
    fn record_normalizes_and_refuses() {
        let ok = json!({"name": "My thing \u{2014} v1", "contracts": [{"name": "A", "source": "contract A() {}"}], "roots": [{"contract": "A", "txid": "aa".repeat(32), "index": 0, "covenant_id": "bb".repeat(32)}], "junk": 1, "ui": test_ui()});
        let r = normalize_record(&ok).unwrap();
        assert_eq!(r["name"], "My thing , v1");
        assert!(r.get("junk").is_none());
        let mut bad1 = ok.clone();
        bad1["roots"][0]["contract"] = json!("B");
        assert!(normalize_record(&bad1).is_err());
        let mut bad2 = ok.clone();
        bad2["contracts"] = json!([]);
        assert!(normalize_record(&bad2).is_err());
        let mut k = ok.clone();
        k["kind"] = json!({"slug": "my-kind", "title": "Mine", "instance": "A", "fields": [{"key": "stake", "label": "Stake", "from": "state:stake", "format": "kas"}, {"key": "x", "from": "nope", "format": "kas"}]});
        assert!(normalize_record(&k).is_err());
        k["kind"]["fields"] =
            json!([{"key": "stake", "label": "Stake", "from": "state:stake", "format": "kas"}]);
        assert_eq!(
            normalize_record(&k).unwrap()["kind"]["fields"][0]["format"],
            "kas"
        );
        k["kind"]["slug"] = json!("Bad Slug");
        assert!(normalize_record(&k).is_err());
    }

    #[test]
    fn redeem_for_checks_length() {
        let c = json!({"state_len": 2, "code_prefix_hex": "6b", "code_suffix_hex": "51"});
        assert_eq!(redeem_for(&c, &[1, 2]).unwrap(), vec![0x6b, 1, 2, 0x51]);
        assert!(redeem_for(&c, &[1]).is_none());
    }

    struct Fake(Vec<Coin>, HashMap<(String, u32), String>);
    impl PlatformChain for Fake {
        fn utxos<'a>(&'a self, _a: &'a str) -> BoxFut<'a, Result<Vec<Coin>, String>> {
            Box::pin(async move { Ok(self.0.clone()) })
        }
        fn covenant_ids<'a>(
            &'a self,
            _a: &'a str,
        ) -> BoxFut<'a, Option<HashMap<(String, u32), String>>> {
            Box::pin(async move { Some(self.1.clone()) })
        }
    }

    #[tokio::test]
    async fn preview_tracked_outpoints_are_exact_or_unavailable() {
        let tx_id = "22".repeat(32);
        let row = |index: u64| json!({"address":"example","txid":tx_id,"index":index});
        let coin = |index, amount| Coin {
            tx_id: tx_id.clone(),
            index,
            amount,
        };
        let fake = |coins| Fake(coins, HashMap::new());
        let chain = fake(vec![coin(1, 1), coin(2, 200_000_000)]);
        assert_eq!(
            locked_of(&chain, &[row(1), row(2)]).await,
            Some((200_000_001, 2))
        );
        assert_eq!(locked_of(&chain, &[row(1), row(1)]).await, None);
        assert_eq!(locked_of(&chain, &[row(3)]).await, None);
        assert_eq!(locked_of(&chain, &[row(1), row(u64::MAX)]).await, None);
        assert_eq!(locked_of(&chain, &vec![row(1); 201]).await, None);
        assert_eq!(
            locked_of(&fake(vec![coin(1, 1), coin(1, 2)]), &[row(1)]).await,
            None
        );
        assert_eq!(
            locked_of(
                &fake(vec![coin(1, 1), coin(2, u64::MAX)]),
                &[row(1), row(2)]
            )
            .await,
            None
        );
        struct Offline;
        impl PlatformChain for Offline {
            fn utxos<'a>(&'a self, _: &'a str) -> BoxFut<'a, Result<Vec<Coin>, String>> {
                Box::pin(async { Err("offline".into()) })
            }
            fn covenant_ids<'a>(
                &'a self,
                _: &'a str,
            ) -> BoxFut<'a, Option<HashMap<(String, u32), String>>> {
                unreachable!()
            }
        }
        assert_eq!(locked_of(&Offline, &[row(1)]).await, None);
    }

    fn idx_contract() -> Value {
        // prefix 6b, one state byte 07, suffix 51: compiled script 6b0751
        json!({ "script_hex": "6b0751", "script_hash": "", "state_len": 1, "code_prefix_hex": "6b", "code_suffix_hex": "51", "address": "kaspa:root-address" })
    }

    #[test]
    fn compiled_state_is_the_bytes_between_prefix_and_suffix() {
        assert_eq!(compiled_state_hex(&idx_contract()), "07");
        assert_eq!(
            compiled_state_hex(&json!({ "script_hex": "51", "state_len": 0 })),
            ""
        );
        assert_eq!(
            compiled_state_hex(
                &json!({ "script_hex": "51", "state_len": 1, "code_prefix_hex": "6b6b", "code_suffix_hex": "51" })
            ),
            ""
        );
    }

    #[tokio::test]
    async fn a_root_needs_a_successful_binding_read_even_when_claimed_plain() {
        struct NoBindings;
        impl PlatformChain for NoBindings {
            fn utxos<'a>(&'a self, _: &'a str) -> BoxFut<'a, Result<Vec<Coin>, String>> {
                Box::pin(async {
                    Ok(vec![Coin {
                        tx_id: "a1".repeat(32),
                        index: 0,
                        amount: 50_000_000,
                    }])
                })
            }
            fn covenant_ids<'a>(
                &'a self,
                _: &'a str,
            ) -> BoxFut<'a, Option<HashMap<(String, u32), String>>> {
                Box::pin(async { None })
            }
        }
        for cid in [String::new(), "ab".repeat(32)] {
            let r = json!({"contract":"A", "txid":"a1".repeat(32), "index":0, "covenant_id":cid});
            let (code, reason, _) = verify_root(&NoBindings, &idx_contract(), &r)
                .await
                .unwrap_err();
            assert_eq!(code, StatusCode::SERVICE_UNAVAILABLE);
            assert_eq!(reason, "root_binding_unavailable");
        }
    }

    #[tokio::test]
    async fn a_covenant_root_without_given_state_is_indexed() {
        let tx = "a1".repeat(32);
        let cid = "c1".repeat(32);
        let fake = Fake(
            vec![Coin {
                tx_id: tx.clone(),
                index: 0,
                amount: 50_000_000,
            }],
            [((tx.clone(), 0u32), cid.clone())].into_iter().collect(),
        );
        let r = json!({ "contract": "A", "txid": tx, "index": 0, "covenant_id": cid });
        let row = verify_root(&fake, &idx_contract(), &r)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row["value"], 50_000_000);
        assert_eq!(row["covenant_id"], cid);
        assert_eq!(row["state_hex"], "07");
        assert_eq!(row["address"], "kaspa:root-address");
        assert_eq!(coin_key(&row), cid);
        let wrong =
            json!({ "contract": "A", "txid": tx, "index": 0, "covenant_id": "c2".repeat(32) });
        assert_eq!(
            verify_root(&fake, &idx_contract(), &wrong)
                .await
                .unwrap_err()
                .1,
            "root_cid"
        );
        let gone = json!({ "contract": "A", "txid": tx, "index": 1, "covenant_id": cid });
        assert!(verify_root(&fake, &idx_contract(), &gone)
            .await
            .unwrap()
            .is_none());
        let plain = Fake(
            vec![Coin {
                tx_id: tx.clone(),
                index: 2,
                amount: 9,
            }],
            HashMap::new(),
        );
        let prow = verify_root(
            &plain,
            &idx_contract(),
            &json!({ "contract": "A", "txid": tx, "index": 2 }),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(coin_key(&prow), plain_key(&tx, 2));
    }

    fn row(cid: &str, pid: &str, parent: Option<&str>) -> Value {
        json!({ "covenant_id": cid, "txid": cid, "index": 0, "value": 1, "project_id": pid, "parent_covenant_id": parent })
    }

    #[test]
    fn roots_and_their_descendants_join_the_deploying_event_but_never_another_owners() {
        let mut projects = BTreeMap::new();
        projects.insert(
            "old".to_string(),
            json!({ "id": "old", "owner_xonly": "me" }),
        );
        projects.insert(
            "theirs".to_string(),
            json!({ "id": "theirs", "owner_xonly": "them" }),
        );
        let mut coins = BTreeMap::new();
        coins.insert("r1".to_string(), row("r1", "", None));
        coins.insert("k1".to_string(), row("k1", "", Some("r1")));
        coins.insert("k2".to_string(), row("k2", "gone", Some("k1")));
        coins.insert("r2".to_string(), row("r2", "old", None));
        coins.insert("r3".to_string(), row("r3", "theirs", None));
        coins.insert("k3".to_string(), row("k3", "theirs", Some("r1")));
        let fresh = vec![json!({ "covenant_id": "r4", "txid": "t4", "index": 0, "history": [] })];
        let adopt = vec!["r1".to_string(), "r2".to_string(), "r3".to_string()];
        assert!(put_roots(&mut coins, fresh, &adopt, "new", "me", &projects));
        for k in ["r1", "k1", "k2", "r2", "r4"] {
            assert_eq!(coins[k]["project_id"], "new", "{k}");
        }
        assert_eq!(coins["r3"]["project_id"], "theirs");
        assert_eq!(coins["k3"]["project_id"], "theirs");
        assert!(!put_roots(
            &mut coins,
            vec![],
            &adopt,
            "new",
            "me",
            &projects
        ));
    }

    #[test]
    fn missing_roots_are_the_ones_not_followed_under_the_event() {
        let p = json!({ "id": "e1", "record": { "roots": [
            { "contract": "A", "txid": "t1", "index": 0, "covenant_id": "r1" },
            { "contract": "A", "txid": "t2", "index": 0, "covenant_id": "r2" },
            { "contract": "A", "txid": "t3", "index": 1 } ] } });
        let mut coins = BTreeMap::new();
        coins.insert("r1".to_string(), row("r1", "e1", None));
        coins.insert("r2".to_string(), row("r2", "", None));
        let m = missing_roots(&coins, &p);
        assert_eq!(m.len(), 2);
        assert_eq!(m[0]["covenant_id"], "r2");
        assert_eq!(m[1]["txid"], "t3");
    }

    #[test]
    fn companion_contracts_are_kept_but_never_rooted_listed_or_stepped() {
        let mut raw = deployable();
        raw["contracts"] = json!([{ "name": "A", "source": "contract A() {}" }, { "name": "B", "source": "contract B() {}", "companion_of": "A" }]);
        let rec = normalize_record(&raw).unwrap();
        assert_eq!(rec["contracts"][1]["companion_of"], "A");
        assert!(
            rec["contracts"][0].get("companion_of").is_none(),
            "a main contract normalizes exactly as before"
        );
        let plain = normalize_record(&deployable()).unwrap();
        assert!(plain["contracts"][0].get("companion_of").is_none());
        let mut r = raw.clone();
        r["roots"][0]["contract"] = json!("B");
        assert!(normalize_record(&r).unwrap_err().contains("companion"));
        let mut r = raw.clone();
        r["steps"] =
            json!([{ "contract": "B", "entry": "go", "args": [], "when": [], "outputs": [] }]);
        assert!(normalize_record(&r).is_err());
        let mut r = raw.clone();
        r["fee_vault"] = json!({ "contract": "B", "covenant_id": "" });
        assert!(normalize_record(&r).is_err());
        let mut r = raw.clone();
        r["kind"] = json!({ "slug": "entries", "title": "Entries", "instance": "B", "action": "Join", "fields": [] });
        assert!(normalize_record(&r).is_err());
        for bad in [json!("B"), json!("C"), json!("")] {
            let mut r = raw.clone();
            r["contracts"][1]["companion_of"] = bad.clone();
            if bad == json!("") {
                assert!(normalize_record(&r).is_ok());
            } else {
                assert!(normalize_record(&r).is_err(), "{bad}");
            }
        }
        let mut r = raw.clone();
        r["contracts"] = json!([{ "name": "A", "source": "contract A() {}", "companion_of": "B" }, { "name": "B", "source": "contract B() {}", "companion_of": "A" }]);
        assert!(
            normalize_record(&r).is_err(),
            "a companion of a companion is refused"
        );
    }

    #[test]
    fn shared_script_does_not_transfer_an_existing_covenant_to_another_event() {
        let a = "aa".repeat(32);
        let b = "bb".repeat(32);
        let child = "cc".repeat(32);
        let ambiguous = "dd".repeat(32);
        let txid = "99".repeat(32);
        let mut coins = BTreeMap::from([
            (
                a.clone(),
                json!({"project_id":"A","txid":"01".repeat(32),"index":0}),
            ),
            (
                b.clone(),
                json!({"project_id":"B","txid":"02".repeat(32),"index":0,"parent_covenant_id":"older"}),
            ),
        ]);
        let candidate = |id: &str, pid: &str, index: u32, parent: Option<&str>| {
            (
                id.to_owned(),
                pid.to_owned(),
                json!({
                    "project_id":pid,"txid":txid,"index":index,"parent_covenant_id":parent
                }),
            )
        };
        // Both event scripts match the B continuation. A is seen first.
        let rows = vec![
            candidate(&b, "A", 1, Some(&a)),
            candidate(&a, "A", 0, None),
            candidate(&b, "B", 1, None),
            candidate(&child, "A", 2, Some(&a)),
            candidate(&ambiguous, "A", 3, Some(&a)),
            candidate(&ambiguous, "B", 3, Some(&b)),
        ];
        assert_eq!(record_lineage(&mut coins, rows, &txid), 3);
        assert!(!coins.contains_key(&ambiguous));
        assert_eq!(coins[&b]["project_id"], "B");
        assert_eq!(coins[&b]["parent_covenant_id"], "older");
        assert_eq!(coins[&b]["txid"], txid);
        assert_eq!(coins[&a]["project_id"], "A");
        assert_eq!(coins[&child]["parent_covenant_id"], a);
        assert_eq!(coins[&child]["project_id"], "A");
    }

    #[test]
    fn lineage_outputs_never_follow_a_companion_coin() {
        let p = json!({ "record": { "contracts": [{ "name": "A" }, { "name": "B", "companion_of": "A" }] }, "compiled": { "A": idx_contract(), "B": { "script_hex": "6b0951", "state_len": 1, "code_prefix_hex": "6b", "code_suffix_hex": "51" } } });
        let spk = |rd: &[u8]| {
            let mut s = vec![0xaa, 0x20];
            s.extend_from_slice(&blake2b32(rd));
            s.push(0x87);
            s
        };
        let a_next = vec![0x6b, 0x08, 0x51];
        let b_coin = vec![0x6b, 0x06, 0x51];
        let b_default = vec![0x6b, 0x09, 0x51];
        let mut pl = b"CVX1\x02".to_vec();
        pl.extend_from_slice(&[0, 0, 0, 0, 1, 0, 0x08]); // output 0, contract A
        pl.extend_from_slice(&[1, 0, 1, 0, 1, 0, 0x06]); // output 1, contract B (a companion)
        let tx = crate::chain_discovery::TxView {
            tx_id: "t".into(),
            inputs: vec![],
            outputs: vec![
                (10, spk(&a_next)),
                (20, spk(&b_coin)),
                (30, spk(&b_default)),
            ],
            payload: pl,
        };
        let out = lineage_outputs(&p, &tx);
        assert_eq!(out.len(), 1);
        assert_eq!((out[0].0, out[0].1.as_str()), (0, "A"));
        assert_eq!(
            companion_names(&p).into_iter().collect::<Vec<_>>(),
            vec!["B".to_string()]
        );
    }

    #[test]
    fn lineage_outputs_take_payload_state_or_the_compiled_state() {
        let p = json!({ "record": { "contracts": [{ "name": "A" }, { "name": "B" }] }, "compiled": { "A": idx_contract(), "B": { "script_hex": "6b0951", "state_len": 1, "code_prefix_hex": "6b", "code_suffix_hex": "51" } } });
        let spk = |rd: &[u8]| {
            let mut s = vec![0xaa, 0x20];
            s.extend_from_slice(&blake2b32(rd));
            s.push(0x87);
            s
        };
        let a_next = vec![0x6b, 0x08, 0x51];
        let b_default = vec![0x6b, 0x09, 0x51];
        let mut pl = b"CVX1\x02".to_vec();
        pl.extend_from_slice(&[0, 0, 0, 0, 1, 0, 0x08]); // output 0, contract A, state 08
        pl.extend_from_slice(&[2, 0, 0, 0, 1, 0, 0x05]); // output 2, contract A, state 05: not what output 2 holds
        let tx = crate::chain_discovery::TxView {
            tx_id: "t".into(),
            inputs: vec![],
            outputs: vec![(10, spk(&a_next)), (20, spk(&b_default)), (30, vec![0x51])],
            payload: pl,
        };
        let out = lineage_outputs(&p, &tx);
        assert_eq!(out.len(), 2);
        assert_eq!(
            (out[0].0, out[0].1.as_str(), out[0].2.clone(), out[0].4),
            (0, "A", vec![0x08], 10)
        );
        assert_eq!(
            (out[1].0, out[1].1.as_str(), out[1].2.clone(), out[1].4),
            (1, "B", vec![0x09], 20)
        );
    }

    #[tokio::test]
    async fn a_deployed_event_gets_its_missing_roots_back_on_read() {
        let d = std::env::temp_dir().join(format!("platform-test-{}", uuid::Uuid::new_v4()));
        std::env::set_var("COVEX_PLATFORM_DIR", &d);
        let tx = "b1".repeat(32);
        let cid = "d1".repeat(32);
        let pid = "e7".repeat(32);
        // Revision 3 of an event whose root was funded before the first deploy; the store lost it.
        let p = json!({ "id": pid, "owner_xonly": "me", "rev": 3, "record": { "contracts": [{ "name": "A" }], "roots": [{ "contract": "A", "txid": tx, "index": 0, "covenant_id": cid }] }, "compiled": { "A": idx_contract() } });
        let mut m = BTreeMap::new();
        m.insert(pid.clone(), p.clone());
        save("projects", &m, &json!({})).unwrap();
        let fake = Fake(
            vec![Coin {
                tx_id: tx.clone(),
                index: 0,
                amount: 50_000_000,
            }],
            [((tx.clone(), 0u32), cid.clone())].into_iter().collect(),
        );
        assert_eq!(reindex_roots(&fake, &p).await, 1);
        let coins = load("coins");
        assert_eq!(coins[cid.as_str()]["project_id"], pid);
        assert_eq!(coins[cid.as_str()]["value"], 50_000_000);
        assert_eq!(reindex_roots(&fake, &p).await, 0);
    }

    #[tokio::test]
    async fn hint_requires_an_unspent_matching_coin() {
        let d = std::env::temp_dir().join(format!("platform-test-{}", uuid::Uuid::new_v4()));
        std::env::set_var("COVEX_PLATFORM_DIR", &d);
        let pid = "cc".repeat(32);
        let mut m = BTreeMap::new();
        m.insert(pid.clone(), json!({"id": pid, "record": {"contracts": [{"name": "A"}]}, "compiled": {"A": {"state_len": 1, "code_prefix_hex": "6b", "code_suffix_hex": "51"}}}));
        save("projects", &m, &json!({})).unwrap();
        let tx = "dd".repeat(32);
        let fake = Fake(
            vec![Coin {
                tx_id: tx.clone(),
                index: 0,
                amount: 5,
            }],
            [((tx.clone(), 0u32), "ee".repeat(32))]
                .into_iter()
                .collect(),
        );
        let ok = hint(
            &fake,
            HintBody {
                project_id: pid.clone(),
                txid: tx.clone(),
                outputs: vec![HintOut {
                    index: 0,
                    contract: "A".into(),
                    state_hex: "07".into(),
                }],
                payload_hex: None,
                parent_covenant_id: None,
            },
        )
        .await;
        assert_eq!(ok.status(), StatusCode::OK);
        assert_eq!(load("coins")["ee".repeat(32).as_str()]["state_hex"], "07");
        let before = std::fs::read(d.join("events.jsonl")).unwrap();
        let repeated = || HintBody {
            project_id: pid.clone(),
            txid: tx.clone(),
            outputs: vec![HintOut {
                index: 0,
                contract: "A".into(),
                state_hex: "07".into(),
            }],
            payload_hex: None,
            parent_covenant_id: None,
        };
        let (a, b) = tokio::join!(hint(&fake, repeated()), hint(&fake, repeated()));
        assert_eq!((a.status(), b.status()), (StatusCode::OK, StatusCode::OK));
        assert_eq!(std::fs::read(d.join("events.jsonl")).unwrap(), before);
        assert_eq!(
            load("coins")["ee".repeat(32).as_str()]["history"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        // A replay still has to pass the node check after a spend or reorg.
        let gone = Fake(Vec::new(), HashMap::new());
        assert_eq!(hint(&gone, repeated()).await.status(), StatusCode::CONFLICT);
        let miss = hint(
            &fake,
            HintBody {
                project_id: pid.clone(),
                txid: tx.clone(),
                outputs: vec![HintOut {
                    index: 1,
                    contract: "A".into(),
                    state_hex: "07".into(),
                }],
                payload_hex: None,
                parent_covenant_id: None,
            },
        )
        .await;
        assert_eq!(miss.status(), StatusCode::CONFLICT);
        let mut pl = b"CVX1\x01".to_vec();
        pl.extend([0, 0, 0, 0, 1, 0, 9]);
        let via = hint(
            &fake,
            HintBody {
                project_id: pid,
                txid: tx,
                outputs: vec![],
                payload_hex: Some(hex::encode(pl)),
                parent_covenant_id: None,
            },
        )
        .await;
        assert_eq!(via.status(), StatusCode::OK);
        let _ = std::fs::remove_dir_all(&d);
    }

    fn cc54_sign(sk: [u8; 32], message: &str) -> (String, String) {
        let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &sk).unwrap();
        let (xonly, _) = kp.x_only_public_key();
        let addr = Address::new(Prefix::Mainnet, Version::PubKey, &xonly.serialize()).to_string();
        let mut h = kaspa_hashes::PersonalMessageSigningHash::new();
        h.write(message.as_bytes());
        let d = h.finalize();
        let sig = secp256k1::SECP256K1
            .sign_schnorr_no_aux_rand(&secp256k1::Message::from_digest(d.as_bytes()), &kp);
        (addr, hex::encode(sig.as_ref()))
    }

    fn signed_fixture(sk: [u8; 32], pid: &str, record: Value, hidden: bool) -> Value {
        let n = uuid::Uuid::new_v4().to_string();
        let digest = sha256_hex(&serde_json::to_vec(&record).unwrap());
        let message = write_message("project", pid, &digest, &n);
        let (addr, sig) = cc54_sign(sk, &message);
        let owner = xonly_of_address(&addr).unwrap();
        json!({ "id": pid, "owner_xonly": owner, "owner_address": addr, "digest": digest,
            "signature": sig, "signed_message": message,
            "record": record, "ui": { "review": "passed", "version": 1 }, "hidden": hidden })
    }

    fn t273_signed_project(sk: [u8; 32], pid: &str, hidden: bool) -> Value {
        signed_fixture(
            sk,
            pid,
            json!({ "listed": true, "name": "Test event" }),
            hidden,
        )
    }

    #[tokio::test]
    async fn o2_public_cover_and_creator_code_require_the_reviewed_bytes() {
        let d = std::env::temp_dir().join(format!("platform-test-{}", uuid::Uuid::new_v4()));
        std::env::set_var("COVEX_PLATFORM_DIR", &d);
        let id = "40".repeat(32);
        let image = b"<svg></svg>";
        let code = b"<p>hello</p>";
        let cover = json!({"size":image.len(),"sha256":sha256_hex(image),"type":"image/svg+xml"});
        let card = json!({"size":code.len(),"sha256":sha256_hex(code)});
        let mut p = signed_fixture(
            [3; 32],
            &id,
            json!({
                "cover":cover,"card":{"mode":"code","code":card},"contracts":[{"source":"test"}]
            }),
            false,
        );
        p["revision"] = json!(2);
        p["cover"] = cover;
        p["cover"]["review"] = json!("passed");
        p["card_code"] = card;
        p["card_code"]["review"] = json!("passed");
        save(
            "projects",
            &BTreeMap::from([(id.clone(), p.clone())]),
            &json!({}),
        )
        .unwrap();
        let image_path = d
            .join("covers")
            .join(&id)
            .join(format!("{}.svg", sha256_hex(image)));
        let card_path = d
            .join("cards")
            .join(&id)
            .join(format!("{}.html", sha256_hex(code)));
        for path in [&image_path, &card_path] {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        }
        std::fs::write(&image_path, image).unwrap();
        std::fs::write(&card_path, code).unwrap();
        let public = public_project(&p, false);
        assert!(cover_file(&public).await.is_some());
        assert_eq!(
            cover_handler(Path(id.clone())).await.status(),
            StatusCode::OK
        );
        let response = card_code_handler(Path(id.clone())).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["x-content-type-options"], "nosniff");
        std::fs::write(image_path, b"<svg> </sv>").unwrap();
        std::fs::write(card_path, b"<p>other</p>").unwrap();
        assert!(cover_file(&public).await.is_none());
        assert_eq!(
            cover_handler(Path(id.clone())).await.status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            card_code_handler(Path(id)).await.status(),
            StatusCode::NOT_FOUND
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[tokio::test]
    async fn o2_late_chunks_cannot_extend_the_original_upload_window() {
        let id = "04".repeat(32);
        let upload = Upload {
            project: id.clone(),
            entry: "index.html".into(),
            signer: "test".into(),
            signature: "test".into(),
            created: now() - UPLOAD_TTL_SECS,
            revision: 1,
            meta: BTreeMap::from([("index.html".into(), (1, sha256_hex(b"a")))]),
            got: BTreeMap::new(),
        };
        assert!(upload.current_at(upload.created + UPLOAD_TTL_SECS - 1));
        assert!(!upload.current_at(upload.created - 1));
        uploads().lock().unwrap().insert(id.clone(), upload);
        let chunk = ChunkBody {
            path: "index.html".into(),
            offset: 0,
            data: "YQ==".into(),
        };
        assert_eq!(
            upload_chunk_handler(Path(id.clone()), Json(chunk))
                .await
                .status(),
            StatusCode::GONE
        );
        let expired = uploads().lock().unwrap().remove(&id).unwrap();
        assert!(expired.got.is_empty());
    }

    #[tokio::test]
    async fn o2_signed_files_are_rechecked_after_cache_hits_and_before_ranges() {
        let d = std::env::temp_dir().join(format!("platform-test-{}", uuid::Uuid::new_v4()));
        std::env::set_var("COVEX_PLATFORM_DIR", &d);
        let id = "39".repeat(32);
        let body = b"<html>Studio</html>";
        let data = br#"{"sources":[]}"#;
        let ui = normalize_ui(&json!({"entry":"index.html","files":{
            "index.html":{"size":body.len(),"sha256":sha256_hex(body)},
            "covex-data.json":{"size":data.len(),"sha256":sha256_hex(data)}
        }}))
        .unwrap();
        let mut p = signed_fixture([3; 32], &id, json!({"ui":ui}), false);
        p["revision"] = json!(2);
        p["ui"] = json!({"version":7,"entry":"index.html","review":"passed","digest":ui["digest"]});
        let store = |p: &Value| {
            save(
                "projects",
                &BTreeMap::from([(id.clone(), p.clone())]),
                &json!({}),
            )
            .unwrap()
        };
        store(&p);
        let folder = d.join("sites").join(&id).join("7/files");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("index.html"), body).unwrap();
        std::fs::write(folder.join("covex-data.json"), data).unwrap();
        let get = |path: &str| {
            let mut headers = axum::http::HeaderMap::new();
            headers.insert("sec-fetch-dest", HeaderValue::from_static("iframe"));
            headers.insert(header::RANGE, HeaderValue::from_static("bytes=0-4"));
            bundle_handler(Path((id.clone(), 7, path.to_owned())), headers)
        };
        let success = get("index.html").await;
        assert_eq!(success.status(), StatusCode::PARTIAL_CONTENT);
        assert!(crate::site_data::event_sources(&id).await.unwrap().is_ok());
        std::fs::write(folder.join("index.html"), b"<html>Change</html>").unwrap();
        assert!(!get("index.html").await.status().is_success());
        assert!(live_site_file(&id, 7, "index.html").await.is_err());
        assert_eq!(success.headers()["cache-control"], "no-store");
        std::fs::write(folder.join("private.js"), b"unpublished").unwrap();
        assert!(!get("private.js").await.status().is_success());
        std::fs::write(folder.join("index.html"), body).unwrap();
        std::fs::write(folder.join("covex-data.json"), b"changed").unwrap();
        assert!(!matches!(
            crate::site_data::event_sources(&id).await,
            Some(Ok(_))
        ));
        for field in ["signature", "owner_xonly", "id", "digest"] {
            let mut altered = p.clone();
            altered[field] = json!("cc".repeat(32));
            store(&altered);
            assert!(!get("index.html").await.status().is_success(), "{field}");
            assert!(read_attachment((id.clone(), 7, "index.html".into()), true)
                .await
                .status()
                .is_client_error());
        }
        store(&p);
        assert!(get("index.html").await.status().is_success());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[tokio::test]
    async fn o2_upload_requires_the_current_deploy_signature_at_commit() {
        let d = std::env::temp_dir().join(format!("platform-test-{}", uuid::Uuid::new_v4()));
        std::env::set_var("COVEX_PLATFORM_DIR", &d);
        let id = "38".repeat(32);
        let files = BTreeMap::from([("index.html".to_owned(), b"<html>Studio</html>".to_vec())]);
        let ui = normalize_ui(&json!({"entry":"index.html","files":{
            "index.html":{"size":files["index.html"].len(),"sha256":sha256_hex(&files["index.html"])}
        }})).unwrap();
        let mut p = signed_fixture([3; 32], &id, json!({"ui":ui}), false);
        p["revision"] = json!(2);
        p["ui"] = next_ui(&json!({}), &p["record"]);
        save(
            "projects",
            &BTreeMap::from([(id.clone(), p.clone())]),
            &json!({}),
        )
        .unwrap();
        let signer = p["owner_address"].as_str().unwrap();
        let before = signed_fixture(
            [3; 32],
            &id,
            json!({"ui":ui,"name":"Earlier version"}),
            false,
        );
        let signature = before["signature"].as_str().unwrap();
        let mut upload = Upload {
            project: id.clone(),
            entry: "index.html".into(),
            signer: signer.into(),
            signature: signature.into(),
            created: now(),
            revision: 2,
            meta: BTreeMap::new(),
            got: BTreeMap::new(),
        };
        let empty = Default::default();
        let r = store_site_version(&upload, &files, None, &empty).await;
        assert_eq!(r.status(), StatusCode::CONFLICT);
        upload.signature = p["signature"].as_str().unwrap().into();
        upload.revision = 1;
        assert_eq!(
            store_site_version(&upload, &files, None, &empty)
                .await
                .status(),
            StatusCode::CONFLICT
        );
        upload.revision = 2;
        upload.created -= UPLOAD_TTL_SECS;
        assert_eq!(
            store_site_version(&upload, &files, None, &empty)
                .await
                .status(),
            StatusCode::GONE
        );
        assert_eq!(load_arc("projects")[&id]["ui"]["review"], "pending");
        upload.created = now();
        assert_eq!(
            store_site_version(&upload, &files, None, &empty)
                .await
                .status(),
            StatusCode::OK
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn published_record_checks_content_owner_and_initial_outpoint_on_every_read() {
        let txid = "ca".repeat(32);
        let mut p = signed_fixture(
            [3; 32],
            "new",
            json!({
                "name":"Test event", "roots":[{"txid":txid,"index":3}]
            }),
            false,
        );
        let owner = p["owner_xonly"].as_str().unwrap().to_owned();
        p["id"] = json!(project_id(&owner, &txid, 3));
        assert!(studio_publish_record(&p));
        assert!(studio_publish_record(&p));
        for (field, value) in [
            ("id", json!(project_id(&owner, &txid, 4))),
            ("owner_address", json!("")),
            ("owner_xonly", json!("bb".repeat(32))),
            ("digest", json!("cc".repeat(32))),
            (
                "signed_message",
                json!(format!("{}x", p["signed_message"].as_str().unwrap())),
            ),
        ] {
            let mut changed = p.clone();
            changed[field] = value;
            assert!(!studio_publish_record(&changed), "{field}");
        }
        let mut changed = p.clone();
        changed["record"]["name"] = json!("Another event");
        assert!(!studio_publish_record(&changed));
        assert!(studio_publish_record(&p));
    }

    #[tokio::test]
    async fn t273_unlist_is_refused_and_hidden_studio_events_stay_listed() {
        let d = std::env::temp_dir().join(format!("platform-test-{}", uuid::Uuid::new_v4()));
        std::env::set_var("COVEX_PLATFORM_DIR", &d);
        let pid = "a5".repeat(32);
        let p = t273_signed_project([9u8; 32], &pid, true);
        let digest = p["digest"].as_str().unwrap().to_owned();
        let mut m = BTreeMap::new();
        m.insert(pid.clone(), p);
        save("projects", &m, &json!({})).unwrap();
        // A stored hidden flag from an old unlist no longer takes the event off the list.
        assert!(listed_now(&load("projects")[pid.as_str()]));
        let owner_addr = load("projects")[pid.as_str()]["owner_address"]
            .as_str()
            .unwrap()
            .to_string();
        let n = uuid::Uuid::new_v4().to_string();
        let (_, sig) = cc54_sign([9u8; 32], &write_message("unlist", &pid, &digest, &n));
        let r = unlist(
            &pid,
            UnlistBody {
                signer_address: owner_addr,
                signature: sig,
                nonce: n,
            },
        )
        .await;
        assert_eq!(r.status(), StatusCode::GONE, "unlist is removed");
        assert!(listed_now(&load("projects")[pid.as_str()]));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn t273_only_studio_publish_records_are_listed() {
        let pid = "b6".repeat(32);
        let good = t273_signed_project([3u8; 32], &pid, false);
        let digest = good["digest"].as_str().unwrap().to_owned();
        assert!(studio_publish_record(&good));
        // No signature at all.
        let mut none = good.clone();
        none["signature"] = json!("");
        assert!(!studio_publish_record(&none));
        // Signed for another purpose (an old unlist message) is not a publish.
        let mut other = good.clone();
        other["signed_message"] = json!(write_message("unlist", &pid, &digest, "n"));
        assert!(!studio_publish_record(&other));
        // Signed by a different wallet than the owner.
        let mut forged = good.clone();
        let (_, sig) = cc54_sign([4u8; 32], good["signed_message"].as_str().unwrap());
        forged["signature"] = json!(sig);
        assert!(!studio_publish_record(&forged));
        // Signed for another project id.
        let mut wrong = good.clone();
        wrong["id"] = json!("c7".repeat(32));
        assert!(!studio_publish_record(&wrong));
    }

    async fn body_text(r: Response) -> String {
        let b = axum::body::to_bytes(r.into_body(), 1 << 20).await.unwrap();
        String::from_utf8(b.to_vec()).unwrap()
    }

    fn iframe_headers() -> axum::http::HeaderMap {
        let mut h = axum::http::HeaderMap::new();
        h.insert("sec-fetch-dest", HeaderValue::from_static("iframe"));
        h
    }

    // An event link with an unknown ?page= value loads that page inside the event frame; a missing
    // HTML page there is the branded Covex "Page not found" page, still with status 404.
    #[tokio::test]
    async fn unknown_event_page_in_the_frame_shows_the_branded_not_found_page() {
        let d = std::env::temp_dir().join(format!("platform-pgnf-{}", uuid::Uuid::new_v4()));
        std::env::set_var("COVEX_PLATFORM_DIR", &d);
        let id = "5a".repeat(32);
        let home = b"<!doctype html><title>Covex</title><p>home</p>";
        let rules = b"<!doctype html><title>Covex</title><p>rules</p>";
        let ui = normalize_ui(&json!({"entry":"index.html","files":{
            "index.html":{"size":home.len(),"sha256":sha256_hex(home)},
            "rules.html":{"size":rules.len(),"sha256":sha256_hex(rules)}
        }}))
        .unwrap();
        let mut p = signed_fixture([3; 32], &id, json!({"ui":ui}), false);
        p["revision"] = json!(2);
        p["ui"] = json!({"version":2,"entry":"index.html","review":"passed","digest":ui["digest"]});
        save("projects", &BTreeMap::from([(id.clone(), p)]), &json!({})).unwrap();
        let files = d.join(format!("sites/{id}/2/files"));
        std::fs::create_dir_all(&files).unwrap();
        std::fs::write(files.join("index.html"), home).unwrap();
        std::fs::write(files.join("rules.html"), rules).unwrap();

        // Valid pages are served as before.
        for page in ["index.html", "rules.html"] {
            let r = bundle_handler(Path((id.clone(), 2, page.to_string())), iframe_headers()).await;
            assert_eq!(r.status(), StatusCode::OK, "{page}");
            assert!(body_text(r).await.contains("<p>"));
        }

        // Unknown page inside the frame: branded page, 404, html.
        for page in ["nosuchpage.html", "docs/intro.html"] {
            let r = bundle_handler(Path((id.clone(), 2, page.to_string())), iframe_headers()).await;
            assert_eq!(r.status(), StatusCode::NOT_FOUND, "{page}");
            assert_eq!(
                r.headers().get(header::CONTENT_TYPE).unwrap(),
                "text/html; charset=utf-8"
            );
            assert!(r.headers().get(header::CONTENT_SECURITY_POLICY).is_some());
            let body = body_text(r).await;
            assert!(body.contains("Page not <span>found</span>"));
            assert!(body.contains(
                "This page is not here. The link may be wrong, or the page may have moved."
            ));
            assert_ne!(body.trim(), "not found");
        }

        // A missing asset that is not a page keeps the plain answer.
        let r = bundle_handler(
            Path((id.clone(), 2, "missing.css".to_string())),
            iframe_headers(),
        )
        .await;
        assert_eq!(r.status(), StatusCode::NOT_FOUND);
        assert_eq!(body_text(r).await, "not found");

        // An older version of the UI stays inert; its missing page in the frame is branded too.
        let r = bundle_handler(
            Path((id.clone(), 1, "index.html".to_string())),
            iframe_headers(),
        )
        .await;
        assert_eq!(r.status(), StatusCode::NOT_FOUND);
        assert!(body_text(r).await.contains("Page not <span>found</span>"));

        // A top level visit to an HTML page is still refused as before.
        let r = bundle_handler(
            Path((id.clone(), 2, "nosuchpage.html".to_string())),
            axum::http::HeaderMap::new(),
        )
        .await;
        assert_eq!(r.status(), StatusCode::FORBIDDEN);
    }

    #[test]
    fn branded_not_found_page_is_self_contained_and_plain_english() {
        let h = PAGE_NOT_FOUND_HTML;
        assert!(!h.contains("<script"), "no script");
        assert!(
            !h.contains('\u{2014}') && !h.contains('\u{2013}'),
            "no em or en dashes"
        );
        assert!(h.contains("<title>Covex</title>"));
        assert!(is_page_file("rules.html") && is_page_file("A/b.HTML"));
        assert!(!is_page_file("style.css") && !is_page_file("pages.json"));
    }

    // ── the creator takes an event off Explore while nobody else paid in ──
    fn t371_setup(
        pid: &str,
        sk: [u8; 32],
        extra: Vec<Value>,
    ) -> (std::path::PathBuf, String, String, String) {
        let d = std::env::temp_dir().join(format!("platform-test-{}", uuid::Uuid::new_v4()));
        std::env::set_var("COVEX_PLATFORM_DIR", &d);
        let p = t273_signed_project(sk, pid, false);
        let digest = p["digest"].as_str().unwrap().to_owned();
        let owner_addr = p["owner_address"].as_str().unwrap().to_string();
        let mut m = BTreeMap::new();
        m.insert(pid.to_string(), p);
        save("projects", &m, &json!({})).unwrap();
        let start = format!("{}{}", &pid[..2], "0".repeat(62));
        let mut coins = BTreeMap::new();
        coins.insert("c1".repeat(32), json!({ "project_id": pid, "txid": start, "index": 0, "address": "kaspa:pcoin", "history": [{ "txid": start, "index": 0 }] }));
        save("coins", &coins, &json!({})).unwrap();
        let mut lines = vec![
            json!({ "txid": start, "time": 1, "kind": "start", "fee": "1000000",
            "inputs": [{ "address": owner_addr, "sompi": "1000000000", "event": false }],
            "outputs": [{ "index": 0, "address": "kaspa:pcoin", "sompi": "300000000", "event": true }, { "index": 1, "address": owner_addr, "sompi": "699000000", "event": false }] }),
        ];
        lines.extend(extra);
        std::fs::create_dir_all(d.join("history")).unwrap();
        std::fs::write(
            d.join("history").join(format!("{pid}.jsonl")),
            lines
                .iter()
                .map(|l| l.to_string())
                .collect::<Vec<_>>()
                .join("\n"),
        )
        .unwrap();
        (d, digest, owner_addr, start)
    }

    fn t371_body(sk: [u8; 32], purpose: &str, pid: &str, digest: &str) -> UnlistBody {
        let n = uuid::Uuid::new_v4().to_string();
        crate::record_ownership_nonce(&n, &format!("platform:{purpose}:{pid}:{digest}"));
        let (addr, sig) = cc54_sign(sk, &write_message(purpose, pid, digest, &n));
        UnlistBody {
            signer_address: addr,
            signature: sig,
            nonce: n,
        }
    }

    #[tokio::test]
    async fn t371_creator_hides_and_restores_an_event_only_they_funded() {
        let pid = "71".repeat(32);
        let (d, digest, _owner, start) = t371_setup(&pid, [21u8; 32], vec![]);
        let fake = Fake(
            vec![Coin {
                tx_id: start.clone(),
                index: 0,
                amount: 300_000_000,
            }],
            HashMap::new(),
        );
        assert!(listed_now(&load("projects")[pid.as_str()]));
        // Another wallet cannot hide it.
        let r = creator_visibility(
            &fake,
            &pid,
            t371_body([22u8; 32], "hide", &pid, &digest),
            false,
        )
        .await;
        assert_eq!(r.status(), StatusCode::FORBIDDEN);
        assert!(listed_now(&load("projects")[pid.as_str()]));
        // A signature over another purpose does not hide it.
        let mut wrong = t371_body([21u8; 32], "show", &pid, &digest);
        let n = uuid::Uuid::new_v4().to_string();
        crate::record_ownership_nonce(&n, &format!("platform:hide:{pid}:{digest}"));
        wrong.nonce = n;
        assert_eq!(
            creator_visibility(&fake, &pid, wrong, false).await.status(),
            StatusCode::FORBIDDEN
        );
        // The creator hides it: off the public list, still readable by id and in the owner's list.
        let r = creator_visibility(
            &fake,
            &pid,
            t371_body([21u8; 32], "hide", &pid, &digest),
            false,
        )
        .await;
        assert_eq!(r.status(), StatusCode::OK);
        let p = load("projects")[pid.as_str()].clone();
        assert!(p["creator_hidden"].is_object());
        assert!(!listed_now(&p) && listed_base(&p) && creator_hidden_now(&p));
        assert_eq!(public_project(&p, false)["creator_hidden_now"], json!(true));
        // A replayed nonce is refused.
        let replay = t371_body([21u8; 32], "show", &pid, &digest);
        let again = UnlistBody {
            signer_address: replay.signer_address.clone(),
            signature: replay.signature.clone(),
            nonce: replay.nonce.clone(),
        };
        assert_eq!(
            creator_visibility(&fake, &pid, replay, true).await.status(),
            StatusCode::OK
        );
        assert_eq!(
            creator_visibility(&fake, &pid, again, true).await.status(),
            StatusCode::FORBIDDEN
        );
        let p = load("projects")[pid.as_str()].clone();
        assert!(
            p["creator_hidden"].is_null() && listed_now(&p),
            "restored by the same wallet"
        );
        let log = std::fs::read_to_string(d.join("events.jsonl")).unwrap();
        assert!(log.contains("creator_hide") && log.contains("creator_show"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[tokio::test]
    async fn t372_hide_is_refused_once_somebody_else_put_kas_in() {
        let pid = "72".repeat(32);
        let join = json!({ "txid": "72".to_string() + &"1".repeat(62), "time": 2, "kind": "move", "fee": "1000000",
            "inputs": [{ "address": "kaspa:pcoin", "sompi": "300000000", "event": true }, { "address": "kaspa:qplayer", "sompi": "400000000", "event": false }],
            "outputs": [{ "index": 0, "address": "kaspa:pcoin2", "sompi": "600000000", "event": true }, { "index": 1, "address": "kaspa:qplayer", "sompi": "99000000", "event": false }] });
        let (d, digest, _owner, start) = t371_setup(&pid, [23u8; 32], vec![join]);
        let fake = Fake(
            vec![Coin {
                tx_id: start,
                index: 0,
                amount: 300_000_000,
            }],
            HashMap::new(),
        );
        let r = creator_visibility(
            &fake,
            &pid,
            t371_body([23u8; 32], "hide", &pid, &digest),
            false,
        )
        .await;
        assert_eq!(r.status(), StatusCode::CONFLICT);
        let t = body_text(r).await;
        assert!(t.contains("others_paid_in"), "{t}");
        assert!(load("projects")[pid.as_str()]["creator_hidden"].is_null());
        assert!(listed_now(&load("projects")[pid.as_str()]));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[tokio::test]
    async fn t372_incomplete_history_cannot_hide_a_contribution() {
        let pid = "7e".repeat(32);
        let join = json!({ "txid": "7e".to_string() + &"1".repeat(62), "time": 2, "kind": "move",
            "inputs": [{ "address": "kaspa:qplayer", "sompi": "400000000", "event": false }],
            "outputs": [{ "index": 0, "address": "kaspa:pstub", "sompi": "300000000", "event": true }] });
        let (d, digest, _owner, start) = t371_setup(&pid, [26u8; 32], vec![join]);
        let fake = Fake(
            vec![Coin {
                tx_id: start,
                index: 0,
                amount: 300_000_000,
            }],
            HashMap::new(),
        );
        let reply = creator_visibility(
            &fake,
            &pid,
            t371_body([26u8; 32], "hide", &pid, &digest),
            false,
        )
        .await;
        assert_eq!(reply.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert!(listed_now(&load("projects")[pid.as_str()]));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[tokio::test]
    async fn t372_unknown_kas_at_an_event_address_is_not_proof_of_nobody_else() {
        let pid = "73".repeat(32);
        let (d, digest, _owner, start) = t371_setup(&pid, [24u8; 32], vec![]);
        // The node shows a coin from a transaction the history has not read (a direct transfer).
        let fake = Fake(
            vec![
                Coin {
                    tx_id: start,
                    index: 0,
                    amount: 300_000_000,
                },
                Coin {
                    tx_id: "ee".repeat(32),
                    index: 0,
                    amount: 5,
                },
            ],
            HashMap::new(),
        );
        let r = creator_visibility(
            &fake,
            &pid,
            t371_body([24u8; 32], "hide", &pid, &digest),
            false,
        )
        .await;
        assert_eq!(r.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert!(listed_now(&load("projects")[pid.as_str()]));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn t372_a_hidden_event_comes_back_when_somebody_else_pays_in_later() {
        let pid = "74".repeat(32);
        let join = json!({ "txid": "74".to_string() + &"1".repeat(62), "time": 2, "kind": "move", "fee": "100000000",
            "inputs": [{ "address": "kaspa:qplayer", "sompi": "400000000", "event": false }],
            "outputs": [{ "index": 0, "address": "kaspa:pstub", "sompi": "300000000", "event": true }] });
        let (d, _digest, _owner, _start) = t371_setup(&pid, [25u8; 32], vec![join]);
        let mut p = load("projects")[pid.as_str()].clone();
        p["creator_hidden"] = json!({ "at": 1 });
        assert!(
            !creator_hidden_now(&p) && listed_now(&p),
            "somebody else's KAS puts it back on Explore"
        );
        let _ = std::fs::remove_dir_all(&d);
    }
}
