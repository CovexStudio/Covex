//! Covenant event templates on Explore.
//!
//! One template is one covenant contract that many instances share: tic tac toe matches
//! (one shared script, every per match value is state), chess tables (CH7, one opening
//! template per clock), and the KAS price events (higher or lower, and guess to the cent)
//! whose numbers are constructor constants, so each instance is its own compile of the
//! same source on the pinned silverc.
//!
//! Every listed instance is a coin that the node shows unspent at the address of its
//! redeem, with a covenant id. Nothing a caller says is listed unchecked, no row is made
//! up, and a template with no live coin lists no games. The builders here are unsigned:
//! they return the redeem, the witness layout with the signature slots left empty, and
//! the outputs with their covenant binding. They never sign, never submit and never hold
//! a key.
//!
//! Routes:
//! - GET  /events/templates                                   every template with its active and waiting instances
//! - GET  /events/templates/:kind                             one template
//! - POST /events/templates/:kind/prepare-create              redeem (and, with a funding coin, the unsigned v1 genesis plan)
//! - POST /events/templates/:kind/instances                   record an instance whose genesis coin is on chain
//! - POST /events/templates/:kind/instances/:cid/observe      record the current coin of an instance
//! - POST /events/templates/:kind/prepare-join                unsigned join (tic_match join, price deposit)
//! - POST /events/templates/:kind/prepare-move                unsigned move (any other entry but owner_claim)

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use axum::extract::Path;
use axum::http::{header, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use kaspa_consensus_core::constants::MAX_SOMPI;
use kaspa_rpc_core::api::rpc::RpcApi;
use kaspa_wrpc_client::KaspaRpcClient;
use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::chess_tables::{self as ct, ChessChain, Field, FieldValue, NodeChain, Template};
use crate::db::Db;

pub const DEFAULT_REGISTRY: &str = "/srv/covex/event-templates/registry.json";
pub(crate) const PIN: &str = "1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f";
const LIST_MAX: i64 = 40;

// ── Registry ────────────────────────────────────────────────────────────────────

#[derive(Clone, Debug)]
pub struct Kind {
    pub kind: String,
    pub title: String,
    pub contract: String,
    pub shared: Option<Template>,
    pub fields: Vec<(String, Field)>,
    pub state_len: usize,
    pub entries: Value,
    pub ctor_params: Vec<(String, String)>,
    pub pin_ctor: Vec<Value>,
    pub source_file: PathBuf,
    pub source_sha256: String,
    pub join_entry: String,
    pub move_entries: Vec<String>,
    pub waiting_phases: Vec<i64>,
    pub active_phases: Vec<i64>,
    pub fee_default_bps: Option<i64>,
    /// Per instance kinds: the constructor values a creator may set.
    pub public_ctor: Vec<String>,
    pub receipt: Option<Receipt>,
    /// Shared kinds with an owner_pk state field: the operator fee key (a public key).
    pub fee_owner_pk: Option<[u8; 32]>,
    /// Batch v5: earlier versions of this kind. Their coins stay listed and
    /// claimable; nothing new is created on them.
    pub legacy: Vec<Kind>,
    /// No new instances of this kind (or of a legacy version).
    pub create_closed: bool,
    /// Listed fee range from the registry (min, max basis points).
    pub fee_range: (i64, i64),
    /// the event fee vault (ListingFeeVault P2SH hash) and the fee the event creator
    /// locked at publish; every game of this event pays that fee to this vault.
    pub listing_vault: Option<[u8; 32]>,
    pub listing_fee_bps: Option<i64>,
    /// false keeps this kind's card off Explore. Its coins stay listed in
    /// /events/templates (pages, claims and payouts keep working); only the Explore card goes.
    pub listed: bool,
    pub listed_note: Option<String>,
    /// where the kind's landing page sends a visitor once it holds no coin (a same site
    /// path such as the Studio event that replaced it). Anything else is ignored.
    pub moved_to: Option<String>,
}

impl Kind {
    /// The version of this kind whose code this redeem carries (the current one by default).
    pub fn version(&self, redeem: &[u8]) -> &Kind {
        // Versions of one kind can share a state layout (the split above only checks its length), so
        // several can fit one redeem. Then the version whose every entry dispatch tag the redeem
        // carries wins; with none (or one) fitting, the first that splits is used as before.
        let mut fits = std::iter::once(self)
            .chain(self.legacy.iter())
            .filter(|k| split(k, redeem).is_some());
        let Some(first) = fits.next() else {
            return self;
        };
        let rest: Vec<&Kind> = fits.collect();
        if rest.is_empty() {
            return first;
        }
        std::iter::once(first)
            .chain(rest)
            .find(|k| k.carries_every_entry(redeem))
            .unwrap_or(first)
    }
    /// True when this redeem holds the dispatch tag of every entry this version names.
    fn carries_every_entry(&self, redeem: &[u8]) -> bool {
        let Some(map) = self.entries.as_object() else {
            return false;
        };
        !map.is_empty()
            && map.values().all(|e| {
                e.get("dispatch_tag")
                    .and_then(Value::as_str)
                    .and_then(|t| hex::decode(t).ok())
                    .is_some_and(|t| t.len() == 4 && redeem.windows(4).any(|w| w == t.as_slice()))
            })
    }
    pub fn is_legacy_of(&self, current: &Kind) -> bool {
        !std::ptr::eq(self, current)
    }
}

#[derive(Clone, Debug)]
pub struct Receipt {
    pub source_file: PathBuf,
    pub source_sha256: String,
    pub pin_ctor: Vec<Value>,
}

#[derive(Clone, Debug)]
pub struct EventRegistry {
    pub kinds: Vec<Kind>,
}

impl EventRegistry {
    pub fn kind(&self, k: &str) -> Option<&Kind> {
        self.kinds.iter().find(|x| x.kind == k.trim())
    }
}

fn fields_of(v: &Value) -> Result<Vec<(String, Field)>, String> {
    let mut out = Vec::new();
    for f in v.as_array().ok_or("registry: state_fields")? {
        let name = f
            .get("name")
            .and_then(Value::as_str)
            .ok_or("registry: field name")?
            .to_string();
        let field = match f
            .pointer("/type/kind")
            .and_then(Value::as_str)
            .unwrap_or("")
        {
            "int" => Field::Int,
            "fixed_bytes" => Field::Bytes(
                f.pointer("/type/len")
                    .and_then(Value::as_u64)
                    .ok_or("registry: field len")? as usize,
            ),
            other => return Err(format!("registry: field {name} has kind {other}")),
        };
        out.push((name, field));
    }
    Ok(out)
}

pub fn parse_registry(v: &Value, base: &std::path::Path) -> Result<EventRegistry, String> {
    if v.get("schema").and_then(Value::as_str) != Some("covex-event-template-registry/1") {
        return Err("event registry: unknown schema".into());
    }
    if v.pointer("/compiler/silverc_sha256")
        .and_then(Value::as_str)
        != Some(PIN)
    {
        return Err("event registry: not compiled on the pinned silverc 1548bbdd".into());
    }
    let mut kinds = Vec::new();
    for k in v
        .get("kinds")
        .and_then(Value::as_array)
        .ok_or("event registry: kinds")?
    {
        let mut kind = parse_kind(k, base)?;
        for l in k
            .get("legacy")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
        {
            let lk = parse_kind(&l, base)?;
            if lk.kind != kind.kind {
                return Err(format!(
                    "event registry: legacy of {} names {}",
                    kind.kind, lk.kind
                ));
            }
            kind.legacy.push(lk);
        }
        kinds.push(kind);
    }
    Ok(EventRegistry { kinds })
}

fn parse_kind(k: &Value, base: &std::path::Path) -> Result<Kind, String> {
    {
        let s = |key: &str| k.get(key).and_then(Value::as_str).unwrap_or("").to_string();
        let fields = fields_of(k.get("state_fields").unwrap_or(&Value::Null))?;
        let state_len = k
            .get("state_len")
            .and_then(Value::as_u64)
            .ok_or("event registry: state_len")? as usize;
        let encoded: usize = fields.iter().map(|(_, f)| ct::encoded_len(f)).sum();
        if encoded != state_len {
            return Err(format!(
                "event registry: {} state encodes to {encoded}, not {state_len}",
                s("kind")
            ));
        }
        let shared = if k.get("shared_template").and_then(Value::as_bool) == Some(true) {
            let t = ct::parse_template(k, &s("kind"))?;
            if t.fields != fields {
                return Err("event registry: shared template fields differ".into());
            }
            Some(t)
        } else {
            None
        };
        let ints = |key: &str| -> Vec<i64> {
            k.pointer(key)
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_i64).collect())
                .unwrap_or_default()
        };
        let ctor_params = k
            .get("ctor_params")
            .and_then(Value::as_array)
            .ok_or("event registry: ctor_params")?
            .iter()
            .map(|p| {
                (
                    p["name"].as_str().unwrap_or("").to_string(),
                    p["type"].as_str().unwrap_or("").to_string(),
                )
            })
            .collect::<Vec<_>>();
        let pin_ctor = k
            .get("pin_ctor")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if pin_ctor.len() != ctor_params.len() {
            return Err("event registry: pin_ctor does not match ctor_params".into());
        }
        let entries = k.get("entries").cloned().unwrap_or(Value::Null);
        let join_entry = s("join_entry");
        let move_entries: Vec<String> = k
            .get("move_entries")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default();
        for e in std::iter::once(&join_entry).chain(move_entries.iter()) {
            if entries
                .pointer(&format!("/{e}/dispatch_tag"))
                .and_then(Value::as_str)
                .map(|t| t.len())
                != Some(8)
            {
                return Err(format!("event registry: entry {e} has no dispatch tag"));
            }
        }
        let kind = Kind {
            kind: s("kind"),
            title: s("title"),
            contract: s("contract"),
            shared,
            fields,
            state_len,
            entries,
            ctor_params,
            pin_ctor,
            source_file: base.join(s("source_file")),
            source_sha256: s("source_sha256"),
            join_entry,
            move_entries,
            waiting_phases: ints("/phases/waiting"),
            active_phases: ints("/phases/active"),
            fee_default_bps: k.pointer("/fee/default_bps").and_then(Value::as_i64),
            public_ctor: k
                .get("public_ctor")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default(),
            receipt: match k.get("receipt") {
                None | Some(Value::Null) => None,
                Some(r) => Some(Receipt {
                    source_file: base.join(
                        r.get("source_file")
                            .and_then(Value::as_str)
                            .ok_or("event registry: receipt source")?,
                    ),
                    source_sha256: r
                        .get("source_sha256")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    pin_ctor: r
                        .get("pin_ctor")
                        .and_then(Value::as_array)
                        .cloned()
                        .ok_or("event registry: receipt pin_ctor")?,
                }),
            },
            fee_owner_pk: match k
                .pointer("/fee/owner_pk_hex")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|x| !x.is_empty())
            {
                None => None,
                Some(h) => {
                    let b: [u8; 32] = hex::decode(h)
                        .ok()
                        .and_then(|b| b.try_into().ok())
                        .ok_or("event registry: fee owner_pk_hex")?;
                    if secp256k1::XOnlyPublicKey::from_slice(&b).is_err() {
                        return Err("event registry: fee owner_pk_hex is not an x only key".into());
                    }
                    Some(b)
                }
            },
            legacy: Vec::new(),
            create_closed: k
                .get("create_closed")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            fee_range: match k.pointer("/fee/listing/fee_bps").and_then(Value::as_i64) {
                Some(f) => (f, f),
                None => (
                    k.pointer("/fee/min_bps")
                        .and_then(Value::as_i64)
                        .unwrap_or(0),
                    k.pointer("/fee/max_bps")
                        .and_then(Value::as_i64)
                        .unwrap_or(5000),
                ),
            },
            listing_vault: k
                .pointer("/fee/listing/vault_hash_hex")
                .and_then(Value::as_str)
                .and_then(|h| hex::decode(h).ok())
                .and_then(|b| b.try_into().ok()),
            listing_fee_bps: k.pointer("/fee/listing/fee_bps").and_then(Value::as_i64),
            listed: k.get("listed").and_then(Value::as_bool).unwrap_or(true),
            listed_note: k
                .get("listed_note")
                .and_then(Value::as_str)
                .map(|x| x.trim().chars().take(300).collect::<String>())
                .filter(|x| !x.is_empty()),
            moved_to: k
                .get("moved_to")
                .and_then(Value::as_str)
                .and_then(same_site_path),
        };
        if kind.shared.is_none() && (kind.receipt.is_none() || kind.public_ctor.is_empty()) {
            return Err(format!(
                "event registry: {} needs receipt and public_ctor",
                kind.kind
            ));
        }
        Ok(kind)
    }
}

fn registry_path() -> PathBuf {
    std::env::var("COVEX_EVENT_TEMPLATE_REGISTRY")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(DEFAULT_REGISTRY))
}

static CACHE: Mutex<Option<(PathBuf, SystemTime, Arc<EventRegistry>)>> = Mutex::new(None);

pub fn load_registry() -> Result<Arc<EventRegistry>, String> {
    let path = registry_path();
    let mtime = std::fs::metadata(&path)
        .and_then(|m| m.modified())
        .map_err(|_| "No event template registry is installed on this server.".to_string())?;
    if let Some((p, t, reg)) = CACHE.lock().unwrap().as_ref() {
        if *p == path && *t == mtime {
            return Ok(reg.clone());
        }
    }
    let raw = std::fs::read(&path)
        .map_err(|_| "The event template registry cannot be read.".to_string())?;
    let v: Value = serde_json::from_slice(&raw)
        .map_err(|_| "The event template registry is not JSON.".to_string())?;
    let base = path.parent().map(|p| p.to_path_buf()).unwrap_or_default();
    let reg = Arc::new(parse_registry(&v, &base)?);
    *CACHE.lock().unwrap() = Some((path, mtime, reg.clone()));
    Ok(reg)
}

// ── State and witness encoding ──────────────────────────────────────────────────

fn int_of(v: &Value) -> Option<i64> {
    v.as_i64()
        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
}

fn hex_of_len(v: &Value, n: usize) -> Option<Vec<u8>> {
    let s = v.as_str()?.trim().trim_start_matches("0x");
    let b = hex::decode(s).ok()?;
    (b.len() == n).then_some(b)
}

/// Encode a state from named values in the template's field order.
pub fn encode_state(
    fields: &[(String, Field)],
    values: &Map<String, Value>,
) -> Result<Vec<u8>, String> {
    for k in values.keys() {
        if !fields.iter().any(|(n, _)| n == k) {
            return Err(format!("This contract has no state field {k}."));
        }
    }
    let mut out = Vec::new();
    for (name, f) in fields {
        let v = values
            .get(name)
            .ok_or(format!("The state field {name} is missing."))?;
        match f {
            Field::Int => {
                let i = int_of(v).ok_or(format!("The state field {name} must be an integer."))?;
                out.push(0x08);
                out.extend_from_slice(
                    &ct::script_num8(i)
                        .ok_or(format!("The state field {name} is out of range."))?,
                );
            }
            Field::Bytes(n) => {
                let b = hex_of_len(v, *n)
                    .ok_or(format!("The state field {name} must be {n} bytes of hex."))?;
                ct::push(&mut out, &b);
            }
        }
    }
    Ok(out)
}

pub fn state_json(fields: &[(String, Field)], state: &[u8]) -> Option<Map<String, Value>> {
    let tpl = Template {
        role: String::new(),
        template_hash: String::new(),
        prefix: vec![],
        suffix: vec![],
        state_len: state.len(),
        fields: fields.to_vec(),
    };
    let m = ct::decode_state(&tpl, state)?;
    let mut out = Map::new();
    for (name, _) in fields {
        out.insert(
            name.clone(),
            match m.get(name)? {
                FieldValue::Int(i) => json!(i),
                FieldValue::Bytes(b) => json!(hex::encode(b)),
            },
        );
    }
    Some(out)
}

/// The compiled state sits right after the first opcode (silverc state_span offset 1).
pub fn split(kind: &Kind, redeem: &[u8]) -> Option<(Vec<u8>, Vec<u8>, Vec<u8>)> {
    if let Some(t) = &kind.shared {
        let st = ct::split_state(t, redeem)?;
        return Some((t.prefix.clone(), st.to_vec(), t.suffix.clone()));
    }
    if redeem.len() <= 1 + kind.state_len {
        return None;
    }
    let st = &redeem[1..1 + kind.state_len];
    state_json(&kind.fields, st)?;
    Some((
        redeem[..1].to_vec(),
        st.to_vec(),
        redeem[1 + kind.state_len..].to_vec(),
    ))
}

#[derive(Clone, Debug, PartialEq)]
pub struct SigSlot {
    pub param: String,
    pub kind: String,
    /// Byte offset of the 65 byte slot (after its 0x41 push) in the witness.
    pub offset: usize,
}

/// Witness bytes: each parameter in declared order, then a 4 byte push of the dispatch tag.
/// A sig parameter becomes an empty 65 byte slot the wallet fills; it is never filled here.
pub fn encode_witness(
    kind: &Kind,
    entry: &str,
    args: &Map<String, Value>,
) -> Result<(Vec<u8>, Vec<SigSlot>), String> {
    let e = kind
        .entries
        .get(entry)
        .ok_or(format!("{} has no entry {entry}.", kind.contract))?;
    let tag = hex::decode(e.get("dispatch_tag").and_then(Value::as_str).unwrap_or(""))
        .map_err(|_| "bad dispatch tag")?;
    if tag.len() != 4 {
        return Err("bad dispatch tag".into());
    }
    let params = e
        .get("params")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for k in args.keys() {
        if !params.iter().any(|p| p["name"] == json!(k)) {
            return Err(format!("The entry {entry} has no parameter {k}."));
        }
    }
    let mut out = Vec::new();
    let mut slots = Vec::new();
    for p in &params {
        let name = p["name"].as_str().unwrap_or("").to_string();
        let ty = p
            .pointer("/type/kind")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let v = args.get(&name);
        match ty.as_str() {
            "sig" => {
                if v.map(|x| !x.is_null()).unwrap_or(false) {
                    return Err(format!("{name} is a signature slot. The wallet fills it; this builder never takes a signature."));
                }
                out.push(0x41);
                slots.push(SigSlot {
                    param: name,
                    kind: "schnorr_sighash_all".into(),
                    offset: out.len(),
                });
                out.extend_from_slice(&[0u8; 65]);
            }
            "int" => {
                let i = v
                    .and_then(int_of)
                    .ok_or(format!("{name} must be an integer."))?;
                out.push(0x08);
                out.extend_from_slice(
                    &ct::script_num8(i).ok_or(format!("{name} is out of range."))?,
                );
            }
            "pubkey" => {
                let b = v
                    .and_then(|x| hex_of_len(x, 32))
                    .ok_or(format!("{name} must be a 32 byte x only key in hex."))?;
                if secp256k1::XOnlyPublicKey::from_slice(&b).is_err() {
                    return Err(format!("{name} is not a valid x only public key."));
                }
                ct::push(&mut out, &b);
            }
            "bytes" | "datasig" | "fixed_bytes" => {
                let s = v
                    .and_then(Value::as_str)
                    .ok_or(format!("{name} must be hex."))?;
                let b = hex::decode(s.trim().trim_start_matches("0x"))
                    .map_err(|_| format!("{name} must be hex."))?;
                ct::push(&mut out, &b);
            }
            other => {
                return Err(format!(
                    "{name} has a parameter kind ({other}) this builder does not encode."
                ))
            }
        }
    }
    ct::push(&mut out, &tag);
    Ok((out, slots))
}

pub(crate) fn p2sh_spk_hex(redeem: &[u8]) -> String {
    let h = crate::compiler::blake2b256_hex(redeem);
    format!("aa20{h}87")
}

// ── Compile for per instance kinds ───────────────────────────────────────────────

fn ctor_value(ty: &str, v: &Value) -> Result<Value, String> {
    if ty == "int" {
        let i = int_of(v).ok_or("an integer")?;
        return Ok(json!({"kind": "int", "value": i, "data": i}));
    }
    let n: usize = if ty == "pubkey" {
        32
    } else {
        ty.trim_start_matches("byte[")
            .trim_end_matches(']')
            .parse()
            .map_err(|_| format!("type {ty}"))?
    };
    let b = hex_of_len(v, n).ok_or(format!("{n} bytes of hex"))?;
    let data: Vec<Value> = b.iter().map(|x| json!(x)).collect();
    Ok(json!({"kind": "bytes", "value": data, "data": data}))
}

/// Constructor values by name; any name not given keeps the pinned value.
pub fn ctor_args(kind: &Kind, given: &Map<String, Value>) -> Result<Value, String> {
    for k in given.keys() {
        if !kind.ctor_params.iter().any(|(n, _)| n == k) {
            return Err(format!("{} has no constructor value {k}.", kind.contract));
        }
    }
    let mut out = Vec::new();
    for ((name, ty), pin) in kind.ctor_params.iter().zip(kind.pin_ctor.iter()) {
        match given.get(name) {
            Some(v) => out.push(ctor_value(ty, v).map_err(|e| format!("{name} must be {e}."))?),
            None => {
                let mut p = pin.clone();
                if let Some(val) = p.get("value").cloned() {
                    p["data"] = val;
                }
                out.push(p)
            }
        }
    }
    Ok(Value::Array(out))
}

pub(crate) fn compile_file(
    path: &std::path::Path,
    sha: &str,
    ctor: &Value,
) -> Result<(Vec<u8>, String), String> {
    let src =
        std::fs::read(path).map_err(|_| "The template source is not installed.".to_string())?;
    if hex::encode(<sha2::Sha256 as sha2::Digest>::digest(&src)) != sha {
        return Err("The installed template source does not match the registry.".into());
    }
    if crate::compiler::silverc_binary_sha256().as_deref() != Some(PIN) {
        return Err("The server compiler is not the pinned silverc.".into());
    }
    let out = crate::compiler::compile_silverscript(
        std::str::from_utf8(&src).map_err(|_| "source")?,
        Some(ctor),
    )
    .map_err(|e| format!("The event did not compile with these values: {e}"))?;
    let th = out
        .abi_json
        .get("contracts")
        .and_then(Value::as_object)
        .and_then(|m| m.values().next())
        .and_then(|c| c.pointer("/compiled/template_hash"))
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|b| b.as_u64().map(|x| x as u8))
                .collect::<Vec<u8>>()
        })
        .filter(|b| b.len() == 32)
        .map(hex::encode)
        .ok_or("The compiler did not report a template hash.")?;
    Ok((
        hex::decode(out.script_hex).map_err(|_| "compiler output")?,
        th,
    ))
}

#[cfg(all(test, covex_private_sources))]
pub fn compile_instance(kind: &Kind, ctor: &Value) -> Result<Vec<u8>, String> {
    compile_file(&kind.source_file, &kind.source_sha256, ctor).map(|x| x.0)
}

/// A per instance event: the creator's values, the pinned rest, and the receipt template
/// derived from this event's own template hash (the receipt names the event; the event
/// holds the receipt template in its state, so the event template hash does not move).
pub fn compile_event(
    kind: &Kind,
    given: &Map<String, Value>,
) -> Result<(Vec<u8>, Value, String), String> {
    for k in given.keys() {
        if !kind.public_ctor.contains(k) {
            return Err(format!(
                "{k} is fixed for this event. Values a creator sets: {}.",
                kind.public_ctor.join(", ")
            ));
        }
    }
    let owner = given
        .get("init_owner")
        .and_then(|v| hex_of_len(v, 32))
        .ok_or("init_owner (the creator's 32 byte x only key) is needed.")?;
    if let Some(f) = given.get("init_fee_bps").and_then(int_of) {
        if !(kind.fee_range.0..=kind.fee_range.1).contains(&f) {
            return Err(event_fee_text(kind));
        }
    }
    if secp256k1::XOnlyPublicKey::from_slice(&owner).is_err() {
        return Err("init_owner is not a valid x only public key.".into());
    }
    let receipt = kind
        .receipt
        .as_ref()
        .ok_or("This event has no receipt contract.")?;
    let first = ctor_args(kind, given)?;
    let (_, event_th) = compile_file(&kind.source_file, &kind.source_sha256, &first)?;
    let mut rctor = receipt.pin_ctor.clone();
    let data: Vec<Value> = hex::decode(&event_th)
        .unwrap()
        .iter()
        .map(|b| json!(b))
        .collect();
    rctor[0] = json!({"kind": "bytes", "value": data.clone(), "data": data});
    for p in rctor.iter_mut() {
        if p.get("data").is_none() {
            if let Some(v) = p.get("value").cloned() {
                p["data"] = v;
            }
        }
    }
    let (_, receipt_th) = compile_file(
        &receipt.source_file,
        &receipt.source_sha256,
        &Value::Array(rctor),
    )?;
    let mut with_receipt = given.clone();
    if kind
        .ctor_params
        .iter()
        .any(|(n, _)| n == "init_receipt_template")
    {
        with_receipt.insert("init_receipt_template".into(), json!(receipt_th));
    }
    let ctor = ctor_args_unchecked(kind, &with_receipt)?;
    let (redeem, th2) = compile_file(&kind.source_file, &kind.source_sha256, &ctor)?;
    if th2 != event_th {
        return Err("The event code moved when the receipt template was set.".into());
    }
    Ok((redeem, ctor, event_th))
}

pub(crate) fn ctor_args_unchecked(
    kind: &Kind,
    given: &Map<String, Value>,
) -> Result<Value, String> {
    let mut out = Vec::new();
    for ((name, ty), pin) in kind.ctor_params.iter().zip(kind.pin_ctor.iter()) {
        match given.get(name) {
            Some(v) => out.push(ctor_value(ty, v).map_err(|e| format!("{name} must be {e}."))?),
            None => {
                let mut p = pin.clone();
                if let Some(val) = p.get("value").cloned() {
                    p["data"] = val;
                }
                out.push(p)
            }
        }
    }
    Ok(Value::Array(out))
}

fn check_fee(
    kind: &Kind,
    state: &Map<String, Value>,
    ctor: Option<&Value>,
) -> Result<Option<i64>, String> {
    let fee = state.get("fee_bps").and_then(int_of).or_else(|| {
        let i = kind.ctor_params.iter().position(|(n, _)| n == "fee_bps")?;
        ctor?.get(i)?.get("value").and_then(Value::as_i64)
    });
    if let Some(f) = fee {
        if !(0..=5000).contains(&f)
            || (kind.listing_fee_bps.is_some() && Some(f) != kind.listing_fee_bps)
        {
            return Err(event_fee_text(kind));
        }
    }
    Ok(fee)
}

/// games never pick a fee; the event creator locked it at publish.
pub fn event_fee_text(kind: &Kind) -> String {
    match kind.listing_fee_bps {
        Some(f) => format!("The fee of this event is {}% (set by the event creator at publish); a game cannot choose another fee.", f as f64 / 100.0),
        None => "The fee is 1% to 2% (100 to 200 basis points).".into(),
    }
}

// ── Storage ────────────────────────────────────────────────────────────────────

pub(crate) const DDL: &str = "CREATE TABLE IF NOT EXISTS app.event_template_instances (
    seq bigint GENERATED ALWAYS AS IDENTITY,
    kind text NOT NULL,
    template_hash text NOT NULL,
    genesis_tx_id text NOT NULL,
    outpoint_index integer NOT NULL,
    covenant_id text NOT NULL,
    redeem_hex text NOT NULL,
    value_sompi bigint NOT NULL,
    fee_bps integer,
    ctor_json text,
    registered_at bigint NOT NULL DEFAULT EXTRACT(epoch FROM now())::bigint,
    last_tx_id text,
    last_index integer,
    last_redeem_hex text,
    last_value_sompi bigint,
    last_observed_at bigint,
    PRIMARY KEY (genesis_tx_id, outpoint_index)
);
CREATE UNIQUE INDEX IF NOT EXISTS event_template_instances_cid ON app.event_template_instances (covenant_id);
CREATE INDEX IF NOT EXISTS event_template_instances_kind ON app.event_template_instances (kind, seq DESC);
CREATE TABLE IF NOT EXISTS app.event_template_receipts (
    id bigint GENERATED ALWAYS AS IDENTITY,
    kind text NOT NULL,
    covenant_id text NOT NULL,
    tx_id text NOT NULL,
    outpoint_index integer NOT NULL,
    redeem_hex text NOT NULL,
    value_sompi bigint NOT NULL,
    created_at bigint NOT NULL DEFAULT EXTRACT(epoch FROM now())::bigint,
    PRIMARY KEY (tx_id, outpoint_index)
);
CREATE INDEX IF NOT EXISTS event_template_receipts_cid ON app.event_template_receipts (kind, covenant_id, id);";

static READY: tokio::sync::OnceCell<()> = tokio::sync::OnceCell::const_new();

pub(crate) async fn ensure_store(db: &Db) -> Result<(), String> {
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

// ── Listing ────────────────────────────────────────────────────────────────────

type Reply = (StatusCode, Json<Value>);

/// the built-in create paths are retired. Every new event is creator code
/// built and deployed in Studio. Routes that settle, refund, claim or observe coins that already
/// exist stay on, so nobody's KAS is stuck.
pub const RETIRE_CREATE: bool = true;
pub const RETIRED_MSG: &str = "This built-in route is retired. New events are built in Studio; coins that already exist can still settle, refund and claim.";
pub fn retired() -> (StatusCode, Json<Value>) {
    (
        StatusCode::GONE,
        Json(json!({ "success": false, "ok": false, "error": "retired", "message": RETIRED_MSG })),
    )
}

fn fail(status: StatusCode, msg: impl Into<String>) -> Reply {
    (
        status,
        Json(json!({ "success": false, "error": msg.into() })),
    )
}

/// A same site path ("/studio/c/<id>"): one leading slash, no scheme, no host, plain characters.
pub fn same_site_path(raw: &str) -> Option<String> {
    let p = raw.trim();
    let ok = p.len() > 1
        && p.len() <= 200
        && p.starts_with('/')
        && !p.starts_with("//")
        && p.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/-_.?=&".contains(&b))
        && !p.contains("..");
    ok.then(|| p.to_string())
}

fn kind_summary(k: &Kind) -> Value {
    json!({
        "kind": k.kind,
        "listed": k.listed,
        "listed_note": k.listed_note,
        "moved_to": k.moved_to,
        "title": k.title,
        "contract": k.contract,
        "template_hash": k.shared.as_ref().map(|t| t.template_hash.clone()),
        "per_instance_template": k.shared.is_none(),
        "fee": k.fee_default_bps.map(|d| json!({"default_bps": k.listing_fee_bps.unwrap_or(d), "min_bps": k.fee_range.0, "max_bps": k.fee_range.1, "fixed_bps": k.listing_fee_bps,
            "event_vault_hash_hex": k.listing_vault.map(hex::encode), "set_by": if k.listing_fee_bps.is_some() { "the event creator at publish" } else { "the creator" }})),
        "join_entry": k.join_entry,
        "move_entries": k.move_entries,
        "state_fields": k.fields.iter().map(|(n, _)| n.clone()).collect::<Vec<_>>(),
        "create_params": if k.shared.is_some() { json!(k.fields.iter().map(|(n, _)| n.clone()).collect::<Vec<_>>()) }
                         else { json!(k.ctor_params.iter().map(|(n, t)| json!({"name": n, "type": t})).collect::<Vec<_>>()) },
    })
}

#[derive(Clone, Debug)]
pub struct InstanceRow {
    pub seq: i64,
    pub kind: String,
    pub template_hash: String,
    pub gtx: String,
    pub gidx: i32,
    pub cid: String,
    pub redeem_hex: String,
    pub value: i64,
    pub fee_bps: Option<i32>,
    pub ltx: Option<String>,
    pub lidx: Option<i32>,
    pub lredeem: Option<String>,
    pub lvalue: Option<i64>,
}

/// Place one instance: waiting, active, or None (spent and nothing later recorded, or ended).
pub fn place(
    kind: &Kind,
    row: &InstanceRow,
    unspent: Option<bool>,
) -> Option<(&'static str, Value)> {
    if row.kind != kind.kind {
        return None;
    }
    let redeem_hex = row
        .lredeem
        .clone()
        .unwrap_or_else(|| row.redeem_hex.clone());
    let redeem = hex::decode(&redeem_hex).ok()?;
    let current = kind;
    let kind = kind.version(&redeem);
    let (_, st, _) = split(kind, &redeem)?;
    let state = state_json(&kind.fields, &st)?;
    if unspent == Some(false) || !crate::covex_games::vault_ok(&kind.kind, &state) {
        return None;
    }
    let phase = state.get("phase").and_then(Value::as_i64).unwrap_or(0);
    let bucket = if kind.waiting_phases.contains(&phase) {
        "waiting"
    } else if kind.active_phases.contains(&phase) {
        "active"
    } else {
        // Phase 2: a finished game whose coin is still unspent stays
        // listed so its payout (Claim, Return, pay) stays reachable. A spent end coin is gone above.
        "finished"
    };
    let fee = state
        .get("fee_bps")
        .and_then(Value::as_i64)
        .or(row.fee_bps.map(|f| f as i64));
    Some((
        bucket,
        json!({
            "kind": kind.kind,
            "covenant_id": row.cid,
            "template_hash": row.template_hash,
            "genesis_tx_id": row.gtx,
            "genesis_outpoint_index": row.gidx,
            "current_coin": {
                "tx_id": row.ltx.clone().unwrap_or_else(|| row.gtx.clone()),
                "index": row.lidx.unwrap_or(row.gidx),
                "value_sompi": row.lvalue.unwrap_or(row.value),
                "unspent": unspent,
                "address": ct::p2sh_address(&redeem),
            },
            "phase": phase,
            "fee_bps": fee,
            "state": state,
            "redeem_hex": redeem_hex,
            "cursor": row.seq,
            "legacy": kind.is_legacy_of(current),
        }),
    ))
}

/// The stored constructor args (ctor_params order, each {kind, value, data}) as name to value.
pub fn ctor_values(kind: &Kind, ctor: &Value) -> Value {
    let mut out = Map::new();
    if let Some(list) = ctor.as_array() {
        for ((name, _), a) in kind.ctor_params.iter().zip(list.iter()) {
            out.insert(
                name.clone(),
                a.get("value")
                    .or_else(|| a.get("data"))
                    .cloned()
                    .unwrap_or(Value::Null),
            );
        }
    }
    Value::Object(out)
}

async fn instances_of(
    db: &Db,
    chain: &dyn ChessChain,
    kind: &Kind,
) -> Result<(Vec<Value>, Vec<Value>, Vec<Value>), String> {
    ensure_store(db).await?;
    let rows = sqlx::query_as::<_, (i64, String, String, String, i32, String, String, i64, Option<i32>, Option<String>, Option<i32>, Option<String>, Option<i64>, Option<String>)>(
        "SELECT seq, kind, template_hash, genesis_tx_id, outpoint_index, covenant_id, redeem_hex, value_sompi, fee_bps,
                last_tx_id, last_index, last_redeem_hex, last_value_sompi, ctor_json
           FROM app.event_template_instances WHERE kind = $1 ORDER BY seq DESC LIMIT $2",
    )
    .bind(&kind.kind)
    .bind(LIST_MAX)
    .fetch_all(db)
    .await
    .map_err(|e| e.to_string())?;
    let receipt_rows: Vec<(String, String, i32, String, i64)> = if kind.receipt.is_some()
        && !rows.is_empty()
    {
        sqlx::query_as("SELECT covenant_id, tx_id, outpoint_index, redeem_hex, value_sompi FROM app.event_template_receipts WHERE kind = $1 ORDER BY id ASC LIMIT 500")
            .bind(&kind.kind)
            .fetch_all(db)
            .await
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    let mut receipts_by_cid: std::collections::HashMap<String, Vec<Value>> =
        std::collections::HashMap::new();
    for (rcid, rtx, ridx, rhex, rval) in receipt_rows {
        let Ok(rb) = hex::decode(&rhex) else { continue };
        let Ok(list) = chain.utxos(&ct::p2sh_address(&rb)).await else {
            continue;
        };
        if list
            .iter()
            .any(|u| u.tx_id == rtx && u.index == ridx as u32 && u.amount == rval as u64)
        {
            receipts_by_cid.entry(rcid).or_default().push(json!({
                "tx_id": rtx,
                "index": ridx,
                "value_sompi": rval,
                "redeem_hex": rhex,
            }));
        }
    }
    let (mut waiting, mut active, mut finished) = (Vec::new(), Vec::new(), Vec::new());
    for r in rows {
        let row = InstanceRow {
            seq: r.0,
            kind: r.1,
            template_hash: r.2,
            gtx: r.3,
            gidx: r.4,
            cid: r.5,
            redeem_hex: r.6,
            value: r.7,
            fee_bps: r.8,
            ltx: r.9,
            lidx: r.10,
            lredeem: r.11,
            lvalue: r.12,
        };
        let redeem =
            hex::decode(row.lredeem.as_deref().unwrap_or(&row.redeem_hex)).unwrap_or_default();
        let (tx, idx, val) = (
            row.ltx.clone().unwrap_or(row.gtx.clone()),
            row.lidx.unwrap_or(row.gidx) as u32,
            row.lvalue.unwrap_or(row.value) as u64,
        );
        let unspent = match chain.utxos(&ct::p2sh_address(&redeem)).await {
            Ok(list) => Some(
                list.iter()
                    .any(|u| u.tx_id == tx && u.index == idx && u.amount == val),
            ),
            Err(_) => None,
        };
        if let Some((bucket, mut v)) = place(kind, &row, unspent) {
            // The recorded constructor values by name, so a page can
            // build every step (lock_time, next state, payout outputs) without asking again.
            if let Some(c) =
                r.13.as_deref()
                    .and_then(|c| serde_json::from_str::<Value>(c).ok())
            {
                v["ctor_values"] = ctor_values(kind, &c);
            }
            if kind.receipt.is_some() {
                v["receipts"] = json!(receipts_by_cid.get(&row.cid).cloned().unwrap_or_default());
            }
            match bucket {
                "waiting" => waiting.push(v),
                "active" => active.push(v),
                _ => finished.push(v),
            }
        }
    }
    Ok((active, waiting, finished))
}

async fn chess_entries(db: &Db, chain: &dyn ChessChain) -> Vec<Value> {
    let Ok(reg) = ct::load_registry() else {
        return vec![];
    };
    let mut out = Vec::new();
    for t in &reg.tables {
        let (status, Json(body)) = ct::list_games(
            db,
            chain,
            t,
            &ct::GamesQuery {
                cursor: None,
                limit: Some(LIST_MAX),
                live_check: Some(true),
            },
        )
        .await;
        let games = body
            .get("games")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let pick = |s: &str| {
            games
                .iter()
                .filter(|g| g["status"] == json!(s))
                .cloned()
                .collect::<Vec<_>>()
        };
        let fee = t.fee.as_ref();
        out.push(json!({
            "kind": "chess",
            "title": t.name,
            "contract": "ChessOpen",
            "template_hash": t.template_hash,
            "per_instance_template": false,
            "listed": t.listed,
            "listed_note": t.raw.get("listed_note"),
            "clock_initial_daa": t.clock_initial,
            "fee": fee.map(|f| json!({"default_bps": f.default_bps, "min_bps": if t.seat { 100 } else { 0 }, "max_bps": if t.seat { 200 } else { 5000 }, "cap_sompi": ct::FEE_CAP_SOMPI, "owner_key_set": f.owner_pk.is_some(),
                "fixed_bps": t.raw.pointer("/fee/listing/fee_bps"), "event_vault_hash_hex": t.raw.pointer("/fee/listing/vault_hash_hex"),
                "set_by": if t.raw.pointer("/fee/listing").is_some() { "the event creator at publish" } else { "the creator" }})),
            "join_entry": "join",
            "create": create_state_chess(t),
            "instances": { "active": pick("live"), "waiting": pick("waiting"),
                           "finished": pick("ended").into_iter().filter(|g| g["current_coin"]["unspent"] == json!(true)).collect::<Vec<_>>() },
        }));
        if let Some(last) = out.last_mut() {
            if status != StatusCode::OK || !body["games"].is_array() {
                last["instances_error"] =
                    json!("Chess games are temporarily unavailable. Try again shortly.");
            }
            stamp_template_tvl(last);
        }
    }
    out
}

/// A verified spent output contributes zero. An unavailable observation,
/// contradictory duplicate or incomplete amount invalidates the subtotal.
pub(crate) fn locked_sompi<'a>(rows: impl IntoIterator<Item = &'a Value>) -> Option<u64> {
    let mut total = 0u64;
    let mut seen = std::collections::HashMap::new();
    for row in rows {
        let coin = row.get("current_coin")?;
        let amount = match coin["unspent"].as_bool()? {
            false => 0,
            true => coin["value_sompi"].as_u64().filter(|n| *n != 0)?,
        };
        // Older rows can lack a reference. A partial reference is never
        // enough to infer index zero or to merge two different outputs.
        if coin.get("tx_id").is_some() || coin.get("index").is_some() {
            let tx = coin["tx_id"].as_str().filter(|id| is_hex32(id))?;
            let index = u32::try_from(coin["index"].as_u64()?).ok()?;
            if let Some(prior) = seen.insert((tx.to_ascii_lowercase(), index), amount) {
                if prior != amount {
                    return None;
                }
                continue;
            }
        }
        total = total.checked_add(amount)?;
    }
    Some(total)
}

pub(crate) fn stamp_tvl(row: &mut Value, verified: Option<u64>) {
    row["tvl_sompi"] = verified.map_or(Value::Null, |n| {
        if n > 9_007_199_254_740_991 {
            json!(n.to_string())
        } else {
            json!(n)
        }
    });
    // At 2^26 KAS adjacent doubles are more than one sompi apart,
    // even while the integer sompi amount itself remains safe in JS.
    const UNIT: u64 = 100_000_000;
    row["tvl_kas"] = verified.map_or(Value::Null, |n| {
        if n >= (1 << 26) * UNIT {
            json!(format!("{}.{:08}", n / UNIT, n % UNIT))
        } else {
            json!(n as f64 / UNIT as f64)
        }
    });
}

fn live_instances_tvl_sompi(instances: &Value) -> Option<u64> {
    let active = instances["active"].as_array()?;
    let waiting = instances["waiting"].as_array()?;
    locked_sompi(active.iter().chain(waiting))
}

fn stamp_template_tvl(s: &mut Value) {
    let amount = if s["instances_error"].is_null() {
        live_instances_tvl_sompi(&s["instances"])
    } else {
        None
    };
    stamp_tvl(s, amount);
}

fn create_state_chess(t: &ct::Table) -> Value {
    if RETIRE_CREATE {
        return json!({"open": false, "route": Value::Null, "retired": true, "reason": RETIRED_MSG});
    }
    match &t.fee {
        Some(f) if f.owner_pk.is_none() => {
            json!({"open": false, "reason": "The operator has not set the fee owner key of this table yet."})
        }
        _ if !t.listed => {
            json!({"open": false, "reason": "This table opens to the site after the mainnet go live tests and the owner sign off."})
        }
        _ => {
            json!({"open": true, "route": format!("/chess/table/{}/prepare-open", t.template_hash)})
        }
    }
}

async fn all_templates(
    db: &Db,
    chain: &dyn ChessChain,
    only: Option<&str>,
    daa: Option<u64>,
) -> Reply {
    let reg = load_registry();
    let mut out = Vec::new();
    if only.map(|k| k == "chess").unwrap_or(true) {
        out.extend(chess_entries(db, chain).await);
    }
    if let Ok(reg) = &reg {
        for k in reg
            .kinds
            .iter()
            .filter(|k| only.map(|o| o == k.kind).unwrap_or(true))
        {
            let mut s = kind_summary(k);
            match instances_of(db, chain, k).await {
                Ok((active, waiting, finished)) => {
                    s["instances"] =
                        json!({"active": active, "waiting": waiting, "finished": finished})
                }
                Err(_) => {
                    s["instances"] = json!({"active": [], "waiting": [], "finished": []});
                    s["instances_error"] =
                        json!("Event instances are temporarily unavailable. Try again shortly.");
                }
            }
            stamp_template_tvl(&mut s);
            s["create"] = if RETIRE_CREATE {
                json!({"open": false, "fee_open": false, "route": Value::Null, "retired": true, "reason": RETIRED_MSG})
            } else if k.create_closed {
                json!({"open": false, "fee_open": false, "route": Value::Null,
                       "reason": "Batch v5: no new instances of this kind. Open ones finish and stay claimable."})
            } else if k.shared.is_some()
                && k.fields.iter().any(|(n, _)| n == "owner_pk")
                && k.fee_owner_pk.is_none()
                && k.listing_vault.is_none()
            {
                json!({"open": true, "fee_open": false, "route": format!("/events/templates/{}/prepare-create", k.kind),
                       "reason": "The operator has not set the fee owner key yet, so a match opens with a 0 percent fee only."})
            } else {
                json!({"open": true, "fee_open": true, "route": format!("/events/templates/{}/prepare-create", k.kind)})
            };
            // a game's owner_pk is the event fee vault hash (the backend sets it anyway).
            s["fee_owner_pk"] = json!(k.listing_vault.or(k.fee_owner_pk).map(hex::encode));
            if k.kind == "guess_pips" {
                s["gas_reserve_sompi"] = json!(GUESS_PIPS_GAS);
            }
            if k.kind == "raffle" {
                s["gas_reserve_sompi"] = json!(RAFFLE_GAS); // RAFFLE
                s["receipt_value_sompi"] = json!(RECEIPT_VALUE_SOMPI);
                s["max_buy"] = json!(RAFFLE_MAX_BUY);
            }
            if k.shared.is_none() {
                s["public_ctor"] = json!(k.public_ctor);
                s["pinned"] = json!(k
                    .ctor_params
                    .iter()
                    .zip(k.pin_ctor.iter())
                    .filter(|((n, _), _)| !k.public_ctor.contains(n)
                        && n.as_str() != "init_receipt_template")
                    .map(|((n, _), v)| (
                        n.clone(),
                        v.get("value")
                            .cloned()
                            .map(|x| if let Some(a) = x.as_array() {
                                json!(hex::encode(
                                    a.iter()
                                        .filter_map(|b| b.as_u64().map(|y| y as u8))
                                        .collect::<Vec<u8>>()
                                ))
                            } else {
                                x
                            })
                            .unwrap_or(Value::Null)
                    ))
                    .collect::<Map<String, Value>>());
            }
            out.push(s);
        }
    }
    if out.is_empty() && only.is_some() {
        return fail(
            StatusCode::NOT_FOUND,
            "No template of that kind is installed here.",
        );
    }
    (
        StatusCode::OK,
        Json(json!({
            "success": true,
            "rule": "Only coins the node shows unspent, with a covenant id, recorded through the instance route. No invented rows.",
            "registry_error": reg.err(),
            "virtual_daa_score": daa,
            "templates": out,
        })),
    )
}

const TEMPLATES_LIST_CACHE_SECS: u64 = 15;

struct TemplatesListCache {
    at: std::time::Instant,
    body: Value,
}

static TEMPLATES_LIST_CACHE: std::sync::Mutex<Option<TemplatesListCache>> =
    std::sync::Mutex::new(None);

// Neither public consumer may reuse an outage as a measured total.
// Also drop a previously good snapshot after a failed direct kind read.
fn complete_templates(body: &Value) -> bool {
    body["registry_error"].is_null()
        && body["templates"].as_array().is_some_and(|templates| {
            templates
                .iter()
                .all(|t| t["instances_error"].is_null() && !t["tvl_sompi"].is_null())
        })
}

fn cached_templates(db: &Db) -> Option<Value> {
    let mut slot = TEMPLATES_LIST_CACHE.lock().ok()?;
    if db.is_closed() {
        *slot = None;
        return None;
    }
    let item = slot.as_ref()?;
    (item.at.elapsed().as_secs() < TEMPLATES_LIST_CACHE_SECS).then(|| item.body.clone())
}

fn remember_templates(body: &Value, full_list: bool) {
    if let Ok(mut slot) = TEMPLATES_LIST_CACHE.lock() {
        if !complete_templates(body) {
            *slot = None;
        } else if full_list {
            *slot = Some(TemplatesListCache {
                at: std::time::Instant::now(),
                body: body.clone(),
            });
        }
    }
}

/// Shared 15s cache of GET /events/templates so listing TVL can reuse the same instance walk.
pub(crate) async fn cached_template_list(
    db: &Db,
    chain: &dyn ChessChain,
    daa: Option<u64>,
) -> Vec<Value> {
    let mut body = if let Some(value) = cached_templates(db) {
        value
    } else {
        let (s, Json(value)) = all_templates(db, chain, None, daa).await;
        if s != StatusCode::OK {
            return Vec::new();
        }
        remember_templates(&value, true);
        value
    };
    body["templates"]
        .as_array_mut()
        .map(std::mem::take)
        .unwrap_or_default()
}

async fn list_handler(
    Extension(db): Extension<Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
) -> impl IntoResponse {
    if let Some(body) = cached_templates(&db) {
        return (
            StatusCode::OK,
            [(header::CACHE_CONTROL, "no-store")],
            Json(body),
        );
    }
    let daa = client
        .get_block_dag_info()
        .await
        .ok()
        .map(|d| d.virtual_daa_score);
    let (s, j) = all_templates(&db, &NodeChain(client), None, daa).await;
    if s == StatusCode::OK {
        remember_templates(&j.0, true);
    }
    (s, [(header::CACHE_CONTROL, "no-store")], j)
}

async fn one_handler(
    Extension(db): Extension<Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(kind): Path<String>,
) -> impl IntoResponse {
    let daa = client
        .get_block_dag_info()
        .await
        .ok()
        .map(|d| d.virtual_daa_score);
    let (s, j) = all_templates(&db, &NodeChain(client), Some(kind.as_str()), daa).await;
    if s == StatusCode::OK {
        remember_templates(&j.0, false);
    }
    (s, [(header::CACHE_CONTROL, "no-store")], j)
}

// ── Create ─────────────────────────────────────────────────────────────────────

#[derive(Deserialize, Debug, Clone, Default)]
pub struct CreateRequest {
    /// Shared template kinds (tic_match): the full starting state by field name.
    #[serde(default)]
    pub state: Map<String, Value>,
    /// Per instance kinds: constructor values by name; others keep the pinned value.
    #[serde(default)]
    pub ctor: Map<String, Value>,
    /// Optional funding coin; with it the reply carries the unsigned v1 genesis plan.
    #[serde(default)]
    pub funding: Option<FundingIn>,
    /// v8: the event (listing) the game is created in; the house event of the kind when absent.
    #[serde(default)]
    pub listing_id_hex: Option<String>,
}

#[derive(Deserialize, Debug, Clone)]
pub struct FundingIn {
    pub outpoint_hex: String,
    #[serde(default)]
    pub outpoint_index: u32,
    pub input_amount: u64,
    pub stake_sompi: u64,
    #[serde(default)]
    pub change_sompi: u64,
    pub spender_script_hex: String,
    #[serde(default)]
    pub block_daa_score: Option<u64>,
}

/// a shared kind with an owner_pk field opens only with a 1% to 2% fee and the
/// creator's own key (or a Covex house fee key) as the fee owner.
pub fn fee_owner_rule(kind: &Kind, req: &CreateRequest) -> Result<(), String> {
    if !kind.fields.iter().any(|(n, _)| n == "owner_pk") {
        return Ok(());
    }
    let fee = req.state.get("fee_bps").and_then(int_of).unwrap_or(-1);
    let owner = req
        .state
        .get("owner_pk")
        .and_then(|v| hex_of_len(v, 32))
        .ok_or("owner_pk (the event fee vault) is needed.")?;
    if let (Some(v), Some(f)) = (kind.listing_vault, kind.listing_fee_bps) {
        // the fee is the event fee and owner_pk is the event fee vault hash.
        if fee != f {
            return Err(event_fee_text(kind));
        }
        if owner != v.to_vec() {
            return Err("owner_pk must be this event's fee vault (every game of an event pays its one vault).".into());
        }
        return Ok(());
    }
    // A registry without an event fee vault (older registries): the rule.
    if !(100..=200).contains(&fee) {
        return Err("The fee is 1% to 2% (100 to 200 basis points), fixed at create.".into());
    }
    if secp256k1::XOnlyPublicKey::from_slice(&owner).is_err() {
        return Err("owner_pk is not a valid x only public key.".into());
    }
    let creator = ["x_pk", "creator_pk", "p1_pk"]
        .iter()
        .find_map(|f| req.state.get(*f).and_then(|v| hex_of_len(v, 32)));
    let oh = hex::encode(&owner);
    if creator.as_deref() != Some(&owner[..])
        && !crate::covex_games::HOUSE_FEE_OWNERS.contains(&oh.as_str())
    {
        return Err("owner_pk must be the creator's own key (or a Covex house fee key).".into());
    }
    Ok(())
}

#[cfg(test)]
thread_local! { pub static SKIP_FEE_OWNER_RULE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) }; }

pub type Creation = (Vec<u8>, Map<String, Value>, Option<i64>, Option<Value>);

pub fn build_create(kind: &Kind, req: &CreateRequest) -> Result<Creation, String> {
    match &kind.shared {
        Some(t) => {
            if !req.ctor.is_empty() {
                return Err("This event takes its starting values as state.".into());
            }
            // site compatibility: a page that still names the old operator key as fee
            // owner gets the creator's own key instead (the fee belongs to the creator now).
            let mut req2 = req.clone();
            // a game of an event pays the event's own fee vault at the event fee,
            // whatever key or fee an older page sends.
            if kind.fields.iter().any(|(n, _)| n == "owner_pk") {
                if let (Some(v), Some(f)) = (kind.listing_vault, kind.listing_fee_bps) {
                    req2.state.insert("owner_pk".into(), json!(hex::encode(v)));
                    if req2.state.get("fee_bps").is_none() {
                        req2.state.insert("fee_bps".into(), json!(f));
                    }
                } else if let (Some(op), Some(x)) =
                    (kind.fee_owner_pk, req.state.get("x_pk").cloned())
                {
                    // Older registries: the old operator key becomes the creator's own key.
                    if req
                        .state
                        .get("owner_pk")
                        .and_then(|v| hex_of_len(v, 32))
                        .as_deref()
                        == Some(&op[..])
                    {
                        req2.state.insert("owner_pk".into(), x);
                    }
                }
            }
            let req = &req2;
            let st = encode_state(&kind.fields, &req.state)?;
            if kind.fields.iter().any(|(n, _)| n == "commit") {
                // Batch v5 seat: a fresh commit, no salt yet, and the waiting phase.
                let z = "00".repeat(32);
                let g = |k: &str| {
                    req.state
                        .get(k)
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_ascii_lowercase()
                };
                if g("commit").len() != 64 || g("commit") == z {
                    return Err("Send state.commit: blake2b of a fresh 32 byte secret your page keeps until reveal (the first mover is drawn on chain).".into());
                }
                if g("salt") != z || req.state.get("phase").and_then(int_of) != Some(0) {
                    return Err(
                        "A new game starts in phase 0 with a zero salt (the joiner adds it)."
                            .into(),
                    );
                }
            }
            #[cfg(test)]
            let skip = SKIP_FEE_OWNER_RULE.with(|c| c.get());
            #[cfg(not(test))]
            let skip = false;
            if !skip {
                fee_owner_rule(kind, req)?;
            }
            let mut r = t.prefix.clone();
            r.extend_from_slice(&st);
            r.extend_from_slice(&t.suffix);
            let fee = check_fee(kind, &req.state, None)?;
            if !crate::covex_games::vault_ok(&kind.kind, &req.state) {
                return Err("fee_vault must be the Covex fee vault of this event.".into());
            }
            let back = split(kind, &r)
                .and_then(|(_, s, _)| state_json(&kind.fields, &s))
                .ok_or("The state did not round trip.")?;
            Ok((r, back, fee, None))
        }
        None => {
            if !req.state.is_empty() {
                return Err("This event takes its values as constructor values.".into());
            }
            for key in ["fee_bps", "init_fee_bps"] {
                if let Some(f) = req.ctor.get(key).and_then(int_of) {
                    if !(kind.fee_range.0..=kind.fee_range.1).contains(&f)
                        || (kind.listing_fee_bps.is_some() && Some(f) != kind.listing_fee_bps)
                    {
                        return Err(event_fee_text(kind));
                    }
                }
            }
            if kind.kind == "guess_pips" {
                let g = |k: &str| req.ctor.get(k).and_then(int_of).unwrap_or(-1);
                if g("init_pool") < 1 {
                    return Err("A guess pool starts seeded: init_pool of at least 1 unit (0.01 KAS); the genesis holds exactly init_pool x 0.01 KAS.".into());
                }
                if !(100..=10_000_000).contains(&g("stake")) {
                    return Err(
                        "The pool stake is 100 to 10,000,000 units (1 to 100,000 KAS).".into(),
                    );
                }
                if g("close_daa").checked_add(864_000) != Some(g("attest_daa"))
                    || g("refund_daa") <= g("attest_daa")
                    || g("finalize_daa") <= g("attest_daa")
                    || g("pay_daa") <= g("finalize_daa")
                {
                    return Err("Times: attest_daa = close_daa + 864000 (one day), refund_daa and finalize_daa after attest_daa, pay_daa after finalize_daa.".into());
                }
                if !(1..=86_400).contains(&g("resolve_window")) {
                    return Err("resolve_window is 1 to 86400 seconds.".into());
                }
            }
            if kind.kind == "raffle" {
                // RAFFLE the event fee (locked at publish, paid to the event vault by sweep),
                // times in order, a real commit, the step reserve as genesis.
                let g = |k: &str| req.ctor.get(k).and_then(int_of).unwrap_or(-1);
                if Some(g("fee_bps")) != kind.listing_fee_bps.or(Some(200)) {
                    return Err(event_fee_text(kind));
                }
                if !(100_000_000..=10_000_000_000_000).contains(&g("ticket")) {
                    return Err("A ticket is 1 to 100,000 KAS (ticket in sompi).".into());
                }
                if g("close_daa") < 1
                    || g("attest_daa") < g("close_daa")
                    || g("finalize_daa") <= g("attest_daa")
                    || g("reveal_daa") <= g("finalize_daa")
                    || g("refund_daa") <= g("attest_daa")
                {
                    return Err("Times: attest_daa at or after close_daa, finalize_daa after attest_daa, reveal_daa after finalize_daa, refund_daa after attest_daa.".into());
                }
                if !(1..=864_000).contains(&g("resolve_window")) || g("resolve_ts") < 1 {
                    return Err(
                        "resolve_ts is a unix time and resolve_window 1 to 864000 seconds.".into(),
                    );
                }
                let c = req.ctor.get("commit").and_then(|v| hex_of_len(v, 32)).ok_or("Set commit to the BLAKE2b-256 hash of the creator's fresh 32-byte secret. Reveal the secret only after the signed price round.")?;
                if c.iter().all(|b| *b == 0) {
                    return Err("commit must be blake2b of a fresh secret.".into());
                }
                if let Some(f) = &req.funding {
                    if f.stake_sompi != RAFFLE_GAS {
                        return Err(format!("The raffle genesis holds exactly the {RAFFLE_GAS} sompi step reserve (keyless seal, propose, finalize and reveal pay their network fee from it; what is left goes to the event fee vault with the fee)."));
                    }
                }
            }
            if kind.kind == "guess_cent" || kind.kind == "guess_pips" {
                let pool = req.ctor.get("init_pool").and_then(int_of).unwrap_or(0);
                if pool < 1 {
                    return Err("A guess to the cent starts with a seeded pool: init_pool of at least 1 unit (0.01 KAS). The genesis holds exactly init_pool x 0.01 KAS.".into());
                }
                let gas = if kind.kind == "guess_pips" {
                    GUESS_PIPS_GAS
                } else {
                    0
                };
                let want = deposit_value(gas, pool, EVENT_UNIT as i64)?;
                if want > MAX_SOMPI {
                    return Err("The genesis deposit value exceeds the monetary range.".into());
                }
                if let Some(f) = &req.funding {
                    if f.stake_sompi != want {
                        return Err(if gas > 0 {
                            format!("The genesis must hold init_pool x 0.01 KAS plus the 0.2 KAS step reserve = {want} sompi (keyless steps pay their network fee from the reserve; what is left goes to the winner, or back with the seed).")
                        } else {
                            format!("The genesis must hold exactly init_pool x 0.01 KAS = {want} sompi.")
                        });
                    }
                }
            }
            let (r, ctor, _) = compile_event(kind, &req.ctor)?;
            let fee = check_fee(kind, &Map::new(), Some(&ctor))?;
            let back = split(kind, &r)
                .and_then(|(_, s, _)| state_json(&kind.fields, &s))
                .ok_or("The compiled state did not decode.")?;
            Ok((r, back, fee, Some(ctor)))
        }
    }
}

/// v8: a kind as seen by one event (listing): its fee vault and fee replace the house ones,
/// including the pinned init_fee_vault / fee_bps constructor values of per instance kinds.
pub fn kind_for_listing(k: &Kind, l: &crate::covex_games::Listing) -> Kind {
    let mut k = k.clone();
    k.listing_vault = Some(l.vault.hash);
    k.listing_fee_bps = Some(l.fee_bps);
    let names: Vec<String> = k.ctor_params.iter().map(|(n, _)| n.clone()).collect();
    for (n, p) in names.iter().zip(k.pin_ctor.iter_mut()) {
        if n == "init_fee_vault" {
            let d: Vec<Value> = l.vault.hash.iter().map(|b| json!(b)).collect();
            *p = json!({"kind": "bytes", "value": d.clone(), "data": d});
        } else if n == "fee_bps" || n == "init_fee_bps" {
            *p = json!({"kind": "int", "value": l.fee_bps, "data": l.fee_bps});
        }
    }
    k
}

/// v8: the event (listing) a game belongs to. Shared kinds name their fee vault in the state
/// (owner_pk or fee_vault); per instance kinds by the listing id the page sends (house default).
pub fn listing_of_game(
    kind: &Kind,
    redeem: &[u8],
    lid: Option<&str>,
) -> Option<crate::covex_games::Listing> {
    if kind.shared.is_some() {
        let (_, st, _) = split(kind, redeem)?;
        let state = state_json(&kind.fields, &st)?;
        let v = ["fee_vault", "owner_pk"]
            .iter()
            .find_map(|f| state.get(*f).and_then(Value::as_str).map(str::to_string))?;
        return crate::event_listings::listing_by_vault(&kind.kind, &v);
    }
    crate::event_listings::listing_for(&kind.kind, lid)
}

async fn create_handler(
    Extension(db): Extension<Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(kind): Path<String>,
    Json(req): Json<CreateRequest>,
) -> Reply {
    if RETIRE_CREATE {
        let _ = (&db, &client, &kind, &req);
        return retired();
    }
    let reg = match load_registry() {
        Ok(r) => r,
        Err(e) => return fail(StatusCode::SERVICE_UNAVAILABLE, e),
    };
    let Some(k) = reg.kind(&kind).cloned() else {
        return fail(
            StatusCode::NOT_FOUND,
            "No template of that kind is installed here.",
        );
    };
    let listing = crate::event_listings::listing_for(&k.kind, req.listing_id_hex.as_deref());
    if req.listing_id_hex.is_some() && listing.is_none() {
        return fail(
            StatusCode::NOT_FOUND,
            "No open event of this kind has that listing id.",
        );
    }
    let k = match &listing {
        Some(l) => kind_for_listing(&k, l),
        None => k,
    };
    let mut listing_spawn = match &listing {
        Some(l) => match crate::event_listings::spawn_for(&db, &NodeChain(client), l).await {
            Ok(v) => v,
            Err(e) => return fail(StatusCode::CONFLICT, e),
        },
        None => Value::Null,
    };
    if k.create_closed {
        return fail(
            StatusCode::GONE,
            "This kind takes no new instances (batch v5). Open ones finish and stay claimable.",
        );
    }
    let req2 = req.clone();
    let k2 = k.clone();
    let built = tokio::task::spawn_blocking(move || build_create(&k2, &req2))
        .await
        .unwrap_or_else(|_| Err("compile task failed".into()));
    let (redeem, state, fee, ctor) = match built {
        Ok(x) => x,
        Err(e) => return fail(StatusCode::BAD_REQUEST, e),
    };
    if let Some(l) = &listing {
        if let Err(e) = crate::event_listings::v9_finish(&mut listing_spawn, l, &redeem) {
            return fail(StatusCode::BAD_REQUEST, e);
        }
    }
    let redeem_hex = hex::encode(&redeem);
    let plan = match req.funding {
        None => Value::Null,
        Some(f) => {
            let plan_req = crate::genesis_plan::GenesisDeployRequest {
                outpoint_hex: f.outpoint_hex,
                outpoint_index: f.outpoint_index,
                input_amount: f.input_amount,
                stake_sompi: f.stake_sompi,
                change_sompi: f.change_sompi,
                lock_time: 0,
                redeem_hex: redeem_hex.clone(),
                spender_script_hex: f.spender_script_hex,
                payload_hex: None,
                block_daa_score: f.block_daa_score,
                pubkey_hex: None,
                signature_hex: None,
            };
            let mut plan = tokio::task::spawn_blocking(move || {
                crate::genesis_plan::prepare_genesis_deploy(&plan_req)
            })
            .await
            .unwrap_or_else(|_| json!({"success": false, "reason": "engine task failed"}));
            crate::toccata_oracle::add_funding_budget(&mut plan);
            plan
        }
    };
    (
        StatusCode::OK,
        Json(json!({
            "success": true,
            "signed": false,
            "submit": false,
            "broadcast": false,
            "kind": k.kind,
            "template_hash": k.shared.as_ref().map(|t| t.template_hash.clone()),
            "redeem_hex": redeem_hex,
            "address": ct::p2sh_address(&redeem),
            "script_public_key_hex": p2sh_spk_hex(&redeem),
            "state": state,
            "fee_bps": fee,
            "ctor": ctor,
            "plan": plan,
            "listing_spawn": listing_spawn,
            "listing_id_hex": listing.as_ref().map(|l| l.listing_id_hex.clone()),
            "next": "The creator's Covex Wallet signs the version 1 genesis plan. After the network accepts it, POST /events/templates/{kind}/instances with the genesis transaction id and this redeem_hex.",
        })),
    )
}

// ── Record instances ───────────────────────────────────────────────────────────

#[derive(Deserialize, Debug, Clone)]
pub struct RecordRequest {
    pub genesis_tx_id: String,
    #[serde(default)]
    pub outpoint_index: u32,
    pub redeem_hex: String,
    pub value_sompi: u64,
    /// Per instance kinds: the constructor values it was compiled with.
    #[serde(default)]
    pub ctor: Map<String, Value>,
    /// v8: the event (listing) the game was created in (per instance kinds; house when absent).
    #[serde(default)]
    pub listing_id_hex: Option<String>,
}

fn is_hex32(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// The redeem must be this kind: the shared code, or an exact pinned compile of the given values.
pub fn verify_kind_redeem(
    kind: &Kind,
    redeem: &[u8],
    ctor: &Map<String, Value>,
) -> Result<(Option<i64>, Option<Value>), String> {
    let (_, st, _) = split(kind, redeem).ok_or("This redeem is not this event.")?;
    let state = state_json(&kind.fields, &st).ok_or("The state does not decode.")?;
    match &kind.shared {
        Some(_) => Ok((check_fee(kind, &state, None)?, None)),
        None => {
            let (r, args, _) = compile_event(kind, ctor)?;
            if r != redeem {
                return Err(
                    "This redeem is not the pinned compile of these constructor values.".into(),
                );
            }
            Ok((check_fee(kind, &Map::new(), Some(&args))?, Some(args)))
        }
    }
}

pub async fn record(db: &Db, chain: &dyn ChessChain, kind: &Kind, req: &RecordRequest) -> Reply {
    let tx = req.genesis_tx_id.trim().to_ascii_lowercase();
    if !is_hex32(&tx) {
        return fail(
            StatusCode::BAD_REQUEST,
            "The genesis transaction id is 32 bytes of hex.",
        );
    }
    let Ok(redeem) = hex::decode(req.redeem_hex.trim()) else {
        return fail(StatusCode::BAD_REQUEST, "The redeem must be hex.");
    };
    // v8: the game's event; a game of an event with a listing coin must have spent it at genesis.
    let listing = listing_of_game(kind, &redeem, req.listing_id_hex.as_deref());
    let kind_l;
    let kind = match &listing {
        Some(l) => {
            kind_l = kind_for_listing(kind, l);
            &kind_l
        }
        None => kind,
    };
    let (k2, r2, c2) = (kind.clone(), redeem.clone(), req.ctor.clone());
    let verified = tokio::task::spawn_blocking(move || verify_kind_redeem(&k2, &r2, &c2))
        .await
        .unwrap_or_else(|_| Err("task failed".into()));
    let (fee, ctor) = match verified {
        Ok(x) => x,
        Err(e) => return fail(StatusCode::BAD_REQUEST, e),
    };
    let (_address, cid) =
        match ct::check_coin(chain, &redeem, &tx, req.outpoint_index, req.value_sompi).await {
            Ok(x) => x,
            Err((s, e)) => return fail(s, e),
        };
    if let Some(l) = listing
        .as_ref()
        .filter(|l| l.listing_cid.is_some() && !l.legacy)
    {
        if !crate::event_listings::spawn_proven(db, chain, l, &tx).await {
            return fail(StatusCode::BAD_REQUEST, "This game's genesis did not spend the event's open listing coin (input 1 and output 1), so it is not a game of this event.");
        }
    }
    if let Err(e) = ensure_store(db).await {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            format!("Instance storage is unavailable: {e}"),
        );
    }
    let th = kind
        .shared
        .as_ref()
        .map(|t| t.template_hash.clone())
        .unwrap_or_else(|| crate::compiler::blake2b256_hex(&redeem));
    let res = sqlx::query(
        "INSERT INTO app.event_template_instances (kind, template_hash, genesis_tx_id, outpoint_index, covenant_id, redeem_hex, value_sompi, fee_bps, ctor_json)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING",
    )
    .bind(&kind.kind)
    .bind(&th)
    .bind(&tx)
    .bind(req.outpoint_index as i32)
    .bind(&cid)
    .bind(hex::encode(&redeem))
    .bind(req.value_sompi as i64)
    .bind(fee.map(|f| f as i32))
    .bind(ctor.map(|c| c.to_string()))
    .execute(db)
    .await;
    match res {
        Ok(_) => (
            StatusCode::OK,
            Json(
                json!({"success": true, "kind": kind.kind, "covenant_id": cid, "genesis_tx_id": tx}),
            ),
        ),
        Err(e) => fail(
            StatusCode::SERVICE_UNAVAILABLE,
            format!("Instance storage is unavailable: {e}"),
        ),
    }
}

async fn record_handler(
    Extension(db): Extension<Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path(kind): Path<String>,
    Json(req): Json<RecordRequest>,
) -> Reply {
    // no new built-in instance is recorded; coins already recorded keep their observe route.
    if RETIRE_CREATE {
        let _ = (&db, &client, &kind, &req);
        return retired();
    }
    let reg = match load_registry() {
        Ok(r) => r,
        Err(e) => return fail(StatusCode::SERVICE_UNAVAILABLE, e),
    };
    let Some(k) = reg.kind(&kind) else {
        return fail(
            StatusCode::NOT_FOUND,
            "No template of that kind is installed here.",
        );
    };
    record(&db, &NodeChain(client), k, &req).await
}

#[derive(Deserialize, Debug, Clone)]
pub struct ObserveRequest {
    pub tx_id: String,
    #[serde(default)]
    pub index: u32,
    pub redeem_hex: String,
    pub value_sompi: u64,
}

pub async fn observe(
    db: &Db,
    chain: &dyn ChessChain,
    kind: &Kind,
    cid: &str,
    req: &ObserveRequest,
) -> Reply {
    let cid = cid.trim().to_ascii_lowercase();
    let tx = req.tx_id.trim().to_ascii_lowercase();
    if !is_hex32(&cid) || !is_hex32(&tx) {
        return fail(StatusCode::BAD_REQUEST, "Ids are 32 bytes of hex.");
    }
    let Ok(redeem) = hex::decode(req.redeem_hex.trim()) else {
        return fail(StatusCode::BAD_REQUEST, "The redeem must be hex.");
    };
    if let Err(e) = ensure_store(db).await {
        return fail(StatusCode::SERVICE_UNAVAILABLE, e);
    }
    let first: Option<(String,)> = sqlx::query_as(
        "SELECT redeem_hex FROM app.event_template_instances WHERE covenant_id = $1 AND kind = $2",
    )
    .bind(&cid)
    .bind(&kind.kind)
    .fetch_optional(db)
    .await
    .unwrap_or(None);
    let Some((first_hex,)) = first else {
        return fail(
            StatusCode::NOT_FOUND,
            "No recorded instance has that covenant id.",
        );
    };
    let first = hex::decode(first_hex).unwrap_or_default();
    let kind = kind.version(&first);
    match (split(kind, &first), split(kind, &redeem)) {
        (Some((p0, _, s0)), Some((p1, _, s1))) if p0 == p1 && s0 == s1 => {}
        _ => {
            return fail(
                StatusCode::BAD_REQUEST,
                "That coin does not carry this instance's code.",
            )
        }
    }
    let (_, id) = match ct::check_coin(chain, &redeem, &tx, req.index, req.value_sompi).await {
        Ok(x) => x,
        Err((s, e)) => return fail(s, e),
    };
    if id != cid {
        return fail(
            StatusCode::CONFLICT,
            "That coin carries another covenant id.",
        );
    }
    let res = sqlx::query(
        "UPDATE app.event_template_instances SET last_tx_id=$2, last_index=$3, last_redeem_hex=$4, last_value_sompi=$5, last_observed_at=$6 WHERE covenant_id=$1",
    )
    .bind(&cid)
    .bind(&tx)
    .bind(req.index as i32)
    .bind(hex::encode(&redeem))
    .bind(req.value_sompi as i64)
    .bind(ct::now())
    .execute(db)
    .await;
    match res {
        Ok(_) => (
            StatusCode::OK,
            Json(json!({"success": true, "covenant_id": cid, "tx_id": tx})),
        ),
        Err(e) => fail(StatusCode::SERVICE_UNAVAILABLE, e.to_string()),
    }
}

async fn observe_handler(
    Extension(db): Extension<Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path((kind, cid)): Path<(String, String)>,
    Json(req): Json<ObserveRequest>,
) -> Reply {
    let reg = match load_registry() {
        Ok(r) => r,
        Err(e) => return fail(StatusCode::SERVICE_UNAVAILABLE, e),
    };
    let Some(k) = reg.kind(&kind) else {
        return fail(
            StatusCode::NOT_FOUND,
            "No template of that kind is installed here.",
        );
    };
    observe(&db, &NodeChain(client), k, &cid, &req).await
}

#[derive(Deserialize, Debug, Clone)]
pub struct ReceiptRequest {
    pub tx_id: String,
    #[serde(default = "default_receipt_index")]
    pub index: u32,
    pub redeem_hex: String,
    #[serde(default)]
    pub value_sompi: Option<u64>,
}
fn default_receipt_index() -> u32 {
    1
}

pub fn receipt_prefix_suffix(
    kind: &Kind,
    event_th: &str,
    instance_redeem: &[u8],
) -> Result<(Vec<u8>, Vec<u8>), String> {
    let receipt = kind
        .receipt
        .as_ref()
        .ok_or("This event uses no receipts.")?;
    let (_, st, _) = split(kind, instance_redeem).ok_or("This coin is not this event.")?;
    let current = state_json(&kind.fields, &st).ok_or("The event state does not decode.")?;
    let mut rctor = receipt.pin_ctor.clone();
    let th_bytes = hex::decode(event_th).map_err(|_| "Bad event template hash.")?;
    let data: Vec<Value> = th_bytes.iter().map(|b| json!(b)).collect();
    rctor[0] = json!({"kind": "bytes", "value": data.clone(), "data": data});
    for p in rctor.iter_mut() {
        if p.get("data").is_none() {
            if let Some(v) = p.get("value").cloned() {
                p["data"] = v;
            }
        }
    }
    let (rpin, rth) = compile_file(
        &receipt.source_file,
        &receipt.source_sha256,
        &Value::Array(rctor.clone()),
    )?;
    if current.get("receipt_template").and_then(Value::as_str) != Some(rth.as_str()) {
        return Err("The event receipt template does not match its receipt contract.".into());
    }
    let mut v = vec![0x08];
    let pin_int = |i: usize| rctor[i].get("value").and_then(Value::as_i64).unwrap_or(0);
    let pin_owner: Vec<u8> = rctor[3]
        .get("value")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|b| b.as_u64().map(|x| x as u8))
                .collect()
        })
        .unwrap_or_default();
    v.extend_from_slice(&ct::script_num8(pin_int(1)).ok_or("choice out of range")?);
    v.push(0x08);
    v.extend_from_slice(&ct::script_num8(pin_int(2)).ok_or("amount out of range")?);
    ct::push(&mut v, &pin_owner);
    if rpin.len() <= 1 + v.len() || rpin[1..1 + v.len()] != v[..] {
        return Err("The receipt contract layout is not recognized.".into());
    }
    Ok((rpin[..1].to_vec(), rpin[1 + v.len()..].to_vec()))
}

pub fn validate_receipt_for_event(
    kind: &Kind,
    event_th: &str,
    instance_redeem: &[u8],
    receipt_redeem: &[u8],
) -> Result<(), String> {
    let (rprefix, rsuffix) = receipt_prefix_suffix(kind, event_th, instance_redeem)?;
    if receipt_redeem.len() != rprefix.len() + 51 + rsuffix.len()
        || !receipt_redeem.starts_with(&rprefix)
        || !receipt_redeem.ends_with(&rsuffix)
    {
        return Err("That receipt does not match this event instance.".into());
    }
    let st = &receipt_redeem[rprefix.len()..rprefix.len() + 51];
    if st[0] != 0x08 || st[9] != 0x08 || st[18] != 0x20 {
        return Err("The receipt state encoding is invalid.".into());
    }
    Ok(())
}

pub async fn record_receipt(
    db: &Db,
    chain: &dyn ChessChain,
    kind: &Kind,
    cid: &str,
    req: &ReceiptRequest,
) -> Reply {
    if kind.receipt.is_none() {
        return fail(StatusCode::BAD_REQUEST, "This event uses no receipts.");
    }
    if let Err(e) = ensure_store(db).await {
        return fail(StatusCode::SERVICE_UNAVAILABLE, e);
    }
    let cid = cid.trim().to_ascii_lowercase();
    let tx = req.tx_id.trim().to_ascii_lowercase();
    if !is_hex32(&cid) || !is_hex32(&tx) {
        return fail(StatusCode::BAD_REQUEST, "Ids are 32 bytes of hex.");
    }
    let Ok(rredeem) = hex::decode(req.redeem_hex.trim()) else {
        return fail(StatusCode::BAD_REQUEST, "The receipt redeem must be hex.");
    };
    let inst: Option<(String, String, Option<String>)> = sqlx::query_as("SELECT template_hash, redeem_hex, ctor_json FROM app.event_template_instances WHERE covenant_id = $1 AND kind = $2")
        .bind(&cid)
        .bind(&kind.kind)
        .fetch_optional(db)
        .await
        .unwrap_or(None);
    let Some((stored_th, first_hex, ctor_json)) = inst else {
        return fail(
            StatusCode::NOT_FOUND,
            "No recorded instance has that covenant id.",
        );
    };
    let first = hex::decode(first_hex).unwrap_or_default();
    let kind = kind.version(&first);
    let event_th = ctor_json
        .as_deref()
        .and_then(|c| serde_json::from_str::<Value>(c).ok())
        .and_then(|c| compile_file(&kind.source_file, &kind.source_sha256, &c).ok())
        .map(|(_, th)| th)
        .unwrap_or(stored_th);
    if let Err(e) = validate_receipt_for_event(kind, &event_th, &first, &rredeem) {
        return fail(StatusCode::BAD_REQUEST, e);
    }
    let val = req.value_sompi.unwrap_or(RECEIPT_VALUE_SOMPI);
    let addr = ct::p2sh_address(&rredeem);
    let utxos = match chain.utxos(&addr).await {
        Ok(u) => u,
        Err(e) => return fail(StatusCode::SERVICE_UNAVAILABLE, e),
    };
    if !utxos
        .iter()
        .any(|u| u.tx_id == tx && u.index == req.index && u.amount == val)
    {
        return fail(
            StatusCode::CONFLICT,
            "That receipt coin is not unspent on chain.",
        );
    }
    let res = sqlx::query(
        "INSERT INTO app.event_template_receipts (kind, covenant_id, tx_id, outpoint_index, redeem_hex, value_sompi)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tx_id, outpoint_index) DO NOTHING",
    )
    .bind(&kind.kind)
    .bind(&cid)
    .bind(&tx)
    .bind(req.index as i32)
    .bind(hex::encode(&rredeem))
    .bind(val as i64)
    .execute(db)
    .await;
    match res {
        Ok(_) => (
            StatusCode::OK,
            Json(json!({"success": true, "covenant_id": cid, "tx_id": tx, "index": req.index})),
        ),
        Err(e) => fail(StatusCode::SERVICE_UNAVAILABLE, e.to_string()),
    }
}

async fn receipt_handler(
    Extension(db): Extension<Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Path((kind, cid)): Path<(String, String)>,
    Json(req): Json<ReceiptRequest>,
) -> Reply {
    let reg = match load_registry() {
        Ok(r) => r,
        Err(e) => return fail(StatusCode::SERVICE_UNAVAILABLE, e),
    };
    let Some(k) = reg.kind(&kind) else {
        return fail(
            StatusCode::NOT_FOUND,
            "No template of that kind is installed here.",
        );
    };
    record_receipt(&db, &NodeChain(client), k, &cid, &req).await
}

// ── Unsigned join and move ─────────────────────────────────────────────────────

#[derive(Deserialize, Debug, Clone, Default)]
pub struct SpendRequest {
    /// prepare-move only; prepare-join always uses the template's join entry.
    #[serde(default)]
    pub entry: Option<String>,
    pub covenant_id: String,
    pub coin_tx_id: String,
    #[serde(default)]
    pub coin_index: u32,
    pub coin_value_sompi: u64,
    pub redeem_hex: String,
    #[serde(default)]
    pub args: Map<String, Value>,
    /// The successor state; omit when the entry ends the covenant.
    #[serde(default)]
    pub next_state: Option<Map<String, Value>>,
    #[serde(default)]
    pub successor_value_sompi: Option<u64>,
    /// Further outputs (payouts, receipts) as script hex and value.
    #[serde(default)]
    pub outputs: Vec<OutputIn>,
    /// Transaction lock time (a DAA score). Entries that check tx.daa need it: the engine
    /// enforces tx.daa >= X as the lock time, so 0 never passes.
    #[serde(default)]
    pub lock_time: Option<u64>,
    /// pay, improve and release: the receipt coin spent as input 1.
    #[serde(default)]
    pub receipt: Option<ReceiptIn>,
}

#[derive(Deserialize, Debug, Clone)]
pub struct ReceiptIn {
    pub tx_id: String,
    #[serde(default)]
    pub index: u32,
    pub value_sompi: u64,
    pub redeem_hex: String,
}

/// The first dispatch tag of a compiled contract and where its state ends: the state is a run of
/// pushes after 0x6b, then 6c 76 04 <tag> 87 (receipts and the fee vault are compiled this way).
pub fn first_dispatch_tag(redeem: &[u8]) -> Option<([u8; 4], usize)> {
    if *redeem.first()? != 0x6b {
        return None;
    }
    let mut i = 1usize;
    while i < redeem.len() && redeem[i] != 0x6c {
        let op = redeem[i] as usize;
        let n = match op {
            1..=0x4b => {
                i += 1;
                op
            }
            0x4c => {
                let n = *redeem.get(i + 1)? as usize;
                i += 2;
                n
            }
            0x4d => {
                let n = u16::from_le_bytes([*redeem.get(i + 1)?, *redeem.get(i + 2)?]) as usize;
                i += 3;
                n
            }
            _ => return None,
        };
        i += n;
    }
    let t = redeem.get(i..i + 8)?;
    if t[0] == 0x6c && t[1] == 0x76 && t[2] == 0x04 && t[7] == 0x87 {
        Some(([t[3], t[4], t[5], t[6]], i))
    } else {
        None
    }
}

/// Entries that spend one receipt coin beside the event coin.
pub fn receipt_entry(kind: &str, entry: &str) -> bool {
    matches!(
        (kind, entry),
        ("price_event", "pay")
            | ("pool_event", "pay")
            | ("guess_cent", "improve")
            | ("guess_cent", "release")
            | ("guess_pips", "improve")
            | ("guess_pips", "release")
            | ("raffle", "pay")
            | ("raffle", "release")
    )
}

/// Entries that keep the event coin value exactly, so one signed plain input pays the network fee.
pub fn fee_input_entry(kind: &str, entry: &str) -> bool {
    matches!(
        (kind, entry),
        ("guess_cent", "seal") | ("guess_cent", "attest") | ("tic_match", "reveal")
    )
}

#[derive(Deserialize, Debug, Clone)]
pub struct OutputIn {
    pub script_public_key_hex: String,
    pub value_sompi: u64,
    #[serde(default)]
    pub covenant_bound: bool,
}

/// Entries whose script checks tx.daa, with the constructor value the lock time must reach.
pub fn lock_entry(kind: &str, entry: &str) -> Option<&'static str> {
    match (kind, entry) {
        ("price_event", "close") => Some("close_daa"),
        ("price_event", "finalize") => Some("finalize_daa"),
        ("price_event", "to_refund") => Some("refund_daa"),
        ("pool_event", "close") => Some("close_daa"),
        ("pool_event", "finalize") => Some("finalize_daa"),
        ("pool_event", "to_refund") => Some("refund_daa"),
        ("guess_cent", "seal") => Some("close_daa"),
        ("guess_cent", "attest") => Some("attest_daa"),
        ("guess_cent", "finalize") => Some("finalize_daa"),
        ("guess_cent", "return_seed") => Some("finalize_daa"),
        ("guess_pips", "seal") => Some("close_daa"),
        ("guess_pips", "propose") => Some("attest_daa"),
        ("guess_pips", "finalize") => Some("finalize_daa"),
        ("guess_pips", "to_refund") => Some("refund_daa"),
        ("guess_pips", "no_winner" | "pay" | "return_seed") => Some("pay_daa"),
        ("raffle", "seal") => Some("close_daa"),
        ("raffle", "propose") => Some("attest_daa"),
        ("raffle", "finalize") => Some("finalize_daa"),
        ("raffle", "no_reveal") => Some("reveal_daa"),
        ("raffle", "to_refund") => Some("refund_daa"),
        _ => None,
    }
}

/// Batch v5 tic_match: measured compute budgets (engine gate plus margin), so a keyless forfeit or
/// timeout fits its 0.025 KAS cap and a claim the rest of FEE_CAP. Pre v5 coins keep the bound.
pub fn seat_budget(kind: &Kind, entry: &str) -> Option<u16> {
    if kind.kind == "raffle" {
        // RAFFLE measured in the replay2 gate.
        return Some(match entry {
            "propose" => RAFFLE_BUDGET_PROPOSE,
            "buy" => RAFFLE_BUDGET_BUY,
            _ => RAFFLE_BUDGET_OTHER,
        });
    }
    if kind.kind == "guess_pips" {
        // Measured in the replay2 gate: propose about 149.6k script units (signature check), deposit 54.7k,
        // seal/finalize/to_refund/no_winner/pay about 48k, improve/release 53.3k, return_seed 15.8k.
        return Some(if entry == "propose" {
            PIPS_BUDGET_PROPOSE
        } else {
            PIPS_BUDGET_OTHER
        });
    }
    if kind.kind != "tic_match" || !kind.fields.iter().any(|(n, _)| n == "commit") {
        return None;
    }
    Some(match entry {
        "move" => TIC_BUDGET_MOVE,
        "claim" => TIC_BUDGET_CLAIM,
        // Signed entries: the opener cancel measured 111,283 script units on mainnet (checkSig).
        "cancel" | "resign" => TIC_BUDGET_SIGNED,
        _ => TIC_BUDGET_OTHER,
    })
}
// Measured in the replay2 gate (batch v5): move about 147.5k script units, every other entry about 46k.
pub const TIC_BUDGET_MOVE: u16 = 17;
pub const RAFFLE_BUDGET_PROPOSE: u16 = 17;
pub const RAFFLE_BUDGET_BUY: u16 = 8;
pub const RAFFLE_BUDGET_OTHER: u16 = 8;
/// RAFFLE genesis step reserve and the largest single buy.
pub const RAFFLE_GAS: u64 = 50_000_000;
pub const RAFFLE_MAX_BUY: i64 = 10_000;
pub const PIPS_BUDGET_PROPOSE: u16 = 17;
pub const PIPS_BUDGET_OTHER: u16 = 7;
pub const TIC_BUDGET_CLAIM: u16 = 8;
pub const TIC_BUDGET_OTHER: u16 = 8;
pub const TIC_BUDGET_SIGNED: u16 = 13;

pub fn build_spend(kind: &Kind, req: &SpendRequest, join: bool) -> Result<Value, String> {
    let kind = kind.version(&hex::decode(req.redeem_hex.trim()).unwrap_or_default());
    let entry = if join {
        kind.join_entry.clone()
    } else {
        let e = req.entry.clone().ok_or("prepare-move needs an entry.")?;
        if !kind.move_entries.contains(&e) {
            return Err(format!(
                "{e} is not a move of this event. Moves: {}.",
                kind.move_entries.join(", ")
            ));
        }
        e
    };
    let mut lock_time = req.lock_time.unwrap_or(0);
    if lock_time == 0 && kind.kind == "tic_match" && entry == "refund" {
        if let Some(jd) = split(
            kind,
            &hex::decode(req.redeem_hex.trim()).unwrap_or_default(),
        )
        .and_then(|(_, s, _)| state_json(&kind.fields, &s))
        .and_then(|c| c.get("join_deadline").and_then(int_of))
        .filter(|&v| v > 0)
        {
            lock_time = jd as u64;
        }
    }
    if let Some(ctor) = lock_entry(&kind.kind, &entry) {
        if lock_time == 0 {
            return Err(format!("{entry} checks the DAA score through the transaction lock time. Send lock_time: this instance's {ctor} (the node takes the transaction once the DAA score reaches it)."));
        }
    }
    if !is_hex32(&req.covenant_id.trim().to_ascii_lowercase())
        || !is_hex32(&req.coin_tx_id.trim().to_ascii_lowercase())
    {
        return Err("Ids are 32 bytes of hex.".into());
    }
    let redeem = hex::decode(req.redeem_hex.trim()).map_err(|_| "The redeem must be hex.")?;
    let (prefix, st, suffix) = split(kind, &redeem).ok_or("This redeem is not this event.")?;
    let current = state_json(&kind.fields, &st).ok_or("The current state does not decode.")?;
    let mut args = req.args.clone();
    let mut receipt_input = Value::Null;
    let mut receipt_value = 0u64;
    match (&req.receipt, receipt_entry(&kind.kind, &entry)) {
        (Some(r), true) => {
            let rid = r.tx_id.trim().to_ascii_lowercase();
            if !is_hex32(&rid) {
                return Err("The receipt tx_id is 32 bytes of hex.".into());
            }
            if r.index == req.coin_index && rid.eq_ignore_ascii_case(req.coin_tx_id.trim()) {
                return Err("The receipt and event must spend distinct outpoints.".into());
            }
            let rb =
                hex::decode(r.redeem_hex.trim()).map_err(|_| "The receipt redeem must be hex.")?;
            let (tag, state_end) = first_dispatch_tag(&rb)
                .ok_or("The receipt redeem is not a compiled receipt contract.")?;
            args.entry("receipt_prefix_len".to_string())
                .or_insert(json!(1));
            args.entry("receipt_suffix_len".to_string())
                .or_insert(json!(rb.len() - state_end));
            let mut w = Vec::new();
            for n in [prefix.len() as i64, suffix.len() as i64] {
                w.push(0x08);
                w.extend_from_slice(&ct::script_num8(n).ok_or("length out of range")?);
            }
            w.push(0x04);
            w.extend_from_slice(&tag);
            let mut ss = w.clone();
            ct::push(&mut ss, &rb);
            receipt_input = json!({
                "role": "receipt",
                "previous_outpoint": { "transaction_id": rid, "index": r.index },
                "value_sompi": r.value_sompi,
                "redeem_hex": hex::encode(&rb),
                "witness_hex": hex::encode(&w),
                "signature_script_hex": hex::encode(&ss),
                "sequence": 0,
                "sig_slots": [],
                "compute_budget": input_budget(&ss)?,
            });
            receipt_value = r.value_sompi;
        }
        (None, true) => {
            return Err(format!("{entry} spends one receipt coin as input 1. Send receipt: tx_id, index, value_sompi and redeem_hex of that receipt."));
        }
        (Some(_), false) => return Err(format!("{entry} takes no receipt coin.")),
        (None, false) => {}
    }
    let (witness, slots) = encode_witness(kind, &entry, &args)?;
    let mut outputs = Vec::new();
    let mut successor = Value::Null;
    if let Some(next) = &req.next_state {
        let mut merged = current.clone();
        for (k, v) in next {
            if !merged.contains_key(k) {
                return Err(format!("This contract has no state field {k}."));
            }
            merged.insert(k.clone(), v.clone());
        }
        if let Some(f) = merged.get("fee_bps").and_then(int_of) {
            if current.get("fee_bps").and_then(int_of) != Some(f) {
                return Err("The listed fee is fixed when the instance is created.".into());
            }
        }
        let st2 = encode_state(&kind.fields, &merged)?;
        let mut r2 = prefix.clone();
        r2.extend_from_slice(&st2);
        r2.extend_from_slice(&suffix);
        let value = req
            .successor_value_sompi
            .ok_or("The successor value is needed when there is a successor state.")?;
        outputs.push(json!({
            "value_sompi": value,
            "script_public_key_hex": p2sh_spk_hex(&r2),
            "address": ct::p2sh_address(&r2),
            "redeem_hex": hex::encode(&r2),
            "covenant": { "authorizing_input": 0, "covenant_id": req.covenant_id.trim().to_ascii_lowercase() },
        }));
        successor = json!({ "redeem_hex": hex::encode(&r2), "state": merged });
    }
    for o in &req.outputs {
        let spk = hex::decode(o.script_public_key_hex.trim())
            .map_err(|_| "An output script must be hex.")?;
        outputs.push(json!({
            "value_sompi": o.value_sompi,
            "script_public_key_hex": hex::encode(&spk),
            "covenant": if o.covenant_bound { json!({"authorizing_input": 0, "covenant_id": req.covenant_id.trim().to_ascii_lowercase()}) } else { Value::Null },
        }));
    }
    // Include the successor and every additional output. Never compare a wrapped
    // total or silently omit an invalid amount when deciding on wallet funding.
    let out_total = outputs
        .iter()
        .try_fold(0u64, |sum, o| sum.checked_add(o["value_sompi"].as_u64()?))
        .filter(|&value| value <= MAX_SOMPI)
        .ok_or("The output total is outside the monetary range.")?;
    let in_total = req
        .coin_value_sompi
        .checked_add(receipt_value)
        .filter(|&value| value <= MAX_SOMPI)
        .ok_or("The input total is outside the monetary range.")?;
    let fee_input = fee_input_entry(&kind.kind, &entry);
    let needs_funding = out_total > in_total || fee_input;
    let mut sig_script = witness.clone();
    ct::push(&mut sig_script, &redeem);
    let mut inputs = vec![json!({
        "previous_outpoint": { "transaction_id": req.coin_tx_id.trim().to_ascii_lowercase(), "index": req.coin_index },
        "value_sompi": req.coin_value_sompi,
        "redeem_hex": hex::encode(&redeem),
        "witness_hex": hex::encode(&witness),
        "signature_script_hex": hex::encode(&sig_script),
        // v5 tic forfeit checks this.ageDaa >= REVEAL_WINDOW (6000): the input sequence carries it.
        "sequence": if kind.kind == "tic_match" && entry == "forfeit" && kind.fields.iter().any(|(n, _)| n == "commit") { 6000 } else { 0 },
        "sig_slots": slots.iter().map(|s| json!({"param": s.param, "kind": s.kind, "witness_offset": s.offset})).collect::<Vec<_>>(),
        "compute_budget": seat_budget(kind, &entry).map(|b| b.min(input_budget(&sig_script).unwrap_or(b))).map(Ok).unwrap_or_else(|| input_budget(&sig_script))?,
    })];
    if !receipt_input.is_null() {
        inputs.push(receipt_input);
    }
    Ok(json!({
        "success": true,
        "signed": false,
        "submit": false,
        "broadcast": false,
        "kind": kind.kind,
        "entry": entry,
        "tx_version": 1,
        "lock_time": lock_time,
        "inputs": inputs,
        "outputs": outputs,
        "current_state": current,
        "successor": successor,
        "funding_input_needed": needs_funding,
        "funding_input_compute_budget": if needs_funding { json!(crate::toccata_oracle::P2PK_COMPUTE_BUDGET) } else { Value::Null },
        "fee_input": if fee_input {
            json!({"needed": true, "sig_op_count": 0, "compute_budget": crate::toccata_oracle::P2PK_COMPUTE_BUDGET,
                   "note": "This entry keeps the coin value exactly. The wallet adds one of its own pay to key coins after the plan inputs (sigOpCount 0, compute budget 11), signs it, and takes its change back; that input pays the network fee."})
        } else { Value::Null },
        "funding_note": if fee_input {
            json!("The wallet adds one signed fee input of its own (sigOpCount 0, compute budget 11) and a change output.")
        } else if needs_funding {
            json!("The outputs hold more than the plan inputs. The wallet adds its own funding inputs after them (sigOpCount 0, compute budget 11) and may add one change output.")
        } else { Value::Null },
        "engine_checked": false,
        "note": "Unsigned. The wallet fills each signature slot over the version 1 sighash and submits through POST /covenant/broadcast, which replays it in the engine before it goes to the node.",
    }))
}

// RAFFLE marker
// ── Event deposit (price_event, guess_cent) ────────────────────────────────────

#[derive(Deserialize, Debug, Clone, Default)]
pub struct DepositRequest {
    pub covenant_id: String,
    pub coin_tx_id: String,
    #[serde(default)]
    pub coin_index: u32,
    pub coin_value_sompi: u64,
    pub redeem_hex: String,
    /// price_event: side 0 (at or above the line) or 1 (below). guess_cent: the guess in cents.
    pub choice: i64,
    /// Deposit in units of 0.01 KAS.
    pub amount: i64,
    /// The depositor's x only key: the receipt pays it.
    pub owner_pk_hex: String,
    /// RAFFLE the buyer's 32 byte salt (hex), mixed into the draw entropy.
    #[serde(default)]
    pub salt_hex: Option<String>,
}

pub const RECEIPT_VALUE_SOMPI: u64 = 50_000_000;
const EVENT_UNIT: u64 = 1_000_000;

/// These amounts also pass through signed covenant integer expressions.
/// Reject the plan before constructing any successor or receipt on failure.
fn deposit_value(previous: u64, count: i64, unit: i64) -> Result<u64, String> {
    if unit <= 0 || count < 0 {
        return Err("Invalid deposit value.".into());
    }
    let amount = count
        .checked_mul(unit)
        .and_then(|value| i64::try_from(previous).ok()?.checked_add(value))
        .ok_or("The deposit value is outside the covenant amount range.")?;
    Ok(amount as u64)
}

fn deposit_counter(state: &Map<String, Value>, key: &str, delta: i64) -> Result<i64, String> {
    state
        .get(key)
        .and_then(int_of)
        .filter(|value| *value >= 0 && delta >= 0)
        .and_then(|value| value.checked_add(delta))
        .ok_or_else(|| format!("Invalid deposit state for {key}."))
}

/// The deposit spend: the next state, the receipt coin under this event's receipt template and
/// the deposit witness, from the instance's recorded constructor values (`ctor`).
pub fn build_deposit(kind: &Kind, ctor: &Value, req: &DepositRequest) -> Result<Value, String> {
    let receipt = kind
        .receipt
        .as_ref()
        .ok_or("This event takes no deposits.")?;
    let redeem = hex::decode(req.redeem_hex.trim()).map_err(|_| "The redeem must be hex.")?;
    let (prefix, st, suffix) = split(kind, &redeem).ok_or("This redeem is not this event.")?;
    let (genesis, event_th) = compile_file(&kind.source_file, &kind.source_sha256, ctor)?;
    let (gp, _, gs) =
        split(kind, &genesis).ok_or("The recorded values do not compile to this event.")?;
    if gp != prefix || gs != suffix {
        return Err("This coin is not the recorded instance.".into());
    }
    let current = state_json(&kind.fields, &st).ok_or("The current state does not decode.")?;
    if current.get("phase").and_then(int_of) != Some(0) {
        return Err("Deposits are closed for this event.".into());
    }
    let owner: [u8; 32] = hex::decode(req.owner_pk_hex.trim())
        .ok()
        .and_then(|b| b.try_into().ok())
        .ok_or("The depositor key must be 32 bytes of hex (x only).")?;
    if secp256k1::XOnlyPublicKey::from_slice(&owner).is_err() {
        return Err("The depositor key is not a valid x only public key.".into());
    }
    if req.amount < 100 && kind.kind != "raffle" {
        return Err("The smallest deposit is 1 KAS.".into());
    }
    let mut next = Map::new();
    // RAFFLE the receipt holds; the coin grows by count x ticket.
    let mut dep_choice = req.choice;
    let mut unit = EVENT_UNIT as i64;
    let mut raffle_salt: Option<[u8; 32]> = None;
    match kind.kind.as_str() {
        "raffle" => {
            if !(1..=RAFFLE_MAX_BUY).contains(&req.amount) {
                return Err(format!(
                    "Buy 1 to {RAFFLE_MAX_BUY} tickets at a time (any number of buys)."
                ));
            }
            let ticket = ctor_values(kind, ctor)
                .get("ticket")
                .and_then(int_of)
                .ok_or("The recorded raffle has no ticket price.")?;
            let tickets = deposit_counter(&current, "tickets", 0)?;
            let after = deposit_counter(&current, "tickets", req.amount)?;
            if after > 100_000_000 || !(100_000_000..=10_000_000_000_000).contains(&ticket) {
                return Err("The number or price of tickets exceeds the covenant limits.".into());
            }
            if deposit_value(0, tickets, ticket)? > req.coin_value_sompi {
                return Err("This coin holds less than its ticket money.".into());
            }
            let salt: [u8; 32] = req.salt_hex.as_deref().and_then(|h| hex::decode(h.trim()).ok()).and_then(|b| b.try_into().ok())
                .ok_or("Send salt_hex: 32 fresh random bytes from your page; they are mixed into the draw.")?;
            let ent = current
                .get("entropy")
                .and_then(|v| hex_of_len(v, 32))
                .ok_or("The raffle entropy does not decode.")?;
            let mut m = ent.clone();
            m.extend_from_slice(&salt);
            m.extend_from_slice(&owner);
            let mixed = blake2b_simd::Params::new().hash_length(32).hash(&m);
            next.insert("tickets".into(), json!(after));
            next.insert(
                "receipts".into(),
                json!(deposit_counter(&current, "receipts", 1)?),
            );
            next.insert("entropy".into(), json!(hex::encode(mixed.as_bytes())));
            dep_choice = tickets;
            unit = ticket;
            raffle_salt = Some(salt);
        }
        "price_event" => {
            let (t, n) = match req.choice {
                0 => ("total_h", "n_h"),
                1 => ("total_b", "n_b"),
                _ => return Err("Pick a side: 0 at or above the line, 1 below it.".into()),
            };
            next.insert(t.into(), json!(deposit_counter(&current, t, req.amount)?));
            next.insert(n.into(), json!(deposit_counter(&current, n, 1)?));
            next.insert("claimed".into(), json!(0));
            next.insert("prop_side".into(), json!(-1));
            next.insert("prop_ts".into(), json!(0));
        }
        "pool_event" => {
            let t = match req.choice {
                0 => "p0",
                1 => "p1",
                2 => "p2",
                3 => "p3",
                _ => return Err("Pick a pool: 0 to 3, lowest price range first.".into()),
            };
            next.insert(t.into(), json!(deposit_counter(&current, t, req.amount)?));
            next.insert("n".into(), json!(deposit_counter(&current, "n", 1)?));
            next.insert("claimed".into(), json!(0));
            next.insert("prop_side".into(), json!(-1));
            next.insert("prop_ts".into(), json!(0));
        }
        "guess_cent" => {
            if !(0..=1_000_000_000).contains(&req.choice) {
                return Err("A guess is 0 to 1,000,000,000 cents.".into());
            }
            if req.amount > 10_000_000 {
                return Err("The largest deposit is 100,000 KAS.".into());
            }
            let pool = deposit_counter(&current, "pool", 0)?;
            if deposit_value(0, pool, unit)? != req.coin_value_sompi {
                return Err(
                    "This coin does not hold exactly its pool, so the script refuses deposits."
                        .into(),
                );
            }
            next.insert(
                "pool".into(),
                json!(deposit_counter(&current, "pool", req.amount)?),
            );
        }
        "guess_pips" => {
            // a guess in pips (0.0001 USD); every guess in a pool is the pool's fixed stake.
            if !(0..=1_000_000_000).contains(&req.choice) {
                return Err("A guess is 0 to 1,000,000,000 pips (0.0001 USD each).".into());
            }
            let stake = ctor_values(kind, ctor)
                .get("stake")
                .and_then(int_of)
                .ok_or("The recorded pool has no stake.")?;
            if req.amount != stake {
                return Err(format!(
                    "Every guess in this pool stakes exactly {stake} units (0.01 KAS each)."
                ));
            }
            let pool = deposit_counter(&current, "pool", 0)?;
            if deposit_value(0, pool, unit)? > req.coin_value_sompi {
                return Err("This coin holds less than its pool.".into());
            }
            next.insert(
                "pool".into(),
                json!(deposit_counter(&current, "pool", req.amount)?),
            );
        }
        k => return Err(format!("{k} takes no deposits.")),
    }
    let dep_value = deposit_value(req.coin_value_sompi, req.amount, unit)?;
    // The receipt template: the receipt contract compiled with this event's template hash.
    let mut rctor = receipt.pin_ctor.clone();
    let data: Vec<Value> = hex::decode(&event_th)
        .unwrap()
        .iter()
        .map(|b| json!(b))
        .collect();
    rctor[0] = json!({"kind": "bytes", "value": data.clone(), "data": data});
    for p in rctor.iter_mut() {
        if p.get("data").is_none() {
            if let Some(v) = p.get("value").cloned() {
                p["data"] = v;
            }
        }
    }
    let (rpin, rth) = compile_file(
        &receipt.source_file,
        &receipt.source_sha256,
        &Value::Array(rctor.clone()),
    )?;
    if current.get("receipt_template").and_then(Value::as_str) != Some(rth.as_str()) {
        return Err("The event's receipt template does not match its receipt contract.".into());
    }
    // Receipt state sits after the first opcode, as in every Covex template.
    let enc = |c: i64, a: i64, o: &[u8]| -> Result<Vec<u8>, String> {
        let mut v = vec![0x08];
        v.extend_from_slice(&ct::script_num8(c).ok_or("choice out of range")?);
        v.push(0x08);
        v.extend_from_slice(&ct::script_num8(a).ok_or("amount out of range")?);
        ct::push(&mut v, o);
        Ok(v)
    };
    let pin_int = |i: usize| rctor[i].get("value").and_then(Value::as_i64).unwrap_or(0);
    let pin_owner: Vec<u8> = rctor[3]
        .get("value")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|b| b.as_u64().map(|x| x as u8))
                .collect()
        })
        .unwrap_or_default();
    let pin_state = enc(pin_int(1), pin_int(2), &pin_owner)?;
    if rpin.len() <= 1 + pin_state.len() || rpin[1..1 + pin_state.len()] != pin_state[..] {
        return Err("The receipt contract layout is not the one this builder knows.".into());
    }
    let rprefix = rpin[..1].to_vec();
    let rsuffix = rpin[1 + pin_state.len()..].to_vec();
    let mut rredeem = rprefix.clone();
    rredeem.extend_from_slice(&enc(dep_choice, req.amount, &owner)?);
    rredeem.extend_from_slice(&rsuffix);
    let choice_name = match kind.kind.as_str() {
        "guess_cent" => "cents",
        "guess_pips" => "pips",
        _ => "side",
    };
    let mut args = Map::new();
    args.insert(choice_name.into(), json!(req.choice));
    if kind.kind != "guess_pips" {
        args.insert("amount".into(), json!(req.amount));
    }
    args.insert("owner_pk".into(), json!(hex::encode(owner)));
    args.insert("receipt_prefix".into(), json!(hex::encode(&rprefix)));
    args.insert("receipt_suffix".into(), json!(hex::encode(&rsuffix)));
    if let Some(salt) = raffle_salt {
        args.remove(choice_name);
        args.remove("amount");
        args.insert("count".into(), json!(req.amount));
        args.insert("salt".into(), json!(hex::encode(salt)));
    }
    let sr = SpendRequest {
        entry: None,
        covenant_id: req.covenant_id.clone(),
        coin_tx_id: req.coin_tx_id.clone(),
        coin_index: req.coin_index,
        coin_value_sompi: req.coin_value_sompi,
        redeem_hex: req.redeem_hex.clone(),
        args,
        next_state: Some(next),
        successor_value_sompi: Some(dep_value),
        outputs: vec![OutputIn {
            script_public_key_hex: p2sh_spk_hex(&rredeem),
            value_sompi: RECEIPT_VALUE_SOMPI,
            covenant_bound: true,
        }],
        lock_time: None,
        receipt: None,
    };
    let mut plan = build_spend(kind, &sr, true)?;
    plan["outputs"][1]["redeem_hex"] = json!(hex::encode(&rredeem));
    plan["outputs"][1]["address"] = json!(ct::p2sh_address(&rredeem));
    plan["receipt"] = json!({ "redeem_hex": hex::encode(&rredeem), "value_sompi": RECEIPT_VALUE_SOMPI, choice_name: dep_choice, "amount": req.amount, "owner_pk": hex::encode(owner) });
    Ok(plan)
}

async fn deposit_handler(
    Extension(db): Extension<Db>,
    Path(kind): Path<String>,
    Json(req): Json<DepositRequest>,
) -> Reply {
    if RETIRE_CREATE {
        let _ = (&db, &kind, &req);
        return retired();
    }
    let reg = match load_registry() {
        Ok(r) => r,
        Err(e) => return fail(StatusCode::SERVICE_UNAVAILABLE, e),
    };
    let Some(k) = reg.kind(&kind) else {
        return fail(
            StatusCode::NOT_FOUND,
            "No template of that kind is installed here.",
        );
    };
    if let Err(e) = ensure_store(&db).await {
        return fail(StatusCode::SERVICE_UNAVAILABLE, e);
    }
    let row = sqlx::query_as::<_, (Option<String>,)>(
        "SELECT ctor_json FROM app.event_template_instances WHERE kind = $1 AND covenant_id = $2",
    )
    .bind(&k.kind)
    .bind(req.covenant_id.trim().to_ascii_lowercase())
    .fetch_optional(&db)
    .await;
    let ctor: Value = match row {
        Ok(Some((Some(c),))) => match serde_json::from_str(&c) {
            Ok(v) => v,
            Err(_) => {
                return fail(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "The recorded values do not parse.",
                )
            }
        },
        Ok(_) => return fail(StatusCode::NOT_FOUND, "This event is not recorded here."),
        Err(e) => return fail(StatusCode::SERVICE_UNAVAILABLE, e.to_string()),
    };
    // v9: an event created before its kind moved on keeps its own version (code and state layout).
    let k = k.version(&hex::decode(req.redeem_hex.trim()).unwrap_or_default());
    let k2 = k.clone();
    match tokio::task::spawn_blocking(move || build_deposit(&k2, &ctor, &req))
        .await
        .unwrap_or_else(|_| Err("task failed".into()))
    {
        Ok(mut v) => {
            crate::chain_discovery::add_successor_payload(k, &mut v);
            (StatusCode::OK, Json(v))
        }
        Err(e) => fail(StatusCode::BAD_REQUEST, e),
    }
}

async fn spend_handler(kind: String, req: SpendRequest, join: bool) -> Reply {
    let reg = match load_registry() {
        Ok(r) => r,
        Err(e) => return fail(StatusCode::SERVICE_UNAVAILABLE, e),
    };
    let Some(k) = reg.kind(&kind) else {
        return fail(
            StatusCode::NOT_FOUND,
            "No template of that kind is installed here.",
        );
    };
    match build_spend(k, &req, join) {
        Ok(mut v) => {
            crate::chain_discovery::add_successor_payload(k, &mut v);
            (StatusCode::OK, Json(v))
        }
        Err(e) => fail(StatusCode::BAD_REQUEST, e),
    }
}

// ── Owner claim (price_event, guess_cent) ──────────────────────────────────────

#[derive(Deserialize, Debug, Clone)]
pub struct OwnerClaimRequest {
    pub covenant_id: String,
    pub coin_tx_id: String,
    #[serde(default)]
    pub coin_index: u32,
    pub coin_value_sompi: u64,
    pub redeem_hex: String,
    /// The owner key the instance was compiled with (init_owner).
    pub owner_pk: String,
    /// What stays in the coin; at least ceil(value / 100), the default.
    #[serde(default)]
    pub leave_sompi: Option<u64>,
    #[serde(default)]
    pub network_fee_sompi: Option<u64>,
}

pub const OWNER_CLAIM_FEE: u64 = 50_000;
pub const OWNER_CLAIM_BUDGET_PIPS: u16 = 17;
pub const OWNER_CLAIM_BUDGET_MEASURED: u16 = 30;
/// guess_pips genesis carries this much above the seeded pool: seal, propose, finalize and to_refund
/// pay their network fee from it (the script never lets a step take the coin below pool x 0.01 KAS).
pub const GUESS_PIPS_GAS: u64 = 20_000_000;
const EVENT_FEE_CAP: u64 = 5_000_000;

/// Storage mass the owner claim may use. The node limit is 500000 and kip9_plurality_storage_mass matches the
/// node to the unit (595981 and 238764 seen live), so 1 percent of margin is plenty. A lower cap (it was
/// 450000) leaves a 12.5 KAS coin unclaimable once the relay fee is paid, because the coin that stays is
/// two storage units and the best split weighs 9 C / (value - fee) - 4 C / value.
const OWNER_CLAIM_SAFE_MASS: u64 = 495_000;

/// KIP-9 storage mass of an owner claim: one covenant coin in, the covenant coin that stays and the
/// plain coin paid to the owner out (a covenant P2SH coin is two storage units, a P2PK coin one).
fn owner_claim_mass(v: u64, leave: u64, fee: u64) -> Option<u64> {
    use crate::broadcast::{kip9_plurality_storage_mass, utxo_plurality};
    use kaspa_consensus_core::constants::STORAGE_MASS_PARAMETER;
    let paid = v.checked_sub(leave)?.checked_sub(fee)?;
    let cov = utxo_plurality(35, true);
    let plain = utxo_plurality(34, false);
    kip9_plurality_storage_mass(
        &[(cov, v)],
        &[(cov, leave), (plain, paid)],
        STORAGE_MASS_PARAMETER,
    )
}

/// The smallest amount at or above `want` that stays in the coin so the claim passes the node's
/// storage mass limit (mass is convex in the split, lowest near two thirds staying).
fn mass_safe_claim_leave(v: u64, fee: u64, want: u64) -> Result<u64, String> {
    let ok = |l: u64| {
        l >= 1
            && l + fee < v
            && owner_claim_mass(v, l, fee).is_some_and(|m| m <= OWNER_CLAIM_SAFE_MASS)
    };
    if ok(want) {
        return Ok(want);
    }
    let hi = v.saturating_sub(fee).saturating_sub(1);
    let mid = (v.saturating_sub(fee) * 2 / 3).clamp(want.min(hi), hi);
    if !ok(mid) {
        return Err("This coin is too small to split into a claim and the part that stays: the network refuses outputs this small. Nothing can be taken from it.".into());
    }
    let (mut a, mut b) = (want.min(mid), mid);
    while a + 1 < b {
        let m = a + (b - a) / 2;
        if ok(m) {
            b = m
        } else {
            a = m
        }
    }
    Ok(b)
}

use crate::broadcast::{relay_fee_for_mass, relay_fee_with_margin};

/// Compute mass of an owner claim as the node counts it: one version 1 input with this signature
/// script and budget, a covenant bound P2SH output (35 byte script) that stays, the payout to the
/// owner key (34 byte script), and the successor payload.
fn owner_claim_tx(ss: &[u8], payload_len: usize) -> kaspa_consensus_core::tx::Transaction {
    use kaspa_consensus_core::subnets::SubnetworkId;
    use kaspa_consensus_core::tx::{
        ScriptPublicKey, Transaction, TransactionInput, TransactionOutpoint, TransactionOutput,
    };
    let input = TransactionInput {
        previous_outpoint: TransactionOutpoint {
            transaction_id: Default::default(),
            index: 0,
        },
        signature_script: ss.to_vec(),
        sequence: 0,
        sig_op_count: 0,
    };
    let out = |n: usize| TransactionOutput {
        value: 1,
        script_public_key: ScriptPublicKey::new(0, vec![0u8; n].into()),
    };
    Transaction::new(
        1,
        vec![input],
        vec![out(35), out(34)],
        0,
        SubnetworkId::default(),
        0,
        vec![0u8; payload_len],
    )
}

#[cfg(test)]
pub(crate) fn owner_claim_compute_mass(ss: &[u8], budget: u16, payload_len: usize) -> u64 {
    crate::broadcast::node_compute_mass(
        &owner_claim_tx(ss, payload_len),
        &[Some(budget)],
        &[true, false],
    )
}

/// The mass the node prices the relay fee of an owner claim on: the larger of compute mass and
/// normalized transient mass (size x 2).
pub(crate) fn owner_claim_fee_mass(ss: &[u8], budget: u16, payload_len: usize) -> u64 {
    crate::broadcast::node_relay_fee_mass(
        &owner_claim_tx(ss, payload_len),
        &[Some(budget)],
        &[true, false],
    )
    .0
}

/// The network fee an owner claim should carry: the relay fee for the larger of compute mass and
/// normalized transient mass, plus a small margin.
pub(crate) fn owner_claim_relay_fee(ss: &[u8], budget: u16, payload_len: usize) -> u64 {
    relay_fee_with_margin(owner_claim_fee_mass(ss, budget, payload_len))
}

/// Unsigned owner_claim: output 0 keeps the coin in the covenant with at least 1 percent and the
/// same state, output 1 pays the owner key. The owner's wallet fills the one signature slot.
pub fn build_owner_claim(kind: &Kind, req: &OwnerClaimRequest) -> Result<Value, String> {
    if !matches!(
        kind.kind.as_str(),
        "price_event" | "guess_cent" | "pool_event" | "guess_pips" | "tic_match"
    ) {
        return Err("prepare-owner-claim is for price_event, pool_event, guess_cent, guess_pips and tic_match.".into());
    }
    let cid = req.covenant_id.trim().to_ascii_lowercase();
    let tid = req.coin_tx_id.trim().to_ascii_lowercase();
    if !is_hex32(&cid) || !is_hex32(&tid) {
        return Err("Ids are 32 bytes of hex.".into());
    }
    let owner = hex::decode(req.owner_pk.trim())
        .ok()
        .filter(|b| b.len() == 32)
        .ok_or("owner_pk is a 32 byte x only key in hex.")?;
    let redeem = hex::decode(req.redeem_hex.trim()).map_err(|_| "The redeem must be hex.")?;
    let mut needle = vec![0x20];
    needle.extend_from_slice(&owner);
    if !redeem.windows(33).any(|w| w == needle.as_slice()) {
        return Err("This coin was not compiled with that owner key.".into());
    }
    let (_, st, _) = split(kind, &redeem).ok_or("This redeem is not this event.")?;
    let current = state_json(&kind.fields, &st).ok_or("The current state does not decode.")?;
    // Test builds only: WV5_SKIP_OWNER_GUARD lets the harness build an early claim so the engine
    // (the contract) is shown to refuse it. A release build never reads this variable.
    let skip_guard = cfg!(test) && std::env::var("WV5_SKIP_OWNER_GUARD").is_ok();
    if kind.kind == "price_event" && !skip_guard {
        let g = |k: &str| current.get(k).and_then(int_of).unwrap_or(-1);
        if !matches!(g("phase"), 3 | 4) || g("claimed") < g("n_h") + g("n_b") {
            return Err("The owner claim opens only after the result is final (or the refund is open) and every receipt is paid. The contract refuses it before then.".into());
        }
    }
    if kind.kind == "pool_event" {
        let g = |k: &str| current.get(k).and_then(int_of).unwrap_or(-1);
        if !matches!(g("phase"), 3 | 4) || g("claimed") < g("n") {
            return Err("The pool event owner claims the fee reserve only after the result is final (or the refund is open) and every receipt is paid; the script enforces the same.".into());
        }
    }
    if kind.kind == "tic_match" && !skip_guard && current.get("phase").and_then(int_of) != Some(3) {
        return Err("The tic tac toe fee is claimable once the match is claimed (phase 3).".into());
    }
    if kind.kind == "guess_pips" && !skip_guard && current.get("phase").and_then(int_of) != Some(4)
    {
        return Err("The fee is claimable once the pool is paid (phase 4).".into());
    }
    if kind.kind == "guess_cent" && !skip_guard && current.get("phase").and_then(int_of) != Some(3)
    {
        return Err("The guess owner claims the fee after finalize (phase 3).".into());
    }
    let v = req.coin_value_sompi;
    if v <= 1 {
        return Err("This coin holds nothing to claim.".into());
    }
    let floor = v.div_ceil(100);
    let leave = req.leave_sompi.unwrap_or(floor).max(floor);
    if leave >= v {
        return Err("Nothing is left to take above the 1 percent the coin keeps.".into());
    }
    let (witness, slots) = encode_witness(kind, "owner_claim", &Map::new())?;
    let mut ss = witness.clone();
    ct::push(&mut ss, &redeem);
    let budget: u16 = match kind.kind.as_str() {
        "tic_match" => 17,
        "guess_pips" => OWNER_CLAIM_BUDGET_PIPS,
        // The generic bound (100 units a byte of the 5 to 6 KB signature script) commits 78 to 89 budget
        // units, 7800 to 8900 grams, while the engine measures 135,768 to 138,095 script units for these
        // owner claims. 30 units allow 309,999: over twice
        // the measured use, never above the generic bound. The Check step replays with this budget.
        "price_event" | "pool_event" | "guess_cent" => {
            input_budget(&ss)?.min(OWNER_CLAIM_BUDGET_MEASURED)
        }
        _ => input_budget(&ss)?,
    };
    // The node wants 100 sompi per gram of the real compute mass: transaction size (the redeem rides in
    // the signature script, plus the successor payload), 10 per output locking script byte, and 100 per
    // committed compute budget unit. A fee from the redeem size alone missed the budget part: the live
    // v5 price coin (budget 78) weighs 14736 grams, not about 7200. The fee is taken from the owner's
    // payout; the script lets the payout be anything up to what is taken minus a fee of at most FEE_CAP.
    let payload_len =
        crate::chain_discovery::successor_payload(kind, &redeem, 0).map_or(0, |p| p.len());
    let required = owner_claim_relay_fee(&ss, budget, payload_len);
    // tic_match and guess_pips owner claims weigh about 25k grams (measured): 0.035 KAS was their floor.
    let heavy = matches!(kind.kind.as_str(), "tic_match" | "guess_pips");
    let fee_floor = if heavy { 3_500_000 } else { OWNER_CLAIM_FEE };
    let fee = match req.network_fee_sompi {
        Some(f) if f < relay_fee_for_mass(owner_claim_fee_mass(&ss, budget, payload_len)) => return Err(format!("The network fee is too low for this claim: {f} sompi, the network needs at least {required} sompi.")),
        Some(f) => f,
        None => fee_floor.max(required),
    };
    if fee > EVENT_FEE_CAP {
        return Err("The network fee for this claim would be over 0.05 KAS, which the event does not allow.".into());
    }
    // The coin that stays is a covenant coin (two storage units), so a small coin kept at 1 percent
    // weighs far over the node's storage mass limit. Keep more in the coin when the split needs it.
    let leave = mass_safe_claim_leave(v, fee, leave)?;
    let taken = v - leave;
    if taken <= fee {
        return Err("What can be taken does not cover the network fee.".into());
    }
    Ok(json!({
        "success": true, "signed": false, "submit": false, "broadcast": false,
        "kind": kind.kind, "entry": "owner_claim", "tx_version": 1, "lock_time": 0, "keyless": false,
        "signer_pk": hex::encode(&owner),
        "inputs": [{
            "previous_outpoint": { "transaction_id": tid, "index": req.coin_index },
            "value_sompi": v,
            "redeem_hex": hex::encode(&redeem),
            "witness_hex": hex::encode(&witness),
            "signature_script_hex": hex::encode(&ss),
            "sequence": 0,
            "sig_slots": slots.iter().map(|s| json!({"param": s.param, "kind": s.kind, "witness_offset": s.offset})).collect::<Vec<_>>(),
            "compute_budget": budget,
        }],
        "outputs": [
            { "value_sompi": leave, "script_public_key_hex": p2sh_spk_hex(&redeem), "address": ct::p2sh_address(&redeem), "redeem_hex": hex::encode(&redeem),
              "covenant": { "authorizing_input": 0, "covenant_id": cid } },
            { "value_sompi": taken - fee, "script_public_key_hex": format!("20{}ac", hex::encode(&owner)), "covenant": Value::Null },
        ],
        "current_state": current.clone(),
        "successor": { "redeem_hex": hex::encode(&redeem), "state": current },
        "leave_floor_sompi": floor,
        "network_fee_sompi": fee,
        "funding_input_needed": false,
        "engine_checked": false,
        "note": "Unsigned. Output 0 keeps at least 1 percent in the coin with the same state; output 1 pays the owner key. The owner's wallet signs the slot; submit through POST /covenant/broadcast.",
    }))
}

async fn owner_claim_handler(
    Path(kind): Path<String>,
    Json(req): Json<OwnerClaimRequest>,
) -> Reply {
    let reg = match load_registry() {
        Ok(r) => r,
        Err(e) => return fail(StatusCode::SERVICE_UNAVAILABLE, e),
    };
    let Some(k) = reg.kind(&kind) else {
        return fail(
            StatusCode::NOT_FOUND,
            "No template of that kind is installed here.",
        );
    };
    let k = k.version(&hex::decode(req.redeem_hex.trim()).unwrap_or_default());
    match build_owner_claim(k, &req) {
        Ok(mut v) => {
            crate::chain_discovery::add_successor_payload(k, &mut v);
            (StatusCode::OK, Json(v))
        }
        Err(e) => fail(StatusCode::BAD_REQUEST, e),
    }
}

async fn join_handler(Path(kind): Path<String>, Json(req): Json<SpendRequest>) -> Reply {
    if RETIRE_CREATE {
        let _ = (&kind, &req);
        return retired();
    }
    spend_handler(kind, req, true).await
}

async fn move_handler(Path(kind): Path<String>, Json(req): Json<SpendRequest>) -> Reply {
    spend_handler(kind, req, false).await
}

// ── Chess opening join and cancel (unsigned) ───────────────────────────────────

const START_BOARD: &str = "04020305060302040101010101010101000000000000000000000000000000000000000000000000000000000000000009090909090909090c0a0b0d0e0b0a0c";

#[derive(Deserialize, Debug, Clone)]
pub struct ChessJoinRequest {
    pub covenant_id: String,
    pub coin_tx_id: String,
    #[serde(default)]
    pub coin_index: u32,
    pub redeem_hex: String,
    /// prepare-join: the joiner key and the DAA the clocks start from.
    #[serde(default)]
    pub joiner_pk_hex: Option<String>,
    #[serde(default)]
    pub start_daa: Option<i64>,
    /// Batch v5 seat tables: the joiner's salt (random when absent), the opener's secret for
    /// reveal, and the seated coin value for reveal and forfeit.
    #[serde(default)]
    pub salt_hex: Option<String>,
    #[serde(default)]
    pub secret_hex: Option<String>,
    #[serde(default)]
    pub coin_value_sompi: Option<u64>,
}

fn entry_tag(entries: &Value, name: &str) -> Result<Vec<u8>, String> {
    let t = entries
        .pointer(&format!("/{name}/dispatch_tag"))
        .and_then(Value::as_str)
        .ok_or(format!("no {name} entry"))?;
    hex::decode(t).map_err(|_| "bad tag".into())
}

/// The router (mux) starting state and redeem of a game at this table.
pub fn chess_router_start(
    table: &ct::Table,
    white: [u8; 32],
    black: [u8; 32],
    status: i64,
    start: i64,
    o: &ct::Opening,
) -> Result<(Map<String, Value>, Vec<u8>), String> {
    let mut st = Map::new();
    st.insert("mux_template".into(), json!(table.mux.template_hash));
    st.insert(
        "route_templates".into(),
        json!(hex::encode(&table.route_templates)),
    );
    st.insert("white_player".into(), json!(hex::encode(white)));
    st.insert("black_player".into(), json!(hex::encode(black)));
    st.insert("board".into(), json!(START_BOARD));
    for (k, v) in [
        ("turn", 0i64),
        ("status", status),
        ("deposit", o.deposit as i64),
        ("en_passant_idx", -1),
        ("pending_src_idx", -1),
        ("pending_dst_idx", -1),
        ("pending_promo", 0),
        ("recent_castle", 0),
        ("draw_state", 3),
        ("white_left", table.clock_initial),
        ("black_left", table.clock_initial),
        ("last_move_daa", start),
        ("ply", 0),
    ] {
        st.insert(k.into(), json!(v));
    }
    st.insert("castle_rights".into(), json!("01010101"));
    if let (Some(fee), Some(owner)) = (o.fee_bps, o.owner_pk) {
        st.insert("fee_bps".into(), json!(fee));
        st.insert("owner_pk".into(), json!(hex::encode(owner)));
    }
    let mux_state = encode_state(&table.mux.fields, &st)?;
    let mut mux = table.mux.prefix.clone();
    mux.extend_from_slice(&mux_state);
    mux.extend_from_slice(&table.mux.suffix);
    Ok((st, mux))
}

fn chess_join_ids(
    table: &ct::Table,
    req: &ChessJoinRequest,
) -> Result<(Vec<u8>, ct::Opening, String), String> {
    let redeem = hex::decode(req.redeem_hex.trim()).map_err(|_| "The redeem must be hex.")?;
    let o = ct::parse_opening(table, &redeem)?;
    let cid = req.covenant_id.trim().to_ascii_lowercase();
    if !is_hex32(&cid) || !is_hex32(&req.coin_tx_id.trim().to_ascii_lowercase()) {
        return Err("Ids are 32 bytes of hex.".into());
    }
    Ok((redeem, o, cid))
}

/// Batch v5 seat table, ChessOpen.join(sig, joiner, joiner_salt): output 0 is this same opening
/// contract, seated (joiner and salt set), holding both deposits. The colours are drawn at reveal.
pub fn build_chess_seat_join(table: &ct::Table, req: &ChessJoinRequest) -> Result<Value, String> {
    let (redeem, o, cid) = chess_join_ids(table, req)?;
    if o.joiner_pk != Some([0u8; 32]) {
        return Err("This game already has a second player.".into());
    }
    let jpk: [u8; 32] = req
        .joiner_pk_hex
        .as_deref()
        .and_then(|h| hex::decode(h.trim()).ok())
        .and_then(|b| b.try_into().ok())
        .ok_or("The joiner key must be 32 bytes of hex (x only).")?;
    if secp256k1::XOnlyPublicKey::from_slice(&jpk).is_err() {
        return Err("The joiner key is not a valid x only public key.".into());
    }
    if jpk == o.opener_pk {
        return Err("The joiner key must differ from the opener key.".into());
    }
    let salt: [u8; 32] = match req
        .salt_hex
        .as_deref()
        .map(str::trim)
        .filter(|x| !x.is_empty())
    {
        Some(h) => hex::decode(h)
            .ok()
            .and_then(|b| b.try_into().ok())
            .ok_or("salt_hex is 32 bytes of hex.")?,
        None => {
            use rand::RngCore;
            let mut b = [0u8; 32];
            rand::rngs::OsRng.fill_bytes(&mut b);
            b
        }
    };
    let (fee, owner, commit) = (
        o.fee_bps.ok_or("no fee")?,
        o.owner_pk.ok_or("no fee owner")?,
        o.commit.ok_or("no commit")?,
    );
    let seated = ct::open_redeem_seat(
        table,
        &o.opener_pk,
        &commit,
        o.deposit,
        fee,
        &owner,
        (&jpk, &salt),
    );
    let entries = table
        .raw
        .pointer("/open/entries")
        .cloned()
        .unwrap_or(Value::Null);
    let mut w = vec![0x41];
    let slot = w.len();
    w.extend_from_slice(&[0u8; 65]);
    ct::push(&mut w, &jpk);
    ct::push(&mut w, &salt);
    ct::push(&mut w, &entry_tag(&entries, "join")?);
    let mut sig_script = w.clone();
    ct::push(&mut sig_script, &redeem);
    Ok(json!({
        "success": true, "signed": false, "submit": false, "broadcast": false,
        "kind": "chess", "entry": "join", "tx_version": 1, "lock_time": 0,
        "table": table.template_hash,
        "inputs": [{
            "previous_outpoint": { "transaction_id": req.coin_tx_id.trim().to_ascii_lowercase(), "index": req.coin_index },
            "value_sompi": o.deposit,
            "redeem_hex": hex::encode(&redeem),
            "witness_hex": hex::encode(&w),
            "signature_script_hex": hex::encode(&sig_script),
            "sig_slots": [{"param": "s", "kind": "schnorr_sighash_all", "witness_offset": slot, "signer": hex::encode(jpk)}],
            "compute_budget": input_budget(&sig_script)?.min(12),
        }],
        "outputs": [{
            "value_sompi": o.deposit * 2,
            "script_public_key_hex": p2sh_spk_hex(&seated),
            "address": ct::p2sh_address(&seated),
            "redeem_hex": hex::encode(&seated),
            "covenant": { "authorizing_input": 0, "covenant_id": cid },
        }],
        "successor": { "member": "seat", "redeem_hex": hex::encode(&seated), "joiner_pk": hex::encode(jpk), "salt": hex::encode(salt) },
        "fee_bps": o.fee_bps,
        "funding_input_needed": true,
        "funding_input_compute_budget": crate::toccata_oracle::P2PK_COMPUTE_BUDGET,
        "funding_note": "The joiner adds a funding input with the same deposit plus the network fee.",
        "seat_note": "Colours are drawn on chain: the opener's page reveals its secret next; with no reveal within the table clock anyone may send forfeit and the joiner wins.",
        "engine_checked": false,
    }))
}

/// Batch v5 seat table: reveal (the opener's secret, keyless) or forfeit (no reveal within the
/// table clock of the join; keyless, the joiner wins). Output 0 is the router; the network fee
/// comes from the seated coin (script cap 0.05 KAS).
pub fn build_chess_seat_start(
    table: &ct::Table,
    req: &ChessJoinRequest,
    entry: &str,
    network_fee: u64,
) -> Result<Value, String> {
    let (redeem, o, cid) = chess_join_ids(table, req)?;
    let jpk = o
        .joiner_pk
        .filter(|j| *j != [0u8; 32])
        .ok_or("Nobody has joined this game yet.")?;
    let salt = o.salt.ok_or("no salt")?;
    if network_fee == 0 || network_fee > ct::SEAT_FEE_CAP {
        return Err("The network fee must be above 0 and at most 0.05 KAS.".into());
    }
    let value = req
        .coin_value_sompi
        .ok_or("coin_value_sompi is needed (the seated coin value).")?;
    if value != o.deposit * 2 {
        return Err("The seated coin holds both deposits.".into());
    }
    let start = req
        .start_daa
        .ok_or("start_daa is needed (the DAA the clocks start from, at most the chain DAA now).")?;
    if start < 0 {
        return Err("start_daa must be 0 or more.".into());
    }
    let entries = table
        .raw
        .pointer("/open/entries")
        .cloned()
        .unwrap_or(Value::Null);
    let mut w = Vec::new();
    let (white, black, status, sequence) = match entry {
        "reveal" => {
            let secret: [u8; 32] = req
                .secret_hex
                .as_deref()
                .and_then(|h| hex::decode(h.trim()).ok())
                .and_then(|b| b.try_into().ok())
                .ok_or("secret_hex is the 32 byte secret behind the commit.")?;
            if Some(ct::commit_of(&secret)) != o.commit {
                return Err("That secret does not match this game's commit.".into());
            }
            ct::push(&mut w, &secret);
            if ct::joiner_is_white(&secret, &salt) {
                (jpk, o.opener_pk, 0, 0u64)
            } else {
                (o.opener_pk, jpk, 0, 0u64)
            }
        }
        "forfeit" => (jpk, o.opener_pk, 1, table.clock_initial as u64),
        _ => return Err("Seat entries: reveal, forfeit.".into()),
    };
    let (st, mux) = chess_router_start(table, white, black, status, start, &o)?;
    w.push(0x08);
    w.extend_from_slice(&ct::script_num8(start).ok_or("The start is out of range.")?);
    ct::push(&mut w, &table.mux.prefix);
    ct::push(&mut w, &table.mux.suffix);
    ct::push(&mut w, &entry_tag(&entries, entry)?);
    let mut sig_script = w.clone();
    ct::push(&mut sig_script, &redeem);
    Ok(json!({
        "success": true, "signed": false, "submit": false, "broadcast": false, "keyless": true,
        "kind": "chess", "entry": entry, "tx_version": 1,
        // reveal and forfeit require tx.daa >= start_daa (a lock time check).
        "lock_time": start,
        "table": table.template_hash,
        "inputs": [{
            "previous_outpoint": { "transaction_id": req.coin_tx_id.trim().to_ascii_lowercase(), "index": req.coin_index },
            "value_sompi": value,
            "redeem_hex": hex::encode(&redeem),
            "witness_hex": hex::encode(&w),
            "signature_script_hex": hex::encode(&sig_script),
            "sequence": sequence,
            "sig_slots": [],
            "compute_budget": input_budget(&sig_script)?.min(SEAT_START_BUDGET),
        }],
        "outputs": [{
            "value_sompi": value - network_fee,
            "script_public_key_hex": p2sh_spk_hex(&mux),
            "address": ct::p2sh_address(&mux),
            "redeem_hex": hex::encode(&mux),
            "covenant": { "authorizing_input": 0, "covenant_id": cid },
        }],
        "successor": { "member": "router", "state": st },
        "draw": { "white_pk": hex::encode(white), "black_pk": hex::encode(black), "opener_is_white": white == o.opener_pk, "status": status },
        "network_fee_sompi": network_fee,
        "funding_input_needed": false,
        "engine_checked": false,
    }))
}

/// Measured in the engine (batch v5 gate) plus margin; keyless steps must stay under the 0.05 KAS cap.
pub const SEAT_START_BUDGET: u16 = 7; // reveal and forfeit use about 40k script units (replay2 gate)

/// ChessOpen.join: output 0 is the router (mux) with both deposits and the starting state.
pub fn build_chess_join(table: &ct::Table, req: &ChessJoinRequest) -> Result<Value, String> {
    if table.seat {
        return build_chess_seat_join(table, req);
    }
    let (redeem, o, cid) = chess_join_ids(table, req)?;
    let jpk: [u8; 32] = req
        .joiner_pk_hex
        .as_deref()
        .and_then(|h| hex::decode(h.trim()).ok())
        .and_then(|b| b.try_into().ok())
        .ok_or("The joiner key must be 32 bytes of hex (x only).")?;
    if secp256k1::XOnlyPublicKey::from_slice(&jpk).is_err() {
        return Err("The joiner key is not a valid x only public key.".into());
    }
    if jpk == o.opener_pk {
        return Err("The joiner key must differ from the opener key.".into());
    }
    let start = req
        .start_daa
        .ok_or("start_daa is needed (the DAA the clocks start from).")?;
    if start < 0 {
        return Err("start_daa must be 0 or more.".into());
    }
    let (white, black) = if o.color == 0 {
        (o.opener_pk, jpk)
    } else {
        (jpk, o.opener_pk)
    };
    let (st, mux) = chess_router_start(table, white, black, 0, start, &o)?;
    let entries = table
        .raw
        .pointer("/open/entries")
        .cloned()
        .unwrap_or(Value::Null);
    let mut w = Vec::new();
    w.push(0x41);
    let slot = w.len();
    w.extend_from_slice(&[0u8; 65]);
    ct::push(&mut w, &jpk);
    w.push(0x08);
    w.extend_from_slice(&ct::script_num8(start).ok_or("The start is out of range.")?);
    ct::push(&mut w, &table.mux.prefix);
    ct::push(&mut w, &table.mux.suffix);
    ct::push(&mut w, &entry_tag(&entries, "join")?);
    let mut sig_script = w.clone();
    ct::push(&mut sig_script, &redeem);
    Ok(json!({
        "success": true, "signed": false, "submit": false, "broadcast": false,
        "kind": "chess", "entry": "join", "tx_version": 1,
        // ChessOpen.join requires tx.daa >= start_daa, a lock time check.
        "lock_time": start,
        "table": table.template_hash,
        "inputs": [{
            "previous_outpoint": { "transaction_id": req.coin_tx_id.trim().to_ascii_lowercase(), "index": req.coin_index },
            "value_sompi": o.deposit,
            "redeem_hex": hex::encode(&redeem),
            "witness_hex": hex::encode(&w),
            "signature_script_hex": hex::encode(&sig_script),
            "sig_slots": [{"param": "s", "kind": "schnorr_sighash_all", "witness_offset": slot, "signer": hex::encode(jpk)}],
            "compute_budget": input_budget(&sig_script)?,
        }],
        "outputs": [{
            "value_sompi": o.deposit * 2,
            "script_public_key_hex": p2sh_spk_hex(&mux),
            "address": ct::p2sh_address(&mux),
            "redeem_hex": hex::encode(&mux),
            "covenant": { "authorizing_input": 0, "covenant_id": cid },
        }],
        "successor": { "member": "router", "state": st },
        "fee_bps": o.fee_bps,
        "funding_input_needed": true,
        "funding_input_compute_budget": crate::toccata_oracle::P2PK_COMPUTE_BUDGET,
        "funding_note": "The joiner adds a funding input with the same deposit plus the network fee; a covenant spend with an extra input is not enabled on this server yet.",
        "min_daa_note": "The transaction must be accepted at or after start_daa.",
        "engine_checked": false,
    }))
}

/// Compute budget for a prepared covenant input: rusty-kaspa's script units
/// upper bound for this exact signature script (signature slots are the same
/// length signed or not). The budget is not covered by the signature.
pub(crate) fn input_budget(sig_script: &[u8]) -> Result<u16, String> {
    crate::toccata_oracle::compute_budget_p2sh(sig_script).ok_or_else(|| {
        "The signature script could not be parsed for its compute budget.".to_string()
    })
}

/// ChessOpen.cancel: only the opener, before a join, back to the opener's own key.
pub fn build_chess_cancel(
    table: &ct::Table,
    req: &ChessJoinRequest,
    network_fee: u64,
) -> Result<Value, String> {
    let redeem = hex::decode(req.redeem_hex.trim()).map_err(|_| "The redeem must be hex.")?;
    let o = ct::parse_opening(table, &redeem)?;
    if table.seat && o.joiner_pk != Some([0u8; 32]) {
        return Err("A seated game cannot be cancelled: the opener reveals, or anyone sends forfeit after the table clock.".into());
    }
    if network_fee > 2_000_000 || network_fee >= o.deposit {
        return Err("A cancel may use at most 0.02 KAS of the deposit for the network fee.".into());
    }
    let entries = table
        .raw
        .pointer("/open/entries")
        .cloned()
        .unwrap_or(Value::Null);
    let mut w = vec![0x41];
    let slot = w.len();
    w.extend_from_slice(&[0u8; 65]);
    ct::push(&mut w, &entry_tag(&entries, "cancel")?);
    let mut sig_script = w.clone();
    ct::push(&mut sig_script, &redeem);
    Ok(json!({
        "success": true, "signed": false, "submit": false, "broadcast": false,
        "kind": "chess", "entry": "cancel", "tx_version": 1,
        "inputs": [{
            "previous_outpoint": { "transaction_id": req.coin_tx_id.trim().to_ascii_lowercase(), "index": req.coin_index },
            "value_sompi": o.deposit,
            "redeem_hex": hex::encode(&redeem),
            "witness_hex": hex::encode(&w),
            "signature_script_hex": hex::encode(&sig_script),
            "sig_slots": [{"param": "s", "kind": "schnorr_sighash_all", "witness_offset": slot, "signer": hex::encode(o.opener_pk)}],
            "compute_budget": input_budget(&sig_script)?,
        }],
        "outputs": [{ "value_sompi": o.deposit - network_fee, "script_public_key_hex": format!("20{}ac", hex::encode(o.opener_pk)), "covenant": Value::Null }],
        "funding_input_needed": false,
        "engine_checked": false,
    }))
}

fn chess_table(hash: &str) -> Result<(Arc<ct::Registry>, usize), Reply> {
    let reg = ct::load_registry().map_err(|e| fail(StatusCode::SERVICE_UNAVAILABLE, e))?;
    let h = hash.trim().to_ascii_lowercase();
    let i = reg
        .tables
        .iter()
        .position(|t| t.template_hash == h)
        .ok_or_else(|| {
            fail(
                StatusCode::NOT_FOUND,
                "No chess table with that template hash is deployed here.",
            )
        })?;
    Ok((reg, i))
}

async fn chess_join_handler(Path(hash): Path<String>, Json(req): Json<ChessJoinRequest>) -> Reply {
    if RETIRE_CREATE {
        let _ = (&hash, &req);
        return retired();
    }
    let (reg, i) = match chess_table(&hash) {
        Ok(x) => x,
        Err(r) => return r,
    };
    match build_chess_join(&reg.tables[i], &req) {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => fail(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(Deserialize, Debug, Clone)]
pub struct ChessMoveRequest {
    pub entry: String,
    #[serde(flatten)]
    pub coin: ChessJoinRequest,
    #[serde(default)]
    pub network_fee_sompi: Option<u64>,
}

async fn chess_move_handler(Path(hash): Path<String>, Json(req): Json<ChessMoveRequest>) -> Reply {
    let (reg, i) = match chess_table(&hash) {
        Ok(x) => x,
        Err(r) => return r,
    };
    if reg.tables[i].seat && (req.entry == "reveal" || req.entry == "forfeit") {
        return match build_chess_seat_start(
            &reg.tables[i],
            &req.coin,
            &req.entry,
            req.network_fee_sompi.unwrap_or(3_000_000),
        ) {
            Ok(v) => (StatusCode::OK, Json(v)),
            Err(e) => fail(StatusCode::BAD_REQUEST, e),
        };
    }
    if req.entry != "cancel" {
        return fail(StatusCode::BAD_REQUEST, "The opening coin has entries join (prepare-join) and cancel, and on a seat table reveal and forfeit. Board moves spend the router and worker coins.");
    }
    match build_chess_cancel(
        &reg.tables[i],
        &req.coin,
        req.network_fee_sompi.unwrap_or(1_000_000),
    ) {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => fail(StatusCode::BAD_REQUEST, e),
    }
}

pub fn routes() -> Router {
    Router::new()
        .route("/events/templates", get(list_handler))
        .route("/events/templates/:kind", get(one_handler))
        .route(
            "/events/templates/:kind/prepare-create",
            post(create_handler),
        )
        .route("/events/templates/:kind/instances", post(record_handler))
        .route(
            "/events/templates/:kind/instances/:cid/observe",
            post(observe_handler),
        )
        .route(
            "/events/templates/:kind/instances/:cid/receipts",
            post(receipt_handler),
        )
        .route("/events/templates/:kind/prepare-join", post(join_handler))
        .route("/events/templates/:kind/prepare-move", post(move_handler))
        .route(
            "/events/templates/:kind/prepare-owner-claim",
            post(owner_claim_handler),
        )
        .route(
            "/events/templates/:kind/prepare-deposit",
            post(deposit_handler),
        )
        .route("/chess/table/:hash/prepare-join", post(chess_join_handler))
        .route("/chess/table/:hash/prepare-move", post(chess_move_handler))
}

#[cfg(test)]
mod tests {

    #[test]
    fn moved_to_is_a_same_site_path_t64s336() {
        assert_eq!(
            same_site_path(" /studio/c/88219b50 ").as_deref(),
            Some("/studio/c/88219b50")
        );
        assert!(same_site_path("https://evil.example/").is_none());
        assert!(same_site_path("//evil.example/x").is_none());
        assert!(same_site_path("/a/../b").is_none());
        assert!(same_site_path("/a b").is_none());
        assert!(same_site_path("javascript:alert(1)").is_none());
        assert!(same_site_path("/").is_none());
    }
    use super::*;

    fn fixture_dir() -> PathBuf {
        PathBuf::from(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/event-templates"
        ))
    }

    fn registry() -> EventRegistry {
        let raw = std::fs::read_to_string(fixture_dir().join("registry.json")).unwrap();
        parse_registry(&serde_json::from_str(&raw).unwrap(), &fixture_dir())
            .expect("event registry parses")
    }

    fn have_silverc() -> bool {
        crate::compiler::silverc_binary_sha256().as_deref() == Some(PIN)
    }

    fn key(seed: u8) -> [u8; 32] {
        let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &[seed; 32]).unwrap();
        kp.x_only_public_key().0.serialize()
    }

    /// The pinned tic_match constructor as a starting state (init_x -> x).
    fn tic_pin_state(k: &Kind) -> Map<String, Value> {
        let mut m = Map::new();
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
            m.insert(field, val);
        }
        m
    }

    #[test]
    fn registry_has_the_three_event_templates() {
        let reg = registry();
        let tic = reg.kind("tic_match").unwrap();
        assert_eq!(
            tic.shared.as_ref().unwrap().template_hash,
            "10d282b21024a4ee69fced50e2328d5e3ee9487ee7d14338939526b1e62fd422"
        );
        assert_eq!(tic.fee_default_bps, Some(200));
        assert!(reg.kind("price_event").unwrap().shared.is_none());
        assert!(reg.kind("guess_cent").unwrap().shared.is_none());
        assert_eq!(reg.kind("price_event").unwrap().join_entry, "deposit");
        let mut bad: Value = serde_json::from_str(
            &std::fs::read_to_string(fixture_dir().join("registry.json")).unwrap(),
        )
        .unwrap();
        bad["compiler"]["silverc_sha256"] = json!("00");
        assert!(parse_registry(&bad, &fixture_dir()).is_err());
        let mut bad: Value = serde_json::from_str(
            &std::fs::read_to_string(fixture_dir().join("registry.json")).unwrap(),
        )
        .unwrap();
        bad["kinds"][0]["state_len"] = json!(251);
        assert!(parse_registry(&bad, &fixture_dir()).is_err());
    }

    #[test]
    fn tic_create_from_state_is_the_pinned_silverc_compile() {
        let reg = registry();
        let k = reg.kind("tic_match").unwrap();
        let raw: Value = serde_json::from_str(
            &std::fs::read_to_string(fixture_dir().join("registry.json")).unwrap(),
        )
        .unwrap();
        let pin = hex::decode(raw["kinds"][0]["pin_redeem_hex"].as_str().unwrap()).unwrap();
        // the fee owner is the creator's own key or a house key; 1% to 2% only.
        let house = crate::covex_games::HOUSE_FEE_OWNERS[0];
        assert!(
            build_create(
                k,
                &CreateRequest {
                    state: tic_pin_state(k),
                    ..Default::default()
                }
            )
            .is_err(),
            "owner 0 is nobody's key"
        );
        let mut mine = tic_pin_state(k);
        mine.insert("owner_pk".into(), json!(house));
        assert!(
            build_create(
                k,
                &CreateRequest {
                    state: mine.clone(),
                    ..Default::default()
                }
            )
            .is_ok(),
            "a registered operator fee key"
        );
        mine.insert("fee_bps".into(), json!(50));
        assert!(
            build_create(
                k,
                &CreateRequest {
                    state: mine.clone(),
                    ..Default::default()
                }
            )
            .is_err(),
            "fee below 1%"
        );
        mine.insert("fee_bps".into(), json!(250));
        assert!(
            build_create(
                k,
                &CreateRequest {
                    state: mine,
                    ..Default::default()
                }
            )
            .is_err(),
            "fee above 2%"
        );
        let mut other_owner = tic_pin_state(k);
        other_owner.insert(
            "owner_pk".into(),
            json!("79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798"),
        );
        assert!(
            build_create(
                k,
                &CreateRequest {
                    state: other_owner,
                    ..Default::default()
                }
            )
            .is_err(),
            "a stranger's key is not the creator's"
        );
        let x = tic_pin_state(k)["x_pk"].as_str().unwrap().to_string();
        if secp256k1::XOnlyPublicKey::from_slice(&hex::decode(&x).unwrap()).is_ok() {
            let mut own = tic_pin_state(k);
            own.insert("owner_pk".into(), json!(x));
            assert!(
                build_create(
                    k,
                    &CreateRequest {
                        state: own,
                        ..Default::default()
                    }
                )
                .is_ok(),
                "the creator's own key"
            );
        }
        {
            let mut ko = k.clone();
            let x = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
            let op: [u8; 32] = hex::decode(house).unwrap().try_into().unwrap();
            ko.fee_owner_pk = Some(op);
            let mut legacy = tic_pin_state(k);
            legacy.insert("x_pk".into(), json!(x));
            legacy.insert(
                "owner_pk".into(),
                json!("c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5"),
            );
            assert!(
                build_create(
                    &ko,
                    &CreateRequest {
                        state: legacy.clone(),
                        ..Default::default()
                    }
                )
                .is_err(),
                "a stranger owner is refused"
            );
            legacy.insert("owner_pk".into(), json!(house));
            ko.fee_owner_pk = Some(
                hex::decode("c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5")
                    .unwrap()
                    .try_into()
                    .unwrap(),
            );
            legacy.insert(
                "owner_pk".into(),
                json!("c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5"),
            );
            let (r, st, _, _) = build_create(
                &ko,
                &CreateRequest {
                    state: legacy,
                    ..Default::default()
                },
            )
            .expect("legacy operator owner remapped");
            assert_eq!(st["owner_pk"], json!(x), "the creator owns the fee");
            let needle = format!("20{x}");
            assert_eq!(
                hex::encode(&r).matches(&needle).count(),
                2,
                "x_pk and owner_pk are both the creator"
            );
        }
        SKIP_FEE_OWNER_RULE.with(|c| c.set(true));
        let (redeem, state, fee, ctor) = build_create(
            k,
            &CreateRequest {
                state: tic_pin_state(k),
                ..Default::default()
            },
        )
        .unwrap();
        SKIP_FEE_OWNER_RULE.with(|c| c.set(false));
        assert_eq!(
            redeem, pin,
            "the state encoder gives the same bytes as silverc"
        );
        assert_eq!((fee, ctor), (Some(200), None));
        assert_eq!(state["phase"], 0);
        // Another stake and keys: same code, other state.
        let mut s = tic_pin_state(k);
        s.insert("amount".into(), json!(2500));
        s.insert("x_pk".into(), json!(hex::encode(key(4))));
        s.insert(
            "owner_pk".into(),
            json!(crate::covex_games::HOUSE_FEE_OWNERS[0]),
        );
        let (r2, _, _, _) = build_create(
            k,
            &CreateRequest {
                state: s.clone(),
                ..Default::default()
            },
        )
        .unwrap();
        let t = k.shared.as_ref().unwrap();
        assert!(r2.starts_with(&t.prefix) && r2.ends_with(&t.suffix) && r2 != pin);
        let mut bad = s.clone();
        bad.insert("fee_bps".into(), json!(5001));
        assert!(build_create(
            k,
            &CreateRequest {
                state: bad,
                ..Default::default()
            }
        )
        .is_err());
        let mut bad = s.clone();
        bad.insert("nope".into(), json!(1));
        assert!(build_create(
            k,
            &CreateRequest {
                state: bad,
                ..Default::default()
            }
        )
        .is_err());
        let mut bad = s;
        bad.remove("o_pk");
        assert!(build_create(
            k,
            &CreateRequest {
                state: bad,
                ..Default::default()
            }
        )
        .is_err());
    }

    #[test]
    fn witness_is_args_in_order_then_the_tag_and_sig_slots_stay_empty() {
        let reg = registry();
        let k = reg.kind("tic_match").unwrap();
        let j = key(5);
        let mut a = Map::new();
        a.insert("joiner".into(), json!(hex::encode(j)));
        let (w, slots) = encode_witness(k, "join", &a).unwrap();
        let mut want = vec![0x20];
        want.extend_from_slice(&j);
        want.push(0x04);
        want.extend_from_slice(&hex::decode("6ee98714").unwrap());
        assert_eq!(w, want);
        assert!(slots.is_empty());
        let mut a = Map::new();
        a.insert("cell".into(), json!(4));
        let (w, slots) = encode_witness(k, "move", &a).unwrap();
        assert_eq!(w[0], 0x08);
        assert_eq!(&w[1..9], &4i64.to_le_bytes());
        assert_eq!(w[9], 0x41);
        assert_eq!(
            slots,
            vec![SigSlot {
                param: "player_sig".into(),
                kind: "schnorr_sighash_all".into(),
                offset: 10
            }]
        );
        assert!(w[10..75].iter().all(|b| *b == 0));
        assert_eq!(&w[75..], &[0x04, 0xa0, 0x0e, 0xb4, 0x93]);
        a.insert("player_sig".into(), json!("ab".repeat(65)));
        assert!(
            encode_witness(k, "move", &a).is_err(),
            "the builder never takes a signature"
        );
        assert!(encode_witness(k, "nope", &Map::new()).is_err());
    }

    fn tic_coin(k: &Kind, phase: i64) -> (Vec<u8>, Map<String, Value>) {
        let mut s = tic_pin_state(k);
        s.insert("phase".into(), json!(phase));
        s.insert("x_pk".into(), json!(hex::encode(key(4))));
        SKIP_FEE_OWNER_RULE.with(|c| c.set(true));
        let (r, st, _, _) = build_create(
            k,
            &CreateRequest {
                state: s,
                ..Default::default()
            },
        )
        .unwrap();
        SKIP_FEE_OWNER_RULE.with(|c| c.set(false));
        (r, st)
    }

    #[test]
    fn tic_join_builds_the_successor_with_the_same_code_and_binding() {
        let reg = registry();
        let k = reg.kind("tic_match").unwrap();
        let (redeem, _) = tic_coin(k, 0);
        let mut args = Map::new();
        args.insert("joiner".into(), json!(hex::encode(key(6))));
        let mut next = Map::new();
        next.insert("phase".into(), json!(1));
        next.insert("o_pk".into(), json!(hex::encode(key(6))));
        let req = SpendRequest {
            lock_time: None,
            receipt: None,
            entry: None,
            covenant_id: "cd".repeat(32),
            coin_tx_id: "ab".repeat(32),
            coin_index: 0,
            coin_value_sompi: 100_000_000,
            redeem_hex: hex::encode(&redeem),
            args,
            next_state: Some(next.clone()),
            successor_value_sompi: Some(200_000_000),
            outputs: vec![],
        };
        let v = build_spend(k, &req, true).unwrap();
        assert_eq!(
            (
                v["entry"].clone(),
                v["signed"].clone(),
                v["tx_version"].clone()
            ),
            (json!("join"), json!(false), json!(1))
        );
        assert_eq!(v["funding_input_needed"], true);
        let out = &v["outputs"][0];
        assert_eq!(out["covenant"]["covenant_id"], json!("cd".repeat(32)));
        let r2 = hex::decode(out["redeem_hex"].as_str().unwrap()).unwrap();
        let (_, st2, _) = split(k, &r2).unwrap();
        let s2 = state_json(&k.fields, &st2).unwrap();
        assert_eq!(
            (
                s2["phase"].clone(),
                s2["o_pk"].clone(),
                s2["fee_bps"].clone()
            ),
            (json!(1), json!(hex::encode(key(6))), json!(200))
        );
        let mut bad = req.clone();
        bad.next_state
            .as_mut()
            .unwrap()
            .insert("fee_bps".into(), json!(0));
        assert!(
            build_spend(k, &bad, true).is_err(),
            "the fee is fixed at create"
        );
        let mut bad = req.clone();
        bad.entry = Some("owner_claim".into());
        assert!(
            build_spend(k, &bad, false).is_err(),
            "owner_claim is not a visitor move"
        );
        let mut bad = req.clone();
        bad.redeem_hex = hex::encode(&redeem[..redeem.len() - 1]);
        assert!(build_spend(k, &bad, true).is_err());
        let mut mv = req;
        mv.entry = Some("timeout".into());
        mv.args = Map::new();
        mv.next_state = None;
        mv.outputs = vec![OutputIn {
            script_public_key_hex: format!("20{}ac", hex::encode(key(4))),
            value_sompi: 99_000_000,
            covenant_bound: false,
        }];
        let v = build_spend(k, &mv, false).unwrap();
        assert_eq!(v["funding_input_needed"], false);
        assert_eq!(v["outputs"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn listing_places_by_phase_and_drops_spent_coins() {
        let reg = registry();
        let k = reg.kind("tic_match").unwrap();
        let row = |r: &[u8]| InstanceRow {
            seq: 1,
            kind: "tic_match".into(),
            template_hash: "t".into(),
            gtx: "aa".repeat(32),
            gidx: 0,
            cid: "bb".repeat(32),
            redeem_hex: hex::encode(r),
            value: 100,
            fee_bps: None,
            ltx: None,
            lidx: None,
            lredeem: None,
            lvalue: None,
        };
        let (w, _) = tic_coin(k, 0);
        let (a, _) = tic_coin(k, 1);
        let (e, _) = tic_coin(k, 2);
        let mut unrelated = row(&w);
        unrelated.kind = "different_event".into();
        assert!(place(k, &unrelated, Some(true)).is_none());
        assert_eq!(place(k, &row(&w), Some(true)).unwrap().0, "waiting");
        assert_eq!(place(k, &row(&a), Some(true)).unwrap().0, "active");
        assert_eq!(
            place(k, &row(&a), None).unwrap().0,
            "active",
            "an unreadable node keeps the last verified coin"
        );
        assert!(
            place(k, &row(&a), Some(false)).is_none(),
            "a spent coin is not listed"
        );
        assert_eq!(
            place(k, &row(&e), Some(true)).unwrap().0,
            "finished",
            "a finished match with an unspent coin stays listed for its payout"
        );
        assert!(
            place(k, &row(&e), Some(false)).is_none(),
            "a spent finished coin is gone"
        );
        assert_eq!(place(k, &row(&w), Some(true)).unwrap().1["fee_bps"], 200);
        assert!(
            place(k, &row(&[0x51]), Some(true)).is_none(),
            "another script is never listed"
        );
    }

    #[test]
    fn deposit_plan_rejects_unrepresentable_input_and_output_totals() {
        let reg = registry();
        let kind = reg.kind("tic_match").unwrap();
        let (redeem, _) = tic_coin(kind, 0);
        let mut req = SpendRequest {
            covenant_id: "cd".repeat(32),
            coin_tx_id: "ab".repeat(32),
            coin_value_sompi: 100_000_000,
            redeem_hex: hex::encode(redeem),
            args: Map::from_iter([("joiner".into(), json!(hex::encode(key(6))))]),
            next_state: Some(Map::from_iter([("phase".into(), json!(1))])),
            successor_value_sompi: Some(99_000_000),
            outputs: vec![OutputIn {
                script_public_key_hex: format!("20{}ac", hex::encode(key(4))),
                value_sompi: 1_000_000,
                covenant_bound: false,
            }],
            ..Default::default()
        };
        let build = |r: &SpendRequest| build_spend(kind, r, true);
        assert_eq!(build(&req).unwrap()["funding_input_needed"], false);
        req.outputs[0].value_sompi += 1;
        assert_eq!(build(&req).unwrap()["funding_input_needed"], true);
        req.outputs[0].value_sompi = 1;
        for value in [u64::MAX, MAX_SOMPI] {
            req.successor_value_sompi = Some(value);
            assert!(build(&req).unwrap_err().contains("output total"));
        }
        req.successor_value_sompi = Some(MAX_SOMPI - 1);
        req.coin_value_sompi = MAX_SOMPI;
        assert_eq!(build(&req).unwrap()["funding_input_needed"], false);
        req.coin_value_sompi += 1;
        assert!(build(&req).unwrap_err().contains("input total"));
    }

    #[test]
    fn deposit_amounts_and_counters_remain_exact_at_integer_limits() {
        assert_eq!(
            deposit_value(50_000_000, 3, 100_000_001).unwrap(),
            350_000_003
        );
        assert_eq!(deposit_value(0, i64::MAX, 1).unwrap(), i64::MAX as u64);
        for values in [
            (1, i64::MAX, 1),
            (20_000_000, i64::MAX, 1_000_000),
            (0, -1, 1),
            (0, 1, -1),
            (0, 1, 0),
        ] {
            assert!(deposit_value(values.0, values.1, values.2).is_err());
        }
        let mut state = Map::new();
        assert!(deposit_counter(&state, "n", 1).is_err());
        for v in [json!(-1), json!(false), json!(i64::MAX)] {
            state.insert("n".into(), v);
            assert!(deposit_counter(&state, "n", 1).is_err());
        }
        state.insert("n".into(), json!("9007199254740993"));
        assert_eq!(
            deposit_counter(&state, "n", 1).unwrap(),
            9_007_199_254_740_994
        );
    }

    #[test]
    fn deposit_rejects_an_unrepresentable_successor_value() {
        assert!(
            have_silverc(),
            "the deposit regression needs the pinned compiler"
        );
        let reg = registry();
        let kind = reg.kind("price_event").unwrap();
        let mut base = Map::new();
        base.insert("init_owner".into(), json!(hex::encode(key(4))));
        let (redeem, _, _, ctor) = build_create(
            kind,
            &CreateRequest {
                ctor: base,
                ..Default::default()
            },
        )
        .unwrap();
        let ctor = ctor.unwrap();
        for (coin, units) in [(u64::MAX - 99_999_999, 100), (20_000_000, i64::MAX)] {
            let req = DepositRequest {
                covenant_id: "cd".repeat(32),
                coin_tx_id: "ef".repeat(32),
                coin_index: 0,
                coin_value_sompi: coin,
                redeem_hex: hex::encode(&redeem),
                choice: 1,
                amount: units,
                owner_pk_hex: hex::encode(key(5)),
                salt_hex: None,
            };
            assert!(build_deposit(kind, &ctor, &req)
                .unwrap_err()
                .contains("deposit value"));
        }
    }

    #[test]
    fn deposits_build_the_next_state_and_a_receipt_under_the_event_template() {
        if !have_silverc() {
            eprintln!("skipped: SILVERC_PATH is not the pinned silverc");
            return;
        }
        let reg = registry();
        for (kind, choice) in [
            ("price_event", 1i64),
            ("pool_event", 2i64),
            ("guess_cent", 1234i64),
        ] {
            let k = reg.kind(kind).unwrap();
            let mut base = Map::new();
            base.insert("init_owner".into(), json!(hex::encode(key(4))));
            if kind == "guess_cent" {
                base.insert("init_pool".into(), json!(20));
            }
            let (r, state, _, ctor) = build_create(
                k,
                &CreateRequest {
                    ctor: base,
                    ..Default::default()
                },
            )
            .unwrap();
            let ctor = ctor.unwrap();
            let req = DepositRequest {
                covenant_id: "cd".repeat(32),
                coin_tx_id: "ef".repeat(32),
                coin_index: 0,
                coin_value_sompi: 20_000_000,
                redeem_hex: hex::encode(&r),
                choice,
                amount: 150,
                owner_pk_hex: hex::encode(key(5)),
                salt_hex: None,
            };
            let plan = build_deposit(k, &ctor, &req).unwrap();
            assert_eq!(plan["entry"], json!("deposit"), "{kind}");
            assert_eq!(
                plan["outputs"][0]["value_sompi"],
                json!(20_000_000u64 + 150 * 1_000_000),
                "{kind}: the state coin grows by the deposit"
            );
            assert_eq!(
                plan["outputs"][1]["value_sompi"],
                json!(RECEIPT_VALUE_SOMPI),
                "{kind}"
            );
            assert!(
                plan["outputs"][1]["covenant"].is_object(),
                "{kind}: the receipt is bound to the event covenant"
            );
            assert_eq!(plan["funding_input_needed"], json!(true), "{kind}");
            let next = &plan["successor"]["state"];
            if kind == "price_event" {
                assert_eq!(next["total_b"], json!(150));
                assert_eq!(next["n_b"], json!(1));
                assert_eq!(next["total_h"], state["total_h"]);
            } else if kind == "pool_event" {
                assert_eq!(next["p2"], json!(150));
                assert_eq!(next["n"], json!(1));
                assert_eq!(next["p0"], json!(0));
                let mut five = req.clone();
                five.choice = 4;
                assert!(
                    build_deposit(k, &ctor, &five).is_err(),
                    "pool_event has pools 0 to 3"
                );
            } else {
                assert_eq!(next["pool"], json!(170));
            }
            // The receipt redeem carries the depositor's choice, amount and key.
            let rr = plan["receipt"]["redeem_hex"].as_str().unwrap();
            assert!(rr.contains(&hex::encode(key(5))), "{kind}");
            let mut bad = req.clone();
            bad.amount = 99;
            assert!(
                build_deposit(k, &ctor, &bad).is_err(),
                "{kind}: below 1 KAS is refused"
            );
            let mut other = ctor.clone();
            other[1] = json!({"kind": "int", "value": 7, "data": 7});
            assert!(
                build_deposit(k, &other, &req).is_err() || kind == "guess_cent",
                "{kind}: other recorded values are another instance"
            );
            if let Ok(dir) = std::env::var("GB3_DEPOSIT_PLAN_DIR") {
                std::fs::write(format!("{dir}/{kind}.json"), plan.to_string()).unwrap();
            }
        }
        let gc = reg.kind("guess_cent").unwrap();
        let mut base = Map::new();
        base.insert("init_owner".into(), json!(hex::encode(key(4))));
        // WV4: the create route now refuses a zero pool outright, so a 0.2 KAS coin with pool 0 is never built.
        assert!(
            build_create(
                gc,
                &CreateRequest {
                    ctor: base,
                    ..Default::default()
                }
            )
            .is_err(),
            "a pool of 0 is refused at create"
        );
    }

    #[cfg(covex_private_sources)]
    #[test]
    fn per_instance_events_compile_on_the_pinned_silverc_and_verify() {
        if !have_silverc() {
            eprintln!("skipped: SILVERC_PATH is not the pinned silverc");
            return;
        }
        let reg = registry();
        for (kind, pin) in [
            ("price_event", "price_event_3c_fee200.hex"),
            ("guess_cent", "guess_cent.hex"),
        ] {
            let k = reg.kind(kind).unwrap();
            let want = hex::decode(
                std::fs::read_to_string(fixture_dir().join(pin))
                    .unwrap()
                    .trim(),
            )
            .unwrap();
            assert_eq!(
                compile_instance(k, &ctor_args(k, &Map::new()).unwrap()).unwrap(),
                want,
                "{kind}: the pinned values compile to the checked in hex"
            );
            assert!(
                build_create(k, &CreateRequest::default()).is_err(),
                "{kind}: the creator key is needed"
            );
            let mut base = Map::new();
            base.insert("init_owner".into(), json!(hex::encode(key(4))));
            if kind == "guess_cent" {
                assert!(
                    build_create(
                        k,
                        &CreateRequest {
                            ctor: base.clone(),
                            ..Default::default()
                        }
                    )
                    .is_err(),
                    "guess_cent: a zero pool is refused"
                );
                base.insert("init_pool".into(), json!(0));
                assert!(
                    build_create(
                        k,
                        &CreateRequest {
                            ctor: base.clone(),
                            ..Default::default()
                        }
                    )
                    .is_err(),
                    "guess_cent: init_pool 0 is refused"
                );
                base.insert("init_pool".into(), json!(100));
            }
            let (r, state, fee, ctor) = build_create(
                k,
                &CreateRequest {
                    ctor: base.clone(),
                    ..Default::default()
                },
            )
            .unwrap();
            assert_eq!(fee, Some(200), "{kind}");
            assert!(state.contains_key("phase"), "{kind}");
            assert_ne!(
                state["receipt_template"],
                json!("00".repeat(32)),
                "{kind}: the receipt template is derived"
            );
            let event_th = compile_file(&k.source_file, &k.source_sha256, ctor.as_ref().unwrap())
                .unwrap()
                .1;
            let mut rc = k.receipt.as_ref().unwrap().pin_ctor.clone();
            let d: Vec<Value> = hex::decode(&event_th)
                .unwrap()
                .iter()
                .map(|b| json!(b))
                .collect();
            rc[0] = json!({"kind": "bytes", "value": d.clone(), "data": d});
            for p in rc.iter_mut() {
                if p.get("data").is_none() {
                    let v = p["value"].clone();
                    p["data"] = v;
                }
            }
            let rt = compile_file(
                &k.receipt.as_ref().unwrap().source_file,
                &k.receipt.as_ref().unwrap().source_sha256,
                &Value::Array(rc),
            )
            .unwrap()
            .1;
            assert_eq!(
                state["receipt_template"],
                json!(rt),
                "{kind}: the event holds its own receipt template"
            );
            let (vf, _) = verify_kind_redeem(k, &r, &base).unwrap();
            assert_eq!(vf, Some(200));
            let mut c = base.clone();
            c.insert("fee_bps".into(), json!(0));
            assert!(
                verify_kind_redeem(k, &r, &c).is_err(),
                "{kind}: other values are another instance"
            );
            let mut fixed = base.clone();
            fixed.insert("koracle_pk".into(), json!("11".repeat(32)));
            assert!(
                build_create(
                    k,
                    &CreateRequest {
                        ctor: fixed,
                        ..Default::default()
                    }
                )
                .is_err(),
                "{kind}: the oracle key is fixed"
            );
            assert!(
                build_create(
                    k,
                    &CreateRequest {
                        ctor: c.clone(),
                        ..Default::default()
                    }
                )
                .is_err(),
                "{kind}: a 0 percent fee is refused"
            );
            c.insert("fee_bps".into(), json!(100));
            let (r0, _, f0, _) = build_create(
                k,
                &CreateRequest {
                    ctor: c.clone(),
                    ..Default::default()
                },
            )
            .unwrap();
            assert_eq!(f0, Some(100));
            assert_ne!(r0, r);
            c.insert("fee_bps".into(), json!(6000));
            assert!(
                build_create(
                    k,
                    &CreateRequest {
                        ctor: c,
                        ..Default::default()
                    }
                )
                .is_err(),
                "{kind}: fee above 50 percent"
            );
            let mut bad = Map::new();
            bad.insert("nope".into(), json!(1));
            assert!(build_create(
                k,
                &CreateRequest {
                    ctor: bad,
                    ..Default::default()
                }
            )
            .is_err());
        }
    }

    fn chess_fee_table(owner: Option<[u8; 32]>) -> ct::Registry {
        let mut raw: Value = serde_json::from_str(
            &std::fs::read_to_string(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/tests/fixtures/chess_table_registry_fee.json"
            ))
            .unwrap(),
        )
        .unwrap();
        if let Some(o) = owner {
            for t in raw["tables"].as_array_mut().unwrap() {
                t["fee"]["owner_pk_hex"] = json!(hex::encode(o));
            }
        }
        ct::parse_registry(&raw).unwrap()
    }

    #[test]
    fn chess_join_builds_the_router_with_both_deposits_fee_and_clock() {
        let reg = chess_fee_table(Some(key(9)));
        let t = &reg.tables[0];
        let opener = key(2);
        let redeem = ct::open_redeem_with_fee(t, &opener, 1, 600_000_000, 200, &key(9));
        let req = ChessJoinRequest {
            covenant_id: "cd".repeat(32),
            coin_tx_id: "ab".repeat(32),
            coin_index: 0,
            redeem_hex: hex::encode(&redeem),
            joiner_pk_hex: Some(hex::encode(key(3))),
            start_daa: Some(474_000_000),
            salt_hex: None,
            secret_hex: None,
            coin_value_sompi: None,
        };
        let v = build_chess_join(t, &req).unwrap();
        let out = &v["outputs"][0];
        assert_eq!(out["value_sompi"], 1_200_000_000u64);
        assert_eq!(out["covenant"]["covenant_id"], json!("cd".repeat(32)));
        let mux = hex::decode(out["redeem_hex"].as_str().unwrap()).unwrap();
        let c = ct::parse_game_coin(t, &mux).expect("the successor is this table's router");
        assert_eq!(
            (
                c.role.as_str(),
                c.white_pk,
                c.black_pk,
                c.deposit,
                c.status,
                c.ply
            ),
            ("router", key(3), opener, 600_000_000, 0, 0)
        );
        assert_eq!(
            (c.white_left, c.black_left, c.last_move_daa),
            (t.clock_initial, t.clock_initial, 474_000_000)
        );
        assert_eq!(v["fee_bps"], 200);
        let w = hex::decode(v["inputs"][0]["witness_hex"].as_str().unwrap()).unwrap();
        let tag = entry_tag(&t.raw["open"]["entries"], "join").unwrap();
        assert!(w.ends_with(&[&[0x04u8][..], &tag[..]].concat()));
        assert_eq!(w[0], 0x41);
        let mut same = req.clone();
        same.joiner_pk_hex = Some(hex::encode(opener));
        assert!(
            build_chess_join(t, &same).is_err(),
            "the opener cannot join its own game"
        );
        let mut no_daa = req.clone();
        no_daa.start_daa = None;
        assert!(build_chess_join(t, &no_daa).is_err());
        let cancel = build_chess_cancel(t, &req, 1_000_000).unwrap();
        assert_eq!(cancel["outputs"][0]["value_sompi"], 599_000_000u64);
        assert!(build_chess_cancel(t, &req, 2_000_001).is_err());
    }

    #[test]
    fn wv3_daa_entries_need_lock_time() {
        for (k, e, c) in [
            ("price_event", "close", "close_daa"),
            ("price_event", "finalize", "finalize_daa"),
            ("price_event", "to_refund", "refund_daa"),
            ("guess_cent", "seal", "close_daa"),
            ("guess_cent", "attest", "attest_daa"),
            ("guess_cent", "finalize", "finalize_daa"),
            ("guess_cent", "return_seed", "finalize_daa"),
        ] {
            assert_eq!(lock_entry(k, e), Some(c));
        }
        for (k, e) in [
            ("price_event", "propose"),
            ("price_event", "pay"),
            ("price_event", "deposit"),
            ("guess_cent", "improve"),
            ("guess_cent", "release"),
            ("tic_match", "timeout"),
        ] {
            assert_eq!(lock_entry(k, e), None);
        }
    }

    #[test]
    fn ctor_values_by_name() {
        let reg = registry();
        let k = reg.kind("price_event").unwrap();
        let list: Vec<Value> = k
            .ctor_params
            .iter()
            .enumerate()
            .map(|(i, _)| json!({"kind": "int", "value": i, "data": i}))
            .collect();
        let v = ctor_values(k, &Value::Array(list));
        assert_eq!(v[&k.ctor_params[1].0], json!(1));
        assert_eq!(v.as_object().unwrap().len(), k.ctor_params.len());
    }

    #[test]
    fn receipt_validation_matches_own_event_and_refuses_foreign() {
        if crate::compiler::silverc_binary_sha256().as_deref() != Some(PIN) {
            return;
        }
        let reg = registry();
        let k = reg.kind("price_event").unwrap();
        let mut ctor = Map::new();
        ctor.insert("init_owner".into(), json!(hex::encode(key(4))));
        let (ev_redeem, _, _, made) = build_create(
            k,
            &CreateRequest {
                ctor,
                ..Default::default()
            },
        )
        .unwrap();
        let ctor_val = made.unwrap();
        let (_, event_th) = compile_file(&k.source_file, &k.source_sha256, &ctor_val).unwrap();
        let plan = build_deposit(
            k,
            &ctor_val,
            &DepositRequest {
                covenant_id: "ab".repeat(32),
                coin_tx_id: "cd".repeat(32),
                coin_index: 0,
                coin_value_sompi: 20_000_000,
                redeem_hex: hex::encode(&ev_redeem),
                choice: 0,
                amount: 100,
                owner_pk_hex: hex::encode(key(5)),
                salt_hex: None,
            },
        )
        .unwrap();
        let rc_hex = plan["receipt"]["redeem_hex"].as_str().unwrap();
        let rc_bytes = hex::decode(rc_hex).unwrap();
        assert!(validate_receipt_for_event(k, &event_th, &ev_redeem, &rc_bytes).is_ok());
        // Mutating suffix (template mismatch) is refused
        let mut bad = rc_bytes.clone();
        let n = bad.len() - 2;
        bad[n] ^= 0x01;
        assert!(validate_receipt_for_event(k, &event_th, &ev_redeem, &bad).is_err());
    }
}

#[cfg(test)]
mod tvl_tests {
    use super::*;

    #[test]
    fn tvl_kas_keeps_the_last_sompi_near_the_json_integer_limit() {
        let mut row = json!({});
        stamp_tvl(&mut row, Some(9_007_199_254_740_991));
        assert_eq!(row["tvl_sompi"], 9_007_199_254_740_991u64);
        assert_eq!(row["tvl_kas"], "90071992.54740991");
    }

    #[test]
    fn tvl_preserves_unavailable_reads_and_exact_values() {
        let coin = json!({"current_coin":{"tx_id":"91".repeat(32),"index":3,
                                        "unspent":true,"value_sompi":9007199254740993_u64}});
        let mut row = json!({"instances":{"waiting":[],"active":[coin.clone(),coin.clone()]}});
        stamp_template_tvl(&mut row);
        assert_eq!(row["tvl_sompi"], "9007199254740993");
        assert_eq!(row["tvl_kas"], "90071992.54740993");
        for (field, bad) in [
            ("unspent", Value::Null),
            ("value_sompi", Value::Null),
            ("value_sompi", json!(1)),
            ("value_sompi", json!(-1)),
            ("index", Value::Null),
        ] {
            let mut changed = row.clone();
            changed["instances"]["active"][1]["current_coin"][field] = bad;
            stamp_template_tvl(&mut changed);
            assert_eq!(changed.get("tvl_sompi"), Some(&Value::Null));
            assert_eq!(changed.get("tvl_kas"), Some(&Value::Null));
        }
        let mut overflow = json!({"instances":{"waiting":[
            {"current_coin":{"unspent":true,"value_sompi":u64::MAX}}
        ],"active":[coin]}});
        stamp_template_tvl(&mut overflow);
        assert_eq!(overflow.get("tvl_sompi"), Some(&Value::Null));
    }

    #[test]
    fn tvl_does_not_infer_empty_from_failed_storage() {
        for mut row in [
            json!({"instances":{"waiting":[],"active":[]},"instances_error":"unavailable"}),
            json!({"instances":{"waiting":[]}}),
            json!({}),
        ] {
            stamp_template_tvl(&mut row);
            assert_eq!(row.get("tvl_sompi"), Some(&Value::Null));
            assert_eq!(row.get("tvl_kas"), Some(&Value::Null));
        }
    }

    #[test]
    fn live_instances_tvl_sums_unspent_waiting_and_active() {
        let instances = json!({
            "waiting": [{"current_coin": {"value_sompi": 1_010_000_000u64, "unspent": true}}],
            "active": [{"current_coin": {"value_sompi": 200_000_000u64, "unspent": true}}],
            "finished": [{"current_coin": {"value_sompi": 9_990_000_000u64, "unspent": true}}],
        });
        assert_eq!(live_instances_tvl_sompi(&instances), Some(1_210_000_000));
        let mut row = json!({"instances": instances});
        stamp_template_tvl(&mut row);
        assert_eq!(row["tvl_sompi"], 1_210_000_000);
        assert_eq!(row["tvl_kas"], 12.1);
    }

    #[test]
    fn spent_coins_do_not_count_toward_tvl() {
        let instances = json!({
            "waiting": [{"current_coin": {"value_sompi": 100_000_000u64, "unspent": false}}],
            "active": [],
        });
        assert_eq!(live_instances_tvl_sompi(&instances), Some(0));
    }
}

#[cfg(test)]
mod gb3w2_v9_market {
    use super::*;
    // local check only (needs GB3W2_REG and GB3W2_LIVE): one market kind on v9 with its v8 kind as legacy.
    #[test]
    fn gb3w2_v9_market_kind() {
        let (Ok(regp), Ok(livep), Ok(kind)) = (
            std::env::var("GB3W2_REG"),
            std::env::var("GB3W2_LIVE"),
            std::env::var("GB3W2_KIND"),
        ) else {
            return;
        };
        std::env::set_var("COVEX_EVENT_TEMPLATE_REGISTRY", &regp);
        let raw: Value = serde_json::from_slice(&std::fs::read(&regp).unwrap()).unwrap();
        let base = std::path::Path::new(&regp).parent().unwrap().to_path_buf();
        let reg = parse_registry(&raw, &base).expect("registry parses");
        let k = reg.kind(&kind).expect("kind");
        assert_eq!(k.legacy.len(), 1, "v8 kept as legacy");
        let live: Value = serde_json::from_slice(&std::fs::read(&livep).unwrap()).unwrap();
        for (cid, row) in live.as_object().unwrap() {
            let r = hex::decode(row["redeem"].as_str().unwrap()).unwrap();
            assert!(
                split(k, &r).is_none(),
                "{cid}: a v8 redeem must not read as v9"
            );
            let v = k.version(&r);
            assert!(v.is_legacy_of(k), "{cid}: legacy");
            let (_, st, _) = split(v, &r).expect("legacy split");
            let s = state_json(&v.fields, &st).unwrap();
            for (n, x) in row["state"].as_object().unwrap() {
                assert_eq!(s.get(n), Some(x), "{cid}: field {n}");
            }
            eprintln!("legacy ok {} phase {}", &cid[..8], s["phase"]);
        }
        let l = crate::event_listings::listing_for(&kind, None).expect("house listing");
        assert!(
            crate::event_listings::v9_of(&l).is_some(),
            "house listing is v9"
        );
        let kl = kind_for_listing(k, &l);
        let mut ctor = Map::new();
        let owner = "f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caeb";
        let extra: Value =
            serde_json::from_str(&std::env::var("GB3W2_CTOR").unwrap_or("{}".into())).unwrap();
        for (n, v) in extra.as_object().unwrap() {
            ctor.insert(n.clone(), v.clone());
        }
        ctor.insert("init_owner".into(), json!(owner));
        let (redeem, state, fee, made) = build_create(
            &kl,
            &CreateRequest {
                ctor: ctor.clone(),
                ..Default::default()
            },
        )
        .expect("create");
        eprintln!(
            "create fee {:?} state {}",
            fee,
            serde_json::to_string(&state).unwrap()
        );
        assert!(!k.version(&redeem).is_legacy_of(k), "a new event is v9");
        assert_eq!(
            state["fee_vault"],
            json!(hex::encode(l.vault.hash)),
            "fee vault is the v9 vault"
        );
        let (_, th) =
            compile_file(&kl.source_file, &kl.source_sha256, made.as_ref().unwrap()).unwrap();
        eprintln!("template {th}");
        let mut sp = json!({"x": 1});
        crate::event_listings::v9_finish(&mut sp, &l, &redeem).expect("spawn");
        eprintln!(
            "spawn budget {} script {} bytes",
            sp["compute_budget"],
            sp["signature_script_hex"].as_str().unwrap().len() / 2
        );
        if let Ok(o) = std::env::var("GB3W2_OUT") {
            std::fs::write(o, serde_json::to_string(&json!({"redeem": hex::encode(&redeem), "ss": sp["signature_script_hex"], "w": sp["witness_hex"]})).unwrap()).unwrap();
        }
        let ok = verify_kind_redeem(&kl, &redeem, &ctor);
        assert!(ok.is_ok(), "record verifies: {:?}", ok.err());
        let found = crate::chain_discovery::recognise(&reg, &redeem).expect("crawler recognises");
        assert_eq!(found.0.kind, kind);
        if kind != "raffle" {
            let dep = build_deposit(
                k,
                made.as_ref().unwrap(),
                &DepositRequest {
                    covenant_id: "11".repeat(32),
                    coin_tx_id: "22".repeat(32),
                    coin_index: 0,
                    coin_value_sompi: std::env::var("GB3W2_VALUE")
                        .ok()
                        .and_then(|s| s.parse().ok())
                        .unwrap_or(0),
                    redeem_hex: hex::encode(&redeem),
                    choice: std::env::var("GB3W2_CHOICE")
                        .ok()
                        .and_then(|s| s.parse().ok())
                        .unwrap_or(0),
                    amount: std::env::var("GB3W2_AMOUNT")
                        .ok()
                        .and_then(|s| s.parse().ok())
                        .unwrap_or(100),
                    owner_pk_hex: owner.into(),
                    salt_hex: None,
                },
            );
            assert!(dep.is_ok(), "deposit: {:?}", dep.err());
            eprintln!("deposit ok");
        }
    }

    #[test]
    fn cc54_builtin_create_paths_are_retired() {
        assert!(RETIRE_CREATE);
        let (st, Json(v)) = retired();
        assert_eq!(st, StatusCode::GONE);
        assert_eq!(v["error"], "retired");
        assert!(v["message"].as_str().unwrap().contains("Studio"));
    }
}

#[cfg(test)]
mod legacy_v5_tests {
    //! Closing the old price and pool coins: a coin made on the v5 code (it has
    //! owner_claim) shares its state layout with the v7 legacy version, so the version pick must
    //! look at the entries the code carries, and a small coin must keep enough in the covenant to
    //! pass the node's storage mass limit.
    use super::*;

    fn dir() -> PathBuf {
        PathBuf::from(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/legacy-v5"
        ))
    }
    fn registry() -> EventRegistry {
        let raw = std::fs::read_to_string(dir().join("registry.json")).unwrap();
        parse_registry(&serde_json::from_str(&raw).unwrap(), &dir())
            .expect("legacy registry parses")
    }
    #[test]
    fn deposit_pool_genesis_refuses_wrapped_reserves_and_deadlines() {
        let reg = registry();
        let k = reg.kind("guess_pips").unwrap();
        let mut req: CreateRequest = serde_json::from_value(json!({
            "ctor": {"init_pool": i64::MAX, "stake": 100, "close_daa": 1,
                     "init_owner": "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
                     "attest_daa": 864_001, "refund_daa": 864_002,
                     "finalize_daa":864_003, "pay_daa":864_004, "resolve_window":30},
            "funding": {"outpoint_hex":"ab".repeat(32), "input_amount": 200_100_000,
                        "stake_sompi": 200_000_000, "spender_script_hex":"51"}
        })).unwrap();
        assert!(build_create(k, &req).unwrap_err().contains("deposit value"));
        req.ctor
            .insert("init_pool".into(), json!(MAX_SOMPI / EVENT_UNIT));
        assert!(build_create(k, &req)
            .unwrap_err()
            .contains("monetary range"));
        req.ctor.insert("init_pool".into(), json!(180));
        let (redeem, _, _, ctor) = build_create(k, &req).unwrap();
        let deposit = DepositRequest {
            covenant_id: "cd".repeat(32),
            coin_tx_id: "ef".repeat(32),
            coin_value_sompi: 200_000_000,
            redeem_hex: hex::encode(redeem),
            amount: 100,
            choice: 1234,
            owner_pk_hex: "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5".into(),
            ..Default::default()
        };
        let plan = build_deposit(k, &ctor.unwrap(), &deposit).unwrap();
        assert_eq!(plan["outputs"][0]["value_sompi"], 300_000_000);
        assert_eq!(plan["outputs"][1]["value_sompi"], 50_000_000);
        assert_eq!(plan["successor"]["state"]["pool"], 280);
        req.funding.as_mut().unwrap().stake_sompi -= 1;
        assert!(build_create(k, &req).unwrap_err().contains("step reserve"));
        req.ctor.insert("close_daa".into(), json!(i64::MAX));
        assert!(build_create(k, &req).unwrap_err().contains("Times:"));
    }

    #[test]
    fn deposit_raffle_accounts_for_each_ticket_and_both_coins() {
        assert_eq!(
            crate::compiler::silverc_binary_sha256().as_deref(),
            Some(PIN)
        );
        let reg = registry();
        let k = reg.kind("raffle").unwrap();
        let create: CreateRequest = serde_json::from_value(json!({"ctor": {
            "init_owner": "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
            "commit": hex::encode(blake2b_simd::Params::new().hash_length(32).hash(&[0x5a;32]).as_bytes()),
            "fee_bps":k.listing_fee_bps.unwrap_or(200), "ticket":100_000_001,
            "close_daa":1000, "attest_daa":1100, "finalize_daa":2000,
            "reveal_daa":3000, "refund_daa":9000, "resolve_ts":1700000000, "resolve_window":86400
        }})).unwrap();
        let (redeem, _, _, ctor) = build_create(k, &create).unwrap();
        let ctor = ctor.unwrap();
        let mut req = DepositRequest {
            covenant_id: "cd".repeat(32),
            coin_tx_id: "ef".repeat(32),
            coin_value_sompi: RAFFLE_GAS,
            redeem_hex: hex::encode(redeem),
            owner_pk_hex: "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5".into(),
            ..Default::default()
        };
        for (start, count, receipts, value, salt) in [
            (0, 3, 1, 350_000_003u64, "ab"),
            (3, 2, 2, 550_000_005u64, "bc"),
        ] {
            req.amount = count;
            req.salt_hex = Some(salt.repeat(32));
            let mut plan = build_deposit(k, &ctor, &req).unwrap();
            crate::chain_discovery::add_successor_payload(k, &mut plan);
            assert!(plan["payload_hex"].as_str().is_some_and(|s| !s.is_empty()));
            assert_eq!(plan["entry"], "buy");
            for flag in ["signed", "submit", "broadcast", "engine_checked"] {
                assert_eq!(plan[flag], false);
            }
            assert_eq!(plan["inputs"].as_array().unwrap().len(), 1);
            assert_eq!(plan["inputs"][0]["value_sompi"], req.coin_value_sompi);
            assert_eq!(plan["inputs"][0]["sig_slots"], json!([]));
            assert_eq!(plan["outputs"].as_array().unwrap().len(), 2);
            assert_eq!(plan["outputs"][0]["value_sompi"], value);
            assert_eq!(plan["outputs"][1]["value_sompi"], 50_000_000);
            assert_eq!(
                plan["receipt"]["redeem_hex"],
                plan["outputs"][1]["redeem_hex"]
            );
            assert_eq!(plan["receipt"]["side"], start);
            assert_eq!(plan["receipt"]["amount"], count);
            assert_eq!(plan["successor"]["state"]["tickets"], start + count);
            assert_eq!(plan["successor"]["state"]["receipts"], receipts);
            assert_eq!(plan["funding_input_needed"], true);
            for output in plan["outputs"].as_array().unwrap() {
                assert_eq!(output["covenant"]["covenant_id"], req.covenant_id);
                assert_eq!(output["covenant"]["authorizing_input"], 0);
                let bytes = hex::decode(output["redeem_hex"].as_str().unwrap()).unwrap();
                assert_eq!(output["script_public_key_hex"], p2sh_spk_hex(&bytes));
            }
            // Exercise the unsigned amount ledger only, without claiming VM acceptance.
            let mut release = SpendRequest {
                entry: Some("release".into()),
                covenant_id: req.covenant_id.clone(),
                coin_tx_id: "aa".repeat(32),
                redeem_hex: plan["successor"]["redeem_hex"].as_str().unwrap().into(),
                coin_value_sompi: value,
                receipt: Some(ReceiptIn {
                    tx_id: "aa".repeat(32),
                    index: 1,
                    value_sompi: RECEIPT_VALUE_SOMPI,
                    redeem_hex: plan["receipt"]["redeem_hex"].as_str().unwrap().into(),
                }),
                outputs: vec![OutputIn {
                    script_public_key_hex: format!("20{}ac", req.owner_pk_hex),
                    value_sompi: value + RECEIPT_VALUE_SOMPI,
                    covenant_bound: false,
                }],
                ..Default::default()
            };
            assert_eq!(
                build_spend(k, &release, false).unwrap()["funding_input_needed"],
                false
            );
            release.outputs[0].value_sompi += 1;
            assert_eq!(
                build_spend(k, &release, false).unwrap()["funding_input_needed"],
                true
            );
            release.coin_value_sompi = u64::MAX - RECEIPT_VALUE_SOMPI + 1;
            assert!(build_spend(k, &release, false)
                .unwrap_err()
                .contains("input total"));
            release.coin_value_sompi = value;
            release.receipt.as_mut().unwrap().index = 0;
            release.coin_tx_id = "AA".repeat(32);
            assert!(build_spend(k, &release, false)
                .unwrap_err()
                .contains("distinct outpoints"));
            req.coin_tx_id = "de".repeat(32);
            req.coin_value_sompi = value;
            req.redeem_hex = plan["successor"]["redeem_hex"].as_str().unwrap().to_owned();
        }
    }

    #[test]
    fn public_diagnostic_explains_the_raffle_commit_and_reveal_order() {
        let reg = registry();
        let raffle = reg.kind("raffle").unwrap();
        let mut req: CreateRequest = serde_json::from_value(json!({"ctor": {
            "fee_bps":raffle.listing_fee_bps.unwrap_or(200), "ticket":100_000_000,
            "close_daa":10, "attest_daa":11, "finalize_daa":12,
            "reveal_daa":13, "refund_daa":14, "resolve_ts":100, "resolve_window":30,
        }}))
        .unwrap();
        for commit in [
            None,
            Some("bad".to_string()),
            Some("11".repeat(31)),
            Some("11".repeat(33)),
        ] {
            if let Some(value) = commit {
                req.ctor.insert("commit".into(), json!(value));
            }
            let reason = build_create(raffle, &req).unwrap_err();
            assert_eq!(reason, "Set commit to the BLAKE2b-256 hash of the creator's fresh 32-byte secret. Reveal the secret only after the signed price round.");
            assert!(!reason.to_ascii_lowercase().contains("koracle"));
        }
        req.ctor.insert("commit".into(), json!("00".repeat(32)));
        assert_eq!(
            build_create(raffle, &req).unwrap_err(),
            "commit must be blake2b of a fresh secret."
        );
    }

    fn coin(file: &str) -> (String, String, String, u64) {
        let v: Value =
            serde_json::from_str(&std::fs::read_to_string(dir().join(file)).unwrap()).unwrap();
        (
            v["covenant_id"].as_str().unwrap().into(),
            v["redeem_hex"].as_str().unwrap().into(),
            v["current_coin"]["tx_id"].as_str().unwrap().into(),
            v["current_coin"]["value_sompi"].as_u64().unwrap(),
        )
    }
    fn owner_of(k: &Kind, redeem: &[u8]) -> String {
        let (_, st, _) = split(k, redeem).unwrap();
        let _ = st;
        // init_owner sits in the code as a 32 byte push; the constructor value is the one the fixture was built with.
        hex::encode([
            246u8, 149, 168, 150, 235, 192, 91, 171, 178, 98, 99, 194, 130, 187, 184, 215, 38, 192,
            229, 65, 143, 167, 114, 152, 215, 9, 119, 49, 69, 229, 202, 235,
        ])
    }

    #[test]
    fn a_v5_coin_gets_the_version_that_has_owner_claim() {
        let reg = registry();
        for (kind, file) in [
            ("price_event", "price_event_49811928.json"),
            ("pool_event", "pool_event_23098fe9.json"),
        ] {
            let (_, redeem_hex, _, _) = coin(file);
            let redeem = hex::decode(redeem_hex).unwrap();
            let current = reg.kind(kind).unwrap();
            let v = current.version(&redeem);
            assert!(
                v.is_legacy_of(current),
                "{kind}: an old coin is a legacy version"
            );
            assert!(
                v.entries.get("owner_claim").is_some(),
                "{kind}: the version must name owner_claim"
            );
            assert!(
                v.entries.get("sweep").is_none(),
                "{kind}: it is not the v7 code"
            );
        }
    }

    #[test]
    fn a_single_fitting_version_is_still_taken_as_before() {
        let reg = registry();
        let (_, redeem_hex, _, _) = coin("price_event_49811928.json");
        let redeem = hex::decode(redeem_hex).unwrap();
        let v5 = reg
            .kind("price_event")
            .unwrap()
            .legacy
            .iter()
            .find(|l| l.entries.get("owner_claim").is_some())
            .unwrap();
        // Asked through the v5 version itself, it stays the v5 version.
        assert!(std::ptr::eq(v5.version(&redeem), v5));
    }

    #[test]
    fn owner_claim_of_a_small_finished_coin_passes_the_storage_mass_limit() {
        let reg = registry();
        for (kind, file) in [
            ("price_event", "price_event_49811928.json"),
            ("pool_event", "pool_event_23098fe9.json"),
        ] {
            let (cid, redeem_hex, tx, value) = coin(file);
            let redeem = hex::decode(&redeem_hex).unwrap();
            let k = reg.kind(kind).unwrap().version(&redeem);
            let owner = owner_of(k, &redeem);
            let req = OwnerClaimRequest {
                covenant_id: cid,
                coin_tx_id: tx,
                coin_index: 0,
                coin_value_sompi: value,
                redeem_hex,
                owner_pk: owner,
                leave_sompi: None,
                network_fee_sompi: None,
            };
            let plan = build_owner_claim(k, &req).unwrap_or_else(|e| panic!("{kind}: {e}"));
            if let Ok(dir) = std::env::var("COVEX_DUMP_PLAN_DIR") {
                std::fs::write(format!("{dir}/{kind}.plan.json"), plan.to_string()).unwrap();
            }
            let out0 = plan["outputs"][0]["value_sompi"].as_u64().unwrap();
            let out1 = plan["outputs"][1]["value_sompi"].as_u64().unwrap();
            let fee = plan["network_fee_sompi"].as_u64().unwrap();
            assert!(
                out0 >= value.div_ceil(100),
                "{kind}: at least 1 percent stays"
            );
            assert_eq!(
                out0 + out1 + fee,
                value,
                "{kind}: every sompi is accounted for"
            );
            assert!(
                owner_claim_mass(value, out0, fee).unwrap() <= OWNER_CLAIM_SAFE_MASS,
                "{kind}: storage mass {:?}",
                owner_claim_mass(value, out0, fee)
            );
            assert!(
                out1 > 0 && out1 > value / 40,
                "{kind}: the owner takes a real share ({out1})"
            );
            let mut full = plan.clone();
            crate::chain_discovery::add_successor_payload(k, &mut full);
            let ss =
                hex::decode(full["inputs"][0]["signature_script_hex"].as_str().unwrap()).unwrap();
            let budget = full["inputs"][0]["compute_budget"].as_u64().unwrap() as u16;
            let payload_len = full["payload_hex"].as_str().map_or(0, |h| h.len() / 2);
            let mass = owner_claim_compute_mass(&ss, budget, payload_len);
            eprintln!("{kind}: budget {budget} payload {payload_len} mass {mass} fee {fee} leave {out0} payout {out1}");
            // The node said 1473600 (mass 14736) for the price coin when it carried the generic budget of 78.
            if kind == "price_event" {
                assert_eq!(
                    owner_claim_compute_mass(&ss, 78, payload_len),
                    14_736,
                    "the mass the node reported for the live price coin"
                );
            }
            assert!(
                budget <= OWNER_CLAIM_BUDGET_MEASURED,
                "{kind}: committed budget {budget}"
            );
            let size = crate::broadcast::node_estimated_serialized_size(
                &owner_claim_tx(&ss, payload_len),
                &[true, false],
            );
            let transient = crate::broadcast::node_normalized_transient_mass(
                &owner_claim_tx(&ss, payload_len),
                &[true, false],
            );
            let fee_mass = owner_claim_fee_mass(&ss, budget, payload_len);
            eprintln!(
                "{kind}: size {size} transient {transient} compute {mass} fee mass {fee_mass}"
            );
            if kind == "price_event" {
                assert_eq!(
                    transient, 12_412,
                    "the normalized transient mass the node reported for the live price claim"
                );
            }
            assert_eq!(fee_mass, mass.max(transient));
            assert!(
                fee >= fee_mass * 100 && fee <= fee_mass * 100 * 105 / 100 + 1_000,
                "{kind}: fee {fee} is the relay fee plus a small margin (mass {fee_mass})"
            );
            assert_eq!(plan["entry"], "owner_claim");
            assert_eq!(
                plan["inputs"][0]["sig_slots"].as_array().map(|a| a.len()),
                Some(1),
                "{kind}: one wallet signature slot"
            );
        }
    }

    #[test]
    fn a_big_coin_keeps_only_one_percent_and_a_tiny_coin_is_refused_plainly() {
        // 100 KAS: 1 percent staying already passes.
        assert_eq!(
            mass_safe_claim_leave(10_000_000_000, 50_000, 100_000_000).unwrap(),
            100_000_000
        );
        // 0.125 KAS: 1 percent would weigh over the limit, so more stays.
        let l = mass_safe_claim_leave(12_500_000, 50_000, 125_000).unwrap();
        assert!(
            l > 125_000
                && owner_claim_mass(12_500_000, l, 50_000).unwrap() <= OWNER_CLAIM_SAFE_MASS
        );
        // The smallest passing amount is chosen (one sompi less fails).
        assert!(owner_claim_mass(12_500_000, l - 1, 50_000).unwrap() > OWNER_CLAIM_SAFE_MASS);
        // 0.02 KAS cannot be split at all.
        assert!(mass_safe_claim_leave(2_000_000, 50_000, 20_000).is_err());
    }
}
