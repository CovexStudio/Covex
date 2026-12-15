//! wallet_covenant_fixture.rs - the CONSENSUS oracle for the wallet's native covenant spend.
//!
//! The wallet builds and signs a covenant P2SH claim purely in JS
//! (frontend/src/wallet/core/covenantSpend.js) and commits one to
//! tests/fixtures/wallet-covenant-hashlock.json. This runs that EXACT claim through
//! kaspa-txscript's TxScriptEngine. That vendored 0.15.0 engine is not kaspad
//! 2.0.1. The will-spend claim is `toccata-exec replay` on the same bytes:
//!   - ACCEPT the committed claim (real preimage + real signature over the redeem's key);
//!   - REJECT a forged preimage (the OpBlake2b / OpEqualVerify branch fails);
//!   - REJECT a forged signature (the OpCheckSig fails);
//!   - REJECT a swapped redeem (P2SH hash mismatch).
//! Accept without the three rejects would be a vacuous pass; the rejects are the proof
//! that consensus is really executing the covenant, exactly as the box kit's mainnet
//! round-trip proves it, here with zero coins and zero network.
//!
//! WHY THE ENGINE CAN GRADE THIS AT ALL. covenantSpend.js carries a NON-EMPTY marker
//! payload, so the vendored sighash equals official consensus for this shape (see
//! wallet_send_fixture.rs and covex-vendored-payload-divergence). An empty-payload spend
//! would sign a digest the engine would not reproduce, and even a correct signature would
//! be refused - which is precisely why the wallet does not build empty-payload covenant
//! spends.

#[cfg(test)]
mod tests {
    use kaspa_consensus_core::hashing::sighash::SigHashReusedValues;
    use kaspa_consensus_core::subnets::SubnetworkId;
    use kaspa_consensus_core::tx::{
        ScriptPublicKey, ScriptVec, SignableTransaction, Transaction, TransactionId,
        TransactionInput, TransactionOutpoint, TransactionOutput, UtxoEntry, VerifiableTransaction,
    };
    use kaspa_txscript::{caches::Cache, TxScriptEngine};
    use std::str::FromStr;

    fn load(name: &str) -> serde_json::Value {
        let path = format!("{}/../tests/fixtures/{}", env!("CARGO_MANIFEST_DIR"), name);
        let raw = std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("cannot read the covenant fixture at {path}: {e}"));
        serde_json::from_str(&raw).expect("fixture is not valid JSON")
    }

    fn fixture() -> serde_json::Value {
        load("wallet-covenant-hashlock.json")
    }

    /// Build the claim transaction with a substitute signature script and prev-spk. The
    /// prev-spk is what a spent UTXO was locked to (the covenant P2SH); passing a
    /// different one models a swapped-redeem attack.
    fn build(
        fx: &serde_json::Value,
        sig_script: Vec<u8>,
        prev_spk_hex: &str,
    ) -> SignableTransaction {
        let prev_spk = ScriptPublicKey::new(
            0,
            ScriptVec::from_slice(&hex::decode(prev_spk_hex).expect("prev spk hex")),
        );
        let tx = &fx["tx"];
        let inp = &tx["inputs"][0];
        let input = TransactionInput {
            previous_outpoint: TransactionOutpoint {
                transaction_id: TransactionId::from_str(inp["transactionId"].as_str().unwrap())
                    .expect("txid"),
                index: inp["index"].as_u64().unwrap() as u32,
            },
            signature_script: sig_script,
            sequence: inp["sequence"].as_u64().unwrap(),
            sig_op_count: inp["sigOpCount"].as_u64().unwrap() as u8,
        };
        let o = &tx["outputs"][0];
        let output = TransactionOutput {
            value: o["amount"].as_str().unwrap().parse().expect("amount u64"),
            script_public_key: ScriptPublicKey::new(
                0,
                ScriptVec::from_slice(
                    &hex::decode(o["scriptPublicKey"].as_str().unwrap()).expect("out spk hex"),
                ),
            ),
        };
        let payload = hex::decode(tx["payloadHex"].as_str().unwrap()).expect("payload hex");
        let unsigned = Transaction::new_non_finalized(
            0,
            vec![input],
            vec![output],
            tx["lockTime"].as_u64().unwrap(),
            SubnetworkId::from_bytes([0u8; 20]),
            0,
            payload,
        );
        let u = &fx["utxos"][0];
        let entry = UtxoEntry {
            amount: u["amountSompi"].as_str().unwrap().parse().unwrap(),
            script_public_key: prev_spk,
            block_daa_score: u["daaScore"].as_u64().unwrap(),
            is_coinbase: u["isCoinbase"].as_bool().unwrap(),
        };
        SignableTransaction::with_entries(unsigned, vec![entry])
    }

    fn committed_sig(fx: &serde_json::Value) -> Vec<u8> {
        hex::decode(fx["tx"]["inputs"][0]["signatureScript"].as_str().unwrap()).expect("sig hex")
    }

    fn engine_accepts(signable: &SignableTransaction) -> bool {
        let verifiable = signable.as_verifiable();
        let mut reused = SigHashReusedValues::new();
        let cache = Cache::new(10_000);
        let (input, entry) = verifiable.populated_inputs().next().unwrap();
        TxScriptEngine::from_transaction_input(&verifiable, input, 0, entry, &mut reused, &cache)
            .map(|mut e| e.execute().is_ok())
            .unwrap_or(false)
    }

    #[test]
    fn engine_accepts_the_wallet_hashlock_claim() {
        let fx = fixture();
        let signable = build(&fx, committed_sig(&fx), fx["prevSpkHex"].as_str().unwrap());
        assert!(
            engine_accepts(&signable),
            "the vendored 0.15.0 engine rejected the wallet hashlock claim"
        );
        crate::toccata_oracle::assert_v2(&signable, 0, true, "wallet hashlock claim");
    }

    #[test]
    fn engine_rejects_a_forged_preimage() {
        let fx = fixture();
        // The sig script is push65(sig)[66] + pushData(preimage) + push(redeem). Flip a
        // byte INSIDE the preimage push (past the 66-byte signature and its 1-byte length
        // prefix): the OpBlake2b/OpEqualVerify branch must fail.
        let mut sig = committed_sig(&fx);
        let preimage_start = 66 + 1; // signature push + preimage length byte
        sig[preimage_start] ^= 0x01;
        let signable = build(&fx, sig, fx["prevSpkHex"].as_str().unwrap());
        assert!(
            !engine_accepts(&signable),
            "the vendored 0.15.0 engine accepted a forged preimage"
        );
        crate::toccata_oracle::assert_v2(&signable, 0, false, "forged hashlock preimage");
    }

    #[test]
    fn engine_rejects_a_forged_signature() {
        let fx = fixture();
        // Byte 1 is inside the 64-byte schnorr signature (byte 0 is the 0x41 push op).
        let mut sig = committed_sig(&fx);
        sig[1] ^= 0x01;
        let signable = build(&fx, sig, fx["prevSpkHex"].as_str().unwrap());
        assert!(
            !engine_accepts(&signable),
            "the vendored 0.15.0 engine accepted a forged signature"
        );
        crate::toccata_oracle::assert_v2(&signable, 0, false, "forged hashlock signature");
    }

    /// Build the FULL multi-input claim (every input + every output) from a fixture whose
    /// `utxos` is an array. This is the shape the P1 fix has to satisfy: each input's
    /// signature must be over a digest that commits ALL inputs.
    fn build_all(fx: &serde_json::Value) -> SignableTransaction {
        let prev_spk = ScriptPublicKey::new(
            0,
            ScriptVec::from_slice(
                &hex::decode(fx["prevSpkHex"].as_str().unwrap()).expect("prev spk hex"),
            ),
        );
        let tx = &fx["tx"];
        let inputs: Vec<TransactionInput> = tx["inputs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|inp| TransactionInput {
                previous_outpoint: TransactionOutpoint {
                    transaction_id: TransactionId::from_str(inp["transactionId"].as_str().unwrap())
                        .unwrap(),
                    index: inp["index"].as_u64().unwrap() as u32,
                },
                signature_script: hex::decode(inp["signatureScript"].as_str().unwrap()).unwrap(),
                sequence: inp["sequence"].as_u64().unwrap(),
                sig_op_count: inp["sigOpCount"].as_u64().unwrap() as u8,
            })
            .collect();
        let outputs: Vec<TransactionOutput> = tx["outputs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|o| TransactionOutput {
                value: o["amount"].as_str().unwrap().parse().unwrap(),
                script_public_key: ScriptPublicKey::new(
                    0,
                    ScriptVec::from_slice(
                        &hex::decode(o["scriptPublicKey"].as_str().unwrap()).unwrap(),
                    ),
                ),
            })
            .collect();
        let payload = hex::decode(tx["payloadHex"].as_str().unwrap()).unwrap();
        let unsigned = Transaction::new_non_finalized(
            0,
            inputs,
            outputs,
            tx["lockTime"].as_u64().unwrap(),
            SubnetworkId::from_bytes([0u8; 20]),
            0,
            payload,
        );
        let entries: Vec<UtxoEntry> = fx["utxos"]
            .as_array()
            .unwrap()
            .iter()
            .map(|u| UtxoEntry {
                amount: u["amountSompi"].as_str().unwrap().parse().unwrap(),
                script_public_key: prev_spk.clone(),
                block_daa_score: u["daaScore"].as_u64().unwrap(),
                is_coinbase: u["isCoinbase"].as_bool().unwrap(),
            })
            .collect();
        SignableTransaction::with_entries(unsigned, entries)
    }

    fn engine_accepts_all(signable: &SignableTransaction) -> Vec<bool> {
        let verifiable = signable.as_verifiable();
        let mut reused = SigHashReusedValues::new();
        let cache = Cache::new(10_000);
        verifiable
            .populated_inputs()
            .enumerate()
            .map(|(idx, (input, entry))| {
                TxScriptEngine::from_transaction_input(
                    &verifiable,
                    input,
                    idx,
                    entry,
                    &mut reused,
                    &cache,
                )
                .map(|mut e| e.execute().is_ok())
                .unwrap_or(false)
            })
            .collect()
    }

    /// THE P1 PROOF: a TWO-UTXO covenant claim, every input signed over the full input set,
    /// is accepted by the engine. The single-input calculator would have produced the wrong
    /// digest here and every OpCheckSig would fail.
    #[test]
    fn engine_accepts_a_two_input_claim() {
        let fx = load("wallet-covenant-hashlock-2in.json");
        let signable = build_all(&fx);
        assert_eq!(
            signable.tx.inputs.len(),
            2,
            "the 2-input fixture must have 2 inputs"
        );
        let verdicts = engine_accepts_all(&signable);
        assert!(
            verdicts.iter().all(|v| *v),
            "the vendored 0.15.0 engine rejected a multi-UTXO covenant claim: {verdicts:?}"
        );
        for index in 0..signable.tx.inputs.len() {
            crate::toccata_oracle::assert_v2(&signable, index, true, "two-input hashlock claim");
        }
    }

    #[test]
    fn engine_rejects_a_swapped_redeem() {
        // The committed sig script pushes the real redeem, but the spent UTXO is locked to
        // a DIFFERENT P2SH hash: P2SH must fail before the redeem ever executes.
        let fx = fixture();
        let wrong_spk = "aa20".to_string() + &"11".repeat(32) + "87";
        let signable = build(&fx, committed_sig(&fx), &wrong_spk);
        assert!(
            !engine_accepts(&signable),
            "the vendored 0.15.0 engine accepted a spend whose redeem does not hash to the locked P2SH"
        );
        crate::toccata_oracle::assert_v2(&signable, 0, false, "swapped hashlock redeem");
    }
}
