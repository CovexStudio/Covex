//! Chain reads and the client-signed broadcast relay, answered from this box's OWN kaspad.
//!
//! # Why these routes exist
//!
//! Until 2026-09-06 a visitor's browser asked a public third-party indexer for every covenant
//! balance the explorer shows, for the UTXOs the recover page spends, and to relay a signed
//! transaction. Measured on a real page load, that was 98 requests to that indexer from the
//! explorer home alone, each one handing a third party the visitor's address and the page they
//! were on. Owner decision (2026-09-06): the browser asks THIS API first, and the API asks the
//! node this box already runs. The public indexer stays reachable from the browser, but only as
//! the fallback for the recovery paths that must keep working when this service is down.
//!
//! # What the shapes are
//!
//! The JSON these routes answer with MIRRORS the public indexer's, field for field, so the one
//! parser in the frontend reads both sources and neither can drift from the other unnoticed:
//!
//! * `GET /address/{addr}/balance`   -> `{ "address": "kaspa:...", "balance": <sompi>, "network": "mainnet" }`
//! * `GET /address/{addr}/utxos`     -> `[ { "address", "outpoint": { "transactionId", "index" },
//!   "utxoEntry": { "amount": "<sompi as a decimal string>", "scriptPublicKey": { "scriptPublicKey": "<hex>" },
//!   "blockDaaScore": "<string>", "isCoinbase": bool, "covenantId"?: "<64 hex>" } }, ... ]`
//!   `covenantId` is present only when the node entry has a 32-byte covenant id.
//! * `GET /address/balances?addresses=a,b,c` -> `{ "network": "mainnet", "balances": [ { "address", "balance" } ] }`
//!   (at most 50 addresses; an address the node gave no answer for is simply absent, never 0)
//! * `POST /broadcast` `{ "transaction": { ...the public REST transaction shape... } }` -> `{ "transactionId": "<hex>" }`
//!   (the legacy `{ "tx_hex": "<borsh hex>" }` body is still accepted)
//!
//! # The rules every handler keeps
//!
//! * **No answer is not an answer.** A refused request is HTTP 400 with an `error`; a node that
//!   is down, slow or erroring is HTTP 503 with an `error`. One exception carries its own code:
//!   a broadcast the node accepted for submission but never answered inside the bound is HTTP
//!   504, because the transaction MAY be in the mempool by then, and the caller must treat that
//!   as "outcome unknown, look at an explorer" rather than as an invitation to submit it
//!   somewhere else. A balance of 0 is only ever sent when the node said 0. The previous handlers answered `{ "balance": 0, "error": ... }` at 200 on
//!   every failure, and 0 is a POSITIVE "this address is empty" finding downstream (it moves a
//!   covenant into the spent bucket), so that shape was a lie waiting to be believed.
//! * **Mainnet only.** Any other `network` label, and any address whose prefix is not mainnet,
//!   is refused before the node is asked anything. Same stance as the boot guard.
//! * **One shared client.** Every handler uses the process-wide wRPC client `main` built and
//!   keeps connected (the same one the balance refresher uses). The previous handlers opened a
//!   fresh websocket per request with a blocking connect, which under a page of covenants would
//!   have been dozens of connections to the node per visitor.
//! * **Bounded.** Every node call is wrapped in a 10 second timeout; a stalled node answers 503
//!   instead of holding the request open.
//! * **The relay MOVES NOTHING by itself.** `POST /broadcast` accepts a transaction the CLIENT
//!   already signed and hands it to the node exactly as the public indexer's submit endpoint
//!   would. No key, no signing, no database write, no crediting; a transaction this server
//!   could not have produced is the only kind it will forward. A body may also carry
//!   `signatures`, one 64-byte signature per input. Those are prepended to the tail already
//!   on that input. This process does not sign. An output that carries a covenant binding, or a version-1 transaction, is
//!   forwarded through the Kaspa 2.1 submit helper so the binding can ride the wire.
//!   A version-0 transaction without a binding still uses this process's 0.15 client.
//!
//! # How it is tested
//!
//! The handlers are thin wrappers over `read_balance`, `read_balances`, `read_utxos` and
//! `relay_broadcast`, which take a `ChainNode`. The tests drive those with a fake node that
//! records what it was asked, so the refusals (wrong network, wrong prefix, bad address, bad
//! transaction) are proven to happen BEFORE the node is touched, the timeout is proven with a
//! paused clock, and every response shape is pinned. A real node is never needed.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;

use secp256k1::schnorr::Signature;
use secp256k1::{Message, Secp256k1, XOnlyPublicKey};

use axum::{
    extract::{Path, Query},
    http::StatusCode,
    response::IntoResponse,
    routing::{get, post},
    Extension, Json, Router,
};
use kaspa_addresses::{Address, Prefix};
use kaspa_consensus_core::subnets::SubnetworkId;
use kaspa_consensus_core::tx::{
    ScriptPublicKey, SignableTransaction, Transaction, TransactionId, TransactionInput,
    TransactionOutpoint, TransactionOutput, UtxoEntry,
};
use kaspa_rpc_core::api::rpc::RpcApi;
use kaspa_rpc_core::{
    RpcBalancesByAddressesEntry, RpcTransaction, RpcTransactionId, RpcTransactionInput,
    RpcTransactionOutpoint, RpcTransactionOutput, RpcUtxosByAddressesEntry,
};
use kaspa_wrpc_client::KaspaRpcClient;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tracing::{info, warn};
use workflow_serializer::prelude::BorshDeserialize;

/// Every node call is bounded by this. A stalled node answers 503, never an open request.
pub(crate) const NODE_TIMEOUT: Duration = Duration::from_secs(10);

/// The most addresses one batch read may carry. The explorer asks in chunks well under this;
/// the cap keeps one request from turning into an unbounded node query.
pub(crate) const MAX_BATCH_ADDRESSES: usize = 50;

type BoxFut<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// The four things these routes need from a node. `KaspaRpcClient` implements it for
/// production; the tests implement it with a fake that records every call.
pub(crate) trait ChainNode: Send + Sync {
    fn connected(&self) -> bool;
    fn submission_ready(&self) -> BoxFut<'_, bool>;
    fn balances(
        &self,
        addresses: Vec<Address>,
    ) -> BoxFut<'_, Result<Vec<RpcBalancesByAddressesEntry>, String>>;
    fn utxos(&self, address: Address) -> BoxFut<'_, Result<Vec<RpcUtxosByAddressesEntry>, String>>;
    fn submit(&self, tx: RpcTransaction) -> BoxFut<'_, Result<RpcTransactionId, String>>;
}

impl ChainNode for KaspaRpcClient {
    fn submission_ready(&self) -> BoxFut<'_, bool> {
        Box::pin(crate::wrpc::paired_mainnet(self))
    }
    fn connected(&self) -> bool {
        self.is_connected()
    }
    fn balances(
        &self,
        addresses: Vec<Address>,
    ) -> BoxFut<'_, Result<Vec<RpcBalancesByAddressesEntry>, String>> {
        Box::pin(async move {
            self.get_balances_by_addresses(addresses)
                .await
                .map_err(|e| e.to_string())
        })
    }
    fn utxos(&self, address: Address) -> BoxFut<'_, Result<Vec<RpcUtxosByAddressesEntry>, String>> {
        Box::pin(async move {
            self.get_utxos_by_addresses(vec![address])
                .await
                .map_err(|e| e.to_string())
        })
    }
    fn submit(&self, tx: RpcTransaction) -> BoxFut<'_, Result<RpcTransactionId, String>> {
        Box::pin(async move {
            self.submit_transaction(tx, false)
                .await
                .map_err(|e| e.to_string())
        })
    }
}

/// Delegates to the one implementation. This used to be its own hardcoded "testnet-12", which
/// meant a request omitting `network` was served a testnet on a mainnet-only product.
fn default_network() -> String {
    crate::covenant_builder::default_network()
}

fn refuse(msg: impl Into<String>) -> (StatusCode, Value) {
    (StatusCode::BAD_REQUEST, json!({ "error": msg.into() }))
}

fn unavailable(msg: impl Into<String>) -> (StatusCode, Value) {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        json!({ "error": msg.into() }),
    )
}

/// The mainnet-only gate every route passes first. Mirrors `wrpc::url_for_network`'s stance:
/// a non-mainnet label is REFUSED, never routed, and a typo is not consent to guess.
fn require_mainnet(network: &str) -> Result<(), (StatusCode, Value)> {
    if crate::covenant_builder::is_mainnet(network.trim()) {
        Ok(())
    } else {
        Err(refuse(format!(
            "this service is mainnet-only; network '{network}' is not served"
        )))
    }
}

/// Parse an address and insist it is a MAINNET address. A testnet address is syntactically
/// fine and would simply read as empty on the mainnet node, which is the kind of 0 this module
/// exists to never send.
fn mainnet_address(raw: &str) -> Result<Address, (StatusCode, Value)> {
    let addr =
        Address::try_from(raw.trim()).map_err(|e| refuse(format!("invalid address: {e}")))?;
    if !matches!(addr.prefix, Prefix::Mainnet) {
        return Err(refuse(format!(
            "address '{}' is not a mainnet address (prefix {})",
            raw.trim(),
            addr.prefix
        )));
    }
    Ok(addr)
}

/// A node call that has not answered inside NODE_TIMEOUT answers 503.
async fn bounded<T>(
    fut: BoxFut<'_, Result<T, String>>,
    what: &str,
) -> Result<T, (StatusCode, Value)> {
    match tokio::time::timeout(NODE_TIMEOUT, fut).await {
        Ok(Ok(v)) => Ok(v),
        Ok(Err(e)) => Err(unavailable(format!("node error while {what}: {e}"))),
        Err(_) => Err(unavailable(format!(
            "timed out after {}s while {what}",
            NODE_TIMEOUT.as_secs()
        ))),
    }
}

fn require_connected(node: &dyn ChainNode) -> Result<(), (StatusCode, Value)> {
    if node.connected() {
        Ok(())
    } else {
        Err(unavailable(
            "the node is not connected right now (it reconnects on its own; retry shortly)",
        ))
    }
}

// ── Reads ─────────────────────────────────────────────────────────────────────────────────────

/// `GET /address/{addr}/balance`. Mirrors the public indexer's `{ address, balance }`.
pub(crate) async fn read_balance(
    node: &dyn ChainNode,
    network: &str,
    raw_addr: &str,
) -> (StatusCode, Value) {
    let addr = match require_mainnet(network).and_then(|_| mainnet_address(raw_addr)) {
        Ok(a) => a,
        Err(e) => return e,
    };
    if let Err(e) = require_connected(node) {
        return e;
    }
    let entries = match bounded(node.balances(vec![addr.clone()]), "reading a balance").await {
        Ok(v) => v,
        Err(e) => return e,
    };
    match entries.into_iter().find(|e| e.address == addr) {
        Some(RpcBalancesByAddressesEntry {
            balance: Some(balance),
            ..
        }) => (
            StatusCode::OK,
            json!({ "address": addr.to_string(), "balance": balance, "network": "mainnet" }),
        ),
        // The node answered but carried no balance for this address. That is not 0.
        _ => unavailable("the node returned no balance for this address"),
    }
}

/// `GET /address/balances?addresses=a,b,c`. One node call for up to MAX_BATCH_ADDRESSES
/// addresses. An address the node gave no answer for is ABSENT from the reply, never 0.
pub(crate) async fn read_balances(
    node: &dyn ChainNode,
    network: &str,
    raw_list: &str,
) -> (StatusCode, Value) {
    if let Err(e) = require_mainnet(network) {
        return e;
    }
    let raws: Vec<&str> = raw_list
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if raws.is_empty() {
        return refuse("addresses is empty; pass a comma-separated list");
    }
    if raws.len() > MAX_BATCH_ADDRESSES {
        return refuse(format!(
            "too many addresses ({}); at most {MAX_BATCH_ADDRESSES} per request",
            raws.len()
        ));
    }
    let mut addrs = Vec::with_capacity(raws.len());
    for raw in &raws {
        match mainnet_address(raw) {
            Ok(a) => addrs.push(a),
            Err(e) => return e,
        }
    }
    if let Err(e) = require_connected(node) {
        return e;
    }
    let entries = match bounded(node.balances(addrs), "reading balances").await {
        Ok(v) => v,
        Err(e) => return e,
    };
    let balances: Vec<Value> = entries
        .into_iter()
        .filter_map(|e| {
            e.balance
                .map(|b| json!({ "address": e.address.to_string(), "balance": b }))
        })
        .collect();
    (
        StatusCode::OK,
        json!({ "network": "mainnet", "balances": balances }),
    )
}

/// `GET /address/{addr}/utxos`. Mirrors the public indexer's array of
/// `{ address, outpoint, utxoEntry }`, amounts as decimal STRINGS so a u64 above 2^53 survives
/// the trip (the recover page turns these straight into the BigInt a spend sighash commits).
pub(crate) async fn read_utxos(
    node: &dyn ChainNode,
    network: &str,
    raw_addr: &str,
) -> (StatusCode, Value) {
    let addr = match require_mainnet(network).and_then(|_| mainnet_address(raw_addr)) {
        Ok(a) => a,
        Err(e) => return e,
    };
    if let Err(e) = require_connected(node) {
        return e;
    }
    let entries = match bounded(node.utxos(addr.clone()), "reading UTXOs").await {
        Ok(v) => v,
        Err(e) => return e,
    };
    let list: Vec<Value> = entries
        .into_iter()
        .map(|e| {
            json!({
                "address": e.address.map(|a| a.to_string()).unwrap_or_else(|| addr.to_string()),
                "outpoint": {
                    "transactionId": e.outpoint.transaction_id.to_string(),
                    "index": e.outpoint.index,
                },
                "utxoEntry": {
                    "amount": e.utxo_entry.amount.to_string(),
                    "scriptPublicKey": {
                        "version": e.utxo_entry.script_public_key.version(),
                        "scriptPublicKey": hex::encode(e.utxo_entry.script_public_key.script()),
                    },
                    "blockDaaScore": e.utxo_entry.block_daa_score.to_string(),
                    "isCoinbase": e.utxo_entry.is_coinbase,
                },
            })
        })
        .collect();
    (StatusCode::OK, Value::Array(list))
}

/// Copy a covenant id onto a UTXO row only when `lines` names that outpoint
/// with 32 bytes of hex. A line with no id, and a failed read, leave the row unchanged.
pub(crate) fn attach_covenant_ids(body: &mut Value, lines: &str) {
    let Some(rows) = body.as_array_mut() else {
        return;
    };
    let mut ids: HashMap<(String, u64), (String, Option<u16>)> = HashMap::new();
    for line in lines.lines() {
        let mut parts = line.split_whitespace();
        let Some(txid) = parts.next() else {
            continue;
        };
        let Some(index) = parts.next().and_then(|raw| raw.parse::<u64>().ok()) else {
            continue;
        };
        let id = parts.next().unwrap_or("");
        let authorizing = parts.next().and_then(|raw| raw.parse::<u16>().ok());
        if parts.next().is_some() {
            continue;
        }
        if txid.len() != 64 || !txid.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            continue;
        }
        if id.len() == 64 && id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            ids.insert(
                (txid.to_ascii_lowercase(), index),
                (id.to_ascii_lowercase(), authorizing),
            );
        }
    }
    for row in rows.iter_mut() {
        let Some(obj) = row.as_object_mut() else {
            continue;
        };
        let txid = obj
            .get("outpoint")
            .and_then(|outpoint| outpoint.get("transactionId"))
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let Some(index) = obj
            .get("outpoint")
            .and_then(|outpoint| outpoint.get("index"))
            .and_then(|value| value.as_u64())
        else {
            continue;
        };
        let Some((id, authorizing)) = ids.get(&(txid, index)) else {
            continue;
        };
        if let Some(entry) = obj
            .get_mut("utxoEntry")
            .and_then(|entry| entry.as_object_mut())
        {
            entry.insert("covenantId".to_string(), Value::String(id.clone()));
            if let Some(input) = authorizing {
                entry.insert("authorizingInput".to_string(), json!(*input));
            }
        }
    }
}

/// Ask the v2 engine for covenant ids. A missing binary, a bad url, or a timeout
/// returns nothing. The caller keeps the UTXO list from the 0.15 client.
pub(crate) async fn covenant_id_lines(address: &str) -> Option<String> {
    let bin = std::env::var("COVEX_TOCCATA_EXEC").ok()?;
    let bin = bin.trim().to_string();
    if bin.is_empty() {
        return None;
    }
    let url = std::env::var("KASPA_WRPC_URL_MAINNET")
        .or_else(|_| std::env::var("KASPA_WRPC_URL"))
        .ok()?;
    let url = url.trim().to_string();
    if !(url.starts_with("ws://") || url.starts_with("wss://")) {
        return None;
    }
    let address = address.to_string();
    let joined = tokio::time::timeout(
        Duration::from_secs(16),
        tokio::task::spawn_blocking(move || read_covenant_lines(&bin, &url, &address)),
    )
    .await;
    match joined {
        Ok(Ok(lines)) => lines,
        _ => None,
    }
}

fn read_covenant_lines(bin: &str, url: &str, address: &str) -> Option<String> {
    let mut child = std::process::Command::new(bin)
        .arg("utxo-record")
        .arg(url)
        .arg(address)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let mut stdout = String::new();
                if let Some(mut out) = child.stdout.take() {
                    use std::io::Read;
                    let _ = out.read_to_string(&mut stdout);
                }
                return status.success().then_some(stdout);
            }
            Ok(None) if start.elapsed() >= Duration::from_secs(14) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(_) => return None,
        }
    }
}

// ── Broadcast relay ───────────────────────────────────────────────────────────────────────────

/// A number the public REST shape sends either bare or as a decimal string.
#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(untagged)]
enum NumOrStr {
    Num(u64),
    Str(String),
}

fn u64_of(v: &NumOrStr, what: &str) -> Result<u64, String> {
    match v {
        NumOrStr::Num(n) => Ok(*n),
        NumOrStr::Str(s) => s
            .trim()
            .parse::<u64>()
            .map_err(|_| format!("{what} is not a non-negative integer: {s:?}")),
    }
}

/// The public REST indexer's transaction shape, which is exactly what the wallet core and the
/// recover page build from a signed transaction. Field names are the public shape's, verbatim,
/// so a body that works against the indexer works here unchanged.
#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RestTransaction {
    #[serde(default)]
    version: Option<NumOrStr>,
    inputs: Vec<RestInput>,
    outputs: Vec<RestOutput>,
    #[serde(default)]
    lock_time: Option<NumOrStr>,
    #[serde(default)]
    subnetwork_id: Option<String>,
    #[serde(default)]
    payload: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    gas: Option<NumOrStr>,
}

#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
struct RestInput {
    previous_outpoint: RestOutpoint,
    signature_script: String,
    #[serde(default)]
    sequence: Option<NumOrStr>,
    #[serde(default)]
    sig_op_count: Option<NumOrStr>,
    #[serde(default)]
    compute_budget: Option<NumOrStr>,
}

#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
struct RestOutpoint {
    transaction_id: String,
    index: NumOrStr,
}

#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
struct RestOutput {
    amount: NumOrStr,
    script_public_key: RestScriptPublicKey,
    /// Present when the output carries a covenant binding. A bound output is
    /// submitted through the Kaspa 2.1 helper.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    covenant: Option<RestCovenant>,
}

#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
struct RestCovenant {
    #[serde(default)]
    authorizing_input: Option<u16>,
    #[serde(default)]
    covenant_id: Option<String>,
}

#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
struct RestScriptPublicKey {
    #[serde(default)]
    version: Option<NumOrStr>,
    script_public_key: String,
}

fn hex_bytes(s: &str, what: &str) -> Result<Vec<u8>, String> {
    hex::decode(s.trim()).map_err(|e| format!("{what} is not hex: {e}"))
}

/// Convert the public REST shape into the node's RpcTransaction. Every field is mapped, none
/// is invented, and anything this converter does not recognise is refused by name: this is a
/// money path and a guessed field would be signed-over bytes the node then rejects, or worse,
/// accepts.
pub(crate) fn rpc_transaction_from_rest(t: &RestTransaction) -> Result<RpcTransaction, String> {
    if t.inputs.is_empty() {
        return Err("transaction has no inputs".to_string());
    }
    if t.outputs.is_empty() {
        return Err("transaction has no outputs".to_string());
    }
    let version = match &t.version {
        Some(v) => u16::try_from(u64_of(v, "version")?)
            .map_err(|_| "version does not fit in u16".to_string())?,
        None => 0,
    };
    let mut inputs = Vec::with_capacity(t.inputs.len());
    for (i, inp) in t.inputs.iter().enumerate() {
        let transaction_id =
            TransactionId::from_str(inp.previous_outpoint.transaction_id.trim())
                .map_err(|e| format!("input {i} previousOutpoint.transactionId is invalid: {e}"))?;
        let index = u32::try_from(u64_of(&inp.previous_outpoint.index, "input index")?)
            .map_err(|_| format!("input {i} previousOutpoint.index does not fit in u32"))?;
        let sequence = match &inp.sequence {
            Some(s) => u64_of(s, "sequence")?,
            None => 0,
        };
        let sig_op_count = match &inp.sig_op_count {
            Some(s) => u8::try_from(u64_of(s, "sigOpCount")?)
                .map_err(|_| format!("input {i} sigOpCount does not fit in u8"))?,
            None if version == 1 => 0,
            None => 1,
        };
        inputs.push(RpcTransactionInput {
            previous_outpoint: RpcTransactionOutpoint {
                transaction_id,
                index,
            },
            signature_script: hex_bytes(&inp.signature_script, "signatureScript")?,
            sequence,
            sig_op_count,
            verbose_data: None,
        });
    }
    let mut outputs = Vec::with_capacity(t.outputs.len());
    for (i, out) in t.outputs.iter().enumerate() {
        let value = u64_of(&out.amount, "output amount").map_err(|e| format!("output {i}: {e}"))?;
        let spk_version = match &out.script_public_key.version {
            Some(v) => u16::try_from(u64_of(v, "scriptPublicKey.version")?)
                .map_err(|_| format!("output {i} scriptPublicKey.version does not fit in u16"))?,
            None => 0,
        };
        let script = hex_bytes(
            &out.script_public_key.script_public_key,
            "scriptPublicKey.scriptPublicKey",
        )
        .map_err(|e| format!("output {i}: {e}"))?;
        outputs.push(RpcTransactionOutput {
            value,
            script_public_key: ScriptPublicKey::from_vec(spk_version, script),
            verbose_data: None,
        });
    }
    let lock_time = match &t.lock_time {
        Some(l) => u64_of(l, "lockTime")?,
        None => 0,
    };
    let subnetwork_id = match t.subnetwork_id.as_deref().map(str::trim) {
        Some(s) if !s.is_empty() => {
            SubnetworkId::from_str(s).map_err(|e| format!("subnetworkId is invalid: {e}"))?
        }
        _ => kaspa_consensus_core::subnets::SUBNETWORK_ID_NATIVE,
    };
    let payload = match t.payload.as_deref().map(str::trim) {
        Some(p) if !p.is_empty() => hex_bytes(p, "payload")?,
        _ => Vec::new(),
    };
    Ok(RpcTransaction {
        version,
        inputs,
        outputs,
        lock_time,
        subnetwork_id,
        gas: 0,
        payload,
        mass: 0,
        verbose_data: None,
    })
}

/// The request body. Either the public REST shape (`transaction`) or the legacy borsh hex
/// (`tx_hex`); a body carrying both is refused rather than guessed at. The legacy wire fields
/// below are accepted and ignored (no deny_unknown_fields anywhere; covenants are discovered
/// natively on the DAG, so nothing here indexes).
#[derive(Deserialize, Debug)]
pub struct BroadcastRequest {
    // Older integration examples put a preflight flag on this submission-only
    // route. Never ignore an explicit request to withhold a broadcast.
    #[serde(default, alias = "checkOnly")]
    pub check_only: bool,
    #[serde(default)]
    pub tx_hex: Option<String>,
    #[serde(default)]
    pub transaction: Option<RestTransaction>,
    #[serde(default, rename = "allowOrphan")]
    #[allow(dead_code)]
    pub allow_orphan: Option<bool>,
    #[serde(default)]
    #[allow(dead_code)]
    pub deployer_addr: Option<String>,
    #[serde(default)]
    #[allow(dead_code)]
    pub script_hex: Option<String>,
    #[serde(default)]
    #[allow(dead_code)]
    pub script_name: Option<String>,
    #[serde(default)]
    #[allow(dead_code)]
    pub tier: Option<String>,
    /// Network for this broadcast. Mainnet is the only value the service will route.
    #[serde(default = "default_network")]
    pub network: String,
    /// One wallet signature per input. The tail already on that input stays
    /// after the signature push. This process does not sign.
    #[serde(default)]
    pub signatures: Option<Vec<InputSignature>>,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InputSignature {
    index: usize,
    signature_hex: String,
    /// Checked together with `sighash_hex`. Absent means the node checks the script.
    #[serde(default)]
    pubkey_hex: Option<String>,
    #[serde(default)]
    sighash_hex: Option<String>,
}

const SIGNATURE_SCRIPT_LIMIT: usize = 250_000;

fn hex_exact(raw: &str, len: usize, what: &str) -> Result<Vec<u8>, String> {
    let text = raw.trim().trim_start_matches("0x");
    let bytes = hex::decode(text).map_err(|_| what.to_string())?;
    if bytes.len() != len {
        return Err(what.to_string());
    }
    Ok(bytes)
}

fn verify_bip340(pubkey_hex: &str, sighash_hex: &str, signature: &[u8]) -> Result<(), String> {
    let pub_raw = hex_exact(pubkey_hex, 32, "The public key is 32 bytes.")?;
    let hash_raw = hex_exact(sighash_hex, 32, "The sighash is 32 bytes.")?;
    let xonly = XOnlyPublicKey::from_slice(&pub_raw)
        .map_err(|_| "The public key is 32 bytes.".to_string())?;
    let sig = Signature::from_slice(signature)
        .map_err(|_| "each signature must be a 64-byte BIP340 Schnorr signature".to_string())?;
    let msg = Message::from_digest_slice(&hash_raw)
        .map_err(|_| "The sighash is 32 bytes.".to_string())?;
    Secp256k1::verification_only()
        .verify_schnorr(&sig, &msg, &xonly)
        .map_err(|_| "The signature does not match this sighash.".to_string())
}

/// Prepend each wallet signature to that input's existing tail.
/// The tail is the entry arguments, the dispatch tag, and the redeem push.
/// This function does not sign and does not broadcast.
fn assemble_signature_scripts(
    inputs: &[RestInput],
    signatures: &[InputSignature],
) -> Result<Vec<Vec<u8>>, String> {
    if inputs.is_empty() {
        return Err("transaction has no inputs".to_string());
    }
    if signatures.len() != inputs.len() {
        return Err("each input needs one signature".to_string());
    }
    let mut seen = vec![false; inputs.len()];
    let mut scripts = Vec::with_capacity(inputs.len());
    for input in inputs {
        scripts.push(hex_bytes(&input.signature_script, "signatureScript")?);
    }
    for sig in signatures {
        if sig.index >= inputs.len() {
            return Err(format!("signature index {} is not an input", sig.index));
        }
        if seen[sig.index] {
            return Err(format!("signature index {} is repeated", sig.index));
        }
        seen[sig.index] = true;
        let raw = hex_exact(
            &sig.signature_hex,
            64,
            "each signature must be a 64-byte BIP340 Schnorr signature",
        )?;
        match (&sig.pubkey_hex, &sig.sighash_hex) {
            (Some(pubkey), Some(sighash)) => verify_bip340(pubkey, sighash, &raw)?,
            (None, None) => {}
            _ => {
                return Err("a public key and a sighash are checked together".to_string());
            }
        }
        let tail = &scripts[sig.index];
        if tail.len() >= 66 && tail[0] == 0x41 && tail[65] == 0x01 {
            return Err(format!("input {} already carries a signature", sig.index));
        }
        if tail.len() + 66 > SIGNATURE_SCRIPT_LIMIT {
            return Err("this unlock tail does not fit a signature script".to_string());
        }
        let mut script = Vec::with_capacity(66 + tail.len());
        script.push(0x41);
        script.extend_from_slice(&raw);
        script.push(0x01);
        script.extend_from_slice(tail);
        scripts[sig.index] = script;
    }
    Ok(scripts)
}

fn rest_u64(value: &Option<NumOrStr>, default: u64) -> u64 {
    value
        .as_ref()
        .and_then(|v| u64_of(v, "field").ok())
        .unwrap_or(default)
}

/// Version-1 transactions and any output binding must go through the Kaspa 2.1 helper.
pub(crate) fn rest_needs_v21(t: &RestTransaction) -> bool {
    rest_u64(&t.version, 0) >= 1
        || t.inputs
            .iter()
            .any(|input| rest_u64(&input.compute_budget, 0) > 0)
        || t.outputs.iter().any(|output| output.covenant.is_some())
}

pub(crate) fn rest_submit_body(t: &RestTransaction, allow_orphan: Option<bool>) -> Value {
    let mut body = json!({ "transaction": t });
    if let Some(flag) = allow_orphan {
        body["allowOrphan"] = json!(flag);
    }
    body
}

enum PreparedBroadcast {
    Forward(RpcTransaction),
    /// Assembled version-1 or bound transaction, submitted through the 2.1 helper.
    Bound(RestTransaction),
}

fn prepared_from_signatures(
    req: &BroadcastRequest,
    signatures: &[InputSignature],
) -> Result<PreparedBroadcast, String> {
    if req
        .tx_hex
        .as_deref()
        .map(str::trim)
        .is_some_and(|hex| !hex.is_empty())
    {
        return Err("send either transaction or tx_hex, not both".to_string());
    }
    let Some(rest) = req.transaction.as_ref() else {
        return Err("signatures are assembled onto the transaction".to_string());
    };
    let scripts = assemble_signature_scripts(&rest.inputs, signatures)?;
    let mut owned = rest.clone();
    for (input, script) in owned.inputs.iter_mut().zip(scripts) {
        input.signature_script = hex::encode(script);
    }
    if rest_needs_v21(&owned) {
        return Ok(PreparedBroadcast::Bound(owned));
    }
    Ok(PreparedBroadcast::Forward(rpc_transaction_from_rest(
        &owned,
    )?))
}

/// Turn the body into the node's transaction, refusing anything ambiguous.
pub(crate) fn transaction_from_request(req: &BroadcastRequest) -> Result<RpcTransaction, String> {
    match (&req.transaction, req.tx_hex.as_deref().map(str::trim)) {
        (Some(_), Some(h)) if !h.is_empty() => {
            Err("send either transaction or tx_hex, not both".to_string())
        }
        (Some(t), _) => rpc_transaction_from_rest(t),
        (None, Some(h)) if !h.is_empty() => {
            let bytes = hex::decode(h).map_err(|e| format!("tx_hex is not hex: {e}"))?;
            let tx = Transaction::try_from_slice(&bytes)
                .map_err(|e| format!("tx_hex did not parse as a transaction: {e}"))?;
            Ok(RpcTransaction::from(&tx))
        }
        _ => Err("nothing to broadcast: send the signed transaction (or tx_hex)".to_string()),
    }
}

/// `POST /broadcast`. Refuses the network and the body BEFORE the node is touched; a node
/// rejection is HTTP 400 carrying the node's own words (the caller's fee-adaptive retry parses
/// them), a node that is down is HTTP 503 (nothing was submitted, another path may be tried),
/// and a node that took the transaction but never answered is HTTP 504 (the outcome is unknown
/// and NOTHING may be resubmitted until an explorer has been consulted).
pub(crate) async fn relay_broadcast(
    node: &dyn ChainNode,
    req: &BroadcastRequest,
) -> (StatusCode, Value) {
    if req.check_only {
        return refuse("Check-only requests cannot use /broadcast. No transaction submitted. Use /covenant/broadcast for supported covenant checks.");
    }
    if let Err(e) = require_mainnet(&req.network) {
        return e;
    }
    if let Some(list) = req.signatures.as_deref() {
        match prepared_from_signatures(req, list) {
            Ok(PreparedBroadcast::Forward(tx)) => {
                return submit_on_legacy_client(node, tx).await;
            }
            Ok(PreparedBroadcast::Bound(rest)) => {
                if !node.submission_ready().await {
                    return (
                        StatusCode::BAD_REQUEST,
                        crate::node_status::freshness_refusal(),
                    );
                }
                return crate::bound_submit::submit_rest_transaction_async(rest_submit_body(
                    &rest,
                    req.allow_orphan,
                ))
                .await
                .status_and_broadcast_body();
            }
            Err(e) => return refuse(e),
        }
    }
    if let Some(rest) = req.transaction.as_ref() {
        if req
            .tx_hex
            .as_deref()
            .map(str::trim)
            .is_some_and(|hex| !hex.is_empty())
        {
            return refuse("send either transaction or tx_hex, not both");
        }
        if rest_needs_v21(rest) {
            if !node.submission_ready().await {
                return (
                    StatusCode::BAD_REQUEST,
                    crate::node_status::freshness_refusal(),
                );
            }
            return crate::bound_submit::submit_rest_transaction_async(rest_submit_body(
                rest,
                req.allow_orphan,
            ))
            .await
            .status_and_broadcast_body();
        }
    }
    let tx = match transaction_from_request(req) {
        Ok(t) => t,
        Err(e) => return refuse(e),
    };
    submit_on_legacy_client(node, tx).await
}

async fn submit_on_legacy_client(node: &dyn ChainNode, tx: RpcTransaction) -> (StatusCode, Value) {
    for output in &tx.outputs {
        if let Err(error) =
            crate::bound_submit::validate_new_output(output.script_public_key.script(), &tx.payload)
        {
            return refuse(error);
        }
    }
    if !node.submission_ready().await {
        return (
            StatusCode::BAD_REQUEST,
            crate::node_status::freshness_refusal(),
        );
    }
    if let Err(e) = require_connected(node) {
        return e;
    }
    match tokio::time::timeout(NODE_TIMEOUT, node.submit(tx)).await {
        Ok(Ok(tx_id)) => {
            let id = tx_id.to_string();
            info!("broadcast relayed: tx_id={id}");
            (
                StatusCode::OK,
                json!({ "transactionId": id, "tx_id": id, "success": true }),
            )
        }
        Ok(Err(e)) => {
            warn!("broadcast rejected by the node: {e}");
            (
                StatusCode::BAD_REQUEST,
                json!({ "error": format!("Rejected transaction: {e}"), "success": false, "tx_id": null }),
            )
        }
        Err(_) => {
            crate::relay_unknown();
            (
                StatusCode::GATEWAY_TIMEOUT,
                json!({
                    "error": format!(
                        "timed out after {}s waiting for the node; the outcome is unknown, check the address on an explorer before signing anything else",
                        NODE_TIMEOUT.as_secs()
                    ),
                    "success": false,
                    "tx_id": null
                }),
            )
        }
    }
}

// ── axum wiring ───────────────────────────────────────────────────────────────────────────────

fn network_of(params: &HashMap<String, String>) -> String {
    params
        .get("network")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(default_network)
}

pub async fn address_balance_handler(
    Path(addr): Path<String>,
    Query(params): Query<HashMap<String, String>>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
) -> axum::response::Response {
    let (status, body) = read_balance(client.as_ref(), &network_of(&params), &addr).await;
    (status, Json(body)).into_response()
}

pub async fn address_balances_handler(
    Query(params): Query<HashMap<String, String>>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
) -> axum::response::Response {
    let list = params.get("addresses").cloned().unwrap_or_default();
    let (status, body) = read_balances(client.as_ref(), &network_of(&params), &list).await;
    (status, Json(body)).into_response()
}

pub async fn address_utxos_handler(
    Path(addr): Path<String>,
    Query(params): Query<HashMap<String, String>>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
) -> axum::response::Response {
    let (status, mut body) = read_utxos(client.as_ref(), &network_of(&params), &addr).await;
    if status == StatusCode::OK {
        if let Some(lines) = covenant_id_lines(&addr).await {
            attach_covenant_ids(&mut body, &lines);
        }
    }
    (status, Json(body)).into_response()
}

pub async fn broadcast_handler(
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Json(payload): Json<BroadcastRequest>,
) -> axum::response::Response {
    let (status, body) = relay_broadcast(client.as_ref(), &payload).await;
    (status, Json(body)).into_response()
}

#[derive(Deserialize, Debug)]
pub struct CovenantBroadcastRequest {
    pub transaction: RestTransaction,
    #[serde(default = "default_network")]
    pub network: String,
    #[serde(default, alias = "checkOnly")]
    pub check_only: Option<bool>,
    /// Optional per-input source addresses. Used only as a lookup hint when
    /// a P2SH address cannot be derived from the signature script. The script,
    /// amount, and DAA of a coin still come from the node, never from the client.
    /// Client-supplied script_hex / redeem_hex / accepted_script_hex are ignored
    /// for acceptance; they are not an engine verdict.
    #[serde(default)]
    pub source_addresses: Option<Vec<String>>,
    #[serde(default, rename = "script_hex")]
    _script_hex: Option<String>,
    #[serde(default, rename = "redeem_hex")]
    _redeem_hex: Option<String>,
    #[serde(default, rename = "accepted_script_hex")]
    _accepted_script_hex: Option<String>,
}

fn p2sh_lookup_address(redeem: &[u8]) -> Result<Address, String> {
    crate::covenant_builder::p2sh_address(
        redeem,
        crate::covenant_builder::prefix_for_network("mainnet"),
    )
    .map_err(|e| e.to_string())
}

fn entry_from_node_utxo(row: &RpcUtxosByAddressesEntry) -> UtxoEntry {
    UtxoEntry {
        amount: row.utxo_entry.amount,
        script_public_key: row.utxo_entry.script_public_key.clone(),
        block_daa_score: row.utxo_entry.block_daa_score,
        is_coinbase: row.utxo_entry.is_coinbase,
    }
}

fn outpoint_matches(row: &RpcUtxosByAddressesEntry, tx_id: &TransactionId, index: u32) -> bool {
    &row.outpoint.transaction_id == tx_id && row.outpoint.index == index
}

/// Build the consensus transaction plus node-sourced UTXO entries so the
/// engine can replay the exact signed spend. This does not submit.
fn signable_from_rest(
    t: &RestTransaction,
    entries: Vec<UtxoEntry>,
) -> Result<SignableTransaction, String> {
    if entries.len() != t.inputs.len() {
        return Err("The node did not return an entry for every input.".to_string());
    }
    let rpc = rpc_transaction_from_rest(t)?;
    let mut inputs = Vec::with_capacity(rpc.inputs.len());
    for inp in rpc.inputs {
        inputs.push(TransactionInput {
            previous_outpoint: TransactionOutpoint {
                transaction_id: inp.previous_outpoint.transaction_id,
                index: inp.previous_outpoint.index,
            },
            signature_script: inp.signature_script,
            sequence: inp.sequence,
            sig_op_count: inp.sig_op_count,
        });
    }
    let mut outputs = Vec::with_capacity(rpc.outputs.len());
    for out in rpc.outputs {
        outputs.push(TransactionOutput {
            value: out.value,
            script_public_key: out.script_public_key,
        });
    }
    let tx = Transaction::new(
        rpc.version,
        inputs,
        outputs,
        rpc.lock_time,
        rpc.subnetwork_id,
        rpc.gas,
        rpc.payload,
    );
    Ok(SignableTransaction::with_entries(tx, entries))
}

async fn read_address_utxos(
    node: &dyn ChainNode,
    address: Address,
) -> Result<Vec<RpcUtxosByAddressesEntry>, crate::covenant_node_submit::EngineAcceptance> {
    use crate::covenant_node_submit::EngineAcceptance;
    if !node.connected() {
        return Err(EngineAcceptance::Unavailable(
            "The Kaspa node is not connected.".to_string(),
        ));
    }
    tokio::time::timeout(NODE_TIMEOUT, node.utxos(address))
        .await
        .map_err(|_| EngineAcceptance::Unavailable("The Kaspa node timed out.".to_string()))?
        .map_err(EngineAcceptance::Unavailable)
}

/// Resolve each input's UTXO from the node. A P2SH address is derived from the
/// last data push of the signature script when present. An optional source
/// address is only a lookup hint; the entry itself is the node's.
async fn node_entries_for_covenant_tx(
    node: &dyn ChainNode,
    t: &RestTransaction,
    source_addresses: Option<&[String]>,
) -> Result<Vec<(UtxoEntry, Address)>, crate::covenant_node_submit::EngineAcceptance> {
    use crate::covenant_node_submit::{redeem_from_signature_script, EngineAcceptance};
    let mut entries = Vec::with_capacity(t.inputs.len());
    for (i, inp) in t.inputs.iter().enumerate() {
        let tx_id =
            TransactionId::from_str(inp.previous_outpoint.transaction_id.trim()).map_err(|e| {
                EngineAcceptance::Rejected(format!(
                    "input {i} previousOutpoint.transactionId is invalid: {e}"
                ))
            })?;
        let index = u32::try_from(
            u64_of(&inp.previous_outpoint.index, "input index")
                .map_err(|e| EngineAcceptance::Rejected(format!("input {i}: {e}")))?,
        )
        .map_err(|_| EngineAcceptance::Rejected(format!("input {i} index does not fit in u32")))?;
        let script = hex_bytes(&inp.signature_script, "signatureScript")
            .map_err(EngineAcceptance::Rejected)?;
        let mut tried: Vec<Address> = Vec::new();
        if let Ok(redeem) = redeem_from_signature_script(&script) {
            if let Ok(addr) = p2sh_lookup_address(&redeem) {
                tried.push(addr);
            }
        }
        if let Some(raw) = source_addresses
            .and_then(|rows| rows.get(i))
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
        {
            match Address::try_from(raw) {
                Ok(addr) if matches!(addr.prefix, Prefix::Mainnet) => {
                    if !tried.iter().any(|a| a == &addr) {
                        tried.push(addr);
                    }
                }
                _ => {
                    return Err(EngineAcceptance::Rejected(format!(
                        "input {i} source address is not a mainnet address."
                    )));
                }
            }
        }
        if tried.is_empty() {
            return Err(EngineAcceptance::Rejected(format!(
                "input {i} has no node lookup address. The transaction was not sent."
            )));
        }
        let mut found = None;
        for addr in tried {
            let rows = read_address_utxos(node, addr.clone()).await?;
            if let Some(row) = rows.iter().find(|r| outpoint_matches(r, &tx_id, index)) {
                found = Some((entry_from_node_utxo(row), addr.clone()));
                break;
            }
        }
        let Some(entry) = found else {
            return Err(EngineAcceptance::Rejected(
                "A spent coin was not unspent at a node-sourced address for this transaction. The transaction was not sent."
                    .to_string(),
            ));
        };
        entries.push(entry);
    }
    Ok(entries)
}

pub(crate) type RestV1Fields = (Vec<Option<u16>>, Vec<Option<(u16, [u8; 32])>>);

/// Version 1 side data from the client body: the compute budget of every
/// input and the covenant binding of every output. Strict: on a version 1
/// transaction every input needs a budget and a zero sigOpCount, and a binding
/// needs both its authorizing input and a 32-byte covenant id.
pub(crate) fn v1_fields_from_rest(t: &RestTransaction) -> Result<RestV1Fields, String> {
    let version = match &t.version {
        Some(v) => u64_of(v, "version")?,
        None => 0,
    };
    if version != 1 || !(1..=16).contains(&t.inputs.len()) || !(1..=16).contains(&t.outputs.len()) {
        return Err(
            "Covenant replay requires version 1 and one to sixteen inputs and outputs.".into(),
        );
    }
    let mut budgets = Vec::with_capacity(t.inputs.len());
    for (i, inp) in t.inputs.iter().enumerate() {
        let raw = inp.compute_budget.as_ref().ok_or_else(|| {
            format!(
                "input {i} has no computeBudget. A version 1 input must commit its compute budget."
            )
        })?;
        let b = u16::try_from(u64_of(raw, "computeBudget")?)
            .map_err(|_| format!("input {i} computeBudget does not fit in u16"))?;
        let sigops = inp
            .sig_op_count
            .as_ref()
            .map(|v| u64_of(v, "sigOpCount"))
            .transpose()?
            .unwrap_or(0);
        if sigops != 0 {
            return Err(format!(
                "input {i} has sigOpCount {sigops}. A version 1 input must use 0."
            ));
        }
        budgets.push(Some(b));
    }
    let mut bindings = Vec::with_capacity(t.outputs.len());
    for (o, out) in t.outputs.iter().enumerate() {
        match &out.covenant {
            None => bindings.push(None),
            Some(cov) => {
                let auth = cov
                    .authorizing_input
                    .ok_or_else(|| format!("output {o} covenant has no authorizingInput"))?;
                if auth as usize >= t.inputs.len() {
                    return Err(format!(
                        "output {o} covenant authorizingInput {auth} is outside the inputs"
                    ));
                }
                let id_hex = cov
                    .covenant_id
                    .as_deref()
                    .map(str::trim)
                    .ok_or_else(|| format!("output {o} covenant has no covenantId"))?;
                let raw =
                    hex::decode(id_hex).map_err(|_| format!("output {o} covenantId is not hex"))?;
                let id: [u8; 32] = raw
                    .try_into()
                    .map_err(|_| format!("output {o} covenantId is not 32 bytes"))?;
                bindings.push(Some((auth, id)));
            }
        }
    }
    Ok((budgets, bindings))
}

/// Covenant id of one coin from utxo-record lines. `Err` when the coin is not
/// listed; `Ok(None)` when it is listed without an id.
pub(crate) fn coin_covenant_id_from_lines(
    lines: &str,
    tx_id: &str,
    index: u32,
) -> Result<Option<[u8; 32]>, ()> {
    let want = tx_id.trim().to_ascii_lowercase();
    for line in lines.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 2
            || parts[0].to_ascii_lowercase() != want
            || parts[1].parse::<u32>().ok() != Some(index)
        {
            continue;
        }
        let Some(id) = parts.get(2) else {
            return Ok(None);
        };
        let raw = hex::decode(id).map_err(|_| ())?;
        return raw.try_into().map(Some).map_err(|_| ());
    }
    Err(())
}

/// Read the covenant id of every spent coin from the node (toccata-exec
/// utxo-record). Any failure is Unavailable, never a guess.
async fn coin_covenant_ids_from_node(
    t: &RestTransaction,
    addresses: &[Address],
) -> Result<Vec<Option<[u8; 32]>>, crate::covenant_node_submit::EngineAcceptance> {
    use crate::covenant_node_submit::EngineAcceptance;
    let mut by_address: std::collections::HashMap<String, String> =
        std::collections::HashMap::new();
    let mut ids = Vec::with_capacity(t.inputs.len());
    for (i, (inp, addr)) in t.inputs.iter().zip(addresses).enumerate() {
        let key = addr.to_string();
        if !by_address.contains_key(&key) {
            let Some(lines) = covenant_id_lines(&key).await else {
                return Err(EngineAcceptance::Unavailable(
                    "The covenant ids of the spent coins could not be read from the node."
                        .to_string(),
                ));
            };
            by_address.insert(key.clone(), lines);
        }
        let index =
            u32::try_from(u64_of(&inp.previous_outpoint.index, "input index").unwrap_or(u64::MAX))
                .unwrap_or(u32::MAX);
        match coin_covenant_id_from_lines(
            &by_address[&key],
            &inp.previous_outpoint.transaction_id,
            index,
        ) {
            Ok(id) => ids.push(id),
            Err(()) => {
                return Err(EngineAcceptance::Unavailable(format!(
                    "input {i}: the node did not list the covenant id of this coin."
                )))
            }
        }
    }
    Ok(ids)
}

/// Engine replay of every input of a version 1 spend through toccata-exec
/// replay2, with compute budgets, coin covenant ids and output bindings.
pub(crate) async fn engine_verdict_for_v1(
    signable: &SignableTransaction,
    extras: &crate::toccata_oracle::V1ReplayExtras,
) -> crate::covenant_node_submit::EngineAcceptance {
    use crate::covenant_node_submit::EngineAcceptance;
    let n = signable.tx.inputs.len();
    if signable.tx.version != 1
        || !(1..=16).contains(&n)
        || !(1..=16).contains(&signable.tx.outputs.len())
    {
        return EngineAcceptance::Rejected(
            "Unsupported version or input and output counts.".into(),
        );
    }
    for i in 0..n {
        let verdict =
            crate::toccata_oracle::engine_replay_v1_spend_async(signable, extras, i).await;
        let accepted = EngineAcceptance::from_preflight(&verdict);
        if !matches!(accepted, EngineAcceptance::Accepted) {
            return match accepted {
                EngineAcceptance::Rejected(r) => {
                    EngineAcceptance::Rejected(format!("input {i}: {r}"))
                }
                EngineAcceptance::Unavailable(r) => {
                    EngineAcceptance::Unavailable(format!("input {i}: {r}"))
                }
                other => other,
            };
        }
    }
    EngineAcceptance::Accepted
}

/// the node refuses a transaction whose storage mass (KIP-9) is over 500000 or whose fee
/// is under 100 sompi per gram of compute mass. The script replay does not look at either, so check only
/// used to say yes and the real send then failed with raw RPC text. This is a lower bound on the node rule
/// (the covenant compute budget adds more mass), so it never refuses what the node would accept.
#[cfg(test)]
pub(crate) fn node_standardness_refusal(signable: &SignableTransaction) -> Option<String> {
    node_standardness_refusal_cov(signable, &[], &[])
}

/// (chess wallet run 02, node said 595981 where the old check said about 148000): the node
/// counts every UTXO in storage units, plurality = ceil((63 + script length + 32 if the coin carries a
/// covenant id) / 100) (rusty-kaspa consensus/core/src/mass/mod.rs utxo_plurality), so a covenant P2SH
/// coin is two units and weighs C x 4 / value. The vendored consensus core predates plurality.
pub(crate) fn utxo_plurality(script_len: usize, covenant: bool) -> u64 {
    ((63 + script_len + if covenant { 32 } else { 0 }) as u64).div_ceil(100)
}

/// KIP-9 storage mass with UTXO plurality, as the node computes it. Cells are (plurality, amount).
/// None when an amount is 0 or there is no input (the node cannot compute it either).
pub(crate) fn kip9_plurality_storage_mass(
    ins: &[(u64, u64)],
    outs: &[(u64, u64)],
    c: u64,
) -> Option<u64> {
    if ins.is_empty() || ins.iter().any(|&(_, a)| a == 0) || outs.iter().any(|&(_, a)| a == 0) {
        return None;
    }
    let c = c as u128;
    let outs_p: u128 = outs.iter().map(|&(p, _)| p as u128).sum();
    let harm_outs: u128 = outs
        .iter()
        .map(|&(p, a)| c * (p as u128) * (p as u128) / a as u128)
        .sum();
    let ins_p: u128 = ins.iter().map(|&(p, _)| p as u128).sum();
    // relaxed formula: |O| = 1, or |I| = 1, or |O| = |I| = 2 (in storage units)
    let relaxed = outs_p == 1 || (ins.len() <= 2 && (ins_p == 1 || (outs_p == 2 && ins_p == 2)));
    let relief: u128 = if relaxed {
        ins.iter()
            .map(|&(p, a)| c * (p as u128) * (p as u128) / a as u128)
            .sum()
    } else {
        let sum: u128 = ins.iter().map(|&(_, a)| a as u128).sum();
        let mean = (sum / ins_p).max(1);
        ins_p * (c / mean)
    };
    Some(harm_outs.saturating_sub(relief).min(u64::MAX as u128) as u64)
}

/// node_standardness_refusal with the covenant flags of each input (the spent coin carries a
/// covenant id) and each output (KIP-20 binding). Missing flags count as no covenant.
#[cfg(test)]
pub(crate) fn node_standardness_refusal_cov(
    signable: &SignableTransaction,
    in_cov: &[bool],
    out_cov: &[bool],
) -> Option<String> {
    node_standardness_refusal_v1(signable, in_cov, out_cov, &[])
}

/// Compute mass per version 1 compute budget unit (rusty-kaspa GRAMS_PER_COMPUTE_BUDGET_UNIT).
pub(crate) const GRAMS_PER_COMPUTE_BUDGET_UNIT: u64 = 100;
/// The relay rate: sompi the node wants per gram of compute mass.
pub(crate) const RELAY_SOMPI_PER_GRAM: u64 = 100;
/// Version 1 inputs weigh 2 more serialized bytes (compute budget) and a covenant bound output 34 more
/// (authorizing input and covenant id), as rusty-kaspa counts them.
const V1_INPUT_EXTRA_BYTES: u64 = 2;
const COVENANT_OUTPUT_EXTRA_BYTES: u64 = 34;

/// The compute mass the node charges. The vendored consensus core predates version 1, so its count
/// (size, locking script bytes, sigops) leaves out what a covenant spend pays most for: 100 grams
/// per committed compute budget unit, 2 bytes per version 1 input and 34 per covenant bound output.
/// Seen live: size 6096 + payload 110 +
/// locking scripts 730 + budget 7800.
pub(crate) fn node_compute_mass(
    tx: &Transaction,
    budgets: &[Option<u16>],
    out_cov: &[bool],
) -> u64 {
    use kaspa_consensus_core::mass::MassCalculator;
    let base = MassCalculator::new(
        1,
        10,
        1_000,
        kaspa_consensus_core::constants::STORAGE_MASS_PARAMETER,
    )
    .calc_tx_compute_mass(tx);
    if tx.version < 1 {
        return base;
    }
    let budget_mass: u64 =
        budgets.iter().map(|b| b.unwrap_or(0) as u64).sum::<u64>() * GRAMS_PER_COMPUTE_BUDGET_UNIT;
    let covenant_outs = out_cov.iter().filter(|c| **c).count() as u64;
    base + budget_mass
        + tx.inputs.len() as u64 * V1_INPUT_EXTRA_BYTES
        + covenant_outs * COVENANT_OUTPUT_EXTRA_BYTES
}

/// Transient mass per serialized byte (rusty-kaspa TRANSIENT_BYTE_TO_MASS_FACTOR).
pub(crate) const TRANSIENT_BYTE_TO_MASS_FACTOR: u64 = 4;

/// The estimated serialized size the node uses, including the version 1 additions (2 bytes per input
/// for the compute budget, 34 per covenant bound output). The vendored consensus core predates them.
pub(crate) fn node_estimated_serialized_size(tx: &Transaction, out_cov: &[bool]) -> u64 {
    let base = kaspa_consensus_core::mass::transaction_estimated_serialized_size(tx);
    if tx.version < 1 {
        return base;
    }
    let covenant_outs = out_cov.iter().filter(|c| **c).count() as u64;
    base + tx.inputs.len() as u64 * V1_INPUT_EXTRA_BYTES
        + covenant_outs * COVENANT_OUTPUT_EXTRA_BYTES
}

/// Normalized transient mass: size x 4 grams per byte, scaled by the block limit cofactor
/// (compute limit 500000 / transient limit 1000000 = 1/2), so size x 2. The node said
/// "normalized transient mass 12412" for the v5 price owner claim, whose size is 6206 bytes.
pub(crate) fn node_normalized_transient_mass(tx: &Transaction, out_cov: &[bool]) -> u64 {
    node_estimated_serialized_size(tx, out_cov) * TRANSIENT_BYTE_TO_MASS_FACTOR / 2
}

/// The mass the relay fee is priced on: the largest of the node's mass kinds (compute, normalized
/// transient; storage mass sets no relay fee floor, rusty-kaspa mining/mempool check_transaction_standard).
pub(crate) fn node_relay_fee_mass(
    tx: &Transaction,
    budgets: &[Option<u16>],
    out_cov: &[bool],
) -> (u64, &'static str) {
    let compute = node_compute_mass(tx, budgets, out_cov);
    let transient = node_normalized_transient_mass(tx, out_cov);
    if transient > compute {
        (transient, "normalized transient mass")
    } else {
        (compute, "compute mass")
    }
}

/// The smallest relay fee the node accepts for this compute mass.
pub(crate) fn relay_fee_for_mass(mass: u64) -> u64 {
    mass.saturating_mul(RELAY_SOMPI_PER_GRAM)
}

/// A fee that clears `relay_fee_for_mass` with a small margin (3 percent, rounded up to 0.00001 KAS).
pub(crate) fn relay_fee_with_margin(mass: u64) -> u64 {
    let need = relay_fee_for_mass(mass);
    (need + need * 3 / 100).div_ceil(1_000) * 1_000
}

/// `node_standardness_refusal_cov` that also counts the compute budget of each version 1 input
/// (`budgets` has one entry per input, empty for a version 0 transaction).
pub(crate) fn node_standardness_refusal_v1(
    signable: &SignableTransaction,
    in_cov: &[bool],
    out_cov: &[bool],
    budgets: &[Option<u16>],
) -> Option<String> {
    use kaspa_consensus_core::constants::STORAGE_MASS_PARAMETER;
    const MAX_STORAGE_MASS: u64 = 500_000;
    let tx = &signable.tx;
    if tx.inputs.is_empty() || tx.outputs.is_empty() {
        return Some("A transaction requires inputs and outputs. Nothing was sent.".into());
    }
    if signable.entries.len() != tx.inputs.len() {
        return Some("Every input amount must come from its own UTXO. Nothing was sent.".into());
    }
    let mut inputs = 0u64;
    let mut ins = Vec::with_capacity(tx.inputs.len());
    for (i, entry) in signable.entries.iter().enumerate() {
        let Some(entry) = entry.as_ref().filter(|e| e.amount > 0) else {
            return Some(format!(
                "Missing or invalid input amount at index {i}. Nothing was sent."
            ));
        };
        let Some(total) = inputs.checked_add(entry.amount) else {
            return Some(
                "The input total exceeds the supported sompi range. Nothing was sent.".into(),
            );
        };
        inputs = total;
        let plurality = utxo_plurality(
            entry.script_public_key.script().len(),
            in_cov.get(i).copied().unwrap_or(false),
        );
        ins.push((plurality, entry.amount));
    }
    if tx.outputs.iter().any(|o| o.value == 0) {
        return Some("An output carries 0 KAS. Nothing was sent.".to_string());
    }
    let Some(outputs) = tx
        .outputs
        .iter()
        .try_fold(0u64, |acc, o| acc.checked_add(o.value))
    else {
        return Some(
            "The output total exceeds the supported sompi range. Nothing was sent.".into(),
        );
    };
    let Some(fee) = inputs.checked_sub(outputs) else {
        return Some("The output total exceeds the input total. Nothing was sent.".into());
    };
    let outs: Vec<(u64, u64)> = tx
        .outputs
        .iter()
        .enumerate()
        .map(|(o, out)| {
            (
                utxo_plurality(
                    out.script_public_key.script().len(),
                    out_cov.get(o).copied().unwrap_or(false),
                ),
                out.value,
            )
        })
        .collect();
    let storage = if tx.is_coinbase() {
        Some(0)
    } else {
        kip9_plurality_storage_mass(&ins, &outs, STORAGE_MASS_PARAMETER)
    };
    match storage {
        None => return Some("The network would refuse this transaction (its storage mass cannot be computed). Nothing was sent.".to_string()),
        Some(m) if m > MAX_STORAGE_MASS => {
            return Some(format!(
                "The network refuses outputs this small: storage mass {m} is over the limit of {MAX_STORAGE_MASS}. Nothing was sent. Leave at least about 0.03 KAS in every output, or combine coins first."
            ));
        }
        _ => {}
    }
    if tx.version >= 1 && (budgets.len() != tx.inputs.len() || budgets.iter().any(Option::is_none))
    {
        return Some(
            "Every version 1 input must commit a compute budget. Nothing was sent.".into(),
        );
    }
    let (mass, kind) = node_relay_fee_mass(tx, budgets, out_cov);
    let need = relay_fee_for_mass(mass);
    if fee < need {
        return Some(format!("The network fee is too low: {fee} sompi, the network needs at least {need} ({kind} {mass}). Nothing was sent."));
    }
    None
}

async fn engine_verdict_for_rest(
    node: &dyn ChainNode,
    t: &RestTransaction,
    source_addresses: Option<&[String]>,
) -> crate::covenant_node_submit::EngineAcceptance {
    use crate::covenant_node_submit::EngineAcceptance;
    let (budgets, bindings) = match v1_fields_from_rest(t) {
        Ok(v) => v,
        Err(reason) => return EngineAcceptance::Rejected(reason),
    };
    let rows = match node_entries_for_covenant_tx(node, t, source_addresses).await {
        Ok(rows) => rows,
        Err(engine) => return engine,
    };
    let (entries, addresses): (Vec<UtxoEntry>, Vec<Address>) = rows.into_iter().unzip();
    let coin_covenant_ids = match coin_covenant_ids_from_node(t, &addresses).await {
        Ok(ids) => ids,
        Err(engine) => return engine,
    };
    let signable = match signable_from_rest(t, entries) {
        Ok(s) => s,
        Err(reason) => return EngineAcceptance::Rejected(reason),
    };
    let in_cov: Vec<bool> = coin_covenant_ids.iter().map(|c| c.is_some()).collect();
    let out_cov: Vec<bool> = bindings.iter().map(|b| b.is_some()).collect();
    if let Some(reason) = node_standardness_refusal_v1(&signable, &in_cov, &out_cov, &budgets) {
        return EngineAcceptance::Rejected(reason);
    }
    let extras = crate::toccata_oracle::V1ReplayExtras {
        budgets,
        coin_covenant_ids,
        bindings,
    };
    engine_verdict_for_v1(&signable, &extras).await
}

pub async fn covenant_broadcast_handler(
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Json(payload): Json<CovenantBroadcastRequest>,
) -> axum::response::Response {
    if let Err(e) = require_mainnet(&payload.network) {
        let (status, body) = e;
        return (status, Json(body)).into_response();
    }
    if payload.transaction.inputs.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"submitted": false, "accepted": false, "error": "transaction has no inputs"})),
        )
            .into_response();
    }
    if payload.transaction.outputs.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"submitted": false, "accepted": false, "error": "transaction has no outputs"})),
        )
            .into_response();
    }
    let transaction = match serde_json::to_value(&payload.transaction) {
        Ok(value) => value,
        Err(_) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "submitted": false,
                    "accepted": false,
                    "error": "The transaction could not be encoded. The transaction was not sent."
                })),
            )
                .into_response();
        }
    };
    if let Err(error) = crate::bound_submit::validate_rest_outputs(&transaction) {
        let (status, body) =
            crate::bound_submit::BoundSubmitOutcome::Invalid { error }.status_and_covenant_body();
        return (status, Json(body)).into_response();
    }
    let enabled = crate::covenant_node_submit::covenant_node_submit_enabled();
    // Structure only. A Missing engine verdict never allows submit, even if
    // the client also sent script_hex or accepted_script_hex.
    let structural = crate::covenant_node_submit::decide_covenant_node_submit(
        &transaction,
        &crate::covenant_node_submit::EngineAcceptance::Missing,
        enabled,
    );
    if !structural.checked && !structural.reason.starts_with("The engine did not check") {
        let (status, body) = structural.status_body();
        return (status, Json(body)).into_response();
    }
    let node: &dyn ChainNode = client.as_ref();
    let engine = engine_verdict_for_rest(
        node,
        &payload.transaction,
        payload.source_addresses.as_deref(),
    )
    .await;
    let decision =
        crate::covenant_node_submit::decide_covenant_node_submit(&transaction, &engine, enabled);
    // Engine refusal, an off flag, or check_only: never hand the body to the node.
    if !decision.may_submit || payload.check_only.unwrap_or(false) {
        let (status, body) = decision.status_body();
        return (status, Json(body)).into_response();
    }
    if !node.submission_ready().await {
        return (
            StatusCode::BAD_REQUEST,
            Json(crate::node_status::freshness_refusal()),
        )
            .into_response();
    }
    // Flag is on and the server engine accepted this exact transaction in the
    // node-sourced UTXO context. The helper body is rest_submit_body, which
    // keeps CovenantBinding and computeBudget.
    let (status, body) = crate::bound_submit::submit_rest_transaction_async(rest_submit_body(
        &payload.transaction,
        None,
    ))
    .await
    .status_and_covenant_body();
    (status, Json(body)).into_response()
}

pub fn broadcast_routes() -> Router {
    Router::new()
        .route("/broadcast", post(broadcast_handler))
        .route("/covenant/broadcast", post(covenant_broadcast_handler))
        // The batch read is registered BEFORE the parameterised sibling so "balances" is never
        // read as an address.
        .route("/address/balances", get(address_balances_handler))
        // The parameter is named `:addr` on purpose: main.rs already registers
        // `/address/:addr` (the address summary), and the router refuses two different
        // parameter names at the same position. router_smoke below proves the merge builds.
        .route("/address/:addr/balance", get(address_balance_handler))
        .route("/address/:addr/utxos", get(address_utxos_handler))
        // Compatibility alias: the wallet button, the deploy page and the treasury page read
        // `{ balance }` from here. Same handler, same shape, same refusals.
        .route("/balance/:address", get(address_balance_handler))
}

#[cfg(test)]
mod tests {
    use super::*;
    use kaspa_rpc_core::RpcUtxoEntry;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// A real mainnet address (the recover page's own test vector).
    const MAINNET_ADDR: &str =
        "kaspa:qr0lr4ml9fn3chekrqmjdkergxl93l4wrk3dankcgvjq776s9wn9jkdskewva";
    const TXID: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    fn mainnet() -> Address {
        Address::try_from(MAINNET_ADDR).unwrap()
    }

    /// A fake node that records how often it was asked. `hang` makes every call pend forever
    /// so the timeout can be proven under a paused clock.
    struct FakeNode {
        fresh: bool,
        connected: bool,
        hang: bool,
        balance: Option<u64>,
        utxos: Vec<RpcUtxosByAddressesEntry>,
        submit: Result<RpcTransactionId, String>,
        calls: AtomicUsize,
    }

    impl FakeNode {
        fn healthy() -> Self {
            FakeNode {
                fresh: true,
                connected: true,
                hang: false,
                balance: Some(123_456_789),
                utxos: vec![],
                submit: Ok(TransactionId::from_str(TXID).unwrap()),
                calls: AtomicUsize::new(0),
            }
        }
        fn calls(&self) -> usize {
            self.calls.load(Ordering::SeqCst)
        }
    }

    impl ChainNode for FakeNode {
        fn submission_ready(&self) -> BoxFut<'_, bool> {
            Box::pin(async move { self.fresh })
        }
        fn connected(&self) -> bool {
            self.connected
        }
        fn balances(
            &self,
            addresses: Vec<Address>,
        ) -> BoxFut<'_, Result<Vec<RpcBalancesByAddressesEntry>, String>> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            if self.hang {
                return Box::pin(std::future::pending());
            }
            let balance = self.balance;
            Box::pin(async move {
                Ok(addresses
                    .into_iter()
                    .map(|address| RpcBalancesByAddressesEntry { address, balance })
                    .collect())
            })
        }
        fn utxos(
            &self,
            _address: Address,
        ) -> BoxFut<'_, Result<Vec<RpcUtxosByAddressesEntry>, String>> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            if self.hang {
                return Box::pin(std::future::pending());
            }
            let v = self.utxos.clone();
            Box::pin(async move { Ok(v) })
        }
        fn submit(&self, _tx: RpcTransaction) -> BoxFut<'_, Result<RpcTransactionId, String>> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            if self.hang {
                return Box::pin(std::future::pending());
            }
            let r = self.submit.clone();
            Box::pin(async move { r })
        }
    }

    // A wallet-core shaped body: what restTransactionFromSigned / signSendTransaction produce.
    fn rest_body() -> Value {
        json!({
            "transaction": {
                "version": 0,
                "inputs": [{
                    "previousOutpoint": { "transactionId": TXID, "index": 0 },
                    "signatureScript": "4101",
                    "sequence": 0,
                    "sigOpCount": 1
                }],
                "outputs": [{
                    "amount": "4824500",
                    "scriptPublicKey": { "version": 0, "scriptPublicKey": "20cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdac" }
                }],
                "lockTime": 0,
                "subnetworkId": "0000000000000000000000000000000000000000",
                "payload": ""
            },
            "allowOrphan": false
        })
    }

    fn request(v: Value) -> BroadcastRequest {
        serde_json::from_value(v).expect("body parses")
    }

    // ── the mainnet-only refusals happen BEFORE the node is asked (boot-refusal style) ──

    #[tokio::test]
    async fn preflight_requests_cannot_reach_the_submission_relay() {
        for key in ["check_only", "checkOnly"] {
            let node = FakeNode::healthy();
            let mut body = rest_body();
            body[key] = json!(true);
            let (s, b) = relay_broadcast(&node, &request(body.clone())).await;
            assert_eq!(s, StatusCode::BAD_REQUEST);
            assert!(b["error"]
                .as_str()
                .unwrap()
                .contains("No transaction submitted"));
            assert_eq!(node.calls(), 0);
            let dry: CovenantBroadcastRequest = serde_json::from_value(body.clone()).unwrap();
            assert_eq!(dry.check_only, Some(true));
            body[key] = json!("true");
            assert!(serde_json::from_value::<BroadcastRequest>(body.clone()).is_err());
            body[key] = json!(null);
            assert!(serde_json::from_value::<BroadcastRequest>(body).is_err());
        }
        let mut conflict = rest_body();
        conflict["check_only"] = json!(true);
        conflict["checkOnly"] = json!(false);
        assert!(serde_json::from_value::<BroadcastRequest>(conflict.clone()).is_err());
        assert!(serde_json::from_value::<CovenantBroadcastRequest>(conflict).is_err());
    }

    #[tokio::test]
    async fn non_mainnet_network_is_refused_before_the_node_is_touched() {
        for net in [
            "testnet-10",
            "testnet-12",
            "simnet",
            "devnet",
            "miannet",
            "",
        ] {
            let node = FakeNode::healthy();
            let (s, b) = read_balance(&node, net, MAINNET_ADDR).await;
            assert_eq!(s, StatusCode::BAD_REQUEST, "{net:?} must refuse");
            assert!(b["error"].as_str().unwrap().contains("mainnet-only"));
            let (s, _) = read_utxos(&node, net, MAINNET_ADDR).await;
            assert_eq!(s, StatusCode::BAD_REQUEST);
            let (s, _) = read_balances(&node, net, MAINNET_ADDR).await;
            assert_eq!(s, StatusCode::BAD_REQUEST);
            let mut body = rest_body();
            body["network"] = json!(net);
            let (s, _) = relay_broadcast(&node, &request(body)).await;
            assert_eq!(s, StatusCode::BAD_REQUEST, "{net:?} broadcast must refuse");
            assert_eq!(node.calls(), 0, "{net:?}: the node must never be asked");
        }
    }

    #[tokio::test]
    async fn mainnet_labels_are_served() {
        for net in ["mainnet", "mainnet-1", "  mainnet  "] {
            let node = FakeNode::healthy();
            let (s, b) = read_balance(&node, net, MAINNET_ADDR).await;
            assert_eq!(s, StatusCode::OK, "{net:?} must be served");
            assert_eq!(b["balance"], json!(123_456_789u64));
            assert_eq!(b["address"], json!(MAINNET_ADDR));
            assert_eq!(b["network"], json!("mainnet"));
        }
    }

    #[tokio::test]
    async fn a_testnet_address_is_refused_not_read_as_empty() {
        let node = FakeNode::healthy();
        let tn = crate::dev_wallets::DEV_WALLET_2_ADDRESS_TN12;
        let (s, b) = read_balance(&node, "mainnet", tn).await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
        assert!(b["error"]
            .as_str()
            .unwrap()
            .contains("not a mainnet address"));
        assert!(
            b.get("balance").is_none(),
            "a refusal must carry no balance at all"
        );
        let (s, _) = read_utxos(&node, "mainnet", tn).await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
        let (s, _) = read_balances(&node, "mainnet", &format!("{MAINNET_ADDR},{tn}")).await;
        assert_eq!(
            s,
            StatusCode::BAD_REQUEST,
            "one bad address refuses the whole batch"
        );
        assert_eq!(node.calls(), 0);
    }

    #[tokio::test]
    async fn garbage_address_is_refused_with_no_balance_field() {
        let node = FakeNode::healthy();
        let (s, b) = read_balance(&node, "mainnet", "not-an-address").await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
        assert!(b["error"].as_str().unwrap().contains("invalid address"));
        assert!(b.get("balance").is_none());
        assert_eq!(node.calls(), 0);
    }

    // ── node trouble is 503, never a 0 ──

    #[tokio::test]
    async fn a_disconnected_node_is_503_and_never_asked() {
        let mut node = FakeNode::healthy();
        node.connected = false;
        let (s, b) = read_balance(&node, "mainnet", MAINNET_ADDR).await;
        assert_eq!(s, StatusCode::SERVICE_UNAVAILABLE);
        assert!(b.get("balance").is_none());
        let (s, _) = read_utxos(&node, "mainnet", MAINNET_ADDR).await;
        assert_eq!(s, StatusCode::SERVICE_UNAVAILABLE);
        let (s, _) = relay_broadcast(&node, &request(rest_body())).await;
        assert_eq!(s, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(node.calls(), 0);
    }

    #[tokio::test]
    async fn o3_frozen_node_keeps_reads_available_and_does_not_dispatch() {
        let mut node = FakeNode::healthy();
        node.fresh = false;
        let (s, _) = read_balance(&node, "mainnet", MAINNET_ADDR).await;
        assert_eq!(s, StatusCode::OK);
        let (s, b) = relay_broadcast(&node, &request(rest_body())).await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
        assert_eq!(node.calls(), 1);
        assert_eq!(
            b,
            json!({
                "error":"Chain freshness could not be verified. No transaction submitted. Refresh chain status before another attempt.",
                "submitted":false,"accepted":false,"success":false,
            })
        );
        node.fresh = true;
        let (s, _) = relay_broadcast(&node, &request(rest_body())).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(node.calls(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn a_silent_node_answers_503_after_the_bound_not_never() {
        let mut node = FakeNode::healthy();
        node.hang = true;
        let (s, b) = read_balance(&node, "mainnet", MAINNET_ADDR).await;
        assert_eq!(s, StatusCode::SERVICE_UNAVAILABLE);
        assert!(b["error"].as_str().unwrap().contains("timed out"));
        assert!(b.get("balance").is_none());
        let (s, _) = read_utxos(&node, "mainnet", MAINNET_ADDR).await;
        assert_eq!(s, StatusCode::SERVICE_UNAVAILABLE);
        // A silent SUBMIT is not 503: the transaction may already be in the mempool, so the
        // code says "outcome unknown" (504) and the caller must not resubmit elsewhere.
        let (s, b) = relay_broadcast(&node, &request(rest_body())).await;
        assert_eq!(s, StatusCode::GATEWAY_TIMEOUT);
        assert!(b["error"].as_str().unwrap().contains("outcome is unknown"));
        assert_eq!(
            node.calls(),
            3,
            "each call reached the node and was cut off"
        );
    }

    /// A node that is DOWN before the submit is 503 (nothing was sent; another path may be
    /// tried), distinct from the 504 above. The frontend's fallback ordering keys on this.
    #[tokio::test]
    async fn a_down_node_before_the_submit_is_503_not_504() {
        let mut node = FakeNode::healthy();
        node.connected = false;
        let (s, _) = relay_broadcast(&node, &request(rest_body())).await;
        assert_eq!(s, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(node.calls(), 0);
    }

    // -- the axum wiring builds beside the routes main.rs already carries --

    mod router_smoke {
        use super::*;
        use axum::body::Body;
        use axum::http::Request;
        use tower::ServiceExt;

        async fn summary_stub(Path(addr): Path<String>) -> Json<Value> {
            Json(json!({ "summary_for": addr }))
        }

        /// The real merge shape from main.rs: `/address/:addr` (the summary) beside this
        /// module's `/address/balances`, `/address/:addr/balance` and `/address/:addr/utxos`.
        /// The client is built exactly as the integration harness builds it: constructed, never
        /// connected, no network I/O.
        fn app() -> Router {
            let client = crate::wrpc::direct_client("ws://127.0.0.1:17217").expect("client");
            Router::new()
                .route("/address/:addr", get(summary_stub))
                .merge(broadcast_routes().layer(Extension(client)))
        }

        async fn call(req: Request<Body>) -> (StatusCode, Value) {
            let res = app().oneshot(req).await.expect("router answers");
            let status = res.status();
            let bytes = axum::body::to_bytes(res.into_body(), 1 << 20)
                .await
                .expect("body");
            let v = if bytes.is_empty() {
                Value::Null
            } else {
                serde_json::from_slice(&bytes).unwrap_or(Value::Null)
            };
            (status, v)
        }

        #[tokio::test]
        async fn every_route_resolves_and_the_summary_route_survives_the_merge() {
            // Building the router is itself the first assertion: a parameter-name conflict
            // panics inside Router::route/merge.
            let (s, b) = call(
                Request::get(format!("/address/{MAINNET_ADDR}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await;
            assert_eq!(s, StatusCode::OK);
            assert_eq!(b["summary_for"], MAINNET_ADDR);

            // The batch route is a static segment and wins over the parameter.
            let (s, b) = call(
                Request::get("/address/balances?addresses=")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await;
            assert_eq!(s, StatusCode::BAD_REQUEST);
            assert!(b["error"].as_str().unwrap().contains("addresses is empty"));

            // The per-address reads: the mainnet-only refusal fires before the node is asked,
            // so no live node is needed to prove the wiring.
            for tail in ["balance", "utxos"] {
                let (s, b) = call(
                    Request::get(format!("/address/kaspatest:qq/{tail}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await;
                assert_eq!(s, StatusCode::BAD_REQUEST, "{tail}");
                assert!(
                    b["error"].as_str().unwrap().contains("invalid address"),
                    "{tail}"
                );
            }
            // A valid mainnet address reaches the connection check and is told the node is
            // not connected (this client was never connected): 503, no balance field.
            let (s, b) = call(
                Request::get(format!("/address/{MAINNET_ADDR}/balance"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await;
            assert_eq!(s, StatusCode::SERVICE_UNAVAILABLE);
            assert!(b.get("balance").is_none());

            // The compatibility alias answers through the same handler.
            let (s, _) = call(
                Request::get("/balance/kaspatest:qq")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await;
            assert_eq!(s, StatusCode::BAD_REQUEST);

            // The relay refuses an empty body before touching the node.
            let (s, b) = call(
                Request::post("/broadcast")
                    .header("content-type", "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await;
            assert_eq!(s, StatusCode::BAD_REQUEST);
            assert!(b["error"]
                .as_str()
                .unwrap()
                .contains("nothing to broadcast"));
        }
    }

    #[tokio::test]
    async fn a_node_answer_without_a_balance_is_not_zero() {
        let mut node = FakeNode::healthy();
        node.balance = None;
        let (s, b) = read_balance(&node, "mainnet", MAINNET_ADDR).await;
        assert_eq!(s, StatusCode::SERVICE_UNAVAILABLE);
        assert!(b.get("balance").is_none());
        // In a batch the address is simply absent, so the reader treats it as unknown.
        let (s, b) = read_balances(&node, "mainnet", MAINNET_ADDR).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b["balances"].as_array().unwrap().len(), 0);
    }

    #[tokio::test]
    async fn a_definite_zero_from_the_node_is_served_as_zero() {
        let mut node = FakeNode::healthy();
        node.balance = Some(0);
        let (s, b) = read_balance(&node, "mainnet", MAINNET_ADDR).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b["balance"], json!(0));
    }

    // ── the batch read ──

    #[tokio::test]
    async fn batch_reads_answer_every_address_in_one_node_call() {
        let node = FakeNode::healthy();
        let list = format!("{MAINNET_ADDR}, {MAINNET_ADDR} ,,");
        let (s, b) = read_balances(&node, "mainnet", &list).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b["network"], json!("mainnet"));
        let rows = b["balances"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["address"], json!(MAINNET_ADDR));
        assert_eq!(rows[0]["balance"], json!(123_456_789u64));
        assert_eq!(node.calls(), 1, "one request, one node call");
    }

    #[tokio::test]
    async fn batch_reads_refuse_an_empty_or_oversized_list() {
        let node = FakeNode::healthy();
        let (s, _) = read_balances(&node, "mainnet", " , ,").await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
        let big = vec![MAINNET_ADDR; MAX_BATCH_ADDRESSES + 1].join(",");
        let (s, b) = read_balances(&node, "mainnet", &big).await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
        assert!(b["error"].as_str().unwrap().contains("too many"));
        assert_eq!(node.calls(), 0);
    }

    // ── UTXOs mirror the public shape, amounts as strings ──

    #[tokio::test]
    async fn utxos_mirror_the_public_shape_with_string_amounts() {
        let mut node = FakeNode::healthy();
        node.utxos = vec![RpcUtxosByAddressesEntry {
            address: Some(mainnet()),
            outpoint: RpcTransactionOutpoint {
                transaction_id: TransactionId::from_str(TXID).unwrap(),
                index: 3,
            },
            utxo_entry: RpcUtxoEntry::new(
                18_446_744_073_709_551_615, // u64::MAX: must survive as a string
                ScriptPublicKey::from_vec(0, vec![0xaa, 0x20, 0x87]),
                777,
                false,
            ),
        }];
        let (s, b) = read_utxos(&node, "mainnet", MAINNET_ADDR).await;
        assert_eq!(s, StatusCode::OK);
        let arr = b.as_array().expect("a bare array, like the public indexer");
        assert_eq!(arr.len(), 1);
        let u = &arr[0];
        assert_eq!(u["address"], json!(MAINNET_ADDR));
        assert_eq!(u["outpoint"]["transactionId"], json!(TXID));
        assert_eq!(u["outpoint"]["index"], json!(3));
        assert_eq!(u["utxoEntry"]["amount"], json!("18446744073709551615"));
        assert_eq!(u["utxoEntry"]["blockDaaScore"], json!("777"));
        assert_eq!(
            u["utxoEntry"]["scriptPublicKey"]["scriptPublicKey"],
            json!("aa2087")
        );
        assert_eq!(u["utxoEntry"]["isCoinbase"], json!(false));
        assert!(u["utxoEntry"].get("covenantId").is_none());
    }

    #[test]
    fn a_covenant_id_is_copied_only_when_the_line_has_one() {
        let txid = "ab".repeat(32);
        let other = "cd".repeat(32);
        let mut body = json!([
            {
                "address": MAINNET_ADDR,
                "outpoint": { "transactionId": txid, "index": 0 },
                "utxoEntry": { "amount": "1", "isCoinbase": false }
            },
            {
                "address": MAINNET_ADDR,
                "outpoint": { "transactionId": other, "index": 1 },
                "utxoEntry": { "amount": "2", "isCoinbase": false }
            }
        ]);
        let id = "EF".repeat(32);
        let lines = format!("{txid} 0 {id}\n{other} 1\n{txid} 9 zz\nnot-a-txid 0 {id}\n");
        attach_covenant_ids(&mut body, &lines);
        assert_eq!(
            body[0]["utxoEntry"]["covenantId"],
            json!(id.to_ascii_lowercase())
        );
        assert!(body[0]["utxoEntry"].get("authorizingInput").is_none());
        assert!(body[1]["utxoEntry"].get("covenantId").is_none());
        let with_input = format!("{txid} 0 {id} 0\n");
        attach_covenant_ids(&mut body, &with_input);
        assert_eq!(body[0]["utxoEntry"]["authorizingInput"], json!(0));
        let junk = format!("{txid} 0 {id} 0 extra\n");
        let mut plain = body.clone();
        plain[0]["utxoEntry"]
            .as_object_mut()
            .unwrap()
            .remove("authorizingInput");
        plain[0]["utxoEntry"]
            .as_object_mut()
            .unwrap()
            .remove("covenantId");
        attach_covenant_ids(&mut plain, &junk);
        assert!(plain[0]["utxoEntry"].get("covenantId").is_none());
        assert!(plain[0]["utxoEntry"].get("authorizingInput").is_none());
    }

    #[tokio::test]
    async fn an_empty_address_is_an_empty_array_not_an_error() {
        let node = FakeNode::healthy();
        let (s, b) = read_utxos(&node, "mainnet", MAINNET_ADDR).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b, json!([]));
    }

    // ── the broadcast relay ──

    fn example_v1() -> Value {
        let mut tx = rest_body()["transaction"].take();
        tx["version"] = json!(1);
        tx["inputs"][0]["computeBudget"] = json!(1);
        tx["inputs"][0]["sigOpCount"] = json!(0);
        tx["inputs"][0]["signatureScript"] = json!("");
        tx
    }

    #[test]
    fn rest_shape_v1_preserves_absent_or_zero_sigops_and_rejects_nonzero() {
        let mut raw = example_v1();
        let parse = |v: &Value| serde_json::from_value::<RestTransaction>(v.clone()).unwrap();
        let explicit = rpc_transaction_from_rest(&parse(&raw)).unwrap();
        assert_eq!(explicit.inputs[0].sig_op_count, 0);
        raw["inputs"][0]
            .as_object_mut()
            .unwrap()
            .remove("sigOpCount");
        let omitted = parse(&raw);
        assert!(v1_fields_from_rest(&omitted).is_ok());
        assert_eq!(
            rpc_transaction_from_rest(&omitted).unwrap().inputs[0].sig_op_count,
            0
        );
        for invalid in [json!(1), json!("255"), json!(256)] {
            raw["inputs"][0]["sigOpCount"] = invalid;
            assert!(v1_fields_from_rest(&parse(&raw)).is_err());
        }
    }

    #[test]
    fn replay_boundary_requires_the_exact_version_and_complete_vectors() {
        let mut tx = example_v1();
        let valid = |raw: Value| v1_fields_from_rest(&serde_json::from_value(raw).unwrap()).is_ok();
        assert!(valid(tx.clone()));
        for version in [json!(2), json!(0), Value::Null] {
            tx["version"] = version;
            assert!(!valid(tx.clone()));
        }
        let mut tx = example_v1();
        tx["inputs"][0]
            .as_object_mut()
            .unwrap()
            .remove("computeBudget");
        assert!(!valid(tx.clone()));
        tx.as_object_mut().unwrap().remove("version");
        assert!(!valid(tx));
        for key in ["inputs", "outputs"] {
            let mut tx = example_v1();
            tx[key] = json!([]);
            assert!(!valid(tx));
        }
    }

    #[tokio::test]
    async fn replay_boundary_empty_inputs_cannot_produce_a_verdict() {
        let mut tx = example_v1();
        tx["inputs"] = json!([]);
        // The REST parser already rejects this. Exercise the lower-level
        // engine decision directly for callers that supply a constructed tx.
        assert!(signable_from_rest(&serde_json::from_value(tx).unwrap(), vec![]).is_err());
        let entry = UtxoEntry::new(
            4_828_500,
            ScriptPublicKey::from_vec(0, vec![0x51]),
            474_165_565,
            false,
        );
        let mut signable =
            signable_from_rest(&serde_json::from_value(example_v1()).unwrap(), vec![entry])
                .unwrap();
        signable.tx.inputs.clear();
        signable.entries.clear();
        let verdict = engine_verdict_for_v1(&signable, &Default::default()).await;
        assert!(matches!(
            verdict,
            crate::covenant_node_submit::EngineAcceptance::Rejected(_)
        ));
    }

    #[test]
    fn replay_boundary_rejects_missing_budgets_and_unsupported_tags_before_starting_a_process() {
        use crate::toccata_oracle::{replay_blob_v2, V1ReplayExtras};
        let entry = UtxoEntry::new(
            4_828_500,
            ScriptPublicKey::from_vec(0, vec![0x51]),
            474_165_565,
            false,
        );
        let mut tx =
            signable_from_rest(&serde_json::from_value(example_v1()).unwrap(), vec![entry])
                .unwrap();
        let mut extra = V1ReplayExtras {
            budgets: vec![Some(1)],
            coin_covenant_ids: vec![None],
            bindings: vec![None],
        };
        assert!(replay_blob_v2(&tx, &extra, 0).is_ok());
        extra.budgets[0] = None;
        assert!(replay_blob_v2(&tx, &extra, 0).is_err());
        extra.budgets[0] = Some(1);
        extra.bindings[0] = Some((1, [1; 32]));
        assert!(replay_blob_v2(&tx, &extra, 0).is_err());
        extra.bindings[0] = None;
        tx.tx.inputs[0].sig_op_count = 1;
        assert!(replay_blob_v2(&tx, &extra, 0).is_err());
        tx.tx.inputs[0].sig_op_count = 0;
        tx.tx.version = 2;
        assert!(replay_blob_v2(&tx, &extra, 0).is_err());
    }

    #[test]
    fn rest_shape_converts_field_for_field() {
        let req = request(rest_body());
        let tx = transaction_from_request(&req).expect("converts");
        assert_eq!(tx.version, 0);
        assert_eq!(tx.inputs.len(), 1);
        assert_eq!(
            tx.inputs[0].previous_outpoint.transaction_id.to_string(),
            TXID
        );
        assert_eq!(tx.inputs[0].previous_outpoint.index, 0);
        assert_eq!(tx.inputs[0].signature_script, vec![0x41, 0x01]);
        assert_eq!(tx.inputs[0].sequence, 0);
        assert_eq!(tx.inputs[0].sig_op_count, 1);
        assert_eq!(tx.outputs.len(), 1);
        assert_eq!(tx.outputs[0].value, 4_824_500);
        assert_eq!(tx.outputs[0].script_public_key.version(), 0);
        assert_eq!(tx.outputs[0].script_public_key.script().len(), 34);
        assert_eq!(tx.lock_time, 0);
        assert_eq!(
            tx.subnetwork_id,
            kaspa_consensus_core::subnets::SUBNETWORK_ID_NATIVE
        );
        assert!(tx.payload.is_empty());
        assert_eq!(tx.gas, 0);
        assert_eq!(tx.mass, 0);
    }

    #[test]
    fn rest_shape_accepts_numbers_where_the_indexer_accepts_them_and_defaults_the_rest() {
        let mut body = rest_body();
        body["transaction"]["outputs"][0]["amount"] = json!(4_824_500u64);
        body["transaction"]["inputs"][0]["sequence"] = json!("7");
        body["transaction"]["inputs"][0]
            .as_object_mut()
            .unwrap()
            .remove("sigOpCount");
        body["transaction"]
            .as_object_mut()
            .unwrap()
            .remove("subnetworkId");
        body["transaction"]
            .as_object_mut()
            .unwrap()
            .remove("lockTime");
        let tx = transaction_from_request(&request(body)).expect("converts");
        assert_eq!(tx.outputs[0].value, 4_824_500);
        assert_eq!(tx.inputs[0].sequence, 7);
        assert_eq!(tx.inputs[0].sig_op_count, 1);
        assert_eq!(
            tx.subnetwork_id,
            kaspa_consensus_core::subnets::SUBNETWORK_ID_NATIVE
        );
    }

    #[test]
    fn rest_shape_refuses_by_name_instead_of_guessing() {
        let mut short_txid = rest_body();
        short_txid["transaction"]["inputs"][0]["previousOutpoint"]["transactionId"] = json!("abcd");
        let mut bad_sig = rest_body();
        bad_sig["transaction"]["inputs"][0]["signatureScript"] = json!("zz");
        let mut neg_amount = rest_body();
        neg_amount["transaction"]["outputs"][0]["amount"] = json!("-5");
        let mut no_inputs = rest_body();
        no_inputs["transaction"]["inputs"] = json!([]);
        let mut no_outputs = rest_body();
        no_outputs["transaction"]["outputs"] = json!([]);
        let mut bad_subnet = rest_body();
        bad_subnet["transaction"]["subnetworkId"] = json!("00");
        let cases: Vec<(&str, Value, &str)> = vec![
            ("short txid", short_txid, "transactionId"),
            ("non-hex signature", bad_sig, "signatureScript"),
            ("negative-looking amount", neg_amount, "amount"),
            ("no inputs", no_inputs, "no inputs"),
            ("no outputs", no_outputs, "no outputs"),
            ("bad subnetwork", bad_subnet, "subnetworkId"),
        ];
        for (name, body, needle) in cases {
            let err = transaction_from_request(&request(body)).expect_err(name);
            assert!(err.contains(needle), "{name}: {err:?} must name {needle:?}");
        }
    }

    #[test]
    fn a_body_with_both_shapes_or_neither_is_refused() {
        let mut both = rest_body();
        both["tx_hex"] = json!("00");
        assert!(transaction_from_request(&request(both))
            .unwrap_err()
            .contains("not both"));
        let neither = json!({ "network": "mainnet" });
        assert!(transaction_from_request(&request(neither))
            .unwrap_err()
            .contains("nothing to broadcast"));
        let empty_hex = json!({ "tx_hex": "   " });
        assert!(transaction_from_request(&request(empty_hex))
            .unwrap_err()
            .contains("nothing to broadcast"));
    }

    #[test]
    fn legacy_tx_hex_is_still_read_and_omitted_network_is_the_product_default() {
        let parsed =
            request(json!({"tx_hex":"zz","deployer_addr":"kaspatest:qabc","unknown_extra":123}));
        assert_eq!(parsed.network, crate::DEFAULT_KASPA_NETWORK);
        assert_eq!(parsed.network, "mainnet");
        assert!(crate::covenant_builder::is_mainnet(&parsed.network));
        assert!(transaction_from_request(&parsed)
            .unwrap_err()
            .contains("not hex"));
    }

    #[tokio::test]
    async fn op2_legacy_relay_checks_committed_genesis_before_contacting_a_node() {
        let node = FakeNode::healthy();
        let mut body = rest_body();
        let lock = crate::covenant_builder::p2sh_script_pubkey(&[0xa6]);
        body["transaction"]["outputs"][0]["scriptPublicKey"]["scriptPublicKey"] =
            json!(hex::encode(lock.script()));
        body["transaction"]["payload"] = json!(format!("{}a6", hex::encode(&lock.script()[..34])));
        let (status, response) = relay_broadcast(&node, &request(body.clone())).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert!(response["error"].as_str().unwrap().contains("0xa6"));
        assert_eq!(node.calls(), 0);

        // A distinct exit with the same byte only in a push or input must still work.
        body["transaction"]["outputs"][0]["scriptPublicKey"]["scriptPublicKey"] = json!("01a67551");
        body["transaction"]["inputs"][0]["signatureScript"] = json!("01a6");
        let (status, _) = relay_broadcast(&node, &request(body)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(node.calls(), 1);
    }

    #[tokio::test]
    async fn a_relayed_transaction_answers_the_node_txid_in_the_public_shape() {
        let node = FakeNode::healthy();
        let (s, b) = relay_broadcast(&node, &request(rest_body())).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b["transactionId"], json!(TXID));
        assert_eq!(b["tx_id"], json!(TXID));
        assert_eq!(b["success"], json!(true));
        assert_eq!(node.calls(), 1);
    }

    #[tokio::test]
    async fn a_node_rejection_is_400_carrying_the_node_words() {
        let mut node = FakeNode::healthy();
        node.submit = Err(
            "transaction has 2000 fees which is under the required amount of 175500 for compute mass 1755"
                .to_string(),
        );
        let (s, b) = relay_broadcast(&node, &request(rest_body())).await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
        assert!(b["error"]
            .as_str()
            .unwrap()
            .contains("required amount of 175500"));
        assert_eq!(b["success"], json!(false));
        assert!(b["transactionId"].is_null());
    }

    #[tokio::test]
    async fn a_malformed_body_never_reaches_the_node() {
        let node = FakeNode::healthy();
        let mut body = rest_body();
        body["transaction"]["inputs"][0]["signatureScript"] = json!("zz");
        let (s, b) = relay_broadcast(&node, &request(body)).await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
        assert!(b["error"].as_str().unwrap().contains("signatureScript"));
        assert_eq!(node.calls(), 0);
    }

    fn wallet_signature() -> (String, String, String) {
        use secp256k1::{Keypair, SecretKey};
        let secp = Secp256k1::new();
        let secret = SecretKey::from_slice(&[3u8; 32]).expect("test key");
        let pair = Keypair::from_secret_key(&secp, &secret);
        let sighash = [7u8; 32];
        let message = Message::from_digest_slice(&sighash).expect("digest");
        let signature = pair.sign_schnorr(message);
        let (public, _parity) = pair.x_only_public_key();
        (
            hex::encode(signature.as_ref()),
            hex::encode(public.serialize()),
            hex::encode(sighash),
        )
    }

    #[cfg(covex_private_sources)]
    #[test]
    fn a_signature_is_prepended_to_the_unlock_tail() {
        let (signature, pubkey, sighash) = wallet_signature();
        let inputs = vec![
            RestInput {
                previous_outpoint: RestOutpoint {
                    transaction_id: TXID.to_string(),
                    index: NumOrStr::Num(0),
                },
                signature_script: String::new(),
                sequence: None,
                sig_op_count: Some(NumOrStr::Num(0)),
                compute_budget: None,
            },
            RestInput {
                previous_outpoint: RestOutpoint {
                    transaction_id: TXID.to_string(),
                    index: NumOrStr::Num(1),
                },
                signature_script: "51".to_string(),
                sequence: None,
                sig_op_count: Some(NumOrStr::Num(0)),
                compute_budget: None,
            },
        ];
        let signatures = vec![
            InputSignature {
                index: 1,
                signature_hex: signature.clone(),
                pubkey_hex: Some(pubkey.clone()),
                sighash_hex: Some(sighash.clone()),
            },
            InputSignature {
                index: 0,
                signature_hex: signature.clone(),
                pubkey_hex: None,
                sighash_hex: None,
            },
        ];
        let scripts = assemble_signature_scripts(&inputs, &signatures).expect("assembled");
        assert_eq!(scripts[0].len(), 66);
        assert_eq!(scripts[0][0], 0x41);
        assert_eq!(scripts[0][65], 0x01);
        assert_eq!(&scripts[1][66..], &[0x51]);
        let mut wrong = signatures;
        let other = {
            use secp256k1::{Keypair, SecretKey};
            let secp = Secp256k1::new();
            let secret = SecretKey::from_slice(&[4u8; 32]).expect("other key");
            let pair = Keypair::from_secret_key(&secp, &secret);
            hex::encode(pair.x_only_public_key().0.serialize())
        };
        wrong[0].pubkey_hex = Some(other);
        let refused = assemble_signature_scripts(&inputs, &wrong).expect_err("mismatch");
        assert!(refused.contains("does not match this sighash"));
        wrong[0].pubkey_hex = Some(pubkey);
        wrong[0].index = 0;
        let repeated = assemble_signature_scripts(&inputs, &wrong).expect_err("repeat");
        assert!(repeated.contains("repeated"));
    }

    #[tokio::test]
    async fn a_bound_output_is_sent_through_the_v21_helper() {
        let (signature, pubkey, sighash) = wallet_signature();
        let mut body = rest_body();
        body["transaction"]["version"] = json!(1);
        body["transaction"]["inputs"][0]["signatureScript"] = json!("04aabbccdd0151");
        body["transaction"]["inputs"][0]["computeBudget"] = json!(14);
        body["transaction"]["outputs"][0]["covenant"] = json!({
            "authorizingInput": 0,
            "covenantId": "ab".repeat(32),
        });
        body["signatures"] = json!([{
            "index": 0,
            "signatureHex": signature,
            "pubkeyHex": pubkey,
            "sighashHex": sighash,
        }]);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let stub = std::env::temp_dir().join(format!("covex-broadcast-stub-{nanos}.sh"));
        std::fs::write(
            &stub,
            "#!/bin/sh\nTX=$(cat \"$2\")\necho \"$TX\" | grep -q authorizingInput || exit 1\necho '{\"ok\":true,\"kind\":\"accepted\",\"transaction_id\":\"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc\"}'\n",
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perm = std::fs::metadata(&stub).unwrap().permissions();
            perm.set_mode(0o700);
            std::fs::set_permissions(&stub, perm).unwrap();
        }
        crate::bound_submit::set_helper_override(Some(stub.clone()));
        let node = FakeNode::healthy();
        let (status, answer) = relay_broadcast(&node, &request(body)).await;
        crate::bound_submit::set_helper_override(None);
        let _ = std::fs::remove_file(&stub);
        assert_eq!(status, StatusCode::OK, "answer={answer}");
        assert_eq!(answer["success"], json!(true));
        assert_eq!(answer["submitted"], json!(true));
        assert_eq!(
            answer["transactionId"],
            json!("cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc")
        );
        assert_eq!(node.calls(), 0);
    }
}

// ── WV1 round trip 2: unsigned v1 plan (with compute_budget) -> Covex Wallet signPskt ->
// strict v1 fields check -> toccata-replay2 engine (budgets, coin covenant ids, bindings) ->
// decide_covenant_node_submit. Coins are synthetic node entries; nothing is sent to any node.
// Needs COVEX_WV1_SIGNER2, COVEX_WV1_HOOK and COVEX_TOCCATA_REPLAY2; skipped when absent.
#[cfg(test)]
mod wallet_v1_roundtrip2_tests {
    use super::*;
    use crate::chess_tables as ct;
    use crate::covenant_node_submit::EngineAcceptance;
    use crate::event_templates as et;
    use crate::toccata_oracle as to;

    const TEN_FEE: &str = "81a4f3ba982b8b0c95b8e320ae0be299dedf5e3948557ca3b0b566cb992ac7a1";
    const TEST_XONLY: &str = "dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659";
    const CID: &str = "4444444444444444444444444444444444444444444444444444444444444444";

    fn table() -> ct::Table {
        let raw: Value = serde_json::from_str(
            &std::fs::read_to_string(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/tests/fixtures/chess_table_registry_fee.json"
            ))
            .unwrap(),
        )
        .unwrap();
        ct::parse_registry(&raw)
            .unwrap()
            .table(TEN_FEE)
            .unwrap()
            .clone()
    }
    fn xonly(h: &str) -> [u8; 32] {
        hex::decode(h).unwrap().try_into().unwrap()
    }
    fn other_key() -> [u8; 32] {
        let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &[7u8; 32]).unwrap();
        kp.x_only_public_key().0.serialize()
    }
    fn p2sh_spk(redeem: &[u8]) -> Vec<u8> {
        let h = blake2b_simd::Params::new().hash_length(32).hash(redeem);
        let mut v = vec![0xaa, 0x20];
        v.extend_from_slice(h.as_bytes());
        v.push(0x87);
        v
    }
    fn p2pk_spk(x: &[u8; 32]) -> Vec<u8> {
        let mut v = vec![0x20];
        v.extend_from_slice(x);
        v.push(0xac);
        v
    }
    fn ready() -> bool {
        std::env::var("COVEX_WV1_SIGNER2").is_ok()
            && std::env::var("COVEX_WV1_HOOK").is_ok()
            && to::replay2_binary().is_some()
    }
    fn wallet_sign(plan: &Value, opts: &Value) -> Value {
        static SEQ: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = format!(
            "{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
        );
        let pp = std::env::temp_dir().join(format!("wv2-plan-{n}.json"));
        let op = std::env::temp_dir().join(format!("wv2-opts-{n}.json"));
        std::fs::write(&pp, serde_json::to_vec(plan).unwrap()).unwrap();
        std::fs::write(&op, serde_json::to_vec(opts).unwrap()).unwrap();
        let out = std::process::Command::new("node")
            .arg("--import")
            .arg(std::env::var("COVEX_WV1_HOOK").unwrap())
            .arg(std::env::var("COVEX_WV1_SIGNER2").unwrap())
            .arg(&pp)
            .arg(&op)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "wallet signer failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        serde_json::from_slice(&out.stdout).unwrap()
    }
    fn funding_input(value: u64, budget: u16) -> Value {
        json!({
            "transactionId": "31".repeat(32), "index": 1, "sequence": "0", "sigOpCount": 0,
            "computeBudget": budget, "signatureScript": "",
            "utxo": { "address": null, "amount": value.to_string(),
                "scriptPublicKey": format!("0000{}", hex::encode(p2pk_spk(&xonly(TEST_XONLY)))),
                "blockDaaScore": "0", "isCoinbase": false, "covenantId": null }
        })
    }

    /// Same path as covenant_broadcast_handler after the node lookups.
    async fn gate(
        body: &Value,
        coins: &[(u64, Vec<u8>, Option<[u8; 32]>)],
    ) -> (EngineAcceptance, Value, Vec<String>) {
        let req: CovenantBroadcastRequest = serde_json::from_value(body.clone()).unwrap();
        assert_eq!(req.check_only, Some(true));
        let tx = serde_json::to_value(&req.transaction).unwrap();
        let (budgets, bindings) = match v1_fields_from_rest(&req.transaction) {
            Ok(v) => v,
            Err(r) => return (EngineAcceptance::Rejected(r), tx, vec![]),
        };
        let entries: Vec<UtxoEntry> = coins
            .iter()
            .map(|(v, spk, _)| {
                UtxoEntry::new(*v, ScriptPublicKey::from_vec(0, spk.clone()), 1_000, false)
            })
            .collect();
        let signable = match signable_from_rest(&req.transaction, entries) {
            Ok(s) => s,
            Err(r) => return (EngineAcceptance::Rejected(r), tx, vec![]),
        };
        let extras = to::V1ReplayExtras {
            budgets,
            coin_covenant_ids: coins.iter().map(|c| c.2).collect(),
            bindings,
        };
        let mut units = Vec::new();
        for i in 0..signable.tx.inputs.len() {
            let blob = to::replay_blob_v2(&signable, &extras, i).unwrap();
            if let crate::toccata_oracle::ToccataExecOutcome::Finished(o) =
                to::run_replay2_exec(&blob, extras.budgets[i].unwrap()).await
            {
                units.push(format!(
                    "in{i} budget={:?} {}{}",
                    extras.budgets[i],
                    String::from_utf8_lossy(&o.stdout).trim(),
                    String::from_utf8_lossy(&o.stderr).trim()
                ));
            }
        }
        (engine_verdict_for_v1(&signable, &extras).await, tx, units)
    }

    fn report(label: &str, r: &(EngineAcceptance, Value, Vec<String>)) {
        let off = crate::covenant_node_submit::decide_covenant_node_submit(&r.1, &r.0, false);
        let on = crate::covenant_node_submit::decide_covenant_node_submit(&r.1, &r.0, true);
        println!(
            "WV2 {label}: engine={:?} flag_off.may_submit={} flag_on.may_submit={} units=[{}]",
            r.0,
            off.may_submit,
            on.may_submit,
            r.2.join("; ")
        );
    }
    fn accepted(e: &EngineAcceptance) -> bool {
        matches!(e, EngineAcceptance::Accepted)
    }
    fn flip_sig(body: &Value, i: usize) -> Value {
        let mut bad = body.clone();
        let s = bad["transaction"]["inputs"][i]["signatureScript"]
            .as_str()
            .unwrap()
            .to_string();
        let flipped = format!(
            "{}{}{}",
            &s[..10],
            if &s[10..12] == "00" { "01" } else { "00" },
            &s[12..]
        );
        bad["transaction"]["inputs"][i]["signatureScript"] = json!(flipped);
        bad
    }

    /// WV4: serve the event template and games prepare routes locally (test only) on $WV4_SERVE.
    #[tokio::test]
    async fn wv4_local_routes() {
        let Ok(addr) = std::env::var("WV4_SERVE") else {
            return;
        };
        let app = crate::event_templates::routes().merge(crate::covex_games::routes());
        let l = tokio::net::TcpListener::bind(addr.trim()).await.unwrap();
        axum::serve(l, app).await.unwrap();
    }

    fn replay_fixture(label: &str, second_script: &str, expect: &str) -> Value {
        let input = |index: u32| {
            json!({
                "previousOutpoint":{"transactionId":"31".repeat(32),"index":index},
                "signatureScript":"", "sequence":0,"computeBudget":1
            })
        };
        // Two invented coins. 3 KAS in, 2.999 KAS out and 100,000 sompi fee.
        json!({
            "label":label,"expect":expect,
            "body":{"checkOnly":true,"transaction":{
                "version":1,"inputs":[input(0),input(1)],
                "outputs":[{"amount":"299900000","scriptPublicKey":{"version":0,"scriptPublicKey":"51"}}]
            }},
            "coins":[{"value":100000000,"spk_hex":"51"},{"value":200000000,"spk_hex":second_script}]
        })
    }

    fn matches_replay_expectation(want: &str, verdict: &EngineAcceptance) -> bool {
        matches!(
            (want, verdict),
            ("accept", EngineAcceptance::Accepted)
                | ("refuse" | "reject", EngineAcceptance::Rejected(_))
        )
    }

    #[test]
    fn wv3_unavailable_or_missing_is_never_an_expected_denial() {
        for value in [
            EngineAcceptance::Missing,
            EngineAcceptance::Unavailable("unreadable".into()),
        ] {
            for want in ["accept", "refuse", "reject"] {
                assert!(!matches_replay_expectation(want, &value));
            }
        }
        let denied = EngineAcceptance::Rejected("input 1".into());
        assert!(!matches_replay_expectation("typo", &denied));
        assert!(!matches_replay_expectation("accept", &denied));
        assert!(!matches_replay_expectation(
            "refuse",
            &EngineAcceptance::Accepted
        ));
    }

    /// Always exercise both verdicts. Additional cases use synthetic coins
    /// and the same check-only path. No node or wallet is involved.
    #[tokio::test]
    async fn wv3_case_runner() {
        let mut cases = vec![
            replay_fixture("both inputs accepted", "51", "accept"),
            replay_fixture("second input denied", "00", "refuse"),
        ];
        let directory = std::env::var_os("WV3_CASES").map(std::path::PathBuf::from);
        if let Some(dir) = &directory {
            let mut files = std::fs::read_dir(dir)
                .unwrap()
                .map(|e| e.unwrap().path())
                .filter(|p| p.extension().is_some_and(|x| x == "json"))
                .collect::<Vec<_>>();
            assert!(!files.is_empty(), "WV3_CASES contains no JSON fixtures");
            files.sort();
            for path in files {
                cases.push(serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap());
            }
        }
        assert!(
            to::replay2_binary().is_some(),
            "Install the reviewed version 1 replay engine for the check-only integration cases"
        );
        let mut out = String::new();
        let mut failures = 0;
        for (index, c) in cases.into_iter().enumerate() {
            let label = c["label"].as_str().expect("missing fixture name");
            let want = c["expect"].as_str().expect("missing expected verdict");
            let coins = c["coins"]
                .as_array()
                .unwrap()
                .iter()
                .map(|k| {
                    (
                        k["value"].as_u64().unwrap(),
                        hex::decode(k["spk_hex"].as_str().unwrap()).unwrap(),
                        k["covenant_id"].as_str().map(xonly),
                    )
                })
                .collect::<Vec<_>>();
            let (pass, engine, units) = match serde_json::from_value::<CovenantBroadcastRequest>(
                c["body"].clone(),
            ) {
                Err(_) => (
                    want == "malformed",
                    "BodyRejected".to_string(),
                    String::new(),
                ),
                Ok(_) => {
                    let r = gate(&c["body"], &coins).await;
                    if index < 2 {
                        assert_eq!(r.2.len(), 2, "Both synthetic inputs must be executed");
                        assert!(r.2[0].ends_with("script_units_used=0"));
                        if index == 1 {
                            assert!(
                                matches!(&r.0,EngineAcceptance::Rejected(reason) if reason=="input 1: EvalFalse")
                            );
                        }
                    }
                    (
                        matches_replay_expectation(want, &r.0),
                        format!("{:?}", r.0),
                        r.2.join("; "),
                    )
                }
            };
            failures += usize::from(!pass);
            let line = format!(
                "WV3 {} | {label} | expect={want} | engine={engine} | units=[{units}]",
                if pass { "PASS" } else { "FAIL" }
            );
            println!("{line}");
            out.push_str(&line);
            out.push('\n');
        }
        if let Some(dir) = directory {
            std::fs::write(dir.join("results.txt"), out).unwrap();
        }
        assert_eq!(failures, 0, "unexpected WV3 outcomes");
    }

    #[tokio::test]
    async fn v2_chess_cancel() {
        if !ready() {
            eprintln!("skipped: signer or replay2 engine absent");
            return;
        }
        let t = table();
        let me = xonly(TEST_XONLY);
        let redeem = ct::open_redeem_with_fee(&t, &me, 0, 50_000_000, 200, &other_key());
        let req = et::ChessJoinRequest {
            covenant_id: CID.into(),
            coin_tx_id: "21".repeat(32),
            coin_index: 0,
            redeem_hex: hex::encode(&redeem),
            joiner_pk_hex: None,
            start_daa: None,
            salt_hex: None,
            secret_hex: None,
            coin_value_sompi: None,
        };
        let plan = et::build_chess_cancel(&t, &req, 10_000).unwrap();
        let budget = plan["inputs"][0]["compute_budget"]
            .as_u64()
            .expect("prepare carries compute_budget");
        println!("WV2 chess cancel plan compute_budget={budget}");
        let signed = wallet_sign(&plan, &json!({ "coinCovenantId": CID }));
        let body = &signed["body"];
        assert_eq!(
            body["transaction"]["inputs"][0]["computeBudget"],
            json!(budget)
        );
        let coin = vec![(50_000_000u64, p2sh_spk(&redeem), Some(xonly(CID)))];
        let ok = gate(body, &coin).await;
        report("chess cancel", &ok);
        assert!(
            accepted(&ok.0),
            "wallet-signed cancel with the plan budget must pass: {:?}",
            ok.0
        );
        let bad = gate(&flip_sig(body, 0), &coin).await;
        report("chess cancel TAMPERED sig", &bad);
        assert!(!accepted(&bad.0));
        let mut low = body.clone();
        low["transaction"]["inputs"][0]["computeBudget"] = json!(0);
        let r = gate(&low, &coin).await;
        report("chess cancel computeBudget=0", &r);
        assert!(!accepted(&r.0));
        let mut nob = body.clone();
        nob["transaction"]["inputs"][0]
            .as_object_mut()
            .unwrap()
            .remove("computeBudget");
        let r = gate(&nob, &coin).await;
        report("chess cancel no computeBudget", &r);
        assert!(matches!(r.0, EngineAcceptance::Rejected(_)));
        let mut sig20 = body.clone();
        sig20["transaction"]["inputs"][0]["sigOpCount"] = json!(20);
        let r = gate(&sig20, &coin).await;
        report("chess cancel sigOpCount=20", &r);
        assert!(matches!(r.0, EngineAcceptance::Rejected(_)));
        let r = gate(body, &[(50_000_000u64, p2sh_spk(&redeem), None)]).await;
        report("chess cancel coin without covenant id", &r);
    }

    #[tokio::test]
    async fn v2_chess_join_with_funding() {
        if !ready() {
            eprintln!("skipped");
            return;
        }
        let t = table();
        let me = xonly(TEST_XONLY);
        let opener = other_key();
        let redeem = ct::open_redeem_with_fee(&t, &opener, 0, 50_000_000, 200, &opener);
        let req = et::ChessJoinRequest {
            covenant_id: CID.into(),
            coin_tx_id: "21".repeat(32),
            coin_index: 0,
            redeem_hex: hex::encode(&redeem),
            joiner_pk_hex: Some(hex::encode(me)),
            start_daa: Some(0),
            salt_hex: None,
            secret_hex: None,
            coin_value_sompi: None,
        };
        let plan = et::build_chess_join(&t, &req).unwrap();
        let budget = plan["inputs"][0]["compute_budget"]
            .as_u64()
            .expect("prepare carries compute_budget");
        let fb = plan["funding_input_compute_budget"].as_u64().unwrap() as u16;
        println!("WV2 chess join plan compute_budget={budget} funding_input_compute_budget={fb}");
        let fund = 50_000_000u64;
        let signed = wallet_sign(
            &plan,
            &json!({ "coinCovenantId": CID, "extraInputs": [funding_input(fund, fb)], "signExtra": [0] }),
        );
        let body = &signed["body"];
        let coins = vec![
            (50_000_000u64, p2sh_spk(&redeem), Some(xonly(CID))),
            (fund, p2pk_spk(&me), None),
        ];
        let ok = gate(body, &coins).await;
        report("chess join (bound output + funding input)", &ok);
        assert!(
            accepted(&ok.0),
            "wallet-signed chess join must pass: {:?}",
            ok.0
        );
        let mut rebound = body.clone();
        rebound["transaction"]["outputs"][0]["covenant"]["covenantId"] = json!("55".repeat(32));
        let r = gate(&rebound, &coins).await;
        report("chess join binding to another covenant id", &r);
        assert!(!accepted(&r.0));
        let mut nobind = body.clone();
        nobind["transaction"]["outputs"][0]
            .as_object_mut()
            .unwrap()
            .remove("covenant");
        let r = gate(&nobind, &coins).await;
        report("chess join binding dropped", &r);
        assert!(!accepted(&r.0));
        let r = gate(&flip_sig(body, 1), &coins).await;
        report("chess join TAMPERED funding sig", &r);
        assert!(!accepted(&r.0));
    }

    fn tic_kind() -> (et::EventRegistry, String) {
        let dir = std::path::PathBuf::from(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/event-templates"
        ));
        let raw = std::fs::read_to_string(dir.join("registry.json")).unwrap();
        (
            et::parse_registry(&serde_json::from_str(&raw).unwrap(), &dir).unwrap(),
            "tic_match".into(),
        )
    }

    #[tokio::test]
    async fn v2_tic_match_join_and_cancel() {
        if !ready() {
            eprintln!("skipped");
            return;
        }
        let (reg, name) = tic_kind();
        let k = reg.kind(&name).unwrap();
        let opener = other_key();
        let me = xonly(TEST_XONLY);
        let coin_for = |x: [u8; 32]| {
            let mut st = serde_json::Map::new();
            for ((name, ty), v) in k.ctor_params.iter().zip(k.pin_ctor.iter()) {
                let field = name.trim_start_matches("init_").to_string();
                let val = if ty == "int" {
                    v["value"].clone()
                } else {
                    json!(hex::encode(
                        v["value"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|b| b.as_u64().unwrap() as u8)
                            .collect::<Vec<_>>()
                    ))
                };
                st.insert(field, val);
            }
            st.insert("phase".into(), json!(0));
            st.insert("x_pk".into(), json!(hex::encode(x)));
            let mut k2 = k.clone();
            k2.fee_owner_pk = Some([0u8; 32]);
            let (r, st2, _, _) = et::build_create(
                &k2,
                &et::CreateRequest {
                    state: st,
                    ..Default::default()
                },
            )
            .unwrap();
            (r, st2)
        };
        // join: test key joins an opener's match with its own funding coin
        let (redeem, _) = coin_for(opener);
        let mut args = serde_json::Map::new();
        args.insert("joiner".into(), json!(hex::encode(me)));
        let mut next = serde_json::Map::new();
        next.insert("phase".into(), json!(1));
        next.insert("o_pk".into(), json!(hex::encode(me)));
        let one = 100_000_000u64;
        let req = et::SpendRequest {
            lock_time: None,
            receipt: None,
            entry: None,
            covenant_id: CID.into(),
            coin_tx_id: "ab".repeat(32),
            coin_index: 0,
            coin_value_sompi: one,
            redeem_hex: hex::encode(&redeem),
            args,
            next_state: Some(next),
            successor_value_sompi: Some(2 * one),
            outputs: vec![],
        };
        let plan = et::build_spend(k, &req, true).unwrap();
        let budget = plan["inputs"][0]["compute_budget"]
            .as_u64()
            .expect("compute_budget");
        let fb = plan["funding_input_compute_budget"].as_u64().unwrap() as u16;
        println!("WV2 tic join plan compute_budget={budget} funding={fb}");
        let signed = wallet_sign(
            &plan,
            &json!({ "coinCovenantId": CID, "extraInputs": [funding_input(one, fb)], "signExtra": [0] }),
        );
        let body = &signed["body"];
        let coins = vec![
            (one, p2sh_spk(&redeem), Some(xonly(CID))),
            (one, p2pk_spk(&me), None),
        ];
        let ok = gate(body, &coins).await;
        report("tic_match join (bound successor + funding)", &ok);
        assert!(accepted(&ok.0), "tic join must pass: {:?}", ok.0);
        let r = gate(&flip_sig(body, 1), &coins).await;
        report("tic_match join TAMPERED funding sig", &r);
        assert!(!accepted(&r.0));
        // cancel: the test key opened the match
        let (redeem, _) = coin_for(me);
        let req = et::SpendRequest {
            lock_time: None,
            receipt: None,
            entry: Some("cancel".into()),
            covenant_id: CID.into(),
            coin_tx_id: "ab".repeat(32),
            coin_index: 0,
            coin_value_sompi: one,
            redeem_hex: hex::encode(&redeem),
            args: serde_json::Map::new(),
            next_state: None,
            successor_value_sompi: None,
            outputs: vec![et::OutputIn {
                script_public_key_hex: hex::encode(p2pk_spk(&me)),
                value_sompi: one - 10_000,
                covenant_bound: false,
            }],
        };
        let plan = et::build_spend(k, &req, false).unwrap();
        println!(
            "WV2 tic cancel plan compute_budget={}",
            plan["inputs"][0]["compute_budget"]
        );
        let signed = wallet_sign(&plan, &json!({ "coinCovenantId": CID }));
        let coins = vec![(one, p2sh_spk(&redeem), Some(xonly(CID)))];
        let ok = gate(&signed["body"], &coins).await;
        report("tic_match cancel", &ok);
        assert!(accepted(&ok.0), "tic cancel must pass: {:?}", ok.0);
        let r = gate(&flip_sig(&signed["body"], 0), &coins).await;
        report("tic_match cancel TAMPERED sig", &r);
        assert!(!accepted(&r.0));
    }

    #[test]
    fn v2_every_prepare_builder_carries_compute_budget() {
        // Budgets cover rusty-kaspa's script units upper bound for the exact signature script.
        let t = table();
        let me = xonly(TEST_XONLY);
        let redeem = ct::open_redeem_with_fee(&t, &me, 0, 50_000_000, 200, &other_key());
        let req = et::ChessJoinRequest {
            covenant_id: CID.into(),
            coin_tx_id: "21".repeat(32),
            coin_index: 0,
            redeem_hex: hex::encode(&redeem),
            joiner_pk_hex: Some(hex::encode(other_key())),
            start_daa: Some(0),
            salt_hex: None,
            secret_hex: None,
            coin_value_sompi: None,
        };
        for (label, plan) in [
            (
                "chess cancel",
                et::build_chess_cancel(&t, &req, 10_000).unwrap(),
            ),
            ("chess join", et::build_chess_join(&t, &req).unwrap()),
        ] {
            let b = plan["inputs"][0]["compute_budget"].as_u64().unwrap();
            let ss =
                hex::decode(plan["inputs"][0]["signature_script_hex"].as_str().unwrap()).unwrap();
            let units = to::script_units_upper_bound(&ss, &p2sh_spk(&redeem)).unwrap();
            println!("WV2 budget {label}: compute_budget={b} script_units_upper_bound={units} allowed={}", b * 10_000 + 9_999);
            assert!(b * 10_000 + 9_999 >= units);
        }
        let mut plan = json!({"success": true});
        to::add_funding_budget(&mut plan);
        assert_eq!(plan["compute_budget"], json!(to::P2PK_COMPUTE_BUDGET));
        let mut bad = json!({"success": false});
        to::add_funding_budget(&mut bad);
        assert!(bad.get("compute_budget").is_none());
    }
}

#[cfg(test)]
mod gb3_standardness_tests {
    use super::*;
    use kaspa_consensus_core::tx::{TransactionOutpoint, TransactionOutput, UtxoEntry};
    fn tx_with(input: u64, outs: &[u64]) -> SignableTransaction {
        let tx = Transaction::new(
            0,
            vec![TransactionInput {
                previous_outpoint: TransactionOutpoint {
                    transaction_id: Default::default(),
                    index: 0,
                },
                signature_script: vec![0u8; 66],
                sequence: 0,
                sig_op_count: 1,
            }],
            outs.iter()
                .map(|v| TransactionOutput {
                    value: *v,
                    script_public_key: ScriptPublicKey::new(0, vec![0u8; 34].into()),
                })
                .collect(),
            0,
            SubnetworkId::default(),
            0,
            vec![],
        );
        SignableTransaction::with_entries(
            tx,
            vec![UtxoEntry::new(
                input,
                ScriptPublicKey::new(0, vec![0u8; 34].into()),
                1,
                false,
            )],
        )
    }
    #[test]
    fn b5_standardness_requires_complete_inputs_outputs_and_budgets() {
        let mut s = tx_with(500_000_000, &[]);
        assert!(node_standardness_refusal(&s)
            .unwrap()
            .contains("inputs and outputs"));
        s.tx.inputs.clear();
        assert!(node_standardness_refusal(&s)
            .unwrap()
            .contains("inputs and outputs"));
        let (s, _) = v1_claim(1_473_600, 78);
        for b in [vec![], vec![None], vec![Some(78), Some(78)]] {
            let reason = node_standardness_refusal_v1(&s, &[true], &[true, false], &b).unwrap();
            assert!(reason.contains("compute budget"), "{reason}");
        }
    }

    #[test]
    fn b5_untrusted_output_sum_cannot_wrap() {
        let s = tx_with(u64::MAX, &[u64::MAX, 10_000_000]);
        let reason = node_standardness_refusal(&s).expect("refuse output overflow");
        assert!(reason.contains("output total"), "{reason}");
    }

    #[test]
    fn b5_missing_input_values_cannot_skip_fee_validation() {
        let mut s = tx_with(500_000_000, &[400_000_000]);
        s.entries[0] = None;
        let reason = node_standardness_refusal(&s).expect("refuse missing entry");
        assert!(reason.contains("input amount"), "{reason}");
        s.entries.clear();
        let reason = node_standardness_refusal(&s).expect("refuse missing amount");
        assert!(reason.contains("input amount"), "{reason}");
        let zero = tx_with(0, &[400_000_000]);
        let reason = node_standardness_refusal(&zero).expect("refuse zero input");
        assert!(reason.contains("input amount"), "{reason}");
    }

    #[test]
    fn b5_input_overflow_is_distinct_from_a_low_fee() {
        let mut s = tx_with(u64::MAX, &[400_000_000]);
        let mut second = s.tx.inputs[0].clone();
        second.previous_outpoint.index = 1;
        s.tx.inputs.push(second);
        s.entries.push(s.entries[0].clone());
        let reason = node_standardness_refusal(&s).expect("refuse input overflow");
        assert!(reason.contains("input total"), "{reason}");
    }

    #[test]
    fn b5_negative_fee_is_not_a_zero_fee() {
        let mut s = tx_with(500_000_000, &[500_000_001]);
        let reason = node_standardness_refusal(&s).expect("refuse overdraw");
        assert!(reason.contains("exceeds the input total"), "{reason}");
        s.tx.outputs[0].value -= 1;
        assert!(node_standardness_refusal(&s)
            .unwrap()
            .contains("fee is too low"));
    }

    #[test]
    fn tiny_kept_vault_coin_is_refused_like_the_node() {
        // seen live: a 0.04 KAS vault, 99.9 percent claim, 0.00004 KAS kept, node said 250251002
        let s = tx_with(4_000_000, &[4_000, 1_996_000]);
        let r = node_standardness_refusal(&s).expect("must refuse");
        assert!(r.contains("storage mass"), "{r}");
    }
    #[test]
    fn small_change_is_refused() {
        // seen live: dead switch create from a 20.155 KAS coin left about 0.019 KAS change, node said 530904
        let s = tx_with(2_015_500_000, &[2_010_000_000, 1_880_000]);
        assert!(node_standardness_refusal(&s).is_some());
    }
    #[test]
    fn chess_create_with_covenant_coins_is_refused_like_the_node() {
        // chess wallet run 02: wallet coin 19.66624 KAS and the 0.2 KAS table coin (covenant) in;
        // 0.1 KAS game coin and the table coin (both covenant) and change out; node said 595981.
        let p2pk = ScriptPublicKey::new(0, vec![0u8; 34].into());
        let p2sh = ScriptPublicKey::new(0, vec![0u8; 35].into());
        let input = |n: u32| TransactionInput {
            previous_outpoint: TransactionOutpoint {
                transaction_id: Default::default(),
                index: n,
            },
            signature_script: vec![],
            sequence: 0,
            sig_op_count: 0,
        };
        let tx = Transaction::new(
            1,
            vec![input(0), input(1)],
            vec![
                TransactionOutput {
                    value: 10_000_000,
                    script_public_key: p2sh.clone(),
                },
                TransactionOutput {
                    value: 20_000_000,
                    script_public_key: p2sh.clone(),
                },
                TransactionOutput {
                    value: 1_954_124_000,
                    script_public_key: p2pk.clone(),
                },
            ],
            0,
            SubnetworkId::default(),
            0,
            vec![],
        );
        let s = SignableTransaction::with_entries(
            tx,
            vec![
                UtxoEntry::new(1_966_624_000, p2pk, 1, false),
                UtxoEntry::new(20_000_000, p2sh, 1, false),
            ],
        );
        let ins = [(1u64, 1_966_624_000u64), (2, 20_000_000)];
        let outs = [(2u64, 10_000_000u64), (2, 20_000_000), (1, 1_954_124_000)];
        assert_eq!(
            kip9_plurality_storage_mass(&ins, &outs, 1_000_000_000_000),
            Some(595_981)
        );
        let r = node_standardness_refusal_cov(&s, &[false, true], &[true, true, false])
            .expect("must refuse");
        assert!(r.contains("595981"), "{r}");
        // the 1 KAS chess payout prepare-payout builds: 238764, accepted
        assert_eq!(
            kip9_plurality_storage_mass(
                &[(2, 197_000_000)],
                &[(1, 3_940_000), (1, 190_060_000)],
                1_000_000_000_000
            ),
            Some(238_764)
        );
        assert_eq!(utxo_plurality(35, true), 2);
        assert_eq!(utxo_plurality(35, false), 1);
        assert_eq!(utxo_plurality(34, false), 1);
    }
    /// The v5 price coin owner claim as the node saw it: one version 1 input (5809 byte signature script,
    /// compute budget 78), a covenant bound P2SH output and the owner payout, 110 payload bytes.
    fn v1_claim(fee: u64, budget: u16) -> (SignableTransaction, Vec<Option<u16>>) {
        let p2pk = ScriptPublicKey::new(0, vec![0u8; 34].into());
        let p2sh = ScriptPublicKey::new(0, vec![0u8; 35].into());
        let input = TransactionInput {
            previous_outpoint: TransactionOutpoint {
                transaction_id: Default::default(),
                index: 0,
            },
            signature_script: vec![0u8; 5809],
            sequence: 0,
            sig_op_count: 0,
        };
        let value = 12_500_000u64;
        let leave = 7_200_000u64;
        let tx = Transaction::new(
            1,
            vec![input],
            vec![
                TransactionOutput {
                    value: leave,
                    script_public_key: p2sh.clone(),
                },
                TransactionOutput {
                    value: value - leave - fee,
                    script_public_key: p2pk,
                },
            ],
            0,
            SubnetworkId::default(),
            0,
            vec![0u8; 110],
        );
        (
            SignableTransaction::with_entries(tx, vec![UtxoEntry::new(value, p2sh, 1, false)]),
            vec![Some(budget)],
        )
    }
    #[test]
    fn node_compute_mass_counts_the_version_1_budget_like_the_node() {
        // Live: node said "723500 fees which is under the required amount of 1473600 for compute mass 14736".
        let (s, b) = v1_claim(723_500, 78);
        assert_eq!(node_compute_mass(&s.tx, &b, &[true, false]), 14_736);
        assert_eq!(relay_fee_for_mass(14_736), 1_473_600);
        let r = node_standardness_refusal_v1(&s, &[true], &[true, false], &b)
            .expect("a fee under the compute mass must be refused at check");
        assert!(
            r.contains("fee is too low") && r.contains("1473600") && r.contains("14736"),
            "{r}"
        );
    }
    #[test]
    fn normalized_transient_mass_matches_the_node_and_sets_the_relay_fee_when_larger() {
        // Live: node said "1024000 fees which is under the required amount of
        // 1241200 for normalized transient mass 12412".
        let (s, b) = v1_claim(1_024_000, 30);
        assert_eq!(node_estimated_serialized_size(&s.tx, &[true, false]), 6_206);
        assert_eq!(
            node_normalized_transient_mass(&s.tx, &[true, false]),
            12_412
        );
        assert_eq!(node_compute_mass(&s.tx, &b, &[true, false]), 9_936);
        assert_eq!(
            node_relay_fee_mass(&s.tx, &b, &[true, false]),
            (12_412, "normalized transient mass")
        );
        let r = node_standardness_refusal_v1(&s, &[true], &[true, false], &b)
            .expect("must refuse at check");
        assert!(
            r.contains("1241200") && r.contains("normalized transient mass 12412"),
            "{r}"
        );
        assert_eq!(relay_fee_with_margin(12_412), 1_279_000);
        // A fee at the transient minimum passes.
        let (s, b) = v1_claim(1_241_200, 30);
        assert_eq!(
            node_standardness_refusal_v1(&s, &[true], &[true, false], &b),
            None
        );
        // When the budget makes compute mass the larger one, compute decides, as before.
        let (s, b) = v1_claim(1_473_600, 78);
        assert_eq!(
            node_relay_fee_mass(&s.tx, &b, &[true, false]),
            (14_736, "compute mass")
        );
    }
    #[test]
    fn a_claim_fee_at_the_compute_mass_passes_the_check_and_a_lower_budget_lowers_the_need() {
        let (s, b) = v1_claim(1_473_600, 78);
        assert_eq!(
            node_standardness_refusal_v1(&s, &[true], &[true, false], &b),
            None
        );
        let (s, b) = v1_claim(1_473_599, 78);
        assert!(node_standardness_refusal_v1(&s, &[true], &[true, false], &b).is_some());
        // Budget 30: 4800 grams less of compute mass, but the node then prices on normalized transient mass.
        let (s, b) = v1_claim(1_024_000, 30);
        assert_eq!(node_compute_mass(&s.tx, &b, &[true, false]), 9_936);
        assert!(node_standardness_refusal_v1(&s, &[true], &[true, false], &b).is_some());
        let (s, b) = v1_claim(1_279_000, 30);
        assert_eq!(
            node_standardness_refusal_v1(&s, &[true], &[true, false], &b),
            None
        );
    }
    #[test]
    fn low_fee_is_refused_and_normal_send_passes() {
        assert!(
            node_standardness_refusal(&tx_with(100_000_000, &[99_999_000]))
                .unwrap()
                .contains("fee is too low")
        );
        assert_eq!(
            node_standardness_refusal(&tx_with(500_000_000, &[100_000_000, 399_000_000])),
            None
        );
    }
}
