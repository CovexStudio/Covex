// Covex chess family tests (grokbot2, 2026-11-23; O-03 fee fields, grokbot3, 2026-11-25). Runs the adapted contracts in
// /workspace/gb2-backend/contracts-next/chess (COVEX_CHESS_DIR) on the Toccata script
// engine from kaspanet/silverscript master 443d519e, the same compiler commit as the
// pinned silverc 1548bbdd. Every accepted case checks the exact next state by comparing
// the output script with a contract compiled from the expected state.
mod common;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use kaspa_consensus_core::Hash;
use kaspa_consensus_core::hashing::sighash::{SigHashReusedValuesUnsync, calc_schnorr_signature_hash};
use kaspa_consensus_core::hashing::sighash_type::SIG_HASH_ALL;
use kaspa_consensus_core::mass::units::SigopCount;
use kaspa_consensus_core::tx::{
    CovenantBinding, PopulatedTransaction, ScriptPublicKey, Transaction, TransactionId, TransactionInput, TransactionOutpoint,
    TransactionOutput, UtxoEntry, VerifiableTransaction,
};
use kaspa_txscript::caches::Cache;
use kaspa_txscript::covenants::CovenantsContext;
use kaspa_txscript::{EngineCtx, EngineFlags, TxScriptEngine, pay_to_script_hash_script, pay_to_script_hash_signature_script_with_flags};
use kaspa_txscript_errors::TxScriptError;
use secp256k1::{Keypair, Message, Secp256k1, SecretKey};
use silverscript_abi::{ArtifactValue, SilAbiArtifact};
use silverscript_lang::compiler::{CompileOptions, compile_to_sil_abi_artifact_with_options};

const D: u64 = 50_000_000; // 0.5 KAS deposit per player in these tests
const FEE_BPS: i64 = 200; // default listed fee, 2%
const FEE_CAP: u64 = 5_000_000;
const OWNER_SEED: u8 = 8;

fn owner() -> Player {
    player(OWNER_SEED)
}
fn listed_fee(value: u64, bps: i64) -> u64 {
    value * (bps as u64) / 10_000
}
fn payout_args() -> impl Fn(Vec<u8>) -> Vec<ArtifactValue> {
    let f = fam();
    let prefix = f.mux.prefix.clone();
    let suffix = f.mux.suffix.clone();
    move |_| vec![ArtifactValue::Bytes(prefix.clone()), ArtifactValue::Bytes(suffix.clone())]
}
fn claim_args() -> impl Fn(Vec<u8>) -> Vec<ArtifactValue> {
    let f = fam();
    let prefix = f.mux.prefix.clone();
    let suffix = f.mux.suffix.clone();
    move |s| vec![ArtifactValue::Bytes(s), ArtifactValue::Bytes(prefix.clone()), ArtifactValue::Bytes(suffix.clone())]
}

fn dir() -> String {
    if let Ok(p) = std::env::var("COVEX_CHESS_DIR") {
        return p;
    }
    for p in [
        "/srv/covex/studio/contracts-next/chess",
        "/workspace/ch6-test/studio/contracts-next/chess",
        "/workspace/gb2-backend/contracts-next/chess",
    ] {
        if std::path::Path::new(p).is_dir() {
            return p.into();
        }
    }
    "/workspace/gb2-backend/contracts-next/chess".into()
}
fn src(name: &str) -> &'static str {
    static C: OnceLock<Mutex<HashMap<String, &'static str>>> = OnceLock::new();
    let mut c = C.get_or_init(|| Mutex::new(HashMap::new())).lock().unwrap();
    if let Some(s) = c.get(name) {
        return s;
    }
    let s: &'static str = Box::leak(std::fs::read_to_string(format!("{}/{}", dir(), name)).unwrap().into_boxed_str());
    c.insert(name.into(), s);
    s
}
fn compile(source: &'static str, ctor: &[ArtifactValue]) -> Arc<SilAbiArtifact> {
    static C: OnceLock<Mutex<HashMap<String, Arc<SilAbiArtifact>>>> = OnceLock::new();
    let key = format!("{:p}:{}", source.as_ptr(), serde_json::to_string(ctor).unwrap());
    if let Some(a) = C.get_or_init(|| Mutex::new(HashMap::new())).lock().unwrap().get(&key) {
        return a.clone();
    }
    let a = Arc::new(compile_to_sil_abi_artifact_with_options(source, ctor, CompileOptions::default()).expect("compile"));
    C.get().unwrap().lock().unwrap().insert(key, a.clone());
    a
}

struct Tpl {
    prefix: Vec<u8>,
    suffix: Vec<u8>,
    hash: Hash,
}
fn tpl(a: &SilAbiArtifact) -> Tpl {
    let l = common::state_layout(a);
    let b = common::bytecode(a);
    Tpl { prefix: b[..l.start].to_vec(), suffix: b[l.start + l.len..].to_vec(), hash: Hash::from_bytes(common::template_hash(a)) }
}

struct Player {
    kp: Keypair,
    pk: Vec<u8>,
}
fn player(seed: u8) -> Player {
    let secp = Secp256k1::new();
    let kp = Keypair::from_secret_key(&secp, &SecretKey::from_slice(&[seed; 32]).unwrap());
    Player { pk: kp.x_only_public_key().0.serialize().to_vec(), kp }
}
fn p2pk(pk: &[u8]) -> ScriptPublicKey {
    let mut s = vec![0x20];
    s.extend_from_slice(pk);
    s.push(0xac);
    ScriptPublicKey::new(0, s.into())
}

fn standard_board() -> Vec<u8> {
    let mut b = vec![0u8; 64];
    b[..8].copy_from_slice(&[4, 2, 3, 5, 6, 3, 2, 4]);
    for x in 0..8 {
        b[8 + x] = 1;
        b[48 + x] = 9;
    }
    b[56..].copy_from_slice(&[12, 10, 11, 13, 14, 11, 10, 12]);
    b
}
fn sq(x: i64, y: i64) -> i64 {
    y * 8 + x
}

const WORKERS: [&str; 8] = [
    "chess_pawn.sil",
    "chess_knight.sil",
    "chess_vert.sil",
    "chess_horiz.sil",
    "chess_diag.sil",
    "chess_king.sil",
    "chess_castle.sil",
    "chess_castle_challenge.sil",
];

#[derive(Clone)]
struct GS {
    white: Vec<u8>,
    black: Vec<u8>,
    board: Vec<u8>,
    turn: i64,
    status: i64,
    deposit: i64,
    castle: [u8; 4],
    ep: i64,
    psrc: i64,
    pdst: i64,
    ppromo: i64,
    rcastle: i64,
    draw: i64,
    wl: i64,
    bl: i64,
    lmd: i64,
    ply: i64,
    fee_bps: i64,
    owner: Vec<u8>,
}

struct Fam {
    mux: Tpl,
    workers: Vec<Tpl>,
    routes: Vec<u8>,
}
fn dummy_ctor() -> Vec<ArtifactValue> {
    vec![
        ArtifactValue::Bytes(vec![0x11; 32]),
        ArtifactValue::Bytes(vec![0x33; 256]),
        ArtifactValue::Bytes(vec![0x21; 32]),
        ArtifactValue::Bytes(vec![0x22; 32]),
        ArtifactValue::Bytes(standard_board()),
        ArtifactValue::Int(0),
        ArtifactValue::Int(0),
        ArtifactValue::Int(1),
        ArtifactValue::Bytes(vec![1, 1, 1, 1]),
        ArtifactValue::Int(-1),
        ArtifactValue::Int(-1),
        ArtifactValue::Int(-1),
        ArtifactValue::Int(0),
        ArtifactValue::Int(0),
        ArtifactValue::Int(3),
        ArtifactValue::Int(6000),
        ArtifactValue::Int(6000),
        ArtifactValue::Int(0),
        ArtifactValue::Int(0),
        ArtifactValue::Int(FEE_BPS),
        ArtifactValue::Bytes(vec![OWNER_SEED; 32]),
    ]
}
fn fam() -> &'static Fam {
    static F: OnceLock<Fam> = OnceLock::new();
    F.get_or_init(|| {
        let mux = tpl(&compile(src("chess_mux.sil"), &dummy_ctor()));
        let workers: Vec<Tpl> = WORKERS.iter().map(|w| tpl(&compile(src(w), &dummy_ctor()))).collect();
        let mut routes = vec![];
        for w in &workers {
            routes.extend_from_slice(&w.hash.as_bytes());
        }
        Fam { mux, workers, routes }
    })
}
fn state(source: &'static str, g: &GS) -> Arc<SilAbiArtifact> {
    let f = fam();
    compile(
        source,
        &[
            ArtifactValue::Bytes(f.mux.hash.as_bytes().to_vec()),
            ArtifactValue::Bytes(f.routes.clone()),
            ArtifactValue::Bytes(g.white.clone()),
            ArtifactValue::Bytes(g.black.clone()),
            ArtifactValue::Bytes(g.board.clone()),
            ArtifactValue::Int(g.turn),
            ArtifactValue::Int(g.status),
            ArtifactValue::Int(g.deposit),
            ArtifactValue::Bytes(g.castle.to_vec()),
            ArtifactValue::Int(g.ep),
            ArtifactValue::Int(g.psrc),
            ArtifactValue::Int(g.pdst),
            ArtifactValue::Int(g.ppromo),
            ArtifactValue::Int(g.rcastle),
            ArtifactValue::Int(g.draw),
            ArtifactValue::Int(g.wl),
            ArtifactValue::Int(g.bl),
            ArtifactValue::Int(g.lmd),
            ArtifactValue::Int(g.ply),
            ArtifactValue::Int(g.fee_bps),
            ArtifactValue::Bytes(g.owner.clone()),
        ],
    )
}
fn mux_src() -> &'static str {
    src("chess_mux.sil")
}
fn worker_src(sel: usize) -> &'static str {
    src(WORKERS[sel])
}
fn open_art(clock: i64, opener: &[u8], color: i64, deposit: i64) -> Arc<SilAbiArtifact> {
    open_art_fee(clock, opener, color, deposit, FEE_BPS, &owner().pk)
}
fn open_art_fee(clock: i64, opener: &[u8], color: i64, deposit: i64, fee_bps: i64, owner_pk: &[u8]) -> Arc<SilAbiArtifact> {
    let f = fam();
    compile(
        src("chess_open.sil"),
        &[
            ArtifactValue::Int(clock),
            ArtifactValue::Bytes(f.mux.hash.as_bytes().to_vec()),
            ArtifactValue::Bytes(f.routes.clone()),
            ArtifactValue::Bytes(opener.to_vec()),
            ArtifactValue::Int(color),
            ArtifactValue::Int(deposit),
            ArtifactValue::Int(fee_bps),
            ArtifactValue::Bytes(owner_pk.to_vec()),
        ],
    )
}

// ---------- transaction helpers ----------
fn sigscript(a: &SilAbiArtifact, entry: &str, args: &[ArtifactValue]) -> Vec<u8> {
    let s = common::encode_entry_sig_script(a, entry, args).expect("encode entry");
    pay_to_script_hash_signature_script_with_flags(common::bytecode(a), s, EngineFlags::default()).expect("p2sh wrap")
}
fn input(i: u32, seq: u64) -> TransactionInput {
    TransactionInput {
        previous_outpoint: TransactionOutpoint { transaction_id: TransactionId::from_bytes([i as u8 + 1; 32]), index: i },
        signature_script: vec![],
        sequence: seq,
        compute_commit: SigopCount(4).into(),
    }
}
fn cov_out(a: &SilAbiArtifact, cid: Hash, value: u64) -> TransactionOutput {
    TransactionOutput {
        value,
        script_public_key: pay_to_script_hash_script(&common::bytecode(a)),
        covenant: Some(CovenantBinding { authorizing_input: 0, covenant_id: cid }),
    }
}
fn plain_out(pk: &[u8], value: u64) -> TransactionOutput {
    TransactionOutput { value, script_public_key: p2pk(pk), covenant: None }
}
fn cov_utxo(a: &SilAbiArtifact, cid: Hash, value: u64) -> UtxoEntry {
    UtxoEntry::new(value, pay_to_script_hash_script(&common::bytecode(a)), 0, false, Some(cid))
}
fn wallet_utxo(pk: &[u8], value: u64) -> UtxoEntry {
    UtxoEntry::new(value, p2pk(pk), 0, false, None)
}
fn exec(tx: &Transaction, entries: &[UtxoEntry], idx: usize) -> Result<(), TxScriptError> {
    let reused = SigHashReusedValuesUnsync::new();
    let cache = Cache::new(10_000);
    let populated = PopulatedTransaction::new(tx, entries.to_vec());
    let cov = CovenantsContext::from_tx(&populated).map_err(TxScriptError::from)?;
    let utxo = populated.utxo(idx).unwrap();
    let inp = tx.inputs[idx].clone();
    let mut vm = TxScriptEngine::from_transaction_input(
        &populated,
        &inp,
        idx,
        utxo,
        EngineCtx::new(&cache).with_reused(&reused).with_covenants_ctx(&cov),
        EngineFlags::default(),
    );
    let r = vm.execute();
    if r.is_ok() && std::env::var("COVEX_UNITS").is_ok() {
        let sig = &tx.inputs[idx].signature_script;
        eprintln!("UNITS sigscript_len={} {}", sig.len(), vm.used_script_units().0);
    }
    r
}
fn sign(tx: &Transaction, entries: &[UtxoEntry], idx: usize, p: &Player) -> Vec<u8> {
    let reused = SigHashReusedValuesUnsync::new();
    let populated = PopulatedTransaction::new(tx, entries.to_vec());
    let h = calc_schnorr_signature_hash(&populated, idx, SIG_HASH_ALL, &reused);
    let mut s = p.kp.sign_schnorr(Message::from_digest_slice(h.as_bytes().as_slice()).unwrap()).as_ref().to_vec();
    s.push(SIG_HASH_ALL.to_u8());
    s
}
/// Builds a tx whose input 0 runs `entry` on `active`; `args_with(sig)` builds args with the
/// real signature of `signer` (or a zero signature when None). Extra wallet inputs follow.
fn run(
    active: &SilAbiArtifact,
    active_value: u64,
    cid: Hash,
    entry: &str,
    args_with: &dyn Fn(Vec<u8>) -> Vec<ArtifactValue>,
    signer: Option<&Player>,
    outputs: Vec<TransactionOutput>,
    seq: u64,
    lock_time: u64,
    extra_wallet: Option<(&[u8], u64)>,
) -> Result<(), TxScriptError> {
    let mut inputs = vec![input(0, seq)];
    let mut entries = vec![cov_utxo(active, cid, active_value)];
    if let Some((pk, v)) = extra_wallet {
        inputs.push(input(1, 0));
        entries.push(wallet_utxo(pk, v));
    }
    let mut tx = Transaction::new(1, inputs, outputs, lock_time, Default::default(), 0, vec![]);
    tx.inputs[0].signature_script = sigscript(active, entry, &args_with(vec![0u8; 65]));
    if let Some(p) = signer {
        let s = sign(&tx, &entries, 0, p);
        tx.inputs[0].signature_script = sigscript(active, entry, &args_with(s));
    }
    if std::env::var("COVEX_FIXTURES").is_ok() {
        record_fixture(active, active_value, cid, entry, args_with, signer, &tx, extra_wallet);
    }
    exec(&tx, &entries, 0)
}

// ---------- fixtures for the backend transaction planner (CH1, CH2, CH4, CH5) ----------
thread_local! {
    static LAST: std::cell::RefCell<Option<serde_json::Value>> = const { std::cell::RefCell::new(None) };
}
fn hx(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}
fn seed_of(pk: &[u8]) -> Option<u8> {
    (1..=255u8).find(|s| player(*s).pk == pk)
}
fn record_fixture(
    active: &SilAbiArtifact,
    active_value: u64,
    cid: Hash,
    entry: &str,
    args_with: &dyn Fn(Vec<u8>) -> Vec<ArtifactValue>,
    signer: Option<&Player>,
    tx: &Transaction,
    extra_wallet: Option<(&[u8], u64)>,
) {
    let placeholder = vec![0xabu8; 65];
    let unlock = common::encode_entry_sig_script(active, entry, &args_with(placeholder.clone())).expect("encode");
    let sig_slot = signer.map(|_| unlock.windows(65).position(|w| w == placeholder.as_slice()).expect("slot"));
    let mut inputs = vec![serde_json::json!({
        "kind": "covenant",
        "txid": hx(tx.inputs[0].previous_outpoint.transaction_id.as_bytes().as_slice()),
        "index": tx.inputs[0].previous_outpoint.index,
        "value": active_value,
        "covenant_id": hx(cid.as_bytes().as_slice()),
        "redeem": hx(&common::bytecode(active)),
        "unlock": hx(&unlock),
        "sig_slot": sig_slot,
        "signer_seed": signer.map(|p| seed_of(&p.pk).unwrap()),
        "sequence": tx.inputs[0].sequence,
    })];
    if let Some((pk, v)) = extra_wallet {
        inputs.push(serde_json::json!({
            "kind": "wallet",
            "txid": hx(tx.inputs[1].previous_outpoint.transaction_id.as_bytes().as_slice()),
            "index": tx.inputs[1].previous_outpoint.index,
            "value": v,
            "xonly": hx(pk),
            "signer_seed": seed_of(pk).unwrap(),
            "sequence": 0,
        }));
    }
    let outputs: Vec<serde_json::Value> = tx
        .outputs
        .iter()
        .map(|o| {
            serde_json::json!({
                "kind": "script",
                "value": o.value,
                "spk": hx(o.script_public_key.script()),
                "authorizing_input": o.covenant.map(|c| c.authorizing_input),
                "covenant_id": o.covenant.map(|c| hx(c.covenant_id.as_bytes().as_slice())),
            })
        })
        .collect();
    LAST.with(|l| {
        *l.borrow_mut() = Some(serde_json::json!({"version": 1, "lock_time": tx.lock_time, "inputs": inputs, "outputs": outputs}))
    });
}
fn save_fixture(what: &str) {
    let Ok(dir) = std::env::var("COVEX_FIXTURES") else { return };
    if let Some(v) = LAST.with(|l| l.borrow_mut().take()) {
        std::fs::create_dir_all(&dir).unwrap();
        let name: String = what.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).collect();
        let mut v = v;
        v["name"] = serde_json::Value::String(what.to_string());
        std::fs::write(format!("{dir}/chess_{name}.json"), serde_json::to_string_pretty(&v).unwrap()).unwrap();
    }
}

fn ok(r: Result<(), TxScriptError>, what: &str) {
    assert!(r.is_ok(), "{what} should pass: {:?}", r.err());
    save_fixture(what);
}
fn refused(r: Result<(), TxScriptError>, what: &str) {
    LAST.with(|l| l.borrow_mut().take());
    assert!(r.is_err(), "{what} must be refused");
}

fn genesis(white: &Player, black: &Player, clock: i64, start: i64) -> GS {
    GS {
        white: white.pk.clone(),
        black: black.pk.clone(),
        board: standard_board(),
        turn: 0,
        status: 0,
        deposit: D as i64,
        castle: [1, 1, 1, 1],
        ep: -1,
        psrc: -1,
        pdst: -1,
        ppromo: 0,
        rcastle: 0,
        draw: 3,
        wl: clock,
        bl: clock,
        lmd: start,
        ply: 0,
        fee_bps: FEE_BPS,
        owner: owner().pk,
    }
}

// ---------- join and cancel ----------
fn join_args<'a>(joiner: &'a Player, start: i64, tpl: &'a Tpl) -> impl Fn(Vec<u8>) -> Vec<ArtifactValue> + 'a {
    move |s| {
        vec![
            ArtifactValue::Bytes(s),
            ArtifactValue::Bytes(joiner.pk.clone()),
            ArtifactValue::Int(start),
            ArtifactValue::Bytes(tpl.prefix.clone()),
            ArtifactValue::Bytes(tpl.suffix.clone()),
        ]
    }
}

fn check_table(clock: i64) {
    let (a, b, c) = (player(1), player(2), player(3));
    let cid = Hash::from_bytes([0x41; 32]);
    let f = fam();
    let start = 600_000_000i64;
    // opener a plays white
    let open = open_art(clock, &a.pk, 0, D as i64);
    let g0 = genesis(&a, &b, clock, start);
    let mux0 = state(mux_src(), &g0);
    let j = join_args(&b, start, &f.mux);
    let jr = |outs: Vec<TransactionOutput>, signer: &Player, open_value: u64, lt: u64| {
        run(&open, open_value, cid, "join", &j, Some(signer), outs, 0, lt, Some((&b.pk, D + 1_000_000)))
    };
    ok(jr(vec![cov_out(&mux0, cid, 2 * D), plain_out(&b.pk, 900_000)], &b, D, start as u64), "join with equal deposit");
    refused(jr(vec![cov_out(&mux0, cid, 2 * D - 1), plain_out(&b.pk, 900_000)], &b, D, start as u64), "join one sompi short");
    refused(jr(vec![cov_out(&mux0, cid, 2 * D)], &b, D - 1, start as u64), "opening coin not equal to the deposit");
    refused(jr(vec![cov_out(&mux0, cid, 2 * D)], &c, D, start as u64), "join signed by another key");
    refused(jr(vec![cov_out(&mux0, cid, 2 * D)], &b, D, (start - 1) as u64), "join with a start DAA above the lock time");
    // colours swapped is a different state, so refused
    let swapped = state(mux_src(), &genesis(&b, &a, clock, start));
    refused(jr(vec![cov_out(&swapped, cid, 2 * D)], &b, D, start as u64), "join with colours swapped");
    // clock of the other table refused
    let other_clock = if clock == 6000 { 18000 } else { 6000 };
    let wrong_clock = state(mux_src(), &genesis(&a, &b, other_clock, start));
    refused(jr(vec![cov_out(&wrong_clock, cid, 2 * D)], &b, D, start as u64), "join with the other table's clock");
    // the router must be the real router template: a pawn worker template is refused
    let pawn_as_router = state(worker_src(0), &g0);
    let jp = join_args(&b, start, &f.workers[0]);
    refused(
        run(&open, D, cid, "join", &jp, Some(&b), vec![cov_out(&pawn_as_router, cid, 2 * D)], 0, start as u64, Some((&b.pk, D + 1_000_000))),
        "join into a non-router template",
    );
    // the opener cannot join its own game
    let selfj = join_args(&a, start, &f.mux);
    let self_state = state(mux_src(), &genesis(&a, &a, clock, start));
    refused(run(&open, D, cid, "join", &selfj, Some(&a), vec![cov_out(&self_state, cid, 2 * D)], 0, start as u64, Some((&a.pk, 2 * D))), "opener joins itself");
    // opener black: joiner becomes white
    let open_b = open_art(clock, &a.pk, 1, D as i64);
    let gb = genesis(&b, &a, clock, start);
    let muxb = state(mux_src(), &gb);
    ok(run(&open_b, D, cid, "join", &j, Some(&b), vec![cov_out(&muxb, cid, 2 * D)], 0, start as u64, Some((&b.pk, 2 * D))), "join when the opener plays black");

    // cancel
    let cancel = |s: Vec<u8>| vec![ArtifactValue::Bytes(s)];
    ok(run(&open, D, cid, "cancel", &cancel, Some(&a), vec![plain_out(&a.pk, D - 20_000)], 0, 0, None), "opener cancels");
    refused(run(&open, D, cid, "cancel", &cancel, Some(&b), vec![plain_out(&a.pk, D - 20_000)], 0, 0, None), "cancel by someone else");
    refused(run(&open, D, cid, "cancel", &cancel, Some(&a), vec![plain_out(&c.pk, D - 20_000)], 0, 0, None), "cancel paid to another key");
    refused(run(&open, D, cid, "cancel", &cancel, Some(&a), vec![plain_out(&a.pk, D - 2_000_001)], 0, 0, None), "cancel fee above the cap");
}

#[test]
fn table_10_min_open_join_cancel() {
    check_table(6000);
}
#[test]
fn table_30_min_open_join_cancel() {
    check_table(18000);
}
#[test]
fn tables_have_different_ids() {
    let a = player(1);
    let t10 = tpl(&open_art(6000, &a.pk, 0, 1));
    let t10b = tpl(&open_art(6000, &player(9).pk, 1, 777));
    let t30 = tpl(&open_art(18000, &a.pk, 0, 1));
    assert_eq!(t10.hash, t10b.hash, "a table id must not depend on the game state");
    let t10_zero = tpl(&open_art_fee(6000, &a.pk, 0, 1, 0, &player(7).pk));
    let t10_half = tpl(&open_art_fee(6000, &a.pk, 0, 1, 5000, &player(6).pk));
    assert_eq!(t10.hash, t10_zero.hash, "a table id must not depend on the listed fee");
    assert_eq!(t10.hash, t10_half.hash, "a table id must not depend on the creator key");
    assert_ne!(t10.hash, t30.hash, "10 and 30 minute tables must differ");
    println!("table id 10 min {}  30 min {}", t10.hash, t30.hash);
}

// ---------- route with the DAA clock ----------
fn route_args(
    sel: i64,
    m: (i64, i64, i64, i64),
    promo: i64,
    action: i64,
    elapsed: i64,
    last: i64,
    pk: Vec<u8>,
    target: &Tpl,
) -> impl Fn(Vec<u8>) -> Vec<ArtifactValue> + '_ {
    move |s| {
        vec![
            sel.into(),
            m.0.into(),
            m.1.into(),
            m.2.into(),
            m.3.into(),
            promo.into(),
            action.into(),
            elapsed.into(),
            last.into(),
            ArtifactValue::Bytes(s),
            ArtifactValue::Bytes(pk.clone()),
            ArtifactValue::Bytes(target.prefix.clone()),
            ArtifactValue::Bytes(target.suffix.clone()),
        ]
    }
}

/// Plays one route (mux to worker) and one apply (worker to mux) and checks exact states.
fn play(
    g: &GS,
    mover: &Player,
    sel: usize,
    m: (i64, i64, i64, i64),
    elapsed: i64,
    after: &dyn Fn(&mut GS),
    cid: Hash,
) -> GS {
    let f = fam();
    let mux = state(mux_src(), g);
    let mut routed = g.clone();
    routed.psrc = sq(m.0, m.1);
    routed.pdst = sq(m.2, m.3);
    routed.ppromo = 0;
    routed.ep = g.ep; // route keeps en passant for the worker
    routed.rcastle = 0;
    if routed.draw > 3 {
        routed.draw = 3;
    }
    let last = g.lmd + elapsed;
    if g.turn == 0 {
        routed.wl -= elapsed
    } else {
        routed.bl -= elapsed
    }
    routed.lmd = last;
    let worker = state(worker_src(sel), &routed);
    let ra = route_args(sel as i64, m, 0, 0, elapsed, last, mover.pk.clone(), &f.workers[sel]);
    ok(
        run(&mux, 2 * D, cid, "route", &ra, Some(mover), vec![cov_out(&worker, cid, 2 * D)], elapsed as u64, last as u64, Some((&mover.pk, 100_000))),
        &format!("route ply {} sel {sel}", g.ply),
    );
    let mut next = routed.clone();
    next.board[sq(m.2, m.3) as usize] = next.board[sq(m.0, m.1) as usize];
    next.board[sq(m.0, m.1) as usize] = 0;
    next.turn = 1 - g.turn;
    next.psrc = -1;
    next.pdst = -1;
    next.ep = -1;
    next.ply = g.ply + 1;
    after(&mut next);
    let mux1 = state(mux_src(), &next);
    let aa = |_s: Vec<u8>| vec![ArtifactValue::Bytes(f.mux.prefix.clone()), ArtifactValue::Bytes(f.mux.suffix.clone())];
    ok(run(&worker, 2 * D, cid, "apply", &aa, None, vec![cov_out(&mux1, cid, 2 * D)], 0, 0, Some((&mover.pk, 100_000))), &format!("apply ply {}", g.ply));
    next
}

fn full_game(clock: i64) {
    let (w, b, c) = (player(1), player(2), player(3));
    let cid = Hash::from_bytes([0x51; 32]);
    let start = 600_000_000i64;
    let mut g = genesis(&w, &b, clock, start);
    let none = |_: &mut GS| {};
    g = play(&g, &w, 0, (4, 1, 4, 3), 300, &|n: &mut GS| n.ep = sq(4, 2), cid); // e4
    g = play(&g, &b, 0, (4, 6, 4, 4), 450, &|n: &mut GS| n.ep = sq(4, 5), cid); // e5
    g = play(&g, &w, 4, (3, 0, 7, 4), 120, &none, cid); // Qh5
    g = play(&g, &b, 1, (1, 7, 2, 5), 600, &none, cid); // Nc6
    g = play(&g, &w, 4, (5, 0, 2, 3), 90, &none, cid); // Bc4
    g = play(&g, &b, 1, (6, 7, 5, 5), 200, &none, cid); // Nf6
    g = play(&g, &w, 4, (7, 4, 5, 6), 60, &none, cid); // Qxf7
    g = play(&g, &b, 0, (0, 6, 0, 5), 30, &none, cid); // a6
    g = play(&g, &w, 4, (5, 6, 4, 7), 10, &|n: &mut GS| n.status = 1, cid); // Qxe8, king captured
    assert_eq!(g.wl, clock - 300 - 120 - 90 - 60 - 10);
    assert_eq!(g.bl, clock - 450 - 600 - 200 - 30);
    assert_eq!(g.ply, 9);
    // payout: the 2% listed fee stays in the router, white gets the rest
    let mux = state(mux_src(), &g);
    let pa = payout_args();
    let fee = listed_fee(2 * D, FEE_BPS);
    let pay = 2 * D - fee;
    let mut held = g.clone();
    held.status = 4;
    let held_mux = state(mux_src(), &held);
    ok(run(&mux, 2 * D, cid, "payout", &pa, None, vec![cov_out(&held_mux, cid, fee), plain_out(&w.pk, pay)], 0, 0, None), "payout keeps the listed fee");
    refused(run(&mux, 2 * D, cid, "payout", &pa, None, vec![cov_out(&held_mux, cid, fee), plain_out(&b.pk, pay)], 0, 0, None), "payout to the loser");
    refused(run(&mux, 2 * D, cid, "payout", &pa, None, vec![cov_out(&held_mux, cid, fee), plain_out(&w.pk, pay - FEE_CAP - 1)], 0, 0, None), "payout more than FEE_CAP short");
    refused(run(&mux, 2 * D, cid, "payout", &pa, None, vec![plain_out(&w.pk, 2 * D)], 0, 0, None), "payout that omits the listed fee");
    refused(run(&mux, 2 * D, cid, "payout", &pa, None, vec![cov_out(&held_mux, cid, fee), plain_out(&c.pk, pay)], 0, 0, None), "payout to a third key");
    // a finished game cannot be routed again
    let f = fam();
    let ra = route_args(0, (0, 1, 0, 2), 0, 0, 0, g.lmd, b.pk.clone(), &f.workers[0]);
    refused(run(&mux, 2 * D, cid, "route", &ra, Some(&b), vec![cov_out(&mux, cid, 2 * D)], 0, g.lmd as u64, Some((&b.pk, 100_000))), "route after the result");
}

#[test]
fn full_game_10_min_king_capture_and_payout() {
    full_game(6000);
}
#[test]
fn full_game_30_min_king_capture_and_payout() {
    full_game(18000);
}

#[test]
fn route_clock_rules() {
    let (w, b) = (player(1), player(2));
    let cid = Hash::from_bytes([0x61; 32]);
    let f = fam();
    let start = 600_000_000i64;
    let g = genesis(&w, &b, 6000, start);
    let mux = state(mux_src(), &g);
    let mk = |elapsed: i64, charged: i64, last: i64| {
        let mut r = g.clone();
        r.psrc = sq(4, 1);
        r.pdst = sq(4, 3);
        r.wl -= charged;
        r.lmd = last;
        state(worker_src(0), &r)
    };
    let go = |elapsed: i64, charged: i64, last: i64, seq: u64, lt: u64, signer: &Player| {
        let out = mk(elapsed, charged, last);
        let ra = route_args(0, (4, 1, 4, 3), 0, 0, elapsed, last, signer.pk.clone(), &f.workers[0]);
        run(&mux, 2 * D, cid, "route", &ra, Some(signer), vec![cov_out(&out, cid, 2 * D)], seq, lt, Some((&signer.pk, 100_000)))
    };
    ok(go(500, 500, start + 500, 500, (start + 500) as u64, &w), "honest charge");
    ok(go(0, 0, start, 0, start as u64, &w), "zero charge (protocol limit, visible on the page)");
    refused(go(500, 400, start + 500, 500, (start + 500) as u64, &w), "clock charged less than declared");
    refused(go(500, 500, start + 500, 499, (start + 500) as u64, &w), "coin younger than the declared time");
    refused(go(500, 500, start + 500, 500, (start + 499) as u64, &w), "lock time below last_daa");
    refused(go(500, 500, start + 499, 500, (start + 499) as u64, &w), "last_daa below last move plus elapsed");
    refused(go(6000, 6000, start + 6000, 6000, (start + 6000) as u64, &w), "move that uses the whole clock");
    refused(go(500, 500, start + 500, 500, (start + 500) as u64, &b), "black moves on white's turn");
    refused(go(-1, -1, start, 0, start as u64, &w), "negative elapsed");
}

#[test]
fn timeouts_resign_and_draws() {
    let (w, b, c) = (player(1), player(2), player(3));
    let cid = Hash::from_bytes([0x71; 32]);
    let f = fam();
    let start = 600_000_000i64;
    let mut g = genesis(&w, &b, 6000, start);
    g.wl = 1234;
    let mux = state(mux_src(), &g);
    let ta = |_s: Vec<u8>| vec![ArtifactValue::Bytes(f.mux.prefix.clone()), ArtifactValue::Bytes(f.mux.suffix.clone())];
    let mut won = g.clone();
    won.status = 2;
    let won_s = state(mux_src(), &won);
    ok(run(&mux, 2 * D, cid, "timeout", &ta, None, vec![cov_out(&won_s, cid, 2 * D)], 1234, 0, Some((&c.pk, 100_000))), "router timeout by anyone at maturity");
    refused(run(&mux, 2 * D, cid, "timeout", &ta, None, vec![cov_out(&won_s, cid, 2 * D)], 1233, 0, Some((&c.pk, 100_000))), "router timeout one DAA early");
    let mut wrong = g.clone();
    wrong.status = 1;
    refused(run(&mux, 2 * D, cid, "timeout", &ta, None, vec![cov_out(&state(mux_src(), &wrong), cid, 2 * D)], 1234, 0, None), "timeout that names the side to move as the result");
    refused(run(&mux, 2 * D, cid, "timeout", &ta, None, vec![cov_out(&won_s, cid, 2 * D - 1)], 1234, 0, None), "timeout that drops value");
    refused(run(&won_s, 2 * D, cid, "timeout", &ta, None, vec![cov_out(&won_s, cid, 2 * D)], 99999, 0, None), "timeout on a finished game");

    // worker timeout: a mover who routed and never applied loses
    let mut routed = g.clone();
    routed.psrc = sq(4, 1);
    routed.pdst = sq(4, 3);
    let worker = state(worker_src(0), &routed);
    let mut wres = routed.clone();
    wres.status = 2;
    wres.psrc = -1;
    wres.pdst = -1;
    ok(run(&worker, 2 * D, cid, "timeout", &ta, None, vec![cov_out(&state(mux_src(), &wres), cid, 2 * D)], 1234, 0, None), "worker timeout by anyone");
    refused(run(&worker, 2 * D, cid, "timeout", &ta, None, vec![cov_out(&state(mux_src(), &wres), cid, 2 * D)], 1000, 0, None), "worker timeout early");
    for sel in 1..8 {
        let wk = state(worker_src(sel), &routed);
        ok(run(&wk, 2 * D, cid, "timeout", &ta, None, vec![cov_out(&state(mux_src(), &wres), cid, 2 * D)], 1234, 0, None), &format!("worker {sel} timeout"));
        refused(run(&wk, 2 * D, cid, "timeout", &ta, None, vec![cov_out(&state(mux_src(), &wres), cid, 2 * D)], 1233, 0, None), &format!("worker {sel} timeout one DAA early"));
    }

    // resign: white resigns on its move, black wins
    let mut res = g.clone();
    res.status = 2;
    res.lmd = start + 10;
    res.wl -= 10;
    let ra = route_args(8, (-1, -1, -1, -1), 0, 3, 10, start + 10, w.pk.clone(), &f.mux);
    ok(run(&mux, 2 * D, cid, "route", &ra, Some(&w), vec![cov_out(&state(mux_src(), &res), cid, 2 * D)], 10, (start + 10) as u64, Some((&w.pk, 100_000))), "white resigns");
    let rs = state(mux_src(), &res);
    let pa = payout_args();
    let fee = listed_fee(2 * D, FEE_BPS);
    let pay = 2 * D - fee;
    let mut held = res.clone();
    held.status = 5;
    let held_mux = state(mux_src(), &held);
    ok(run(&rs, 2 * D, cid, "payout", &pa, None, vec![cov_out(&held_mux, cid, fee), plain_out(&b.pk, pay)], 0, 0, None), "payout to black after resign keeps the listed fee");

    // draw: white offers with a move, black accepts on its turn
    let mut offered = g.clone();
    offered.turn = 1;
    offered.draw = 4;
    let off_s = state(mux_src(), &offered);
    let mut drawn = offered.clone();
    drawn.status = 3;
    drawn.draw = 3;
    drawn.bl -= 5;
    drawn.lmd = start + 5;
    let acc = route_args(8, (-1, -1, -1, -1), 0, 4, 5, start + 5, b.pk.clone(), &f.mux);
    ok(run(&off_s, 2 * D, cid, "route", &acc, Some(&b), vec![cov_out(&state(mux_src(), &drawn), cid, 2 * D)], 5, (start + 5) as u64, Some((&b.pk, 100_000))), "black accepts the draw");
    let ds = state(mux_src(), &drawn);
    let pa = payout_args();
    ok(run(&ds, 2 * D, cid, "payout", &pa, None, vec![plain_out(&w.pk, D), plain_out(&b.pk, D)], 0, 0, Some((&c.pk, 100_000))), "draw pays each deposit back and takes no listed fee");
    refused(run(&ds, 2 * D, cid, "payout", &pa, None, vec![plain_out(&w.pk, D + 1), plain_out(&b.pk, D - 1)], 0, 0, Some((&c.pk, 100_000))), "uneven draw split");
    refused(run(&ds, 2 * D, cid, "payout", &pa, None, vec![plain_out(&w.pk, D), plain_out(&b.pk, D - 1)], 0, 0, Some((&c.pk, 100_000))), "draw pays black one sompi short");
    refused(run(&ds, 2 * D, cid, "payout", &pa, None, vec![plain_out(&w.pk, D), plain_out(&c.pk, D)], 0, 0, Some((&c.pk, 100_000))), "draw pays a third key");
    refused(run(&ds, 2 * D, cid, "payout", &pa, None, vec![plain_out(&b.pk, D), plain_out(&w.pk, D)], 0, 0, Some((&c.pk, 100_000))), "draw outputs swapped");
    // white cannot accept its own offer
    let mut own = g.clone();
    own.draw = 4;
    let own_s = state(mux_src(), &own);
    let mut own_d = own.clone();
    own_d.status = 3;
    own_d.draw = 3;
    own_d.wl -= 5;
    own_d.lmd = start + 5;
    let acc_w = route_args(8, (-1, -1, -1, -1), 0, 4, 5, start + 5, w.pk.clone(), &f.mux);
    refused(run(&own_s, 2 * D, cid, "route", &acc_w, Some(&w), vec![cov_out(&state(mux_src(), &own_d), cid, 2 * D)], 5, (start + 5) as u64, None), "accept own draw offer");
    // draw claim: silence accepts the claim at timeout
    let mut claimed = g.clone();
    claimed.turn = 1;
    claimed.draw = 1;
    let cl_s = state(mux_src(), &claimed);
    let mut cl_res = claimed.clone();
    cl_res.status = 3;
    cl_res.draw = 3;
    ok(run(&cl_s, 2 * D, cid, "timeout", &ta, None, vec![cov_out(&state(mux_src(), &cl_res), cid, 2 * D)], 6000, 0, None), "silence accepts a draw claim");
    // a live game cannot be paid out
    refused(run(&mux, 2 * D, cid, "payout", &payout_args(), None, vec![plain_out(&w.pk, 2 * D)], 0, 0, Some((&c.pk, 100_000))), "payout while live");
}

#[test]
fn worker_apply_each_piece() {
    // Sutton's single-piece scenarios with the clock fields carried through.
    let (w, b) = (player(1), player(2));
    let cid = Hash::from_bytes([0x81; 32]);
    let f = fam();
    let base = |board: Vec<u8>, turn: i64| {
        let mut g = genesis(&w, &b, 6000, 1000);
        g.board = board;
        g.turn = turn;
        g.wl = 4321;
        g.bl = 1234;
        g.ply = 7;
        g
    };
    let aa = |_s: Vec<u8>| vec![ArtifactValue::Bytes(f.mux.prefix.clone()), ArtifactValue::Bytes(f.mux.suffix.clone())];
    let case = |sel: usize, board: Vec<u8>, m: (i64, i64, i64, i64), castle_after: [u8; 4], rc_after: i64, board_after: Vec<u8>| {
        let mut r = base(board, 0);
        r.psrc = sq(m.0, m.1);
        r.pdst = sq(m.2, m.3);
        let wk = state(worker_src(sel), &r);
        let mut n = r.clone();
        n.board = board_after;
        n.turn = 1;
        n.psrc = -1;
        n.pdst = -1;
        n.castle = castle_after;
        n.rcastle = rc_after;
        n.ply = 8;
        ok(run(&wk, 2 * D, cid, "apply", &aa, None, vec![cov_out(&state(mux_src(), &n), cid, 2 * D)], 0, 0, None), WORKERS[sel]);
        let mut bad = n.clone();
        bad.wl -= 1;
        refused(run(&wk, 2 * D, cid, "apply", &aa, None, vec![cov_out(&state(mux_src(), &bad), cid, 2 * D)], 0, 0, None), "apply that changes the clock");
        let mut bad2 = n.clone();
        bad2.ply = 7;
        refused(run(&wk, 2 * D, cid, "apply", &aa, None, vec![cov_out(&state(mux_src(), &bad2), cid, 2 * D)], 0, 0, None), "apply without ply + 1");
    };
    let mv = |mut bd: Vec<u8>, a: usize, z: usize| {
        bd[z] = bd[a];
        bd[a] = 0;
        bd
    };
    let mut rook = vec![0u8; 64];
    rook[0] = 4;
    case(2, rook.clone(), (0, 0, 0, 3), [1, 0, 1, 1], 0, mv(rook, 0, 24));
    let mut queen = vec![0u8; 64];
    queen[31] = 5;
    case(3, queen.clone(), (7, 3, 4, 3), [1, 1, 1, 1], 0, mv(queen, 31, 28));
    let mut bishop = vec![0u8; 64];
    bishop[0] = 3;
    case(4, bishop.clone(), (0, 0, 3, 3), [1, 1, 1, 1], 0, mv(bishop, 0, 27));
    let mut king = vec![0u8; 64];
    king[4] = 6;
    case(5, king.clone(), (4, 0, 4, 1), [0, 0, 1, 1], 0, mv(king, 4, 12));
    let mut castle = vec![0u8; 64];
    castle[4] = 6;
    castle[7] = 4;
    let mut castled = castle.clone();
    castled[4] = 0;
    castled[5] = 4;
    castled[6] = 6;
    castled[7] = 0;
    case(6, castle, (4, 0, 6, 0), [0, 0, 1, 1], 1, castled);
    let knight = standard_board();
    case(1, knight.clone(), (6, 0, 5, 2), [1, 1, 1, 1], 0, mv(knight, 6, 21));
}

#[test]
fn listed_fee_payout_and_owner_claim() {
    let (w, b, o) = (player(1), player(2), owner());
    let cid = Hash::from_bytes([0x81; 32]);
    let mut g = genesis(&w, &b, 6000, 100);
    g.status = 1;
    let mux = state(mux_src(), &g);
    let pa = payout_args();
    let ca = claim_args();
    let fee = listed_fee(2 * D, FEE_BPS);
    let pay = 2 * D - fee;
    let mut held = g.clone();
    held.status = 4;
    let held_mux = state(mux_src(), &held);
    ok(run(&mux, 2 * D, cid, "payout", &pa, None, vec![cov_out(&held_mux, cid, fee), plain_out(&w.pk, pay)], 0, 0, None), "payout keeps 2 percent");
    let leave = (fee + 99) / 100;
    let taken = fee - leave;
    ok(run(&held_mux, fee, cid, "owner_claim", &ca, Some(&o), vec![cov_out(&held_mux, cid, leave), plain_out(&o.pk, taken)], 0, 0, None), "owner claim at the 1 percent floor");
    refused(run(&held_mux, fee, cid, "owner_claim", &ca, Some(&o), vec![cov_out(&held_mux, cid, leave - 1), plain_out(&o.pk, taken + 1)], 0, 0, None), "owner claim leaves less than 1 percent");
    refused(run(&held_mux, fee, cid, "owner_claim", &ca, Some(&w), vec![cov_out(&held_mux, cid, leave), plain_out(&o.pk, taken)], 0, 0, None), "owner claim with a bad signature");

    // fee_bps 0 still pays the winner the full game value
    let mut g0 = g.clone();
    g0.fee_bps = 0;
    let mux0 = state(mux_src(), &g0);
    let pa0 = payout_args();
    ok(run(&mux0, 2 * D, cid, "payout", &pa0, None, vec![plain_out(&w.pk, 2 * D)], 0, 0, None), "zero listed fee pays the full game value");
    refused(run(&mux0, 2 * D, cid, "payout", &pa0, None, vec![plain_out(&w.pk, 2 * D - 1)], 0, 0, None), "zero listed fee one sompi short");

    // 50 percent is the top of the allowed range
    let mut g50 = g.clone();
    g50.fee_bps = 5000;
    let mux50 = state(mux_src(), &g50);
    let fee50 = listed_fee(2 * D, 5000);
    let mut held50 = g50.clone();
    held50.status = 4;
    let held50_mux = state(mux_src(), &held50);
    ok(run(&mux50, 2 * D, cid, "payout", &payout_args(), None, vec![cov_out(&held50_mux, cid, fee50), plain_out(&w.pk, 2 * D - fee50)], 0, 0, None), "payout keeps 50 percent");
    let leave50 = (fee50 + 99) / 100;
    let taken50 = fee50 - leave50;
    assert!(taken50 > FEE_CAP + 1, "the 50 percent fee must be large enough to test FEE_CAP");
    refused(run(&held50_mux, fee50, cid, "owner_claim", &ca, Some(&o), vec![cov_out(&held50_mux, cid, leave50), plain_out(&o.pk, taken50 - FEE_CAP - 1)], 0, 0, None), "owner claim network fee above FEE_CAP");

    // join refuses a fee above 50 percent
    let start = 600_000_000i64;
    let open_bad = open_art_fee(6000, &w.pk, 0, D as i64, 5001, &o.pk);
    let mut bad = genesis(&w, &b, 6000, start);
    bad.fee_bps = 5001;
    let mux_bad = state(mux_src(), &bad);
    let j = join_args(&b, start, &fam().mux);
    refused(
        run(&open_bad, D, cid, "join", &j, Some(&b), vec![cov_out(&mux_bad, cid, 2 * D)], 0, start as u64, Some((&b.pk, D + 1_000_000))),
        "join with a listed fee above 50 percent",
    );
}

#[test]
fn size_report() {
    let f = fam();
    let g = genesis(&player(1), &player(2), 6000, 0);
    let mut total = 0;
    for (i, w) in WORKERS.iter().enumerate() {
        let n = common::bytecode(&state(worker_src(i), &g)).len();
        total += n;
        println!("{w}: {n} bytes");
    }
    let m = common::bytecode(&state(mux_src(), &g)).len();
    let o = common::bytecode(&open_art(6000, &player(1).pk, 0, D as i64)).len();
    println!("chess_mux.sil: {m} bytes, chess_open.sil: {o} bytes, workers total {total}");
    let _ = f;
}

/// Writes ctor JSON and expected script hex for the pinned silverc cross check
/// (set COVEX_EXPORT to a directory).
#[test]
fn export_for_silverc() {
    let Ok(out) = std::env::var("COVEX_EXPORT") else { return };
    std::fs::create_dir_all(&out).unwrap();
    let (a, b) = (player(1), player(2));
    let g = genesis(&a, &b, 6000, 100);
    let mut cases: Vec<(String, &'static str, Vec<ArtifactValue>)> = vec![];
    for w in WORKERS.iter().chain(["chess_mux.sil"].iter()) {
        let f = fam();
        let ctor = vec![
            ArtifactValue::Bytes(f.mux.hash.as_bytes().to_vec()),
            ArtifactValue::Bytes(f.routes.clone()),
            ArtifactValue::Bytes(g.white.clone()), ArtifactValue::Bytes(g.black.clone()), ArtifactValue::Bytes(g.board.clone()),
            ArtifactValue::Int(g.turn), ArtifactValue::Int(g.status), ArtifactValue::Int(g.deposit), ArtifactValue::Bytes(g.castle.to_vec()),
            ArtifactValue::Int(g.ep), ArtifactValue::Int(g.psrc), ArtifactValue::Int(g.pdst), ArtifactValue::Int(g.ppromo),
            ArtifactValue::Int(g.rcastle), ArtifactValue::Int(g.draw), ArtifactValue::Int(g.wl), ArtifactValue::Int(g.bl),
            ArtifactValue::Int(g.lmd), ArtifactValue::Int(g.ply),
            ArtifactValue::Int(g.fee_bps), ArtifactValue::Bytes(g.owner.clone()),
        ];
        cases.push((w.trim_end_matches(".sil").to_string(), w, ctor));
    }
    for (clock, name) in [(6000i64, "chess_open_10min"), (18000, "chess_open_30min")] {
        let f = fam();
        cases.push((name.into(), "chess_open.sil", vec![
            ArtifactValue::Int(clock), ArtifactValue::Bytes(f.mux.hash.as_bytes().to_vec()), ArtifactValue::Bytes(f.routes.clone()),
            ArtifactValue::Bytes(a.pk.clone()), ArtifactValue::Int(0), ArtifactValue::Int(D as i64),
            ArtifactValue::Int(FEE_BPS), ArtifactValue::Bytes(owner().pk),
        ]));
    }
    for (name, file, ctor) in cases {
        let art = compile(src(file), &ctor);
        std::fs::write(format!("{out}/{name}.ctor.json"), serde_json::to_string_pretty(&ctor).unwrap()).unwrap();
        std::fs::write(format!("{out}/{name}.src"), file).unwrap();
        let hex: String = common::bytecode(&art).iter().map(|x| format!("{x:02x}")).collect();
        std::fs::write(format!("{out}/{name}.hex"), hex).unwrap();
    }
}
