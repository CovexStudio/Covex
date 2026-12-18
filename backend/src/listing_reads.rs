//! Per-router coalescing for public discovery only. No account data, spend
//! decisions, signing requests, searches or continuation pages enter this map.
use axum::{
    body::Bytes,
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::{
    sync::{OnceCell, Semaphore},
    time::{timeout, Instant},
};

const WINDOW: Duration = Duration::from_millis(750);
const MAX_PAGES: usize = 16;
const MAX_PAGE_BYTES: usize = 768 * 1024;
const ACTIVE: usize = 8; // reserve capacity in the 16-connection pool for other work
const WAITING: usize = 128;

#[derive(Debug, PartialEq, Eq, Hash)]
enum Key {
    Feed(bool, u16),
    Contracts(bool, u16, bool, String, String, String),
}

fn key(feed: bool, params: &HashMap<String, String>) -> Option<Key> {
    let get = |k: &str| params.get(k).map(String::as_str);
    let network = match get("network") {
        None => false,
        Some("mainnet") => true,
        _ => return None,
    };
    let limit = match get("limit") {
        Some(s) => s.parse::<u16>().ok()?,
        None if feed => 30,
        None => 60,
    };
    if !(1..=100).contains(&limit) || !matches!(get("offset"), None | Some("0")) {
        return None;
    }
    if feed {
        return params
            .keys()
            .all(|k| matches!(k.as_str(), "network" | "limit" | "offset"))
            .then_some(Key::Feed(network, limit));
    }
    if !params.keys().all(|k| {
        matches!(
            k.as_str(),
            "network" | "limit" | "offset" | "include_raw" | "sort" | "state" | "class"
        )
    }) {
        return None;
    }
    let sort = get("sort").unwrap_or("tier");
    let state = get("state").unwrap_or("active");
    let class = get("class").unwrap_or("all");
    if !matches!(sort, "tier" | "tvl" | "oldest" | "newest")
        || !matches!(state, "active" | "funded" | "spent" | "unverified" | "all")
        || !matches!(class, "all" | "indexed" | "interactive")
    {
        return None;
    }
    Some(Key::Contracts(
        network,
        limit,
        get("include_raw") == Some("1"),
        sort.into(),
        state.into(),
        class.into(),
    ))
}

struct Page {
    status: StatusCode,
    body: Bytes,
    expires: Instant,
}
impl Page {
    fn response(&self) -> Response {
        (
            self.status,
            [(header::CONTENT_TYPE, "application/json")],
            self.body.clone(),
        )
            .into_response()
    }
}
type Cell = Arc<OnceCell<Page>>;

pub struct Listings {
    pages: Mutex<HashMap<Key, Cell>>,
    admitted: Semaphore,
    active: Semaphore,
}

fn busy() -> Response {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        [(header::RETRY_AFTER, "2")],
        Json(json!({"error":"Discovery is busy. Please retry in a few seconds."})),
    )
        .into_response()
}

impl Default for Listings {
    fn default() -> Self {
        Self {
            pages: Mutex::default(),
            admitted: Semaphore::new(ACTIVE + WAITING),
            active: Semaphore::new(ACTIVE),
        }
    }
}

impl Listings {
    fn cell(&self, key: Key) -> Option<Cell> {
        let mut pages = self.pages.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        // An abandoned initializer leaves an empty cell. Drop it once its
        // final caller disappears. A remaining waiter takes over automatically.
        pages.retain(|_, c| match c.get() {
            None => Arc::strong_count(c) > 1,
            Some(p) => now < p.expires,
        });
        if let Some(cell) = pages.get(&key) {
            return Some(cell.clone());
        }
        if pages.len() >= MAX_PAGES {
            return None;
        }
        Some(pages.entry(key).or_default().clone())
    }

    pub async fn read(
        &self,
        feed: bool,
        params: &HashMap<String, String>,
        read: impl Future<Output = Json<Value>>,
    ) -> Response {
        let cell = key(feed, params)
            .and_then(|k| self.cell(k))
            .unwrap_or_default();
        let page = timeout(
            Duration::from_secs(13),
            cell.get_or_try_init(|| async {
                let _slot = self.admitted.try_acquire().map_err(|_| ())?;
                let _permit = timeout(Duration::from_secs(2), self.active.acquire())
                    .await
                    .map_err(|_| ())?
                    .map_err(|_| ())?;
                let start = Instant::now();
                let Json(value) = timeout(Duration::from_secs(10), read)
                    .await
                    .map_err(|_| ())?;
                let status = match value.get("error") {
                    None => StatusCode::OK,
                    Some(_) if value["ok"] == false => StatusCode::OK, // historical network refusal
                    Some(_) if value["invalid_query"] == true => StatusCode::BAD_REQUEST,
                    _ => StatusCode::SERVICE_UNAVAILABLE,
                };
                let body = Bytes::from(serde_json::to_vec(&value).map_err(|_| ())?);
                let reuse = value.get("error").is_none()
                    && body.len() <= MAX_PAGE_BYTES
                    && (feed
                        || (value["stats"].is_object() && !value["stats"]["indexed"].is_null()));
                Ok::<_, ()>(Page {
                    status,
                    body,
                    expires: if reuse { start + WINDOW } else { start },
                })
            }),
        )
        .await;
        match page {
            Ok(Ok(p)) => p.response(),
            _ => busy(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn params(items: &[(&str, &str)]) -> HashMap<String, String> {
        items
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    #[test]
    fn only_first_public_pages_share_and_every_filter_partitions() {
        let first = params(&[
            ("network", "mainnet"),
            ("limit", "100"),
            ("state", "funded"),
        ]);
        let base = key(false, &first);
        assert!(base.is_some());
        for (k, v) in [
            ("sort", "tvl"),
            ("state", "spent"),
            ("class", "interactive"),
            ("include_raw", "1"),
            ("limit", "29"),
        ] {
            let mut query = first.clone();
            query.insert(k.into(), v.into());
            assert_ne!(base, key(false, &query));
        }
        assert_eq!(
            key(false, &params(&[("limit", "60"), ("offset", "0")])),
            key(false, &params(&[]))
        );
        assert_ne!(
            key(false, &params(&[])),
            key(false, &params(&[("network", "mainnet")]))
        );
        for pair in [
            ("address", "address"),
            ("creator", "creator"),
            ("q", "query"),
            ("offset", "1"),
            ("before_id", "1"),
            ("limit", "200"),
            ("network", "testnet-10"),
            ("unknown", "value"),
        ] {
            assert_eq!(key(false, &params(&[pair])), None);
            assert_eq!(key(true, &params(&[pair])), None);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn concurrent_callers_share_until_deadline_measured_from_start() {
        let pages = Arc::new(Listings::default());
        let calls = Arc::new(AtomicUsize::new(0));
        let mut tasks = tokio::task::JoinSet::new();
        for _ in 0..96 {
            let pages = pages.clone();
            let calls = calls.clone();
            tasks.spawn(async move {
                pages
                    .read(true, &params(&[]), async {
                        calls.fetch_add(1, Ordering::SeqCst);
                        tokio::time::sleep(Duration::from_millis(100)).await;
                        Json(json!({"events": []}))
                    })
                    .await
                    .status()
            });
        }
        while let Some(status) = tasks.join_next().await {
            assert_eq!(status.unwrap(), StatusCode::OK);
        }
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        tokio::time::advance(WINDOW - Duration::from_millis(100)).await;
        pages
            .read(true, &params(&[]), async {
                calls.fetch_add(1, Ordering::SeqCst);
                Json(json!({}))
            })
            .await;
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn errors_oversize_and_degraded_stats_never_replace_a_fresh_read() {
        let pages = Listings::default();
        for value in [
            json!({"error":"transient"}),
            json!({"stats":null}),
            json!({"stats":{"indexed":0},"large":"z".repeat(MAX_PAGE_BYTES)}),
        ] {
            let expected = if value.get("error").is_some() {
                StatusCode::SERVICE_UNAVAILABLE
            } else {
                StatusCode::OK
            };
            let response = pages.read(false, &params(&[]), async { Json(value) }).await;
            assert_eq!(response.status(), expected);
            assert!(pages
                .cell(key(false, &params(&[])).unwrap())
                .unwrap()
                .get()
                .is_none());
        }
    }

    #[tokio::test(start_paused = true)]
    async fn saturated_queue_and_timeouts_return_retriable_errors_and_release_permits() {
        let pages = Listings::default();
        let held = pages
            .admitted
            .acquire_many((ACTIVE + WAITING) as u32)
            .await
            .unwrap();
        let response = pages
            .read(true, &params(&[]), async { panic!("saturated") })
            .await;
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.headers()[header::RETRY_AFTER], "2");
        drop(held);
        let held = pages.active.acquire_many(ACTIVE as u32).await.unwrap();
        let response = pages
            .read(true, &params(&[]), async { panic!("busy") })
            .await;
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        drop(held);
        let response = pages.read(true, &params(&[]), std::future::pending()).await;
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(pages.active.available_permits(), ACTIVE);
        assert_eq!(pages.admitted.available_permits(), ACTIVE + WAITING);
    }

    #[tokio::test]
    async fn aborted_initializer_is_recoverable_and_router_bound_is_hard() {
        let pages = Arc::new(Listings::default());
        let waiting = pages.clone();
        let task = tokio::spawn(async move {
            waiting
                .read(true, &params(&[]), std::future::pending())
                .await
        });
        tokio::task::yield_now().await;
        task.abort();
        assert!(task.await.unwrap_err().is_cancelled());
        for i in 1..=50 {
            let response = pages
                .read(true, &params(&[("limit", &i.to_string())]), async {
                    Json(json!({"events":[]}))
                })
                .await;
            assert_eq!(response.status(), StatusCode::OK);
        }
        assert!(pages.pages.lock().unwrap().len() <= MAX_PAGES);
    }
}
