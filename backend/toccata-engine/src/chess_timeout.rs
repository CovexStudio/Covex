//! ChessTimeout compiles with the pinned silverc when the keys are pubkey.
//! The engine accepts one simulated claim. The secret below is a test key,
//! the same shape as the other engine tests. Nothing is broadcast.

use super::{covenant_sighash, execute_covenant_tx, CovenantLeg, CovenantOutput};
use kaspa_consensus_core::hashing::sighash_type::SIG_HASH_ALL;

const SOURCE: &str = include_str!("../../../covenant/chess/ChessTimeout.sil");
const SECRET: [u8; 32] = [0x11; 32];

fn compile(deadline: i64, win: i64, fee: i64) -> (Vec<u8>, [u8; 4]) {
    let dir = std::env::temp_dir().join(format!("chess-timeout-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("temp dir");
    let silverc = std::env::var("SILVERC_PATH")
        .unwrap_or_else(|_| "/home/kasparov/.local/bin/silverc".to_string());
    let kp = secp256k1::Keypair::from_secret_key(
        secp256k1::SECP256K1,
        &secp256k1::SecretKey::from_slice(&SECRET).unwrap(),
    );
    let waiting = kp.x_only_public_key().0.serialize();
    let fee_key = [0x22u8; 32];
    let ctor = serde_json::json!([
        {"kind":"bytes","value":waiting,"data":waiting},
        {"kind":"int","value":deadline,"data":deadline},
        {"kind":"int","value":win,"data":win},
        {"kind":"int","value":fee,"data":fee},
        {"kind":"bytes","value":fee_key,"data":fee_key}
    ]);
    let sil = dir.join("source.sil");
    let args = dir.join("ctor.json");
    let out = dir.join("out.json");
    std::fs::write(&sil, SOURCE).unwrap();
    std::fs::write(&args, ctor.to_string()).unwrap();
    let compiled = std::process::Command::new(silverc)
        .arg(&sil)
        .arg("--constructor-args")
        .arg(&args)
        .arg("-o")
        .arg(&out)
        .output()
        .expect("silverc");
    assert!(
        compiled.status.success(),
        "silverc failed: {}",
        String::from_utf8_lossy(&compiled.stderr)
    );
    let doc: serde_json::Value = serde_json::from_slice(&std::fs::read(&out).unwrap()).unwrap();
    let contract = &doc["contracts"]["ChessTimeout"];
    let bytes = contract["compiled"]["bytecode"]
        .as_array()
        .expect("bytecode")
        .iter()
        .map(|v| v.as_u64().unwrap() as u8)
        .collect::<Vec<_>>();
    let tag_hex = contract["entries"]["claim"]["dispatch_tag"]
        .as_str()
        .expect("tag");
    assert_eq!(tag_hex.len(), 8, "dispatch tag {tag_hex}");
    let mut tag = [0u8; 4];
    for i in 0..4 {
        tag[i] = u8::from_str_radix(&tag_hex[i * 2..i * 2 + 2], 16).unwrap();
    }
    assert!(bytes.len() > 40 && bytes.len() < 400, "pubkey ChessTimeout length {}", bytes.len());
    assert!(bytes.starts_with(&[0x76, 0x04]), "stateless dispatch prefix");
    assert_eq!(&bytes[2..6], &tag);
    (bytes, tag)
}

const LOCK_TIME: u64 = 474_165_565;

fn claim_witness(covenant_id: [u8; 32], redeem: &[u8], tag: [u8; 4], outputs: &[CovenantOutput]) -> Vec<u8> {
    let sighash = covenant_sighash(covenant_id, redeem, 1_000, LOCK_TIME, 0, outputs).expect("sighash");
    let kp = secp256k1::Keypair::from_secret_key(
        secp256k1::SECP256K1,
        &secp256k1::SecretKey::from_slice(&SECRET).unwrap(),
    );
    let msg = secp256k1::Message::from_digest_slice(&sighash).unwrap();
    let sig = kp.sign_schnorr(msg);
    let mut witness = Vec::with_capacity(71);
    witness.push(65);
    witness.extend_from_slice(sig.as_ref());
    witness.push(SIG_HASH_ALL.to_u8());
    witness.push(4);
    witness.extend_from_slice(&tag);
    witness
}

fn outputs(redeem: &[u8]) -> Vec<CovenantOutput> {
    vec![
        CovenantOutput {
            redeem: redeem.to_vec(),
            value: 900,
        },
        CovenantOutput {
            redeem: vec![0x51],
            value: 100,
        },
    ]
}

#[test]
fn claim_accepts_one_simulated_signature_and_rejects_a_late_deadline() {
    let (redeem, tag) = compile(100, 900, 100);
    let outs = outputs(&redeem);
    let witness = claim_witness([7u8; 32], &redeem, tag, &outs);
    execute_covenant_tx(
        [7u8; 32],
        CovenantLeg {
            redeem: redeem.clone(),
            witness: witness.clone(),
            value: 1_000,
        },
        LOCK_TIME,
        0,
        &outs,
    )
    .expect("claim accepted");

    let one = vec![CovenantOutput {
        redeem: redeem.clone(),
        value: 1_000,
    }];
    let one_witness = claim_witness([7u8; 32], &redeem, tag, &one);
    let missing = execute_covenant_tx(
        [7u8; 32],
        CovenantLeg {
            redeem: redeem.clone(),
            witness: one_witness,
            value: 1_000,
        },
        LOCK_TIME,
        0,
        &one,
    );
    assert!(missing.is_err(), "one output cannot satisfy two amount checks");

    let (late, late_tag) = compile(474_165_566, 900, 100);
    let late_outs = outputs(&late);
    let late_witness = claim_witness([7u8; 32], &late, late_tag, &late_outs);
    let rejected = execute_covenant_tx(
        [7u8; 32],
        CovenantLeg {
            redeem: late,
            witness: late_witness,
            value: 1_000,
        },
        LOCK_TIME,
        0,
        &late_outs,
    );
    assert!(rejected.is_err(), "a deadline past the simulated DAA must fail");
}

fn hex_of(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[test]
fn claim_accepts_under_the_indexed_covenant_id() {
    let (redeem, tag) = compile(100, 900, 100);
    let id_hex = "c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8";
    let raw = (0..32)
        .map(|i| u8::from_str_radix(&id_hex[i * 2..i * 2 + 2], 16).unwrap())
        .collect::<Vec<_>>();
    let mut id = [0u8; 32];
    id.copy_from_slice(&raw);
    let outs = outputs(&redeem);
    let witness = claim_witness(id, &redeem, tag, &outs);
    execute_covenant_tx(
        id,
        CovenantLeg {
            redeem: redeem.clone(),
            witness: witness.clone(),
            value: 1_000,
        },
        LOCK_TIME,
        0,
        &outs,
    )
    .expect("indexed claim accepted");
    let kp = secp256k1::Keypair::from_secret_key(
        secp256k1::SECP256K1,
        &secp256k1::SecretKey::from_slice(&SECRET).unwrap(),
    );
    let pubkey = kp.x_only_public_key().0.serialize();
    assert_eq!(redeem.len(), 82);
    assert_eq!(witness.len(), 71);
    assert!(hex_of(&witness).ends_with("0104dd9ab092"));
    assert_eq!(
        hex_of(&pubkey),
        "4f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa"
    );
}
