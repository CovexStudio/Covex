//! Wallet send digest and execution parity. The local signer, wasm fixture
//! and Toccata interpreter must agree even when the native payload is empty.
//! Re-signing is also exercised so swapped and forged witnesses fail.
//! The signing key below is the receive-0 key of the all-zero-entropy TEST mnemonic -
//! long-published test material (the canonical BIP39 zero vector). Never fund it.

#[cfg(test)]
mod tests {
    use kaspa_consensus_core::hashing::sighash::{
        calc_schnorr_signature_hash, SigHashReusedValues,
    };
    use kaspa_consensus_core::hashing::sighash_type::SIG_HASH_ALL;
    use kaspa_consensus_core::subnets::SubnetworkId;
    use kaspa_consensus_core::tx::{
        ScriptPublicKey, ScriptVec, SignableTransaction, Transaction, TransactionId,
        TransactionInput, TransactionOutpoint, TransactionOutput, UtxoEntry, VerifiableTransaction,
    };
    use kaspa_txscript::{caches::Cache, TxScriptEngine};
    use std::str::FromStr;

    /// receive-0 of the published all-zero-entropy test wallet (test material only).
    const TEST_WALLET_PRIV_HEX: &str =
        "24cd8d2875e8e17e4f88fbc554834a89b7b3e0c6f9d84fae36883604359ba440";

    fn fixture() -> serde_json::Value {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../tests/fixtures/wallet-core-send.json"
        );
        let raw = std::fs::read_to_string(path)
            .unwrap_or_else(|e| panic!("cannot read the wallet send fixture at {path}: {e}"));
        serde_json::from_str(&raw).expect("fixture is not valid JSON")
    }

    /// The fixture's transaction with the given signature scripts, plus the UTXO entries
    /// its inputs spend (all locked to the sender's committed P2PK).
    fn build(fx: &serde_json::Value, sig_scripts: Vec<Vec<u8>>) -> SignableTransaction {
        let prev_spk_hex = fx["prevSpkHex"].as_str().expect("prevSpkHex");
        let prev_spk = ScriptPublicKey::new(
            0,
            ScriptVec::from_slice(&hex::decode(prev_spk_hex).expect("prevSpkHex hex")),
        );
        let tx = &fx["tx"];
        let inputs: Vec<TransactionInput> = tx["inputs"]
            .as_array()
            .expect("inputs")
            .iter()
            .zip(sig_scripts)
            .map(|(inp, sig)| TransactionInput {
                previous_outpoint: TransactionOutpoint {
                    transaction_id: TransactionId::from_str(inp["transactionId"].as_str().unwrap())
                        .expect("txid"),
                    index: inp["index"].as_u64().expect("index") as u32,
                },
                signature_script: sig,
                sequence: inp["sequence"].as_u64().expect("sequence"),
                sig_op_count: inp["sigOpCount"].as_u64().expect("sigOpCount") as u8,
            })
            .collect();
        let outputs: Vec<TransactionOutput> = tx["outputs"]
            .as_array()
            .expect("outputs")
            .iter()
            .map(|o| TransactionOutput {
                value: o["amount"]
                    .as_str()
                    .expect("amount is a decimal string")
                    .parse()
                    .expect("amount u64"),
                script_public_key: ScriptPublicKey::new(
                    0,
                    ScriptVec::from_slice(
                        &hex::decode(o["scriptPublicKey"].as_str().unwrap()).expect("spk hex"),
                    ),
                ),
            })
            .collect();
        let unsigned = Transaction::new_non_finalized(
            0,
            inputs,
            outputs,
            0,
            SubnetworkId::from_bytes([0u8; 20]),
            0,
            vec![],
        );
        let entries: Vec<UtxoEntry> = fx["utxoOrder"]
            .as_array()
            .expect("utxoOrder")
            .iter()
            .map(|u| UtxoEntry {
                amount: u["amountSompi"]
                    .as_str()
                    .expect("amountSompi string")
                    .parse()
                    .expect("amount u64"),
                script_public_key: prev_spk.clone(),
                block_daa_score: 500,
                is_coinbase: false,
            })
            .collect();
        SignableTransaction::with_entries(unsigned, entries)
    }

    fn empty_sigs(fx: &serde_json::Value) -> Vec<Vec<u8>> {
        vec![vec![]; fx["tx"]["inputs"].as_array().unwrap().len()]
    }

    /// Sign every input over the ENGINE'S OWN digest: `[0x41, sig64, 0x01]`, the exact
    /// framing sendTx.js emits. What the engine then grades is the structure.
    fn engine_native_sigs(fx: &serde_json::Value) -> Vec<Vec<u8>> {
        let signable = build(fx, empty_sigs(fx));
        let secp = secp256k1::Secp256k1::new();
        let sk: [u8; 32] = hex::decode(TEST_WALLET_PRIV_HEX)
            .unwrap()
            .try_into()
            .unwrap();
        let kp = secp256k1::Keypair::from_seckey_slice(&secp, &sk).expect("test key");
        let mut reused = SigHashReusedValues::new();
        (0..signable.tx.inputs.len())
            .map(|idx| {
                let digest = calc_schnorr_signature_hash(
                    &signable.as_verifiable(),
                    idx,
                    SIG_HASH_ALL,
                    &mut reused,
                );
                let msg = secp256k1::Message::from_digest_slice(digest.as_bytes().as_slice())
                    .expect("digest->msg");
                let sig: [u8; 64] = *kp.sign_schnorr(msg).as_ref();
                std::iter::once(65u8)
                    .chain(sig)
                    .chain(std::iter::once(1u8))
                    .collect()
            })
            .collect()
    }

    fn engine_accepts(signable: &SignableTransaction) -> Vec<bool> {
        let verifiable = signable.as_verifiable();
        let mut reused = SigHashReusedValues::new();
        let cache = Cache::new(10_000);
        let mut verdicts = Vec::new();
        for (idx, (input, entry)) in verifiable.populated_inputs().enumerate() {
            let ok = TxScriptEngine::from_transaction_input(
                &verifiable,
                input,
                idx,
                entry,
                &mut reused,
                &cache,
            )
            .map(|mut e| e.execute().is_ok())
            .unwrap_or(false);
            verdicts.push(ok);
        }
        verdicts
    }

    #[test]
    fn native_empty_payload_matches_wasm_for_every_input() {
        let fx = fixture();
        let signable = build(&fx, empty_sigs(&fx));
        let official: Vec<&str> = fx["sighashes"]
            .as_array()
            .expect("sighashes")
            .iter()
            .map(|s| s.as_str().unwrap())
            .collect();
        assert_eq!(
            official.len(),
            signable.tx.inputs.len(),
            "one committed sighash per input"
        );
        let mut reused = SigHashReusedValues::new();
        for (idx, official_digest) in official.iter().enumerate() {
            let vendored = calc_schnorr_signature_hash(
                &signable.as_verifiable(),
                idx,
                SIG_HASH_ALL,
                &mut reused,
            );
            assert_eq!(
                format!("{vendored}"),
                *official_digest,
                "sighash mismatch on input {idx}"
            );
        }
    }

    /// The committed transaction structure executes clean through the real engine.
    #[test]
    fn engine_accepts_the_send_structure() {
        let fx = fixture();
        let signable = build(&fx, engine_native_sigs(&fx));
        let verdicts = engine_accepts(&signable);
        assert!(
            !verdicts.is_empty(),
            "the fixture must have inputs to grade"
        );
        assert!(
            verdicts.iter().all(|v| *v),
            "an input of the wallet send FAILED script execution: {verdicts:?}"
        );
    }

    /// One flipped signature byte and the engine refuses: the accept above is a real
    /// verdict on the signature, not a vacuous pass.
    #[test]
    fn engine_rejects_a_forged_signature() {
        let fx = fixture();
        let mut sigs = engine_native_sigs(&fx);
        // Byte 1 is inside the 64-byte schnorr signature (byte 0 is the 0x41 push).
        sigs[0][1] ^= 0x01;
        let signable = build(&fx, sigs);
        let verdicts = engine_accepts(&signable);
        assert!(
            !verdicts[0],
            "the engine ACCEPTED a forged signature - the accept-side test is vacuous"
        );
    }

    /// A signature moved to the wrong input must fail too: each input signs its own
    /// outpoint, and a swap is the classic replay shape.
    #[test]
    fn engine_rejects_swapped_signatures() {
        let fx = fixture();
        let mut sigs = engine_native_sigs(&fx);
        assert!(
            sigs.len() >= 2,
            "fixture needs two inputs for the swap case"
        );
        sigs.swap(0, 1);
        let signable = build(&fx, sigs);
        let verdicts = engine_accepts(&signable);
        assert!(
            verdicts.iter().any(|v| !v),
            "the engine accepted swapped signatures - sighashes are not input-bound"
        );
    }

    /// The bytes the wallet committed are signed for the official empty-payload
    /// digest. toccata-exec is that rule, and this is the will-spend claim.
    #[test]
    fn committed_send_spends_on_v2_oracle() {
        let fx = fixture();
        let sigs: Vec<Vec<u8>> = fx["tx"]["inputs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|inp| hex::decode(inp["signatureScript"].as_str().unwrap()).unwrap())
            .collect();
        let signable = build(&fx, sigs);
        for index in 0..signable.tx.inputs.len() {
            crate::toccata_oracle::assert_v2(&signable, index, true, "committed wallet send");
        }
    }

    /// The committed signature scripts carry the canonical framing: 66 bytes,
    /// 0x41 push, 0x01 SIGHASH_ALL trailer. Their digests are the official
    /// empty-payload rule. The vendored 0.15.0 engine is not the will-spend
    /// check. `committed_send_spends_on_v2_oracle` is.
    #[test]
    fn committed_signature_scripts_are_canonically_framed() {
        let fx = fixture();
        for (i, inp) in fx["tx"]["inputs"].as_array().unwrap().iter().enumerate() {
            let sig = hex::decode(inp["signatureScript"].as_str().unwrap()).expect("sig hex");
            assert_eq!(
                sig.len(),
                66,
                "input {i}: signature script must be 66 bytes"
            );
            assert_eq!(sig[0], 0x41, "input {i}: missing the OpData65 push");
            assert_eq!(sig[65], 0x01, "input {i}: missing the SIGHASH_ALL trailer");
        }
    }
}
