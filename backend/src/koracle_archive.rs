//! Public read-only view of the Koracle KAS-USD round archive (KX6).
//!
//! GET /koracle/kas-usd/health, /rounds, /round/:n and /first-at-or-after are
//! answered by asking the local archiver (covex-koracle-archiver, loopback
//! only). Every round in that archive was checked against Koracle's published
//! key before it was written, and each answer still carries the signature, so
//! a reader can check it again. GET only, numeric query values only. Nothing
//! here signs, stores a key, or forwards a request body.

use axum::{
    body::Body,
    extract::{Path, RawQuery},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use std::time::Duration;

const DEFAULT_UPSTREAM: &str = "http://127.0.0.1:3019";
const TIMEOUT: Duration = Duration::from_secs(10);
const MAX_BYTES: usize = 4 * 1024 * 1024;

fn upstream_base() -> String {
    let raw = std::env::var("KORACLE_ARCHIVE_BASE").unwrap_or_default();
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        DEFAULT_UPSTREAM.to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn routes() -> Router {
    Router::new()
        .route("/koracle/kas-usd/health", get(health))
        .route("/koracle/kas-usd/rounds", get(rounds))
        .route("/koracle/kas-usd/round/:n", get(round))
        .route("/koracle/kas-usd/first-at-or-after", get(first_at_or_after))
}

/// Keeps only the named keys, each a decimal of at most 19 digits. Anything
/// else in the query refuses the call, so nothing odd is passed upstream.
pub fn clean_query(raw: Option<&str>, allowed: &[&str], required: &[&str]) -> Result<String, String> {
    let mut out: Vec<(String, String)> = Vec::new();
    if let Some(q) = raw {
        if q.len() > 256 {
            return Err("The query is too long.".into());
        }
        for pair in q.split('&').filter(|p| !p.is_empty()) {
            let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
            if !allowed.contains(&k) {
                return Err(format!("{k} is not a query on this route."));
            }
            if v.is_empty() || v.len() > 19 || !v.bytes().all(|b| b.is_ascii_digit()) {
                return Err(format!("{k} must be a whole number."));
            }
            if out.iter().any(|(seen, _)| seen == k) {
                return Err(format!("{k} is given twice."));
            }
            out.push((k.to_string(), v.to_string()));
        }
    }
    for need in required {
        if !out.iter().any(|(k, _)| k == need) {
            return Err(format!("{need} is required."));
        }
    }
    Ok(out
        .iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("&"))
}

fn refuse(status: StatusCode, reason: &str) -> Response {
    let body = serde_json::json!({ "ok": false, "error": reason }).to_string();
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(body))
        .unwrap_or_else(|_| status.into_response())
}

async fn forward(path_and_query: String, cache: &'static str) -> Response {
    let url = format!("{}{}", upstream_base(), path_and_query);
    let client = match reqwest::Client::builder().timeout(TIMEOUT).build() {
        Ok(c) => c,
        Err(_) => return refuse(StatusCode::BAD_GATEWAY, "The round archive could not be reached."),
    };
    let resp = match client.get(&url).header("accept", "application/json").send().await {
        Ok(r) => r,
        Err(_) => return refuse(StatusCode::BAD_GATEWAY, "The round archive did not answer."),
    };
    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let bytes = match resp.bytes().await {
        Ok(b) if b.len() <= MAX_BYTES => b,
        Ok(_) => return refuse(StatusCode::BAD_GATEWAY, "The round archive answer is too large."),
        Err(_) => return refuse(StatusCode::BAD_GATEWAY, "The round archive answer could not be read."),
    };
    if serde_json::from_slice::<serde_json::Value>(&bytes).is_err() {
        return refuse(StatusCode::BAD_GATEWAY, "The round archive answer is not JSON.");
    }
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, HeaderValue::from_static("application/json"))
        .header(header::CACHE_CONTROL, if status.is_success() { cache } else { "no-store" })
        .body(Body::from(bytes))
        .unwrap_or_else(|_| refuse(StatusCode::INTERNAL_SERVER_ERROR, "encode failed"))
}

async fn health() -> Response {
    forward("/health".into(), "no-store").await
}

async fn rounds(RawQuery(q): RawQuery) -> Response {
    match clean_query(q.as_deref(), &["from_ts", "to_ts", "limit"], &[]) {
        Ok(clean) if clean.is_empty() => forward("/rounds".into(), "public, max-age=30").await,
        Ok(clean) => forward(format!("/rounds?{clean}"), "public, max-age=30").await,
        Err(e) => refuse(StatusCode::BAD_REQUEST, &e),
    }
}

async fn round(Path(n): Path<String>) -> Response {
    if n.is_empty() || n.len() > 19 || !n.bytes().all(|b| b.is_ascii_digit()) {
        return refuse(StatusCode::BAD_REQUEST, "The round is a whole number.");
    }
    // A signed round never changes once written.
    forward(format!("/round/{n}"), "public, max-age=3600").await
}

async fn first_at_or_after(RawQuery(q): RawQuery) -> Response {
    match clean_query(q.as_deref(), &["ts", "window"], &["ts"]) {
        Ok(clean) => forward(format!("/first-at-or-after?{clean}"), "no-store").await,
        Err(e) => refuse(StatusCode::BAD_REQUEST, &e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;
    use axum::http::Request;
    use tower::ServiceExt;

    #[test]
    fn query_keeps_only_whole_numbers_on_named_keys() {
        let all = ["from_ts", "to_ts", "limit"];
        assert_eq!(clean_query(None, &all, &[]).unwrap(), "");
        assert_eq!(
            clean_query(Some("from_ts=1&limit=20"), &all, &[]).unwrap(),
            "from_ts=1&limit=20"
        );
        assert!(clean_query(Some("limit=-1"), &all, &[]).is_err());
        assert!(clean_query(Some("limit=1e3"), &all, &[]).is_err());
        assert!(clean_query(Some("url=http://x"), &all, &[]).is_err());
        assert!(clean_query(Some("limit=1&limit=2"), &all, &[]).is_err());
        assert!(clean_query(Some("limit=1%26x=2"), &all, &[]).is_err());
        assert!(clean_query(Some("window=600"), &["ts", "window"], &["ts"]).is_err());
        assert_eq!(
            clean_query(Some("ts=1798761600&window=600"), &["ts", "window"], &["ts"]).unwrap(),
            "ts=1798761600&window=600"
        );
    }

    /// A stand-in archiver on loopback; the route must pass its answers through
    /// and refuse bad input before calling it.
    #[tokio::test]
    async fn routes_forward_to_the_archive_and_refuse_bad_input() {
        let fake = Router::new()
            .route("/health", get(|| async { r#"{"ok":true,"rounds":256}"# }))
            .route(
                "/round/:n",
                get(|Path(n): Path<u64>| async move {
                    format!(r#"{{"round":{n},"price_e8":2766000,"signature":"ab"}}"#)
                }),
            )
            .route(
                "/first-at-or-after",
                get(|RawQuery(q): RawQuery| async move {
                    format!(r#"{{"q":"{}"}}"#, q.unwrap_or_default())
                }),
            )
            .route(
                "/rounds",
                get(|RawQuery(q): RawQuery| async move {
                    format!(r#"{{"q":"{}"}}"#, q.unwrap_or_default())
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, fake).await.unwrap() });
        std::env::set_var("KORACLE_ARCHIVE_BASE", format!("http://{addr}"));
        let app = routes();
        let call = |uri: &str| {
            let app = app.clone();
            let uri = uri.to_string();
            async move {
                let resp = app
                    .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                    .await
                    .unwrap();
                let status = resp.status();
                let cache = resp
                    .headers()
                    .get(header::CACHE_CONTROL)
                    .map(|v| v.to_str().unwrap().to_string())
                    .unwrap_or_default();
                let body = to_bytes(resp.into_body(), 1 << 20).await.unwrap();
                (status, cache, String::from_utf8(body.to_vec()).unwrap())
            }
        };
        let (s, _, b) = call("/koracle/kas-usd/health").await;
        assert_eq!(s, StatusCode::OK);
        assert!(b.contains("\"rounds\":256"));
        let (s, c, b) = call("/koracle/kas-usd/round/4442").await;
        assert_eq!(s, StatusCode::OK);
        assert!(b.contains("\"round\":4442"));
        assert_eq!(c, "public, max-age=3600");
        let (s, _, b) = call("/koracle/kas-usd/first-at-or-after?ts=1795461492&window=600").await;
        assert_eq!(s, StatusCode::OK);
        assert!(b.contains("ts=1795461492&window=600"));
        let (s, _, b) = call("/koracle/kas-usd/rounds?limit=5").await;
        assert_eq!(s, StatusCode::OK);
        assert!(b.contains("limit=5"));
        assert_eq!(call("/koracle/kas-usd/round/44x").await.0, StatusCode::BAD_REQUEST);
        assert_eq!(call("/koracle/kas-usd/first-at-or-after").await.0, StatusCode::BAD_REQUEST);
        assert_eq!(
            call("/koracle/kas-usd/rounds?limit=5&host=evil").await.0,
            StatusCode::BAD_REQUEST
        );
        std::env::set_var("KORACLE_ARCHIVE_BASE", "http://127.0.0.1:9");
        assert_eq!(call("/koracle/kas-usd/health").await.0, StatusCode::BAD_GATEWAY);
        std::env::remove_var("KORACLE_ARCHIVE_BASE");
    }
}
