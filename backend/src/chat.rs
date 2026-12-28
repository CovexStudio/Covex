//! chat.rs: on-chain chat for event sites.
//!
//! A chat message is a small Kaspa transaction sent by a chat key the player's browser holds. Its
//! payload is a CVXC v1 record (format in frontend src/lib/platform/chat/format.js and the Studio
//! docs): tagged with the event id and a room, signed by the chat key, and for player to player
//! messages encrypted end to end. This module only relays such a transaction to this server's own
//! node and keeps the payload so sites can read a room. It holds no key, signs nothing, cannot read
//! a sealed message and decides nothing: every reader checks every signature in its own browser.
//! The covenant of the event is never touched by chat.
//!
//!   POST /platform/chat/:project/send   { transaction }  relay + index (CVXC payload required)
//!   GET  /platform/chat/:project?room=&after=&limit=     { binds, items, next }
//!   GET  /platform/chat/:project/summary                 { messages, rooms }
//!
//! Limits: payload 1024 bytes, text inside is capped by the format, 1 message per second and 60 per
//! 10 minutes per chat key, 600 per minute per event, 4000 kept messages and 1024 kept links per event.

use axum::{
    extract::{Path, Query},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
    Extension, Json, Router,
};
use kaspa_wrpc_client::KaspaRpcClient;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::{Arc, Mutex, OnceLock};

pub const MAGIC: &[u8; 4] = b"CVXC";
pub const MAX_PAYLOAD: usize = 1024;
pub const MAX_ROOM: usize = 64;
pub const MAX_SEAT: usize = 32;
pub const MAX_TEXT: usize = 500;
pub const MAX_CIPHER: usize = 528;
pub const KEEP_ITEMS: usize = 4000;
pub const KEEP_BINDS: usize = 1024;
const SIG_DOMAIN: &[u8] = b"CovexChatV1";

#[derive(Debug, Clone, PartialEq)]
pub struct Head {
    pub kind: u8,
    pub event: String,
    pub room: String,
    pub from: [u8; 32],
    pub sent_at: u64,
    /// For a sealed message the receiving chat key, for a bind the player's wallet key.
    pub peer: Option<[u8; 32]>,
}

fn take<'a>(b: &'a [u8], o: &mut usize, n: usize) -> Result<&'a [u8], String> {
    if *o + n > b.len() {
        return Err("the chat payload ended early".into());
    }
    let s = &b[*o..*o + n];
    *o += n;
    Ok(s)
}

fn utf8_name(b: &[u8], what: &str) -> Result<String, String> {
    let s = std::str::from_utf8(b).map_err(|_| format!("{what} is not UTF-8"))?;
    if s.chars().any(|c| c.is_control()) {
        return Err(format!("{what} has a control character"));
    }
    Ok(s.to_string())
}

/// Parses and checks a CVXC v1 payload, including the chat key's BIP340 signature. Err on anything else.
pub fn parse(b: &[u8]) -> Result<Head, String> {
    if b.len() > MAX_PAYLOAD {
        return Err("the chat payload is over 1024 bytes".into());
    }
    let mut o = 0usize;
    if take(b, &mut o, 4)? != MAGIC {
        return Err("not a Covex chat payload".into());
    }
    let vk = take(b, &mut o, 2)?;
    if vk[0] != 1 {
        return Err("chat version not supported".into());
    }
    let kind = vk[1];
    if !(1..=3).contains(&kind) {
        return Err("unknown chat kind".into());
    }
    let event = hex::encode(take(b, &mut o, 32)?);
    let rl = take(b, &mut o, 1)?[0] as usize;
    if rl == 0 || rl > MAX_ROOM {
        return Err("room length not valid".into());
    }
    let room = utf8_name(take(b, &mut o, rl)?, "the room")?;
    let mut from = [0u8; 32];
    from.copy_from_slice(take(b, &mut o, 32)?);
    let mut sent_at = 0u64;
    for x in take(b, &mut o, 6)? {
        sent_at = sent_at * 256 + *x as u64;
    }
    let mut peer = None;
    match kind {
        1 => {
            let sl = take(b, &mut o, 1)?[0] as usize;
            if sl == 0 || sl > MAX_SEAT {
                return Err("seat length not valid".into());
            }
            utf8_name(take(b, &mut o, sl)?, "the seat")?;
            let mut p = [0u8; 32];
            p.copy_from_slice(take(b, &mut o, 32)?);
            peer = Some(p);
            take(b, &mut o, 64)?;
        }
        2 => {
            let mut p = [0u8; 32];
            p.copy_from_slice(take(b, &mut o, 32)?);
            peer = Some(p);
            take(b, &mut o, 12)?;
            let l = take(b, &mut o, 2)?;
            let l = ((l[0] as usize) << 8) | l[1] as usize;
            if !(17..=MAX_CIPHER).contains(&l) {
                return Err("ciphertext length not valid".into());
            }
            take(b, &mut o, l)?;
        }
        _ => {
            let l = take(b, &mut o, 2)?;
            let l = ((l[0] as usize) << 8) | l[1] as usize;
            if l == 0 || l > MAX_TEXT {
                return Err("text length not valid".into());
            }
            std::str::from_utf8(take(b, &mut o, l)?)
                .map_err(|_| "text is not UTF-8".to_string())?;
        }
    }
    let unsigned_end = o;
    let sig = take(b, &mut o, 64)?;
    if o != b.len() {
        return Err("bytes after the signature".into());
    }
    let digest = blake2b_simd::Params::new()
        .hash_length(32)
        .key(SIG_DOMAIN)
        .hash(&b[..unsigned_end]);
    let secp = secp256k1::Secp256k1::verification_only();
    let key = secp256k1::XOnlyPublicKey::from_slice(&from)
        .map_err(|_| "the chat key is not a valid key".to_string())?;
    let sig = secp256k1::schnorr::Signature::from_slice(sig)
        .map_err(|_| "the signature is not valid".to_string())?;
    let msg =
        secp256k1::Message::from_digest_slice(digest.as_bytes()).map_err(|e| e.to_string())?;
    secp.verify_schnorr(&sig, &msg, &key)
        .map_err(|_| "the chat key signature does not verify".to_string())?;
    Ok(Head {
        kind,
        event,
        room,
        from,
        sent_at,
        peer,
    })
}

/// The transaction must be the chat key's own: a message pays only back to the chat key; a bind
/// (the player's one time funding) pays the chat key in one of its outputs.
pub fn shape_ok(head: &Head, outputs: &[Value]) -> Result<(), String> {
    let mine = format!("20{}ac", hex::encode(head.from));
    let spk = |o: &Value| {
        o["scriptPublicKey"]["scriptPublicKey"]
            .as_str()
            .or_else(|| o["scriptPublicKey"].as_str())
            .unwrap_or("")
            .to_ascii_lowercase()
    };
    if outputs.is_empty() || outputs.len() > 4 {
        return Err("a chat transaction has 1 to 4 outputs".into());
    }
    if head.kind == 1 {
        if !outputs.iter().any(|o| spk(o) == mine) {
            return Err("a chat key link must fund that chat key".into());
        }
    } else if outputs.len() != 1 || spk(&outputs[0]) != mine {
        return Err("a chat message pays only back to its own chat key".into());
    }
    Ok(())
}

// ── rate limits (in memory) ────────────────────────────────────────────────────
struct Limits {
    by_key: HashMap<[u8; 32], VecDeque<i64>>,
    by_event: HashMap<String, VecDeque<i64>>,
}
fn limits() -> &'static Mutex<Limits> {
    static L: OnceLock<Mutex<Limits>> = OnceLock::new();
    L.get_or_init(|| {
        Mutex::new(Limits {
            by_key: HashMap::new(),
            by_event: HashMap::new(),
        })
    })
}
fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Err with a plain reason when this key or event is sending too fast. Records the send when Ok.
pub fn admit_rate(key: [u8; 32], event: &str, at: i64) -> Result<(), String> {
    let mut l = limits().lock().unwrap_or_else(|e| e.into_inner());
    if l.by_key.len() > 50_000 {
        l.by_key
            .retain(|_, q| q.back().map(|t| at - *t < 600_000).unwrap_or(false));
    }
    let q = l.by_key.entry(key).or_default();
    while q.front().map(|t| at - *t >= 600_000).unwrap_or(false) {
        q.pop_front();
    }
    if q.back().map(|t| at - *t < 1000).unwrap_or(false) {
        return Err("one message per second per chat key".into());
    }
    if q.len() >= 60 {
        return Err("60 messages per 10 minutes per chat key".into());
    }
    let qe_len = {
        let qe = l.by_event.entry(event.to_string()).or_default();
        while qe.front().map(|t| at - *t >= 60_000).unwrap_or(false) {
            qe.pop_front();
        }
        qe.len()
    };
    if qe_len >= 600 {
        return Err("this event's chat is busy, try again in a minute".into());
    }
    l.by_key.entry(key).or_default().push_back(at);
    l.by_event
        .entry(event.to_string())
        .or_default()
        .push_back(at);
    Ok(())
}

// ── storage: one JSON file per event under COVEX_PLATFORM_DIR/chat ───────────────
fn dir() -> String {
    format!(
        "{}/chat",
        std::env::var("COVEX_PLATFORM_DIR")
            .unwrap_or_else(|_| "/srv/covex/data/platform".to_string())
    )
}
fn store_lock() -> &'static tokio::sync::Mutex<()> {
    static L: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    L.get_or_init(|| tokio::sync::Mutex::new(()))
}
fn read_store(path: &std::path::Path) -> Result<Value, String> {
    let bytes = match std::fs::read(path) {
        Ok(data) => data,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(json!({"seq":0,"items":[],"binds":[]}))
        }
        Err(e) => return Err(e.to_string()),
    };
    let store: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    if !store["items"].is_array()
        || !store["binds"].is_array()
        || !matches!(store["seq"].as_u64(),Some(n) if n < 9_007_199_254_740_991)
    {
        return Err("Invalid chat index".into());
    }
    Ok(store)
}
fn load(event: &str) -> Result<Value, String> {
    read_store(std::path::Path::new(&format!("{}/{event}.json", dir())))
}
fn unavailable_index() -> Response {
    bad(
        StatusCode::SERVICE_UNAVAILABLE,
        "index_unavailable",
        "The chat index is unavailable.",
    )
}
fn save(event: &str, v: &Value) -> Result<(), String> {
    use std::io::Write;
    let d = dir();
    std::fs::create_dir_all(&d).map_err(|e| format!("chat store: {e}"))?;
    let tmp = format!("{d}/{event}.json.tmp");
    let mut file = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
    serde_json::to_writer(&mut file, v).map_err(|e| e.to_string())?;
    file.flush()
        .and_then(|_| file.sync_all())
        .map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, format!("{d}/{event}.json")).map_err(|e| format!("chat store: {e}"))?;
    std::fs::File::open(&d)
        .and_then(|f| f.sync_all())
        .map_err(|e| e.to_string())
}
fn project_exists(event: &str) -> bool {
    let p = format!(
        "{}/projects.json",
        std::env::var("COVEX_PLATFORM_DIR")
            .unwrap_or_else(|_| "/srv/covex/data/platform".to_string())
    );
    std::fs::read(p)
        .ok()
        .and_then(|b| serde_json::from_slice::<BTreeMap<String, Value>>(&b).ok())
        .map(|m| m.contains_key(event))
        .unwrap_or(false)
}

/// Adds one accepted message to the event's store. Returns its sequence number.
pub fn append(store: &mut Value, head: &Head, txid: &str, payload_hex: &str, at: i64) -> u64 {
    let list = if head.kind == 1 { "binds" } else { "items" };
    if let Some(seq) = store[list]
        .as_array()
        .and_then(|rows| rows.iter().find(|r| r["txid"].as_str() == Some(txid)))
        .and_then(|r| r["seq"].as_u64())
    {
        return seq;
    }
    let seq = store["seq"].as_u64().unwrap_or(0) + 1;
    store["seq"] = json!(seq);
    let row = json!({ "seq": seq, "txid": txid, "room": head.room, "kind": head.kind, "payload_hex": payload_hex, "at": at });
    let keep = if head.kind == 1 {
        KEEP_BINDS
    } else {
        KEEP_ITEMS
    };
    if !store[list].is_array() {
        store[list] = json!([]);
    }
    let arr = store[list].as_array_mut().expect("array");
    if !arr.iter().any(|r| r["txid"].as_str() == Some(txid)) {
        arr.push(row);
    }
    if arr.len() > keep {
        let drop = arr.len() - keep;
        arr.drain(..drop);
    }
    seq
}

/// The rows of one room after a sequence number, and every link of that room.
pub fn read(store: &Value, room: &str, after: u64, limit: usize) -> Value {
    let pick = |name: &str| -> Vec<Value> {
        store[name]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter(|r| r["room"].as_str() == Some(room))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default()
    };
    let binds = pick("binds");
    let items: Vec<Value> = pick("items")
        .into_iter()
        .filter(|r| r["seq"].as_u64().unwrap_or(0) > after)
        .take(limit)
        .collect();
    let next = items
        .last()
        .and_then(|r| r["seq"].as_u64())
        .unwrap_or(after);
    json!({ "ok": true, "room": room, "binds": binds, "items": items, "next": next })
}

fn bad(code: StatusCode, err: &str, msg: impl Into<String>) -> Response {
    (
        code,
        Json(json!({ "ok": false, "error": err, "message": msg.into() })),
    )
        .into_response()
}
fn clean_id(s: &str) -> Option<String> {
    let s = s.trim().to_ascii_lowercase();
    (s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())).then_some(s)
}

#[derive(Deserialize)]
pub struct SendBody {
    transaction: Value,
}

async fn send_handler(
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(id): Path<String>,
    Json(b): Json<SendBody>,
) -> Response {
    let Some(event) = clean_id(&id) else {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_event",
            "The event id is 64 hex characters.",
        );
    };
    if !project_exists(&event) {
        return bad(
            StatusCode::NOT_FOUND,
            "no_project",
            "No event with this id.",
        );
    }
    let payload_hex = b.transaction["payload"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let Ok(payload) = hex::decode(&payload_hex) else {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_payload",
            "The payload is not hex.",
        );
    };
    let head = match parse(&payload) {
        Ok(h) => h,
        Err(e) => {
            return bad(
                StatusCode::BAD_REQUEST,
                "not_chat",
                format!("This is not a Covex chat message: {e}."),
            )
        }
    };
    if head.event != event {
        return bad(
            StatusCode::BAD_REQUEST,
            "other_event",
            "This message is tagged for another event.",
        );
    }
    let outs = b.transaction["outputs"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    if let Err(e) = shape_ok(&head, &outs) {
        return bad(StatusCode::BAD_REQUEST, "shape", e);
    }
    let at = now_ms();
    if let Err(e) = admit_rate(head.from, &event, at) {
        return bad(StatusCode::TOO_MANY_REQUESTS, "rate", e);
    }
    let req: crate::broadcast::BroadcastRequest =
        match serde_json::from_value(json!({ "transaction": b.transaction, "network": "mainnet" }))
        {
            Ok(r) => r,
            Err(e) => {
                return bad(
                    StatusCode::BAD_REQUEST,
                    "bad_tx",
                    format!("The transaction is not in the submit shape: {e}"),
                )
            }
        };
    // Refuse to charge for a message if the prior index cannot be read.
    if load(&event).is_err() {
        return unavailable_index();
    }
    let (status, reply) = crate::broadcast::relay_broadcast(client.as_ref(), &req).await;
    let Some(txid) = reply["tx_id"]
        .as_str()
        .filter(|_| status == StatusCode::OK)
        .map(str::to_string)
    else {
        return (status, Json(json!({ "ok": false, "error": "node", "message": reply["error"].as_str().unwrap_or("Kaspa did not take the message."), "reply": reply }))).into_response();
    };
    let _g = store_lock().lock().await;
    let record = load(&event).and_then(|mut store| {
        let seq = append(&mut store, &head, &txid, &payload_hex, at);
        save(&event, &store)?;
        Ok(seq)
    });
    Json(accepted_receipt(&txid, record, |seq| {
        crate::live::publish(
            "site_chat",
            json!({ "project_id": event, "room": head.room, "seq": seq, "txid": txid }),
        );
        crate::site_live::push(
            &event,
            "chat",
            json!({ "room": head.room, "seq": seq, "txid": txid }),
        );
    }))
    .into_response()
}

// A missing index entry cannot reverse node acceptance. Never issue a
// sequence number or push a live event for a row that was not saved.
fn accepted_receipt(txid: &str, record: Result<u64, String>, publish: impl FnOnce(u64)) -> Value {
    match record {
        Ok(seq) => {
            publish(seq);
            json!({"ok":true,"txid":txid,"tx_id":txid,"seq":seq})
        }
        Err(_) => {
            tracing::warn!("chat index unavailable after node acceptance");
            json!({"ok":true,"txid":txid,"tx_id":txid,"indexed":false})
        }
    }
}

#[derive(Deserialize)]
pub struct ReadQuery {
    room: Option<String>,
    after: Option<u64>,
    limit: Option<usize>,
}

async fn read_handler(Path(id): Path<String>, Query(q): Query<ReadQuery>) -> Response {
    let Some(event) = clean_id(&id) else {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_event",
            "The event id is 64 hex characters.",
        );
    };
    let room = q.room.unwrap_or_default();
    if room.is_empty() || room.len() > MAX_ROOM || room.chars().any(|c| c.is_control()) {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_room",
            "Name a room of 1 to 64 bytes.",
        );
    }
    let Ok(store) = load(&event) else {
        return unavailable_index();
    };
    Json(read(
        &store,
        &room,
        q.after.unwrap_or(0),
        q.limit.unwrap_or(200).clamp(1, 500),
    ))
    .into_response()
}

async fn summary_handler(Path(id): Path<String>) -> Response {
    let Some(event) = clean_id(&id) else {
        return bad(
            StatusCode::BAD_REQUEST,
            "bad_event",
            "The event id is 64 hex characters.",
        );
    };
    let Ok(store) = load(&event) else {
        return unavailable_index();
    };
    let items = store["items"].as_array().map(|a| a.len()).unwrap_or(0);
    let mut rooms: Vec<&str> = store["binds"]
        .as_array()
        .map(|a| a.iter().filter_map(|r| r["room"].as_str()).collect())
        .unwrap_or_default();
    rooms.sort();
    rooms.dedup();
    Json(json!({ "ok": true, "messages": items, "rooms": rooms.len(), "links": store["binds"].as_array().map(|a| a.len()).unwrap_or(0) })).into_response()
}

pub fn routes() -> Router {
    Router::new()
        .route("/platform/chat/:id", get(read_handler))
        .route("/platform/chat/:id/send", post(send_handler))
        .route("/platform/chat/:id/summary", get(summary_handler))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sk(n: u8) -> secp256k1::Keypair {
        let secp = secp256k1::Secp256k1::new();
        secp256k1::Keypair::from_seckey_slice(&secp, &[n; 32]).unwrap()
    }

    fn open_msg(kp: &secp256k1::Keypair, event: &[u8; 32], room: &str, text: &str) -> Vec<u8> {
        let (x, _) = kp.x_only_public_key();
        let mut b = Vec::new();
        b.extend_from_slice(MAGIC);
        b.extend_from_slice(&[1, 3]);
        b.extend_from_slice(event);
        b.push(room.len() as u8);
        b.extend_from_slice(room.as_bytes());
        b.extend_from_slice(&x.serialize());
        b.extend_from_slice(&[0, 0, 1, 2, 3, 4]);
        b.extend_from_slice(&[(text.len() >> 8) as u8, text.len() as u8]);
        b.extend_from_slice(text.as_bytes());
        let d = blake2b_simd::Params::new()
            .hash_length(32)
            .key(SIG_DOMAIN)
            .hash(&b);
        let secp = secp256k1::Secp256k1::new();
        let sig = secp.sign_schnorr_no_aux_rand(
            &secp256k1::Message::from_digest_slice(d.as_bytes()).unwrap(),
            kp,
        );
        b.extend_from_slice(sig.as_ref());
        b
    }

    #[test]
    fn parses_a_signed_open_message_and_refuses_tampering() {
        let kp = sk(7);
        let ev = [0xa3u8; 32];
        let b = open_msg(&kp, &ev, "game-1", "hello");
        let h = parse(&b).expect("valid");
        assert_eq!(h.kind, 3);
        assert_eq!(h.event, hex::encode(ev));
        assert_eq!(h.room, "game-1");
        assert_eq!(h.sent_at, 0x01020304);
        let mut t = b.clone();
        let n = t.len() - 70;
        t[n] ^= 1;
        assert!(parse(&t).is_err());
        let mut long = b.clone();
        long.push(0);
        assert!(parse(&long).is_err());
        assert!(parse(&b[..b.len() - 1]).is_err());
        assert!(parse(b"CVXX").is_err());
    }

    #[test]
    fn a_message_pays_only_its_own_chat_key() {
        let kp = sk(9);
        let h = parse(&open_msg(&kp, &[1u8; 32], "r", "x")).unwrap();
        let mine = format!("20{}ac", hex::encode(h.from));
        assert!(shape_ok(
            &h,
            &[json!({ "scriptPublicKey": { "scriptPublicKey": mine } })]
        )
        .is_ok());
        assert!(shape_ok(&h, &[json!({ "scriptPublicKey": { "scriptPublicKey": format!("20{}ac", "11".repeat(32)) } })]).is_err());
        assert!(shape_ok(
            &h,
            &[
                json!({ "scriptPublicKey": { "scriptPublicKey": mine.clone() } }),
                json!({ "scriptPublicKey": { "scriptPublicKey": mine } })
            ]
        )
        .is_err());
    }

    #[test]
    fn rate_limits_per_key() {
        let k = [3u8; 32];
        let t = 1_000_000_000;
        assert!(admit_rate(k, "e1", t).is_ok());
        assert!(admit_rate(k, "e1", t + 500).is_err());
        let mut at = t;
        let mut ok = 1;
        for _ in 0..100 {
            at += 1100;
            if admit_rate(k, "e1", at).is_ok() {
                ok += 1;
            }
        }
        assert_eq!(ok, 60);
    }

    #[test]
    fn receipt_preserves_acceptance_when_index_write_fails() {
        let id = "ab".repeat(32);
        let receipt = accepted_receipt(&id, Err("simulated write error".into()), |_| {
            panic!("unpersisted notification")
        });
        assert_eq!(
            receipt,
            json!({"ok":true,"txid":id,"tx_id":id,"indexed":false})
        );
        let mut published = 0;
        let receipt = accepted_receipt(&id, Ok(17), |seq| published = seq);
        assert_eq!(published, 17);
        assert_eq!(receipt["seq"], 17);
    }

    #[test]
    fn receipt_invalid_index_is_not_an_empty_index() {
        let dir = std::env::temp_dir().join(format!("chat-test-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("index.json");
        assert_eq!(read_store(&path).unwrap()["seq"], 0);
        for bytes in ["{", "null", r#"{"items":[],"seq":4}"#] {
            std::fs::write(&path, bytes).unwrap();
            assert!(read_store(&path).is_err());
            assert_eq!(std::fs::read_to_string(&path).unwrap(), bytes);
        }
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    fn sample_binding() -> Head {
        Head {
            kind: 1,
            event: "77".repeat(32),
            room: "Atrium".into(),
            from: [2; 32],
            sent_at: 1,
            peer: Some([3; 32]),
        }
    }

    #[test]
    fn receipt_duplicate_does_not_invent_a_sequence() {
        let head = sample_binding();
        let mut store = json!({"seq":0,"items":[],"binds":[]});
        let id = "01".repeat(32);
        assert_eq!(append(&mut store, &head, &id, "00", 1), 1);
        assert_eq!(append(&mut store, &head, &id, "00", 2), 1);
        assert_eq!(store["seq"], 1);
    }

    #[test]
    fn store_keeps_rooms_apart_and_reads_after_a_cursor() {
        let kp = sk(5);
        let mut s = json!({ "seq": 0, "items": [], "binds": [] });
        let a = parse(&open_msg(&kp, &[1u8; 32], "a", "1")).unwrap();
        let b = parse(&open_msg(&kp, &[1u8; 32], "b", "2")).unwrap();
        append(&mut s, &a, &"01".repeat(32), "00", 1);
        append(&mut s, &b, &"02".repeat(32), "00", 2);
        append(&mut s, &a, &"03".repeat(32), "00", 3);
        append(&mut s, &a, &"03".repeat(32), "00", 3); // same txid kept once
        let r = read(&s, "a", 0, 100);
        assert_eq!(r["items"].as_array().unwrap().len(), 2);
        let r2 = read(&s, "a", 1, 100);
        assert_eq!(r2["items"].as_array().unwrap().len(), 1);
        assert_eq!(r2["next"], 3);
    }
}
