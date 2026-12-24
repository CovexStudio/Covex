//! GET /explore/removed-pages: the pages Covex no longer shows.
//!
//! a covenant that is fully spent shows no cover and no event anywhere on Covex,
//! Studio publishes included. only events published through Studio may exist on Covex,
//! so a coin or event page that is not a Studio publish is removed too, unless its coin still holds
//! KAS; then its page stays up with an honest note about why the KAS is there and when it can leave.
//!
//! Everything is decided on every request from the stored records and the node's own unspent set,
//! so an event drops out by itself when its last coin is spent. A node that cannot be read never
//! removes anything new (a live coin is never lost from sight); what the last complete read proved
//! spent stays removed, and the answer says complete: false.
//!
//! Read only. Nothing here signs, submits or moves KAS.

use axum::http::{header, StatusCode};
use axum::response::IntoResponse;
use axum::routing::get;
use axum::{Extension, Json, Router};
use kaspa_wrpc_client::KaspaRpcClient;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;

use crate::chess_tables::{ChessChain, NodeChain};
use crate::db::Db;

const PLATFORM_DIR_DEFAULT: &str = "/srv/covex/data/platform";

fn platform_dir() -> String {
    std::env::var("COVEX_PLATFORM_DIR").unwrap_or_else(|_| PLATFORM_DIR_DEFAULT.to_string())
}

fn load_platform(name: &str) -> Arc<BTreeMap<String, Value>> {
    load_from(&platform_dir(), name)
}

fn load_from(dir: &str, name: &str) -> Arc<BTreeMap<String, Value>> {
    crate::scale_cache::store(&format!("{dir}/{name}.json"))
}

/// hash of a store file, for cache keys.
fn store_hash(name: &str) -> u64 {
    crate::scale_cache::store_with_hash(&format!("{}/{name}.json", platform_dir())).0
}

fn low(v: &str) -> String {
    v.trim().split(':').next().unwrap_or("").to_ascii_lowercase()
}

/// Honest notes for coins that are not Studio publishes and still hold KAS. Shown on their page.
/// Plain English, no dashes. `daa` deadlines are the covenant's own.
pub const NOTES: &[(&str, &str)] = &[
    (
        "725ffa30",
        "This lock still holds 1 KAS. It can only be opened with its secret preimage together with the signature of the named key. Without the preimage the KAS stays here, and there is no date when that changes.",
    ),
    (
        "9a0d6c32",
        "This tic tac toe opening still holds 0.2 KAS and nobody joined it. The join deadline has passed. The wallet that opened it can cancel it and take the 0.2 KAS back, and the covenant's keyless refund pays that same wallet.",
    ),
    (
        "bc167854",
        "This coin still holds 1.36 KAS for the closest guess. Paying the closest guess has to leave a small covenant coin behind, and the node refuses that transaction because of its storage mass. No other entry of this covenant applies now, so the KAS stays here until a transaction the node accepts is found.",
    ),
    (
        "49811928",
        "This finished price event still holds 0.06783973 KAS. The creator fee was already taken. What is left is the part the covenant's own rules keep in the coin, and the node does not accept a transaction that takes it out. It stays here.",
    ),
    (
        "23098fe9",
        "This finished pool event still holds 0.06911901 KAS. The creator fee was already taken. What is left is the part the covenant's own rules keep in the coin, and the node does not accept a transaction that takes it out. It stays here.",
    ),
    (
        "23fe7068",
        "This raffle still holds 0.5 KAS, the creator seed, and it has no tickets. From DAA 633309413 (about 31 Dec 2026, 21:20 UTC) it can be sealed, and then anyone can sweep it to the fee vault by the covenant's own rules.",
    ),
    (
        "cd35851a",
        "This older price event still holds 3 KAS: a 1 KAS deposit from one participant and the creator seed. It can be closed from DAA 632542584 (about 31 Dec 2026, 18:13 UTC), and the payout follows after 2 Jan 2027, by the covenant's own rules.",
    ),
];

pub fn note_for(id: &str) -> Option<&'static str> {
    let id = low(id);
    NOTES.iter().find(|(p, _)| id.starts_with(p)).map(|(_, n)| *n)
}

/// One candidate page: the ids that open it, and whether its coin is still unspent on the node.
#[derive(Clone, Debug, Default)]
pub struct Candidate {
    pub ids: Vec<String>,
    /// Some(true) unspent, Some(false) spent, None the node could not be read.
    pub unspent: Option<bool>,
    pub kind: &'static str,
}

/// Ids of every Studio publish (project ids, and the covenant ids and coin txids of its coins).
pub fn studio_ids(projects: &BTreeMap<String, Value>, coins: &BTreeMap<String, Value>) -> HashSet<String> {
    let mut studio_projects = HashSet::new();
    let mut out = HashSet::new();
    for p in projects.values() {
        if crate::platform::studio_publish_record(p) {
            if let Some(id) = p["id"].as_str() {
                studio_projects.insert(low(id));
                out.insert(low(id));
            }
        }
    }
    for c in coins.values() {
        let pid = low(c["project_id"].as_str().unwrap_or(""));
        if !studio_projects.contains(&pid) {
            continue;
        }
        for k in ["covenant_id", "txid", "genesis_txid"] {
            if let Some(v) = c[k].as_str() {
                if !v.is_empty() {
                    out.insert(low(v));
                }
            }
        }
    }
    out
}

/// Coin ids of one project (its id included) when it has recorded coins and every one of them is
/// proven spent on the node. None when it has no coin records, a coin is unspent, or a read failed.
fn coin_ids_if_all_spent(pid: &str, coins: &BTreeMap<String, Value>, live: &dyn Fn(&Value) -> Option<bool>) -> Option<Vec<String>> {
    let mine: Vec<&Value> = coins.values().filter(|c| low(c["project_id"].as_str().unwrap_or("")) == pid).collect();
    if mine.is_empty() {
        return None;
    }
    let mut ids = vec![pid.to_string()];
    for c in &mine {
        if live(c) != Some(false) {
            return None;
        }
        for k in ["covenant_id", "txid", "genesis_txid"] {
            if let Some(v) = c[k].as_str() {
                if !v.is_empty() {
                    ids.push(low(v));
                }
            }
        }
    }
    ids.sort();
    ids.dedup();
    Some(ids)
}

/// Studio projects whose coins are all spent: (project id, all coin ids). `live` says for each coin
/// record whether the node shows it unspent; None when the node failed for that address.
pub fn studio_spent_projects(
    projects: &BTreeMap<String, Value>,
    coins: &BTreeMap<String, Value>,
    live: &dyn Fn(&Value) -> Option<bool>,
) -> Vec<(String, Vec<String>)> {
    let mut out = Vec::new();
    for p in projects.values() {
        if !crate::platform::studio_publish_record(p) {
            continue;
        }
        let pid = low(p["id"].as_str().unwrap_or(""));
        if let Some(ids) = coin_ids_if_all_spent(&pid, coins, live) {
            out.push((pid, ids));
        }
    }
    out
}

/// Non Studio candidates that are proven spent.
pub fn spent_non_studio(cands: &[Candidate], studio: &HashSet<String>) -> Vec<Candidate> {
    cands
        .iter()
        .filter(|c| c.unspent == Some(false))
        .filter(|c| !c.ids.iter().any(|i| studio.contains(&low(i))))
        .cloned()
        .collect()
}

/// The node's answer for one coin: Some(true) unspent, Some(false) spent, None unknown. The bool is
/// true when the node itself failed for a real address (counted, never "spent").
async fn unspent_at(chain: &dyn ChessChain, address: &str, tx: &str, index: u32) -> (Option<bool>, bool) {
    if address.is_empty() {
        return (None, false);
    }
    match chain.utxos(address).await {
        Ok(list) => (Some(list.iter().any(|u| u.tx_id.eq_ignore_ascii_case(tx) && u.index == index)), false),
        Err(_) => (None, true),
    }
}

/// For each coin record: Some(unspent) from the node, None when its address could not be read.
/// Also returns how many real addresses the node failed to answer.
async fn studio_live_map(chain: &dyn ChessChain, coins: &BTreeMap<String, Value>) -> (std::collections::HashMap<String, Option<bool>>, usize) {
    let mut by_addr: std::collections::HashMap<String, Option<Vec<crate::chess_tables::Utxo>>> = Default::default();
    let mut out = std::collections::HashMap::new();
    let mut failed = 0usize;
    for (k, c) in coins {
        let a = c["address"].as_str().unwrap_or("").to_string();
        if !by_addr.contains_key(&a) {
            let r = chain.utxos(&a).await.ok();
            if r.is_none() && !a.is_empty() {
                failed += 1;
            }
            by_addr.insert(a.clone(), r);
        }
        let tx = c["txid"].as_str().unwrap_or("").to_ascii_lowercase();
        let idx = c["index"].as_u64().unwrap_or(0) as u32;
        let live = by_addr.get(&a).and_then(|o| o.as_ref()).map(|l| l.iter().any(|u| u.tx_id.eq_ignore_ascii_case(&tx) && u.index == idx));
        out.insert(k.clone(), live);
    }
    (out, failed)
}

/// Non Studio pages from the deploy record pages (the puck locks), the event template instances and
/// the chess table games, each with the node's answer about its coin.
async fn other_candidates(db: &Db, chain: &dyn ChessChain, failed: &mut usize) -> Vec<Candidate> {
    let mut out = Vec::new();
    // Deploy record pages with a page published by the deployer (the pucks).
    if let Ok(rows) = sqlx::query_as::<_, (String, String, i64, Option<String>)>(
        "SELECT DISTINCT c.tx_id, p.p2sh_address, p.outpoint_index, p.spent_tx_id
           FROM app.covenants c
           JOIN app.generated_uis g ON (g.covenant_id = c.tx_id OR g.covenant_id = split_part(c.tx_id, ':', 1))
           JOIN app.p2sh_covenants p ON p.tx_id = split_part(c.tx_id, ':', 1)
          WHERE c.classification_source = 'deploy-record'
            AND g.tier = 'TERMINAL' AND g.is_published = 1
            AND g.owner_address = c.creator_addr AND c.creator_addr <> ''",
    )
    .fetch_all(db)
    .await
    .map_err(|_| *failed += 1)
    {
        for (tx, addr, idx, _spent) in rows {
            let bare = low(&tx);
            let (unspent, f) = unspent_at(chain, &addr, &bare, idx.max(0) as u32).await;
            *failed += f as usize;
            out.push(Candidate { ids: vec![bare], unspent, kind: "deploy_page" });
        }
    }
    // Event template instances (tic tac toe openings, price, pool, guess, raffle).
    if let Ok(rows) = sqlx::query_as::<_, (String, String, String, i32, Option<String>, Option<i32>, Option<String>)>(
        "SELECT covenant_id, genesis_tx_id, redeem_hex, outpoint_index, last_tx_id, last_index, last_redeem_hex
           FROM app.event_template_instances",
    )
    .fetch_all(db)
    .await
    .map_err(|_| *failed += 1)
    {
        for (cid, gtx, redeem, gidx, ltx, lidx, lredeem) in rows {
            let redeem_hex = lredeem.unwrap_or(redeem);
            let addr = hex::decode(&redeem_hex).map(|r| crate::chess_tables::p2sh_address(&r)).unwrap_or_default();
            let tx = ltx.unwrap_or(gtx.clone());
            let idx = lidx.unwrap_or(gidx).max(0) as u32;
            let (unspent, f) = unspent_at(chain, &addr, &tx, idx).await;
            *failed += f as usize;
            out.push(Candidate { ids: vec![low(&cid), low(&gtx)], unspent, kind: "event_template" });
        }
    }
    // Chess table games.
    if let Ok(rows) = sqlx::query_as::<_, (String, String, String, i32, Option<String>, Option<i32>, Option<String>)>(
        "SELECT covenant_id, genesis_tx_id, redeem_hex, outpoint_index, last_tx_id, last_index, last_redeem_hex
           FROM app.chess_table_games",
    )
    .fetch_all(db)
    .await
    .map_err(|_| *failed += 1)
    {
        for (cid, gtx, redeem, gidx, ltx, lidx, lredeem) in rows {
            let redeem_hex = lredeem.unwrap_or(redeem);
            let addr = hex::decode(&redeem_hex).map(|r| crate::chess_tables::p2sh_address(&r)).unwrap_or_default();
            let tx = ltx.unwrap_or(gtx.clone());
            let idx = lidx.unwrap_or(gidx).max(0) as u32;
            let (unspent, f) = unspent_at(chain, &addr, &tx, idx).await;
            *failed += f as usize;
            out.push(Candidate { ids: vec![low(&cid), low(&gtx)], unspent, kind: "chess_game" });
        }
    }
    out
}

async fn handler(Extension(db): Extension<Db>, Extension(client): Extension<Arc<KaspaRpcClient>>) -> impl IntoResponse {
    let no_store = [(header::CACHE_CONTROL, "no-store")];
    // one computation per 4 s for every visitor, single flight.
    let key = format!("removed-pages:{}:{}:{}", platform_dir(), store_hash("projects"), store_hash("coins"));
    let body = crate::scale_cache::answer(&key, || fresh_answer(db, client)).await;
    (StatusCode::OK, no_store, Json(body))
}

/// The removed pages answer, shared like the route's (for the Explore batch).
pub async fn shared_answer(db: Db, client: Arc<KaspaRpcClient>) -> Value {
    let key = format!("removed-pages:{}:{}:{}", platform_dir(), store_hash("projects"), store_hash("coins"));
    crate::scale_cache::answer(&key, || fresh_answer(db, client)).await
}

async fn fresh_answer(db: Db, client: Arc<KaspaRpcClient>) -> Value {
    let chain = NodeChain(client);
    let projects = load_platform("projects");
    let coins = load_platform("coins");
    let studio = studio_ids(&projects, &coins);
    let st = studio_spent_now(&chain, &projects, &coins).await;
    let mut removed: Vec<Value> = Vec::new();
    for (pid, ids) in &st.spent {
        removed.push(json!({ "id": pid, "ids": ids, "source": "studio" }));
    }
    let mut other_failed = 0usize;
    let cands = other_candidates(&db, &chain, &mut other_failed).await;
    let mut other: Vec<Value> = spent_non_studio(&cands, &studio)
        .into_iter()
        .map(|c| json!({ "id": c.ids.first().cloned().unwrap_or_default(), "ids": c.ids, "source": c.kind }))
        .collect();
    let other_kept = if other_failed == 0 {
        memory::set_other(&other);
        0
    } else {
        let extra = merge_other(&other, &memory::other(), &cands);
        let n = extra.len();
        other.extend(extra);
        n
    };
    removed.extend(other);
    let failed = st.failed + other_failed;
    // Notes: only for coins that are not removed and still hold KAS.
    let removed_ids: HashSet<String> = removed.iter().flat_map(|r| r["ids"].as_array().cloned().unwrap_or_default()).filter_map(|v| v.as_str().map(low)).collect();
    let notes: Vec<Value> = NOTES
        .iter()
        .filter(|(p, _)| !removed_ids.iter().any(|i| i.starts_with(p)))
        .map(|(p, n)| json!({ "id": p, "note": n }))
        .collect();
    json!({
            "success": true,
            "rule": "a fully spent covenant shows no cover and no event anywhere; a page that is not a Studio publish is removed once its coin is spent",
            "complete": failed == 0,
            // spent_non_studio expressly excludes all signed Studio project
            // and coin ids. A failed unrelated lookup must not certify those
            // pages or prevent a complete Studio-only search.
            "studio_complete": st.failed == 0,
            "failed_reads": failed,
            "kept_from_last_complete": st.kept + other_kept,
            "last_complete_at": memory::last_complete_at(),
            "removed": removed,
            "notes": notes,
    })
}

/// spent Studio projects now, plus, when the node failed for any coin, the
/// projects the last complete read proved spent. A remembered project is kept only while none of
/// its coins reads unspent and it has no coin the last complete read did not see, so an event
/// that holds KAS is never hidden. Spending is final on chain, so a proven spent coin stays spent.
pub struct StudioSpent {
    pub spent: Vec<(String, Vec<String>)>,
    pub failed: usize,
    pub kept: usize,
}

pub async fn studio_spent_now(chain: &dyn ChessChain, projects: &BTreeMap<String, Value>, coins: &BTreeMap<String, Value>) -> StudioSpent {
    let (live, failed) = studio_live_map(chain, coins).await;
    let live_of = |c: &Value| -> Option<bool> {
        let key = low(c["covenant_id"].as_str().unwrap_or(""));
        live.get(&key).copied().flatten()
    };
    let mut spent = studio_spent_projects(projects, coins, &live_of);
    let extra = if failed == 0 { Vec::new() } else { merge_studio(&spent, &memory::studio(), coins, &live_of) };
    // A Studio event whose followed coins are all spent can still hold KAS in live child coins
    // (a lobby continuation, an open table, a ticket stub). Such an event is never spent.
    let mut kids: BTreeMap<String, Option<bool>> = BTreeMap::new();
    for (pid, _) in spent.iter().chain(extra.iter()) {
        if !kids.contains_key(pid) {
            let holds = children_hold_kas(chain, projects, pid).await;
            kids.insert(pid.clone(), holds);
        }
    }
    let child_failed = kids.values().filter(|v| v.is_none()).count();
    spent = keep_spent_without_children(spent, &kids);
    let failed = failed + child_failed;
    if failed == 0 {
        memory::set_studio(&spent);
        return StudioSpent { spent, failed, kept: 0 };
    }
    let extra = keep_spent_without_children(extra, &kids);
    let kept = extra.len();
    spent.extend(extra);
    StudioSpent { spent, failed, kept }
}

/// Whether event `pid` still holds KAS in live child coins: Some(true) yes, Some(false) proven no,
/// None when the child coins could not be read (then the event is not treated as spent).
async fn children_hold_kas(chain: &dyn ChessChain, projects: &BTreeMap<String, Value>, pid: &str) -> Option<bool> {
    let p = projects.get(pid).or_else(|| projects.values().find(|p| low(p["id"].as_str().unwrap_or("")) == pid))?;
    let view = ChainAsPlatform(chain);
    let a = crate::child_coins::read(&view, p).await?;
    let v = a.to_json();
    if children_answer_holds(&v) {
        return Some(true);
    }
    // No child coin seen yet, but the event history is still being read: not proven empty.
    if v["complete"].as_bool() == Some(false) {
        return None;
    }
    Some(false)
}

/// `children` as the instances route reports it: holds KAS when count > 0 or sompi > 0.
pub fn children_answer_holds(children: &Value) -> bool {
    let count = children["count"].as_u64().unwrap_or(0);
    let sompi = children["sompi"].as_str().and_then(|s| s.parse::<u64>().ok()).or_else(|| children["sompi"].as_u64()).unwrap_or(0);
    count > 0 || sompi > 0
}

/// Keeps only the spent projects proven to have no live child coins holding KAS. A project whose
/// child coins hold KAS, or could not be read, is not spent.
pub fn keep_spent_without_children(
    spent: Vec<(String, Vec<String>)>,
    kids: &BTreeMap<String, Option<bool>>,
) -> Vec<(String, Vec<String>)> {
    spent.into_iter().filter(|(pid, _)| kids.get(pid).copied().flatten() == Some(false)).collect()
}

/// The child coin reader speaks PlatformChain; the removed pages reader speaks ChessChain. Both
/// read the same node utxo set.
struct ChainAsPlatform<'a>(&'a dyn ChessChain);

impl crate::platform::PlatformChain for ChainAsPlatform<'_> {
    fn utxos<'a>(&'a self, address: &'a str) -> crate::platform::BoxFut<'a, Result<Vec<crate::platform::Coin>, String>> {
        Box::pin(async move {
            self.0.utxos(address).await.map(|v| v.into_iter().map(|u| crate::platform::Coin { tx_id: u.tx_id, index: u.index, amount: u.amount }).collect())
        })
    }
    fn covenant_ids<'a>(&'a self, address: &'a str) -> crate::platform::BoxFut<'a, Option<std::collections::HashMap<(String, u32), String>>> {
        Box::pin(async move { self.0.covenant_ids(address).await })
    }
}

/// Remembered spent projects that still hold: no coin reads unspent now, and every coin that could
/// not be read is one the remembered complete read had proven spent.
pub fn merge_studio(
    now: &[(String, Vec<String>)],
    last: &[(String, Vec<String>)],
    coins: &BTreeMap<String, Value>,
    live: &dyn Fn(&Value) -> Option<bool>,
) -> Vec<(String, Vec<String>)> {
    let have: HashSet<&str> = now.iter().map(|(p, _)| p.as_str()).collect();
    let mut out = Vec::new();
    for (pid, ids) in last {
        if have.contains(pid.as_str()) {
            continue;
        }
        let old: HashSet<String> = ids.iter().map(|i| low(i)).collect();
        let ok = coins.values().filter(|c| low(c["project_id"].as_str().unwrap_or("")) == *pid).all(|c| match live(c) {
            Some(false) => true,
            Some(true) => false,
            None => old.contains(&low(c["covenant_id"].as_str().unwrap_or(""))),
        });
        if ok {
            out.push((pid.clone(), ids.clone()));
        }
    }
    out
}

/// Remembered non Studio removals that no current read shows unspent.
pub fn merge_other(now: &[Value], last: &[Value], cands: &[Candidate]) -> Vec<Value> {
    let have: HashSet<String> = now.iter().filter_map(|v| v["id"].as_str().map(low)).collect();
    last.iter()
        .filter(|v| {
            let id = low(v["id"].as_str().unwrap_or(""));
            !id.is_empty()
                && !have.contains(&id)
                && !cands.iter().any(|c| c.unspent == Some(true) && c.ids.iter().any(|i| low(i) == id))
        })
        .cloned()
        .collect()
}

/// The last complete read, in memory and in a small file beside the platform records so a backend
/// restart while the node is down still has it.
mod memory {
    use super::platform_dir;
    use serde_json::{json, Value};
    use std::sync::Mutex;

    #[derive(Default)]
    struct Last {
        loaded: bool,
        studio: Vec<(String, Vec<String>)>,
        other: Vec<Value>,
        at: i64,
    }

    static LAST: Mutex<Last> = Mutex::new(Last { loaded: false, studio: Vec::new(), other: Vec::new(), at: 0 });

    fn path() -> String {
        format!("{}/removed_pages_last_complete.json", platform_dir())
    }

    fn now() -> i64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
    }

    fn load(l: &mut Last) {
        if l.loaded {
            return;
        }
        l.loaded = true;
        let Some(v) = std::fs::read(path()).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) else { return };
        l.at = v["at"].as_i64().unwrap_or(0);
        l.other = v["other"].as_array().cloned().unwrap_or_default();
        l.studio = v["studio"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|e| {
                        let pid = e["id"].as_str()?.to_string();
                        let ids = e["ids"].as_array()?.iter().filter_map(|i| i.as_str().map(String::from)).collect();
                        Some((pid, ids))
                    })
                    .collect()
            })
            .unwrap_or_default();
    }

    fn save(l: &Last) {
        let v = json!({
            "at": l.at,
            "studio": l.studio.iter().map(|(p, ids)| json!({ "id": p, "ids": ids })).collect::<Vec<_>>(),
            "other": l.other,
        });
        let p = path();
        let tmp = format!("{p}.tmp");
        if std::fs::write(&tmp, serde_json::to_vec(&v).unwrap_or_default()).is_ok() {
            let _ = std::fs::rename(&tmp, &p);
        }
    }

    pub fn studio() -> Vec<(String, Vec<String>)> {
        let mut l = LAST.lock().unwrap_or_else(|e| e.into_inner());
        load(&mut l);
        l.studio.clone()
    }

    pub fn other() -> Vec<Value> {
        let mut l = LAST.lock().unwrap_or_else(|e| e.into_inner());
        load(&mut l);
        l.other.clone()
    }

    pub fn last_complete_at() -> Option<i64> {
        let mut l = LAST.lock().unwrap_or_else(|e| e.into_inner());
        load(&mut l);
        (l.at > 0).then_some(l.at)
    }

    pub fn set_studio(s: &[(String, Vec<String>)]) {
        let mut l = LAST.lock().unwrap_or_else(|e| e.into_inner());
        load(&mut l);
        if l.studio.as_slice() != s {
            l.studio = s.to_vec();
            l.at = now();
            save(&l);
        } else {
            l.at = now();
        }
    }

    pub fn set_other(o: &[Value]) {
        let mut l = LAST.lock().unwrap_or_else(|e| e.into_inner());
        load(&mut l);
        if l.other.as_slice() != o {
            l.other = o.to_vec();
            l.at = now();
            save(&l);
        } else {
            l.at = now();
        }
    }
}

pub fn routes() -> Router {
    Router::new().route("/explore/removed-pages", get(handler))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unchanged_exclusion_store_reuses_one_snapshot_until_replaced() {
        let dir = std::env::temp_dir().join(format!("exclusions-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("projects.json");
        std::fs::write(&path, br#"{"entry":{"revision":1}}"#).unwrap();
        let read = || super::load_from(dir.to_str().unwrap(), "projects");
        let before = read();
        for _ in 0..32 {
            assert!(std::sync::Arc::ptr_eq(&before, &read()));
        }
        let tmp = dir.join("replacement.json");
        std::fs::write(&tmp, br#"{"entry":{"revision":2}}"#).unwrap();
        std::fs::rename(tmp, &path).unwrap();
        let after = read();
        assert!(!std::sync::Arc::ptr_eq(&before, &after));
        assert_eq!(before["entry"]["revision"], 1);
        assert_eq!(after["entry"]["revision"], 2);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn notes_are_plain_english_without_dashes() {
        for (_, n) in NOTES {
            assert!(!n.contains('\u{2014}') && !n.contains('\u{2013}'), "{n}");
        }
        assert!(note_for("725ffa3076d999dcf5521e2934f612b17a6be8ad09fafe6c86ddd2f9a33e9f2e").is_some());
        assert!(note_for("ffff").is_none());
    }

    #[test]
    fn spent_non_studio_drops_only_proven_spent_and_never_studio() {
        let studio: HashSet<String> = ["aa".repeat(32)].into_iter().collect();
        let c = |id: &str, u: Option<bool>| Candidate { ids: vec![id.to_string()], unspent: u, kind: "deploy_page" };
        let cands = vec![c(&"bb".repeat(32), Some(false)), c(&"cc".repeat(32), Some(true)), c(&"dd".repeat(32), None), c(&"aa".repeat(32), Some(false))];
        let out = spent_non_studio(&cands, &studio);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].ids[0], "bb".repeat(32));
    }

    fn coins_of(pid: &str, covs: &[&str]) -> BTreeMap<String, Value> {
        covs.iter().map(|c| (c.to_string(), json!({ "project_id": pid, "covenant_id": c, "txid": format!("g{c}") }))).collect()
    }

    #[test]
    fn studio_event_is_removed_only_when_every_coin_is_proven_spent() {
        let pid = "11".repeat(32);
        let (a, b) = ("aa".repeat(32), "bb".repeat(32));
        let coins = coins_of(&pid, &[&a, &b]);
        // one coin still unspent: the event stays
        assert!(coin_ids_if_all_spent(&pid, &coins, &|c| Some(c["covenant_id"] == json!(a))).is_none());
        // node unreadable for a coin: the event stays (fail open)
        assert!(coin_ids_if_all_spent(&pid, &coins, &|_| None).is_none());
        // every coin spent: removed, with the project id and all coin ids for the route gate
        let ids = coin_ids_if_all_spent(&pid, &coins, &|_| Some(false)).expect("all spent");
        assert!(ids.contains(&pid) && ids.contains(&a) && ids.contains(&b));
        // no recorded coins: not treated as spent
        assert!(coin_ids_if_all_spent(&pid, &BTreeMap::new(), &|_| Some(false)).is_none());
    }

    #[test]
    fn removed_studio_event_coins_are_studio_ids_so_the_non_studio_rule_leaves_them() {
        let pid = "22".repeat(32);
        let a = "cc".repeat(32);
        let coins = coins_of(&pid, &[&a]);
        let studio: HashSet<String> = [pid.clone(), a.clone()].into_iter().collect();
        let cands = vec![Candidate { ids: vec![a], unspent: Some(false), kind: "event_template" }];
        assert!(spent_non_studio(&cands, &studio).is_empty());
    }

    #[test]
    fn explore_fix_1216_node_failure_keeps_last_complete_spent_projects_only_while_safe() {
        let pid = "33".repeat(32);
        let (a, b) = ("aa".repeat(32), "bb".repeat(32));
        let coins = coins_of(&pid, &[&a]);
        let last = vec![(pid.clone(), vec![pid.clone(), a.clone()])];
        // node down: the remembered spent project stays removed
        assert_eq!(merge_studio(&[], &last, &coins, &|_| None).len(), 1);
        // a coin now reads unspent: never hidden
        assert!(merge_studio(&[], &last, &coins, &|_| Some(true)).is_empty());
        // a new coin the last complete read never saw, unreadable now: not hidden
        let coins2 = coins_of(&pid, &[&a, &b]);
        assert!(merge_studio(&[], &last, &coins2, &|_| None).is_empty());
        // already in the current list: not doubled
        assert!(merge_studio(&last, &last, &coins, &|_| None).is_empty());
    }

    #[test]
    fn studio_event_with_spent_genesis_and_live_child_coins_is_not_spent() {
        // Drift Isles shape: the only followed coin (the genesis coin) is spent, and the transaction
        // that spent it made two live child coins of 1 KAS each.
        let pid = "5c".repeat(32);
        let genesis = "e8".repeat(32);
        let mut coins = coins_of(&pid, &[&genesis]);
        for c in coins.values_mut() {
            c["unspent"] = json!(false);
        }
        // coins.json records the genesis coin as spent, and the node agrees
        let ids = coin_ids_if_all_spent(&pid, &coins, &|c| {
            assert_eq!(c["unspent"], json!(false));
            Some(false)
        })
        .expect("every followed coin is spent");
        let candidates = vec![(pid.clone(), ids.clone())];

        // live child coins hold KAS: children.count 2, children.sompi 200000000
        let children = json!({ "count": 2, "sompi": "200000000", "complete": true, "coins": [
            { "txid": "e5".repeat(32), "index": 0, "value": 100000000 },
            { "txid": "e5".repeat(32), "index": 1, "value": 100000000 }
        ]});
        assert!(children_answer_holds(&children));
        let kids: BTreeMap<String, Option<bool>> = [(pid.clone(), Some(children_answer_holds(&children)))].into();
        assert!(keep_spent_without_children(candidates.clone(), &kids).is_empty(), "live child coins keep the event");

        // child coins could not be read: not treated as spent either
        let unknown: BTreeMap<String, Option<bool>> = [(pid.clone(), None)].into();
        assert!(keep_spent_without_children(candidates.clone(), &unknown).is_empty());
        let missing: BTreeMap<String, Option<bool>> = BTreeMap::new();
        assert!(keep_spent_without_children(candidates.clone(), &missing).is_empty());

        // no live child coins left: the event is spent and removed
        let empty = json!({ "count": 0, "sompi": "0", "complete": true, "coins": [] });
        assert!(!children_answer_holds(&empty));
        let none_live: BTreeMap<String, Option<bool>> = [(pid.clone(), Some(children_answer_holds(&empty)))].into();
        assert_eq!(keep_spent_without_children(candidates, &none_live), vec![(pid.clone(), ids)]);

        // sompi alone (count missing) still counts as holding KAS
        assert!(children_answer_holds(&json!({ "sompi": "1" })));
    }

    #[test]
    fn explore_fix_1216_other_removals_kept_unless_a_read_shows_them_unspent() {
        let (x, y) = ("dd".repeat(32), "ee".repeat(32));
        let last = vec![json!({ "id": x, "ids": [x], "source": "deploy_page" }), json!({ "id": y, "ids": [y], "source": "chess_game" })];
        let cands = vec![Candidate { ids: vec![x.clone()], unspent: None, kind: "deploy_page" }, Candidate { ids: vec![y.clone()], unspent: Some(true), kind: "chess_game" }];
        let out = merge_other(&[], &last, &cands);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0]["id"], json!(x));
    }
}


/// Studio project ids whose recorded coins are all proven spent on the node. When the
/// node fails, the last complete read still counts, so /platform/projects does
/// not bring spent events back while kaspad is down.
pub async fn spent_studio_project_ids(chain: &dyn ChessChain) -> HashSet<String> {
    // the public event list asks this on every load; share it for 4 s.
    let key = format!("spent-studio-ids:{}:{}:{}", platform_dir(), store_hash("projects"), store_hash("coins"));
    let v = crate::scale_cache::answer(&key, || async {
        let projects = load_platform("projects");
        let coins = load_platform("coins");
        json!(studio_spent_now(chain, &projects, &coins).await.spent.into_iter().map(|(pid, _)| pid).collect::<Vec<String>>())
    })
    .await;
    v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default()
}
