//! CH7 and CH8: games opened from a deployed chess table, and games listed by table.
//!
//! A table is the adapted chess family (contracts-next/chess) compiled once on the
//! pinned silverc with its clock as a code constant. Its id is the template hash of
//! its ChessOpen contract. The operator writes the compiled family into a read-only
//! registry file (default /srv/covex/chess-tables/registry.json, built by
//! build-registry.py). This module never compiles, never signs, never submits and
//! never holds a key.
//!
//! Routes:
//! - GET  /chess/tables                                   table summaries
//! - GET  /chess/table/:template_hash                     one table, with templates and entries
//! - POST /chess/table/:template_hash/prepare-open        genesis plan for a new game (no submit)
//! - POST /chess/table/:template_hash/games               record a game whose opening coin is on chain
//! - POST /chess/table/:template_hash/games/:tx/observe   record the current coin of a game
//! - GET  /chess/table/:template_hash/games               games of the table, newest first, paged, no totals
//!
//! Every recorded fact is checked against the node first: the opening coin (or the
//! current coin) must be unspent at the address of the given redeem, with the right
//! value and the game's covenant id. Nothing a caller says is stored unchecked.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use axum::extract::{Path, Query};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use kaspa_wrpc_client::KaspaRpcClient;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::chain_reads::is_hex32;
#[cfg(test)]
pub use crate::chain_reads::Utxo;
// Preserve the existing imports for table, game and historical claim readers.
pub use crate::chain_reads::{
    p2sh_address, parse_covenant_lines, BoxFut, ChainRead as ChessChain, NodeChain,
};
use crate::db::Db;

pub const DEFAULT_REGISTRY: &str = "/srv/covex/chess-tables/registry.json";
const OPEN_STATE_LEN: usize = 51;
/// O-03 fee tables (schema 2): the opening state also carries fee_bps (push8) and owner_pk (push32).
const OPEN_STATE_LEN_FEE: usize = 51 + 9 + 33;
/// Batch v5 seat opening: opener_pk, commit, deposit, fee_bps, owner_pk, joiner_pk, salt.
const OPEN_STATE_LEN_SEAT: usize = 33 + 33 + 9 + 9 + 33 + 33 + 33;
/// Opener colour stored for a seat table game: drawn on chain at reveal.
pub const COLOR_DRAWN: i64 = 2;
/// Network fee a keyless reveal or forfeit may take from the seated coin (script cap 0.05 KAS).
pub const SEAT_FEE_CAP: u64 = 5_000_000;
pub const FEE_BPS_DEFAULT: i64 = 200;
pub const FEE_BPS_MAX: i64 = 5000;
pub const FEE_CAP_SOMPI: u64 = 5_000_000;
const CANCEL_FEE_CAP: u64 = 2_000_000;
/// Below this a single output is refused by the node's storage mass rule (KIP-9);
/// shown as a warning only, never a cap.
const MASS_FLOOR_SOMPI: u64 = 20_000_000;
const PAGE_DEFAULT: i64 = 20;
const PAGE_MAX: i64 = 50;

// ── Registry ────────────────────────────────────────────────────────────────────

#[derive(Clone, Debug)]
pub struct Template {
    pub role: String,
    pub template_hash: String,
    pub prefix: Vec<u8>,
    pub suffix: Vec<u8>,
    pub state_len: usize,
    pub fields: Vec<(String, Field)>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Field {
    Bytes(usize),
    Int,
}

#[derive(Clone, Debug)]
pub struct Table {
    pub name: String,
    pub clock_initial: i64,
    pub template_hash: String,
    pub listed: bool,
    pub open: Template,
    pub mux: Template,
    pub routes: Vec<Template>,
    pub route_templates: Vec<u8>,
    /// Some when the opening carries the O-03 listed fee (schema 2 tables).
    pub fee: Option<FeeRule>,
    /// Batch v5: colours are drawn on chain. The opening carries a commit,
    /// join seats the joiner with a salt in the same contract, reveal or forfeit starts the router.
    pub seat: bool,
    pub raw: Value,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FeeRule {
    pub default_bps: i64,
    /// The x only key that may run owner_claim. Set by the operator in the registry; a
    /// public key, never a secret. None means no game can be opened with a fee above 0.
    pub owner_pk: Option<[u8; 32]>,
}

#[derive(Clone, Debug)]
pub struct Registry {
    pub tables: Vec<Table>,
    pub compiler_sha256: String,
}

impl Registry {
    #[cfg(test)]
    pub fn table(&self, hash: &str) -> Option<&Table> {
        let hash = hash.trim().to_ascii_lowercase();
        self.tables.iter().find(|t| t.template_hash == hash)
    }
}

fn hex_field(v: &Value, key: &str) -> Result<Vec<u8>, String> {
    let s = v
        .get(key)
        .and_then(Value::as_str)
        .ok_or(format!("registry: {key} missing"))?;
    hex::decode(s).map_err(|_| format!("registry: {key} is not hex"))
}

pub(crate) fn parse_template(v: &Value, role: &str) -> Result<Template, String> {
    let template_hash = v
        .get("template_hash")
        .and_then(Value::as_str)
        .filter(|s| is_hex32(s))
        .ok_or(format!("registry: {role} template_hash"))?
        .to_ascii_lowercase();
    let prefix = hex_field(v, "prefix_hex")?;
    let suffix = hex_field(v, "suffix_hex")?;
    if prefix.is_empty() || suffix.is_empty() {
        return Err(format!("registry: {role} template parts are empty"));
    }
    let state_len = v
        .get("state_len")
        .and_then(Value::as_u64)
        .ok_or(format!("registry: {role} state_len"))? as usize;
    let mut fields = Vec::new();
    for f in v
        .get("state_fields")
        .and_then(Value::as_array)
        .ok_or(format!("registry: {role} state_fields"))?
    {
        let name = f
            .get("name")
            .and_then(Value::as_str)
            .ok_or("registry: field name")?
            .to_string();
        let kind = f
            .pointer("/type/kind")
            .and_then(Value::as_str)
            .unwrap_or("");
        let field = match kind {
            "int" => Field::Int,
            "fixed_bytes" => Field::Bytes(
                f.pointer("/type/len")
                    .and_then(Value::as_u64)
                    .ok_or("registry: field len")? as usize,
            ),
            other => return Err(format!("registry: {role} field {name} has kind {other}")),
        };
        fields.push((name, field));
    }
    let encoded: usize = fields.iter().map(|(_, f)| encoded_len(f)).sum();
    if encoded != state_len {
        return Err(format!(
            "registry: {role} state fields encode to {encoded} bytes, not {state_len}"
        ));
    }
    Ok(Template {
        role: role.to_string(),
        template_hash,
        prefix,
        suffix,
        state_len,
        fields,
    })
}

pub fn parse_registry(v: &Value) -> Result<Registry, String> {
    let schema = v.get("schema").and_then(Value::as_str).unwrap_or("");
    if schema != "covex-chess-table-registry/1"
        && schema != "covex-chess-table-registry/2"
        && schema != "covex-chess-table-registry/3"
    {
        return Err("registry: unknown schema".into());
    }
    let compiler_sha256 = v
        .pointer("/compiler/silverc_sha256")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if !compiler_sha256.starts_with("1548bbdd") {
        return Err("registry: not compiled on the pinned silverc 1548bbdd".into());
    }
    let mut tables = Vec::new();
    for t in v
        .get("tables")
        .and_then(Value::as_array)
        .ok_or("registry: tables")?
    {
        let name = t
            .get("name")
            .and_then(Value::as_str)
            .ok_or("registry: table name")?
            .to_string();
        let clock_initial = t
            .get("clock_initial")
            .and_then(Value::as_i64)
            .filter(|c| *c > 0)
            .ok_or("registry: clock_initial")?;
        let open = parse_template(t.get("open").ok_or("registry: open")?, "opening")?;
        let fee_fields = [
            ("fee_bps".to_string(), Field::Int),
            ("owner_pk".to_string(), Field::Bytes(32)),
        ];
        let seat_fields = [
            ("opener_pk".to_string(), Field::Bytes(32)),
            ("commit".to_string(), Field::Bytes(32)),
            ("deposit".to_string(), Field::Int),
            ("fee_bps".to_string(), Field::Int),
            ("owner_pk".to_string(), Field::Bytes(32)),
            ("joiner_pk".to_string(), Field::Bytes(32)),
            ("salt".to_string(), Field::Bytes(32)),
        ];
        let seat = open.state_len == OPEN_STATE_LEN_SEAT && open.fields[..] == seat_fields[..];
        let fee = if seat
            || (open.state_len == OPEN_STATE_LEN_FEE
                && open.fields.len() == 5
                && open.fields[3..] == fee_fields[..])
        {
            let f = t.get("fee").cloned().unwrap_or(Value::Null);
            let default_bps = f
                .get("default_bps")
                .and_then(Value::as_i64)
                .unwrap_or(FEE_BPS_DEFAULT);
            if !(0..=FEE_BPS_MAX).contains(&default_bps) {
                return Err("registry: fee default_bps must be 0 to 5000".into());
            }
            let owner_pk = match f
                .get("owner_pk_hex")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                None => None,
                Some(h) => {
                    let b: [u8; 32] = hex::decode(h)
                        .ok()
                        .and_then(|b| b.try_into().ok())
                        .ok_or("registry: fee owner_pk_hex must be 32 bytes")?;
                    if secp256k1::XOnlyPublicKey::from_slice(&b).is_err() {
                        return Err("registry: fee owner_pk_hex is not an x only public key".into());
                    }
                    Some(b)
                }
            };
            Some(FeeRule {
                default_bps,
                owner_pk,
            })
        } else if open.state_len == OPEN_STATE_LEN && open.fields.len() == 3 {
            None
        } else {
            return Err("registry: the opening state must be 51 bytes, or 93 bytes with fee_bps and owner_pk".into());
        };
        let template_hash = t
            .get("template_hash")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase();
        if template_hash != open.template_hash {
            return Err("registry: table id is not the opening template hash".into());
        }
        let mux = parse_template(t.get("mux").ok_or("registry: mux")?, "router")?;
        let mut routes = Vec::new();
        for (i, r) in t
            .get("routes")
            .and_then(Value::as_array)
            .ok_or("registry: routes")?
            .iter()
            .enumerate()
        {
            if r.get("selector").and_then(Value::as_u64) != Some(i as u64) {
                return Err("registry: routes must be in selector order".into());
            }
            let role = r
                .get("role")
                .and_then(Value::as_str)
                .unwrap_or("worker")
                .to_string();
            let tpl = parse_template(r, &role)?;
            if tpl.state_len != mux.state_len || tpl.fields != mux.fields {
                return Err(format!(
                    "registry: {role} state layout differs from the router"
                ));
            }
            routes.push(tpl);
        }
        if routes.len() != 8 {
            return Err("registry: a table has 8 workers".into());
        }
        let route_templates = hex_field(t, "route_templates_hex")?;
        let joined: Vec<u8> = routes
            .iter()
            .flat_map(|r| hex::decode(&r.template_hash).unwrap())
            .collect();
        if route_templates != joined {
            return Err("registry: route_templates_hex is not the 8 worker hashes".into());
        }
        if tables
            .iter()
            .any(|x: &Table| x.template_hash == template_hash)
        {
            return Err("registry: duplicate table".into());
        }
        tables.push(Table {
            name,
            clock_initial,
            template_hash,
            listed: t.get("listed").and_then(Value::as_bool).unwrap_or(false),
            open,
            mux,
            routes,
            route_templates,
            fee,
            seat,
            raw: t.clone(),
        });
    }
    Ok(Registry {
        tables,
        compiler_sha256,
    })
}

pub(crate) fn registry_path() -> PathBuf {
    std::env::var("COVEX_CHESS_TABLE_REGISTRY")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(DEFAULT_REGISTRY))
}

static CACHE: Mutex<Option<(PathBuf, SystemTime, Arc<Registry>)>> = Mutex::new(None);

pub fn load_registry() -> Result<Arc<Registry>, String> {
    let path = registry_path();
    let mtime = std::fs::metadata(&path)
        .and_then(|m| m.modified())
        .map_err(|_| "No chess table registry is installed on this server.".to_string())?;
    if let Some((p, t, reg)) = CACHE.lock().unwrap().as_ref() {
        if *p == path && *t == mtime {
            return Ok(reg.clone());
        }
    }
    let raw =
        std::fs::read(&path).map_err(|_| "The chess table registry cannot be read.".to_string())?;
    let v: Value = serde_json::from_slice(&raw)
        .map_err(|_| "The chess table registry is not JSON.".to_string())?;
    let reg = Arc::new(parse_registry(&v)?);
    *CACHE.lock().unwrap() = Some((path, mtime, reg.clone()));
    Ok(reg)
}

// ── State encoding ─────────────────────────────────────────────────────────────

pub(crate) fn encoded_len(f: &Field) -> usize {
    match f {
        Field::Int => 9,
        Field::Bytes(n) => push_len(*n) + n,
    }
}

fn push_len(n: usize) -> usize {
    match n {
        0..=75 => 1,
        76..=255 => 2,
        _ => 3,
    }
}

pub(crate) fn push(out: &mut Vec<u8>, data: &[u8]) {
    let n = data.len();
    match n {
        0..=75 => out.push(n as u8),
        76..=255 => {
            out.push(0x4c);
            out.push(n as u8);
        }
        _ => {
            out.push(0x4d);
            out.extend_from_slice(&(n as u16).to_le_bytes());
        }
    }
    out.extend_from_slice(data);
}

#[derive(Clone, Debug, PartialEq)]
pub enum FieldValue {
    Bytes(Vec<u8>),
    Int(i64),
}

/// Split a redeem into this template's state, or None when the code differs.
pub fn split_state<'a>(tpl: &Template, redeem: &'a [u8]) -> Option<&'a [u8]> {
    if redeem.len() != tpl.prefix.len() + tpl.state_len + tpl.suffix.len() {
        return None;
    }
    if !redeem.starts_with(&tpl.prefix) || !redeem.ends_with(&tpl.suffix) {
        return None;
    }
    Some(&redeem[tpl.prefix.len()..tpl.prefix.len() + tpl.state_len])
}

/// An int as silverc writes it in a state field or argument: an 8 byte sign magnitude
/// script number (little endian magnitude, top bit of the last byte is the sign), so minus 1
/// is 01 00 00 00 00 00 00 80. i64::MIN has no such form and is refused.
pub fn script_num8(v: i64) -> Option<[u8; 8]> {
    if v == i64::MIN {
        return None;
    }
    let mut b = v.unsigned_abs().to_le_bytes();
    if v < 0 {
        b[7] |= 0x80;
    }
    Some(b)
}

/// The inverse of script_num8. Negative zero (00..00 80) is refused as non canonical.
pub fn script_num8_decode(b: [u8; 8]) -> Option<i64> {
    let neg = b[7] & 0x80 != 0;
    let mut m = b;
    m[7] &= 0x7f;
    let mag = u64::from_le_bytes(m) as i64;
    if neg && mag == 0 {
        return None;
    }
    Some(if neg { -mag } else { mag })
}

pub fn decode_state(tpl: &Template, state: &[u8]) -> Option<HashMap<String, FieldValue>> {
    let mut out = HashMap::new();
    let mut i = 0usize;
    for (name, f) in &tpl.fields {
        match f {
            Field::Int => {
                if state.get(i) != Some(&0x08) {
                    return None;
                }
                let b: [u8; 8] = state.get(i + 1..i + 9)?.try_into().ok()?;
                out.insert(name.clone(), FieldValue::Int(script_num8_decode(b)?));
                i += 9;
            }
            Field::Bytes(n) => {
                let mut want = Vec::new();
                push(&mut want, &vec![0u8; *n]);
                let head = want.len() - n;
                if state.get(i..i + head)? != &want[..head] {
                    return None;
                }
                out.insert(
                    name.clone(),
                    FieldValue::Bytes(state.get(i + head..i + head + n)?.to_vec()),
                );
                i += head + n;
            }
        }
    }
    (i == state.len()).then_some(out)
}

/// Batch v5 seat opening redeem (joiner and salt zero for a new opening).
pub fn open_redeem_seat(
    table: &Table,
    opener_pk: &[u8; 32],
    commit: &[u8; 32],
    deposit: u64,
    fee_bps: i64,
    owner_pk: &[u8; 32],
    (joiner, salt): (&[u8; 32], &[u8; 32]),
) -> Vec<u8> {
    let mut r = table.open.prefix.clone();
    push(&mut r, opener_pk);
    push(&mut r, commit);
    r.push(0x08);
    r.extend_from_slice(&script_num8(deposit as i64).unwrap_or_default());
    r.push(0x08);
    r.extend_from_slice(&script_num8(fee_bps).unwrap_or_default());
    push(&mut r, owner_pk);
    push(&mut r, joiner);
    push(&mut r, salt);
    r.extend_from_slice(&table.open.suffix);
    r
}

/// The colour draw of a seat table, exactly as ChessOpen.reveal computes it: the joiner is
/// white when the low bit of blake2b(secret || salt)[0] (as a script number, sign dropped) is 1.
pub fn joiner_is_white(secret: &[u8; 32], salt: &[u8; 32]) -> bool {
    let mut m = secret.to_vec();
    m.extend_from_slice(salt);
    let h = blake2b_simd::Params::new().hash_length(32).hash(&m);
    let b = h.as_bytes()[0];
    // OpBin2Num of one byte: low 7 bits are the magnitude, the top bit the sign; |n| % 2 is bit 0.
    (b & 0x7f) % 2 == 1
}

pub fn commit_of(secret: &[u8; 32]) -> [u8; 32] {
    blake2b_simd::Params::new()
        .hash_length(32)
        .hash(secret)
        .as_bytes()
        .try_into()
        .unwrap()
}

#[cfg(test)]
pub fn open_redeem(table: &Table, opener_pk: &[u8; 32], color: i64, deposit: u64) -> Vec<u8> {
    open_redeem_with_fee(table, opener_pk, color, deposit, 0, &[0u8; 32])
}

/// The opening redeem. On a fee table the state also carries fee_bps and owner_pk; on a
/// schema 1 table those two are ignored.
pub fn open_redeem_with_fee(
    table: &Table,
    opener_pk: &[u8; 32],
    color: i64,
    deposit: u64,
    fee_bps: i64,
    owner_pk: &[u8; 32],
) -> Vec<u8> {
    let mut r = table.open.prefix.clone();
    push(&mut r, opener_pk);
    r.push(0x08);
    r.extend_from_slice(&script_num8(color).unwrap_or_default());
    r.push(0x08);
    r.extend_from_slice(&script_num8(deposit as i64).unwrap_or_default());
    if table.fee.is_some() {
        r.push(0x08);
        r.extend_from_slice(&script_num8(fee_bps).unwrap_or_default());
        push(&mut r, owner_pk);
    }
    r.extend_from_slice(&table.open.suffix);
    r
}

#[derive(Clone, Debug, PartialEq)]
pub struct Opening {
    pub opener_pk: [u8; 32],
    /// 0 white, 1 black; COLOR_DRAWN (2) on a seat table.
    pub color: i64,
    pub deposit: u64,
    /// None on a schema 1 table.
    pub fee_bps: Option<i64>,
    pub owner_pk: Option<[u8; 32]>,
    /// Seat tables: the commit, and the joiner and salt once seated (zero before the join).
    pub commit: Option<[u8; 32]>,
    pub joiner_pk: Option<[u8; 32]>,
    pub salt: Option<[u8; 32]>,
}

pub fn parse_opening(table: &Table, redeem: &[u8]) -> Result<Opening, String> {
    let state = split_state(&table.open, redeem)
        .ok_or("This redeem is not the opening contract of this table.")?;
    let v = decode_state(&table.open, state)
        .ok_or("The opening state is not encoded as this table expects.")?;
    let pk = match v.get("opener_pk") {
        Some(FieldValue::Bytes(b)) if b.len() == 32 => <[u8; 32]>::try_from(b.as_slice()).unwrap(),
        _ => return Err("The opening state has no opener key.".into()),
    };
    let key32 = |k: &str| match v.get(k) {
        Some(FieldValue::Bytes(b)) if b.len() == 32 => {
            Some(<[u8; 32]>::try_from(b.as_slice()).unwrap())
        }
        _ => None,
    };
    let color = if table.seat {
        COLOR_DRAWN
    } else {
        match v.get("opener_color") {
            Some(FieldValue::Int(c)) if *c == 0 || *c == 1 => *c,
            _ => return Err("The opener colour must be 0 (white) or 1 (black).".into()),
        }
    };
    let (commit, joiner_pk, salt) = if table.seat {
        let c = key32("commit").ok_or("The opening state has no commit.")?;
        if c == [0u8; 32] {
            return Err("The opening commit is zero.".into());
        }
        (
            Some(c),
            Some(key32("joiner_pk").ok_or("The opening state has no joiner seat.")?),
            Some(key32("salt").ok_or("The opening state has no salt.")?),
        )
    } else {
        (None, None, None)
    };
    let deposit = match v.get("deposit") {
        Some(FieldValue::Int(d)) if *d > 0 => *d as u64,
        _ => return Err("The deposit must be above zero.".into()),
    };
    if secp256k1::XOnlyPublicKey::from_slice(&pk).is_err() {
        return Err("The opener key is not a valid x only public key.".into());
    }
    let (fee_bps, owner_pk) = if table.fee.is_some() {
        let fee = match v.get("fee_bps") {
            Some(FieldValue::Int(f))
                if (0..=FEE_BPS_MAX).contains(f) && (!table.seat || (100..=200).contains(f)) =>
            {
                *f
            }
            _ => {
                return Err(
                    "The listed fee must be 0 to 5000 basis points (0 to 50 percent).".into(),
                )
            }
        };
        let owner = match v.get("owner_pk") {
            Some(FieldValue::Bytes(b)) if b.len() == 32 => {
                <[u8; 32]>::try_from(b.as_slice()).unwrap()
            }
            _ => return Err("The opening state has no fee owner key.".into()),
        };
        (Some(fee), Some(owner))
    } else {
        (None, None)
    };
    Ok(Opening {
        opener_pk: pk,
        color,
        deposit,
        fee_bps,
        owner_pk,
        commit,
        joiner_pk,
        salt,
    })
}

#[derive(Clone, Debug, PartialEq)]
pub struct GameCoin {
    pub role: String,
    pub white_pk: [u8; 32],
    pub black_pk: [u8; 32],
    pub deposit: u64,
    pub turn: i64,
    pub status: i64,
    pub ply: i64,
    pub white_left: i64,
    pub black_left: i64,
    pub last_move_daa: i64,
    pub draw_state: i64,
}

/// A router or worker coin of this table, with the table's own templates in its state.
pub fn parse_game_coin(table: &Table, redeem: &[u8]) -> Result<GameCoin, String> {
    let tpl = std::iter::once(&table.mux)
        .chain(table.routes.iter())
        .find(|t| split_state(t, redeem).is_some())
        .ok_or("This redeem is not the router or a worker of this table.")?;
    let v = decode_state(tpl, split_state(tpl, redeem).unwrap())
        .ok_or("The game state is not encoded as this table expects.")?;
    let bytes = |k: &str| match v.get(k) {
        Some(FieldValue::Bytes(b)) => Some(b.clone()),
        _ => None,
    };
    let int = |k: &str| match v.get(k) {
        Some(FieldValue::Int(i)) => Some(*i),
        _ => None,
    };
    if bytes("mux_template") != hex::decode(&table.mux.template_hash).ok() {
        return Err("The game state names another router.".into());
    }
    if bytes("route_templates").as_deref() != Some(table.route_templates.as_slice()) {
        return Err("The game state names other workers.".into());
    }
    let key = |k: &str| -> Result<[u8; 32], String> {
        bytes(k)
            .and_then(|b| <[u8; 32]>::try_from(b.as_slice()).ok())
            .ok_or(format!("The game state has no {k}."))
    };
    let need = |k: &str| int(k).ok_or(format!("The game state has no {k}."));
    let deposit = need("deposit")?;
    if deposit <= 0 {
        return Err("The game deposit must be above zero.".into());
    }
    Ok(GameCoin {
        role: tpl.role.clone(),
        white_pk: key("white_player")?,
        black_pk: key("black_player")?,
        deposit: deposit as u64,
        turn: need("turn")?,
        status: need("status")?,
        ply: need("ply")?,
        white_left: need("white_left")?,
        black_left: need("black_left")?,
        last_move_daa: need("last_move_daa")?,
        draw_state: need("draw_state")?,
    })
}

/// The coin (tx, index) is unspent at the address of `redeem` with `amount`, and its covenant id.
/// Batch v5: a game coin after a keyless reveal, forfeit or timeout holds up to `slack` sompi
/// less than `amount` (the network fees it paid itself), never more. Returns the coin value too.
pub(crate) async fn check_coin_upto(
    chain: &dyn ChessChain,
    redeem: &[u8],
    tx_id: &str,
    index: u32,
    amount: u64,
    slack: u64,
) -> Result<(String, String, u64), (StatusCode, String)> {
    let address = p2sh_address(redeem);
    let utxos = chain
        .utxos(&address)
        .await
        .map_err(|e| (StatusCode::SERVICE_UNAVAILABLE, e))?;
    let held = utxos.iter().find(|u| u.tx_id == tx_id && u.index == index).map(|u| u.amount)
        .ok_or((StatusCode::CONFLICT, "That coin is not unspent at the address of this redeem. Send this right after the transaction is accepted.".to_string()))?;
    if held > amount || held + slack < amount {
        return Err((StatusCode::CONFLICT, format!("That coin holds {held} sompi, not {amount} (less at most {slack} of network fees).")));
    }
    check_coin(chain, redeem, tx_id, index, held)
        .await
        .map(|(a, id)| (a, id, held))
}

pub(crate) async fn check_coin(
    chain: &dyn ChessChain,
    redeem: &[u8],
    tx_id: &str,
    index: u32,
    amount: u64,
) -> Result<(String, String), (StatusCode, String)> {
    let address = p2sh_address(redeem);
    if address.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            "No address for this redeem.".into(),
        ));
    }
    let utxos = chain
        .utxos(&address)
        .await
        .map_err(|e| (StatusCode::SERVICE_UNAVAILABLE, e))?;
    let Some(coin) = utxos.iter().find(|u| u.tx_id == tx_id && u.index == index) else {
        return Err((
            StatusCode::CONFLICT,
            "That coin is not unspent at the address of this redeem. Send this right after the transaction is accepted.".into(),
        ));
    };
    if coin.amount != amount {
        return Err((
            StatusCode::CONFLICT,
            format!("That coin holds {} sompi, not {amount}.", coin.amount),
        ));
    }
    let ids = chain.covenant_ids(&address).await.ok_or((
        StatusCode::SERVICE_UNAVAILABLE,
        "The covenant id of that coin cannot be read right now.".to_string(),
    ))?;
    let id = ids.get(&(tx_id.to_string(), index)).cloned().ok_or((
        StatusCode::CONFLICT,
        "That coin has no covenant id. Open games with prepare-open.".to_string(),
    ))?;
    Ok((address, id))
}

// ── Storage ────────────────────────────────────────────────────────────────────
//
// Created here with IF NOT EXISTS and not by the migrator, so rolling covex-backend
// back to an older binary still boots (sqlx refuses applied migrations it does not know).

const DDL: &str = "CREATE TABLE IF NOT EXISTS app.chess_table_games (
    seq bigint GENERATED ALWAYS AS IDENTITY,
    genesis_tx_id text NOT NULL,
    outpoint_index integer NOT NULL,
    template_hash text NOT NULL,
    covenant_id text NOT NULL,
    redeem_hex text NOT NULL,
    opening_address text NOT NULL,
    opener_pk text NOT NULL,
    opener_color smallint NOT NULL,
    deposit_sompi bigint NOT NULL,
    registered_at bigint NOT NULL DEFAULT EXTRACT(epoch FROM now())::bigint,
    last_tx_id text,
    last_index integer,
    last_redeem_hex text,
    last_role text,
    last_status smallint,
    last_turn smallint,
    last_ply bigint,
    white_pk text,
    black_pk text,
    white_left bigint,
    black_left bigint,
    last_move_daa bigint,
    last_observed_at bigint,
    PRIMARY KEY (genesis_tx_id, outpoint_index)
);
CREATE UNIQUE INDEX IF NOT EXISTS chess_table_games_covenant_id ON app.chess_table_games (covenant_id);
CREATE INDEX IF NOT EXISTS chess_table_games_by_table ON app.chess_table_games (template_hash, seq DESC);";

static READY: tokio::sync::OnceCell<()> = tokio::sync::OnceCell::const_new();

async fn ensure_store(db: &Db) -> Result<(), String> {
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

pub(crate) fn now() -> i64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

// ── Handlers ───────────────────────────────────────────────────────────────────

pub fn routes() -> Router {
    Router::new()
        .route("/chess/tables", get(tables_handler))
        .route("/chess/table/:hash", get(table_handler))
        .route(
            "/chess/table/:hash/prepare-open",
            post(prepare_open_handler),
        )
        .route(
            "/chess/table/:hash/games",
            get(games_handler).post(register_handler),
        )
        .route(
            "/chess/table/:hash/games/:tx/observe",
            post(observe_handler),
        )
}

type Reply = (StatusCode, Json<Value>);

fn fail(status: StatusCode, msg: impl Into<String>) -> Reply {
    (
        status,
        Json(json!({ "success": false, "error": msg.into() })),
    )
}

// Keep the published terms when present. The fallback describes how
// build_payout handles the game rate for both terminal outcomes.
fn fee_summary_rule(table: &Table) -> &str {
    if let Some(rule) = table
        .raw
        .pointer("/fee/rule")
        .and_then(Value::as_str)
        .filter(|rule| !rule.trim().is_empty())
    {
        return rule;
    }
    if table
        .raw
        .pointer("/fee/listing")
        .is_some_and(Value::is_object)
    {
        "On a win or a draw, any game fee goes to the event fee vault."
    } else {
        "On a win or a draw, any game fee stays in the covenant for the owner."
    }
}

fn summary(t: &Table) -> Value {
    json!({
        "name": t.name,
        "template_hash": t.template_hash,
        "clock_initial_daa": t.clock_initial,
        "listed": t.listed,
        "listed_note": t.raw.get("listed_note"),
        "clock_mode": t.raw.get("clock_mode"),
        "deposit_rule": t.raw.get("deposit_rule"),
        "mux_template": t.mux.template_hash,
        "fee": t.fee.as_ref().map(|f| json!({
            "default_bps": f.default_bps, "min_bps": if t.seat { 100 } else { 0 }, "max_bps": if t.seat { 200 } else { FEE_BPS_MAX }, "cap_sompi": FEE_CAP_SOMPI,
            "owner_key_set": f.owner_pk.is_some(),
            "fixed_bps": t.raw.pointer("/fee/listing/fee_bps"),
            "listing": t.raw.pointer("/fee/listing").map(|l| json!({"vault_hash_hex": l.get("vault_hash_hex"), "owner_pk_hex": l.get("owner_pk_hex"), "fee_bps": l.get("fee_bps"), "listing_id_hex": l.get("listing_id_hex"), "house": l.get("house"),
                "vault_address": l.get("vault_redeem_hex").and_then(Value::as_str).and_then(|h| hex::decode(h).ok()).map(|r| p2sh_address(&r))})),
            "rule": fee_summary_rule(t),
        })),
        "route_templates": t.routes.iter().map(|r| json!({"role": r.role, "template_hash": r.template_hash})).collect::<Vec<_>>(),
    })
}

fn with_table(hash: &str) -> Result<(Arc<Registry>, usize), Reply> {
    let reg = load_registry().map_err(|e| fail(StatusCode::SERVICE_UNAVAILABLE, e))?;
    let h = hash.trim().to_ascii_lowercase();
    if !is_hex32(&h) {
        return Err(fail(
            StatusCode::BAD_REQUEST,
            "A table id is a 32 byte template hash in hex.",
        ));
    }
    let idx = reg
        .tables
        .iter()
        .position(|t| t.template_hash == h)
        .ok_or_else(|| {
            fail(
                StatusCode::NOT_FOUND,
                "No chess table with that template hash is deployed here.",
            )
        })?;
    Ok((reg, idx))
}

async fn tables_handler() -> Reply {
    match load_registry() {
        Ok(reg) => (
            StatusCode::OK,
            Json(json!({
                "success": true,
                "compiler_sha256": reg.compiler_sha256,
                "tables": reg.tables.iter().map(summary).collect::<Vec<_>>(),
            })),
        ),
        Err(e) => fail(StatusCode::SERVICE_UNAVAILABLE, e),
    }
}

async fn table_handler(Path(hash): Path<String>) -> Reply {
    match with_table(&hash) {
        Ok((reg, i)) => {
            let t = &reg.tables[i];
            (
                StatusCode::OK,
                Json(json!({ "success": true, "table": summary(t), "family": t.raw })),
            )
        }
        Err(r) => r,
    }
}

#[derive(Deserialize, Debug, Clone)]
pub struct PrepareOpenRequest {
    pub opener_pk_hex: String,
    /// 0 or 1 on a pre v5 table; ignored on a seat table (colours are drawn on chain).
    #[serde(default)]
    pub opener_color: i64,
    /// Seat tables: blake2b(secret) of a fresh 32 byte secret the opener's page keeps until reveal.
    #[serde(default)]
    pub commit_hex: Option<String>,
    pub deposit_sompi: u64,
    pub outpoint_hex: String,
    #[serde(default)]
    pub outpoint_index: u32,
    pub input_amount: u64,
    #[serde(default)]
    pub change_sompi: u64,
    pub spender_script_hex: String,
    #[serde(default)]
    pub block_daa_score: Option<u64>,
    #[serde(default)]
    pub pubkey_hex: Option<String>,
    #[serde(default)]
    pub signature_hex: Option<String>,
    /// Listed fee in basis points. Fee tables only; the table default when absent.
    #[serde(default)]
    pub fee_bps: Option<i64>,
    /// the key that alone may claim the fee kept in the covenant. Default: the opener.
    #[serde(default)]
    pub fee_owner_pk: Option<String>,
    /// v8: the event (listing) the game opens in; the house event of the table when absent.
    #[serde(default)]
    pub listing_id_hex: Option<String>,
}

/// v8: the listing (event) of a chess table a game opens in.
pub fn table_listing(table: &Table, lid: Option<&str>) -> Option<crate::covex_games::Listing> {
    let key = format!("chess:{}", table.template_hash);
    crate::event_listings::listing_for(&key, lid).or_else(|| {
        if lid.is_none() {
            table
                .raw
                .pointer("/fee/listing")
                .and_then(crate::covex_games::listing_from)
        } else {
            None
        }
    })
}

/// Checks the opening request against the table and returns the redeem and warnings.
pub fn check_open(
    table: &Table,
    req: &PrepareOpenRequest,
) -> Result<(Vec<u8>, Opening, Vec<String>), String> {
    let pk_hex = req
        .opener_pk_hex
        .trim()
        .trim_start_matches("0x")
        .to_ascii_lowercase();
    let pk: [u8; 32] = hex::decode(&pk_hex)
        .ok()
        .and_then(|b| b.try_into().ok())
        .ok_or("The opener key must be 32 bytes of hex (x only).")?;
    if secp256k1::XOnlyPublicKey::from_slice(&pk).is_err() {
        return Err("The opener key is not a valid x only public key.".into());
    }
    if !table.seat && req.opener_color != 0 && req.opener_color != 1 {
        return Err("The opener colour must be 0 (white) or 1 (black).".into());
    }
    let commit: [u8; 32] = if table.seat {
        let c: [u8; 32] = req.commit_hex.as_deref().and_then(|h| hex::decode(h.trim().trim_start_matches("0x")).ok()).and_then(|b| b.try_into().ok())
            .ok_or("This table draws colours on chain: send commit_hex, blake2b of a fresh 32 byte secret your page keeps until reveal.")?;
        if c == [0u8; 32] {
            return Err("The commit must not be zero.".into());
        }
        c
    } else {
        [0u8; 32]
    };
    if req.deposit_sompi == 0 || req.deposit_sompi > i64::MAX as u64 / 2 {
        return Err("The deposit must be above zero.".into());
    }
    let mut own = vec![0x20];
    own.extend_from_slice(&pk);
    own.push(0xac);
    let spender = hex::decode(req.spender_script_hex.trim().trim_start_matches("0x"))
        .map_err(|_| "The spender script must be hex.")?;
    if spender != own {
        return Err("The opening must be funded from the opener's own key (spender script 20<opener_pk>ac), so only that key can cancel it.".into());
    }
    let spent = req
        .deposit_sompi
        .checked_add(req.change_sompi)
        .ok_or("The amounts overflow.")?;
    if spent > req.input_amount {
        return Err("The input does not cover the deposit and the change.".into());
    }
    let (fee_bps, owner_pk) = match &table.fee {
        None => {
            if req.fee_bps.unwrap_or(0) != 0 {
                return Err("This table has no listed fee.".into());
            }
            (0, [0u8; 32])
        }
        Some(rule) => {
            // a v7 table is an event with its own fee vault and the fee its creator
            // locked at publish; the opener never picks either.
            if req.listing_id_hex.is_some()
                && table_listing(table, req.listing_id_hex.as_deref()).is_none()
            {
                return Err("No open event of this table has that listing id.".into());
            }
            if let Some(l) = table_listing(table, req.listing_id_hex.as_deref()) {
                if req.fee_bps.is_some_and(|f| f != l.fee_bps) {
                    return Err(format!("The fee of this table is {}% (set by the event creator at publish); a game cannot choose another fee.", l.fee_bps as f64 / 100.0));
                }
                (l.fee_bps, l.vault.hash)
            } else {
                let fee = req.fee_bps.unwrap_or(rule.default_bps);
                if !(100..=200).contains(&fee) {
                    return Err("The listed fee is 1% to 2% (100 to 200 basis points), fixed when the game opens.".into());
                }
                let o = req
                    .fee_owner_pk
                    .as_deref()
                    .map(|s| s.trim().trim_start_matches("0x").to_ascii_lowercase())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| pk_hex.clone());
                if o != pk_hex && !crate::covex_games::HOUSE_FEE_OWNERS.contains(&o.as_str()) {
                    return Err(
                        "The fee owner is the opener's own key (or a Covex house fee key).".into(),
                    );
                }
                let k: [u8; 32] = hex::decode(&o)
                    .ok()
                    .and_then(|b| b.try_into().ok())
                    .ok_or("The fee owner key must be 32 bytes of hex.")?;
                if secp256k1::XOnlyPublicKey::from_slice(&k).is_err() {
                    return Err("The fee owner key is not a valid x only public key.".into());
                }
                let _ = rule.owner_pk;
                (fee, k)
            }
        }
    };
    let redeem = if table.seat {
        open_redeem_seat(
            table,
            &pk,
            &commit,
            req.deposit_sompi,
            fee_bps,
            &owner_pk,
            (&[0u8; 32], &[0u8; 32]),
        )
    } else {
        open_redeem_with_fee(
            table,
            &pk,
            req.opener_color,
            req.deposit_sompi,
            fee_bps,
            &owner_pk,
        )
    };
    let back = parse_opening(table, &redeem)?;
    let want_color = if table.seat {
        COLOR_DRAWN
    } else {
        req.opener_color
    };
    if back.opener_pk != pk
        || back.color != want_color
        || back.deposit != req.deposit_sompi
        || (table.seat && back.commit != Some(commit))
        || (table.fee.is_some()
            && (back.fee_bps != Some(fee_bps) || back.owner_pk != Some(owner_pk)))
    {
        return Err("The opening state did not round trip.".into());
    }
    let mut warnings = Vec::new();
    if req.deposit_sompi < MASS_FLOOR_SOMPI {
        warnings.push(format!(
            "A deposit under {} KAS can be refused by the network's storage mass rule.",
            MASS_FLOOR_SOMPI as f64 / 1e8
        ));
    }
    if req.deposit_sompi <= CANCEL_FEE_CAP {
        warnings.push("A cancel before anyone joins may use up to 0.02 KAS of the deposit for the network fee.".into());
    }
    Ok((redeem, back, warnings))
}

fn opening_plan_guidance(ok: bool) -> &'static str {
    if ok {
        "Local funding preview only. Review the bound output, fee and change. The preview bytes cannot be submitted through /broadcast. No transaction was sent."
    } else {
        "Funding preview unavailable. Check the funding input and try again. No transaction was sent."
    }
}

async fn prepare_open_handler(
    Extension(db): Extension<Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(hash): Path<String>,
    Json(req): Json<PrepareOpenRequest>,
) -> Reply {
    if crate::event_templates::RETIRE_CREATE {
        let _ = (&db, &client, &hash, &req);
        return crate::event_templates::retired();
    }
    let (reg, i) = match with_table(&hash) {
        Ok(x) => x,
        Err(r) => return r,
    };
    let table = &reg.tables[i];
    let (redeem, opening, warnings) = match check_open(table, &req) {
        Ok(x) => x,
        Err(e) => return fail(StatusCode::BAD_REQUEST, e),
    };
    let listing = if table.fee.is_some() {
        table_listing(table, req.listing_id_hex.as_deref())
    } else {
        None
    };
    let mut listing_spawn = match &listing {
        Some(l) => match crate::event_listings::spawn_for(&db, &NodeChain(client), l).await {
            Ok(v) => v,
            Err(e) => return fail(StatusCode::CONFLICT, e),
        },
        None => Value::Null,
    };
    // a v9 chess listing checks the opening on chain, so its spawn input carries the opening
    // state (minus fee_bps and owner_pk, which the listing fixes) and the game code, like every other kind.
    if let Some(l) = &listing {
        if let Err(e) = crate::event_listings::v9_finish(&mut listing_spawn, l, &redeem) {
            return fail(StatusCode::BAD_REQUEST, e);
        }
    }
    let redeem_hex = hex::encode(&redeem);
    let plan_req = crate::genesis_plan::GenesisDeployRequest {
        outpoint_hex: req.outpoint_hex.clone(),
        outpoint_index: req.outpoint_index,
        input_amount: req.input_amount,
        stake_sompi: req.deposit_sompi,
        change_sompi: req.change_sompi,
        lock_time: 0,
        redeem_hex: redeem_hex.clone(),
        spender_script_hex: req.spender_script_hex.clone(),
        payload_hex: None,
        block_daa_score: req.block_daa_score,
        pubkey_hex: req.pubkey_hex.clone(),
        signature_hex: req.signature_hex.clone(),
    };
    let mut plan =
        tokio::task::spawn_blocking(move || crate::genesis_plan::prepare_genesis_deploy(&plan_req))
            .await
            .unwrap_or_else(|_| json!({"success": false, "reason": "engine task failed"}));
    crate::toccata_oracle::add_funding_budget(&mut plan);
    let ok = plan.get("success") == Some(&json!(true));
    let status = if ok {
        StatusCode::OK
    } else {
        StatusCode::UNPROCESSABLE_ENTITY
    };
    (
        status,
        Json(json!({
            "success": ok,
            "submit": false,
            "broadcast": false,
            "table": summary(table),
            "game": {
                "template_hash": table.template_hash,
                "redeem_hex": redeem_hex,
                "opening_address": p2sh_address(&redeem),
                "opener_pk": hex::encode(opening.opener_pk),
                "opener_color": opening.color,
                "deposit_sompi": opening.deposit,
                "join_deposit_sompi": opening.deposit,
                "clock_initial_daa": table.clock_initial,
                "fee_bps": opening.fee_bps,
                "fee_owner_pk": opening.owner_pk.map(hex::encode),
            },
            "warnings": warnings,
            "plan": plan,
            "listing_spawn": listing_spawn,
            "listing_id_hex": listing.as_ref().map(|l| l.listing_id_hex.clone()),
            "next": opening_plan_guidance(ok),
        })),
    )
}

#[derive(Deserialize, Debug, Clone)]
pub struct RegisterRequest {
    pub genesis_tx_id: String,
    #[serde(default)]
    pub outpoint_index: u32,
    pub redeem_hex: String,
}

async fn register_handler(
    Extension(db): Extension<Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(hash): Path<String>,
    Json(req): Json<RegisterRequest>,
) -> Reply {
    let (reg, i) = match with_table(&hash) {
        Ok(x) => x,
        Err(r) => return r,
    };
    register(&db, &NodeChain(client), &reg.tables[i], &req).await
}

pub async fn register(
    db: &Db,
    chain: &dyn ChessChain,
    table: &Table,
    req: &RegisterRequest,
) -> Reply {
    let tx = req.genesis_tx_id.trim().to_ascii_lowercase();
    if !is_hex32(&tx) {
        return fail(
            StatusCode::BAD_REQUEST,
            "The genesis transaction id must be 32 bytes of hex.",
        );
    }
    let Ok(redeem) = hex::decode(req.redeem_hex.trim()) else {
        return fail(StatusCode::BAD_REQUEST, "The redeem must be hex.");
    };
    let opening = match parse_opening(table, &redeem) {
        Ok(o) => o,
        Err(e) => return fail(StatusCode::BAD_REQUEST, e),
    };
    let (address, covenant_id) =
        match check_coin(chain, &redeem, &tx, req.outpoint_index, opening.deposit).await {
            Ok(x) => x,
            Err((s, e)) => return fail(s, e),
        };
    // v8: a game of an event with a listing coin must have spent that listing at genesis.
    if let Some(vh) = opening.owner_pk {
        if let Some(l) = crate::event_listings::listing_by_vault(
            &format!("chess:{}", table.template_hash),
            &hex::encode(vh),
        )
        .filter(|l| l.listing_cid.is_some() && !l.legacy)
        {
            if !crate::event_listings::spawn_proven(db, chain, &l, &tx).await {
                return fail(StatusCode::BAD_REQUEST, "This game's genesis did not spend the event's open listing coin (input 1 and output 1), so it is not a game of this event.");
            }
        }
    }
    if let Err(e) = ensure_store(db).await {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            format!("Game storage is unavailable: {e}"),
        );
    }
    let res = sqlx::query(
        "INSERT INTO app.chess_table_games (genesis_tx_id, outpoint_index, template_hash, covenant_id, redeem_hex, opening_address, opener_pk, opener_color, deposit_sompi)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING",
    )
    .bind(&tx)
    .bind(req.outpoint_index as i32)
    .bind(&table.template_hash)
    .bind(&covenant_id)
    .bind(hex::encode(&redeem))
    .bind(&address)
    .bind(hex::encode(opening.opener_pk))
    .bind(opening.color as i16)
    .bind(opening.deposit as i64)
    .execute(db)
    .await;
    match res {
        Ok(r) => (
            StatusCode::OK,
            Json(json!({
                "success": true,
                "recorded": r.rows_affected() == 1,
                "game": {
                    "genesis_tx_id": tx,
                    "outpoint_index": req.outpoint_index,
                    "covenant_id": covenant_id,
                    "opening_address": address,
                    "opener_pk": hex::encode(opening.opener_pk),
                    "opener_color": opening.color,
                    "deposit_sompi": opening.deposit,
                    "status": "waiting",
                }
            })),
        ),
        Err(e) => fail(
            StatusCode::SERVICE_UNAVAILABLE,
            format!("Game storage is unavailable: {e}"),
        ),
    }
}

#[derive(Deserialize, Debug, Clone)]
pub struct ObserveRequest {
    pub tx_id: String,
    #[serde(default)]
    pub index: u32,
    pub redeem_hex: String,
    #[serde(default)]
    pub outpoint_index: u32,
}

async fn observe_handler(
    Extension(db): Extension<Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path((hash, genesis)): Path<(String, String)>,
    Json(req): Json<ObserveRequest>,
) -> Reply {
    let (reg, i) = match with_table(&hash) {
        Ok(x) => x,
        Err(r) => return r,
    };
    observe(&db, &NodeChain(client), &reg.tables[i], &genesis, &req).await
}

/// The game a coin claims to belong to must match the stored opening: same deposit,
/// the opener in its colour seat.
pub fn coin_fits_game(
    coin: &GameCoin,
    opener_pk: &[u8; 32],
    opener_color: i64,
    deposit: u64,
) -> Result<(), String> {
    if coin.deposit != deposit {
        return Err("The coin's deposit is not this game's deposit.".into());
    }
    if opener_color == COLOR_DRAWN {
        // Seat table: the draw put the opener on either side.
        if &coin.white_pk != opener_pk && &coin.black_pk != opener_pk {
            return Err("The opener holds no seat in this coin.".into());
        }
    } else {
        let seat = if opener_color == 0 {
            coin.white_pk
        } else {
            coin.black_pk
        };
        if &seat != opener_pk {
            return Err("The opener is not in its seat in this coin.".into());
        }
    }
    if coin.white_pk == coin.black_pk {
        return Err("Both seats hold the same key.".into());
    }
    Ok(())
}

pub async fn observe(
    db: &Db,
    chain: &dyn ChessChain,
    table: &Table,
    genesis: &str,
    req: &ObserveRequest,
) -> Reply {
    let genesis = genesis.trim().to_ascii_lowercase();
    let tx = req.tx_id.trim().to_ascii_lowercase();
    if !is_hex32(&genesis) || !is_hex32(&tx) {
        return fail(
            StatusCode::BAD_REQUEST,
            "Transaction ids are 32 bytes of hex.",
        );
    }
    let Ok(redeem) = hex::decode(req.redeem_hex.trim()) else {
        return fail(StatusCode::BAD_REQUEST, "The redeem must be hex.");
    };
    if table.seat {
        if let Ok(o) = parse_opening(table, &redeem) {
            return observe_seat(db, chain, table, (&genesis, &tx), req, &redeem, &o).await;
        }
    }
    let coin = match parse_game_coin(table, &redeem) {
        Ok(c) => c,
        Err(e) => return fail(StatusCode::BAD_REQUEST, e),
    };
    if let Err(e) = ensure_store(db).await {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            format!("Game storage is unavailable: {e}"),
        );
    }
    let row = sqlx::query_as::<_, (String, String, i16, i64, Option<i64>)>(
        "SELECT covenant_id, opener_pk, opener_color, deposit_sompi, last_ply FROM app.chess_table_games WHERE genesis_tx_id = $1 AND outpoint_index = $2 AND template_hash = $3",
    )
    .bind(&genesis)
    .bind(req.outpoint_index as i32)
    .bind(&table.template_hash)
    .fetch_optional(db)
    .await;
    let (covenant_id, opener_pk, color, deposit, last_ply) = match row {
        Ok(Some(r)) => r,
        Ok(None) => {
            return fail(
                StatusCode::NOT_FOUND,
                "No game with that genesis is recorded at this table.",
            )
        }
        Err(e) => {
            return fail(
                StatusCode::SERVICE_UNAVAILABLE,
                format!("Game storage is unavailable: {e}"),
            )
        }
    };
    let opener: [u8; 32] = hex::decode(&opener_pk)
        .ok()
        .and_then(|b| b.try_into().ok())
        .unwrap_or([0; 32]);
    if let Err(e) = coin_fits_game(&coin, &opener, color as i64, deposit as u64) {
        return fail(StatusCode::BAD_REQUEST, e);
    }
    if let Some(p) = last_ply {
        if coin.ply < p {
            return fail(
                StatusCode::CONFLICT,
                "A later move of this game is already recorded.",
            );
        }
    }
    let slack = if table.seat { 3 * SEAT_FEE_CAP } else { 0 };
    let (_address, id, _held) =
        match check_coin_upto(chain, &redeem, &tx, req.index, coin.deposit * 2, slack).await {
            Ok(x) => x,
            Err((s, e)) => return fail(s, e),
        };
    if id != covenant_id {
        return fail(
            StatusCode::CONFLICT,
            "That coin belongs to another covenant id.",
        );
    }
    let res = sqlx::query(
        "UPDATE app.chess_table_games SET last_tx_id=$3, last_index=$4, last_redeem_hex=$5, last_role=$6, last_status=$7, last_turn=$8, last_ply=$9,
           white_pk=$10, black_pk=$11, white_left=$12, black_left=$13, last_move_daa=$14, last_observed_at=$15
         WHERE genesis_tx_id=$1 AND outpoint_index=$2 AND (last_ply IS NULL OR last_ply <= $9)",
    )
    .bind(&genesis)
    .bind(req.outpoint_index as i32)
    .bind(&tx)
    .bind(req.index as i32)
    .bind(hex::encode(&redeem))
    .bind(&coin.role)
    .bind(coin.status as i16)
    .bind(coin.turn as i16)
    .bind(coin.ply)
    .bind(hex::encode(coin.white_pk))
    .bind(hex::encode(coin.black_pk))
    .bind(coin.white_left)
    .bind(coin.black_left)
    .bind(coin.last_move_daa)
    .bind(now())
    .execute(db)
    .await;
    match res {
        Ok(r) => (
            StatusCode::OK,
            Json(
                json!({ "success": true, "recorded": r.rows_affected() == 1, "game": coin_json(&coin) }),
            ),
        ),
        Err(e) => fail(
            StatusCode::SERVICE_UNAVAILABLE,
            format!("Game storage is unavailable: {e}"),
        ),
    }
}

/// Batch v5 seat table: the seated opening coin (joiner and salt set, both deposits). Recorded as
/// member "seat" with last_ply -1, so the router coin after reveal or forfeit (ply 0) replaces it.
async fn observe_seat(
    db: &Db,
    chain: &dyn ChessChain,
    table: &Table,
    (genesis, tx): (&str, &str),
    req: &ObserveRequest,
    redeem: &[u8],
    o: &Opening,
) -> Reply {
    let Some(j) = o.joiner_pk.filter(|j| *j != [0u8; 32]) else {
        return fail(
            StatusCode::BAD_REQUEST,
            "That opening coin is not seated yet.",
        );
    };
    if let Err(e) = ensure_store(db).await {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            format!("Game storage is unavailable: {e}"),
        );
    }
    let row = sqlx::query_as::<_, (String, String, i64, String)>(
        "SELECT covenant_id, opener_pk, deposit_sompi, redeem_hex FROM app.chess_table_games WHERE genesis_tx_id = $1 AND outpoint_index = $2 AND template_hash = $3",
    )
    .bind(genesis)
    .bind(req.outpoint_index as i32)
    .bind(&table.template_hash)
    .fetch_optional(db)
    .await;
    let (covenant_id, opener_pk, deposit, open_hex) = match row {
        Ok(Some(r)) => r,
        Ok(None) => {
            return fail(
                StatusCode::NOT_FOUND,
                "No game with that genesis is recorded at this table.",
            )
        }
        Err(e) => {
            return fail(
                StatusCode::SERVICE_UNAVAILABLE,
                format!("Game storage is unavailable: {e}"),
            )
        }
    };
    let first = hex::decode(&open_hex)
        .ok()
        .and_then(|b| parse_opening(table, &b).ok());
    if hex::encode(o.opener_pk) != opener_pk
        || o.deposit as i64 != deposit
        || first.map(|f| (f.commit, f.fee_bps, f.owner_pk))
            != Some((o.commit, o.fee_bps, o.owner_pk))
    {
        return fail(
            StatusCode::BAD_REQUEST,
            "That seated coin does not match this game's opening.",
        );
    }
    let (_a, id) = match check_coin(chain, redeem, tx, req.index, o.deposit * 2).await {
        Ok(x) => x,
        Err((s, e)) => return fail(s, e),
    };
    if id != covenant_id {
        return fail(
            StatusCode::CONFLICT,
            "That coin belongs to another covenant id.",
        );
    }
    let res = sqlx::query(
        "UPDATE app.chess_table_games SET last_tx_id=$3, last_index=$4, last_redeem_hex=$5, last_role='seat', last_status=-1, last_ply=-1,
           white_pk=NULL, black_pk=$6, last_observed_at=$7
         WHERE genesis_tx_id=$1 AND outpoint_index=$2 AND last_ply IS NULL",
    )
    .bind(genesis)
    .bind(req.outpoint_index as i32)
    .bind(tx)
    .bind(req.index as i32)
    .bind(hex::encode(redeem))
    .bind(hex::encode(j))
    .bind(now())
    .execute(db)
    .await;
    match res {
        Ok(r) => (
            StatusCode::OK,
            Json(json!({ "success": true, "recorded": r.rows_affected() == 1,
            "game": { "member": "seat", "status": "seated", "joiner_pk": hex::encode(j),
                      "note": "Colours are drawn when the opener reveals; with no reveal within the table clock anyone may send forfeit and the joiner wins." } })),
        ),
        Err(e) => fail(
            StatusCode::SERVICE_UNAVAILABLE,
            format!("Game storage is unavailable: {e}"),
        ),
    }
}

fn coin_json(c: &GameCoin) -> Value {
    json!({
        "member": c.role,
        "status": phase_of(Some(c.status)),
        "result": result_of(c.status),
        "turn": if c.turn == 0 { "white" } else { "black" },
        "ply": c.ply,
        "white_pk": hex::encode(c.white_pk),
        "black_pk": hex::encode(c.black_pk),
        "white_left_daa": c.white_left,
        "black_left_daa": c.black_left,
        "last_move_daa": c.last_move_daa,
    })
}

fn phase_of(status: Option<i64>) -> &'static str {
    match status {
        None => "waiting",
        Some(-1) => "seated",
        Some(0) => "live",
        Some(_) => "ended",
    }
}

fn result_of(status: i64) -> Value {
    match status {
        1 | 4 => json!("white"),
        2 | 5 => json!("black"),
        3 | 6 => json!("draw"),
        _ => Value::Null,
    }
}

#[derive(Deserialize, Debug, Default)]
pub struct GamesQuery {
    #[serde(default)]
    pub cursor: Option<i64>,
    #[serde(default)]
    pub limit: Option<i64>,
    #[serde(default)]
    pub live_check: Option<bool>,
}

async fn games_handler(
    Extension(db): Extension<Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(hash): Path<String>,
    Query(q): Query<GamesQuery>,
) -> Reply {
    let (reg, i) = match with_table(&hash) {
        Ok(x) => x,
        Err(r) => return r,
    };
    list_games(&db, &NodeChain(client), &reg.tables[i], &q).await
}

pub async fn list_games(db: &Db, chain: &dyn ChessChain, table: &Table, q: &GamesQuery) -> Reply {
    let limit = q.limit.unwrap_or(PAGE_DEFAULT).clamp(1, PAGE_MAX);
    if let Err(e) = ensure_store(db).await {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            format!("Game storage is unavailable: {e}"),
        );
    }
    let rows = sqlx::query(
        "SELECT seq, genesis_tx_id, outpoint_index, covenant_id, redeem_hex, opener_pk, opener_color, deposit_sompi, registered_at,
                last_tx_id, last_index, last_redeem_hex, last_role, last_status, last_turn, last_ply,
                white_pk, black_pk, white_left, black_left, last_move_daa, last_observed_at
         FROM app.chess_table_games WHERE template_hash = $1 AND ($2::bigint IS NULL OR seq < $2)
         ORDER BY seq DESC LIMIT $3",
    )
    .bind(&table.template_hash)
    .bind(q.cursor)
    .bind(limit)
    .fetch_all(db)
    .await;
    let rows = match rows {
        Ok(r) => r,
        Err(e) => {
            return fail(
                StatusCode::SERVICE_UNAVAILABLE,
                format!("Game storage is unavailable: {e}"),
            )
        }
    };
    let live = q.live_check.unwrap_or(true);
    let mut games = Vec::with_capacity(rows.len());
    let mut last_seq = None;
    for r in &rows {
        use sqlx::Row;
        let g = |e: sqlx::Error| e.to_string();
        let parsed: Result<Value, String> = async {
            let seq: i64 = r.try_get("seq").map_err(g)?;
            last_seq = Some(seq);
            let gtx: String = r.try_get("genesis_tx_id").map_err(g)?;
            let gidx: i32 = r.try_get("outpoint_index").map_err(g)?;
            let cid: String = r.try_get("covenant_id").map_err(g)?;
            let redeem_hex: String = r.try_get("redeem_hex").map_err(g)?;
            let opener_pk: String = r.try_get("opener_pk").map_err(g)?;
            let color: i16 = r.try_get("opener_color").map_err(g)?;
            let deposit: i64 = r.try_get("deposit_sompi").map_err(g)?;
            let registered_at: i64 = r.try_get("registered_at").map_err(g)?;
            let ltx: Option<String> = r.try_get("last_tx_id").map_err(g)?;
            let lidx: Option<i32> = r.try_get("last_index").map_err(g)?;
            let lredeem: Option<String> = r.try_get("last_redeem_hex").map_err(g)?;
            let lrole: Option<String> = r.try_get("last_role").map_err(g)?;
            let lstatus: Option<i16> = r.try_get("last_status").map_err(g)?;
            let lturn: Option<i16> = r.try_get("last_turn").map_err(g)?;
            let lply: Option<i64> = r.try_get("last_ply").map_err(g)?;
            let wpk: Option<String> = r.try_get("white_pk").map_err(g)?;
            let bpk: Option<String> = r.try_get("black_pk").map_err(g)?;
            let wl: Option<i64> = r.try_get("white_left").map_err(g)?;
            let bl: Option<i64> = r.try_get("black_left").map_err(g)?;
            let lmd: Option<i64> = r.try_get("last_move_daa").map_err(g)?;
            let lobs: Option<i64> = r.try_get("last_observed_at").map_err(g)?;
            // The coin the index last saw: the opening until a game coin is observed.
            let (coin_tx, coin_idx, coin_redeem, coin_amount) = match (&ltx, lidx, &lredeem) {
                (Some(t), Some(i), Some(rh)) => (t.clone(), i as u32, rh.clone(), (deposit as u64) * 2),
                _ => (gtx.clone(), gidx as u32, redeem_hex.clone(), deposit as u64),
            };
            // Batch v5: keyless steps pay their fee from the coin, so the value is read from the chain.
            let slack = if table.seat && ltx.is_some() { 3 * SEAT_FEE_CAP } else { 0 };
            let observations = if live {
                let addr = hex::decode(&coin_redeem).map(|b| p2sh_address(&b)).unwrap_or_default();
                chain.utxos(&addr).await.ok()
            } else {
                None
            };
            let (unspent, coin_amount) = observed_game_coin(observations.as_deref(), &coin_tx, coin_idx, coin_amount, slack);
            let mut v = game_json(GameView {
                seq, gtx, gidx, cid, opener_pk, color, deposit, registered_at, coin_tx, coin_idx, unspent,
                lrole, lstatus, lturn, lply, wpk, bpk, wl, bl, lmd, lobs,
            });
            // the board page and the payout sender build from the coin itself.
            v["current_coin"]["redeem_hex"] = json!(coin_redeem.clone());
            v["current_coin"]["value_sompi"] = json!(coin_amount);
            v["current_coin"]["address"] = json!(hex::decode(&coin_redeem).map(|b| p2sh_address(&b)).unwrap_or_default());
            v["state"] = crate::chess_moves::coin_state(table, &coin_redeem);
            if v["state"].is_null() && table.seat {
                if let Some(o) = hex::decode(&coin_redeem).ok().and_then(|b| parse_opening(table, &b).ok()) {
                    let seated = o.joiner_pk.map(|j| j != [0u8; 32]).unwrap_or(false);
                    v["state"] = json!({ "member": if seated { "seat" } else { "opening" }, "fields": {
                        "opener_pk": hex::encode(o.opener_pk), "commit": o.commit.map(hex::encode), "deposit": o.deposit,
                        "fee_bps": o.fee_bps, "owner_pk": o.owner_pk.map(hex::encode),
                        "joiner_pk": o.joiner_pk.map(hex::encode), "salt": o.salt.map(hex::encode) } });
                    v["forfeit_after_daa"] = json!(table.clock_initial);
                }
            }
            v["template_hash"] = json!(table.template_hash);
            Ok(v)
        }
        .await;
        match parsed {
            Ok(v) => games.push(v),
            Err(e) => {
                return fail(
                    StatusCode::SERVICE_UNAVAILABLE,
                    format!("Game storage is unreadable: {e}"),
                )
            }
        }
    }
    let next = if rows.len() as i64 == limit {
        last_seq
    } else {
        None
    };
    (
        StatusCode::OK,
        Json(json!({
            "success": true,
            "table": summary(table),
            "games": games,
            "next_cursor": next,
        })),
    )
}

pub struct GameView {
    pub seq: i64,
    pub gtx: String,
    pub gidx: i32,
    pub cid: String,
    pub opener_pk: String,
    pub color: i16,
    pub deposit: i64,
    pub registered_at: i64,
    pub coin_tx: String,
    pub coin_idx: u32,
    pub unspent: Option<bool>,
    pub lrole: Option<String>,
    pub lstatus: Option<i16>,
    pub lturn: Option<i16>,
    pub lply: Option<i64>,
    pub wpk: Option<String>,
    pub bpk: Option<String>,
    pub wl: Option<i64>,
    pub bl: Option<i64>,
    pub lmd: Option<i64>,
    pub lobs: Option<i64>,
}

fn observed_game_coin(
    list: Option<&[Utxo]>,
    tx: &str,
    index: u32,
    gross: u64,
    slack: u64,
) -> (Option<bool>, Option<u64>) {
    // Gross deposits bound the coin. They cannot establish its actual
    // balance after a step paid fees, or prove that it is still unspent.
    let Some(items) = list else { return (None, None) };
    let mut matches = items.iter().filter(|u| u.tx_id == tx && u.index == index);
    let Some(coin) = matches.next() else { return (Some(false), None) };
    if matches.next().is_some() || coin.amount > gross || gross - coin.amount > slack {
        return (None, None);
    }
    (Some(true), Some(coin.amount))
}

/// One listed game. The status comes from the last verified coin: waiting while the
/// opening is unspent, opening_spent once it is gone and no game coin is recorded,
/// then live or ended from the recorded game coin.
pub fn game_json(v: GameView) -> Value {
    let status = match (v.lstatus, v.unspent) {
        (None, Some(false)) => "opening_spent",
        (s, _) => phase_of(s.map(|x| x as i64)),
    };
    json!({
        "covenant_id": v.cid,
        "genesis_tx_id": v.gtx,
        "outpoint_index": v.gidx,
        "status": status,
        "status_note": match status {
            "waiting" => "The opening coin waits for a second player with the same deposit.",
            "opening_spent" => "The opening coin was spent (joined or cancelled); no later coin of this game has been recorded yet.",
            "live" => "A game coin of this table is recorded; play continues on chain.",
            "seated" => "Both players are seated; the colours are drawn when the opener reveals. With no reveal within the table clock anyone may send forfeit and the joiner wins.",
            _ => "The game has a result. Check the payout record for the recipients and applicable fees.",
        },
        "member": v.lrole.unwrap_or_else(|| "opening".into()),
        "current_coin": { "tx_id": v.coin_tx, "index": v.coin_idx, "unspent": v.unspent },
        "opener_pk": v.opener_pk,
        "opener_color": match v.color { 0 => "white", 1 => "black", _ => "drawn" },
        "deposit_sompi": v.deposit,
        "result": v.lstatus.map(|s| result_of(s as i64)).unwrap_or(Value::Null),
        "turn": v.lturn.map(|t| if t == 0 { "white" } else { "black" }),
        "ply": v.lply,
        "white_pk": v.wpk,
        "black_pk": v.bpk,
        "white_left_daa": v.wl,
        "black_left_daa": v.bl,
        "last_move_daa": v.lmd,
        "registered_at": v.registered_at,
        "last_observed_at": v.lobs,
        "cursor": v.seq,
    })
}

#[cfg(test)]
mod plan_tests {
    use super::opening_plan_guidance;

    #[test]
    fn chess_summary_explains_draw_fees_without_overwriting_published_rules() {
        let registry: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string("tests/fixtures/chess_table_registry_fee.json").unwrap(),
        )
        .unwrap();
        let mut table = super::parse_registry(&registry).unwrap().tables.remove(0);
        let original = table.raw["fee"]["rule"].clone();
        assert_eq!(super::summary(&table)["fee"]["rule"], original);
        table.raw["fee"].as_object_mut().unwrap().remove("rule");
        let summary = super::summary(&table);
        let line = summary["fee"]["rule"].as_str().unwrap();
        assert!(line.contains("win or a draw"), "{line}");
        assert!(line.contains("stays in the covenant"), "{line}");
        table.raw["fee"]["listing"] = serde_json::json!({"fee_bps": 125});
        table.raw["fee"]["rule"] = serde_json::Value::Null;
        let summary = super::summary(&table);
        let line = summary["fee"]["rule"].as_str().unwrap();
        assert!(line.contains("win or a draw"), "{line}");
        assert!(line.contains("event fee vault"), "{line}");
        assert!(!line.contains("stays in the covenant"));
        table.fee = None;
        assert!(super::summary(&table)["fee"].is_null());
    }

    #[test]
    fn opening_preview_never_instructs_a_legacy_wire_broadcast() {
        let ok = opening_plan_guidance(true);
        assert!(ok.contains("cannot be submitted through /broadcast"));
        assert!(opening_plan_guidance(false).contains("unavailable"));
        for guidance in [ok, opening_plan_guidance(false)] {
            assert!(guidance.contains("No transaction was sent"));
            assert!(!guidance.contains("POST") && !guidance.contains("wire_hex"));
        }
    }
}

#[cfg(all(test, covex_private_sources))]
mod tests {
    use super::*;

    #[test]
    fn script_num8_round_trip_matches_silverc_form() {
        assert_eq!(script_num8(-1).unwrap(), [1, 0, 0, 0, 0, 0, 0, 0x80]);
        assert_eq!(script_num8(5).unwrap(), [5, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(script_num8(-300).unwrap(), [0x2c, 1, 0, 0, 0, 0, 0, 0x80]);
        assert!(script_num8(i64::MIN).is_none());
        assert!(script_num8_decode([0, 0, 0, 0, 0, 0, 0, 0x80]).is_none());
        for v in [
            0i64,
            1,
            -1,
            63,
            -63,
            64,
            -64,
            255,
            -256,
            6000,
            -6000,
            i64::MAX,
            -i64::MAX,
        ] {
            assert_eq!(script_num8_decode(script_num8(v).unwrap()), Some(v), "{v}");
        }
    }

    /// The pinned compiler and this encoder must give the same state bytes for negative ints
    /// (chess en passant, psrc, pdst start at minus 1). Needs SILVERC_PATH; skipped without it.
    #[test]
    fn negative_state_ints_match_the_compiler() {
        let Ok(silverc) = std::env::var("SILVERC_PATH") else {
            return;
        };
        let dir = std::env::temp_dir().join(format!("covex-negnum-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("n.sil");
        std::fs::write(&src, "pragma silverscript ^0.1.0;\ncontract N(int init_a, int init_b, int init_c) {\n    int a = init_a;\n    int b = init_b;\n    int c = init_c;\n    entry go() { require(a + b == c); }\n}\n").unwrap();
        let vals = [-1i64, 6000, -300];
        let ctor = serde_json::json!(vals
            .iter()
            .map(|v| serde_json::json!({"kind": "int", "value": v}))
            .collect::<Vec<_>>());
        std::fs::write(dir.join("c.json"), ctor.to_string()).unwrap();
        let out = dir.join("o.json");
        let st = std::process::Command::new(silverc)
            .arg(&src)
            .arg("--constructor-args")
            .arg(dir.join("c.json"))
            .arg("-o")
            .arg(&out)
            .status()
            .unwrap();
        assert!(st.success());
        let art: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&out).unwrap()).unwrap();
        let first = match &art["contracts"] {
            serde_json::Value::Array(v) => v[0].clone(),
            serde_json::Value::Object(m) => m.values().next().unwrap().clone(),
            _ => panic!("no contracts"),
        };
        let c = &first["compiled"];
        let code: Vec<u8> = c["bytecode"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x.as_u64().unwrap() as u8)
            .collect();
        let (off, len) = (
            c["state_span"]["offset"].as_u64().unwrap() as usize,
            c["state_span"]["len"].as_u64().unwrap() as usize,
        );
        let fields = vec![
            ("a".to_string(), Field::Int),
            ("b".to_string(), Field::Int),
            ("c".to_string(), Field::Int),
        ];
        let mut m = serde_json::Map::new();
        for (n, v) in ["a", "b", "c"].iter().zip(vals) {
            m.insert(n.to_string(), serde_json::json!(v));
        }
        let mine = crate::event_templates::encode_state(&fields, &m).unwrap();
        assert_eq!(hex::encode(&mine), hex::encode(&code[off..off + len]));
        let tpl = Template {
            role: String::new(),
            template_hash: String::new(),
            prefix: vec![],
            suffix: vec![],
            state_len: len,
            fields,
        };
        let back = decode_state(&tpl, &code[off..off + len]).unwrap();
        assert!(matches!(back.get("a"), Some(FieldValue::Int(-1))));
        assert!(matches!(back.get("c"), Some(FieldValue::Int(-300))));
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn registry() -> Registry {
        let raw = std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/chess_table_registry.json"
        ))
        .expect("fixture");
        parse_registry(&serde_json::from_str(&raw).unwrap()).expect("registry parses")
    }

    fn key(seed: u8) -> [u8; 32] {
        let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &[seed; 32]).unwrap();
        kp.x_only_public_key().0.serialize()
    }

    fn spk(pk: &[u8; 32]) -> String {
        format!("20{}ac", hex::encode(pk))
    }

    fn req(pk: &[u8; 32], color: i64, deposit: u64) -> PrepareOpenRequest {
        PrepareOpenRequest {
            opener_pk_hex: hex::encode(pk),
            opener_color: color,
            deposit_sompi: deposit,
            outpoint_hex: "21".repeat(32),
            outpoint_index: 0,
            input_amount: deposit + 10_000_000,
            change_sompi: 9_000_000,
            spender_script_hex: spk(pk),
            block_daa_score: None,
            pubkey_hex: None,
            signature_hex: None,
            fee_bps: None,
            fee_owner_pk: None,
            commit_hex: None,
            listing_id_hex: None,
        }
    }

    fn fee_raw() -> Value {
        serde_json::from_str(
            &std::fs::read_to_string(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/tests/fixtures/chess_table_registry_fee.json"
            ))
            .unwrap(),
        )
        .unwrap()
    }

    const TEN_FEE: &str = "81a4f3ba982b8b0c95b8e320ae0be299dedf5e3948557ca3b0b566cb992ac7a1";
    const THIRTY_FEE: &str = "5de9ff5eb8346fbbead0a08cf08400dfe74aba34fc69a791a855a5f55a6ad3de";

    #[test]
    fn fee_registry_has_the_o03_tables_and_no_owner_key_by_default() {
        let reg = parse_registry(&fee_raw()).expect("fee registry parses");
        let ten = reg.table(TEN_FEE).expect("10 min fee table");
        let thirty = reg.table(THIRTY_FEE).expect("30 min fee table");
        assert_eq!(
            ten.mux.template_hash,
            "8f8049d17fbdf8210629f853c2c2b63837473e9931b3ddcf32d9ee42cb97def3"
        );
        assert_eq!(ten.mux.template_hash, thirty.mux.template_hash);
        assert_eq!(ten.open.state_len, 93);
        assert_eq!(
            ten.fee,
            Some(FeeRule {
                default_bps: 200,
                owner_pk: None
            })
        );
        assert!(!ten.listed && !thirty.listed);
        assert_eq!(summary(ten)["fee"]["default_bps"], 200);
        assert_eq!(summary(ten)["fee"]["owner_key_set"], false);
        // Schema 1 tables still parse and carry no fee.
        assert!(registry().tables.iter().all(|t| t.fee.is_none()));
    }

    #[test]
    fn fee_open_redeem_matches_the_pinned_silverc_compile() {
        let reg = parse_registry(&fee_raw()).unwrap();
        let t = reg.table(TEN_FEE).unwrap();
        let compiled = hex::decode(
            include_str!("../tests/fixtures/chess_open_10min_fee200_compiled.hex").trim(),
        )
        .unwrap();
        let o = parse_opening(t, &compiled).expect("the pinned fee opening parses");
        assert_eq!(
            (o.color, o.deposit, o.fee_bps, o.owner_pk),
            (0, 50_000_000, Some(200), Some([0u8; 32]))
        );
        assert_eq!(
            open_redeem_with_fee(t, &o.opener_pk, 0, 50_000_000, 200, &[0u8; 32]),
            compiled
        );
        assert!(parse_opening(reg.table(THIRTY_FEE).unwrap(), &compiled).is_err());
    }

    #[test]
    fn fee_open_needs_the_operator_owner_key_and_a_fee_in_range() {
        // the fee owner is the opener's own key (default) or a house fee key, and
        // the listed fee is 1% to 2%. The registry operator key no longer decides it.
        let raw = fee_raw();
        let reg = parse_registry(&raw).unwrap();
        let t = reg.table(TEN_FEE).unwrap();
        let pk = key(7);
        let (redeem, o, _) =
            check_open(t, &req(&pk, 1, 600_000_000)).expect("default fee, opener owns it");
        assert_eq!((o.fee_bps, o.owner_pk), (Some(200), Some(pk)));
        assert_eq!(parse_opening(t, &redeem).unwrap(), o);
        let house = crate::covex_games::HOUSE_FEE_OWNERS[0];
        let mut r = req(&pk, 0, 600_000_000);
        r.fee_owner_pk = Some(house.into());
        let (_, o, _) = check_open(t, &r).expect("house fee key");
        assert_eq!(hex::encode(o.owner_pk.unwrap()), house);
        r.fee_owner_pk = Some(hex::encode(key(9)));
        assert!(
            check_open(t, &r).is_err(),
            "a stranger cannot be named fee owner"
        );
        for (fee, ok) in [
            (0, false),
            (99, false),
            (100, true),
            (150, true),
            (200, true),
            (201, false),
            (5000, false),
            (-1, false),
        ] {
            let mut r = req(&pk, 0, 600_000_000);
            r.fee_bps = Some(fee);
            assert_eq!(check_open(t, &r).is_ok(), ok, "fee {fee}");
        }
        let mut bad = raw.clone();
        bad["tables"][0]["fee"]["owner_pk_hex"] = json!("00".repeat(31));
        assert!(parse_registry(&bad).is_err());
        let mut r = req(&pk, 0, 600_000_000);
        r.fee_bps = Some(100);
        assert!(
            check_open(registry().tables.first().unwrap(), &r).is_err(),
            "a schema 1 table has no fee"
        );
    }

    #[test]
    fn fee_held_wins_list_as_wins() {
        assert_eq!(result_of(4), json!("white"));
        assert_eq!(result_of(5), json!("black"));
        assert_eq!(result_of(3), json!("draw"));
    }

    #[test]
    fn registry_has_both_flagship_tables() {
        let reg = registry();
        let ten = reg
            .table("52e35798b56233c4bafb49de955d34dafc8b8706e8a38c85e3ac7a579bfc63ad")
            .expect("10 min");
        let thirty = reg
            .table("59dedbe7ca536fb39b240d235838b3b6526a4d31f295f16544848aaabf68561f")
            .expect("30 min");
        assert_eq!(
            (ten.name.as_str(), ten.clock_initial),
            ("Chess 10 min", 6000)
        );
        assert_eq!(
            (thirty.name.as_str(), thirty.clock_initial),
            ("Chess 30 min", 18000)
        );
        assert!(!ten.listed && !thirty.listed);
        assert_eq!(ten.mux.template_hash, thirty.mux.template_hash);
        assert_eq!(ten.route_templates, thirty.route_templates);
        assert_ne!(
            ten.open.suffix, thirty.open.suffix,
            "the clock is a code constant of the opening"
        );
        assert_eq!(
            ten.routes
                .iter()
                .map(|r| r.role.as_str())
                .collect::<Vec<_>>(),
            [
                "pawn",
                "knight",
                "vert",
                "horiz",
                "diag",
                "king",
                "castle",
                "castle_challenge"
            ]
        );
    }

    #[test]
    fn a_tampered_registry_is_refused() {
        let raw: Value = serde_json::from_str(
            &std::fs::read_to_string(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/tests/fixtures/chess_table_registry.json"
            ))
            .unwrap(),
        )
        .unwrap();
        let mut bad = raw.clone();
        bad["tables"][0]["route_templates_hex"] = json!("00".repeat(256));
        assert!(parse_registry(&bad).is_err());
        let mut bad = raw.clone();
        bad["tables"][0]["template_hash"] = json!("11".repeat(32));
        assert!(parse_registry(&bad).is_err());
        let mut bad = raw.clone();
        bad["compiler"]["silverc_sha256"] = json!("deadbeef");
        assert!(parse_registry(&bad).is_err());
        let mut bad = raw;
        bad["tables"][1]["routes"]
            .as_array_mut()
            .unwrap()
            .swap(0, 1);
        assert!(parse_registry(&bad).is_err());
    }

    #[test]
    fn open_redeem_matches_the_silverc_compile_of_the_same_state() {
        // tests/fixtures/chess_open_10min_compiled.hex is silverc 1548bbdd output for the
        // harness constructor (opener key 1b84..., white, 0.5 KAS).
        let reg = registry();
        let t = reg
            .table("52e35798b56233c4bafb49de955d34dafc8b8706e8a38c85e3ac7a579bfc63ad")
            .unwrap();
        let compiled =
            hex::decode(include_str!("../tests/fixtures/chess_open_10min_compiled.hex").trim())
                .unwrap();
        let o = parse_opening(t, &compiled).expect("the compiled opening parses");
        assert_eq!((o.color, o.deposit), (0, 50_000_000));
        assert_eq!(open_redeem(t, &o.opener_pk, o.color, o.deposit), compiled);
        let thirty = reg
            .table("59dedbe7ca536fb39b240d235838b3b6526a4d31f295f16544848aaabf68561f")
            .unwrap();
        assert!(
            parse_opening(thirty, &compiled).is_err(),
            "a 10 minute opening is not a 30 minute game"
        );
    }

    #[test]
    fn prepare_open_checks_key_colour_deposit_and_funding_key() {
        let reg = registry();
        let t = &reg.tables[0];
        let pk = key(7);
        let (redeem, o, warnings) = check_open(t, &req(&pk, 1, 600_000_000)).expect("ok");
        assert_eq!((o.color, o.deposit), (1, 600_000_000));
        assert!(warnings.is_empty());
        assert_eq!(parse_opening(t, &redeem).unwrap(), o);
        assert!(p2sh_address(&redeem).starts_with("kaspa:p"));
        assert!(check_open(t, &req(&pk, 2, 600_000_000)).is_err());
        assert!(check_open(t, &req(&pk, 0, 0)).is_err());
        let mut r = req(&pk, 0, 600_000_000);
        r.spender_script_hex = spk(&key(8));
        assert!(
            check_open(t, &r).is_err(),
            "funding from another key would leave the cancel to a key the opener may not hold"
        );
        let mut r = req(&pk, 0, 600_000_000);
        r.opener_pk_hex = "00".repeat(32);
        r.spender_script_hex = format!("20{}ac", "00".repeat(32));
        assert!(check_open(t, &r).is_err());
        let mut r = req(&pk, 0, 600_000_000);
        r.input_amount = 600_000_000;
        assert!(check_open(t, &r).is_err());
        let (_, _, w) = check_open(t, &req(&pk, 0, 1_000_000)).unwrap();
        assert_eq!(w.len(), 2, "small deposits warn, never refuse");
    }

    fn mux_redeem(
        t: &Table,
        white: &[u8; 32],
        black: &[u8; 32],
        deposit: i64,
        ply: i64,
        status: i64,
    ) -> Vec<u8> {
        let mut s = Vec::new();
        push(&mut s, &hex::decode(&t.mux.template_hash).unwrap());
        push(&mut s, &t.route_templates);
        push(&mut s, white);
        push(&mut s, black);
        push(&mut s, &[0u8; 64]);
        let int = |s: &mut Vec<u8>, v: i64| {
            s.push(0x08);
            s.extend_from_slice(&script_num8(v).unwrap());
        };
        int(&mut s, ply % 2); // turn
        int(&mut s, status);
        int(&mut s, deposit);
        push(&mut s, &[1, 1, 1, 1]);
        for v in [-1, -1, -1, 0, 0, 3, 5000, 4000, 474_000_000, ply] {
            int(&mut s, v);
        }
        let mut r = t.mux.prefix.clone();
        r.extend_from_slice(&s);
        r.extend_from_slice(&t.mux.suffix);
        r
    }

    #[test]
    fn a_router_coin_decodes_and_must_fit_its_game() {
        let reg = registry();
        let t = &reg.tables[0];
        let (w, b) = (key(1), key(2));
        let r = mux_redeem(t, &w, &b, 600_000_000, 3, 0);
        let c = parse_game_coin(t, &r).expect("router parses");
        assert_eq!(
            (
                c.role.as_str(),
                c.ply,
                c.turn,
                c.status,
                c.white_left,
                c.black_left
            ),
            ("router", 3, 1, 0, 5000, 4000)
        );
        assert!(coin_fits_game(&c, &w, 0, 600_000_000).is_ok());
        assert!(
            coin_fits_game(&c, &w, 1, 600_000_000).is_err(),
            "the opener sits in its colour"
        );
        assert!(
            coin_fits_game(&c, &w, 0, 700_000_000).is_err(),
            "the deposit is fixed at open"
        );
        let mut other = r.clone();
        let at = t.mux.prefix.len() + 34;
        other[at] ^= 1; // a route template byte
        assert!(
            parse_game_coin(t, &other).is_err(),
            "a coin naming other workers is not this table"
        );
        assert!(parse_game_coin(t, &t.open.prefix).is_err());
    }

    struct FakeChain {
        utxos: HashMap<String, Vec<Utxo>>,
        ids: HashMap<(String, u32), String>,
    }

    impl ChessChain for FakeChain {
        fn utxos<'a>(&'a self, address: &'a str) -> BoxFut<'a, Result<Vec<Utxo>, String>> {
            Box::pin(async move { Ok(self.utxos.get(address).cloned().unwrap_or_default()) })
        }
        fn covenant_ids<'a>(
            &'a self,
            _address: &'a str,
        ) -> BoxFut<'a, Option<HashMap<(String, u32), String>>> {
            Box::pin(async move { Some(self.ids.clone()) })
        }
    }

    #[tokio::test]
    async fn check_coin_needs_the_unspent_coin_its_value_and_its_covenant_id() {
        let reg = registry();
        let t = &reg.tables[0];
        let pk = key(3);
        let redeem = open_redeem(t, &pk, 0, 600_000_000);
        let addr = p2sh_address(&redeem);
        let tx = "ab".repeat(32);
        let mut chain = FakeChain {
            utxos: HashMap::new(),
            ids: HashMap::new(),
        };
        assert_eq!(
            check_coin(&chain, &redeem, &tx, 0, 600_000_000)
                .await
                .unwrap_err()
                .0,
            StatusCode::CONFLICT
        );
        chain.utxos.insert(
            addr.clone(),
            vec![Utxo {
                tx_id: tx.clone(),
                index: 0,
                amount: 500_000_000,
            }],
        );
        assert!(
            check_coin(&chain, &redeem, &tx, 0, 600_000_000)
                .await
                .is_err(),
            "wrong value"
        );
        chain.utxos.insert(
            addr.clone(),
            vec![Utxo {
                tx_id: tx.clone(),
                index: 0,
                amount: 600_000_000,
            }],
        );
        assert!(
            check_coin(&chain, &redeem, &tx, 0, 600_000_000)
                .await
                .is_err(),
            "no covenant id"
        );
        chain.ids.insert((tx.clone(), 0), "cd".repeat(32));
        let (a, id) = check_coin(&chain, &redeem, &tx, 0, 600_000_000)
            .await
            .unwrap();
        assert_eq!((a, id), (addr, "cd".repeat(32)));
    }

    #[test]
    fn covenant_lines_parse_only_full_ids() {
        let tx = "aa".repeat(32);
        let id = "bb".repeat(32);
        let m = parse_covenant_lines(&format!("{tx} 0 {id} 0\n{tx} 1\n{tx} 2 xyz\nnot a line\n"));
        assert_eq!(m.len(), 1);
        assert_eq!(m.get(&(tx, 0)), Some(&id));
    }
}

#[cfg(test)]
mod game_view_tests {
    use super::{game_json, GameView};
    use serde_json::json;

    #[test]
    fn game_amount_requires_an_unambiguous_observation_of_the_exact_coin() {
        let tx = "aa".repeat(32);
        let gross = 1_000_000_000;
        let slack = 3 * super::SEAT_FEE_CAP;
        let coin = |amount| super::Utxo { tx_id: tx.clone(), index: 1, amount };
        let read = |rows: &[super::Utxo]| super::observed_game_coin(Some(rows), &tx, 1, gross, slack);
        assert_eq!(read(&[coin(999_000_000)]), (Some(true), Some(999_000_000)));
        assert_eq!(super::observed_game_coin(None, &tx, 1, gross, slack), (None, None));
        assert_eq!(read(&[]), (Some(false), None));
        assert_eq!(read(&[super::Utxo { index: 0, ..coin(gross) }]), (Some(false), None));
        assert_eq!(read(&[coin(gross), coin(gross)]), (None, None));
        assert_eq!(read(&[coin(gross - slack)]), (Some(true), Some(gross - slack)));
        for bad in [gross + 1, gross - slack - 1, u64::MAX] {
            assert_eq!(read(&[coin(bad)]), (None, None));
        }
    }

    #[test]
    fn result_alone_does_not_determine_fee_destination_or_payout() {
        for status in 1..=6 {
            let game = game_json(view(Some(status), Some(true)));
            let note = game["status_note"].as_str().unwrap();
            assert!(note.contains("applicable fees"), "{note}");
            assert!(!note.contains("stays in the covenant"));
            assert!(!note.contains("already paid"));
        }
    }

    fn view(lstatus: Option<i16>, unspent: Option<bool>) -> GameView {
        GameView {
            seq: 9,
            gtx: "aa".repeat(32),
            gidx: 0,
            cid: "bb".repeat(32),
            opener_pk: "cc".repeat(32),
            color: 1,
            deposit: 600_000_000,
            registered_at: 1,
            coin_tx: "aa".repeat(32),
            coin_idx: 0,
            unspent,
            lrole: lstatus.map(|_| "router".to_string()),
            lstatus,
            lturn: None,
            lply: None,
            wpk: None,
            bpk: None,
            wl: None,
            bl: None,
            lmd: None,
            lobs: None,
        }
    }

    #[test]
    fn listed_status_follows_the_last_verified_coin_and_has_no_totals() {
        assert_eq!(game_json(view(None, Some(true)))["status"], "waiting");
        assert_eq!(game_json(view(None, None))["status"], "waiting");
        assert_eq!(
            game_json(view(None, Some(false)))["status"],
            "opening_spent"
        );
        assert_eq!(game_json(view(Some(0), Some(false)))["status"], "live");
        let ended = game_json(view(Some(2), Some(false)));
        assert_eq!(
            (ended["status"].clone(), ended["result"].clone()),
            (json!("ended"), json!("black"))
        );
        assert_eq!(game_json(view(Some(3), None))["result"], "draw");
        assert_eq!(game_json(view(None, Some(true)))["opener_color"], "black");
        for v in [game_json(view(None, Some(true)))] {
            let text = v.to_string();
            assert!(!text.contains("total") && !text.contains("count"));
        }
    }
}
