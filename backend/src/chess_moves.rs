//! (user 7:00 PM step 4): chess board moves as two chained transactions. prepare-route
//! builds ChessMux.route (signed by the side to move, the clock charged honestly from the chain
//! DAA) into the piece worker; prepare-apply builds the worker's keyless apply back into the mux
//! (or, for the castle challenge prep, into the proof worker). Every next state comes from
//! chess_mirror.rs, which the chess harness replays in the script engine move by move. Both plans
//! keep the coin value exactly, so the wallet adds one signed fee input (sigOpCount 0, budget 11).
//! Unsigned; nothing is sent. O-08: chess is listed. prepare-timeout and
//! prepare-payout build the keyless end of a game.
use std::collections::HashMap;

use axum::{extract::Path, http::StatusCode, routing::post, Json, Router};
use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::chess_mirror as cm;
use crate::chess_tables::{self as ct, FieldValue, Table, Template};
use crate::event_templates::{encode_state, input_budget, p2sh_spk_hex};

type Reply = (StatusCode, Json<Value>);

fn fail(status: StatusCode, msg: impl Into<String>) -> Reply {
    (
        status,
        Json(json!({ "success": false, "error": msg.into() })),
    )
}

fn hex32(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Which member of this table a redeem is: Some(8) the router, Some(0..=7) a worker.
pub fn member<'a>(table: &'a Table, redeem: &[u8]) -> Option<(usize, &'a Template)> {
    if ct::split_state(&table.mux, redeem).is_some() {
        return Some((cm::MUX, &table.mux));
    }
    table
        .routes
        .iter()
        .enumerate()
        .find(|(_, t)| ct::split_state(t, redeem).is_some())
}

fn state_map(tpl: &Template, redeem: &[u8]) -> Result<Map<String, Value>, String> {
    let st = ct::split_state(tpl, redeem).ok_or("This redeem is not a member of this table.")?;
    let d: HashMap<String, FieldValue> =
        ct::decode_state(tpl, st).ok_or("The state does not decode.")?;
    Ok(d.into_iter()
        .map(|(k, v)| {
            (
                k,
                match v {
                    FieldValue::Int(i) => json!(i),
                    FieldValue::Bytes(b) => json!(hex::encode(b)),
                },
            )
        })
        .collect())
}

fn int(m: &Map<String, Value>, k: &str) -> Result<i64, String> {
    m.get(k)
        .and_then(Value::as_i64)
        .ok_or(format!("The state has no {k}."))
}
fn bytes(m: &Map<String, Value>, k: &str) -> Result<Vec<u8>, String> {
    m.get(k)
        .and_then(Value::as_str)
        .and_then(|h| hex::decode(h).ok())
        .ok_or(format!("The state has no {k}."))
}

pub fn g_of(m: &Map<String, Value>) -> Result<cm::G, String> {
    Ok(cm::G {
        board: bytes(m, "board")?
            .try_into()
            .map_err(|_| "The board is not 64 squares.")?,
        turn: int(m, "turn")?,
        status: int(m, "status")?,
        castle: bytes(m, "castle_rights")?
            .try_into()
            .map_err(|_| "Castle rights are 4 bytes.")?,
        ep: int(m, "en_passant_idx")?,
        psrc: int(m, "pending_src_idx")?,
        pdst: int(m, "pending_dst_idx")?,
        ppromo: int(m, "pending_promo")?,
        rcastle: int(m, "recent_castle")?,
        draw: int(m, "draw_state")?,
        wl: int(m, "white_left")?,
        bl: int(m, "black_left")?,
        lmd: int(m, "last_move_daa")?,
        ply: int(m, "ply")?,
    })
}

pub fn with_g(m: &Map<String, Value>, g: &cm::G) -> Map<String, Value> {
    let mut n = m.clone();
    n.insert("board".into(), json!(hex::encode(g.board)));
    n.insert("castle_rights".into(), json!(hex::encode(g.castle)));
    for (k, v) in [
        ("turn", g.turn),
        ("status", g.status),
        ("en_passant_idx", g.ep),
        ("pending_src_idx", g.psrc),
        ("pending_dst_idx", g.pdst),
        ("pending_promo", g.ppromo),
        ("recent_castle", g.rcastle),
        ("draw_state", g.draw),
        ("white_left", g.wl),
        ("black_left", g.bl),
        ("last_move_daa", g.lmd),
        ("ply", g.ply),
    ] {
        n.insert(k.into(), json!(v));
    }
    n
}

fn redeem_of(tpl: &Template, m: &Map<String, Value>) -> Result<Vec<u8>, String> {
    let mut r = tpl.prefix.clone();
    r.extend_from_slice(&encode_state(&tpl.fields, m)?);
    r.extend_from_slice(&tpl.suffix);
    Ok(r)
}

fn tag(entries: Option<&Value>, name: &str) -> Result<Vec<u8>, String> {
    let t = entries
        .and_then(|e| e.pointer(&format!("/{name}/dispatch_tag")))
        .and_then(Value::as_str)
        .ok_or(format!("The table has no {name} entry."))?;
    hex::decode(t).map_err(|_| "bad dispatch tag".into())
}

fn int8(w: &mut Vec<u8>, v: i64) -> Result<(), String> {
    w.push(0x08);
    w.extend_from_slice(&ct::script_num8(v).ok_or("A number is out of range.")?);
    Ok(())
}

const ROLE: [&str; 9] = [
    "pawn",
    "knight",
    "vert",
    "horiz",
    "diag",
    "king",
    "castle",
    "castle challenge",
    "router",
];

fn fee_input_note() -> Value {
    json!({"needed": true, "sig_op_count": 0, "compute_budget": crate::toccata_oracle::P2PK_COMPUTE_BUDGET,
           "note": "The coin value stays exactly. The wallet adds one of its own pay to key coins after the plan input, signs it, and takes its change back."})
}

/// Committed compute budget for a chess covenant input. The generic bound (every script byte at 100
/// units, every sigop at 100,000) commits 46 to 82 budget units, while the engine measures 40,000 to
/// 144,000 script units for every chess step. The node charges mass for
/// the committed budget (1,000 mass a unit, 100 sompi a gram), so the generic bound made a keyless
/// payout cost about 0.086 KAS, over the covenant's 0.05 KAS fee slack. A route (the only step with a
/// signature check) commits 30 units (309,999 units allowed, over 2x the measured 144k); every other
/// step 20 units (209,999 allowed, about 5x the measured 42k). Never above the generic bound.
/// Batch v5: network fee a keyless router timeout takes from the coin (script cap 0.05 KAS).
pub const TIMEOUT_FEE: u64 = 4_000_000; // v5 mux timeout weighs about 26.6k grams at budget 20; the script allows 0.05 KAS

pub fn chess_budget(entry: &str, ss: &[u8]) -> Result<u16, String> {
    let generic = input_budget(ss)?;
    let cap: u16 = if entry == "route" { 30 } else { 20 };
    Ok(generic.min(cap))
}

struct MoveInput<'a> {
    coin: &'a CoinIn,
    cid: &'a str,
    tx: &'a str,
    redeem: &'a [u8],
    sequence: u64,
    lock_time: u64,
}

struct MoveOutput<'a> {
    role: &'a str,
    redeem: &'a [u8],
    state: &'a Map<String, Value>,
}

fn plan(
    entry: &str,
    input: MoveInput<'_>,
    w: Vec<u8>,
    slots: Value,
    output: MoveOutput<'_>,
    extra: Value,
) -> Result<Value, String> {
    let MoveInput {
        coin,
        cid,
        tx: req_tx,
        redeem,
        sequence,
        lock_time,
    } = input;
    let MoveOutput {
        role: out_tpl_role,
        redeem: out_redeem,
        state: out_state,
    } = output;
    let idx = coin.coin_index;
    let value = coin.coin_value_sompi;
    let mut ss = w.clone();
    ct::push(&mut ss, redeem);
    Ok(json!({
        "success": true, "signed": false, "submit": false, "broadcast": false,
        "kind": "chess", "entry": entry, "tx_version": 1, "lock_time": lock_time,
        "inputs": [{
            "previous_outpoint": { "transaction_id": req_tx, "index": idx },
            "value_sompi": value,
            "redeem_hex": hex::encode(redeem),
            "witness_hex": hex::encode(&w),
            "signature_script_hex": hex::encode(&ss),
            "sequence": sequence,
            "sig_slots": slots,
            "compute_budget": chess_budget(entry, &ss)?,
        }],
        "outputs": [{
            "value_sompi": value,
            "script_public_key_hex": p2sh_spk_hex(out_redeem),
            "address": ct::p2sh_address(out_redeem),
            "redeem_hex": hex::encode(out_redeem),
            "covenant": { "authorizing_input": 0, "covenant_id": cid },
        }],
        "successor": { "member": out_tpl_role, "state": out_state },
        "funding_input_needed": true,
        "funding_input_compute_budget": crate::toccata_oracle::P2PK_COMPUTE_BUDGET,
        "fee_input": fee_input_note(),
        "next": extra,
        "engine_checked": false,
        "note": "Unsigned. Every next state follows chess_mirror.rs (replayed in the script engine by the chess harness); the server engine replays the signed transaction before it can be sent.",
    }))
}

#[derive(Deserialize, Debug, Clone)]
pub struct CoinIn {
    pub covenant_id: String,
    pub coin_tx_id: String,
    #[serde(default)]
    pub coin_index: u32,
    pub coin_value_sompi: u64,
    pub redeem_hex: String,
}

#[derive(Deserialize, Debug, Clone)]
pub struct RouteIn {
    #[serde(flatten)]
    pub coin: CoinIn,
    /// [x, y] files and ranks 0 to 7; omit for a side action (surrender, claim or accept a draw).
    #[serde(default)]
    pub from: Option<[i64; 2]>,
    #[serde(default)]
    pub to: Option<[i64; 2]>,
    #[serde(default)]
    pub promo: i64,
    /// 0 none, 1 offer a draw with this move, 2 claim a draw, 3 surrender, 4 accept a draw.
    #[serde(default)]
    pub action: i64,
    /// Set 7 to start a castle challenge with this move; otherwise picked from the piece.
    #[serde(default)]
    pub selector: Option<usize>,
    /// The chain DAA now and the DAA of the block that holds the router coin.
    pub now_daa: i64,
    pub coin_daa: i64,
}

fn check_ids(c: &CoinIn) -> Result<(String, String, Vec<u8>), String> {
    let cid = c.covenant_id.trim().to_ascii_lowercase();
    let tx = c.coin_tx_id.trim().to_ascii_lowercase();
    if !hex32(&cid) || !hex32(&tx) {
        return Err("Ids are 32 bytes of hex.".into());
    }
    let redeem = hex::decode(c.redeem_hex.trim()).map_err(|_| "The redeem must be hex.")?;
    Ok((cid, tx, redeem))
}

/// ChessMux.route for one move or side action.
pub fn build_route(table: &Table, req: &RouteIn) -> Result<Value, String> {
    let (cid, tx, redeem) = check_ids(&req.coin)?;
    let (sel_of, tpl) = member(table, &redeem).ok_or("This redeem is not a coin of this table.")?;
    if sel_of != cm::MUX {
        return Err(format!(
            "This coin is the {} worker; send prepare-apply for it first.",
            ROLE[sel_of]
        ));
    }
    let m = state_map(tpl, &redeem)?;
    let g = g_of(&m)?;
    let mover = if g.turn == 0 {
        bytes(&m, "white_player")?
    } else {
        bytes(&m, "black_player")?
    };
    // The clock: charge the real time since the last move, bounded by the router coin's age (the
    // script proves the coin is at least `elapsed` old through the input sequence).
    let age = req.now_daa - req.coin_daa;
    let since = req.now_daa - g.lmd;
    if age < 0 || since < 0 {
        return Err("now_daa is before the router coin or the last move.".into());
    }
    let elapsed = age.min(since).max(0);
    let last = g.lmd + elapsed;
    let side = req.from.is_none() && req.to.is_none();
    let (from, to) = if side {
        ((-1, -1), (-1, -1))
    } else {
        let f = req.from.ok_or("from is needed with to.")?;
        let t = req.to.ok_or("to is needed with from.")?;
        ((f[0], f[1]), (t[0], t[1]))
    };
    let sel = if side {
        cm::MUX
    } else if let Some(s) = req.selector {
        s
    } else {
        cm::selector_for(&g.board, from, to)?
    };
    let routed = cm::route(&g, sel, from, to, req.promo, req.action, elapsed, last)?;
    if sel <= cm::KING || sel == cm::CASTLE {
        // Refuse an illegal move here, before the player signs a route the worker would refuse.
        cm::apply(&routed, sel)?;
    }
    let target = if sel == cm::MUX {
        &table.mux
    } else {
        table
            .routes
            .get(sel)
            .ok_or("The table has no such worker.")?
    };
    let next = with_g(&m, &routed);
    let out = redeem_of(target, &next)?;
    let mut w = Vec::new();
    for v in [
        sel as i64, from.0, from.1, to.0, to.1, req.promo, req.action, elapsed, last,
    ] {
        int8(&mut w, v)?;
    }
    w.push(0x41);
    let slot = w.len();
    w.extend_from_slice(&[0u8; 65]);
    ct::push(&mut w, &mover);
    ct::push(&mut w, &target.prefix);
    ct::push(&mut w, &target.suffix);
    ct::push(&mut w, &tag(table.raw.pointer("/mux/entries"), "route")?);
    let slots = json!([{ "param": "s", "kind": "schnorr_sighash_all", "witness_offset": slot, "signer": hex::encode(&mover) }]);
    let then = if sel == cm::MUX {
        Value::Null
    } else {
        json!({"step": "prepare-apply", "member": ROLE[sel], "note": "Once this route is sent, its output 0 is the worker coin; prepare-apply on it returns the move to the router."})
    };
    let mut v = plan(
        "route",
        MoveInput {
            coin: &req.coin,
            cid: &cid,
            tx: &tx,
            redeem: &redeem,
            sequence: elapsed as u64,
            lock_time: last as u64,
        },
        w,
        slots,
        MoveOutput {
            role: ROLE[sel],
            redeem: &out,
            state: &next,
        },
        then,
    )?;
    v["clock"] = json!({ "elapsed_daa": elapsed, "last_move_daa": last, "white_left": routed.wl, "black_left": routed.bl });
    v["selector"] = json!(sel);
    Ok(v)
}

/// A worker's keyless apply: to the router, or for the castle challenge prep to the proof worker.
pub fn build_apply(table: &Table, req: &CoinIn) -> Result<Value, String> {
    let (cid, tx, redeem) = check_ids(req)?;
    let (sel, tpl) = member(table, &redeem).ok_or("This redeem is not a coin of this table.")?;
    if sel == cm::MUX {
        return Err("This coin is the router; a move starts with prepare-route.".into());
    }
    let m = state_map(tpl, &redeem)?;
    let g = g_of(&m)?;
    let (n, next_sel) = cm::apply(&g, sel)?;
    let target = match next_sel {
        Some(s) => table.routes.get(s).ok_or("The table has no such worker.")?,
        None => &table.mux,
    };
    let next = with_g(&m, &n);
    let out = redeem_of(target, &next)?;
    let mut w = Vec::new();
    ct::push(&mut w, &target.prefix);
    ct::push(&mut w, &target.suffix);
    let entries = table.raw.pointer(&format!("/routes/{sel}/entries"));
    ct::push(&mut w, &tag(entries, "apply")?);
    let role = match next_sel {
        Some(s) => ROLE[s],
        None => "router",
    };
    let then = match next_sel {
        Some(_) => json!({"step": "prepare-apply", "member": role}),
        None => Value::Null,
    };
    plan(
        "apply",
        MoveInput {
            coin: req,
            cid: &cid,
            tx: &tx,
            redeem: &redeem,
            sequence: 0,
            lock_time: 0,
        },
        w,
        json!([]),
        MoveOutput {
            role,
            redeem: &out,
            state: &next,
        },
        then,
    )
}

fn with_table(hash: &str) -> Result<(std::sync::Arc<ct::Registry>, usize), Reply> {
    let reg = ct::load_registry().map_err(|e| fail(StatusCode::SERVICE_UNAVAILABLE, e))?;
    let i = reg
        .tables
        .iter()
        .position(|t| t.template_hash.eq_ignore_ascii_case(hash.trim()))
        .ok_or_else(|| fail(StatusCode::NOT_FOUND, "No chess table has that id."))?;
    Ok((reg, i))
}

async fn route_handler(Path(hash): Path<String>, Json(req): Json<RouteIn>) -> Reply {
    let (reg, i) = match with_table(&hash) {
        Ok(x) => x,
        Err(r) => return r,
    };
    match build_route(&reg.tables[i], &req) {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => fail(StatusCode::BAD_REQUEST, e),
    }
}

async fn apply_handler(Path(hash): Path<String>, Json(req): Json<CoinIn>) -> Reply {
    let (reg, i) = match with_table(&hash) {
        Ok(x) => x,
        Err(r) => return r,
    };
    match build_apply(&reg.tables[i], &req) {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => fail(StatusCode::BAD_REQUEST, e),
    }
}

/// The decoded state of a game coin of this table (router or worker), for the board page and
/// the payout sender. Null for a redeem that is not a game coin of this table.
pub fn coin_state(table: &Table, redeem_hex: &str) -> Value {
    let Ok(redeem) = hex::decode(redeem_hex.trim()) else {
        return Value::Null;
    };
    let Some((sel, tpl)) = member(table, &redeem) else {
        return Value::Null;
    };
    match state_map(tpl, &redeem) {
        Ok(mut m) => {
            m.remove("route_templates");
            m.remove("mux_template");
            json!({ "member": ROLE[sel], "selector": sel, "fields": Value::Object(m) })
        }
        Err(_) => Value::Null,
    }
}

/// Permissionless timeout (router or worker coin): once the coin is older than the clock of the
/// side to move, anyone may set the result. Keyless; the coin value stays exactly, so the sender
/// adds a network fee coin of its own (or the node must take it at zero fee).
pub fn build_timeout(table: &Table, req: &CoinIn) -> Result<Value, String> {
    let (cid, tx, redeem) = check_ids(req)?;
    let (sel, tpl) = member(table, &redeem).ok_or("This redeem is not a coin of this table.")?;
    let m = state_map(tpl, &redeem)?;
    let g = g_of(&m)?;
    if g.status != 0 {
        return Err("The game already has a result.".into());
    }
    let mover_left = if g.turn == 0 { g.wl } else { g.bl };
    if mover_left <= 0 {
        return Err("The clock of the side to move is not positive.".into());
    }
    let mut n = g.clone();
    n.status = if g.draw == 1 {
        3
    } else if g.turn == 0 {
        2
    } else {
        1
    };
    n.ep = -1;
    n.psrc = -1;
    n.pdst = -1;
    n.ppromo = 0;
    n.rcastle = 0;
    n.draw = 3;
    let next = with_g(&m, &n);
    let out = redeem_of(&table.mux, &next)?;
    let entries = if sel == cm::MUX {
        table.raw.pointer("/mux/entries")
    } else {
        table.raw.pointer(&format!("/routes/{sel}/entries"))
    };
    let mut w = Vec::new();
    ct::push(&mut w, &table.mux.prefix);
    ct::push(&mut w, &table.mux.suffix);
    ct::push(&mut w, &tag(entries, "timeout")?);
    let mut v = plan(
        "timeout",
        MoveInput {
            coin: req,
            cid: &cid,
            tx: &tx,
            redeem: &redeem,
            sequence: mover_left as u64,
            lock_time: 0,
        },
        w,
        json!([]),
        MoveOutput {
            role: "router",
            redeem: &out,
            state: &next,
        },
        Value::Null,
    )?;
    let result = match n.status {
        1 => "white",
        2 => "black",
        _ => "draw",
    };
    v["keyless"] = json!(true);
    if table.seat && sel == cm::MUX {
        // Batch v5 mux: the timeout pays its own network fee from the coin (at most 0.05 KAS),
        // so a keyless sender needs no coin of its own.
        let nf = TIMEOUT_FEE;
        if req.coin_value_sompi <= nf {
            return Err("The coin is too small to pay the timeout fee.".into());
        }
        v["outputs"][0]["value_sompi"] = json!(req.coin_value_sompi - nf);
        v["funding_input_needed"] = json!(false);
        v["funding_input_compute_budget"] = Value::Null;
        v["fee_input"] = Value::Null;
        v["network_fee_sompi"] = json!(nf);
    }
    v["timeout"] = json!({ "from_member": ROLE[sel], "mover": if g.turn == 0 { "white" } else { "black" }, "mover_left_daa": mover_left, "result": result,
                            "note": "Valid once this coin is at least mover_left_daa DAA old (the input sequence)." });
    Ok(v)
}

/// Keyless router payout of a finished game (status 1 white win, 2 black win, 3 draw). With a
/// listed fee the fee stays in the router (status 4, 5, 6); the winner, or each player on a draw,
/// takes the rest minus the network fee, which comes out of the game coin (FEE_CAP slack).
pub fn build_payout(table: &Table, req: &CoinIn, network_fee: u64) -> Result<Value, String> {
    let (cid, tx, redeem) = check_ids(req)?;
    let (sel, tpl) = member(table, &redeem).ok_or("This redeem is not a coin of this table.")?;
    if sel != cm::MUX {
        return Err("Only the router coin pays out; apply or time out this worker first.".into());
    }
    let m = state_map(tpl, &redeem)?;
    let g = g_of(&m)?;
    if !(1..=3).contains(&g.status) {
        return Err(if g.status == 0 {
            "The game is still live.".into()
        } else {
            "This game is already paid out; the listed fee stays for the owner.".into()
        });
    }
    let fee_bps = int(&m, "fee_bps")?;
    if !(0..=5000).contains(&fee_bps) {
        return Err("The listed fee is out of range.".into());
    }
    if network_fee == 0 || network_fee > ct::FEE_CAP_SOMPI {
        return Err("The network fee must be above 0 and at most 0.05 KAS.".into());
    }
    let gv = i64::try_from(req.coin_value_sompi).map_err(|_| "The coin value is out of range.")?;
    // The covenant uses a signed script number for this intermediate.
    // Reject a product the script cannot represent, even on release builds.
    let fee = gv
        .checked_mul(fee_bps)
        .ok_or("The fee product is outside the script range.")?
        / 10000;
    let pay = gv - fee;
    // Without a listed fee the script requires exact principal payments.
    // A separate wallet coin then pays the full network fee.
    let nf = if fee == 0 { 0 } else { network_fee as i64 };
    let wpk = bytes(&m, "white_player")?;
    let bpk = bytes(&m, "black_player")?;
    let spk = |k: &[u8]| format!("20{}ac", hex::encode(k));
    let mut n = g.clone();
    n.status = match g.status {
        1 => 4,
        2 => 5,
        _ => 6,
    };
    let next = with_g(&m, &n);
    let out = redeem_of(&table.mux, &next)?;
    // a v7 table (fee.listing) pays the fee as its own coin to the event fee vault,
    // P2SH(owner_pk); a v5 table keeps it in the router for the owner claim.
    let to_vault = fee != 0 && table.raw.pointer("/fee/listing").is_some();
    let mut outputs = Vec::new();
    if to_vault {
        outputs.push(json!({ "value_sompi": fee, "script_public_key_hex": format!("aa20{}87", hex::encode(bytes(&m, "owner_pk")?)), "covenant": Value::Null }));
    } else if fee > 0 {
        outputs.push(json!({
            "value_sompi": fee,
            "script_public_key_hex": p2sh_spk_hex(&out),
            "address": ct::p2sh_address(&out),
            "redeem_hex": hex::encode(&out),
            "covenant": { "authorizing_input": 0, "covenant_id": cid },
        }));
    }
    let mut paid = Vec::new();
    if g.status == 3 {
        let wf = fee / 2;
        let bf = fee - wf;
        let white_pay = gv / 2 - wf;
        let black_pay = (gv - gv / 2) - bf;
        let (nw, nb) = (nf / 2, nf - nf / 2);
        if white_pay - nw <= 0 || black_pay - nb <= 0 {
            return Err("The game value is too small for this network fee.".into());
        }
        outputs.push(json!({ "value_sompi": white_pay - nw, "script_public_key_hex": spk(&wpk), "covenant": Value::Null }));
        outputs.push(json!({ "value_sompi": black_pay - nb, "script_public_key_hex": spk(&bpk), "covenant": Value::Null }));
        paid.push(json!({"to": "white", "pk": hex::encode(&wpk), "sompi": white_pay - nw}));
        paid.push(json!({"to": "black", "pk": hex::encode(&bpk), "sompi": black_pay - nb}));
    } else {
        let (who, k) = if g.status == 1 {
            ("white", &wpk)
        } else {
            ("black", &bpk)
        };
        if pay - nf <= 0 {
            return Err("The game value is too small for this network fee.".into());
        }
        outputs.push(json!({ "value_sompi": pay - nf, "script_public_key_hex": spk(k), "covenant": Value::Null }));
        paid.push(json!({"to": who, "pk": hex::encode(k), "sompi": pay - nf}));
    }
    let mut w = Vec::new();
    ct::push(&mut w, &table.mux.prefix);
    ct::push(&mut w, &table.mux.suffix);
    ct::push(&mut w, &tag(table.raw.pointer("/mux/entries"), "payout")?);
    let mut ss = w.clone();
    ct::push(&mut ss, &redeem);
    Ok(json!({
        "success": true, "signed": false, "submit": false, "broadcast": false,
        "kind": "chess", "entry": "payout", "tx_version": 1, "lock_time": 0, "keyless": true,
        "inputs": [{
            "previous_outpoint": { "transaction_id": tx, "index": req.coin_index },
            "value_sompi": req.coin_value_sompi,
            "redeem_hex": hex::encode(&redeem),
            "witness_hex": hex::encode(&w),
            "signature_script_hex": hex::encode(&ss),
            "sequence": 0,
            "sig_slots": [],
            "compute_budget": chess_budget("payout", &ss)?,
        }],
        "outputs": outputs,
        "successor": if to_vault || fee == 0 { Value::Null } else { json!({ "member": "router", "state": next }) },
        "fee_to_vault": to_vault,
        "payout": { "result": match g.status { 1 => "white", 2 => "black", _ => "draw" }, "game_value_sompi": gv, "fee_kept_sompi": fee, "fee_bps": fee_bps, "network_fee_sompi": nf, "paid": paid },
        "funding_input_needed": fee == 0,
        "funding_input_compute_budget": if fee == 0 { json!(crate::toccata_oracle::P2PK_COMPUTE_BUDGET) } else { Value::Null },
        "fee_input": if fee == 0 { fee_input_note() } else { Value::Null },
        "engine_checked": false,
        "note": if fee == 0 {
            "The full game value goes to the recipients. A separately signed wallet input must pay the network fee."
        } else if to_vault {
            "The listed fee goes to its vault. The game pays the network fee."
        } else {
            "The listed fee stays in the router for its owner. The game pays the network fee."
        },
    }))
}

/// Unsigned ChessMux owner_claim on a paid router coin (status 4, 5 or 6): output 0 keeps at least
/// 1 percent with the same state, output 1 pays the fee owner named in the coin. The owner signs.
pub fn build_owner_claim(table: &Table, req: &CoinIn, network_fee: u64) -> Result<Value, String> {
    let (cid, tx, redeem) = check_ids(req)?;
    let (sel, tpl) = member(table, &redeem).ok_or("This redeem is not a coin of this table.")?;
    if sel != cm::MUX {
        return Err("The listed fee is held by the router coin.".into());
    }
    let m = state_map(tpl, &redeem)?;
    let g = g_of(&m)?;
    if !(4..=6).contains(&g.status) {
        return Err("The fee is claimable once the game is paid out (status 4, 5 or 6).".into());
    }
    let owner = bytes(&m, "owner_pk")?;
    let v = req.coin_value_sompi;
    if v <= 1 {
        return Err("This coin holds nothing to claim.".into());
    }
    let leave = v.div_ceil(100);
    if network_fee == 0 || network_fee > ct::FEE_CAP_SOMPI || v - leave <= network_fee {
        return Err(
            "The network fee must be above 0, at most 0.05 KAS and below what is taken.".into(),
        );
    }
    let mut w = Vec::new();
    w.push(0x41);
    let slot = w.len();
    w.extend_from_slice(&[0u8; 65]);
    ct::push(&mut w, &table.mux.prefix);
    ct::push(&mut w, &table.mux.suffix);
    ct::push(
        &mut w,
        &tag(table.raw.pointer("/mux/entries"), "owner_claim")?,
    );
    let mut ss = w.clone();
    ct::push(&mut ss, &redeem);
    Ok(json!({
        "success": true, "signed": false, "submit": false, "broadcast": false,
        "kind": "chess", "entry": "owner_claim", "tx_version": 1, "lock_time": 0, "keyless": false,
        "signer_pk": hex::encode(&owner),
        "inputs": [{
            "previous_outpoint": { "transaction_id": tx, "index": req.coin_index },
            "value_sompi": v,
            "redeem_hex": hex::encode(&redeem),
            "witness_hex": hex::encode(&w),
            "signature_script_hex": hex::encode(&ss),
            "sequence": 0,
            "sig_slots": [{ "param": "owner_sig", "kind": "schnorr_sighash_all", "witness_offset": slot, "signer": hex::encode(&owner) }],
            "compute_budget": chess_budget("owner_claim", &ss)?,
        }],
        "outputs": [
            { "value_sompi": leave, "script_public_key_hex": p2sh_spk_hex(&redeem), "address": ct::p2sh_address(&redeem), "redeem_hex": hex::encode(&redeem),
              "covenant": { "authorizing_input": 0, "covenant_id": cid } },
            { "value_sompi": v - leave - network_fee, "script_public_key_hex": format!("20{}ac", hex::encode(&owner)), "covenant": Value::Null },
        ],
        "successor": { "member": "router", "state": m },
        "funding_input_needed": false,
        "network_fee_sompi": network_fee,
        "engine_checked": false,
        "note": "Unsigned. Only the fee owner key in the coin can sign; at least 1 percent stays in the router.",
    }))
}

async fn owner_claim_handler(Path(hash): Path<String>, Json(req): Json<PayoutIn>) -> Reply {
    let (reg, i) = match with_table(&hash) {
        Ok(x) => x,
        Err(r) => return r,
    };
    match build_owner_claim(
        &reg.tables[i],
        &req.coin,
        req.network_fee_sompi.unwrap_or(1_000_000),
    ) {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => fail(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(Deserialize, Debug, Clone)]
pub struct PayoutIn {
    #[serde(flatten)]
    pub coin: CoinIn,
    #[serde(default)]
    pub network_fee_sompi: Option<u64>,
}

async fn timeout_handler(Path(hash): Path<String>, Json(req): Json<CoinIn>) -> Reply {
    let (reg, i) = match with_table(&hash) {
        Ok(x) => x,
        Err(r) => return r,
    };
    match build_timeout(&reg.tables[i], &req) {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => fail(StatusCode::BAD_REQUEST, e),
    }
}

async fn payout_handler(Path(hash): Path<String>, Json(req): Json<PayoutIn>) -> Reply {
    let (reg, i) = match with_table(&hash) {
        Ok(x) => x,
        Err(r) => return r,
    };
    match build_payout(
        &reg.tables[i],
        &req.coin,
        req.network_fee_sompi.unwrap_or(3_000_000),
    ) {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => fail(StatusCode::BAD_REQUEST, e),
    }
}

pub fn routes() -> Router {
    Router::new()
        .route("/chess/table/:hash/prepare-route", post(route_handler))
        .route("/chess/table/:hash/prepare-apply", post(apply_handler))
        .route("/chess/table/:hash/prepare-timeout", post(timeout_handler))
        .route("/chess/table/:hash/prepare-payout", post(payout_handler))
        .route(
            "/chess/table/:hash/prepare-owner-claim",
            post(owner_claim_handler),
        )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::event_templates::{build_chess_join, ChessJoinRequest};

    fn key(seed: u8) -> [u8; 32] {
        let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &[seed; 32]).unwrap();
        kp.x_only_public_key().0.serialize()
    }
    fn table() -> Table {
        let raw: Value = serde_json::from_str(
            &std::fs::read_to_string(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/tests/fixtures/chess_tables_registry_live_gb3.json"
            ))
            .unwrap(),
        )
        .unwrap();
        ct::parse_registry(&raw).unwrap().tables.remove(0)
    }
    fn coin(redeem: &str, value: u64) -> CoinIn {
        CoinIn {
            covenant_id: "cd".repeat(32),
            coin_tx_id: "ab".repeat(32),
            coin_index: 0,
            coin_value_sompi: value,
            redeem_hex: redeem.into(),
        }
    }

    fn finished(t: &Table, status: i64, fee_bps: i64, amount: u64) -> CoinIn {
        let fee = t.fee.as_ref().map(|f| f.default_bps).unwrap_or(0);
        let owner = t.fee.as_ref().and_then(|f| f.owner_pk).unwrap_or([0u8; 32]);
        let open = ct::open_redeem_with_fee(t, &key(2), 1, 600_000_000, fee, &owner);
        let join = build_chess_join(
            t,
            &ChessJoinRequest {
                covenant_id: "cd".repeat(32),
                coin_tx_id: "ab".repeat(32),
                coin_index: 0,
                redeem_hex: hex::encode(&open),
                joiner_pk_hex: Some(hex::encode(key(3))),
                start_daa: Some(1_000),
                salt_hex: None,
                secret_hex: None,
                coin_value_sompi: None,
            },
        )
        .unwrap();
        let mux = hex::decode(join["outputs"][0]["redeem_hex"].as_str().unwrap()).unwrap();
        let mut fields = state_map(&t.mux, &mux).unwrap();
        fields.insert("status".into(), json!(status));
        fields.insert("fee_bps".into(), json!(fee_bps));
        coin(&hex::encode(redeem_of(&t.mux, &fields).unwrap()), amount)
    }

    #[test]
    fn payout_large_fee_product_refuses_instead_of_wrapping_or_panicking() {
        let t = table();
        let input = finished(&t, 3, 5000, i64::MAX as u64);
        assert!(build_payout(&t, &input, 2_500_000).is_err());
    }

    #[test]
    fn payout_keeps_odd_draw_remainder_and_rejects_bad_evidence() {
        let t = table();
        let input = finished(&t, 3, 200, 1_200_000_001);
        let reply = build_payout(&t, &input, 2_500_001).unwrap();
        for (i, expected) in [24_000_000, 586_750_000, 586_750_000]
            .into_iter()
            .enumerate()
        {
            assert_eq!(reply["outputs"][i]["value_sompi"], expected);
        }
        for fee in [0, ct::FEE_CAP_SOMPI + 1] {
            assert!(build_payout(&t, &input, fee).is_err());
        }
        for status in [0, 4, 5, 6, 7] {
            let spent = finished(&t, status, 200, 1_200_000_000);
            assert!(build_payout(&t, &spent, 3_000_000).is_err());
        }
    }

    #[test]
    fn fee_free_payout_returns_exact_principal_without_a_phantom_successor() {
        let t = table();
        for status in 1..=3 {
            let input = finished(&t, status, 0, 1_200_000_001);
            let plan = build_payout(&t, &input, 4_000_000).unwrap();
            assert!(plan["successor"].is_null());
            assert_eq!(plan["funding_input_needed"], true);
            assert_eq!(plan["payout"]["network_fee_sompi"], 0);
            let outputs = plan["outputs"].as_array().unwrap();
            assert!(outputs.iter().all(|o| o["covenant"].is_null()));
            assert_eq!(
                outputs
                    .iter()
                    .map(|o| o["value_sompi"].as_u64().unwrap())
                    .sum::<u64>(),
                1_200_000_001
            );
            if status == 3 {
                assert_eq!(outputs[0]["value_sompi"], 600_000_000);
                assert_eq!(outputs[1]["value_sompi"], 600_000_001);
            } else {
                assert_eq!(outputs.len(), 1);
                let recipient = key(if status == 1 { 3 } else { 2 });
                assert_eq!(
                    outputs[0]["script_public_key_hex"],
                    format!("20{}ac", hex::encode(recipient))
                );
            }
        }
    }

    #[test]
    fn route_then_apply_moves_a_pawn_and_charges_the_clock() {
        let t = table();
        let fee = t.fee.as_ref().map(|f| f.default_bps).unwrap_or(0);
        let owner = t.fee.as_ref().and_then(|f| f.owner_pk).unwrap_or([0u8; 32]);
        let open = if t.fee.is_some() {
            ct::open_redeem_with_fee(&t, &key(2), 1, 600_000_000, fee, &owner)
        } else {
            ct::open_redeem(&t, &key(2), 1, 600_000_000)
        };
        let join = build_chess_join(
            &t,
            &ChessJoinRequest {
                covenant_id: "cd".repeat(32),
                coin_tx_id: "ab".repeat(32),
                coin_index: 0,
                redeem_hex: hex::encode(&open),
                joiner_pk_hex: Some(hex::encode(key(3))),
                start_daa: Some(1_000),
                salt_hex: None,
                secret_hex: None,
                coin_value_sompi: None,
            },
        )
        .unwrap();
        let mux = join["outputs"][0]["redeem_hex"]
            .as_str()
            .unwrap()
            .to_string();
        let req = RouteIn {
            coin: coin(&mux, 1_200_000_000),
            from: Some([4, 1]),
            to: Some([4, 3]),
            promo: 0,
            action: 0,
            selector: None,
            now_daa: 1_300,
            coin_daa: 1_100,
        };
        let r = build_route(&t, &req).unwrap();
        assert_eq!(r["selector"], 0);
        assert_eq!(r["clock"]["elapsed_daa"], 200);
        assert_eq!(r["lock_time"], 1_200);
        assert_eq!(r["inputs"][0]["sequence"], 200);
        assert_eq!(
            r["inputs"][0]["sig_slots"][0]["signer"],
            json!(hex::encode(key(3))),
            "white (the joiner, opener took black) signs"
        );
        assert_eq!(r["outputs"][0]["value_sompi"], 1_200_000_000u64);
        let worker = r["outputs"][0]["redeem_hex"].as_str().unwrap().to_string();
        assert_eq!(
            member(&t, &hex::decode(&worker).unwrap()).unwrap().0,
            cm::PAWN
        );
        let a = build_apply(&t, &coin(&worker, 1_200_000_000)).unwrap();
        assert!(a["inputs"][0]["sig_slots"].as_array().unwrap().is_empty());
        let back = hex::decode(a["outputs"][0]["redeem_hex"].as_str().unwrap()).unwrap();
        let (sel, tpl) = member(&t, &back).unwrap();
        assert_eq!(sel, cm::MUX);
        let g = g_of(&state_map(tpl, &back).unwrap()).unwrap();
        assert_eq!(
            (g.board[28], g.board[12], g.turn, g.ep, g.ply, g.wl),
            (1, 0, 1, 20, 1, t.clock_initial - 200)
        );
        // an illegal move is refused before anyone signs
        let bad = RouteIn {
            from: Some([4, 1]),
            to: Some([4, 4]),
            ..req.clone()
        };
        assert!(build_route(&t, &bad).is_err());
        // a router coin is not a worker
        assert!(build_apply(&t, &coin(&mux, 1)).is_err());
        // surrender is a router to router side action
        let s = build_route(
            &t,
            &RouteIn {
                from: None,
                to: None,
                action: 3,
                ..req.clone()
            },
        )
        .unwrap();
        assert_eq!(s["successor"]["state"]["status"], 2);
    }
}
