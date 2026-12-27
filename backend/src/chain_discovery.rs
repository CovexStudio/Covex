//! Chain discovery of Covex event and game instances.
//!
//! The listing used to know an instance only when a browser posted it to the record route and
//! each later coin only when a browser posted it to observe. This module reads the same facts
//! from the blocks the crawler already walks:
//!
//! * A genesis carries the payload `aa 20 blake2b(redeem) redeem` (genesis_plan default_payload).
//!   A redeem is listed only when it is a registry kind: the shared code (prefix and suffix) or,
//!   for per instance kinds, an exact recompile on the pinned silverc of constructor values read
//!   back out of the redeem itself. Nothing is taken from the payload on trust.
//! * A later step carries the payload `"cvx" 01 <output index> <successor state>` (added to every
//!   plan by `add_successor_payload`). The successor redeem is the current redeem with that state;
//!   it is kept only when its P2SH script is exactly the output the transaction created.
//!
//! The record and observe routes stay as a fast path. Writes are idempotent; the listing still
//! checks every coin against the node before showing it.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use crate::db::Db;
use crate::event_templates::{self as et, Kind};

pub const SUCC_TAG: &[u8] = b"cvx\x01";

// ── Successor payload ───────────────────────────────────────────────────────────

/// The payload a step transaction carries so a reader can rebuild the successor redeem.
pub fn successor_payload(kind: &Kind, successor_redeem: &[u8], out_index: u8) -> Option<Vec<u8>> {
    let (_, st, _) = et::split(kind, successor_redeem)?;
    let mut p = SUCC_TAG.to_vec();
    p.push(out_index);
    p.extend_from_slice(&st);
    Some(p)
}

/// Add `payload_hex` to a plan whose first output is the covenant successor (with redeem_hex).
pub fn add_successor_payload(kind: &Kind, plan: &mut Value) {
    let Some(r) = plan["outputs"][0]["redeem_hex"]
        .as_str()
        .and_then(|h| hex::decode(h).ok())
    else {
        return;
    };
    if plan["outputs"][0]["script_public_key_hex"].as_str() != Some(et::p2sh_spk_hex(&r).as_str()) {
        return;
    }
    let kind = kind.version(&r);
    if let Some(p) = successor_payload(kind, &r, 0) {
        plan["payload_hex"] = json!(hex::encode(p));
    }
}

/// (output index, successor redeem) from a step payload and the redeem it spent.
pub fn successor_from_payload(
    kind: &Kind,
    current_redeem: &[u8],
    payload: &[u8],
) -> Option<(usize, Vec<u8>)> {
    if !payload.starts_with(SUCC_TAG) || payload.len() != SUCC_TAG.len() + 1 + kind.state_len {
        return None;
    }
    let idx = payload[SUCC_TAG.len()] as usize;
    let st = &payload[SUCC_TAG.len() + 1..];
    et::state_json(&kind.fields, st)?;
    let (pre, _, suf) = et::split(kind, current_redeem)?;
    Some((idx, [pre.as_slice(), st, suf.as_slice()].concat()))
}

// ── Script tokens ───────────────────────────────────────────────────────────────

/// One (start, end) span per opcode, pushes with their data.
pub fn tokens(b: &[u8]) -> Option<Vec<(usize, usize)>> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        let op = b[i];
        let (head, n) = match op {
            0x01..=0x4b => (1, op as usize),
            0x4c => (2, *b.get(i + 1)? as usize),
            0x4d => (
                3,
                u16::from_le_bytes([*b.get(i + 1)?, *b.get(i + 2)?]) as usize,
            ),
            0x4e => (
                5,
                u32::from_le_bytes([
                    *b.get(i + 1)?,
                    *b.get(i + 2)?,
                    *b.get(i + 3)?,
                    *b.get(i + 4)?,
                ]) as usize,
            ),
            _ => (1, 0),
        };
        let end = i + head + n;
        if end > b.len() {
            return None;
        }
        out.push((i, end));
        i = end;
    }
    Some(out)
}

fn push_data(b: &[u8], (s, e): (usize, usize)) -> Option<Vec<u8>> {
    match b[s] {
        0x00 => Some(vec![]),
        0x01..=0x4b => Some(b[s + 1..e].to_vec()),
        0x4c => Some(b[s + 2..e].to_vec()),
        0x4d => Some(b[s + 3..e].to_vec()),
        0x4e => Some(b[s + 5..e].to_vec()),
        0x4f => Some(vec![0x81]),
        op @ 0x51..=0x60 => Some(vec![op - 0x50]),
        _ => None,
    }
}

fn script_num(d: &[u8]) -> Option<i64> {
    if d.is_empty() {
        return Some(0);
    }
    if d.len() > 8 {
        return None;
    }
    let mut v: i64 = 0;
    for (i, x) in d.iter().enumerate() {
        let x = if i == d.len() - 1 { x & 0x7f } else { *x };
        v |= (x as i64) << (8 * i);
    }
    Some(if d[d.len() - 1] & 0x80 != 0 { -v } else { v })
}

// ── Per instance recognition ────────────────────────────────────────────────────

#[derive(Clone, Debug)]
pub struct Skeleton {
    suffix: Vec<u8>,
    toks: Vec<(usize, usize)>,
    /// token index in the suffix -> public parameter
    slots: HashMap<usize, (String, String)>,
    /// v9: public parameter -> the state field that carries it (every number in state).
    state_slots: HashMap<String, String>,
}

fn sentinel_int(i: usize) -> i64 {
    0x1a2b_0077 + (i as i64) * 0x0000_1010
}

fn sentinel_bytes(i: usize, n: usize) -> Vec<u8> {
    (0..n)
        .map(|j| 0xd5 ^ ((i * 31 + j * 7 + 3) as u8))
        .collect()
}

/// Compile the kind once with a distinct value in every public parameter and note where each lands.
pub fn skeleton(kind: &Kind) -> Result<Skeleton, String> {
    let mut given = Map::new();
    let mut want: Vec<(String, String, Vec<u8>)> = Vec::new();
    for (i, (name, ty)) in kind.ctor_params.iter().enumerate() {
        if !kind.public_ctor.contains(name) {
            continue;
        }
        if ty == "int" {
            let v = sentinel_int(i);
            given.insert(name.clone(), json!(v));
            want.push((name.clone(), ty.clone(), script_bytes(v)));
        } else {
            let n = if ty == "pubkey" {
                32
            } else {
                ty.trim_start_matches("byte[")
                    .trim_end_matches(']')
                    .parse()
                    .map_err(|_| format!("type {ty}"))?
            };
            let b = sentinel_bytes(i, n);
            given.insert(name.clone(), json!(hex::encode(&b)));
            want.push((name.clone(), ty.clone(), b));
        }
    }
    let ctor = et::ctor_args_unchecked(kind, &given)?;
    let (redeem, _) = et::compile_file(&kind.source_file, &kind.source_sha256, &ctor)?;
    if redeem.len() <= 1 + kind.state_len {
        return Err("short redeem".into());
    }
    let suffix = redeem[1 + kind.state_len..].to_vec();
    let toks = tokens(&suffix).ok_or("the compiled code does not tokenize")?;
    let mut slots = HashMap::new();
    for (ti, t) in toks.iter().enumerate() {
        let Some(d) = push_data(&suffix, *t) else {
            continue;
        };
        for (name, ty, w) in &want {
            if &d == w {
                slots.insert(ti, (name.clone(), ty.clone()));
            }
        }
    }
    // v9: a public value the code does not carry sits in a state field under its own name.
    let mut state_slots = HashMap::new();
    if let Some(st) = et::state_json(&kind.fields, &redeem[1..1 + kind.state_len]) {
        for (i, (name, ty)) in kind.ctor_params.iter().enumerate() {
            if !kind.public_ctor.contains(name) || slots.values().any(|(n, _)| n == name) {
                continue;
            }
            let v = if ty == "int" {
                json!(sentinel_int(i))
            } else {
                json!(hex::encode(sentinel_bytes(
                    i,
                    if ty == "pubkey" {
                        32
                    } else {
                        ty.trim_start_matches("byte[")
                            .trim_end_matches(']')
                            .parse()
                            .unwrap_or(32)
                    }
                )))
            };
            let hits: Vec<&String> = st
                .iter()
                .filter(|(_, x)| **x == v)
                .map(|(f, _)| f)
                .collect();
            if hits.len() == 1 {
                state_slots.insert(name.clone(), hits[0].clone());
            }
        }
    }
    Ok(Skeleton {
        suffix,
        toks,
        slots,
        state_slots,
    })
}

fn script_bytes(v: i64) -> Vec<u8> {
    if v == 0 {
        return vec![];
    }
    let neg = v < 0;
    let mut a = v.unsigned_abs();
    let mut out = Vec::new();
    while a > 0 {
        out.push((a & 0xff) as u8);
        a >>= 8;
    }
    if out.last().unwrap() & 0x80 != 0 {
        out.push(if neg { 0x80 } else { 0 });
    } else if neg {
        *out.last_mut().unwrap() |= 0x80;
    }
    out
}

/// Read the public constructor values back out of a candidate redeem of this kind.
pub fn recover_ctor(kind: &Kind, sk: &Skeleton, redeem: &[u8]) -> Option<Map<String, Value>> {
    if redeem.len() <= 1 + kind.state_len {
        return None;
    }
    let st = et::state_json(&kind.fields, &redeem[1..1 + kind.state_len])?;
    let suffix = &redeem[1 + kind.state_len..];
    let toks = tokens(suffix)?;
    if toks.len() != sk.toks.len() {
        return None;
    }
    let mut out = Map::new();
    for (ti, (t, s)) in toks.iter().zip(sk.toks.iter()).enumerate() {
        match sk.slots.get(&ti) {
            Some((name, ty)) => {
                let d = push_data(suffix, *t)?;
                let v = if ty == "int" {
                    json!(script_num(&d)?)
                } else {
                    json!(hex::encode(&d))
                };
                if let Some(prev) = out.get(name) {
                    if prev != &v {
                        return None;
                    }
                }
                out.insert(name.clone(), v);
            }
            None => {
                // Not compared byte for byte: silverc writes code size dependent offsets that
                // move with the width of each constant. Only the opcode must be the same; the
                // exact recompile in `recognise` is the proof.
                let _ = s;
                if suffix[t.0] != sk.suffix[s.0] && !(suffix[t.0] <= 0x4e && sk.suffix[s.0] <= 0x4e)
                {
                    return None;
                }
            }
        }
    }
    // Public values that live only in the state (init_pool -> pool).
    for name in &kind.public_ctor {
        if out.contains_key(name) {
            continue;
        }
        let field = sk
            .state_slots
            .get(name)
            .map(String::as_str)
            .unwrap_or_else(|| name.strip_prefix("init_").unwrap_or(name));
        out.insert(name.clone(), st.get(field)?.clone());
    }
    Some(out)
}

type SkeletonCache = HashMap<(String, String), Option<Skeleton>>;
static SKELETONS: Mutex<Option<SkeletonCache>> = Mutex::new(None);

fn cached_skeleton(kind: &Kind) -> Option<Skeleton> {
    let key = (kind.kind.clone(), kind.source_sha256.clone());
    if let Some(m) = SKELETONS.lock().unwrap().as_ref() {
        if let Some(v) = m.get(&key) {
            return v.clone();
        }
    }
    let sk = skeleton(kind)
        .map_err(|e| tracing::warn!("discovery: no skeleton for {}: {e}", kind.kind))
        .ok();
    SKELETONS
        .lock()
        .unwrap()
        .get_or_insert_with(HashMap::new)
        .insert(key, sk.clone());
    sk
}

/// The registry kind of a genesis redeem, with the verified constructor (per instance kinds) and fee.
pub fn recognise(
    reg: &et::EventRegistry,
    redeem: &[u8],
) -> Option<(Kind, Option<i64>, Option<Value>)> {
    for k in &reg.kinds {
        if k.shared.is_some() {
            if et::split(k, redeem).is_none() {
                continue;
            }
            if let Ok((fee, ctor)) = et::verify_kind_redeem(k, redeem, &Map::new()) {
                return Some((k.clone(), fee, ctor));
            }
            if let Some(l) = et::listing_of_game(k, redeem, None) {
                let kl = et::kind_for_listing(k, &l);
                if let Ok((fee, ctor)) = et::verify_kind_redeem(&kl, redeem, &Map::new()) {
                    return Some((kl, fee, ctor));
                }
            }
            continue;
        }
        let Some(sk) = cached_skeleton(k) else {
            continue;
        };
        let Some(given) = recover_ctor(k, &sk, redeem) else {
            continue;
        };
        if let Ok((fee, ctor)) = et::verify_kind_redeem(k, redeem, &given) {
            return Some((k.clone(), fee, ctor));
        }
        // v8: an instance of another event (third party or legacy vault) pins that event's vault.
        for (lk, l) in crate::covex_games::all_listings() {
            if lk != k.kind {
                continue;
            }
            let kl = et::kind_for_listing(k, &l);
            if let Ok((fee, ctor)) = et::verify_kind_redeem(&kl, redeem, &given) {
                return Some((kl, fee, ctor));
            }
        }
    }
    None
}

// ── Block observer (called by the crawler for every block it indexes) ──────────

#[derive(Clone)]
pub(crate) struct Current {
    pub(crate) cid: String,
    pub(crate) kind: String,
    pub(crate) redeem: Vec<u8>,
}

type CurrentCoins = HashMap<(String, u32), Current>;
static CURRENT: Mutex<Option<(Instant, CurrentCoins)>> = Mutex::new(None);

async fn current_coins(db: &Db) -> CurrentCoins {
    if let Some((t, m)) = CURRENT.lock().unwrap().as_ref() {
        if t.elapsed() < Duration::from_secs(15) {
            return m.clone();
        }
    }
    let rows = sqlx::query_as::<_, (String, String, String, i32, String)>(
        "SELECT covenant_id, kind, COALESCE(last_tx_id, genesis_tx_id), COALESCE(last_index, outpoint_index), COALESCE(last_redeem_hex, redeem_hex)
           FROM app.event_template_instances",
    )
    .fetch_all(db)
    .await
    .unwrap_or_default();
    let m: HashMap<_, _> = rows
        .into_iter()
        .filter_map(|(cid, kind, tx, idx, r)| {
            Some((
                (tx.to_ascii_lowercase(), idx as u32),
                Current {
                    cid,
                    kind,
                    redeem: hex::decode(r).ok()?,
                },
            ))
        })
        .collect();
    *CURRENT.lock().unwrap() = Some((Instant::now(), m.clone()));
    m
}

fn forget_cache() {
    *CURRENT.lock().unwrap() = None;
}

/// One transaction as the discovery needs it (built from the crawler's RpcTransaction).
pub struct TxView {
    pub tx_id: String,
    pub inputs: Vec<(String, u32)>,
    pub outputs: Vec<(u64, Vec<u8>)>,
    pub payload: Vec<u8>,
}

pub fn view_of(tx: &kaspa_rpc_core::RpcTransaction) -> Option<TxView> {
    let tx_id = tx
        .verbose_data
        .as_ref()?
        .transaction_id
        .to_string()
        .to_ascii_lowercase();
    Some(TxView {
        tx_id,
        inputs: tx
            .inputs
            .iter()
            .map(|i| {
                (
                    i.previous_outpoint
                        .transaction_id
                        .to_string()
                        .to_ascii_lowercase(),
                    i.previous_outpoint.index,
                )
            })
            .collect(),
        outputs: tx
            .outputs
            .iter()
            .map(|o| (o.value, o.script_public_key.script().to_vec()))
            .collect(),
        payload: tx.payload.clone(),
    })
}

/// What one transaction tells the instance list.
#[derive(Debug, PartialEq)]
pub enum Finding {
    Step {
        cid: String,
        out_index: usize,
        redeem: Vec<u8>,
        value: u64,
    },
    Genesis {
        kind: String,
        out_index: usize,
        redeem: Vec<u8>,
        value: u64,
        fee: Option<i64>,
        ctor: Option<Value>,
    },
}

fn p2sh_script(redeem: &[u8]) -> Vec<u8> {
    hex::decode(et::p2sh_spk_hex(redeem)).unwrap_or_default()
}

/// Pure: the findings of one transaction, given the coins the list currently follows.
pub fn findings(
    reg: &et::EventRegistry,
    cur: &HashMap<(String, u32), Current>,
    tx: &TxView,
) -> Vec<Finding> {
    let mut out = Vec::new();
    for inp in &tx.inputs {
        let Some(c) = cur.get(inp) else { continue };
        let Some(k) = reg.kind(&c.kind) else { continue };
        let k = k.version(&c.redeem);
        let Some((idx, succ)) = successor_from_payload(k, &c.redeem, &tx.payload) else {
            continue;
        };
        if let Some((value, spk)) = tx.outputs.get(idx) {
            if *spk == p2sh_script(&succ) {
                out.push(Finding::Step {
                    cid: c.cid.clone(),
                    out_index: idx,
                    redeem: succ,
                    value: *value,
                });
            }
        }
    }
    let p = &tx.payload;
    if out.is_empty() && p.len() > 34 && p[0] == 0xaa && p[1] == 0x20 {
        let redeem = &p[34..];
        if crate::compiler::blake2b256_hex(redeem) == hex::encode(&p[2..34]) {
            let spk = p2sh_script(redeem);
            if let Some(idx) = tx.outputs.iter().position(|(_, s)| *s == spk) {
                if let Some((k, fee, ctor)) = recognise(reg, redeem) {
                    out.push(Finding::Genesis {
                        kind: k.kind,
                        out_index: idx,
                        redeem: redeem.to_vec(),
                        value: tx.outputs[idx].0,
                        fee,
                        ctor,
                    });
                }
            }
        }
    }
    out
}

/// Called by the crawler for every indexed block. Never fails the crawl.
pub async fn observe_block(db: &Db, block: &kaspa_rpc_core::RpcBlock) {
    let interesting = block
        .transactions
        .iter()
        .any(|t| t.payload.starts_with(SUCC_TAG) || t.payload.starts_with(&[0xaa, 0x20]));
    if !interesting {
        return;
    }
    let Ok(reg) = et::load_registry() else { return };
    if et::ensure_store(db).await.is_err() {
        return;
    }
    let cur = current_coins(db).await;
    for tx in &block.transactions {
        if !(tx.payload.starts_with(SUCC_TAG) || tx.payload.starts_with(&[0xaa, 0x20])) {
            continue;
        }
        let Some(v) = view_of(tx) else { continue };
        let (reg2, cur2) = (reg.clone(), cur.clone());
        let found = tokio::task::spawn_blocking(move || {
            let f = findings(&reg2, &cur2, &v);
            (v.tx_id, f)
        })
        .await;
        let Ok((tx_id, found)) = found else { continue };
        for f in found {
            write(db, &tx_id, f).await;
        }
    }
}

async fn write(db: &Db, tx_id: &str, f: Finding) {
    match f {
        Finding::Step {
            cid,
            out_index,
            redeem,
            value,
        } => {
            let r = sqlx::query(
                "UPDATE app.event_template_instances SET last_tx_id=$2, last_index=$3, last_redeem_hex=$4, last_value_sompi=$5, last_observed_at=$6 WHERE covenant_id=$1",
            )
            .bind(&cid)
            .bind(tx_id)
            .bind(out_index as i32)
            .bind(hex::encode(&redeem))
            .bind(value as i64)
            .bind(crate::chess_tables::now())
            .execute(db)
            .await;
            if r.is_ok() {
                tracing::info!("discovery: {cid} moved to {tx_id}:{out_index}");
                forget_cache();
            }
        }
        Finding::Genesis {
            kind,
            out_index,
            redeem,
            value,
            fee,
            ctor,
        } => {
            // The covenant id comes from the node's v2 record of the unspent coin.
            let addr = crate::chess_tables::p2sh_address(&redeem);
            let Some(lines) = crate::broadcast::covenant_id_lines(&addr).await else {
                tracing::debug!("discovery: no covenant id for {tx_id}:{out_index} yet");
                return;
            };
            let ids = crate::chess_tables::parse_covenant_lines(&lines);
            let Some(cid) = ids.get(&(tx_id.to_string(), out_index as u32)).cloned() else {
                return;
            };
            let th = match et::load_registry().ok().and_then(|r| {
                r.kind(&kind)
                    .and_then(|k| k.shared.as_ref().map(|t| t.template_hash.clone()))
            }) {
                Some(t) => t,
                None => crate::compiler::blake2b256_hex(&redeem),
            };
            let r = sqlx::query(
                "INSERT INTO app.event_template_instances (kind, template_hash, genesis_tx_id, outpoint_index, covenant_id, redeem_hex, value_sompi, fee_bps, ctor_json)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING",
            )
            .bind(&kind)
            .bind(&th)
            .bind(tx_id)
            .bind(out_index as i32)
            .bind(&cid)
            .bind(hex::encode(&redeem))
            .bind(value as i64)
            .bind(fee.map(|x| x as i32))
            .bind(ctor.map(|c| c.to_string()))
            .execute(db)
            .await;
            if let Ok(done) = r {
                if done.rows_affected() > 0 {
                    tracing::info!(
                        "discovery: new {kind} instance {cid} from chain ({tx_id}:{out_index})"
                    );
                    forget_cache();
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn dir() -> PathBuf {
        PathBuf::from(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/event-templates"
        ))
    }
    fn reg() -> et::EventRegistry {
        let raw = std::fs::read_to_string(dir().join("registry.json")).unwrap();
        et::parse_registry(&serde_json::from_str(&raw).unwrap(), &dir()).unwrap()
    }
    fn have_silverc() -> bool {
        crate::compiler::silverc_binary_sha256().as_deref() == Some(et::PIN)
    }
    fn key(n: u8) -> Vec<u8> {
        let s = secp256k1::Secp256k1::new();
        let sk = secp256k1::SecretKey::from_slice(&[n; 32]).unwrap();
        secp256k1::Keypair::from_secret_key(&s, &sk)
            .x_only_public_key()
            .0
            .serialize()
            .to_vec()
    }

    #[test]
    fn tokens_and_numbers() {
        assert_eq!(
            tokens(&[0x00, 0x02, 0xaa, 0xbb, 0x51, 0x4c, 0x01, 0x07]).unwrap(),
            vec![(0, 1), (1, 4), (4, 5), (5, 8)]
        );
        assert!(tokens(&[0x05, 0x01]).is_none());
        for v in [0i64, 1, -1, 127, 128, 255, -255, 0x1a2b_0077, 1_795_433_900] {
            assert_eq!(script_num(&script_bytes(v)), Some(v), "{v}");
        }
    }

    #[test]
    fn per_instance_genesis_is_recognised_by_exact_recompile_and_a_changed_byte_is_not() {
        if !have_silverc() {
            eprintln!("skipped: no pinned silverc");
            return;
        }
        let r = reg();
        for (kind, extra) in [
            (
                "price_event",
                json!({"threshold_e8": 2713000, "close_daa": 412345678, "resolve_ts": 1795433900, "resolve_window": 3600, "finalize_daa": 412381678, "refund_daa": 413209678, "fee_bps": 150}),
            ),
            (
                "pool_event",
                json!({"t1_e8": 2000000, "t2_e8": 2500000, "t3_e8": 3000000, "close_daa": 5, "resolve_ts": 1795433900, "resolve_window": 600, "finalize_daa": 16, "refund_daa": 300, "keep_bps": 2500, "fee_bps": 0}),
            ),
            (
                "guess_cent",
                json!({"close_daa": 412345678, "attest_daa": 413209678, "finalize_daa": 413245678, "resolve_ts": 1795433900, "resolve_window": 3600, "fee_bps": 100, "init_pool": 20}),
            ),
        ] {
            let Some(k) = r.kind(kind) else {
                eprintln!("{kind} not in fixture");
                continue;
            };
            let mut ctor: Map<String, Value> = extra.as_object().unwrap().clone();
            ctor.retain(|n, _| k.public_ctor.contains(n));
            ctor.insert("init_owner".into(), json!(hex::encode(key(4))));
            let (redeem, _, _, made) = et::build_create(
                k,
                &et::CreateRequest {
                    ctor: ctor.clone(),
                    ..Default::default()
                },
            )
            .unwrap();
            let (got, _, c) =
                recognise(&r, &redeem).unwrap_or_else(|| panic!("{kind} not recognised"));
            assert_eq!(got.kind, kind);
            assert_eq!(
                c, made,
                "{kind}: the recovered constructor is the one it was made with"
            );
            // One byte of code changed: not any registry kind.
            let mut bad = redeem.clone();
            let n = bad.len() - 3;
            bad[n] ^= 0x01;
            assert!(recognise(&r, &bad).is_none(), "{kind} tampered");
        }
    }

    #[test]
    fn steps_follow_the_payload_only_when_the_output_matches() {
        if !have_silverc() {
            return;
        }
        let r = reg();
        let Some(k) = r.kind("pool_event") else {
            return;
        };
        let mut ctor = Map::new();
        ctor.insert("init_owner".into(), json!(hex::encode(key(4))));
        let (redeem, _, _, made) = et::build_create(
            k,
            &et::CreateRequest {
                ctor,
                ..Default::default()
            },
        )
        .unwrap();
        let req = et::DepositRequest {
            covenant_id: "cd".repeat(32),
            coin_tx_id: "ef".repeat(32),
            coin_index: 0,
            coin_value_sompi: 20_000_000,
            redeem_hex: hex::encode(&redeem),
            choice: 2,
            amount: 150,
            owner_pk_hex: hex::encode(key(5)),
            salt_hex: None,
        };
        let mut plan = et::build_deposit(k, &made.unwrap(), &req).unwrap();
        add_successor_payload(k, &mut plan);
        let payload = hex::decode(plan["payload_hex"].as_str().expect("payload added")).unwrap();
        assert_eq!(payload.len(), 4 + 1 + k.state_len);
        let succ = hex::decode(plan["outputs"][0]["redeem_hex"].as_str().unwrap()).unwrap();
        let mut cur = HashMap::new();
        cur.insert(
            ("ef".repeat(32), 0u32),
            Current {
                cid: "cd".repeat(32),
                kind: "pool_event".into(),
                redeem: redeem.clone(),
            },
        );
        let outs: Vec<(u64, Vec<u8>)> = plan["outputs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|o| {
                (
                    o["value_sompi"].as_u64().unwrap(),
                    hex::decode(o["script_public_key_hex"].as_str().unwrap()).unwrap(),
                )
            })
            .collect();
        let tx = TxView {
            tx_id: "ab".repeat(32),
            inputs: vec![("ef".repeat(32), 0)],
            outputs: outs.clone(),
            payload: payload.clone(),
        };
        assert_eq!(
            findings(&r, &cur, &tx),
            vec![Finding::Step {
                cid: "cd".repeat(32),
                out_index: 0,
                redeem: succ,
                value: 170_000_000
            }]
        );
        // A payload whose state is not what the output holds is ignored.
        let mut lie = payload.clone();
        let last = lie.len() - 1;
        lie[last] ^= 1;
        let tx2 = TxView { payload: lie, ..tx };
        assert!(findings(&r, &cur, &tx2).is_empty());
        // A genesis payload of an instance redeem is found as a new instance.
        let mut gp = vec![0xaa, 0x20];
        gp.extend(hex::decode(crate::compiler::blake2b256_hex(&redeem)).unwrap());
        gp.extend(&redeem);
        let g = TxView {
            tx_id: "12".repeat(32),
            inputs: vec![("99".repeat(32), 1)],
            outputs: vec![(9, vec![0x51]), (20_000_000, p2sh_script(&redeem))],
            payload: gp,
        };
        match &findings(&r, &HashMap::new(), &g)[..] {
            [Finding::Genesis {
                kind, out_index, ..
            }] => assert_eq!((kind.as_str(), *out_index), ("pool_event", 1)),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn shared_pins_are_recognised() {
        if !have_silverc() {
            return;
        }
        let r = reg();
        let raw: Value =
            serde_json::from_str(&std::fs::read_to_string(dir().join("registry.json")).unwrap())
                .unwrap();
        let mut seen = Vec::new();
        for k in raw["kinds"].as_array().unwrap() {
            if let Some(p) = k["pin_redeem_hex"].as_str() {
                let got = recognise(&r, &hex::decode(p).unwrap()).map(|x| x.0.kind);
                eprintln!("{} -> {:?}", k["kind"], got);
                if let Some(g) = got {
                    assert_eq!(g, k["kind"].as_str().unwrap());
                    seen.push(g);
                }
            }
        }
        eprintln!("shared recognised: {seen:?}");
    }
}
