// Covex "KAS price on Jan 1, 2027" event tests (grokbot2, 2026-11-23). Runs
// /workspace/gb2-backend/contracts-next/kas-jan-2027 (COVEX_KAS_DIR) on the Toccata script
// engine of kaspanet/silverscript master 443d519e (the pinned silverc commit). Accepted
// cases check the exact next state by comparing the output script with a contract compiled
// from the expected state, and exact payout amounts in sompi.
mod common;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use kaspa_consensus_core::Hash;
use kaspa_consensus_core::mass::units::SigopCount;
use kaspa_consensus_core::tx::{
    CovenantBinding, PopulatedTransaction, ScriptPublicKey, Transaction, TransactionId, TransactionInput, TransactionOutpoint,
    TransactionOutput, UtxoEntry, VerifiableTransaction,
};
use kaspa_txscript::caches::Cache;
use kaspa_txscript::covenants::CovenantsContext;
use kaspa_txscript::{EngineCtx, EngineFlags, TxScriptEngine, pay_to_script_hash_script, pay_to_script_hash_signature_script_with_flags};
use kaspa_txscript_errors::TxScriptError;
use kaspa_consensus_core::hashing::sighash::SigHashReusedValuesUnsync;
use secp256k1::{Keypair, Message, Secp256k1, SecretKey};
use silverscript_abi::{ArtifactValue, SilAbiArtifact};
use silverscript_lang::compiler::{CompileOptions, compile_to_sil_abi_artifact_with_options};

const UNIT: u64 = 1_000_000;
const RECEIPT: u64 = 50_000_000;
const FEE_CAP: u64 = 5_000_000;
const RESERVE: u64 = 200_000_000;
const KORACLE_PK: &str = "579fc9cd25c7f61a52f44739fbba5db6fa4bd8fd6e29737698324c518d83f2ac";
const VEC_MSG: &str = "koracle-price:v2:KAS-USD:2822000:2943:1795446605:4296";
const VEC_SIG: &str = "9c317bea2cb1c806ca1973c6aebd41bc7d607dd2ec7fbce06449da9f43367ff4807211e6572b6316718bbd5eefe63d36ebd0ea325c7d9452e996968df5fa074d";
const CLOSE: u64 = 1000;
const FINAL: u64 = 2000;
const REFUND: u64 = 3000;

fn hexd(s: &str) -> Option<Vec<u8>> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok()).collect()
}
fn hexe(b: impl AsRef<[u8]>) -> String {
    b.as_ref().iter().map(|x| format!("{x:02x}")).collect()
}
fn dir() -> String {
    std::env::var("COVEX_KAS_DIR").unwrap_or_else(|_| "/workspace/gb2-backend/contracts-next/kas-jan-2027".into())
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
fn key(seed: u8) -> (Keypair, Vec<u8>) {
    let secp = Secp256k1::new();
    let kp = Keypair::from_secret_key(&secp, &SecretKey::from_slice(&[seed; 32]).unwrap());
    let pk = kp.x_only_public_key().0.serialize().to_vec();
    (kp, pk)
}
fn p2pk(pk: &[u8]) -> ScriptPublicKey {
    let mut s = vec![0x20];
    s.extend_from_slice(pk);
    s.push(0xac);
    ScriptPublicKey::new(0, s.into())
}
fn digest(msg: &str) -> [u8; 32] {
    let h = blake2b_simd::Params::new().hash_length(32).hash(msg.as_bytes());
    h.as_bytes().try_into().unwrap()
}
fn sign_round(kp: &Keypair, msg: &str) -> Vec<u8> {
    kp.sign_schnorr(Message::from_digest_slice(&digest(msg)).unwrap()).as_ref().to_vec()
}

// ---------- event family ----------
#[derive(Clone)]
struct Cfg {
    oracle: Vec<u8>,
    threshold: i64,
    resolve_ts: i64,
    window: i64,
    keep: i64,
    fee: i64,
    owner: Vec<u8>,
}
#[derive(Clone, Debug, PartialEq)]
struct ES {
    phase: i64,
    th: i64,
    tb: i64,
    nh: i64,
    nb: i64,
    claimed: i64,
    ps: i64,
    pts: i64,
}
fn es0() -> ES {
    ES { phase: 0, th: 0, tb: 0, nh: 0, nb: 0, claimed: 0, ps: -1, pts: 0 }
}
fn event_ctor(c: &Cfg, rt: &[u8], s: &ES) -> Vec<ArtifactValue> {
    vec![
        ArtifactValue::Bytes(c.oracle.clone()),
        ArtifactValue::Int(c.threshold),
        ArtifactValue::Int(CLOSE as i64),
        ArtifactValue::Int(c.resolve_ts),
        ArtifactValue::Int(c.window),
        ArtifactValue::Int(FINAL as i64),
        ArtifactValue::Int(REFUND as i64),
        ArtifactValue::Int(c.keep),
        ArtifactValue::Int(c.fee),
        ArtifactValue::Bytes(c.owner.clone()),
        ArtifactValue::Bytes(rt.to_vec()),
        ArtifactValue::Int(s.phase),
        ArtifactValue::Int(s.th),
        ArtifactValue::Int(s.tb),
        ArtifactValue::Int(s.nh),
        ArtifactValue::Int(s.nb),
        ArtifactValue::Int(s.claimed),
        ArtifactValue::Int(s.ps),
        ArtifactValue::Int(s.pts),
    ]
}
struct Fam {
    cfg: Cfg,
    ev_tpl: Tpl,
    rc_tpl: Tpl,
}
impl Fam {
    fn new(cfg: Cfg) -> Fam {
        let ev0 = compile(src("price_event.sil"), &event_ctor(&cfg, &[0u8; 32], &es0()));
        let ev_tpl = tpl(&ev0);
        let rc0 = compile(src("price_receipt.sil"), &rc_ctor(ev_tpl.hash.as_bytes().as_slice(), 0, 100, &[1u8; 32]));
        let rc_tpl = tpl(&rc0);
        Fam { cfg, ev_tpl, rc_tpl }
    }
    fn ev(&self, s: &ES) -> Arc<SilAbiArtifact> {
        compile(src("price_event.sil"), &event_ctor(&self.cfg, self.rc_tpl.hash.as_bytes().as_slice(), s))
    }
    fn rc(&self, side: i64, amount: i64, owner: &[u8]) -> Arc<SilAbiArtifact> {
        compile(src("price_receipt.sil"), &rc_ctor(self.ev_tpl.hash.as_bytes().as_slice(), side, amount, owner))
    }
}
fn rc_ctor(ev_hash: &[u8], side: i64, amount: i64, owner: &[u8]) -> Vec<ArtifactValue> {
    vec![ArtifactValue::Bytes(ev_hash.to_vec()), ArtifactValue::Int(side), ArtifactValue::Int(amount), ArtifactValue::Bytes(owner.to_vec())]
}
fn oracle_cfg(threshold: i64, resolve_ts: i64) -> Cfg {
    Cfg { oracle: hexd(KORACLE_PK).unwrap(), threshold, resolve_ts, window: 600, keep: 2500, fee: 0, owner: hexd(KORACLE_PK).unwrap() }
}
fn test_cfg(oracle: &[u8]) -> Cfg {
    let (_, owner) = key(3);
    Cfg { oracle: oracle.to_vec(), threshold: 5_000_000, resolve_ts: 1_798_761_600, window: 600, keep: 2500, fee: 0, owner }
}

// ---------- transactions ----------
enum In {
    Cov(Arc<SilAbiArtifact>, u64, Hash, &'static str, Vec<ArtifactValue>),
    Wallet(Vec<u8>, u64),
}
fn sigscript(a: &SilAbiArtifact, entry: &str, args: &[ArtifactValue]) -> Vec<u8> {
    let s = common::encode_entry_sig_script(a, entry, args).expect("encode entry");
    pay_to_script_hash_signature_script_with_flags(common::bytecode(a), s, EngineFlags::default()).expect("p2sh wrap")
}
fn cov_out(a: &SilAbiArtifact, cid: Hash, auth: u16, value: u64) -> TransactionOutput {
    TransactionOutput {
        value,
        script_public_key: pay_to_script_hash_script(&common::bytecode(a)),
        covenant: Some(CovenantBinding { authorizing_input: auth, covenant_id: cid }),
    }
}
fn plain_out(pk: &[u8], value: u64) -> TransactionOutput {
    TransactionOutput { value, script_public_key: p2pk(pk), covenant: None }
}
/// Builds the transaction and runs the script of every covenant input; Ok only if all pass.
fn run(ins: Vec<In>, outs: Vec<TransactionOutput>, lock_time: u64) -> Result<(), TxScriptError> {
    let mut inputs = vec![];
    let mut entries = vec![];
    for (i, x) in ins.iter().enumerate() {
        let (sig, entry) = match x {
            In::Cov(a, v, cid, e, args) => (sigscript(a, e, args), UtxoEntry::new(*v, pay_to_script_hash_script(&common::bytecode(a)), 0, false, Some(*cid))),
            In::Wallet(pk, v) => (vec![], UtxoEntry::new(*v, p2pk(pk), 0, false, None)),
        };
        inputs.push(TransactionInput {
            previous_outpoint: TransactionOutpoint { transaction_id: TransactionId::from_bytes([i as u8 + 1; 32]), index: i as u32 },
            signature_script: sig,
            sequence: 0,
            compute_commit: SigopCount(4).into(),
        });
        entries.push(entry);
    }
    let tx = Transaction::new(1, inputs, outs, lock_time, Default::default(), 0, vec![]);
    if std::env::var("COVEX_FIXTURES").is_ok() {
        let ins_json: Vec<serde_json::Value> = ins
            .iter()
            .enumerate()
            .map(|(i, x)| match x {
                In::Cov(a, v, cid, e, args) => serde_json::json!({
                    "kind": "covenant", "txid": hexe(tx.inputs[i].previous_outpoint.transaction_id.as_bytes()),
                    "index": i, "value": v, "covenant_id": hexe(cid.as_bytes()), "redeem": hexe(common::bytecode(a)),
                    "unlock": hexe(common::encode_entry_sig_script(a, e, args).unwrap()), "sig_slot": null, "signer_seed": null, "sequence": 0,
                }),
                In::Wallet(pk, v) => serde_json::json!({
                    "kind": "wallet", "txid": hexe(tx.inputs[i].previous_outpoint.transaction_id.as_bytes()),
                    "index": i, "value": v, "xonly": hexe(pk), "signer_seed": (1..=255u8).find(|s| key(*s).1 == *pk), "sequence": 0,
                }),
            })
            .collect();
        let outs_json: Vec<serde_json::Value> = tx.outputs.iter().map(|o| serde_json::json!({
            "kind": "script", "value": o.value, "spk": hexe(o.script_public_key.script()),
            "authorizing_input": o.covenant.map(|c| c.authorizing_input),
            "covenant_id": o.covenant.map(|c| hexe(c.covenant_id.as_bytes())),
        })).collect();
        LAST.with(|l| *l.borrow_mut() = Some(serde_json::json!({"version": 1, "lock_time": lock_time, "inputs": ins_json, "outputs": outs_json})));
    }
    let reused = SigHashReusedValuesUnsync::new();
    let cache = Cache::new(10_000);
    let populated = PopulatedTransaction::new(&tx, entries.clone());
    let cov = CovenantsContext::from_tx(&populated).map_err(TxScriptError::from)?;
    for (i, x) in ins.iter().enumerate() {
        if let In::Cov(..) = x {
            let utxo = populated.utxo(i).unwrap();
            let inp = tx.inputs[i].clone();
            let mut vm = TxScriptEngine::from_transaction_input(
                &populated,
                &inp,
                i,
                utxo,
                EngineCtx::new(&cache).with_reused(&reused).with_covenants_ctx(&cov),
                EngineFlags::default(),
            );
            vm.execute()?;
            if std::env::var("COVEX_UNITS").is_ok() {
                let e = match x { In::Cov(_, _, _, e, _) => *e, _ => "" };
                eprintln!("UNITS {} {}", e, vm.used_script_units().0);
            }
        }
    }
    Ok(())
}
thread_local! {
    static LAST: std::cell::RefCell<Option<serde_json::Value>> = const { std::cell::RefCell::new(None) };
}
fn ok(r: Result<(), TxScriptError>, what: &str) {
    assert!(r.is_ok(), "{what} should pass: {:?}", r.err());
    let Ok(dir) = std::env::var("COVEX_FIXTURES") else { return };
    if let Some(mut v) = LAST.with(|l| l.borrow_mut().take()) {
        std::fs::create_dir_all(&dir).unwrap();
        let name: String = what.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).collect();
        v["name"] = serde_json::Value::String(what.to_string());
        std::fs::write(format!("{dir}/kas_{name}.json"), serde_json::to_string_pretty(&v).unwrap()).unwrap();
    }
}
fn refused(r: Result<(), TxScriptError>, what: &str) {
    LAST.with(|l| l.borrow_mut().take());
    assert!(r.is_err(), "{what} must be refused");
}
fn cid() -> Hash {
    Hash::from_bytes([0xc0; 32])
}
fn value_of(s: &ES) -> u64 {
    (s.th + s.tb) as u64 * UNIT + RESERVE
}

// ---------- deposit ----------
fn deposit_args(f: &Fam, side: i64, amount: i64, owner: &[u8]) -> Vec<ArtifactValue> {
    vec![
        ArtifactValue::Int(side),
        ArtifactValue::Int(amount),
        ArtifactValue::Bytes(owner.to_vec()),
        ArtifactValue::Bytes(f.rc_tpl.prefix.clone()),
        ArtifactValue::Bytes(f.rc_tpl.suffix.clone()),
    ]
}
fn after_deposit(s: &ES, side: i64, amount: i64) -> ES {
    let mut n = s.clone();
    if side == 0 {
        n.th += amount;
        n.nh += 1;
    } else {
        n.tb += amount;
        n.nb += 1;
    }
    n
}
fn deposit(f: &Fam, s: &ES, side: i64, amount: i64, owner: &[u8]) -> ES {
    let n = after_deposit(s, side, amount);
    let v = value_of(s);
    ok(
        run(
            vec![In::Cov(f.ev(s), v, cid(), "deposit", deposit_args(f, side, amount, owner)), In::Wallet(owner.to_vec(), 10_000 * UNIT)],
            vec![cov_out(&f.ev(&n), cid(), 0, v + amount as u64 * UNIT), cov_out(&f.rc(side, amount, owner), cid(), 0, RECEIPT)],
            0,
        ),
        "deposit",
    );
    n
}

#[test]
fn deposits() {
    let (_, opk) = key(9);
    let f = Fam::new(test_cfg(&opk));
    let (_, alice) = key(1);
    let (_, bob) = key(2);
    let s0 = es0();
    let s1 = deposit(&f, &s0, 0, 300, &alice);
    let s2 = deposit(&f, &s1, 1, 200, &bob);
    assert_eq!(s2, ES { phase: 0, th: 300, tb: 200, nh: 1, nb: 1, claimed: 0, ps: -1, pts: 0 });

    let v = value_of(&s2);
    let try_dep = |side: i64, amount: i64, arg_owner: &[u8], st: ES, sv: u64, rc_side: i64, rc_amount: i64, rc_owner: &[u8], rv: u64, extra: bool| {
        let mut outs = vec![cov_out(&f.ev(&st), cid(), 0, sv), cov_out(&f.rc(rc_side, rc_amount, rc_owner), cid(), 0, rv)];
        if extra {
            outs.push(cov_out(&f.rc(rc_side, rc_amount, rc_owner), cid(), 0, rv));
        }
        run(
            vec![In::Cov(f.ev(&s2), v, cid(), "deposit", deposit_args(&f, side, amount, arg_owner)), In::Wallet(alice.clone(), 10_000 * UNIT)],
            outs,
            0,
        )
    };
    let good = after_deposit(&s2, 0, 150);
    ok(try_dep(0, 150, &alice, good.clone(), v + 150 * UNIT, 0, 150, &alice, RECEIPT, false), "deposit 1.5 KAS");
    refused(try_dep(0, 150, &alice, good.clone(), v + 150 * UNIT - 1, 0, 150, &alice, RECEIPT, false), "state coin 1 sompi short");
    refused(try_dep(0, 150, &alice, good.clone(), v + 150 * UNIT, 0, 150, &alice, RECEIPT - 1, false), "receipt 1 sompi short");
    refused(try_dep(0, 150, &alice, good.clone(), v + 150 * UNIT, 0, 150, &bob, RECEIPT, false), "receipt to another owner");
    refused(try_dep(0, 150, &alice, good.clone(), v + 150 * UNIT, 1, 150, &alice, RECEIPT, false), "receipt for the other side");
    refused(try_dep(0, 150, &alice, good.clone(), v + 150 * UNIT, 0, 151, &alice, RECEIPT, false), "receipt for a larger amount");
    refused(try_dep(0, 150, &alice, good.clone(), v + 150 * UNIT, 0, 150, &alice, RECEIPT, true), "two receipts for one deposit");
    let wrong_side = after_deposit(&s2, 1, 150);
    refused(try_dep(0, 150, &alice, wrong_side, v + 150 * UNIT, 0, 150, &alice, RECEIPT, false), "total added to the other side");
    let mut no_count = good.clone();
    no_count.nh -= 1;
    refused(try_dep(0, 150, &alice, no_count, v + 150 * UNIT, 0, 150, &alice, RECEIPT, false), "deposit count not raised");
    refused(try_dep(0, 99, &alice, after_deposit(&s2, 0, 99), v + 99 * UNIT, 0, 99, &alice, RECEIPT, false), "below 1 KAS");
    refused(try_dep(2, 150, &alice, after_deposit(&s2, 1, 150), v + 150 * UNIT, 2, 150, &alice, RECEIPT, false), "side 2");
    refused(try_dep(0, -150, &alice, after_deposit(&s2, 0, -150), v - 150 * UNIT, 0, -150, &alice, RECEIPT, false), "negative amount");

    // A forged receipt template (e.g. one bound to another event) is refused.
    let other = Fam::new(Cfg { threshold: 4_000_000, ..test_cfg(&opk) });
    refused(
        run(
            vec![In::Cov(f.ev(&s2), v, cid(), "deposit", vec![
                ArtifactValue::Int(0), ArtifactValue::Int(150), ArtifactValue::Bytes(alice.clone()),
                ArtifactValue::Bytes(other.rc_tpl.prefix.clone()), ArtifactValue::Bytes(other.rc_tpl.suffix.clone()),
            ])],
            vec![cov_out(&f.ev(&good), cid(), 0, v + 150 * UNIT), cov_out(&other.rc(0, 150, &alice), cid(), 0, RECEIPT)],
            0,
        ),
        "receipt of another template",
    );
    // A genesis state whose totals exceed its value cannot take deposits.
    let fake = ES { th: 1000, ..s2.clone() };
    refused(
        run(
            vec![In::Cov(f.ev(&fake), v, cid(), "deposit", deposit_args(&f, 0, 150, &alice))],
            vec![cov_out(&f.ev(&after_deposit(&fake, 0, 150)), cid(), 0, v + 150 * UNIT), cov_out(&f.rc(0, 150, &alice), cid(), 0, RECEIPT)],
            0,
        ),
        "deposit into a state coin with fake totals",
    );
    // No deposits once closed.
    let closed = ES { phase: 1, ..s2.clone() };
    refused(
        run(
            vec![In::Cov(f.ev(&closed), v, cid(), "deposit", deposit_args(&f, 0, 150, &alice))],
            vec![cov_out(&f.ev(&good), cid(), 0, v + 150 * UNIT), cov_out(&f.rc(0, 150, &alice), cid(), 0, RECEIPT)],
            0,
        ),
        "deposit after close",
    );
}

// ---------- keeper steps ----------
fn step(f: &Fam, s: &ES, entry: &'static str, args: Vec<ArtifactValue>, n: &ES, out_value: u64, lock: u64) -> Result<(), TxScriptError> {
    run(vec![In::Cov(f.ev(s), value_of(s), cid(), entry, args)], vec![cov_out(&f.ev(n), cid(), 0, out_value)], lock)
}
fn round_args(price: &str, conf: &str, ts: &str, round: &str, sig: Vec<u8>) -> Vec<ArtifactValue> {
    vec![
        ArtifactValue::Bytes(price.as_bytes().to_vec()),
        ArtifactValue::Bytes(conf.as_bytes().to_vec()),
        ArtifactValue::Bytes(ts.as_bytes().to_vec()),
        ArtifactValue::Bytes(round.as_bytes().to_vec()),
        ArtifactValue::Bytes(sig),
    ]
}
fn msg(price: &str, conf: &str, ts: &str, round: &str) -> String {
    format!("koracle-price:v2:KAS-USD:{price}:{conf}:{ts}:{round}")
}
fn signed(kp: &Keypair, price: &str, conf: &str, ts: &str, round: &str) -> Vec<ArtifactValue> {
    round_args(price, conf, ts, round, sign_round(kp, &msg(price, conf, ts, round)))
}

#[test]
fn close_finalize_refund_timing() {
    let (_, opk) = key(9);
    let f = Fam::new(test_cfg(&opk));
    let s = ES { th: 300, tb: 200, nh: 1, nb: 1, ..es0() };
    let v = value_of(&s);
    let closed = ES { phase: 1, ..s.clone() };
    ok(step(&f, &s, "close", vec![], &closed, v - FEE_CAP, CLOSE), "close at close DAA with full fee");
    refused(step(&f, &s, "close", vec![], &closed, v, CLOSE - 1), "close 1 DAA early");
    refused(step(&f, &s, "close", vec![], &closed, v - FEE_CAP - 1, CLOSE), "close fee over cap");
    refused(step(&f, &s, "close", vec![], &closed, v + 1, CLOSE), "close output above input");
    refused(step(&f, &s, "close", vec![], &ES { tb: 100, ..closed.clone() }, v, CLOSE), "close changing totals");
    refused(step(&f, &closed, "close", vec![], &closed, v, CLOSE), "close twice");
    let prop = ES { phase: 2, ps: 0, pts: 1_798_761_700, ..closed.clone() };
    refused(step(&f, &prop, "close", vec![], &closed, v, CLOSE), "close wiping a proposal");
    refused(step(&f, &ES { phase: 3, ..prop.clone() }, "close", vec![], &closed, v, CLOSE), "close after final");
    // A keeper step may not create a second covenant output (e.g. a forged receipt).
    let (_, eve) = key(7);
    refused(
        run(
            vec![In::Cov(f.ev(&s), v, cid(), "close", vec![]), In::Wallet(eve.clone(), 10 * RECEIPT)],
            vec![cov_out(&f.ev(&closed), cid(), 0, v), cov_out(&f.rc(0, 100_000, &eve), cid(), 0, RECEIPT)],
            CLOSE,
        ),
        "close minting a receipt",
    );
    // Fee can never eat into deposits.
    let thin = ES { th: 300, tb: 200, nh: 1, nb: 1, ..es0() };
    refused(
        run(vec![In::Cov(f.ev(&thin), 500 * UNIT, cid(), "close", vec![])], vec![cov_out(&f.ev(&ES { phase: 1, ..thin.clone() }), cid(), 0, 500 * UNIT - 1)], CLOSE),
        "fee from deposits when reserve is empty",
    );

    let proposed = ES { phase: 2, ps: 0, pts: 1_798_761_700, ..closed.clone() };
    let fin = ES { phase: 3, ..proposed.clone() };
    ok(step(&f, &proposed, "finalize", vec![], &fin, v, FINAL), "finalize at final DAA");
    refused(step(&f, &proposed, "finalize", vec![], &fin, v, FINAL - 1), "finalize 1 DAA early");
    refused(step(&f, &proposed, "finalize", vec![], &ES { ps: 1, ..fin.clone() }, v, FINAL), "finalize flipping the side");
    refused(step(&f, &closed, "finalize", vec![], &ES { phase: 3, ..closed.clone() }, v, FINAL), "finalize without a proposal");

    let refund = ES { phase: 4, ..closed.clone() };
    ok(step(&f, &closed, "to_refund", vec![], &refund, v, REFUND), "refund opens at refund DAA");
    ok(step(&f, &s, "to_refund", vec![], &ES { phase: 4, ..s.clone() }, v, REFUND), "refund opens even if nobody closed");
    refused(step(&f, &closed, "to_refund", vec![], &refund, v, REFUND - 1), "refund 1 DAA early");
    refused(step(&f, &proposed, "to_refund", vec![], &ES { phase: 4, ps: -1, pts: 0, ..proposed.clone() }, v, REFUND), "refund after a proposal");
    refused(step(&f, &fin, "to_refund", vec![], &ES { phase: 4, ps: -1, pts: 0, ..fin.clone() }, v, REFUND), "refund after final");
}

#[test]
fn koracle_test_vector() {
    assert_eq!(hexe(digest(VEC_MSG)), "ec422bade34b9a05cc7e923fa9bbf9b1a6fcea8d3f73fc750dd79f14e6c198f9");
    let sig = hexd(VEC_SIG).unwrap();
    let ts = 1_795_446_605i64;
    // Live Koracle key, event window placed around the test vector round time.
    let f = Fam::new(oracle_cfg(5_000_000, ts - 100));
    let closed = ES { phase: 1, th: 300, tb: 200, nh: 1, nb: 1, ..es0() };
    let v = value_of(&closed);
    let below = ES { phase: 2, ps: 1, pts: ts, ..closed.clone() };
    let args = |p: &str, c: &str, t: &str, r: &str| round_args(p, c, t, r, sig.clone());
    ok(step(&f, &closed, "propose", args("2822000", "2943", "1795446605", "4296"), &below, v, 0), "real Koracle round, $0.02822 is below");
    refused(step(&f, &closed, "propose", args("2822000", "2943", "1795446605", "4296"), &ES { ps: 0, ..below.clone() }, v, 0), "real round recorded as the other side");
    refused(step(&f, &closed, "propose", args("2822001", "2943", "1795446605", "4296"), &below, v, 0), "price changed by one digit");
    refused(step(&f, &closed, "propose", args("5822000", "2943", "1795446605", "4296"), &ES { ps: 0, ..below.clone() }, v, 0), "price raised above threshold");
    refused(step(&f, &closed, "propose", args("2822000", "2943", "1795446606", "4296"), &ES { pts: ts + 1, ..below.clone() }, v, 0), "round time changed");
    refused(step(&f, &closed, "propose", args("02822000", "2943", "1795446605", "4296"), &below, v, 0), "leading zero");
    let mut bad = sig.clone();
    bad[63] ^= 1;
    refused(step(&f, &closed, "propose", round_args("2822000", "2943", "1795446605", "4296", bad), &below, v, 0), "signature changed");
    // Same round, event for another key.
    let (_, other) = key(9);
    let g = Fam::new(Cfg { oracle: other, ..oracle_cfg(5_000_000, ts - 100) });
    refused(step(&g, &closed, "propose", args("2822000", "2943", "1795446605", "4296"), &below, v, 0), "round from a key the event does not name");
    // Same round, outside the window.
    let late = Fam::new(oracle_cfg(5_000_000, ts - 601));
    refused(step(&late, &closed, "propose", args("2822000", "2943", "1795446605", "4296"), &below, v, 0), "round after the window");
    let early = Fam::new(oracle_cfg(5_000_000, ts + 1));
    refused(step(&early, &closed, "propose", args("2822000", "2943", "1795446605", "4296"), &below, v, 0), "round before the resolve time");
    // Threshold boundary with the same signed price.
    let at = Fam::new(oracle_cfg(2_822_000, ts - 100));
    ok(step(&at, &closed, "propose", args("2822000", "2943", "1795446605", "4296"), &ES { ps: 0, ..below.clone() }, v, 0), "price equal to threshold counts as at or above");
    ok(step(&f, &ES { phase: 0, ..closed.clone() }, "propose", args("2822000", "2943", "1795446605", "4296"), &below, v, 0), "propose while still open stops deposits");
}

#[test]
fn proposals_and_challenges() {
    let (okp, opk) = key(9);
    let f = Fam::new(test_cfg(&opk));
    let t = 1_798_761_600i64;
    let closed = ES { phase: 1, th: 300, tb: 200, nh: 1, nb: 1, ..es0() };
    let v = value_of(&closed);
    let p1 = ES { phase: 2, ps: 0, pts: t + 300, ..closed.clone() };
    let t300 = (t + 300).to_string();
    ok(step(&f, &closed, "propose", signed(&okp, "6000000", "100", &t300, "77"), &p1, v - FEE_CAP, 0), "propose $0.06 (at or above)");
    let t100 = (t + 100).to_string();
    let p2 = ES { ps: 1, pts: t + 100, ..p1.clone() };
    ok(step(&f, &p1, "propose", signed(&okp, "4999999", "100", &t100, "75"), &p2, v - FEE_CAP, 0), "earlier round replaces");
    refused(step(&f, &p2, "propose", signed(&okp, "6000000", "100", &t300, "77"), &p1, v, 0), "later round cannot replace");
    refused(step(&f, &p2, "propose", signed(&okp, "6000000", "100", &t100, "76"), &ES { ps: 0, ..p2.clone() }, v, 0), "same time round cannot replace");
    let t0 = t.to_string();
    ok(step(&f, &p2, "propose", signed(&okp, "5000000", "1", &t0, "74"), &ES { ps: 0, pts: t, ..p2.clone() }, v, 0), "round exactly at resolve time, exactly $0.05");
    let t600 = (t + 600).to_string();
    ok(step(&f, &closed, "propose", signed(&okp, "1", "0", &t600, "0"), &ES { phase: 2, ps: 1, pts: t + 600, ..closed.clone() }, v, 0), "round at window end");
    let t601 = (t + 601).to_string();
    refused(step(&f, &closed, "propose", signed(&okp, "1", "0", &t601, "0"), &ES { phase: 2, ps: 1, pts: t + 601, ..closed.clone() }, v, 0), "round 1 s after window");
    let tm1 = (t - 1).to_string();
    refused(step(&f, &closed, "propose", signed(&okp, "1", "0", &tm1, "0"), &ES { phase: 2, ps: 1, pts: t - 1, ..closed.clone() }, v, 0), "round 1 s before resolve");
    // Field shift: a ':' inside a field is refused even with a valid signature on the bytes.
    let shifted = signed(&okp, "6000000:1", "100", &t300, "77");
    refused(step(&f, &closed, "propose", shifted, &p1, v, 0), "colon inside a field");
    refused(step(&f, &closed, "propose", signed(&okp, "", "100", &t300, "77"), &ES { ps: 1, ..p1.clone() }, v, 0), "empty price");
    refused(step(&f, &closed, "propose", signed(&okp, "6000000", "", &t300, "77"), &p1, v, 0), "empty conf");
    refused(step(&f, &closed, "propose", signed(&okp, "06000000", "100", &t300, "77"), &p1, v, 0), "leading zero price");
    ok(step(&f, &closed, "propose", signed(&okp, "0", "0", &t300, "0"), &ES { ps: 1, ..p1.clone() }, v, 0), "price 0, single zero digits allowed");
    ok(step(&f, &closed, "propose", signed(&okp, "600000000000", "100", &t300, "77"), &p1, v, 0), "12 digit price");
    refused(step(&f, &closed, "propose", signed(&okp, "60a0000", "100", &t300, "77"), &p1, v, 0), "non digit");
    refused(step(&f, &closed, "propose", signed(&okp, "6000000000000", "100", &t300, "77"), &p1, v, 0), "13 digit price");
    // A signature for a different symbol.
    let eth = format!("koracle-price:v2:ETH-USD:6000000:100:{t300}:77");
    let eth_sig = sign_round(&okp, &eth);
    refused(step(&f, &closed, "propose", round_args("6000000", "100", &t300, "77", eth_sig), &p1, v, 0), "ETH-USD round");
    // After final, no more proposals.
    let fin = ES { phase: 3, ..p2.clone() };
    refused(step(&f, &fin, "propose", signed(&okp, "6000000", "100", &t0, "74"), &ES { phase: 2, ps: 0, pts: t, ..fin.clone() }, v, 0), "propose after final");
    let rf = ES { phase: 4, ps: -1, pts: 0, ..closed.clone() };
    refused(step(&f, &rf, "propose", signed(&okp, "6000000", "100", &t0, "74"), &ES { phase: 2, ps: 0, pts: t, ..rf.clone() }, v, 0), "propose after refund opened");
    // Wrong key.
    let (mkp, _) = key(10);
    refused(step(&f, &closed, "propose", signed(&mkp, "6000000", "100", &t300, "77"), &p1, v, 0), "round signed by another key");
}

// ---------- payouts ----------
fn pay(f: &Fam, s: &ES, r: (i64, i64, &[u8]), owner_out: (&[u8], u64), succ: Option<(ES, u64)>, state_value: u64) -> Result<(), TxScriptError> {
    let rc = f.rc(r.0, r.1, r.2);
    let mut outs = vec![];
    if let Some((n, nv)) = succ {
        outs.push(cov_out(&f.ev(&n), cid(), 0, nv));
    }
    outs.push(plain_out(owner_out.0, owner_out.1));
    run(
        vec![
            In::Cov(f.ev(s), state_value, cid(), "pay", vec![ArtifactValue::Int(f.rc_tpl.prefix.len() as i64), ArtifactValue::Int(f.rc_tpl.suffix.len() as i64)]),
            In::Cov(rc, RECEIPT, cid(), "claim", vec![ArtifactValue::Int(f.ev_tpl.prefix.len() as i64), ArtifactValue::Int(f.ev_tpl.suffix.len() as i64)]),
        ],
        outs,
        0,
    )
}
/// Claims every receipt in order with exact amounts, checks totals, returns owner amounts.
fn settle(f: &Fam, s: &ES, receipts: &[(i64, i64, Vec<u8>)], expect_units: &[i64], start_value: u64) -> Vec<u64> {
    let mut st = s.clone();
    let mut v = start_value;
    let mut got = vec![];
    for (i, (side, amt, owner)) in receipts.iter().enumerate() {
        let owed = expect_units[i] as u64 * UNIT;
        if i + 1 < receipts.len() {
            let n = ES { claimed: st.claimed + 1, ..st.clone() };
            // fee 0 and fee at cap both fine; exactly owed from the state coin.
            ok(pay(f, &st, (*side, *amt, owner), (owner, owed + RECEIPT - FEE_CAP), Some((n.clone(), v - owed)), v), "claim");
            refused(pay(f, &st, (*side, *amt, owner), (owner, owed + RECEIPT - FEE_CAP - 1), Some((n.clone(), v - owed)), v), "claim fee over cap");
            refused(pay(f, &st, (*side, *amt, owner), (owner, owed + RECEIPT), Some((n.clone(), v - owed - 1)), v), "state coin pays 1 sompi more");
            refused(pay(f, &st, (*side, *amt, owner), (owner, owed + RECEIPT), Some((n.clone(), v - owed + UNIT)), v), "owner paid 0.01 KAS less from state");
            let (_, mallory) = key(66);
            refused(pay(f, &st, (*side, *amt, owner), (&mallory, owed + RECEIPT), Some((n.clone(), v - owed)), v), "claim paid to someone else");
            refused(pay(f, &st, (*side, *amt, owner), (owner, owed + RECEIPT), Some((st.clone(), v - owed)), v), "claim count not raised");
            refused(pay(f, &st, (*side, *amt, owner), (owner, v + RECEIPT), None, v), "early claim ending the coin");
            v -= owed;
            st = n;
            got.push(owed);
        } else {
            ok(pay(f, &st, (*side, *amt, owner), (owner, v + RECEIPT - FEE_CAP), None, v), "last claim takes remainder and reserve");
            refused(pay(f, &st, (*side, *amt, owner), (owner, v + RECEIPT - FEE_CAP - 1), None, v), "last claim short");
            let n = ES { claimed: st.claimed + 1, ..st.clone() };
            refused(pay(f, &st, (*side, *amt, owner), (owner, owed + RECEIPT), Some((n, v - owed)), v), "last claim keeping the coin alive");
            got.push(v);
            // A receipt claimed again (copy with the same state) after everything is paid.
            let done = ES { claimed: st.claimed + 1, ..st.clone() };
            refused(pay(f, &done, (*side, *amt, owner), (owner, RECEIPT), None, 0), "claim after all receipts");
        }
    }
    got
}

#[test]
fn mode_a_payouts_exact() {
    let (_, opk) = key(9);
    let f = Fam::new(test_cfg(&opk));
    let (_, a1) = key(1);
    let (_, a2) = key(2);
    let (_, b1) = key(3);
    // H: 3 KAS + 1 KAS, B: 2 KAS; H is right. T_w=400, T_o=200, Kr=50, P=150.
    // a1: 300 + floor(300*150/400)=412, a2: 100 + floor(100*150/400)=137, b1: floor(200*0.25)=50; 1 unit rounding left.
    let fin = ES { phase: 3, th: 400, tb: 200, nh: 2, nb: 1, claimed: 0, ps: 0, pts: 1_798_761_700 };
    let v = value_of(&fin);
    let got = settle(&f, &fin, &[(0, 300, a1.clone()), (1, 200, b1.clone()), (0, 100, a2.clone())], &[412, 50, 137], v);
    assert_eq!(got[0], 412 * UNIT);
    assert_eq!(got[1], 50 * UNIT);
    assert_eq!(got[2], 137 * UNIT + UNIT + RESERVE, "last claim: own 1.37 KAS, 0.01 KAS rounding, 2 KAS reserve");

    // B is right on the same deposits: T_w=200, T_o=400, Kr=100, P=300. b1: 200+300=500, a1: 75, a2: 25.
    let finb = ES { ps: 1, ..fin.clone() };
    let got = settle(&f, &finb, &[(0, 300, a1.clone()), (0, 100, a2.clone()), (1, 200, b1.clone())], &[75, 25, 500], v);
    assert_eq!(got, vec![75 * UNIT, 25 * UNIT, 500 * UNIT + RESERVE]);

    // Right side empty: everyone gets their deposit back.
    let empty = ES { phase: 3, th: 0, tb: 500, nh: 0, nb: 2, claimed: 0, ps: 0, pts: 1 };
    let got = settle(&f, &empty, &[(1, 300, b1.clone()), (1, 200, a1.clone())], &[300, 200], value_of(&empty));
    assert_eq!(got, vec![300 * UNIT, 200 * UNIT + RESERVE]);

    // Refund: deposits back.
    let refund = ES { phase: 4, th: 400, tb: 200, nh: 2, nb: 1, claimed: 0, ps: -1, pts: 0 };
    let got = settle(&f, &refund, &[(0, 300, a1.clone()), (0, 100, a2.clone()), (1, 200, b1.clone())], &[300, 100, 200], v);
    assert_eq!(got, vec![300 * UNIT, 100 * UNIT, 200 * UNIT + RESERVE]);

    // 10 million KAS on each side: no overflow, exact.
    let big = ES { phase: 3, th: 1_000_000_000, tb: 1_000_000_000, nh: 1, nb: 2, claimed: 0, ps: 0, pts: 1 };
    // w: 1e9 + floor(1e9*7.5e8/1e9)=1.75e9; losers 6e8,4e8 -> 1.5e8, 1e8.
    let got = settle(&f, &big, &[(1, 600_000_000, b1.clone()), (1, 400_000_000, a2.clone()), (0, 1_000_000_000, a1.clone())], &[150_000_000, 100_000_000, 1_750_000_000], value_of(&big));
    assert_eq!(got[2], 1_750_000_000 * UNIT + RESERVE);
}

#[test]
fn receipt_attacks() {
    let (_, opk) = key(9);
    let f = Fam::new(test_cfg(&opk));
    let (_, a1) = key(1);
    let (_, b1) = key(2);
    let fin = ES { phase: 3, th: 300, tb: 200, nh: 1, nb: 1, claimed: 0, ps: 0, pts: 1 };
    let v = value_of(&fin);
    let n = ES { claimed: 1, ..fin.clone() };
    // a1 wins 300 + 150 = 450.
    ok(pay(&f, &fin, (0, 300, &a1), (&a1, 450 * UNIT + RECEIPT), Some((n.clone(), v - 450 * UNIT)), v), "honest claim");
    // Loser's receipt dressed as a winner: different receipt script than any deposit made.
    ok(pay(&f, &fin, (1, 200, &b1), (&b1, 50 * UNIT + RECEIPT), Some((n.clone(), v - 50 * UNIT)), v), "loser claim");
    refused(pay(&f, &fin, (1, 200, &b1), (&b1, 250 * UNIT + RECEIPT), Some((n.clone(), v - 250 * UNIT)), v), "loser claiming winner share");

    let pay_args = || vec![ArtifactValue::Int(f.rc_tpl.prefix.len() as i64), ArtifactValue::Int(f.rc_tpl.suffix.len() as i64)];
    let claim_args = || vec![ArtifactValue::Int(f.ev_tpl.prefix.len() as i64), ArtifactValue::Int(f.ev_tpl.suffix.len() as i64)];
    // Receipt from another covenant id (forged outside the event).
    let other = Hash::from_bytes([0xee; 32]);
    refused(
        run(
            vec![In::Cov(f.ev(&fin), v, cid(), "pay", pay_args()), In::Cov(f.rc(0, 300, &a1), RECEIPT, other, "claim", claim_args())],
            vec![cov_out(&f.ev(&n), cid(), 0, v - 450 * UNIT), plain_out(&a1, 450 * UNIT + RECEIPT)],
            0,
        ),
        "receipt from another covenant id",
    );
    // Receipt with another template under the same id (e.g. for another event).
    let g = Fam::new(Cfg { keep: 0, ..test_cfg(&opk) });
    refused(
        run(
            vec![In::Cov(f.ev(&fin), v, cid(), "pay", pay_args()), In::Cov(g.rc(0, 300, &a1), RECEIPT, cid(), "claim", vec![ArtifactValue::Int(g.ev_tpl.prefix.len() as i64), ArtifactValue::Int(g.ev_tpl.suffix.len() as i64)])],
            vec![cov_out(&f.ev(&n), cid(), 0, v - 450 * UNIT), plain_out(&a1, 450 * UNIT + RECEIPT)],
            0,
        ),
        "receipt of a foreign template",
    );
    // Receipt alone, or two receipts without the state coin.
    refused(run(vec![In::Cov(f.rc(0, 300, &a1), RECEIPT, cid(), "claim", claim_args())], vec![plain_out(&a1, RECEIPT)], 0), "receipt spent alone");
    refused(
        run(
            vec![In::Cov(f.rc(0, 300, &a1), RECEIPT, cid(), "claim", claim_args()), In::Cov(f.rc(1, 200, &b1), RECEIPT, cid(), "claim", claim_args())],
            vec![plain_out(&a1, RECEIPT), plain_out(&b1, RECEIPT)],
            0,
        ),
        "two receipts without the state coin",
    );
    // Two receipts with the state coin in one transaction.
    refused(
        run(
            vec![
                In::Cov(f.ev(&fin), v, cid(), "pay", pay_args()),
                In::Cov(f.rc(0, 300, &a1), RECEIPT, cid(), "claim", claim_args()),
                In::Cov(f.rc(1, 200, &b1), RECEIPT, cid(), "claim", claim_args()),
            ],
            vec![cov_out(&f.ev(&n), cid(), 0, v - 450 * UNIT), plain_out(&a1, 450 * UNIT + RECEIPT), plain_out(&b1, RECEIPT)],
            0,
        ),
        "two receipts in one claim",
    );
    // Claims before the result is final.
    for ph in [0, 1, 2] {
        let s = ES { phase: ph, ..fin.clone() };
        refused(pay(&f, &s, (0, 300, &a1), (&a1, 450 * UNIT + RECEIPT), Some((ES { claimed: 1, ..s.clone() }, v - 450 * UNIT)), v), "claim before final");
        refused(pay(&f, &s, (0, 300, &a1), (&a1, 300 * UNIT + RECEIPT), Some((ES { claimed: 1, ..s.clone() }, v - 300 * UNIT)), v), "deposit back before final");
    }
    // Receipt trying to recreate itself (copy) while claiming.
    refused(
        run(
            vec![In::Cov(f.ev(&fin), v, cid(), "pay", pay_args()), In::Cov(f.rc(0, 300, &a1), RECEIPT, cid(), "claim", claim_args())],
            vec![
                cov_out(&f.ev(&n), cid(), 0, v - 450 * UNIT),
                plain_out(&a1, 450 * UNIT + RECEIPT),
                TransactionOutput { value: RECEIPT, script_public_key: pay_to_script_hash_script(&common::bytecode(&f.rc(0, 300, &a1))), covenant: Some(CovenantBinding { authorizing_input: 1, covenant_id: cid() }) },
            ],
            0,
        ),
        "receipt copying itself",
    );
    // The state coin may not mint an extra receipt while paying.
    let (_, eve) = key(7);
    refused(
        run(
            vec![In::Cov(f.ev(&fin), v, cid(), "pay", pay_args()), In::Cov(f.rc(0, 300, &a1), RECEIPT, cid(), "claim", claim_args()), In::Wallet(eve.clone(), 10 * RECEIPT)],
            vec![
                cov_out(&f.ev(&n), cid(), 0, v - 450 * UNIT),
                plain_out(&a1, 450 * UNIT + RECEIPT),
                cov_out(&f.rc(0, 100_000, &eve), cid(), 0, RECEIPT),
            ],
            0,
        ),
        "pay minting a receipt",
    );
    // Last claim: no covenant output, and only to the receipt owner.
    let last = ES { claimed: 1, ..fin.clone() };
    let lv = v - 450 * UNIT;
    ok(pay(&f, &last, (1, 200, &b1), (&b1, lv + RECEIPT), None, lv), "last claim");
    refused(pay(&f, &last, (1, 200, &b1), (&eve, lv + RECEIPT), None, lv), "last claim paid to someone else");
    refused(
        run(
            vec![In::Cov(f.ev(&last), lv, cid(), "pay", pay_args()), In::Cov(f.rc(1, 200, &b1), RECEIPT, cid(), "claim", claim_args()), In::Wallet(eve.clone(), 10 * RECEIPT)],
            vec![plain_out(&b1, lv + RECEIPT), cov_out(&f.rc(0, 100_000, &eve), cid(), 0, RECEIPT)],
            0,
        ),
        "last claim minting a receipt",
    );
    // State coin at input 1, receipt at input 0.
    refused(
        run(
            vec![In::Cov(f.rc(0, 300, &a1), RECEIPT, cid(), "claim", claim_args()), In::Cov(f.ev(&fin), v, cid(), "pay", pay_args())],
            vec![cov_out(&f.ev(&n), cid(), 1, v - 450 * UNIT), plain_out(&a1, 450 * UNIT + RECEIPT)],
            0,
        ),
        "swapped input order",
    );
}

#[test]
fn size_report() {
    let (_, opk) = key(9);
    let f = Fam::new(test_cfg(&opk));
    let ev = f.ev(&es0());
    let rc = f.rc(0, 100, &[1u8; 32]);
    println!("price_event {} bytes, price_receipt {} bytes", common::bytecode(&ev).len(), common::bytecode(&rc).len());
}

/// Writes ctor JSON and expected script hex for the pinned silverc cross check
/// (set COVEX_EXPORT to a directory). Uses the live Koracle key and design constants.
#[test]
fn export_for_silverc() {
    let Ok(out) = std::env::var("COVEX_EXPORT") else { return };
    std::fs::create_dir_all(&out).unwrap();
    let f = Fam::new(oracle_cfg(5_000_000, 1_798_761_600));
    let ev_ctor = event_ctor(&f.cfg, f.rc_tpl.hash.as_bytes().as_slice(), &es0());
    let (_, owner) = key(1);
    let rc_ctor_v = rc_ctor(f.ev_tpl.hash.as_bytes().as_slice(), 0, 100, &owner);
    for (name, file, ctor) in [("price_event", "price_event.sil", ev_ctor), ("price_receipt", "price_receipt.sil", rc_ctor_v)] {
        let art = compile(src(file), &ctor);
        std::fs::write(format!("{out}/{name}.ctor.json"), serde_json::to_string_pretty(&ctor).unwrap()).unwrap();
        std::fs::write(format!("{out}/{name}.src"), file).unwrap();
        std::fs::write(format!("{out}/{name}.hex"), hexe(common::bytecode(&art))).unwrap();
    }
}

/// KX3: 10,000 deposits with uneven amounts at up to 1e7 KAS totals. The pure formula is
/// checked for every receipt (sum of payouts + rounding remainder == deposits), and the
/// script is run for a sample of claims from the exact intermediate state, including the last.
#[test]
fn ten_thousand_deposits() {
    let (_, opk) = key(9);
    let f = Fam::new(test_cfg(&opk));
    let mut seed: u64 = 0x5eed;
    let mut rnd = || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    let mut deps = vec![];
    for i in 0..10_000 {
        let side = (rnd() % 3 == 0) as i64; // about 1/3 on side 1
        let amount = if i == 0 { 400_000_000 } else { 100 + (rnd() % 100_000) as i64 };
        deps.push((side, amount));
    }
    let th: i64 = deps.iter().filter(|d| d.0 == 0).map(|d| d.1).sum();
    let tb: i64 = deps.iter().filter(|d| d.0 == 1).map(|d| d.1).sum();
    let nh = deps.iter().filter(|d| d.0 == 0).count() as i64;
    let nb = deps.len() as i64 - nh;
    for ps in [0i64, 1] {
        let (tw, to) = if ps == 0 { (th, tb) } else { (tb, th) };
        let shared = to - (to * 2500) / 10000;
        let owed: Vec<i64> = deps
            .iter()
            .map(|&(s, a)| if s == ps { a + (a as i128 * shared as i128 / tw as i128) as i64 } else { (a * 2500) / 10000 })
            .collect();
        let sum: i64 = owed.iter().sum();
        let d = th + tb;
        assert!(sum <= d && d - sum < deps.len() as i64, "rounding remainder below one unit per receipt");
        // Script runs: sample claims from the exact intermediate state.
        let fin = ES { phase: 3, th, tb, nh, nb, claimed: 0, ps, pts: 1 };
        let mut v = value_of(&fin);
        let mut paid = vec![0u64; deps.len()];
        for (k, &(side, amount)) in deps.iter().enumerate() {
            let o = owed[k] as u64 * UNIT;
            let st = ES { claimed: k as i64, ..fin.clone() };
            if k % 997 == 0 || k == 0 {
                let (_, who) = key((k % 200) as u8 + 20);
                let n = ES { claimed: k as i64 + 1, ..fin.clone() };
                ok(pay(&f, &st, (side, amount, &who), (&who, o + RECEIPT), Some((n.clone(), v - o)), v), "sampled claim");
                refused(pay(&f, &st, (side, amount, &who), (&who, o + RECEIPT), Some((n, v - o - UNIT)), v), "sampled claim overpaid");
            }
            if k + 1 == deps.len() {
                let (_, who) = key(250);
                ok(pay(&f, &st, (side, amount, &who), (&who, v + RECEIPT), None, v), "last of 10,000 claims");
                paid[k] = v;
            } else {
                paid[k] = o;
                v -= o;
            }
        }
        let total: u64 = paid.iter().sum();
        assert_eq!(total, d as u64 * UNIT + RESERVE, "everything paid out, nothing stuck");
    }
}
