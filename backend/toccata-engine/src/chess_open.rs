//! Open and Join for one chess game.
//!
//! League and Player are not used. The open coin holds the deposit, the
//! deadline, the clock and the mux template. Cancel and the deadline refund
//! pay only the opener. Join spends that coin plus the joiner's key and
//! creates one game coin worth twice the deposit. Nothing is broadcast.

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

const OPEN_SOURCE: &str = include_str!("../samples/chess/open/chess_open.sil");
const MUX_SOURCE: &str = include_str!("../samples/chess/443d519e/chess_mux.sil");
const SILVERC_SHA256: &str = "1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f";
const DEPOSIT: i64 = 1_000_000;
const REFUND_FEE: i64 = 10_000;
const DEADLINE: i64 = 1_000;
const CLOCK: i64 = 6_000;
const BOARD_HEX: &str = "04020305060302040101010101010101000000000000000000000000000000000000000000000000000000000000000009090909090909090c0a0b0d0e0b0a0c";

struct Compiled {
    bytecode: Vec<u8>,
    template_hash: [u8; 32],
    prefix: Vec<u8>,
    suffix: Vec<u8>,
    tags: Vec<(String, [u8; 4])>,
}

struct Fixture {
    open_redeem: Vec<u8>,
    mux_redeem: Vec<u8>,
    prefix: Vec<u8>,
    suffix: Vec<u8>,
    routes: Vec<u8>,
    cancel_tag: [u8; 4],
    refund_tag: [u8; 4],
    join_tag: [u8; 4],
    opener_secret: [u8; 32],
    opener: [u8; 32],
    joiner_secret: [u8; 32],
    joiner: [u8; 32],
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

fn player_ref(pubkey: &[u8; 32]) -> [u8; 32] {
    let owner = blake2b_32(pubkey);
    let mut joined = [0u8; 64];
    joined[..32].copy_from_slice(&owner);
    joined[32..].copy_from_slice(&owner);
    blake2b_32(&joined)
}

fn hex_bytes(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).expect("hex"))
        .collect()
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

fn compile_kept(silverc: &Path, name: &str, source: &str, args: serde_json::Value) -> Compiled {
    let dir = std::env::temp_dir().join(format!(
        "covex-open-{}-{}-{}",
        std::process::id(),
        name,
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock")
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).expect("scratch");
    let source_path = dir.join("source.sil");
    let args_path = dir.join("ctor.json");
    let out_path = dir.join("out.json");
    std::fs::write(&source_path, source).unwrap();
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
        "silverc failed for {name}: {}",
        String::from_utf8_lossy(&compiled.stderr)
    );
    let doc: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&out_path).unwrap()).unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    let contract = &doc["contracts"][name];
    let compiled = &contract["compiled"];
    let bytecode = json_bytes(&compiled["bytecode"]);
    let hash_bytes = json_bytes(&compiled["template_hash"]);
    let mut template_hash = [0u8; 32];
    template_hash.copy_from_slice(&hash_bytes);
    let offset = compiled["state_span"]["offset"].as_u64().unwrap() as usize;
    let len = compiled["state_span"]["len"].as_u64().unwrap() as usize;
    let prefix = bytecode[..offset].to_vec();
    let suffix = bytecode[offset + len..].to_vec();
    let mut tags = Vec::new();
    let entries = contract["entries"].as_object().unwrap();
    for (entry, value) in entries {
        let text = value["dispatch_tag"].as_str().unwrap();
        let raw = hex_bytes(text);
        let mut tag = [0u8; 4];
        tag.copy_from_slice(&raw);
        tags.push((entry.clone(), tag));
    }
    Compiled {
        bytecode,
        template_hash,
        prefix,
        suffix,
        tags,
    }
}

fn tag(tags: &[(String, [u8; 4])], name: &str) -> [u8; 4] {
    tags.iter()
        .find(|(entry, _)| entry == name)
        .unwrap_or_else(|| panic!("missing {name}"))
        .1
}

fn fixture(silverc: &Path, opener_is_white: i64) -> Fixture {
    let opener_secret = [0x11u8; 32];
    let joiner_secret = [0x22u8; 32];
    let opener = xonly(&opener_secret);
    let joiner = xonly(&joiner_secret);
    let board = hex_bytes(BOARD_HEX);
    assert_eq!(board.len(), 64, "starting board");
    let routes = vec![0x44u8; 288];
    let commitment = blake2b_32(&routes);
    let white = if opener_is_white == 1 {
        player_ref(&opener)
    } else {
        player_ref(&joiner)
    };
    let black = if opener_is_white == 1 {
        player_ref(&joiner)
    } else {
        player_ref(&opener)
    };
    let castle = vec![1u8, 1, 1, 1];
    let probe = compile_kept(
        silverc,
        "ChessMux",
        MUX_SOURCE,
        serde_json::json!([
            bytes_arg(&[0u8; 32]),
            bytes_arg(&routes),
            bytes_arg(&white),
            bytes_arg(&black),
            bytes_arg(&board),
            int_arg(0),
            int_arg(0),
            int_arg(CLOCK),
            bytes_arg(&castle),
            int_arg(-1),
            int_arg(-1),
            int_arg(-1),
            int_arg(0),
            int_arg(0),
            int_arg(3)
        ]),
    );
    let mux = compile_kept(
        silverc,
        "ChessMux",
        MUX_SOURCE,
        serde_json::json!([
            bytes_arg(&probe.template_hash),
            bytes_arg(&routes),
            bytes_arg(&white),
            bytes_arg(&black),
            bytes_arg(&board),
            int_arg(0),
            int_arg(0),
            int_arg(CLOCK),
            bytes_arg(&castle),
            int_arg(-1),
            int_arg(-1),
            int_arg(-1),
            int_arg(0),
            int_arg(0),
            int_arg(3)
        ]),
    );
    assert_eq!(
        mux.template_hash, probe.template_hash,
        "mux template depends on state"
    );
    assert_eq!(mux.prefix, probe.prefix, "mux prefix depends on state");
    assert_eq!(mux.suffix, probe.suffix, "mux suffix depends on state");
    let open = compile_kept(
        silverc,
        "ChessOpen",
        OPEN_SOURCE,
        serde_json::json!([
            bytes_arg(&opener),
            int_arg(DEPOSIT),
            int_arg(DEADLINE),
            int_arg(CLOCK),
            int_arg(opener_is_white),
            int_arg(REFUND_FEE),
            bytes_arg(&mux.template_hash),
            bytes_arg(&commitment)
        ]),
    );
    Fixture {
        open_redeem: open.bytecode,
        mux_redeem: mux.bytecode,
        prefix: mux.prefix,
        suffix: mux.suffix,
        routes,
        cancel_tag: tag(&open.tags, "cancel"),
        refund_tag: tag(&open.tags, "refund"),
        join_tag: tag(&open.tags, "join"),
        opener_secret,
        opener,
        joiner_secret,
        joiner,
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

fn push_bytes(data: &[u8]) -> Vec<u8> {
    let flags = super::post_toccata_flags();
    let mut builder = ScriptBuilder::with_flags(flags);
    builder.add_data_with_push_opcode(data).expect("push");
    builder.drain()
}

fn satisfier(pushes: &[Vec<u8>], tag: [u8; 4]) -> Vec<u8> {
    let mut out = Vec::new();
    for push in pushes {
        out.extend(push_bytes(push));
    }
    out.extend(push_bytes(&tag));
    out
}

fn p2sh_script(redeem: &[u8], satisfier: &[u8]) -> Vec<u8> {
    pay_to_script_hash_signature_script_with_flags(
        redeem.to_vec(),
        satisfier.to_vec(),
        super::post_toccata_flags(),
    )
    .expect("p2sh script")
}

fn tx_from(lock_time: u64, legs: &[Leg], outputs: &[Paid]) -> (Transaction, Vec<UtxoEntry>) {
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
    let tx = Transaction::new(
        0,
        inputs,
        tx_outputs,
        lock_time,
        Default::default(),
        0,
        vec![],
    );
    (tx, entries)
}

fn sighash_at(lock_time: u64, legs: &[Leg], outputs: &[Paid], index: usize) -> [u8; 32] {
    let blank: Vec<Leg> = legs
        .iter()
        .map(|leg| Leg {
            script: Vec::new(),
            ..leg.clone()
        })
        .collect();
    let (tx, entries) = tx_from(lock_time, &blank, outputs);
    let populated = PopulatedTransaction::new(&tx, entries);
    let reused = SigHashReusedValuesUnsync::new();
    let hash = calc_schnorr_signature_hash(&populated, index, SIG_HASH_ALL, &reused);
    let mut out = [0u8; 32];
    out.copy_from_slice(hash.as_bytes().as_slice());
    out
}

fn execute(lock_time: u64, legs: &[Leg], outputs: &[Paid]) -> Result<(), String> {
    let (tx, entries) = tx_from(lock_time, legs, outputs);
    let populated = PopulatedTransaction::new(&tx, entries);
    let cache = Cache::new(16);
    let reused = SigHashReusedValuesUnsync::new();
    let cov = CovenantsContext::from_tx(&populated).map_err(|err| format!("{err:?}"))?;
    let flags = super::post_toccata_flags();
    for index in 0..populated.tx.inputs.len() {
        let ctx = EngineCtx::new(&cache)
            .with_reused(&reused)
            .with_covenants_ctx(&cov);
        let mut vm = TxScriptEngine::from_transaction_input(
            &populated,
            &populated.tx.inputs[index],
            index,
            &populated.entries[index],
            ctx,
            flags,
        );
        vm.execute()
            .map_err(|err| format!("input {index}: {err:?}"))?;
    }
    Ok(())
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

fn open_leg(fix: &Fixture, script: Vec<u8>, value: u64) -> Leg {
    Leg {
        spk: pay_to_script_hash_script(&fix.open_redeem),
        value,
        sequence: 0,
        sigop: super::COVENANT_SIGOP,
        covenant: Some(fix.covenant_id),
        script,
    }
}

fn plain_leg(pubkey: &[u8; 32], script: Vec<u8>, value: u64) -> Leg {
    Leg {
        spk: p2pk(pubkey),
        value,
        sequence: 0,
        sigop: 1,
        covenant: None,
        script,
    }
}

fn opener_out(pubkey: &[u8; 32], value: u64, covenant: bool) -> Paid {
    Paid {
        value,
        spk: p2pk(pubkey),
        covenant,
    }
}

fn game_out(fix: &Fixture, value: u64) -> Paid {
    Paid {
        value,
        spk: pay_to_script_hash_script(&fix.mux_redeem),
        covenant: true,
    }
}

fn cancel_script(fix: &Fixture, secret: &[u8; 32], lock_time: u64, outputs: &[Paid]) -> Vec<u8> {
    let leg = open_leg(fix, Vec::new(), DEPOSIT as u64);
    let hash = sighash_at(lock_time, &[leg], outputs, 0);
    let sig = sign(secret, &hash);
    p2sh_script(
        &fix.open_redeem,
        &satisfier(&[sig.to_vec()], fix.cancel_tag),
    )
}

fn refund_script(fix: &Fixture) -> Vec<u8> {
    p2sh_script(&fix.open_redeem, &satisfier(&[], fix.refund_tag))
}

fn join_script(fix: &Fixture) -> Vec<u8> {
    p2sh_script(
        &fix.open_redeem,
        &satisfier(
            &[
                fix.joiner.to_vec(),
                fix.routes.clone(),
                fix.prefix.clone(),
                fix.suffix.clone(),
            ],
            fix.join_tag,
        ),
    )
}

fn joiner_sig(fix: &Fixture, lock_time: u64, legs_for_hash: &[Leg], outputs: &[Paid]) -> Vec<u8> {
    let hash = sighash_at(lock_time, legs_for_hash, outputs, 1);
    push_bytes(&sign(&fix.joiner_secret, &hash))
}

#[test]
fn open_cancel_refund_and_join_follow_the_two_deposit_rules() {
    let silverc = silverc_bin();
    assert_eq!(
        super::sha256_hex(&silverc),
        SILVERC_SHA256,
        "silverc is not the pinned compiler"
    );
    let fix = fixture(&silverc, 1);
    let payout = (DEPOSIT - REFUND_FEE) as u64;
    let deposit = DEPOSIT as u64;
    let pot = deposit * 2;

    let back = vec![opener_out(&fix.opener, payout, false)];
    let cancel = cancel_script(&fix, &fix.opener_secret, 0, &back);
    execute(0, &[open_leg(&fix, cancel, deposit)], &back).expect("opener cancel");

    let wrong = cancel_script(&fix, &fix.joiner_secret, 0, &back);
    assert!(
        execute(0, &[open_leg(&fix, wrong, deposit)], &back).is_err(),
        "joiner cannot cancel"
    );

    let other = vec![opener_out(&fix.joiner, payout, false)];
    let misdirected = cancel_script(&fix, &fix.opener_secret, 0, &other);
    assert!(
        execute(0, &[open_leg(&fix, misdirected, deposit)], &other).is_err(),
        "cancel must pay the opener"
    );

    let full = vec![opener_out(&fix.opener, deposit, false)];
    let no_fee = cancel_script(&fix, &fix.opener_secret, 0, &full);
    assert!(
        execute(0, &[open_leg(&fix, no_fee, deposit)], &full).is_err(),
        "cancel amount is pinned"
    );

    let two = vec![
        opener_out(&fix.opener, payout / 2, false),
        opener_out(&fix.opener, payout / 2, false),
    ];
    let split = cancel_script(&fix, &fix.opener_secret, 0, &two);
    assert!(
        execute(0, &[open_leg(&fix, split, deposit)], &two).is_err(),
        "cancel is one output"
    );

    let bound = vec![opener_out(&fix.opener, payout, true)];
    let rebound = cancel_script(&fix, &fix.opener_secret, 0, &bound);
    assert!(
        execute(0, &[open_leg(&fix, rebound, deposit)], &bound).is_err(),
        "cancel is not a new covenant"
    );

    let early = refund_script(&fix);
    assert!(
        execute(
            DEADLINE as u64 - 1,
            &[open_leg(&fix, early.clone(), deposit)],
            &back
        )
        .is_err(),
        "refund waits for the deadline"
    );
    execute(DEADLINE as u64, &[open_leg(&fix, early, deposit)], &back)
        .expect("deadline refund pays the opener");
    let late_wrong = refund_script(&fix);
    assert!(
        execute(
            DEADLINE as u64,
            &[open_leg(&fix, late_wrong, deposit)],
            &other
        )
        .is_err(),
        "refund cannot pay the joiner"
    );

    let game = vec![game_out(&fix, pot)];
    let open_script = join_script(&fix);
    let unsigned_join = vec![
        open_leg(&fix, Vec::new(), deposit),
        plain_leg(&fix.joiner, Vec::new(), deposit),
    ];
    let joiner_script = joiner_sig(&fix, 0, &unsigned_join, &game);
    let joined = vec![
        open_leg(&fix, open_script, deposit),
        plain_leg(&fix.joiner, joiner_script, deposit),
    ];
    execute(0, &joined, &game).expect("equal join creates the game coin");

    let short = vec![game_out(&fix, pot - 1)];
    let short_open = join_script(&fix);
    let short_hash_legs = vec![
        open_leg(&fix, Vec::new(), deposit),
        plain_leg(&fix.joiner, Vec::new(), deposit),
    ];
    let short_sig = joiner_sig(&fix, 0, &short_hash_legs, &short);
    assert!(
        execute(
            0,
            &[
                open_leg(&fix, short_open, deposit),
                plain_leg(&fix.joiner, short_sig, deposit)
            ],
            &short,
        )
        .is_err(),
        "the game coin is worth 2D"
    );

    let unequal_open = join_script(&fix);
    let unequal_legs = vec![
        open_leg(&fix, Vec::new(), deposit),
        plain_leg(&fix.joiner, Vec::new(), deposit - 1),
    ];
    let unequal_sig = joiner_sig(&fix, 0, &unequal_legs, &game);
    assert!(
        execute(
            0,
            &[
                open_leg(&fix, unequal_open, deposit),
                plain_leg(&fix.joiner, unequal_sig, deposit - 1),
            ],
            &game,
        )
        .is_err(),
        "the joiner deposit must equal D"
    );

    let extra = vec![
        game_out(&fix, pot - payout),
        opener_out(&fix.opener, payout, false),
    ];
    let extra_open = join_script(&fix);
    let extra_legs = vec![
        open_leg(&fix, Vec::new(), deposit),
        plain_leg(&fix.joiner, Vec::new(), deposit),
    ];
    let extra_sig = joiner_sig(&fix, 0, &extra_legs, &extra);
    assert!(
        execute(
            0,
            &[
                open_leg(&fix, extra_open, deposit),
                plain_leg(&fix.joiner, extra_sig, deposit)
            ],
            &extra,
        )
        .is_err(),
        "join has no second output"
    );

    let black = fixture(&silverc, 0);
    let black_game = vec![game_out(&black, pot)];
    let black_open = join_script(&black);
    let black_legs = vec![
        open_leg(&black, Vec::new(), deposit),
        plain_leg(&black.joiner, Vec::new(), deposit),
    ];
    let black_sig = joiner_sig(&black, 0, &black_legs, &black_game);
    execute(
        0,
        &[
            open_leg(&black, black_open, deposit),
            plain_leg(&black.joiner, black_sig, deposit),
        ],
        &black_game,
    )
    .expect("join when the opener takes black");
}
