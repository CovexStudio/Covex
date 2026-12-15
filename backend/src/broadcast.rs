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
//!   could not have produced is the only kind it will forward. AGENTS.md (the money gate) says
//!   the same in the terms that gate uses.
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

use axum::{
    extract::{Path, Query},
    http::StatusCode,
    response::IntoResponse,
    routing::{get, post},
    Extension, Json, Router,
};
use kaspa_addresses::{Address, Prefix};
use kaspa_consensus_core::subnets::SubnetworkId;
use kaspa_consensus_core::tx::{ScriptPublicKey, Transaction, TransactionId};
use kaspa_rpc_core::api::rpc::RpcApi;
use kaspa_rpc_core::{
    RpcBalancesByAddressesEntry, RpcTransaction, RpcTransactionId, RpcTransactionInput,
    RpcTransactionOutpoint, RpcTransactionOutput, RpcUtxosByAddressesEntry,
};
use kaspa_wrpc_client::KaspaRpcClient;
use serde::Deserialize;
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
    fn balances(
        &self,
        addresses: Vec<Address>,
    ) -> BoxFut<'_, Result<Vec<RpcBalancesByAddressesEntry>, String>>;
    fn utxos(&self, address: Address) -> BoxFut<'_, Result<Vec<RpcUtxosByAddressesEntry>, String>>;
    fn submit(&self, tx: RpcTransaction) -> BoxFut<'_, Result<RpcTransactionId, String>>;
}

impl ChainNode for KaspaRpcClient {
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
            ids.insert((txid.to_ascii_lowercase(), index), (id.to_ascii_lowercase(), authorizing));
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
        if let Some(entry) = obj.get_mut("utxoEntry").and_then(|entry| entry.as_object_mut()) {
            entry.insert("covenantId".to_string(), Value::String(id.clone()));
            if let Some(input) = authorizing {
                entry.insert("authorizingInput".to_string(), json!(*input));
            }
        }
    }
}

/// Ask the v2 engine for covenant ids. A missing binary, a bad url, or a timeout
/// returns nothing. The caller keeps the UTXO list from the 0.15 client.
async fn covenant_id_lines(address: &str) -> Option<String> {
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
    let joined = tokio::time::timeout(Duration::from_secs(16), tokio::task::spawn_blocking(move || {
        read_covenant_lines(&bin, &url, &address)
    }))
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
#[derive(Deserialize, Debug, Clone)]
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
#[derive(Deserialize, Debug)]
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
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct RestInput {
    previous_outpoint: RestOutpoint,
    signature_script: String,
    #[serde(default)]
    sequence: Option<NumOrStr>,
    #[serde(default)]
    sig_op_count: Option<NumOrStr>,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct RestOutpoint {
    transaction_id: String,
    index: NumOrStr,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct RestOutput {
    amount: NumOrStr,
    script_public_key: RestScriptPublicKey,
}

#[derive(Deserialize, Debug)]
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
    if let Err(e) = require_mainnet(&req.network) {
        return e;
    }
    let tx = match transaction_from_request(req) {
        Ok(t) => t,
        Err(e) => return refuse(e),
    };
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
        Err(_) => (
            StatusCode::GATEWAY_TIMEOUT,
            json!({
                "error": format!(
                    "timed out after {}s waiting for the node; the outcome is unknown, check the address on an explorer before signing anything else",
                    NODE_TIMEOUT.as_secs()
                ),
                "success": false,
                "tx_id": null
            }),
        ),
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

pub fn broadcast_routes() -> Router {
    Router::new()
        .route("/broadcast", post(broadcast_handler))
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
        let lines = format!(
            "{txid} 0 {id}\n{other} 1\n{txid} 9 zz\nnot-a-txid 0 {id}\n"
        );
        attach_covenant_ids(&mut body, &lines);
        assert_eq!(body[0]["utxoEntry"]["covenantId"], json!(id.to_ascii_lowercase()));
        assert!(body[0]["utxoEntry"].get("authorizingInput").is_none());
        assert!(body[1]["utxoEntry"].get("covenantId").is_none());
        let with_input = format!("{txid} 0 {id} 0\n");
        attach_covenant_ids(&mut body, &with_input);
        assert_eq!(body[0]["utxoEntry"]["authorizingInput"], json!(0));
        let junk = format!("{txid} 0 {id} 0 extra\n");
        let mut plain = body.clone();
        plain[0]["utxoEntry"].as_object_mut().unwrap().remove("authorizingInput");
        plain[0]["utxoEntry"].as_object_mut().unwrap().remove("covenantId");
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
}
