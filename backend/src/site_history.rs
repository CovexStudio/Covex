//! site_history.rs: the full on-chain
//! history of one event, indexed on the server and read by its site, plus generic aggregates.
//!
//!   GET /site-history/:event?limit=&before=&address=&kind=   { items, next, state }
//!   GET /site-history/:event/stats                           totals and one row per day
//!   GET /site-history/:event/leaderboard?by=&limit=&since=&until=   addresses ranked by a measure
//!
//! What is indexed: every transaction that created or spent a coin of the event's covenants,
//! from the first one to the latest. New ones are noticed by the block walk (platform::
//! observe_block). Older ones are found by walking back from the newest known coin along the
//! covenant inputs, reading each transaction from the public Kaspa REST index (api.kaspa.org),
//! slowly and once. An entry holds facts the chain shows: time, DAA score, the addresses and
//! amounts that went in and out, and for event coins the contract and state. It holds no key and
//! decides nothing. Everything here is information for visitors; it never settles the covenant.
//!
//! Aggregates are defined on one transaction at a time, per address, outside the event's coins:
//!   net = what the address received - what it put in. Positive net is "received", negative
//!   net is "spent" (fees and deposits included). "deposited" is the KAS that a transaction added
//!   to the event's coins. Shares are estimates proportional to net spending after change.
//!   "moves" counts transactions in which the address supplied a positive input.
//!   If an outside address is missing, we retain the event delta but omit the transaction
//!   from address statistics. "unattributed_deposited" is included in "deposited".

use axum::{
    extract::{Path, Query},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const NOTE: &str = "Information for visitors only. It never settles the covenant.";
pub const MAX_ITEMS: usize = 5000;
pub const MAX_LIMIT: usize = 200;
pub const MAX_BOARD: usize = 100;
const READ_PER_IP_PER_MIN: usize = 600; // a venue or mobile network shares one address
const PACE: Duration = Duration::from_millis(300);
const SCAN_EVERY: i64 = 20;
const ACTIVE_FOR: i64 = 1800;
const MAX_TRIES: u32 = 12;
const REQ_TIMEOUT: Duration = Duration::from_secs(15);
// A partial row stays visible while active events get a bounded chance to
// repair it. Even a large restored journal cannot flood the normal work queue.
const REPAIR_DELAY: i64 = 300;
const MAX_RECHECKS: u8 = 2;

#[derive(Default)]
struct Hist {
    loaded: bool,
    items: Vec<Value>,
    seen: HashSet<String>,
    capped: bool,
    repairs: BTreeMap<String, (i64, u8)>,
}

#[derive(Clone)]
struct Job {
    pid: String,
    txid: String,
    tries: u32,
    not_before: i64,
    repair: bool,
}

#[derive(Default)]
struct State {
    hist: HashMap<String, Hist>,
    pending: VecDeque<Job>,
    queued: HashSet<(String, String)>,
    active: HashMap<String, i64>,
    scanned: HashMap<String, i64>,
    started: bool,
    next_repair: i64,
    block_daa: HashMap<String, (String, i64)>,
}

fn state() -> &'static Mutex<State> {
    static S: OnceLock<Mutex<State>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(State::default()))
}

fn now_s() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn file_of(pid: &str) -> Option<String> {
    if pid.len() != 64 || !pid.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(format!(
        "{}/history/{}.jsonl",
        crate::platform::data_dir(),
        pid
    ))
}

fn load_hist(st: &mut State, pid: &str) {
    let h = st.hist.entry(pid.to_string()).or_default();
    if h.loaded {
        return;
    }
    h.loaded = true;
    if let Some(f) = file_of(pid) {
        if let Ok(text) = std::fs::read_to_string(f) {
            let (cids, known) = event_evidence(pid);
            restore_with_evidence(h, &text, &cids, &known);
        }
    }
}

#[cfg(test)]
fn restore_journal(h: &mut Hist, text: &str, cids: &HashSet<String>) {
    restore_with_evidence(h, text, cids, &TrackedCoins::default());
}

fn restore_with_evidence(h: &mut Hist, text: &str, cids: &HashSet<String>, known: &TrackedCoins) {
    for line in text.lines() {
        if let Ok(mut v) = serde_json::from_str::<Value>(line) {
            if v["txid"].is_string() {
                restore_amounts(&mut v);
                restore_membership(&mut v, cids, known);
                remember(h, v, 0);
            }
        }
    }
    h.items.sort_by(order);
}

// The journal is append-only. A later complete observation can repair a
// partial one, never the reverse. Only the single best row enters aggregates.
fn remember(h: &mut Hist, mut row: Value, recheck_after: i64) -> Option<usize> {
    let txid = row["txid"].as_str()?.to_ascii_lowercase();
    if h.seen.insert(txid.clone()) {
        if needs_recheck(&row) && txid.len() == 64 && txid.bytes().all(|b| b.is_ascii_hexdigit()) {
            h.repairs.insert(txid, (recheck_after, MAX_RECHECKS));
        }
        h.items.push(row);
        return Some(h.items.len() - 1);
    }
    if needs_recheck(&row) {
        return None;
    }
    let index = h.items.iter().position(|old| {
        needs_recheck(old)
            && old["txid"]
                .as_str()
                .is_some_and(|s| s.eq_ignore_ascii_case(&txid))
    })?;
    let old = &h.items[index];
    if row["daa"].is_null() && !old["daa"].is_null() {
        row["daa"] = old["daa"].clone();
    }
    if row["time"].as_u64().unwrap_or(0) == 0 && old["time"].as_u64().is_some_and(|t| t > 0) {
        row["time"] = old["time"].clone();
    }
    h.items[index] = row;
    h.repairs.remove(&txid);
    Some(index)
}

// Light and full index responses may carry the ID in different fields.
// Exact tracked outpoints are independent evidence. A hash alone is not.
fn input_id(input: &Value, known: &TrackedCoins) -> Result<Option<String>, ()> {
    let mut id = None;
    for field in [
        &input["covenant_id"],
        &input["previous_outpoint"]["covenant_id"],
    ] {
        if field.is_null() {
            continue;
        }
        let cid = field
            .as_str()
            .filter(|s| crate::platform::is_hex64(s))
            .ok_or(())?
            .to_ascii_lowercase();
        if id.as_ref().is_some_and(|prior| prior != &cid) {
            return Err(());
        }
        id = Some(cid);
    }
    let Some(points) = input["previous_outpoint_hash"]
        .as_str()
        .and_then(|tx| known.positions.get(&tx.to_ascii_lowercase()))
    else {
        return Ok(id);
    };
    let Some(index) =
        exact_amount(&input["previous_outpoint_index"]).and_then(|i| u32::try_from(i).ok())
    else {
        return id.map(Some).ok_or(());
    };
    if let Some(tracked) = points.get(&index) {
        if tracked.is_empty() || id.as_ref().is_some_and(|given| given != tracked) {
            return Err(());
        }
        return Ok(Some(tracked.clone()));
    }
    Ok(id)
}

// The block walker declines an unowned child if two tracked projects can
// reproduce its script. Keep the same uncertainty when replaying a journal
// that only retained the contract name and state.
fn competing_child(
    owners: &crate::platform::LineageOwners,
    prior: &HashSet<String>,
    foreign: &HashSet<String>,
    output: &Value,
) -> bool {
    let Some(name) = output["contract"].as_str() else {
        return false;
    };
    if foreign.is_empty() || prior.is_empty() {
        return false;
    }
    let project = |id: &String| {
        owners
            .projects
            .get(owners.coins.get(id)?["project_id"].as_str()?)
    };
    let state = hex::decode(output["state_hex"].as_str().unwrap_or("")).unwrap_or_default();
    let Some(redeem) = prior.iter().find_map(|id| {
        let compiled = project(id)?["compiled"].get(name)?;
        crate::platform::redeem_for(compiled, &state)
            .or_else(|| hex::decode(compiled["script_hex"].as_str()?).ok())
    }) else {
        return false;
    };
    foreign.iter().filter_map(project).any(|p| {
        let skip = crate::platform::companion_names(p);
        p["compiled"]
            .as_object()
            .into_iter()
            .flatten()
            .any(|(name, c)| {
                !skip.contains(name)
                    && (c["script_hex"]
                        .as_str()
                        .and_then(|s| hex::decode(s).ok())
                        .as_ref()
                        == Some(&redeem)
                        || crate::platform::redeem_for(c, &state).as_ref() == Some(&redeem))
            })
    })
}

// Apply the same rules to new observations and the append-only journal.
// A spent foreign ID takes precedence over a matching redeem script.
fn restore_membership(row: &mut Value, cids: &HashSet<String>, known: &TrackedCoins) {
    let mut uncertain = row["lineage_complete"] == false;
    let Some(inputs) = row["inputs"].as_array_mut() else {
        return;
    };
    let mut prior = HashSet::new();
    let mut foreign = HashSet::new();
    let mut event_in = false;
    for input in inputs {
        match input_id(input, known) {
            Ok(Some(cid)) => {
                if input["event"] == true || cids.contains(&cid) {
                    input["event"] = json!(true);
                    prior.insert(cid.clone());
                } else {
                    foreign.insert(cid.clone());
                }
                input["covenant_id"] = json!(cid);
            }
            Err(()) => uncertain = true,
            Ok(None) => {}
        }
        event_in |= input["event"] == true;
    }
    let txid = row["txid"].as_str().unwrap_or("").to_ascii_lowercase();
    let Some(outputs) = row["outputs"].as_array_mut() else {
        return;
    };
    for output in outputs.iter_mut() {
        let Some(cid) = output["covenant_id"].as_str().map(str::to_ascii_lowercase) else {
            continue;
        };
        if !event_in
            && known
                .genesis
                .get(&cid)
                .is_some_and(|genesis| genesis != &txid)
        {
            uncertain = true;
        }
        let unowned = !cids.contains(&cid) && !prior.contains(&cid);
        let elsewhere =
            unowned && (foreign.contains(&cid) || known.owners.coins.contains_key(&cid));
        let ambiguous =
            unowned && !elsewhere && competing_child(&known.owners, &prior, &foreign, output);
        if elsewhere || ambiguous {
            uncertain |= ambiguous;
            output["event"] = json!(false);
            if let Some(fields) = output.as_object_mut() {
                fields.remove("contract");
                fields.remove("state_hex");
            }
        } else if event_in
            && output["event"] == true
            && (!cids.is_empty() || !prior.is_empty())
            && !cids.contains(&cid)
            && !prior.contains(&cid)
            && !output["contract"].as_str().is_some_and(|s| !s.is_empty())
        {
            output["event"] = json!(false);
        }
    }
    let event_out = outputs.iter().any(|o| o["event"] == true);
    if uncertain {
        row["lineage_complete"] = json!(false);
        row["kind"] = json!("unknown");
    } else if event_in {
        row["kind"] = json!(if event_out { "move" } else { "end" });
    }
}

fn order(a: &Value, b: &Value) -> std::cmp::Ordering {
    (
        a["time"].as_u64().unwrap_or(0),
        a["txid"].as_str().unwrap_or(""),
    )
        .cmp(&(
            b["time"].as_u64().unwrap_or(0),
            b["txid"].as_str().unwrap_or(""),
        ))
}

/// Called by the block walk when a transaction spends a followed coin of event `pid`.
pub fn note(pid: &str, txid: &str) {
    enqueue(pid, txid, 0);
}

fn enqueue(pid: &str, txid: &str, delay: i64) {
    let txid = txid.to_ascii_lowercase();
    let mut st = state().lock().unwrap();
    load_hist(&mut st, pid);
    if st
        .hist
        .get(pid)
        .map(|h| h.seen.contains(&txid) || h.capped)
        .unwrap_or(false)
    {
        return;
    }
    queue(
        &mut st,
        Job {
            pid: pid.to_string(),
            txid,
            tries: 0,
            not_before: now_s() + delay,
            repair: false,
        },
    );
}

fn queue(st: &mut State, job: Job) {
    if !st.queued.insert((job.pid.clone(), job.txid.clone())) {
        return;
    }
    st.pending.push_back(job);
    if !st.started {
        if let Ok(h) = tokio::runtime::Handle::try_current() {
            st.started = true;
            h.spawn(worker());
        }
    }
}

// Only an active scan can request a repair, at most one per scan interval
// globally. Rechecks bypass the normal retry loop and spend their budget
// even on network failures. Never requeue a repaired or pending identity.
fn schedule_repair(st: &mut State, pid: &str, now: i64) {
    if now < st.next_repair || st.pending.iter().any(|j| j.repair) {
        return;
    }
    let Some(h) = st.hist.get_mut(pid) else {
        return;
    };
    let Some((txid, (due, left))) = h
        .repairs
        .iter_mut()
        .find(|(_, (due, left))| *due <= now && *left > 0)
    else {
        return;
    };
    let txid = txid.clone();
    if st.queued.contains(&(pid.to_string(), txid.clone())) {
        return;
    }
    *left -= 1;
    *due = now + REPAIR_DELAY;
    st.next_repair = now + SCAN_EVERY;
    queue(
        st,
        Job {
            pid: pid.to_string(),
            txid,
            tries: 0,
            not_before: now,
            repair: true,
        },
    );
}

/// Makes sure the worker runs and that the newest coins of an event are queued.
fn touch(pid: &str) {
    let t = now_s();
    let scan = {
        let mut st = state().lock().unwrap();
        st.active.insert(pid.to_string(), t);
        if st.active.len() > 2000 {
            st.active.retain(|_, v| t - *v < ACTIVE_FOR);
        }
        let due = st
            .scanned
            .get(pid)
            .map(|s| t - *s >= SCAN_EVERY)
            .unwrap_or(true);
        if due {
            st.scanned.insert(pid.to_string(), t);
        }
        due
    };
    if scan {
        scan_heads(pid);
    }
}

/// Queues the transaction behind every coin the store knows for the event. The walk back from
/// there finds the rest.
fn scan_heads(pid: &str) {
    for c in crate::platform::event_coin_rows(pid) {
        if let Some(t) = c["txid"].as_str() {
            enqueue(pid, t, 0);
        }
    }
    let mut st = state().lock().unwrap();
    load_hist(&mut st, pid);
    schedule_repair(&mut st, pid, now_s());
}

async fn worker() {
    let client = crate::payer_resolver::client();
    let mut last_scan = 0i64;
    loop {
        tokio::time::sleep(PACE).await;
        let t = now_s();
        if t - last_scan >= SCAN_EVERY {
            last_scan = t;
            let pids: Vec<String> = {
                let st = state().lock().unwrap();
                st.active
                    .iter()
                    .filter(|(_, v)| t - **v < ACTIVE_FOR)
                    .map(|(k, _)| k.clone())
                    .collect()
            };
            for p in pids {
                scan_heads(&p);
            }
        }
        let job = {
            let mut st = state().lock().unwrap();
            let n = st.pending.len();
            let mut pick = None;
            for _ in 0..n {
                let j = st.pending.pop_front().unwrap();
                if j.not_before <= t {
                    pick = Some(j);
                    break;
                }
                st.pending.push_back(j);
            }
            pick
        };
        let Some(job) = job else { continue };
        let done = resolve(&client, &job).await;
        let mut st = state().lock().unwrap();
        match done {
            Ok(()) => {
                st.queued.remove(&(job.pid.clone(), job.txid.clone()));
            }
            Err(e) => {
                if job.repair || job.tries + 1 >= MAX_TRIES || e.starts_with("final:") {
                    st.queued.remove(&(job.pid.clone(), job.txid.clone()));
                } else {
                    let wait = (5i64 << job.tries.min(6)).min(300);
                    st.pending.push_back(Job {
                        tries: job.tries + 1,
                        not_before: now_s() + wait,
                        ..job
                    });
                }
            }
        }
    }
}

async fn get_json(client: &reqwest::Client, url: &str) -> Result<Value, String> {
    let r = tokio::time::timeout(
        REQ_TIMEOUT,
        client.get(url).header("accept", "application/json").send(),
    )
    .await
    .map_err(|_| "timeout".to_string())?
    .map_err(|e| e.to_string())?;
    let status = r.status();
    if status == StatusCode::NOT_FOUND {
        return Err("not_found".into());
    }
    if !status.is_success() {
        return Err(format!("status {status}"));
    }
    let bytes = r.bytes().await.map_err(|e| e.to_string())?;
    if bytes.len() > 4 * 1024 * 1024 {
        return Err("final: answer too large".into());
    }
    serde_json::from_slice(&bytes).map_err(|e| e.to_string())
}

async fn daa_of(client: &reqwest::Client, base: &str, block: &str) -> Option<String> {
    if block.len() != 64 || !block.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    if let Some((d, _)) = state().lock().unwrap().block_daa.get(block) {
        return Some(d.clone());
    }
    let v = get_json(
        client,
        &format!("{base}/blocks/{block}?includeTransactions=false"),
    )
    .await
    .ok()?;
    let d = v["header"]["daaScore"]
        .as_str()
        .map(String::from)
        .or_else(|| v["header"]["daaScore"].as_u64().map(|n| n.to_string()))?;
    let mut st = state().lock().unwrap();
    if st.block_daa.len() > 4000 {
        st.block_daa.clear();
    }
    st.block_daa.insert(block.to_string(), (d.clone(), now_s()));
    Some(d)
}

async fn resolve(client: &reqwest::Client, job: &Job) -> Result<(), String> {
    let base = crate::payer_resolver::base_url();
    let Some(p) = crate::platform::project_json(&job.pid) else {
        return Err("final: no such event".into());
    };
    let doc = get_json(
        client,
        &format!(
            "{base}/transactions/{}?inputs=true&outputs=true&resolve_previous_outpoints=light",
            job.txid
        ),
    )
    .await?;
    if doc["transaction_id"]
        .as_str()
        .map(|s| !s.eq_ignore_ascii_case(&job.txid))
        .unwrap_or(true)
    {
        return Err("final: the index answered for another transaction".into());
    }
    if doc["is_accepted"].as_bool() != Some(true) {
        return Err("not accepted yet".into());
    }
    let block = doc["accepting_block_hash"]
        .as_str()
        .unwrap_or("")
        .to_string();
    let daa = daa_of(client, &base, &block).await;
    let (cids, known) = event_evidence(&job.pid);
    let (entry, back) = build_with_evidence(&p, &doc, daa, &cids, &known);
    let Some(entry) = entry else {
        return Err("unreadable transaction".into());
    };
    if needs_recheck(&entry) && job.tries < 2 {
        return Err("waiting for resolved outpoints".into());
    }
    let mut st = state().lock().unwrap();
    load_hist(&mut st, &job.pid);
    let h = st.hist.get_mut(&job.pid).unwrap();
    if h.items.len() >= MAX_ITEMS && !h.seen.contains(&job.txid) {
        h.capped = true;
        return Ok(());
    }
    if let Some(index) = remember(h, entry, now_s() + REPAIR_DELAY) {
        if let Some(f) = file_of(&job.pid) {
            let _ = std::fs::create_dir_all(std::path::Path::new(&f).parent().unwrap());
            use std::io::Write;
            if let Ok(mut fh) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&f)
            {
                let _ = writeln!(fh, "{}", h.items[index]);
            }
        }
        h.items.sort_by(order);
    }
    drop(st);
    for t in back {
        enqueue(&job.pid, &t, 0);
    }
    Ok(())
}

#[derive(Default)]
struct TrackedCoins {
    positions: HashMap<String, HashMap<u32, String>>,
    genesis: HashMap<String, String>,
    owners: crate::platform::LineageOwners,
}

fn event_evidence(pid: &str) -> (HashSet<String>, TrackedCoins) {
    let (ids, mut known) = collect_evidence(&crate::platform::event_coin_rows(pid));
    known.owners = crate::platform::LineageOwners::current();
    (ids, known)
}

fn collect_evidence(coins: &[Value]) -> (HashSet<String>, TrackedCoins) {
    let mut ids = HashSet::new();
    let mut known = TrackedCoins::default();
    for coin in coins {
        let Some(id) = coin["covenant_id"]
            .as_str()
            .filter(|s| crate::platform::is_hex64(s))
        else {
            continue;
        };
        let id = id.to_ascii_lowercase();
        ids.insert(id.clone());
        if let Some(tx) = coin["genesis_txid"]
            .as_str()
            .filter(|s| crate::platform::is_hex64(s))
        {
            known.genesis.insert(id.clone(), tx.to_ascii_lowercase());
        }
        for point in std::iter::once(coin).chain(coin["history"].as_array().into_iter().flatten()) {
            if let (Some(tx), Some(index)) = (
                point["txid"]
                    .as_str()
                    .filter(|s| crate::platform::is_hex64(s)),
                exact_amount(&point["index"]).and_then(|n| u32::try_from(n).ok()),
            ) {
                let entry = known
                    .positions
                    .entry(tx.to_ascii_lowercase())
                    .or_default()
                    .entry(index)
                    .or_insert_with(|| id.clone());
                if *entry != id {
                    entry.clear(); // conflicting ownership, never choose by iteration order
                }
            }
        }
    }
    (ids, known)
}

fn exact_amount(v: &Value) -> Option<u64> {
    if let Some(n) = v.as_u64() {
        return Some(n);
    }
    let text = v.as_str()?;
    if text.is_empty() || !text.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    text.parse().ok()
}

fn resolved_amount(input: &Value) -> Option<u64> {
    let light = &input["previous_outpoint_amount"];
    let full = &input["previous_outpoint"]["amount"];
    match (light.is_null(), full.is_null()) {
        (true, _) => exact_amount(full),
        (_, true) => exact_amount(light),
        _ => exact_amount(light).filter(|n| Some(*n) == exact_amount(full)),
    }
}

// The complete REST response has one row per index. Historical rows omitted
// input positions, but retained output indices. Never fill gaps with zero.
fn exact_fee(inputs: &[Value], outputs: &[Value]) -> Option<u64> {
    let sum = |rows: &[Value]| {
        rows.iter().try_fold(0u64, |total, row| {
            total.checked_add(exact_amount(&row["sompi"])?)
        })
    };
    // Older rows can lack outpoint metadata. When present it must not
    // identify the same funding coin twice, including after journal replay.
    let mut prevouts: HashMap<String, HashSet<Option<u32>>> = HashMap::new();
    for input in inputs {
        let position = &input["previous_outpoint_index"];
        let index = if position.is_null() {
            None
        } else {
            Some(u32::try_from(exact_amount(position)?).ok()?)
        };
        if let Some(hash) = input["previous_outpoint_hash"].as_str() {
            let positions = prevouts.entry(hash.to_ascii_lowercase()).or_default();
            if (!positions.is_empty() && (index.is_none() || positions.contains(&None)))
                || !positions.insert(index)
            {
                return None;
            }
        }
    }
    if inputs.is_empty()
        || outputs.is_empty()
        || outputs
            .iter()
            .enumerate()
            .any(|(i, row)| row["index"].as_u64() != Some(i as u64))
    {
        return None;
    }
    sum(inputs)?.checked_sub(sum(outputs)?)
}

fn restore_amounts(row: &mut Value) {
    // Older versions collapsed missing fields to the string "0". The journal
    // is append-only. Reject ambiguous amounts in memory without rewriting it.
    let old = row.get("amounts_complete").is_none();
    // Both numeric and string journal amounts are accepted. Always expose
    // exact decimal strings to browsers, including above Number.MAX_SAFE_INTEGER.
    for kind in ["inputs", "outputs"] {
        if let Some(rows) = row.get_mut(kind).and_then(Value::as_array_mut) {
            for item in rows.iter_mut().filter(|v| v.is_object()) {
                let amount = exact_amount(&item["sompi"]).filter(|n| !old || *n != 0);
                item["sompi"] = json!(amount.map(|n| n.to_string()));
            }
        }
    }
    let fee = row["inputs"]
        .as_array()
        .zip(row["outputs"].as_array())
        .and_then(|(inputs, outputs)| exact_fee(inputs, outputs))
        .filter(|n| {
            (old || row["amounts_complete"] == true) && Some(*n) == exact_amount(&row["fee"])
        });
    row["amounts_complete"] = json!(fee.is_some());
    row["fee"] = json!(fee.map(|n| n.to_string()));
}

pub fn incomplete_amounts(entry: &Value) -> bool {
    entry["amounts_complete"] == false
}

fn needs_recheck(entry: &Value) -> bool {
    incomplete_amounts(entry) || entry["lineage_complete"] == false
}

/// One REST transaction document to an entry, and the earlier transactions to read next.
/// `cids` are the covenant ids the event is known by.
pub fn build_entry(
    p: &Value,
    doc: &Value,
    daa: Option<String>,
    cids: &HashSet<String>,
) -> (Option<Value>, Vec<String>) {
    build_with_evidence(p, doc, daa, cids, &TrackedCoins::default())
}

pub(crate) fn build_entry_with_coins(
    p: &Value,
    doc: &Value,
    daa: Option<String>,
    cids: &HashSet<String>,
    rows: &[Value],
) -> (Option<Value>, Vec<String>) {
    let (_, mut known) = collect_evidence(rows);
    known.owners = crate::platform::LineageOwners::current();
    build_with_evidence(p, doc, daa, cids, &known)
}

fn build_with_evidence(
    p: &Value,
    doc: &Value,
    daa: Option<String>,
    cids: &HashSet<String>,
    known: &TrackedCoins,
) -> (Option<Value>, Vec<String>) {
    let txid = doc["transaction_id"]
        .as_str()
        .unwrap_or("")
        .to_ascii_lowercase();
    if txid.len() != 64 || !txid.bytes().all(|b| b.is_ascii_hexdigit()) {
        return (None, vec![]);
    }
    let time = doc["accepting_block_time"]
        .as_u64()
        .or_else(|| doc["block_time"].as_u64())
        .unwrap_or(0);
    let ins = doc["inputs"].as_array().cloned().unwrap_or_default();
    let outs = doc["outputs"].as_array().cloned().unwrap_or_default();
    let is_event_cid = |c: &Value| {
        c.as_str()
            .map(|s| cids.contains(&s.to_ascii_lowercase()))
            .unwrap_or(false)
    };
    let mut conflict = false;
    let mut inputs = vec![];
    let indexed = ins.iter().any(|i| i.get("index").is_some());
    let mut indexed_inputs_ok = true;
    for (pos, i) in ins.iter().enumerate() {
        if indexed && exact_amount(&i["index"]) != Some(pos as u64) {
            indexed_inputs_ok = false;
        }
        let previous_index =
            exact_amount(&i["previous_outpoint_index"]).and_then(|n| u32::try_from(n).ok());
        if !i["previous_outpoint_index"].is_null() && previous_index.is_none() {
            indexed_inputs_ok = false;
        }
        let cid = input_id(i, known).unwrap_or_else(|_| {
            conflict = true;
            None
        });
        inputs.push(json!({
            "address": i["previous_outpoint_address"],
            "sompi": resolved_amount(i).map(|amount| amount.to_string()),
            "previous_outpoint_hash": i["previous_outpoint_hash"],
            "previous_outpoint_index": previous_index,
            "covenant_id": cid,
            "event": false,
        }));
    }
    // Contract and state of the event coins this transaction made, when it can be read.
    let populated: Option<Vec<_>> = outs
        .iter()
        .enumerate()
        .map(|(index, o)| {
            if exact_amount(&o["index"])? != index as u64 {
                return None;
            }
            Some((
                exact_amount(&o["amount"])?,
                hex::decode(o["script_public_key"].as_str()?).ok()?,
            ))
        })
        .collect();
    let lineage: HashMap<u32, (String, Vec<u8>)> = populated
        .map(|outputs| {
            let view = crate::chain_discovery::TxView {
                tx_id: txid.clone(),
                inputs: vec![],
                outputs,
                payload: hex::decode(doc["payload"].as_str().unwrap_or("")).unwrap_or_default(),
            };
            crate::platform::lineage_outputs(p, &view)
                .into_iter()
                .map(|(i, c, st, _rd, _v)| (i, (c, st)))
                .collect()
        })
        .unwrap_or_default();
    let mut outputs = vec![];
    for o in &outs {
        let idx = exact_amount(&o["index"]).and_then(|n| u32::try_from(n).ok());
        // A transaction may also advance an independent covenant. Merely
        // sharing this transaction does not make its output part of the event.
        let cid_ok =
            is_event_cid(&o["covenant_id"]) || idx.is_some_and(|n| lineage.contains_key(&n));
        let mut row = json!({ "index": idx, "address": o["script_public_key_address"], "sompi": exact_amount(&o["amount"]).map(|amount| amount.to_string()), "covenant_id": o["covenant_id"], "event": cid_ok });
        if let Some((name, st)) = idx.and_then(|n| lineage.get(&n)) {
            row["contract"] = json!(name);
            row["state_hex"] = json!(hex::encode(st));
        }
        outputs.push(row);
    }
    let fee = if indexed_inputs_ok {
        exact_fee(&inputs, &outputs)
    } else {
        None
    };
    let payload_len = doc["payload"].as_str().map(|s| s.len() / 2).unwrap_or(0);
    let mut entry = json!({
        "txid": txid, "time": time, "daa": daa, "kind": "start",
        "inputs": inputs, "outputs": outputs,
        "fee": fee.map(|n| n.to_string()), "amounts_complete": fee.is_some(), "payload_len": payload_len,
    });
    if conflict {
        entry["lineage_complete"] = json!(false);
    }
    restore_membership(&mut entry, cids, known);
    let back = entry["inputs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|input| input["event"] == true && entry["lineage_complete"] != false)
        .filter_map(|input| {
            input["previous_outpoint_hash"]
                .as_str()
                .map(str::to_ascii_lowercase)
        })
        .collect();
    (Some(entry), back)
}

// ── aggregates ───────────────────────────────────────────────────────────────

/// Count a successor's increase once, independently of any address split.
fn event_deposit(e: &Value) -> Option<u128> {
    if needs_recheck(e) {
        return None;
    }
    let total = |side: &str| {
        e[side]
            .as_array()?
            .iter()
            .filter(|row| row["event"] == true)
            .try_fold(0u64, |sum, row| {
                sum.checked_add(exact_amount(&row["sompi"])?)
            })
    };
    Some(u128::from(
        total("outputs")?.saturating_sub(total("inputs")?),
    ))
}

fn participant(row: &Value) -> Option<&str> {
    row["address"].as_str().filter(|s| !s.trim().is_empty())
}

// A foreign covenant may change its locking script while retaining every
// sompi. Only a balanced ID can be removed from both sides with certainty.
fn participant_balances(e: &Value) -> Option<BTreeMap<&str, (i128, bool)>> {
    let mut balances: BTreeMap<&str, (i128, bool)> = BTreeMap::new();
    let mut foreign: HashMap<String, i128> = HashMap::new();
    for (side, sign) in [("inputs", -1), ("outputs", 1)] {
        for row in e[side].as_array().into_iter().flatten() {
            if row["event"] == true {
                continue;
            }
            let amount = exact_amount(&row["sompi"])?;
            if amount == 0 {
                continue;
            }
            let delta = sign * i128::from(amount);
            if let Some(cid) = row["covenant_id"].as_str().filter(|s| !s.is_empty()) {
                *foreign.entry(cid.to_ascii_lowercase()).or_default() += delta;
                continue;
            }
            let (net, actor) = balances.entry(participant(row)?).or_default();
            *net += delta;
            *actor |= sign < 0;
        }
    }
    foreign
        .values()
        .all(|total| *total == 0)
        .then_some(balances)
}

#[derive(Default)]
struct Unattributed {
    transactions: usize,
    deposited: u128,
}

impl Unattributed {
    fn add(&mut self, deposit: u128) {
        self.transactions += 1;
        self.deposited += deposit;
    }

    fn annotate(&self, mut v: Value) -> Value {
        if self.transactions > 0 {
            v["unattributed_transactions"] = json!(self.transactions);
            v["unattributed_deposited"] = json!(self.deposited.to_string());
        }
        v
    }
}

/// Per address facts of one entry: (address, net received, estimated deposit share, was actor).
pub fn flows(e: &Value) -> Vec<(String, i128, u128, bool)> {
    let Some(added) = event_deposit(e) else {
        return vec![];
    };
    address_flows(e, added).unwrap_or_default()
}

type AddressFlow = (String, i128, u128, bool);

fn address_flows(e: &Value, added: u128) -> Option<Vec<AddressFlow>> {
    let balances = participant_balances(e)?;
    let spent = balances
        .values()
        .map(|(net, _)| (-net).max(0) as u128)
        .sum::<u128>();
    if spent > u64::MAX as u128 {
        return None;
    }
    // Attribute whole sompi using largest remainders. Equal fractions are
    // resolved by address order, independent of transaction input order.
    let mut result = Vec::with_capacity(balances.len());
    let mut fractions = Vec::new();
    let mut remainder = added;
    for (address, (net, actor)) in balances {
        let mut share = 0;
        if net < 0 && added > 0 {
            let weighted = added * net.unsigned_abs();
            share = weighted / spent;
            remainder -= share;
            fractions.push((std::cmp::Reverse(weighted % spent), result.len()));
        }
        result.push((address.to_string(), net, share, actor));
    }
    if spent > 0 && remainder > 0 {
        fractions.sort_unstable();
        // Each fractional part is below one, so the sum is below the row count.
        for (_, index) in fractions.into_iter().take(remainder as usize) {
            result[index].2 += 1;
        }
    }
    Some(result)
}

pub fn leaderboard(items: &[Value], by: &str, since: u64, until: u64, limit: usize) -> Vec<Value> {
    #[derive(Default)]
    struct Row {
        received: u128,
        spent: u128,
        deposited: u128,
        moves: u64,
        first: u64,
        last: u64,
    }
    let mut rows: BTreeMap<String, Row> = BTreeMap::new();
    for e in items {
        let t = e["time"].as_u64().unwrap_or(0);
        if t < since || t > until {
            continue;
        }
        for (a, net, dep, actor) in flows(e) {
            let r = rows.entry(a).or_default();
            if net > 0 {
                r.received += net as u128;
            } else {
                r.spent += (-net) as u128;
            }
            r.deposited += dep;
            if actor {
                r.moves += 1;
            }
            if r.first == 0 || t < r.first {
                r.first = t;
            }
            r.last = r.last.max(t);
        }
    }
    let mut v: Vec<(String, Row)> = rows.into_iter().collect();
    let key = |r: &Row| -> u128 {
        match by {
            "deposited" => r.deposited,
            "moves" => r.moves as u128,
            "spent" => r.spent,
            _ => r.received,
        }
    };
    v.retain(|(_, r)| key(r) > 0);
    v.sort_by(|a, b| key(&b.1).cmp(&key(&a.1)).then(a.0.cmp(&b.0)));
    v.truncate(limit);
    v.into_iter()
        .enumerate()
        .map(|(i, (a, r))| json!({ "rank": i + 1, "address": a, "value": key(&r).to_string(), "received": r.received.to_string(), "spent": r.spent.to_string(), "deposited": r.deposited.to_string(), "moves": r.moves, "first_time": r.first, "last_time": r.last }))
        .collect()
}

fn day_of(ms: u64) -> String {
    let days = (ms / 86_400_000) as i64;
    // civil from days (Howard Hinnant)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    format!("{:04}-{:02}-{:02}", if m <= 2 { y + 1 } else { y }, m, d)
}

pub fn stats(items: &[Value]) -> Value {
    #[derive(Default)]
    struct Day {
        txs: u64,
        deposited: u128,
        received: u128,
        unattributed: Unattributed,
    }
    let mut addrs: HashSet<String> = HashSet::new();
    let mut deposited: u128 = 0;
    let mut received: u128 = 0;
    let mut unattributed = Unattributed::default();
    let mut days: BTreeMap<String, Day> = BTreeMap::new();
    for e in items {
        let day = day_of(e["time"].as_u64().unwrap_or(0));
        let d = days.entry(day).or_default();
        d.txs += 1;
        let Some(added) = event_deposit(e) else {
            continue;
        };
        deposited += added;
        d.deposited += added;
        let Some(addresses) = address_flows(e, added) else {
            unattributed.add(added);
            d.unattributed.add(added);
            continue;
        };
        for (a, net, _, actor) in addresses {
            if actor {
                addrs.insert(a);
            }
            if net > 0 {
                received += net as u128;
                d.received += net as u128;
            }
        }
    }
    let first = items.first();
    let last = items.last();
    let per_day: Vec<Value> = days
        .iter()
        .skip(days.len().saturating_sub(90))
        .map(|(day, d)| {
            d.unattributed.annotate(json!({
                "day": day, "txs": d.txs,
                "deposited": d.deposited.to_string(), "received": d.received.to_string()
            }))
        })
        .collect();
    annotate_lineage(items, unattributed.annotate(json!({
        "txs": items.len(), "players": addrs.len(),
        "excluded_amounts": items.iter().filter(|e| incomplete_amounts(e)).count(),
        "deposited": deposited.to_string(), "received": received.to_string(),
        "first_time": first.map(|e| e["time"].clone()), "first_daa": first.map(|e| e["daa"].clone()),
        "last_time": last.map(|e| e["time"].clone()), "last_daa": last.map(|e| e["daa"].clone()),
        "per_day": per_day,
    })))
}

fn annotate_lineage(items: &[Value], mut value: Value) -> Value {
    let count = items
        .iter()
        .filter(|row| row["lineage_complete"] == false)
        .count();
    if count > 0 {
        value["excluded_lineage"] = json!(count);
    }
    value
}

// ── http ─────────────────────────────────────────────────────────────────────

fn windows() -> &'static Mutex<HashMap<String, VecDeque<Instant>>> {
    static W: OnceLock<Mutex<HashMap<String, VecDeque<Instant>>>> = OnceLock::new();
    W.get_or_init(|| Mutex::new(HashMap::new()))
}
fn allow(key: &str, per_min: usize) -> bool {
    let mut m = windows().lock().unwrap();
    if m.len() > 20_000 {
        m.clear();
    }
    let q = m.entry(key.to_string()).or_default();
    let now = Instant::now();
    while q
        .front()
        .map(|t| now.duration_since(*t) > Duration::from_secs(60))
        .unwrap_or(false)
    {
        q.pop_front();
    }
    if q.len() >= per_min {
        return false;
    }
    q.push_back(now);
    true
}
fn reply(status: StatusCode, v: Value, max_age: u64) -> Response {
    let mut r = (status, Json(v)).into_response();
    if let Ok(h) = HeaderValue::from_str(&format!("private, max-age={max_age}")) {
        r.headers_mut().insert(header::CACHE_CONTROL, h);
    }
    r
}
fn err(status: StatusCode, msg: &str) -> Response {
    reply(status, json!({ "error": msg }), 0)
}

fn prepare(id: &str, headers: &HeaderMap) -> Result<String, Box<Response>> {
    let ip = headers
        .get("x-real-ip")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("local");
    if !allow(&format!("hist:{ip}"), READ_PER_IP_PER_MIN) {
        return Err(Box::new(err(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many history reads. Try again in a minute.",
        )));
    }
    let id = id.to_ascii_lowercase();
    if file_of(&id).is_none() || !crate::platform::project_exists(&id) {
        return Err(Box::new(err(StatusCode::NOT_FOUND, "No such event.")));
    }
    touch(&id);
    Ok(id)
}

fn status_of(id: &str, items: &[Value]) -> Value {
    // Use the same snapshot as the response, even if indexing continued.
    // Keep aggregation outside the shared history lock.
    let mut unattributed = Unattributed::default();
    let mut excluded = 0;
    for row in items {
        if incomplete_amounts(row) {
            excluded += 1;
        } else if participant_balances(row).is_none() {
            if let Some(added) = event_deposit(row) {
                unattributed.add(added);
            }
        }
    }
    let st = state().lock().unwrap();
    let h = st.hist.get(id);
    let waiting = st.queued.iter().filter(|(p, _)| p == id).count();
    let capped = h.is_some_and(|h| h.capped);
    drop(st);
    annotate_lineage(
        items,
        unattributed.annotate(json!({
            "excluded_amounts": excluded, "indexed": items.len(),
            "indexing": waiting > 0, "waiting": waiting, "capped": capped,
            "source": "api.kaspa.org and the Covex block walk"
        })),
    )
}

/// The event's history entries for the child coin count (child_coins.rs), and
/// whether the history is still being read. Keeps the history reading, as a history read does.
pub fn entries_for_children(id: &str) -> (Vec<Value>, bool) {
    touch(id);
    let items = snapshot(id);
    let indexing = state().lock().unwrap().queued.iter().any(|(p, _)| p == id);
    (items, indexing)
}

/// The event's history entries as read so far, without starting a read (platform::creator_hidden_now).
pub fn entries_snapshot(id: &str) -> Vec<Value> {
    snapshot(id)
}

fn snapshot(id: &str) -> Vec<Value> {
    let mut st = state().lock().unwrap();
    load_hist(&mut st, id);
    st.hist.get(id).map(|h| h.items.clone()).unwrap_or_default()
}

#[derive(serde::Deserialize, Default)]
struct ListQ {
    limit: Option<usize>,
    before: Option<String>,
    address: Option<String>,
    kind: Option<String>,
}

fn mentions(e: &Value, a: &str) -> bool {
    e["inputs"]
        .as_array()
        .into_iter()
        .flatten()
        .chain(e["outputs"].as_array().into_iter().flatten())
        .any(|x| x["address"].as_str() == Some(a))
}

async fn list_handler(
    Path(id): Path<String>,
    Query(q): Query<ListQ>,
    headers: HeaderMap,
) -> Response {
    let id = match prepare(&id, &headers) {
        Ok(i) => i,
        Err(r) => return *r,
    };
    let items = snapshot(&id);
    let limit = q.limit.unwrap_or(50).clamp(1, MAX_LIMIT);
    let before: Option<(u64, String)> = q
        .before
        .as_deref()
        .and_then(|b| b.split_once('-'))
        .map(|(t, x)| (t.parse().unwrap_or(u64::MAX), x.to_string()));
    let addr = q
        .address
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() < 100);
    let kind = q
        .kind
        .as_deref()
        .filter(|k| matches!(*k, "start" | "move" | "end"));
    let mut out: Vec<Value> = vec![];
    let mut next = None;
    for e in items.iter().rev() {
        if let Some((t, x)) = &before {
            let k = (
                e["time"].as_u64().unwrap_or(0),
                e["txid"].as_str().unwrap_or("").to_string(),
            );
            if k >= (*t, x.clone()) {
                continue;
            }
        }
        if let Some(a) = addr {
            if !mentions(e, a) {
                continue;
            }
        }
        if let Some(k) = kind {
            if e["kind"].as_str() != Some(k) {
                continue;
            }
        }
        if out.len() == limit {
            let l: &Value = out.last().unwrap();
            next = Some(format!(
                "{}-{}",
                l["time"],
                l["txid"].as_str().unwrap_or("")
            ));
            break;
        }
        out.push(e.clone());
    }
    reply(
        StatusCode::OK,
        json!({ "event": id, "note": NOTE, "state": status_of(&id, &items), "total": items.len(), "items": out, "next": next }),
        5,
    )
}

async fn stats_handler(Path(id): Path<String>, headers: HeaderMap) -> Response {
    let id = match prepare(&id, &headers) {
        Ok(i) => i,
        Err(r) => return *r,
    };
    let items = snapshot(&id);
    reply(
        StatusCode::OK,
        json!({ "event": id, "note": NOTE, "state": status_of(&id, &items), "stats": stats(&items) }),
        10,
    )
}

#[derive(serde::Deserialize, Default)]
struct BoardQ {
    by: Option<String>,
    limit: Option<usize>,
    since: Option<u64>,
    until: Option<u64>,
}

async fn board_handler(
    Path(id): Path<String>,
    Query(q): Query<BoardQ>,
    headers: HeaderMap,
) -> Response {
    let id = match prepare(&id, &headers) {
        Ok(i) => i,
        Err(r) => return *r,
    };
    let by = match q.by.as_deref().unwrap_or("received") {
        b @ ("received" | "deposited" | "moves" | "spent") => b.to_string(),
        _ => {
            return err(
                StatusCode::BAD_REQUEST,
                "by is received, deposited, moves or spent.",
            )
        }
    };
    let items = snapshot(&id);
    let rows = leaderboard(
        &items,
        &by,
        q.since.unwrap_or(0),
        q.until.unwrap_or(u64::MAX),
        q.limit.unwrap_or(10).clamp(1, MAX_BOARD),
    );
    reply(
        StatusCode::OK,
        json!({ "event": id, "note": NOTE, "by": by, "state": status_of(&id, &items), "rows": rows }),
        10,
    )
}

pub fn routes() -> Router {
    Router::new()
        .route("/site-history/:id", get(list_handler))
        .route("/site-history/:id/stats", get(stats_handler))
        .route("/site-history/:id/leaderboard", get(board_handler))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(
        txid: &str,
        time: u64,
        ins: Vec<(&str, u64, bool)>,
        outs: Vec<(&str, u64, bool)>,
    ) -> Value {
        json!({
            "txid": txid, "time": time, "daa": "1", "kind": "move",
            "inputs": ins.iter().map(|(a, v, e)| json!({"address": a, "sompi": v.to_string(), "event": e})).collect::<Vec<_>>(),
            "outputs": outs.iter().enumerate().map(|(i, (a, v, e))| json!({"index": i, "address": a, "sompi": v.to_string(), "event": e})).collect::<Vec<_>>(),
        })
    }

    #[test]
    fn a_winner_who_also_paid_the_fee_is_counted_by_net() {
        // alice funds 100 of fee money, the coin of 1000 pays out to alice 1000 plus change 90
        let e = entry(
            "t1",
            10,
            vec![("alice", 100, false), ("coin", 1000, true)],
            vec![("alice", 1090, false)],
        );
        let f = flows(&e);
        assert_eq!(f, vec![("alice".to_string(), 990, 0, true)]);
        // a plain mover who only gets change back has a negative net
        let e = entry(
            "t2",
            11,
            vec![("bob", 100, false), ("coin", 1000, true)],
            vec![("coin", 1000, true), ("bob", 90, false)],
        );
        let f = flows(&e);
        assert_eq!(f, vec![("bob".to_string(), -10, 0, true)]);
    }

    #[test]
    fn deposits_are_shared_by_what_each_address_put_in() {
        let e = entry(
            "t3",
            12,
            vec![("a", 300, false), ("b", 100, false), ("coin", 1000, true)],
            vec![("coin", 1400, true)],
        );
        let f = flows(&e);
        let a = f.iter().find(|x| x.0 == "a").unwrap();
        let b = f.iter().find(|x| x.0 == "b").unwrap();
        assert_eq!((a.2, b.2), (300, 100));
    }

    #[test]
    fn the_leaderboard_ranks_and_honours_the_time_window() {
        let items = vec![
            entry(
                "t1",
                10,
                vec![("a", 10, false), ("coin", 100, true)],
                vec![("a", 108, false)],
            ),
            entry(
                "t2",
                20,
                vec![("b", 10, false), ("coin", 100, true)],
                vec![("b", 160, false)],
            ),
            entry(
                "t3",
                30,
                vec![("a", 10, false), ("coin", 100, true)],
                vec![("a", 20, false)],
            ),
        ];
        let r = leaderboard(&items, "received", 0, u64::MAX, 10);
        assert_eq!(r[0]["address"], "b");
        assert_eq!(r[0]["value"], "150");
        assert_eq!(r[1]["address"], "a");
        let r = leaderboard(&items, "received", 25, u64::MAX, 10);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0]["address"], "a");
        let r = leaderboard(&items, "moves", 0, u64::MAX, 1);
        assert_eq!(r[0]["address"], "a");
        assert_eq!(r[0]["moves"], 2);
    }

    #[test]
    fn stats_count_transactions_players_and_days() {
        let items = vec![
            entry(
                "t1",
                86_400_000 * 20_000,
                vec![("a", 10, false)],
                vec![("coin", 100, true)],
            ),
            entry(
                "t2",
                86_400_000 * 20_001,
                vec![("b", 10, false), ("coin", 100, true)],
                vec![("b", 100, false)],
            ),
        ];
        let s = stats(&items);
        assert_eq!(s["txs"], 2);
        assert_eq!(s["players"], 2);
        assert_eq!(s["per_day"].as_array().unwrap().len(), 2);
        assert_eq!(day_of(0), "1970-01-01");
        assert_eq!(day_of(86_400_000 * 20_000), "2024-10-04");
    }

    #[test]
    fn a_rest_document_becomes_a_start_entry_and_walks_back_through_event_inputs() {
        let cid = "de".repeat(32);
        let doc = json!({
            "transaction_id": "ab".repeat(32), "is_accepted": true, "accepting_block_time": 1796773412483u64, "payload": "",
            "inputs": [{"previous_outpoint_hash": "cd".repeat(32), "previous_outpoint_address": "kaspa:qpayer", "previous_outpoint_amount": 52500000u64, "covenant_id": null}],
            "outputs": [{"index": 0, "amount": 25000000u64, "script_public_key": "aa", "script_public_key_address": "kaspa:pcoin", "covenant_id": cid},
                        {"index": 1, "amount": 26752000u64, "script_public_key": "20ac", "script_public_key_address": "kaspa:qpayer", "covenant_id": null}],
        });
        let p = json!({ "record": { "contracts": [] }, "compiled": {} });
        let mut cids = HashSet::new();
        cids.insert(cid.clone());
        let (e, back) = build_entry(&p, &doc, Some("613524381".into()), &cids);
        let e = e.unwrap();
        assert_eq!(e["kind"], "start");
        assert!(back.is_empty());
        assert_eq!(e["outputs"][0]["event"], true);
        assert_eq!(e["outputs"][1]["event"], false);
        assert_eq!(e["fee"], "748000");
        // a later move spends the coin: its event input sends the walk back to the start
        let doc2 = json!({
            "transaction_id": "ef".repeat(32), "is_accepted": true, "accepting_block_time": 1796773500000u64, "payload": "",
            "inputs": [{"previous_outpoint_hash": "ab".repeat(32), "previous_outpoint_address": "kaspa:pcoin", "previous_outpoint_amount": 25000000u64, "covenant_id": cid}],
            "outputs": [{"index": 0, "amount": 24000000u64, "script_public_key": "20ac", "script_public_key_address": "kaspa:qwinner", "covenant_id": null}],
        });
        let (e2, back2) = build_entry(&p, &doc2, None, &cids);
        assert_eq!(e2.unwrap()["kind"], "end");
        assert_eq!(back2, vec!["ab".repeat(32)]);
    }

    fn observed(amount: Value) -> Value {
        json!({
            "transaction_id": "d0".repeat(32), "is_accepted": true,
            "inputs": [{"index": 0, "previous_outpoint_hash": "e1".repeat(32), "previous_outpoint_index": 1,
                "previous_outpoint_amount": amount, "previous_outpoint_address": "alice"}],
            "outputs": [{"index": 0, "amount": "9007199254740993", "script_public_key": "aa",
                "script_public_key_address": "bob"}],
        })
    }

    fn from_observation(doc: &Value) -> Value {
        build_entry(&json!({}), doc, None, &HashSet::new())
            .0
            .unwrap()
    }

    #[test]
    fn exact_fees_include_zero_and_keep_large_integer_precision() {
        let mut doc = observed(json!("9007199254740993"));
        let mut receipt = from_observation(&doc);
        assert_eq!(receipt["fee"], "0");
        assert_eq!(receipt["amounts_complete"], true);
        restore_amounts(&mut receipt);
        assert_eq!(receipt["fee"], "0");
        doc["inputs"][0]["previous_outpoint_amount"] = Value::Null;
        doc["inputs"][0]["previous_outpoint"] = json!({"amount":9007199254741000u64});
        let receipt = from_observation(&doc);
        assert_eq!(receipt["fee"], "7");
        assert_eq!(receipt["inputs"][0]["previous_outpoint_index"], 1);
        assert_eq!(receipt["inputs"][0]["sompi"], "9007199254741000");
        assert_eq!(receipt["outputs"][0]["sompi"], "9007199254740993");
    }

    #[test]
    fn unavailable_or_inconsistent_amounts_cannot_invent_a_fee_deposit_or_payout() {
        let mut invalid = vec![
            Value::Null,
            json!(-5),
            json!(4.5),
            json!(0),
            json!("+5"),
            json!("18446744073709551616"),
            json!(""),
            json!("nine"),
        ]
        .into_iter()
        .map(observed)
        .collect::<Vec<_>>();
        let mut conflict = observed(json!(9007199254740997u64));
        conflict["inputs"][0]["previous_outpoint"] = json!({"amount":"9007199254740998"});
        invalid.push(conflict);
        for index in [Value::Null, json!(1), json!(4294967296u64)] {
            let mut gap = observed(json!(9007199254740997u64));
            gap["outputs"][0]["index"] = index;
            invalid.push(gap);
        }
        let mut missing = observed(json!(9007199254740997u64));
        missing["outputs"][0]["amount"] = Value::Null;
        invalid.push(missing);
        let mut duplicate = observed(json!(9007199254740997u64));
        let input = duplicate["inputs"][0].clone();
        duplicate["inputs"].as_array_mut().unwrap().push(input);
        duplicate["inputs"][1]["index"] = json!(1);
        invalid.push(duplicate.clone());
        duplicate["inputs"][1]["previous_outpoint_index"] = json!(2);
        duplicate["inputs"][1]["previous_outpoint_amount"] = json!(u64::MAX);
        invalid.push(duplicate);
        for row in invalid {
            let mut receipt = from_observation(&row);
            assert!(receipt["fee"].is_null());
            assert!(incomplete_amounts(&receipt));
            restore_amounts(&mut receipt);
            assert!(incomplete_amounts(&receipt));
            assert!(flows(&receipt).is_empty());
            assert!(leaderboard(&[receipt.clone()], "received", 0, u64::MAX, 10).is_empty());
            let totals = stats(&[receipt]);
            assert_eq!(totals["excluded_amounts"], 1);
            assert_eq!(totals["received"], "0");
            assert_eq!(totals["deposited"], "0");
        }
    }

    #[test]
    fn restored_numbers_keep_the_exact_display_and_deposit_above_js_precision() {
        let mut row = json!({
            "inputs":[{"address":"North","sompi":9007199254750493u64}],
            "outputs":[{"address":"Event","event":true,"index":0,"sompi":9007199254740993u64}],
            "fee":9500
        });
        restore_amounts(&mut row);
        assert_eq!(row["inputs"][0]["sompi"], "9007199254750493");
        assert_eq!(row["outputs"][0]["sompi"], "9007199254740993");
        assert_eq!(row["fee"], "9500");
        assert_eq!(stats(&[row])["deposited"], "9007199254740993");
    }

    #[test]
    fn shared_deposit_never_discards_the_remaining_sompi() {
        // Two equal contributions, one odd sompi and 9,501 sompi of fees.
        // The tie must resolve the same way regardless of input order.
        let mut ins = vec![("North", 100_004_751, false), ("East", 100_004_751, false)];
        for _ in 0..2 {
            let row = entry("one", 10, ins.clone(), vec![("Event", 200_000_001, true)]);
            assert_eq!(stats(std::slice::from_ref(&row))["deposited"], "200000001");
            let rows = leaderboard(&[row], "deposited", 0, u64::MAX, 10);
            assert_eq!(rows[0]["address"], "East");
            assert_eq!(rows[0]["deposited"], "100000001");
            assert_eq!(rows[1]["deposited"], "100000000");
            ins.reverse();
        }
        // The larger fractional remainder wins regardless of spelling.
        let row = entry(
            "two",
            20,
            vec![("North", 200_010_000, false), ("East", 100_005_000, false)],
            vec![("Event", 300_000_001, true)],
        );
        let rows = leaderboard(&[row], "deposited", 0, u64::MAX, 10);
        assert_eq!(rows[0]["address"], "North");
        assert_eq!(rows[0]["deposited"], "200000001");
        assert_eq!(rows[1]["deposited"], "100000000");
    }

    #[test]
    fn unresolved_inputs_keep_exact_totals_without_inventing_a_depositor() {
        let mut row = entry(
            "partial",
            10,
            vec![("North", 10_000_000, false), ("East", 190_009_500, false)],
            vec![("Event", 200_000_000, true)],
        );
        row["fee"] = json!("9500");
        for missing in [Value::Null, json!(""), json!(" "), json!(123)] {
            row["inputs"][1]["address"] = missing;
            restore_amounts(&mut row);
            assert_eq!(row["amounts_complete"], true);
            assert!(flows(&row).is_empty());
            assert!(
                leaderboard(std::slice::from_ref(&row), "deposited", 0, u64::MAX, 10).is_empty()
            );
            let totals = stats(std::slice::from_ref(&row));
            assert_eq!(totals["excluded_amounts"], 0);
            assert_eq!(totals["deposited"], "200000000");
            assert_eq!(totals["unattributed_transactions"], 1);
            assert_eq!(totals["unattributed_deposited"], "200000000");
            assert_eq!(totals["per_day"][0]["unattributed_deposited"], "200000000");
        }
        row["inputs"][0]["address"] = Value::Null;
        row["inputs"][1]["address"] = Value::Null;
        let totals = stats(&[row]);
        assert_eq!(totals["deposited"], "200000000");
        assert_eq!(totals["players"], 0);
    }

    #[test]
    fn returned_change_does_not_fund_someone_elses_deposit() {
        let mut row = entry(
            "change",
            20,
            vec![("North", 900_000_000, false), ("East", 100_009_500, false)],
            vec![("North", 900_000_000, false), ("Event", 100_000_000, true)],
        );
        row["fee"] = json!("9500");
        restore_amounts(&mut row);
        assert_eq!(
            flows(&row),
            vec![
                ("East".into(), -100_009_500, 100_000_000, true),
                ("North".into(), 0, 0, true)
            ]
        );
        let board = leaderboard(std::slice::from_ref(&row), "deposited", 0, u64::MAX, 10);
        assert_eq!(board.len(), 1);
        assert_eq!(board[0]["address"], "East");
        assert_eq!(board[0]["deposited"], "100000000");

        // We cannot identify whose change was returned. Keep the event
        // total, but do not infer who funded it from the input amounts.
        row["outputs"][0]["address"] = Value::Null;
        assert!(flows(&row).is_empty());
        let totals = stats(&[row]);
        assert_eq!(totals["deposited"], "100000000");
        assert_eq!(totals["unattributed_transactions"], 1);
        assert_eq!(totals["unattributed_deposited"], "100000000");
    }

    #[test]
    fn mixed_change_and_a_successor_reconcile_to_the_last_sompi() {
        let large = 9_007_199_254_750_993;
        let mut row = entry(
            "move",
            30,
            vec![
                ("North", large, false),
                ("East", 200_010_000, false),
                ("Event", 120_000_000, true),
            ],
            vec![
                ("North", large - 100_005_000, false),
                ("Event", 420_000_001, true),
                ("West", 7_000, false),
            ],
        );
        row["fee"] = json!("7999");
        restore_amounts(&mut row);
        assert_eq!(row["amounts_complete"], true);
        let split = flows(&row);
        assert_eq!(
            split,
            vec![
                ("East".into(), -200_010_000, 200_000_001, true),
                ("North".into(), -100_005_000, 100_000_000, true),
                ("West".into(), 7_000, 0, false),
            ]
        );
        let net = split.iter().map(|r| r.1).sum::<i128>();
        let deposit = split.iter().map(|r| r.2).sum::<u128>();
        assert_eq!(deposit, 300_000_001);
        assert_eq!(net + deposit as i128 + 7_999, 0);
        let totals = stats(&[row]);
        assert_eq!(totals["deposited"], "300000001");
        assert_eq!(totals["received"], "7000");
        assert!(totals.get("unattributed_transactions").is_none());
    }

    #[test]
    fn missing_addresses_and_missing_amounts_have_separate_evidence() {
        let day = 86_400_000;
        let mut start = entry(
            "start",
            day,
            vec![("East", 100_009_500, false)],
            vec![("Event", 100_000_000, true)],
        );
        start["fee"] = json!("9500");
        start["outputs"][0]["address"] = Value::Null;
        let mut add = entry(
            "add",
            2 * day,
            vec![("Event", 100_000_000, true), ("North", 5_009_500, false)],
            vec![("Event", 105_000_000, true)],
        );
        add["fee"] = json!("9500");
        add["inputs"][1]["address"] = Value::Null;
        let mut close = entry(
            "close",
            2 * day + 1,
            vec![("Event", 105_000_000, true)],
            vec![("South", 104_990_500, false)],
        );
        close["fee"] = json!("9500");
        close["outputs"][0]["address"] = Value::Null;
        let mut invalid = close.clone();
        invalid["txid"] = json!("excluded");
        invalid["fee"] = json!("9501");
        let mut items = [start, add, close, invalid];
        for row in &mut items {
            restore_amounts(row);
        }
        let totals = stats(&items);
        let state = status_of("isolated", &items);
        for report in [&totals, &state] {
            assert_eq!(report["unattributed_transactions"], 2);
            assert_eq!(report["unattributed_deposited"], "5000000");
            assert_eq!(report["excluded_amounts"], 1);
        }
        assert_eq!(state["indexed"], 4);
        assert_eq!(totals["players"], 1);
        assert_eq!(totals["deposited"], "105000000");
        let days = totals["per_day"].as_array().unwrap();
        assert!(days[0].get("unattributed_transactions").is_none());
        assert_eq!(days[1]["unattributed_transactions"], 2);
        assert_eq!(days[1]["unattributed_deposited"], "5000000");
        let rows = leaderboard(&items, "deposited", 0, u64::MAX, 10);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["address"], "East");
        assert_eq!(rows[0]["deposited"], "100000000");
    }

    #[test]
    fn exact_share_boundaries_do_not_overflow_or_exceed_the_net_contribution() {
        // Integer-parser boundary, not a claim about a real supply or coin.
        for first in [1, 100_000_000, u64::MAX / 2, u64::MAX - 1] {
            let mut row = entry(
                "boundary",
                40,
                vec![("North", first, false), ("East", u64::MAX - first, false)],
                vec![("Event", u64::MAX - 9_501, true)],
            );
            row["fee"] = json!("9501");
            restore_amounts(&mut row);
            let rows = flows(&row);
            assert_eq!(rows.len(), 2);
            assert!(rows
                .iter()
                .all(|(_, net, share, _)| *share <= net.unsigned_abs()));
            let sum: u128 = rows.iter().map(|r| r.2).sum();
            assert_eq!(sum + 9_501, u128::from(u64::MAX));
        }
    }

    #[test]
    fn historical_ambiguous_zero_and_mismatched_fees_are_unavailable() {
        let mut row =
            json!({"inputs":[{"sompi":"0"}],"outputs":[{"index":0,"sompi":"50"}],"fee":"0"});
        restore_amounts(&mut row);
        assert!(row["inputs"][0]["sompi"].is_null());
        assert!(row["fee"].is_null() && incomplete_amounts(&row));
        for (fee, complete) in [("0", false), ("1", true)] {
            let mut row =
                json!({"inputs":[{"sompi":"51"}],"outputs":[{"index":0,"sompi":"50"}],"fee":fee});
            restore_amounts(&mut row);
            assert_eq!(incomplete_amounts(&row), !complete);
        }
    }

    fn mixed_covenants() -> Value {
        let a = "aa".repeat(32);
        let b = "bb".repeat(32);
        json!({
            "transaction_id": "ce".repeat(32), "is_accepted": true,
            "inputs": [
                {"index":0, "previous_outpoint_hash":"01".repeat(32), "previous_outpoint_index":0, "previous_outpoint_amount":100_000_000, "previous_outpoint_address":"event", "covenant_id":a},
                {"index":1, "previous_outpoint_hash":"02".repeat(32), "previous_outpoint_index":0, "previous_outpoint_amount":200_000_000, "previous_outpoint_address":"other", "covenant_id":b},
                {"index":2, "previous_outpoint_hash":"03".repeat(32), "previous_outpoint_index":0, "previous_outpoint_amount":10_009_500, "previous_outpoint_address":"wallet"}
            ],
            "outputs": [
                {"index":0, "amount":110_000_000, "script_public_key":"aa", "script_public_key_address":"event", "covenant_id":a},
                {"index":1, "amount":200_000_000, "script_public_key":"ab", "script_public_key_address":"other", "covenant_id":b}
            ]
        })
    }

    #[test]
    fn unrelated_covenant_successor_is_not_an_event_deposit() {
        let doc = mixed_covenants();
        let cids = HashSet::from(["aa".repeat(32)]);
        let (row, back) = build_entry(&json!({}), &doc, None, &cids);
        let row = row.unwrap();
        assert_eq!(back, ["01".repeat(32)]);
        assert_eq!(row["fee"], "9500");
        assert_eq!(stats(&[row.clone()])["deposited"], "10000000");
        assert_eq!(row["outputs"][1]["event"], false);
        let board = leaderboard(&[row], "deposited", 0, u64::MAX, 10);
        assert_eq!(board.len(), 1);
        assert_eq!(board[0]["address"], "wallet");
        assert_eq!(board[0]["spent"], "10009500");
    }

    #[test]
    fn lineage_shared_new_child_is_unknown_until_the_owner_is_verified() {
        let p = json!({
            "record":{"contracts":[{"name":"Child"}]},
            "compiled":{"Child":{"script_hex":"6b0951","state_len":1,"code_prefix_hex":"6b","code_suffix_hex":"51"}}
        });
        let mut doc = mixed_covenants();
        doc["outputs"][0]["amount"] = json!(60_000_000);
        doc["outputs"].as_array_mut().unwrap().push(json!({
            "index":2, "amount":50_000_000, "covenant_id":"cc".repeat(32),
            "script_public_key":format!("aa20{}87", hex::encode(crate::platform::blake2b32(&[0x6b,0x09,0x51])))
        }));
        let mut cids = HashSet::from(["aa".repeat(32)]);
        let mut known = TrackedCoins::default();
        known.owners.coins = BTreeMap::from([
            ("aa".repeat(32), json!({"project_id":"A"})),
            ("bb".repeat(32), json!({"project_id":"B"})),
        ])
        .into();
        known.owners.projects =
            BTreeMap::from([("A".into(), p.clone()), ("B".into(), p.clone())]).into();
        let old = build_entry(&p, &doc, None, &cids).0.unwrap();
        let row = build_with_evidence(&p, &doc, None, &cids, &known)
            .0
            .unwrap();
        assert_eq!(row["lineage_complete"], false);
        assert_eq!(row["fee"], "9500");
        assert_eq!(event_deposit(&row), None);
        let mut history = Hist::default();
        restore_with_evidence(&mut history, &old.to_string(), &cids, &known);
        assert_eq!(event_deposit(&history.items[0]), None);
        cids.insert("cc".repeat(32));
        let verified = build_with_evidence(&p, &doc, None, &cids, &known)
            .0
            .unwrap();
        assert_eq!(event_deposit(&verified), Some(10_000_000));
    }

    #[test]
    fn lineage_tracks_exact_historical_outpoints_and_rejects_an_ambiguous_start() {
        let (cids, known) = collect_evidence(&[json!({
            "covenant_id":"AA".repeat(32), "txid":"ce".repeat(32), "index":0,
            "genesis_txid":"01".repeat(32), "history":[{"txid":"01".repeat(32),"index":0}]
        })]);
        let mut doc = mixed_covenants();
        doc["inputs"][0]["covenant_id"] = Value::Null;
        let old = build_entry(&json!({}), &doc, None, &cids).0.unwrap();
        let mut restored = Hist::default();
        restore_with_evidence(&mut restored, &old.to_string(), &cids, &known);
        assert_eq!(event_deposit(&restored.items[0]), Some(10_000_000));
        assert_eq!(restored.items[0]["kind"], "move");
        let build = |d: &Value| {
            build_with_evidence(&json!({}), d, None, &cids, &known)
                .0
                .unwrap()
        };
        let row = build(&doc);
        assert_eq!(event_deposit(&row), Some(10_000_000));
        assert_eq!(row["inputs"][0]["covenant_id"], "aa".repeat(32));
        doc["inputs"][0]["covenant_id"] = json!("bb".repeat(32));
        assert_eq!(build(&doc)["lineage_complete"], false);
        doc["inputs"][0]["covenant_id"] = Value::Null;
        for position in [json!(2), Value::Null] {
            doc["inputs"][0]["previous_outpoint_index"] = position;
            let unresolved = build(&doc);
            assert_eq!(unresolved["fee"], "9500");
            assert_eq!(unresolved["lineage_complete"], false);
            assert_eq!(event_deposit(&unresolved), None);
        }
    }

    #[test]
    fn lineage_input_uses_nested_identity_and_rejects_contradictions() {
        let cids = HashSet::from(["aa".repeat(32)]);
        let mut doc = mixed_covenants();
        doc["inputs"][0]["previous_outpoint"] = json!({"covenant_id":"AA".repeat(32)});
        doc["inputs"][0]["covenant_id"] = Value::Null;
        let (row, back) = build_entry(&json!({}), &doc, None, &cids);
        let row = row.unwrap();
        assert_eq!(event_deposit(&row), Some(10_000_000));
        assert_eq!(row["kind"], "move");
        assert_eq!(back, ["01".repeat(32)]);
        doc["inputs"][0]["covenant_id"] = json!("bb".repeat(32));
        let conflict = build_entry(&json!({}), &doc, None, &cids).0.unwrap();
        assert_eq!(conflict["fee"], "9500");
        assert_eq!(conflict["amounts_complete"], true);
        assert_eq!(conflict["lineage_complete"], false);
        assert_eq!(event_deposit(&conflict), None);
        assert!(flows(&conflict).is_empty());
        let mut history = Hist::default();
        remember(&mut history, conflict, 1);
        assert_eq!(history.repairs.len(), 1);
        assert_eq!(stats(&history.items)["excluded_lineage"], 1);
        remember(&mut history, row, 2);
        assert!(history.repairs.is_empty());
        assert_eq!(stats(&history.items)["deposited"], "10000000");
    }

    #[test]
    fn lineage_rotating_foreign_scripts_are_not_players() {
        let cids = HashSet::from(["aa".repeat(32)]);
        for address in [json!("other-next"), json!("other"), Value::Null] {
            let mut doc = mixed_covenants();
            doc["outputs"][1]["script_public_key_address"] = address;
            let row = build_entry(&json!({}), &doc, None, &cids).0.unwrap();
            assert_eq!(
                flows(&row),
                vec![("wallet".into(), -10_009_500, 10_000_000, true)]
            );
            let totals = stats(&[row]);
            assert_eq!(totals["players"], 1);
            assert_eq!(totals["received"], "0");
            assert_eq!(totals["deposited"], "10000000");
        }
    }

    #[test]
    fn lineage_changing_foreign_value_keeps_only_the_event_delta() {
        let cids = HashSet::from(["aa".repeat(32)]);
        for (next, wallet) in [(199_000_000, 9_009_500), (201_000_000, 11_009_500)] {
            let mut doc = mixed_covenants();
            doc["outputs"][1]["amount"] = json!(next);
            doc["inputs"][2]["previous_outpoint_amount"] = json!(wallet);
            let row = build_entry(&json!({}), &doc, None, &cids).0.unwrap();
            assert_eq!(row["fee"], "9500");
            assert!(flows(&row).is_empty());
            let totals = stats(&[row]);
            assert_eq!(totals["deposited"], "10000000");
            assert_eq!(totals["unattributed_deposited"], "10000000");
            assert_eq!(totals["unattributed_transactions"], 1);
        }
    }

    #[test]
    fn lineage_partial_duplicate_hashes_require_distinct_positions() {
        for missing in [0, 1, 2] {
            let mut doc = mixed_covenants();
            doc["inputs"][0]["previous_outpoint_hash"] = json!("ab".repeat(32));
            doc["inputs"][1]["previous_outpoint_hash"] = json!("AB".repeat(32));
            doc["inputs"][1]["previous_outpoint_index"] = json!(1);
            assert!(!incomplete_amounts(&from_observation(&doc)));
            if missing != 1 {
                doc["inputs"][0]["previous_outpoint_index"] = Value::Null;
            }
            if missing != 0 {
                doc["inputs"][1]["previous_outpoint_index"] = Value::Null;
            }
            assert!(incomplete_amounts(&from_observation(&doc)));
        }
    }

    #[test]
    fn shared_script_does_not_make_a_foreign_continuation_a_child() {
        let mut doc = mixed_covenants();
        let p = json!({
            "record":{"contracts":[{"name":"Child"}]},
            "compiled":{"Child":{"script_hex":"6b0951","state_len":1,"code_prefix_hex":"6b","code_suffix_hex":"51"}}
        });
        doc["outputs"][1]["script_public_key"] = json!(format!(
            "aa20{}87",
            hex::encode(crate::platform::blake2b32(&[0x6b, 0x09, 0x51]))
        ));
        doc["outputs"][1]["covenant_id"] = json!("BB".repeat(32));
        let cids = HashSet::from(["aa".repeat(32)]);
        let row = build_entry(&p, &doc, None, &cids).0.unwrap();
        assert_eq!(row["fee"], "9500");
        assert_eq!(stats(&[row.clone()])["deposited"], "10000000");
        assert_eq!(row["outputs"][1]["event"], false);
        assert!(row["outputs"][1].get("contract").is_none());
        assert!(row["outputs"][1].get("state_hex").is_none());
    }

    #[test]
    fn shared_script_does_not_preserve_a_foreign_journal_annotation() {
        let cids = HashSet::from(["aa".repeat(32)]);
        let mut row = build_entry(&json!({}), &mixed_covenants(), None, &cids)
            .0
            .unwrap();
        let foreign = &mut row["outputs"][1];
        foreign["event"] = json!(true);
        foreign["contract"] = json!("Child");
        foreign["state_hex"] = json!("09");
        foreign["covenant_id"] = json!("BB".repeat(32));
        let mut h = Hist::default();
        restore_journal(&mut h, &row.to_string(), &cids);
        assert_eq!(event_deposit(&h.items[0]), Some(10_000_000));
        let foreign = &h.items[0]["outputs"][1];
        assert_eq!(foreign["event"], false);
        assert!(foreign.get("contract").is_none() && foreign.get("state_hex").is_none());
    }

    #[test]
    fn restored_membership_excludes_foreign_outputs_and_keeps_real_children() {
        let mut doc = mixed_covenants();
        let cids = HashSet::from(["aa".repeat(32)]);
        let p = json!({
            "record":{"contracts":[{"name":"Child"}]},
            "compiled":{"Child":{"script_hex":"6b0951","state_len":1,"code_prefix_hex":"6b","code_suffix_hex":"51"}}
        });
        // A child sharing the tracked ID, plus independently verified script
        // lineage under a new ID. The unrelated B coin is still returned to B.
        doc["outputs"][0]["amount"] = json!(60_000_000);
        let outputs = doc["outputs"].as_array_mut().unwrap();
        outputs.push(json!({"index":2, "amount":25_000_000, "script_public_key":"ac", "covenant_id":"AA".repeat(32)}));
        outputs.push(json!({"index":3, "amount":25_000_000, "script_public_key":format!("aa20{}87", hex::encode(crate::platform::blake2b32(&[0x6b,0x09,0x51]))), "covenant_id":"cc".repeat(32)}));
        let mut row = build_entry(&p, &doc, None, &cids).0.unwrap();
        assert_eq!(row["outputs"][2]["event"], true);
        assert_eq!(row["outputs"][3]["contract"], "Child");
        assert_eq!(row["outputs"][3]["event"], true);
        assert_eq!(event_deposit(&row), Some(10_000_000));
        row["outputs"][1]["event"] = json!(true); // previous over-inclusive classification
        let mut h = Hist::default();
        restore_journal(&mut h, &row.to_string(), &cids);
        let restored = &h.items[0];
        assert_eq!(restored["outputs"][1]["event"], false);
        assert_eq!(restored["outputs"][2]["event"], true);
        assert_eq!(restored["outputs"][3]["event"], true);
        assert_eq!(restored["kind"], "move");
        assert_eq!(event_deposit(restored), Some(10_000_000));
    }

    #[test]
    fn foreign_successor_alone_cannot_keep_a_settled_event_open() {
        let mut doc = mixed_covenants();
        doc["outputs"][0]["covenant_id"] = Value::Null;
        doc["outputs"][0]["script_public_key_address"] = json!("recipient");
        let cids = HashSet::from(["aa".repeat(32)]);
        let mut row = build_entry(&json!({}), &doc, None, &cids).0.unwrap();
        assert_eq!(row["kind"], "end");
        row["outputs"][1]["event"] = json!(true);
        row["kind"] = json!("move");
        let mut h = Hist::default();
        restore_journal(&mut h, &row.to_string(), &cids);
        assert_eq!(h.items[0]["kind"], "end");
        assert_eq!(stats(&h.items)["deposited"], "0");
        assert_eq!(stats(&h.items)["received"], "110000000");
    }

    #[test]
    fn restored_duplicate_prevout_never_inflates_deposits() {
        let mut row = entry(
            "dup",
            1,
            vec![("alice", 100_000_000, false); 2],
            vec![("ev", 199_990_500, true)],
        );
        row["fee"] = json!("9500");
        for i in 0..2 {
            row["inputs"][i]["previous_outpoint_hash"] = json!(if i == 0 {
                "ab".repeat(32)
            } else {
                "AB".repeat(32)
            });
            row["inputs"][i]["previous_outpoint_index"] =
                if i == 0 { json!(0) } else { json!("0") };
        }
        let mut distinct = row.clone();
        distinct["inputs"][1]["previous_outpoint_index"] = json!(1);
        restore_amounts(&mut distinct);
        assert_eq!(distinct["fee"], "9500");
        restore_amounts(&mut row);
        assert!(incomplete_amounts(&row));
        assert!(row["fee"].is_null());
        assert_eq!(stats(&[row])["deposited"], "0");
    }

    #[test]
    fn out_of_range_prevout_is_not_an_unknown_legacy_position() {
        for invalid in [json!(-1), json!("4294967296"), json!("0.0")] {
            let mut doc = mixed_covenants();
            doc["inputs"][0]["previous_outpoint_index"] = invalid.clone();
            assert!(incomplete_amounts(&from_observation(&doc)));
            let mut old = from_observation(&mixed_covenants());
            old["inputs"][0]["previous_outpoint_index"] = invalid;
            restore_amounts(&mut old);
            assert!(incomplete_amounts(&old));
            assert!(old["fee"].is_null());
        }
    }

    #[test]
    fn rechecks_are_paced_globally_and_ignore_unusable_journal_ids() {
        let mut st = State::default();
        for (pid, id) in [
            ("a", "ab".repeat(32)),
            ("b", "cd".repeat(32)),
            ("c", "broken".into()),
        ] {
            let gap = json!({"txid":id, "fee":null, "amounts_complete":false});
            restore_journal(
                st.hist.entry(pid.into()).or_default(),
                &gap.to_string(),
                &HashSet::new(),
            );
        }
        assert!(st.hist["c"].repairs.is_empty());
        schedule_repair(&mut st, "a", 100);
        schedule_repair(&mut st, "b", 100);
        assert_eq!(st.pending.len(), 1);
        let job = st.pending.pop_front().unwrap();
        assert_eq!(job.pid, "a");
        st.queued.remove(&(job.pid, job.txid));
        schedule_repair(&mut st, "b", 100 + SCAN_EVERY - 1);
        assert!(st.pending.is_empty());
        schedule_repair(&mut st, "b", 100 + SCAN_EVERY);
        assert_eq!(st.pending.len(), 1);
        assert_eq!(st.pending.front().unwrap().pid, "b");
        schedule_repair(&mut st, "a", 200 + REPAIR_DELAY);
        assert_eq!(st.pending.len(), 1);
        assert!(incomplete_amounts(&st.hist["a"].items[0]));
    }

    #[test]
    fn partial_rows_get_paced_bounded_rechecks_even_at_capacity() {
        let mut st = State::default();
        let pid = "test";
        let txid = "f1".repeat(32);
        let gap = json!({"txid":txid,"amounts_complete":false,"time":7,"daa":"55"});
        let h = st.hist.entry(pid.into()).or_default();
        remember(h, gap.clone(), 100).unwrap();
        h.capped = true;
        schedule_repair(&mut st, pid, 99);
        assert!(st.pending.is_empty());
        for i in 0..MAX_RECHECKS {
            let now = 100 + i64::from(i) * REPAIR_DELAY;
            schedule_repair(&mut st, pid, now);
            schedule_repair(&mut st, pid, now + 1);
            assert_eq!(st.pending.len(), 1);
            let job = st.pending.pop_front().unwrap();
            assert_eq!(job.txid, txid);
            assert!(job.repair);
            st.queued.remove(&(pid.to_string(), txid.clone()));
            schedule_repair(&mut st, pid, now + REPAIR_DELAY - 1);
            assert!(st.pending.is_empty());
        }
        schedule_repair(&mut st, pid, 10_000);
        assert!(st.pending.is_empty());
        let h = st.hist.get_mut(pid).unwrap();
        assert!(incomplete_amounts(&h.items[0]));
        let mut complete = entry(
            &txid,
            0,
            vec![("alice", 100_009_500, false)],
            vec![("ev", 100_000_000, true)],
        );
        complete["fee"] = json!("9500");
        complete["daa"] = Value::Null;
        restore_amounts(&mut complete);
        assert_eq!(remember(h, complete, 0), Some(0));
        assert!(h.repairs.is_empty());
        assert!(remember(h, gap, 0).is_none());
        assert_eq!(h.items.len(), 1);
        assert_eq!(h.items[0]["daa"], "55");
        assert_eq!(h.items[0]["time"], 7);
        assert_eq!(stats(&h.items)["deposited"], "100000000");
        schedule_repair(&mut st, pid, 20_000);
        assert!(st.pending.is_empty());
    }

    #[test]
    fn complete_observation_repairs_missing_amount_once_across_restart() {
        let mut row = entry(
            &"fe".repeat(32),
            1,
            vec![("alice", 100_009_500, false)],
            vec![("ev", 100_000_000, true)],
        );
        row["fee"] = json!("9500");
        let mut gap = row.clone();
        gap["fee"] = Value::Null;
        gap["inputs"][0]["sompi"] = Value::Null;
        gap["amounts_complete"] = json!(false);
        let mut h = Hist::default();
        restore_journal(
            &mut h,
            &format!("{gap}\n{row}\n{gap}\n{row}\n"),
            &HashSet::new(),
        );
        assert_eq!(h.items.len(), 1);
        assert_eq!(h.items[0]["fee"], "9500");
        assert_eq!(stats(&h.items)["deposited"], "100000000");
        assert_eq!(stats(&h.items)["excluded_amounts"], 0);
    }

    #[test]
    fn only_a_full_hex_event_id_names_a_file() {
        assert!(file_of("../../etc/passwd").is_none());
        assert!(file_of(&"a".repeat(63)).is_none());
        assert!(file_of(&"A".repeat(64)).is_some());
    }
}
