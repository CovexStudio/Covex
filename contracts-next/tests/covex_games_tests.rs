// Covex games tests (grokbot3, 2026-11-25): Connect 4, checkers, dead man's switch and the
// Covex fee vault. Runs contracts-next/{connect4,checkers,deadman,feevault} (COVEX_GAMES_DIR)
// on the Toccata script engine of kaspanet/silverscript master 443d519e, the compiler commit
// of the pinned silverc 1548bbdd. Accepted cases compare the output script with a contract
// compiled from the exact expected next state; payouts are checked in sompi.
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

const STAKE: u64 = 1_000_000_000; // 10 KAS per player
const FEE_BPS: i64 = 200;
const FEE_CAP: u64 = 5_000_000;
const WINDOW: i64 = 6000;

fn dir() -> String {
    std::env::var("COVEX_GAMES_DIR").unwrap_or_else(|_| if std::path::Path::new("/srv/covex/studio/contracts-next/connect4").is_dir() { "/srv/covex/studio/contracts-next".into() } else { "/workspace/covex/newgames/contracts".into() })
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
struct P {
    kp: Keypair,
    pk: Vec<u8>,
}
fn p(seed: u8) -> P {
    let secp = Secp256k1::new();
    let kp = Keypair::from_secret_key(&secp, &SecretKey::from_slice(&[seed; 32]).unwrap());
    P { pk: kp.x_only_public_key().0.serialize().to_vec(), kp }
}
fn p2pk(pk: &[u8]) -> ScriptPublicKey {
    let mut s = vec![0x20];
    s.extend_from_slice(pk);
    s.push(0xac);
    ScriptPublicKey::new(0, s.into())
}
fn i(v: i64) -> ArtifactValue {
    ArtifactValue::Int(v)
}
fn b(v: &[u8]) -> ArtifactValue {
    ArtifactValue::Bytes(v.to_vec())
}
fn cid() -> Hash {
    Hash::from_bytes([0xc4; 32])
}

// ---------- fee vault ----------
fn vault(owner: &[u8]) -> Arc<SilAbiArtifact> {
    compile(src("feevault/fee_vault.sil"), &[b(owner)])
}
fn vault_hash(owner: &[u8]) -> Vec<u8> {
    let spk = vault_spk(owner);
    let sc = spk.script();
    assert_eq!(sc.len(), 35);
    sc[2..34].to_vec()
}
fn vault_spk(owner: &[u8]) -> ScriptPublicKey {
    pay_to_script_hash_script(&common::bytecode(&vault(owner)))
}
fn owner() -> P {
    p(8)
}

// ---------- transaction runner ----------
type Args = Box<dyn Fn(Vec<u8>) -> Vec<ArtifactValue>>;
struct Spend {
    art: Arc<SilAbiArtifact>,
    entry: &'static str,
    args: Args,
    signer: Option<P>,
}
struct In {
    utxo: UtxoEntry,
    seq: u64,
    spend: Option<Spend>,
}
fn cov_in(art: &Arc<SilAbiArtifact>, value: u64, entry: &'static str, args: Args, signer: Option<P>, seq: u64) -> In {
    In {
        utxo: UtxoEntry::new(value, pay_to_script_hash_script(&common::bytecode(art)), 0, false, Some(cid())),
        seq,
        spend: Some(Spend { art: art.clone(), entry, args, signer }),
    }
}
fn vault_in(owner_pk: &[u8], value: u64, entry: &'static str, signer: Option<P>) -> In {
    let a = vault(owner_pk);
    let args: Args = if entry == "owner_claim" { Box::new(|s| vec![b(&s)]) } else { Box::new(|_| vec![]) };
    In { utxo: UtxoEntry::new(value, pay_to_script_hash_script(&common::bytecode(&a)), 0, false, None), seq: 0, spend: Some(Spend { art: a, entry, args, signer }) }
}
fn wallet_in(pk: &[u8], value: u64) -> In {
    In { utxo: UtxoEntry::new(value, p2pk(pk), 0, false, None), seq: 0, spend: None }
}
fn cov_out(a: &SilAbiArtifact, value: u64) -> TransactionOutput {
    TransactionOutput { value, script_public_key: pay_to_script_hash_script(&common::bytecode(a)), covenant: Some(CovenantBinding { authorizing_input: 0, covenant_id: cid() }) }
}
fn pay(pk: &[u8], value: u64) -> TransactionOutput {
    TransactionOutput { value, script_public_key: p2pk(pk), covenant: None }
}
fn to_vault(value: u64) -> TransactionOutput {
    TransactionOutput { value, script_public_key: vault_spk(&owner().pk), covenant: None }
}
fn sigscript(a: &SilAbiArtifact, entry: &str, args: &[ArtifactValue]) -> Vec<u8> {
    let s = common::encode_entry_sig_script(a, entry, args).expect("encode entry");
    pay_to_script_hash_signature_script_with_flags(common::bytecode(a), s, EngineFlags::default()).expect("p2sh wrap")
}
fn run(ins: Vec<In>, outs: Vec<TransactionOutput>) -> Result<(), TxScriptError> {
    let inputs: Vec<TransactionInput> = ins
        .iter()
        .enumerate()
        .map(|(n, x)| TransactionInput {
            previous_outpoint: TransactionOutpoint { transaction_id: TransactionId::from_bytes([n as u8 + 1; 32]), index: n as u32 },
            signature_script: vec![],
            sequence: x.seq,
            compute_commit: SigopCount(4).into(),
        })
        .collect();
    let entries: Vec<UtxoEntry> = ins.iter().map(|x| x.utxo.clone()).collect();
    let mut tx = Transaction::new(1, inputs, outs, 0, Default::default(), 0, vec![]);
    for (n, x) in ins.iter().enumerate() {
        if let Some(s) = &x.spend {
            tx.inputs[n].signature_script = sigscript(&s.art, s.entry, &(s.args)(vec![0u8; 65]));
        }
    }
    for (n, x) in ins.iter().enumerate() {
        if let Some(s) = &x.spend {
            if let Some(signer) = &s.signer {
                let reused = SigHashReusedValuesUnsync::new();
                let populated = PopulatedTransaction::new(&tx, entries.clone());
                let h = calc_schnorr_signature_hash(&populated, n, SIG_HASH_ALL, &reused);
                let mut sg = signer.kp.sign_schnorr(Message::from_digest_slice(h.as_bytes().as_slice()).unwrap()).as_ref().to_vec();
                sg.push(SIG_HASH_ALL.to_u8());
                tx.inputs[n].signature_script = sigscript(&s.art, s.entry, &(s.args)(sg));
            }
        }
    }
    let reused = SigHashReusedValuesUnsync::new();
    let cache = Cache::new(10_000);
    let populated = PopulatedTransaction::new(&tx, entries.clone());
    let cov = CovenantsContext::from_tx(&populated).map_err(TxScriptError::from)?;
    for (n, x) in ins.iter().enumerate() {
        if let Some(s) = &x.spend {
            let utxo = populated.utxo(n).unwrap();
            let inp = tx.inputs[n].clone();
            let mut vm = TxScriptEngine::from_transaction_input(&populated, &inp, n, utxo, EngineCtx::new(&cache).with_reused(&reused).with_covenants_ctx(&cov), EngineFlags::default());
            vm.execute()?;
            if std::env::var("COVEX_UNITS").is_ok() {
                eprintln!("UNITS {} sigscript={} units={}", s.entry, tx.inputs[n].signature_script.len(), vm.used_script_units().0);
            }
        }
    }
    Ok(())
}
fn ok(r: Result<(), TxScriptError>, what: &str) {
    assert!(r.is_ok(), "{what} should pass: {:?}", r.err());
}
fn refused(r: Result<(), TxScriptError>, what: &str) {
    assert!(r.is_err(), "{what} must be refused");
}
fn sig_only() -> Args {
    Box::new(|s| vec![b(&s)])
}
fn none() -> Args {
    Box::new(|_| vec![])
}

// ---------- fee vault tests ----------
#[test]
fn fee_vault_claim_floor_and_merge() {
    let o = owner();
    let v = 50_000_000_000u64; // 500 KAS of fees
    ok(run(vec![vault_in(&o.pk, v, "owner_claim", Some(owner()))], vec![to_vault(v / 100), pay(&o.pk, v - v / 100 - 10_000)]), "owner claim leaving exactly 1%");
    refused(run(vec![vault_in(&o.pk, v, "owner_claim", Some(owner()))], vec![to_vault(v / 100 - 1), pay(&o.pk, v - v / 100)]), "owner claim leaving under 1%");
    refused(run(vec![vault_in(&o.pk, v, "owner_claim", Some(p(9)))], vec![to_vault(v / 100), pay(&p(9).pk, v / 2)]), "claim signed by another key");
    refused(run(vec![vault_in(&o.pk, v, "owner_claim", Some(owner()))], vec![pay(&o.pk, v / 100), to_vault(v - v / 100)]), "claim whose output 0 is not the vault");
    // Two vault coins claimed together: 1% of the total must stay.
    ok(run(vec![vault_in(&o.pk, v, "owner_claim", Some(owner())), vault_in(&o.pk, v, "owner_claim", Some(owner()))], vec![to_vault(2 * v / 100), pay(&o.pk, 2 * v - 2 * v / 100 - 10_000)]), "claim of two vault coins leaving 1% of both");
    refused(run(vec![vault_in(&o.pk, v, "owner_claim", Some(owner())), vault_in(&o.pk, v, "owner_claim", Some(owner()))], vec![to_vault(v / 100), pay(&o.pk, v)]), "claim of two coins leaving 1% of one");
    // Anyone may merge, but only into a bigger vault coin.
    ok(run(vec![vault_in(&o.pk, v, "merge", None), vault_in(&o.pk, 30_000_000, "merge", None), wallet_in(&p(5).pk, 100_000)], vec![to_vault(v + 30_000_000)]), "permissionless merge");
    refused(run(vec![vault_in(&o.pk, v, "merge", None), vault_in(&o.pk, 30_000_000, "merge", None)], vec![to_vault(v), pay(&p(5).pk, 30_000_000)]), "merge that takes value out");
}

// ---------- dead man's switch ----------
#[derive(Clone)]
struct DS {
    fee: i64,
    interval: i64,
    checkins: i64,
    owner: Vec<u8>,
    heir: Vec<u8>,
}
fn ds_art(s: &DS) -> Arc<SilAbiArtifact> {
    compile(src("deadman/dead_switch.sil"), &[i(s.fee), i(s.interval), i(s.checkins), b(&s.owner), b(&s.heir), b(&vault_hash(&owner().pk))])
}
fn ds0() -> DS {
    DS { fee: FEE_BPS, interval: 864_000, checkins: 0, owner: p(1).pk, heir: p(2).pk }
}

#[test]
fn dead_switch_check_in_trigger_cancel() {
    let s = ds0();
    let a = ds_art(&s);
    let v = 100_000_000_000u64; // 1000 KAS
    let fee = v * FEE_BPS as u64 / 10_000;
    // Check in: same rules, age resets, interval and heir may change, network fee from the coin.
    let mut n = s.clone();
    n.checkins = 1;
    n.interval = 1_728_000;
    let heir = p(2).pk.clone();
    let ci = move |h: Vec<u8>, iv: i64| -> Args { Box::new(move |sg| vec![i(iv), b(&h), b(&sg)]) };
    ok(run(vec![cov_in(&a, v, "check_in", ci(heir.clone(), 1_728_000), Some(p(1)), 0)], vec![cov_out(&ds_art(&n), v - 20_000)]), "owner check in with a new interval");
    let mut n3 = s.clone();
    n3.checkins = 1;
    n3.heir = p(3).pk;
    ok(run(vec![cov_in(&a, v, "check_in", ci(p(3).pk, 864_000), Some(p(1)), 0)], vec![cov_out(&ds_art(&n3), v - 20_000)]), "owner check in that changes the beneficiary");
    let mut top = s.clone();
    top.checkins = 1;
    ok(run(vec![cov_in(&a, v, "check_in", ci(heir.clone(), 864_000), Some(p(1)), 0), wallet_in(&p(1).pk, 50 * STAKE)], vec![cov_out(&ds_art(&top), v + 50 * STAKE - 20_000)]), "check in with a top up");
    refused(run(vec![cov_in(&a, v, "check_in", ci(heir.clone(), 864_000), Some(p(2)), 0)], vec![cov_out(&ds_art(&top), v - 20_000)]), "check in signed by the beneficiary");
    refused(run(vec![cov_in(&a, v, "check_in", ci(heir.clone(), 864_000), Some(p(1)), 0)], vec![cov_out(&ds_art(&s), v - 20_000)]), "check in that does not count up");
    refused(run(vec![cov_in(&a, v, "check_in", ci(heir.clone(), 864_000), Some(p(1)), 0)], vec![cov_out(&ds_art(&top), v - FEE_CAP - 1)]), "check in that drains value");
    refused(run(vec![cov_in(&a, v, "check_in", ci(heir.clone(), 100), Some(p(1)), 0)], vec![cov_out(&ds_art(&top), v - 20_000)]), "check in with an interval under the minimum");
    // Trigger: anyone, only after interval DAA, only to the beneficiary, fee to the vault.
    let paid = v - fee - 20_000;
    refused(run(vec![cov_in(&a, v, "trigger", none(), None, 863_999)], vec![to_vault(fee), pay(&p(2).pk, paid)]), "trigger before the deadline");
    ok(run(vec![cov_in(&a, v, "trigger", none(), None, 864_000)], vec![to_vault(fee), pay(&p(2).pk, paid)]), "trigger after the deadline pays the beneficiary");
    refused(run(vec![cov_in(&a, v, "trigger", none(), None, 864_000)], vec![to_vault(fee), pay(&p(4).pk, paid)]), "trigger paying someone else");
    refused(run(vec![cov_in(&a, v, "trigger", none(), None, 864_000)], vec![to_vault(fee - 1), pay(&p(2).pk, paid + 1)]), "trigger short on the fee");
    refused(run(vec![cov_in(&a, v, "trigger", none(), None, 864_000)], vec![to_vault(fee), pay(&p(2).pk, v - fee - FEE_CAP - 1)]), "trigger burning more than FEE_CAP");
    ok(run(vec![cov_in(&a, v, "trigger", none(), None, 864_000), vault_in(&owner().pk, 5_000_000_000, "merge", None)], vec![to_vault(5_000_000_000 + fee), pay(&p(2).pk, paid)]), "trigger that adds the fee to an existing vault coin");
    // Cancel: owner any time, fee to the vault.
    ok(run(vec![cov_in(&a, v, "cancel", sig_only(), Some(p(1)), 0)], vec![to_vault(fee), pay(&p(1).pk, paid)]), "owner cancel before the deadline");
    refused(run(vec![cov_in(&a, v, "cancel", sig_only(), Some(p(2)), 0)], vec![to_vault(fee), pay(&p(2).pk, paid)]), "cancel by the beneficiary");
    refused(run(vec![cov_in(&a, v, "cancel", sig_only(), Some(p(1)), 0)], vec![pay(&p(1).pk, v - 20_000)]), "cancel with no fee");
    let mut f1 = s.clone();
    f1.fee = 100;
    let a1 = ds_art(&f1);
    ok(run(vec![cov_in(&a1, v, "cancel", sig_only(), Some(p(1)), 0)], vec![to_vault(v / 100), pay(&p(1).pk, v - v / 100 - 20_000)]), "1% switch cancel");
    let mut f3 = s.clone();
    f3.fee = 300;
    refused(run(vec![cov_in(&ds_art(&f3), v, "cancel", sig_only(), Some(p(1)), 0)], vec![to_vault(3 * v / 100), pay(&p(1).pk, v - 3 * v / 100 - 20_000)]), "3% fee is outside 1 to 2%");
}

// ---------- Connect 4 ----------
#[derive(Clone)]
struct C4 {
    phase: i64,
    turn: i64,
    moves: i64,
    winner: i64,
    board: Vec<u8>,
    p2: Vec<u8>,
}
fn c4_art(s: &C4) -> Arc<SilAbiArtifact> {
    compile(src("connect4/connect4.sil"), &[i(s.phase), i(STAKE as i64), i(FEE_BPS), i(WINDOW), i(s.turn), i(s.moves), i(s.winner), b(&s.board), b(&p(1).pk), b(&s.p2), b(&vault_hash(&owner().pk))])
}
fn c4_open() -> C4 {
    C4 { phase: 0, turn: 1, moves: 0, winner: 0, board: vec![0; 42], p2: vec![0; 32] }
}
fn c4_live() -> C4 {
    C4 { phase: 1, p2: p(2).pk, ..c4_open() }
}
fn mv(col: i64, row: i64, dir: i64, off: i64) -> Args {
    Box::new(move |sg| vec![i(col), i(row), i(dir), i(off), b(&sg)])
}
fn c4_play(s: &C4, col: i64, row: i64, dir: i64, off: i64, signer: u8) -> (Result<(), TxScriptError>, C4) {
    let mut n = s.clone();
    n.board[(row * 7 + col) as usize] = s.turn as u8;
    n.moves += 1;
    if dir > 0 {
        n.phase = 2;
        n.winner = s.turn;
    } else {
        n.turn = 3 - s.turn;
        if n.moves == 42 {
            n.phase = 2;
            n.winner = 3;
        }
    }
    let r = run(vec![cov_in(&c4_art(s), 2 * STAKE, "move", mv(col, row, dir, off), Some(p(signer)), 0)], vec![cov_out(&c4_art(&n), 2 * STAKE)]);
    (r, n)
}

#[test]
fn connect4_join_cancel() {
    let o = c4_open();
    let a = c4_art(&o);
    let jp = p(2).pk.clone();
    let join = move |pk: Vec<u8>| -> Args { Box::new(move |_| vec![b(&pk)]) };
    ok(run(vec![cov_in(&a, STAKE, "join", join(jp.clone()), None, 0), wallet_in(&p(2).pk, 3 * STAKE)], vec![cov_out(&c4_art(&c4_live()), 2 * STAKE), pay(&p(2).pk, 2 * STAKE - 30_000)]), "join with change");
    refused(run(vec![cov_in(&a, STAKE, "join", join(p(1).pk), None, 0), wallet_in(&p(1).pk, 3 * STAKE)], vec![cov_out(&c4_art(&C4 { p2: p(1).pk, ..c4_live() }), 2 * STAKE)]), "opener joining own game");
    refused(run(vec![cov_in(&a, STAKE, "join", join(jp.clone()), None, 0), wallet_in(&p(2).pk, 3 * STAKE)], vec![cov_out(&c4_art(&c4_live()), 2 * STAKE - 1)]), "join short on stake");
    refused(run(vec![cov_in(&a, STAKE, "join", join(jp.clone()), None, 0), wallet_in(&p(3).pk, 3 * STAKE)], vec![cov_out(&c4_art(&c4_live()), 2 * STAKE)]), "join funded by another key than the joiner");
    ok(run(vec![cov_in(&a, STAKE, "cancel", sig_only(), Some(p(1)), 0)], vec![pay(&p(1).pk, STAKE - 10_000)]), "opener cancel while waiting");
    refused(run(vec![cov_in(&a, STAKE, "cancel", sig_only(), Some(p(2)), 0)], vec![pay(&p(2).pk, STAKE - 10_000)]), "cancel by someone else");
}

#[test]
fn connect4_rules_win_and_payout() {
    let s = c4_live();
    refused(c4_play(&s, 3, 1, 0, 0, 1).0, "floating disc");
    refused(c4_play(&s, 3, 0, 0, 0, 2).0, "player two moving on player one's turn");
    refused(c4_play(&s, 7, 0, 0, 0, 1).0, "column out of range");
    refused(c4_play(&s, 3, 0, 1, 0, 1).0, "false win claim");
    // The network fee of a move comes from the coin, at most MOVE_FEE.
    let mut d = s.clone();
    d.board[3] = 1;
    d.moves = 1;
    d.turn = 2;
    ok(run(vec![cov_in(&c4_art(&s), 2 * STAKE, "move", mv(3, 0, 0, 0), Some(p(1)), 0)], vec![cov_out(&c4_art(&d), 2 * STAKE - 100_000)]), "move paying 0.001 KAS network fee from the coin");
    refused(run(vec![cov_in(&c4_art(&s), 2 * STAKE, "move", mv(3, 0, 0, 0), Some(p(1)), 0)], vec![cov_out(&c4_art(&d), 2 * STAKE - 100_001)]), "move taking more than MOVE_FEE");
    refused(run(vec![cov_in(&c4_art(&s), 2 * STAKE, "move", mv(3, 0, 0, 0), Some(p(1)), 0)], vec![cov_out(&c4_art(&d), 2 * STAKE + 1)]), "move minting value");
    // P1 stacks column 3, P2 plays column 4.
    let mut g = s.clone();
    for (n, (col, row, who)) in [(3, 0, 1u8), (4, 0, 2), (3, 1, 1), (4, 1, 2), (3, 2, 1), (4, 2, 2)].into_iter().enumerate() {
        let (r, ng) = c4_play(&g, col, row, 0, 0, who);
        ok(r, &format!("move {n}"));
        g = ng;
    }
    refused(c4_play(&g, 3, 2, 0, 0, 1).0, "playing an occupied cell");
    refused(c4_play(&g, 3, 3, 2, 1, 1).0, "win line with the wrong offset (runs off the board)");
    let (r, won) = c4_play(&g, 3, 3, 2, 3, 1);
    ok(r, "vertical four wins for player one");
    // Horizontal claim check on another board.
    let mut h = c4_live();
    for (c, w) in [(0usize, 1u8), (1, 1), (2, 1)] {
        h.board[c] = w;
    }
    for c in [7usize, 8, 9] {
        h.board[c] = 2;
    }
    h.moves = 6;
    ok(c4_play(&h, 3, 0, 1, 3, 1).0, "horizontal four through the last disc");
    refused(c4_play(&h, 3, 0, 1, 0, 1).0, "line from the wrong side");
    // Payout: winner gets pot minus 2%, fee to the vault, permissionless.
    let a = c4_art(&won);
    let fee = 2 * (STAKE * FEE_BPS as u64 / 10_000);
    let prize = 2 * STAKE - fee;
    ok(run(vec![cov_in(&a, 2 * STAKE, "claim", none(), None, 0)], vec![to_vault(fee), pay(&p(1).pk, prize - 20_000)]), "permissionless winner payout");
    refused(run(vec![cov_in(&a, 2 * STAKE, "claim", none(), None, 0)], vec![to_vault(fee), pay(&p(2).pk, prize - 20_000)]), "payout to the loser");
    refused(run(vec![cov_in(&a, 2 * STAKE, "claim", none(), None, 0)], vec![to_vault(fee - 1), pay(&p(1).pk, prize - 20_000)]), "payout short on the fee");
    ok(run(vec![cov_in(&a, 2 * STAKE - 4_200_000, "claim", none(), None, 0)], vec![to_vault(fee), pay(&p(1).pk, 2 * STAKE - 4_200_000 - fee - 20_000)]), "payout of a coin that paid move fees");
    ok(run(vec![cov_in(&a, 2 * STAKE, "claim", none(), None, 0), vault_in(&owner().pk, 9_000_000_000, "merge", None)], vec![to_vault(9_000_000_000 + fee), pay(&p(1).pk, prize - 20_000)]), "payout merged into a vault coin");
}

#[test]
fn connect4_draw_timeout_resign() {
    // Full board minus the top right cell, no line of four for anyone.
    let mut d = c4_live();
    for r in 0..6 {
        for c in 0..7 {
            let v = if ((c / 2) + r) % 2 == 0 { 1 } else { 2 };
            d.board[r * 7 + c] = v;
        }
    }
    d.board[5 * 7 + 6] = 0;
    d.moves = 41;
    d.turn = 2;
    let (r, drawn) = c4_play(&d, 6, 5, 0, 0, 2);
    ok(r, "last disc fills the board: draw");
    assert_eq!(drawn.winner, 3);
    let a = c4_art(&drawn);
    let half = STAKE * FEE_BPS as u64 / 10_000;
    ok(run(vec![cov_in(&a, 2 * STAKE, "claim", none(), None, 0)], vec![to_vault(2 * half), pay(&p(1).pk, STAKE - half - 10_000), pay(&p(2).pk, STAKE - half - 10_000)]), "draw payout keeps the 2% fee");
    refused(run(vec![cov_in(&a, 2 * STAKE, "claim", none(), None, 0)], vec![pay(&p(1).pk, STAKE - 10_000), pay(&p(2).pk, STAKE - 10_000)]), "draw payout without the fee");
    // Timeout and resign.
    let s = c4_live();
    let lost = C4 { phase: 2, winner: 2, ..s.clone() };
    refused(run(vec![cov_in(&c4_art(&s), 2 * STAKE, "timeout", none(), None, (WINDOW - 1) as u64)], vec![cov_out(&c4_art(&lost), 2 * STAKE)]), "timeout before the move window");
    ok(run(vec![cov_in(&c4_art(&s), 2 * STAKE, "timeout", none(), None, WINDOW as u64)], vec![cov_out(&c4_art(&lost), 2 * STAKE)]), "timeout after the move window, player two wins");
    let res = move |who: i64| -> Args { Box::new(move |sg| vec![i(who), b(&sg)]) };
    ok(run(vec![cov_in(&c4_art(&s), 2 * STAKE, "resign", res(1), Some(p(1)), 0)], vec![cov_out(&c4_art(&lost), 2 * STAKE)]), "player one resigns");
    refused(run(vec![cov_in(&c4_art(&s), 2 * STAKE, "resign", res(1), Some(p(2)), 0)], vec![cov_out(&c4_art(&lost), 2 * STAKE)]), "resign for the other player");
}

// ---------- checkers ----------
#[derive(Clone, Debug)]
struct CK {
    phase: i64,
    turn: i64,
    plies: i64,
    winner: i64,
    chain: i64,
    kind: i64,
    to: i64,
    offer: i64,
    l1: i64,
    l2: i64,
    board: Vec<u8>,
    prev: Vec<u8>,
    p2: Vec<u8>,
}
fn ck_art(s: &CK) -> Arc<SilAbiArtifact> {
    compile(
        src("checkers/checkers.sil"),
        &[i(s.phase), i(STAKE as i64), i(FEE_BPS), i(WINDOW), i(s.turn), i(s.plies), i(s.winner), i(s.chain), i(s.kind), i(s.to), i(s.offer), i(s.l1), i(s.l2), b(&s.board), b(&s.prev), b(&p(1).pk), b(&s.p2), b(&vault_hash(&owner().pk))],
    )
}
fn sq(r: i64, c: i64) -> i64 {
    r * 8 + c
}
fn start_board() -> Vec<u8> {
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
fn ck_live(board: Vec<u8>) -> CK {
    let l1 = board.iter().filter(|x| **x == 1 || **x == 2).count() as i64;
    let l2 = board.iter().filter(|x| **x == 3 || **x == 4).count() as i64;
    CK { phase: 1, turn: 1, plies: 0, winner: 0, chain: 64, kind: 0, to: 64, offer: 0, l1, l2, prev: board.clone(), board, p2: p(2).pk }
}
fn crown(piece: u8, tr: i64) -> u8 {
    if piece == 1 && tr == 7 { 2 } else if piece == 3 && tr == 0 { 4 } else { piece }
}
fn ck_step(s: &CK, from: i64, to: i64, offer: i64, signer: u8) -> (Result<(), TxScriptError>, CK) {
    let mut n = s.clone();
    let piece = s.board[from as usize];
    n.board[from as usize] = 0;
    n.board[to as usize] = crown(piece, to / 8);
    n.prev = s.board.clone();
    n.turn = 3 - s.turn;
    n.plies += 1;
    n.chain = 64;
    n.kind = 1;
    n.to = to;
    n.offer = if offer == 1 { s.turn } else { 0 };
    if n.plies >= 300 {
        n.phase = 2;
        n.winner = 3;
    }
    let r = run(vec![cov_in(&ck_art(s), 2 * STAKE, "step", Box::new(move |sg| vec![i(from), i(to), i(offer), b(&sg)]), Some(p(signer)), 0)], vec![cov_out(&ck_art(&n), 2 * STAKE)]);
    (r, n)
}
fn ck_jump(s: &CK, from: i64, to: i64, more: i64, signer: u8) -> (Result<(), TxScriptError>, CK) {
    let mut n = s.clone();
    let piece = s.board[from as usize];
    let crowned = crown(piece, to / 8);
    let promoted = crowned != piece;
    n.board[from as usize] = 0;
    n.board[((from + to) / 2) as usize] = 0;
    n.board[to as usize] = crowned;
    n.prev = s.board.clone();
    if s.turn == 1 { n.l2 -= 1 } else { n.l1 -= 1 }
    n.plies += 1;
    n.to = to;
    n.offer = 0;
    n.turn = 3 - s.turn;
    n.chain = 64;
    n.kind = if promoted { 0 } else { 2 };
    if more == 1 && !promoted {
        n.turn = s.turn;
        n.chain = to;
        n.kind = 0;
    }
    if n.l1 == 0 || n.l2 == 0 {
        n.phase = 2;
        n.winner = s.turn;
        n.turn = s.turn;
        n.chain = 64;
    }
    let r = run(vec![cov_in(&ck_art(s), 2 * STAKE, "jump", Box::new(move |sg| vec![i(from), i(to), i(more), i(0), b(&sg)]), Some(p(signer)), 0)], vec![cov_out(&ck_art(&n), 2 * STAKE)]);
    (r, n)
}
fn ck_end(s: &CK, entry: &'static str, args: Args, signer: Option<P>, seq: u64, winner: i64) -> Result<(), TxScriptError> {
    let n = CK { phase: 2, winner, chain: 64, kind: 0, offer: 0, ..s.clone() };
    run(vec![cov_in(&ck_art(s), 2 * STAKE, entry, args, signer, seq)], vec![cov_out(&ck_art(&n), 2 * STAKE)])
}

#[test]
fn checkers_join_and_steps() {
    let open = CK { phase: 0, p2: vec![0; 32], ..ck_live(start_board()) };
    let live = CK { prev: start_board(), ..ck_live(start_board()) };
    let jp = p(2).pk.clone();
    ok(run(vec![cov_in(&ck_art(&open), STAKE, "join", Box::new(move |_| vec![b(&jp)]), None, 0), wallet_in(&p(2).pk, 2 * STAKE)], vec![cov_out(&ck_art(&live), 2 * STAKE), pay(&p(2).pk, STAKE - 20_000)]), "checkers join");
    let s = live;
    ok(ck_step(&s, sq(2, 1), sq(3, 0), 0, 1).0, "man steps forward");
    {
        let (_, n) = ck_step(&s, sq(2, 1), sq(3, 0), 0, 1);
        ok(run(vec![cov_in(&ck_art(&s), 2 * STAKE, "step", Box::new(move |sg| vec![i(17), i(24), i(0), b(&sg)]), Some(p(1)), 0)], vec![cov_out(&ck_art(&n), 2 * STAKE - 100_000)]), "step paying network fee from the coin");
        refused(run(vec![cov_in(&ck_art(&s), 2 * STAKE, "step", Box::new(move |sg| vec![i(17), i(24), i(0), b(&sg)]), Some(p(1)), 0)], vec![cov_out(&ck_art(&n), 2 * STAKE - 100_001)]), "step taking more than MOVE_FEE");
    }
    refused(ck_step(&s, sq(2, 1), sq(3, 1), 0, 1).0, "straight step");
    refused(ck_step(&s, sq(2, 1), sq(3, 2), 0, 2).0, "step signed by player two");
    refused(ck_step(&s, sq(1, 0), sq(2, 1), 0, 1).0, "step onto an occupied square");
    refused(ck_step(&s, sq(5, 0), sq(4, 1), 0, 1).0, "moving the opponent's man");
    let (r, s1) = ck_step(&s, sq(2, 1), sq(3, 2), 0, 1);
    ok(r, "p1 2,1 to 3,2");
    let mut back = s1.clone();
    back.turn = 1; // a man may never step backward
    refused(ck_step(&back, sq(3, 2), sq(2, 1), 0, 1).0, "man steps backward");
    ok(ck_step(&s1, sq(5, 4), sq(4, 3), 0, 2).0, "p2 steps toward row 0");
}

#[test]
fn checkers_jumps_chain_promotion_and_win() {
    let mut bd = vec![0u8; 64];
    bd[sq(2, 1) as usize] = 1;
    bd[sq(3, 2) as usize] = 3;
    bd[sq(5, 4) as usize] = 3;
    bd[sq(7, 0) as usize] = 3;
    let s = ck_live(bd);
    refused(ck_jump(&s, sq(2, 1), sq(4, 3), 0, 2).0, "jump signed by the wrong player");
    refused(ck_jump(&s, sq(2, 1), sq(4, 1), 0, 1).0, "jump that is not diagonal");
    let (r, c1) = ck_jump(&s, sq(2, 1), sq(4, 3), 1, 1);
    ok(r, "first jump, chain continues");
    assert_eq!(c1.chain, sq(4, 3));
    refused(ck_step(&c1, sq(4, 3), sq(5, 2), 0, 1).0, "step in the middle of a chain");
    let (r, c2) = ck_jump(&c1, sq(4, 3), sq(6, 5), 0, 1);
    ok(r, "second jump with the same man ends the chain");
    assert_eq!(c2.turn, 2);
    // Promotion: p1 man jumps onto row 7.
    let mut pb = vec![0u8; 64];
    pb[sq(5, 2) as usize] = 1;
    pb[sq(6, 3) as usize] = 3;
    pb[sq(0, 7) as usize] = 3;
    pb[sq(0, 1) as usize] = 3;
    let (r, pr) = ck_jump(&ck_live(pb), sq(5, 2), sq(7, 4), 1, 1);
    ok(r, "promoting jump ends the turn even when more is asked");
    assert_eq!(pr.board[sq(7, 4) as usize], 2);
    assert_eq!(pr.turn, 2);
    // King moves backward.
    let mut kb = pr.clone();
    kb.turn = 1;
    kb.kind = 0;
    ok(ck_step(&kb, sq(7, 4), sq(6, 3), 0, 1).0, "king steps backward");
    // Last piece captured: instant win, then payout.
    let mut wb = vec![0u8; 64];
    wb[sq(2, 1) as usize] = 1;
    wb[sq(3, 2) as usize] = 3;
    let (r, won) = ck_jump(&ck_live(wb), sq(2, 1), sq(4, 3), 0, 1);
    ok(r, "capturing the last piece wins");
    assert_eq!((won.phase, won.winner), (2, 1));
    let fee = 2 * (STAKE * FEE_BPS as u64 / 10_000);
    ok(run(vec![cov_in(&ck_art(&won), 2 * STAKE, "claim", none(), None, 0)], vec![to_vault(fee), pay(&p(1).pk, 2 * STAKE - fee - 20_000)]), "checkers winner payout");
    refused(run(vec![cov_in(&ck_art(&won), 2 * STAKE, "claim", none(), None, 0)], vec![pay(&p(1).pk, 2 * STAKE - 20_000)]), "checkers payout without the fee");
}

#[test]
fn checkers_forced_capture_challenge() {
    // p1 has a capture at 2,1 over 3,2 but steps elsewhere.
    let mut bd = vec![0u8; 64];
    bd[sq(2, 1) as usize] = 1;
    bd[sq(2, 5) as usize] = 1;
    bd[sq(3, 2) as usize] = 3;
    bd[sq(6, 1) as usize] = 3;
    let s = ck_live(bd);
    let (r, bad) = ck_step(&s, sq(2, 5), sq(3, 6), 0, 1);
    ok(r, "step accepted when made (proof comes next)");
    let ch = move |q: i64, dr: i64, dc: i64| -> Args {
        let d = match (dr, dc) { (1, 1) => 0, (1, -1) => 1, (-1, 1) => 2, _ => 3 };
        Box::new(move |_| vec![i(q), i(d)])
    };
    ok(ck_end(&bad, "challenge", ch(sq(2, 1), 1, 1), None, 0, 2), "challenge proves a skipped capture, player two wins");
    refused(ck_end(&bad, "challenge", ch(sq(2, 1), 1, -1), None, 0, 2), "challenge with no capture on that diagonal");
    refused(ck_end(&bad, "challenge", ch(sq(2, 1), 1, 1), None, 0, 1), "challenge that awards the rule breaker");
    // A clean step cannot be challenged.
    let mut cb = vec![0u8; 64];
    cb[sq(2, 1) as usize] = 1;
    cb[sq(6, 1) as usize] = 3;
    let (r, clean) = ck_step(&ck_live(cb), sq(2, 1), sq(3, 2), 0, 1);
    ok(r, "clean step");
    refused(ck_end(&clean, "challenge", ch(sq(2, 1), 1, 1), None, 0, 2), "challenge of a clean step");
    // Ending a jump sequence early.
    let mut jb = vec![0u8; 64];
    jb[sq(2, 1) as usize] = 1;
    jb[sq(3, 2) as usize] = 3;
    jb[sq(5, 4) as usize] = 3;
    jb[sq(7, 0) as usize] = 3;
    let (r, early) = ck_jump(&ck_live(jb), sq(2, 1), sq(4, 3), 0, 1);
    ok(r, "jump ended although another jump was open");
    ok(ck_end(&early, "challenge", ch(sq(4, 3), 1, 1), None, 0, 2), "challenge of a chain ended early");
    refused(ck_end(&early, "challenge", ch(sq(2, 1), 1, 1), None, 0, 2), "chain challenge on another square");
}

#[test]
fn checkers_draw_timeout_resign() {
    let s = ck_live(start_board());
    let (r, offered) = ck_step(&s, sq(2, 1), sq(3, 0), 1, 1);
    ok(r, "step with a draw offer");
    assert_eq!(offered.offer, 1);
    ok(ck_end(&offered, "accept_draw", sig_only(), Some(p(2)), 0, 3), "player two accepts the draw");
    refused(ck_end(&offered, "accept_draw", sig_only(), Some(p(1)), 0, 3), "offerer accepting own draw");
    refused(ck_end(&s, "accept_draw", sig_only(), Some(p(1)), 0, 3), "accept with no offer");
    let drawn = CK { phase: 2, winner: 3, chain: 64, kind: 0, offer: 0, ..offered.clone() };
    let half = STAKE * FEE_BPS as u64 / 10_000;
    ok(run(vec![cov_in(&ck_art(&drawn), 2 * STAKE, "claim", none(), None, 0)], vec![to_vault(2 * half), pay(&p(1).pk, STAKE - half - 10_000), pay(&p(2).pk, STAKE - half - 10_000)]), "checkers draw keeps the fee");
    refused(ck_end(&s, "timeout", none(), None, (WINDOW - 1) as u64, 2), "timeout too early");
    ok(ck_end(&s, "timeout", none(), None, WINDOW as u64, 2), "timeout: player to move loses");
    let res = move |who: i64| -> Args { Box::new(move |sg| vec![i(who), b(&sg)]) };
    ok(ck_end(&s, "resign", res(2), Some(p(2)), 0, 1), "player two resigns");
    let mut near = s.clone();
    near.plies = 299;
    let (r, capped) = ck_step(&near, sq(2, 1), sq(3, 0), 0, 1);
    ok(r, "ply 300 ends in a draw");
    assert_eq!(capped.winner, 3);
}

#[test]
fn size_report() {
    let rows = [
        ("feevault/fee_vault.sil", common::bytecode(&vault(&owner().pk)).len(), common::template_hash(&vault(&owner().pk))),
        ("deadman/dead_switch.sil", common::bytecode(&ds_art(&ds0())).len(), common::template_hash(&ds_art(&ds0()))),
        ("connect4/connect4.sil", common::bytecode(&c4_art(&c4_open())).len(), common::template_hash(&c4_art(&c4_open()))),
        ("checkers/checkers.sil", common::bytecode(&ck_art(&ck_live(start_board()))).len(), common::template_hash(&ck_art(&ck_live(start_board())))),
    ];
    for (n, l, h) in rows {
        println!("SIZE {n} {l} bytes template {}", h.iter().map(|x| format!("{x:02x}")).collect::<String>());
    }
    println!("VAULT_HASH {}", vault_hash(&owner().pk).iter().map(|x| format!("{x:02x}")).collect::<String>());
}
