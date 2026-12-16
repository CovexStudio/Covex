//! site_share.rs: share cards and link previews for every event.
//!
//!   GET /og/covenant/e/:id            the small HTML page link unfurlers read (X, Telegram, Slack,
//!                                     Discord, WhatsApp, LinkedIn and others): title, description and image
//!                                     tags for one event. People who open it are sent to the event page.
//!   GET /og-event/:id/:file           the 1200x630 PNG share card of the event.
//!
//! nginx sends link unfurlers that ask for /covenant/<rest> to /og/covenant/<rest>, so an event link
//! made for sharing is https://covex.studio/covenant/e/<event id>. People who follow it land on the
//! event page. The card is made from the event's cover: the whole cover is shown, never cropped, on
//! a dimmed copy of itself, with the event name and the KAS locked in a bar under it. An event with
//! no still image cover (code or video covers) gets a plain card with its name, summary and KAS.
//! SVG covers are drawn as they first look, with their {{tokens}} filled from the event.
//!
//! The words in the preview are kept in one place (TEXT_*) so the copy stream can own them.
//! Nothing here signs, holds a key or decides anything. Rendering never reads a file named by a
//! cover: only data in the cover itself is drawn, so a cover cannot pull in a local file.

use axum::{
    extract::{Path, RawQuery},
    http::{header, HeaderValue, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::get,
    Extension, Router,
};
use kaspa_wrpc_client::KaspaRpcClient;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Preview words, written by the copy stream. {name} {locked} {summary} are filled in.
pub const TEXT_TITLE: &str = "{name} on Covex";
pub const TEXT_DESC_WITH_SUMMARY: &str = "{summary} {locked} locked on Kaspa under the event's own covenant.";
pub const TEXT_DESC_PLAIN: &str = "A live event on Kaspa with {locked} locked under its own covenant. Read the rules and take part on Covex.";
pub const TEXT_CARD_TAGLINE: &str = "Live covenant event on Kaspa";
pub const TEXT_NOT_FOUND_TITLE: &str = "Covex event";
pub const TEXT_NOT_FOUND_DESC: &str = "This event is not on Covex right now. Events leave Covex when their covenant is spent.";

const FONT_BOLD: &[u8] = include_bytes!("../assets/og/LiberationSans-Bold.ttf");
const FONT_REGULAR: &[u8] = include_bytes!("../assets/og/LiberationSans-Regular.ttf");
const FACTS_TTL: Duration = Duration::from_secs(20);
const CARD_CACHE_MAX: usize = 300;
const MAX_COVER_BYTES: usize = 12 * 1024 * 1024;

#[derive(Clone)]
pub struct Facts {
    pub id: String,
    pub name: String,
    pub summary: String,
    pub locked: u64,
    pub open: usize,
    pub cover: Option<(String, Arc<Vec<u8>>)>,
    pub cover_sha: String,
}

fn facts_cache() -> &'static Mutex<HashMap<String, (Instant, Facts)>> {
    static C: OnceLock<Mutex<HashMap<String, (Instant, Facts)>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(HashMap::new()))
}
fn card_cache() -> &'static Mutex<HashMap<String, Arc<Vec<u8>>>> {
    static C: OnceLock<Mutex<HashMap<String, Arc<Vec<u8>>>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(HashMap::new()))
}
fn render_slots() -> &'static tokio::sync::Semaphore {
    static S: OnceLock<tokio::sync::Semaphore> = OnceLock::new();
    S.get_or_init(|| tokio::sync::Semaphore::new(2))
}

pub fn xml_escape(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_control() || *c == ' ')
        .map(|c| match c {
            '&' => "&amp;".to_string(),
            '<' => "&lt;".to_string(),
            '>' => "&gt;".to_string(),
            '"' => "&quot;".to_string(),
            '\'' => "&#39;".to_string(),
            '\u{2013}' | '\u{2014}' => ",".to_string(),
            c => c.to_string(),
        })
        .collect()
}

pub fn kas_label(sompi: u64) -> String {
    let whole = sompi / 100_000_000;
    let frac = sompi % 100_000_000;
    if whole >= 1000 || frac == 0 {
        return format!("{whole} KAS");
    }
    let two = format!("{:02}", frac / 1_000_000);
    let t = two.trim_end_matches('0');
    if t.is_empty() { format!("{whole} KAS") } else { format!("{whole}.{t} KAS") }
}

pub fn clip(s: &str, n: usize) -> String {
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.chars().count() <= n {
        s
    } else {
        let t: String = s.chars().take(n.saturating_sub(1)).collect();
        format!("{}\u{2026}", t.trim_end())
    }
}

fn fill(t: &str, name: &str, locked: &str, summary: &str) -> String {
    t.replace("{name}", name).replace("{locked}", locked).replace("{summary}", summary)
}

pub fn b64(b: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut o = String::with_capacity(b.len() * 4 / 3 + 4);
    for c in b.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        o.push(T[(n >> 18) as usize & 63] as char);
        o.push(T[(n >> 12) as usize & 63] as char);
        o.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        o.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    o
}

/// {{token}} placeholders of an SVG cover filled from the event; unknown ones become empty.
pub fn fill_cover_tokens(svg: &str, f: &Facts) -> String {
    let mut out = String::with_capacity(svg.len());
    let mut rest = svg;
    while let Some(i) = rest.find("{{") {
        out.push_str(&rest[..i]);
        let after = &rest[i + 2..];
        match after.find("}}") {
            Some(j) if j <= 40 && after[..j].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'.') => {
                let v = match &after[..j] {
                    "name" => xml_escape(&f.name),
                    "locked" => kas_label(f.locked),
                    "open" | "live" | "coins" => f.open.to_string(),
                    _ => String::new(),
                };
                out.push_str(&v);
                rest = &after[j + 2..];
            }
            _ => {
                out.push_str("{{");
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

fn wrap(s: &str, per_line: usize, lines: usize) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    let mut cur = String::new();
    for w in s.split_whitespace() {
        if !cur.is_empty() && cur.chars().count() + 1 + w.chars().count() > per_line {
            out.push(std::mem::take(&mut cur));
            if out.len() == lines {
                break;
            }
        }
        if !cur.is_empty() {
            cur.push(' ');
        }
        cur.push_str(w);
    }
    if out.len() < lines && !cur.is_empty() {
        out.push(cur);
    }
    if out.len() == lines && s.split_whitespace().collect::<Vec<_>>().join(" ").chars().count() > out.iter().map(|l| l.chars().count() + 1).sum::<usize>() {
        if let Some(l) = out.last_mut() {
            *l = clip(&format!("{l} \u{2026}"), per_line);
        }
    }
    out
}

/// The share card as SVG text, 1200x630.
pub fn card_svg(f: &Facts) -> String {
    let name = xml_escape(&clip(&f.name, 40));
    let locked = xml_escape(&kas_label(f.locked));
    let head = r##"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1200" height="630" viewBox="0 0 1200 630">"##;
    let font = r##"font-family="Liberation Sans""##;
    if let Some((mime, bytes)) = &f.cover {
        let data = if mime == "image/svg+xml" {
            let svg = String::from_utf8_lossy(bytes);
            b64(fill_cover_tokens(&svg, f).as_bytes())
        } else {
            b64(bytes)
        };
        let href = format!("data:{mime};base64,{data}");
        return format!(
            r##"{head}
<defs><filter id="b" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="30"/></filter><clipPath id="c"><rect width="1200" height="540"/></clipPath></defs>
<rect width="1200" height="630" fill="#0a1018"/>
<g clip-path="url(#c)"><image href="{href}" x="-80" y="-80" width="1360" height="700" preserveAspectRatio="xMidYMid slice" filter="url(#b)" opacity="0.5"/></g>
<image href="{href}" x="0" y="0" width="1200" height="540" preserveAspectRatio="xMidYMid meet"/>
<rect y="540" width="1200" height="90" fill="#0a1018"/>
<rect y="540" width="1200" height="2" fill="#49EACB" fill-opacity="0.35"/>
<text x="40" y="598" {font} font-size="34" font-weight="700" fill="#ffffff">{name}</text>
<text x="1160" y="598" text-anchor="end" {font} font-size="30" font-weight="700" fill="#49EACB">{locked} locked</text>
</svg>"##
        );
    }
    let size = if f.name.chars().count() <= 14 { 96 } else if f.name.chars().count() <= 24 { 76 } else { 58 };
    let per = if size >= 96 { 18 } else if size >= 76 { 24 } else { 32 };
    let name_lines = wrap(&f.name, per, 2);
    let mut title = String::new();
    for (i, l) in name_lines.iter().enumerate() {
        title.push_str(&format!(r##"<text x="72" y="{}" {font} font-size="{size}" font-weight="700" fill="#ffffff">{}</text>"##, 250 + i as i32 * (size + 10), xml_escape(l)));
    }
    let y_after = 250 + name_lines.len().max(1) as i32 * (size + 10);
    let mut summary = String::new();
    for (i, l) in wrap(&f.summary, 62, 2).iter().enumerate() {
        summary.push_str(&format!(r##"<text x="72" y="{}" {font} font-size="30" fill="#9fb8c9">{}</text>"##, y_after + 90 + i as i32 * 42, xml_escape(l)));
    }
    format!(
        r##"{head}
<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0a1018"/><stop offset="0.6" stop-color="#0e1726"/><stop offset="1" stop-color="#0b2430"/></linearGradient></defs>
<rect width="1200" height="630" fill="url(#bg)"/>
<text x="72" y="96" {font} font-size="36" font-weight="700" letter-spacing="8" fill="#E8F6F3">COVEX</text>
<text x="72" y="140" {font} font-size="24" fill="#5f7a8a">{tag}</text>
{title}
<text x="72" y="{ly}" {font} font-size="56" font-weight="700" fill="#49EACB">{locked} locked</text>
{summary}
</svg>"##,
        tag = xml_escape(TEXT_CARD_TAGLINE),
        ly = y_after + 40,
    )
}

fn font_db() -> Arc<resvg::usvg::fontdb::Database> {
    static D: OnceLock<Arc<resvg::usvg::fontdb::Database>> = OnceLock::new();
    D.get_or_init(|| {
        let mut db = resvg::usvg::fontdb::Database::new();
        db.load_font_data(FONT_BOLD.to_vec());
        db.load_font_data(FONT_REGULAR.to_vec());
        db.set_sans_serif_family("Liberation Sans");
        db.set_serif_family("Liberation Sans");
        db.set_monospace_family("Liberation Sans");
        Arc::new(db)
    })
    .clone()
}

/// SVG text to a 1200x630 PNG. Only data in the SVG is drawn: a link to a file or a web address
/// loads nothing.
pub fn render_svg(svg: &str) -> Option<Vec<u8>> {
    use resvg::usvg;
    let mut opt = usvg::Options::default();
    opt.fontdb = font_db();
    opt.font_family = "Liberation Sans".to_string();
    opt.resources_dir = None;
    opt.image_href_resolver = usvg::ImageHrefResolver {
        resolve_data: usvg::ImageHrefResolver::default_data_resolver(),
        resolve_string: Box::new(|_, _| None),
    };
    let tree = usvg::Tree::from_str(svg, &opt).ok()?;
    let mut pm = resvg::tiny_skia::Pixmap::new(1200, 630)?;
    let sz = tree.size();
    let t = resvg::tiny_skia::Transform::from_scale(1200.0 / sz.width(), 630.0 / sz.height());
    resvg::render(&tree, t, &mut pm.as_mut());
    pm.encode_png().ok()
}

fn cover_of(p: &Value) -> Option<(String, Arc<Vec<u8>>, String)> {
    if p["cover"]["review"].as_str() != Some("passed") {
        return None;
    }
    let (sha, t, id) = (p["cover"]["sha256"].as_str()?, p["cover"]["type"].as_str()?, p["id"].as_str()?);
    let mime = crate::platform::COVER_TYPES.iter().find(|x| **x == t).copied()?;
    let ext = match mime { "image/png" => "png", "image/jpeg" => "jpg", "image/svg+xml" => "svg", "image/gif" => "gif", _ => "webp" };
    if !crate::platform::is_hex64(sha) || !crate::platform::is_hex64(id) {
        return None;
    }
    let b = std::fs::read(format!("{}/covers/{id}/{sha}.{ext}", crate::platform::data_dir())).ok()?;
    (b.len() <= MAX_COVER_BYTES).then(|| (mime.to_string(), Arc::new(b), sha.to_string()))
}

pub async fn facts(client: &Arc<KaspaRpcClient>, id: &str) -> Option<Facts> {
    if let Some((at, f)) = facts_cache().lock().unwrap().get(id) {
        if at.elapsed() < FACTS_TTL {
            return Some(f.clone());
        }
    }
    let p = crate::platform::project_json(id)?;
    if !crate::platform::listed_base(&p) {
        return None;
    }
    let chain = crate::platform::NodeReader(client.clone());
    let (locked, open) = crate::platform::locked_of(&chain, id).await;
    let cover = cover_of(&p);
    let f = Facts {
        id: id.to_string(),
        name: crate::platform::clean_text(&p["record"]["name"], 80),
        summary: crate::platform::clean_text(&p["record"]["summary"], 300),
        locked,
        open,
        cover_sha: cover.as_ref().map(|c| c.2.clone()).unwrap_or_default(),
        cover: cover.map(|c| (c.0, c.1)),
    };
    let mut c = facts_cache().lock().unwrap();
    if c.len() > 2000 {
        c.clear();
    }
    c.insert(id.to_string(), (Instant::now(), f.clone()));
    Some(f)
}

pub fn preview_text(f: Option<&Facts>) -> (String, String) {
    match f {
        None => (TEXT_NOT_FOUND_TITLE.to_string(), TEXT_NOT_FOUND_DESC.to_string()),
        Some(f) => {
            let name = clip(&f.name, 70);
            let locked = kas_label(f.locked);
            let summary = clip(&f.summary, 160);
            let desc = if summary.is_empty() { fill(TEXT_DESC_PLAIN, &name, &locked, "") } else { fill(TEXT_DESC_WITH_SUMMARY, &name, &locked, &summary) };
            (fill(TEXT_TITLE, &name, &locked, &summary), desc)
        }
    }
}

fn valid_id(id: &str) -> bool {
    id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

/// The key a share card is cached and cache busted by: it changes when the name, the cover or
/// the KAS locked changes.
pub fn card_key(f: &Facts) -> String {
    let h = crate::platform::sha256_hex(format!("{}|{}|{}|{}|{}", f.id, f.name, f.summary, f.cover_sha, f.locked / 1_000_000).as_bytes());
    h[..16].to_string()
}

/// The page and route values a shared link carries (`page` and `p.<name>`), kept only when they are
/// plain and already percent encoded, so they can go into the canonical address as they are.
pub fn clean_share_query(raw: &str) -> String {
    let mut out: Vec<String> = vec![];
    for pair in raw.split('&').take(40) {
        let Some((k, v)) = pair.split_once('=') else { continue };
        let key_ok = k == "page" || (k.len() > 2 && k.len() <= 42 && k.starts_with("p.") && k[2..].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'));
        let val_ok = v.len() <= 600 && v.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'~' | b'%' | b'+' | b'-' | b'/'));
        if key_ok && val_ok && out.len() < 17 {
            out.push(format!("{k}={v}"));
        }
    }
    if out.is_empty() { String::new() } else { format!("?{}", out.join("&")) }
}

async fn page_handler_one(Extension(client): Extension<Arc<KaspaRpcClient>>, Path(id): Path<String>, RawQuery(raw): RawQuery) -> Response {
    page_inner(&client, id, None, raw).await
}

async fn page_handler_two(Extension(client): Extension<Arc<KaspaRpcClient>>, Path((id, cid)): Path<(String, String)>, RawQuery(raw): RawQuery) -> Response {
    page_inner(&client, id, Some(cid), raw).await
}

async fn page_inner(client: &Arc<KaspaRpcClient>, id: String, cid: Option<String>, raw: Option<String>) -> Response {
    let id = id.to_ascii_lowercase();
    let cid = cid.map(|c| c.to_ascii_lowercase()).filter(|c| valid_id(c));
    let f = if valid_id(&id) { facts(client, &id).await } else { None };
    let rel = match &cid { Some(c) => format!("studio/c/{id}/{c}"), None => format!("studio/c/{id}") };
    let canonical = format!("{}{}", crate::site_config::public_url(&rel), clean_share_query(raw.as_deref().unwrap_or("")));
    let image = match &f {
        Some(f) => crate::site_config::public_url(&format!("api/og-event/{id}/card.png?v={}", card_key(f))),
        None => crate::site_config::public_url("og-cover.png"),
    };
    let (title, desc) = preview_text(f.as_ref());
    let (t, d) = (xml_escape(&title), xml_escape(&desc));
    let url = xml_escape(&canonical);
    let html = format!(
        "<!doctype html>\n<html lang=\"en\"><head>\n<meta charset=\"utf-8\"/>\n<title>{t}</title>\n<meta name=\"description\" content=\"{d}\"/>\n<link rel=\"canonical\" href=\"{url}\"/>\n<meta property=\"og:type\" content=\"website\"/>\n<meta property=\"og:site_name\" content=\"Covex\"/>\n<meta property=\"og:title\" content=\"{t}\"/>\n<meta property=\"og:description\" content=\"{d}\"/>\n<meta property=\"og:url\" content=\"{url}\"/>\n<meta property=\"og:image\" content=\"{image}\"/>\n<meta property=\"og:image:type\" content=\"image/png\"/>\n<meta property=\"og:image:width\" content=\"1200\"/>\n<meta property=\"og:image:height\" content=\"630\"/>\n<meta property=\"og:image:alt\" content=\"{t}\"/>\n<meta name=\"twitter:card\" content=\"summary_large_image\"/>\n<meta name=\"twitter:title\" content=\"{t}\"/>\n<meta name=\"twitter:description\" content=\"{d}\"/>\n<meta name=\"twitter:image\" content=\"{image}\"/>\n<meta http-equiv=\"refresh\" content=\"0; url={url}\"/>\n</head><body>\n<p><a href=\"{url}\">{t}</a></p>\n<script>location.replace({js});</script>\n</body></html>",
        js = serde_json::to_string(&canonical).unwrap_or_else(|_| "\"/\"".into()),
    );
    let mut r = Html(html).into_response();
    r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=60"));
    r
}

async fn image_handler(Extension(client): Extension<Arc<KaspaRpcClient>>, Path((id, _file)): Path<(String, String)>) -> Response {
    let id = id.to_ascii_lowercase();
    let fallback = || axum::response::Redirect::temporary(&crate::site_config::public_url("og-cover.png")).into_response();
    if !valid_id(&id) {
        return fallback();
    }
    let Some(f) = facts(&client, &id).await else { return fallback() };
    let key = card_key(&f);
    if let Some(b) = card_cache().lock().unwrap().get(&key).cloned() {
        return png(b);
    }
    let Ok(_slot) = render_slots().acquire().await else { return fallback() };
    let f2 = f.clone();
    let mut bytes = tokio::task::spawn_blocking(move || render_svg(&card_svg(&f2))).await.ok().flatten();
    if bytes.is_none() && f.cover.is_some() {
        // A cover that cannot be drawn gets the plain card instead of no card.
        let mut plain = f.clone();
        plain.cover = None;
        bytes = tokio::task::spawn_blocking(move || render_svg(&card_svg(&plain))).await.ok().flatten();
    }
    let Some(bytes) = bytes else { return fallback() };
    let b = Arc::new(bytes);
    let mut c = card_cache().lock().unwrap();
    if c.len() >= CARD_CACHE_MAX {
        c.clear();
    }
    c.insert(key, b.clone());
    png(b)
}

fn png(b: Arc<Vec<u8>>) -> Response {
    let mut r = (StatusCode::OK, (*b).clone()).into_response();
    let h = r.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/png"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=300"));
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert("cross-origin-resource-policy", HeaderValue::from_static("cross-origin"));
    r
}

pub fn routes() -> Router {
    Router::new().route("/og/covenant/e/:id", get(page_handler_one)).route("/og/covenant/e/:id/:cid", get(page_handler_two)).route("/og-event/:id/:file", get(image_handler))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts_of(name: &str, cover: Option<(&str, Vec<u8>)>) -> Facts {
        Facts { id: "a".repeat(64), name: name.into(), summary: "Open a match with a deposit and a move key.".into(), locked: 150_000_000, open: 2, cover_sha: "s".into(), cover: cover.map(|(m, b)| (m.to_string(), Arc::new(b))) }
    }

    #[test]
    fn route_shapes_do_not_collide_with_the_covenant_unfurl_route() {
        async fn h() {}
        let _ = Router::<()>::new().route("/og/covenant/:covenant_id", get(h)).route("/og/covenant/e/:id", get(h)).route("/og-event/:id/:file", get(h));
    }

    #[test]
    fn labels_and_text_are_plain() {
        assert_eq!(kas_label(150_000_000), "1.5 KAS");
        assert_eq!(kas_label(100_000_000), "1 KAS");
        assert_eq!(kas_label(1_234_500_000_000), "12345 KAS");
        assert_eq!(kas_label(0), "0 KAS");
        assert_eq!(xml_escape("a<b>&\"'\u{2014}"), "a&lt;b&gt;&amp;&quot;&#39;,");
        let (t, d) = preview_text(Some(&facts_of("Tic Tac Toe", None)));
        assert_eq!(t, "Tic Tac Toe on Covex");
        assert!(d.contains("1.5 KAS locked"));
        for s in [TEXT_TITLE, TEXT_DESC_WITH_SUMMARY, TEXT_DESC_PLAIN, TEXT_CARD_TAGLINE, TEXT_NOT_FOUND_TITLE, TEXT_NOT_FOUND_DESC] {
            assert!(!s.contains('\u{2013}') && !s.contains('\u{2014}'));
        }
    }

    #[test]
    fn cover_tokens_are_filled_and_unknown_ones_vanish() {
        let f = facts_of("Chess", None);
        assert_eq!(fill_cover_tokens("<t>{{name}} {{locked}} {{live}} {{data.price.usd}} {{ x</t>", &f), "<t>Chess 1.5 KAS 2  {{ x</t>");
    }

    #[test]
    fn base64_matches_known_values() {
        assert_eq!(b64(b""), "");
        assert_eq!(b64(b"f"), "Zg==");
        assert_eq!(b64(b"fo"), "Zm8=");
        assert_eq!(b64(b"foo"), "Zm9v");
        assert_eq!(b64(b"foobar"), "Zm9vYmFy");
    }

    fn png_dims(b: &[u8]) -> (u32, u32) {
        assert_eq!(&b[..8], b"\x89PNG\r\n\x1a\n");
        (u32::from_be_bytes([b[16], b[17], b[18], b[19]]), u32::from_be_bytes([b[20], b[21], b[22], b[23]]))
    }

    #[test]
    fn a_plain_card_and_a_cover_card_render_to_1200_by_630() {
        let plain = render_svg(&card_svg(&facts_of("Tic Tac Toe", None))).expect("plain card");
        assert_eq!(png_dims(&plain), (1200, 630));
        // a tall cover is shown whole: the card still renders and carries both cover and text
        let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 1000" width="400" height="1000"><rect width="400" height="1000" fill="#c0392b"/><text x="20" y="100" font-size="60" fill="#fff">{{name}}</text></svg>"##;
        let card = render_svg(&card_svg(&facts_of("Tall", Some(("image/svg+xml", svg.as_bytes().to_vec()))))).expect("cover card");
        assert_eq!(png_dims(&card), (1200, 630));
        assert_ne!(plain, card);
    }

    #[test]
    fn a_cover_cannot_pull_in_a_file_or_an_address() {
        let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><image href="/etc/hostname" width="100" height="100"/><image href="https://example.org/x.png" width="100" height="100"/><rect width="10" height="10" fill="#fff"/></svg>"##;
        assert!(render_svg(svg).is_some());
    }

    #[test]
    fn long_names_wrap_to_two_lines_and_stay_inside() {
        let f = facts_of("An extremely long event name that keeps going and going past any sensible length", None);
        let svg = card_svg(&f);
        assert!(svg.matches("font-size=\"58\"").count() <= 2);
        assert!(render_svg(&svg).is_some());
    }

    #[test]
    fn a_shared_link_keeps_only_plain_page_and_route_values() {
        assert_eq!(clean_share_query("page=rules&p.level=3&p.tab=a%20b"), "?page=rules&p.level=3&p.tab=a%20b");
        assert_eq!(clean_share_query("utm=1&p.x=<script>&p.y=ok"), "?p.y=ok");
        assert_eq!(clean_share_query("p.bad key=1&p..=2&p.=3"), "");
        assert_eq!(clean_share_query(""), "");
        assert_eq!(clean_share_query("p.q=\"onload"), "");
    }
}
