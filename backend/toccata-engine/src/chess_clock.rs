//! DAA clock for one chess game coin.
//!
//! The vendored ChessMux layout stays unchanged. This coin stores the two
//! remaining clocks. A move names elapsed DAA, the sequence must be at least
//! that, and that side's remaining time decreases. Once that remaining time
//! is reached, anyone may pay the other player. Nothing is broadcast.

use kaspa_consensus_core::hashing::sighash::{
    calc_schnorr_signature_hash, SigHashReusedValuesUnsync,
};
use kaspa_consensus_core::hashing::sighash_type::SIG_HASH_ALL;
use kaspa_consensus_core::tx::{
    CovenantBinding, PopulatedTransaction, ScriptPublicKey, Transaction, TransactionId,
    TransactionInput, TransactionOutpoint, TransactionOutput, UtxoEntry,
};
use kaspa_consensus_core::Hash;
use kaspa_txscript::caches::Cache;
use kaspa_txscript::covenants::CovenantsContext;
use kaspa_txscript::engine_context::EngineCtx;
use kaspa_txscript::script_builder::ScriptBuilder;
use kaspa_txscript::{
    pay_to_script_hash_script, pay_to_script_hash_signature_script_with_flags, TxScriptEngine,
};
use std::path::{Path, PathBuf};
use std::process::Command;

const SOURCE: &str = include_str!("../samples/chess/clock/chess_clock.sil");
const SILVERC_SHA256: &str = "1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f";
const POT: u64 = 2_000_000;
const CLAIM_FEE: i64 = 10_000;

struct Compiled {
    bytecode: Vec<u8>,
    template_hash: [u8; 32],
    prefix: Vec<u8>,
    suffix: Vec<u8>,
    tag: [u8; 4],
    timeout_tag: [u8; 4],
}

struct Fixture {
    redeem: Vec<u8>,
    prefix: Vec<u8>,
    suffix: Vec<u8>,
    template: [u8; 32],
    tag: [u8; 4],
    white_secret: [u8; 32],
    black_secret: [u8; 32],
    white: [u8; 32],
    black: [u8; 32],
    white_ref: [u8; 32],
    black_ref: [u8; 32],
    white_id: [u8; 32],
    black_id: [u8; 32],
    claim_fee: i64,
    timeout_tag: [u8; 4],
    covenant_id: [u8; 32],
}

struct Leg {
    spk: ScriptPublicKey,
    value: u64,
    sequence: u64,
    sigop: u8,
    covenant: Option<[u8; 32]>,
    script: Vec<u8>,
}

struct Paid {
    value: u64,
    spk: ScriptPublicKey,
    covenant: bool,
}

impl Clone for Leg {
    fn clone(&self) -> Self {
        Self {
            spk: self.spk.clone(),
            value: self.value,
            sequence: self.sequence,
            sigop: self.sigop,
            covenant: self.covenant,
            script: self.script.clone(),
        }
    }
}

fn silverc_bin() -> PathBuf {
    match std::env::var("SILVERC_PATH") {
        Ok(path) if !path.is_empty() => PathBuf::from(path),
        _ => PathBuf::from("/home/kasparov/.local/bin/silverc"),
    }
}

fn blake2b_32(data: &[u8]) -> [u8; 32] {
    let hash = blake2b_simd::Params::new().hash_length(32).hash(data);
    let mut out = [0u8; 32];
    out.copy_from_slice(hash.as_bytes());
    out
}

fn player_id(pubkey: &[u8; 32]) -> [u8; 32] {
    blake2b_32(pubkey)
}

fn player_ref(pubkey: &[u8; 32]) -> [u8; 32] {
    let owner = player_id(pubkey);
    let mut joined = [0u8; 64];
    joined[..32].copy_from_slice(&owner);
    joined[32..].copy_from_slice(&owner);
    blake2b_32(&joined)
}

fn xonly(secret: &[u8; 32]) -> [u8; 32] {
    let key = secp256k1::Keypair::from_secret_key(
        secp256k1::SECP256K1,
        &secp256k1::SecretKey::from_slice(secret).unwrap(),
    );
    key.x_only_public_key().0.serialize()
}

fn bytes_arg(bytes: &[u8]) -> serde_json::Value {
    serde_json::json!({"kind":"bytes","value":bytes,"data":bytes})
}

fn int_arg(value: i64) -> serde_json::Value {
    serde_json::json!({"kind":"int","value":value,"data":value})
}

fn json_bytes(value: &serde_json::Value) -> Vec<u8> {
    value
        .as_array()
        .expect("bytes")
        .iter()
        .map(|item| item.as_u64().expect("byte") as u8)
        .collect()
}

fn hex_bytes(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|index| u8::from_str_radix(&text[index..index + 2], 16).expect("hex"))
        .collect()
}

fn entry_tag(contract: &serde_json::Value, name: &str) -> [u8; 4] {
    let tag_hex = contract["entries"][name]["dispatch_tag"]
        .as_str()
        .expect("dispatch tag");
    let raw = hex_bytes(tag_hex);
    let mut tag = [0u8; 4];
    tag.copy_from_slice(&raw);
    tag
}

fn compile_kept(
    silverc: &Path,
    rem_white: i64,
    rem_black: i64,
    turn: i64,
    white_ref: &[u8; 32],
    black_ref: &[u8; 32],
    template: &[u8; 32],
    claim_fee: i64,
) -> Compiled {
    let dir = std::env::temp_dir().join(format!(
        "covex-clock-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock")
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).expect("scratch");
    let source_path = dir.join("source.sil");
    let args_path = dir.join("ctor.json");
    let out_path = dir.join("out.json");
    let args = serde_json::json!([
        bytes_arg(template),
        int_arg(rem_white),
        int_arg(rem_black),
        int_arg(turn),
        bytes_arg(white_ref),
        bytes_arg(black_ref),
        int_arg(claim_fee)
    ]);
    std::fs::write(&source_path, SOURCE).unwrap();
    std::fs::write(&args_path, args.to_string()).unwrap();
    let compiled = Command::new(silverc)
        .arg(&source_path)
        .arg("--constructor-args")
        .arg(&args_path)
        .arg("-o")
        .arg(&out_path)
        .output()
        .expect("silverc");
    assert!(
        compiled.status.success(),
        "silverc failed: {}",
        String::from_utf8_lossy(&compiled.stderr)
    );
    let doc: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&out_path).unwrap()).unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    let contract = &doc["contracts"]["ChessClock"];
    let body = &contract["compiled"];
    let bytecode = json_bytes(&body["bytecode"]);
    let hash_bytes = json_bytes(&body["template_hash"]);
    let mut template_hash = [0u8; 32];
    template_hash.copy_from_slice(&hash_bytes);
    let offset = body["state_span"]["offset"].as_u64().unwrap() as usize;
    let len = body["state_span"]["len"].as_u64().unwrap() as usize;
    Compiled {
        prefix: bytecode[..offset].to_vec(),
        suffix: bytecode[offset + len..].to_vec(),
        bytecode,
        template_hash,
        tag: entry_tag(contract, "move"),
        timeout_tag: entry_tag(contract, "timeout"),
    }
}

fn fixture(silverc: &Path, rem_white: i64, rem_black: i64, turn: i64) -> Fixture {
    let white_secret = [0x11u8; 32];
    let black_secret = [0x22u8; 32];
    let white = xonly(&white_secret);
    let black = xonly(&black_secret);
    let white_ref = player_ref(&white);
    let black_ref = player_ref(&black);
    let probe = compile_kept(
        silverc, rem_white, rem_black, turn, &white_ref, &black_ref, &[0u8; 32], CLAIM_FEE,
    );
    let clock = compile_kept(
        silverc,
        rem_white,
        rem_black,
        turn,
        &white_ref,
        &black_ref,
        &probe.template_hash,
        CLAIM_FEE,
    );
    assert_eq!(
        clock.template_hash, probe.template_hash,
        "clock template depends on state"
    );
    assert_eq!(clock.prefix, probe.prefix, "clock prefix depends on state");
    assert_eq!(clock.suffix, probe.suffix, "clock suffix depends on state");
    Fixture {
        redeem: clock.bytecode,
        prefix: clock.prefix,
        suffix: clock.suffix,
        template: clock.template_hash,
        tag: clock.tag,
        white_secret,
        black_secret,
        white,
        black,
        white_ref,
        black_ref,
        white_id: player_id(&white),
        black_id: player_id(&black),
        claim_fee: CLAIM_FEE,
        timeout_tag: clock.timeout_tag,
        covenant_id: [0x44; 32],
    }
}

fn sign(secret: &[u8; 32], sighash: &[u8; 32]) -> [u8; 65] {
    let key = secp256k1::Keypair::from_secret_key(
        secp256k1::SECP256K1,
        &secp256k1::SecretKey::from_slice(secret).unwrap(),
    );
    let message = secp256k1::Message::from_digest_slice(sighash).unwrap();
    let sig = key.sign_schnorr(message);
    let mut out = [0u8; 65];
    out[..64].copy_from_slice(sig.as_ref());
    out[64] = SIG_HASH_ALL.to_u8();
    out
}

fn tx_from(legs: &[Leg], outputs: &[Paid]) -> (Transaction, Vec<UtxoEntry>) {
    let inputs = legs
        .iter()
        .enumerate()
        .map(|(index, leg)| {
            let mut txid = [4u8; 32];
            txid[0] = index as u8;
            TransactionInput::new(
                TransactionOutpoint {
                    transaction_id: TransactionId::from_bytes(txid),
                    index: 0,
                },
                leg.script.clone(),
                leg.sequence,
                leg.sigop,
            )
        })
        .collect();
    let entries = legs
        .iter()
        .map(|leg| {
            UtxoEntry::new(
                leg.value,
                leg.spk.clone(),
                0,
                false,
                leg.covenant.map(Hash::from_bytes),
            )
        })
        .collect();
    let tx_outputs = outputs
        .iter()
        .map(|output| TransactionOutput {
            value: output.value,
            script_public_key: output.spk.clone(),
            covenant: output.covenant.then_some(CovenantBinding {
                authorizing_input: 0,
                covenant_id: Hash::from_bytes([0x44; 32]),
            }),
        })
        .collect();
    let tx = Transaction::new(0, inputs, tx_outputs, 0, Default::default(), 0, vec![]);
    (tx, entries)
}

fn sighash_at(legs: &[Leg], outputs: &[Paid]) -> [u8; 32] {
    let blank: Vec<Leg> = legs
        .iter()
        .map(|leg| Leg {
            script: Vec::new(),
            ..leg.clone()
        })
        .collect();
    let (tx, entries) = tx_from(&blank, outputs);
    let populated = PopulatedTransaction::new(&tx, entries);
    let reused = SigHashReusedValuesUnsync::new();
    let hash = calc_schnorr_signature_hash(&populated, 0, SIG_HASH_ALL, &reused);
    let mut out = [0u8; 32];
    out.copy_from_slice(hash.as_bytes().as_slice());
    out
}

fn execute(legs: &[Leg], outputs: &[Paid]) -> Result<(), String> {
    let (tx, entries) = tx_from(legs, outputs);
    let populated = PopulatedTransaction::new(&tx, entries);
    let cache = Cache::new(16);
    let reused = SigHashReusedValuesUnsync::new();
    let cov = CovenantsContext::from_tx(&populated).map_err(|err| format!("{err:?}"))?;
    let flags = super::post_toccata_flags();
    let ctx = EngineCtx::new(&cache)
        .with_reused(&reused)
        .with_covenants_ctx(&cov);
    let mut vm = TxScriptEngine::from_transaction_input(
        &populated,
        &populated.tx.inputs[0],
        0,
        &populated.entries[0],
        ctx,
        flags,
    );
    vm.execute().map_err(|err| format!("{err:?}"))
}

fn coin_leg(fix: &Fixture, script: Vec<u8>, sequence: u64) -> Leg {
    Leg {
        spk: pay_to_script_hash_script(&fix.redeem),
        value: POT,
        sequence,
        sigop: super::COVENANT_SIGOP,
        covenant: Some(fix.covenant_id),
        script,
    }
}

fn clock_out(redeem: &[u8]) -> Paid {
    Paid {
        value: POT,
        spk: pay_to_script_hash_script(redeem),
        covenant: true,
    }
}

fn p2pk_script(pubkey: &[u8; 32]) -> Vec<u8> {
    let mut script = Vec::with_capacity(34);
    script.push(0x20);
    script.extend_from_slice(pubkey);
    script.push(0xac);
    script
}

fn p2pk(pubkey: &[u8; 32]) -> ScriptPublicKey {
    ScriptPublicKey::from_vec(0, p2pk_script(pubkey))
}

fn waiting_out(pubkey: &[u8; 32], value: u64, covenant: bool) -> Paid {
    Paid {
        value,
        spk: p2pk(pubkey),
        covenant,
    }
}

fn timeout_script(fix: &Fixture, waiting: &[u8; 32]) -> Vec<u8> {
    let flags = super::post_toccata_flags();
    let mut builder = ScriptBuilder::with_flags(flags);
    builder
        .add_data_with_push_opcode(waiting)
        .expect("waiting");
    builder
        .add_data_with_push_opcode(&fix.timeout_tag)
        .expect("tag");
    pay_to_script_hash_signature_script_with_flags(fix.redeem.clone(), builder.drain(), flags)
        .expect("p2sh script")
}

fn run_timeout(
    fix: &Fixture,
    waiting: &[u8; 32],
    sequence: u64,
    output: Paid,
    extra: Vec<Paid>,
) -> Result<(), String> {
    let mut outputs = vec![output];
    outputs.extend(extra);
    let script = timeout_script(fix, waiting);
    execute(&[coin_leg(fix, script, sequence)], &outputs)
}

fn move_script(
    fix: &Fixture,
    secret: &[u8; 32],
    pubkey: &[u8; 32],
    player: &[u8; 32],
    elapsed: i64,
    sequence: u64,
    prefix: &[u8],
    suffix: &[u8],
    outputs: &[Paid],
) -> Vec<u8> {
    let blank = coin_leg(fix, Vec::new(), sequence);
    let sig = sign(secret, &sighash_at(&[blank], outputs));
    let flags = super::post_toccata_flags();
    let mut builder = ScriptBuilder::with_flags(flags);
    builder.add_data_with_push_opcode(&sig).expect("sig");
    builder.add_data_with_push_opcode(pubkey).expect("pk");
    builder.add_data_with_push_opcode(player).expect("player");
    builder.add_i64(elapsed).expect("elapsed");
    builder.add_data_with_push_opcode(prefix).expect("prefix");
    builder.add_data_with_push_opcode(suffix).expect("suffix");
    builder.add_data_with_push_opcode(&fix.tag).expect("tag");
    pay_to_script_hash_signature_script_with_flags(fix.redeem.clone(), builder.drain(), flags)
        .expect("p2sh script")
}

fn next_redeem(
    silverc: &Path,
    fix: &Fixture,
    rem_white: i64,
    rem_black: i64,
    turn: i64,
) -> Vec<u8> {
    let next = compile_kept(
        silverc,
        rem_white,
        rem_black,
        turn,
        &fix.white_ref,
        &fix.black_ref,
        &fix.template,
        fix.claim_fee,
    );
    assert_eq!(next.template_hash, fix.template, "next clock template");
    assert_eq!(next.prefix, fix.prefix, "next clock prefix");
    assert_eq!(next.suffix, fix.suffix, "next clock suffix");
    next.bytecode
}

fn run_move(
    fix: &Fixture,
    secret: &[u8; 32],
    pubkey: &[u8; 32],
    player: &[u8; 32],
    elapsed: i64,
    sequence: u64,
    prefix: &[u8],
    suffix: &[u8],
    output: Vec<u8>,
    value_delta: u64,
) -> Result<(), String> {
    let mut paid = clock_out(&output);
    paid.value = POT - value_delta;
    let outputs = vec![paid];
    let script = move_script(
        fix, secret, pubkey, player, elapsed, sequence, prefix, suffix, &outputs,
    );
    execute(&[coin_leg(fix, script, sequence)], &outputs)
}

#[test]
fn clock_deducts_elapsed_daa_from_the_side_to_move() {
    let silverc = silverc_bin();
    assert_eq!(
        super::sha256_hex(&silverc),
        SILVERC_SHA256,
        "silverc is not the pinned compiler"
    );
    let white_clock = fixture(&silverc, 6_000, 6_000, 0);
    let spent = next_redeem(&silverc, &white_clock, 5_900, 6_000, 1);
    run_move(
        &white_clock,
        &white_clock.white_secret,
        &white_clock.white,
        &white_clock.white_id,
        100,
        100,
        &white_clock.prefix,
        &white_clock.suffix,
        spent,
        0,
    )
    .expect("white loses the elapsed DAA");

    let under = next_redeem(&silverc, &white_clock, 5_900, 6_000, 1);
    run_move(
        &white_clock,
        &white_clock.white_secret,
        &white_clock.white,
        &white_clock.white_id,
        100,
        500,
        &white_clock.prefix,
        &white_clock.suffix,
        under,
        0,
    )
    .expect("a smaller elapsed value still fits a longer coin age");

    assert!(
        run_move(
            &white_clock,
            &white_clock.white_secret,
            &white_clock.white,
            &white_clock.white_id,
            100,
            99,
            &white_clock.prefix,
            &white_clock.suffix,
            next_redeem(&silverc, &white_clock, 5_900, 6_000, 1),
            0,
        )
        .is_err(),
        "the coin age must cover the elapsed DAA"
    );

    assert!(
        run_move(
            &white_clock,
            &white_clock.white_secret,
            &white_clock.white,
            &white_clock.white_id,
            6_001,
            6_001,
            &white_clock.prefix,
            &white_clock.suffix,
            next_redeem(&silverc, &white_clock, 0, 6_000, 1),
            0,
        )
        .is_err(),
        "elapsed DAA cannot pass the remaining clock"
    );

    assert!(
        run_move(
            &white_clock,
            &white_clock.white_secret,
            &white_clock.white,
            &white_clock.white_id,
            0,
            0,
            &white_clock.prefix,
            &white_clock.suffix,
            white_clock.redeem.clone(),
            0,
        )
        .is_err(),
        "a move names a positive elapsed DAA"
    );

    assert!(
        run_move(
            &white_clock,
            &white_clock.black_secret,
            &white_clock.black,
            &white_clock.black_id,
            100,
            100,
            &white_clock.prefix,
            &white_clock.suffix,
            next_redeem(&silverc, &white_clock, 5_900, 6_000, 1),
            0,
        )
        .is_err(),
        "the other side cannot move"
    );

    assert!(
        run_move(
            &white_clock,
            &white_clock.white_secret,
            &white_clock.white,
            &white_clock.white_id,
            100,
            100,
            &white_clock.prefix,
            &white_clock.suffix,
            white_clock.redeem.clone(),
            0,
        )
        .is_err(),
        "the next coin keeps the deducted clock"
    );

    assert!(
        run_move(
            &white_clock,
            &white_clock.white_secret,
            &white_clock.white,
            &white_clock.white_id,
            100,
            100,
            &white_clock.prefix,
            &white_clock.suffix,
            next_redeem(&silverc, &white_clock, 5_900, 6_000, 1),
            1,
        )
        .is_err(),
        "the game coin value stays on the coin"
    );

    let mut bad_prefix = white_clock.prefix.clone();
    bad_prefix[0] ^= 0xff;
    assert!(
        run_move(
            &white_clock,
            &white_clock.white_secret,
            &white_clock.white,
            &white_clock.white_id,
            100,
            100,
            &bad_prefix,
            &white_clock.suffix,
            next_redeem(&silverc, &white_clock, 5_900, 6_000, 1),
            0,
        )
        .is_err(),
        "the next coin uses this clock template"
    );

    let black_clock = fixture(&silverc, 18_000, 18_000, 1);
    let spent_black = next_redeem(&silverc, &black_clock, 18_000, 0, 0);
    run_move(
        &black_clock,
        &black_clock.black_secret,
        &black_clock.black,
        &black_clock.black_id,
        18_000,
        18_000,
        &black_clock.prefix,
        &black_clock.suffix,
        spent_black,
        0,
    )
    .expect("black can spend the whole 30 minute clock");
}

#[test]
fn clock_timeout_pays_the_waiting_player() {
    let silverc = silverc_bin();
    assert_eq!(
        super::sha256_hex(&silverc),
        SILVERC_SHA256,
        "silverc is not the pinned compiler"
    );
    let white_clock = fixture(&silverc, 6_000, 6_000, 0);
    let same_template = compile_kept(
        &silverc,
        6_000,
        6_000,
        0,
        &white_clock.white_ref,
        &white_clock.black_ref,
        &white_clock.template,
        20_000,
    );
    assert_eq!(
        same_template.template_hash, white_clock.template,
        "the fee value is not part of the template"
    );
    let payout = POT - white_clock.claim_fee as u64;
    let to_black = waiting_out(&white_clock.black, payout, false);
    run_timeout(&white_clock, &white_clock.black, 6_000, to_black, vec![])
        .expect("white's clock pays the waiting player");

    assert!(
        run_timeout(
            &white_clock,
            &white_clock.black,
            5_999,
            waiting_out(&white_clock.black, payout, false),
            vec![],
        )
        .is_err(),
        "the coin age must reach the remaining clock"
    );
    assert!(
        run_timeout(
            &white_clock,
            &white_clock.white,
            6_000,
            waiting_out(&white_clock.white, payout, false),
            vec![],
        )
        .is_err(),
        "the mover does not receive the coin"
    );
    assert!(
        run_timeout(
            &white_clock,
            &white_clock.black,
            6_000,
            waiting_out(&white_clock.black, POT, false),
            vec![],
        )
        .is_err(),
        "the full coin value stays off the output"
    );
    assert!(
        run_timeout(
            &white_clock,
            &white_clock.black,
            6_000,
            waiting_out(&white_clock.black, payout, true),
            vec![],
        )
        .is_err(),
        "the output is a plain key"
    );
    assert!(
        run_timeout(
            &white_clock,
            &white_clock.black,
            6_000,
            waiting_out(&white_clock.black, payout, false),
            vec![waiting_out(&white_clock.white, 1, false)],
        )
        .is_err(),
        "one output only"
    );

    let black_clock = fixture(&silverc, 18_000, 18_000, 1);
    let black_payout = POT - black_clock.claim_fee as u64;
    run_timeout(
        &black_clock,
        &black_clock.white,
        18_000,
        waiting_out(&black_clock.white, black_payout, false),
        vec![],
    )
    .expect("black's clock pays the waiting player");
}
