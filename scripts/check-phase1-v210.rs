// Run inside a disposable, pinned rusty-kaspa v2.1.0 checkout.
// See docs/kaspa-capability-matrix.md. No network, node or wallet is used.
use kaspa_consensus_core::{
    hashing::sighash::SigHashReusedValuesUnsync,
    tx::{
        CovenantBinding, PopulatedTransaction, Transaction, TransactionInput, TransactionOutpoint,
        TransactionOutput, UtxoEntry,
    },
};
use kaspa_hashes::Hash;
use kaspa_txscript::{
    caches::Cache, covenants::CovenantsContext, pay_to_script_hash_script,
    pay_to_script_hash_signature_script, EngineCtx, EngineFlags, SeqCommitAccessor, TxScriptEngine,
};

fn bytes(hex: &str) -> Vec<u8> {
    (0..hex.len())
        .step_by(2)
        .map(|off| u8::from_str_radix(&hex[off..off + 2], 16).unwrap())
        .collect()
}

struct SelectedBlock;
impl SeqCommitAccessor for SelectedBlock {
    fn is_chain_ancestor_from_pov(&self, block: Hash) -> Option<bool> {
        Some(block == Hash::from_bytes([1; 32]))
    }
    fn seq_commitment_within_depth(&self, block: Hash) -> Option<Hash> {
        (block == Hash::from_bytes([1; 32])).then_some(Hash::from_bytes([2; 32]))
    }
}

fn executed(redeem: &[u8], bound: bool) -> bool {
    with_witness(redeem, bound, false, |_| Vec::new())
}

fn with_witness(
    redeem: &[u8],
    bound: bool,
    mutate_output: bool,
    witness: impl FnOnce(&PopulatedTransaction) -> Vec<u8>,
) -> bool {
    let lock = pay_to_script_hash_script(redeem);
    let id = bound.then_some(Hash::from_bytes([0x12; 32]));
    let parent = UtxoEntry::new(100_000_000, lock.clone(), 1, false, id);
    let point = TransactionOutpoint::new(Hash::from_bytes([7; 32]), 0);
    let unlocking = pay_to_script_hash_signature_script(redeem.to_vec(), Vec::new()).unwrap();
    let input = if bound {
        TransactionInput::new_with_compute_budget(point, unlocking, 0, 100)
    } else {
        TransactionInput::new(point, unlocking, 0, 2)
    };
    let successor = TransactionOutput::with_covenant(
        90_000_000,
        if bound {
            pay_to_script_hash_script(&[0x51])
        } else {
            lock
        },
        id.map(|id| CovenantBinding::new(0, id)),
    );
    let mut tx = Transaction::new(
        u16::from(bound),
        vec![input],
        vec![successor],
        0,
        Default::default(),
        0,
        vec![],
    );
    let items = witness(&PopulatedTransaction::new(&tx, vec![parent.clone()]));
    tx.inputs[0].signature_script =
        pay_to_script_hash_signature_script(redeem.to_vec(), items).unwrap();
    if mutate_output {
        tx.outputs[0].value += 1;
    }
    tx.finalize();
    let populated = PopulatedTransaction::new(&tx, vec![parent]);
    let covenants = CovenantsContext::from_tx(&populated).unwrap();
    let cache = Cache::new(16);
    let reused = SigHashReusedValuesUnsync::new();
    let ctx = EngineCtx::new(&cache)
        .with_reused(&reused)
        .with_covenants_ctx(&covenants)
        .with_seq_commit_accessor(&SelectedBlock);
    let mut vm = TxScriptEngine::from_transaction_input_with_script_units_limit(
        &populated,
        &tx.inputs[0],
        0,
        &populated.entries[0],
        ctx,
        EngineFlags::default(),
        tx.inputs[0].compute_commit.allowed_script_units(),
    );
    vm.execute().is_ok()
}

#[test]
fn atlas_probes() {
    let input = std::fs::read(std::env::var("COVEX_MATRIX_PATH").unwrap()).unwrap();
    let rows: Vec<serde_json::Value> = serde_json::from_slice(&input).unwrap();
    assert_eq!(rows.len(), 256);
    for (i, row) in rows.iter().enumerate() {
        assert_eq!(row["byte"], i);
        for (key, expected) in [("accept", true), ("reject", false)] {
            let code = bytes(row[key].as_str().unwrap());
            assert_eq!(
                executed(&code, row["mode"] == "covenant"),
                expected,
                "0x{i:02x} {key}"
            );
        }
    }
}

#[test]
fn selected_block_context() {
    let code = |block| {
        [
            vec![32],
            vec![block; 32],
            vec![0xd4, 32],
            vec![2; 32],
            vec![0x87],
        ]
        .concat()
    };
    assert!(executed(&code(1), false));
    assert!(!executed(&code(3), false));
}

#[test]
fn signed_stack_messages() {
    use secp256k1::{Keypair, Message, Secp256k1};
    let secp = Secp256k1::new();
    let (secret, pk) = secp.generate_keypair(&mut rand::thread_rng());
    let keys = Keypair::from_secret_key(&secp, &secret);
    let digest = [1; 32];
    let message = Message::from_digest(digest);
    let sig = keys.sign_schnorr(message);
    let ecdsa = secp.sign_ecdsa(&message, &secret);
    for (opcode, signature, key) in [
        (
            0xd7,
            sig.as_ref().to_vec(),
            keys.x_only_public_key().0.serialize().to_vec(),
        ),
        (
            0xd8,
            ecdsa.serialize_compact().to_vec(),
            pk.serialize().to_vec(),
        ),
    ] {
        let mut code = [
            vec![64],
            signature,
            vec![32],
            digest.to_vec(),
            vec![key.len() as u8],
            key,
            vec![opcode],
        ]
        .concat();
        assert!(executed(&code, false));
        code[66] ^= 1;
        assert!(!executed(&code, false));
    }
}

#[test]
fn signed_input_witnesses() {
    use kaspa_consensus_core::hashing::{
        sighash::{calc_ecdsa_signature_hash, calc_schnorr_signature_hash},
        sighash_type::SIG_HASH_ALL,
    };
    use secp256k1::{Keypair, Message, Secp256k1};
    let secp = Secp256k1::new();
    let (secret, pk) = secp.generate_keypair(&mut rand::thread_rng());
    let keys = Keypair::from_secret_key(&secp, &secret);
    for op in [0xa9, 0xab, 0xac, 0xad, 0xae, 0xaf] {
        let multi = matches!(op, 0xa9 | 0xae | 0xaf);
        let ecdsa = matches!(op, 0xa9 | 0xab);
        let pubkey = if ecdsa {
            pk.serialize().to_vec()
        } else {
            keys.x_only_public_key().0.serialize().to_vec()
        };
        let mut code = vec![];
        if multi {
            code.push(0x51);
        }
        code.push(pubkey.len() as u8);
        code.extend(pubkey);
        if multi {
            code.push(0x51);
        }
        code.push(op);
        if matches!(op, 0xad | 0xaf) {
            code.push(0x51);
        }
        for changed in [false, true] {
            let passed = with_witness(&code, false, changed, |tx| {
                let reused = SigHashReusedValuesUnsync::new();
                let mut out = vec![65];
                if ecdsa {
                    let hash = calc_ecdsa_signature_hash(tx, 0, SIG_HASH_ALL, &reused);
                    let msg = Message::from_digest(hash.as_bytes());
                    out.extend(secp.sign_ecdsa(&msg, &secret).serialize_compact());
                } else {
                    let hash = calc_schnorr_signature_hash(tx, 0, SIG_HASH_ALL, &reused);
                    let msg = Message::from_digest(hash.as_bytes());
                    out.extend_from_slice(keys.sign_schnorr(msg).as_ref());
                }
                out.push(SIG_HASH_ALL.to_u8());
                out
            });
            assert_eq!(passed, !changed, "0x{op:02x} changed={changed}");
        }
    }
}
