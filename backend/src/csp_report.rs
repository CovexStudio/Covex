//! The sink for Content-Security-Policy violation reports, and the summary the owner reads.
//!
//! The site serves its candidate script policy in report-only mode, and a report-only policy is
//! only worth anything if something collects what it reports. Browsers post here. Two body
//! shapes exist and both are accepted: the legacy `report-uri` document (`application/csp-report`,
//! one object under a `csp-report` key) and the Reporting API list (`application/reports+json`,
//! an array of `{type: "csp-violation", body: {...}}`). Field names differ between the two and
//! between browser versions (`violated-directive` and `violatedDirective`, `blocked-uri` and
//! `blockedURL`); the parser reads every spelling it knows and keeps the few fields a policy
//! decision needs.
//!
//! Retain the directive, blocked origin or token, route category, disposition and
//! source origin. Raw bodies may include referrers, query values or script samples.
//! Keep them out of storage, including the original report_json column.
//!
//! BOUNDED. Bodies over 16 KiB are refused before parsing; the route is rate-limited per address
//! like every other write (see `rate_limit_middleware` in main.rs); reports older than
//! RETENTION_SECS are deleted on every insert, so the table has a ceiling whether or not anyone
//! reads it. A body that parses to nothing usable is answered 204 all the same: a browser that
//! is told its report was bad retries nothing and a misbehaving client learns nothing.
//!
//! READ. `GET /csp-reports/summary?days=7` groups the last N days by directive, blocked origin and
//! document path, most frequent first, capped at 200 rows. Public, because it carries nothing
//! about anybody and because the owner reads it with curl; it is the evidence phase 3 of the
//! CSP track exists to produce.

use axum::{
    body::Bytes,
    extract::Query,
    http::{header, HeaderMap, StatusCode},
    routing::{get, post},
    Extension, Json, Router,
};
use serde_json::{json, Value};
use std::collections::HashMap;

use crate::db;

/// Bodies larger than this are refused before parsing. A real report is under 2 KiB.
pub const MAX_BODY_BYTES: usize = 16 * 1024;
/// Reports older than this are deleted on insert.
pub const RETENTION_SECS: i64 = 60 * 24 * 3600;
/// The summary never returns more rows than this.
pub const SUMMARY_MAX_ROWS: i64 = 200;
/// The summary window can be asked for up to this many days.
pub const SUMMARY_MAX_DAYS: i64 = 60;

pub fn csp_report_routes() -> Router {
    Router::new()
        .route("/csp-report", post(csp_report_handler))
        .route("/csp-reports/summary", get(csp_summary_handler))
}

/// One violation, reduced to what a policy decision needs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Violation {
    pub body_kind: &'static str,
    pub report_disposition: String,
    pub effective_directive: String,
    pub blocked: String,
    pub document_path: String,
    pub source_origin: Option<String>,
}

/// Reduce a URL (or a browser token) to what is kept: an origin for an absolute URL, the token
/// itself for `inline`, `eval`, `wasm-eval`, `data`, `blob`, `self`, `about`, and an empty
/// string for anything else. Never a path, never a query, never a fragment.
pub fn origin_or_token(value: &str) -> String {
    let v = value.trim();
    if v.is_empty() {
        return String::new();
    }
    match v {
        "inline"
        | "eval"
        | "wasm-eval"
        | "data"
        | "blob"
        | "self"
        | "about"
        | "trusted-types-policy"
        | "trusted-types-sink" => return v.to_string(),
        _ => {}
    }
    // scheme://host[:port] and nothing after it; hosts are ASCII letters, digits, dots, hyphens.
    let lower = v.to_ascii_lowercase();
    if let Some(rest) = lower
        .strip_prefix("https://")
        .or_else(|| lower.strip_prefix("http://"))
        .or_else(|| lower.strip_prefix("wss://"))
        .or_else(|| lower.strip_prefix("ws://"))
    {
        let scheme_len = lower.len() - rest.len();
        let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
        let host = &rest[..end];
        if !host.is_empty()
            && host
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == ':')
            && host.len() <= 253
        {
            return format!("{}{}", &lower[..scheme_len], host);
        }
        return String::new();
    }
    // `data:` and `blob:` URLs arrive as full URLs in some browsers.
    if lower.starts_with("data:") {
        return "data".to_string();
    }
    if lower.starts_with("blob:") {
        return "blob".to_string();
    }
    String::new()
}

/// The path of a document URL, without query or fragment; the value itself if it is already a
/// path; capped in length.
pub fn document_path(value: &str) -> String {
    let v = value.trim();
    let no_frag = v.split('#').next().unwrap_or("");
    let no_query = no_frag.split('?').next().unwrap_or("");
    let path = if let Some(after_scheme) = no_query.find("://") {
        let rest = &no_query[after_scheme + 3..];
        match rest.find('/') {
            Some(i) => rest[i..].to_string(),
            None => "/".to_string(),
        }
    } else if no_query.starts_with('/') {
        no_query.to_string()
    } else {
        String::new()
    };
    let mut path = path;
    if path.len() > 512 {
        let mut end = 512;
        while end > 0 && !path.is_char_boundary(end) {
            end -= 1;
        }
        path.truncate(end);
    }
    path
}

fn field<'a>(obj: &'a serde_json::Map<String, Value>, names: &[&str]) -> Option<&'a str> {
    for n in names {
        if let Some(Value::String(s)) = obj.get(*n) {
            return Some(s.as_str());
        }
    }
    None
}

fn violation_from_object(
    obj: &serde_json::Map<String, Value>,
    body_kind: &'static str,
) -> Option<Violation> {
    let directive = field(
        obj,
        &[
            "effective-directive",
            "effectiveDirective",
            "violated-directive",
            "violatedDirective",
        ],
    )?
    .trim()
    .to_ascii_lowercase();
    if directive.is_empty()
        || directive.len() > 64
        || !directive
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return None;
    }
    let blocked =
        origin_or_token(field(obj, &["blocked-uri", "blockedURL", "blockedURI"]).unwrap_or(""));
    let doc =
        document_path(field(obj, &["document-uri", "documentURL", "documentURI"]).unwrap_or(""));
    if doc.is_empty() {
        return None;
    }
    let report_disposition = match field(obj, &["disposition", "report_disposition"])
        .map(|s| s.trim().to_ascii_lowercase())
    {
        Some(d) if d == "enforce" || d == "report" => d,
        _ => "report".to_string(),
    };
    let source_origin = field(obj, &["source-file", "sourceFile"])
        .map(origin_or_token)
        .filter(|s| !s.is_empty());
    Some(Violation {
        body_kind,
        report_disposition,
        effective_directive: directive,
        blocked,
        document_path: doc,
        source_origin,
    })
}

/// Parse either body shape into the violations it carries. Unknown shapes parse to none.
pub fn parse_reports(body: &[u8]) -> Vec<Violation> {
    let value: Value = match serde_json::from_slice(body) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let mut out = Vec::new();
    match value {
        // Legacy report-uri: {"csp-report": {...}}
        Value::Object(ref top) if top.contains_key("csp-report") => {
            if let Some(Value::Object(obj)) = top.get("csp-report") {
                if let Some(v) = violation_from_object(obj, "report-uri") {
                    out.push(v);
                }
            }
        }
        // Reporting API: [{"type":"csp-violation","body":{...}},...]
        Value::Array(items) => {
            for item in items.iter().take(50) {
                if let Value::Object(entry) = item {
                    let is_csp =
                        matches!(entry.get("type"), Some(Value::String(t)) if t == "csp-violation");
                    if !is_csp {
                        continue;
                    }
                    if let Some(Value::Object(obj)) = entry.get("body") {
                        if let Some(v) = violation_from_object(obj, "report-to") {
                            out.push(v);
                        }
                    }
                }
            }
        }
        // A bare violation object (some tooling posts the body alone).
        Value::Object(ref obj) => {
            if let Some(v) = violation_from_object(obj, "report-uri") {
                out.push(v);
            }
        }
        _ => {}
    }
    out
}

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Keep known page names and group dynamic locations. Apply on read too so
/// historical reports cannot return private identifiers in public summaries.
fn report_page(path: &str) -> &'static str {
    let path = path.split(['?', '#']).next().unwrap_or("");
    match path {
        "/" => "/",
        "/tools/daa/index.html" => "/tools/daa/index.html",
        "/roadmap" => "/roadmap",
        "/build" => "/build",
        "/design" => "/design",
        "/sandbox" => "/sandbox",
        "/pricing" => "/pricing",
        "/activity" => "/activity",
        "/explore" => "/explore",
        "/opcodes" => "/opcodes",
        "/cosign" => "/cosign",
        "/recover" => "/recover",
        "/developers" => "/developers",
        "/readme" => "/readme",
        "/studio" => "/studio",
        p if p.starts_with("/address/") => "/address/:id",
        p if p.starts_with("/studio/c/") || p.starts_with("/c/") => "/studio/c/:id",
        p if p.starts_with("/studio/") => "/studio/:id",
        p if p.starts_with("/covenant/") => "/covenant/:id",
        p if p.starts_with("/tools/") => "/tools/:id",
        _ => "/other",
    }
}

/// Persist only normalized fields. Preserve the existing schema for rollback.
pub async fn store_reports(db: &db::Db, violations: &[Violation]) -> anyhow::Result<usize> {
    let now = now_secs();
    let mut stored = 0usize;
    for v in violations {
        sqlx::query(
            "INSERT INTO csp_reports (received_at, body_kind, report_disposition, effective_directive, blocked, document_path, source_origin, report_json)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(now)
        .bind(v.body_kind)
        .bind(&v.report_disposition)
        .bind(&v.effective_directive)
        .bind(&v.blocked)
        .bind(report_page(&v.document_path))
        .bind(&v.source_origin)
        .bind("{}")
        .execute(db)
        .await?;
        stored += 1;
    }
    purge_expired_reports(db, now).await?;
    Ok(stored)
}

/// Delete reports beyond the published retention window.
///
/// The scheduled retention task calls this even when no new reports arrive, while
/// `store_reports` calls it after an insert as a second line of defence.
pub async fn purge_expired_reports(db: &db::Db, now: i64) -> anyhow::Result<u64> {
    Ok(
        sqlx::query("DELETE FROM csp_reports WHERE received_at < $1")
            .bind(now - RETENTION_SECS)
            .execute(db)
            .await?
            .rows_affected(),
    )
}

/// One row of the summary: a distinct (directive, blocked, page) with its count and last time.
#[derive(Debug, serde::Serialize)]
pub struct SummaryRow {
    pub effective_directive: String,
    pub blocked: String,
    pub document_path: String,
    pub report_disposition: String,
    pub count: i64,
    pub last_seen: i64,
}

pub async fn summarize(db: &db::Db, days: i64) -> anyhow::Result<(Vec<SummaryRow>, i64)> {
    let days = days.clamp(1, SUMMARY_MAX_DAYS);
    let since = now_secs() - days * 24 * 3600;
    let rows: Vec<(String, String, String, String, i64, i64)> = sqlx::query_as(
        "SELECT effective_directive, blocked, document_path, report_disposition, COUNT(*) AS n, MAX(received_at) AS last_seen
           FROM csp_reports
          WHERE received_at >= $1
          GROUP BY effective_directive, blocked, document_path, report_disposition
          ORDER BY n DESC, last_seen DESC
          LIMIT $2",
    )
    .bind(since)
    .bind(SUMMARY_MAX_ROWS)
    .fetch_all(db)
    .await?;
    let total: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM csp_reports WHERE received_at >= $1")
        .bind(since)
        .fetch_one(db)
        .await?;
    Ok((
        rows.into_iter()
            .map(
                |(
                    effective_directive,
                    blocked,
                    document_path,
                    report_disposition,
                    count,
                    last_seen,
                )| {
                    SummaryRow {
                        effective_directive,
                        blocked,
                        document_path: report_page(&document_path).to_owned(),
                        report_disposition,
                        count,
                        last_seen,
                    }
                },
            )
            .collect(),
        total.0,
    ))
}

async fn csp_report_handler(
    Extension(db): Extension<db::Db>,
    headers: HeaderMap,
    body: Bytes,
) -> StatusCode {
    if body.len() > MAX_BODY_BYTES {
        return StatusCode::PAYLOAD_TOO_LARGE;
    }
    // Only the report media types and plain JSON. Anything else is not a browser's report.
    let ct = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !(ct.starts_with("application/csp-report")
        || ct.starts_with("application/reports+json")
        || ct.starts_with("application/json"))
    {
        return StatusCode::UNSUPPORTED_MEDIA_TYPE;
    }
    let violations = parse_reports(&body);
    if violations.is_empty() {
        return StatusCode::NO_CONTENT;
    }
    if let Err(e) = store_reports(&db, &violations).await {
        tracing::warn!(
            "csp-report: could not store {} report(s): {e}",
            violations.len()
        );
        // Still 204: a browser retries nothing on an error and would only see it in devtools.
    }
    StatusCode::NO_CONTENT
}

async fn csp_summary_handler(
    Extension(db): Extension<db::Db>,
    Query(params): Query<HashMap<String, String>>,
) -> Json<Value> {
    let days = params
        .get("days")
        .and_then(|d| d.parse::<i64>().ok())
        .unwrap_or(7)
        .clamp(1, SUMMARY_MAX_DAYS);
    match summarize(&db, days).await {
        Ok((rows, total)) => Json(json!({
            "ok": true,
            "days": days,
            "total_reports": total,
            "distinct_rows": rows.len(),
            "max_rows": SUMMARY_MAX_ROWS,
            "rows": rows,
            "note": "Grouped by directive, blocked origin (or the browser's token for inline, eval, data:, blob:) and page category. Raw reports are discarded.",
        })),
        Err(e) => {
            tracing::warn!("csp-reports/summary: {e}");
            Json(json!({ "ok": false, "error": "summary unavailable" }))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_report_uri_body_parses_to_one_violation() {
        let body = br#"{"csp-report":{"document-uri":"https://covex.studio/covenant/abc?x=1#frag","referrer":"","violated-directive":"script-src-elem","effective-directive":"script-src-elem","original-policy":"default-src 'self'","report_disposition":"report","blocked-uri":"inline","line-number":12,"source-file":"https://covex.studio/assets/index-abc.js","status-code":200,"script-sample":""}}"#;
        let v = parse_reports(body);
        assert_eq!(v.len(), 1);
        let v = &v[0];
        assert_eq!(v.body_kind, "report-uri");
        assert_eq!(v.effective_directive, "script-src-elem");
        assert_eq!(v.blocked, "inline");
        assert_eq!(v.document_path, "/covenant/abc");
        assert_eq!(v.report_disposition, "report");
        assert_eq!(v.source_origin.as_deref(), Some("https://covex.studio"));
    }

    #[test]
    fn reporting_api_body_parses_each_csp_violation_and_skips_others() {
        let body = br#"[{"type":"csp-violation","age":10,"url":"https://covex.studio/","body":{"documentURL":"https://covex.studio/?q=1","report_disposition":"enforce","effectiveDirective":"connect-src","blockedURL":"https://api.kaspa.org/addresses/kaspa:abc/balance","sourceFile":"https://covex.studio/assets/x.js","statusCode":200}},{"type":"deprecation","body":{}},{"type":"csp-violation","body":{"documentURL":"https://covex.studio/tools/daa/index.html","effectiveDirective":"img-src","blockedURL":"data:image/png;base64,AAAA"}}]"#;
        let v = parse_reports(body);
        assert_eq!(v.len(), 2);
        assert_eq!(v[0].body_kind, "report-to");
        assert_eq!(v[0].effective_directive, "connect-src");
        assert_eq!(v[0].blocked, "https://api.kaspa.org");
        assert_eq!(v[0].document_path, "/");
        assert_eq!(v[0].report_disposition, "enforce");
        assert_eq!(v[1].blocked, "data");
        assert_eq!(v[1].document_path, "/tools/daa/index.html");
        assert_eq!(v[1].report_disposition, "report");
    }

    #[test]
    fn blocked_values_reduce_to_origin_or_token_and_never_carry_a_path() {
        assert_eq!(
            origin_or_token("https://Fonts.Gstatic.com/s/inter/v13/x.woff2?foo=1"),
            "https://fonts.gstatic.com"
        );
        assert_eq!(
            origin_or_token("wss://api.kaspa.org/borsh"),
            "wss://api.kaspa.org"
        );
        assert_eq!(origin_or_token("wasm-eval"), "wasm-eval");
        assert_eq!(origin_or_token("blob:https://covex.studio/uuid"), "blob");
        assert_eq!(origin_or_token("data:text/html,<script>"), "data");
        assert_eq!(origin_or_token("javascript:alert(1)"), "");
        assert_eq!(
            origin_or_token("https://evil.example/../../<script>"),
            "https://evil.example"
        );
        assert_eq!(origin_or_token("https://not a host/"), "");
    }

    #[test]
    fn a_report_without_a_directive_or_a_document_is_dropped_and_garbage_parses_to_nothing() {
        assert!(parse_reports(br#"{"csp-report":{"blocked-uri":"inline"}}"#).is_empty());
        assert!(parse_reports(
            br#"{"csp-report":{"effective-directive":"script-src","document-uri":"not a url"}}"#
        )
        .is_empty());
        assert!(parse_reports(b"not json at all").is_empty());
        assert!(parse_reports(br#"{"csp-report":{"effective-directive":"script-src; DROP TABLE","document-uri":"https://covex.studio/"}}"#).is_empty());
    }

    #[test]
    fn document_paths_lose_query_and_fragment_and_are_capped() {
        assert_eq!(
            document_path("https://covex.studio/covenant/abc:0?paid=1#top"),
            "/covenant/abc:0"
        );
        assert_eq!(document_path("https://covex.studio"), "/");
        assert_eq!(
            document_path("/tools/daa/index.html?x"),
            "/tools/daa/index.html"
        );
        assert_eq!(document_path("garbage"), "");
        let long = format!("https://covex.studio/{}", "a".repeat(2000));
        assert_eq!(document_path(&long).len(), 512);
    }

    #[sqlx::test(migrations = false)]
    async fn reports_are_stored_bounded_and_summarized(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let conn_opts = conn_opts.options([("search_path", "app,public")]);
        let pool = pool_opts
            .max_connections(1)
            .connect_with(conn_opts)
            .await
            .expect("connect test pool");
        sqlx::query("CREATE SCHEMA IF NOT EXISTS app")
            .execute(&pool)
            .await
            .expect("create schema");
        crate::db::apply_test_migrations(&pool).await;

        let body = br#"{"csp-report":{"document-uri":"https://covex.studio/recover?x=1","effective-directive":"connect-src","blocked-uri":"https://api.kaspa.org/addresses/x/utxos","report_disposition":"report"}}"#;
        let v = parse_reports(body);
        let stored = store_reports(&pool, &v).await.expect("store");
        assert_eq!(stored, 1);
        let stored = store_reports(&pool, &v).await.expect("store again");
        assert_eq!(stored, 1);

        // The old column is empty JSON. The summary still groups matching reports.
        let (raw_len,): (i32,) =
            sqlx::query_as("SELECT length(report_json) FROM csp_reports ORDER BY id LIMIT 1")
                .fetch_one(&pool)
                .await
                .expect("raw len");
        assert_eq!(raw_len, 2);
        let (rows, total) = summarize(&pool, 7).await.expect("summary");
        assert_eq!(total, 2);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].count, 2);
        assert_eq!(rows[0].blocked, "https://api.kaspa.org");
        assert_eq!(rows[0].document_path, "/recover");

        // Retention: a report older than the window is deleted on the next insert.
        sqlx::query(
            "UPDATE csp_reports SET received_at = $1 WHERE id = (SELECT MIN(id) FROM csp_reports)",
        )
        .bind(now_secs() - RETENTION_SECS - 10)
        .execute(&pool)
        .await
        .expect("age one report");
        store_reports(&pool, &v).await.expect("store third");
        let (total_after,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM csp_reports")
            .fetch_one(&pool)
            .await
            .expect("count");
        assert_eq!(
            total_after, 2,
            "the aged report went, the two recent ones stayed"
        );

        let marker = "private-example-123";
        let report = json!({"csp-report":{
            "document-uri":format!("https://covex.studio/address/{marker}?s={marker}#{marker}"),
            "source-file":format!("https://covex.studio/app.js?query={marker}"),
            "blocked-uri":format!("https://example.test/event/{marker}"),
            "effective-directive":"connect-src",
            "disposition":"enforce",
            "script-sample":marker,
            "referrer":format!("https://covex.studio/#{marker}")
        }});
        let mut headers = HeaderMap::new();
        headers.insert(
            header::CONTENT_TYPE,
            "application/csp-report".parse().unwrap(),
        );
        let status = csp_report_handler(
            Extension(pool.clone()),
            headers,
            Bytes::from(serde_json::to_vec(&report).unwrap()),
        )
        .await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        let (stored,): (String,) = sqlx::query_as(
            "SELECT to_jsonb(csp_reports)::text FROM csp_reports ORDER BY id DESC LIMIT 1",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(
            !stored.contains(marker),
            "Do not retain raw URLs, identifiers or samples"
        );
        assert!(stored.contains("https://example.test"));
        assert!(stored.contains("enforce"));
        // Older rows can still contain full paths. Mask them without
        // changing their stored records or their retention schedule.
        sqlx::query(
            "UPDATE csp_reports SET document_path=$1 WHERE id=(SELECT MIN(id) FROM csp_reports)",
        )
        .bind(format!("/studio/w/{marker}"))
        .execute(&pool)
        .await
        .unwrap();
        let (history, _) = summarize(&pool, 7).await.unwrap();
        assert!(history
            .iter()
            .all(|row| !row.document_path.contains(marker)));
        assert!(history
            .iter()
            .any(|row| row.document_path == "/address/:id"));
        assert!(history.iter().any(|row| row.document_path == "/studio/:id"));
    }
}
