//! Local engine accept of the hash-pin WinnerPayout source.
//!
//! silverc compiles the frontend source. This module builds one Groth16
//! verifying key, recompiles with blake2b of that key, and replays both
//! entries through [`super::execute_replay`]. Nothing is broadcast. The
//! website fund stays closed. This is not a prover service.

use std::fs;
use std::path::PathBuf;
use std::process::Command;

use ark_bn254::{Bn254, Fr};
use ark_groth16::{Groth16, VerifyingKey};
use ark_relations::gr1cs::{ConstraintSynthesizer, ConstraintSystemRef, SynthesisError, Variable};
use ark_relations::lc;
use ark_serialize::{CanonicalDeserialize, CanonicalSerialize};
use ark_std::rand::{SeedableRng, rngs::StdRng};
use blake2b_simd::Params;
use kaspa_consensus_core::hashing::sighash::{SigHashReusedValuesUnsync, calc_schnorr_signature_hash};
use kaspa_consensus_core::hashing::sighash_type::SIG_HASH_ALL;
use kaspa_consensus_core::tx::{
    PopulatedTransaction, ScriptPublicKey, Transaction, TransactionId, TransactionInput,
    TransactionOutpoint, TransactionOutput, UtxoEntry,
};
use kaspa_txscript::script_builder::ScriptBuilder;
use kaspa_txscript::{pay_to_script_hash_script, pay_to_script_hash_signature_script_with_flags};
use secp256k1::{Keypair, Message, SecretKey, SECP256K1};
use serde_json::Value;

const SILVERC: &str = "/home/kasparov/.local/bin/silverc";
const SILVERC_SHA256: &str = "1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f";
const SOURCE_JS: &str = include_str!("../../../frontend/src/lib/winnerPayout.js");

const INPUT_SOMPI: u64 = 100_000_000;
const MINER_FEE: u64 = 1_000;
const OUTPUT_SOMPI: u64 = INPUT_SOMPI - MINER_FEE;
const TIMEOUT: i64 = 100;
const PAY_SIGOP: u8 = 160;
const REFUND_SIGOP: u8 = 1;
const REFUND_SEQUENCE: u64 = 100;
const PAY_TAG: [u8; 4] = [0xd3, 0xc3, 0x86, 0xa5];
const REFUND_TAG: [u8; 4] = [0x17, 0xa2, 0x02, 0x7b];
const SAMPLE_HASH: [u8; 32] = [0x02; 32];

struct BindCircuit {
    public: Option<Fr>,
}

impl ConstraintSynthesizer<Fr> for BindCircuit {
    fn generate_constraints(self, cs: ConstraintSystemRef<Fr>) -> Result<(), SynthesisError> {
        let public = cs.new_input_variable(|| self.public.ok_or(SynthesisError::AssignmentMissing))?;
        // One tautology keeps the QAP non-empty. The proof still binds this
        // public input. The script, not the circuit, checks the payout.
        cs.enforce_r1cs_constraint(
            || lc!() + public,
            || lc!() + Variable::One,
            || lc!() + public,
        )?;
        Ok(())
    }
}

struct Artifacts {
    vk_bytes: Vec<u8>,
    proof: Vec<u8>,
    wrong_proof: Vec<u8>,
    redeem: Vec<u8>,
    funder: [u8; 32],
    funder_secret: [u8; 32],
    winner: [u8; 32],
    statement: [u8; 32],
}

fn winner_source() -> &'static str {
    const MARKER: &str = "export const WINNER_PAYOUT_SOURCE = `";
    let start = SOURCE_JS.find(MARKER).expect("winner source marker") + MARKER.len();
    let rest = &SOURCE_JS[start..];
    let end = rest.find("`;").expect("winner source end");
    let source = &rest[..end];
    assert!(source.starts_with("pragma silverscript ^0.1.0;\n"));
    assert!(source.ends_with("}\n"));
    assert!(source.contains("byte[32] verifyingKeyHash"));
    assert!(!source.contains("byte[] verifyingKey,"));
    source
}

fn assert_silverc_pin() {
    let out = Command::new("sha256sum").arg(SILVERC).output().expect("sha256sum silverc");
    assert!(out.status.success(), "sha256sum failed");
    let text = String::from_utf8(out.stdout).expect("sha256sum utf8");
    assert!(
        text.starts_with(SILVERC_SHA256),
        "silverc pin moved: {text}"
    );
}

fn blake2b32(bytes: &[u8]) -> [u8; 32] {
    let hash = Params::new().hash_length(32).hash(bytes);
    let mut out = [0u8; 32];
    out.copy_from_slice(hash.as_bytes());
    out
}

fn masked_public(winner: &[u8; 32], statement: &[u8; 32], match_id: &[u8; 32]) -> (Fr, [u8; 32]) {
    let mut preimage = Vec::with_capacity(104);
    preimage.extend_from_slice(winner);
    preimage.extend_from_slice(&INPUT_SOMPI.to_le_bytes());
    preimage.extend_from_slice(statement);
    preimage.extend_from_slice(match_id);
    let mut masked = blake2b32(&preimage);
    // The redeem's mask is 31 0xff bytes and a final 0x1f. AND is bytewise,
    // so byte 31 is the high byte of the little-endian field element.
    masked[31] &= 0x1f;
    let public = Fr::deserialize_uncompressed(&masked[..]).expect("masked digest is a canonical field element");
    let mut roundtrip = Vec::new();
    public.serialize_uncompressed(&mut roundtrip).expect("serialize public input");
    assert_eq!(roundtrip, masked);
    (public, masked)
}

fn prove(public: Fr) -> (VerifyingKey<Bn254>, Vec<u8>, Vec<u8>, Vec<u8>) {
    let mut rng = StdRng::seed_from_u64(0xC0_7E);
    let pk = Groth16::<Bn254>::generate_random_parameters_with_reduction(
        BindCircuit { public: None },
        &mut rng,
    )
    .expect("groth16 setup");
    let vk = pk.vk.clone();
    let proof = Groth16::<Bn254>::create_random_proof_with_reduction(
        BindCircuit { public: Some(public) },
        &pk,
        &mut rng,
    )
    .expect("groth16 prove");
    let wrong = Groth16::<Bn254>::create_random_proof_with_reduction(
        BindCircuit { public: Some(public + Fr::from(1u64)) },
        &pk,
        &mut rng,
    )
    .expect("groth16 wrong prove");
    let pvk = ark_groth16::prepare_verifying_key(&vk);
    assert!(
        Groth16::<Bn254>::verify_proof(&pvk, &proof, &[public]).expect("local verify")
    );
    assert!(
        !Groth16::<Bn254>::verify_proof(&pvk, &wrong, &[public]).expect("local wrong verify")
    );
    let mut vk_bytes = Vec::new();
    vk.serialize_compressed(&mut vk_bytes).expect("serialize vk");
    let mut proof_bytes = Vec::new();
    proof.serialize_compressed(&mut proof_bytes).expect("serialize proof");
    let mut wrong_bytes = Vec::new();
    wrong.serialize_compressed(&mut wrong_bytes).expect("serialize wrong proof");
    assert_eq!(vk_bytes.len(), 296, "one public input compresses to 296 bytes");
    assert_eq!(proof_bytes.len(), 128, "compressed proof is 128 bytes");
    assert_eq!(wrong_bytes.len(), 128);
    (vk, vk_bytes, proof_bytes, wrong_bytes)
}

fn json_bytes(bytes: &[u8]) -> String {
    let nums: Vec<String> = bytes.iter().map(|b| b.to_string()).collect();
    let list = nums.join(",");
    format!(r#"{{"kind":"bytes","value":[{list}],"data":[{list}]}}"#)
}

fn compile_redeem(vk_hash: &[u8; 32], funder: &[u8; 32], match_id: &[u8; 32]) -> Vec<u8> {
    assert_silverc_pin();
    let dir: PathBuf = std::env::temp_dir().join(format!("winner-payout-engine-{}", std::process::id()));
    fs::create_dir_all(&dir).expect("temp dir");
    let source_path = dir.join("WinnerPayout.sil");
    let ctor_path = dir.join("ctor.json");
    let out_path = dir.join("out.json");
    fs::write(&source_path, winner_source()).expect("write source");
    let ctor = format!(
        "[{}, {{\"kind\":\"int\",\"value\":{MINER_FEE},\"data\":{MINER_FEE}}}, {}, {{\"kind\":\"int\",\"value\":{TIMEOUT},\"data\":{TIMEOUT}}}, {}]",
        json_bytes(vk_hash),
        json_bytes(funder),
        json_bytes(match_id),
    );
    fs::write(&ctor_path, ctor).expect("write ctor");
    let compiled = Command::new(SILVERC)
        .arg(&source_path)
        .arg("--constructor-args")
        .arg(&ctor_path)
        .arg("-o")
        .arg(&out_path)
        .output()
        .expect("run silverc");
    assert!(
        compiled.status.success(),
        "silverc failed\n{}\n{}",
        String::from_utf8_lossy(&compiled.stdout),
        String::from_utf8_lossy(&compiled.stderr),
    );
    let doc: Value = serde_json::from_str(&fs::read_to_string(&out_path).expect("read silverc json"))
        .expect("silverc json");
    let contract = &doc["contracts"]["WinnerPayout"];
    let pay_tag = contract["entries"]["pay"]["dispatch_tag"].as_str().expect("pay tag");
    let refund_tag = contract["entries"]["refund"]["dispatch_tag"].as_str().expect("refund tag");
    assert_eq!(pay_tag, "d3c386a5");
    assert_eq!(refund_tag, "17a2027b");
    let nums = contract["compiled"]["bytecode"].as_array().expect("bytecode array");
    let redeem: Vec<u8> = nums.iter().map(|n| {
        let v = n.as_u64().expect("bytecode byte");
        assert!(v <= 255);
        v as u8
    }).collect();
    let _ = fs::remove_dir_all(&dir);
    redeem
}

fn executed_a6(bytes: &[u8]) -> usize {
    let mut count = 0;
    let mut i = 0;
    while i < bytes.len() {
        let op = bytes[i];
        if (1..=75).contains(&op) {
            i += 1 + op as usize;
            continue;
        }
        if op == 0x4c {
            i += 2 + bytes[i + 1] as usize;
            continue;
        }
        if op == 0x4d {
            i += 3 + (bytes[i + 1] as usize | ((bytes[i + 2] as usize) << 8));
            continue;
        }
        if op == 0x4e {
            let len = bytes[i + 1] as usize
                | ((bytes[i + 2] as usize) << 8)
                | ((bytes[i + 3] as usize) << 16)
                | ((bytes[i + 4] as usize) << 24);
            i += 5 + len;
            continue;
        }
        if op == 0xa6 {
            count += 1;
        }
        i += 1;
    }
    count
}

fn assert_mask_on_top(redeem: &[u8]) {
    let mut mask = [0xffu8; 32];
    mask[31] = 0x1f;
    let pos = redeem.windows(32).position(|w| w == mask).expect("mask constant");
    assert!(pos > 0, "mask has no push opcode");
    assert_eq!(redeem[pos - 1], 0x20, "mask is not a 32-byte push");
    assert_eq!(redeem[pos - 2], 0xaa, "blake2b does not feed the mask");
    assert_eq!(redeem[pos - 3], 0x76, "digest is not duplicated before blake2b");
    assert_eq!(
        &redeem[pos + 32..pos + 35],
        &[0x78, 0x78, 0x84],
        "mask is not copied over the digest and then ANDed"
    );
}

fn xonly(secret: &[u8; 32]) -> [u8; 32] {
    let sk = SecretKey::from_slice(secret).expect("secret");
    let kp = Keypair::from_secret_key(SECP256K1, &sk);
    kp.x_only_public_key().0.serialize()
}

fn build_artifacts() -> Artifacts {
    let winner = [0x22u8; 32];
    let statement = [0x33u8; 32];
    let match_id = [0u8; 32];
    let funder_secret = [0x11u8; 32];
    let funder = xonly(&funder_secret);
    let (public, _masked) = masked_public(&winner, &statement, &match_id);
    let (_vk, vk_bytes, proof, wrong_proof) = prove(public);
    let vk_hash = blake2b32(&vk_bytes);
    assert_ne!(vk_hash, SAMPLE_HASH);
    let redeem = compile_redeem(&vk_hash, &funder, &match_id);
    assert_eq!(redeem.len(), 333, "redeem length changed");
    assert!(redeem.len() <= 520);
    assert_eq!(executed_a6(&redeem), 1);
    assert_eq!(&redeem[..6], &[0x76, 0x04, PAY_TAG[0], PAY_TAG[1], PAY_TAG[2], PAY_TAG[3]]);
    assert!(redeem.windows(4).any(|w| w == REFUND_TAG));
    assert!(
        redeem.windows(32).any(|w| w == vk_hash.as_slice()),
        "constructor hash is not blake2b of the verifying key"
    );
    assert!(!redeem.windows(32).any(|w| w == SAMPLE_HASH.as_slice()));
    assert_mask_on_top(&redeem);
    Artifacts {
        vk_bytes,
        proof,
        wrong_proof,
        redeem,
        funder,
        funder_secret,
        winner,
        statement,
    }
}

fn push_witness(items: &[&[u8]]) -> Vec<u8> {
    let flags = super::post_toccata_flags();
    let mut sb = ScriptBuilder::with_flags(flags);
    for item in items {
        sb.add_data(item).expect("witness push");
    }
    sb.drain()
}

fn signature_script(redeem: &[u8], satisfier: Vec<u8>) -> Vec<u8> {
    pay_to_script_hash_signature_script_with_flags(redeem.to_vec(), satisfier, super::post_toccata_flags())
        .expect("p2sh signature script")
}

fn p2pk_script(key: &[u8; 32]) -> Vec<u8> {
    let mut script = Vec::with_capacity(34);
    script.push(0x20);
    script.extend_from_slice(key);
    script.push(0xac);
    script
}

fn le_u16(buf: &mut Vec<u8>, v: u16) {
    buf.extend_from_slice(&v.to_le_bytes());
}
fn le_u32(buf: &mut Vec<u8>, v: u32) {
    buf.extend_from_slice(&v.to_le_bytes());
}
fn le_u64(buf: &mut Vec<u8>, v: u64) {
    buf.extend_from_slice(&v.to_le_bytes());
}

fn replay_blob(sig_script: Vec<u8>, sequence: u64, sigop: u8, output_key: &[u8; 32], output_value: u64, redeem: &[u8]) -> Vec<u8> {
    let lock = pay_to_script_hash_script(redeem);
    let mut buf = Vec::new();
    le_u16(&mut buf, 0);
    le_u64(&mut buf, 0);
    le_u32(&mut buf, 0);
    le_u16(&mut buf, 1);
    buf.extend_from_slice(&[4u8; 32]);
    le_u32(&mut buf, 0);
    le_u64(&mut buf, sequence);
    buf.push(sigop);
    le_u32(&mut buf, sig_script.len() as u32);
    buf.extend_from_slice(&sig_script);
    le_u64(&mut buf, INPUT_SOMPI);
    le_u16(&mut buf, lock.version());
    le_u32(&mut buf, lock.script().len() as u32);
    buf.extend_from_slice(lock.script());
    le_u64(&mut buf, 474_165_565);
    buf.push(0);
    le_u16(&mut buf, 1);
    le_u64(&mut buf, output_value);
    le_u16(&mut buf, 0);
    let out_script = p2pk_script(output_key);
    le_u32(&mut buf, out_script.len() as u32);
    buf.extend_from_slice(&out_script);
    le_u16(&mut buf, 0);
    buf
}

fn pay_script(art: &Artifacts, proof: &[u8]) -> Vec<u8> {
    let satisfier = push_witness(&[
        proof,
        &art.winner,
        &art.statement,
        &art.vk_bytes,
        &PAY_TAG,
    ]);
    signature_script(&art.redeem, satisfier)
}

fn sign_refund(art: &Artifacts, secret: &[u8; 32], output_value: u64) -> [u8; 64] {
    let lock = pay_to_script_hash_script(&art.redeem);
    let blank = TransactionInput::new(
        TransactionOutpoint {
            transaction_id: TransactionId::from_bytes([4u8; 32]),
            index: 0,
        },
        vec![],
        REFUND_SEQUENCE,
        REFUND_SIGOP,
    );
    let output = TransactionOutput {
        value: output_value,
        script_public_key: ScriptPublicKey::from_vec(0, p2pk_script(&art.funder)),
        covenant: None,
    };
    let tx = Transaction::new(0, vec![blank], vec![output], 0, Default::default(), 0, vec![]);
    let entry = UtxoEntry::new(INPUT_SOMPI, lock, 474_165_565, false, None);
    let populated = PopulatedTransaction::new(&tx, vec![entry]);
    let reused = SigHashReusedValuesUnsync::new();
    let sighash = calc_schnorr_signature_hash(&populated, 0, SIG_HASH_ALL, &reused);
    let sk = SecretKey::from_slice(secret).expect("refund secret");
    let kp = Keypair::from_secret_key(SECP256K1, &sk);
    let msg = Message::from_digest_slice(sighash.as_bytes().as_slice()).expect("sighash");
    let sig = kp.sign_schnorr(msg);
    let mut out = [0u8; 64];
    out.copy_from_slice(sig.as_ref());
    out
}

fn refund_script(art: &Artifacts, secret: &[u8; 32], output_value: u64) -> Vec<u8> {
    let sig = sign_refund(art, secret, output_value);
    let mut sig65 = [0u8; 65];
    sig65[..64].copy_from_slice(&sig);
    sig65[64] = SIG_HASH_ALL.to_u8();
    let satisfier = push_witness(&[&sig65, &REFUND_TAG]);
    signature_script(&art.redeem, satisfier)
}

#[test]
fn winner_payout_pay_and_refund_are_accepted_by_the_engine() {
    let art = build_artifacts();
    let pay = replay_blob(
        pay_script(&art, &art.proof),
        0,
        PAY_SIGOP,
        &art.winner,
        OUTPUT_SOMPI,
        &art.redeem,
    );
    super::execute_replay(&pay).expect("pay replay");

    let refund = replay_blob(
        refund_script(&art, &art.funder_secret, OUTPUT_SOMPI),
        REFUND_SEQUENCE,
        REFUND_SIGOP,
        &art.funder,
        OUTPUT_SOMPI,
        &art.redeem,
    );
    super::execute_replay(&refund).expect("refund replay");

    let wrong_input = replay_blob(
        pay_script(&art, &art.wrong_proof),
        0,
        PAY_SIGOP,
        &art.winner,
        OUTPUT_SOMPI,
        &art.redeem,
    );
    let wrong_input_err = super::execute_replay(&wrong_input).expect_err("wrong public input must fail");
    assert!(
        wrong_input_err.contains("Zk") || wrong_input_err.contains("Verif") || wrong_input_err.contains("Failed"),
        "unexpected wrong-input error: {wrong_input_err}"
    );

    let wrong_key = replay_blob(
        refund_script(&art, &[0x44; 32], OUTPUT_SOMPI),
        REFUND_SEQUENCE,
        REFUND_SIGOP,
        &art.funder,
        OUTPUT_SOMPI,
        &art.redeem,
    );
    assert!(super::execute_replay(&wrong_key).is_err(), "wrong refund key must fail");

    let skim = replay_blob(
        pay_script(&art, &art.proof),
        0,
        PAY_SIGOP,
        &art.winner,
        OUTPUT_SOMPI - 1,
        &art.redeem,
    );
    assert!(super::execute_replay(&skim).is_err(), "output one sompi low must fail");
}
