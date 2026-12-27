//! studio_ws.rs: Studio workspaces kept on the server per wallet.
//!
//! A creator signs one message in Covex Wallet to open a Studio session. The session token is
//! kept by the browser and only its sha256 is stored here. Each workspace is the creator's own
//! site files and editor state for one covenant. Nothing here signs, holds a key or moves a coin.
//! Draft sites are served only as frame loads, with the same sandboxing policy as published sites.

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
fn read_json(path: &str) -> Option<Value> {
    std::fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
}
fn write_json(path: &str, v: &Value) -> Result<(), String> {
    if let Some(p) = std::path::Path::new(path).parent() {
        std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
    }
    let tmp = format!("{path}.tmp-{}", random_hex(4));
    std::fs::write(&tmp, serde_json::to_vec(v).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}
fn write_bytes(path: &str, b: &[u8]) -> Result<(), String> {
    if let Some(p) = std::path::Path::new(path).parent() {
        std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
    }
    let tmp = format!("{path}.tmp-{}", random_hex(4));
    std::fs::write(&tmp, b).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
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
    let mut out = vec![];
    if let Ok(rd) = std::fs::read_dir(owner_dir(&address)) {
        for e in rd.flatten() {
            if let Some(p) = read_json(&format!("{}/project.json", e.path().display())) {
                out.push(summary(&p));
            }
        }
    }
    out.sort_by(|a, b| b["updated"].as_i64().cmp(&a["updated"].as_i64()));
    Json(json!({ "ok": true, "projects": out })).into_response()
}

fn file_map(dir: &str, files: &Value) -> serde_json::Map<String, Value> {
    let mut m = serde_json::Map::new();
    if let Some(o) = files.as_object() {
        for p in o.keys() {
            if let Ok(b) = std::fs::read(format!("{dir}/files/{p}")) {
                m.insert(p.clone(), Value::String(b64(&b)));
            }
        }
    }
    m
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
    let d = project_dir(&address, &cid);
    let Some(mut p) = read_json(&format!("{d}/project.json")) else {
        return bad(
            StatusCode::NOT_FOUND,
            "none",
            "No workspace for this covenant yet.",
        );
    };
    if q.files == Some(1) {
        let m = file_map(&d, &p["files"]);
        p["data"] = Value::Object(m);
    }
    Json(json!({ "ok": true, "project": p })).into_response()
}

#[derive(Deserialize)]
struct MetaBody {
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
    let _g = lock().lock().await;
    let d = project_dir(&address, &cid);
    let path = format!("{d}/project.json");
    let mut p = match read_json(&path) {
        Some(p) => p,
        None => {
            let n = std::fs::read_dir(owner_dir(&address))
                .map(|r| r.count())
                .unwrap_or(0);
            if n >= MAX_PROJECTS {
                return bad(
                    StatusCode::CONFLICT,
                    "too_many",
                    "A wallet keeps up to 200 workspaces.",
                );
            }
            json!({ "cid": cid, "owner": address, "created": now(), "rev": 0, "view": random_hex(16), "files": {}, "meta": {} })
        }
    };
    p["meta"] = b.meta;
    p["updated"] = json!(now());
    p["rev"] = json!(p["rev"].as_u64().unwrap_or(0) + 1);
    if let Err(e) = write_json(&path, &p) {
        return bad(StatusCode::INTERNAL_SERVER_ERROR, "store", e);
    }
    Json(json!({ "ok": true, "project": summary(&p), "view": p["view"] })).into_response()
}

async fn delete_project(Path(cid): Path<String>, headers: HeaderMap) -> Response {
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
    let _g = lock().lock().await;
    let d = project_dir(&address, &cid);
    let trash = format!(
        "{}/trash/{}-{cid}-{}",
        base_dir(),
        &crate::platform::sha256_hex(address.as_bytes())[..12],
        now()
    );
    let _ = std::fs::create_dir_all(format!("{}/trash", base_dir()));
    match std::fs::rename(&d, &trash) {
        Ok(_) => Json(json!({ "ok": true })).into_response(),
        Err(_) => bad(
            StatusCode::NOT_FOUND,
            "none",
            "No workspace for this covenant.",
        ),
    }
}

#[derive(Deserialize)]
struct FileBody {
    data: Option<String>,
    delete: Option<bool>,
    /// A large file comes in pieces: the byte this piece starts at, and the size of the whole file.
    offset: Option<usize>,
    total: Option<usize>,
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
    if !crate::platform::path_ok(&fpath) || crate::platform::content_type(&fpath).is_none() {
        return bad(StatusCode::BAD_REQUEST, "bad_path", "File names use letters, digits, dot, dash, underscore and folders, with a site file type.");
    }
    let _g = lock().lock().await;
    let d = project_dir(&address, &cid);
    let path = format!("{d}/project.json");
    let Some(mut p) = read_json(&path) else {
        return bad(StatusCode::NOT_FOUND, "none", "Create the workspace first.");
    };
    let mut files = p["files"].as_object().cloned().unwrap_or_default();
    if b.delete == Some(true) {
        files.remove(&fpath);
        let _ = std::fs::remove_file(format!("{d}/files/{fpath}"));
    } else {
        let Some(mut bytes) = b.data.as_deref().and_then(crate::platform::b64_decode) else {
            return bad(StatusCode::BAD_REQUEST, "bad_data", "File data is base64.");
        };
        let limit = crate::platform::file_limit(&fpath);
        if bytes.len() > limit || b.total.map(|t| t > limit).unwrap_or(false) {
            return bad(
                StatusCode::BAD_REQUEST,
                "too_big",
                format!(
                    "A file is at most {}.",
                    crate::platform::file_limit_text(&fpath)
                ),
            );
        }
        if let Some(total) = b.total {
            // One piece of a large file: pieces are kept in a .part file until the last one arrives.
            let off = b.offset.unwrap_or(0);
            let part = format!("{d}/files/{fpath}.part");
            let have = std::fs::metadata(&part)
                .map(|m| m.len() as usize)
                .unwrap_or(0);
            if off == 0 {
                let _ = std::fs::remove_file(&part);
            } else if have != off {
                return bad(
                    StatusCode::CONFLICT,
                    "bad_offset",
                    format!("Send the piece at byte {have} next."),
                );
            }
            if off + bytes.len() > total {
                return bad(
                    StatusCode::BAD_REQUEST,
                    "bad_data",
                    "The pieces are longer than the file.",
                );
            }
            if let Some(pp) = std::path::Path::new(&part).parent() {
                let _ = std::fs::create_dir_all(pp);
            }
            {
                use std::io::Write;
                let mut f = match std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&part)
                {
                    Ok(f) => f,
                    Err(e) => {
                        return bad(StatusCode::INTERNAL_SERVER_ERROR, "store", e.to_string())
                    }
                };
                if let Err(e) = f.write_all(&bytes) {
                    return bad(StatusCode::INTERNAL_SERVER_ERROR, "store", e.to_string());
                }
            }
            if off + bytes.len() < total {
                return Json(json!({ "ok": true, "next": off + bytes.len() })).into_response();
            }
            bytes = match std::fs::read(&part) {
                Ok(v) => v,
                Err(e) => return bad(StatusCode::INTERNAL_SERVER_ERROR, "store", e.to_string()),
            };
            let _ = std::fs::remove_file(&part);
        }
        let others: usize = files
            .iter()
            .filter(|(k, _)| *k != &fpath)
            .map(|(_, v)| v["size"].as_u64().unwrap_or(0) as usize)
            .sum();
        if others + bytes.len() > MAX_TOTAL {
            return bad(
                StatusCode::BAD_REQUEST,
                "too_big",
                format!("A site is at most {} MB.", MAX_TOTAL / (1024 * 1024)),
            );
        }
        if !files.contains_key(&fpath) && files.len() >= MAX_FILES {
            return bad(
                StatusCode::BAD_REQUEST,
                "too_many",
                format!("A site has up to {MAX_FILES} files."),
            );
        }
        if let Err(e) = write_bytes(&format!("{d}/files/{fpath}"), &bytes) {
            return bad(StatusCode::INTERNAL_SERVER_ERROR, "store", e);
        }
        files.insert(
            fpath.clone(),
            json!({ "size": bytes.len(), "sha256": crate::platform::sha256_hex(&bytes) }),
        );
    }
    p["files"] = Value::Object(files);
    p["updated"] = json!(now());
    p["rev"] = json!(p["rev"].as_u64().unwrap_or(0) + 1);
    if let Err(e) = write_json(&path, &p) {
        return bad(StatusCode::INTERNAL_SERVER_ERROR, "store", e);
    }
    Json(json!({ "ok": true, "rev": p["rev"], "view": p["view"] })).into_response()
}

#[derive(Deserialize)]
struct SnapBody {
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
    let _g = lock().lock().await;
    let d = project_dir(&address, &cid);
    let Some(p) = read_json(&format!("{d}/project.json")) else {
        return bad(
            StatusCode::NOT_FOUND,
            "none",
            "No workspace for this covenant.",
        );
    };
    let label: String = b
        .label
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect();
    let data = file_map(&d, &p["files"]);
    let vdir = format!("{d}/versions");
    let mut ids: Vec<u64> = std::fs::read_dir(&vdir)
        .map(|r| {
            r.flatten()
                .filter_map(|e| {
                    e.file_name()
                        .to_str()
                        .and_then(|s| s.trim_end_matches(".json").parse().ok())
                })
                .collect()
        })
        .unwrap_or_default();
    ids.sort();
    let n = ids.last().copied().unwrap_or(0) + 1;
    let v = json!({ "n": n, "at": now(), "label": label, "rev": p["rev"], "meta": p["meta"], "files": p["files"], "data": data });
    if let Err(e) = write_json(&format!("{vdir}/{n}.json"), &v) {
        return bad(StatusCode::INTERNAL_SERVER_ERROR, "store", e);
    }
    while ids.len() + 1 > MAX_VERSIONS {
        let old = ids.remove(0);
        let _ = std::fs::remove_file(format!("{vdir}/{old}.json"));
    }
    Json(json!({ "ok": true, "n": n })).into_response()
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
    let vdir = format!("{}/versions", project_dir(&address, &cid));
    let mut out = vec![];
    if let Ok(rd) = std::fs::read_dir(&vdir) {
        for e in rd.flatten() {
            if let Some(v) = read_json(&e.path().display().to_string()) {
                out.push(json!({ "n": v["n"], "at": v["at"], "label": v["label"], "rev": v["rev"], "files": v["files"] }));
            }
        }
    }
    out.sort_by(|a, b| b["n"].as_u64().cmp(&a["n"].as_u64()));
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
    match read_json(&format!(
        "{}/versions/{n}.json",
        project_dir(&address, &cid)
    )) {
        Some(v) => Json(json!({ "ok": true, "version": v })).into_response(),
        None => bad(StatusCode::NOT_FOUND, "none", "No such version."),
    }
}

fn find_view(view: &str) -> Option<String> {
    let w = format!("{}/w", base_dir());
    for o in std::fs::read_dir(&w).ok()?.flatten() {
        for p in std::fs::read_dir(o.path()).ok()?.flatten() {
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

async fn view_file(
    Path((view, _rev, fpath)): Path<(String, String, String)>,
    headers: HeaderMap,
) -> Response {
    let view = hex_clean(&view);
    if !is_hex32(&view) || !crate::platform::path_ok(&fpath) {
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
    match tokio::fs::read(format!("{dir}/files/{fpath}")).await {
        Ok(b) => {
            let mut r = crate::platform::serve_bytes(&headers, b, ct);
            r.headers_mut().insert(
                axum::http::header::CACHE_CONTROL,
                axum::http::HeaderValue::from_static("no-store"),
            );
            // The draft's own files only, exactly as a published site gets its own version folder.
            if let Ok(v) = axum::http::HeaderValue::from_str(&crate::platform::site_csp_for(
                &view_bases(&view),
            )) {
                r.headers_mut()
                    .insert(axum::http::header::CONTENT_SECURITY_POLICY, v);
            }
            r
        }
        Err(_) => (StatusCode::NOT_FOUND, "not found").into_response(),
    }
}

/// The public folders of one draft view (any revision), for its fetch policy.
pub fn view_bases(view: &str) -> Vec<String> {
    vec![
        format!("https://covex.studio/api/platform/studio/view/{view}/"),
        format!("https://www.covex.studio/api/platform/studio/view/{view}/"),
        format!("https://api.covex.studio/platform/studio/view/{view}/"),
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
