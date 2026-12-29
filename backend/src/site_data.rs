//! site_data.rs: live data sources for event sites and
//! covers. A creator lists public HTTPS JSON APIs in covex-data.json of the event's site files
//! (name, url, refresh seconds, fields picked by JSON path). The Covex page and the cards read
//! the picked values here, so a site or cover can show a price or any other public figure.
//!
//! Safety: GET only, HTTPS on port 443 only, host names only (no IP literals), every resolved
//! address must be public (no loopback, private, link local, carrier NAT, multicast or reserved
//! ranges) and the connection is pinned to the checked address, redirects are not followed, no
//! cookies, no credentials and no headers from the visitor are sent, answers are capped at
//! 512 KB and 6 seconds, results are cached per URL for the refresh interval and outbound
//! requests are rate limited. Only URLs that a published event declares are fetched for
//! visitors; Studio's test fetch is limited per address. Displayed data is information for
//! visitors only: it never settles a covenant, and Covex decides nothing with it.

use axum::{
    extract::{Path, Query},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use reqwest::Url;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const DATA_FILE: &str = "covex-data.json";
pub const MAX_SOURCES: usize = 16;
pub const MAX_FIELDS: usize = 24;
pub const MIN_EVERY: u64 = 10;
pub const MAX_EVERY: u64 = 86_400;
pub const MAX_URL: usize = 600;
pub const MAX_PATH: usize = 200;
pub const MAX_BODY: usize = 512 * 1024;
pub const MAX_VALUE_BYTES: usize = 4096;
const TIMEOUT: Duration = Duration::from_secs(6);
const CONNECT: Duration = Duration::from_secs(3);
const OUTBOUND_PER_MIN: usize = 240;
const TEST_PER_IP_PER_MIN: usize = 10;
const READ_PER_IP_PER_MIN: usize = 240;
const CACHE_MAX: usize = 4000;
pub const NOTE: &str = "Information for visitors only. It never settles the covenant.";

#[derive(Clone, Debug, PartialEq)]
pub struct Source {
    pub name: String,
    pub url: String,
    pub every: u64,
    pub fields: Vec<(String, String)>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Seg {
    Key(String),
    Index(usize),
}

fn name_ok(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty()
        && b.len() <= 32
        && b[0].is_ascii_alphabetic()
        && b.iter()
            .all(|c| c.is_ascii_alphanumeric() || *c == b'_' || *c == b'-')
}

/// A JSON path: keys split by dots, [n] for list items, an optional leading "$." ("" or "$" is
/// the whole answer). Keys with dots or brackets use ["key"].
pub fn parse_path(p: &str) -> Result<Vec<Seg>, String> {
    if p.len() > MAX_PATH {
        return Err(format!("A field path is at most {MAX_PATH} characters."));
    }
    let mut s = p.trim();
    if let Some(r) = s.strip_prefix('$') {
        s = r;
    }
    let s = s.strip_prefix('.').unwrap_or(s);
    let mut out = Vec::new();
    let c: Vec<char> = s.chars().collect();
    let mut i = 0;
    let bad = || {
        format!("The path {p} is not one Covex can read. Use names split by dots and [0] for list items, for example data.price.usd or items[0].value.")
    };
    while i < c.len() {
        if c[i] == '[' {
            let end = c[i..]
                .iter()
                .position(|x| *x == ']')
                .map(|e| i + e)
                .ok_or_else(bad)?;
            let inner: String = c[i + 1..end].iter().collect();
            let inner = inner.trim();
            if (inner.starts_with('"') && inner.ends_with('"') && inner.len() >= 2)
                || (inner.starts_with('\'') && inner.ends_with('\'') && inner.len() >= 2)
            {
                out.push(Seg::Key(inner[1..inner.len() - 1].to_string()));
            } else {
                out.push(Seg::Index(inner.parse::<usize>().map_err(|_| bad())?));
            }
            i = end + 1;
            if i < c.len() && c[i] == '.' {
                i += 1;
                if i >= c.len() {
                    return Err(bad());
                }
            }
        } else {
            let start = i;
            while i < c.len() && c[i] != '.' && c[i] != '[' {
                i += 1;
            }
            let k: String = c[start..i].iter().collect();
            if k.is_empty() {
                return Err(bad());
            }
            out.push(Seg::Key(k));
            if i < c.len() && c[i] == '.' {
                i += 1;
                if i >= c.len() {
                    return Err(bad());
                }
            }
        }
    }
    if out.len() > 32 {
        return Err(bad());
    }
    Ok(out)
}

/// The value at a path, or None. Big values (over 4 KB as JSON) are left out.
pub fn pick(v: &Value, path: &[Seg]) -> Option<Value> {
    let mut cur = v;
    for s in path {
        cur = match s {
            Seg::Key(k) => cur.get(k.as_str())?,
            Seg::Index(n) => cur.get(*n)?,
        };
    }
    let size = serde_json::to_vec(cur)
        .map(|b| b.len())
        .unwrap_or(usize::MAX);
    (size <= MAX_VALUE_BYTES).then(|| cur.clone())
}

pub fn ip_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(a) => v4_public(a),
        IpAddr::V6(a) => {
            if let Some(m) = a.to_ipv4_mapped() {
                return v4_public(m);
            }
            let s = a.segments();
            if a.is_loopback() || a.is_unspecified() || a.is_multicast() {
                return false;
            }
            if (s[0] & 0xfe00) == 0xfc00 || (s[0] & 0xffc0) == 0xfe80 || (s[0] & 0xffc0) == 0xfec0 {
                return false; // unique local, link local, site local
            }
            if s[0] == 0x2001 && s[1] == 0x0db8 {
                return false; // documentation
            }
            if s[0] == 0x0064 && s[1] == 0xff9b {
                // NAT64: the IPv4 address inside decides
                return v4_public(Ipv4Addr::new(
                    (s[6] >> 8) as u8,
                    s[6] as u8,
                    (s[7] >> 8) as u8,
                    s[7] as u8,
                ));
            }
            if s[0] == 0x2002 {
                return v4_public(Ipv4Addr::new(
                    (s[1] >> 8) as u8,
                    s[1] as u8,
                    (s[2] >> 8) as u8,
                    s[2] as u8,
                ));
            }
            if s[0] == 0x2001 && s[1] == 0 {
                return false; // Teredo
            }
            if s[0..6] == [0, 0, 0, 0, 0, 0] {
                return false; // IPv4 compatible and other reserved forms
            }
            (s[0] & 0xe000) == 0x2000 // global unicast only
        }
    }
}

fn v4_public(a: Ipv4Addr) -> bool {
    let o = a.octets();
    !(a.is_private()
        || a.is_loopback()
        || a.is_link_local()
        || a.is_broadcast()
        || a.is_documentation()
        || a.is_unspecified()
        || a.is_multicast()
        || o[0] == 0
        || (o[0] == 100 && (o[1] & 0xc0) == 64) // carrier NAT 100.64/10
        || (o[0] == 192 && o[1] == 0 && o[2] == 0) // 192.0.0/24
        || (o[0] == 198 && (o[1] & 0xfe) == 18) // benchmarking 198.18/15
        || o[0] >= 240)
}

/// The written rules for an API address, before any lookup.
pub fn check_url(raw: &str) -> Result<Url, String> {
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > MAX_URL {
        return Err(format!("An API address is 1 to {MAX_URL} characters."));
    }
    let mut u = Url::parse(raw).map_err(|_| "That is not a web address.".to_string())?;
    if u.scheme() != "https" {
        return Err("An API address starts with https://.".into());
    }
    if !u.username().is_empty() || u.password().is_some() {
        return Err(
            "Remove the user name and password from the API address before continuing.".into(),
        );
    }
    if u.port().map(|p| p != 443).unwrap_or(false) {
        return Err("An API address uses the normal HTTPS port.".into());
    }
    let host = u
        .host_str()
        .ok_or_else(|| "An API address needs a host name.".to_string())?
        .to_ascii_lowercase();
    let unbracketed = host.trim_start_matches('[').trim_end_matches(']');
    if host.starts_with('[')
        || unbracketed.parse::<IpAddr>().is_ok()
        || host
            .split('.')
            .all(|p| !p.is_empty() && p.bytes().all(|c| c.is_ascii_digit()))
    {
        return Err("Use the API's host name, not an IP address.".into());
    }
    let bare = host.trim_end_matches('.');
    if !bare.contains('.')
        || bare == "localhost"
        || [
            ".localhost",
            ".local",
            ".internal",
            ".lan",
            ".home",
            ".corp",
            ".intranet",
            ".arpa",
        ]
        .iter()
        .any(|t| bare.ends_with(t))
        || bare == "covex.studio"
        || bare.ends_with(".covex.studio")
    {
        return Err("That host is not a public API Covex can read.".into());
    }
    u.set_fragment(None);
    Ok(u)
}

/// covex-data.json of a site: { "sources": [ { "name", "url", "every", "fields": { name: path } } ] }.
pub fn parse_config(b: &[u8]) -> Result<Vec<Source>, String> {
    let v: Value =
        serde_json::from_slice(b).map_err(|_| format!("{DATA_FILE} is not valid JSON."))?;
    let list = v
        .get("sources")
        .and_then(|x| x.as_array())
        .ok_or_else(|| format!("{DATA_FILE} needs a \"sources\" list."))?;
    if list.len() > MAX_SOURCES {
        return Err(format!("A site has at most {MAX_SOURCES} data sources."));
    }
    let mut out: Vec<Source> = Vec::new();
    for s in list {
        let name = s
            .get("name")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if !name_ok(&name) || name.to_ascii_lowercase().starts_with("chain") {
            return Err(format!("A data source name is 1 to 32 letters, digits, dashes or underscores, starting with a letter, and not starting with chain (Covex's own feeds): {name}"));
        }
        if out.iter().any(|o| o.name == name) {
            return Err(format!("Two data sources are named {name}."));
        }
        let url = check_url(s.get("url").and_then(|x| x.as_str()).unwrap_or(""))?.to_string();
        let every = s.get("every").and_then(|x| x.as_u64()).unwrap_or(60);
        if !(MIN_EVERY..=MAX_EVERY).contains(&every) {
            return Err(format!(
                "{name}: refresh every {MIN_EVERY} to {MAX_EVERY} seconds."
            ));
        }
        let mut fields = Vec::new();
        match s.get("fields") {
            None => fields.push(("value".to_string(), String::new())),
            Some(Value::Object(m)) => {
                if m.is_empty() || m.len() > MAX_FIELDS {
                    return Err(format!("{name}: 1 to {MAX_FIELDS} fields."));
                }
                for (k, p) in m {
                    if !name_ok(k) {
                        return Err(format!("{name}: a field name is 1 to 32 letters, digits, dashes or underscores: {k}"));
                    }
                    let p = p
                        .as_str()
                        .ok_or_else(|| format!("{name}.{k}: the path is text."))?;
                    parse_path(p)?;
                    fields.push((k.clone(), p.to_string()));
                }
            }
            _ => return Err(format!("{name}: fields is an object of name to JSON path.")),
        }
        out.push(Source {
            name,
            url,
            every,
            fields,
        });
    }
    Ok(out)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// A sliding one minute window per key.
fn allow(map: &Mutex<HashMap<String, VecDeque<Instant>>>, key: &str, per_min: usize) -> bool {
    let mut m = map.lock().unwrap();
    if m.len() > 20_000 {
        m.clear();
    }
    let q = m.entry(key.to_string()).or_default();
    let now = Instant::now();
    while q
        .front()
        .map(|t| now.duration_since(*t) > Duration::from_secs(60))
        .unwrap_or(false)
    {
        q.pop_front();
    }
    if q.len() >= per_min {
        return false;
    }
    q.push_back(now);
    true
}

fn windows() -> &'static Mutex<HashMap<String, VecDeque<Instant>>> {
    static W: OnceLock<Mutex<HashMap<String, VecDeque<Instant>>>> = OnceLock::new();
    W.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Clone)]
struct Entry {
    at: Instant,
    at_ms: u64,
    body: Result<Arc<Value>, String>,
    last_good: Option<(u64, Arc<Value>)>,
}

fn cache() -> &'static Mutex<HashMap<String, Entry>> {
    static C: OnceLock<Mutex<HashMap<String, Entry>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(HashMap::new()))
}

fn url_locks() -> &'static Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>> {
    static L: OnceLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> = OnceLock::new();
    L.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Looks the host up and returns one address, only when every address is public.
async fn public_addr(u: &Url) -> Result<SocketAddr, String> {
    let host = u
        .host_str()
        .ok_or("An API address needs a host name.")?
        .to_string();
    let addrs: Vec<SocketAddr> =
        tokio::time::timeout(CONNECT, tokio::net::lookup_host((host.as_str(), 443)))
            .await
            .map_err(|_| "The API host did not resolve in time.".to_string())?
            .map_err(|_| "The API host does not resolve.".to_string())?
            .collect();
    if addrs.is_empty() {
        return Err("The API host does not resolve.".into());
    }
    if addrs.iter().any(|a| !ip_public(a.ip())) {
        return Err(
            "That host points at a private or reserved address. Covex reads public APIs only."
                .into(),
        );
    }
    Ok(addrs[0])
}

async fn fetch_now(u: &Url) -> Result<Value, String> {
    if !allow(windows(), "outbound", OUTBOUND_PER_MIN) {
        return Err("Covex is reading many APIs right now. It tries again soon.".into());
    }
    let addr = public_addr(u).await?;
    let host = u.host_str().unwrap_or("").to_string();
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(TIMEOUT)
        .connect_timeout(CONNECT)
        .https_only(true)
        .resolve(&host, addr)
        .user_agent("Covex-data/1 (+https://covex.studio)")
        .build()
        .map_err(|_| "Covex could not start the request.".to_string())?;
    let mut resp = client
        .get(u.clone())
        .header(header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "The API did not answer within 6 seconds.".to_string()
            } else {
                "The API could not be reached.".to_string()
            }
        })?;
    let st = resp.status();
    if st.is_redirection() {
        return Err("The API answered with a redirect. Use the final address.".into());
    }
    if !st.is_success() {
        return Err(format!("The API answered {}.", st.as_u16()));
    }
    if resp
        .content_length()
        .map(|n| n as usize > MAX_BODY)
        .unwrap_or(false)
    {
        return Err("The API answer is larger than 512 KB.".into());
    }
    let mut body: Vec<u8> = Vec::new();
    loop {
        match tokio::time::timeout(TIMEOUT, resp.chunk()).await {
            Err(_) => return Err("The API did not answer within 6 seconds.".into()),
            Ok(Err(_)) => return Err("The API answer broke off.".into()),
            Ok(Ok(None)) => break,
            Ok(Ok(Some(c))) => {
                if body.len() + c.len() > MAX_BODY {
                    return Err("The API answer is larger than 512 KB.".into());
                }
                body.extend_from_slice(&c);
            }
        }
    }
    serde_json::from_slice(&body).map_err(|_| "The API answer is not JSON.".to_string())
}

/// The cached answer of a URL, fetched again when older than `every` seconds. One fetch per URL
/// runs at a time; everyone else waits for it.
async fn fetch_cached(
    url: &str,
    every: u64,
) -> (u64, Result<Arc<Value>, String>, Option<(u64, Arc<Value>)>) {
    let ttl = Duration::from_secs(every.max(MIN_EVERY));
    let fresh = |e: &Entry| {
        e.at.elapsed() < ttl || (e.body.is_err() && e.at.elapsed() < Duration::from_secs(MIN_EVERY))
    };
    if let Some(e) = cache().lock().unwrap().get(url).cloned() {
        if fresh(&e) {
            return (e.at_ms, e.body, e.last_good);
        }
    }
    let lock = {
        let mut l = url_locks().lock().unwrap();
        if l.len() > CACHE_MAX {
            l.retain(|_, v| Arc::strong_count(v) > 1);
        }
        l.entry(url.to_string())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    };
    let _g = lock.lock().await;
    if let Some(e) = cache().lock().unwrap().get(url).cloned() {
        if fresh(&e) {
            return (e.at_ms, e.body, e.last_good);
        }
    }
    let prev = cache()
        .lock()
        .unwrap()
        .get(url)
        .and_then(|e| e.last_good.clone());
    let got = match check_url(url) {
        Ok(u) => fetch_now(&u).await.map(Arc::new),
        Err(e) => Err(e),
    };
    let at_ms = now_ms();
    let last_good = match &got {
        Ok(v) => Some((at_ms, v.clone())),
        Err(_) => prev,
    };
    let mut c = cache().lock().unwrap();
    if c.len() >= CACHE_MAX {
        let old: Vec<String> = c
            .iter()
            .filter(|(_, e)| e.at.elapsed() > Duration::from_secs(600))
            .map(|(k, _)| k.clone())
            .collect();
        for k in old {
            c.remove(&k);
        }
        if c.len() >= CACHE_MAX {
            c.clear();
        }
    }
    c.insert(
        url.to_string(),
        Entry {
            at: Instant::now(),
            at_ms,
            body: got.clone(),
            last_good: last_good.clone(),
        },
    );
    (at_ms, got, last_good)
}

/// The values of one source: { name, ok, fields, at, stale, error? }.
pub fn source_result(
    s: &Source,
    at_ms: u64,
    body: &Result<Arc<Value>, String>,
    last_good: &Option<(u64, Arc<Value>)>,
    now: u64,
) -> Value {
    let (doc, at, err) = match body {
        Ok(v) => (Some(v.clone()), at_ms, None),
        Err(e) => (
            last_good.as_ref().map(|(_, v)| v.clone()),
            last_good.as_ref().map(|(t, _)| *t).unwrap_or(0),
            Some(e.clone()),
        ),
    };
    let mut fields = Map::new();
    for (k, p) in &s.fields {
        let v = doc
            .as_ref()
            .and_then(|d| parse_path(p).ok().and_then(|segs| pick(d, &segs)));
        fields.insert(k.clone(), v.unwrap_or(Value::Null));
    }
    let age_s = if at > 0 {
        now.saturating_sub(at) / 1000
    } else {
        0
    };
    let stale = doc.is_none() || err.is_some() || age_s > s.every.saturating_mul(3).max(30);
    let mut out = json!({ "name": s.name, "ok": err.is_none(), "fields": fields, "at": at, "age_s": age_s, "every": s.every, "stale": stale });
    if let Some(e) = err {
        out["error"] = json!(e);
    }
    out
}

/// Parse only bytes verified against the current signed publication. Remote
/// response caching is separate and still uses each source's refresh period.
pub async fn event_sources(id: &str) -> Option<Result<Vec<Source>, String>> {
    let result = crate::platform::live_site_data(&id.to_ascii_lowercase()).await?;
    Some(match result {
        Ok(None) => Ok(Vec::new()),
        Ok(Some(bytes)) => parse_config(&bytes),
        Err(error) => Err(error),
    })
}

fn client_ip(h: &HeaderMap) -> String {
    h.get("x-real-ip")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("local")
        .to_string()
}

fn reply(status: StatusCode, v: Value, max_age: u64) -> Response {
    let mut r = (status, Json(v)).into_response();
    if let Ok(h) = HeaderValue::from_str(&format!("private, max-age={max_age}")) {
        r.headers_mut().insert(header::CACHE_CONTROL, h);
    }
    r
}

fn err(status: StatusCode, msg: &str) -> Response {
    reply(status, json!({ "error": msg }), 0)
}

async fn all_handler(Path(id): Path<String>, headers: HeaderMap) -> Response {
    if !allow(
        windows(),
        &format!("read:{}", client_ip(&headers)),
        READ_PER_IP_PER_MIN,
    ) {
        return err(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many data reads. Try again in a minute.",
        );
    }
    let id = id.to_ascii_lowercase();
    let Some(cfg) = event_sources(&id).await else {
        return err(StatusCode::NOT_FOUND, "No such event with a live site.");
    };
    let list = match cfg {
        Ok(l) => l,
        Err(e) => {
            return reply(
                StatusCode::OK,
                json!({ "event": id, "note": NOTE, "sources": {}, "problem": e }),
                10,
            )
        }
    };
    let mut set = tokio::task::JoinSet::new();
    for s in list.clone() {
        set.spawn(async move {
            let (at, body, last) = fetch_cached(&s.url, s.every).await;
            (
                s.name.clone(),
                source_result(&s, at, &body, &last, now_ms()),
            )
        });
    }
    let mut out = Map::new();
    while let Some(r) = set.join_next().await {
        if let Ok((k, v)) = r {
            out.insert(k, v);
        }
    }
    let min_every = list.iter().map(|s| s.every).min().unwrap_or(60);
    reply(
        StatusCode::OK,
        json!({ "event": id, "note": NOTE, "sources": out }),
        min_every.min(30),
    )
}

async fn one_handler(Path((id, name)): Path<(String, String)>, headers: HeaderMap) -> Response {
    if !allow(
        windows(),
        &format!("read:{}", client_ip(&headers)),
        READ_PER_IP_PER_MIN,
    ) {
        return err(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many data reads. Try again in a minute.",
        );
    }
    let id = id.to_ascii_lowercase();
    let Some(cfg) = event_sources(&id).await else {
        return err(StatusCode::NOT_FOUND, "No such event with a live site.");
    };
    let list = match cfg {
        Ok(l) => l,
        Err(e) => return err(StatusCode::UNPROCESSABLE_ENTITY, &e),
    };
    let Some(s) = list.into_iter().find(|s| s.name == name) else {
        return err(
            StatusCode::NOT_FOUND,
            "This event has no data source by that name.",
        );
    };
    let (at, body, last) = fetch_cached(&s.url, s.every).await;
    let mut v = source_result(&s, at, &body, &last, now_ms());
    v["note"] = json!(NOTE);
    reply(StatusCode::OK, v, s.every.min(30))
}

/// Studio's test fetch: the answer (cut to 16 KB) and the picked fields, before publishing.
async fn test_handler(Query(q): Query<HashMap<String, String>>, headers: HeaderMap) -> Response {
    if !allow(
        windows(),
        &format!("test:{}", client_ip(&headers)),
        TEST_PER_IP_PER_MIN,
    ) {
        return err(
            StatusCode::TOO_MANY_REQUESTS,
            "Ten test fetches a minute. Try again shortly.",
        );
    }
    let raw = q.get("url").cloned().unwrap_or_default();
    let u = match check_url(&raw) {
        Ok(u) => u,
        Err(e) => return err(StatusCode::BAD_REQUEST, &e),
    };
    let mut fields = Vec::new();
    for part in q
        .get("fields")
        .map(|s| s.as_str())
        .unwrap_or("")
        .split(',')
        .filter(|x| !x.trim().is_empty())
        .take(MAX_FIELDS)
    {
        let (k, p) = part.split_once('=').unwrap_or(("value", part));
        if !name_ok(k.trim()) {
            return err(
                StatusCode::BAD_REQUEST,
                &format!("A field name is 1 to 32 letters, digits, dashes or underscores: {k}"),
            );
        }
        if let Err(e) = parse_path(p) {
            return err(StatusCode::BAD_REQUEST, &e);
        }
        fields.push((k.trim().to_string(), p.trim().to_string()));
    }
    if fields.is_empty() {
        fields.push(("value".into(), String::new()));
    }
    let s = Source {
        name: "test".into(),
        url: u.to_string(),
        every: MIN_EVERY,
        fields,
    };
    let started = Instant::now();
    let (at, body, last) = fetch_cached(&s.url, MIN_EVERY).await;
    let mut v = source_result(&s, at, &body, &last, now_ms());
    if let Ok(doc) = &body {
        let text = serde_json::to_string_pretty(doc.as_ref()).unwrap_or_default();
        let cut: String = text.chars().take(16 * 1024).collect();
        v["preview"] = json!(cut);
        v["preview_cut"] = json!(text.chars().count() > 16 * 1024);
    }
    v["took_ms"] = json!(started.elapsed().as_millis() as u64);
    v["note"] = json!(NOTE);
    reply(StatusCode::OK, v, 0)
}

pub fn routes() -> Router {
    Router::new()
        .route("/site-data-test", get(test_handler))
        .route("/site-data/:id", get(all_handler))
        .route("/site-data/:id/:name", get(one_handler))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_read_keys_items_and_quoted_keys() {
        let v = json!({ "data": { "price": { "usd": 0.12 }, "items": [ { "v": 1 }, { "v": 2 } ], "a.b": 5 } });
        assert_eq!(
            pick(&v, &parse_path("data.price.usd").unwrap()),
            Some(json!(0.12))
        );
        assert_eq!(
            pick(&v, &parse_path("$.data.items[1].v").unwrap()),
            Some(json!(2))
        );
        assert_eq!(
            pick(&v, &parse_path("data[\"a.b\"]").unwrap()),
            Some(json!(5))
        );
        assert_eq!(pick(&v, &parse_path("").unwrap()), Some(v.clone()));
        assert_eq!(pick(&v, &parse_path("data.none").unwrap()), None);
        for bad in ["data..x", "data.", "a[x]", "a[1", &"a.".repeat(150)] {
            assert!(parse_path(bad).is_err(), "{bad}");
        }
        let big = json!({ "x": "y".repeat(5000) });
        assert_eq!(pick(&big, &parse_path("x").unwrap()), None);
    }

    #[test]
    fn only_public_https_hosts() {
        assert!(check_url("https://api.example.org/v1/price?x=1#f").is_ok());
        for bad in [
            "http://api.example.org/",
            "https://user:pw@api.example.org/",
            "https://api.example.org:8443/",
            "https://127.0.0.1/",
            "https://[::1]/",
            "https://10.0.0.1/",
            "https://localhost/",
            "https://router.local/",
            "https://x.internal/",
            "https://covex.studio/api/health",
            "https://api.covex.studio/x",
            "ftp://x.org/",
            "file:///etc/passwd",
            "https://nodots/",
            "javascript:alert(1)",
        ] {
            assert!(check_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn private_and_reserved_addresses_are_refused() {
        for ip in [
            "127.0.0.1",
            "10.1.2.3",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "0.0.0.0",
            "224.0.0.1",
            "255.255.255.255",
            "198.18.0.1",
            "240.0.0.1",
            "192.0.0.8",
        ] {
            assert!(!ip_public(ip.parse().unwrap()), "{ip}");
        }
        for ip in [
            "::1",
            "::",
            "fc00::1",
            "fd12::1",
            "fe80::1",
            "ff02::1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.1",
            "64:ff9b::a00:1",
            "2002:a00:1::",
            "2001:db8::1",
            "2001:0:1::1",
            "::127.0.0.1",
        ] {
            assert!(!ip_public(ip.parse().unwrap()), "{ip}");
        }
        for ip in [
            "1.1.1.1",
            "104.16.0.1",
            "2606:4700::1111",
            "::ffff:1.1.1.1",
            "64:ff9b::101:101",
        ] {
            assert!(ip_public(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn config_rules() {
        let ok = br#"{"sources":[{"name":"kas","url":"https://api.example.org/p","every":30,"fields":{"usd":"data.usd","change":"data.c[0]"}},{"name":"weather","url":"https://w.example.org/now"}]}"#;
        let l = parse_config(ok).unwrap();
        assert_eq!(l.len(), 2);
        assert_eq!(l[0].fields.len(), 2);
        assert_eq!(l[1].every, 60);
        assert_eq!(l[1].fields, vec![("value".to_string(), String::new())]);
        for bad in [
            &br#"{"sources":[{"name":"chain","url":"https://a.example.org/"}]}"#[..],
            br#"{"sources":[{"name":"a","url":"http://a.example.org/"}]}"#,
            br#"{"sources":[{"name":"a","url":"https://a.example.org/","every":2}]}"#,
            br#"{"sources":[{"name":"a","url":"https://a.example.org/"},{"name":"a","url":"https://b.example.org/"}]}"#,
            br#"{"sources":[{"name":"a","url":"https://a.example.org/","fields":{"x":"a..b"}}]}"#,
            br#"{"sources":[{"name":"1a","url":"https://a.example.org/"}]}"#,
            br#"not json"#,
        ] {
            assert!(parse_config(bad).is_err(), "{}", String::from_utf8_lossy(bad));
        }
    }

    #[test]
    fn results_say_when_they_are_stale() {
        let s = Source {
            name: "p".into(),
            url: "https://a.example.org/".into(),
            every: 10,
            fields: vec![("usd".into(), "usd".into())],
        };
        let good = Ok(Arc::new(json!({ "usd": 0.1 })));
        let r = source_result(&s, 1_000_000, &good, &None, 1_005_000);
        assert_eq!(r["fields"]["usd"], json!(0.1));
        assert_eq!(r["stale"], json!(false));
        let failed: Result<Arc<Value>, String> = Err("The API answered 500.".into());
        let r = source_result(
            &s,
            2_000_000,
            &failed,
            &Some((1_000_000, Arc::new(json!({ "usd": 0.1 })))),
            2_000_000,
        );
        assert_eq!(r["fields"]["usd"], json!(0.1));
        assert_eq!(r["stale"], json!(true));
        assert_eq!(r["ok"], json!(false));
        let r = source_result(&s, 0, &failed, &None, 5);
        assert_eq!(r["fields"]["usd"], Value::Null);
    }

    #[test]
    fn rate_windows_stop_at_the_limit() {
        let m = Mutex::new(HashMap::new());
        for _ in 0..5 {
            assert!(allow(&m, "k", 5));
        }
        assert!(!allow(&m, "k", 5));
        assert!(allow(&m, "other", 5));
    }

    #[tokio::test]
    #[ignore] // network: cargo test -- --ignored site_data
    async fn live_fetch_reads_public_apis_and_refuses_names_that_point_inside() {
        let u = check_url("https://api.kaspa.org/info/price").unwrap();
        let v = fetch_now(&u).await.expect("public api");
        assert!(v.is_object());
        for host in [
            "https://localtest.me/",
            "https://127.0.0.1.nip.io/",
            "https://10.0.0.1.nip.io/",
        ] {
            let u = check_url(host).unwrap();
            let e = fetch_now(&u).await.unwrap_err();
            assert!(
                e.contains("private") || e.contains("resolve"),
                "{host}: {e}"
            );
        }
        let u =
            check_url("https://httpbin.org/redirect-to?url=https%3A%2F%2Fexample.org%2F").unwrap();
        let e = fetch_now(&u).await.unwrap_err();
        assert!(
            e.contains("redirect") || e.contains("answered") || e.contains("reached"),
            "{e}"
        );
    }
}
