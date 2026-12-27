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
//!   to the event's coins, shared by the funding addresses in proportion to what they put in.
//!   "moves" counts transactions an address funded or signed.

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

#[derive(Default)]
struct Hist {
    loaded: bool,
    items: Vec<Value>,
    seen: HashSet<String>,
    capped: bool,
}

#[derive(Clone)]
struct Job {
    pid: String,
    txid: String,
    tries: u32,
    not_before: i64,
}

#[derive(Default)]
struct State {
    hist: HashMap<String, Hist>,
    pending: VecDeque<Job>,
    queued: HashSet<(String, String)>,
    active: HashMap<String, i64>,
    scanned: HashMap<String, i64>,
    started: bool,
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
            for line in text.lines() {
                if let Ok(mut v) = serde_json::from_str::<Value>(line) {
                    if let Some(t) = v["txid"].as_str() {
                        if h.seen.insert(t.to_string()) {
                            restore_amounts(&mut v);
                            h.items.push(v);
                        }
                    }
                }
            }
            h.items.sort_by(order);
        }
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
    let mut st = state().lock().unwrap();
    load_hist(&mut st, pid);
    if st
        .hist
        .get(pid)
        .map(|h| h.seen.contains(txid) || h.capped)
        .unwrap_or(false)
    {
        return;
    }
    if !st.queued.insert((pid.to_string(), txid.to_string())) {
        return;
    }
    st.pending.push_back(Job {
        pid: pid.to_string(),
        txid: txid.to_string(),
        tries: 0,
        not_before: now_s() + delay,
    });
    let start = !st.started;
    st.started = true;
    drop(st);
    if start {
        if let Ok(h) = tokio::runtime::Handle::try_current() {
            h.spawn(worker());
        } else {
            state().lock().unwrap().started = false;
        }
    }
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
                if job.tries + 1 >= MAX_TRIES || e.starts_with("final:") {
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
    let cids = event_cids(&job.pid);
    let (entry, back) = build_entry(&p, &doc, daa, &cids);
    let Some(entry) = entry else {
        return Err("unreadable transaction".into());
    };
    if incomplete_amounts(&entry) && job.tries < 2 {
        return Err("waiting for resolved outpoints".into());
    }
    let mut st = state().lock().unwrap();
    load_hist(&mut st, &job.pid);
    let h = st.hist.get_mut(&job.pid).unwrap();
    if h.items.len() >= MAX_ITEMS {
        h.capped = true;
        return Ok(());
    }
    if h.seen.insert(job.txid.clone()) {
        if let Some(f) = file_of(&job.pid) {
            let _ = std::fs::create_dir_all(std::path::Path::new(&f).parent().unwrap());
            use std::io::Write;
            if let Ok(mut fh) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&f)
            {
                let _ = writeln!(fh, "{}", entry);
            }
        }
        h.items.push(entry);
        h.items.sort_by(order);
    }
    drop(st);
    for t in back {
        enqueue(&job.pid, &t, 0);
    }
    Ok(())
}

fn event_cids(pid: &str) -> HashSet<String> {
    crate::platform::event_coin_rows(pid)
        .iter()
        .filter_map(|c| c["covenant_id"].as_str().map(|s| s.to_ascii_lowercase()))
        .collect()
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
    if old {
        for kind in ["inputs", "outputs"] {
            if let Some(rows) = row.get_mut(kind).and_then(Value::as_array_mut) {
                for item in rows.iter_mut().filter(|v| v.is_object()) {
                    if !matches!(exact_amount(&item["sompi"]), Some(1..)) {
                        item["sompi"] = Value::Null;
                    }
                }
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

/// One REST transaction document to an entry, and the earlier transactions to read next.
/// `cids` are the covenant ids the event is known by.
pub fn build_entry(
    p: &Value,
    doc: &Value,
    daa: Option<String>,
    cids: &HashSet<String>,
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
    let mut back = vec![];
    let mut event_in = false;
    let mut inputs = vec![];
    let indexed = ins.iter().any(|i| i.get("index").is_some());
    let mut indexed_inputs_ok = true;
    let mut prevouts = HashSet::new();
    for (pos, i) in ins.iter().enumerate() {
        if indexed && exact_amount(&i["index"]) != Some(pos as u64) {
            indexed_inputs_ok = false;
        }
        if let (Some(hash), Some(index)) = (
            i["previous_outpoint_hash"].as_str(),
            exact_amount(&i["previous_outpoint_index"]),
        ) {
            if !prevouts.insert((hash.to_ascii_lowercase(), index)) {
                indexed_inputs_ok = false;
            }
        }
        let ev = is_event_cid(&i["covenant_id"]);
        if ev {
            event_in = true;
            if let Some(t) = i["previous_outpoint_hash"].as_str() {
                back.push(t.to_ascii_lowercase());
            }
        }
        inputs.push(json!({
            "address": i["previous_outpoint_address"],
            "sompi": resolved_amount(i).map(|amount| amount.to_string()),
            "previous_outpoint_hash": i["previous_outpoint_hash"],
            "previous_outpoint_index": exact_amount(&i["previous_outpoint_index"]).and_then(|n| u32::try_from(n).ok()),
            "covenant_id": i["covenant_id"],
            "event": ev,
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
    let mut event_out = false;
    for o in &outs {
        let idx = exact_amount(&o["index"]).and_then(|n| u32::try_from(n).ok());
        let cid_ok = is_event_cid(&o["covenant_id"])
            || (event_in && o["covenant_id"].is_string())
            || idx.is_some_and(|n| lineage.contains_key(&n));
        if cid_ok {
            event_out = true;
        }
        let mut row = json!({ "index": idx, "address": o["script_public_key_address"], "sompi": exact_amount(&o["amount"]).map(|amount| amount.to_string()), "covenant_id": o["covenant_id"], "event": cid_ok });
        if let Some((name, st)) = idx.and_then(|n| lineage.get(&n)) {
            row["contract"] = json!(name);
            row["state_hex"] = json!(hex::encode(st));
        }
        outputs.push(row);
    }
    let kind = if !event_in {
        "start"
    } else if !event_out {
        "end"
    } else {
        "move"
    };
    let fee = if indexed_inputs_ok {
        exact_fee(&inputs, &outputs)
    } else {
        None
    };
    let payload_len = doc["payload"].as_str().map(|s| s.len() / 2).unwrap_or(0);
    let entry = json!({
        "txid": txid, "time": time, "daa": daa, "kind": kind,
        "inputs": inputs, "outputs": outputs,
        "fee": fee.map(|n| n.to_string()), "amounts_complete": fee.is_some(), "payload_len": payload_len,
    });
    (Some(entry), back)
}

// ── aggregates ───────────────────────────────────────────────────────────────

/// Per address facts of one entry: (address, net received, deposit share, was actor).
pub fn flows(e: &Value) -> Vec<(String, i128, u128, bool)> {
    if incomplete_amounts(e) {
        return vec![];
    }
    let mut put: BTreeMap<String, i128> = BTreeMap::new();
    let mut got: BTreeMap<String, i128> = BTreeMap::new();
    let mut ev_in: i128 = 0;
    let mut ev_out: i128 = 0;
    for i in e["inputs"].as_array().into_iter().flatten() {
        let v = i["sompi"]
            .as_str()
            .and_then(|s| s.parse::<i128>().ok())
            .unwrap_or(0);
        if i["event"].as_bool() == Some(true) {
            ev_in += v;
        } else if let Some(a) = i["address"].as_str() {
            *put.entry(a.to_string()).or_default() += v;
        }
    }
    for o in e["outputs"].as_array().into_iter().flatten() {
        let v = o["sompi"]
            .as_str()
            .and_then(|s| s.parse::<i128>().ok())
            .unwrap_or(0);
        if o["event"].as_bool() == Some(true) {
            ev_out += v;
        } else if let Some(a) = o["address"].as_str() {
            *got.entry(a.to_string()).or_default() += v;
        }
    }
    let added = (ev_out - ev_in).max(0) as u128;
    let put_total: i128 = put.values().sum();
    let mut keys: Vec<String> = put.keys().chain(got.keys()).cloned().collect();
    keys.sort();
    keys.dedup();
    keys.into_iter()
        .map(|a| {
            let p = put.get(&a).copied().unwrap_or(0);
            let g = got.get(&a).copied().unwrap_or(0);
            let share = if put_total > 0 && p > 0 {
                added * (p as u128) / (put_total as u128)
            } else {
                0
            };
            (a, g - p, share, p > 0)
        })
        .collect()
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
    let mut addrs: HashSet<String> = HashSet::new();
    let mut deposited: u128 = 0;
    let mut received: u128 = 0;
    let mut days: BTreeMap<String, (u64, u128, u128)> = BTreeMap::new();
    for e in items {
        let day = day_of(e["time"].as_u64().unwrap_or(0));
        let d = days.entry(day).or_default();
        d.0 += 1;
        for (a, net, dep, actor) in flows(e) {
            if actor {
                addrs.insert(a);
            }
            deposited += dep;
            d.1 += dep;
            if net > 0 {
                received += net as u128;
                d.2 += net as u128;
            }
        }
    }
    let first = items.first();
    let last = items.last();
    let per_day: Vec<Value> = days.iter().rev().take(90).collect::<Vec<_>>().into_iter().rev().map(|(k, v)| json!({ "day": k, "txs": v.0, "deposited": v.1.to_string(), "received": v.2.to_string() })).collect();
    json!({
        "txs": items.len(), "players": addrs.len(),
        "excluded_amounts": items.iter().filter(|e| incomplete_amounts(e)).count(),
        "deposited": deposited.to_string(), "received": received.to_string(),
        "first_time": first.map(|e| e["time"].clone()), "first_daa": first.map(|e| e["daa"].clone()),
        "last_time": last.map(|e| e["time"].clone()), "last_daa": last.map(|e| e["daa"].clone()),
        "per_day": per_day,
    })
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

fn status_of(id: &str) -> Value {
    let st = state().lock().unwrap();
    let h = st.hist.get(id);
    let waiting = st.queued.iter().filter(|(p, _)| p == id).count();
    let excluded = h
        .map(|h| h.items.iter().filter(|e| incomplete_amounts(e)).count())
        .unwrap_or(0);
    json!({ "excluded_amounts": excluded, "indexed": h.map(|h| h.items.len()).unwrap_or(0), "indexing": waiting > 0, "waiting": waiting, "capped": h.map(|h| h.capped).unwrap_or(false), "source": "api.kaspa.org and the Covex block walk" })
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
        json!({ "event": id, "note": NOTE, "state": status_of(&id), "total": items.len(), "items": out, "next": next }),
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
        json!({ "event": id, "note": NOTE, "state": status_of(&id), "stats": stats(&items) }),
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
        json!({ "event": id, "note": NOTE, "by": by, "state": status_of(&id), "rows": rows }),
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

    #[test]
    fn only_a_full_hex_event_id_names_a_file() {
        assert!(file_of("../../etc/passwd").is_none());
        assert!(file_of(&"a".repeat(63)).is_none());
        assert!(file_of(&"A".repeat(64)).is_some());
    }
}
