//! Unspent child coins of an event.
//!
//! A child coin carries one of the event's covenant ids but is not a coin Covex follows on its own:
//! a raffle ticket stub, a deposit in an entry coin, a coin of a companion contract. They hold KAS
//! of the event until the covenant spends them, so the event's locked figure counts them.
//!
//! Read only and informational. Nothing here settles, lists or hides an event:
//! - candidates come from the event's history (site_history: the transactions that spent or made
//!   its coins) and from the transactions that made the coins Covex follows today (api.kaspa.org,
//!   shared accepted documents with contract membership checked per event);
//! - a candidate counts only while the Covex node lists it unspent, with the node's amount;
//! - the answer is cached for FRESH_SECS per event and kept on disk, and a failed read keeps the
//!   last good answer, so a figure never drops back to the old number because of a busy moment.
//!
//! Known gap: a child coin made by a transaction that spends only child coins (never a followed
//! coin) is not in the history, so it is not counted. No live event does that today.
use crate::platform::{Coin, PlatformChain};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

pub const FRESH_SECS: i64 = 45;
const MAX_ADDRS: usize = 64;
const MAX_HEAD_READS: usize = 24;
const MAX_CACHED_HEADS: usize = 256;
const COMPUTE_TIMEOUT: Duration = Duration::from_secs(12);

#[derive(Clone, Debug, PartialEq)]
pub struct Child {
    pub txid: String,
    pub index: u32,
    pub address: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Answer {
    pub at: i64,
    pub sompi: u64,
    /// (txid, index, address, sompi) of every unspent child coin, as the node lists it.
    pub coins: Vec<(String, u32, String, u64)>,
    /// false while the event's history is still being read: the figure may grow once it is.
    pub complete: bool,
}

impl Answer {
    pub fn to_json(&self) -> Value {
        json!({
            "sompi": self.sompi.to_string(),
            "count": self.coins.len(),
            "complete": self.complete,
            "checked_at": self.at,
            "coins": self.coins.iter().map(|(t, i, a, v)| json!({ "txid": t, "index": i, "address": a, "value": v })).collect::<Vec<_>>(),
        })
    }
    fn from_json(v: &Value) -> Option<Answer> {
        let coins = v["coins"]
            .as_array()?
            .iter()
            .filter_map(|c| {
                Some((
                    c["txid"].as_str()?.to_string(),
                    c["index"].as_u64()? as u32,
                    c["address"].as_str()?.to_string(),
                    c["value"].as_u64()?,
                ))
            })
            .collect();
        Some(Answer {
            at: v["checked_at"].as_i64()?,
            sompi: v["sompi"].as_str()?.parse().ok()?,
            coins,
            complete: v["complete"].as_bool().unwrap_or(false),
        })
    }
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Child coin candidates in history entries (the site_history entry shape): outputs that carry one
/// of the event's covenant ids, are not a coin of one of the event's own contracts and are not a
/// coin Covex follows.
pub fn candidates(
    cids: &HashSet<String>,
    followed: &HashSet<(String, u32)>,
    entries: &[Value],
) -> Vec<Child> {
    let mut out: Vec<Child> = vec![];
    for e in entries {
        if e["lineage_complete"] == false {
            continue;
        }
        let Some(txid) = e["txid"].as_str().map(|s| s.to_ascii_lowercase()) else {
            continue;
        };
        if !crate::platform::is_hex64(&txid) {
            continue;
        }
        for o in e["outputs"].as_array().map(|v| v.as_slice()).unwrap_or(&[]) {
            let cid = o["covenant_id"]
                .as_str()
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            if o["event"] == false || cid.is_empty() || !cids.contains(&cid) {
                continue;
            }
            if o["contract"]
                .as_str()
                .map(|s| !s.is_empty())
                .unwrap_or(false)
            {
                continue;
            }
            let (Some(index), Some(address)) = (o["index"].as_u64(), o["address"].as_str()) else {
                continue;
            };
            let Ok(index) = u32::try_from(index) else {
                continue;
            };
            if followed.contains(&(txid.clone(), index))
                || out.iter().any(|c| c.txid == txid && c.index == index)
            {
                continue;
            }
            out.push(Child {
                txid: txid.clone(),
                index,
                address: address.to_string(),
            });
        }
    }
    out
}

/// Which candidates the node lists unspent, with the node's amount. Err when any address read
/// fails, so a partial answer never replaces a good one.
pub async fn unspent_of(
    chain: &dyn PlatformChain,
    kids: &[Child],
) -> Result<Vec<(String, u32, String, u64)>, String> {
    let mut by_addr: BTreeMap<String, Vec<Coin>> = BTreeMap::new();
    for k in kids {
        if by_addr.contains_key(&k.address) {
            continue;
        }
        if by_addr.len() >= MAX_ADDRS {
            return Err("too many child addresses".into());
        }
        let u = chain.utxos(&k.address).await?;
        by_addr.insert(k.address.clone(), u);
    }
    let mut out = vec![];
    for k in kids {
        if let Some(c) = by_addr.get(&k.address).and_then(|u| {
            u.iter()
                .find(|x| x.tx_id.eq_ignore_ascii_case(&k.txid) && x.index == k.index)
        }) {
            out.push((k.txid.clone(), k.index, k.address.clone(), c.amount));
        }
    }
    out.sort();
    Ok(out)
}

// ── caches ──────────────────────────────────────────────────────────────────
fn answers() -> &'static Mutex<HashMap<String, Answer>> {
    static A: OnceLock<Mutex<HashMap<String, Answer>>> = OnceLock::new();
    A.get_or_init(|| {
        let mut m = HashMap::new();
        if let Some(v) = std::fs::read(file())
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        {
            if let Some(o) = v.as_object() {
                for (k, a) in o {
                    if let Some(a) = cached_answer(a) {
                        m.insert(k.clone(), a);
                    }
                }
            }
        }
        Mutex::new(m)
    })
}
fn file() -> String {
    format!("{}/child_locked.json", crate::platform::data_dir())
}
// Earlier totals could incorporate another event's contract classification.
// Invalidate only the derived cache. The public response shape stays unchanged.
fn cached_answer(value: &Value) -> Option<Answer> {
    if value["classification"] != 2 {
        return None;
    }
    Answer::from_json(value)
}

fn persist(m: &HashMap<String, Answer>) {
    let v: serde_json::Map<String, Value> = m
        .iter()
        .map(|(k, a)| {
            let mut value = a.to_json();
            value["classification"] = json!(2);
            (k.clone(), value)
        })
        .collect();
    let tmp = format!("{}.tmp", file());
    if std::fs::write(
        &tmp,
        serde_json::to_vec(&Value::Object(v)).unwrap_or_default(),
    )
    .is_ok()
    {
        let _ = std::fs::rename(&tmp, file());
    }
}
/// A transaction can spend coins from multiple projects. Cache only the
/// accepted source document. Its decoded contracts belong to a single read.
fn heads() -> &'static Mutex<HashMap<String, Arc<Value>>> {
    static H: OnceLock<Mutex<HashMap<String, Arc<Value>>>> = OnceLock::new();
    H.get_or_init(|| Mutex::new(HashMap::new()))
}
fn gate(pid: &str) -> Arc<tokio::sync::Mutex<()>> {
    static G: OnceLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> = OnceLock::new();
    G.get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(pid.to_string())
        .or_default()
        .clone()
}

/// The transactions that made the coins Covex follows now, as history entries. Missing ones are
/// read once from api.kaspa.org. Err when a needed read fails.
async fn head_entries(
    p: &Value,
    rows: &[Value],
    cids: &HashSet<String>,
    known: &HashSet<String>,
) -> Result<Vec<Value>, String> {
    let client = crate::payer_resolver::client();
    let base = crate::payer_resolver::base_url();
    head_entries_with(p, rows, cids, known, |t| {
        let url = format!(
            "{base}/transactions/{t}?inputs=true&outputs=true&resolve_previous_outpoints=light"
        );
        let request = client.get(&url).header("accept", "application/json");
        async move {
            let r = request.send().await.map_err(|e| e.to_string())?;
            if !r.status().is_success() {
                return Err(format!("status {}", r.status()));
            }
            r.json().await.map_err(|e| e.to_string())
        }
    })
    .await
}

async fn head_entries_with<F: std::future::Future<Output = Result<Value, String>>>(
    p: &Value,
    rows: &[Value],
    cids: &HashSet<String>,
    known: &HashSet<String>,
    mut fetch: impl FnMut(String) -> F,
) -> Result<Vec<Value>, String> {
    let mut out = vec![];
    let mut reads = 0usize;
    let mut want: Vec<String> = rows
        .iter()
        .filter_map(|c| c["txid"].as_str().map(|s| s.to_ascii_lowercase()))
        .filter(|t| !known.contains(t))
        .collect();
    want.sort();
    want.dedup();
    for t in want {
        if !crate::platform::is_hex64(&t) {
            return Err("invalid head transaction ID".into());
        }
        let cached = heads()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&t)
            .cloned();
        let fresh = cached.is_none();
        let doc = if let Some(doc) = cached {
            doc
        } else {
            reads += 1;
            if reads > MAX_HEAD_READS {
                return Err("too many head reads".into());
            }
            Arc::new(fetch(t.clone()).await?)
        };
        if doc["transaction_id"]
            .as_str()
            .map(|s| !s.eq_ignore_ascii_case(&t))
            .unwrap_or(true)
            || doc["is_accepted"].as_bool() != Some(true)
        {
            return Err("head transaction not readable yet".into());
        }
        let (Some(e), _) = crate::site_history::build_entry_with_coins(p, &doc, None, cids, rows)
        else {
            return Err("unreadable head transaction".into());
        };
        if e["lineage_complete"] == false || crate::site_history::incomplete_amounts(&e) {
            return Err("incomplete head transaction evidence".into());
        }
        if fresh {
            let mut cache = heads().lock().unwrap_or_else(|e| e.into_inner());
            if cache.len() >= MAX_CACHED_HEADS {
                if let Some(old) = cache.keys().next().cloned() {
                    cache.remove(&old);
                }
            }
            cache.insert(t, doc);
        }
        out.push(e);
    }
    Ok(out)
}

async fn compute(chain: &dyn PlatformChain, p: &Value, pid: &str) -> Result<Answer, String> {
    let rows = crate::platform::event_coin_rows(pid);
    let cids: HashSet<String> = rows
        .iter()
        .filter_map(|c| c["covenant_id"].as_str().map(|s| s.to_ascii_lowercase()))
        .filter(|s| !s.is_empty())
        .collect();
    if cids.is_empty() {
        return Ok(Answer {
            at: now(),
            sompi: 0,
            coins: vec![],
            complete: true,
        });
    }
    let followed: HashSet<(String, u32)> = rows
        .iter()
        .filter_map(|c| {
            Some((
                c["txid"].as_str()?.to_ascii_lowercase(),
                u32::try_from(c["index"].as_u64()?).ok()?,
            ))
        })
        .collect();
    let (mut entries, indexing) = crate::site_history::entries_for_children(pid);
    if entries.iter().any(|e| e["lineage_complete"] == false) {
        return Err("unresolved child coin lineage".into());
    }
    let known: HashSet<String> = entries
        .iter()
        .filter_map(|e| e["txid"].as_str().map(|s| s.to_ascii_lowercase()))
        .collect();
    entries.extend(head_entries(p, &rows, &cids, &known).await?);
    let kids = candidates(&cids, &followed, &entries);
    let coins = unspent_of(chain, &kids).await?;
    let sompi = coins
        .iter()
        .try_fold(0u64, |sum, c| sum.checked_add(c.3))
        .ok_or("child coin sum overflow")?;
    Ok(Answer {
        at: now(),
        sompi,
        coins,
        complete: !indexing,
    })
}

/// The event's unspent child coins: cached when fresh, else read again; a failed or slow read
/// answers the last good answer (or None when there never was one).
pub async fn read(chain: &dyn PlatformChain, p: &Value) -> Option<Answer> {
    let pid = p["id"].as_str()?.to_string();
    let cached = |pid: &str| {
        answers()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(pid)
            .cloned()
    };
    if let Some(a) = cached(&pid).filter(|a| now() - a.at < FRESH_SECS) {
        return Some(a);
    }
    let g = gate(&pid);
    let _held = g.lock().await;
    if let Some(a) = cached(&pid).filter(|a| now() - a.at < FRESH_SECS) {
        return Some(a);
    }
    match tokio::time::timeout(COMPUTE_TIMEOUT, compute(chain, p, &pid)).await {
        Ok(Ok(a)) => {
            let mut m = answers().lock().unwrap_or_else(|e| e.into_inner());
            m.insert(pid.clone(), a.clone());
            persist(&m);
            Some(a)
        }
        _ => cached(&pid),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::BoxFut;

    struct Node(HashMap<String, Result<Vec<Coin>, String>>);
    impl PlatformChain for Node {
        fn utxos<'a>(&'a self, a: &'a str) -> BoxFut<'a, Result<Vec<Coin>, String>> {
            Box::pin(async move { self.0.get(a).cloned().unwrap_or(Ok(vec![])) })
        }
        fn covenant_ids<'a>(
            &'a self,
            _a: &'a str,
        ) -> BoxFut<'a, Option<HashMap<(String, u32), String>>> {
            Box::pin(async move { None })
        }
    }
    fn t(c: char) -> String {
        std::iter::repeat(c).take(64).collect()
    }
    fn entry(txid: &str, outs: Value) -> Value {
        json!({ "txid": txid, "outputs": outs })
    }

    fn shared_head(txid: &str) -> Value {
        let b_script = format!("aa20{}87", hex::encode(crate::platform::blake2b32(&[0x51])));
        json!({
            "transaction_id":txid, "is_accepted":true,
            "inputs":[
                {"index":0, "previous_outpoint_hash":t('1'), "previous_outpoint_index":0, "previous_outpoint_amount":100_000_000, "covenant_id":t('a')},
                {"index":1, "previous_outpoint_hash":t('2'), "previous_outpoint_index":0, "previous_outpoint_amount":175_009_500, "covenant_id":t('b')}
            ],
            "outputs":[
                {"index":0, "covenant_id":t('a'), "script_public_key":"aa", "script_public_key_address":"a", "amount":100_000_000},
                {"index":1, "covenant_id":t('b'), "script_public_key":"bb", "script_public_key_address":"b", "amount":100_000_000},
                {"index":2, "covenant_id":t('b'), "script_public_key":b_script, "script_public_key_address":"contract", "amount":50_000_000},
                {"index":3, "covenant_id":t('b'), "script_public_key":"cc", "script_public_key_address":"child", "amount":25_000_000}
            ]
        })
    }

    #[tokio::test]
    async fn shared_head_classifies_contracts_per_project_without_another_read() {
        let txid = t('5');
        let doc = shared_head(&txid);
        let a = json!({"id":t('c')});
        let b = json!({
            "id":t('d'), "record":{"contracts":[{"name":"Reserve"}]},
            "compiled":{"Reserve":{"script_hex":"51"}}
        });
        let a_rows = [json!({"txid":txid, "index":0, "covenant_id":t('a')})];
        let b_rows = [json!({"txid":txid, "index":1, "covenant_id":t('b')})];
        let a_ids = HashSet::from([t('a')]);
        let b_ids = HashSet::from([t('b')]);
        let known = HashSet::new();
        let mut reads = 0;
        let mut fetch = |id: String| {
            assert_eq!(id, txid);
            reads += 1;
            std::future::ready(Ok(doc.clone()))
        };
        let first = head_entries_with(&a, &a_rows, &a_ids, &known, &mut fetch)
            .await
            .unwrap();
        assert_eq!(first[0]["outputs"][0]["event"], true);
        assert_eq!(first[0]["fee"], "9500");
        let second = head_entries_with(&b, &b_rows, &b_ids, &known, &mut fetch)
            .await
            .unwrap();
        let kids = candidates(&b_ids, &[(txid.clone(), 1)].into(), &second);
        let node = Node(
            [
                (
                    "contract".into(),
                    Ok(vec![Coin {
                        tx_id: txid.clone(),
                        index: 2,
                        amount: 50_000_000,
                    }]),
                ),
                (
                    "child".into(),
                    Ok(vec![Coin {
                        tx_id: txid.clone(),
                        index: 3,
                        amount: 25_000_000,
                    }]),
                ),
            ]
            .into(),
        );
        let live = unspent_of(&node, &kids).await.unwrap();
        assert_eq!(live.iter().map(|coin| coin.3).sum::<u64>(), 25_000_000);
        assert_eq!(second[0]["outputs"][2]["contract"], "Reserve");
        assert_eq!(second[0]["outputs"][0]["event"], false);
        assert_eq!(second[0]["outputs"][1]["event"], true);
        let again = head_entries_with(&a, &a_rows, &a_ids, &known, &mut fetch)
            .await
            .unwrap();
        assert_eq!(again, first);
        assert_eq!(reads, 1);
    }

    #[test]
    fn candidates_require_consistent_membership_and_an_exact_position() {
        let cid = t('b');
        let cids = HashSet::from([cid.clone()]);
        let followed = HashSet::new();
        let mut row = entry(
            &t('7'),
            json!([{"index":3, "address":"child", "covenant_id":cid}]),
        );
        row["lineage_complete"] = json!(false);
        assert!(candidates(&cids, &followed, &[row.clone()]).is_empty());
        row["lineage_complete"] = json!(true);
        row["outputs"][0]["event"] = json!(false);
        assert!(candidates(&cids, &followed, &[row.clone()]).is_empty());
        row["outputs"][0]["event"] = json!(true);
        row["outputs"][0]["index"] = json!(4_294_967_299u64);
        assert!(candidates(&cids, &followed, &[row]).is_empty());
    }

    #[tokio::test]
    async fn shared_head_requires_complete_evidence_before_reuse() {
        let txid = t('6');
        let rows = [json!({"txid":txid, "index":0, "covenant_id":t('a')})];
        let ids = HashSet::from([t('a')]);
        let known = HashSet::new();
        let project = json!({"id":t('c')});
        let doc = shared_head(&txid);
        for field in ["wrong_id", "unaccepted", "amount", "lineage"] {
            let mut partial = doc.clone();
            match field {
                "wrong_id" => partial["transaction_id"] = json!(t('7')),
                "unaccepted" => partial["is_accepted"] = json!(false),
                "amount" => partial["inputs"][0]["previous_outpoint_amount"] = Value::Null,
                _ => partial["inputs"][0]["previous_outpoint"] = json!({"covenant_id":t('e')}),
            }
            assert!(
                head_entries_with(&project, &rows, &ids, &known, |_| {
                    std::future::ready(Ok(partial.clone()))
                })
                .await
                .is_err(),
                "{field}"
            );
            assert!(!heads().lock().unwrap().contains_key(&txid));
        }
        let ok = head_entries_with(&project, &rows, &ids, &known, |_| {
            std::future::ready(Ok(doc.clone()))
        })
        .await
        .unwrap();
        assert_eq!(ok[0]["fee"], "9500");
    }

    #[test]
    fn candidates_are_event_outputs_that_are_not_contract_or_followed_coins() {
        let cid = t('c');
        let cids: HashSet<String> = [cid.clone()].into();
        let followed: HashSet<(String, u32)> = [(t('a'), 0)].into();
        let es = vec![
            entry(
                &t('a'),
                json!([
                    { "index": 0, "address": "kaspa:pool", "covenant_id": cid, "contract": "Pool", "event": true },
                    { "index": 1, "address": "kaspa:stub", "covenant_id": cid, "event": true },
                    { "index": 2, "address": "kaspa:qchange", "covenant_id": null, "event": false },
                    { "index": 3, "address": "kaspa:other", "covenant_id": t('d'), "event": true }
                ]),
            ),
            entry(
                &t('b'),
                json!([
                    { "index": 0, "address": "kaspa:previouspool", "covenant_id": cid, "contract": "Pool", "event": true },
                    { "index": 1, "address": "kaspa:stub", "covenant_id": cid.to_uppercase(), "event": true }
                ]),
            ),
            // the same transaction twice (history and a head read) counts once
            entry(
                &t('a'),
                json!([{ "index": 1, "address": "kaspa:stub", "covenant_id": cid, "event": true }]),
            ),
        ];
        let k = candidates(&cids, &followed, &es);
        assert_eq!(
            k,
            vec![
                Child {
                    txid: t('a'),
                    index: 1,
                    address: "kaspa:stub".into()
                },
                Child {
                    txid: t('b'),
                    index: 1,
                    address: "kaspa:stub".into()
                }
            ]
        );
        // a followed outpoint is never a child, even without a contract name
        let followed2: HashSet<(String, u32)> = [(t('a'), 1)].into();
        assert_eq!(candidates(&cids, &followed2, &es[..1]).len(), 0);
    }

    #[tokio::test]
    async fn only_coins_the_node_lists_unspent_count_with_the_node_amount() {
        let kids = vec![
            Child {
                txid: t('a'),
                index: 1,
                address: "kaspa:stub".into(),
            },
            Child {
                txid: t('b'),
                index: 1,
                address: "kaspa:stub".into(),
            },
        ];
        let node = Node(
            [(
                "kaspa:stub".to_string(),
                Ok(vec![
                    Coin {
                        tx_id: t('a').to_uppercase(),
                        index: 1,
                        amount: 50_000_000,
                    },
                    Coin {
                        tx_id: t('e'),
                        index: 0,
                        amount: 9,
                    },
                ]),
            )]
            .into(),
        );
        let got = unspent_of(&node, &kids).await.unwrap();
        assert_eq!(got, vec![(t('a'), 1, "kaspa:stub".to_string(), 50_000_000)]);
    }

    #[tokio::test]
    async fn a_failed_node_read_is_an_error_not_a_smaller_sum() {
        let kids = vec![Child {
            txid: t('a'),
            index: 1,
            address: "kaspa:stub".into(),
        }];
        let node = Node([("kaspa:stub".to_string(), Err("busy".to_string()))].into());
        assert!(unspent_of(&node, &kids).await.is_err());
    }

    #[test]
    fn answers_round_trip_through_json() {
        let a = Answer {
            at: 5,
            sompi: 150_000_000,
            coins: vec![
                (t('a'), 1, "kaspa:stub".into(), 100_000_000),
                (t('b'), 1, "kaspa:stub".into(), 50_000_000),
            ],
            complete: true,
        };
        let v = a.to_json();
        assert_eq!(v["sompi"], "150000000");
        assert_eq!(v["count"], 2);
        assert_eq!(Answer::from_json(&v), Some(a));
        assert!(cached_answer(&v).is_none());
        let mut current = v.clone();
        current["classification"] = json!(2);
        assert_eq!(cached_answer(&current), Answer::from_json(&v));
    }

    /// Live check (not in CI): COVEX_PLATFORM_DIR = a copy of the server's platform data,
    /// COVEX_CHILD_LIVE_WRPC = a wRPC borsh URL of a mainnet node. Prints each event's figures.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    #[ignore]
    async fn live_child_sums() {
        let url = std::env::var("COVEX_CHILD_LIVE_WRPC").expect("COVEX_CHILD_LIVE_WRPC");
        let client = crate::wrpc::direct_client(&url).unwrap();
        crate::wrpc::connect_direct(&client, "mainnet", &url).await;
        for _ in 0..50 {
            if client.is_connected() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        assert!(client.is_connected(), "node not connected");
        let chain = crate::platform::NodeReader(client.clone());
        let projects: serde_json::Map<String, Value> = serde_json::from_slice(
            &std::fs::read(format!("{}/projects.json", crate::platform::data_dir())).unwrap(),
        )
        .unwrap();
        let only = std::env::var("COVEX_CHILD_ONLY").unwrap_or_default();
        for (pid, p) in projects.iter() {
            if !only.is_empty() && !only.split(',').any(|o| pid.starts_with(o)) {
                continue;
            }
            let rows = crate::platform::event_coin_rows(pid);
            if rows.is_empty() {
                continue;
            }
            let mut main = 0u64;
            for c in &rows {
                let u = chain
                    .utxos(c["address"].as_str().unwrap_or(""))
                    .await
                    .unwrap_or_default();
                if let Some(x) = u.iter().find(|x| {
                    Some(x.tx_id.as_str()) == c["txid"].as_str()
                        && Some(x.index as u64) == c["index"].as_u64()
                }) {
                    main += x.amount;
                }
            }
            let t0 = std::time::Instant::now();
            let a = read(&chain, p).await;
            let ms = t0.elapsed().as_millis();
            let t1 = std::time::Instant::now();
            let b = read(&chain, p).await;
            let ms2 = t1.elapsed().as_millis();
            assert_eq!(a, b, "a second read within FRESH_SECS is the cached answer");
            match a {
                Some(a) => println!("LIVE {} main {} child {} total {} coins {} complete {} first {}ms cached {}ms {:?}", &pid[..8], main, a.sompi, main + a.sompi, a.coins.len(), a.complete, ms, ms2, a.coins.iter().map(|c| format!("{}:{}={}", &c.0[..12], c.1, c.3)).collect::<Vec<_>>()),
                None => println!("LIVE {} main {} child NONE first {}ms", &pid[..8], main, ms),
            }
        }
    }
}
