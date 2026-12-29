//! Unsigned v0 compatibility simulations. The caller supplies already encoded
//! witness bytes. No keys or node are used.

use super::decode_hex;
use covex_toccata_engine::post_toccata_flags;
use kaspa_consensus_core::{
    hashing::sighash::SigHashReusedValuesUnsync,
    tx::{
        CovenantBinding, PopulatedTransaction, Transaction, TransactionId, TransactionInput,
        TransactionOutpoint, TransactionOutput, UtxoEntry,
    },
    Hash,
};
use kaspa_txscript::{
    caches::Cache, covenants::CovenantsContext, engine_context::EngineCtx,
    pay_to_script_hash_script, pay_to_script_hash_signature_script_with_flags, TxScriptEngine,
};

const INPUT_COUNT: &str = "this local check runs 2 to 8 inputs";
const OUTPUT_COUNT: &str = "this local check runs 1 to 8 outputs";
const OUTPUT_PAIR: &str = "each output is an 8-byte amount and a redeem";
const EQUAL_FIELDS: &str =
    "equal-inputs wants a witness, a one-byte count, an 8-byte value, and a one-byte fault";
const JOINED_FIELDS: &str = "each input wants an 8-byte value and a 32-byte covenant id";

#[derive(Clone)]
struct Leg {
    redeem: Vec<u8>,
    witness: Vec<u8>,
    value: u64,
    id: [u8; 32],
}

fn field(args: &mut impl Iterator<Item = String>) -> Result<Vec<u8>, String> {
    decode_hex(&args.next().unwrap_or_default())
}

fn count(bytes: &[u8], error: &str) -> Result<usize, String> {
    match bytes {
        [n @ 2..=8] => Ok(usize::from(*n)),
        [_] => Err(INPUT_COUNT.into()),
        _ => Err(error.into()),
    }
}

pub(super) fn equal_inputs(
    script: &[u8],
    args: &mut impl Iterator<Item = String>,
) -> Result<(), String> {
    let witness = field(args)?;
    let n = count(&field(args)?, EQUAL_FIELDS)?;
    let value = u64::from_le_bytes(field(args)?.try_into().map_err(|_| EQUAL_FIELDS)?);
    let [fault] = *field(args)?.as_slice() else {
        return Err(EQUAL_FIELDS.into());
    };
    if script.is_empty() || witness.is_empty() {
        return Err("the redeem and the witness are both required".into());
    }
    if value == 0 {
        return Err("the stake must be a positive number of sompi".into());
    }

    let mut legs = vec![
        Leg {
            redeem: script.to_vec(),
            witness,
            value,
            id: [7; 32]
        };
        n
    ];
    // Change the final simulated UTXO only. The script decides whether to
    // reject it, including a one-sompi stake reduced to zero.
    match fault {
        0 => (),
        1 => legs[n - 1].value -= 1,
        2 => legs[n - 1].id = [8; 32],
        _ => return Err("the fault byte is 0, 1, or 2".into()),
    }
    execute(legs, args)
}

pub(super) fn joined_inputs(
    first: &[u8],
    args: &mut impl Iterator<Item = String>,
) -> Result<(), String> {
    let n = count(first, "joined-inputs wants a one-byte count")?;
    let mut legs = Vec::with_capacity(n);
    for _ in 0..n {
        let redeem = field(args)?;
        let witness = field(args)?;
        let value = u64::from_le_bytes(field(args)?.try_into().map_err(|_| JOINED_FIELDS)?);
        let id = field(args)?.try_into().map_err(|_| JOINED_FIELDS)?;
        if redeem.is_empty() || witness.is_empty() {
            return Err("each redeem and each witness is required".into());
        }
        if value == 0 {
            return Err("each stake must be a positive number of sompi".into());
        }
        legs.push(Leg {
            redeem,
            witness,
            value,
            id,
        });
    }
    execute(legs, args)
}

fn execute(legs: Vec<Leg>, args: &mut impl Iterator<Item = String>) -> Result<(), String> {
    // All historical outputs belong to the first input, even when later
    // inputs have different covenant IDs. No live v0 output is constructed.
    let first_id = Hash::from_bytes(legs[0].id);
    let mut outputs = Vec::new();
    while let Some(amount) = args.next() {
        if outputs.len() == 8 {
            return Err(OUTPUT_COUNT.into());
        }
        let value = u64::from_le_bytes(decode_hex(&amount)?.try_into().map_err(|_| OUTPUT_PAIR)?);
        let redeem = field(args)?;
        if redeem.is_empty() {
            return Err(OUTPUT_PAIR.into());
        }
        outputs.push(TransactionOutput {
            value,
            script_public_key: pay_to_script_hash_script(&redeem),
            covenant: Some(CovenantBinding {
                authorizing_input: 0,
                covenant_id: first_id,
            }),
        });
    }
    if outputs.is_empty() {
        return Err(OUTPUT_COUNT.into());
    }

    let flags = post_toccata_flags();
    let mut inputs = Vec::with_capacity(legs.len());
    let mut entries = Vec::with_capacity(legs.len());
    for (index, leg) in legs.into_iter().enumerate() {
        let spk = pay_to_script_hash_script(&leg.redeem);
        let script = pay_to_script_hash_signature_script_with_flags(leg.redeem, leg.witness, flags)
            .map_err(|err| format!("{err:?}"))?;
        // Match the amount-pair simulation's distinct outpoints and DAA.
        let mut txid = [4; 32];
        txid[0] = index as u8;
        let previous = TransactionOutpoint {
            transaction_id: TransactionId::from_bytes(txid),
            index: 0,
        };
        inputs.push(TransactionInput::new(previous, script, 0, 160));
        entries.push(UtxoEntry::new(
            leg.value,
            spk,
            474_165_565,
            false,
            Some(Hash::from_bytes(leg.id)),
        ));
    }

    let tx = Transaction::new(0, inputs, outputs, 0, Default::default(), 0, vec![]);
    let populated = PopulatedTransaction::new(&tx, entries);
    let cache = Cache::new(16);
    let reused = SigHashReusedValuesUnsync::new();
    let covenants = CovenantsContext::from_tx(&populated).map_err(|err| format!("{err:?}"))?;
    for (index, input) in tx.inputs.iter().enumerate() {
        let ctx = EngineCtx::new(&cache)
            .with_reused(&reused)
            .with_covenants_ctx(&covenants);
        let mut vm = TxScriptEngine::from_transaction_input(
            &populated,
            input,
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
