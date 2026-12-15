//! wallet_deploy_fixture.rs - the CONSENSUS oracle for the wallet's covenant DEPLOY.
//!
//! The wallet builds and signs a covenant deploy purely in JS
//! (frontend/src/wallet/core/covenantDeploy.js) and commits one to
//! tests/fixtures/wallet-covenant-deploy.json. This runs that exact deploy through the real
//! kaspa-txscript TxScriptEngine. That vendored 0.15.0 engine is not kaspad
//! 2.0.1. The will-spend claim is `toccata-exec replay`, which must ACCEPT the
//! deployer's P2PK signature and REJECT a forged one. A deploy funds a P2SH(redeem) output
//! from the deployer's own P2PK coins; what the engine validates is that the deployer really
//! authorised spending those coins. The stake's lock (the P2SH) is a script the engine does
//! not run at deploy time - it runs when the covenant is later CLAIMED (wallet_covenant_fixture.rs).
//!
//! The deploy payload is NON-EMPTY (the covenant commitment), so the vendored sighash equals
//! official consensus for this shape (covex-vendored-payload-divergence bites only native+EMPTY).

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

    fn fixture() -> serde_json::Value {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../tests/fixtures/wallet-covenant-deploy.json"
        );
        let raw = std::fs::read_to_string(path)
            .unwrap_or_else(|e| panic!("cannot read the deploy fixture at {path}: {e}"));
        serde_json::from_str(&raw).expect("fixture is not valid JSON")
    }

    /// Build the deploy tx with a substitute signature script for input 0. The deployer's UTXO
    /// is locked to their P2PK (deployerSpkHex), which is what the engine validates against.
    fn build(fx: &serde_json::Value, sig_script: Vec<u8>) -> SignableTransaction {
        let deployer_spk = ScriptPublicKey::new(
            0,
            ScriptVec::from_slice(
                &hex::decode(fx["deployerSpkHex"].as_str().unwrap()).expect("deployer spk hex"),
            ),
        );
        let tx = &fx["tx"];
        let inputs: Vec<TransactionInput> = tx["inputs"]
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
            .map(|(i, inp)| TransactionInput {
                previous_outpoint: TransactionOutpoint {
                    transaction_id: TransactionId::from_str(inp["transactionId"].as_str().unwrap())
                        .unwrap(),
                    index: inp["index"].as_u64().unwrap() as u32,
                },
                signature_script: if i == 0 {
                    sig_script.clone()
                } else {
                    hex::decode(inp["signatureScript"].as_str().unwrap()).unwrap()
                },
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
                script_public_key: deployer_spk.clone(),
                block_daa_score: u["daaScore"].as_u64().unwrap(),
                is_coinbase: u["isCoinbase"].as_bool().unwrap(),
            })
            .collect();
        SignableTransaction::with_entries(unsigned, entries)
    }

    fn committed_sig(fx: &serde_json::Value) -> Vec<u8> {
        hex::decode(fx["tx"]["inputs"][0]["signatureScript"].as_str().unwrap()).expect("sig hex")
    }

    fn engine_accepts_input0(signable: &SignableTransaction) -> bool {
        let verifiable = signable.as_verifiable();
        let mut reused = SigHashReusedValues::new();
        let cache = Cache::new(10_000);
        let (input, entry) = verifiable.populated_inputs().next().unwrap();
        TxScriptEngine::from_transaction_input(&verifiable, input, 0, entry, &mut reused, &cache)
            .map(|mut e| e.execute().is_ok())
            .unwrap_or(false)
    }

    #[test]
    fn engine_accepts_the_wallet_deploy() {
        let fx = fixture();
        let signable = build(&fx, committed_sig(&fx));
        assert!(
            engine_accepts_input0(&signable),
            "the vendored 0.15.0 engine rejected the wallet deploy"
        );
        for index in 0..signable.tx.inputs.len() {
            crate::toccata_oracle::assert_v2(&signable, index, true, "wallet covenant deploy");
        }
    }

    #[test]
    fn engine_rejects_a_forged_deploy_signature() {
        let fx = fixture();
        // Byte 1 is inside the 64-byte schnorr signature (byte 0 is the 0x41 push op).
        let mut sig = committed_sig(&fx);
        sig[1] ^= 0x01;
        let signable = build(&fx, sig);
        assert!(
            !engine_accepts_input0(&signable),
            "the vendored 0.15.0 engine accepted a forged deploy signature"
        );
        crate::toccata_oracle::assert_v2(&signable, 0, false, "forged deploy signature");
    }

    /// The deploy is internally self-consistent: the P2SH the stake is locked to and the
    /// commitment in the payload hash the SAME redeem, and the payload ends with that redeem.
    /// (That the hash is blake2b(redeem) specifically is proven JS-side in covenantDeploy.test.js
    /// against expectedP2shScriptHex; here we prove the on-wire deploy does not lock the stake to
    /// one script while committing a different covenant in the payload - a redirect a wallet must
    /// never emit.)
    #[test]
    fn the_stake_lock_and_the_payload_commit_the_same_redeem() {
        let fx = fixture();
        let redeem_hex = fx["redeemHex"].as_str().unwrap();
        let out0 = fx["tx"]["outputs"][0]["scriptPublicKey"].as_str().unwrap();
        // Output 0 is a P2SH: aa20 <32-byte hash> 87.
        assert!(out0.starts_with("aa20") && out0.ends_with("87") && out0.len() == 4 + 64 + 2);
        let lock_hash = &out0[4..4 + 64];
        // The payload is aa20 <same hash> <redeem>.
        let payload = fx["tx"]["payloadHex"].as_str().unwrap();
        assert_eq!(
            &payload[0..4],
            "aa20",
            "payload is not a covenant commitment"
        );
        assert_eq!(
            &payload[4..4 + 64],
            lock_hash,
            "payload commits a DIFFERENT covenant than the stake is locked to"
        );
        assert!(
            payload.ends_with(redeem_hex),
            "payload does not carry the committed redeem"
        );
    }
}
