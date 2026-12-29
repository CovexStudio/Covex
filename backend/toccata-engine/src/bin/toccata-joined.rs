//! Local v0 multi-input simulations on the pinned engine. A supplied
//! witness is already encoded. The CLI has no signing or network path.
//!
//! The legacy public fixture CLI takes count, lock time, then a group of
//! redeem, witness, value and covenant ID per input, followed by output
//! value/redeem pairs. Private -stdin modes read the same fields as hex
//! lines, with a mandatory output count immediately before the pairs.

use covex_toccata_engine::post_toccata_flags;
use kaspa_consensus_core::{
    hashing::{
        sighash::{calc_schnorr_signature_hash, SigHashReusedValuesUnsync},
        sighash_type::SIG_HASH_ALL,
    },
    tx::{
        CovenantBinding, PopulatedTransaction, Transaction, TransactionId, TransactionInput,
        TransactionOutpoint, TransactionOutput, UtxoEntry,
    },
    Hash,
};
use kaspa_txscript::{
    caches::Cache, covenants::CovenantsContext, engine_context::EngineCtx, hex,
    pay_to_script_hash_script, pay_to_script_hash_signature_script_with_flags, TxScriptEngine,
};
use std::io::{self, Read, Write};
use std::process::ExitCode;

const MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_FIELDS: usize = 2 + 8 * 4 + 1 + 8 * 2;

struct Fields<'a> {
    lines: &'a [&'a str],
}

impl Fields<'_> {
    fn next(&mut self) -> Result<Vec<u8>, String> {
        let (field, rest) = self.lines.split_first().ok_or("missing field")?;
        self.lines = rest;
        if field.len() % 2 != 0 || !field.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("invalid hex field".into());
        }
        hex::decode(field).map_err(|_| "invalid hex field".into())
    }

    fn fixed<const N: usize>(&mut self) -> Result<[u8; N], String> {
        self.next()?
            .try_into()
            .map_err(|_| "wrong field length".into())
    }

    fn number(&mut self) -> Result<u64, String> {
        Ok(u64::from_le_bytes(self.fixed()?))
    }

    fn count(&mut self) -> Result<usize, String> {
        let [n] = self.fixed()?;
        Ok(usize::from(n))
    }
}

fn simulate(fields: &[&str], hashes: bool, framed: bool) -> Result<Vec<u8>, String> {
    let mut args = Fields { lines: fields };
    let n = args.count()?;
    if !(2..=8).contains(&n) {
        return Err("this local check runs 2 to 8 inputs".into());
    }
    let lock_time = args.number()?;
    let flags = post_toccata_flags();
    let mut inputs = Vec::with_capacity(n);
    let mut entries = Vec::with_capacity(n);
    for index in 0..n {
        let redeem = args.next()?;
        let witness = args.next()?;
        let value = args.number()?;
        let id = Hash::from_bytes(args.fixed().map_err(|_| "a covenant id is 32 bytes")?);
        if !hashes && (redeem.is_empty() || witness.is_empty()) {
            return Err("each redeem and each witness is required".into());
        }
        if redeem.is_empty() {
            return Err("each redeem is required".into());
        }
        if value == 0 {
            return Err("each stake must be a positive number of sompi".into());
        }
        let spk = pay_to_script_hash_script(&redeem);
        let script = pay_to_script_hash_signature_script_with_flags(redeem, witness, flags)
            .map_err(|_| "invalid witness encoding")?;
        // Historical simulation outpoints, signature operation count and DAA
        // match the unsigned joined-inputs and amount-pair modes.
        let mut txid = [4; 32];
        txid[0] = index as u8;
        let previous = TransactionOutpoint {
            transaction_id: TransactionId::from_bytes(txid),
            index: 0,
        };
        inputs.push(TransactionInput::new(previous, script, 0, 160));
        entries.push(UtxoEntry::new(value, spk, 474_165_565, false, Some(id)));
    }

    let count = if framed {
        args.count()?
    } else {
        args.lines.len() / 2
    };
    if !(1..=8).contains(&count) || args.lines.len() != 2 * count {
        return Err("expected 1 to 8 complete output pairs".into());
    }
    let mut outputs = Vec::with_capacity(count);
    let first_id = entries[0].covenant_id.ok_or("missing first covenant id")?;
    for _ in 0..count {
        let value = args.number()?;
        let redeem = args.next()?;
        if redeem.is_empty() {
            return Err("each output redeem is required".into());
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

    let tx = Transaction::new(0, inputs, outputs, lock_time, Default::default(), 0, vec![]);
    let populated = PopulatedTransaction::new(&tx, entries);
    let reused = SigHashReusedValuesUnsync::new();
    if hashes {
        let mut report = Vec::with_capacity(n * 65);
        for index in 0..n {
            let hash = calc_schnorr_signature_hash(&populated, index, SIG_HASH_ALL, &reused);
            writeln!(report, "{hash}").map_err(|_| "hash output failed")?;
        }
        return Ok(report);
    }

    let cache = Cache::new(16);
    let covenants =
        CovenantsContext::from_tx(&populated).map_err(|_| "invalid covenant context")?;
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
        vm.execute().map_err(|err| {
            let label = format!("{err:?}");
            if !framed {
                return format!("input {index}: {label}");
            }
            // Some VM diagnostics include stack bytes. Private failures expose
            // only a bounded input index and an allowlisted error category.
            let category = match label.split(['(', ' ']).next() {
                Some("VerifyError") => "VerifyError",
                Some("EvalFalse") => "EvalFalse",
                Some("UnsatisfiedLockTime") => "UnsatisfiedLockTime",
                _ => "Rejected",
            };
            format!("input {index}: {category}")
        })?;
    }
    Ok(b"ok\n".to_vec())
}

fn run() -> Result<Vec<u8>, String> {
    let mut args = std::env::args_os().skip(1);
    let (hashes, framed) = match args.next().as_deref().and_then(|mode| mode.to_str()) {
        Some("joined-sighash") => (true, false),
        Some("joined-spend") => (false, false),
        Some("joined-sighash-stdin") => (true, true),
        Some("joined-spend-stdin") => (false, true),
        _ => return Err("unsupported joined operation".into()),
    };
    if framed {
        if args.next().is_some() {
            return Err("stdin mode takes no arguments".into());
        }
        let mut frame = String::new();
        io::stdin()
            .lock()
            .take(MAX_BYTES as u64 + 1)
            .read_to_string(&mut frame)
            .map_err(|_| "invalid joined frame")?;
        if frame.len() > MAX_BYTES {
            return Err("joined frame too large".into());
        }
        let lines = frame.strip_suffix('\n').ok_or("missing final LF")?;
        let fields: Vec<_> = lines.split('\n').take(MAX_FIELDS + 1).collect();
        if fields.len() > MAX_FIELDS {
            return Err("too many fields".into());
        }
        simulate(&fields, hashes, true)
    } else {
        let values: Vec<_> = args.take(MAX_FIELDS).collect();
        if values.len() >= MAX_FIELDS {
            return Err("too many fields".into());
        }
        let fields = values
            .iter()
            .map(|v| v.to_str().ok_or("invalid hex field"))
            .collect::<Result<Vec<_>, _>>()?;
        simulate(&fields, hashes, false)
    }
}

fn main() -> ExitCode {
    // The stdin modes must never echo private fields, even after a VM error.
    std::panic::set_hook(Box::new(|_| {}));
    match run() {
        Ok(report) => {
            if io::stdout().lock().write_all(&report).is_ok() {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            }
        }
        Err(reason) => {
            eprintln!("{reason}");
            ExitCode::FAILURE
        }
    }
}
