//! Same-origin GET proxy for the public.k directory (https://api.dotk.name).
//!
//! The names hall runs in the Covex SPA. Production CSP connect-src does not
//! list that host, so the browser asks this process, and this process asks the
//! directory. GET only. The path must stay under `/v1/`. Nothing here signs,
//! stores a key, or forwards a request body.

use axum::{
    body::Body,
    extract::Request,
    http::{header, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    Router,
};
use std::time::Duration;

const DEFAULT_UPSTREAM: &str = "https://api.dotk.name";
const TIMEOUT: Duration = Duration::from_secs(30);
const MAX_BYTES: usize = 8 * 1024 * 1024;

fn upstream_base() -> String {
    let raw = std::env::var("DOTK_API_BASE").unwrap_or_default();
    let trimmed = raw.trim().trim_end_matches('/');
    let base = if trimmed.is_empty() {
        DEFAULT_UPSTREAM
    } else if let Some(stripped) = trimmed.strip_suffix("/v1") {
        let s = stripped.trim_end_matches('/');
        if s.is_empty() {
            DEFAULT_UPSTREAM
        } else {
            s
        }
    } else {
        trimmed
    };
    base.to_string()
}

fn directory_path(path_and_query: &str) -> &str {
    path_and_query
        .strip_prefix("/dotk")
        .unwrap_or(path_and_query)
}

fn path_allowed(path_and_query: &str) -> bool {
    if path_and_query.len() > 1024 {
        return false;
    }
    if !path_and_query
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "/._~=?&%-".contains(c))
    {
        return false;
    }
    let lower = path_and_query.to_ascii_lowercase();
    if lower.contains("%2e") || lower.contains("%2f") || lower.contains("%5c") {
        return false;
    }
    let path = path_and_query.split('?').next().unwrap_or("");
    let mut segs = path.split('/');
    if segs.next() != Some("") {
        return false;
    }
    if segs.next() != Some("v1") {
        return false;
    }
    !segs.any(|seg| seg.is_empty() || seg == "." || seg == "..")
}

pub fn dotk_proxy_routes() -> Router {
    Router::new().fallback(dotk_proxy)
}

async fn dotk_proxy(req: Request) -> Response {
    if req.method() != Method::GET && req.method() != Method::HEAD {
        return (
            StatusCode::METHOD_NOT_ALLOWED,
            "This directory proxy answers GET only.",
        )
            .into_response();
    }
    let path_and_query = directory_path(
        req.uri()
            .path_and_query()
            .map(|p| p.as_str())
            .unwrap_or("/"),
    );
    if !path_allowed(path_and_query) {
        return (
            StatusCode::NOT_FOUND,
            "That .k directory path is not offered.",
        )
            .into_response();
    }
    let url = format!("{}{}", upstream_base(), path_and_query);
    let client = match reqwest::Client::builder().timeout(TIMEOUT).build() {
        Ok(c) => c,
        Err(_) => {
            return (
                StatusCode::BAD_GATEWAY,
                "The .k directory proxy could not start.",
            )
                .into_response();
        }
    };
    let sent = client
        .get(&url)
        .header("accept", "application/json")
        .send()
        .await;
    let resp = match sent {
        Ok(r) => r,
        Err(_) => {
            return (StatusCode::BAD_GATEWAY, "The .k directory did not answer.").into_response();
        }
    };
    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let content_type = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/json")
        .to_string();
    let bytes = match resp.bytes().await {
        Ok(b) => b,
        Err(_) => {
            return (
                StatusCode::BAD_GATEWAY,
                "The .k directory body could not be read.",
            )
                .into_response();
        }
    };
    if bytes.len() > MAX_BYTES {
        return (
            StatusCode::BAD_GATEWAY,
            "The .k directory answer is too large.",
        )
            .into_response();
    }
    let mut builder = Response::builder().status(status);
    if let Ok(value) = HeaderValue::from_str(&content_type) {
        builder = builder.header(header::CONTENT_TYPE, value);
    }
    builder
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(bytes))
        .unwrap_or_else(|_| {
            (StatusCode::INTERNAL_SERVER_ERROR, "proxy encode failed").into_response()
        })
}

#[cfg(test)]
mod tests {
    use super::{directory_path, path_allowed};

    #[test]
    fn allows_directory_gets() {
        assert!(path_allowed("/v1/health"));
        assert!(path_allowed("/v1/snapshot?events=false"));
        assert!(path_allowed("/v1/names/kaspa"));
        assert!(path_allowed(
            "/v1/keys/ee2128c03dfac7f6d74734bb3c879bd999434c47a55945b8a6daae2a1e4a21de"
        ));
        assert!(path_allowed(directory_path("/dotk/v1/health")));
        assert!(path_allowed(directory_path("/v1/snapshot?events=false")));
    }

    #[test]
    fn refuses_other_paths() {
        assert!(!path_allowed("/"));
        assert!(!path_allowed("/v2/health"));
        assert!(!path_allowed("/v1/../secret"));
        assert!(!path_allowed("/v1/foo/../bar"));
        assert!(!path_allowed("/v1/%2e%2e/secret"));
        assert!(!path_allowed("/v1/names/alice script"));
        assert!(!path_allowed("/v1//health"));
    }
}
