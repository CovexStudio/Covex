//! Local engine accept of one amount-state continuation.
//!
//! silverc compiles the lineage source. The spend reveals that program as the
//! P2SH redeem, checks the amount state, and requires the next output to carry
//! the same program with the next amount. Nothing is broadcast. The website
//! fund stays closed.

use std::fs;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use kaspa_consensus_core::hashing::sighash::SigHashReusedValuesUnsync;
use kaspa_consensus_core::tx::{
    CovenantBinding, PopulatedTransaction, Transaction, TransactionId, TransactionInput,
    TransactionOutpoint, TransactionOutput, UtxoEntry,
};
use kaspa_consensus_core::Hash;
use kaspa_txscript::caches::Cache;
use kaspa_txscript::covenants::CovenantsContext;
use kaspa_txscript::engine_context::EngineCtx;
use kaspa_txscript::script_builder::ScriptBuilder;
use kaspa_txscript::{
    TxScriptEngine, pay_to_script_hash_script, pay_to_script_hash_signature_script_with_flags,
};

const SILVERC: &str = "/home/kasparov/.local/bin/silverc";
const SOURCE_JS: &str = include_str!("../../../frontend/src/lib/covenantCatalog.js");
const PAY_TAG: [u8; 4] = [0x24, 0x9d, 0x2e, 0xbf];
const SIBLING_TAG: [u8; 4] = [0xe8, 0x4d, 0xb6, 0xb0];
const ALONE_TAG: [u8; 4] = [0xbb, 0xff, 0x5f, 0x2b];
const GATE_TAG: [u8; 4] = [0x10, 0x57, 0xce, 0x0e];
const NAMED_TAG: [u8; 4] = [0x53, 0x74, 0x35, 0x3e];
const PAIR_TAG: [u8; 4] = [0xae, 0xe4, 0x8a, 0x09];
const BOUND_TAG: [u8; 4] = [0x4d, 0x38, 0x2b, 0x2c];
const INPUT_TAG: [u8; 4] = [0x0b, 0x04, 0x44, 0x41];
const CONSERVE_TAG: [u8; 4] = [0x3b, 0x7c, 0xa0, 0xba];
const TOUCH_LOCK: [u8; 37] = [
    0x00, 0x00, 0xaa, 0x20, 0xf3, 0x79, 0x05, 0x21, 0xc6, 0x73, 0xf3, 0x93, 0x78, 0x0b, 0xa7, 0xe9, 0x61, 0x6b,
    0x45, 0xf5, 0x93, 0x05, 0x5d, 0x95, 0xd5, 0xd7, 0x65, 0xb8, 0xed, 0xf3, 0x84, 0x9f, 0x5b, 0x2a, 0xe6, 0xb4,
    0x87,
];
const AMOUNT_LOCK: [u8; 37] = [
    0x00, 0x00, 0xaa, 0x20, 0xbe, 0x1d, 0x55, 0x9d, 0x79, 0xf2, 0xdf, 0x90, 0x40, 0x59, 0x70, 0x55, 0x37, 0x3c,
    0x1c, 0xe8, 0xa7, 0x0f, 0x0e, 0x2a, 0xd7, 0x21, 0xd2, 0x98, 0x5b, 0x36, 0xb6, 0x0f, 0x73, 0x2c, 0xe6, 0xdb,
    0x87,
];
const STATE_AT: usize = 1;
const STATE_LEN: usize = 9;
const AMOUNT: i64 = 1_000;

fn lineage_source() -> String {
    let start = SOURCE_JS
        .find("export const LINEAGE_SOURCE = `")
        .expect("lineage source marker")
        + "export const LINEAGE_SOURCE = `".len();
    let rest = &SOURCE_JS[start..];
    let end = rest.find("`;").expect("lineage source end");
    rest[..end].to_string()
}

fn compile_redeem() -> Vec<u8> {
    compile_named(
        &lineage_source(),
        "CovenantId.sil",
        r#"[{"kind":"int","value":4,"data":4},{"kind":"int","value":4,"data":4},{"kind":"int","value":1000,"data":1000}]"#,
        "CovenantId",
    )
}

fn compile_sibling() -> Vec<u8> {
    let source = sibling_source();
    compile_named(
        &source,
        "Sibling.sil",
        r#"[{"kind":"int","value":1,"data":1}]"#,
        "Sibling",
    )
}

fn tag_only(tag: &[u8; 4]) -> Vec<u8> {
    let flags = super::post_toccata_flags();
    let mut sb = ScriptBuilder::with_flags(flags);
    sb.add_data(tag).expect("tag");
    sb.drain()
}

fn with_amount(redeem: &[u8], amount: i64) -> Vec<u8> {
    let mut next = redeem.to_vec();
    let encoded = amount.to_le_bytes();
    next[STATE_AT] = 8;
    next[STATE_AT + 1..STATE_AT + 1 + 8].copy_from_slice(&encoded);
    assert_eq!(STATE_LEN, 9);
    next
}

fn sibling_source() -> String {
    source_between("export const SIBLING_SOURCE = `")
}

fn gate_source() -> String {
    source_between("export const GATE_SOURCE = `")
}

fn source_between(marker: &str) -> String {
    let start = SOURCE_JS.find(marker).expect("source marker") + marker.len();
    let rest = &SOURCE_JS[start..];
    let end = rest.find("`;").expect("source end");
    rest[..end].to_string()
}

fn compile_gate() -> Vec<u8> {
    let source = gate_source();
    compile_named(
        &source,
        "Gate.sil",
        r#"[{"kind":"int","value":1,"data":1}]"#,
        "Gate",
    )
}

fn named_source() -> String {
    source_between("export const NAMED_SOURCE = `")
}

fn compile_named_lock(lock: &[u8]) -> Vec<u8> {
    let list = lock.iter().map(|byte| byte.to_string()).collect::<Vec<_>>().join(",");
    let ctor = format!(r#"[{{"kind":"bytes","value":[{list}],"data":[{list}]}}]"#);
    let source = named_source();
    compile_named(&source, "Named.sil", &ctor, "Named")
}

fn pair_source() -> String {
    source_between("export const PAIR_SOURCE = `")
}

fn output_bound_source() -> String {
    source_between("export const OUTPUT_BOUND_SOURCE = `")
}

fn compile_output_bound() -> Vec<u8> {
    let source = output_bound_source();
    compile_named(
        &source,
        "OutputBound.sil",
        r#"[{"kind":"int","value":4,"data":4}]"#,
        "OutputBound",
    )
}

fn compile_input_bound() -> Vec<u8> {
    let source = source_between("export const INPUT_BOUND_SOURCE = `");
    compile_named(
        &source,
        "InputBound.sil",
        r#"[{"kind":"int","value":4,"data":4}]"#,
        "InputBound",
    )
}

fn compile_conserve() -> Vec<u8> {
    let source = source_between("export const CONSERVE_SOURCE = `");
    compile_named(
        &source,
        "Conserve.sil",
        r#"[{"kind":"int","value":4,"data":4},{"kind":"int","value":4,"data":4}]"#,
        "Conserve",
    )
}

fn hex_of(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

fn tagged_amounts(amounts: &[i64], tag: &[u8; 4]) -> Vec<u8> {
    let mut payload = Vec::new();
    for amount in amounts {
        payload.extend_from_slice(&amount.to_le_bytes());
    }
    let flags = super::post_toccata_flags();
    let mut builder = ScriptBuilder::with_flags(flags);
    builder.add_data(&payload).expect("amounts");
    builder.add_data(tag).expect("tag");
    builder.drain()
}

fn lock_json(lock: &[u8]) -> String {
    let list = lock.iter().map(|byte| byte.to_string()).collect::<Vec<_>>().join(",");
    format!(r#"{{"kind":"bytes","value":[{list}],"data":[{list}]}}"#)
}

fn compile_pair(amount_lock: &[u8], sibling_lock: &[u8]) -> Vec<u8> {
    let ctor = format!("[{},{}]", lock_json(amount_lock), lock_json(sibling_lock));
    let source = pair_source();
    compile_named(&source, "Pair.sil", &ctor, "Pair")
}

fn versioned_lock(redeem: &[u8]) -> Vec<u8> {
    let lock = pay_to_script_hash_script(redeem);
    let mut full = lock.version().to_be_bytes().to_vec();
    full.extend_from_slice(lock.script());
    full
}

fn compile_worker(source_text: &str) -> Vec<u8> {
    compile_named(
        source_text,
        "Worker.sil",
        r#"[{"kind":"int","value":1,"data":1}]"#,
        "Sibling",
    )
}

fn compile_named(source_text: &str, file: &str, ctor_json: &str, contract: &str) -> Vec<u8> {
    static COMPILE_SEQ: AtomicU64 = AtomicU64::new(0);
    let seq = COMPILE_SEQ.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("lineage-engine-{}-{}-{}", std::process::id(), contract, seq));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("temp dir");
    let source = dir.join(file);
    let ctor = dir.join("ctor.json");
    let out = dir.join("out.json");
    fs::write(&source, source_text).expect("source");
    fs::write(&ctor, ctor_json).expect("ctor");
    let ran = Command::new(SILVERC)
        .arg(&source)
        .arg("--constructor-args")
        .arg(&ctor)
        .arg("-o")
        .arg(&out)
        .output()
        .expect("silverc");
    assert!(ran.status.success(), "{}", String::from_utf8_lossy(&ran.stderr));
    let doc: serde_json::Value = serde_json::from_str(&fs::read_to_string(&out).expect("out")).expect("json");
    let bytes = doc["contracts"][contract]["compiled"]["bytecode"]
        .as_array()
        .expect("bytecode")
        .iter()
        .map(|n| n.as_u64().expect("byte") as u8)
        .collect::<Vec<_>>();
    let _ = fs::remove_dir_all(&dir);
    bytes
}

fn satisfier(amounts: &[i64]) -> Vec<u8> {
    let mut payload = Vec::with_capacity(amounts.len() * 8);
    for amount in amounts {
        payload.extend_from_slice(&amount.to_le_bytes());
    }
    let flags = super::post_toccata_flags();
    let mut sb = ScriptBuilder::with_flags(flags);
    sb.add_data(&payload).expect("amounts");
    sb.add_data(&PAY_TAG).expect("tag");
    sb.drain()
}

fn run(input_redeem: &[u8], output_redeem: &[u8], amounts: &[i64]) -> Result<(), String> {
    run_family(&[input_redeem.to_vec()], &[(output_redeem.to_vec(), 1_000)], amounts, 0)
}

/// Several inputs and outputs that share one covenant id.
/// Each input reveals its own redeem. Every output is authorized by input 0.
/// Nothing in this function is broadcast.
fn run_family(
    input_redeems: &[Vec<u8>],
    output_redeems: &[(Vec<u8>, u64)],
    amounts: &[i64],
    execute: usize,
) -> Result<(), String> {
    run_witnesses(input_redeems, &vec![satisfier(amounts); input_redeems.len()], output_redeems, execute)
}

fn run_witnesses(
    input_redeems: &[Vec<u8>],
    witnesses: &[Vec<u8>],
    output_redeems: &[(Vec<u8>, u64)],
    execute: usize,
) -> Result<(), String> {
    let flags = super::post_toccata_flags();
    let covenant_id = Hash::from_bytes([7u8; 32]);
    let mut inputs = Vec::with_capacity(input_redeems.len());
    let mut entries = Vec::with_capacity(input_redeems.len());
    for (index, redeem) in input_redeems.iter().enumerate() {
        let sig = pay_to_script_hash_signature_script_with_flags(redeem.clone(), witnesses[index].clone(), flags)
            .expect("p2sh signature script");
        let mut txid = [4u8; 32];
        txid[0] = index as u8;
        inputs.push(TransactionInput::new(
            TransactionOutpoint {
                transaction_id: TransactionId::from_bytes(txid),
                index: 0,
            },
            sig,
            0,
            160,
        ));
        entries.push(UtxoEntry::new(
            1_000,
            pay_to_script_hash_script(redeem),
            474_165_565,
            false,
            Some(covenant_id),
        ));
    }
    let outputs = output_redeems
        .iter()
        .map(|(redeem, value)| TransactionOutput {
            value: *value,
            script_public_key: pay_to_script_hash_script(redeem),
            covenant: Some(CovenantBinding {
                authorizing_input: 0,
                covenant_id,
            }),
        })
        .collect::<Vec<_>>();
    let tx = Transaction::new(0, inputs, outputs, 0, Default::default(), 0, vec![]);
    let populated = PopulatedTransaction::new(&tx, entries);
    let cache = Cache::new(16);
    let reused = SigHashReusedValuesUnsync::new();
    let cov = CovenantsContext::from_tx(&populated).map_err(|err| format!("{err:?}"))?;
    let ctx = EngineCtx::new(&cache).with_reused(&reused).with_covenants_ctx(&cov);
    let mut vm = TxScriptEngine::from_transaction_input(
        &populated,
        &populated.tx.inputs[execute],
        execute,
        &populated.entries[execute],
        ctx,
        flags,
    );
    vm.execute().map_err(|err| format!("{err:?}"))
}

#[test]
fn execute_covenant_accepts_keep_and_rejects_a_higher_amount() {
    let redeem = compile_redeem();
    let id = [7u8; 32];
    let keep = super::execute_covenant(
        id,
        super::CovenantLeg {
            redeem: redeem.clone(),
            witness: satisfier(&[AMOUNT]),
            value: 1_000,
        },
        redeem.clone(),
        1_000,
    );
    assert!(keep.is_ok(), "keep 1000: {keep:?}");
    let higher = super::execute_covenant(
        id,
        super::CovenantLeg {
            redeem: redeem.clone(),
            witness: satisfier(&[1_001]),
            value: 1_000,
        },
        with_amount(&redeem, 900),
        1_000,
    );
    assert!(higher.is_err(), "amount 1001 must fail: {higher:?}");
}

#[test]
fn lineage_continuation_is_accepted_by_the_engine() {
    let redeem = compile_redeem();
    assert_eq!(redeem.len(), 710);
    assert!(redeem.len() > 520);
    assert_eq!(&redeem[STATE_AT + 1..STATE_AT + 9], &AMOUNT.to_le_bytes());
    assert!(run(&redeem, &redeem, &[AMOUNT]).is_ok(), "same-amount continuation");
    let smaller = with_amount(&redeem, 900);
    assert!(run(&redeem, &smaller, &[900]).is_ok(), "amount 1000 to 900");
    assert!(run(&redeem, &smaller, &[1_001]).is_err(), "output amount above the input state");
    let wrong = with_amount(&redeem, 800);
    assert!(run(&redeem, &wrong, &[900]).is_err(), "output script state does not match the named amount");

    let left = with_amount(&redeem, 400);
    let right = with_amount(&redeem, 600);
    let split = run_family(&vec![redeem.clone()], &[(left, 400), (right, 600)], &[400, 600], 0);
    assert!(split.is_ok(), "fan-out 1000 into 400 and 600: {split:?}");

    let half_a = with_amount(&redeem, 500);
    let half_b = with_amount(&redeem, 500);
    let merged = run_family(&vec![half_a, half_b], &[(redeem.clone(), 1_000)], &[1_000], 0);
    assert!(merged.is_ok(), "merge 500 and 500 into 1000: {merged:?}");
}

#[test]
fn sibling_sees_the_amount_state_input_on_the_same_covenant_id() {
    let amount = compile_redeem();
    let sibling = compile_sibling();
    assert_eq!(sibling.len(), 58);
    assert_eq!(&sibling[13..17], &SIBLING_TAG);
    assert_eq!(&sibling[35..39], &ALONE_TAG);
    let together = run_witnesses(
        &[amount.clone(), sibling.clone()],
        &[satisfier(&[AMOUNT]), tag_only(&SIBLING_TAG)],
        &[(sibling.clone(), 1_000)],
        1,
    );
    assert!(together.is_ok(), "touch beside the amount-state input: {together:?}");
    assert!(
        super::execute_amount_pair(&sibling, &tag_only(&SIBLING_TAG), &amount).is_ok(),
        "public amount pair accepts touch"
    );
    assert!(
        super::execute_amount_pair(&sibling, &tag_only(&ALONE_TAG), &amount).is_err(),
        "public amount pair rejects the alone witness"
    );
    let touch_alone = run_witnesses(
        &[sibling.clone()],
        &[tag_only(&SIBLING_TAG)],
        &[(sibling.clone(), 1_000)],
        0,
    );
    assert!(touch_alone.is_err(), "touch does not pass as the only input: {touch_alone:?}");
    let alone = run_witnesses(
        &[sibling.clone()],
        &[tag_only(&ALONE_TAG)],
        &[(sibling.clone(), 1_000)],
        0,
    );
    assert!(alone.is_ok(), "alone entry on one input: {alone:?}");
    let alone_paired = run_witnesses(
        &[amount, sibling.clone()],
        &[satisfier(&[AMOUNT]), tag_only(&ALONE_TAG)],
        &[(sibling, 1_000)],
        1,
    );
    assert!(alone_paired.is_err(), "alone entry rejects a second covenant input: {alone_paired:?}");
}

#[test]
fn gate_requires_three_covenant_inputs() {
    let amount = compile_redeem();
    let sibling = compile_sibling();
    let gate = compile_gate();
    assert_eq!(gate.len(), 43);
    assert_eq!(&gate[13..17], &GATE_TAG);
    let joined = run_witnesses(
        &[amount.clone(), sibling.clone(), gate.clone()],
        &[satisfier(&[AMOUNT]), tag_only(&SIBLING_TAG), tag_only(&GATE_TAG)],
        &[(gate.clone(), 1_000)],
        2,
    );
    assert!(joined.is_ok(), "gate beside amount-state and sibling: {joined:?}");
    let pair = run_witnesses(
        &[amount.clone(), gate.clone()],
        &[satisfier(&[AMOUNT]), tag_only(&GATE_TAG)],
        &[(gate.clone(), 1_000)],
        1,
    );
    assert!(pair.is_err(), "two inputs do not satisfy the three-input check: {pair:?}");
    let only = run_witnesses(
        &[gate.clone()],
        &[tag_only(&GATE_TAG)],
        &[(gate.clone(), 1_000)],
        0,
    );
    assert!(only.is_err(), "the gate does not pass alone: {only:?}");
    let touch_on_three = run_witnesses(
        &[amount.clone(), sibling.clone(), gate.clone()],
        &[satisfier(&[AMOUNT]), tag_only(&SIBLING_TAG), tag_only(&GATE_TAG)],
        &[(gate.clone(), 1_000)],
        1,
    );
    assert!(touch_on_three.is_ok(), "sibling touch with the gate present: {touch_on_three:?}");
    let gate_first = run_witnesses(
        &[gate.clone(), amount.clone(), sibling.clone()],
        &[tag_only(&GATE_TAG), satisfier(&[AMOUNT]), tag_only(&SIBLING_TAG)],
        &[(gate.clone(), 1_000)],
        0,
    );
    assert!(gate_first.is_ok(), "gate as input 0 still sees covenant input 0: {gate_first:?}");
    let amount_on_three = run_witnesses(
        &[amount.clone(), sibling, gate],
        &[satisfier(&[AMOUNT]), tag_only(&SIBLING_TAG), tag_only(&GATE_TAG)],
        &[(amount, 1_000)],
        0,
    );
    assert!(
        amount_on_three.is_err(),
        "amount script on the three-input transaction: {amount_on_three:?}"
    );
}

#[test]
fn named_lock_requires_the_amount_state_script_on_input_zero() {
    let amount = compile_redeem();
    let lock = pay_to_script_hash_script(&amount);
    assert_eq!(lock.version(), 0);
    let mut full = lock.version().to_be_bytes().to_vec();
    full.extend_from_slice(lock.script());
    assert_eq!(full.as_slice(), &AMOUNT_LOCK);
    let named = compile_named_lock(&full);
    assert_eq!(named.len(), 65);
    assert_eq!(&named[2..6], &NAMED_TAG);
    let seen = run_witnesses(
        &[amount.clone(), named.clone()],
        &[satisfier(&[AMOUNT]), tag_only(&NAMED_TAG)],
        &[(named.clone(), 1_000)],
        1,
    );
    assert!(seen.is_ok(), "input 0 is the amount-state lock: {seen:?}");
    assert!(
        super::execute_amount_pair(&named, &tag_only(&NAMED_TAG), &amount).is_ok(),
        "public amount pair accepts named see"
    );
    let sibling = compile_sibling();
    let wrong = run_witnesses(
        &[sibling.clone(), named.clone()],
        &[tag_only(&SIBLING_TAG), tag_only(&NAMED_TAG)],
        &[(named.clone(), 1_000)],
        1,
    );
    assert!(wrong.is_err(), "a sibling lock is not the amount-state lock: {wrong:?}");
    let reversed = run_witnesses(
        &[named.clone(), amount],
        &[tag_only(&NAMED_TAG), satisfier(&[AMOUNT])],
        &[(named.clone(), 1_000)],
        0,
    );
    assert!(reversed.is_err(), "the named contract in input 0 does not name itself: {reversed:?}");
    let alone = run_witnesses(&[named.clone()], &[tag_only(&NAMED_TAG)], &[(named, 1_000)], 0);
    assert!(alone.is_err(), "the named contract does not pass alone: {alone:?}");
}

#[test]
fn split_sibling_workers_match_the_single_entry_programs() {
    let amount = compile_redeem();
    let touch = compile_worker(include_str!("../../../frontend/src/lib/workers/sibling-touch.sil"));
    let alone = compile_worker(include_str!("../../../frontend/src/lib/workers/sibling-alone.sil"));
    assert_eq!(touch.len(), 35);
    assert_eq!(alone.len(), 35);
    assert_eq!(&touch[13..17], &SIBLING_TAG);
    assert_eq!(&alone[13..17], &ALONE_TAG);
    let with_amount = run_witnesses(
        &[amount.clone(), touch.clone()],
        &[satisfier(&[AMOUNT]), tag_only(&SIBLING_TAG)],
        &[(touch.clone(), 1_000)],
        1,
    );
    assert!(with_amount.is_ok(), "touch worker beside the amount-state input: {with_amount:?}");
    let only = run_witnesses(&[alone.clone()], &[tag_only(&ALONE_TAG)], &[(alone.clone(), 1_000)], 0);
    assert!(only.is_ok(), "alone worker as the only input: {only:?}");
    let paired = run_witnesses(
        &[amount, alone.clone()],
        &[satisfier(&[AMOUNT]), tag_only(&ALONE_TAG)],
        &[(alone, 1_000)],
        1,
    );
    assert!(paired.is_err(), "alone worker rejects the amount-state input: {paired:?}");
}

#[test]
fn pair_names_the_amount_lock_and_the_touch_worker_lock() {
    let amount = compile_redeem();
    let touch = compile_worker(include_str!("../../../frontend/src/lib/workers/sibling-touch.sil"));
    let amount_lock = versioned_lock(&amount);
    let touch_lock = versioned_lock(&touch);
    assert_eq!(amount_lock.as_slice(), &AMOUNT_LOCK);
    assert_eq!(touch_lock.as_slice(), &TOUCH_LOCK);
    let pair = compile_pair(&amount_lock, &touch_lock);
    assert_eq!(pair.len(), 107);
    assert_eq!(&pair[2..6], &PAIR_TAG);
    let named = run_witnesses(
        &[amount.clone(), touch.clone(), pair.clone()],
        &[satisfier(&[AMOUNT]), tag_only(&SIBLING_TAG), tag_only(&PAIR_TAG)],
        &[(pair.clone(), 1_000)],
        2,
    );
    assert!(named.is_ok(), "amount lock then touch worker: {named:?}");
    let two = run_witnesses(
        &[amount.clone(), pair.clone()],
        &[satisfier(&[AMOUNT]), tag_only(&PAIR_TAG)],
        &[(pair.clone(), 1_000)],
        1,
    );
    assert!(two.is_err(), "two inputs do not name both locks: {two:?}");
    let swapped = run_witnesses(
        &[touch, amount, pair.clone()],
        &[tag_only(&SIBLING_TAG), satisfier(&[AMOUNT]), tag_only(&PAIR_TAG)],
        &[(pair.clone(), 1_000)],
        2,
    );
    assert!(swapped.is_err(), "swapped locks fail: {swapped:?}");
    let alone = run_witnesses(&[pair.clone()], &[tag_only(&PAIR_TAG)], &[(pair, 1_000)], 0);
    assert!(alone.is_err(), "the pair does not pass alone: {alone:?}");
}

#[test]
fn output_bound_is_the_amount_programs_output_check() {
    let bound = compile_output_bound();
    assert_eq!(bound.len(), 23);
    assert_eq!(&bound[2..6], &BOUND_TAG);
    let one = run_witnesses(
        &[bound.clone()],
        &[tag_only(&BOUND_TAG)],
        &[(bound.clone(), 1_000)],
        0,
    );
    assert!(one.is_ok(), "one output is within 4: {one:?}");
    let four = run_witnesses(
        &[bound.clone()],
        &[tag_only(&BOUND_TAG)],
        &[(bound.clone(), 1_000), (bound.clone(), 1_000), (bound.clone(), 1_000), (bound.clone(), 1_000)],
        0,
    );
    assert!(four.is_ok(), "four outputs are within 4: {four:?}");
    let five = run_witnesses(
        &[bound.clone()],
        &[tag_only(&BOUND_TAG)],
        &[
            (bound.clone(), 1_000),
            (bound.clone(), 1_000),
            (bound.clone(), 1_000),
            (bound.clone(), 1_000),
            (bound, 1_000),
        ],
        0,
    );
    assert!(five.is_err(), "five outputs fail the amount program's output check: {five:?}");
}

#[test]
fn input_bound_is_the_amount_programs_input_check() {
    let bound = compile_input_bound();
    assert_eq!(bound.len(), 23);
    assert_eq!(&bound[2..6], &INPUT_TAG);
    assert_eq!(bound[12], 0xd0, "input count opcode");
    let one = run_witnesses(&[bound.clone()], &[tag_only(&INPUT_TAG)], &[(bound.clone(), 1_000)], 0);
    assert!(one.is_ok(), "one input is within 4: {one:?}");
    let five = run_witnesses(
        &[bound.clone(), bound.clone(), bound.clone(), bound.clone(), bound.clone()],
        &[
            tag_only(&INPUT_TAG),
            tag_only(&INPUT_TAG),
            tag_only(&INPUT_TAG),
            tag_only(&INPUT_TAG),
            tag_only(&INPUT_TAG),
        ],
        &[(bound, 1_000)],
        0,
    );
    assert!(five.is_err(), "five inputs fail the amount program's input check: {five:?}");
}

#[test]
fn conserve_checks_the_amount_sum_without_writing_output_state() {
    let redeem = compile_conserve();
    assert_eq!(redeem.len(), 450);
    assert_eq!(&redeem[STATE_AT + 1..STATE_AT + 9], &1_000_i64.to_le_bytes());
    let keep = tagged_amounts(&[1_000], &CONSERVE_TAG);
    assert_eq!(hex_of(&keep), "08e803000000000000043b7ca0ba");
    let lower = tagged_amounts(&[900], &CONSERVE_TAG);
    assert_eq!(hex_of(&lower), "088403000000000000043b7ca0ba");
    let same = run_witnesses(&[redeem.clone()], &[keep], &[(redeem.clone(), 1_000)], 0);
    assert!(same.is_ok(), "state 1000 covers output 1000: {same:?}");
    let down = run_witnesses(&[redeem.clone()], &[lower], &[(redeem.clone(), 1_000)], 0);
    assert!(down.is_ok(), "state 1000 covers output 900: {down:?}");
    let over = tagged_amounts(&[1_001], &CONSERVE_TAG);
    let high = run_witnesses(&[redeem.clone()], &[over], &[(redeem, 1_000)], 0);
    assert!(high.is_err(), "output 1001 is above the state: {high:?}");
}
