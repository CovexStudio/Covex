//! Opt-in metadata search across Studio listings. Never paginate the paid
//! card grid. Its live balances and placement order change between requests.
//! A cursor names an immutable ordering boundary in a specific public view.
use axum::{
    extract::DefaultBodyLimit,
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Extension, Json, Router,
};
use kaspa_addresses::{Address, Prefix};
use kaspa_wrpc_client::KaspaRpcClient;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    cmp::Reverse,
    collections::{BTreeMap, HashSet},
    path::Path,
    sync::{Arc, OnceLock, Weak},
    time::{Duration, Instant, SystemTime},
};
use tokio::sync::{Mutex, Semaphore};

use crate::{db::Db, platform, removed_pages, scale_cache};

const PAGE_SIZE: usize = 40;
const MAX_ROWS: usize = 50_000;
const INDEX_BUDGET: usize = 64 * 1024 * 1024;
const WAIT: Duration = Duration::from_secs(10);

pub(super) fn routes() -> Router {
    // POST keeps typed filters out of URLs and uses the existing per-IP
    // platform budget. No session, mutation, account lookup or saved ids.
    Router::new().route(
        "/platform/catalog",
        post(handle).layer(DefaultBodyLimit::max(2048)),
    )
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct Filters {
    #[serde(default)]
    q: String,
    #[serde(default)]
    creator: String,
    cursor: Option<String>,
}

impl Filters {
    fn validate(&self) -> Result<(), StatusCode> {
        if self.q.chars().count() > 96
            || self.q.chars().any(char::is_control)
            || self.creator.len() > 120
            || (!self.creator.is_empty()
                && !Address::try_from(self.creator.as_str())
                    .is_ok_and(|a| a.prefix == Prefix::Mainnet && a.to_string() == self.creator))
            || self
                .cursor
                .as_deref()
                .is_some_and(|c| c.len() > 150 || !c.is_ascii())
        {
            return Err(StatusCode::BAD_REQUEST);
        }
        Ok(())
    }
}

#[derive(Serialize)]
struct Listing {
    id: String,
    name: String,
    summary: String,
    creator: String,
    created_at: i64,
    #[serde(skip)]
    terms: String,
}

struct Index {
    rows: Vec<Listing>,
    digest: [u8; 32],
    // Reuse the exact parsed revision that produced these search results.
    // Never pin full site bodies or keep a retired store alive.
    projects: Weak<BTreeMap<String, Value>>,
    coins: Weak<BTreeMap<String, Value>>,
}

fn normalize(value: &str) -> String {
    value.to_lowercase().replace(['_', '-'], " ")
}

fn removed_ids(answer: &Value) -> Result<HashSet<String>, StatusCode> {
    // spent_non_studio excludes the signed Studio ids this index contains.
    // Always retain ALL reported exclusions, even on a partial non-Studio
    // answer. Only explicit evidence covering Studio permits a search.
    let complete = match answer.get("studio_complete") {
        Some(flag) => flag.as_bool() == Some(true),
        None => answer["complete"] == true,
    };
    if answer["success"] != true || !complete {
        return Err(StatusCode::SERVICE_UNAVAILABLE);
    }
    let mut ids = HashSet::new();
    for row in answer["removed"]
        .as_array()
        .ok_or(StatusCode::SERVICE_UNAVAILABLE)?
    {
        for id in row["ids"]
            .as_array()
            .ok_or(StatusCode::SERVICE_UNAVAILABLE)?
        {
            let id = id.as_str().ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
            ids.insert(id.split(':').next().unwrap_or("").to_ascii_lowercase());
        }
        if let Some(id) = row["id"].as_str() {
            ids.insert(id.to_ascii_lowercase());
        }
    }
    Ok(ids)
}

impl Index {
    // Look up a single event with the same ordering and exclusion rules as
    // search. The key must match a signed listing in this exact revision.
    fn card<T>(
        &self,
        id: &str,
        select: impl FnOnce(&Value, Option<&BTreeMap<String, Value>>) -> T,
    ) -> Result<T, StatusCode> {
        let map = self
            .projects
            .upgrade()
            .ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
        let p = map.get(id).ok_or(StatusCode::NOT_FOUND)?;
        let at = p["created_at"].as_i64().unwrap_or(0).max(0);
        let row = self.rows.binary_search_by(|row| {
            (Reverse(row.created_at), row.id.as_str()).cmp(&(Reverse(at), id))
        });
        if row.is_err()
            || p["id"] != id
            || !platform::listed_now(p)
            || !matches!(p["ui"]["version"].as_u64(), Some(1..=9_007_199_254_740_991))
        {
            return Err(StatusCode::NOT_FOUND);
        }
        Ok(select(p, self.coins.upgrade().as_deref()))
    }

    fn build(
        projects: &BTreeMap<String, Value>,
        removed: &HashSet<String>,
    ) -> Result<Self, StatusCode> {
        let mut rows = Vec::new();
        let mut bytes = 0usize;
        for (id, p) in projects {
            // BTreeMap keys are the project ids from the signed Studio path.
            if p["id"].as_str() != Some(id.as_str())
                || removed.contains(id)
                || !platform::listed_now(p)
            {
                continue;
            }
            let record = &p["record"];
            let name = platform::clean_text(&record["name"], 128);
            let summary = platform::clean_text(&record["summary"], 280);
            let creator = p["owner_address"].as_str().unwrap_or("").to_owned();
            let created_at = p["created_at"].as_i64().unwrap_or(0).max(0);
            let kind = &record["kind"];
            let terms = normalize(
                &[
                    &name[..],
                    &summary,
                    id,
                    &creator,
                    &platform::clean_text(&kind["title"], 128),
                    &platform::clean_text(&kind["slug"], 64),
                    &platform::clean_text(&record["description"], 280),
                ]
                .join(" "),
            );
            bytes += std::mem::size_of::<Listing>()
                + id.len()
                + name.len()
                + summary.len()
                + creator.len()
                + terms.len();
            if rows.len() == MAX_ROWS || bytes > INDEX_BUDGET {
                return Err(StatusCode::SERVICE_UNAVAILABLE);
            }
            rows.push(Listing {
                id: id.clone(),
                name,
                summary,
                creator,
                created_at,
                terms,
            });
        }
        rows.sort_unstable_by(|a, b| {
            b.created_at
                .cmp(&a.created_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        // Edits can change a match without changing creation time or even the
        // displayed fields. Include the normalized searchable text as well.
        let mut hash = Sha256::new();
        for row in &rows {
            hash.update(serde_json::to_vec(row).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?);
            hash.update(row.terms.as_bytes());
            hash.update([0]);
        }
        Ok(Self {
            rows,
            digest: hash.finalize().into(),
            projects: Weak::new(),
            coins: Weak::new(),
        })
    }

    fn page(&self, f: &Filters) -> Result<Value, StatusCode> {
        let query = normalize(f.q.trim());
        let words: Vec<&str> = query.split_whitespace().collect();
        let mut hash = Sha256::new();
        hash.update(self.digest);
        hash.update(query.as_bytes());
        hash.update([0]);
        hash.update(f.creator.as_bytes());
        let tag = hex::encode(hash.finalize());
        let matches = |row: &Listing| {
            (f.creator.is_empty() || f.creator == row.creator)
                && words.iter().all(|word| row.terms.contains(word))
        };
        let start = match &f.cursor {
            None => 0,
            Some(cursor) => {
                let mut fields = cursor.split('.');
                let prefix = fields.next().ok_or(StatusCode::BAD_REQUEST)?;
                let time = fields
                    .next()
                    .and_then(|v| v.parse::<i64>().ok())
                    .ok_or(StatusCode::BAD_REQUEST)?;
                let id = fields.next().ok_or(StatusCode::BAD_REQUEST)?;
                if fields.next().is_some()
                    || !platform::is_hex64(prefix)
                    || !platform::is_hex64(id)
                    || time < 0
                {
                    return Err(StatusCode::BAD_REQUEST);
                }
                if prefix != tag {
                    return Err(StatusCode::CONFLICT);
                }
                let pos = self
                    .rows
                    .binary_search_by(|row| {
                        (Reverse(row.created_at), row.id.as_str()).cmp(&(Reverse(time), id))
                    })
                    .map_err(|_| StatusCode::CONFLICT)?;
                if !matches(&self.rows[pos]) {
                    return Err(StatusCode::BAD_REQUEST);
                }
                pos
            }
        };
        let mut hits = self.rows[start..].iter().filter(|row| matches(row));
        let items: Vec<_> = hits.by_ref().take(PAGE_SIZE).collect();
        let next = hits
            .next()
            .map(|row| format!("{}.{}.{}", tag, row.created_at, row.id));
        Ok(json!({"ok":true,"version":1,"network":"mainnet","items":items,"next":next}))
    }
}

// Platform saves replace entire files atomically. Stat the two stores on
// warm reads instead of loading either file per search. A single shared
// snapshot also bounds the memory cost of arbitrary filter combinations.
#[derive(PartialEq, Eq)]
struct Revision {
    dir: String,
    projects: FileStamp,
    coins: Option<FileStamp>,
}
#[derive(PartialEq, Eq)]
struct FileStamp {
    len: u64,
    modified: SystemTime,
    #[cfg(unix)]
    inode: u64,
}
fn stamp(path: &Path) -> std::io::Result<FileStamp> {
    let m = path.metadata()?;
    Ok(FileStamp {
        len: m.len(),
        modified: m.modified()?,
        #[cfg(unix)]
        inode: std::os::unix::fs::MetadataExt::ino(&m),
    })
}
fn revision(dir: &str) -> Result<Revision, StatusCode> {
    let projects = stamp(&Path::new(dir).join("projects.json"))
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let coins = match stamp(&Path::new(dir).join("coins.json")) {
        Ok(s) => Some(s),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return Err(StatusCode::SERVICE_UNAVAILABLE),
    };
    Ok(Revision {
        dir: dir.to_owned(),
        projects,
        coins,
    })
}
struct Snapshot {
    revision: Revision,
    loaded: Instant,
    index: Arc<Index>,
}

fn checked_store(path: &str) -> Result<Arc<BTreeMap<String, Value>>, StatusCode> {
    let store = scale_cache::store(path);
    if store.is_empty() {
        let bytes = std::fs::read(path).map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        if !bytes
            .into_iter()
            .filter(|b| !b.is_ascii_whitespace())
            .eq(b"{}".iter().copied())
        {
            return Err(StatusCode::SERVICE_UNAVAILABLE);
        }
    }
    Ok(store)
}

async fn snapshot(db: Db, client: Arc<KaspaRpcClient>) -> Result<Arc<Index>, StatusCode> {
    static CACHE: OnceLock<Mutex<Option<Snapshot>>> = OnceLock::new();
    let mut slot = CACHE.get_or_init(|| Mutex::new(None)).lock().await;
    let dir = platform::data_dir();
    let current = revision(&dir)?;
    if let Some(hit) = &*slot {
        if hit.revision == current && hit.loaded.elapsed() < scale_cache::ANSWER_TTL {
            return Ok(hit.index.clone());
        }
    }
    let loaded = Instant::now();
    let removed = removed_ids(&removed_pages::shared_answer(db, client).await)?;
    let path = format!("{dir}/projects.json");
    let coin_path = current.coins.as_ref().map(|_| format!("{dir}/coins.json"));
    // A timed-out caller cannot cancel a blocking read. Never queue another
    // full index build while that work is still in flight.
    static BUILD: Semaphore = Semaphore::const_new(1);
    let building = BUILD
        .try_acquire()
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let index = tokio::task::spawn_blocking(move || {
        let _building = building;
        let projects = checked_store(&path)?;
        let coins = if let Some(path) = coin_path {
            // scale_cache::store represents parse failures as an empty map.
            // A damaged coin file must not revive a spent listing.
            Arc::downgrade(&checked_store(&path)?)
        } else {
            Weak::new()
        };
        let mut index = Index::build(&projects, &removed)?;
        index.projects = Arc::downgrade(&projects);
        index.coins = coins;
        Ok::<_, StatusCode>(index)
    })
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)??;
    if current != revision(&dir)? {
        return Err(StatusCode::CONFLICT);
    }
    let index = Arc::new(index);
    *slot = Some(Snapshot {
        revision: current,
        loaded,
        index: index.clone(),
    });
    Ok(index)
}

/// A preview must not bypass a creator hide, retirement or partial coverage.
/// Lookups share the search snapshot, including its revision checks and TTL.
pub(crate) async fn public_card<T>(
    db: Db,
    client: Arc<KaspaRpcClient>,
    id: &str,
    select: impl FnOnce(&Value, Option<&BTreeMap<String, Value>>) -> T,
) -> Result<T, StatusCode> {
    if !platform::is_hex64(id) {
        return Err(StatusCode::NOT_FOUND);
    }
    static ACTIVE: Semaphore = Semaphore::const_new(8);
    let _slot = ACTIVE
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let index = tokio::time::timeout(Duration::from_secs(5), snapshot(db, client))
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)??;
    index.card(id, select)
}

async fn search(
    db: Db,
    client: Arc<KaspaRpcClient>,
    filters: Filters,
) -> Result<Value, StatusCode> {
    filters.validate()?;
    static ACTIVE: Semaphore = Semaphore::const_new(8);
    let _permit = ACTIVE
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let index = snapshot(db, client).await?;
    tokio::task::spawn_blocking(move || index.page(&filters))
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
}
async fn handle(
    Extension(db): Extension<Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Json(filters): Json<Filters>,
) -> Response {
    match tokio::time::timeout(WAIT, search(db, client, filters))
        .await
        .unwrap_or(Err(StatusCode::SERVICE_UNAVAILABLE))
    {
        Ok(page) => super::no_store(page),
        Err(code) => (
            code,
            [(header::CACHE_CONTROL, "no-store")],
            Json(json!({
                "ok":false,"error":match code {
                    StatusCode::CONFLICT=>"catalog_changed",
                    StatusCode::BAD_REQUEST=>"invalid_filter",
                    _=>"catalog_unavailable",
                }
            })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use kaspa_addresses::Version;

    // Test-only identity, following the platform message fixtures. No wallet
    // calls, secret input, transaction signatures or broadcasts.
    pub(super) fn project(n: usize) -> Value {
        let id = format!("{n:064x}");
        let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &[19u8; 32]).unwrap();
        let pk = kp.x_only_public_key().0.serialize();
        let address = Address::new(Prefix::Mainnet, Version::PubKey, &pk).to_string();
        let record = json!({"name":format!("Fixture {n}"),"summary":"Two-player league","kind":{"title":"Blitz"},
            "contracts":[{"source":"private-to-this-fixture"}]});
        let digest = platform::sha256_hex(&serde_json::to_vec(&record).unwrap());
        let body = platform::write_message("project", &id, &digest, "fixture");
        let mut h = kaspa_hashes::PersonalMessageSigningHash::new();
        h.write(body.as_bytes());
        let sig = secp256k1::SECP256K1.sign_schnorr_no_aux_rand(
            &secp256k1::Message::from_digest(h.finalize().as_bytes()),
            &kp,
        );
        json!({"id":id,"record":record,"digest":digest,
            "ui":{"review":"passed","version":1},"created_at":1000+n/5,
            "owner_address":address,"owner_xonly":hex::encode(pk),"signed_message":body,"signature":hex::encode(sig.as_ref())})
    }

    pub(super) fn catalog(n: usize) -> BTreeMap<String, Value> {
        (1..=n).map(|i| (format!("{i:064x}"), project(i))).collect()
    }

    #[test]
    fn cursor_traverses_ties_beyond_two_hundred_without_gaps_or_duplicates() {
        let index = Index::build(&catalog(257), &HashSet::new()).unwrap();
        let mut query = Filters {
            q: "league BLITZ".into(),
            ..Default::default()
        };
        let mut ids = Vec::new();
        loop {
            let page = index.page(&query).unwrap();
            let items = page["items"].as_array().unwrap();
            assert!(items.len() <= PAGE_SIZE);
            for row in items {
                assert_eq!(row.as_object().unwrap().len(), 5);
                assert!(
                    row.get("record").is_none()
                        && row.get("signature").is_none()
                        && row.get("terms").is_none()
                );
                ids.push(row["id"].as_str().unwrap().to_string());
            }
            query.cursor = page["next"].as_str().map(String::from);
            if query.cursor.is_none() {
                break;
            }
        }
        let mut expected: Vec<usize> = (1..=257).collect();
        expected.sort_by_key(|i| (Reverse(i / 5), *i));
        assert_eq!(
            ids,
            expected
                .into_iter()
                .map(|n| format!("{n:064x}"))
                .collect::<Vec<_>>()
        );
    }

    #[test]
    fn rejects_cursor_reuse_after_insert_edit_retirement_or_filter_change() {
        let mut rows = catalog(43);
        let mut removed = HashSet::new();
        let snapshot = Index::build(&rows, &removed).unwrap();
        let cursor = snapshot.page(&Filters::default()).unwrap()["next"]
            .as_str()
            .map(String::from);
        let mut q = Filters {
            cursor,
            ..Default::default()
        };
        assert_eq!(
            snapshot.page(&q).unwrap()["items"]
                .as_array()
                .unwrap()
                .len(),
            3
        );
        q.q = "fixture".into();
        assert_eq!(snapshot.page(&q), Err(StatusCode::CONFLICT));
        q.q.clear();
        let changed = |rows: &BTreeMap<String, Value>, removed: &HashSet<String>| {
            assert_eq!(
                Index::build(rows, removed).unwrap().page(&q),
                Err(StatusCode::CONFLICT)
            );
        };
        let id = format!("{:064x}", 1);
        removed.insert(id.clone());
        changed(&rows, &removed);
        removed.clear();
        rows.get_mut(&id).unwrap()["record"]["summary"] = json!("Updated");
        changed(&rows, &removed);
        rows.insert(id, project(1));
        rows.insert(format!("{:064x}", 44), project(44));
        changed(&rows, &removed);
    }

    #[test]
    fn only_listed_studio_projects_and_complete_exclusions_are_eligible() {
        let mut rows = catalog(6);
        for (i, key, value) in [
            (1, "signature", json!("")),
            (2, "ui", json!({"review":"flagged","version":2})),
            (3, "creator_hidden", json!({})),
            (4, "ui", json!({"review":"passed"})),
        ] {
            rows.get_mut(&format!("{i:064x}")).unwrap()[key] = value;
        }
        let rejected = json!({"success":true,"complete":false,"removed":[]});
        assert_eq!(removed_ids(&rejected), Err(StatusCode::SERVICE_UNAVAILABLE));
        let removed = removed_ids(&json!({"success":true,"complete":true,
            "removed":[{"ids":[format!("{:064x}:1",5)]}]}))
        .unwrap();
        let index = Index::build(&rows, &removed).unwrap();
        assert_eq!(index.rows.len(), 1);
        assert_eq!(index.rows[0].id, format!("{:064x}", 6));
        let creator = index.rows[0].creator.clone();
        let f = Filters {
            creator,
            q: "TWO player".into(),
            ..Default::default()
        };
        f.validate().unwrap();
        assert_eq!(
            index.page(&f).unwrap()["items"].as_array().unwrap().len(),
            1
        );
    }

    #[test]
    fn cards_use_the_same_public_snapshot_and_fail_closed_when_evicted() {
        let mut data = catalog(8);
        for (i, key, value) in [
            (1, "signature", json!("")),
            (2, "ui", json!({"review":"flagged","version":2})),
            (3, "creator_hidden", json!({})),
            (4, "ui", json!({"review":"passed","version":0})),
            (5, "ui", json!({"review":"pending","version":3})),
            (6, "id", json!(format!("{:064x}", 7))),
            (8, "status", json!("closed")),
        ] {
            data.get_mut(&format!("{i:064x}")).unwrap()[key] = value;
        }
        let data = Arc::new(data);
        let mut index = Index::build(&data, &HashSet::from([format!("{:064x}", 7)])).unwrap();
        index.projects = Arc::downgrade(&data);
        for i in 1..=7 {
            assert_eq!(
                index.card(&format!("{i:064x}"), |_, _| ()),
                Err(StatusCode::NOT_FOUND)
            );
        }
        let closed = format!("{:064x}", 8);
        assert_eq!(
            index.card(&closed, |p, _| p["status"].clone()),
            Ok(json!("closed"))
        );
        drop(data);
        assert_eq!(
            index.card(&closed, |_, _| ()),
            Err(StatusCode::SERVICE_UNAVAILABLE)
        );
    }

    #[test]
    fn incomplete_other_lookups_never_relax_a_studio_exclusion() {
        let mut answer = json!({"success":true,"complete":false,"studio_complete":true,
            "removed":[{"id":"studio","ids":["coin"]},{"id":"earlier","ids":["other"]}]});
        let ids = removed_ids(&answer).unwrap();
        for id in ["studio", "coin", "earlier", "other"] {
            assert!(ids.contains(id));
        }
        answer["studio_complete"] = json!(false);
        assert!(removed_ids(&answer).is_err());
        answer["complete"] = json!(true);
        assert!(removed_ids(&answer).is_err());
        answer["studio_complete"] = json!(true);
        answer["removed"][0]["ids"][0] = Value::Null;
        assert!(removed_ids(&answer).is_err());
    }

    #[test]
    fn rejects_missing_or_damaged_exclusion_files() {
        let file = std::env::temp_dir().join(format!("catalog-{}", uuid::Uuid::new_v4()));
        let path = file.to_str().unwrap();
        assert!(checked_store(path).is_err());
        std::fs::write(path, "{broken").unwrap();
        assert!(checked_store(path).is_err());
        std::fs::write(path, "{ }\n").unwrap();
        assert!(checked_store(path).unwrap().is_empty());
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn bounds_requests_and_checks_cursor_shape() {
        assert!(serde_json::from_value::<Filters>(json!({"saved":["private"]})).is_err());
        for value in [
            json!({"creator":"wrong"}),
            json!({"q":"a".repeat(97)}),
            json!({"q":"bad\nline"}),
            json!({"cursor":"a".repeat(151)}),
        ] {
            let f: Filters = serde_json::from_value(value).unwrap();
            assert!(f.validate().is_err());
        }
        let index = Index::build(&BTreeMap::new(), &HashSet::new()).unwrap();
        assert_eq!(
            index.page(&Filters {
                cursor: Some("invalid".into()),
                ..Default::default()
            }),
            Err(StatusCode::BAD_REQUEST)
        );
    }
}
