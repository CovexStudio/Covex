//! Prepare a single-input genesis plan. No secret keys, signing or submission.
//! The private GD01 frame is little-endian. Only the two script blobs are
//! variable-length (u32 lengths). The final tag requires either EOF or one
//! complete key and wallet signature, followed by EOF.

use super::encode_hex;
use covex_toccata_engine::post_toccata_flags;
use kaspa_consensus_core::{
    constants::MAX_SOMPI,
    hashing::{
        sighash::{calc_schnorr_signature_hash, SigHashReusedValuesUnsync},
        sighash_type::SIG_HASH_ALL,
    },
    tx::{
        GenesisCovenantGroup, PopulatedTransaction, ScriptPublicKey, Transaction, TransactionId,
        TransactionInput, TransactionOutpoint, TransactionOutput, UtxoEntry,
    },
};
use kaspa_txscript::{
    caches::Cache, covenants::CovenantsContext, engine_context::EngineCtx,
    pay_to_script_hash_script, TxScriptEngine,
};
use std::io::Read;

// Keep the P2PK budget and change floor in step with the backend.
const P2PK_BUDGET: u16 = 11;
const DUST: u64 = 10_000;
const LIMIT: usize = 2 * 1024 * 1024;
const INVALID: &str = "invalid genesis request";
const INVALID_SIGNATURE: &str = "invalid funding signature";

type Result<T> = std::result::Result<T, &'static str>;

fn field<const N: usize>(raw: &mut &[u8]) -> Result<[u8; N]> {
    let mut bytes = [0; N];
    raw.read_exact(&mut bytes).map_err(|_| INVALID)?;
    Ok(bytes)
}

fn blob<'a>(raw: &mut &'a [u8]) -> Result<&'a [u8]> {
    let n = u32::from_le_bytes(field(raw)?) as usize;
    if n == 0 || n > raw.len() {
        return Err(INVALID);
    }
    let (data, rest) = raw.split_at(n);
    *raw = rest;
    Ok(data)
}

fn decode(mut raw: &[u8]) -> Result<(Transaction, UtxoEntry)> {
    if raw.len() > LIMIT || field(&mut raw)? != *b"GD01" {
        return Err(INVALID);
    }
    let txid = TransactionId::from_bytes(field(&mut raw)?);
    let index = u32::from_le_bytes(field(&mut raw)?);
    let amount = u64::from_le_bytes(field(&mut raw)?);
    let stake = u64::from_le_bytes(field(&mut raw)?);
    let change = u64::from_le_bytes(field(&mut raw)?);
    let lock = u64::from_le_bytes(field(&mut raw)?);
    let daa = u64::from_le_bytes(field(&mut raw)?);
    let script = field::<34>(&mut raw)?;
    let redeem = blob(&mut raw)?;
    let payload = blob(&mut raw)?;
    if payload.len() > 32_000 {
        return Err(INVALID);
    }
    if amount > MAX_SOMPI
        || stake < DUST
        || (change != 0 && change < DUST)
        || stake.checked_add(change).ok_or(INVALID)? >= amount
        || script[0] != 0x20
        || script[33] != 0xac
    {
        return Err(INVALID);
    }
    let signature_script = match field::<1>(&mut raw)? {
        [0] => vec![],
        [1] if field::<32>(&mut raw)? == script[1..33] => {
            let signature = field::<64>(&mut raw)?;
            let mut witness = vec![65];
            witness.extend_from_slice(&signature);
            witness.push(SIG_HASH_ALL.to_u8());
            witness
        }
        _ => return Err(INVALID),
    };
    if !raw.is_empty() {
        return Err(INVALID);
    }

    let input = TransactionInput::new_with_compute_budget(
        TransactionOutpoint::new(txid, index),
        signature_script,
        0,
        P2PK_BUDGET,
    );
    let spender = ScriptPublicKey::from_vec(0, script.to_vec());
    let mut outputs = vec![TransactionOutput::new(
        stake,
        pay_to_script_hash_script(redeem),
    )];
    if change != 0 {
        outputs.push(TransactionOutput::new(change, spender.clone()));
    }
    let mut tx = Transaction::new_non_finalized(
        1,
        vec![input],
        outputs,
        lock,
        Default::default(),
        0,
        payload.to_vec(),
    );
    tx.populate_genesis_covenants(&[GenesisCovenantGroup::new(0, vec![0])])
        .map_err(|_| INVALID)?;
    tx.finalize();
    Ok((tx, UtxoEntry::new(amount, spender, daa, false, None)))
}

fn plan(raw: &[u8]) -> Result<String> {
    use kaspa_rpc_core::RpcTransaction;
    use workflow_serializer::prelude::Serializer;

    let (tx, entry) = decode(raw)?;
    let id = tx.outputs[0].covenant.ok_or(INVALID)?.covenant_id;
    let populated = PopulatedTransaction::new(&tx, vec![entry]);
    let covenants = CovenantsContext::from_tx(&populated).map_err(|_| INVALID)?;
    let reused = SigHashReusedValuesUnsync::new();
    let hash = calc_schnorr_signature_hash(&populated, 0, SIG_HASH_ALL, &reused);
    let mut extra = String::new();
    let input = &tx.inputs[0];
    if !input.signature_script.is_empty() {
        let cache = Cache::new(1);
        let ctx = EngineCtx::new(&cache)
            .with_reused(&reused)
            .with_covenants_ctx(&covenants);
        let mut vm = TxScriptEngine::from_transaction_input_with_script_units_limit(
            &populated,
            input,
            0,
            &populated.entries[0],
            ctx,
            post_toccata_flags(),
            input.compute_commit.allowed_script_units(),
        );
        vm.execute().map_err(|_| INVALID_SIGNATURE)?;
        let rpc = RpcTransaction::from(&tx);
        let bytes = rpc.try_to_vec().map_err(|_| INVALID)?;
        extra = format!(
            r#","wire_hex":"{}","wire_contains_id":true"#,
            encode_hex(&bytes),
        );
    }
    let body = format!(
        r#"{{"covenant_id":"{id}","sighash":"{hash}","version":1,"submit":false,"submitted":false,"broadcast":false,"outputs":{},"payload_len":{},"change_bound":false{extra}}}"#,
        tx.outputs.len(),
        tx.payload.len(),
    );
    if body.len() >= 65_536 {
        return Err(INVALID);
    }
    Ok(body)
}

pub(super) fn read(input: impl Read) -> Result<String> {
    let mut raw = vec![];
    input
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut raw)
        .map_err(|_| INVALID)?;
    plan(&raw)
}

#[cfg(test)]
mod tests {
    use super::*;
    use covex_toccata_engine::{genesis_covenant_id_at, CovenantOutput};
    use serde_json::{json, Value};

    fn frame(amount: u64, stake: u64, change: u64) -> Vec<u8> {
        let mut b = b"GD01".to_vec();
        b.extend_from_slice(&[0x21; 32]);
        b.extend_from_slice(&7u32.to_le_bytes());
        for v in [amount, stake, change, 0, 474_165_565] {
            b.extend_from_slice(&v.to_le_bytes());
        }
        b.push(0x20);
        b.extend_from_slice(&[0xdb; 32]);
        b.push(0xac);
        let redeem = super::super::decode_hex("760481876f37876375516951676a68").unwrap();
        b.extend_from_slice(&(redeem.len() as u32).to_le_bytes());
        b.extend_from_slice(&redeem);
        b.extend_from_slice(&1u32.to_le_bytes());
        b.extend_from_slice(&[0, 0]); // payload and no signature
        b
    }

    fn result(b: &[u8]) -> Value {
        serde_json::from_str(&plan(b).unwrap()).unwrap()
    }

    #[test]
    fn matches_prior_unsigned_versions_and_keeps_change_unbound() {
        // Fixed unsigned fixtures from the historical genesis-deploy command.
        for (change, hash) in [
            (
                0,
                "e7d5dc824db65c9c1a67744e88a5046c932a591d7fc93756174ce2b7e55b09ab",
            ),
            (
                900_000,
                "974ac2a2811998c6cf830c6e6376e25e33b04add004950e0b39627333741e70e",
            ),
        ] {
            let b = frame(10_000_000, 9_000_000, change);
            let id = "6544df4c76ae0aae79090978ae7415ad10170fd361a8db5abc82cb15e6757f42";
            assert_eq!(
                result(&b),
                json!({
                    "covenant_id":id, "sighash":hash, "version":1,
                    "submit":false, "submitted":false, "broadcast":false,
                    "outputs":1+usize::from(change!=0), "payload_len":1, "change_bound":false
                })
            );
            let (tx, coin) = decode(&b).unwrap();
            assert_eq!(tx.version, 1);
            assert_eq!(tx.inputs.len(), 1);
            assert_eq!(tx.inputs[0].compute_commit.compute_budget(), Some(11));
            assert_eq!(tx.inputs[0].compute_commit.sig_op_count(), None);
            assert!(tx.inputs[0].signature_script.is_empty());
            assert_eq!(tx.outputs[0].value, 9_000_000);
            let binding = tx.outputs[0].covenant.unwrap();
            assert_eq!(binding.authorizing_input, 0);
            assert_eq!(binding.covenant_id.to_string(), id);
            if change != 0 {
                assert_eq!(tx.outputs[1].value, change);
                assert_eq!(tx.outputs[1].script_public_key, coin.script_public_key);
                assert!(tx.outputs[1].covenant.is_none());
            }
        }
    }

    #[test]
    fn compares_exact_sompi_and_independent_outpoint_binding() {
        let stake = 9_007_199_254_740_993;
        let b = frame(stake + 50_001, stake, 10_001);
        let (tx, coin) = decode(&b).unwrap();
        assert_eq!(coin.amount, stake + 50_001);
        assert_eq!(tx.outputs[0].value, stake);
        assert_eq!(tx.outputs[1].value, 10_001);
        assert_eq!(
            coin.amount - tx.outputs.iter().map(|o| o.value).sum::<u64>(),
            40_000
        );
        let output = CovenantOutput {
            value: stake,
            redeem: super::super::decode_hex("760481876f37876375516951676a68").unwrap(),
        };
        let expected = genesis_covenant_id_at([0x21; 32], 7, &[(0, output)]).unwrap();
        let original = result(&b);
        assert_eq!(original["covenant_id"], encode_hex(&expected));
        let changed = |offset| {
            let mut mutated = b.clone();
            mutated[offset] ^= 1;
            result(&mutated)
        };
        for offset in [4, 36, 48, 118] {
            // txid, index, stake and redeem
            assert_ne!(original["covenant_id"], changed(offset)["covenant_id"]);
            assert_ne!(original["sighash"], changed(offset)["sighash"]);
        }
        for offset in [40, 56, 64, b.len() - 2] {
            // amount, unbound change, lock time, payload
            assert_eq!(original["covenant_id"], changed(offset)["covenant_id"]);
            assert_ne!(original["sighash"], changed(offset)["sighash"]);
        }
    }

    #[test]
    fn rejects_invalid_money_script_and_unverified_wallet_witnesses() {
        for (amount, stake, change) in [
            (20_000, 10_000, 10_000),
            (19_999, 10_000, 10_000),
            (0, 10_000, 0),
            (MAX_SOMPI + 1, 10_000, 0),
            (50_000, 0, 10_000),
            (50_000, 9_999, 0),
            (50_000, 10_000, 9_999),
            (50_000, u64::MAX, 10_000),
            (50_000, 10_000, u64::MAX),
        ] {
            assert!(plan(&frame(amount, stake, change)).is_err());
        }
        let mut b = frame(20_001, 10_000, 10_000);
        assert!(plan(&b).is_ok());
        for offset in [0, 80, 113] {
            // magic, script prefix and suffix
            b[offset] ^= 1;
            assert!(plan(&b).is_err());
            b[offset] ^= 1;
        }
        *b.last_mut().unwrap() = 1;
        b.extend_from_slice(&[0xdb; 32]);
        b.extend_from_slice(&[0; 64]);
        for n in 0..b.len() {
            assert!(plan(&b[..n]).is_err(), "truncation at {n}");
        }
        assert_eq!(plan(&b).unwrap_err(), INVALID_SIGNATURE);
        let key = b.len() - 96;
        b[key] ^= 1;
        assert_eq!(plan(&b).unwrap_err(), INVALID);
        assert!(read(std::io::repeat(0)).is_err());
    }
}
