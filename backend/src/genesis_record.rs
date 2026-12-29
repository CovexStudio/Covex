//! Deploy record for bound (covenant id) genesis coins, and the current coin of a covenant id.
//!
//! Generic layer items 4 and 5.
//!
//! Item 4. A complex covenant is born by a version 1 transaction whose output carries a covenant
//! binding. The person signs and sends it through the engine gated POST /covenant/broadcast (the
//! same normal flow every Covex user goes through, check_only first). That route submits but never
//! wrote the deploy record that the fixed builder kinds get from /covenant/p2sh/deploy, so Explore
//! (which names only deploy-record rows) never saw it. POST /covenant/p2sh/record-genesis-deploy
//! is that missing step. It trusts nothing the caller says:
//!   * the coin (tx, index) must be unspent at the P2SH address of the redeem the caller names, on
//!     OUR node, and must carry a covenant id (the node's own answer, not the caller's);
//!   * the creator is whoever funded the transaction, read from the public index (input 0), and
//!     every input must be a plain pay to key coin: a coin born by spending another covenant coin
//!     (a move in somebody's game) is a successor, not a genesis, and is refused;
//!   * a covenant id can be recorded once; the same id from the same transaction is idempotent.
//!     Then it writes the same three rows as the builder deploy (p2sh_covenants, covenants,
//!     classification_source = deploy-record) plus genesis_covenant_id and the first current coin.
//!
//! Item 5. A bound covenant moves: its first coin is spent into a successor at another address.
//! app.covenant_current_coin keeps, per covenant id, the latest coin somebody proved to us
//! (POST /covenant-coin/:id/observe re-checks it on the node). Explore follows the id to that
//! coin and re-reads the node on every request (no cache), so a covenant stays on Explore while
//! any coin of it is unspent and leaves when none is.
//!
//! The table is created here with IF NOT EXISTS and not by the migrator, so rolling covex-backend
//! back to an older binary still boots.

use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::Path;
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use kaspa_wrpc_client::KaspaRpcClient;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::chess_tables::{check_coin, p2sh_address, ChessChain, NodeChain};
use crate::db::Db;
use kaspa_rpc_core::api::rpc::RpcApi;

type Reply = (StatusCode, Json<Value>);

pub const DEPLOY_KIND: &str = "bound_genesis";
/// a covenant started INSIDE a call of another recorded covenant (KIP-20 genesis authorized
/// by the parent's coin). Recorded with this kind and linked to its parent in app.covenant_parent.
pub const CHILD_KIND: &str = "bound_child";
const MAX_REDEEM_BYTES: usize = 10_000;

fn fail(status: StatusCode, msg: impl Into<String>) -> Reply {
    (
        status,
        Json(json!({ "success": false, "error": msg.into() })),
    )
}

fn is_hex32(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn routes() -> Router {
    Router::new()
        .route("/covenant/p2sh/record-genesis-deploy", post(record_handler))
        .route("/covenant-coin/:cid", get(current_handler))
        .route("/covenant-coin/:cid/observe", post(observe_handler))
        .route("/covenant-coin/:cid/children", get(children_handler))
        .route("/covenant-coins", get(list_handler))
}

// ── Storage ────────────────────────────────────────────────────────────────────

pub const DDL: &str = "CREATE TABLE IF NOT EXISTS app.covenant_current_coin (
    covenant_id text PRIMARY KEY,
    tx_id text NOT NULL,
    outpoint_index integer NOT NULL,
    redeem_hex text NOT NULL,
    address text NOT NULL,
    value_sompi bigint NOT NULL,
    observed_at bigint NOT NULL DEFAULT EXTRACT(epoch FROM now())::bigint
)";

/// which recorded covenant started a child covenant. Created here (IF NOT EXISTS), so a
/// rollback binary still boots and simply ignores it.
pub const CHILD_DDL: &str = "CREATE TABLE IF NOT EXISTS app.covenant_parent (
    child_covenant_id text PRIMARY KEY,
    parent_covenant_id text NOT NULL,
    genesis_tx_id text NOT NULL,
    outpoint_index integer NOT NULL,
    authorizing_tx_id text NOT NULL,
    authorizing_index integer NOT NULL,
    recorded_at bigint NOT NULL DEFAULT EXTRACT(epoch FROM now())::bigint
)";

static READY: tokio::sync::OnceCell<()> = tokio::sync::OnceCell::const_new();

pub async fn ensure_store(db: &Db) -> Result<(), String> {
    READY
        .get_or_try_init(|| async {
            sqlx::query(DDL).execute(db).await.map(|_| ()).map_err(|e| e.to_string())?;
            sqlx::query(CHILD_DDL).execute(db).await.map(|_| ()).map_err(|e| e.to_string())?;
            sqlx::query("CREATE INDEX IF NOT EXISTS covenant_parent_by_parent ON app.covenant_parent (parent_covenant_id)")
                .execute(db)
                .await
                .map(|_| ())
                .map_err(|e| e.to_string())
        })
        .await
        .map(|_| ())
}

#[derive(Clone, Debug, PartialEq)]
pub struct CurrentCoin {
    pub covenant_id: String,
    pub tx_id: String,
    pub index: u32,
    pub redeem_hex: String,
    pub address: String,
    pub value_sompi: u64,
}

pub async fn read_current(db: &Db, covenant_id: &str) -> Result<Option<CurrentCoin>, String> {
    ensure_store(db).await?;
    let row = sqlx::query_as::<_, (String, String, i32, String, String, i64)>(
        "SELECT covenant_id, tx_id, outpoint_index, redeem_hex, address, value_sompi FROM app.covenant_current_coin WHERE covenant_id = $1",
    )
    .bind(covenant_id)
    .fetch_optional(db)
    .await
    .map_err(|e| e.to_string())?;
    Ok(row.map(|r| CurrentCoin {
        covenant_id: r.0,
        tx_id: r.1,
        index: r.2.max(0) as u32,
        redeem_hex: r.3,
        address: r.4,
        value_sompi: r.5.max(0) as u64,
    }))
}

pub async fn write_current(db: &Db, c: &CurrentCoin) -> Result<(), String> {
    ensure_store(db).await?;
    sqlx::query(
        "INSERT INTO app.covenant_current_coin (covenant_id, tx_id, outpoint_index, redeem_hex, address, value_sompi)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (covenant_id) DO UPDATE SET tx_id = excluded.tx_id, outpoint_index = excluded.outpoint_index,
           redeem_hex = excluded.redeem_hex, address = excluded.address, value_sompi = excluded.value_sompi,
           observed_at = EXTRACT(epoch FROM now())::bigint",
    )
    .bind(&c.covenant_id)
    .bind(&c.tx_id)
    .bind(c.index as i32)
    .bind(&c.redeem_hex)
    .bind(&c.address)
    .bind(c.value_sompi as i64)
    .execute(db)
    .await
    .map(|_| ())
    .map_err(|e| e.to_string())
}

// ── Who funded the genesis ─────────────────────────────────────────────────────

/// What the public index says about the funding of one transaction.
#[derive(Clone, Debug, PartialEq)]
pub struct Funding {
    /// input 0's previous address: who signed for the first coin spent.
    pub creator: String,
    /// every input spends a plain pay to key coin (no covenant or script hash coin).
    pub all_plain: bool,
}

/// Read the funding from the index's transaction document (same document and checks as
/// payer_resolver::parse_payer; the creator is input 0's previous address).
pub fn parse_funding(body: &str, expected_tx_id: &str) -> Result<Funding, String> {
    let creator = crate::payer_resolver::parse_payer(body, expected_tx_id)?;
    let v: Value = serde_json::from_str(body).map_err(|e| format!("not JSON: {e}"))?;
    let inputs = v
        .get("inputs")
        .and_then(|i| i.as_array())
        .ok_or("document carries no inputs array")?;
    let mut all_plain = !inputs.is_empty();
    for input in inputs {
        let a = input
            .get("previous_outpoint_address")
            .and_then(|a| a.as_str())
            .unwrap_or_default();
        // mainnet pay to key addresses start kaspa:q (schnorr) or kaspa:q.. ecdsa; script hash is kaspa:p.
        if !a.starts_with("kaspa:q") {
            all_plain = false;
        }
    }
    Ok(Funding { creator, all_plain })
}

/// One output of a transaction as the public index shows it.
#[derive(Clone, Debug, PartialEq)]
pub struct TxOut {
    pub index: u32,
    pub address: String,
    pub amount: u64,
    pub covenant_id: Option<String>,
}

/// What the public index says a transaction spent and made (used by the lineage rule).
#[derive(Clone, Debug, PartialEq, Default)]
pub struct TxView {
    pub spends: Vec<(String, u32)>,
    pub outputs: Vec<TxOut>,
    /// The signature script of each input, same order as `spends` (empty when the index sent none).
    /// For a P2SH input its last data push is the redeem script of the coin being spent.
    pub sig_scripts: Vec<Vec<u8>>,
}

/// Read the spent outpoints and the outputs (with their covenant ids) from the index document.
/// An unaccepted transaction, another transaction id, or a document without inputs is an error.
pub fn parse_tx_view(body: &str, expected_tx_id: &str) -> Result<TxView, String> {
    let v: Value = serde_json::from_str(body).map_err(|e| format!("not JSON: {e}"))?;
    if v.get("transaction_id")
        .and_then(|t| t.as_str())
        .map(|t| t.eq_ignore_ascii_case(expected_tx_id))
        != Some(true)
    {
        return Err("document is for another transaction".into());
    }
    if v.get("is_accepted").and_then(|a| a.as_bool()) != Some(true) {
        return Err("transaction is not accepted yet".into());
    }
    let num = |x: Option<&Value>| -> Option<u64> {
        match x {
            Some(Value::Number(n)) => n.as_u64(),
            Some(Value::String(t)) => t.trim().parse().ok(),
            _ => None,
        }
    };
    let inputs = v
        .get("inputs")
        .and_then(|i| i.as_array())
        .ok_or("document carries no inputs array")?;
    if inputs.is_empty() {
        return Err("document carries no inputs".into());
    }
    let mut spends = Vec::new();
    let mut sig_scripts = Vec::new();
    for i in inputs {
        let h = i
            .get("previous_outpoint_hash")
            .and_then(|h| h.as_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        let n = num(i.get("previous_outpoint_index")).ok_or("an input has no outpoint index")?;
        if !is_hex32(&h) {
            return Err("an input has no outpoint hash".into());
        }
        spends.push((h, n as u32));
        let sig = i
            .get("signature_script")
            .and_then(|x| x.as_str())
            .unwrap_or_default();
        sig_scripts.push(hex::decode(sig.trim()).unwrap_or_default());
    }
    let outs = v
        .get("outputs")
        .and_then(|o| o.as_array())
        .ok_or("document carries no outputs array")?;
    let mut outputs = Vec::new();
    for o in outs {
        let index = num(o.get("index")).ok_or("an output has no index")? as u32;
        let address = o
            .get("script_public_key_address")
            .and_then(|a| a.as_str())
            .unwrap_or_default()
            .to_string();
        let amount = num(o.get("amount")).unwrap_or(0);
        let covenant_id = o
            .get("covenant_id")
            .and_then(|c| c.as_str())
            .filter(|c| !c.is_empty())
            .map(|c| c.to_ascii_lowercase());
        outputs.push(TxOut {
            index,
            address,
            amount,
            covenant_id,
        });
    }
    Ok(TxView {
        spends,
        outputs,
        sig_scripts,
    })
}

// ── The redeem of a successor coin (stateful covenants) ────────────────────────
//
// A stateful covenant moves to a NEW script on every call (its state sits inside the redeem), so
// the redeem recorded with the first coin is not the redeem of the coin that follows. A coin's
// redeem is public only once the coin is spent: the spending input pushes it last. The lineage and
// chain rules therefore read, from the transaction that spent the previous coin,
//   1. that coin's revealed redeem (kept only when it hashes to that coin's address), and
//   2. the successor's redeem, when it can be derived: the same script (a stateless covenant), or the
//      revealed script with one small number in its first bytes changed (a counter), found by a
//      bounded search and kept only when the result hashes to the new coin's address.
// Nothing is ever stored on a guess: the address check is the only thing that lets a script in.

/// The data pushes of a signature script, or None when it holds anything but pushes.
pub fn sig_pushes(sig: &[u8]) -> Option<Vec<Vec<u8>>> {
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < sig.len() {
        let op = sig[i];
        i += 1;
        let n = match op {
            0x00 => {
                out.push(Vec::new());
                continue;
            }
            0x01..=0x4b => op as usize,
            0x4c => {
                let n = *sig.get(i)? as usize;
                i += 1;
                n
            }
            0x4d => {
                let b = sig.get(i..i + 2)?;
                i += 2;
                u16::from_le_bytes([b[0], b[1]]) as usize
            }
            0x4e => {
                let b = sig.get(i..i + 4)?;
                i += 4;
                u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize
            }
            0x51..=0x60 => {
                out.push(vec![op - 0x50]);
                continue;
            }
            _ => return None,
        };
        out.push(sig.get(i..i.checked_add(n)?)?.to_vec());
        i += n;
    }
    Some(out)
}

/// Script number (sign and magnitude, little endian) to i128. None when longer than 9 bytes.
fn script_int(b: &[u8]) -> Option<i128> {
    if b.is_empty() {
        return Some(0);
    }
    if b.len() > 9 {
        return None;
    }
    let mut mag: i128 = 0;
    for (k, x) in b.iter().enumerate() {
        let v = if k == b.len() - 1 { x & 0x7f } else { *x };
        mag |= (v as i128) << (8 * k);
    }
    Some(if b[b.len() - 1] & 0x80 != 0 {
        -mag
    } else {
        mag
    })
}

/// The same number written into exactly `len` bytes (the width of a state field). None if it does not fit.
fn script_int_fixed(v: i128, len: usize) -> Option<Vec<u8>> {
    if len == 0 || len > 8 {
        return None;
    }
    let mag = v.unsigned_abs();
    if mag >= (1u128 << (8 * len - 1)) {
        return None;
    }
    let mut out: Vec<u8> = (0..len).map(|k| ((mag >> (8 * k)) & 0xff) as u8).collect();
    if v < 0 {
        out[len - 1] |= 0x80;
    }
    Some(out)
}

/// The redeem a P2SH input spent: the last push of its signature script, when it hashes to `address`.
pub fn revealed_redeem(sig: &[u8], address: &str) -> Option<(Vec<u8>, Vec<Vec<u8>>)> {
    let mut pushes = sig_pushes(sig)?;
    let redeem = pushes.pop()?;
    if redeem.is_empty() || redeem.len() > MAX_REDEEM_BYTES || p2sh_address(&redeem) != address {
        return None;
    }
    Some((redeem, pushes))
}

/// How many bytes at the start of a redeem are searched for a state number, and how many data
/// pushes there are looked at. Counters keep their state first.
const DERIVE_SCAN_BYTES: usize = 64;
const DERIVE_MAX_SITES: usize = 8;
const DERIVE_SMALL_DELTA: i128 = 64;

/// The redeem of the coin at `target` after the coin whose redeem was `old` was spent with `args`
/// (the pushes before the redeem in the signature script). Same script, or one number near the start
/// moved by a small step or by an argument of the call. Only a script that hashes to `target` is returned.
pub fn derive_successor(old: &[u8], args: &[Vec<u8>], target: &str) -> Option<Vec<u8>> {
    if p2sh_address(old) == target {
        return Some(old.to_vec());
    }
    let mut deltas: Vec<i128> = (-DERIVE_SMALL_DELTA..=DERIVE_SMALL_DELTA).collect();
    for a in args.iter().filter(|a| a.len() <= 8) {
        if let Some(v) = script_int(a) {
            for d in [v, -v] {
                if !deltas.contains(&d) {
                    deltas.push(d);
                }
            }
        }
    }
    // data push sites at the start of the script
    let mut sites: Vec<(usize, usize)> = Vec::new();
    let mut i = 0usize;
    while i < old.len().min(DERIVE_SCAN_BYTES) && sites.len() < DERIVE_MAX_SITES {
        let op = old[i];
        i += 1;
        match op {
            0x01..=0x08 => {
                let n = op as usize;
                if i + n > old.len() {
                    break;
                }
                sites.push((i, n));
                i += n;
            }
            0x09..=0x4b => i += op as usize,
            0x4c => i += 1 + old.get(i).copied().unwrap_or(0) as usize,
            _ => {}
        }
    }
    for (at, n) in sites {
        let Some(base) = script_int(&old[at..at + n]) else {
            continue;
        };
        for d in &deltas {
            if *d == 0 {
                continue;
            }
            let Some(v) = base.checked_add(*d) else {
                continue;
            };
            let Some(enc) = script_int_fixed(v, n) else {
                continue;
            };
            let mut cand = old.to_vec();
            cand[at..at + n].copy_from_slice(&enc);
            if p2sh_address(&cand) == target {
                return Some(cand);
            }
        }
    }
    None
}

/// Does this stored redeem (hex) hash to this address? An empty or wrong one never does.
pub fn redeem_matches(redeem_hex: &str, address: &str) -> bool {
    match hex::decode(redeem_hex.trim().trim_start_matches("0x")) {
        Ok(r) if !r.is_empty() && r.len() <= MAX_REDEEM_BYTES => p2sh_address(&r) == address,
        _ => false,
    }
}

/// What one checked hop gives: the output's address, and what the transaction revealed about the
/// coin it spent (that coin's redeem, and the call arguments pushed before it).
pub struct HopOut {
    pub address: String,
    pub spent_redeem: Option<(Vec<u8>, Vec<Vec<u8>>)>,
}

pub trait FundingIndex: Send + Sync {
    fn funding<'a>(
        &'a self,
        tx_id: &'a str,
    ) -> crate::chess_tables::BoxFut<'a, Result<Funding, String>>;
    /// The spent outpoints and outputs of a transaction. An index that cannot say answers an error.
    fn tx_view<'a>(
        &'a self,
        _tx_id: &'a str,
    ) -> crate::chess_tables::BoxFut<'a, Result<TxView, String>> {
        Box::pin(async move { Err("this index cannot show a transaction".to_string()) })
    }
}

pub struct PublicIndex;

impl FundingIndex for PublicIndex {
    fn funding<'a>(
        &'a self,
        tx_id: &'a str,
    ) -> crate::chess_tables::BoxFut<'a, Result<Funding, String>> {
        Box::pin(async move {
            let http = crate::payer_resolver::client();
            let url = format!(
                "{}/transactions/{tx_id}?inputs=true&outputs=false&resolve_previous_outpoints=light",
                crate::payer_resolver::base_url()
            );
            let resp = http
                .get(&url)
                .send()
                .await
                .map_err(|e| format!("request failed: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("index answered {}", resp.status()));
            }
            let body = resp
                .text()
                .await
                .map_err(|e| format!("body read failed: {e}"))?;
            parse_funding(&body, tx_id)
        })
    }

    fn tx_view<'a>(
        &'a self,
        tx_id: &'a str,
    ) -> crate::chess_tables::BoxFut<'a, Result<TxView, String>> {
        Box::pin(async move {
            let http = crate::payer_resolver::client();
            let url = format!(
                "{}/transactions/{tx_id}?inputs=true&outputs=true&resolve_previous_outpoints=no",
                crate::payer_resolver::base_url()
            );
            let resp = http
                .get(&url)
                .send()
                .await
                .map_err(|e| format!("request failed: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("index answered {}", resp.status()));
            }
            let body = resp
                .text()
                .await
                .map_err(|e| format!("body read failed: {e}"))?;
            parse_tx_view(&body, tx_id)
        })
    }
}

// ── Item 4: the deploy record ──────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct RecordRequest {
    pub genesis_tx_id: String,
    #[serde(default)]
    pub outpoint_index: u32,
    pub redeem_hex: String,
}

/// What a verified genesis looks like, before anything is written.
#[derive(Clone, Debug, PartialEq)]
pub struct Verified {
    pub tx_id: String,
    pub index: u32,
    pub redeem: Vec<u8>,
    pub address: String,
    pub covenant_id: String,
    pub value_sompi: u64,
    pub creator: String,
}

pub async fn verify_genesis(
    chain: &dyn ChessChain,
    index: &dyn FundingIndex,
    req: &RecordRequest,
) -> Result<Verified, (StatusCode, String)> {
    let tx = req.genesis_tx_id.trim().to_ascii_lowercase();
    if !is_hex32(&tx) {
        return Err((
            StatusCode::BAD_REQUEST,
            "genesis_tx_id must be 32 bytes of hex.".into(),
        ));
    }
    let redeem = hex::decode(req.redeem_hex.trim().trim_start_matches("0x")).map_err(|_| {
        (
            StatusCode::BAD_REQUEST,
            "redeem_hex must be hex.".to_string(),
        )
    })?;
    if redeem.is_empty() || redeem.len() > MAX_REDEEM_BYTES {
        return Err((
            StatusCode::BAD_REQUEST,
            format!("The redeem must be 1 to {MAX_REDEEM_BYTES} bytes."),
        ));
    }
    let address = p2sh_address(&redeem);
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
    let held = utxos
        .iter()
        .find(|u| u.tx_id == tx && u.index == req.outpoint_index)
        .map(|u| u.amount)
        .ok_or((
            StatusCode::CONFLICT,
            "That coin is not unspent at the address of this redeem. Record right after the deploy is accepted.".to_string(),
        ))?;
    let (_, covenant_id) = check_coin(chain, &redeem, &tx, req.outpoint_index, held).await?;
    let funding = index.funding(&tx).await.map_err(|e| {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            format!("Who funded this transaction cannot be read right now: {e}"),
        )
    })?;
    if !funding.all_plain {
        return Err((StatusCode::CONFLICT, SUCCESSOR_MSG.to_string()));
    }
    Ok(Verified {
        tx_id: tx,
        index: req.outpoint_index,
        redeem,
        address,
        covenant_id,
        value_sompi: held,
        creator: funding.creator,
    })
}

const SUCCESSOR_MSG: &str = "This coin was made by spending a script hash or covenant coin, so it is a successor, not a genesis. Record the genesis deploy transaction.";

// ── a covenant started inside a call of a recorded covenant ────────────
//
// A call of covenant P may add outputs bound to a NEW covenant id C (KIP-20 genesis authorized by
// P's coin): a table that starts a game, a vault that opens a sub account. verify_genesis refuses
// such a coin (its funding is not all plain wallet coins). verify_child records it as a child of P,
// and trusts nothing the caller says:
//   * our node shows the coin unspent at p2sh(redeem) carrying covenant id C;
//   * the public index shows the transaction accepted with that output carrying C;
//   * C is exactly the KIP-20 genesis id of one spent outpoint over every output of the transaction
//     bound to C (index, amount, script), so that input authorized the genesis;
//   * the transaction that made that outpoint shows it carrying covenant id P, P != C, and P is a
//     covenant Covex already recorded (its creator becomes the child's creator).

/// Which recorded covenant id has which creator (the deploy record of the parent).
pub trait ParentBook: Send + Sync {
    fn creator_of<'a>(
        &'a self,
        covenant_id: &'a str,
    ) -> crate::chess_tables::BoxFut<'a, Result<Option<String>, String>>;
}

pub struct DbParents(pub Db);

impl ParentBook for DbParents {
    fn creator_of<'a>(
        &'a self,
        covenant_id: &'a str,
    ) -> crate::chess_tables::BoxFut<'a, Result<Option<String>, String>> {
        Box::pin(async move {
            sqlx::query_scalar::<_, String>("SELECT creator_addr FROM app.covenants WHERE genesis_covenant_id = $1 AND creator_addr <> '' LIMIT 1")
                .bind(covenant_id)
                .fetch_optional(&self.0)
                .await
                .map_err(|e| e.to_string())
        })
    }
}

/// How a child covenant hangs off its parent.
#[derive(Clone, Debug, PartialEq)]
pub struct ChildOf {
    pub parent_covenant_id: String,
    pub authorizing_tx_id: String,
    pub authorizing_index: u32,
}

/// The script public key (no version) an address pays to, for the KIP-20 genesis id.
pub fn spk_of_address(address: &str) -> Option<Vec<u8>> {
    use kaspa_addresses::{Address, Version};
    let a = Address::try_from(address).ok()?;
    let p = a.payload.to_vec();
    let mut out = Vec::with_capacity(p.len() + 3);
    match a.version {
        Version::ScriptHash => {
            out.extend_from_slice(&[0xaa, 0x20]);
            out.extend_from_slice(&p);
            out.push(0x87);
        }
        Version::PubKey => {
            out.push(0x20);
            out.extend_from_slice(&p);
            out.push(0xac);
        }
        Version::PubKeyECDSA => {
            out.push(0x21);
            out.extend_from_slice(&p);
            out.push(0xab);
        }
    }
    Some(out)
}

pub async fn verify_child(
    chain: &dyn ChessChain,
    index: &dyn FundingIndex,
    parents: &dyn ParentBook,
    req: &RecordRequest,
) -> Result<(Verified, ChildOf), (StatusCode, String)> {
    let tx = req.genesis_tx_id.trim().to_ascii_lowercase();
    if !is_hex32(&tx) {
        return Err((
            StatusCode::BAD_REQUEST,
            "genesis_tx_id must be 32 bytes of hex.".into(),
        ));
    }
    let redeem = hex::decode(req.redeem_hex.trim().trim_start_matches("0x")).map_err(|_| {
        (
            StatusCode::BAD_REQUEST,
            "redeem_hex must be hex.".to_string(),
        )
    })?;
    if redeem.is_empty() || redeem.len() > MAX_REDEEM_BYTES {
        return Err((
            StatusCode::BAD_REQUEST,
            format!("The redeem must be 1 to {MAX_REDEEM_BYTES} bytes."),
        ));
    }
    let address = p2sh_address(&redeem);
    let utxos = chain
        .utxos(&address)
        .await
        .map_err(|e| (StatusCode::SERVICE_UNAVAILABLE, e))?;
    let held = utxos
        .iter()
        .find(|u| u.tx_id == tx && u.index == req.outpoint_index)
        .map(|u| u.amount)
        .ok_or((
            StatusCode::CONFLICT,
            "That coin is not unspent at the address of this redeem.".to_string(),
        ))?;
    let (_, child_id) = check_coin(chain, &redeem, &tx, req.outpoint_index, held).await?;
    let child_id = child_id.to_ascii_lowercase();
    let view = index.tx_view(&tx).await.map_err(|e| {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            format!("That transaction cannot be read from the index right now: {e}"),
        )
    })?;
    let out = view
        .outputs
        .iter()
        .find(|o| o.index == req.outpoint_index)
        .ok_or((
            StatusCode::CONFLICT,
            "The index shows no such output.".to_string(),
        ))?;
    if out.covenant_id.as_deref() != Some(child_id.as_str()) || out.address != address {
        return Err((
            StatusCode::CONFLICT,
            "The index and the node disagree about that output.".to_string(),
        ));
    }
    let mut group: Vec<(u32, u64, Vec<u8>)> = Vec::new();
    for o in view
        .outputs
        .iter()
        .filter(|o| o.covenant_id.as_deref() == Some(child_id.as_str()))
    {
        let spk = spk_of_address(&o.address).ok_or((
            StatusCode::CONFLICT,
            "An output of that covenant has an address that cannot be read.".to_string(),
        ))?;
        group.push((o.index, o.amount, spk));
    }
    group.sort_by_key(|g| g.0);
    let Some((at_tx, at_index)) = view
        .spends
        .iter()
        .find(|(t, i)| crate::event_listings::covenant_genesis_id(t, *i, &group) == child_id)
        .cloned()
    else {
        return Err((
            StatusCode::CONFLICT,
            "No input of that transaction started this covenant id, so it is not a genesis."
                .to_string(),
        ));
    };
    let made = index.tx_view(&at_tx).await.map_err(|e| {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            format!("The coin that started it cannot be read from the index right now: {e}"),
        )
    })?;
    let parent_id = made
        .outputs
        .iter()
        .find(|o| o.index == at_index)
        .and_then(|o| o.covenant_id.clone())
        .ok_or((StatusCode::CONFLICT, "The coin that started this covenant is not a covenant coin. Record it as a plain genesis from a wallet.".to_string()))?;
    if parent_id == child_id {
        return Err((
            StatusCode::CONFLICT,
            "That coin continues its own covenant; it is a successor, not a new covenant."
                .to_string(),
        ));
    }
    let creator = parents
        .creator_of(&parent_id)
        .await
        .map_err(|e| {
            (
                StatusCode::SERVICE_UNAVAILABLE,
                format!("storage unavailable: {e}"),
            )
        })?
        .ok_or((
            StatusCode::CONFLICT,
            "The covenant that started this one is not recorded on Covex. Record the parent first."
                .to_string(),
        ))?;
    Ok((
        Verified {
            tx_id: tx,
            index: req.outpoint_index,
            redeem,
            address,
            covenant_id: child_id,
            value_sompi: held,
            creator,
        },
        ChildOf {
            parent_covenant_id: parent_id,
            authorizing_tx_id: at_tx,
            authorizing_index: at_index,
        },
    ))
}

/// A plain genesis, or else a child of a recorded covenant.
pub async fn verify_genesis_or_child(
    chain: &dyn ChessChain,
    index: &dyn FundingIndex,
    parents: &dyn ParentBook,
    req: &RecordRequest,
) -> Result<(Verified, Option<ChildOf>), (StatusCode, String)> {
    match verify_genesis(chain, index, req).await {
        Ok(v) => Ok((v, None)),
        Err((StatusCode::CONFLICT, m)) if m == SUCCESSOR_MSG => {
            verify_child(chain, index, parents, req)
                .await
                .map(|(v, c)| (v, Some(c)))
        }
        Err(e) => Err(e),
    }
}

pub async fn write_parent(
    db: &Db,
    child: &str,
    c: &ChildOf,
    genesis_tx: &str,
    index: u32,
) -> Result<(), String> {
    ensure_store(db).await?;
    sqlx::query(
        "INSERT INTO app.covenant_parent (child_covenant_id, parent_covenant_id, genesis_tx_id, outpoint_index, authorizing_tx_id, authorizing_index)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (child_covenant_id) DO NOTHING",
    )
    .bind(child)
    .bind(&c.parent_covenant_id)
    .bind(genesis_tx)
    .bind(index as i32)
    .bind(&c.authorizing_tx_id)
    .bind(c.authorizing_index as i32)
    .execute(db)
    .await
    .map(|_| ())
    .map_err(|e| e.to_string())
}

pub async fn read_parent(db: &Db, child: &str) -> Result<Option<String>, String> {
    ensure_store(db).await?;
    sqlx::query_scalar::<_, String>(
        "SELECT parent_covenant_id FROM app.covenant_parent WHERE child_covenant_id = $1",
    )
    .bind(child)
    .fetch_optional(db)
    .await
    .map_err(|e| e.to_string())
}

pub async fn read_children(db: &Db, parent: &str, limit: i64) -> Result<Vec<CurrentCoin>, String> {
    ensure_store(db).await?;
    let rows = sqlx::query_as::<_, (String, String, i32, String, String, i64)>(
        "SELECT c.covenant_id, c.tx_id, c.outpoint_index, c.redeem_hex, c.address, c.value_sompi
           FROM app.covenant_parent p JOIN app.covenant_current_coin c ON c.covenant_id = p.child_covenant_id
          WHERE p.parent_covenant_id = $1 ORDER BY p.recorded_at DESC LIMIT $2",
    )
    .bind(parent)
    .bind(limit)
    .fetch_all(db)
    .await
    .map_err(|e| e.to_string())?;
    Ok(rows
        .into_iter()
        .map(|r| CurrentCoin {
            covenant_id: r.0,
            tx_id: r.1,
            index: r.2.max(0) as u32,
            redeem_hex: r.3,
            address: r.4,
            value_sompi: r.5.max(0) as u64,
        })
        .collect())
}

async fn existing_for_id(db: &Db, covenant_id: &str) -> Result<Option<String>, String> {
    sqlx::query_scalar::<_, String>(
        "SELECT tx_id FROM app.covenants WHERE genesis_covenant_id = $1 LIMIT 1",
    )
    .bind(covenant_id)
    .fetch_optional(db)
    .await
    .map_err(|e| e.to_string())
}

pub async fn record(
    db: &Db,
    chain: &dyn ChessChain,
    index: &dyn FundingIndex,
    daa: u64,
    req: &RecordRequest,
) -> Reply {
    let (v, child) = match verify_genesis_or_child(chain, index, &DbParents(db.clone()), req).await
    {
        Ok(x) => x,
        Err((s, m)) => return fail(s, m),
    };
    let kind = if child.is_some() {
        CHILD_KIND
    } else {
        DEPLOY_KIND
    };
    let cid = format!("{}:{}", v.tx_id, v.index);
    match existing_for_id(db, &v.covenant_id).await {
        Err(e) => {
            return fail(
                StatusCode::SERVICE_UNAVAILABLE,
                format!("storage unavailable: {e}"),
            )
        }
        Ok(Some(other)) if other != cid => {
            return fail(
                StatusCode::CONFLICT,
                format!("That covenant id is already recorded as {other}."),
            );
        }
        Ok(_) => {}
    }
    let redeem_hex = hex::encode(&v.redeem);
    let p2sh_script_hex =
        hex::encode(crate::covenant_builder::p2sh_script_pubkey(&v.redeem).script());
    let summary = match &child {
        Some(c) => format!(
            "Script-enforced bound covenant started by covenant {}, {} KAS locked",
            c.parent_covenant_id,
            v.value_sompi as f64 / 1e8
        ),
        None => format!(
            "Script-enforced bound covenant, {} KAS locked",
            v.value_sompi as f64 / 1e8
        ),
    };
    let recv = serde_json::to_string(&vec![v.address.clone()]).unwrap_or_default();
    if let Err(e) = crate::db::insert_p2sh_covenant(
        db,
        &v.tx_id,
        "mainnet",
        &v.address,
        &redeem_hex,
        kind,
        v.value_sompi,
        v.index,
        &v.creator,
    )
    .await
    {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            format!("storage unavailable: {e}"),
        );
    }
    if let Err(e) = crate::db::insert_deployed_covenant(
        db,
        &cid,
        &v.address,
        v.value_sompi,
        &crate::compute_script_hash(&p2sh_script_hex),
        &p2sh_script_hex,
        &format!("p2sh-{kind}"),
        crate::covenant_catalog::category_for_deploy_kind(kind),
        &v.creator,
        &summary,
        daa,
        "EXPLORER",
        &summary,
        &recv,
        "mainnet",
    )
    .await
    {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            format!("storage unavailable: {e}"),
        );
    }
    if let Err(e) = crate::db::set_classification_source(db, &cid, "deploy-record").await {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            format!("storage unavailable: {e}"),
        );
    }
    if let Err(e) = crate::db::remember_genesis_covenant_id(db, &cid, &v.covenant_id).await {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            format!("storage unavailable: {e}"),
        );
    }
    let coin = CurrentCoin {
        covenant_id: v.covenant_id.clone(),
        tx_id: v.tx_id.clone(),
        index: v.index,
        redeem_hex,
        address: v.address.clone(),
        value_sompi: v.value_sompi,
    };
    if let Err(e) = write_current(db, &coin).await {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            format!("storage unavailable: {e}"),
        );
    }
    if let Some(c) = &child {
        if let Err(e) = write_parent(db, &v.covenant_id, c, &v.tx_id, v.index).await {
            return fail(
                StatusCode::SERVICE_UNAVAILABLE,
                format!("storage unavailable: {e}"),
            );
        }
    }
    (
        StatusCode::OK,
        Json(json!({
            "success": true,
            "covenant_row": cid,
            "covenant_id": v.covenant_id,
            "creator_addr": v.creator,
            "p2sh_address": v.address,
            "locked_sompi": v.value_sompi,
            "classification_source": "deploy-record",
            "parent_covenant_id": child.as_ref().map(|c| c.parent_covenant_id.clone()),
            "note": if child.is_some() {
                "Recorded as a child of the covenant that started it. GET /covenant-coin/:id and observe follow it. It shows on Explore only if its creator publishes a TERMINAL page for it."
            } else {
                "Recorded as a deploy. Publish the TERMINAL page from the deployer wallet and the covenant shows on Explore while any of its coins is unspent."
            },
        })),
    )
}

async fn record_handler(
    Extension(db): Extension<Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Json(req): Json<RecordRequest>,
) -> Reply {
    let daa = node_daa(&client).await;
    record(&db, &NodeChain(client.clone()), &PublicIndex, daa, &req).await
}

async fn node_daa(client: &Arc<KaspaRpcClient>) -> u64 {
    // The score the covenant was born at. A failed read records 0 (the money is already locked
    // on chain; refusing to record would be worse), same rule as submit-deploy.
    match tokio::time::timeout(
        std::time::Duration::from_secs(5),
        client.get_block_dag_info(),
    )
    .await
    {
        Ok(Ok(dag)) => dag.virtual_daa_score,
        _ => 0,
    }
}

// ── Item 5: the current coin of a covenant id ──────────────────────────────────

#[derive(Deserialize)]
pub struct ObserveRequest {
    #[serde(default)]
    pub tx_id: String,
    #[serde(default)]
    pub index: u32,
    /// With a redeem the caller proves the address of the coin. Without one the lineage rule
    /// applies (see verify_lineage): the transaction must spend the coin recorded now.
    #[serde(default)]
    pub redeem_hex: Option<String>,
    /// The lineage chain: ordered hops starting from the coin recorded now (see verify_chain).
    /// When present, tx_id, index and redeem_hex are ignored.
    #[serde(default)]
    pub hops: Option<Vec<Hop>>,
}

#[derive(Deserialize, Clone, Debug, PartialEq)]
pub struct Hop {
    pub tx_id: String,
    #[serde(default)]
    pub index: u32,
}

pub const MAX_HOPS: usize = 16;

/// The lineage rule: a coin of a covenant can be recorded without its redeem when
///  1. the public index shows the transaction accepted, spending the coin recorded now,
///  2. the index shows the output carrying exactly this covenant id, and
///  3. our own node shows that output unspent, with the same covenant id.
///     The same coin again (already recorded) only needs step 3. Anything else fails closed.
pub async fn verify_lineage(
    chain: &dyn ChessChain,
    index: &dyn FundingIndex,
    cur: &CurrentCoin,
    id: &str,
    tx: &str,
    out_index: u32,
) -> Result<CurrentCoin, (StatusCode, String)> {
    let same = cur.tx_id == tx && cur.index == out_index;
    let (address, redeem_hex) = if same {
        (
            cur.address.clone(),
            if redeem_matches(&cur.redeem_hex, &cur.address) {
                cur.redeem_hex.clone()
            } else {
                String::new()
            },
        )
    } else {
        let hop = verify_hop(
            index,
            &(cur.tx_id.clone(), cur.index),
            &cur.address,
            id,
            tx,
            out_index,
        )
        .await?;
        let r = successor_redeem_hex(&hop, Some((&cur.redeem_hex, &cur.address)));
        (hop.address, r)
    };
    let held = confirm_unspent(chain, &address, id, tx, out_index).await?;
    Ok(CurrentCoin {
        covenant_id: id.to_string(),
        tx_id: tx.to_string(),
        index: out_index,
        redeem_hex,
        address,
        value_sompi: held,
    })
}

/// One hop, from the index only: the transaction is accepted, spends `prev`, and its output
/// `out_index` carries exactly this covenant id. Returns that output's address.
async fn verify_hop(
    index: &dyn FundingIndex,
    prev: &(String, u32),
    prev_address: &str,
    id: &str,
    tx: &str,
    out_index: u32,
) -> Result<HopOut, (StatusCode, String)> {
    let view = index.tx_view(tx).await.map_err(|e| {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            format!("That transaction cannot be read from the index right now: {e}"),
        )
    })?;
    let Some(spent_at) = view
        .spends
        .iter()
        .position(|(t, i)| *t == prev.0 && *i == prev.1)
    else {
        return Err((
            StatusCode::CONFLICT,
            "That transaction does not spend the coin recorded for this covenant.".to_string(),
        ));
    };
    let out = view.outputs.iter().find(|o| o.index == out_index).ok_or((
        StatusCode::CONFLICT,
        "That transaction has no such output.".to_string(),
    ))?;
    if out.covenant_id.as_deref() != Some(id) {
        return Err((
            StatusCode::CONFLICT,
            "That output does not carry this covenant id.".to_string(),
        ));
    }
    let spent_redeem = view
        .sig_scripts
        .get(spent_at)
        .and_then(|sig| revealed_redeem(sig, prev_address));
    Ok(HopOut {
        address: out.address.clone(),
        spent_redeem,
    })
}

/// The redeem to store for the coin a hop made: derived from what the hop revealed, else (first hop
/// only) from the redeem recorded for the coin it spent. Empty when nothing checks out.
fn successor_redeem_hex(out: &HopOut, known: Option<(&str, &str)>) -> String {
    let from = match (&out.spent_redeem, known) {
        (Some((r, args)), _) => Some((r.clone(), args.clone())),
        (None, Some((rx, addr))) if redeem_matches(rx, addr) => {
            hex::decode(rx.trim().trim_start_matches("0x"))
                .ok()
                .map(|r| (r, Vec::new()))
        }
        _ => None,
    };
    from.and_then(|(r, args)| derive_successor(&r, &args, &out.address))
        .map(hex::encode)
        .unwrap_or_default()
}

/// The last step of every rule: our own node shows the output unspent, under this covenant id.
async fn confirm_unspent(
    chain: &dyn ChessChain,
    address: &str,
    id: &str,
    tx: &str,
    out_index: u32,
) -> Result<u64, (StatusCode, String)> {
    let utxos = chain
        .utxos(address)
        .await
        .map_err(|e| (StatusCode::SERVICE_UNAVAILABLE, e))?;
    let held = utxos
        .iter()
        .find(|u| u.tx_id == tx && u.index == out_index)
        .map(|u| u.amount)
        .ok_or((
            StatusCode::CONFLICT,
            "That output is not unspent on the node right now.".to_string(),
        ))?;
    let ids = chain.covenant_ids(address).await.ok_or((
        StatusCode::SERVICE_UNAVAILABLE,
        "The node did not say which covenant that coin belongs to.".to_string(),
    ))?;
    if ids
        .get(&(tx.to_string(), out_index))
        .map(|c| c.to_ascii_lowercase())
        .as_deref()
        != Some(id)
    {
        return Err((
            StatusCode::CONFLICT,
            "The node does not show that coin under this covenant id.".to_string(),
        ));
    }
    Ok(held)
}

/// The lineage chain: up to MAX_HOPS ordered hops that start from the coin recorded now.
/// Every hop must (index) be accepted, spend the previous hop's output (the first spends the
/// recorded coin) and keep this covenant id on its output. Only the LAST output must be unspent
/// on our node; an earlier output needs nothing more than the index showing the next hop spending
/// it, which is exactly what the next hop's check is. Any failure refuses the whole chain.
pub async fn verify_chain(
    chain: &dyn ChessChain,
    index: &dyn FundingIndex,
    cur: &CurrentCoin,
    id: &str,
    hops: &[Hop],
) -> Result<CurrentCoin, (StatusCode, String)> {
    if hops.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            "hops must name at least one transaction.".to_string(),
        ));
    }
    if hops.len() > MAX_HOPS {
        return Err((
            StatusCode::BAD_REQUEST,
            format!("At most {MAX_HOPS} hops in one chain."),
        ));
    }
    let mut norm: Vec<(String, u32)> = Vec::with_capacity(hops.len());
    for h in hops {
        let t = h.tx_id.trim().to_ascii_lowercase();
        if !is_hex32(&t) {
            return Err((
                StatusCode::BAD_REQUEST,
                "Every hop needs a tx_id of 32 bytes of hex.".to_string(),
            ));
        }
        if norm.iter().any(|(x, _)| *x == t) {
            return Err((
                StatusCode::BAD_REQUEST,
                "A transaction can appear once in a chain.".to_string(),
            ));
        }
        norm.push((t, h.index));
    }
    if norm.len() == 1 {
        return verify_lineage(chain, index, cur, id, &norm[0].0, norm[0].1).await;
    }
    let mut prev = (cur.tx_id.clone(), cur.index);
    let mut address = cur.address.clone();
    let mut redeem_hex = String::new();
    for (k, (tx, out_index)) in norm.iter().enumerate() {
        if (tx, out_index) == (&prev.0, &prev.1) {
            return Err((
                StatusCode::BAD_REQUEST,
                "A hop cannot be the coin before it.".to_string(),
            ));
        }
        let hop = verify_hop(index, &prev, &address, id, tx, *out_index).await?;
        // each hop reveals the redeem of the coin before it; only the last coin's redeem is kept
        let known = if k == 0 {
            Some((cur.redeem_hex.as_str(), cur.address.as_str()))
        } else {
            Some((redeem_hex.as_str(), address.as_str()))
        };
        let next_redeem = successor_redeem_hex(&hop, known);
        redeem_hex = next_redeem;
        address = hop.address;
        prev = (tx.clone(), *out_index);
    }
    let held = confirm_unspent(chain, &address, id, &prev.0, prev.1).await?;
    Ok(CurrentCoin {
        covenant_id: id.to_string(),
        tx_id: prev.0,
        index: prev.1,
        redeem_hex,
        address,
        value_sompi: held,
    })
}

/// Prove a coin of an already recorded covenant: unspent at p2sh(redeem) on the node, carrying
/// exactly this covenant id. Anyone may send it (it only ever stores what the node shows).
pub async fn observe(
    db: &Db,
    chain: &dyn ChessChain,
    index: &dyn FundingIndex,
    covenant_id: &str,
    req: &ObserveRequest,
) -> Reply {
    let id = covenant_id.trim().to_ascii_lowercase();
    if !is_hex32(&id) {
        return fail(
            StatusCode::BAD_REQUEST,
            "The covenant id must be 32 bytes of hex.",
        );
    }
    if let Some(hops) = req.hops.as_ref() {
        return observe_chain(db, chain, index, &id, hops).await;
    }
    let tx = req.tx_id.trim().to_ascii_lowercase();
    if !is_hex32(&tx) {
        return fail(StatusCode::BAD_REQUEST, "tx_id must be 32 bytes of hex.");
    }
    let redeem_text = req.redeem_hex.as_deref().map(str::trim).unwrap_or_default();
    if redeem_text.is_empty() {
        return observe_lineage(db, chain, index, &id, &tx, req.index).await;
    }
    let redeem = match hex::decode(redeem_text.trim_start_matches("0x")) {
        Ok(r) if !r.is_empty() && r.len() <= MAX_REDEEM_BYTES => r,
        _ => {
            return fail(
                StatusCode::BAD_REQUEST,
                "redeem_hex must be 1 to 10000 bytes of hex.",
            )
        }
    };
    match existing_for_id(db, &id).await {
        Err(e) => {
            return fail(
                StatusCode::SERVICE_UNAVAILABLE,
                format!("storage unavailable: {e}"),
            )
        }
        Ok(None) => {
            return fail(
                StatusCode::NOT_FOUND,
                "No deploy record has that covenant id. Record the genesis first.",
            )
        }
        Ok(Some(_)) => {}
    }
    let address = p2sh_address(&redeem);
    let utxos = match chain.utxos(&address).await {
        Ok(u) => u,
        Err(e) => return fail(StatusCode::SERVICE_UNAVAILABLE, e),
    };
    let Some(held) = utxos
        .iter()
        .find(|u| u.tx_id == tx && u.index == req.index)
        .map(|u| u.amount)
    else {
        return fail(
            StatusCode::CONFLICT,
            "That coin is not unspent at the address of this redeem.",
        );
    };
    let (_, found) = match check_coin(chain, &redeem, &tx, req.index, held).await {
        Ok(x) => x,
        Err((s, m)) => return fail(s, m),
    };
    if found != id {
        return fail(
            StatusCode::CONFLICT,
            "That coin belongs to a different covenant id.",
        );
    }
    let coin = CurrentCoin {
        covenant_id: id.clone(),
        tx_id: tx,
        index: req.index,
        redeem_hex: hex::encode(&redeem),
        address,
        value_sompi: held,
    };
    match write_current(db, &coin).await {
        Ok(()) => (
            StatusCode::OK,
            Json(
                json!({ "success": true, "covenant_id": id, "current_coin": coin_json_redeem(&coin, Some(true)) }),
            ),
        ),
        Err(e) => fail(
            StatusCode::SERVICE_UNAVAILABLE,
            format!("storage unavailable: {e}"),
        ),
    }
}

/// Observe without a redeem: the coin must follow the one recorded now (see verify_lineage).
async fn observe_lineage(
    db: &Db,
    chain: &dyn ChessChain,
    index: &dyn FundingIndex,
    id: &str,
    tx: &str,
    out_index: u32,
) -> Reply {
    match existing_for_id(db, id).await {
        Err(e) => {
            return fail(
                StatusCode::SERVICE_UNAVAILABLE,
                format!("storage unavailable: {e}"),
            )
        }
        Ok(None) => {
            return fail(
                StatusCode::NOT_FOUND,
                "No deploy record has that covenant id. Record the genesis first.",
            )
        }
        Ok(Some(_)) => {}
    }
    let cur = match read_current(db, id).await {
        Ok(Some(c)) => c,
        Ok(None) => return fail(StatusCode::NOT_FOUND, "No coin is recorded for that covenant id, so there is nothing to follow. Observe it once with its redeem."),
        Err(e) => return fail(StatusCode::SERVICE_UNAVAILABLE, format!("storage unavailable: {e}")),
    };
    let coin = match verify_lineage(chain, index, &cur, id, tx, out_index).await {
        Ok(c) => c,
        Err((s, m)) => return fail(s, m),
    };
    match advance_current(db, &cur, &coin).await {
        Ok(true) => (
            StatusCode::OK,
            Json(
                json!({ "success": true, "covenant_id": id, "lineage": true, "current_coin": coin_json_redeem(&coin, Some(true)) }),
            ),
        ),
        Ok(false) => fail(
            StatusCode::CONFLICT,
            "The recorded coin changed while this was checked. Read it again.",
        ),
        Err(e) => fail(
            StatusCode::SERVICE_UNAVAILABLE,
            format!("storage unavailable: {e}"),
        ),
    }
}

/// Observe a chain of hops (see verify_chain).
async fn observe_chain(
    db: &Db,
    chain: &dyn ChessChain,
    index: &dyn FundingIndex,
    id: &str,
    hops: &[Hop],
) -> Reply {
    if hops.is_empty() || hops.len() > MAX_HOPS {
        return fail(
            StatusCode::BAD_REQUEST,
            format!("hops must hold 1 to {MAX_HOPS} transactions."),
        );
    }
    match existing_for_id(db, id).await {
        Err(e) => {
            return fail(
                StatusCode::SERVICE_UNAVAILABLE,
                format!("storage unavailable: {e}"),
            )
        }
        Ok(None) => {
            return fail(
                StatusCode::NOT_FOUND,
                "No deploy record has that covenant id. Record the genesis first.",
            )
        }
        Ok(Some(_)) => {}
    }
    let cur = match read_current(db, id).await {
        Ok(Some(c)) => c,
        Ok(None) => return fail(StatusCode::NOT_FOUND, "No coin is recorded for that covenant id, so there is nothing to follow. Observe it once with its redeem."),
        Err(e) => return fail(StatusCode::SERVICE_UNAVAILABLE, format!("storage unavailable: {e}")),
    };
    let coin = match verify_chain(chain, index, &cur, id, hops).await {
        Ok(c) => c,
        Err((s, m)) => return fail(s, m),
    };
    match advance_current(db, &cur, &coin).await {
        Ok(true) => (
            StatusCode::OK,
            Json(
                json!({ "success": true, "covenant_id": id, "lineage": true, "hops": hops.len(), "current_coin": coin_json_redeem(&coin, Some(true)) }),
            ),
        ),
        Ok(false) => fail(
            StatusCode::CONFLICT,
            "The recorded coin changed while this was checked. Read it again.",
        ),
        Err(e) => fail(
            StatusCode::SERVICE_UNAVAILABLE,
            format!("storage unavailable: {e}"),
        ),
    }
}

/// Replace the recorded coin only while it is still the one that was checked (or already the new one).
pub async fn advance_current(
    db: &Db,
    was: &CurrentCoin,
    now: &CurrentCoin,
) -> Result<bool, String> {
    ensure_store(db).await?;
    sqlx::query(
        "UPDATE app.covenant_current_coin SET tx_id = $1, outpoint_index = $2, redeem_hex = $3, address = $4, value_sompi = $5,
           observed_at = EXTRACT(epoch FROM now())::bigint
         WHERE covenant_id = $6 AND ((tx_id = $7 AND outpoint_index = $8) OR (tx_id = $1 AND outpoint_index = $2))",
    )
    .bind(&now.tx_id)
    .bind(now.index as i32)
    .bind(&now.redeem_hex)
    .bind(&now.address)
    .bind(now.value_sompi as i64)
    .bind(&now.covenant_id)
    .bind(&was.tx_id)
    .bind(was.index as i32)
    .execute(db)
    .await
    .map(|r| r.rows_affected() == 1)
    .map_err(|e| e.to_string())
}

/// Every recorded current coin (no node reads): what a keeper needs to know whom to watch.
pub async fn read_all_current(db: &Db, limit: i64) -> Result<Vec<CurrentCoin>, String> {
    ensure_store(db).await?;
    let rows = sqlx::query_as::<_, (String, String, i32, String, String, i64)>(
        "SELECT covenant_id, tx_id, outpoint_index, redeem_hex, address, value_sompi FROM app.covenant_current_coin ORDER BY observed_at DESC LIMIT $1",
    )
    .bind(limit)
    .fetch_all(db)
    .await
    .map_err(|e| e.to_string())?;
    Ok(rows
        .into_iter()
        .map(|r| CurrentCoin {
            covenant_id: r.0,
            tx_id: r.1,
            index: r.2.max(0) as u32,
            redeem_hex: r.3,
            address: r.4,
            value_sompi: r.5.max(0) as u64,
        })
        .collect())
}

async fn list_handler(Extension(db): Extension<Db>) -> Reply {
    match read_all_current(&db, 500).await {
        Ok(coins) => {
            let rows: Vec<Value> = coins
                .iter()
                .map(
                    |c| json!({ "covenant_id": c.covenant_id, "current_coin": coin_json(c, None) }),
                )
                .collect();
            (
                StatusCode::OK,
                Json(json!({ "success": true, "coins": rows })),
            )
        }
        Err(e) => fail(
            StatusCode::SERVICE_UNAVAILABLE,
            format!("storage unavailable: {e}"),
        ),
    }
}

pub fn coin_json(c: &CurrentCoin, unspent: Option<bool>) -> Value {
    json!({
        "tx_id": c.tx_id, "index": c.index, "address": c.address, "value_sompi": c.value_sompi,
        "unspent": unspent,
    })
}

/// coin_json plus the redeem. The redeem is shown only when it really hashes to the coin's address,
/// so a caller can build the next call of a stateful covenant from it without checking.
pub fn coin_json_redeem(c: &CurrentCoin, unspent: Option<bool>) -> Value {
    let known = redeem_matches(&c.redeem_hex, &c.address);
    json!({
        "tx_id": c.tx_id, "index": c.index, "address": c.address, "value_sompi": c.value_sompi,
        "unspent": unspent,
        "redeem_hex": if known { json!(c.redeem_hex.trim().trim_start_matches("0x").to_ascii_lowercase()) } else { Value::Null },
        "redeem_known": known,
    })
}

/// Store the redeem of the recorded coin when it hashes to the coin's address and none is stored
/// yet (or the stored one is not valid). Used when a visitor tells where a moved covenant is now.
/// True when a row changed.
pub async fn set_redeem(
    db: &Db,
    covenant_id: &str,
    tx_id: &str,
    index: u32,
    address: &str,
    redeem_hex: &str,
) -> Result<bool, String> {
    if !redeem_matches(redeem_hex, address) {
        return Ok(false);
    }
    ensure_store(db).await?;
    let clean = redeem_hex
        .trim()
        .trim_start_matches("0x")
        .to_ascii_lowercase();
    sqlx::query(
        "UPDATE app.covenant_current_coin SET redeem_hex = $1
         WHERE covenant_id = $2 AND tx_id = $3 AND outpoint_index = $4 AND address = $5 AND redeem_hex <> $1",
    )
    .bind(&clean)
    .bind(covenant_id)
    .bind(tx_id)
    .bind(index as i32)
    .bind(address)
    .execute(db)
    .await
    .map(|r| r.rows_affected() == 1)
    .map_err(|e| e.to_string())
}

/// Is this stored coin still unspent on the node right now?
pub async fn coin_is_unspent(chain: &dyn ChessChain, c: &CurrentCoin) -> Option<bool> {
    let utxos = chain.utxos(&c.address).await.ok()?;
    Some(
        utxos
            .iter()
            .any(|u| u.tx_id == c.tx_id && u.index == c.index),
    )
}

async fn observe_handler(
    Extension(db): Extension<Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(cid): Path<String>,
    Json(req): Json<ObserveRequest>,
) -> Reply {
    observe(&db, &NodeChain(client), &PublicIndex, &cid, &req).await
}

async fn current_handler(
    Extension(db): Extension<Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(cid): Path<String>,
) -> Reply {
    let id = cid.trim().to_ascii_lowercase();
    if !is_hex32(&id) {
        return fail(
            StatusCode::BAD_REQUEST,
            "The covenant id must be 32 bytes of hex.",
        );
    }
    let coin = match read_current(&db, &id).await {
        Ok(Some(c)) => c,
        Ok(None) => {
            return fail(
                StatusCode::NOT_FOUND,
                "No coin is recorded for that covenant id.",
            )
        }
        Err(e) => {
            return fail(
                StatusCode::SERVICE_UNAVAILABLE,
                format!("storage unavailable: {e}"),
            )
        }
    };
    let unspent = coin_is_unspent(&NodeChain(client), &coin).await;
    let parent = read_parent(&db, &id).await.ok().flatten();
    (
        StatusCode::OK,
        Json(
            json!({ "success": true, "covenant_id": id, "parent_covenant_id": parent, "current_coin": coin_json_redeem(&coin, unspent) }),
        ),
    )
}

/// the covenants a recorded covenant started (newest first), each with its current coin
/// re-read on the node (at most 50).
async fn children_handler(
    Extension(db): Extension<Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(cid): Path<String>,
) -> Reply {
    let id = cid.trim().to_ascii_lowercase();
    if !is_hex32(&id) {
        return fail(
            StatusCode::BAD_REQUEST,
            "The covenant id must be 32 bytes of hex.",
        );
    }
    let kids = match read_children(&db, &id, 50).await {
        Ok(k) => k,
        Err(e) => {
            return fail(
                StatusCode::SERVICE_UNAVAILABLE,
                format!("storage unavailable: {e}"),
            )
        }
    };
    let chain = NodeChain(client);
    let mut rows = Vec::with_capacity(kids.len());
    for c in &kids {
        let unspent = coin_is_unspent(&chain, c).await;
        rows.push(
            json!({ "covenant_id": c.covenant_id, "current_coin": coin_json_redeem(c, unspent) }),
        );
    }
    (
        StatusCode::OK,
        Json(json!({ "success": true, "covenant_id": id, "children": rows })),
    )
}

/// Which stored coins of the given covenant ids are unspent right now. A covenant whose coin
/// cannot be read is simply absent (Explore fails closed). Returns covenant_id -> coin.
pub async fn live_coins(
    chain: &dyn ChessChain,
    coins: Vec<CurrentCoin>,
) -> HashMap<String, CurrentCoin> {
    let mut out = HashMap::new();
    for c in coins {
        if coin_is_unspent(chain, &c).await == Some(true) {
            out.insert(c.covenant_id.clone(), c);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chess_tables::{BoxFut, Utxo};

    struct FakeChain {
        utxos: HashMap<String, Vec<Utxo>>,
        ids: HashMap<(String, u32), String>,
        down: bool,
    }

    impl ChessChain for FakeChain {
        fn utxos<'a>(&'a self, address: &'a str) -> BoxFut<'a, Result<Vec<Utxo>, String>> {
            Box::pin(async move {
                if self.down {
                    return Err("The Kaspa node is not connected.".into());
                }
                Ok(self.utxos.get(address).cloned().unwrap_or_default())
            })
        }
        fn covenant_ids<'a>(
            &'a self,
            _address: &'a str,
        ) -> BoxFut<'a, Option<HashMap<(String, u32), String>>> {
            Box::pin(async move { Some(self.ids.clone()) })
        }
    }

    struct FakeIndex(Result<Funding, String>);
    impl FundingIndex for FakeIndex {
        fn funding<'a>(&'a self, _tx: &'a str) -> BoxFut<'a, Result<Funding, String>> {
            Box::pin(async move { self.0.clone() })
        }
    }

    const CREATOR: &str = "kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm";

    fn plain() -> FakeIndex {
        FakeIndex(Ok(Funding {
            creator: CREATOR.into(),
            all_plain: true,
        }))
    }

    fn setup(redeem: &[u8], tx: &str, amount: u64, id: Option<&str>) -> FakeChain {
        let mut c = FakeChain {
            utxos: HashMap::new(),
            ids: HashMap::new(),
            down: false,
        };
        c.utxos.insert(
            p2sh_address(redeem),
            vec![Utxo {
                tx_id: tx.into(),
                index: 0,
                amount,
            }],
        );
        if let Some(id) = id {
            c.ids.insert((tx.into(), 0), id.into());
        }
        c
    }

    fn req(tx: &str, redeem: &[u8]) -> RecordRequest {
        RecordRequest {
            genesis_tx_id: tx.into(),
            outpoint_index: 0,
            redeem_hex: hex::encode(redeem),
        }
    }

    #[tokio::test]
    async fn a_bound_genesis_is_verified_from_the_node_and_the_index_not_from_the_caller() {
        let redeem = [0x76u8, 0x04, 0x81, 0x87, 0x6f];
        let tx = "ab".repeat(32);
        let id = "cd".repeat(32);
        let chain = setup(&redeem, &tx, 9_000_000, Some(&id));
        let v = verify_genesis(&chain, &plain(), &req(&tx, &redeem))
            .await
            .unwrap();
        assert_eq!(v.covenant_id, id);
        assert_eq!(v.creator, CREATOR);
        assert_eq!(v.value_sompi, 9_000_000);
        assert_eq!(v.address, p2sh_address(&redeem));
        // upper case ids are normalised
        let up = req(&tx.to_ascii_uppercase(), &redeem);
        assert_eq!(
            verify_genesis(&chain, &plain(), &up).await.unwrap().tx_id,
            tx
        );
    }

    #[tokio::test]
    async fn refusals_bad_hex_missing_coin_no_covenant_id_node_down_index_down() {
        let redeem = [0x51u8];
        let tx = "ab".repeat(32);
        let id = "cd".repeat(32);
        let chain = setup(&redeem, &tx, 1_000, Some(&id));
        let bad = RecordRequest {
            genesis_tx_id: "zz".into(),
            outpoint_index: 0,
            redeem_hex: "51".into(),
        };
        assert_eq!(
            verify_genesis(&chain, &plain(), &bad).await.unwrap_err().0,
            StatusCode::BAD_REQUEST
        );
        let bad = RecordRequest {
            genesis_tx_id: tx.clone(),
            outpoint_index: 0,
            redeem_hex: "xyz".into(),
        };
        assert_eq!(
            verify_genesis(&chain, &plain(), &bad).await.unwrap_err().0,
            StatusCode::BAD_REQUEST
        );
        let empty = RecordRequest {
            genesis_tx_id: tx.clone(),
            outpoint_index: 0,
            redeem_hex: String::new(),
        };
        assert_eq!(
            verify_genesis(&chain, &plain(), &empty)
                .await
                .unwrap_err()
                .0,
            StatusCode::BAD_REQUEST
        );
        // a coin that is not at the address of this redeem (wrong redeem), or already spent
        assert_eq!(
            verify_genesis(&chain, &plain(), &req(&tx, &[0x52]))
                .await
                .unwrap_err()
                .0,
            StatusCode::CONFLICT
        );
        assert_eq!(
            verify_genesis(&chain, &plain(), &req(&"11".repeat(32), &redeem))
                .await
                .unwrap_err()
                .0,
            StatusCode::CONFLICT
        );
        // an unspent coin with no covenant id is not a bound genesis
        let no_id = setup(&redeem, &tx, 1_000, None);
        assert_eq!(
            verify_genesis(&no_id, &plain(), &req(&tx, &redeem))
                .await
                .unwrap_err()
                .0,
            StatusCode::CONFLICT
        );
        // node down: 503, nothing guessed
        let mut down = setup(&redeem, &tx, 1_000, Some(&id));
        down.down = true;
        assert_eq!(
            verify_genesis(&down, &plain(), &req(&tx, &redeem))
                .await
                .unwrap_err()
                .0,
            StatusCode::SERVICE_UNAVAILABLE
        );
        // index down: 503, the creator is never taken from the caller
        let idx = FakeIndex(Err("index answered 502".into()));
        assert_eq!(
            verify_genesis(&chain, &idx, &req(&tx, &redeem))
                .await
                .unwrap_err()
                .0,
            StatusCode::SERVICE_UNAVAILABLE
        );
    }

    #[tokio::test]
    async fn a_successor_coin_is_not_a_genesis() {
        let redeem = [0x51u8];
        let tx = "ab".repeat(32);
        let id = "cd".repeat(32);
        let chain = setup(&redeem, &tx, 1_000, Some(&id));
        let spends_a_covenant = FakeIndex(Ok(Funding {
            creator: CREATOR.into(),
            all_plain: false,
        }));
        let err = verify_genesis(&chain, &spends_a_covenant, &req(&tx, &redeem))
            .await
            .unwrap_err();
        assert_eq!(err.0, StatusCode::CONFLICT);
        assert!(err.1.contains("successor"));
    }

    #[test]
    fn funding_is_read_from_the_index_document_and_every_input_must_be_plain() {
        let tx = "ab".repeat(32);
        let doc = |addrs: &[&str], accepted: bool| {
            let inputs: Vec<Value> = addrs
                .iter()
                .map(|a| json!({ "previous_outpoint_address": a }))
                .collect();
            json!({ "transaction_id": tx, "is_accepted": accepted, "inputs": inputs }).to_string()
        };
        let p2pk2 = "kaspa:qzy92k0zrazjjlahckaqlkt00xavrlr6kmms4fxtwm95adrsphmjv2wd2eszv";
        let f = parse_funding(&doc(&[CREATOR, p2pk2], true), &tx).unwrap();
        assert_eq!(
            f,
            Funding {
                creator: CREATOR.into(),
                all_plain: true
            }
        );
        // a script hash input (kaspa:p...) makes it a successor
        let sh = "kaspa:prgwdx9x20sv2s43n99vetz4dvynt2dhnmw6z85uv67tah3ag3jfk2zj8m9tm";
        let f = parse_funding(&doc(&[CREATOR, sh], true), &tx).unwrap();
        assert!(!f.all_plain);
        assert_eq!(f.creator, CREATOR);
        // not accepted, wrong tx, no inputs: errors, never a default creator
        assert!(parse_funding(&doc(&[CREATOR], false), &tx).is_err());
        assert!(parse_funding(&doc(&[CREATOR], true), &"cd".repeat(32)).is_err());
        assert!(parse_funding(&doc(&[], true), &tx).is_err());
        assert!(parse_funding("not json", &tx).is_err());
    }

    #[tokio::test]
    async fn live_coins_keeps_only_coins_the_node_shows_unspent_and_drops_what_it_cannot_read() {
        let redeem = [0x51u8];
        let tx = "ab".repeat(32);
        let id = "cd".repeat(32);
        let chain = setup(&redeem, &tx, 500, Some(&id));
        let addr = p2sh_address(&redeem);
        let unspent = CurrentCoin {
            covenant_id: id.clone(),
            tx_id: tx.clone(),
            index: 0,
            redeem_hex: "51".into(),
            address: addr.clone(),
            value_sompi: 500,
        };
        let spent = CurrentCoin {
            covenant_id: "ee".repeat(32),
            tx_id: "11".repeat(32),
            index: 0,
            redeem_hex: "51".into(),
            address: addr.clone(),
            value_sompi: 500,
        };
        let live = live_coins(&chain, vec![unspent.clone(), spent]).await;
        assert_eq!(live.len(), 1);
        assert_eq!(live.get(&id), Some(&unspent));
        let mut down = setup(&redeem, &tx, 500, Some(&id));
        down.down = true;
        assert!(
            live_coins(&down, vec![unspent]).await.is_empty(),
            "fail closed"
        );
    }

    // ── lineage rule ──

    struct LineIndex(Result<TxView, String>);
    impl FundingIndex for LineIndex {
        fn funding<'a>(&'a self, _tx: &'a str) -> BoxFut<'a, Result<Funding, String>> {
            Box::pin(async move { Err("not used".to_string()) })
        }
        fn tx_view<'a>(&'a self, _tx: &'a str) -> BoxFut<'a, Result<TxView, String>> {
            Box::pin(async move { self.0.clone() })
        }
    }

    const NEXT: &str = "kaspa:prlq0kvmalvanfwld7h57d8mrxnqqe0ewz7eej2uxyjnae7nf7p87jzqthztz";

    fn cur(tx: &str, id: &str) -> CurrentCoin {
        CurrentCoin {
            covenant_id: id.into(),
            tx_id: tx.into(),
            index: 0,
            redeem_hex: "51".into(),
            address: "kaspa:old".into(),
            value_sompi: 20_000,
        }
    }

    fn view(spends_tx: &str, id: Option<&str>) -> TxView {
        TxView {
            spends: vec![(spends_tx.into(), 1), (spends_tx.into(), 0)],
            outputs: vec![
                TxOut {
                    index: 0,
                    address: NEXT.into(),
                    amount: 19_000,
                    covenant_id: id.map(|i| i.to_string()),
                },
                TxOut {
                    index: 1,
                    address: CREATOR.into(),
                    amount: 5,
                    covenant_id: None,
                },
            ],
            sig_scripts: vec![],
        }
    }

    fn next_chain(tx: &str, id: Option<&str>) -> FakeChain {
        let mut c = FakeChain {
            utxos: HashMap::new(),
            ids: HashMap::new(),
            down: false,
        };
        c.utxos.insert(
            NEXT.into(),
            vec![Utxo {
                tx_id: tx.into(),
                index: 0,
                amount: 19_000,
            }],
        );
        if let Some(i) = id {
            c.ids.insert((tx.into(), 0), i.into());
        }
        c
    }

    #[tokio::test]
    async fn the_lineage_rule_follows_a_spend_of_the_recorded_coin_without_the_redeem() {
        let (t1, t2, id) = ("11".repeat(32), "22".repeat(32), "cd".repeat(32));
        let got = verify_lineage(
            &next_chain(&t2, Some(&id)),
            &LineIndex(Ok(view(&t1, Some(&id)))),
            &cur(&t1, &id),
            &id,
            &t2,
            0,
        )
        .await
        .unwrap();
        assert_eq!(
            got,
            CurrentCoin {
                covenant_id: id.clone(),
                tx_id: t2.clone(),
                index: 0,
                redeem_hex: String::new(),
                address: NEXT.into(),
                value_sompi: 19_000
            }
        );
    }

    #[tokio::test]
    async fn the_lineage_rule_fails_closed() {
        let (t1, t2, id, other) = (
            "11".repeat(32),
            "22".repeat(32),
            "cd".repeat(32),
            "ee".repeat(32),
        );
        let ok_chain = next_chain(&t2, Some(&id));
        let c = cur(&t1, &id);
        let code = |r: Result<CurrentCoin, (StatusCode, String)>| r.unwrap_err().0;
        // the transaction does not spend the recorded coin (somebody else's transaction)
        assert_eq!(
            code(
                verify_lineage(
                    &ok_chain,
                    &LineIndex(Ok(view(&"99".repeat(32), Some(&id)))),
                    &c,
                    &id,
                    &t2,
                    0
                )
                .await
            ),
            StatusCode::CONFLICT
        );
        // the output has no covenant id, or another one, or does not exist
        assert_eq!(
            code(verify_lineage(&ok_chain, &LineIndex(Ok(view(&t1, None))), &c, &id, &t2, 0).await),
            StatusCode::CONFLICT
        );
        assert_eq!(
            code(
                verify_lineage(
                    &ok_chain,
                    &LineIndex(Ok(view(&t1, Some(&other)))),
                    &c,
                    &id,
                    &t2,
                    0
                )
                .await
            ),
            StatusCode::CONFLICT
        );
        assert_eq!(
            code(
                verify_lineage(
                    &ok_chain,
                    &LineIndex(Ok(view(&t1, Some(&id)))),
                    &c,
                    &id,
                    &t2,
                    7
                )
                .await
            ),
            StatusCode::CONFLICT
        );
        // the index says yes but our node does not show it unspent (already moved on, or not seen yet)
        let spent = FakeChain {
            utxos: HashMap::new(),
            ids: HashMap::new(),
            down: false,
        };
        assert_eq!(
            code(
                verify_lineage(
                    &spent,
                    &LineIndex(Ok(view(&t1, Some(&id)))),
                    &c,
                    &id,
                    &t2,
                    0
                )
                .await
            ),
            StatusCode::CONFLICT
        );
        // the index says yes but our node shows the coin under another covenant id, or none
        assert_eq!(
            code(
                verify_lineage(
                    &next_chain(&t2, Some(&other)),
                    &LineIndex(Ok(view(&t1, Some(&id)))),
                    &c,
                    &id,
                    &t2,
                    0
                )
                .await
            ),
            StatusCode::CONFLICT
        );
        assert_eq!(
            code(
                verify_lineage(
                    &next_chain(&t2, None),
                    &LineIndex(Ok(view(&t1, Some(&id)))),
                    &c,
                    &id,
                    &t2,
                    0
                )
                .await
            ),
            StatusCode::CONFLICT
        );
        // the index or the node cannot answer: 503, nothing is guessed
        assert_eq!(
            code(
                verify_lineage(
                    &ok_chain,
                    &LineIndex(Err("index answered 502".into())),
                    &c,
                    &id,
                    &t2,
                    0
                )
                .await
            ),
            StatusCode::SERVICE_UNAVAILABLE
        );
        let mut down = next_chain(&t2, Some(&id));
        down.down = true;
        assert_eq!(
            code(
                verify_lineage(&down, &LineIndex(Ok(view(&t1, Some(&id)))), &c, &id, &t2, 0).await
            ),
            StatusCode::SERVICE_UNAVAILABLE
        );
        // an index that cannot show transactions at all (the default) is a 503, never a yes
        assert_eq!(
            code(verify_lineage(&ok_chain, &plain(), &c, &id, &t2, 0).await),
            StatusCode::SERVICE_UNAVAILABLE
        );
    }

    #[tokio::test]
    async fn the_lineage_rule_is_idempotent_for_the_coin_already_recorded() {
        let (t2, id) = ("22".repeat(32), "cd".repeat(32));
        let mut recorded = cur(&t2, &id);
        recorded.address = NEXT.into();
        recorded.redeem_hex = "abcd".into();
        // no index call is needed (this index would answer an error), only the node
        let got = verify_lineage(
            &next_chain(&t2, Some(&id)),
            &LineIndex(Err("must not be asked".into())),
            &recorded,
            &id,
            &t2,
            0,
        )
        .await
        .unwrap();
        // "abcd" does not hash to NEXT, so it is no redeem of this coin and is not carried (a redeem
        // that does hash is kept: see the_same_coin_again_keeps_a_valid_redeem_and_drops_an_invalid_one)
        assert_eq!(got.redeem_hex, "");
        assert_eq!(got.tx_id, t2);
        // and it still has to be unspent on the node
        let spent = FakeChain {
            utxos: HashMap::new(),
            ids: HashMap::new(),
            down: false,
        };
        assert_eq!(
            verify_lineage(&spent, &LineIndex(Err("x".into())), &recorded, &id, &t2, 0)
                .await
                .unwrap_err()
                .0,
            StatusCode::CONFLICT
        );
    }

    #[test]
    fn the_index_document_is_read_for_spent_outpoints_and_covenant_outputs() {
        let tx = "ab".repeat(32);
        let prev = "11".repeat(32);
        let id = "cd".repeat(32);
        let doc = |accepted: Value, inputs: Value| {
            json!({
                "transaction_id": tx, "is_accepted": accepted, "inputs": inputs,
                "outputs": [
                    { "index": 0, "amount": 19999000, "script_public_key_address": NEXT, "covenant_id": id.to_ascii_uppercase(), "covenant_authorizing_input": 0 },
                    { "index": 1, "amount": 7, "script_public_key_address": CREATOR, "covenant_id": null }
                ]
            })
            .to_string()
        };
        let inputs = json!([{ "previous_outpoint_hash": prev, "previous_outpoint_index": "0" }, { "previous_outpoint_hash": prev, "previous_outpoint_index": 1 }]);
        let v = parse_tx_view(&doc(json!(true), inputs.clone()), &tx).unwrap();
        assert_eq!(v.spends, vec![(prev.clone(), 0), (prev.clone(), 1)]);
        assert_eq!(
            v.outputs[0],
            TxOut {
                index: 0,
                address: NEXT.into(),
                amount: 19_999_000,
                covenant_id: Some(id.clone())
            }
        );
        assert_eq!(v.outputs[1].covenant_id, None);
        assert!(
            parse_tx_view(&doc(json!(false), inputs.clone()), &tx).is_err(),
            "not accepted"
        );
        assert!(
            parse_tx_view(&doc(json!(true), inputs.clone()), &"cd".repeat(32)).is_err(),
            "another transaction"
        );
        assert!(parse_tx_view(&doc(json!(true), json!([])), &tx).is_err());
        assert!(parse_tx_view(
            &doc(
                json!(true),
                json!([{ "previous_outpoint_hash": "zz", "previous_outpoint_index": "0" }])
            ),
            &tx
        )
        .is_err());
        assert!(parse_tx_view("not json", &tx).is_err());
    }

    #[test]
    fn observe_without_a_redeem_is_a_valid_request_body() {
        let r: ObserveRequest = serde_json::from_str(&format!(
            "{{\"tx_id\":\"{}\",\"index\":1}}",
            "ab".repeat(32)
        ))
        .unwrap();
        assert!(r.redeem_hex.is_none());
        assert_eq!(r.index, 1);
        let r: ObserveRequest = serde_json::from_str(&format!(
            "{{\"tx_id\":\"{}\",\"redeem_hex\":\"51\"}}",
            "ab".repeat(32)
        ))
        .unwrap();
        assert_eq!(r.redeem_hex.as_deref(), Some("51"));
    }

    // ── lineage chain ──

    struct MapIndex(HashMap<String, Result<TxView, String>>);
    impl FundingIndex for MapIndex {
        fn funding<'a>(&'a self, _tx: &'a str) -> BoxFut<'a, Result<Funding, String>> {
            Box::pin(async move { Err("not used".to_string()) })
        }
        fn tx_view<'a>(&'a self, tx: &'a str) -> BoxFut<'a, Result<TxView, String>> {
            Box::pin(async move {
                self.0
                    .get(tx)
                    .cloned()
                    .unwrap_or_else(|| Err("index answered 404 Not Found".to_string()))
            })
        }
    }

    fn txid(n: u8) -> String {
        format!("{n:02x}").repeat(32)
    }

    /// n covenant moves after the recorded coin (txid(1):0): txid(2) spends it, txid(3) spends txid(2):0, ...
    fn moves(id: &str, n: u8) -> MapIndex {
        let mut m = HashMap::new();
        for k in 0..n {
            let (t, prev) = (txid(2 + k), txid(1 + k));
            m.insert(
                t,
                Ok(TxView {
                    spends: vec![(prev, 0)],
                    outputs: vec![TxOut {
                        index: 0,
                        address: format!("{NEXT}-{k}"),
                        amount: 1_000 - k as u64,
                        covenant_id: Some(id.to_string()),
                    }],
                    sig_scripts: vec![],
                }),
            );
        }
        MapIndex(m)
    }

    fn tip_chain(tx: &str, id: &str, k: u8) -> FakeChain {
        let mut c = FakeChain {
            utxos: HashMap::new(),
            ids: HashMap::new(),
            down: false,
        };
        c.utxos.insert(
            format!("{NEXT}-{k}"),
            vec![Utxo {
                tx_id: tx.into(),
                index: 0,
                amount: 1_000 - k as u64,
            }],
        );
        c.ids.insert((tx.into(), 0), id.into());
        c
    }

    fn hops(from: u8, to: u8) -> Vec<Hop> {
        (from..=to)
            .map(|n| Hop {
                tx_id: txid(n),
                index: 0,
            })
            .collect()
    }

    #[tokio::test]
    async fn a_chain_of_hops_needs_the_node_only_for_the_last_coin() {
        let id = "cd".repeat(32);
        let c = cur(&txid(1), &id);
        // two moves back to back: the recorded coin was spent by hop 1, hop 1's output by hop 2; only hop 2's output is on the node
        let got = verify_chain(
            &tip_chain(&txid(3), &id, 1),
            &moves(&id, 2),
            &c,
            &id,
            &hops(2, 3),
        )
        .await
        .unwrap();
        assert_eq!(
            got,
            CurrentCoin {
                covenant_id: id.clone(),
                tx_id: txid(3),
                index: 0,
                redeem_hex: String::new(),
                address: format!("{NEXT}-1"),
                value_sompi: 999
            }
        );
        // sixteen hops is the most
        let got = verify_chain(
            &tip_chain(&txid(17), &id, 15),
            &moves(&id, 16),
            &c,
            &id,
            &hops(2, 17),
        )
        .await
        .unwrap();
        assert_eq!(got.tx_id, txid(17));
        // upper case ids are fine
        let up: Vec<Hop> = hops(2, 3)
            .into_iter()
            .map(|h| Hop {
                tx_id: h.tx_id.to_ascii_uppercase(),
                index: 0,
            })
            .collect();
        assert!(
            verify_chain(&tip_chain(&txid(3), &id, 1), &moves(&id, 2), &c, &id, &up)
                .await
                .is_ok()
        );
        // one hop is the single lineage rule
        let one = verify_chain(
            &tip_chain(&txid(2), &id, 0),
            &moves(&id, 1),
            &c,
            &id,
            &hops(2, 2),
        )
        .await
        .unwrap();
        assert_eq!(one.tx_id, txid(2));
    }

    #[tokio::test]
    async fn a_chain_fails_closed() {
        let id = "cd".repeat(32);
        let other = "ee".repeat(32);
        let c = cur(&txid(1), &id);
        let code = |r: Result<CurrentCoin, (StatusCode, String)>| r.unwrap_err().0;
        let good_tip = tip_chain(&txid(4), &id, 2);
        // empty, too long, bad id, a repeated transaction, a hop that is the coin before it
        assert_eq!(
            code(verify_chain(&good_tip, &moves(&id, 3), &c, &id, &[]).await),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            code(verify_chain(&good_tip, &moves(&id, 17), &c, &id, &hops(2, 18)).await),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            code(
                verify_chain(
                    &good_tip,
                    &moves(&id, 3),
                    &c,
                    &id,
                    &[Hop {
                        tx_id: "zz".into(),
                        index: 0
                    }]
                )
                .await
            ),
            StatusCode::BAD_REQUEST
        );
        let dup = vec![
            Hop {
                tx_id: txid(2),
                index: 0,
            },
            Hop {
                tx_id: txid(2),
                index: 0,
            },
        ];
        assert_eq!(
            code(verify_chain(&good_tip, &moves(&id, 3), &c, &id, &dup).await),
            StatusCode::BAD_REQUEST
        );
        let same = vec![
            Hop {
                tx_id: txid(1),
                index: 0,
            },
            Hop {
                tx_id: txid(2),
                index: 0,
            },
        ];
        assert_eq!(
            code(verify_chain(&good_tip, &moves(&id, 3), &c, &id, &same).await),
            StatusCode::BAD_REQUEST
        );
        // the first hop does not spend the recorded coin: start the list at the second move
        assert_eq!(
            code(verify_chain(&good_tip, &moves(&id, 3), &c, &id, &hops(3, 4)).await),
            StatusCode::CONFLICT
        );
        // a gap: hop 3 is missing, so hop 4 does not spend hop 2's output
        let gap = vec![
            Hop {
                tx_id: txid(2),
                index: 0,
            },
            Hop {
                tx_id: txid(4),
                index: 0,
            },
        ];
        assert_eq!(
            code(verify_chain(&good_tip, &moves(&id, 3), &c, &id, &gap).await),
            StatusCode::CONFLICT
        );
        // out of order
        let swapped = vec![
            Hop {
                tx_id: txid(3),
                index: 0,
            },
            Hop {
                tx_id: txid(2),
                index: 0,
            },
        ];
        assert_eq!(
            code(verify_chain(&good_tip, &moves(&id, 3), &c, &id, &swapped).await),
            StatusCode::CONFLICT
        );
        // an intermediate output that loses the covenant id (or carries another one)
        let mut broken = moves(&id, 3);
        if let Some(Ok(v)) = broken.0.get_mut(&txid(3)) {
            v.outputs[0].covenant_id = None;
        }
        assert_eq!(
            code(verify_chain(&good_tip, &broken, &c, &id, &hops(2, 4)).await),
            StatusCode::CONFLICT
        );
        let mut foreign = moves(&id, 3);
        if let Some(Ok(v)) = foreign.0.get_mut(&txid(3)) {
            v.outputs[0].covenant_id = Some(other.clone());
        }
        assert_eq!(
            code(verify_chain(&good_tip, &foreign, &c, &id, &hops(2, 4)).await),
            StatusCode::CONFLICT
        );
        // the last output is not unspent on the node (the covenant moved again), or is under another id, or the node says nothing
        let none = FakeChain {
            utxos: HashMap::new(),
            ids: HashMap::new(),
            down: false,
        };
        assert_eq!(
            code(verify_chain(&none, &moves(&id, 3), &c, &id, &hops(2, 4)).await),
            StatusCode::CONFLICT
        );
        assert_eq!(
            code(
                verify_chain(
                    &tip_chain(&txid(4), &other, 2),
                    &moves(&id, 3),
                    &c,
                    &id,
                    &hops(2, 4)
                )
                .await
            ),
            StatusCode::CONFLICT
        );
        let mut down = tip_chain(&txid(4), &id, 2);
        down.down = true;
        assert_eq!(
            code(verify_chain(&down, &moves(&id, 3), &c, &id, &hops(2, 4)).await),
            StatusCode::SERVICE_UNAVAILABLE
        );
        // an unspent intermediate does not help: a chain that stops one hop early is judged on its own last output
        assert_eq!(
            code(verify_chain(&good_tip, &moves(&id, 3), &c, &id, &hops(2, 3)).await),
            StatusCode::CONFLICT
        );
        // the index cannot show a hop in the middle: 503, nothing guessed
        let mut gone = moves(&id, 3);
        gone.0.insert(txid(3), Err("index answered 502".into()));
        assert_eq!(
            code(verify_chain(&good_tip, &gone, &c, &id, &hops(2, 4)).await),
            StatusCode::SERVICE_UNAVAILABLE
        );
        let mut missing = moves(&id, 3);
        missing.0.remove(&txid(3));
        assert_eq!(
            code(verify_chain(&good_tip, &missing, &c, &id, &hops(2, 4)).await),
            StatusCode::SERVICE_UNAVAILABLE
        );
    }

    #[test]
    fn the_chain_body_parses_and_the_cap_is_sixteen() {
        let body = format!(
            "{{\"hops\":[{{\"tx_id\":\"{}\",\"index\":1}},{{\"tx_id\":\"{}\"}}]}}",
            "ab".repeat(32),
            "cd".repeat(32)
        );
        let r: ObserveRequest = serde_json::from_str(&body).unwrap();
        let h = r.hops.unwrap();
        assert_eq!(h.len(), 2);
        assert_eq!((h[0].index, h[1].index), (1, 0));
        assert!(r.tx_id.is_empty() && r.redeem_hex.is_none());
        assert_eq!(MAX_HOPS, 16);
        // the older body shapes still parse
        let old: ObserveRequest = serde_json::from_str(&format!(
            "{{\"tx_id\":\"{}\",\"index\":2}}",
            "ab".repeat(32)
        ))
        .unwrap();
        assert!(old.hops.is_none());
    }

    #[test]
    fn the_store_is_created_if_not_exists_so_a_rollback_binary_still_boots() {
        assert!(DDL.contains("CREATE TABLE IF NOT EXISTS app.covenant_current_coin"));
        assert!(DDL.contains("covenant_id text PRIMARY KEY"));
    }

    #[test]
    fn the_deploy_kind_is_not_a_house_kind() {
        assert!(!crate::explore_allowlist::is_house(
            &format!("{}:0", "ab".repeat(32)),
            CREATOR,
            DEPLOY_KIND,
            &format!("p2sh-{DEPLOY_KIND}")
        ));
    }

    // Real mainnet counter: covenant 0225cd99..., redeems with count 0, 3 and 7.
    const CTR_GEN: &str = "620395d5980086ebaec1998128296d391b742ae55674c87adfabeb075375cf5b";
    const CTR_BUMP3: &str = "14e0024d16ac8ec4749aba4e10bfa1b1ae44cfafa52f09e98d3de48a5aa40d22";
    const CTR_BUMP4: &str = "142043b61f670d5170a895a4e6c10bc9fdfadce48852f49499e90038071c2794";
    const CTR_CLOSE: &str = "2417f42141785a875e0380684c54e996ab2e3ffc3ef6d06360a4f80bb19088d8";
    const CTR_ID: &str = "0225cd99267b1e047ef17c93e2846ec8aa987f195dfe9c3decd02daa7f5d70f2";
    const CTR_R0: &str = "6b08000000000000000020f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caeb6c760400307a7087637553798201419d75527982599f6975537978ac69527951a253795aa19a69b9009c69b9cf76d0519c69b9cb519c69b900cc009c6900c200be0340420f94a269527954799352790108527958cd7e012052797e7eb976c902e60094765193bc7c7eb976c97602bb80937cbc7eaa02000001aa7e01207e7c7e01877e00c38875757575757575516776045342244487637552798201419d75527978ac6903404b4c7600050088526a74a569b075757551676a6868";
    const CTR_R3: &str = "6b08030000000000000020f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caeb6c760400307a7087637553798201419d75527982599f6975537978ac69527951a253795aa19a69b9009c69b9cf76d0519c69b9cb519c69b900cc009c6900c200be0340420f94a269527954799352790108527958cd7e012052797e7eb976c902e60094765193bc7c7eb976c97602bb80937cbc7eaa02000001aa7e01207e7c7e01877e00c38875757575757575516776045342244487637552798201419d75527978ac6903404b4c7600050088526a74a569b075757551676a6868";
    const CTR_R7: &str = "6b08070000000000000020f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caeb6c760400307a7087637553798201419d75527982599f6975537978ac69527951a253795aa19a69b9009c69b9cf76d0519c69b9cb519c69b900cc009c6900c200be0340420f94a269527954799352790108527958cd7e012052797e7eb976c902e60094765193bc7c7eb976c97602bb80937cbc7eaa02000001aa7e01207e7c7e01877e00c38875757575757575516776045342244487637552798201419d75527978ac6903404b4c7600050088526a74a569b075757551676a6868";
    const CTR_BY3: &str = "0300000000000000";
    const CTR_BY4: &str = "0400000000000000";
    const CTR_TAG: &str = "00307a70";

    fn push_data(d: &[u8]) -> Vec<u8> {
        let mut o = Vec::new();
        match d.len() {
            0 => o.push(0x00),
            1..=75 => o.push(d.len() as u8),
            76..=255 => {
                o.push(0x4c);
                o.push(d.len() as u8);
            }
            n => {
                o.push(0x4d);
                o.extend_from_slice(&(n as u16).to_le_bytes());
            }
        }
        o.extend_from_slice(d);
        o
    }

    /// A call's signature script as the counter's calls look on chain: signature, arguments, redeem.
    fn call_sig(args: &[&str], redeem: &str) -> Vec<u8> {
        let mut o = push_data(&[0x2e; 65]);
        for a in args {
            o.extend(push_data(&hex::decode(a).unwrap()));
        }
        o.extend(push_data(&hex::decode(redeem).unwrap()));
        o
    }

    fn ctr_addr(redeem: &str) -> String {
        p2sh_address(&hex::decode(redeem).unwrap())
    }

    #[test]
    fn signature_script_pushes_are_read_and_anything_else_is_refused() {
        let sig = call_sig(&[CTR_BY3, CTR_TAG], CTR_R0);
        let p = sig_pushes(&sig).unwrap();
        assert_eq!(p.len(), 4);
        assert_eq!(p[0].len(), 65);
        assert_eq!(hex::encode(&p[1]), CTR_BY3);
        assert_eq!(hex::encode(p.last().unwrap()), CTR_R0);
        assert_eq!(sig_pushes(&[]).unwrap().len(), 0);
        assert_eq!(
            sig_pushes(&[0x00, 0x51, 0x60]).unwrap(),
            vec![vec![], vec![1], vec![16]]
        );
        // an opcode that is not a push, or a push that runs past the end, is not a signature script of ours
        assert!(sig_pushes(&[0x76]).is_none());
        assert!(sig_pushes(&[0x05, 0x01, 0x02]).is_none());
        assert!(sig_pushes(&[0x4c]).is_none());
        assert!(sig_pushes(&[0x4d, 0x01]).is_none());
    }

    #[test]
    fn script_numbers_round_trip_in_a_fixed_width() {
        for v in [0i128, 1, 7, 255, 256, -1, -7, 1 << 40, -(1 << 40)] {
            let enc = script_int_fixed(v, 8).unwrap();
            assert_eq!(enc.len(), 8);
            assert_eq!(script_int(&enc), Some(v));
        }
        assert_eq!(
            script_int_fixed(7, 8).unwrap(),
            hex::decode("0700000000000000").unwrap()
        );
        assert_eq!(script_int_fixed(128, 1), None);
        assert_eq!(script_int_fixed(127, 1).unwrap(), vec![0x7f]);
        assert_eq!(script_int_fixed(-127, 1).unwrap(), vec![0xff]);
        assert_eq!(script_int_fixed(1, 0), None);
        assert_eq!(script_int_fixed(1, 9), None);
        assert_eq!(script_int(&[0u8; 10]), None);
    }

    #[test]
    fn a_revealed_redeem_counts_only_when_it_hashes_to_the_spent_coins_address() {
        let sig = call_sig(&[CTR_BY3, CTR_TAG], CTR_R0);
        let (r, args) = revealed_redeem(&sig, &ctr_addr(CTR_R0)).unwrap();
        assert_eq!(hex::encode(r), CTR_R0);
        assert_eq!(args.len(), 3);
        // the address of another count: the pushed script is not the one this coin was locked with
        assert!(revealed_redeem(&sig, &ctr_addr(CTR_R3)).is_none());
        assert!(revealed_redeem(&[], &ctr_addr(CTR_R0)).is_none());
        assert!(revealed_redeem(&[0x76, 0x76], &ctr_addr(CTR_R0)).is_none());
        // too big
        let big = push_data(&vec![0x51; MAX_REDEEM_BYTES + 1]);
        assert!(revealed_redeem(&big, &p2sh_address(&vec![0x51; MAX_REDEEM_BYTES + 1])).is_none());
    }

    #[test]
    fn the_counters_next_script_is_derived_and_only_kept_when_the_address_agrees() {
        let (r0, r3, r7) = (
            hex::decode(CTR_R0).unwrap(),
            hex::decode(CTR_R3).unwrap(),
            hex::decode(CTR_R7).unwrap(),
        );
        let by3 = vec![hex::decode(CTR_BY3).unwrap(), hex::decode(CTR_TAG).unwrap()];
        let by4 = vec![hex::decode(CTR_BY4).unwrap(), hex::decode(CTR_TAG).unwrap()];
        // the real chain: count 0 -> 3 -> 7
        assert_eq!(
            derive_successor(&r0, &by3, &ctr_addr(CTR_R3)),
            Some(r3.clone())
        );
        assert_eq!(
            derive_successor(&r3, &by4, &ctr_addr(CTR_R7)),
            Some(r7.clone())
        );
        // a step that is not an argument but is small is found too
        assert_eq!(
            derive_successor(&r0, &[], &ctr_addr(CTR_R7)),
            Some(r7.clone())
        );
        assert_eq!(
            derive_successor(&r7, &[], &ctr_addr(CTR_R3)),
            Some(r3.clone())
        );
        // the same script (a covenant that does not change) is the same script
        assert_eq!(
            derive_successor(&r3, &[], &ctr_addr(CTR_R3)),
            Some(r3.clone())
        );
        // the address of a script this cannot reach: nothing is guessed
        assert_eq!(derive_successor(&r0, &by3, &p2sh_address(&[0x51])), None);
        assert_eq!(derive_successor(&[0x51], &[], &ctr_addr(CTR_R3)), None);
        assert_eq!(derive_successor(&r0, &[], "kaspa:nonsense"), None);
        // a far jump needs the call's own argument (here 1000, not in the small range)
        let mut far = r0.clone();
        far[2..10].copy_from_slice(&script_int_fixed(1000, 8).unwrap());
        let far_addr = p2sh_address(&far);
        assert_eq!(derive_successor(&r0, &[], &far_addr), None);
        assert_eq!(
            derive_successor(&r0, &[script_int_fixed(1000, 8).unwrap()], &far_addr),
            Some(far)
        );
    }

    #[test]
    fn a_stored_redeem_is_only_believed_when_it_hashes_to_its_address() {
        assert!(redeem_matches(CTR_R3, &ctr_addr(CTR_R3)));
        assert!(redeem_matches(
            &format!("0x{}", CTR_R3.to_uppercase()),
            &ctr_addr(CTR_R3)
        ));
        assert!(!redeem_matches(CTR_R0, &ctr_addr(CTR_R3)));
        assert!(!redeem_matches("", &ctr_addr(CTR_R3)));
        assert!(!redeem_matches("zz", &ctr_addr(CTR_R3)));
        let c = CurrentCoin {
            covenant_id: CTR_ID.into(),
            tx_id: txid(1),
            index: 0,
            redeem_hex: String::new(),
            address: ctr_addr(CTR_R3),
            value_sompi: 5,
        };
        let j = coin_json_redeem(&c, Some(true));
        assert_eq!(j["redeem_known"], json!(false));
        assert!(j["redeem_hex"].is_null());
        let ok = CurrentCoin {
            redeem_hex: CTR_R3.into(),
            ..c.clone()
        };
        let j = coin_json_redeem(&ok, Some(true));
        assert_eq!(j["redeem_known"], json!(true));
        assert_eq!(j["redeem_hex"], json!(CTR_R3));
        // the old shape (Explore) is unchanged
        assert!(coin_json(&ok, Some(true)).get("redeem_hex").is_none());
        // a redeem of another coin is hidden, not shown
        let stale = CurrentCoin {
            redeem_hex: CTR_R0.into(),
            ..c
        };
        assert!(coin_json_redeem(&stale, None)["redeem_hex"].is_null());
    }

    fn ctr_view(prev_tx: &str, prev_redeem: &str, args: &[&str], out_redeem: &str) -> TxView {
        TxView {
            spends: vec![(prev_tx.to_string(), 0)],
            outputs: vec![TxOut {
                index: 0,
                address: ctr_addr(out_redeem),
                amount: 50_000_000,
                covenant_id: Some(CTR_ID.into()),
            }],
            sig_scripts: vec![call_sig(args, prev_redeem)],
        }
    }

    fn ctr_chain(tx: &str, redeem: &str) -> FakeChain {
        let mut c = FakeChain {
            utxos: HashMap::new(),
            ids: HashMap::new(),
            down: false,
        };
        c.utxos.insert(
            ctr_addr(redeem),
            vec![Utxo {
                tx_id: tx.into(),
                index: 0,
                amount: 50_000_000,
            }],
        );
        c.ids.insert((tx.into(), 0), CTR_ID.into());
        c
    }

    fn ctr_index() -> MapIndex {
        let mut m = HashMap::new();
        m.insert(
            CTR_BUMP3.to_string(),
            Ok(ctr_view(CTR_GEN, CTR_R0, &[CTR_BY3, CTR_TAG], CTR_R3)),
        );
        m.insert(
            CTR_BUMP4.to_string(),
            Ok(ctr_view(CTR_BUMP3, CTR_R3, &[CTR_BY4, CTR_TAG], CTR_R7)),
        );
        MapIndex(m)
    }

    fn ctr_cur(redeem_hex: &str) -> CurrentCoin {
        CurrentCoin {
            covenant_id: CTR_ID.into(),
            tx_id: CTR_GEN.into(),
            index: 0,
            redeem_hex: redeem_hex.into(),
            address: ctr_addr(CTR_R0),
            value_sompi: 50_000_000,
        }
    }

    #[tokio::test]
    async fn the_lineage_rule_records_the_redeem_of_the_new_coin_of_a_counter() {
        // the coin recorded at genesis has the genesis redeem; one bump later the new coin has ITS redeem
        let got = verify_lineage(
            &ctr_chain(CTR_BUMP3, CTR_R3),
            &ctr_index(),
            &ctr_cur(CTR_R0),
            CTR_ID,
            CTR_BUMP3,
            0,
        )
        .await
        .unwrap();
        assert_eq!(got.redeem_hex, CTR_R3);
        assert!(redeem_matches(&got.redeem_hex, &got.address));
        // the recorded redeem was empty (followed before this fix): still derived, from what the spend revealed
        let got = verify_lineage(
            &ctr_chain(CTR_BUMP3, CTR_R3),
            &ctr_index(),
            &ctr_cur(""),
            CTR_ID,
            CTR_BUMP3,
            0,
        )
        .await
        .unwrap();
        assert_eq!(got.redeem_hex, CTR_R3);
    }

    #[tokio::test]
    async fn the_chain_rule_records_the_redeem_of_the_last_coin_after_several_bumps() {
        let hops = vec![
            Hop {
                tx_id: CTR_BUMP3.into(),
                index: 0,
            },
            Hop {
                tx_id: CTR_BUMP4.into(),
                index: 0,
            },
        ];
        // from the genesis coin, with or without a redeem on file
        for start in [CTR_R0, ""] {
            let got = verify_chain(
                &ctr_chain(CTR_BUMP4, CTR_R7),
                &ctr_index(),
                &ctr_cur(start),
                CTR_ID,
                &hops,
            )
            .await
            .unwrap();
            assert_eq!(got.tx_id, CTR_BUMP4);
            assert_eq!(got.redeem_hex, CTR_R7);
            assert!(redeem_matches(&got.redeem_hex, &got.address));
        }
    }

    #[tokio::test]
    async fn an_unrelated_tip_cannot_substitute_for_the_reviewed_counter_hops() {
        let hops = vec![
            Hop {
                tx_id: CTR_BUMP3.into(),
                index: 0,
            },
            Hop {
                tx_id: CTR_BUMP4.into(),
                index: 0,
            },
        ];
        let unrelated = ctr_chain(CTR_CLOSE, CTR_R7);
        assert!(
            verify_chain(&unrelated, &ctr_index(), &ctr_cur(CTR_R0), CTR_ID, &hops)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn a_redeem_that_cannot_be_proved_is_left_empty_and_the_coin_is_still_followed() {
        // the spend pushes a script that is not the spent coin's (a wrong or foreign script): the move is
        // still followed (the covenant id and the node vouch for it), no redeem is stored
        let mut m = HashMap::new();
        m.insert(
            CTR_BUMP3.to_string(),
            Ok(ctr_view(CTR_GEN, CTR_R7, &[CTR_BY3, CTR_TAG], CTR_R3)),
        );
        let got = verify_lineage(
            &ctr_chain(CTR_BUMP3, CTR_R3),
            &MapIndex(m),
            &ctr_cur(""),
            CTR_ID,
            CTR_BUMP3,
            0,
        )
        .await
        .unwrap();
        assert_eq!(got.redeem_hex, "");
        // an index that sends no signature scripts at all: same
        let mut v = ctr_view(CTR_GEN, CTR_R0, &[CTR_BY3, CTR_TAG], CTR_R3);
        v.sig_scripts.clear();
        let mut m = HashMap::new();
        m.insert(CTR_BUMP3.to_string(), Ok(v));
        let got = verify_lineage(
            &ctr_chain(CTR_BUMP3, CTR_R3),
            &MapIndex(m),
            &ctr_cur(""),
            CTR_ID,
            CTR_BUMP3,
            0,
        )
        .await
        .unwrap();
        assert_eq!(got.redeem_hex, "");
        // ... but the redeem on file is used when it is valid for the spent coin
        let mut v = ctr_view(CTR_GEN, CTR_R0, &[CTR_BY3, CTR_TAG], CTR_R3);
        v.sig_scripts.clear();
        let mut m = HashMap::new();
        m.insert(CTR_BUMP3.to_string(), Ok(v));
        let got = verify_lineage(
            &ctr_chain(CTR_BUMP3, CTR_R3),
            &MapIndex(m),
            &ctr_cur(CTR_R0),
            CTR_ID,
            CTR_BUMP3,
            0,
        )
        .await
        .unwrap();
        assert_eq!(got.redeem_hex, CTR_R3);
        // the redeem on file is for another coin: not used
        let mut v = ctr_view(CTR_GEN, CTR_R0, &[CTR_BY3, CTR_TAG], CTR_R3);
        v.sig_scripts.clear();
        let mut m = HashMap::new();
        m.insert(CTR_BUMP3.to_string(), Ok(v));
        let got = verify_lineage(
            &ctr_chain(CTR_BUMP3, CTR_R3),
            &MapIndex(m),
            &ctr_cur(CTR_R7),
            CTR_ID,
            CTR_BUMP3,
            0,
        )
        .await
        .unwrap();
        assert_eq!(got.redeem_hex, "");
    }

    #[tokio::test]
    async fn the_same_coin_again_keeps_a_valid_redeem_and_drops_an_invalid_one() {
        let mut cur = ctr_cur(CTR_R3);
        cur.tx_id = CTR_BUMP3.into();
        cur.address = ctr_addr(CTR_R3);
        let got = verify_lineage(
            &ctr_chain(CTR_BUMP3, CTR_R3),
            &MapIndex(HashMap::new()),
            &cur,
            CTR_ID,
            CTR_BUMP3,
            0,
        )
        .await
        .unwrap();
        assert_eq!(got.redeem_hex, CTR_R3);
        cur.redeem_hex = CTR_R0.into();
        let got = verify_lineage(
            &ctr_chain(CTR_BUMP3, CTR_R3),
            &MapIndex(HashMap::new()),
            &cur,
            CTR_ID,
            CTR_BUMP3,
            0,
        )
        .await
        .unwrap();
        assert_eq!(got.redeem_hex, "");
    }

    #[test]
    fn the_index_document_gives_signature_scripts() {
        let body = json!({
            "transaction_id": txid(9), "is_accepted": true,
            "inputs": [
                {"previous_outpoint_hash": txid(1), "previous_outpoint_index": "0", "signature_script": hex::encode(call_sig(&[CTR_BY3], CTR_R0))},
                {"previous_outpoint_hash": txid(2), "previous_outpoint_index": 1}
            ],
            "outputs": [{"index": 0, "script_public_key_address": "kaspa:x", "amount": "5", "covenant_id": CTR_ID}]
        })
        .to_string();
        let v = parse_tx_view(&body, &txid(9)).unwrap();
        assert_eq!(v.spends.len(), 2);
        assert_eq!(v.sig_scripts.len(), 2);
        assert!(!v.sig_scripts[0].is_empty());
        assert!(v.sig_scripts[1].is_empty());
    }

    #[test]
    fn the_routes_merge_with_their_neighbours_without_a_path_conflict() {
        // axum panics at merge time on an overlapping path; this is the check that would catch it.
        let _app: Router = Router::new()
            .merge(routes())
            .merge(crate::explore_allowlist::routes())
            .merge(crate::genesis_plan::routes())
            .merge(crate::chess_tables::routes())
            .merge(crate::broadcast::broadcast_routes());
    }

    // ── child covenants ────────────────────────────────────────────────

    struct ViewIndex {
        funding: Result<Funding, String>,
        views: HashMap<String, TxView>,
        down: bool,
    }
    impl FundingIndex for ViewIndex {
        fn funding<'a>(&'a self, _tx: &'a str) -> BoxFut<'a, Result<Funding, String>> {
            Box::pin(async move { self.funding.clone() })
        }
        fn tx_view<'a>(&'a self, tx: &'a str) -> BoxFut<'a, Result<TxView, String>> {
            Box::pin(async move {
                if self.down {
                    return Err("index answered 502".into());
                }
                self.views
                    .get(tx)
                    .cloned()
                    .ok_or_else(|| "transaction is not accepted yet".to_string())
            })
        }
    }

    struct Book(HashMap<String, String>);
    impl ParentBook for Book {
        fn creator_of<'a>(&'a self, id: &'a str) -> BoxFut<'a, Result<Option<String>, String>> {
            Box::pin(async move { Ok(self.0.get(id).cloned()) })
        }
    }

    struct ChildCase {
        chain: FakeChain,
        index: ViewIndex,
        book: Book,
        req: RecordRequest,
        parent: String,
        child: String,
        parent_tx: String,
    }

    /// A call of parent P (coin parent_tx:1) keeps P at output 0, starts child C at output 1 and
    /// returns wallet change at output 2. C is the KIP-20 genesis id of parent_tx:1 over output 1.
    fn child_case() -> ChildCase {
        let parent_redeem = [0x51u8, 0x01, 0x07];
        let child_redeem = [0x51u8, 0x01, 0x09, 0x75];
        let parent = "ee".repeat(32);
        let parent_tx = "aa".repeat(32);
        let tx = "bb".repeat(32);
        let child_addr = p2sh_address(&child_redeem);
        let child = crate::event_listings::covenant_genesis_id(
            &parent_tx,
            1,
            &[(1, 40_000_000, spk_of_address(&child_addr).unwrap())],
        );
        let mut chain = FakeChain {
            utxos: HashMap::new(),
            ids: HashMap::new(),
            down: false,
        };
        chain.utxos.insert(
            child_addr.clone(),
            vec![Utxo {
                tx_id: tx.clone(),
                index: 1,
                amount: 40_000_000,
            }],
        );
        chain.ids.insert((tx.clone(), 1), child.clone());
        let call = TxView {
            spends: vec![(parent_tx.clone(), 1), ("cc".repeat(32), 0)],
            outputs: vec![
                TxOut {
                    index: 0,
                    address: p2sh_address(&parent_redeem),
                    amount: 60_000_000,
                    covenant_id: Some(parent.clone()),
                },
                TxOut {
                    index: 1,
                    address: child_addr.clone(),
                    amount: 40_000_000,
                    covenant_id: Some(child.clone()),
                },
                TxOut {
                    index: 2,
                    address: CREATOR.into(),
                    amount: 5_000_000,
                    covenant_id: None,
                },
            ],
            sig_scripts: vec![],
        };
        let made = TxView {
            spends: vec![("dd".repeat(32), 0)],
            outputs: vec![TxOut {
                index: 1,
                address: p2sh_address(&parent_redeem),
                amount: 100_000_000,
                covenant_id: Some(parent.clone()),
            }],
            sig_scripts: vec![],
        };
        let mut views = HashMap::new();
        views.insert(tx.clone(), call);
        views.insert(parent_tx.clone(), made);
        let index = ViewIndex {
            funding: Ok(Funding {
                creator: "kaspa:pparent".into(),
                all_plain: false,
            }),
            views,
            down: false,
        };
        let mut book = HashMap::new();
        book.insert(parent.clone(), CREATOR.to_string());
        ChildCase {
            chain,
            index,
            book: Book(book),
            req: RecordRequest {
                genesis_tx_id: tx,
                outpoint_index: 1,
                redeem_hex: hex::encode(child_redeem),
            },
            parent,
            child,
            parent_tx,
        }
    }

    #[tokio::test]
    async fn a_covenant_started_by_a_recorded_covenant_is_recorded_as_its_child() {
        let c = child_case();
        let (v, ch) = verify_genesis_or_child(&c.chain, &c.index, &c.book, &c.req)
            .await
            .unwrap();
        let ch = ch.expect("a child");
        assert_eq!(v.covenant_id, c.child);
        assert_eq!(v.creator, CREATOR, "the parent's creator, never the caller");
        assert_eq!(v.value_sompi, 40_000_000);
        assert_eq!(
            ch,
            ChildOf {
                parent_covenant_id: c.parent.clone(),
                authorizing_tx_id: c.parent_tx.clone(),
                authorizing_index: 1
            }
        );
    }

    #[tokio::test]
    async fn a_plain_genesis_is_still_a_plain_genesis() {
        let redeem = [0x76u8, 0x04, 0x81, 0x87, 0x6f];
        let tx = "ab".repeat(32);
        let id = "cd".repeat(32);
        let chain = setup(&redeem, &tx, 9_000_000, Some(&id));
        let (v, ch) =
            verify_genesis_or_child(&chain, &plain(), &Book(HashMap::new()), &req(&tx, &redeem))
                .await
                .unwrap();
        assert!(ch.is_none());
        assert_eq!(v.covenant_id, id);
    }

    #[tokio::test]
    async fn a_child_fails_closed() {
        // parent not recorded on Covex
        let mut c = child_case();
        c.book.0.clear();
        let e = verify_genesis_or_child(&c.chain, &c.index, &c.book, &c.req)
            .await
            .unwrap_err();
        assert_eq!(e.0, StatusCode::CONFLICT);
        assert!(e.1.contains("not recorded"));
        // the id is not the genesis id of any input (a continuation or a made up id)
        let mut c = child_case();
        let tx = c.req.genesis_tx_id.clone();
        let other = "ff".repeat(32);
        c.chain.ids.insert((tx.clone(), 1), other.clone());
        for o in c
            .index
            .views
            .get_mut(&tx)
            .unwrap()
            .outputs
            .iter_mut()
            .filter(|o| o.index == 1)
        {
            o.covenant_id = Some(other.clone());
        }
        let e = verify_genesis_or_child(&c.chain, &c.index, &c.book, &c.req)
            .await
            .unwrap_err();
        assert!(e.1.contains("not a genesis"), "{}", e.1);
        // the authorizing coin is not a covenant coin
        let mut c = child_case();
        c.index.views.get_mut(&c.parent_tx).unwrap().outputs[0].covenant_id = None;
        let e = verify_genesis_or_child(&c.chain, &c.index, &c.book, &c.req)
            .await
            .unwrap_err();
        assert!(e.1.contains("not a covenant coin"), "{}", e.1);
        // the index and the node disagree about the output
        let mut c = child_case();
        let tx = c.req.genesis_tx_id.clone();
        c.index.views.get_mut(&tx).unwrap().outputs[1].address = CREATOR.into();
        assert_eq!(
            verify_genesis_or_child(&c.chain, &c.index, &c.book, &c.req)
                .await
                .unwrap_err()
                .0,
            StatusCode::CONFLICT
        );
        // a different amount in the group changes the genesis id: refused
        let mut c = child_case();
        let tx = c.req.genesis_tx_id.clone();
        c.index.views.get_mut(&tx).unwrap().outputs[1].amount = 40_000_001;
        assert_eq!(
            verify_genesis_or_child(&c.chain, &c.index, &c.book, &c.req)
                .await
                .unwrap_err()
                .0,
            StatusCode::CONFLICT
        );
        // index down: 503
        let mut c = child_case();
        c.index.down = true;
        assert_eq!(
            verify_genesis_or_child(&c.chain, &c.index, &c.book, &c.req)
                .await
                .unwrap_err()
                .0,
            StatusCode::SERVICE_UNAVAILABLE
        );
        // the coin already spent (not at the address): 409
        let mut c = child_case();
        c.chain.utxos.clear();
        assert_eq!(
            verify_genesis_or_child(&c.chain, &c.index, &c.book, &c.req)
                .await
                .unwrap_err()
                .0,
            StatusCode::CONFLICT
        );
    }

    #[test]
    fn spk_of_address_matches_the_scripts_covex_builds() {
        let redeem = [0x51u8, 0x01, 0x09];
        let addr = p2sh_address(&redeem);
        assert_eq!(
            spk_of_address(&addr).unwrap(),
            crate::event_listings::p2sh_spk(&redeem)
        );
        assert_eq!(
            hex::encode(spk_of_address(CREATOR).unwrap()),
            "20f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caebac"
        );
        assert!(spk_of_address("kaspa:nope").is_none());
    }

    #[test]
    fn the_child_store_is_created_if_not_exists_and_the_child_kind_is_not_a_house_kind() {
        assert!(CHILD_DDL.contains("CREATE TABLE IF NOT EXISTS app.covenant_parent"));
        assert!(!crate::explore_allowlist::is_house(
            &format!("{}:1", "ab".repeat(32)),
            CREATOR,
            CHILD_KIND,
            &format!("p2sh-{CHILD_KIND}")
        ));
    }
}
