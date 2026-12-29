//! studio_ws.rs: Studio workspaces kept on the server per wallet.
//!
//! A creator signs one message in Covex Wallet to open a Studio session. The session token is
//! kept by the browser and only its sha256 is stored here. Each workspace is the creator's own
//! site files and editor state for one covenant. Nothing here signs, holds a key or moves a coin.
//! Draft sites are served only as frame loads, with the same sandboxing policy as published sites.
//!
//! Existing hydrated files, metadata and snapshots remain readable. Write
//! clients must send expected_rev and expected_view, except for initial
//! metadata creation at revision zero. Every upload supplies the SHA-256
//! digest of its complete bytes, and multipart writes repeat a 32-hex
//! upload_id plus the byte offset and total. Legacy partial transfers
//! cannot be resumed. Restart them in an updated Studio client.

use axum::{
    extract::{DefaultBodyLimit, Path, Query},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

const SESSION_SECS: i64 = 14 * 24 * 3600;
const MAX_PROJECTS: usize = 200;
const MAX_FILES: usize = crate::platform::BUNDLE_MAX_FILES;
const MAX_TOTAL: usize = crate::platform::BUNDLE_MAX_TOTAL;
const MAX_META: usize = 512 * 1024;
const MAX_VERSIONS: usize = 60;

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}
fn base_dir() -> String {
    format!(
        "{}/studio",
        std::env::var("COVEX_PLATFORM_DIR")
            .unwrap_or_else(|_| "/srv/covex/data/platform".to_string())
    )
}
fn bad(code: StatusCode, err: &str, msg: impl Into<String>) -> Response {
    (
        code,
        Json(json!({ "ok": false, "error": err, "message": msg.into() })),
    )
        .into_response()
}
fn hex_clean(s: &str) -> String {
    s.trim().to_ascii_lowercase()
}
fn is_hex64(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}
fn is_hex32(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit())
}
fn address_ok(a: &str) -> bool {
    a.starts_with("kaspa:")
        && (61..=75).contains(&a.len())
        && a[6..]
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}
fn owner_dir(address: &str) -> String {
    format!(
        "{}/w/{}",
        base_dir(),
        &crate::platform::sha256_hex(address.as_bytes())[..40]
    )
}
fn project_dir(address: &str, cid: &str) -> String {
    format!("{}/{cid}", owner_dir(address))
}
fn random_hex(n: usize) -> String {
    use rand::RngCore;
    let mut b = vec![0u8; n];
    rand::thread_rng().fill_bytes(&mut b);
    hex::encode(b)
}
fn lock() -> &'static tokio::sync::Mutex<()> {
    static L: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();
    L.get_or_init(|| tokio::sync::Mutex::new(()))
}
// An unrelated creator should not have to wait for a large video to be
// verified. There is a bounded set of locks. Every project of an owner
// shares one, so creation limits and writes to the same draft stay atomic.
// Keep the guard inside the blocking task even if the request disconnects.
fn owner_lock(owner_dir: &std::path::Path) -> &'static tokio::sync::Mutex<()> {
    static LOCKS: [tokio::sync::Mutex<()>; 256] =
        [const { tokio::sync::Mutex::const_new(()) }; 256];
    let shard = owner_dir
        .file_name()
        .and_then(|s| s.to_str())
        .and_then(|s| s.get(..2))
        .and_then(|prefix| u8::from_str_radix(prefix, 16).ok())
        .unwrap_or_default();
    &LOCKS[shard as usize]
}

async fn workspace_io(
    address: String,
    run: impl FnOnce(String) -> Response + Send + 'static,
) -> Response {
    let guard = owner_lock(std::path::Path::new(&owner_dir(&address)))
        .lock()
        .await;
    tokio::task::spawn_blocking(move || {
        let _guard = guard;
        run(address)
    })
    .await
    .unwrap_or_else(|_| store_failure())
}

fn read_json(path: &str) -> Option<Value> {
    std::fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
}
// Writers are serialized per owner and per session store. Fixed sibling names bound disk
// use across restarts. A failed write never replaces the committed record.
fn sync_dir(dir: &std::path::Path) -> std::io::Result<()> {
    #[cfg(unix)]
    std::fs::File::open(dir)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

fn remove_file(path: &str) -> std::io::Result<()> {
    match std::fs::remove_file(path) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

// Private drafts and session records should not depend on the process umask.
fn private_dirs(path: impl AsRef<std::path::Path>) -> std::io::Result<()> {
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.recursive(true).create(path)
}

fn private_file(path: &str) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.create_new(true).write(true).open(path)
}

fn write_json(path: &str, value: &Value) -> Result<(), String> {
    let save = || -> std::io::Result<()> {
        use std::{fs, io::Write};
        let dir = std::path::Path::new(path)
            .parent()
            .ok_or(std::io::ErrorKind::InvalidInput)?;
        private_dirs(dir)?;
        let tmp = format!("{path}.next");
        remove_file(&tmp)?;
        let mut file = std::io::BufWriter::new(private_file(&tmp)?);
        serde_json::to_writer(&mut file, value)?;
        file.flush()?;
        file.get_ref().sync_all()?;
        drop(file);
        fs::rename(&tmp, path)?;
        sync_dir(dir)
    };
    save().map_err(|_| "Studio could not confirm the save. Keep your local copy and reopen the saved workspace before trying again.".into())
}

fn store_failure() -> Response {
    bad(StatusCode::INTERNAL_SERVER_ERROR,"store",
        "Studio could not confirm the save. Keep your local copy and reopen the saved workspace before trying again.")
}

fn revision_conflict() -> Response {
    bad(StatusCode::CONFLICT,"revision_conflict",
        "The saved workspace changed. Keep your local copy and compare it with the latest saved workspace before continuing.")
}

const MAX_SAFE: u64 = 9_007_199_254_740_991;

#[derive(Default, Deserialize)]
struct Guard {
    expected_rev: Option<u64>,
    expected_view: Option<String>,
}

impl Guard {
    // The pair is a compare-and-swap precondition, not authentication.
    // The view changes when a deleted covenant workspace is recreated.
    fn error(&self, current: Option<&Value>) -> Option<Response> {
        match (self.expected_rev,self.expected_view.as_deref()) {
            (Some(0),None) => current.is_some().then(revision_conflict),
            (Some(rev @ 1..=MAX_SAFE), Some(view)) if is_hex32(view) => {
                (!current.is_some_and(|p| p["rev"] == rev && p["view"] == view)).then(revision_conflict)
            }
            _ => Some(bad(StatusCode::PRECONDITION_REQUIRED,"revision_required",
                "Studio needs the saved workspace revision. Keep your local copy and reload Studio before saving.")),
        }
    }
}

fn next_revision(p: &Value) -> Option<u64> {
    p["rev"]
        .as_u64()
        .filter(|n| *n < MAX_SAFE)
        .map(|rev| rev + 1)
}

fn stage_bytes(dir: &str) -> String {
    format!("{dir}/staging/upload")
}
fn stage_id(dir: &str) -> String {
    format!("{dir}/staging/identity.json")
}

fn clear_stage(dir: &str) -> std::io::Result<()> {
    remove_file(&format!("{}.next", stage_id(dir)))?;
    remove_file(&stage_id(dir))?;
    remove_file(&stage_bytes(dir))
}

fn workspace_path(name: &str) -> bool {
    crate::platform::path_ok(name)
        && crate::platform::content_type(name).is_some()
        && !name.split('/').any(|part| part == ".")
}

// Empty upload folders are never part of a Studio project. Removing the
// last file must not leave a new, unbounded set of empty directories.
fn prune_empty_parents(dir: &str, name: &str) {
    let root = std::path::Path::new(dir).join("files");
    let path = root.join(name);
    let mut parent = path.parent();
    while let Some(folder) = parent {
        if folder == root || std::fs::remove_dir(folder).is_err() {
            break;
        }
        parent = folder.parent();
    }
}

// Verify large media in bounded memory, including the actual length. A
// replacement is never selected on size or a client-supplied digest alone.
fn matches_path(path: &str, entry: &Value) -> bool {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let Some(size) = entry["size"].as_u64().filter(|n| *n <= MAX_TOTAL as u64) else {
        return false;
    };
    if !std::fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && m.len() == size) {
        return false;
    }
    let Ok(file) = std::fs::File::open(path) else {
        return false;
    };
    let mut digest = Sha256::new();
    std::io::copy(&mut file.take(size + 1), &mut digest).is_ok_and(|n| n == size)
        && entry["sha256"] == hex::encode(digest.finalize())
}

// On normal completion files/<name> and project.json have exactly the legacy
// layout. The only commit point is renaming project.json. Before that rename
// the previous bytes are untouched. After it a private pending_file record
// permits idempotent completion even when the process stopped between renames.
// Readers and subsequent writers finish the operation before using the draft.
fn finish_change(dir: &str, project: &mut Value) -> Result<(), ()> {
    let Some(change) = project.as_object_mut().ok_or(())?.remove("pending_file") else {
        return Ok(());
    };
    let name = change["name"]
        .as_str()
        .filter(|s| workspace_path(s))
        .ok_or(())?;
    let target = format!("{dir}/files/{name}");
    let dest = std::path::Path::new(&target);
    let parent = dest.parent().ok_or(())?;
    let upload = stage_bytes(dir);
    if let Some(entry) = project["files"].get(name) {
        if std::path::Path::new(&upload).try_exists().map_err(|_| ())? {
            if !matches_path(&upload, entry) {
                return Err(());
            }
            private_dirs(parent).map_err(|_| ())?;
            std::fs::rename(&upload, &target).map_err(|_| ())?;
        } else if !matches_path(&target, entry) {
            return Err(());
        }
    } else if dest.try_exists().map_err(|_| ())? {
        if !matches_path(&target, &change["previous"]) {
            return Err(());
        }
        remove_file(&target).map_err(|_| ())?;
    }
    sync_dir(parent).map_err(|_| ())?;
    clear_stage(dir).map_err(|_| ())?;
    write_json(&format!("{dir}/project.json"), project).map_err(|_| ())?;
    if project["files"].get(name).is_none() {
        prune_empty_parents(dir, name);
    }
    Ok(())
}

fn b64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut o = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = (c[0] as u32) << 16
            | (*c.get(1).unwrap_or(&0) as u32) << 8
            | *c.get(2).unwrap_or(&0) as u32;
        o.push(T[(n >> 18) as usize & 63] as char);
        o.push(T[(n >> 12) as usize & 63] as char);
        o.push(if c.len() > 1 {
            T[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        o.push(if c.len() > 2 {
            T[n as usize & 63] as char
        } else {
            '='
        });
    }
    o
}

pub fn session_message(address: &str, nonce: &str) -> String {
    format!("Covex Studio\npurpose: workspace\naddress: {address}\nnonce: {nonce}")
}

fn sessions_path() -> String {
    format!("{}/sessions.json", base_dir())
}
fn load_sessions() -> BTreeMap<String, Value> {
    read_json(&sessions_path())
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default()
}

fn session_address(headers: &HeaderMap) -> Result<String, Box<Response>> {
    let tok = headers
        .get("x-covex-studio")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if !is_hex64(&tok) {
        return Err(Box::new(bad(
            StatusCode::UNAUTHORIZED,
            "no_session",
            "Open Studio with your wallet first.",
        )));
    }
    let key = crate::platform::sha256_hex(tok.as_bytes());
    let s = load_sessions();
    match s.get(&key) {
        Some(v) if v["exp"].as_i64().unwrap_or(0) > now() => {
            Ok(v["address"].as_str().unwrap_or("").to_string())
        }
        _ => Err(Box::new(bad(
            StatusCode::UNAUTHORIZED,
            "session_expired",
            "Your Studio session ended. Sign in again with your wallet.",
        ))),
    }
}

#[derive(Deserialize)]
struct ChallengeQ {
    address: String,
}
async fn challenge(Query(q): Query<ChallengeQ>) -> Response {
    let address = q.address.trim().to_string();
    if !address_ok(&address) {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_address",
            "A kaspa: wallet address is needed.",
        );
    }
    let nonce = uuid::Uuid::new_v4().to_string();
    crate::record_ownership_nonce(&nonce, &format!("studio:{address}"));
    Json(json!({ "ok": true, "nonce": nonce, "message": session_message(&address, &nonce) }))
        .into_response()
}

#[derive(Deserialize)]
struct SessionBody {
    address: String,
    signature: String,
    nonce: String,
}
async fn open_session(Json(b): Json<SessionBody>) -> Response {
    let address = b.address.trim().to_string();
    if !address_ok(&address) {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_address",
            "A kaspa: wallet address is needed.",
        );
    }
    match crate::kaspa_msg::verify_message(
        &address,
        &session_message(&address, &b.nonce),
        b.signature.trim(),
    ) {
        Ok(true) => {}
        _ => {
            return bad(
                StatusCode::FORBIDDEN,
                "bad_signature",
                "The signature does not match this wallet.",
            )
        }
    }
    if !crate::consume_ownership_nonce(&b.nonce, &format!("studio:{address}")) {
        return bad(
            StatusCode::FORBIDDEN,
            "stale_challenge",
            "This sign in expired. Try again.",
        );
    }
    let token = random_hex(32);
    let exp = now() + SESSION_SECS;
    let _g = lock().lock().await;
    let mut s = load_sessions();
    let t = now();
    s.retain(|_, v| v["exp"].as_i64().unwrap_or(0) > t);
    s.insert(
        crate::platform::sha256_hex(token.as_bytes()),
        json!({ "address": address, "exp": exp }),
    );
    if let Err(e) = write_json(
        &sessions_path(),
        &serde_json::to_value(&s).unwrap_or(json!({})),
    ) {
        return bad(StatusCode::INTERNAL_SERVER_ERROR, "store", e);
    }
    Json(json!({ "ok": true, "token": token, "address": address, "expires": exp })).into_response()
}

async fn whoami(headers: HeaderMap) -> Response {
    match session_address(&headers) {
        Ok(a) => Json(json!({ "ok": true, "address": a })).into_response(),
        Err(r) => *r,
    }
}

fn summary(p: &Value) -> Value {
    let m = &p["meta"];
    json!({
        "cid": p["cid"], "rev": p["rev"], "created": p["created"], "updated": p["updated"],
        "name": m["name"], "contract": m["contract"], "title": m["title"], "event_id": m["event_id"],
        "files": p["files"].as_object().map(|o| o.len()).unwrap_or(0),
    })
}

async fn list_projects(headers: HeaderMap) -> Response {
    let address = match session_address(&headers) {
        Ok(a) => a,
        Err(r) => return *r,
    };
    workspace_io(address, move |address| {
        let mut out = vec![];
        if let Ok(rd) = std::fs::read_dir(owner_dir(&address)) {
            for e in rd.flatten() {
                if !e.file_name().to_str().is_some_and(is_hex64) {
                    continue;
                }
                if let Some(p) = read_json(&format!("{}/project.json", e.path().display())) {
                    out.push(summary(&p));
                }
            }
        }
        out.sort_by(|a, b| b["updated"].as_i64().cmp(&a["updated"].as_i64()));
        Json(json!({ "ok": true, "projects": out })).into_response()
    })
    .await
}

fn workspace_incomplete() -> Response {
    bad(
        StatusCode::CONFLICT,
        "workspace_incomplete",
        "Studio could not verify the saved workspace. Keep your local copy and check the saved versions before continuing.",
    )
}

fn snapshot_incomplete() -> Response {
    bad(
        StatusCode::CONFLICT,
        "snapshot_incomplete",
        "Studio could not verify every file in this version. Keep your current draft and choose another version.",
    )
}

fn valid_manifest(files: &Value) -> bool {
    let Some(entries) = files.as_object() else {
        return false;
    };
    if entries.len() > MAX_FILES {
        return false;
    }
    let mut total = 0;
    for (name, entry) in entries {
        let Some(size) = entry["size"].as_u64() else {
            return false;
        };
        if !workspace_path(name)
            || size > crate::platform::file_limit(name) as u64
            || !entry["sha256"].as_str().is_some_and(is_hex64)
        {
            return false;
        }
        total += size;
    }
    total <= MAX_TOTAL as u64
}

/// Only an absent directory is a new workspace. An interrupted or unreadable
/// record must not authorize creating a replacement over surviving files.
fn stored_project(dir: &str, address: &str, cid: &str) -> Result<Option<Value>, ()> {
    let path = format!("{dir}/project.json");
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e)
            if e.kind() == std::io::ErrorKind::NotFound
                && matches!(std::path::Path::new(dir).try_exists(), Ok(false)) =>
        {
            return Ok(None)
        }
        Err(_) => return Err(()),
    };
    let mut p: Value = serde_json::from_slice(&bytes).map_err(|_| ())?;
    if p["cid"] != cid
        || p["owner"] != address
        || !p["meta"].is_object()
        || !p["view"].as_str().is_some_and(is_hex32)
        || !matches!(p["rev"].as_u64(), Some(1..=9_007_199_254_740_991))
        || !valid_manifest(&p["files"])
    {
        return Err(());
    }
    finish_change(dir, &mut p)?;
    Ok(Some(p))
}

fn file_matches(bytes: &[u8], entry: &Value) -> bool {
    entry["size"].as_u64() == Some(bytes.len() as u64)
        && entry["sha256"] == crate::platform::sha256_hex(bytes)
}

fn checked_file(dir: &str, name: &str, entry: &Value) -> Option<Vec<u8>> {
    use std::io::Read;
    let size = entry["size"].as_u64()?;
    if size > crate::platform::file_limit(name) as u64 {
        return None;
    }
    let file = std::fs::File::open(format!("{dir}/files/{name}")).ok()?;
    if file.metadata().ok()?.len() != size {
        return None;
    }
    let mut content = Vec::with_capacity(size as usize);
    file.take(size + 1).read_to_end(&mut content).ok()?;
    file_matches(&content, entry).then_some(content)
}

/// An absent, truncated or changed file makes the whole read unavailable.
/// A partial file map would silently erase files on restore.
fn file_map(dir: &str, files: &Value) -> Option<serde_json::Map<String, Value>> {
    let mut m = serde_json::Map::new();
    for (name, entry) in files.as_object()? {
        let content = checked_file(dir, name, entry)?;
        m.insert(name.clone(), Value::String(b64(&content)));
    }
    Some(m)
}

fn complete_snapshot(v: &Value, n: u64) -> bool {
    if n == 0
        || n > MAX_SAFE
        || v["n"] != n
        || !matches!(v["rev"].as_u64(), Some(1..=MAX_SAFE))
        || !v["meta"].is_object()
        || !valid_manifest(&v["files"])
    {
        return false;
    }
    let (Some(files), Some(data)) = (v["files"].as_object(), v["data"].as_object()) else {
        return false;
    };
    files.len() == data.len()
        && files.iter().all(|(name, entry)| {
            let Some(encoded) = data.get(name).and_then(Value::as_str) else {
                return false;
            };
            let Some(size) = entry["size"].as_u64() else {
                return false;
            };
            // Studio writes standard padded base64. The shared decoder also
            // accepts unpadded input and stops at '='. A browser restoring
            // these bytes would instead reject junk after a padding marker.
            let padding = (3 - size as usize % 3) % 3;
            encoded.len() == (size as usize).div_ceil(3) * 4
                && encoded.ends_with(&"=="[..padding])
                && crate::platform::b64_decode(encoded)
                    .is_some_and(|bytes| file_matches(&bytes, entry))
        })
}

#[derive(Deserialize)]
struct OneQ {
    files: Option<u8>,
}
async fn get_project(
    Path(cid): Path<String>,
    Query(q): Query<OneQ>,
    headers: HeaderMap,
) -> Response {
    let address = match session_address(&headers) {
        Ok(a) => a,
        Err(r) => return *r,
    };
    let cid = hex_clean(&cid);
    if !is_hex64(&cid) {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_id",
            "A 64 hex covenant id is needed.",
        );
    }
    workspace_io(address, move |address| {
        let d = project_dir(&address, &cid);
        let Ok(project) = stored_project(&d, &address, &cid) else {
            return workspace_incomplete();
        };
        let Some(mut p) = project else {
            return bad(
                StatusCode::NOT_FOUND,
                "none",
                "No workspace for this covenant yet.",
            );
        };
        if q.files == Some(1) {
            let Some(m) = file_map(&d, &p["files"]) else {
                return workspace_incomplete();
            };
            p["data"] = Value::Object(m);
        }
        Json(json!({ "ok": true, "project": p })).into_response()
    })
    .await
}

#[derive(Deserialize)]
struct MetaBody {
    #[serde(flatten)]
    guard: Guard,
    meta: Value,
}
async fn put_project(
    Path(cid): Path<String>,
    headers: HeaderMap,
    Json(b): Json<MetaBody>,
) -> Response {
    let address = match session_address(&headers) {
        Ok(a) => a,
        Err(r) => return *r,
    };
    let cid = hex_clean(&cid);
    if !is_hex64(&cid) {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_id",
            "A 64 hex covenant id is needed.",
        );
    }
    if !b.meta.is_object()
        || serde_json::to_vec(&b.meta)
            .map(|v| v.len())
            .unwrap_or(usize::MAX)
            > MAX_META
    {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_meta",
            "Workspace details are an object up to 512 KB.",
        );
    }
    // Older drafts may omit the owner. Any recorded owner must agree with
    // the authenticated session, even on first save with no existing project.
    for owner in [&b.meta["owner"], &b.meta["covenant"]["owner"]] {
        if !owner.is_null() && owner != "" && owner != address.as_str() {
            return bad(
                StatusCode::FORBIDDEN,
                "owner_mismatch",
                "Open this workspace with its original account.",
            );
        }
    }
    workspace_io(address, move |address| commit_metadata(address, cid, b)).await
}

fn commit_metadata(address: String, cid: String, b: MetaBody) -> Response {
    let d = project_dir(&address, &cid);
    let Ok(current) = stored_project(&d, &address, &cid) else {
        return workspace_incomplete();
    };
    if let Some(e) = b.guard.error(current.as_ref()) {
        return e;
    }
    let fresh = current.is_none();
    let owner = owner_dir(&address);
    let mut p = match current {
        Some(p) => {
            if !verified_files(&d, &p["files"]) {
                return workspace_incomplete();
            }
            if clear_stage(&d).is_err() {
                return store_failure();
            }
            p
        }
        None => {
            if private_dirs(&owner).is_err() {
                return store_failure();
            }
            let Ok(entries) = std::fs::read_dir(&owner) else {
                return store_failure();
            };
            let count = entries
                .filter(|entry| {
                    entry
                        .as_ref()
                        .map(|e| e.file_name() != ".creating")
                        .unwrap_or(true)
                })
                .count();
            if count >= MAX_PROJECTS {
                return bad(
                    StatusCode::CONFLICT,
                    "too_many",
                    "A wallet keeps up to 200 workspaces.",
                );
            }
            json!({ "cid": cid, "owner": address, "created": now(), "rev": 0, "view": random_hex(16), "files": {}, "meta": {} })
        }
    };
    let Some(next) = next_revision(&p) else {
        return workspace_incomplete();
    };
    p["meta"] = b.meta;
    p["updated"] = json!(now());
    p["rev"] = json!(next);
    // Never leave an empty project directory at a covenant ID. Discovery
    // skips the one private staging slot used to publish a new workspace.
    let target = if fresh {
        format!("{owner}/.creating")
    } else {
        d.clone()
    };
    if write_json(&format!("{target}/project.json"), &p).is_err()
        || (fresh
            && (std::fs::rename(&target, &d).is_err()
                || sync_dir(std::path::Path::new(&owner)).is_err()))
    {
        return store_failure();
    }
    Json(json!({ "ok": true, "project": summary(&p), "rev":p["rev"], "view": p["view"] }))
        .into_response()
}

async fn delete_project(
    Path(cid): Path<String>,
    headers: HeaderMap,
    request: Option<Json<Guard>>,
) -> Response {
    let address = match session_address(&headers) {
        Ok(a) => a,
        Err(r) => return *r,
    };
    let cid = hex_clean(&cid);
    if !is_hex64(&cid) {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_id",
            "A 64 hex covenant id is needed.",
        );
    }
    workspace_io(address, move |address| {
        let d = project_dir(&address, &cid);
        let Ok(current) = stored_project(&d, &address, &cid) else {
            return workspace_incomplete();
        };
        let Some(p) = current else {
            return bad(
                StatusCode::NOT_FOUND,
                "none",
                "No workspace for this covenant.",
            );
        };
        let guard = request.map(|Json(g)| g).unwrap_or_default();
        if let Some(e) = guard.error(Some(&p)) {
            return e;
        }
        if !verified_files(&d, &p["files"]) {
            return workspace_incomplete();
        }
        let trash_root = format!("{}/trash", base_dir());
        let trash = format!(
            "{trash_root}/{}-{cid}-{}-{}",
            &crate::platform::sha256_hex(address.as_bytes())[..12],
            now(),
            random_hex(8)
        );
        if clear_stage(&d).is_err()
            || private_dirs(&trash_root).is_err()
            || std::fs::rename(&d, &trash).is_err()
            || sync_dir(std::path::Path::new(&trash_root)).is_err()
            || sync_dir(std::path::Path::new(&owner_dir(&address))).is_err()
        {
            return store_failure();
        }
        if let Ok(mut cache) = view_cache().lock() {
            cache.retain(|_, dir| dir != &d);
        }
        Json(json!({"ok":true,"rev":p["rev"],"view":p["view"]})).into_response()
    })
    .await
}

#[derive(Deserialize)]
struct FileBody {
    #[serde(flatten)]
    guard: Guard,
    data: Option<String>,
    delete: Option<bool>,
    offset: Option<usize>,
    total: Option<usize>,
    sha256: Option<String>,
    upload_id: Option<String>,
}

fn upload_changed() -> Response {
    bad(StatusCode::CONFLICT,"upload_changed",
        "This upload no longer matches the file you started. Keep your local copy and restart the upload from the beginning.")
}

fn verified_files(dir: &str, files: &Value) -> bool {
    files.as_object().is_some_and(|entries| {
        entries
            .iter()
            .all(|(name, entry)| matches_path(&format!("{dir}/files/{name}"), entry))
    })
}

// Exactly one bounded, private upload per workspace. A new start cancels
// the previous transfer. Continuations must identify the same bytes, file,
// workspace generation, revision and upload. Partial bytes are never served.
fn append_piece(
    dir: &str,
    identity: &Value,
    offset: usize,
    bytes: &[u8],
    total: usize,
) -> Result<usize, Box<Response>> {
    use std::{
        fs,
        io::{Read, Seek, SeekFrom, Write},
    };
    let stage = format!("{dir}/staging");
    let upload = stage_bytes(dir);
    let meta = stage_id(dir);
    let io = |_: std::io::Error| Box::new(store_failure());
    if offset == 0 {
        private_dirs(&stage).map_err(io)?;
        clear_stage(dir).map_err(io)?;
        private_file(&upload).map_err(io)?;
        write_json(&meta, identity).map_err(|_| Box::new(store_failure()))?;
    } else if read_json(&meta).as_ref() != Some(identity) {
        return Err(Box::new(upload_changed()));
    }
    let mut file = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(&upload)
        .map_err(|_| Box::new(upload_changed()))?;
    let have = file.metadata().map_err(io)?.len();
    let next = offset + bytes.len(); // Already bounded by total and the file-type limit.
    if have != offset as u64 {
        // A dropped intermediate acknowledgement can be retried if the
        // repeated bytes match the exact last extent already on disk.
        if have == next as u64 && next < total {
            let mut saved = vec![0; bytes.len()];
            file.seek(SeekFrom::Start(offset as u64)).map_err(io)?;
            file.read_exact(&mut saved).map_err(io)?;
            if saved == bytes {
                return Ok(next);
            }
            return Err(Box::new(upload_changed()));
        }
        return Err(Box::new(bad(
            StatusCode::CONFLICT,
            "bad_offset",
            format!("Send the piece at byte {have} next."),
        )));
    }
    file.seek(SeekFrom::Start(have)).map_err(io)?;
    file.write_all(bytes).map_err(io)?;
    if next == total {
        file.sync_all().map_err(io)?;
        sync_dir(std::path::Path::new(&stage)).map_err(io)?;
    }
    Ok(next)
}

async fn put_file(
    Path((cid, fpath)): Path<(String, String)>,
    headers: HeaderMap,
    Json(b): Json<FileBody>,
) -> Response {
    let address = match session_address(&headers) {
        Ok(a) => a,
        Err(r) => return *r,
    };
    let cid = hex_clean(&cid);
    if !is_hex64(&cid) {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_id",
            "A 64 hex covenant id is needed.",
        );
    }
    if !workspace_path(&fpath) {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_path",
            "Choose a site file name without relative path segments.",
        );
    }
    workspace_io(address, move |address| commit_file(address, cid, fpath, b)).await
}

fn commit_file(address: String, cid: String, fpath: String, b: FileBody) -> Response {
    let d = project_dir(&address, &cid);
    let Ok(project) = stored_project(&d, &address, &cid) else {
        return workspace_incomplete();
    };
    let Some(mut p) = project else {
        return bad(StatusCode::NOT_FOUND, "none", "Create the workspace first.");
    };
    if let Some(e) = b.guard.error(Some(&p)) {
        return e;
    }
    let Some(next_rev) = next_revision(&p) else {
        return workspace_incomplete();
    };
    let mut files = p["files"].as_object().cloned().unwrap_or_default();
    let previous = files.get(&fpath).cloned();
    let invalid = || {
        bad(StatusCode::BAD_REQUEST,"bad_data",
        "Send a complete file with its SHA-256 digest or a valid sequence of pieces. Keep your local copy.")
    };
    if b.delete == Some(true) {
        if b.data.is_some()
            || b.offset.is_some()
            || b.total.is_some()
            || b.upload_id.is_some()
            || b.sha256.is_some()
        {
            return invalid();
        }
        files.remove(&fpath);
    } else {
        let Some(digest) = b
            .sha256
            .as_deref()
            .filter(|s| is_hex64(s) && *s == s.to_ascii_lowercase())
        else {
            return invalid();
        };
        let Some(data) = b.data.as_deref() else {
            return invalid();
        };
        let Some(bytes) = crate::platform::b64_decode(data).filter(|bytes| b64(bytes) == data)
        else {
            return invalid();
        };
        let (offset, total) = match (b.offset, b.total, b.upload_id.as_deref()) {
            (None, None, None) => (0, bytes.len()),
            (Some(offset), Some(total), Some(id))
                if is_hex32(id) && id == id.to_ascii_lowercase() && !bytes.is_empty() =>
            {
                (offset, total)
            }
            _ => return invalid(),
        };
        if total > crate::platform::file_limit(&fpath) {
            return bad(
                StatusCode::BAD_REQUEST,
                "too_big",
                format!(
                    "A file is at most {}.",
                    crate::platform::file_limit_text(&fpath)
                ),
            );
        }
        if offset > total || bytes.len() > total - offset {
            return invalid();
        }
        files.insert(fpath.clone(), json!({"size":total,"sha256":digest}));
        if files.len() > MAX_FILES {
            return bad(
                StatusCode::BAD_REQUEST,
                "too_many",
                format!("A site has up to {MAX_FILES} files."),
            );
        }
        if files
            .values()
            .map(|v| v["size"].as_u64().unwrap_or_default())
            .sum::<u64>()
            > MAX_TOTAL as u64
        {
            return bad(
                StatusCode::BAD_REQUEST,
                "too_big",
                format!("A site is at most {} MB.", MAX_TOTAL / 1_000_000),
            );
        }
        let identity = json!({"name":fpath,"total":total,"sha256":digest,"id":b.upload_id,"view":p["view"],"rev":p["rev"]});
        match append_piece(&d, &identity, offset, &bytes, total) {
            Err(e) => return *e,
            Ok(next) if next < total => {
                return Json(json!({"ok":true,"next":next})).into_response()
            }
            Ok(_) => {}
        }
        if !matches_path(&stage_bytes(&d), &files[&fpath]) {
            if clear_stage(&d).is_err() {
                return store_failure();
            }
            return upload_changed();
        }
    }
    if !verified_files(&d, &p["files"]) {
        return workspace_incomplete();
    }
    if b.delete == Some(true) {
        if clear_stage(&d).is_err() {
            return store_failure();
        }
    } else {
        let target = format!("{d}/files/{fpath}");
        let dest = std::path::Path::new(&target);
        if previous.is_none() && !matches!(dest.try_exists(), Ok(false)) {
            return bad(
                StatusCode::CONFLICT,
                "path_conflict",
                "Choose a name that does not replace an existing file or folder.",
            );
        }
        let Some(parent) = dest.parent() else {
            return invalid();
        };
        if private_dirs(parent).is_err() || sync_dir(parent).is_err() {
            prune_empty_parents(&d, &fpath);
            return store_failure();
        }
    }
    if previous.is_some() || b.delete != Some(true) {
        p["pending_file"] = json!({"name":fpath,"previous":previous});
    }
    p["files"] = Value::Object(files);
    p["updated"] = json!(now());
    p["rev"] = json!(next_rev);
    if write_json(&format!("{d}/project.json"), &p).is_err() {
        if b.delete != Some(true) {
            prune_empty_parents(&d, &fpath);
        }
        return store_failure();
    }
    if finish_change(&d, &mut p).is_err() {
        return store_failure();
    }
    Json(json!({"ok":true,"view":p["view"],"rev":p["rev"]})).into_response()
}

// Only complete, canonical snapshot names participate in indexing. A failed
// directory read must never be treated as an empty collection that permits
// overwriting version 1. Exclude unfinished .next files after a restart.
fn version_ids(dir: &str) -> Result<Vec<u64>, ()> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err(()),
    };
    let mut ids = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|_| ())?;
        let name = entry.file_name();
        let Some(stem) = name.to_str().and_then(|s| s.strip_suffix(".json")) else {
            continue;
        };
        let n = stem.parse::<u64>().map_err(|_| ())?;
        if !(1..=MAX_SAFE).contains(&n)
            || stem != n.to_string()
            || !entry.file_type().map_err(|_| ())?.is_file()
        {
            return Err(());
        }
        ids.push(n);
    }
    ids.sort_unstable();
    Ok(ids)
}

// Delete an old version only once its replacement has been committed.
// If cleanup fails, the next save has to finish it before allocating more.
fn prune_versions(dir: &str, ids: &mut Vec<u64>) -> std::io::Result<()> {
    while ids.len() > MAX_VERSIONS {
        let old = ids[0];
        std::fs::remove_file(format!("{dir}/{old}.json"))?;
        ids.remove(0);
        sync_dir(std::path::Path::new(dir))?;
    }
    Ok(())
}

#[derive(Deserialize)]
struct SnapBody {
    #[serde(flatten)]
    guard: Guard,
    label: Option<String>,
}
async fn snapshot(
    Path(cid): Path<String>,
    headers: HeaderMap,
    Json(b): Json<SnapBody>,
) -> Response {
    let address = match session_address(&headers) {
        Ok(a) => a,
        Err(r) => return *r,
    };
    let cid = hex_clean(&cid);
    if !is_hex64(&cid) {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_id",
            "A 64 hex covenant id is needed.",
        );
    }
    workspace_io(address, move |address| save_snapshot(address, cid, b)).await
}

fn save_snapshot(address: String, cid: String, b: SnapBody) -> Response {
    let d = project_dir(&address, &cid);
    let Ok(project) = stored_project(&d, &address, &cid) else {
        return workspace_incomplete();
    };
    let Some(p) = project else {
        return bad(
            StatusCode::NOT_FOUND,
            "none",
            "No workspace for this covenant.",
        );
    };
    if let Some(e) = b.guard.error(Some(&p)) {
        return e;
    }
    let label: String = b
        .label
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect();
    let Some(data) = file_map(&d, &p["files"]) else {
        return workspace_incomplete();
    };
    let vdir = format!("{d}/versions");
    let Ok(mut ids) = version_ids(&vdir) else {
        return snapshot_incomplete();
    };
    if prune_versions(&vdir, &mut ids).is_err() {
        return store_failure();
    }
    let Some(n) = ids
        .last()
        .copied()
        .unwrap_or(0)
        .checked_add(1)
        .filter(|n| *n <= MAX_SAFE)
    else {
        return snapshot_incomplete();
    };
    let v = json!({ "n": n, "at": now(), "label": label, "rev": p["rev"], "meta": p["meta"], "files": p["files"], "data": data });
    if let Err(e) = write_json(&format!("{vdir}/{n}.json"), &v) {
        return bad(StatusCode::INTERNAL_SERVER_ERROR, "store", e);
    }
    ids.push(n);
    if prune_versions(&vdir, &mut ids).is_err() {
        return store_failure();
    }
    Json(json!({ "ok": true, "n": n, "rev":p["rev"], "view":p["view"] })).into_response()
}

async fn versions(Path(cid): Path<String>, headers: HeaderMap) -> Response {
    let address = match session_address(&headers) {
        Ok(a) => a,
        Err(r) => return *r,
    };
    let cid = hex_clean(&cid);
    if !is_hex64(&cid) {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_id",
            "A 64 hex covenant id is needed.",
        );
    }
    workspace_io(address, move |address| list_versions(address, cid)).await
}

fn list_versions(address: String, cid: String) -> Response {
    let vdir = format!("{}/versions", project_dir(&address, &cid));
    let mut out = vec![];
    let Ok(ids) = version_ids(&vdir) else {
        return snapshot_incomplete();
    };
    for n in ids.into_iter().rev() {
        let Some(v) = read_json(&format!("{vdir}/{n}.json")) else {
            return snapshot_incomplete();
        };
        if v["n"] != n
            || !matches!(v["rev"].as_u64(), Some(1..=MAX_SAFE))
            || !valid_manifest(&v["files"])
        {
            return snapshot_incomplete();
        }
        out.push(json!({ "n":v["n"], "at":v["at"], "label":v["label"], "rev":v["rev"], "files":v["files"] }));
    }
    Json(json!({ "ok": true, "versions": out })).into_response()
}

async fn one_version(Path((cid, n)): Path<(String, u64)>, headers: HeaderMap) -> Response {
    let address = match session_address(&headers) {
        Ok(a) => a,
        Err(r) => return *r,
    };
    let cid = hex_clean(&cid);
    if !is_hex64(&cid) {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_id",
            "A 64 hex covenant id is needed.",
        );
    }
    workspace_io(address, move |address| {
        let path = format!("{}/versions/{n}.json", project_dir(&address, &cid));
        let bytes = match std::fs::read(path) {
            Ok(v) => v,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return bad(StatusCode::NOT_FOUND, "none", "No such version.");
            }
            Err(_) => return snapshot_incomplete(),
        };
        match serde_json::from_slice::<Value>(&bytes) {
            Ok(v) if complete_snapshot(&v, n) => {
                Json(json!({ "ok": true, "version": v })).into_response()
            }
            _ => snapshot_incomplete(),
        }
    })
    .await
}

fn find_view(view: &str) -> Option<String> {
    let w = format!("{}/w", base_dir());
    for o in std::fs::read_dir(&w).ok()?.flatten() {
        for p in std::fs::read_dir(o.path()).ok()?.flatten() {
            if !p.file_name().to_str().is_some_and(is_hex64) {
                continue;
            }
            let pj = format!("{}/project.json", p.path().display());
            if let Some(v) = read_json(&pj) {
                if v["view"].as_str() == Some(view) {
                    return Some(p.path().display().to_string());
                }
            }
        }
    }
    None
}
fn view_cache() -> &'static std::sync::Mutex<BTreeMap<String, String>> {
    static C: std::sync::OnceLock<std::sync::Mutex<BTreeMap<String, String>>> =
        std::sync::OnceLock::new();
    C.get_or_init(|| std::sync::Mutex::new(BTreeMap::new()))
}

/// A cached directory may have been replaced with a new workspace for the
/// same covenant. Recheck both the view capability and exact revision around
/// the file read so an approved URL cannot silently display newer bytes.
fn preview_bytes(dir: &str, view: &str, rev: u64, name: &str) -> Result<Vec<u8>, StatusCode> {
    let owner = std::path::Path::new(dir)
        .parent()
        .ok_or(StatusCode::CONFLICT)?;
    let _g = owner_lock(owner).blocking_lock();
    let expected = || {
        let p = read_json(&format!("{dir}/project.json")).ok_or(StatusCode::NOT_FOUND)?;
        if p["view"] != view {
            return Err(StatusCode::NOT_FOUND);
        }
        if p["rev"].as_u64() != Some(rev) {
            return Err(StatusCode::CONFLICT);
        }
        let owner = p["owner"].as_str().ok_or(StatusCode::CONFLICT)?;
        let cid = p["cid"]
            .as_str()
            .filter(|s| is_hex64(s))
            .ok_or(StatusCode::CONFLICT)?;
        if dir != project_dir(owner, cid) || !valid_manifest(&p["files"]) || !p["meta"].is_object()
        {
            return Err(StatusCode::CONFLICT);
        }
        let mut p = p;
        finish_change(dir, &mut p).map_err(|_| StatusCode::CONFLICT)?;
        p["files"].get(name).cloned().ok_or(StatusCode::NOT_FOUND)
    };
    let entry = expected()?;
    let content = checked_file(dir, name, &entry).ok_or(StatusCode::CONFLICT)?;
    if expected()? != entry {
        return Err(StatusCode::CONFLICT);
    }
    Ok(content)
}

async fn view_file(
    Path((view, rev, fpath)): Path<(String, String, String)>,
    headers: HeaderMap,
) -> Response {
    let view = hex_clean(&view);
    if !is_hex32(&view) || !workspace_path(&fpath) {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    }
    let Ok(revision) = rev.parse::<u64>() else {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    };
    if revision == 0 || revision > MAX_SAFE || rev != revision.to_string() {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    }
    let Some(ct) = crate::platform::content_type(&fpath) else {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    };
    if !crate::platform::frame_request_ok(
        &fpath,
        headers.get("sec-fetch-dest").and_then(|v| v.to_str().ok()),
    ) {
        return (
            StatusCode::FORBIDDEN,
            "This draft opens only inside Covex Studio.",
        )
            .into_response();
    }
    let cached = view_cache().lock().ok().and_then(|c| c.get(&view).cloned());
    let dir = match cached.filter(|d| std::path::Path::new(&format!("{d}/project.json")).exists()) {
        Some(d) => d,
        None => {
            let v2 = view.clone();
            let Some(d) = tokio::task::spawn_blocking(move || find_view(&v2))
                .await
                .ok()
                .flatten()
            else {
                return (StatusCode::NOT_FOUND, "not found").into_response();
            };
            if let Ok(mut c) = view_cache().lock() {
                c.insert(view.clone(), d.clone());
            }
            d
        }
    };
    let token = view.clone();
    let bytes =
        tokio::task::spawn_blocking(move || preview_bytes(&dir, &token, revision, &fpath)).await;
    match bytes {
        Ok(Ok(b)) => {
            let mut r = crate::platform::serve_bytes(&headers, b, ct);
            r.headers_mut().insert(
                axum::http::header::CACHE_CONTROL,
                axum::http::HeaderValue::from_static("no-store"),
            );
            // The draft's own files only, exactly as a published site gets its own version folder.
            if let Ok(v) = axum::http::HeaderValue::from_str(&crate::platform::site_csp_for(
                &view_bases(&view, revision),
            )) {
                r.headers_mut()
                    .insert(axum::http::header::CONTENT_SECURITY_POLICY, v);
            }
            r
        }
        Ok(Err(StatusCode::NOT_FOUND)) => (StatusCode::NOT_FOUND, "not found").into_response(),
        _ => (StatusCode::CONFLICT,
              "This draft has changed or is incomplete. Check your saved files in Studio and reopen the preview.").into_response(),
    }
}

/// Limit draft fetches to the same reviewed revision.
fn view_bases(view: &str, revision: u64) -> Vec<String> {
    vec![
        format!("https://covex.studio/api/platform/studio/view/{view}/{revision}/"),
        format!("https://www.covex.studio/api/platform/studio/view/{view}/{revision}/"),
        format!("https://api.covex.studio/platform/studio/view/{view}/{revision}/"),
    ]
}

pub fn routes() -> Router {
    Router::new()
        .route("/platform/studio/challenge", get(challenge))
        .route("/platform/studio/session", post(open_session))
        .route("/platform/studio/me", get(whoami))
        .route("/platform/studio/projects", get(list_projects))
        .route(
            "/platform/studio/projects/:cid",
            get(get_project).put(put_project).delete(delete_project),
        )
        .route(
            "/platform/studio/projects/:cid/file/*path",
            post(put_file).layer(DefaultBodyLimit::max(3 * 1024 * 1024)),
        )
        .route("/platform/studio/projects/:cid/snapshot", post(snapshot))
        .route("/platform/studio/projects/:cid/versions", get(versions))
        .route(
            "/platform/studio/projects/:cid/versions/:n",
            get(one_version),
        )
        .route("/platform/studio/view/:view/:rev/*path", get(view_file))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn version() -> Value {
        json!({
            "n":2, "rev":7, "meta":{"name":"North"},
            "files":{"app.js":{"size":3,"sha256":"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"}},
            "data":{"app.js":"YWJj"}
        })
    }

    #[tokio::test]
    async fn workspace_metadata_belongs_to_the_authenticated_owner() {
        // Isolate both session and workspace stores without changing the environment of
        // any other test. The child exercises the actual handler with no network or signer.
        use std::{env, fs, process::Command};
        const MARKER: &str = "COVEX_STUDIO_TEST_OWNER_DIR";
        if let Ok(name) = env::var(MARKER) {
            assert_eq!(
                env::current_dir().unwrap().file_name().unwrap(),
                name.as_str()
            );
            assert_eq!(env::var("COVEX_PLATFORM_DIR").unwrap(), "./data");
            fs::create_dir("data").unwrap();
            let owner = format!("kaspa:{}", "q".repeat(60));
            let other = format!("kaspa:{}", "w".repeat(60));
            let token = "1b".repeat(32);
            let key = crate::platform::sha256_hex(token.as_bytes());
            write_json(
                &sessions_path(),
                &json!({(key):{"address":owner,"exp":now()+600}}),
            )
            .unwrap();
            let cid = "2c".repeat(32);
            let dir = project_dir(&owner, &cid);
            let put = |meta: Value, rev: u64, view: Option<String>| {
                let mut headers = HeaderMap::new();
                headers.insert("x-covex-studio", token.parse().unwrap());
                put_project(
                    Path(cid.clone()),
                    headers,
                    Json(MetaBody {
                        guard: Guard {
                            expected_rev: Some(rev),
                            expected_view: view,
                        },
                        meta,
                    }),
                )
            };
            for meta in [
                json!({"owner":other}),
                json!({"owner":owner,"covenant":{"owner":other}}),
                json!({"owner":other,"covenant":{"owner":owner}}),
                json!({"covenant":{"owner":123}}),
            ] {
                assert_eq!(put(meta, 0, None).await.status(), StatusCode::FORBIDDEN);
                assert!(!std::path::Path::new(&dir).exists());
            }
            assert_eq!(
                put(json!({"name":"Legacy"}), 0, None).await.status(),
                StatusCode::OK
            );
            let file = format!("{dir}/project.json");
            let before = read_json(&file).unwrap();
            let view = before["view"].as_str().unwrap().to_owned();
            let conflict = json!({"covenant":{"owner":other}});
            assert_eq!(
                put(conflict, 1, Some(view.clone())).await.status(),
                StatusCode::FORBIDDEN
            );
            assert_eq!(read_json(&file).unwrap(), before);
            let matching = json!({"owner":owner,"covenant":{"owner":owner}});
            assert_eq!(put(matching, 1, Some(view)).await.status(), StatusCode::OK);
            assert_eq!(read_json(&file).unwrap()["rev"], 2);
            println!("STUDIO_OWNER_CHECKED");
            return;
        }
        let name = format!("covex-studio-owner-{}", uuid::Uuid::new_v4());
        let dir = env::temp_dir().join(&name);
        fs::create_dir(&dir).unwrap();
        let output = Command::new(env::current_exe().unwrap())
            .args([
                "--exact",
                "studio_ws::tests::workspace_metadata_belongs_to_the_authenticated_owner",
                "--nocapture",
                "--test-threads=1",
            ])
            .env_clear()
            .env(MARKER, name)
            .env("COVEX_PLATFORM_DIR", "./data")
            .current_dir(&dir)
            .output()
            .unwrap();
        fs::remove_dir_all(&dir).unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(String::from_utf8_lossy(&output.stdout).contains("STUDIO_OWNER_CHECKED"));
    }

    #[test]
    fn a_write_requires_the_same_revision_and_workspace_generation() {
        let view = "f8".repeat(16);
        let project = json!({"rev":1,"view":view});
        let creation = Guard {
            expected_rev: Some(0),
            expected_view: None,
        };
        assert!(creation.error(None).is_none());
        assert_eq!(
            creation.error(Some(&project)).unwrap().status(),
            StatusCode::CONFLICT
        );
        let mut guard = Guard {
            expected_rev: Some(1),
            expected_view: Some(view),
        };
        assert!(guard.error(Some(&project)).is_none());
        assert_eq!(guard.error(None).unwrap().status(), StatusCode::CONFLICT);
        guard.expected_view = Some("f9".repeat(16));
        assert_eq!(
            guard.error(Some(&project)).unwrap().status(),
            StatusCode::CONFLICT
        );
        guard.expected_view = None;
        assert_eq!(
            guard.error(Some(&project)).unwrap().status(),
            StatusCode::PRECONDITION_REQUIRED
        );
        assert_eq!(next_revision(&json!({"rev":MAX_SAFE-1})), Some(MAX_SAFE));
        assert_eq!(next_revision(&json!({"rev":MAX_SAFE})), None);
    }

    #[test]
    fn a_snapshot_must_have_a_safe_revision_and_unique_paths() {
        for revision in [Value::Null, json!(0), json!(MAX_SAFE + 1), json!("7")] {
            let mut v = version();
            v["rev"] = revision;
            assert!(!complete_snapshot(&v, 2));
        }
        let mut v = version();
        v["files"]["./app.js"] = v["files"]["app.js"].clone();
        v["data"]["./app.js"] = v["data"]["app.js"].clone();
        assert!(!complete_snapshot(&v, 2));
    }

    #[test]
    fn restoration_requires_exact_bytes_and_the_requested_version() {
        let valid = version();
        assert!(complete_snapshot(&valid, 2));
        assert!(!complete_snapshot(&valid, 3));
        for data in [
            json!({}),
            json!({"app.js":"YWJk"}),
            json!({"app.js":"YWJj","extra.css":""}),
            json!({"app.js":"YWI="}),
            json!({"app.js":null}),
        ] {
            let mut damaged = valid.clone();
            damaged["data"] = data;
            assert!(!complete_snapshot(&damaged, 2));
        }
        let mut damaged = valid;
        damaged["files"]["app.js"]["size"] = json!(2);
        assert!(!complete_snapshot(&damaged, 2));
    }

    #[test]
    fn saved_base64_must_be_readable_as_stored_by_a_browser() {
        let mut v = version();
        v["files"]["app.js"] = json!({"size":1,"sha256":"ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb"});
        v["data"]["app.js"] = json!("YQ==");
        assert!(complete_snapshot(&v, 2));
        for data in ["YQ=!", "YQ=A", "YQ= ", "YQ\n="] {
            v["data"]["app.js"] = json!(data);
            assert!(!complete_snapshot(&v, 2), "{data}");
        }
    }

    #[test]
    fn an_empty_workspace_is_distinct_from_a_missing_manifest() {
        let mut v = version();
        v["files"] = json!({});
        v["data"] = json!({});
        assert!(complete_snapshot(&v, 2));
        v["files"] = Value::Null;
        assert!(!complete_snapshot(&v, 2));
        v["files"] = json!({"app.js":{"size":0}});
        assert!(!valid_manifest(&v["files"]));
    }

    #[test]
    fn b64_roundtrip() {
        for s in [
            &b""[..],
            b"a",
            b"ab",
            b"abc",
            b"abcd",
            &[0u8, 255, 7, 9, 200][..],
        ] {
            assert_eq!(crate::platform::b64_decode(&b64(s)).unwrap(), s.to_vec());
        }
    }
    #[test]
    fn address_rules() {
        assert!(!address_ok("kaspa:"));
        assert!(!address_ok("bitcoin:abc"));
        assert!(address_ok(
            "kaspa:qr0lr4ml9fn3chekrqmjdkergxl93l4wrk3dankcgvjq776s9wn9jkdskewva"
        ));
    }
    #[test]
    fn message_shape() {
        assert!(session_message("kaspa:q", "n").starts_with("Covex Studio\npurpose: workspace\n"));
    }
}
