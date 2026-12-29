//! Covex events must take hundreds of people at once.
//!
//! Short shared caches, so a crowd collapses onto one node read per address and one store parse
//! per write, instead of one of each per visitor:
//! - utxos: one Kaspa node read per address, shared by every request that asks within
//!   UTXO_TTL (1.5 s). Requests that arrive while a read is running wait for that read (single
//!   flight). A failed read is never kept, the next request asks the node again.
//! - answer: a whole JSON answer (removed pages, the spent event list) shared for ANSWER_TTL (4 s),
//!   with the same single flight. Spending is final on chain, so a 4 s old spent list never shows
//!   an event that is gone for longer than that, and never hides one that holds KAS.
//! - store: a platform store file (projects.json, coins.json) parsed once per change of its
//!   bytes, so a new publish or coin is seen on the very next request.
//!   Answers are keyed by the hash of the store files they are built from, so they never outlive
//!   a write either.
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const UTXO_TTL: Duration = Duration::from_millis(1500);
pub const ANSWER_TTL: Duration = Duration::from_secs(4);
const MAX_KEYS: usize = 4096;

/// One node observation, shared between game tables and project details.
/// Keep timing tied to the exact outpoint. Callers must never substitute
/// timing from a different payment at the same address.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ObservedUtxo {
    pub tx_id: String,
    pub index: u32,
    pub amount: u64,
    pub block_daa_score: u64,
    pub p2sh_hash: Option<[u8; 32]>,
}
impl From<kaspa_rpc_core::RpcUtxosByAddressesEntry> for ObservedUtxo {
    fn from(entry: kaspa_rpc_core::RpcUtxosByAddressesEntry) -> Self {
        let spk = &entry.utxo_entry.script_public_key;
        let script = spk.script();
        let p2sh_hash = match script {
            [0xaa, 0x20, hash @ .., 0x87] if spk.version() == 0 => hash.try_into().ok(),
            _ => None,
        };
        Self {
            tx_id: entry
                .outpoint
                .transaction_id
                .to_string()
                .to_ascii_lowercase(),
            index: entry.outpoint.index,
            amount: entry.utxo_entry.amount,
            block_daa_score: entry.utxo_entry.block_daa_score,
            p2sh_hash,
        }
    }
}

pub type Utxos = Arc<[ObservedUtxo]>;
type Cell<T> = Arc<tokio::sync::OnceCell<Result<(Instant, u64, T), String>>>;

/// Bumped on every platform store write (a new coin hint, a publish): every cached read made
/// before it is read again, so a move or an entry shows on the next request, not 1.5 s later.
static GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
pub fn bump() {
    GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
}
fn gen() -> u64 {
    GEN.load(std::sync::atomic::Ordering::SeqCst)
}
type CellMap<T> = Mutex<HashMap<String, Cell<T>>>;

fn fresh<T>(c: &Cell<T>, ttl: Duration) -> bool {
    match c.get() {
        None => true, // a read is running: wait for it
        Some(Ok((at, g, _))) => at.elapsed() < ttl && *g == gen(),
        Some(Err(_)) => false,
    }
}

async fn shared<T, F, Fut>(
    map: &'static CellMap<T>,
    key: &str,
    ttl: Duration,
    fetch: F,
) -> Result<T, String>
where
    T: Clone,
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<T, String>>,
{
    let cell = {
        let mut m = map.lock().unwrap_or_else(|e| e.into_inner());
        if m.len() >= MAX_KEYS && !m.contains_key(key) {
            // Drop expired or abandoned reads first. A cancelled initializer
            // can leave an empty OnceCell with no callers.
            m.retain(|_, cell| {
                Arc::strong_count(cell) > 1 || (cell.get().is_some() && fresh(cell, ttl))
            });
            if m.len() >= MAX_KEYS {
                let oldest = m
                    .iter()
                    .filter(|(_, c)| Arc::strong_count(c) == 1)
                    .filter_map(|(k, c)| Some((k, c.get()?.as_ref().ok()?.0)))
                    .min_by_key(|(_, at)| *at)
                    .map(|(k, _)| k.clone());
                let Some(expired) = oldest else {
                    return Err("The shared read queue is full. Retry shortly.".into());
                };
                m.remove(&expired);
            }
        }
        match m.get(key) {
            Some(c) if fresh(c, ttl) => c.clone(),
            _ => {
                let c: Cell<T> = Arc::new(tokio::sync::OnceCell::new());
                m.insert(key.to_string(), c.clone());
                c
            }
        }
    };
    let got = cell
        .get_or_init(|| async move {
            let g = gen();
            fetch().await.map(|v| (Instant::now(), g, v))
        })
        .await;
    got.as_ref()
        .map(|(_, _, v)| v.clone())
        .map_err(|e| e.clone())
}

fn utxo_map() -> &'static CellMap<Utxos> {
    static M: OnceLock<CellMap<Utxos>> = OnceLock::new();
    M.get_or_init(|| Mutex::new(HashMap::new()))
}

/// One node read per address per UTXO_TTL, shared by everyone who asks.
pub async fn utxos<F, Fut>(address: &str, fetch: F) -> Result<Utxos, String>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<Utxos, String>>,
{
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(32);
    shared(utxo_map(), address, UTXO_TTL, || async {
        let _slot = tokio::time::timeout(Duration::from_secs(2), SLOTS.acquire())
            .await
            .map_err(|_| "The node read queue is busy. Retry shortly.".to_string())?
            .map_err(|_| "The node reader is shutting down.".to_string())?;
        fetch().await
    })
    .await
}

fn answer_map() -> &'static CellMap<Value> {
    static M: OnceLock<CellMap<Value>> = OnceLock::new();
    M.get_or_init(|| Mutex::new(HashMap::new()))
}

/// One computation of a public JSON answer per ANSWER_TTL, shared by everyone who asks.
pub async fn answer<F, Fut>(key: &str, compute: F) -> Value
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Value>,
{
    shared(answer_map(), key, ANSWER_TTL, || async move {
        Ok::<Value, String>(compute().await)
    })
    .await
    .unwrap_or(Value::Null)
}

type StoreMap = Mutex<HashMap<String, (u64, Arc<BTreeMap<String, Value>>)>>;

fn store_map() -> &'static StoreMap {
    static M: OnceLock<StoreMap> = OnceLock::new();
    M.get_or_init(|| Mutex::new(HashMap::new()))
}

fn hash_of(b: &[u8]) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    b.hash(&mut h);
    h.finish()
}

/// The parsed store file, shared until its bytes change (the file is read and hashed on every
/// call, which is cheap; only the parse is shared). A missing or unreadable file is an empty map.
pub fn store(path: &str) -> Arc<BTreeMap<String, Value>> {
    store_with_hash(path).1
}

/// The store and the hash of its bytes, for keys of answers built from it.
pub fn store_with_hash(path: &str) -> (u64, Arc<BTreeMap<String, Value>>) {
    let Ok(bytes) = std::fs::read(path) else {
        return (0, Arc::new(BTreeMap::new()));
    };
    let h = hash_of(&bytes);
    if let Some((s, v)) = store_map()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(path)
    {
        if *s == h {
            return (h, v.clone());
        }
    }
    let Ok(map) = serde_json::from_slice::<BTreeMap<String, Value>>(&bytes) else {
        return (h, Arc::new(BTreeMap::new()));
    };
    let v = Arc::new(map);
    let mut m = store_map().lock().unwrap_or_else(|e| e.into_inner());
    if m.len() > 64 {
        m.clear();
    }
    m.insert(path.to_string(), (h, v.clone()));
    (h, v)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[tokio::test]
    async fn crowd_a_crowd_shares_one_node_read_per_address() {
        static READS: AtomicUsize = AtomicUsize::new(0);
        let mut all = Vec::new();
        for _ in 0..300 {
            all.push(tokio::spawn(utxos("kaspa:scale-test-a", || async {
                READS.fetch_add(1, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(50)).await;
                Ok(Arc::from([ObservedUtxo {
                    tx_id: "ab".into(),
                    index: 0,
                    amount: 5,
                    block_daa_score: 9,
                    p2sh_hash: None,
                }]))
            })));
        }
        let mut got = Vec::new();
        for h in all {
            got.push(h.await.unwrap());
        }
        assert!(got.iter().all(|g| g.as_ref().unwrap().as_ref()
            == [ObservedUtxo {
                tx_id: "ab".into(),
                index: 0,
                amount: 5,
                block_daa_score: 9,
                p2sh_hash: None
            }]));
        assert_eq!(
            READS.load(Ordering::SeqCst),
            1,
            "300 requests at once made one node read"
        );
    }

    #[tokio::test]
    async fn crowd_a_failed_read_is_never_kept() {
        static READS: AtomicUsize = AtomicUsize::new(0);
        let r1 = utxos("kaspa:scale-test-b", || async {
            READS.fetch_add(1, Ordering::SeqCst);
            Err("node down".to_string())
        })
        .await;
        assert!(r1.is_err());
        let r2 = utxos("kaspa:scale-test-b", || async {
            READS.fetch_add(1, Ordering::SeqCst);
            Ok(Arc::from([]))
        })
        .await;
        assert!(r2.is_ok());
        assert_eq!(
            READS.load(Ordering::SeqCst),
            2,
            "the read after a failure asks the node again"
        );
    }

    #[tokio::test]
    async fn crowd_an_answer_expires_after_its_ttl() {
        static RUNS: AtomicUsize = AtomicUsize::new(0);
        let a = answer("scale-test-c", || async {
            RUNS.fetch_add(1, Ordering::SeqCst);
            serde_json::json!(1)
        })
        .await;
        let b = answer("scale-test-c", || async {
            RUNS.fetch_add(1, Ordering::SeqCst);
            serde_json::json!(2)
        })
        .await;
        assert_eq!((a, b), (serde_json::json!(1), serde_json::json!(1)));
        assert_eq!(RUNS.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn crowd_a_store_write_makes_the_next_read_fresh() {
        static READS: AtomicUsize = AtomicUsize::new(0);
        let f = || async {
            READS.fetch_add(1, Ordering::SeqCst);
            Ok(Arc::from([]))
        };
        utxos("kaspa:scale-test-d", f).await.unwrap();
        utxos("kaspa:scale-test-d", f).await.unwrap();
        assert_eq!(READS.load(Ordering::SeqCst), 1);
        bump();
        utxos("kaspa:scale-test-d", f).await.unwrap();
        assert_eq!(
            READS.load(Ordering::SeqCst),
            2,
            "a new coin hint makes the next read ask the node"
        );
    }

    #[test]
    fn crowd_a_store_write_is_seen_on_the_next_read() {
        let dir = std::env::temp_dir().join(format!("covex-scale-store-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("projects.json");
        let ps = p.to_str().unwrap().to_string();
        std::fs::write(&p, br#"{"a":1}"#).unwrap();
        assert_eq!(store(&ps).len(), 1);
        let tmp = dir.join("projects.json.tmp");
        std::fs::write(&tmp, br#"{"a":1,"b":2}"#).unwrap();
        std::fs::rename(&tmp, &p).unwrap();
        assert_eq!(
            store(&ps).len(),
            2,
            "a write through rename is seen at once"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
