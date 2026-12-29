//! site_live.rs: live updates for one event page.
//!
//! GET /ws/site/:id (public as /api/ws/site/:id) is a WebSocket the Covex event page opens. It
//! carries what the page would otherwise poll: the Kaspa tip ("tip", the virtual DAA score) and
//! every coin of the event that appears or is spent ("coin"). One watcher per event reads the
//! node every two seconds and shares the result with every viewer of that event; it stops when
//! the last viewer leaves. The socket only sends. Nothing here signs, holds a key or decides an
//! outcome; the creator's site never connects here itself (its policy allows no network), the
//! Covex page forwards the events into the frame.

use axum::{
    extract::ws::{Message, WebSocket, WebSocketUpgrade},
    extract::Path,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Extension, Router,
};
use kaspa_wrpc_client::KaspaRpcClient;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::sync::broadcast;

/// All live sockets at once, sockets from one address, and events watched at once.
pub const MAX_SOCKETS: usize = 2000;
pub const MAX_PER_IP: usize = 48; // many people behind one shared address
pub const MAX_WATCHED: usize = 128;
/// Coins of one event followed by the watcher (newest first), and addresses read per tick.
pub const MAX_COINS: usize = 200;
pub const MAX_ADDRESSES: usize = 32;
const TICK: Duration = Duration::from_secs(2);
const PING_SECS: u64 = 25;

static SOCKETS: AtomicUsize = AtomicUsize::new(0);

fn per_ip() -> &'static Mutex<HashMap<String, usize>> {
    static M: OnceLock<Mutex<HashMap<String, usize>>> = OnceLock::new();
    M.get_or_init(|| Mutex::new(HashMap::new()))
}
fn watchers() -> &'static Mutex<HashMap<String, broadcast::Sender<String>>> {
    static W: OnceLock<Mutex<HashMap<String, broadcast::Sender<String>>>> = OnceLock::new();
    W.get_or_init(|| Mutex::new(HashMap::new()))
}

/// One followed coin as the watcher last saw it.
#[derive(Clone, Debug, PartialEq)]
pub struct Seen {
    pub txid: String,
    pub index: u64,
    pub value: u64,
}

/// The "coin" events between two readings: a coin that is new or changed is live, one that is
/// gone is spent. Pure, so tests drive it without a node.
pub fn coin_changes(
    before: &BTreeMap<String, Seen>,
    now: &BTreeMap<String, Seen>,
    rows: &HashMap<String, Value>,
) -> Vec<Value> {
    let mut out = vec![];
    for (cid, s) in now {
        if before.get(cid) != Some(s) {
            let r = rows.get(cid).cloned().unwrap_or(Value::Null);
            out.push(json!({ "covenant_id": cid, "txid": s.txid, "index": s.index, "value": s.value.to_string(), "contract": r["contract"], "state_hex": r["state_hex"], "unspent": true }));
        }
    }
    for (cid, s) in before {
        if !now.contains_key(cid) {
            let r = rows.get(cid).cloned().unwrap_or(Value::Null);
            out.push(json!({ "covenant_id": cid, "txid": s.txid, "index": s.index, "value": s.value.to_string(), "contract": r["contract"], "state_hex": r["state_hex"], "unspent": false }));
        }
    }
    out
}

/// The event's followed coins (newest first, at most MAX_COINS) by covenant id.
fn event_rows(pid: &str) -> HashMap<String, Value> {
    let mut rows: Vec<Value> = crate::platform::coin_rows_of(pid);
    rows.sort_by_key(|c| std::cmp::Reverse(c["seen_at"].as_i64().unwrap_or(0)));
    rows.truncate(MAX_COINS);
    rows.into_iter()
        .filter_map(|c| {
            c["covenant_id"]
                .as_str()
                .map(|k| (k.to_string(), c.clone()))
        })
        .collect()
}

async fn read_live(
    client: &Arc<KaspaRpcClient>,
    rows: &HashMap<String, Value>,
) -> Option<BTreeMap<String, Seen>> {
    use crate::platform::PlatformChain;
    let chain = crate::platform::NodeReader(client.clone());
    let mut addrs: Vec<String> = rows
        .values()
        .filter_map(|c| c["address"].as_str().map(String::from))
        .collect();
    addrs.sort();
    addrs.dedup();
    addrs.truncate(MAX_ADDRESSES);
    let mut live = BTreeMap::new();
    for a in addrs {
        let utxos = chain.utxos(&a).await.ok()?;
        for (cid, c) in rows
            .iter()
            .filter(|(_, c)| c["address"].as_str() == Some(a.as_str()))
        {
            if let Some(u) = utxos.iter().find(|u| {
                Some(u.tx_id.as_str()) == c["txid"].as_str()
                    && Some(u.index as u64) == c["index"].as_u64()
            }) {
                live.insert(
                    cid.clone(),
                    Seen {
                        txid: u.tx_id.clone(),
                        index: u.index as u64,
                        value: u.amount,
                    },
                );
            }
        }
    }
    Some(live)
}

/// The shared watcher of one event. Runs while anyone listens.
async fn watch(pid: String, client: Arc<KaspaRpcClient>, tx: broadcast::Sender<String>) {
    use kaspa_rpc_core::api::rpc::RpcApi;
    let mut last_tip: u64 = 0;
    let mut seen: Option<BTreeMap<String, Seen>> = None;
    let mut idle = 0u32;
    loop {
        if tx.receiver_count() == 0 {
            idle += 1;
            if idle >= 2 {
                break;
            }
        } else {
            idle = 0;
        }
        if client.is_connected() {
            if let Ok(Ok(d)) =
                tokio::time::timeout(Duration::from_secs(5), client.get_block_dag_info()).await
            {
                if d.virtual_daa_score != last_tip {
                    last_tip = d.virtual_daa_score;
                    let _ = tx.send(json!({ "type": "tip", "data": { "daa": last_tip.to_string(), "at": chrono::Utc::now().timestamp_millis() } }).to_string());
                }
            }
            let rows = event_rows(&pid);
            if let Some(now) = read_live(&client, &rows).await {
                if let Some(before) = &seen {
                    for c in coin_changes(before, &now, &rows) {
                        let _ = tx.send(json!({ "type": "coin", "data": c }).to_string());
                    }
                }
                seen = Some(now);
            }
        }
        tokio::time::sleep(TICK).await;
    }
    if let Ok(mut w) = watchers().lock() {
        if w.get(&pid)
            .map(|s| s.receiver_count() == 0)
            .unwrap_or(false)
        {
            w.remove(&pid);
        }
    }
}

/// Sends one message to the pages that follow this event right now, if any (a new
/// chat message tells the page to read its room). Nothing is kept when no page is open.
pub fn push(pid: &str, kind: &str, data: Value) {
    if let Ok(w) = watchers().lock() {
        if let Some(tx) = w.get(pid) {
            let _ = tx.send(json!({ "type": kind, "data": data }).to_string());
        }
    }
}

fn subscribe(pid: &str, client: &Arc<KaspaRpcClient>) -> Option<broadcast::Receiver<String>> {
    let mut w = watchers().lock().ok()?;
    if let Some(tx) = w.get(pid) {
        return Some(tx.subscribe());
    }
    if w.len() >= MAX_WATCHED {
        return None;
    }
    let (tx, rx) = broadcast::channel::<String>(256);
    w.insert(pid.to_string(), tx.clone());
    tokio::spawn(watch(pid.to_string(), client.clone(), tx));
    Some(rx)
}

/// Frees one socket's slots when it ends, however it ends.
struct Slot(String);
impl Drop for Slot {
    fn drop(&mut self) {
        SOCKETS.fetch_sub(1, Ordering::SeqCst);
        if let Ok(mut m) = per_ip().lock() {
            if let Some(n) = m.get_mut(&self.0) {
                *n = n.saturating_sub(1);
                if *n == 0 {
                    m.remove(&self.0);
                }
            }
        }
    }
}

/// Takes one socket slot for this address, or says why not.
pub fn take_slot(ip: &str) -> Result<(), &'static str> {
    let mut m = per_ip().lock().map_err(|_| "busy")?;
    if SOCKETS.load(Ordering::SeqCst) >= MAX_SOCKETS {
        return Err("Too many live connections right now.");
    }
    let n = m.entry(ip.to_string()).or_insert(0);
    if *n >= MAX_PER_IP {
        return Err("Too many live connections from this address.");
    }
    *n += 1;
    SOCKETS.fetch_add(1, Ordering::SeqCst);
    Ok(())
}

async fn handler(
    ws: WebSocketUpgrade,
    Path(id): Path<String>,
    headers: HeaderMap,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
) -> Response {
    let id = id.trim().to_ascii_lowercase();
    if id.len() != 64
        || !id.bytes().all(|b| b.is_ascii_hexdigit())
        || !crate::platform::project_exists(&id)
    {
        return (StatusCode::NOT_FOUND, "No event with this id.").into_response();
    }
    let ip = headers
        .get("x-real-ip")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("local")
        .to_string();
    if let Err(e) = take_slot(&ip) {
        return (StatusCode::TOO_MANY_REQUESTS, e).into_response();
    }
    let slot = Slot(ip);
    let Some(rx) = subscribe(&id, &client) else {
        drop(slot);
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            "Live updates are busy. The page reads the chain itself.",
        )
            .into_response();
    };
    ws.max_message_size(4096)
        .on_upgrade(move |socket| run(socket, rx, slot, id))
}

async fn run(mut socket: WebSocket, mut rx: broadcast::Receiver<String>, _slot: Slot, id: String) {
    let hello =
        json!({ "type": "hello", "data": { "event": id, "every_ms": TICK.as_millis() as u64 } })
            .to_string();
    if socket.send(Message::Text(hello)).await.is_err() {
        return;
    }
    let mut ping = tokio::time::interval(Duration::from_secs(PING_SECS));
    ping.tick().await;
    loop {
        tokio::select! {
            ev = rx.recv() => match ev {
                Ok(msg) => { if socket.send(Message::Text(msg)).await.is_err() { break; } }
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    if socket.send(Message::Text(json!({ "type": "lagged", "data": null }).to_string())).await.is_err() { break; }
                }
                Err(_) => break,
            },
            _ = ping.tick() => { if socket.send(Message::Ping(vec![])).await.is_err() { break; } }
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                _ => {}
            },
        }
    }
}

pub fn routes() -> Router {
    Router::new().route("/ws/site/:id", get(handler))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn s(t: &str, v: u64) -> Seen {
        Seen {
            txid: t.into(),
            index: 0,
            value: v,
        }
    }
    #[test]
    fn coin_changes_reports_new_moved_and_spent() {
        let mut a = BTreeMap::new();
        a.insert("c1".to_string(), s("t1", 5));
        a.insert("c2".to_string(), s("t2", 7));
        let mut b = BTreeMap::new();
        b.insert("c1".to_string(), s("t1", 5));
        b.insert("c2".to_string(), s("t3", 9));
        b.insert("c4".to_string(), s("t4", 1));
        let mut rows = HashMap::new();
        rows.insert(
            "c2".to_string(),
            json!({ "contract": "Pool", "state_hex": "01" }),
        );
        let out = coin_changes(&a, &b, &rows);
        assert_eq!(out.len(), 2);
        assert!(out.iter().any(|e| e["covenant_id"] == "c2"
            && e["txid"] == "t3"
            && e["unspent"] == true
            && e["contract"] == "Pool"
            && e["value"] == "9"));
        assert!(out
            .iter()
            .any(|e| e["covenant_id"] == "c4" && e["unspent"] == true));
        b.remove("c1");
        let out = coin_changes(&a, &b, &rows);
        assert!(out
            .iter()
            .any(|e| e["covenant_id"] == "c1" && e["unspent"] == false));
        assert!(coin_changes(&b, &b, &rows).is_empty());
    }
    #[test]
    fn slots_are_capped_per_address_and_freed() {
        let ip = "203.0.113.9";
        let mut held = vec![];
        for _ in 0..MAX_PER_IP {
            take_slot(ip).unwrap();
            held.push(Slot(ip.into()));
        }
        assert!(take_slot(ip).is_err());
        held.pop();
        assert!(take_slot(ip).is_ok());
        held.push(Slot(ip.into()));
        drop(held);
        assert!(per_ip().lock().unwrap().get(ip).is_none());
    }
}
