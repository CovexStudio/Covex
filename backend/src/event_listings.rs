//! Covex v8 event listings: every event has an EventListing
//! covenant coin on Kaspa. A game of the event is created in a transaction that also spends the open
//! listing (spawn); the creator closes the listing once (close, never reopens); the event fee vault's
//! 100 percent withdraw needs the closed listing coin as an input (attest). Third party publish:
//! any creator picks the fee once (1 to 2 percent), funds the listing genesis, and gets their own
//! fee vault compiled with the listing's covenant id.
use std::sync::{Arc, RwLock};

use axum::extract::Query;
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use kaspa_wrpc_client::KaspaRpcClient;
use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::chess_tables::{self as ct, ChessChain, NodeChain};
use crate::covex_games::{all_listings, listing_from, Listing};
use crate::db::Db;

pub const LISTING_VALUE: u64 = 20_000_000; // 0.2 KAS listing coin
/// Measured in the v8 forge gate: spawn and attest about 3.7k script units, close about 104k.
pub const SPAWN_BUDGET: u64 = 1;
pub const ATTEST_BUDGET: u64 = 1;
pub const CLOSE_BUDGET: u64 = 12;
pub const PUBLISH_FEE_RANGE: (i64, i64) = (100, 200);
const NET_FEE: u64 = 2_000_000;

type Reply = (StatusCode, Json<Value>);
fn fail(msg: impl Into<String>) -> Reply {
    (
        StatusCode::BAD_REQUEST,
        Json(json!({"success": false, "error": msg.into()})),
    )
}

// ── Third party listings (cache of app.event_listings) ─────────────────────────

// A startup snapshot and a local commit cannot publish their cache views
// out of order. Neither the compiler nor a node read holds this mutex.
static WRITES: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static CATALOG: RwLock<Catalog> = RwLock::new(Catalog {
    rows: Vec::new(),
    sources: std::collections::BTreeMap::new(),
});

struct Catalog {
    rows: Vec<(String, Value)>,
    sources: std::collections::BTreeMap<String, String>,
}

impl Catalog {
    fn committed(&mut self, kind: &str, lid: &str, listing: &Value, sha: String) {
        if let Some(row) = self
            .rows
            .iter_mut()
            .find(|(_, v)| v["listing_id_hex"] == lid)
        {
            *row = (kind.into(), listing.clone());
        } else {
            self.rows.push((kind.into(), listing.clone()));
        }
        self.sources.insert(lid.into(), sha);
    }

    fn extend_matches(&self, out: &mut Vec<Listing>, kind: &str, matches: impl Fn(&Value) -> bool) {
        // Original creator checks need every house of this kind, even
        // when a lookup targets another creator's listing or vault.
        for (k, row) in &self.rows {
            if k == kind && (row["house"] == true || matches(row)) {
                if let Some(listing) = listing_from(row) {
                    out.push(listing);
                }
            }
        }
    }
}

/// Third party listings as (kind, listing json in the registry fee.listing shape).
pub fn third_party() -> Vec<(String, Value)> {
    CATALOG
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .rows
        .clone()
}

const DDL: &str = "CREATE TABLE IF NOT EXISTS app.event_listings (
    listing_id text PRIMARY KEY,
    kind text NOT NULL,
    owner_pk text NOT NULL,
    fee_bps integer NOT NULL,
    listing_cid text NOT NULL UNIQUE,
    genesis_tx_id text NOT NULL,
    listing_json text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS app.event_listing_seen (
    tx_id text NOT NULL,
    idx integer NOT NULL,
    listing_cid text NOT NULL,
    seen_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tx_id, idx)
);
CREATE TABLE IF NOT EXISTS app.event_listing_sources (
    listing_id text PRIMARY KEY,
    source text NOT NULL,
    source_sha256 text NOT NULL,
    compiler_sha256 text NOT NULL,
    script_public_key_hex text NOT NULL,
    proof text NOT NULL,
    verified_at timestamptz NOT NULL DEFAULT now()
);";
static READY: tokio::sync::OnceCell<()> = tokio::sync::OnceCell::const_new();
async fn ensure(db: &Db) -> Result<(), String> {
    READY
        .get_or_try_init(|| async {
            sqlx::raw_sql(DDL)
                .execute(db)
                .await
                .map(|_| ())
                .map_err(|e| e.to_string())
        })
        .await
        .map(|_| ())
}

/// Restore all third-party listings at startup. Commits update just their own row.
pub async fn load(db: &Db) -> Result<usize, String> {
    ensure(db).await?;
    let _writer = WRITES.lock().await;
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT kind, listing_json FROM app.event_listings ORDER BY created_at, listing_id",
    )
    .fetch_all(db)
    .await
    .map_err(|e| e.to_string())?;
    let v: Vec<(String, Value)> = rows
        .into_iter()
        .filter_map(|(k, j)| serde_json::from_str(&j).ok().map(|x| (k, x)))
        .collect();
    let n = v.len();
    let src: Vec<(String, String)> =
        sqlx::query_as("SELECT listing_id, source_sha256 FROM app.event_listing_sources")
            .fetch_all(db)
            .await
            .map_err(|e| e.to_string())?;
    *CATALOG.write().unwrap_or_else(|e| e.into_inner()) = Catalog {
        rows: v,
        sources: src.into_iter().collect(),
    };
    Ok(n)
}

// ── source gate: a third party event lists only after the creator's
// SilverScript source, compiled on the pinned silverc with the listing's constructor values, gives
// exactly the script its listing coin is locked to on Kaspa. Source and proof are stored and served.
pub const MAX_SOURCE: usize = 64 * 1024;

/// sha256 of the verified source of a listing, when one is stored.
pub fn source_sha_of(lid: &str) -> Option<String> {
    CATALOG
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .sources
        .get(lid)
        .cloned()
}

/// Compile the submitted source with the open listing constructor values on the pinned silverc.
pub fn compile_submitted(
    source: &str,
    owner: &str,
    lid: &str,
    fee: i64,
) -> Result<Vec<u8>, String> {
    if source.trim().is_empty() {
        return Err("Send the SilverScript source of your event listing coin (field source). It is compiled and must give the script your listing coin is locked to.".into());
    }
    if source.len() > MAX_SOURCE {
        return Err("The source is larger than 64 KB.".into());
    }
    if crate::compiler::silverc_binary_sha256().as_deref() != Some(crate::event_templates::PIN) {
        return Err("The server compiler is not the pinned silverc, so no source can be verified right now.".into());
    }
    let ctor = Value::Array(vec![
        bytes_arg(owner),
        bytes_arg(lid),
        int_arg(fee),
        int_arg(0),
    ]);
    let out = crate::compiler::compile_silverscript(source, Some(&ctor)).map_err(|e| {
        let m = e.to_string();
        format!("The source does not compile on the pinned silverc with this listing's values (owner key, listing id, fee, open): {}", m.split("COMPILE_FAILED_DIAG:").last().unwrap_or("compile error").chars().take(300).collect::<String>())
    })?;
    hex::decode(out.script_hex).map_err(|_| "compiler output".into())
}

// Only the explicit verified-source endpoint may update an existing
// source. Retrying registration must not overwrite its original proof.
async fn store_source(
    conn: &mut sqlx::PgConnection,
    lid: &str,
    source: &str,
    spk: &[u8],
    proof: &str,
    replace: bool,
) -> Result<Option<String>, sqlx::Error> {
    let sha = hex::encode(<sha2::Sha256 as sha2::Digest>::digest(source.as_bytes()));
    let script = hex::encode(spk);
    let written = sqlx::query(
        "INSERT INTO app.event_listing_sources (listing_id, source, source_sha256, compiler_sha256, script_public_key_hex, proof)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (listing_id) DO UPDATE SET
         source=EXCLUDED.source, source_sha256=EXCLUDED.source_sha256, compiler_sha256=EXCLUDED.compiler_sha256,
         script_public_key_hex=EXCLUDED.script_public_key_hex, proof=EXCLUDED.proof, verified_at=now() WHERE $7")
        .bind(lid).bind(source).bind(&sha).bind(crate::event_templates::PIN).bind(&script).bind(proof).bind(replace)
        .execute(&mut *conn).await?;
    if written.rows_affected() == 0 {
        let matches: bool = sqlx::query_scalar(
            "SELECT source_sha256=$2 AND script_public_key_hex=$3 FROM app.event_listing_sources WHERE listing_id=$1")
            .bind(lid).bind(&sha).bind(script).fetch_one(conn).await?;
        if !matches {
            return Ok(None);
        }
    }
    Ok(Some(sha))
}

async fn commit_listing(
    db: &Db,
    req: &RegisterIn,
    value: &Value,
    submitted: &str,
    spk: &[u8],
    proof: &str,
) -> Result<bool, sqlx::Error> {
    let (Some(lid), Some(cid), Some(owner), Some(genesis)) = (
        value["listing_id_hex"].as_str(),
        value["listing_cid_hex"].as_str(),
        value["owner_pk_hex"].as_str(),
        value["listing_genesis"]["transaction_id"].as_str(),
    ) else {
        return Ok(false);
    };
    let _writer = WRITES.lock().await;
    let mut tx = db.begin().await?;
    let result = sqlx::query(
        "INSERT INTO app.event_listings (listing_id, kind, owner_pk, fee_bps, listing_cid, genesis_tx_id, listing_json)
         VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING")
        .bind(lid).bind(&req.kind).bind(owner).bind(req.fee_bps as i32).bind(cid).bind(genesis)
        .bind(value.to_string()).execute(&mut *tx).await?;
    if result.rows_affected() == 0 {
        // Check the winning row, including lock scripts and title, before
        // accepting a retry. Either unique key can have caused the conflict.
        let prior: Option<String> = sqlx::query_scalar(
            "SELECT listing_json FROM app.event_listings WHERE listing_id=$1 AND kind=$2 AND owner_pk=$3
             AND fee_bps=$4 AND listing_cid=$5 AND genesis_tx_id=$6 FOR UPDATE")
            .bind(lid).bind(&req.kind).bind(owner).bind(req.fee_bps as i32).bind(cid).bind(genesis)
            .fetch_optional(&mut *tx).await?;
        if prior
            .as_deref()
            .and_then(|v| serde_json::from_str::<Value>(v).ok())
            .as_ref()
            != Some(value)
        {
            tx.rollback().await?;
            return Ok(false);
        }
    }
    let Some(sha) = store_source(&mut tx, lid, submitted, spk, proof, false).await? else {
        tx.rollback().await?;
        return Ok(false);
    };
    tx.commit().await?;
    CATALOG
        .write()
        .unwrap_or_else(|e| e.into_inner())
        .committed(&req.kind, lid, value, sha);
    Ok(true)
}

// ── Compile ────────────────────────────────────────────────────────────────────

fn registry() -> Option<(Value, std::path::PathBuf)> {
    let path = std::env::var("COVEX_EVENT_TEMPLATE_REGISTRY")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| crate::event_templates::DEFAULT_REGISTRY.to_string());
    let v: Value = serde_json::from_slice(&std::fs::read(path.trim()).ok()?).ok()?;
    let base = std::path::Path::new(path.trim()).parent()?.to_path_buf();
    Some((v, base))
}

fn source(block: &str) -> Result<(std::path::PathBuf, String), String> {
    let (v, base) = registry().ok_or("The event registry is not installed.")?;
    let b = v
        .get(block)
        .ok_or(format!("The event registry has no {block} block (v8)."))?;
    let f = b
        .get("source_file")
        .and_then(Value::as_str)
        .ok_or("source_file")?;
    let sha = b
        .get("source_sha256")
        .and_then(Value::as_str)
        .ok_or("source_sha256")?;
    Ok((base.join(f), sha.to_string()))
}

fn bytes_arg(h: &str) -> Value {
    let d: Vec<Value> = hex::decode(h)
        .unwrap_or_default()
        .into_iter()
        .map(|b| json!(b))
        .collect();
    json!({"kind": "bytes", "value": d.clone(), "data": d})
}
fn int_arg(i: i64) -> Value {
    json!({"kind": "int", "value": i, "data": i})
}

/// Compile a pinned v8 source; returns (redeem, entries json).
fn compile(block: &str, ctor: Vec<Value>) -> Result<(Vec<u8>, Value), String> {
    let (path, sha) = source(block)?;
    let src = std::fs::read(&path).map_err(|_| format!("{block} source is not installed."))?;
    if hex::encode(<sha2::Sha256 as sha2::Digest>::digest(&src)) != sha {
        return Err(format!(
            "The installed {block} source does not match the registry."
        ));
    }
    if crate::compiler::silverc_binary_sha256().as_deref() != Some(crate::event_templates::PIN) {
        return Err("The server compiler is not the pinned silverc.".into());
    }
    let out = crate::compiler::compile_silverscript(
        std::str::from_utf8(&src).map_err(|_| "source")?,
        Some(&Value::Array(ctor)),
    )
    .map_err(|e| e.to_string())?;
    let entries = out
        .abi_json
        .get("contracts")
        .and_then(Value::as_object)
        .and_then(|m| m.values().next())
        .and_then(|c| c.get("entries"))
        .cloned()
        .unwrap_or(Value::Null);
    Ok((
        hex::decode(out.script_hex).map_err(|_| "compiler output")?,
        entries,
    ))
}

/// EventListing redeems (open, closed) and entries.
pub fn compile_listing(
    owner: &str,
    lid: &str,
    fee: i64,
) -> Result<(Vec<u8>, Vec<u8>, Value), String> {
    let (l0, e) = compile(
        "event_listing",
        vec![bytes_arg(owner), bytes_arg(lid), int_arg(fee), int_arg(0)],
    )?;
    let (l1, _) = compile(
        "event_listing",
        vec![bytes_arg(owner), bytes_arg(lid), int_arg(fee), int_arg(1)],
    )?;
    Ok((l0, l1, e))
}

/// ListingFeeVault v8 redeem and entries.
pub fn compile_vault(
    owner: &str,
    lid: &str,
    fee: i64,
    cid: &str,
    closed_hash: &str,
) -> Result<(Vec<u8>, Value), String> {
    compile(
        "listing_vault",
        vec![
            bytes_arg(owner),
            bytes_arg(lid),
            int_arg(fee),
            bytes_arg(cid),
            bytes_arg(closed_hash),
        ],
    )
}

/// KIP-20 genesis covenant id: blake2b-256 keyed "CovenantID" over the authorizing outpoint and
/// each authorized output (index, value, script version, script).
pub fn covenant_genesis_id(txid: &str, index: u32, outs: &[(u32, u64, Vec<u8>)]) -> String {
    let mut st = blake2b_simd::Params::new()
        .hash_length(32)
        .key(b"CovenantID")
        .to_state();
    st.update(&hex::decode(txid).unwrap_or_default());
    st.update(&index.to_le_bytes());
    st.update(&(outs.len() as u64).to_le_bytes());
    for (i, v, spk) in outs {
        st.update(&i.to_le_bytes());
        st.update(&v.to_le_bytes());
        st.update(&0u16.to_le_bytes());
        st.update(&(spk.len() as u64).to_le_bytes());
        st.update(spk);
    }
    hex::encode(st.finalize().as_bytes())
}

pub fn p2sh_spk(redeem: &[u8]) -> Vec<u8> {
    let mut s = vec![0xaa, 0x20];
    s.extend_from_slice(&hex::decode(crate::compiler::blake2b256_hex(redeem)).unwrap_or_default());
    s.push(0x87);
    s
}

fn tag_of(entries: &Value, e: &str) -> Result<Vec<u8>, String> {
    let t = hex::decode(
        entries
            .pointer(&format!("/{e}/dispatch_tag"))
            .and_then(Value::as_str)
            .ok_or(format!("The listing entry {e} is missing."))?,
    )
    .map_err(|_| "tag")?;
    if t.len() != 4 {
        return Err("The listing dispatch tag is not 4 bytes.".into());
    }
    Ok(t)
}

// ── The listing coin on chain ──────────────────────────────────────────────────

/// The listing coin (open or closed) with the listing's covenant id, if unspent now.
pub async fn listing_coin(
    chain: &dyn ChessChain,
    l: &Listing,
    closed: bool,
) -> Result<Option<(String, u32, u64)>, String> {
    let (cid, redeem) = match (
        &l.listing_cid,
        if closed {
            &l.listing_closed_redeem_hex
        } else {
            &l.listing_open_redeem_hex
        },
    ) {
        (Some(c), Some(r)) => (c.clone(), hex::decode(r).map_err(|_| "listing redeem")?),
        _ => return Ok(None),
    };
    let addr = ct::p2sh_address(&redeem);
    let utxos = chain.utxos(&addr).await?;
    if utxos.is_empty() {
        return Ok(None);
    }
    let ids = chain
        .covenant_ids(&addr)
        .await
        .ok_or("The covenant ids at the listing address cannot be read right now.")?;
    Ok(utxos
        .iter()
        .find(|u| ids.get(&(u.tx_id.clone(), u.index)) == Some(&cid))
        .map(|u| (u.tx_id.clone(), u.index, u.amount)))
}

async fn seen(db: &Db, tx: &str, idx: u32, cid: &str) {
    if ensure(db).await.is_ok() {
        let _ = sqlx::query("INSERT INTO app.event_listing_seen (tx_id, idx, listing_cid) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING")
            .bind(tx).bind(idx as i32).bind(cid).execute(db).await;
    }
}

/// The spawn input and listing successor a game create adds (input 1 and output 1 of the genesis).
pub async fn spawn_for(db: &Db, chain: &dyn ChessChain, l: &Listing) -> Result<Value, String> {
    let (Some(cid), Some(l0h)) = (&l.listing_cid, &l.listing_open_redeem_hex) else {
        return Ok(Value::Null);
    };
    let Some((tx, idx, value)) = listing_coin(chain, l, false).await? else {
        return Err("This event takes no new games: its listing coin is closed on Kaspa (or not visible on the node yet).".into());
    };
    seen(db, &tx, idx, cid).await;
    let l0 = hex::decode(l0h).map_err(|_| "listing redeem")?;
    let mut w = vec![0x04];
    w.extend_from_slice(&tag_of(&l.listing_entries, "spawn")?);
    let mut ss = w.clone();
    ct::push(&mut ss, &l0);
    Ok(json!({
        "input_index": 1,
        "outpoint": {"transaction_id": tx, "index": idx},
        "value_sompi": value, "redeem_hex": l0h, "witness_hex": hex::encode(&w), "signature_script_hex": hex::encode(&ss),
        "covenant_id": cid, "compute_budget": SPAWN_BUDGET,
        "successor": {"output_index": 1, "value_sompi": value, "script_public_key_hex": hex::encode(p2sh_spk(&l0)), "covenant": {"authorizing_input": 1, "covenant_id": cid}},
        "listing_id_hex": l.listing_id_hex,
        "note": "Input 1 spends the event's open listing coin (keyless spawn) and output 1 returns it unchanged; this is the on-chain proof the game belongs to this event.",
    }))
}

// ── v9: Kaspa enforces the original creator's fee vault ─────────────
// A v9 listing ("v": 9 in the registry) checks every game start on chain: the game output must be
// the one game script of the event with its fee vault field = the creator's fee vault and fee_bps
// = the fee fixed at publish. Its spawn entry takes the game state (minus those two fields) and
// the game code as arguments; v9_finish adds them to the spawn input once the game redeem is known.

fn registry_listing_json(lid: &str) -> Option<Value> {
    let path = std::env::var("COVEX_EVENT_TEMPLATE_REGISTRY")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| crate::event_templates::DEFAULT_REGISTRY.to_string());
    let found = std::fs::read(path.trim())
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|v| {
            v.get("kinds")?
                .as_array()?
                .iter()
                .filter_map(|k| k.pointer("/fee/listing"))
                .find(|l| l.get("listing_id_hex").and_then(Value::as_str) == Some(lid))
                .cloned()
        });
    // chess listings live in the chess table registry (tables[].fee.listing).
    found.or_else(|| {
        let v: Value =
            serde_json::from_slice(&std::fs::read(crate::chess_tables::registry_path()).ok()?)
                .ok()?;
        chess_listing_json(&v, lid)
    })
}

/// The fee listing json of a chess table registry with this listing id.
fn chess_listing_json(v: &Value, lid: &str) -> Option<Value> {
    v.get("tables")?
        .as_array()?
        .iter()
        .filter_map(|t| t.pointer("/fee/listing"))
        .find(|l| l.get("listing_id_hex").and_then(Value::as_str) == Some(lid))
        .cloned()
}

/// The registry json of a v9 listing (None for v8 and older, or a legacy entry).
pub fn v9_of(l: &Listing) -> Option<Value> {
    if l.legacy {
        return None;
    }
    registry_listing_json(&l.listing_id_hex).filter(|j| {
        j.get("v").and_then(Value::as_i64) == Some(9)
            && j.get("listing_cid_hex")
                .and_then(Value::as_str)
                .map(str::to_ascii_lowercase)
                == l.listing_cid
    })
}

/// Script number push (minimal), as the SilverScript ABI encodes an int argument.
pub fn push_int(out: &mut Vec<u8>, n: i64) {
    if n == 0 {
        out.push(0x00);
        return;
    }
    if n == -1 {
        out.push(0x4f);
        return;
    }
    if (1..=16).contains(&n) {
        out.push(0x50 + n as u8);
        return;
    }
    let neg = n < 0;
    let mut m = n.unsigned_abs();
    let mut b = vec![];
    while m > 0 {
        b.push((m & 0xff) as u8);
        m >>= 8;
    }
    if b.last().map(|x| x & 0x80 != 0).unwrap_or(false) {
        b.push(if neg { 0x80 } else { 0x00 });
    } else if neg {
        let l = b.len() - 1;
        b[l] |= 0x80;
    }
    ct::push(out, &b);
}

/// The v9 spawn arguments for a game redeem: game_out 0, every state field except the skipped fee
/// fields (ints as script numbers, bytes as data), then the game code after the state.
pub fn v9_spawn_args(redeem: &[u8], nfields: usize, skip: &[usize]) -> Result<Vec<u8>, String> {
    if redeem.first() != Some(&0x6b) {
        return Err("The game script has no state prefix.".into());
    }
    let mut pos = 1usize;
    let mut args = vec![];
    push_int(&mut args, 0);
    for i in 0..nfields {
        let len = *redeem.get(pos).ok_or("game state is short")? as usize;
        if len == 0 || len > 75 {
            return Err("The game state is not plain pushes.".into());
        }
        let data = redeem
            .get(pos + 1..pos + 1 + len)
            .ok_or("game state is short")?;
        pos += 1 + len;
        if skip.contains(&i) {
            continue;
        }
        if len == 8 {
            // State ints are 8 byte sign and magnitude (script numbers), not two's complement: -1 is 01 00 .. 00 80.
            let u = u64::from_le_bytes(data.try_into().unwrap());
            let m = (u & 0x7fff_ffff_ffff_ffff) as i64;
            push_int(&mut args, if u >> 63 == 1 { -m } else { m });
        } else {
            ct::push(&mut args, data);
        }
    }
    ct::push(&mut args, &redeem[pos..]);
    Ok(args)
}

/// Fill the v9 spawn input of a create (no change for v8 listings).
pub fn v9_finish(spawn: &mut Value, l: &Listing, redeem: &[u8]) -> Result<(), String> {
    if spawn.is_null() {
        return Ok(());
    }
    let Some(j) = v9_of(l) else { return Ok(()) };
    let nf = j
        .pointer("/spawn/fields")
        .and_then(Value::as_u64)
        .ok_or("v9 listing has no spawn layout")? as usize;
    let skip: Vec<usize> = j
        .pointer("/spawn/skip")
        .and_then(Value::as_array)
        .ok_or("v9 listing has no spawn layout")?
        .iter()
        .filter_map(Value::as_u64)
        .map(|x| x as usize)
        .collect();
    let budget = j
        .pointer("/spawn/compute_budget")
        .and_then(Value::as_u64)
        .unwrap_or(20);
    let l0 = hex::decode(l.listing_open_redeem_hex.as_deref().unwrap_or(""))
        .map_err(|_| "listing redeem")?;
    let mut w = v9_spawn_args(redeem, nf, &skip)?;
    w.push(0x04);
    w.extend_from_slice(&tag_of(&l.listing_entries, "spawn")?);
    let mut ss = w.clone();
    ct::push(&mut ss, &l0);
    spawn["witness_hex"] = json!(hex::encode(&w));
    spawn["signature_script_hex"] = json!(hex::encode(&ss));
    spawn["compute_budget"] = json!(budget);
    spawn["v"] = json!(9);
    spawn["note"] = json!("Input 1 spends the event's open listing coin and output 1 returns it unchanged. Kaspa checks in that spend that the new game is this event's game script and pays the fee vault of the event's original creator at the fee fixed at publish; any other game is refused.");
    Ok(())
}

/// A game genesis spent the open listing: (genesis_tx, 1) is the listing coin now, or the backend
/// saw it as the listing coin before it moved on.
pub async fn spawn_proven(db: &Db, chain: &dyn ChessChain, l: &Listing, genesis_tx: &str) -> bool {
    let Some(cid) = &l.listing_cid else {
        return true;
    };
    if let Ok(Some((tx, idx, _))) = listing_coin(chain, l, false).await {
        if tx == genesis_tx && idx == 1 {
            seen(db, &tx, idx, cid).await;
            return true;
        }
    }
    if ensure(db).await.is_err() {
        return false;
    }
    sqlx::query_as::<_, (i32,)>(
        "SELECT idx FROM app.event_listing_seen WHERE tx_id=$1 AND idx=1 AND listing_cid=$2",
    )
    .bind(genesis_tx)
    .bind(cid)
    .fetch_optional(db)
    .await
    .ok()
    .flatten()
    .is_some()
}

// Resolve a targeted lookup without decoding every unrelated vault or
// loading two different owner snapshots for the same decision.
fn candidates(kind: &str, matches: impl Fn(&Value) -> bool) -> Vec<Listing> {
    let mut rows: Vec<_> = crate::covex_games::registry_listings()
        .into_iter()
        .filter(|(k, _)| k == kind)
        .map(|(_, l)| l)
        .collect();
    CATALOG
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .extend_matches(&mut rows, kind, matches);
    rows
}

/// The listing a game state pays (its fee vault hash), among every listing of the kind.
pub fn listing_by_vault(kind_key: &str, vault_hash: &str) -> Option<Listing> {
    let h = vault_hash.to_ascii_lowercase();
    let rows = candidates(kind_key, |v| v["vault_hash_hex"] == h);
    let owners = owner_keys(&rows);
    rows.into_iter()
        .find(|l| hex::encode(l.vault.hash) == h && original_ok(&owners, l, true))
}

/// A new kind with no house listing has no reserved owner.
pub fn original_owners(kind_key: &str) -> Vec<String> {
    owner_keys(&candidates(kind_key, |_| false))
}

fn owner_keys(rows: &[Listing]) -> Vec<String> {
    let mut keys: Vec<String> = rows
        .iter()
        .filter(|l| l.house)
        .map(|l| l.owner_pk_hex.to_ascii_lowercase())
        .collect();
    if !keys.is_empty() {
        keys.extend(
            crate::covex_games::HOUSE_FEE_OWNERS
                .iter()
                .map(|k| k.to_string()),
        );
    }
    keys
}
/// A listing may carry games of a kind when the kind has no original creator yet, or the listing
/// belongs to that original creator (house listing, a legacy vault, or an original creator key).
pub fn original_ok(orig: &[String], l: &Listing, allow_legacy: bool) -> bool {
    orig.is_empty()
        || l.house
        || (allow_legacy && l.legacy)
        || orig.contains(&l.owner_pk_hex.to_ascii_lowercase())
}
pub const REPUBLISH_REFUSED: &str = "This event already exists, and every game of it pays its fee to the fee vault of the event's original creator. Only a new covenant written in Studio can be published with its own fee vault.";

/// The listing a create names (house listing of the kind when none is named).
pub fn listing_for(kind_key: &str, lid: Option<&str>) -> Option<Listing> {
    match lid
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
    {
        Some(id) => {
            let rows = candidates(kind_key, |v| v["listing_id_hex"] == id);
            let owners = owner_keys(&rows);
            rows.into_iter()
                .find(|l| l.listing_id_hex == id && !l.legacy && original_ok(&owners, l, false))
        }
        None => candidates(kind_key, |_| false)
            .into_iter()
            .find(|l| l.house && !l.legacy),
    }
}

// ── Routes ─────────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct ListQ {
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub owner: Option<String>,
}

fn listing_json(k: &str, l: &Listing, status: &str) -> Value {
    let source_sha = source_sha_of(&l.listing_id_hex);
    json!({
        "kind": k, "listing_id_hex": l.listing_id_hex, "owner_pk_hex": l.owner_pk_hex, "fee_bps": l.fee_bps, "house": l.house,
        "title": l.title, "listing_cid_hex": l.listing_cid, "status": status,
        "vault_hash_hex": hex::encode(l.vault.hash), "vault_script_public_key_hex": hex::encode(p2sh_spk(&hex::decode(&l.vault.redeem_hex).unwrap_or_default())),
        "vault_address": ct::p2sh_address(&hex::decode(&l.vault.redeem_hex).unwrap_or_default()),
        "listing_address": l.listing_open_redeem_hex.as_ref().map(|r| ct::p2sh_address(&hex::decode(r).unwrap_or_default())),
        "listing_closed_address": l.listing_closed_redeem_hex.as_ref().map(|r| ct::p2sh_address(&hex::decode(r).unwrap_or_default())),
        "on_chain_close": l.listing_cid.is_some(), "legacy": l.legacy,
        "source_sha256": source_sha, "source_verified": l.house || source_sha.is_some(),
        "source_url": (!l.house).then(|| format!("/api/events/listing/{}/source", l.listing_id_hex)),
    })
}

static STATUS: std::sync::Mutex<Vec<(String, std::time::Instant, String)>> =
    std::sync::Mutex::new(Vec::new());

/// open / closed / unknown for a v8 listing (cached 20 s; each lookup asks the node).
pub async fn status_of(chain: &dyn ChessChain, l: &Listing) -> String {
    if l.legacy {
        return "legacy".into();
    }
    if l.listing_cid.is_none() {
        return "open (no listing coin)".into();
    }
    let key = l.listing_id_hex.clone() + l.listing_cid.as_deref().unwrap_or("");
    if let Ok(g) = STATUS.lock() {
        if let Some((_, at, st)) = g.iter().find(|(k, _, _)| *k == key) {
            if at.elapsed().as_secs() < 20 {
                return st.clone();
            }
        }
    }
    let st = if matches!(listing_coin(chain, l, false).await, Ok(Some(_))) {
        "open"
    } else if matches!(listing_coin(chain, l, true).await, Ok(Some(_))) {
        "closed"
    } else {
        "unknown"
    };
    if let Ok(mut g) = STATUS.lock() {
        g.retain(|(k, _, _)| *k != key);
        if st != "unknown" {
            g.push((key, std::time::Instant::now(), st.to_string()));
        }
    }
    st.to_string()
}

async fn list_handler(
    Extension(db): Extension<Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Query(q): Query<ListQ>,
) -> Reply {
    let picked: Vec<(String, Listing)> = all_listings()
        .into_iter()
        .filter(|(k, l)| {
            q.kind.as_deref().is_none_or(|x| x == k)
                && q.owner
                    .as_deref()
                    .is_none_or(|o| o.trim().to_ascii_lowercase() == l.owner_pk_hex)
        })
        .collect();
    let handles: Vec<_> = picked
        .iter()
        .map(|(_, l)| {
            let (c, l) = (client.clone(), l.clone());
            tokio::spawn(async move { status_of(&NodeChain(c), &l).await })
        })
        .collect();
    let mut out: Vec<Value> = Vec::new();
    for ((k, l), h) in picked.iter().zip(handles) {
        let st: String = h.await.unwrap_or_else(|_| "unknown".into());
        out.push(listing_json(k, l, &st));
    }
    let templates =
        crate::event_templates::cached_template_list(&db, &NodeChain(client.clone()), None).await;
    for row in out.iter_mut() {
        stamp_listing_tvl(row, &templates);
    }
    (
        StatusCode::OK,
        Json(
            json!({"success": true, "publish_fee_range_bps": [PUBLISH_FEE_RANGE.0, PUBLISH_FEE_RANGE.1], "listing_value_sompi": LISTING_VALUE, "listings": out,
        "rule": "An event is open while its listing coin on Kaspa is open. Every game is created with the open listing coin. The creator closes it once (no reopen, no new games); only then may the fee vault pay out 100 percent. Up to 99.9 percent can be withdrawn at any time."}),
        ),
    )
}

/// 32-byte init_fee_vault from a template instance row (byte array or hex).
fn instance_vault_hex(row: &Value) -> Option<String> {
    let v = row.pointer("/ctor_values/init_fee_vault")?;
    if let Some(arr) = v.as_array() {
        let b: Vec<u8> = arr
            .iter()
            .filter_map(|x| x.as_u64().map(|n| n as u8))
            .collect();
        if b.len() == 32 {
            return Some(hex::encode(b));
        }
    }
    if let Some(s) = v.as_str() {
        let s = s.trim().trim_start_matches("0x").to_ascii_lowercase();
        if s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit()) {
            return Some(s);
        }
    }
    None
}

fn template_matches_listing_kind(t: &Value, listing_kind: &str) -> bool {
    let tk = t.get("kind").and_then(Value::as_str).unwrap_or("");
    if tk == listing_kind {
        return true;
    }
    if let Some(hash) = listing_kind.strip_prefix("chess:") {
        return tk == "chess"
            && t.get("template_hash")
                .and_then(Value::as_str)
                .is_some_and(|h| h.eq_ignore_ascii_case(hash));
    }
    false
}

/// TVL of one listing: unspent waiting+active instance coins on that listing's vault,
/// or (when the instance has no vault in ctor) the house listing of the same kind and legacy flag.
/// Finished or spent coins do not count. Fee-vault balances are not included.
fn tvl_sompi_for_listing(listing: &Value, templates: &[Value]) -> Option<u64> {
    let kind = listing.get("kind").and_then(Value::as_str).unwrap_or("");
    let vault = listing
        .get("vault_hash_hex")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    let listing_legacy = listing
        .get("legacy")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let house = listing
        .get("house")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mut matched = false;
    let mut selected = Vec::new();
    for t in templates
        .iter()
        .filter(|t| template_matches_listing_kind(t, kind))
    {
        matched = true;
        if !t["instances_error"].is_null() || t.get("tvl_sompi").is_some_and(Value::is_null) {
            return None;
        }
        for key in ["active", "waiting"] {
            for row in t["instances"][key].as_array()? {
                let belongs = if let Some(vh) = instance_vault_hex(row) {
                    !vault.is_empty() && vh.eq_ignore_ascii_case(&vault)
                } else {
                    house && row["legacy"].as_bool().unwrap_or(false) == listing_legacy
                };
                if belongs {
                    selected.push(row);
                }
            }
        }
    }
    if !matched {
        return None;
    }
    crate::event_templates::locked_sompi(selected)
}

fn stamp_listing_tvl(row: &mut Value, templates: &[Value]) {
    let amount = tvl_sompi_for_listing(row, templates);
    crate::event_templates::stamp_tvl(row, amount);
}

/// Kinds a third party may publish (event templates with a fee vault field and the games).
pub fn publishable(kind: &str) -> bool {
    matches!(
        kind,
        "tic_match"
            | "price_event"
            | "pool_event"
            | "guess_pips"
            | "connect4"
            | "checkers"
            | "dead_switch"
    ) || kind.starts_with("chess:")
}

#[derive(Deserialize, Debug, Clone)]
pub struct PublishIn {
    pub kind: String,
    pub owner_pk_hex: String,
    pub fee_bps: i64,
    #[serde(default)]
    pub title: Option<String>,
    pub funding: Option<FundIn>,
}
#[derive(Deserialize, Debug, Clone)]
pub struct FundIn {
    pub outpoint_hex: String,
    pub outpoint_index: u32,
    pub input_amount: u64,
}

fn hex32(s: &str) -> Option<String> {
    let t = s.trim().to_ascii_lowercase();
    (t.len() == 64 && hex::decode(&t).is_ok()).then_some(t)
}

fn publish_id(kind: &str, owner: &str, tx: &str, idx: u32) -> String {
    hex::encode(<sha2::Sha256 as sha2::Digest>::digest(
        format!("covex-event:{kind}:{owner}:{tx}:{idx}").as_bytes(),
    ))
}

#[test]
fn listing_preview_and_registration_share_the_title_limit() {
    assert_eq!(listing_title(Some("  A\nB  ")).as_deref(), Some("AB"));
    assert_eq!(listing_title(Some("\t")), None);
    assert_eq!(listing_title(None), None);
    assert_eq!(
        listing_title(Some(&"Å".repeat(90))).unwrap(),
        "Å".repeat(80)
    );
}

fn listing_title(title: Option<&str>) -> Option<String> {
    title
        .map(|t| {
            t.trim()
                .chars()
                .filter(|c| !c.is_control())
                .take(80)
                .collect::<String>()
        })
        .filter(|t| !t.is_empty())
}

/// Unsigned listing genesis for a third party event: input 0 is the creator's coin, output 0 the
/// open listing coin (covenant genesis), output 1 change. The listing id commits to the funding coin.
pub fn build_publish(req: &PublishIn) -> Result<Value, String> {
    {
        let o = original_owners(&req.kind);
        if !o.is_empty() && !o.contains(&req.owner_pk_hex.trim().to_ascii_lowercase()) {
            return Err(REPUBLISH_REFUSED.into());
        }
    }
    if !publishable(&req.kind) {
        return Err("This kind cannot be published as an event.".into());
    }
    if !(PUBLISH_FEE_RANGE.0..=PUBLISH_FEE_RANGE.1).contains(&req.fee_bps) {
        return Err(
            "The event fee is 1% to 2% (100 to 200 basis points), chosen once at publish.".into(),
        );
    }
    let owner =
        hex32(&req.owner_pk_hex).ok_or("owner_pk_hex is the creator's 32 byte x only key.")?;
    if secp256k1::XOnlyPublicKey::from_slice(&hex::decode(&owner).unwrap()).is_err() {
        return Err("owner_pk_hex is not an x only key.".into());
    }
    let f = req
        .funding
        .as_ref()
        .ok_or("Send funding: the creator coin (outpoint and amount).")?;
    let tx = hex32(&f.outpoint_hex).ok_or("The funding outpoint is 32 bytes of hex.")?;
    if f.input_amount < LISTING_VALUE + NET_FEE + 20_000_000 {
        return Err("The funding coin needs at least 0.42 KAS: 0.2 KAS for the listing coin, the network fee and change.".into());
    }
    let lid = publish_id(&req.kind, &owner, &tx, f.outpoint_index);
    let (l0, l1, _) = compile_listing(&owner, &lid, req.fee_bps)?;
    let spk = p2sh_spk(&l0);
    let cid = covenant_genesis_id(&tx, f.outpoint_index, &[(0, LISTING_VALUE, spk.clone())]);
    let change = f.input_amount - LISTING_VALUE - NET_FEE;
    Ok(json!({
        "success": true, "signed": false, "submit": false, "kind": req.kind, "title": listing_title(req.title.as_deref()), "listing_id_hex": lid, "listing_cid_hex": cid,
        "owner_pk_hex": owner, "fee_bps": req.fee_bps,
        "listing_open_redeem_hex": hex::encode(&l0), "listing_closed_hash_hex": crate::compiler::blake2b256_hex(&l1),
        "payload_hex": "",
        "inputs": [{"outpoint": {"transaction_id": tx, "index": f.outpoint_index}, "value_sompi": f.input_amount, "script_public_key_hex": format!("20{owner}ac"), "compute_budget": crate::toccata_oracle::P2PK_COMPUTE_BUDGET}],
        "outputs": [
            {"value_sompi": LISTING_VALUE, "script_public_key_hex": hex::encode(&spk), "covenant": {"authorizing_input": 0, "covenant_id": cid}},
            {"value_sompi": change, "script_public_key_hex": format!("20{owner}ac"), "covenant": Value::Null},
        ],
        "network_fee_sompi": NET_FEE,
        "next": "Sign input 0 with the creator's wallet, broadcast, then POST /events/publish/register with the transaction id.",
    }))
}

async fn publish_prepare(Json(req): Json<PublishIn>) -> Reply {
    let r = req.clone();
    match tokio::task::spawn_blocking(move || build_publish(&r))
        .await
        .unwrap_or_else(|_| Err("compile task failed".into()))
    {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => fail(e),
    }
}

#[derive(Deserialize, Debug, Clone)]
pub struct RegisterIn {
    pub kind: String,
    pub owner_pk_hex: String,
    pub fee_bps: i64,
    pub listing_id_hex: String,
    pub genesis_tx_id: String,
    pub funding_outpoint_hex: String,
    pub funding_outpoint_index: u32,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub source: Option<String>,
}

/// Build the listing json (registry fee.listing shape) for a listing coin that exists on chain.
fn listing_value(
    kind: &str,
    owner: &str,
    lid: &str,
    fee: i64,
    (cid, genesis_tx): (&str, &str),
    title: Option<&str>,
    (l0, l1, le): (Vec<u8>, Vec<u8>, Value),
) -> Result<Value, String> {
    let closed = crate::compiler::blake2b256_hex(&l1);
    let (v, ve) = compile_vault(owner, lid, fee, cid, &closed)?;
    let vh = crate::compiler::blake2b256_hex(&v);
    Ok(json!({
        "owner_pk_hex": owner, "listing_id_hex": lid, "fee_bps": fee, "house": false, "title": title,
        "vault_redeem_hex": hex::encode(&v), "vault_hash_hex": vh, "vault_spk_hex": format!("aa20{vh}87"), "vault_entries": ve,
        "listing_cid_hex": cid, "listing_genesis": {"transaction_id": genesis_tx, "index": 0},
        "listing_open_redeem_hex": hex::encode(&l0), "listing_closed_redeem_hex": hex::encode(&l1), "listing_closed_hash_hex": closed,
        "listing_entries": le, "kind": kind, "v": 8,
    }))
}

async fn publish_register(
    Extension(db): Extension<Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Json(req): Json<RegisterIn>,
) -> Reply {
    register_listing(db, &NodeChain(client), req).await
}

pub(crate) async fn register_listing(db: Db, chain: &dyn ChessChain, req: RegisterIn) -> Reply {
    {
        let o = original_owners(&req.kind);
        if !o.is_empty() && !o.contains(&req.owner_pk_hex.trim().to_ascii_lowercase()) {
            return fail(REPUBLISH_REFUSED);
        }
    }
    if !publishable(&req.kind) {
        return fail("This kind cannot be published as an event.");
    }
    if !(PUBLISH_FEE_RANGE.0..=PUBLISH_FEE_RANGE.1).contains(&req.fee_bps) {
        return fail("The event fee is 1% to 2%.");
    }
    let (Some(owner), Some(lid), Some(gtx), Some(ftx)) = (
        hex32(&req.owner_pk_hex),
        hex32(&req.listing_id_hex),
        hex32(&req.genesis_tx_id),
        hex32(&req.funding_outpoint_hex),
    ) else {
        return fail("Keys and ids are 32 bytes of hex.");
    };
    if publish_id(&req.kind, &owner, &ftx, req.funding_outpoint_index) != lid {
        return fail(
            "The listing id does not match the kind, the creator key and the funding coin.",
        );
    }
    let title = listing_title(req.title.as_deref());
    let (o2, l2, f2) = (owner.clone(), lid.clone(), req.fee_bps);
    let comp = tokio::task::spawn_blocking(move || compile_listing(&o2, &l2, f2))
        .await
        .unwrap_or_else(|_| Err("compile task failed".into()));
    let (l0, l1, entries) = match comp {
        Ok(x) => x,
        Err(e) => return fail(e),
    };
    // source gate: the submitted source must compile to the script the coin is locked to.
    let submitted = req.source.clone().unwrap_or_default();
    let (s2, o3, l3, f3) = (submitted.clone(), owner.clone(), lid.clone(), req.fee_bps);
    let sub_redeem = match tokio::task::spawn_blocking(move || compile_submitted(&s2, &o3, &l3, f3))
        .await
        .unwrap_or_else(|_| Err("compile task failed".into()))
    {
        Ok(r) => r,
        Err(e) => return fail(e),
    };
    if p2sh_spk(&sub_redeem) != p2sh_spk(&l0) {
        return fail(format!("Source not verified: it compiles to lock {} but an event listing coin with these values is locked to {}. Nothing was listed.", hex::encode(p2sh_spk(&sub_redeem)), hex::encode(p2sh_spk(&l0))));
    }
    let expect_cid = covenant_genesis_id(
        &ftx,
        req.funding_outpoint_index,
        &[(0, LISTING_VALUE, p2sh_spk(&l0))],
    );
    // The coin on Kaspa must be locked to blake2b(compiled submitted source).
    let (addr, cid) = match ct::check_coin(chain, &sub_redeem, &gtx, 0, LISTING_VALUE).await {
        Ok(x) => x,
        Err((_, e)) => return fail(format!("Source not verified on chain: {e}")),
    };
    let proof = format!(
        "compiled on silverc {} to lock {} and found unspent at {} in {}:0 with covenant id {}",
        crate::event_templates::PIN,
        hex::encode(p2sh_spk(&sub_redeem)),
        addr,
        gtx,
        cid
    );
    if cid != expect_cid {
        return fail("That listing coin carries another covenant id than its genesis would give.");
    }
    let (k2, o2, l2, c2, g2, t2) = (
        req.kind.clone(),
        owner.clone(),
        lid.clone(),
        cid.clone(),
        gtx.clone(),
        title.clone(),
    );
    let lv = match tokio::task::spawn_blocking(move || {
        listing_value(
            &k2,
            &o2,
            &l2,
            req.fee_bps,
            (&c2, &g2),
            t2.as_deref(),
            (l0, l1, entries),
        )
    })
    .await
    .unwrap_or_else(|_| Err("compile task failed".into()))
    {
        Ok(v) => v,
        Err(e) => return fail(e),
    };
    if ensure(&db).await.is_err() {
        return fail("Listing storage is unavailable.");
    }
    match commit_listing(&db, &req, &lv, &submitted, &p2sh_spk(&sub_redeem), &proof).await {
        Ok(true) => {}
        Ok(false) => {
            return (
                StatusCode::CONFLICT,
                Json(json!({
                    "success": false, "error": "A different listing or source is already registered for this coin. Refresh its details."
                })),
            )
        }
        Err(_) => {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({
                    "success": false, "error": "Could not confirm listing storage. Check its ID before retrying."
                })),
            )
        }
    }
    let l = listing_from(&lv);
    (
        StatusCode::OK,
        Json(
            json!({"success": true, "listing": l.as_ref().map(|l| listing_json(&req.kind, l, "open")), "listing_id_hex": lid, "listing_cid_hex": cid}),
        ),
    )
}

#[derive(Deserialize, Debug, Clone)]
pub struct CloseIn {
    pub kind: String,
    pub listing_id_hex: String,
}

/// Unsigned EventListing.close: input 0 the open listing, output 0 the closed
/// listing with the same value. The creator's wallet adds a fee input and change.
async fn close_prepare(
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Json(req): Json<CloseIn>,
) -> Reply {
    let Some(l) = listing_for(&req.kind, Some(&req.listing_id_hex)) else {
        return fail("No event with that listing id.");
    };
    let (Some(cid), Some(l1h), Some(l0h)) = (
        &l.listing_cid,
        &l.listing_closed_redeem_hex,
        &l.listing_open_redeem_hex,
    ) else {
        return fail("This event has no listing coin (legacy event).");
    };
    let chain = NodeChain(client);
    let coin = match listing_coin(&chain, &l, false).await {
        Ok(Some(c)) => c,
        Ok(None) => {
            return fail("The listing coin is not open (already closed, or not visible yet).")
        }
        Err(e) => return fail(e),
    };
    let l0 = hex::decode(l0h).unwrap_or_default();
    let l1 = hex::decode(l1h).unwrap_or_default();
    let tag = match tag_of(&l.listing_entries, "close") {
        Ok(t) => t,
        Err(e) => return fail(e),
    };
    let mut w = vec![0x41];
    w.extend_from_slice(&[0u8; 65]);
    w.push(0x04);
    w.extend_from_slice(&tag);
    let mut ss = w.clone();
    ct::push(&mut ss, &l0);
    (
        StatusCode::OK,
        Json(json!({
            "success": true, "signed": false, "submit": false, "kind": "event_listing", "entry": "close", "tx_version": 1, "lock_time": 0, "keyless": false,
            "signer_pk": l.owner_pk_hex, "listing_id_hex": l.listing_id_hex,
            "inputs": [{"previous_outpoint": {"transaction_id": coin.0, "index": coin.1}, "value_sompi": coin.2, "redeem_hex": l0h, "witness_hex": hex::encode(&w), "signature_script_hex": hex::encode(&ss),
                "sequence": 0, "covenant_id": cid, "sig_slots": [{"param": "owner_sig", "kind": "schnorr_sighash_all", "witness_offset": 1, "signer": l.owner_pk_hex}], "compute_budget": CLOSE_BUDGET}],
            "outputs": [{"value_sompi": coin.2 + if v9_of(&l).is_some() { 1 } else { 0 }, "script_public_key_hex": hex::encode(p2sh_spk(&l1)), "redeem_hex": l1h, "covenant": {"authorizing_input": 0, "covenant_id": cid}}],
            "funding_input_needed": true, "funding_input_compute_budget": crate::toccata_oracle::P2PK_COMPUTE_BUDGET,
            "funding_note": if v9_of(&l).is_some() { "The closed listing holds one sompi more (odd marks it closed on Kaspa); the creator's wallet adds one fee coin and takes change." } else { "The listing keeps its value; the creator's wallet adds one fee coin and takes change." },
            "note": "Closes the event on Kaspa: no game can be created with this listing after this, and it never reopens. Then the fee vault can pay out 100 percent.",
        })),
    )
}

/// The closed listing coin input and successor for a vault 100 percent withdraw (attest, keyless).
pub async fn attest_for(
    chain: &dyn ChessChain,
    l: &Listing,
    input_index: usize,
) -> Result<(Value, Value), String> {
    let (Some(cid), Some(l1h)) = (&l.listing_cid, &l.listing_closed_redeem_hex) else {
        return Err("legacy".into());
    };
    let Some((tx, idx, value)) = listing_coin(chain, l, true).await? else {
        return Err("Close the event first: the 100 percent withdraw needs the event's closed listing coin on Kaspa.".into());
    };
    let l1 = hex::decode(l1h).map_err(|_| "listing redeem")?;
    let mut w = vec![0x04];
    w.extend_from_slice(&tag_of(&l.listing_entries, "attest")?);
    let mut ss = w.clone();
    ct::push(&mut ss, &l1);
    Ok((
        json!({"previous_outpoint": {"transaction_id": tx, "index": idx}, "value_sompi": value, "redeem_hex": l1h, "witness_hex": hex::encode(&w), "signature_script_hex": hex::encode(&ss), "sequence": 0, "covenant_id": cid, "sig_slots": [], "compute_budget": ATTEST_BUDGET}),
        json!({"value_sompi": value, "script_public_key_hex": hex::encode(p2sh_spk(&l1)), "redeem_hex": l1h, "covenant": {"authorizing_input": input_index, "covenant_id": cid}}),
    ))
}

async fn source_get(
    Extension(db): Extension<Db>,
    axum::extract::Path(lid): axum::extract::Path<String>,
) -> Reply {
    let Some(lid) = hex32(&lid) else {
        return fail("The listing id is 32 bytes of hex.");
    };
    let Some((kind, l)) = all_listings()
        .into_iter()
        .find(|(_, l)| l.listing_id_hex == lid)
    else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({"success": false, "error": "No event with that listing id."})),
        );
    };
    if ensure(&db).await.is_err() {
        return fail("Source storage is unavailable.");
    }
    let row: Option<(String, String, String, String, String, String)> = sqlx::query_as("SELECT source, source_sha256, compiler_sha256, script_public_key_hex, proof, verified_at::text FROM app.event_listing_sources WHERE listing_id=$1")
        .bind(&lid).fetch_optional(&db).await.ok().flatten();
    let base = json!({"success": true, "listing_id_hex": lid, "kind": kind, "house": l.house, "owner_pk_hex": l.owner_pk_hex, "fee_bps": l.fee_bps, "title": l.title,
        "listing_cid_hex": l.listing_cid, "listing_open_redeem_hex": l.listing_open_redeem_hex, "constructor": {"owner": l.owner_pk_hex, "listing_id": lid, "fee_bps": l.fee_bps, "closed": 0}});
    let mut v = base;
    match row {
        Some((src, sha, comp, spk, proof, at)) => {
            v["verified"] = json!(true);
            v["source"] = json!(src);
            v["source_sha256"] = json!(sha);
            v["compiler_sha256"] = json!(comp);
            v["script_public_key_hex"] = json!(spk);
            v["proof"] = json!(proof);
            v["verified_at"] = json!(at);
        }
        None => {
            v["verified"] = json!(false);
            v["note"] = json!(if l.house {
                "This event's code is the pinned source in the event registry."
            } else {
                "No source was verified for this event yet."
            });
        }
    }
    (StatusCode::OK, Json(v))
}

#[derive(Deserialize)]
pub struct SourceIn {
    pub source: String,
}

/// Attach a source to a listing registered before the gate: it must compile to the open listing
/// script that was proven on Kaspa at registration (its genesis output 0).
async fn source_post(
    Extension(db): Extension<Db>,
    axum::extract::Path(lid): axum::extract::Path<String>,
    Json(req): Json<SourceIn>,
) -> Reply {
    let Some(lid) = hex32(&lid) else {
        return fail("The listing id is 32 bytes of hex.");
    };
    let Some((_, l)) = all_listings()
        .into_iter()
        .find(|(_, l)| l.listing_id_hex == lid && !l.house)
    else {
        return fail("No third party event with that listing id.");
    };
    let Some(l0h) = l.listing_open_redeem_hex.clone() else {
        return fail("This event has no listing coin.");
    };
    let (src, o, id, f) = (
        req.source.clone(),
        l.owner_pk_hex.clone(),
        lid.clone(),
        l.fee_bps,
    );
    let red = match tokio::task::spawn_blocking(move || compile_submitted(&src, &o, &id, f))
        .await
        .unwrap_or_else(|_| Err("compile task failed".into()))
    {
        Ok(r) => r,
        Err(e) => return fail(e),
    };
    let want = p2sh_spk(&hex::decode(&l0h).unwrap_or_default());
    if p2sh_spk(&red) != want {
        return fail(format!("Source not verified: it compiles to lock {} but this event's listing coin is locked to {}.", hex::encode(p2sh_spk(&red)), hex::encode(&want)));
    }
    let gen = l.listing_cid.clone().unwrap_or_default();
    let proof = format!("compiled on silverc {} to lock {}, the lock of this event's listing coin (covenant id {}) proven on Kaspa at registration", crate::event_templates::PIN, hex::encode(&want), gen);
    if ensure(&db).await.is_err() {
        return fail("Source storage is unavailable.");
    }
    let _writer = WRITES.lock().await;
    let Ok(mut conn) = db.acquire().await else {
        return fail("Source storage is unavailable.");
    };
    match store_source(&mut conn, &lid, &req.source, &want, &proof, true).await {
        Ok(Some(sha)) => {
            CATALOG
                .write()
                .unwrap_or_else(|e| e.into_inner())
                .sources
                .insert(lid, sha.clone());
            (
                StatusCode::OK,
                Json(
                    json!({"success": true, "verified": true, "source_sha256": sha, "proof": proof}),
                ),
            )
        }
        _ => fail("Source storage is unavailable."),
    }
}

pub fn routes() -> Router {
    Router::new()
        .route("/events/listings", get(list_handler))
        .route("/events/publish/prepare", post(publish_prepare))
        .route("/events/publish/register", post(publish_register))
        .route("/events/listing/prepare-close", post(close_prepare))
        .route(
            "/events/listing/:lid/source",
            get(source_get).post(source_post),
        )
}

#[allow(dead_code)]
pub fn _unused(_: Map<String, Value>) {}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn targeted_lookup_includes_the_house_and_preserves_owner_restrictions() {
        let mut catalog = Catalog {
            rows: vec![],
            sources: Default::default(),
        };
        let row = |id: &str, house: bool| {
            json!({
                "vault_redeem_hex":"51", "vault_hash_hex":crate::compiler::blake2b256_hex(&[0x51]),
                "fee_bps":150, "owner_pk_hex":id, "house":house, "listing_id_hex":id
            })
        };
        for (kind, id, house) in [
            ("game", "a", true),
            ("game", "b", false),
            ("other", "c", true),
            ("game", "d", false),
        ] {
            catalog.committed(kind, id, &row(id, house), "sha".into());
        }
        catalog.committed("game", "b", &row("b", false), "verified".into());
        assert_eq!(catalog.rows.len(), 4);
        assert_eq!(catalog.sources["b"], "verified");
        let mut found = vec![];
        catalog.extend_matches(&mut found, "game", |v| v["listing_id_hex"] == "b");
        assert_eq!(found.len(), 2);
        let owners = owner_keys(&found);
        assert!(original_ok(&owners, &found[0], false));
        assert!(!original_ok(&owners, &found[1], false));
    }

    #[sqlx::test(migrations = false)]
    async fn incompatible_source_rolls_back_the_listing(db: sqlx::PgPool) {
        sqlx::query("CREATE SCHEMA IF NOT EXISTS app")
            .execute(&db)
            .await
            .unwrap();
        sqlx::raw_sql(DDL).execute(&db).await.unwrap();
        sqlx::query("INSERT INTO app.event_listing_sources VALUES ('fixture', 'old', 'prior', 'compiler', '51', 'original', now())")
            .execute(&db).await.unwrap();
        let req = RegisterIn {
            kind: "synthetic".into(),
            fee_bps: 150,
            owner_pk_hex: "owner".into(),
            listing_id_hex: "fixture".into(),
            genesis_tx_id: "genesis".into(),
            funding_outpoint_hex: String::new(),
            funding_outpoint_index: 0,
            title: None,
            source: None,
        };
        let value = json!({"listing_id_hex":"fixture","listing_cid_hex":"cid","owner_pk_hex":"owner",
            "listing_genesis":{"transaction_id":"genesis"}});
        assert!(
            !commit_listing(&db, &req, &value, "different", &[0x51], "new proof")
                .await
                .unwrap()
        );
        let count: i64 = sqlx::query_scalar("SELECT count(*) FROM app.event_listings")
            .fetch_one(&db)
            .await
            .unwrap();
        let proof: String = sqlx::query_scalar("SELECT proof FROM app.event_listing_sources")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(count, 0);
        assert_eq!(proof, "original");
    }

    /// The house tic_match listing genesis Kaspa mainnet accepted (tx c0963a92...).
    #[test]
    fn event_listings_genesis_cid_matches_mainnet() {
        let spk =
            hex::decode("aa20f9a7544bb5862b6e40c305b2983d5f737818399fabf232530346e0efd2de7bf587")
                .unwrap();
        let cid = covenant_genesis_id(
            "696bd24e753b5e1912a91df480df248448fdbb048ade185787858fd6dec39182",
            1,
            &[(0, 20_000_000, spk)],
        );
        assert_eq!(
            cid,
            "488033127723cc5b5d273ec0732440ea095396114706ce1c863dcd778d35b3a9"
        );
    }
    #[test]
    fn event_listings_publish_id_binds_kind_owner_and_coin() {
        let a = publish_id("tic_match", "aa", "bb", 0);
        assert_ne!(a, publish_id("connect4", "aa", "bb", 0));
        assert_ne!(a, publish_id("tic_match", "ab", "bb", 0));
        assert_ne!(a, publish_id("tic_match", "aa", "bb", 1));
    }
    #[test]
    fn event_listings_publish_fee_range() {
        let mut r = PublishIn {
            kind: "tic_match".into(),
            owner_pk_hex: "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798".into(),
            fee_bps: 99,
            title: None,
            funding: Some(FundIn {
                outpoint_hex: "11".repeat(32),
                outpoint_index: 0,
                input_amount: 100_000_000,
            }),
        };
        assert!(build_publish(&r).is_err());
        r.fee_bps = 201;
        assert!(build_publish(&r).is_err());
        r.kind = "guess_cent".into();
        r.fee_bps = 150;
        assert!(build_publish(&r).is_err(), "guess_cent is legacy only");
    }

    #[test]
    fn listing_tvl_requires_a_complete_read_for_the_matching_kind() {
        let mut listing = json!({"kind":"chess:11","house":true});
        let mut good =
            json!({"kind":"chess","template_hash":"11","instances":{"active":[],"waiting":[]}});
        let mut bad = good.clone();
        bad["instances_error"] = json!("unavailable");
        for templates in [vec![], vec![bad.clone()], vec![good.clone(), bad.clone()]] {
            stamp_listing_tvl(&mut listing, &templates);
            assert_eq!(listing.get("tvl_sompi"), Some(&Value::Null));
            assert_eq!(listing.get("tvl_kas"), Some(&Value::Null));
        }
        bad["template_hash"] = json!("22");
        stamp_listing_tvl(&mut listing, &[good.clone(), bad]);
        assert_eq!(listing["tvl_sompi"], 0);
        good["instances"]["active"] =
            json!([{"current_coin":{"unspent":null,"value_sompi":123_456_789}}]);
        stamp_listing_tvl(&mut listing, &[good]);
        assert_eq!(listing.get("tvl_sompi"), Some(&Value::Null));
    }

    #[test]
    fn listing_tvl_matches_vault_then_house_legacy_fallback() {
        let legacy_vault: Vec<u8> = (0u8..32).collect();
        let templates = vec![json!({
            "kind": "price_event",
            "instances": {
                "active": [
                    {"current_coin": {"value_sompi": 20_000_000u64, "unspent": true}, "ctor_values": {"init_fee_vault": legacy_vault}, "legacy": false},
                    {"current_coin": {"value_sompi": 40_000_000u64, "unspent": true}, "ctor_values": {}, "legacy": false}
                ],
                "waiting": [
                    {"current_coin": {"value_sompi": 10_000_000u64, "unspent": true}, "legacy": true}
                ],
                "finished": [
                    {"current_coin": {"value_sompi": 99_000_000u64, "unspent": true}, "legacy": false}
                ]
            }
        })];
        let open = json!({"kind": "price_event", "vault_hash_hex": "aa".repeat(32), "legacy": false, "house": true});
        let legacy = json!({"kind": "price_event", "vault_hash_hex": hex::encode(&(0u8..32).collect::<Vec<_>>()), "legacy": true, "house": true});
        let third = json!({"kind": "price_event", "vault_hash_hex": "bb".repeat(32), "legacy": false, "house": false});
        assert_eq!(tvl_sompi_for_listing(&open, &templates), Some(40_000_000));
        assert_eq!(
            tvl_sompi_for_listing(&legacy, &templates),
            Some(20_000_000 + 10_000_000)
        );
        assert_eq!(tvl_sompi_for_listing(&third, &templates), Some(0));
        let mut stamped = open.clone();
        stamp_listing_tvl(&mut stamped, &templates);
        assert_eq!(stamped["tvl_sompi"], 40_000_000);
        assert_eq!(stamped["tvl_kas"], 0.4);
    }

    #[test]
    fn listing_tvl_spent_coins_and_foreign_vaults_do_not_count() {
        let vault: Vec<u8> = (0u8..32).collect();
        let templates = vec![json!({
            "kind": "raffle",
            "instances": {
                "active": [
                    {"current_coin": {"value_sompi": 50_000_000u64, "unspent": false}, "ctor_values": {"init_fee_vault": vault.clone()}},
                    {"current_coin": {"value_sompi": 80_000_000u64, "unspent": true}, "ctor_values": {"init_fee_vault": (1u8..33).collect::<Vec<u8>>()}}
                ],
                "waiting": []
            }
        })];
        let listing = json!({"kind": "raffle", "vault_hash_hex": hex::encode(&vault), "legacy": true, "house": true});
        assert_eq!(tvl_sompi_for_listing(&listing, &templates), Some(0));
    }

    #[test]
    fn listing_tvl_chess_matches_template_hash() {
        let templates = vec![
            json!({
                "kind": "chess",
                "template_hash": "b243b4a07ff494c8e58c340c18000b03f4c8d03fbede88d6a139841ab8cb9b56",
                "instances": {"active": [{"current_coin": {"value_sompi": 30_000_000u64, "unspent": true}, "legacy": false}], "waiting": []}
            }),
            json!({
                "kind": "chess",
                "template_hash": "2d35721e36486497ef6891b5ca9676e8b9f57091b509673106bc4f50c335788a",
                "instances": {"active": [{"current_coin": {"value_sompi": 90_000_000u64, "unspent": true}, "legacy": false}], "waiting": []}
            }),
        ];
        let a = json!({"kind": "chess:b243b4a07ff494c8e58c340c18000b03f4c8d03fbede88d6a139841ab8cb9b56", "vault_hash_hex": "00".repeat(32), "legacy": false, "house": true});
        let b = json!({"kind": "chess:2d35721e36486497ef6891b5ca9676e8b9f57091b509673106bc4f50c335788a", "vault_hash_hex": "00".repeat(32), "legacy": false, "house": true});
        assert_eq!(tvl_sompi_for_listing(&a, &templates), Some(30_000_000));
        assert_eq!(tvl_sompi_for_listing(&b, &templates), Some(90_000_000));
    }
}

#[cfg(test)]
mod gate_tests {
    use super::*;
    const OWNER: &str = "1b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078f";
    const LID: &str = "43a2dac6e2b1d5bb4bd3b8f5c8c8e8c1c3b1a3f7e6d5c4b3a291817161514131";
    fn genuine() -> String {
        let (p, _) = source("event_listing").unwrap();
        std::fs::read_to_string(p).unwrap()
    }
    fn ready() -> bool {
        std::env::var("COVEX_EVENT_TEMPLATE_REGISTRY").is_ok()
            && std::env::var("SILVERC_PATH").is_ok()
    }
    #[test]
    fn gate_genuine_source_matches_lock() {
        if !ready() {
            return;
        }
        let (l0, _, _) = compile_listing(OWNER, LID, 150).unwrap();
        let sub = compile_submitted(&genuine(), OWNER, LID, 150).unwrap();
        assert_eq!(p2sh_spk(&sub), p2sh_spk(&l0));
    }
    #[test]
    fn gate_forged_source_refused() {
        if !ready() {
            return;
        }
        let (l0, _, _) = compile_listing(OWNER, LID, 150).unwrap();
        // forged: the owner signature check on close is removed; it still compiles but locks elsewhere
        let forged = genuine().replacen(
            "require(checkSig(owner_sig, pubkey(owner_pk)));",
            "require(phase == 0);",
            1,
        );
        assert_ne!(forged, genuine());
        let sub =
            compile_submitted(&forged, OWNER, LID, 150).expect("forged source still compiles");
        assert_ne!(
            p2sh_spk(&sub),
            p2sh_spk(&l0),
            "a forged source must not give the listing lock"
        );
    }
    #[test]
    fn gate_mismatched_source_refused() {
        if !ready() {
            return;
        }
        let (l0, _, _) = compile_listing(OWNER, LID, 150).unwrap();
        // another contract's source (the fee vault) cannot stand in for the listing source
        let (vp, _) = source("listing_vault").unwrap();
        let other = std::fs::read_to_string(vp).unwrap();
        match compile_submitted(&other, OWNER, LID, 150) {
            Err(_) => {}
            Ok(r) => assert_ne!(p2sh_spk(&r), p2sh_spk(&l0)),
        }
        // the genuine source with another fee than the one listed gives another lock
        let sub = compile_submitted(&genuine(), OWNER, LID, 200).unwrap();
        assert_ne!(p2sh_spk(&sub), p2sh_spk(&l0));
        assert!(compile_submitted("", OWNER, LID, 150).is_err());
        assert!(compile_submitted(&"x".repeat(MAX_SOURCE + 1), OWNER, LID, 150).is_err());
    }
}

#[cfg(test)]
mod original_creator_tests {
    use super::*;
    fn l(owner: &str, house: bool, legacy: bool) -> Listing {
        Listing {
            owner_pk_hex: owner.into(),
            listing_id_hex: "00".into(),
            fee_bps: 200,
            vault: crate::covex_games::Vault {
                hash: [0u8; 32],
                owner_pk_hex: owner.into(),
                redeem_hex: String::new(),
            },
            entries: serde_json::Value::Null,
            house,
            listing_cid: None,
            listing_open_redeem_hex: None,
            listing_closed_redeem_hex: None,
            listing_entries: serde_json::Value::Null,
            title: None,
            legacy,
        }
    }
    #[test]
    fn republisher_listing_is_refused_for_existing_events() {
        let orig = vec!["aa".to_string()];
        assert!(original_ok(&orig, &l("bb", true, false), false));
        assert!(original_ok(&orig, &l("AA", false, false), false));
        assert!(!original_ok(&orig, &l("cc", false, false), false));
        assert!(!original_ok(&orig, &l("cc", false, true), false));
        assert!(original_ok(&orig, &l("cc", false, true), true));
        assert!(original_ok(&[], &l("cc", false, false), false));
        assert!(
            !REPUBLISH_REFUSED.contains('-')
                && !REPUBLISH_REFUSED.to_lowercase().contains("template")
        );
    }
}

#[cfg(test)]
mod v9_tests {
    use super::*;
    #[test]
    fn push_int_matches_silverscript_abi() {
        let mut v = vec![];
        for n in [0i64, 1, 16, 17, 100, 150, 255, 256, 603_036_000, -1, -5] {
            push_int(&mut v, n);
        }
        assert_eq!(
            hex::encode(&v),
            "0051600111016402960002ff00020001046099f1234f0185"
        );
    }
    /// Cross check with the SilverScript ABI encoder (covex_sig) on a real tic_match game redeem.
    #[test]
    fn spawn_args_match_silverscript_abi_vector() {
        let Ok(p) = std::env::var("COVEX_V9_VECTOR") else {
            return;
        };
        let v: Value = serde_json::from_slice(&std::fs::read(p).unwrap()).unwrap();
        let redeem = hex::decode(v["game_redeem_hex"].as_str().unwrap()).unwrap();
        let mut a = v9_spawn_args(&redeem, 22, &[2, 19]).unwrap();
        a.push(0x04);
        a.extend_from_slice(&hex::decode(v["tag_hex"].as_str().unwrap()).unwrap());
        assert_eq!(hex::encode(&a), v["args_hex"].as_str().unwrap());
    }
    #[test]
    fn chess_registry_listing_is_found_by_id() {
        let v = json!({"tables": [
            {"template_hash": "aa", "fee": {"listing": {"listing_id_hex": "11", "v": 8}}},
            {"template_hash": "bb", "fee": {"listing": {"listing_id_hex": "22", "v": 9, "spawn": {"fields": 7, "skip": [3, 4]}}}},
            {"template_hash": "cc"}
        ]});
        let j = chess_listing_json(&v, "22").unwrap();
        assert_eq!(j.pointer("/spawn/fields").and_then(Value::as_u64), Some(7));
        assert!(chess_listing_json(&v, "33").is_none());
    }
    /// The chess opening state (opener_pk, commit, deposit, fee_bps, owner_pk, joiner_pk, salt):
    /// the v9 spawn args drop fee_bps and owner_pk (fields 3 and 4) and end with the game code.
    #[test]
    fn chess_spawn_args_skip_fee_and_vault() {
        let mut r = vec![0x6b];
        r.push(0x20);
        r.extend_from_slice(&[0x01; 32]);
        r.push(0x20);
        r.extend_from_slice(&[0x02; 32]);
        r.push(0x08);
        r.extend_from_slice(&50_000_000i64.to_le_bytes());
        r.push(0x08);
        r.extend_from_slice(&200i64.to_le_bytes());
        r.push(0x20);
        r.extend_from_slice(&[0x05; 32]);
        r.push(0x20);
        r.extend_from_slice(&[0x00; 32]);
        r.push(0x20);
        r.extend_from_slice(&[0x00; 32]);
        r.extend_from_slice(&[0x51]);
        let a = v9_spawn_args(&r, 7, &[3, 4]).unwrap();
        let mut want = vec![0x00, 0x20];
        want.extend_from_slice(&[0x01; 32]);
        want.push(0x20);
        want.extend_from_slice(&[0x02; 32]);
        want.extend_from_slice(&[0x04, 0x80, 0xf0, 0xfa, 0x02]);
        want.push(0x20);
        want.extend_from_slice(&[0x00; 32]);
        want.push(0x20);
        want.extend_from_slice(&[0x00; 32]);
        want.extend_from_slice(&[0x01, 0x51]);
        assert_eq!(hex::encode(&a), hex::encode(&want));
        assert!(!hex::encode(&a).contains(&"05".repeat(32)));
    }
    #[test]
    fn spawn_args_skip_fee_fields_and_end_with_code() {
        // state: int 150, bytes32 aa.., int 7; code 0x51 0x52
        let mut r = vec![0x6b, 0x08];
        r.extend_from_slice(&150i64.to_le_bytes());
        r.push(0x20);
        r.extend_from_slice(&[0xaa; 32]);
        r.push(0x08);
        r.extend_from_slice(&7i64.to_le_bytes());
        r.extend_from_slice(&[0x51, 0x52]);
        let a = v9_spawn_args(&r, 3, &[0, 1]).unwrap();
        assert_eq!(hex::encode(&a), "0057025152");
    }
}
