//! The covenant encoder. No node client is constructed here.

use super::{
    covenant_tx, execute_covenant, execute_covenant_exit, genesis_covenant_id, inspect_continuation_output,
    inspect_covenant_output,
    prepare_covenant_rpc, prepare_covenant_rpc_with_witness, submit_guard, CovenantLeg, CovenantOutput,
    COVENANT_OUTPOINT,
};
use kaspa_rpc_core::RpcTransaction;

const REDEEM: &[u8] = &[0x51];

fn outputs() -> Vec<CovenantOutput> {
    vec![CovenantOutput {
        redeem: REDEEM.to_vec(),
        value: 1_000,
    }]
}

fn sign(message: &[u8; 32], secret: &[u8; 32]) -> ([u8; 32], [u8; 64]) {
    let kp = secp256k1::Keypair::from_secret_key(
        secp256k1::SECP256K1,
        &secp256k1::SecretKey::from_slice(secret).unwrap(),
    );
    let msg = secp256k1::Message::from_digest_slice(message).unwrap();
    let sig = kp.sign_schnorr(msg);
    let mut raw = [0u8; 64];
    raw.copy_from_slice(sig.as_ref());
    (kp.x_only_public_key().0.serialize(), raw)
}

#[test]
fn the_rpc_transaction_keeps_the_covenant_binding() {
    let id = [7u8; 32];
    let (tx, _) = covenant_tx(id, REDEEM, &[], 1_000, 0, 1, COVENANT_OUTPOINT, &outputs()).expect("tx");
    let rpc = RpcTransaction::from(&tx);
    let binding = rpc.outputs[0].covenant.expect("rpc output keeps the covenant");
    assert_eq!(binding.0.authorizing_input, 0);
    assert_eq!(binding.0.covenant_id.as_bytes().as_slice(), &id);
    let refused = submit_guard(1, true, &COVENANT_OUTPOINT, "wss://node.example").expect_err("simulation");
    assert!(refused.contains("simulation"));
    assert!(submit_guard(1, false, &[5u8; 32], "wss://node.example").is_err());
    assert!(submit_guard(0, true, &[5u8; 32], "wss://node.example").is_err());
    assert!(submit_guard(1, true, &[5u8; 32], "").is_err());
    assert!(submit_guard(1, true, &[5u8; 32], "wss://node.example").is_ok());
}

#[test]
fn prepare_stops_before_a_client_when_the_outpoint_is_the_simulation_id() {
    let id = [7u8; 32];
    let preview = inspect_covenant_output(id, REDEEM, 1_000, 0, 1, COVENANT_OUTPOINT, &outputs(), None, None)
        .expect("preview");
    let (pubkey, signature) = sign(&preview.sighash, &[0x11u8; 32]);
    let refused = prepare_covenant_rpc(
        id,
        REDEEM,
        1_000,
        0,
        1,
        COVENANT_OUTPOINT,
        &outputs(),
        &pubkey,
        &signature,
        "wss://node.example",
    )
    .expect_err("simulation outpoint");
    assert!(refused.contains("simulation"));
}

#[test]
fn the_submit_transaction_carries_the_proven_probe_witness() {
    let redeem = hex_bytes("760481876f37876375516951676a68");
    let witness = hex_bytes("0481876f37");
    let id = [9u8; 32];
    let outpoint = [5u8; 32];
    let outputs = vec![CovenantOutput { redeem: redeem.clone(), value: 1_000 }];
    let preview = inspect_covenant_output(id, &redeem, 1_000, 0, 1, outpoint, &outputs, None, None).expect("preview");
    let (pubkey, signature) = sign(&preview.sighash, &[0x11u8; 32]);
    let rpc = prepare_covenant_rpc_with_witness(
        id,
        &redeem,
        1_000,
        0,
        1,
        outpoint,
        &outputs,
        &pubkey,
        &signature,
        "wss://node.example",
        &witness,
    )
    .expect("prepared");
    let script = &rpc.inputs[0].signature_script;
    assert!(script.windows(witness.len()).any(|part| part == witness.as_slice()));
    assert!(rpc.outputs[0].covenant.is_some());
    assert_eq!(rpc.inputs[0].sig_op_count, 0);
    assert_eq!(rpc.inputs[0].compute_budget, super::COVENANT_COMPUTE_BUDGET);
    let restored = kaspa_consensus_core::tx::Transaction::try_from(rpc).expect("version 1 mass");
    assert_eq!(restored.inputs[0].compute_commit.compute_budget(), Some(super::COVENANT_COMPUTE_BUDGET));
    assert!(restored.inputs[0].compute_commit.sig_op_count().is_none());
}

#[test]
fn a_plain_exit_rpc_has_no_covenant_and_no_sigop_count() {
    use super::prepare_plain_exit_rpc;
    let redeem = hex_bytes("760481876f37876375516951676a68");
    let witness = hex_bytes("0481876f37");
    let mut plain = vec![0xaa, 0x20];
    plain.extend_from_slice(&[2u8; 32]);
    plain.push(0x87);
    let rpc = prepare_plain_exit_rpc(&redeem, &witness, [5u8; 32], &plain, 17_000_000).expect("exit");
    assert!(rpc.outputs[0].covenant.is_none());
    assert_eq!(rpc.inputs[0].sig_op_count, 0);
    assert_eq!(rpc.inputs[0].compute_budget, super::COVENANT_COMPUTE_BUDGET);
    assert_eq!(rpc.version, 1);
    let restored = kaspa_consensus_core::tx::Transaction::try_from(rpc).expect("version 1 exit mass");
    assert!(restored.outputs[0].covenant.is_none());
}

#[test]
fn bound_outputs_require_version_one_for_every_non_simulated_outpoint() {
    let output = [CovenantOutput { redeem: REDEEM.to_vec(), value: 12_341_678 }];
    let id = [0xab; 32];
    for version in [0, 2, u16::MAX] {
        assert!(inspect_covenant_output(id, REDEEM, 12_345_678, 0, version, [5;32], &output, None, None).is_err());
        assert!(inspect_continuation_output(id, REDEEM, 12_345_678, 0, version, [5;32], &output, None, None).is_err());
    }
    assert!(covenant_tx(id, REDEEM, &[], 12_345_678, 0, 2, COVENANT_OUTPOINT, &output).is_err());
    let simulated = inspect_covenant_output(id, REDEEM, 12_345_678, 0, 0, COVENANT_OUTPOINT, &output, None, None)
        .expect("legacy local simulation");
    assert!(!simulated.may_submit && !simulated.submit);
}

#[test]
fn plain_version_zero_preserves_sigops_without_any_binding() {
    let (tx, _) = covenant_tx([7; 32], REDEEM, &[], 12_345_678, 0, 0, COVENANT_OUTPOINT, &outputs()).unwrap();
    let mut plain = RpcTransaction::from(&tx);
    plain.outputs[0].covenant = None;
    plain.outputs[0].value = 12_341_678;
    let restored = kaspa_consensus_core::tx::Transaction::try_from(plain).expect("plain version 0");
    assert_eq!(restored.inputs[0].compute_commit.sig_op_count(), Some(160));
    assert!(restored.inputs[0].compute_commit.compute_budget().is_none());
    assert!(restored.outputs[0].covenant.is_none());
    assert_eq!(restored.outputs[0].value, 12_341_678);
}

// The historical v2.0.1 conversion accepted this simulation shape. Keep
// its exact round trip as a compatibility check, never as spend evidence.
#[test]
fn a_version_0_rpc_input_keeps_the_sigop_count() {
    let redeem = hex_bytes("760481876f37876375516951676a68");
    let outputs = vec![CovenantOutput { redeem: redeem.clone(), value: 1_000 }];
    let (tx, _) = covenant_tx([7u8; 32], &redeem, &[], 1_000, 0, 0, COVENANT_OUTPOINT, &outputs).expect("tx");
    let rpc = RpcTransaction::from(&tx);
    assert_eq!(rpc.inputs[0].sig_op_count, 160);
    assert_eq!(rpc.inputs[0].compute_budget, 0);
    let restored = kaspa_consensus_core::tx::Transaction::try_from(rpc).expect("version 0 mass");
    assert_eq!(restored.inputs[0].compute_commit.sig_op_count(), Some(160));
    assert!(restored.inputs[0].compute_commit.compute_budget().is_none());
}

#[test]
fn the_probe_tag_passes_and_an_empty_witness_returns_early() {
    let redeem = hex_bytes("760481876f37876375516951676a68");
    let id = [9u8; 32];
    execute_covenant(
        id,
        CovenantLeg {
            redeem: redeem.clone(),
            witness: hex_bytes("0481876f37"),
            value: 1_000,
        },
        redeem.clone(),
        1_000,
    )
    .expect("tag witness");
    let refused = execute_covenant(
        id,
        CovenantLeg {
            redeem: redeem.clone(),
            witness: Vec::new(),
            value: 1_000,
        },
        redeem,
        1_000,
    )
    .expect_err("empty witness");
    assert!(refused.contains("InvalidStackOperation"), "{refused}");
}

#[test]
fn the_probe_covenant_output_spends_to_a_plain_script() {
    let redeem = hex_bytes("760481876f37876375516951676a68");
    let witness = hex_bytes("0481876f37");
    let mut plain = vec![0x20];
    plain.extend_from_slice(&[0u8; 32]);
    plain.push(0xac);
    execute_covenant_exit([9u8; 32], &redeem, &witness, 1_000, plain.clone(), 900).expect("plain exit");
    let refused = execute_covenant_exit([9u8; 32], &redeem, &[], 1_000, plain, 900).expect_err("empty witness");
    assert!(refused.contains("InvalidStackOperation"), "{refused}");
}

#[test]
fn the_probe_genesis_output_can_exit_to_a_plain_script() {
    use kaspa_consensus_core::hashing::covenant_id::covenant_id;
    use kaspa_consensus_core::tx::{
        CovenantBinding, PopulatedTransaction, Transaction, TransactionId, TransactionInput, TransactionOutpoint,
        TransactionOutput, UtxoEntry,
    };
    use kaspa_txscript::{pay_to_script_hash_script, pay_to_script_hash_signature_script_with_flags};

    let redeem = hex_bytes("760481876f37876375516951676a68");
    let witness = hex_bytes("0481876f37");
    let flags = super::post_toccata_flags();
    let sig = pay_to_script_hash_signature_script_with_flags(redeem.clone(), witness.clone(), flags).expect("sig");
    let plain_lock = pay_to_script_hash_script(&redeem);
    let mut plain_exit = vec![0x20];
    plain_exit.extend_from_slice(&[1u8; 32]);
    plain_exit.push(0xac);
    let outpoint = TransactionOutpoint {
        transaction_id: TransactionId::from_bytes([3u8; 32]),
        index: 0,
    };
    let seeded = TransactionOutput {
        value: 900,
        script_public_key: plain_lock.clone(),
        covenant: Some(CovenantBinding {
            authorizing_input: 0,
            covenant_id: kaspa_consensus_core::Hash::from_bytes([0u8; 32]),
        }),
    };
    let id = covenant_id(outpoint, std::iter::once((0u32, &seeded)));
    let genesis = Transaction::new(
        1,
        vec![TransactionInput::new(outpoint, sig, 0, 0)],
        vec![TransactionOutput {
            covenant: Some(CovenantBinding { authorizing_input: 0, covenant_id: id }),
            ..seeded
        }],
        0,
        Default::default(),
        0,
        vec![],
    );
    let populated = PopulatedTransaction::new(
        &genesis,
        vec![UtxoEntry::new(1_000, plain_lock, 474_165_565, false, None)],
    );
    kaspa_txscript::covenants::CovenantsContext::from_tx(&populated).expect("genesis id");
    let cache = kaspa_txscript::caches::Cache::new(16);
    let reused = kaspa_consensus_core::hashing::sighash::SigHashReusedValuesUnsync::new();
    let cov = kaspa_txscript::covenants::CovenantsContext::from_tx(&populated).expect("genesis context");
    let ctx = kaspa_txscript::engine_context::EngineCtx::new(&cache).with_reused(&reused).with_covenants_ctx(&cov);
    let mut vm = kaspa_txscript::TxScriptEngine::from_transaction_input(
        &populated,
        &populated.tx.inputs[0],
        0,
        &populated.entries[0],
        ctx,
        flags,
    );
    vm.execute().expect("genesis script");
    let id_bytes: [u8; 32] = id.as_bytes().as_slice().try_into().unwrap();
    execute_covenant_exit(id_bytes, &redeem, &witness, 900, plain_exit, 800).expect("exit after genesis");
}

#[test]
fn a_continuation_keeps_the_parent_covenant_id() {
    let redeem = hex_bytes("760481876f37876375516951676a68");
    let witness = hex_bytes("0481876f37");
    let outpoint = [9u8; 32];
    let parent = [0xc5u8; 32];
    let outputs = vec![CovenantOutput { redeem: redeem.clone(), value: 900 }];
    let seen = inspect_continuation_output(parent, &redeem, 1_000, 0, 1, outpoint, &outputs, None, None)
        .expect("continuation");
    assert_eq!(seen.covenant_id, parent);
    assert_eq!(seen.authorizing_input, 0);
    assert!(!seen.simulation_outpoint);
    assert!(!seen.may_submit);
    assert!(!seen.submit);
    let genesis = genesis_covenant_id(outpoint, &outputs).expect("genesis");
    assert_ne!(seen.covenant_id, genesis);
    execute_covenant(
        parent,
        CovenantLeg { redeem, witness, value: 1_000 },
        outputs[0].redeem.clone(),
        900,
    )
    .expect("ping under the parent id");
    let refused = inspect_continuation_output(
        parent,
        &hex_bytes("51"),
        1_000,
        0,
        1,
        COVENANT_OUTPOINT,
        &vec![CovenantOutput { redeem: hex_bytes("51"), value: 1_000 }],
        None,
        None,
    );
    assert!(refused.is_err());
}

#[test]
fn a_real_outpoint_uses_the_genesis_hash_instead_of_the_caller_id() {
    let redeem = hex_bytes("760481876f37876375516951676a68");
    let outpoint = [5u8; 32];
    let outputs = vec![CovenantOutput { redeem: redeem.clone(), value: 1_000 }];
    let caller = [0xaau8; 32];
    let seen = inspect_covenant_output(caller, &redeem, 1_000, 0, 1, outpoint, &outputs, None, None).expect("inspect");
    let genesis = genesis_covenant_id(outpoint, &outputs).expect("genesis");
    assert_eq!(seen.covenant_id, genesis);
    assert_ne!(seen.covenant_id, caller);
    assert!(!seen.simulation_outpoint);
}

fn hex_id(bytes: [u8; 32]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Local engine outpoint: 32 bytes of 0x11. This is not a mainnet transaction id.
/// The spend of the probe redeem returns a plain output. Nothing is broadcast.
#[test]
fn state_output_spend_returns_a_coin() {
    use kaspa_consensus_core::tx::{
        CovenantBinding, PopulatedTransaction, Transaction, TransactionId, TransactionInput, TransactionOutpoint,
        TransactionOutput, UtxoEntry,
    };
    use kaspa_txscript::{pay_to_script_hash_script, pay_to_script_hash_signature_script_with_flags};

    let redeem = hex_bytes("760481876f37876375516951676a68");
    let witness = hex_bytes("0481876f37");
    let outpoint_bytes = [0x11u8; 32];
    let outputs = vec![CovenantOutput { redeem: redeem.clone(), value: 900 }];
    let id_bytes = genesis_covenant_id(outpoint_bytes, &outputs).expect("genesis");
    let at = super::genesis_covenant_id_at(outpoint_bytes, 0, &[(0, CovenantOutput { redeem: redeem.clone(), value: 900 })])
        .expect("indexed genesis");
    assert_eq!(id_bytes, at);
    assert_eq!(hex_id(id_bytes), "a5c471589c8f9b9db13e270200efd139eaed6d9672cd520143ce1989bf37ef0d");
    let one = hex_bytes("51");
    let second = super::genesis_covenant_id_at(
        [0x22u8; 32],
        7,
        &[
            (0, CovenantOutput { redeem: one.clone(), value: 900 }),
            (3, CovenantOutput { redeem: one, value: 100 }),
        ],
    )
    .expect("two outputs");
    assert_eq!(hex_id(second), "b808913eaea6f919630d739da7ad6f96d027e1e3ae8775f361c200ad17dc9b96");

    let lock = pay_to_script_hash_script(&redeem);
    let script = lock.script();
    assert_eq!(script.len(), 35);
    assert_eq!(script[0], 0xaa);
    assert_eq!(script[1], 0x20);
    assert_eq!(script[34], 0x87);

    let flags = super::post_toccata_flags();
    let sig = pay_to_script_hash_signature_script_with_flags(redeem.clone(), witness.clone(), flags).expect("sig");
    let outpoint = TransactionOutpoint {
        transaction_id: TransactionId::from_bytes(outpoint_bytes),
        index: 0,
    };
    let id = kaspa_consensus_core::Hash::from_bytes(id_bytes);
    let genesis = Transaction::new(
        1,
        vec![TransactionInput::new(outpoint, sig, 0, 0)],
        vec![TransactionOutput {
            value: 900,
            script_public_key: lock.clone(),
            covenant: Some(CovenantBinding { authorizing_input: 0, covenant_id: id }),
        }],
        0,
        Default::default(),
        0,
        vec![],
    );
    let populated = PopulatedTransaction::new(
        &genesis,
        vec![UtxoEntry::new(1_000, lock, 474_165_565, false, None)],
    );
    kaspa_txscript::covenants::CovenantsContext::from_tx(&populated).expect("genesis id");
    let cache = kaspa_txscript::caches::Cache::new(16);
    let reused = kaspa_consensus_core::hashing::sighash::SigHashReusedValuesUnsync::new();
    let cov = kaspa_txscript::covenants::CovenantsContext::from_tx(&populated).expect("genesis context");
    let ctx = kaspa_txscript::engine_context::EngineCtx::new(&cache).with_reused(&reused).with_covenants_ctx(&cov);
    let mut vm = kaspa_txscript::TxScriptEngine::from_transaction_input(
        &populated,
        &populated.tx.inputs[0],
        0,
        &populated.entries[0],
        ctx,
        flags,
    );
    vm.execute().expect("genesis script");

    let mut plain_exit = vec![0x20];
    plain_exit.extend_from_slice(&[1u8; 32]);
    plain_exit.push(0xac);
    execute_covenant_exit(id_bytes, &redeem, &witness, 900, plain_exit, 800).expect("coin comes back");
}

fn hex_bytes(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap())
        .collect()
}

#[test]
fn the_output_carries_the_covenant_and_the_simulation_outpoint_is_not_submitted() {
    let id = [7u8; 32];
    let seen = inspect_covenant_output(id, REDEEM, 1_000, 0, 1, COVENANT_OUTPOINT, &outputs(), None, None)
        .expect("inspection");
    assert_eq!(seen.authorizing_input, 0);
    assert_eq!(seen.covenant_id, id);
    assert_eq!(seen.version, 1);
    assert!(seen.simulation_outpoint);
    assert!(!seen.signature_matches);
    assert!(!seen.may_submit);
    assert!(!seen.submit);
}

#[test]
fn a_matching_signature_on_another_outpoint_still_does_not_submit() {
    let id = [7u8; 32];
    let outpoint = [5u8; 32];
    let preview = inspect_covenant_output(id, REDEEM, 1_000, 0, 1, outpoint, &outputs(), None, None)
        .expect("sighash preview");
    let (pubkey, signature) = sign(&preview.sighash, &[0x11u8; 32]);
    let seen = inspect_covenant_output(
        id,
        REDEEM,
        1_000,
        0,
        1,
        outpoint,
        &outputs(),
        Some(&pubkey),
        Some(&signature),
    )
    .expect("signed inspection");
    assert!(!seen.simulation_outpoint);
    assert!(seen.signature_matches);
    assert!(seen.may_submit);
    assert!(!seen.submit, "a matching signature does not open a node client");

    let mut bad = signature;
    bad[0] ^= 0x01;
    let rejected = inspect_covenant_output(
        id,
        REDEEM,
        1_000,
        0,
        1,
        outpoint,
        &outputs(),
        Some(&pubkey),
        Some(&bad),
    )
    .expect("rejected signature");
    assert!(!rejected.signature_matches);
    assert!(!rejected.may_submit);
    assert!(!rejected.submit);
}


