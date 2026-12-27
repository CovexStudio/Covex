//! Explore in two requests (owner: never more than a few calls per visitor, so the proxy's per
//! address limit never refuses a crowd or a single first visit).
//!
//! GET /explore/bundle: the public event list (the same answer as GET /platform/projects), the
//! removed pages answer (the same as GET /explore/removed-pages) and, for every listed event,
//! the same answer GET /platform/projects/:id/instances gives (every coin with unspent read from
//! the node, plus the event's unspent child coins). Numbers are the chain's, read the same way as
//! the single routes; the answer is shared for at most 4 s and read again after any store write.
//! GET /explore/covers?v=<covers_key>: every listed event's reviewed cover as base64, one answer.
//! The key changes when any cover changes, so the browser keeps it for a year under one key.
use axum::extract::Query;
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Extension, Json, Router};
use kaspa_wrpc_client::KaspaRpcClient;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::sync::Arc;

use crate::db::Db;
mod catalog;
pub(crate) use catalog::public_card;

pub const MAX_EVENTS: usize = 200;

fn no_store(v: Value) -> Response {
    let mut r = Json(v).into_response();
    r.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r
}

/// Stable key of the listed covers: changes whenever an event's cover changes or the list does.
pub fn covers_key(projects: &[Value]) -> String {
    use sha2::Digest;
    let mut h = sha2::Sha256::new();
    for p in projects {
        if p["cover"]["review"].as_str() == Some("passed") {
            h.update(p["id"].as_str().unwrap_or("").as_bytes());
            h.update(b":");
            h.update(p["cover"]["sha256"].as_str().unwrap_or("").as_bytes());
            h.update(b":");
            h.update(p["cover"]["type"].as_str().unwrap_or("").as_bytes());
            h.update(p["digest"].as_str().unwrap_or("").as_bytes());
            h.update(p["revision"].as_u64().unwrap_or(0).to_le_bytes());
            h.update(b";");
        }
    }
    hex::encode(h.finalize())[..24].to_string()
}

async fn fresh_bundle(db: Db, client: Arc<KaspaRpcClient>) -> Value {
    let projects = crate::platform::public_projects(client.clone()).await;
    let removed = crate::removed_pages::shared_answer(db, client.clone()).await;
    let mut set = tokio::task::JoinSet::new();
    for p in projects.iter().take(MAX_EVENTS) {
        if let Some(id) = p["id"].as_str() {
            let (c, id) = (client.clone(), id.to_string());
            set.spawn(async move {
                let v = crate::platform::instances_value(c, id.clone(), None)
                    .await
                    .ok();
                (id, v)
            });
        }
    }
    let mut instances = Map::new();
    while let Some(Ok((id, v))) = set.join_next().await {
        if let Some(v) = v {
            instances.insert(id, v);
        }
    }
    let key = covers_key(&projects);
    json!({ "ok": true, "projects": projects, "removed": removed, "instances": instances, "covers_key": key })
}

async fn bundle_handler(
    Extension(db): Extension<Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
) -> Response {
    let key = format!("explore-bundle:{}", crate::platform::store_key());
    let v = crate::scale_cache::answer(&key, || fresh_bundle(db, client)).await;
    if v.is_null() {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "ok": false, "error": "Explore could not be read. Try again." })),
        )
            .into_response();
    }
    no_store(v)
}

#[derive(Deserialize)]
struct CoversQuery {
    v: Option<String>,
}

async fn covers_handler(
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Query(q): Query<CoversQuery>,
) -> Response {
    let projects = crate::platform::public_projects(client).await;
    let key = covers_key(&projects);
    let mut covers = Map::new();
    let mut complete = true;
    for p in projects.iter().take(MAX_EVENTS) {
        if let Some((id, sha, t, bytes)) = crate::platform::cover_file(p).await {
            covers.insert(
                id,
                json!({ "sha256": sha, "type": t, "data": crate::site_share::b64(&bytes) }),
            );
        } else if p["cover"]["review"] == "passed" {
            complete = false;
        }
    }
    let mut r = Json(json!({ "ok": true, "covers_key": key, "covers": covers })).into_response();
    let cache = if complete && q.v.as_deref() == Some(key.as_str()) {
        "public, max-age=31536000, immutable"
    } else {
        "no-store"
    };
    r.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    r
}

pub fn routes() -> Router {
    catalog::routes()
        .route("/explore/bundle", get(bundle_handler))
        .route("/explore/covers", get(covers_handler))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn explore_batch_covers_key_follows_every_cover_change() {
        let a = vec![
            json!({"id":"aa","cover":{"review":"passed","sha256":"11"}}),
            json!({"id":"bb","cover":{"review":"pending","sha256":"22"}}),
        ];
        let b = vec![
            json!({"id":"aa","cover":{"review":"passed","sha256":"12"}}),
            json!({"id":"bb","cover":{"review":"pending","sha256":"22"}}),
        ];
        let c = vec![
            json!({"id":"aa","cover":{"review":"passed","sha256":"11"}}),
            json!({"id":"bb","cover":{"review":"passed","sha256":"22"}}),
        ];
        assert_ne!(covers_key(&a), covers_key(&b));
        assert_ne!(covers_key(&a), covers_key(&c));
        assert_eq!(covers_key(&a), covers_key(&a.clone()));
        for field in ["revision", "digest"] {
            let mut changed = a.clone();
            changed[0][field] = if field == "digest" {
                json!("abc")
            } else {
                json!(2)
            };
            assert_ne!(covers_key(&a), covers_key(&changed));
        }
        assert_eq!(covers_key(&a).len(), 24);
    }
}
