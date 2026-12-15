//! O-03 chess fee tests for contracts-next ChessMux.
//!
//! Payout keeps the listed fee in the router. The creator may claim it and
//! must leave at least 1% in the coin. FEE_CAP stays 5_000_000 sompi.
//! Vendored clock samples are not used here. Nothing is broadcast.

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
use std::sync::atomic::{AtomicU64, Ordering};

static COMPILE_SEQ: AtomicU64 = AtomicU64::new(0);

const SILVERC_SHA256: &str = "1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f";
const FEE_CAP: u64 = 5_000_000;
const CID: [u8; 32] = [0x44; 32];
const OUTPOINT: [u8; 32] = [4u8; 32];
const SIM_DAA: u64 = 474_165_565;
const COMPUTE_BUDGET: u16 = 10;
const WHITE_SECRET: [u8; 32] = [0x11; 32];
const BLACK_SECRET: [u8; 32] = [0x22; 32];
const OWNER_SECRET: [u8; 32] = [0x33; 32];
const START_BOARD: [u8; 64] = [
    0x04, 0x02, 0x03, 0x05, 0x06, 0x03, 0x02, 0x04, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x09, 0x09, 0x09, 0x09, 0x09, 0x09, 0x09, 0x09, 0x0c, 0x0a, 0x0b, 0x0d, 0x0e, 0x0b, 0x0a, 0x0c,
];

#[derive(Clone)]
struct Compiled {
    bytecode: Vec<u8>,
    prefix: Vec<u8>,
    suffix: Vec<u8>,
    template_hash: [u8; 32],
    tags: serde_json::Value,
}

#[derive(Clone)]
struct Paid {
    value: u64,
    spk: ScriptPublicKey,
    covenant: bool,
}

#[derive(Clone)]
struct Leg {
    redeem: Vec<u8>,
    script: Vec<u8>,
    value: u64,
}

fn silverc_bin() -> PathBuf {
    match std::env::var("SILVERC_PATH") {
        Ok(path) if !path.is_empty() => PathBuf::from(path),
        _ => {
            for candidate in [
                "/usr/local/bin/silverc",
                "/workspace/ch6-test/silverc",
                "/home/kasparov/.local/bin/silverc",
            ] {
                if Path::new(candidate).is_file() {
                    return PathBuf::from(candidate);
                }
            }
            PathBuf::from("/usr/local/bin/silverc")
        }
    }
}

fn contracts_next() -> PathBuf {
    if let Ok(path) = std::env::var("CONTRACTS_NEXT") {
        if !path.is_empty() {
            return PathBuf::from(path);
        }
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../contracts-next")
}

fn xonly(secret: &[u8; 32]) -> [u8; 32] {
    let key = secp256k1::Keypair::from_secret_key(
        secp256k1::SECP256K1,
        &secp256k1::SecretKey::from_slice(secret).unwrap(),
    );
    key.x_only_public_key().0.serialize()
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

fn int_arg(v: i64) -> serde_json::Value {
    serde_json::json!({"kind":"int","value":v,"data":v})
}

fn bytes_arg(v: &[u8]) -> serde_json::Value {
    serde_json::json!({"kind":"bytes","value":v,"data":v})
}

fn tag_of(tags: &serde_json::Value, name: &str) -> [u8; 4] {
    let text = tags[name]["dispatch_tag"].as_str().expect("dispatch tag");
    assert_eq!(text.len(), 8, "tag {name} {text}");
    let mut out = [0u8; 4];
    for i in 0..4 {
        out[i] = u8::from_str_radix(&text[i * 2..i * 2 + 2], 16).unwrap();
    }
    out
}

fn hex_to_32(list: &serde_json::Value) -> [u8; 32] {
    if let Some(s) = list.as_str() {
        let raw = (0..64)
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect::<Vec<_>>();
        let mut out = [0u8; 32];
        out.copy_from_slice(&raw);
        return out;
    }
    let arr = list.as_array().expect("template hash array");
    let mut out = [0u8; 32];
    for (i, v) in arr.iter().enumerate() {
        out[i] = v.as_u64().unwrap() as u8;
    }
    out
}

fn compile(silverc: &Path, sil: &Path, ctor: serde_json::Value) -> Compiled {
    let n = COMPILE_SEQ.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "chess-fee-{}-{}-{}",
        std::process::id(),
        sil.file_stem().unwrap().to_string_lossy(),
        n
    ));
    std::fs::create_dir_all(&dir).expect("temp dir");
    let ctor_path = dir.join("ctor.json");
    let out_path = dir.join("out.json");
    std::fs::write(&ctor_path, ctor.to_string()).unwrap();
    let compiled = Command::new(silverc)
        .arg(sil)
        .arg("--ctor")
        .arg(&ctor_path)
        .arg("-o")
        .arg(&out_path)
        .output()
        .expect("silverc");
    assert!(
        compiled.status.success(),
        "silverc failed for {}: {}",
        sil.display(),
        String::from_utf8_lossy(&compiled.stderr)
    );
    let doc: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&out_path).unwrap()).unwrap();
    let contract = doc["contracts"].as_object().unwrap().values().next().unwrap();
    let bytecode = contract["compiled"]["bytecode"]
        .as_array()
        .expect("bytecode")
        .iter()
        .map(|v| v.as_u64().unwrap() as u8)
        .collect::<Vec<_>>();
    let span = &contract["compiled"]["state_span"];
    let offset = span["offset"].as_u64().unwrap() as usize;
    let len = span["len"].as_u64().unwrap() as usize;
    let prefix = bytecode[..offset].to_vec();
    let suffix = bytecode[offset + len..].to_vec();
    let th = contract
        .get("template_hash")
        .or_else(|| contract["compiled"].get("template_hash"))
        .expect("template_hash");
    Compiled {
        bytecode,
        prefix,
        suffix,
        template_hash: hex_to_32(th),
        tags: contract["entries"].clone(),
    }
}

fn mux_ctor(
    templates: &FamilyTemplates,
    status: i64,
    turn: i64,
    white_left: i64,
    last_move_daa: i64,
    fee_bps: i64,
    pending_src: i64,
    pending_dst: i64,
    ply: i64,
) -> serde_json::Value {
    let white = xonly(&WHITE_SECRET);
    let black = xonly(&BLACK_SECRET);
    let owner = xonly(&OWNER_SECRET);
    serde_json::json!([
        bytes_arg(&templates.mux),
        bytes_arg(&templates.routes),
        bytes_arg(&white),
        bytes_arg(&black),
        bytes_arg(&START_BOARD),
        int_arg(turn),
        int_arg(status),
        int_arg(50_000_000),
        bytes_arg(&[1, 1, 1, 1]),
        int_arg(-1),
        int_arg(pending_src),
        int_arg(pending_dst),
        int_arg(0),
        int_arg(0),
        int_arg(3),
        int_arg(white_left),
        int_arg(6000),
        int_arg(last_move_daa),
        int_arg(ply),
        int_arg(fee_bps),
        bytes_arg(&owner),
    ])
}

struct FamilyTemplates {
    mux: [u8; 32],
    routes: [u8; 256],
    pawn: [u8; 32],
}

fn load_templates(silverc: &Path, root: &Path) -> FamilyTemplates {
    let check = root.join("silverc-check/chess_mux.ctor.json");
    let ctor: serde_json::Value = serde_json::from_slice(&std::fs::read(&check).unwrap()).unwrap();
    let mux = list32(&ctor[0]["value"]);
    let routes_val = ctor[1]["value"].as_array().unwrap();
    let mut routes = [0u8; 256];
    for (i, v) in routes_val.iter().enumerate() {
        routes[i] = v.as_u64().unwrap() as u8;
    }
    let mut pawn = [0u8; 32];
    pawn.copy_from_slice(&routes[..32]);
    // Touch silverc so a stale pin is obvious.
    let compiled = compile(
        silverc,
        &root.join("chess/chess_mux.sil"),
        ctor,
    );
    assert_eq!(compiled.template_hash, mux, "pinned mux template_hash");
    FamilyTemplates { mux, routes, pawn }
}

fn list32(value: &serde_json::Value) -> [u8; 32] {
    let arr = value.as_array().unwrap();
    let mut out = [0u8; 32];
    for (i, v) in arr.iter().enumerate() {
        out[i] = v.as_u64().unwrap() as u8;
    }
    out
}

fn push_bytes(data: &[u8]) -> Vec<u8> {
    let flags = super::post_toccata_flags();
    let mut builder = ScriptBuilder::with_flags(flags);
    builder.add_data_with_push_opcode(data).expect("push");
    builder.drain()
}

fn push_i64(value: i64) -> Vec<u8> {
    let flags = super::post_toccata_flags();
    let mut builder = ScriptBuilder::with_flags(flags);
    builder.add_i64(value).expect("int");
    builder.drain()
}

fn satisfier(parts: &[Vec<u8>], tag: [u8; 4]) -> Vec<u8> {
    let mut out = Vec::new();
    for part in parts {
        out.extend(part);
    }
    out.extend(push_bytes(&tag));
    out
}

fn p2sh_script(redeem: &[u8], sat: &[u8]) -> Vec<u8> {
    pay_to_script_hash_signature_script_with_flags(
        redeem.to_vec(),
        sat.to_vec(),
        super::post_toccata_flags(),
    )
    .expect("p2sh script")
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

fn tx_from(lock_time: u64, leg: &Leg, outputs: &[Paid]) -> (Transaction, Vec<UtxoEntry>) {
    let input = TransactionInput::new_with_compute_budget(
        TransactionOutpoint {
            transaction_id: TransactionId::from_bytes(OUTPOINT),
            index: 0,
        },
        leg.script.clone(),
        0,
        COMPUTE_BUDGET,
    );
    let entry = UtxoEntry::new(
        leg.value,
        pay_to_script_hash_script(&leg.redeem),
        SIM_DAA,
        false,
        Some(Hash::from_bytes(CID)),
    );
    let tx_outputs = outputs
        .iter()
        .map(|output| TransactionOutput {
            value: output.value,
            script_public_key: output.spk.clone(),
            covenant: output.covenant.then_some(CovenantBinding {
                authorizing_input: 0,
                covenant_id: Hash::from_bytes(CID),
            }),
        })
        .collect();
    let tx = Transaction::new(1, vec![input], tx_outputs, lock_time, Default::default(), 0, vec![]);
    (tx, vec![entry])
}

fn sighash(lock_time: u64, redeem: &[u8], value: u64, outputs: &[Paid]) -> [u8; 32] {
    let blank = Leg {
        redeem: redeem.to_vec(),
        script: Vec::new(),
        value,
    };
    let (tx, entries) = tx_from(lock_time, &blank, outputs);
    let populated = PopulatedTransaction::new(&tx, entries);
    let reused = SigHashReusedValuesUnsync::new();
    let hash = calc_schnorr_signature_hash(&populated, 0, SIG_HASH_ALL, &reused);
    let mut out = [0u8; 32];
    out.copy_from_slice(hash.as_bytes().as_slice());
    out
}

fn execute(lock_time: u64, leg: &Leg, outputs: &[Paid]) -> Result<(), String> {
    let (tx, entries) = tx_from(lock_time, leg, outputs);
    let populated = PopulatedTransaction::new(&tx, entries);
    let cache = Cache::new(16);
    let reused = SigHashReusedValuesUnsync::new();
    let cov = CovenantsContext::from_tx(&populated).map_err(|err| format!("{err:?}"))?;
    let ctx = EngineCtx::new(&cache)
        .with_reused(&reused)
        .with_covenants_ctx(&cov);
    let mut vm = TxScriptEngine::from_transaction_input(
        &populated,
        &populated.tx.inputs[0],
        0,
        &populated.entries[0],
        ctx,
        super::post_toccata_flags(),
    );
    vm.execute().map_err(|err| format!("{err:?}"))
}

fn cov_out(redeem: &[u8], value: u64) -> Paid {
    Paid {
        value,
        spk: pay_to_script_hash_script(redeem),
        covenant: true,
    }
}

fn plain_out(pubkey: &[u8; 32], value: u64) -> Paid {
    Paid {
        value,
        spk: p2pk(pubkey),
        covenant: false,
    }
}

fn setup() -> (PathBuf, PathBuf, FamilyTemplates) {
    let silverc = silverc_bin();
    assert_eq!(
        super::sha256_hex(&silverc),
        SILVERC_SHA256,
        "silverc is not the pinned compiler"
    );
    let root = contracts_next();
    let templates = load_templates(&silverc, &root);
    (silverc, root, templates)
}

fn compile_mux(
    silverc: &Path,
    root: &Path,
    templates: &FamilyTemplates,
    status: i64,
    turn: i64,
    white_left: i64,
    last_move_daa: i64,
    fee_bps: i64,
    pending_src: i64,
    pending_dst: i64,
    ply: i64,
) -> Compiled {
    compile(
        silverc,
        &root.join("chess/chess_mux.sil"),
        mux_ctor(
            templates,
            status,
            turn,
            white_left,
            last_move_daa,
            fee_bps,
            pending_src,
            pending_dst,
            ply,
        ),
    )
}

#[test]
fn owner_claim_accepts_a_legal_fee_and_refuses_the_three_faults() {
    let (silverc, root, templates) = setup();
    let fee_bps = 200i64;
    let game_value = 1_000_000_000u64;
    let fee = game_value * (fee_bps as u64) / 10_000;
    assert_eq!(fee, 20_000_000);
    let pay = game_value - fee;
    let held = compile_mux(&silverc, &root, &templates, 1, 0, 6000, 100, fee_bps, -1, -1, 0);
    let kept = compile_mux(&silverc, &root, &templates, 4, 0, 6000, 100, fee_bps, -1, -1, 0);
    assert_eq!(held.template_hash, templates.mux);
    assert_eq!(kept.prefix, held.prefix);
    assert_eq!(kept.suffix, held.suffix);
    let payout_tag = tag_of(&held.tags, "payout");
    let claim_tag = tag_of(&held.tags, "owner_claim");
    let white = xonly(&WHITE_SECRET);
    let owner = xonly(&OWNER_SECRET);

    let payout_outs = vec![cov_out(&kept.bytecode, fee), plain_out(&white, pay)];
    let payout_sat = satisfier(
        &[push_bytes(&held.prefix), push_bytes(&held.suffix)],
        payout_tag,
    );
    execute(
        200,
        &Leg {
            redeem: held.bytecode.clone(),
            script: p2sh_script(&held.bytecode, &payout_sat),
            value: game_value,
        },
        &payout_outs,
    )
    .expect("payout keeps the listed fee");

    let leave = (fee + 99) / 100;
    assert_eq!(leave, 200_000);
    let taken = fee - leave;
    let after = compile_mux(&silverc, &root, &templates, 4, 0, 6000, 100, fee_bps, -1, -1, 0);
    // successor redeem is identical at the same state; only the value changes
    let claim_outs = vec![cov_out(&after.bytecode, leave), plain_out(&owner, taken)];
    let hash = sighash(200, &kept.bytecode, fee, &claim_outs);
    let sat = satisfier(
        &[
            push_bytes(&sign(&OWNER_SECRET, &hash)),
            push_bytes(&kept.prefix),
            push_bytes(&kept.suffix),
        ],
        claim_tag,
    );
    execute(
        200,
        &Leg {
            redeem: kept.bytecode.clone(),
            script: p2sh_script(&kept.bytecode, &sat),
            value: fee,
        },
        &claim_outs,
    )
    .expect("owner claim accepted at the 1% floor");

    let too_low = vec![cov_out(&after.bytecode, leave - 1), plain_out(&owner, taken + 1)];
    let hash = sighash(200, &kept.bytecode, fee, &too_low);
    let sat = satisfier(
        &[
            push_bytes(&sign(&OWNER_SECRET, &hash)),
            push_bytes(&kept.prefix),
            push_bytes(&kept.suffix),
        ],
        claim_tag,
    );
    assert!(
        execute(
            200,
            &Leg {
                redeem: kept.bytecode.clone(),
                script: p2sh_script(&kept.bytecode, &sat),
                value: fee,
            },
            &too_low,
        )
        .is_err(),
        "must refuse a claim that leaves less than 1%"
    );

    let hash = sighash(200, &kept.bytecode, fee, &claim_outs);
    let sat = satisfier(
        &[
            push_bytes(&sign(&WHITE_SECRET, &hash)),
            push_bytes(&kept.prefix),
            push_bytes(&kept.suffix),
        ],
        claim_tag,
    );
    assert!(
        execute(
            200,
            &Leg {
                redeem: kept.bytecode.clone(),
                script: p2sh_script(&kept.bytecode, &sat),
                value: fee,
            },
            &claim_outs,
        )
        .is_err(),
        "must refuse a bad owner signature"
    );

    let over_cap = vec![
        cov_out(&after.bytecode, leave),
        plain_out(&owner, taken - FEE_CAP - 1),
    ];
    let hash = sighash(200, &kept.bytecode, fee, &over_cap);
    let sat = satisfier(
        &[
            push_bytes(&sign(&OWNER_SECRET, &hash)),
            push_bytes(&kept.prefix),
            push_bytes(&kept.suffix),
        ],
        claim_tag,
    );
    assert!(
        execute(
            200,
            &Leg {
                redeem: kept.bytecode.clone(),
                script: p2sh_script(&kept.bytecode, &sat),
                value: fee,
            },
            &over_cap,
        )
        .is_err(),
        "must refuse a network fee above FEE_CAP"
    );
}

#[test]
fn timeout_and_resign_and_a_pawn_move_still_pass() {
    let (silverc, root, templates) = setup();
    let live = compile_mux(&silverc, &root, &templates, 0, 0, 0, 100, 200, -1, -1, 0);
    let timed = compile_mux(&silverc, &root, &templates, 2, 0, 0, 100, 200, -1, -1, 0);
    assert_eq!(live.prefix, timed.prefix);
    let timeout_tag = tag_of(&live.tags, "timeout");
    let route_tag = tag_of(&live.tags, "route");
    let value = 100_000_000u64;

    let timeout_sat = satisfier(
        &[push_bytes(&live.prefix), push_bytes(&live.suffix)],
        timeout_tag,
    );
    execute(
        200,
        &Leg {
            redeem: live.bytecode.clone(),
            script: p2sh_script(&live.bytecode, &timeout_sat),
            value,
        },
        &[cov_out(&timed.bytecode, value)],
    )
    .expect("timeout still accepted");

    let moving = compile_mux(&silverc, &root, &templates, 0, 0, 6000, 100, 200, -1, -1, 0);
    let resigned = compile_mux(&silverc, &root, &templates, 2, 0, 6000, 100, 200, -1, -1, 0);
    let resign_outs = vec![cov_out(&resigned.bytecode, value)];
    let hash = sighash(200, &moving.bytecode, value, &resign_outs);
    let resign_sat = satisfier(
        &[
            push_i64(8),
            push_i64(-1),
            push_i64(-1),
            push_i64(-1),
            push_i64(-1),
            push_i64(0),
            push_i64(3),
            push_i64(0),
            push_i64(100),
            push_bytes(&sign(&WHITE_SECRET, &hash)),
            push_bytes(&xonly(&WHITE_SECRET)),
            push_bytes(&moving.prefix),
            push_bytes(&moving.suffix),
        ],
        route_tag,
    );
    execute(
        200,
        &Leg {
            redeem: moving.bytecode.clone(),
            script: p2sh_script(&moving.bytecode, &resign_sat),
            value,
        },
        &resign_outs,
    )
    .expect("resign still accepted");

    // e2-e4: mux routes the pawn worker, then the worker applies back to mux.
    let routed = compile(
        &silverc,
        &root.join("chess/chess_pawn.sil"),
        mux_ctor(&templates, 0, 0, 6000, 100, 200, 12, 28, 0),
    );
    assert_eq!(routed.template_hash, templates.pawn);
    let route_outs = vec![cov_out(&routed.bytecode, value)];
    let hash = sighash(200, &moving.bytecode, value, &route_outs);
    let move_sat = satisfier(
        &[
            push_i64(0),
            push_i64(4),
            push_i64(1),
            push_i64(4),
            push_i64(3),
            push_i64(0),
            push_i64(0),
            push_i64(0),
            push_i64(100),
            push_bytes(&sign(&WHITE_SECRET, &hash)),
            push_bytes(&xonly(&WHITE_SECRET)),
            push_bytes(&routed.prefix),
            push_bytes(&routed.suffix),
        ],
        route_tag,
    );
    execute(
        200,
        &Leg {
            redeem: moving.bytecode.clone(),
            script: p2sh_script(&moving.bytecode, &move_sat),
            value,
        },
        &route_outs,
    )
    .expect("mux route for a pawn move still accepted");

    // After e2-e4 the pawn has left e2, sits on e4, turn flips to black, ply 1.
    let mut next_board = START_BOARD;
    next_board[12] = 0;
    next_board[28] = 1;
    let mut applied_ctor = mux_ctor(&templates, 0, 1, 6000, 100, 200, -1, -1, 1);
    applied_ctor[4] = bytes_arg(&next_board);
    // en passant index is the passed square (4,2) = 20
    applied_ctor[9] = int_arg(20);
    let applied = compile(&silverc, &root.join("chess/chess_mux.sil"), applied_ctor);
    assert_eq!(applied.template_hash, templates.mux);
    let apply_tag = tag_of(&routed.tags, "apply");
    let apply_sat = satisfier(
        &[push_bytes(&applied.prefix), push_bytes(&applied.suffix)],
        apply_tag,
    );
    execute(
        200,
        &Leg {
            redeem: routed.bytecode.clone(),
            script: p2sh_script(&routed.bytecode, &apply_sat),
            value,
        },
        &[cov_out(&applied.bytecode, value)],
    )
    .expect("pawn apply for e2-e4 still accepted");
}
