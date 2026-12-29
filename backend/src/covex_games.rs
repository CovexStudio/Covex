//! Connect 4, checkers and the dead man's switch.
//!
//! The covenant scripts decide everything: legal moves, wins, draws, timeouts, check in,
//! deadline, trigger and the fee kept in the Covex fee vault. This module only builds
//! unsigned plans. It mirrors the script rules so a player never signs a move the script
//! would refuse, fills the input sequence for the relative lock entries (timeout, trigger),
//! and sets the outputs the script requires. It never signs, never holds a key and never
//! submits. Wallets sign and submit through POST /covenant/broadcast (engine accept gate).
//!
//! Routes:
//! - GET  /games/kinds                       the three kinds, limits, fee vault, start states
//! - POST /games/:kind/prepare-create        starting state, redeem and (with funding) the v1 genesis plan
//! - POST /games/:kind/prepare-action        unsigned plan for one action on the current coin
//!
//! Instances are recorded and listed through the event template routes (POST
//! /events/templates/:kind/instances, GET /events/templates); only coins with the Covex fee
//! vault are listed (vault_ok).

use axum::extract::Path;
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::event_templates::{self as et, Kind};

pub const KINDS: [&str; 3] = ["connect4", "checkers", "dead_switch"];
pub const MIN_STAKE: u64 = 1_000_000_000; // 10 KAS, so a 1% fee output is at least 0.2 KAS (KIP-9 storage mass)
pub const MAX_STAKE: u64 = 100_000_000_000_000;
pub const MIN_SWITCH: u64 = 2_000_000_000; // 20 KAS
pub const MOVE_FEE: u64 = 100_000; // script cap per move, resign, timeout
pub const FEE_CAP: u64 = 5_000_000; // script cap per payout
pub const NET_MOVE: u64 = 30_000; // network fee this builder takes per move (pre v5 coins)
/// Dead switch check in: the entry weighs about 3108 grams at budget 13, so the node wants about
/// 310800 sompi. 0.006 KAS clears that twice over and stays far under the script FEE_CAP (0.05 KAS);
/// the 0.1 KAS gas a switch starts with pays about 16 check ins.
pub const NET_CHECKIN: u64 = 600_000;
/// Batch v5: a move, reveal, forfeit or timeout takes this network fee from the coin (script cap
/// MOVE_FEE 0.03 KAS; about 1.7 to 2.2 KAS milli at 100 sompi per gram of mass).
pub const NET_CANCEL: u64 = 3_000_000; // checkers cancel at budget 13 needs about 2.09M; FEE_CAP 5M
pub const NET_MOVE_V5: u64 = 2_900_000; // checkers resign at budget 17 needs 2.53M; MOVE_FEE cap is 3M
pub const NET_PAYOUT: u64 = 2_000_000; // network fee per payout: a claim weighs about 11k to 15k grams, so 0.02 KAS clears the 100 sompi/gram relay minimum (the script allows FEE_CAP)
pub const GAS: u64 = 10_000_000; // 0.1 KAS each player adds for move fees; it goes to the payouts

type Reply = (StatusCode, Json<Value>);
fn fail(msg: impl Into<String>) -> Reply {
    (
        StatusCode::BAD_REQUEST,
        Json(json!({"success": false, "error": msg.into()})),
    )
}

// ── Fee vault ──────────────────────────────────────────────────────────────────

#[derive(Clone, Debug)]
pub struct Vault {
    pub hash: [u8; 32],
    pub owner_pk_hex: String,
    pub redeem_hex: String,
}

fn registry_json() -> Option<Value> {
    let path = std::env::var("COVEX_EVENT_TEMPLATE_REGISTRY")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| et::DEFAULT_REGISTRY.to_string());
    serde_json::from_slice(&std::fs::read(path.trim()).ok()?).ok()
}

/// The Covex fee vault of a kind, from the registry ("fee": {"vault_hash_hex", ...}).
pub fn vault_of(kind: &str) -> Option<Vault> {
    let v = registry_json()?;
    let k = v
        .get("kinds")?
        .as_array()?
        .iter()
        .find(|k| k.get("kind").and_then(Value::as_str) == Some(kind))?;
    let f = k.get("fee")?;
    let hash: [u8; 32] = hex::decode(f.get("vault_hash_hex")?.as_str()?)
        .ok()?
        .try_into()
        .ok()?;
    let redeem_hex = f
        .get("vault_redeem_hex")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if !redeem_hex.is_empty()
        && crate::compiler::blake2b256_hex(&hex::decode(&redeem_hex).ok()?) != hex::encode(hash)
    {
        return None;
    }
    Some(Vault {
        hash,
        owner_pk_hex: f
            .get("vault_owner_pk_hex")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        redeem_hex,
    })
}

/// the fee owner is set at create. Fee keys a creator may name besides its own key
/// (the Covex house instances use the test wallet key).
pub const HOUSE_FEE_OWNERS: &[&str] =
    &["f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caeb"];

/// The same CovexFeeVault code with `owner` in its owner state field: the creator's own vault.
/// The vault redeem starts 6b 20 <owner 32> 6c, so only the owner key differs.
pub fn vault_for(kind: &str, owner_hex: &str) -> Option<Vault> {
    let base = vault_of(kind)?;
    let owner = owner_hex.trim().to_ascii_lowercase();
    let ob = hex::decode(&owner).ok().filter(|b| b.len() == 32)?;
    secp256k1::XOnlyPublicKey::from_slice(&ob).ok()?;
    let old = base.owner_pk_hex.to_ascii_lowercase();
    if old.len() != 64
        || !base.redeem_hex.starts_with(&format!("6b20{old}6c"))
        || base.redeem_hex.matches(&old).count() != 1
    {
        return None;
    }
    let redeem_hex = base.redeem_hex.replacen(&old, &owner, 1);
    let hash: [u8; 32] = hex::decode(crate::compiler::blake2b256_hex(
        &hex::decode(&redeem_hex).ok()?,
    ))
    .ok()?
    .try_into()
    .ok()?;
    Some(Vault {
        hash,
        owner_pk_hex: owner,
        redeem_hex,
    })
}

/// an event listed on Covex. The event creator picked fee_bps once at publish; every
/// game of the event pays that fee as its own coin to the event's one ListingFeeVault.
#[derive(Clone, Debug)]
pub struct Listing {
    pub owner_pk_hex: String,
    pub listing_id_hex: String,
    pub fee_bps: i64,
    pub vault: Vault,
    pub entries: Value,
    pub house: bool,
    /// v8 (on-chain close): the EventListing covenant id and its open/closed redeems.
    pub listing_cid: Option<String>,
    pub listing_open_redeem_hex: Option<String>,
    pub listing_closed_redeem_hex: Option<String>,
    pub listing_entries: Value,
    pub title: Option<String>,
    /// A v7 vault kept only so its owner can withdraw what earlier games paid (no new games).
    pub legacy: bool,
}

pub fn listing_from(l: &Value) -> Option<Listing> {
    let redeem_hex = l.get("vault_redeem_hex")?.as_str()?.to_string();
    let hash: [u8; 32] = hex::decode(l.get("vault_hash_hex")?.as_str()?)
        .ok()?
        .try_into()
        .ok()?;
    if crate::compiler::blake2b256_hex(&hex::decode(&redeem_hex).ok()?) != hex::encode(hash) {
        return None;
    }
    let owner = l.get("owner_pk_hex")?.as_str()?.to_ascii_lowercase();
    Some(Listing {
        owner_pk_hex: owner.clone(),
        listing_id_hex: l
            .get("listing_id_hex")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        fee_bps: l.get("fee_bps")?.as_i64()?,
        vault: Vault {
            hash,
            owner_pk_hex: owner,
            redeem_hex,
        },
        entries: l.get("vault_entries").cloned().unwrap_or(Value::Null),
        house: l.get("house").and_then(Value::as_bool).unwrap_or(false),
        listing_cid: l
            .get("listing_cid_hex")
            .and_then(Value::as_str)
            .map(|s| s.to_ascii_lowercase()),
        listing_open_redeem_hex: l
            .get("listing_open_redeem_hex")
            .and_then(Value::as_str)
            .map(str::to_string),
        listing_closed_redeem_hex: l
            .get("listing_closed_redeem_hex")
            .and_then(Value::as_str)
            .map(str::to_string),
        listing_entries: l.get("listing_entries").cloned().unwrap_or(Value::Null),
        title: l.get("title").and_then(Value::as_str).map(str::to_string),
        legacy: l.get("legacy").and_then(Value::as_bool).unwrap_or(false),
    })
}

fn legacy_of(v: Option<&Value>) -> Vec<Listing> {
    v.and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .iter()
        .filter_map(|x| {
            listing_from(x).map(|mut l| {
                l.legacy = true;
                l
            })
        })
        .collect()
}

/// The listing (event) of a kind from the event registry (fee.listing).
pub fn listing_of(kind: &str) -> Option<Listing> {
    let v = registry_json()?;
    let k = v
        .get("kinds")?
        .as_array()?
        .iter()
        .find(|k| k.get("kind").and_then(Value::as_str) == Some(kind))?;
    listing_from(k.pointer("/fee/listing")?)
}

/// Built-in event kinds and chess tables, including historical vaults.
pub(crate) fn registry_listings() -> Vec<(String, Listing)> {
    let mut out = vec![];
    if let Some(v) = registry_json() {
        for k in v
            .get("kinds")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
        {
            if let (Some(n), Some(l)) = (
                k.get("kind").and_then(Value::as_str),
                k.pointer("/fee/listing").and_then(listing_from),
            ) {
                out.push((n.to_string(), l));
            }
            if let Some(n) = k.get("kind").and_then(Value::as_str) {
                for l in legacy_of(k.pointer("/fee/listing_legacy")) {
                    out.push((n.to_string(), l));
                }
            }
        }
    }
    let path = std::env::var("COVEX_CHESS_TABLE_REGISTRY")
        .unwrap_or_else(|_| crate::chess_tables::DEFAULT_REGISTRY.into());
    if let Some(v) = std::fs::read(path.trim())
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
    {
        for t in v
            .get("tables")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
        {
            let key = format!(
                "chess:{}",
                t.get("template_hash").and_then(Value::as_str).unwrap_or("")
            );
            if let Some(l) = t.pointer("/fee/listing").and_then(listing_from) {
                out.push((key.clone(), l));
            }
            for l in legacy_of(t.pointer("/fee/listing_legacy")) {
                out.push((key.clone(), l));
            }
        }
    }
    out
}

/// Every listing Covex knows, for the vault page and builders.
pub fn all_listings() -> Vec<(String, Listing)> {
    let mut out = registry_listings();
    for (k, v) in crate::event_listings::third_party() {
        if let Some(l) = listing_from(&v) {
            out.push((k, l));
        }
    }
    out
}

/// The creator key of a coin.
fn creator_of(kind: &str, st: &Map<String, Value>) -> String {
    let k = if kind == "dead_switch" {
        "holder_pk"
    } else {
        "p1_pk"
    };
    st.get(k)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase()
}

/// The fee vault a coin pays: the creator's own vault, a house fee key's vault, or (coins made
/// before ) the registry vault. None when the fee_vault hash is none of these.
pub fn coin_vault(kind: &str, st: &Map<String, Value>) -> Option<Vault> {
    let h = st
        .get("fee_vault")
        .and_then(Value::as_str)?
        .to_ascii_lowercase();
    if let Some(l) = crate::event_listings::listing_by_vault(kind, &h) {
        return Some(l.vault);
    }
    let mut keys: Vec<String> = vec![creator_of(kind, st)];
    keys.extend(HOUSE_FEE_OWNERS.iter().map(|k| k.to_string()));
    keys.iter()
        .filter_map(|k| vault_for(kind, k))
        .chain(vault_of(kind))
        .find(|v| hex::encode(v.hash) == h)
}

/// Listing and create guard: a kind with a fee_vault field lists only coins whose fee vault is
/// known (creator, house key, or the legacy registry vault).
pub fn vault_ok(kind: &str, state: &Map<String, Value>) -> bool {
    let vault = match state.get("fee_vault").and_then(Value::as_str) {
        None => return true,
        Some(_) => coin_vault(kind, state).is_some(),
    };
    vault && start_ok(kind, state)
}

/// A coin still waiting for its second player must carry the honest starting position, so a
/// joiner is never shown a game that was set up part played (the script plays on from any state).
pub fn start_ok(kind: &str, st: &Map<String, Value>) -> bool {
    let n = |k: &str| st.get(k).and_then(Value::as_i64).unwrap_or(-1);
    let s = |k: &str| {
        st.get(k)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase()
    };
    let fee = (100..=200).contains(&n("fee_bps"));
    match kind {
        "dead_switch" => {
            fee && (600..=3_153_600_000).contains(&n("interval")) && s("heir_pk") != s("holder_pk")
        }
        "connect4" | "checkers" => {
            if !fee
                || !(MIN_STAKE as i64..=MAX_STAKE as i64).contains(&n("stake"))
                || !(600..=8_640_000).contains(&n("move_window"))
            {
                return false;
            }
            if n("phase") != 0 {
                return true;
            }
            let zero = "00".repeat(32);
            let seat_ok = !st.contains_key("commit")
                || (s("commit").len() == 64 && s("commit") != zero && s("salt") == zero);
            let base = seat_ok
                && n("turn") == 1
                && n("winner") == 0
                && s("p2_pk") == zero
                && s("p1_pk") != zero;
            if kind == "connect4" {
                base && n("moves") == 0 && s("board") == "00".repeat(42)
            } else {
                let b = hex::encode(checkers_start());
                base && n("plies") == 0
                    && n("chain_sq") == 64
                    && n("last_kind") == 0
                    && n("last_to") == 64
                    && n("draw_offer") == 0
                    && n("left1") == 12
                    && n("left2") == 12
                    && s("board") == b
                    && s("prev") == b
            }
        }
        _ => true,
    }
}

fn vault_spk(v: &Vault) -> String {
    format!("aa20{}87", hex::encode(v.hash))
}
fn p2pk_spk(pk: &str) -> String {
    format!("20{pk}ac")
}

// ── Helpers ────────────────────────────────────────────────────────────────────

fn kind_of(name: &str) -> Result<Kind, String> {
    if !KINDS.contains(&name) {
        return Err("Unknown game kind. Kinds: connect4, checkers, dead_switch.".into());
    }
    let reg = et::load_registry()?;
    reg.kind(name)
        .cloned()
        .ok_or_else(|| "This game is not installed in the template registry yet.".to_string())
}
fn int(m: &Map<String, Value>, k: &str) -> Result<i64, String> {
    m.get(k)
        .and_then(|v| {
            v.as_i64()
                .or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()))
        })
        .ok_or(format!("{k} must be an integer."))
}
fn hexk(m: &Map<String, Value>, k: &str) -> Result<String, String> {
    let s = m
        .get(k)
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .ok_or(format!("{k} is needed."))?;
    let b = hex::decode(&s).map_err(|_| format!("{k} must be hex."))?;
    if b.len() != 32 {
        return Err(format!("{k} must be 32 bytes."));
    }
    Ok(s)
}
fn xonly(m: &Map<String, Value>, k: &str) -> Result<String, String> {
    let s = hexk(m, k)?;
    secp256k1::XOnlyPublicKey::from_slice(&hex::decode(&s).unwrap())
        .map_err(|_| format!("{k} is not an x only public key."))?;
    Ok(s)
}
fn board_of(m: &Map<String, Value>, n: usize) -> Result<Vec<u8>, String> {
    let b =
        hex::decode(m.get("board").and_then(Value::as_str).unwrap_or("")).map_err(|_| "board")?;
    if b.len() != n {
        return Err("board".into());
    }
    Ok(b)
}

pub fn checkers_start() -> Vec<u8> {
    let mut v = vec![0u8; 64];
    for r in 0..8 {
        for c in 0..8 {
            if (r + c) % 2 == 1 {
                if r < 3 {
                    v[r * 8 + c] = 1;
                }
                if r > 4 {
                    v[r * 8 + c] = 3;
                }
            }
        }
    }
    v
}

/// Compute budget per entry (10,000 script units each), measured in the engine tests plus margin.
pub fn budget(kind: &str, entry: &str) -> u64 {
    match (kind, entry) {
        ("checkers", "step" | "jump" | "resign" | "accept_draw") => 17,
        ("checkers", "join" | "cancel") => 13,
        ("connect4", "move") => 14,
        ("connect4", "join" | "cancel" | "resign") => 13,
        // batch v5, measured in the replay2 gate: c4 about 24k units, checkers about 51k
        ("connect4", "reveal" | "forfeit") => 5,
        ("checkers", "reveal" | "forfeit") => 8,
        ("dead_switch", "check_in" | "cancel") => 13,
        _ => 7,
    }
}

// ── Starting states ────────────────────────────────────────────────────────────

#[derive(Deserialize, Debug, Clone, Default)]
pub struct CreateIn {
    pub creator_pk: String,
    #[serde(default)]
    pub stake_sompi: u64,
    #[serde(default)]
    pub fee_bps: Option<i64>,
    #[serde(default)]
    pub move_window_daa: Option<i64>,
    #[serde(default)]
    pub interval_daa: Option<i64>,
    #[serde(default)]
    pub heir_pk: Option<String>,
    #[serde(default)]
    pub deposit_sompi: Option<u64>,
    #[serde(default)]
    pub funding: Option<et::FundingIn>,
    /// the key that alone may withdraw the fee (default: the creator key).
    #[serde(default)]
    pub fee_owner_pk: Option<String>,
    /// Batch v5 (connect4, checkers): blake2b(secret) of a fresh 32 byte secret the opener's page
    /// keeps until reveal; the first mover is drawn from it and the joiner's salt.
    #[serde(default)]
    pub commit_hex: Option<String>,
    /// v8: the event (listing) the game is created in; the house event of the kind when absent.
    #[serde(default)]
    pub listing_id_hex: Option<String>,
}

/// The fee owner a create names: the creator itself or a house fee key.
pub fn fee_owner_of(req: &CreateIn, creator: &str) -> Result<String, String> {
    let o = req
        .fee_owner_pk
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| creator.to_string());
    if o != creator && !HOUSE_FEE_OWNERS.contains(&o.as_str()) {
        return Err("The fee owner is the creator's own key (or a Covex house fee key).".into());
    }
    Ok(o)
}

pub fn start_state(
    kind: &str,
    req: &CreateIn,
    vault: &Vault,
) -> Result<(Map<String, Value>, u64), String> {
    let mut m = Map::new();
    m.insert(
        "creator_pk".into(),
        json!(req.creator_pk.trim().to_ascii_lowercase()),
    );
    let creator = xonly(&m, "creator_pk")?;
    // the game pays the event fee (set by the event creator at publish) to the
    // event's one fee vault; a game starter never picks either.
    if req.listing_id_hex.is_some()
        && crate::event_listings::listing_for(kind, req.listing_id_hex.as_deref()).is_none()
    {
        return Err("No open event of this kind has that listing id.".into());
    }
    let (fee, v) = match crate::event_listings::listing_for(kind, req.listing_id_hex.as_deref()) {
        Some(listing) => {
            if req.fee_bps.is_some_and(|f| f != listing.fee_bps) {
                return Err(format!("The fee of this event is {}% (set by the event creator at publish); a game cannot choose another fee.", listing.fee_bps as f64 / 100.0));
            }
            (listing.fee_bps, hex::encode(listing.vault.hash))
        }
        None => {
            // A registry without an event fee vault (older registries): the rule.
            let fee = req.fee_bps.unwrap_or(200);
            if !(100..=200).contains(&fee) {
                return Err("The fee is 1% to 2% (100 to 200 basis points).".into());
            }
            let owner = fee_owner_of(req, &creator)?;
            (
                fee,
                hex::encode(
                    vault_for(kind, &owner)
                        .unwrap_or_else(|| vault.clone())
                        .hash,
                ),
            )
        }
    };
    let z = "00".repeat(32);
    match kind {
        "dead_switch" => {
            let iv = req.interval_daa.unwrap_or(864_000 * 30);
            if !(600..=3_153_600_000).contains(&iv) {
                return Err(
                    "The interval is 600 to 3153600000 DAA (one minute to about ten years).".into(),
                );
            }
            let mut h = Map::new();
            h.insert(
                "heir_pk".into(),
                json!(req
                    .heir_pk
                    .clone()
                    .unwrap_or_default()
                    .trim()
                    .to_ascii_lowercase()),
            );
            let heir = xonly(&h, "heir_pk")?;
            if heir == creator {
                return Err("The beneficiary must be another key.".into());
            }
            let dep = req.deposit_sompi.unwrap_or(0);
            if dep < MIN_SWITCH + GAS {
                return Err("A switch starts with at least 20.1 KAS: check_in must leave 20 KAS in the coin, and the 0.1 KAS above it pays the check in fees.".into());
            }
            let st = json!({"fee_bps": fee, "interval": iv, "checkins": 0, "holder_pk": creator, "heir_pk": heir, "fee_vault": v});
            Ok((st.as_object().unwrap().clone(), dep))
        }
        "connect4" | "checkers" => {
            let stake = req.stake_sompi;
            if !(MIN_STAKE..=MAX_STAKE).contains(&stake) {
                return Err("The stake per player is at least 10 KAS.".into());
            }
            let w = req.move_window_daa.unwrap_or(36_000);
            if !(600..=8_640_000).contains(&w) {
                return Err(
                    "The move window is 600 to 8640000 DAA (one minute to ten days).".into(),
                );
            }
            let commit = req
                .commit_hex
                .as_deref()
                .map(|h| h.trim().to_ascii_lowercase())
                .unwrap_or_default();
            if commit.len() != 64 || hex::decode(&commit).is_err() || commit == z {
                return Err("Send commit_hex: blake2b of a fresh 32 byte secret your page keeps until reveal (the first mover is drawn on chain).".into());
            }
            let st = if kind == "connect4" {
                json!({"phase": 0, "stake": stake, "fee_bps": fee, "move_window": w, "turn": 1, "moves": 0, "winner": 0,
                       "board": "00".repeat(42), "p1_pk": creator, "p2_pk": z, "fee_vault": v, "commit": commit, "salt": z})
            } else {
                let b = hex::encode(checkers_start());
                json!({"phase": 0, "stake": stake, "fee_bps": fee, "move_window": w, "turn": 1, "plies": 0, "winner": 0,
                       "chain_sq": 64, "last_kind": 0, "last_to": 64, "draw_offer": 0, "left1": 12, "left2": 12,
                       "board": b, "prev": b, "p1_pk": creator, "p2_pk": z, "fee_vault": v, "commit": commit, "salt": z})
            };
            Ok((st.as_object().unwrap().clone(), stake + GAS))
        }
        _ => Err("Unknown game kind.".into()),
    }
}

// ── Rules (mirror of the scripts) ──────────────────────────────────────────────

fn c4_cell(b: &[u8], r: i64, c: i64) -> Option<u8> {
    ((0..6).contains(&r) && (0..7).contains(&c)).then(|| b[(r * 7 + c) as usize])
}

/// Landing row of a disc in column col, and the win line (dir, off) through it if any.
pub fn c4_drop(board: &[u8], col: i64, turn: u8) -> Result<(i64, i64, i64, Vec<u8>), String> {
    if !(0..7).contains(&col) {
        return Err("Columns are 0 to 6.".into());
    }
    let row = (0..6)
        .find(|r| board[(r * 7 + col) as usize] == 0)
        .ok_or("That column is full.")?;
    let mut nb = board.to_vec();
    nb[(row * 7 + col) as usize] = turn;
    for (dir, dr, dc) in [(1i64, 0i64, 1i64), (2, 1, 0), (3, 1, 1), (4, 1, -1)] {
        for off in 0..4 {
            if (0..4)
                .all(|k| c4_cell(&nb, row + (k - off) * dr, col + (k - off) * dc) == Some(turn))
            {
                return Ok((row, dir, off, nb));
            }
        }
    }
    Ok((row, 0, 0, nb))
}

fn ck_at(b: &[u8], r: i64, c: i64) -> Option<u8> {
    ((0..8).contains(&r) && (0..8).contains(&c)).then(|| b[(r * 8 + c) as usize])
}
fn side_of(p: u8) -> u8 {
    match p {
        1 | 2 => 1,
        3 | 4 => 2,
        _ => 0,
    }
}
fn heading_ok(p: u8, dr: i64) -> bool {
    (dr == 1 || dr == -1) && !(p == 1 && dr != 1) && !(p == 3 && dr != -1)
}
pub fn capture_open(b: &[u8], side: u8, r: i64, c: i64, dr: i64, dc: i64) -> bool {
    let Some(p) = ck_at(b, r, c) else {
        return false;
    };
    (dc == 1 || dc == -1)
        && side_of(p) == side
        && heading_ok(p, dr)
        && ck_at(b, r + dr, c + dc).map(side_of) == Some(3 - side)
        && ck_at(b, r + 2 * dr, c + 2 * dc) == Some(0)
}
/// Every open capture of a side: (square, dr, dc).
pub fn captures(b: &[u8], side: u8) -> Vec<(i64, i64, i64)> {
    let mut out = vec![];
    for s in 0..64i64 {
        for (dr, dc) in [(1, 1), (1, -1), (-1, 1), (-1, -1)] {
            if capture_open(b, side, s / 8, s % 8, dr, dc) {
                out.push((s, dr, dc));
            }
        }
    }
    out
}
fn crown(p: u8, tr: i64) -> u8 {
    if p == 1 && tr == 7 {
        2
    } else if p == 3 && tr == 0 {
        4
    } else {
        p
    }
}

// ── Actions ────────────────────────────────────────────────────────────────────

#[derive(Deserialize, Debug, Clone, Default)]
pub struct ActionIn {
    pub action: String,
    pub covenant_id: String,
    pub coin_tx_id: String,
    #[serde(default)]
    pub coin_index: u32,
    pub coin_value_sompi: u64,
    pub redeem_hex: String,
    #[serde(default)]
    pub params: Map<String, Value>,
    /// join: the joiner's funding coins as {tx_id, index, value_sompi, script_public_key_hex}.
    #[serde(default)]
    pub funding: Vec<Value>,
}

struct Plan {
    entry: &'static str,
    args: Map<String, Value>,
    next: Option<Map<String, Value>>,
    next_value: Option<u64>,
    outputs: Vec<et::OutputIn>,
    sequence: u64,
    signer: Option<String>,
}

fn out(spk: String, v: u64) -> et::OutputIn {
    et::OutputIn {
        script_public_key_hex: spk,
        value_sompi: v,
        covenant_bound: false,
    }
}

fn payout_outputs(
    st: &Map<String, Value>,
    value: u64,
    vault: &Vault,
) -> Result<Vec<et::OutputIn>, String> {
    let stake = int(st, "stake")? as u64;
    let half = stake * int(st, "fee_bps")? as u64 / 10_000;
    let fee = 2 * half;
    if value <= fee + NET_PAYOUT {
        return Err("The coin is too small to pay out.".into());
    }
    let w = int(st, "winner")?;
    let (p1, p2) = (
        st["p1_pk"].as_str().unwrap_or("").to_string(),
        st["p2_pk"].as_str().unwrap_or("").to_string(),
    );
    let mut o = vec![out(vault_spk(vault), fee)];
    match w {
        3 => {
            let each = (value - fee) / 2;
            o.push(out(p2pk_spk(&p1), each - NET_PAYOUT / 2));
            o.push(out(p2pk_spk(&p2), each - NET_PAYOUT / 2));
        }
        1 => o.push(out(p2pk_spk(&p1), value - fee - NET_PAYOUT)),
        2 => o.push(out(p2pk_spk(&p2), value - fee - NET_PAYOUT)),
        _ => return Err("This game has no result yet.".into()),
    }
    Ok(o)
}

fn plan_action(
    kind: &str,
    st: &Map<String, Value>,
    value: u64,
    req: &ActionIn,
    vault: &Vault,
) -> Result<Plan, String> {
    let p = &req.params;
    let a = req.action.as_str();
    let pk = |k: &str| st.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let mut plan = Plan {
        entry: "claim",
        args: Map::new(),
        next: None,
        next_value: None,
        outputs: vec![],
        sequence: 0,
        signer: None,
    };
    let seat = st.contains_key("commit");
    let after_move = value
        .checked_sub(if seat { NET_MOVE_V5 } else { NET_MOVE })
        .ok_or("The coin cannot pay a move fee.")?;
    if kind == "dead_switch" {
        let fee = value * int(st, "fee_bps")? as u64 / 10_000;
        match a {
            "check_in" => {
                let iv = p
                    .get("interval_daa")
                    .map(|_| int(p, "interval_daa"))
                    .transpose()?
                    .unwrap_or(int(st, "interval")?);
                if !(600..=3_153_600_000).contains(&iv) {
                    return Err("The interval is 600 to 3153600000 DAA.".into());
                }
                let heir = if p.contains_key("heir_pk") {
                    xonly(p, "heir_pk")?
                } else {
                    pk("heir_pk")
                };
                if heir == pk("holder_pk") {
                    return Err("The beneficiary must be another key.".into());
                }
                let nv = value.checked_sub(NET_CHECKIN).filter(|v| *v >= MIN_SWITCH).ok_or("A switch keeps at least 20 KAS. Its check in gas is used up, so cancel and start a new switch.")?;
                let mut n = st.clone();
                n.insert("interval".into(), json!(iv));
                n.insert("heir_pk".into(), json!(heir));
                n.insert("checkins".into(), json!(int(st, "checkins")? + 1));
                plan.entry = "check_in";
                plan.args.insert("new_interval".into(), json!(iv));
                plan.args.insert("new_heir".into(), json!(heir));
                plan.next = Some(n);
                plan.next_value = Some(nv);
                plan.signer = Some(pk("holder_pk"));
            }
            "trigger" | "cancel" => {
                let to = if a == "trigger" {
                    pk("heir_pk")
                } else {
                    pk("holder_pk")
                };
                plan.entry = if a == "trigger" { "trigger" } else { "cancel" };
                plan.outputs = vec![
                    out(vault_spk(vault), fee),
                    out(p2pk_spk(&to), value - fee - NET_PAYOUT),
                ];
                if a == "trigger" {
                    plan.sequence = int(st, "interval")? as u64;
                } else {
                    plan.signer = Some(pk("holder_pk"));
                }
            }
            _ => return Err("Switch actions: check_in, trigger, cancel.".into()),
        }
        return Ok(plan);
    }
    let phase = int(st, "phase")?;
    let turn = int(st, "turn")?;
    let mover = if turn == 1 { pk("p1_pk") } else { pk("p2_pk") };
    let need_live = || {
        if phase == 1 {
            Ok(())
        } else {
            Err("This game is not in play.".to_string())
        }
    };
    match a {
        "join" => {
            if phase != 0 {
                return Err("This game is not waiting for a player.".into());
            }
            let joiner = xonly(p, "joiner_pk")?;
            if joiner == pk("p1_pk") {
                return Err("The opener cannot join their own game.".into());
            }
            let stake = int(st, "stake")? as u64;
            let mut n = st.clone();
            n.insert("phase".into(), json!(if seat { 3 } else { 1 }));
            n.insert("p2_pk".into(), json!(joiner));
            if kind == "checkers" {
                n.insert("prev".into(), st["board"].clone());
            }
            plan.entry = "join";
            plan.args.insert("joiner".into(), json!(joiner));
            if seat {
                let salt = match p
                    .get("salt_hex")
                    .and_then(Value::as_str)
                    .map(|x| x.trim().to_ascii_lowercase())
                    .filter(|x| !x.is_empty())
                {
                    Some(h) if h.len() == 64 && hex::decode(&h).is_ok() => h,
                    Some(_) => return Err("salt_hex is 32 bytes of hex.".into()),
                    None => {
                        use rand::RngCore;
                        let mut b = [0u8; 32];
                        rand::rngs::OsRng.fill_bytes(&mut b);
                        hex::encode(b)
                    }
                };
                n.insert("salt".into(), json!(salt));
                plan.args.insert("joiner_salt".into(), json!(salt));
            }
            plan.next = Some(n);
            plan.next_value = Some(value + stake + GAS);
        }
        "cancel" => {
            if phase != 0 {
                return Err("Only a waiting game can be cancelled.".into());
            }
            plan.entry = "cancel";
            // cancel weighs like a payout (budget 13, about 1.6M sompi at 100 sompi/gram); FEE_CAP allows 5M.
            plan.outputs = vec![out(p2pk_spk(&pk("p1_pk")), value - NET_CANCEL)];
            plan.signer = Some(pk("p1_pk"));
        }
        "resign" => {
            need_live()?;
            let who = int(p, "who")?;
            if who != 1 && who != 2 {
                return Err("who is 1 or 2.".into());
            }
            let mut n = st.clone();
            n.insert("phase".into(), json!(2));
            n.insert("winner".into(), json!(3 - who));
            if kind == "checkers" {
                n.insert("chain_sq".into(), json!(64));
                n.insert("last_kind".into(), json!(0));
                n.insert("draw_offer".into(), json!(0));
            }
            plan.entry = "resign";
            plan.args.insert("who".into(), json!(who));
            plan.next = Some(n);
            plan.next_value = Some(after_move);
            plan.signer = Some(if who == 1 { pk("p1_pk") } else { pk("p2_pk") });
        }
        "reveal" | "forfeit" if seat => {
            if phase != 3 {
                return Err("This game is not waiting for the first mover draw.".into());
            }
            let mut n = st.clone();
            if a == "reveal" {
                let secret: [u8; 32] = p
                    .get("secret_hex")
                    .and_then(Value::as_str)
                    .and_then(|h| hex::decode(h.trim()).ok())
                    .and_then(|b| b.try_into().ok())
                    .ok_or("secret_hex is the 32 byte secret behind the commit.")?;
                if hex::encode(crate::chess_tables::commit_of(&secret)) != pk("commit") {
                    return Err("That secret does not match this game's commit.".into());
                }
                let salt: [u8; 32] = hex::decode(pk("salt"))
                    .ok()
                    .and_then(|b| b.try_into().ok())
                    .ok_or("The salt does not decode.")?;
                let first = if crate::chess_tables::joiner_is_white(&secret, &salt) {
                    2
                } else {
                    1
                };
                n.insert("phase".into(), json!(1));
                n.insert("turn".into(), json!(first));
                plan.entry = "reveal";
                plan.args
                    .insert("secret".into(), json!(hex::encode(secret)));
            } else {
                n.insert("phase".into(), json!(2));
                n.insert("winner".into(), json!(2));
                plan.entry = "forfeit";
                plan.sequence = int(st, "move_window")? as u64;
            }
            plan.next = Some(n);
            plan.next_value = Some(after_move);
        }
        "timeout" => {
            need_live()?;
            let mut n = st.clone();
            n.insert("phase".into(), json!(2));
            n.insert("winner".into(), json!(3 - turn));
            if kind == "checkers" {
                n.insert("chain_sq".into(), json!(64));
                n.insert("last_kind".into(), json!(0));
                n.insert("draw_offer".into(), json!(0));
            }
            plan.entry = "timeout";
            plan.next = Some(n);
            plan.next_value = Some(after_move);
            plan.sequence = int(st, "move_window")? as u64;
        }
        "claim" => {
            if phase != 2 {
                return Err("This game has not finished.".into());
            }
            plan.entry = "claim";
            plan.outputs = payout_outputs(st, value, vault)?;
        }
        "move" if kind == "connect4" => {
            need_live()?;
            let col = int(p, "col")?;
            let (row, dir, off, nb) = c4_drop(&board_of(st, 42)?, col, turn as u8)?;
            let moves = int(st, "moves")? + 1;
            let mut n = st.clone();
            n.insert("board".into(), json!(hex::encode(&nb)));
            n.insert("moves".into(), json!(moves));
            if dir > 0 {
                n.insert("phase".into(), json!(2));
                n.insert("winner".into(), json!(turn));
            } else {
                n.insert("turn".into(), json!(3 - turn));
                if moves == 42 {
                    n.insert("phase".into(), json!(2));
                    n.insert("winner".into(), json!(3));
                }
            }
            plan.entry = "move";
            for (k, v) in [("col", col), ("row", row), ("dir", dir), ("off", off)] {
                plan.args.insert(k.into(), json!(v));
            }
            plan.next = Some(n);
            plan.next_value = Some(after_move);
            plan.signer = Some(mover);
        }
        "step" | "jump" if kind == "checkers" => {
            need_live()?;
            let b = board_of(st, 64)?;
            let (from, to) = (int(p, "from")?, int(p, "to")?);
            let offer = p
                .get("offer_draw")
                .and_then(Value::as_bool)
                .unwrap_or(false) as i64;
            if !(0..64).contains(&from) || !(0..64).contains(&to) {
                return Err("Squares are 0 to 63.".into());
            }
            let (fr, fc, tr, tc) = (from / 8, from % 8, to / 8, to % 8);
            let piece = b[from as usize];
            if side_of(piece) as i64 != turn {
                return Err("That is not your piece.".into());
            }
            let chain = int(st, "chain_sq")?;
            let mut nb = b.clone();
            let mut n = st.clone();
            let plies = int(st, "plies")? + 1;
            n.insert("plies".into(), json!(plies));
            n.insert("prev".into(), st["board"].clone());
            n.insert("last_to".into(), json!(to));
            let moved = crown(piece, tr);
            if a == "step" {
                if chain < 64 {
                    return Err("Finish the jump sequence with the same piece.".into());
                }
                if (tc - fc).abs() != 1 || !heading_ok(piece, tr - fr) || b[to as usize] != 0 {
                    return Err("That step is not legal.".into());
                }
                if !captures(&b, turn as u8).is_empty() {
                    return Err("A capture is open, and captures are forced. The script would let your opponent win by proving it.".into());
                }
                nb[from as usize] = 0;
                nb[to as usize] = moved;
                n.insert("turn".into(), json!(3 - turn));
                n.insert("chain_sq".into(), json!(64));
                n.insert("last_kind".into(), json!(1));
                n.insert(
                    "draw_offer".into(),
                    json!(if offer == 1 { turn } else { 0 }),
                );
                if plies >= 300 {
                    n.insert("phase".into(), json!(2));
                    n.insert("winner".into(), json!(3));
                }
                plan.entry = "step";
                plan.args.insert("from".into(), json!(from));
                plan.args.insert("to".into(), json!(to));
                plan.args.insert("offer".into(), json!(offer));
            } else {
                if chain < 64 && from != chain {
                    return Err("Continue the jump with the same piece.".into());
                }
                let (dr, dc) = ((tr - fr) / 2, (tc - fc) / 2);
                if fr + 2 * dr != tr
                    || fc + 2 * dc != tc
                    || !capture_open(&b, turn as u8, fr, fc, dr, dc)
                {
                    return Err("That jump is not legal.".into());
                }
                nb[from as usize] = 0;
                nb[((fr + dr) * 8 + fc + dc) as usize] = 0;
                nb[to as usize] = moved;
                let promoted = moved != piece;
                let (mut l1, mut l2) = (int(st, "left1")?, int(st, "left2")?);
                if turn == 1 {
                    l2 -= 1
                } else {
                    l1 -= 1
                }
                n.insert("left1".into(), json!(l1));
                n.insert("left2".into(), json!(l2));
                let more = !promoted
                    && (0..4).any(|i| {
                        let (dr, dc) = [(1, 1), (1, -1), (-1, 1), (-1, -1)][i];
                        capture_open(&nb, turn as u8, tr, tc, dr, dc)
                    });
                n.insert(
                    "draw_offer".into(),
                    json!(if offer == 1 && !more { turn } else { 0 }),
                );
                if more {
                    n.insert("chain_sq".into(), json!(to));
                    n.insert("last_kind".into(), json!(0));
                } else {
                    n.insert("turn".into(), json!(3 - turn));
                    n.insert("chain_sq".into(), json!(64));
                    n.insert("last_kind".into(), json!(if promoted { 0 } else { 2 }));
                }
                if l1 == 0 || l2 == 0 {
                    n.insert("phase".into(), json!(2));
                    n.insert("winner".into(), json!(turn));
                    n.insert("turn".into(), json!(turn));
                    n.insert("chain_sq".into(), json!(64));
                } else if plies >= 300 {
                    n.insert("phase".into(), json!(2));
                    n.insert("winner".into(), json!(3));
                }
                plan.entry = "jump";
                plan.args.insert("from".into(), json!(from));
                plan.args.insert("to".into(), json!(to));
                plan.args.insert("more".into(), json!(more as i64));
                plan.args.insert(
                    "offer".into(),
                    json!(if offer == 1 && !more { 1 } else { 0 }),
                );
            }
            n.insert("board".into(), json!(hex::encode(&nb)));
            plan.next = Some(n);
            plan.next_value = Some(after_move);
            plan.signer = Some(mover);
        }
        "challenge" if kind == "checkers" => {
            need_live()?;
            if int(st, "chain_sq")? != 64 {
                return Err("Nothing to challenge during a jump sequence.".into());
            }
            let broke = (3 - turn) as u8;
            let lk = int(st, "last_kind")?;
            let found = if lk == 1 {
                captures(
                    &hex::decode(st["prev"].as_str().unwrap_or("")).map_err(|_| "prev")?,
                    broke,
                )
                .first()
                .copied()
            } else if lk == 2 {
                let lt = int(st, "last_to")?;
                let b = board_of(st, 64)?;
                [(1, 1), (1, -1), (-1, 1), (-1, -1)]
                    .into_iter()
                    .find(|(dr, dc)| capture_open(&b, broke, lt / 8, lt % 8, *dr, *dc))
                    .map(|(dr, dc)| (lt, dr, dc))
            } else {
                None
            };
            let (sq, dr, dc) = found
                .ok_or("The last turn kept the capture rule. There is nothing to challenge.")?;
            let mut n = st.clone();
            n.insert("phase".into(), json!(2));
            n.insert("winner".into(), json!(turn));
            n.insert("chain_sq".into(), json!(64));
            n.insert("last_kind".into(), json!(0));
            n.insert("draw_offer".into(), json!(0));
            plan.entry = "challenge";
            plan.args.insert("sq".into(), json!(sq));
            plan.args.insert(
                "dir".into(),
                json!(match (dr, dc) {
                    (1, 1) => 0,
                    (1, -1) => 1,
                    (-1, 1) => 2,
                    _ => 3,
                }),
            );
            plan.next = Some(n);
            plan.next_value = Some(after_move);
        }
        "accept_draw" if kind == "checkers" => {
            need_live()?;
            if int(st, "draw_offer")? != 3 - turn || int(st, "chain_sq")? != 64 {
                return Err("There is no draw offer to accept.".into());
            }
            let mut n = st.clone();
            n.insert("phase".into(), json!(2));
            n.insert("winner".into(), json!(3));
            n.insert("chain_sq".into(), json!(64));
            n.insert("last_kind".into(), json!(0));
            n.insert("draw_offer".into(), json!(0));
            plan.entry = "accept_draw";
            plan.next = Some(n);
            plan.next_value = Some(after_move);
            plan.signer = Some(mover);
        }
        _ => return Err("That action is not part of this game.".into()),
    }
    Ok(plan)
}

pub fn build_action(kind: &Kind, req: &ActionIn) -> Result<Value, String> {
    listing_of(&kind.kind)
        .map(|l| l.vault)
        .or_else(|| vault_of(&kind.kind))
        .ok_or("This event has no fee vault listed yet.")?;
    let redeem = hex::decode(req.redeem_hex.trim()).map_err(|_| "The redeem must be hex.")?;
    let current = kind;
    let kind = kind.version(&redeem);
    if kind.is_legacy_of(current)
        && (kind.kind == "connect4" || kind.kind == "checkers")
        && req.action != "cancel"
        && req.action != "claim"
    {
        // pre v5 coins finish where they can. Their moves may take only 0.001 KAS from
        // the coin, below the node minimum, so a joined game could not move: only cancel (and claim).
        return Err("This is a pre v5 game. It takes no new player; its creator may cancel it and get the stake back.".into());
    }
    let (_, sb, _) = et::split(kind, &redeem).ok_or("This redeem is not this game.")?;
    let st = et::state_json(&kind.fields, &sb).ok_or("The state does not decode.")?;
    if !vault_ok(&kind.kind, &st) {
        return Err("This coin does not pay a known fee vault (the creator's, a Covex house key's, or the Covex vault).".into());
    }
    let vault = coin_vault(&kind.kind, &st).ok_or("This coin does not pay a known fee vault.")?;
    let plan = plan_action(&kind.kind, &st, req.coin_value_sompi, req, &vault)?;
    let spend = et::SpendRequest {
        lock_time: None,
        receipt: None,
        entry: if plan.entry == "join" {
            None
        } else {
            Some(plan.entry.to_string())
        },
        covenant_id: req.covenant_id.clone(),
        coin_tx_id: req.coin_tx_id.clone(),
        coin_index: req.coin_index,
        coin_value_sompi: req.coin_value_sompi,
        redeem_hex: req.redeem_hex.clone(),
        args: plan.args.clone(),
        next_state: plan.next.clone(),
        successor_value_sompi: plan.next_value,
        outputs: plan.outputs,
    };
    let mut v = et::build_spend(kind, &spend, plan.entry == "join")?;
    v["inputs"][0]["sequence"] = json!(plan.sequence);
    v["inputs"][0]["compute_budget"] = json!(budget(&kind.kind, plan.entry));
    v["inputs"][0]["computeBudget"] = json!(budget(&kind.kind, plan.entry));
    v["signer_pk"] = json!(plan.signer);
    v["keyless"] = json!(plan.signer.is_none() && plan.entry != "join");
    if plan.entry == "join" {
        v["funding_input_needed"] = json!(true);
        v["funding_input_compute_budget"] = json!(crate::toccata_oracle::P2PK_COMPUTE_BUDGET);
        v["funding"] = json!({
            "joiner_adds_sompi": int(&st, "stake").unwrap_or(0) as u64 + GAS,
            "first_funding_input_must_be": format!("20{}ac", plan.args["joiner"].as_str().unwrap_or("")),
            "sig_op_count": 0,
            "compute_budget": crate::toccata_oracle::P2PK_COMPUTE_BUDGET,
            "coins": req.funding,
            "change_output_allowed": true,
        });
        v["funding_note"] = json!("The joiner's wallet adds its own coins after input 0 (the first one must be the joiner's key) and may add one change output after output 0. The joiner pays this network fee.");
    } else {
        v["funding_input_needed"] = json!(false);
        v["funding_input_compute_budget"] = Value::Null;
        v["funding_note"] = Value::Null;
    }
    if plan.sequence > 0 {
        v["relative_lock_daa"] = json!(plan.sequence);
        v["lock_note"] =
            json!("The node accepts this spend only once the coin is at least this many DAA old.");
    }
    v["note"] = json!("Unsigned. The covenant script decides the outcome; this plan only mirrors it. Sign the slots over the version 1 sighash and submit through POST /covenant/broadcast.");
    Ok(v)
}

async fn kinds_handler() -> Reply {
    let mut out = vec![];
    for k in KINDS {
        let Ok(kind) = kind_of(k) else { continue };
        let vault = vault_of(k);
        let listing = listing_of(k);
        out.push(json!({
            "kind": k,
            "title": kind.title,
            "contract": kind.contract,
            "template_hash": kind.shared.as_ref().map(|t| t.template_hash.clone()),
            "fee": {"default_bps": listing.as_ref().map(|l| l.fee_bps).unwrap_or(200), "fixed_bps": listing.as_ref().map(|l| l.fee_bps), "kept_on_draw": true},
            "vault": listing.as_ref().map(|l| json!({"hash_hex": hex::encode(l.vault.hash), "script_public_key_hex": vault_spk(&l.vault), "owner_pk_hex": l.owner_pk_hex,
                "listing_id_hex": l.listing_id_hex, "house": l.house,
                "address": crate::chess_tables::p2sh_address(&hex::decode(&l.vault.redeem_hex).unwrap_or_default()),
                "rule": "The event creator may withdraw up to 99.9% at any time and the event stays open, or 100% to close the event (only with no live game and no locked amount)."})),
            "legacy_vault": vault.as_ref().map(|v| json!({"hash_hex": hex::encode(v.hash)})),
            "limits": if k == "dead_switch" { json!({"min_deposit_sompi": MIN_SWITCH + GAS, "interval_daa": [600, 3_153_600_000u64], "payout_fee_cap_sompi": FEE_CAP}) }
                      else { json!({"min_stake_sompi": MIN_STAKE, "move_window_daa": [600, 8_640_000], "gas_sompi": GAS, "move_fee_cap_sompi": MOVE_FEE, "payout_fee_cap_sompi": FEE_CAP, "max_plies": 300}) },
            "entries": kind.move_entries,
        }));
    }
    (StatusCode::OK, Json(json!({"success": true, "kinds": out})))
}

async fn create_handler(
    Extension(db): Extension<crate::db::Db>,
    Extension(client): Extension<std::sync::Arc<kaspa_wrpc_client::KaspaRpcClient>>,
    Path(kind): Path<String>,
    Json(req): Json<CreateIn>,
) -> Reply {
    if crate::event_templates::RETIRE_CREATE {
        let _ = (&db, &client, &kind, &req);
        return crate::event_templates::retired();
    }
    let k = match kind_of(&kind) {
        Ok(k) => k,
        Err(e) => return fail(e),
    };
    let Some(vault) = listing_of(&kind)
        .map(|l| l.vault)
        .or_else(|| vault_of(&kind))
    else {
        return fail("This event has no fee vault listed yet.");
    };
    let (state, genesis_value) = match start_state(&kind, &req, &vault) {
        Ok(x) => x,
        Err(e) => return fail(e),
    };
    let creq = et::CreateRequest {
        state: state.clone(),
        ctor: Map::new(),
        funding: None,
        listing_id_hex: None,
    };
    let k = match crate::event_listings::listing_for(&kind, req.listing_id_hex.as_deref()) {
        Some(l) => et::kind_for_listing(&k, &l),
        None => k,
    };
    let (redeem, back, fee, _) = match et::build_create(&k, &creq) {
        Ok(x) => x,
        Err(e) => return fail(e),
    };
    let redeem_hex = hex::encode(&redeem);
    let listing_spawn =
        match crate::event_listings::listing_for(&kind, req.listing_id_hex.as_deref()) {
            Some(l) => match crate::event_listings::spawn_for(
                &db,
                &crate::chess_tables::NodeChain(client),
                &l,
            )
            .await
            {
                Ok(mut v) => {
                    if let Err(e) = crate::event_listings::v9_finish(&mut v, &l, &redeem) {
                        return fail(e);
                    }
                    v
                }
                Err(e) => return fail(e),
            },
            None => Value::Null,
        };
    let plan = match req.funding.clone() {
        None => Value::Null,
        Some(f) => {
            let pr = crate::genesis_plan::GenesisDeployRequest {
                outpoint_hex: f.outpoint_hex,
                outpoint_index: f.outpoint_index,
                input_amount: f.input_amount,
                stake_sompi: genesis_value,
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
                crate::genesis_plan::prepare_genesis_deploy(&pr)
            })
            .await
            .unwrap_or_else(|_| json!({"success": false}));
            crate::toccata_oracle::add_funding_budget(&mut plan);
            if plan.get("success").and_then(Value::as_bool) == Some(true) {
                plan["funding_input_compute_budget"] =
                    json!(crate::toccata_oracle::P2PK_COMPUTE_BUDGET);
            }
            plan
        }
    };
    (
        StatusCode::OK,
        Json(json!({
            "success": true, "signed": false, "submit": false, "broadcast": false,
            "kind": kind, "template_hash": k.shared.as_ref().map(|t| t.template_hash.clone()),
            "redeem_hex": redeem_hex, "address": crate::chess_tables::p2sh_address(&redeem),
            "script_public_key_hex": format!("aa20{}87", crate::compiler::blake2b256_hex(&redeem)),
            "state": back, "fee_bps": fee, "genesis_value_sompi": genesis_value, "plan": plan, "listing_spawn": listing_spawn,
            "listing_id_hex": req.listing_id_hex.clone().or_else(|| crate::event_listings::listing_for(&kind, None).map(|l| l.listing_id_hex)),
            "next": format!("Fund the coin with exactly genesis_value_sompi through the version 1 genesis plan, then POST /events/templates/{kind}/instances with the genesis transaction id and this redeem_hex."),
        })),
    )
}

// ── Fee vault owner claim ──────────────────────────────────────────────────────

#[derive(Deserialize, Debug, Clone)]
pub struct VaultCoinIn {
    pub tx_id: String,
    #[serde(default)]
    pub index: u32,
    pub value_sompi: u64,
}

#[derive(Deserialize, Debug, Clone)]
pub struct VaultClaimIn {
    pub coins: Vec<VaultCoinIn>,
    /// What stays at the vault in output 0; at least ceil(total / 100), the default.
    #[serde(default)]
    pub leave_sompi: Option<u64>,
    #[serde(default)]
    pub network_fee_sompi: Option<u64>,
    /// claim from this owner's own fee vault (default: the Covex registry vault).
    #[serde(default)]
    pub owner_pk: Option<String>,
}

pub const VAULT_MAX_INPUTS: usize = 8;

/// Unsigned CovexFeeVault.owner_claim over 1 to 8 vault coins: output 0 stays at the vault with at
/// least 1 percent of everything spent, output 1 pays the owner key. Every input has one owner
/// signature slot; the owner's wallet fills them.
pub fn build_vault_claim(vault: &Vault, req: &VaultClaimIn) -> Result<Value, String> {
    let redeem = hex::decode(&vault.redeem_hex)
        .map_err(|_| "The vault redeem is not set in the registry.")?;
    if redeem.is_empty() || crate::compiler::blake2b256_hex(&redeem) != hex::encode(vault.hash) {
        return Err("The vault redeem does not match the vault address.".into());
    }
    let owner = vault.owner_pk_hex.to_ascii_lowercase();
    if owner.len() != 64 || hex::decode(&owner).is_err() {
        return Err("The vault owner key is not set in the registry.".into());
    }
    let (tag, _) =
        et::first_dispatch_tag(&redeem).ok_or("The vault redeem has no owner_claim entry.")?;
    if req.coins.is_empty() || req.coins.len() > VAULT_MAX_INPUTS {
        return Err("Claim 1 to 8 vault coins at once.".into());
    }
    let mut seen = std::collections::HashSet::new();
    let mut inputs = Vec::new();
    let mut total = 0u64;
    for c in &req.coins {
        let id = c.tx_id.trim().to_ascii_lowercase();
        if id.len() != 64 || hex::decode(&id).is_err() {
            return Err("A coin tx_id is 32 bytes of hex.".into());
        }
        if !seen.insert((id.clone(), c.index)) {
            return Err("The same vault coin is listed twice.".into());
        }
        let mut w = vec![0x41];
        w.extend_from_slice(&[0u8; 65]);
        w.push(0x04);
        w.extend_from_slice(&tag);
        let mut ss = w.clone();
        crate::chess_tables::push(&mut ss, &redeem);
        inputs.push(json!({
            "previous_outpoint": { "transaction_id": id, "index": c.index },
            "value_sompi": c.value_sompi,
            "redeem_hex": vault.redeem_hex,
            "witness_hex": hex::encode(&w),
            "signature_script_hex": hex::encode(&ss),
            "sequence": 0,
            "sig_slots": [{ "param": "owner_sig", "kind": "schnorr_sighash_all", "witness_offset": 1 }],
            "compute_budget": et::input_budget(&ss)?,
        }));
        total = total.checked_add(c.value_sompi).ok_or("overflow")?;
    }
    let floor = total.div_ceil(100);
    let leave = req.leave_sompi.unwrap_or(floor).max(floor);
    let fee = req.network_fee_sompi.unwrap_or(NET_PAYOUT);
    if leave >= total || total - leave <= fee {
        return Err(
            "After the 1 percent that stays and the network fee, nothing is left to claim.".into(),
        );
    }
    Ok(json!({
        "success": true, "signed": false, "submit": false, "broadcast": false,
        "kind": "fee_vault", "entry": "owner_claim", "tx_version": 1, "lock_time": 0, "keyless": false,
        "signer_pk": owner,
        "inputs": inputs,
        "outputs": [
            { "value_sompi": leave, "script_public_key_hex": vault_spk(vault), "covenant": Value::Null },
            { "value_sompi": total - leave - fee, "script_public_key_hex": p2pk_spk(&owner), "covenant": Value::Null },
        ],
        "vault_total_sompi": total,
        "leave_floor_sompi": floor,
        "network_fee_sompi": fee,
        "funding_input_needed": false,
        "engine_checked": false,
        "note": "Unsigned. Output 0 stays at the Covex fee vault with at least 1 percent of the coins spent; output 1 pays the owner key. The owner's wallet signs every input; submit through POST /covenant/broadcast.",
    }))
}

/// KIP-9 storage mass (Beta rule, C = 10^12) of a spend with these input and output values.
///: a vault withdraw must never leave an output the node refuses.
pub fn kip9_storage_mass(ins: &[u64], outs: &[u64]) -> u64 {
    const C: u128 = 1_000_000_000_000;
    if outs.contains(&0) || ins.is_empty() {
        return u64::MAX;
    }
    let harm_out: u128 = outs.iter().map(|&o| C / o as u128).sum();
    let relief: u128 = if outs.len() == 1 || ins.len() == 1 || (outs.len() == 2 && ins.len() == 2) {
        ins.iter().map(|&i| C / (i.max(1) as u128)).sum()
    } else {
        let n = ins.len() as u128;
        let mean = (ins.iter().map(|&i| i as u128).sum::<u128>() / n).max(1);
        n * (C / mean)
    };
    harm_out.saturating_sub(relief).min(u64::MAX as u128) as u64
}
/// Storage mass a withdraw may use (the node limit is 500000; this keeps a margin).
pub const SAFE_STORAGE_MASS: u64 = 450_000;
/// The leave amount closest to `want` (and at least `floor`) whose two outputs, leave and
/// total - leave - fee, pass the node's storage mass limit. Err when no split passes.
pub fn mass_safe_leave(
    ins: &[u64],
    total: u64,
    fee: u64,
    floor: u64,
    want: u64,
) -> Result<u64, String> {
    if total <= fee + floor + 1 {
        return Err("After what stays and the network fee, nothing is left to withdraw.".into());
    }
    let hi_max = total - fee - 1;
    let ok = |l: u64| {
        l >= 1 && l <= hi_max && kip9_storage_mass(ins, &[l, total - fee - l]) <= SAFE_STORAGE_MASS
    };
    let want = want.max(floor).min(hi_max);
    if ok(want) {
        return Ok(want);
    }
    let mid = ((total - fee) / 2).max(floor).min(hi_max);
    if !ok(mid) {
        return Err("The vault is too small to split into a withdraw and the part that stays (the network refuses outputs this small). Wait for more fees, or close the event and withdraw 100%.".into());
    }
    // mass is convex in the split: search between want and the middle for the nearest passing value
    let (mut a, mut b) = if want < mid { (want, mid) } else { (mid, want) };
    if want < mid {
        while a + 1 < b {
            let m = a + (b - a) / 2;
            if ok(m) {
                b = m
            } else {
                a = m
            }
        }
        Ok(b)
    } else {
        while a + 1 < b {
            let m = a + (b - a) / 2;
            if ok(m) {
                a = m
            } else {
                b = m
            }
        }
        Ok(a)
    }
}

#[derive(Deserialize, Debug, Clone)]
pub struct ListingTakeIn {
    /// The event fee vault (P2SH hash, hex).
    pub vault_hash_hex: String,
    pub coins: Vec<VaultCoinIn>,
    /// Withdraw (keeps the event open): what stays at the vault, at least ceil(total / 1000).
    #[serde(default)]
    pub leave_sompi: Option<u64>,
    /// Close: take 100 percent; the event closes. Only offered with no live game and no locked amount.
    #[serde(default)]
    pub close: bool,
    #[serde(default)]
    pub network_fee_sompi: Option<u64>,
}

/// Unsigned ListingFeeVault.owner_claim (close false: output 0 stays at the vault with at least
/// 0.1 percent, output 1 pays the creator) or owner_close (close true: output 0 pays the creator
/// everything less the network fee). Every input has one owner signature slot.
/// Measured: ListingFeeVault owner_claim / owner_close use about 103k script units per input.
pub const LISTING_VAULT_BUDGET: u64 = 12;

pub fn build_listing_take(l: &Listing, req: &ListingTakeIn) -> Result<Value, String> {
    let redeem = hex::decode(&l.vault.redeem_hex).map_err(|_| "vault redeem")?;
    let entry = if req.close {
        "owner_close"
    } else {
        "owner_claim"
    };
    let tag = hex::decode(
        l.entries
            .pointer(&format!("/{entry}/dispatch_tag"))
            .and_then(Value::as_str)
            .ok_or("The vault entry is missing in the registry.")?,
    )
    .map_err(|_| "tag")?;
    if tag.len() != 4 {
        return Err("The vault dispatch tag is not 4 bytes.".into());
    }
    if req.coins.is_empty() || req.coins.len() > VAULT_MAX_INPUTS {
        return Err("Withdraw from 1 to 8 vault coins at once.".into());
    }
    let mut seen = std::collections::HashSet::new();
    let mut inputs = Vec::new();
    let mut total = 0u64;
    for c in &req.coins {
        let id = c.tx_id.trim().to_ascii_lowercase();
        if id.len() != 64 || hex::decode(&id).is_err() {
            return Err("A coin tx_id is 32 bytes of hex.".into());
        }
        if !seen.insert((id.clone(), c.index)) {
            return Err("The same vault coin is listed twice.".into());
        }
        let mut w = vec![0x41];
        w.extend_from_slice(&[0u8; 65]);
        w.push(0x04);
        w.extend_from_slice(&tag);
        let mut ss = w.clone();
        crate::chess_tables::push(&mut ss, &redeem);
        inputs.push(json!({
            "previous_outpoint": { "transaction_id": id, "index": c.index },
            "value_sompi": c.value_sompi,
            "redeem_hex": l.vault.redeem_hex,
            "witness_hex": hex::encode(&w),
            "signature_script_hex": hex::encode(&ss),
            "sequence": 0,
            "sig_slots": [{ "param": "owner_sig", "kind": "schnorr_sighash_all", "witness_offset": 1 }],
            "compute_budget": LISTING_VAULT_BUDGET,
        }));
        total = total.checked_add(c.value_sompi).ok_or("overflow")?;
    }
    let fee = req.network_fee_sompi.unwrap_or(NET_PAYOUT);
    let owner = l.owner_pk_hex.clone();
    let floor = total.div_ceil(1000);
    let outputs = if req.close {
        if total <= fee {
            return Err("The vault holds less than the network fee.".into());
        }
        vec![
            json!({ "value_sompi": total - fee, "script_public_key_hex": p2pk_spk(&owner), "covenant": Value::Null }),
        ]
    } else {
        let ins: Vec<u64> = req.coins.iter().map(|c| c.value_sompi).collect();
        let leave = mass_safe_leave(
            &ins,
            total,
            fee,
            floor,
            req.leave_sompi.unwrap_or(floor).max(floor),
        )?;
        if leave >= total || total - leave <= fee {
            return Err("After the 0.1 percent that stays and the network fee, nothing is left to withdraw.".into());
        }
        vec![
            json!({ "value_sompi": leave, "script_public_key_hex": vault_spk(&l.vault), "covenant": Value::Null }),
            json!({ "value_sompi": total - leave - fee, "script_public_key_hex": p2pk_spk(&owner), "covenant": Value::Null }),
        ]
    };
    Ok(json!({
        "success": true, "signed": false, "submit": false, "broadcast": false,
        "kind": "listing_fee_vault", "entry": entry, "tx_version": 1, "lock_time": 0, "keyless": false,
        "signer_pk": owner, "inputs": inputs, "outputs": outputs,
        "vault_total_sompi": total, "leave_floor_sompi": floor, "network_fee_sompi": fee,
        "listing_id_hex": l.listing_id_hex, "fee_bps": l.fee_bps,
        "funding_input_needed": false, "engine_checked": false,
        "note": if req.close { "Unsigned. Takes 100 percent of the coins spent to the event creator key; the event closes." } else { "Unsigned. Output 0 keeps at least 0.1 percent at the event fee vault (the event stays open); output 1 pays the event creator key." },
    }))
}

async fn listing_take_handler(
    Extension(client): Extension<std::sync::Arc<kaspa_wrpc_client::KaspaRpcClient>>,
    Json(req): Json<ListingTakeIn>,
) -> Reply {
    let h = req.vault_hash_hex.trim().to_ascii_lowercase();
    let Some((_, l)) = all_listings()
        .into_iter()
        .find(|(_, l)| hex::encode(l.vault.hash) == h)
    else {
        return fail("No listed event has this fee vault.");
    };
    let mut p = match build_listing_take(&l, &req) {
        Ok(p) => p,
        Err(e) => return fail(e),
    };
    // v8: the 100 percent withdraw spends the closed listing coin too (attest, keyless) and returns it.
    if req.close && l.listing_cid.is_some() {
        let n = p["inputs"].as_array().map(|a| a.len()).unwrap_or(0);
        match crate::event_listings::attest_for(&crate::chess_tables::NodeChain(client), &l, n)
            .await
        {
            Ok((i, o)) => {
                p["inputs"].as_array_mut().unwrap().push(i);
                p["outputs"].as_array_mut().unwrap().push(o);
                p["note"] = json!("Unsigned. Takes 100 percent of the vault coins spent to the event creator key. The last input is the event's closed listing coin (no signature) and the last output returns it unchanged: Kaspa refuses this withdraw unless the event is closed on chain.");
            }
            Err(e) => return fail(e),
        }
    }
    (StatusCode::OK, Json(p))
}

async fn listings_handler() -> Reply {
    let out: Vec<Value> = all_listings().into_iter().map(|(k, l)| json!({
        "kind": k, "listing_id_hex": l.listing_id_hex, "owner_pk_hex": l.owner_pk_hex, "fee_bps": l.fee_bps, "house": l.house,
        "vault_hash_hex": hex::encode(l.vault.hash), "vault_script_public_key_hex": vault_spk(&l.vault),
        "vault_address": crate::chess_tables::p2sh_address(&hex::decode(&l.vault.redeem_hex).unwrap_or_default()),
        "listing_cid_hex": l.listing_cid, "on_chain_close": l.listing_cid.is_some(), "legacy": l.legacy, "title": l.title,
    })).collect();
    (
        StatusCode::OK,
        Json(
            json!({"success": true, "publish_fee_range_bps": [100, 200], "house_fee_bps": 200, "listings": out,
        "rule": "Every game of an event pays its fee to the event's one vault. The event creator withdraws up to 99.9% at any time (event stays open), or closes the event on Kaspa (its listing coin closes for good, no new games) and then withdraws 100%."}),
        ),
    )
}

async fn vault_claim_handler(Json(req): Json<VaultClaimIn>) -> Reply {
    let v = match req
        .owner_pk
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(o) => vault_for("connect4", o),
        None => vault_of("connect4"),
    };
    let Some(v) = v else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(
                json!({"success": false, "error": "The fee vault for that owner key cannot be derived (the registry vault or the key is missing)."}),
            ),
        );
    };
    match build_vault_claim(&v, &req) {
        Ok(p) => (StatusCode::OK, Json(p)),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({"success": false, "error": e})),
        ),
    }
}

async fn action_handler(Path(kind): Path<String>, Json(req): Json<ActionIn>) -> Reply {
    let k = match kind_of(&kind) {
        Ok(k) => k,
        Err(e) => return fail(e),
    };
    match build_action(&k, &req) {
        Ok(mut v) => {
            crate::chain_discovery::add_successor_payload(&k, &mut v);
            (StatusCode::OK, Json(v))
        }
        Err(e) => fail(e),
    }
}

pub fn routes() -> Router {
    Router::new()
        .route("/games/kinds", get(kinds_handler))
        .route("/games/:kind/prepare-create", post(create_handler))
        .route("/games/:kind/prepare-action", post(action_handler))
        .route(
            "/games/fee-vault/prepare-owner-claim",
            post(vault_claim_handler),
        )
        .route("/games/listings", get(listings_handler))
        .route(
            "/games/listing-vault/prepare-take",
            post(listing_take_handler),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vault_claim_leaves_one_percent() {
        let mut r = vec![0x6b, 0x20];
        r.extend_from_slice(&[0x71; 32]);
        r.extend_from_slice(&[
            0x6c, 0x76, 0x04, 0x7e, 0x0a, 0x4f, 0x67, 0x87, 0x63, 0x51, 0x68,
        ]);
        let hash: [u8; 32] = hex::decode(crate::compiler::blake2b256_hex(&r))
            .unwrap()
            .try_into()
            .unwrap();
        let v = Vault {
            hash,
            owner_pk_hex: "71".repeat(32),
            redeem_hex: hex::encode(&r),
        };
        assert_eq!(
            et::first_dispatch_tag(&r).unwrap().0,
            [0x7e, 0x0a, 0x4f, 0x67]
        );
        let c = |id: &str, n: u64| VaultCoinIn {
            tx_id: id.repeat(32),
            index: 0,
            value_sompi: n,
        };
        let p = build_vault_claim(
            &v,
            &VaultClaimIn {
                coins: vec![c("11", 20_000_000), c("12", 24_999_700)],
                leave_sompi: None,
                network_fee_sompi: None,
                owner_pk: None,
            },
        )
        .unwrap();
        assert_eq!(p["outputs"][0]["value_sompi"], json!(449_997));
        assert_eq!(
            p["outputs"][1]["value_sompi"],
            json!(44_999_700 - 449_997 - NET_PAYOUT)
        );
        assert_eq!(
            p["outputs"][1]["script_public_key_hex"],
            json!(format!("20{}ac", "71".repeat(32)))
        );
        assert_eq!(p["inputs"].as_array().unwrap().len(), 2);
        let low = build_vault_claim(
            &v,
            &VaultClaimIn {
                coins: vec![c("11", 20_000_000)],
                leave_sompi: Some(5),
                network_fee_sompi: None,
                owner_pk: None,
            },
        )
        .unwrap();
        assert_eq!(
            low["outputs"][0]["value_sompi"],
            json!(200_000),
            "never below ceil(1%)"
        );
        assert!(build_vault_claim(
            &v,
            &VaultClaimIn {
                coins: vec![c("11", 1), c("11", 1)],
                leave_sompi: None,
                network_fee_sompi: None,
                owner_pk: None
            }
        )
        .is_err());
        let nine: Vec<_> = (0..9)
            .map(|i| VaultCoinIn {
                tx_id: "13".repeat(32),
                index: i,
                value_sompi: 20_000_000,
            })
            .collect();
        assert!(build_vault_claim(
            &v,
            &VaultClaimIn {
                coins: nine,
                leave_sompi: None,
                network_fee_sompi: None,
                owner_pk: None
            }
        )
        .is_err());
    }

    #[test]
    fn switch_starts_with_room_for_check_ins() {
        let vault = Vault {
            hash: [7u8; 32],
            owner_pk_hex: String::new(),
            redeem_hex: String::new(),
        };
        let mk = |d: u64| CreateIn {
            creator_pk: "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798".into(),
            stake_sompi: 0,
            heir_pk: Some(
                "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5".into(),
            ),
            deposit_sompi: Some(d),
            ..Default::default()
        };
        assert!(
            start_state("dead_switch", &mk(MIN_SWITCH), &vault).is_err(),
            "a 20 KAS switch could never check in"
        );
        assert!(start_state("dead_switch", &mk(MIN_SWITCH + GAS), &vault).is_ok());
    }

    #[test]
    fn waiting_coins_must_start_clean() {
        let vault = Vault {
            hash: [7u8; 32],
            owner_pk_hex: String::new(),
            redeem_hex: String::new(),
        };
        for k in ["connect4", "checkers", "dead_switch"] {
            let req = CreateIn {
                creator_pk: "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798"
                    .into(),
                stake_sompi: MIN_STAKE,
                heir_pk: Some(
                    "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5".into(),
                ),
                deposit_sompi: Some(MIN_SWITCH + GAS),
                commit_hex: Some("ab".repeat(32)),
                ..Default::default()
            };
            let (st, _) = start_state(k, &req, &vault).unwrap();
            assert!(start_ok(k, &st), "{k}");
            let mut bad = st.clone();
            if k == "dead_switch" {
                bad.insert("fee_bps".into(), json!(50));
            } else {
                bad.insert("turn".into(), json!(2));
            }
            assert!(!start_ok(k, &bad), "{k}");
        }
        let req = CreateIn {
            creator_pk: "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798".into(),
            stake_sompi: MIN_STAKE,
            commit_hex: Some("ab".repeat(32)),
            ..Default::default()
        };
        let (mut st, _) = start_state("connect4", &req, &vault).unwrap();
        st.insert("board".into(), json!(format!("01{}", "00".repeat(41))));
        assert!(!start_ok("connect4", &st));
    }

    #[test]
    fn connect4_drop_and_lines() {
        let mut b = vec![0u8; 42];
        assert_eq!(c4_drop(&b, 3, 1).unwrap().0, 0);
        for r in 0..3 {
            b[r * 7 + 3] = 1;
        }
        let (row, dir, off, _) = c4_drop(&b, 3, 1).unwrap();
        assert_eq!((row, dir, off), (3, 2, 3));
        for r in 0..6 {
            b[r * 7 + 0] = 2;
        }
        assert!(c4_drop(&b, 0, 1).is_err());
        assert!(c4_drop(&b, 7, 1).is_err());
        let mut h = vec![0u8; 42];
        h[0] = 1;
        h[1] = 1;
        h[2] = 1;
        assert_eq!(c4_drop(&h, 3, 1).unwrap().1, 1);
    }

    #[test]
    fn checkers_captures_and_start() {
        let s = checkers_start();
        assert_eq!(s.iter().filter(|x| **x == 1).count(), 12);
        assert!(captures(&s, 1).is_empty());
        let mut b = vec![0u8; 64];
        b[2 * 8 + 1] = 1;
        b[3 * 8 + 2] = 3;
        assert_eq!(captures(&b, 1), vec![(17, 1, 1)]);
        assert_eq!(captures(&b, 2), vec![(26, -1, -1)]);
        b[1 * 8 + 2] = 3;
        assert!(!capture_open(&b, 1, 2, 1, -1, 1)); // a man never captures backward
    }

    /// COVEX_GAMES_REGISTRY=<staged registry.json>: the registry parses, the builders
    /// reproduce the pinned genesis redeem, and a full action plan builds for every kind.
    #[test]
    fn staged_registry_round_trip() {
        let Ok(path) = std::env::var("COVEX_GAMES_REGISTRY") else {
            return;
        };
        std::env::set_var("COVEX_EVENT_TEMPLATE_REGISTRY", &path);
        let raw: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let base = std::path::Path::new(&path).parent().unwrap().to_path_buf();
        let reg = et::parse_registry(&raw, &base).expect("registry parses");
        let owner = "71fb164d5bdfe0fb947a969d6a81abae083a456751fe797e4156a3cca02017aa";
        let p2 = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
        for k in KINDS {
            let kind = reg.kind(k).expect("kind installed").clone();
            let vault = vault_of(k).expect("vault");
            let pin = raw["kinds"]
                .as_array()
                .unwrap()
                .iter()
                .find(|x| x["kind"] == json!(k))
                .unwrap()["pin_redeem_hex"]
                .as_str()
                .unwrap()
                .to_string();
            let req = CreateIn {
                creator_pk: owner.into(),
                stake_sompi: 1_000_000_000,
                fee_bps: Some(200),
                move_window_daa: Some(36_000),
                interval_daa: Some(25_920_000),
                heir_pk: Some(p2.to_string()),
                deposit_sompi: Some(2_010_000_000),
                funding: None,
                fee_owner_pk: None,
                commit_hex: None,
                listing_id_hex: None,
            };
            let (mut st, _) = start_state(k, &req, &vault).unwrap();
            // a new coin pays the creator's own vault; the pin is a legacy Covex vault coin.
            let own = vault_for(k, owner).expect("creator vault");
            assert_eq!(st["fee_vault"], json!(hex::encode(own.hash)));
            assert_ne!(own.hash, vault.hash);
            assert!(coin_vault(k, &st).is_some());
            st.insert("fee_vault".into(), json!(hex::encode(vault.hash)));
            assert!(
                coin_vault(k, &st).is_some(),
                "legacy vault coins still play"
            );
            let (redeem, _, _, _) = et::build_create(
                &kind,
                &et::CreateRequest {
                    state: st,
                    ctor: Map::new(),
                    funding: None,
                    listing_id_hex: None,
                },
            )
            .unwrap();
            assert_eq!(
                hex::encode(&redeem),
                pin,
                "{k} create reproduces the pinned genesis"
            );
            let action = match k {
                "dead_switch" => "trigger",
                _ => "join",
            };
            let mut params = Map::new();
            params.insert("joiner_pk".into(), json!(p2));
            let a = ActionIn {
                action: action.into(),
                covenant_id: "11".repeat(32),
                coin_tx_id: "22".repeat(32),
                coin_index: 0,
                coin_value_sompi: 2_000_000_000,
                redeem_hex: pin.clone(),
                params,
                funding: vec![],
            };
            let plan = build_action(&kind, &a).expect("plan builds");
            assert_eq!(plan["signed"], json!(false));
            println!(
                "PLAN {k} {} outputs {}",
                plan["entry"],
                plan["outputs"].as_array().unwrap().len()
            );
        }
        // A Connect 4 game after the join: one move plan.
        let kind = reg.kind("connect4").unwrap().clone();
        let mut st = et::state_json(
            &kind.fields,
            &et::split(
                &kind,
                &hex::decode(
                    raw["kinds"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|x| x["kind"] == json!("connect4"))
                        .unwrap()["pin_redeem_hex"]
                        .as_str()
                        .unwrap(),
                )
                .unwrap(),
            )
            .unwrap()
            .1,
        )
        .unwrap();
        st.insert("phase".into(), json!(1));
        st.insert("p2_pk".into(), json!(p2));
        let (r, _, _, _) = et::build_create(
            &kind,
            &et::CreateRequest {
                state: st,
                ctor: Map::new(),
                funding: None,
                listing_id_hex: None,
            },
        )
        .unwrap();
        let mut params = Map::new();
        params.insert("col".into(), json!(3));
        let a = ActionIn {
            action: "move".into(),
            covenant_id: "11".repeat(32),
            coin_tx_id: "22".repeat(32),
            coin_index: 0,
            coin_value_sompi: 2_020_000_000,
            redeem_hex: hex::encode(&r),
            params,
            funding: vec![],
        };
        let plan = build_action(&kind, &a).unwrap();
        assert_eq!(
            plan["outputs"][0]["value_sompi"],
            json!(2_020_000_000u64 - NET_MOVE)
        );
        assert_eq!(plan["successor"]["state"]["turn"], json!(2));
        println!("C4MOVE {}", serde_json::to_string(&plan).unwrap());
    }

    #[test]
    fn payouts_keep_the_fee_on_a_draw() {
        let v = Vault {
            hash: [7; 32],
            owner_pk_hex: String::new(),
            redeem_hex: String::new(),
        };
        let st = json!({"stake": 1_000_000_000u64, "fee_bps": 200, "winner": 3, "p1_pk": "aa".repeat(32), "p2_pk": "bb".repeat(32)});
        let o = payout_outputs(st.as_object().unwrap(), 2_000_000_000, &v).unwrap();
        assert_eq!(o.len(), 3);
        assert_eq!(o[0].value_sompi, 40_000_000);
        assert_eq!(
            o[1].value_sompi + o[2].value_sompi + NET_PAYOUT,
            2_000_000_000 - 40_000_000
        );
    }

    #[test]
    fn dead_switch_minimum_and_funding_budget() {
        assert_eq!(crate::toccata_oracle::P2PK_COMPUTE_BUDGET, 11);
        let v = Vault {
            hash: [7; 32],
            owner_pk_hex: String::new(),
            redeem_hex: String::new(),
        };
        let owner = "71fb164d5bdfe0fb947a969d6a81abae083a456751fe797e4156a3cca02017aa";
        let heir = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
        let low = CreateIn {
            creator_pk: owner.into(),
            stake_sompi: 0,
            fee_bps: Some(200),
            move_window_daa: None,
            interval_daa: Some(600),
            heir_pk: Some(heir.into()),
            deposit_sompi: Some(2_000_000_000),
            funding: None,
            fee_owner_pk: None,
            commit_hex: None,
            listing_id_hex: None,
        };
        assert!(start_state("dead_switch", &low, &v).is_err());
        let ok = CreateIn {
            deposit_sompi: Some(2_010_000_000),
            ..low
        };
        let (_, val) = start_state("dead_switch", &ok, &v).unwrap();
        assert_eq!(val, 2_010_000_000);
        assert_eq!(MIN_SWITCH + GAS, 2_010_000_000);
    }
}

#[cfg(test)]
mod gb3_checkin_fee_tests {
    #[test]
    fn vault_withdraw_leave_is_mass_safe() {
        // case: a 0.6 KAS vault at 99.9 percent left 0.0006 KAS (storage mass about 2.5e7).
        let ins = [60_000_000u64];
        let fee = NET_PAYOUT;
        let l = mass_safe_leave(&ins, 60_000_000, fee, 60_000, 60_000).unwrap();
        assert!(kip9_storage_mass(&ins, &[l, 60_000_000 - fee - l]) <= SAFE_STORAGE_MASS);
        assert!(l > 60_000);
        // a big vault keeps exactly the asked amount when it is already safe
        let big = [5_000_000_000u64, 3_000_000_000];
        assert_eq!(
            mass_safe_leave(&big, 8_000_000_000, fee, 8_000_000, 100_000_000).unwrap(),
            100_000_000
        );
        // a tiny vault cannot split
        assert!(mass_safe_leave(&[3_000_000], 3_000_000, fee, 3_000, 3_000).is_err());
    }

    use super::*;
    #[test]
    fn check_in_fee_clears_the_node_minimum_and_stays_under_the_script_cap() {
        // live node: "transaction has 30000 fees which is under the required amount of 310800 for compute mass 3108"
        assert!(
            NET_CHECKIN >= 310_800 * 3 / 2,
            "check in fee must clear the node minimum with margin"
        );
        assert!(
            NET_CHECKIN <= FEE_CAP,
            "the dead switch script allows at most FEE_CAP per check in"
        );
        assert!(
            GAS / NET_CHECKIN >= 10,
            "the starting gas should pay at least 10 check ins"
        );
    }
}
