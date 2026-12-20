//! Optional, read-only inspector. Build with --example toccata-inspect.
//! Accept a single bounded synthetic v0 replay on stdin. The trusted VM's
//! normal replay is performed separately. Never use these records for signing,
//! submission, settlement, validation or a claim that the node accepted a spend.
use covex_toccata_engine::post_toccata_flags;
use kaspa_consensus_core::{
    hashing::sighash::SigHashReusedValuesUnsync,
    tx::{
        PopulatedTransaction, ScriptPublicKey, Transaction, TransactionId, TransactionInput,
        TransactionOutpoint, TransactionOutput, UtxoEntry,
    },
};
use kaspa_txscript::{
    caches::Cache, engine_context::EngineCtx, parse_script, pay_to_script_hash_script,
    TxScriptEngine,
};
use serde_json::{json, Value};
use std::io::{self, Read, Write};

const MAX_WIRE: usize = 16_384;
const MAX_INPUT: usize = 2_048;
const MAX_OPS: usize = 256;
const MAX_LOG: usize = 1_048_576;
const MAX_LINE: usize = 32_768;

// A deliberately narrow reader for the wire constructed by replay_blob.
// Only v0, no payload, no coinbase, no covenant bindings or unknown versions.
struct Reader<'a>(&'a [u8]);
impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let part = self.0.get(..n)?;
        self.0 = &self.0[n..];
        Some(part)
    }
    fn u8(&mut self) -> Option<u8> {
        self.take(1)?.first().copied()
    }
    fn u16(&mut self) -> Option<u16> {
        Some(u16::from_le_bytes(self.take(2)?.try_into().ok()?))
    }
    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }
    fn u64(&mut self) -> Option<u64> {
        Some(u64::from_le_bytes(self.take(8)?.try_into().ok()?))
    }
    fn bytes(&mut self, max: usize) -> Option<Vec<u8>> {
        let n = self.u32()? as usize;
        if !(1..=max).contains(&n) {
            return None;
        }
        Some(self.take(n)?.to_vec())
    }
    fn spk(&mut self) -> Option<ScriptPublicKey> {
        (self.u16()? == 0).then_some(())?;
        Some(ScriptPublicKey::from_vec(0, self.bytes(MAX_INPUT)?))
    }
}
fn transaction(wire: &[u8]) -> Option<(Transaction, Vec<UtxoEntry>, usize)> {
    if wire.len() > MAX_WIRE {
        return None;
    }
    let mut r = Reader(wire);
    if r.u16()? != 0 {
        return None;
    }
    let lock = r.u64()?;
    if r.u32()? != 0 {
        return None;
    }
    let count = r.u16()?;
    if !(1..=8).contains(&count) {
        return None;
    }
    let mut inputs = vec![];
    let mut entries = vec![];
    for _ in 0..count {
        let outpoint = TransactionOutpoint {
            transaction_id: TransactionId::from_bytes(r.take(32)?.try_into().ok()?),
            index: r.u32()?,
        };
        let sequence = r.u64()?;
        let sigops = r.u8()?;
        if sigops > 64 {
            return None;
        }
        inputs.push(TransactionInput::new(
            outpoint,
            r.bytes(MAX_INPUT)?,
            sequence,
            sigops,
        ));
        let amount = r.u64()?;
        let spk = r.spk()?;
        let daa = r.u64()?;
        if r.u8()? != 0 {
            return None;
        }
        entries.push(UtxoEntry::new(amount, spk, daa, false, None));
    }
    let count = r.u16()?;
    if !(1..=8).contains(&count) {
        return None;
    }
    let mut outputs = vec![];
    for _ in 0..count {
        outputs.push(TransactionOutput {
            value: r.u64()?,
            script_public_key: r.spk()?,
            covenant: None,
        });
    }
    let index = r.u16()? as usize;
    if index >= inputs.len() || !r.0.is_empty() {
        return None;
    }
    Some((
        Transaction::new(0, inputs, outputs, lock, Default::default(), 0, vec![]),
        entries,
        index,
    ))
}

struct Instruction {
    opcode: u8,
    offset: usize,
    // Used only to verify the hook still matches the expected instruction.
    display: String,
    redeem: bool,
}

fn schedule(tx: &Transaction, coin: &UtxoEntry, index: usize) -> Option<Vec<Instruction>> {
    let mut ops = vec![];
    let mut redeem = vec![];
    let signature = &tx.inputs[index].signature_script;
    for op in parse_script::<PopulatedTransaction<'_>, SigHashReusedValuesUnsync>(signature) {
        let op = op.ok()?;
        if !op.is_push_opcode() || ops.len() >= 65 {
            return None;
        }
        redeem = match op.value() {
            0x4f => vec![0x81],
            n @ 0x51..=0x60 => vec![n - 0x50],
            _ => op.get_data().to_vec(),
        };
        ops.push(Instruction {
            opcode: op.value(),
            offset: 0,
            display: op.to_string(),
            redeem: false,
        });
    }
    if redeem.is_empty() || pay_to_script_hash_script(&redeem) != coin.script_public_key {
        return None;
    }
    for (script, is_redeem) in [
        (coin.script_public_key.script(), false),
        (redeem.as_slice(), true),
    ] {
        let mut offset = 0;
        for (i, op) in
            parse_script::<PopulatedTransaction<'_>, SigHashReusedValuesUnsync>(script).enumerate()
        {
            let op = op.ok()?;
            if i >= MAX_OPS || op.value() == 0xa6 {
                return None;
            }
            let raw = op.serialize();
            if script.get(offset..offset + raw.len())? != raw.as_slice() {
                return None;
            }
            ops.push(Instruction {
                opcode: op.value(),
                offset,
                display: op.to_string(),
                redeem: is_redeem,
            });
            offset += raw.len();
        }
        if offset != script.len() {
            return None;
        }
    }
    Some(ops)
}

// The pinned hook is a pre-op visit, including non-taken paths. Reduce one
// in-memory record at a time to counts and, only for IF/NOTIF, the condition
// flag. No witness, public key, stack value, log string or source is emitted.
type Row = (usize, u8, usize, usize, bool);
struct Observer {
    instructions: Vec<Instruction>,
    seen: usize,
    rows: Vec<Row>,
    // None represents a nested IF inside an already inactive branch.
    conditions: Vec<Option<bool>>,
    remaining: usize,
    valid: bool,
}

fn stack(text: &str) -> Option<(usize, &str)> {
    let body = text.strip_prefix('[')?.strip_suffix(']')?;
    if body.is_empty() {
        return Some((0, ""));
    }
    let mut count = 0;
    let mut top = "";
    for item in body.split(", ") {
        top = item.strip_prefix("\"0x")?.strip_suffix('"')?;
        if top.len() % 2 != 0 || !top.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        count += 1;
    }
    Some((count, top))
}

// OpcodeData<bool> treats empty, zero and negative zero as false.
fn truth(top: &str) -> bool {
    top.strip_suffix("80")
        .unwrap_or(top)
        .bytes()
        .any(|b| b != b'0')
}

impl Observer {
    fn observe(&mut self, bytes: &[u8]) -> Option<()> {
        self.remaining = self.remaining.checked_sub(bytes.len())?;
        let line = std::str::from_utf8(bytes)
            .ok()?
            .strip_suffix('\n')?
            .strip_prefix("Executing opcode: ")?;
        let (display, rest) = line.split_once(", astack: ")?;
        let (alternate, main) = rest.split_once(", dstack: ")?;
        let current = self.instructions.get(self.seen)?;
        if current.display != display {
            return None;
        }
        self.seen += 1;
        if !current.redeem {
            return Some(());
        }
        let (d, top) = stack(main)?;
        let (a, _) = stack(alternate)?;
        let active = self.conditions.last().is_none_or(|v| *v == Some(true));
        self.rows
            .push((current.offset, current.opcode, d, a, active));
        match current.opcode {
            0x63 | 0x64 => self
                .conditions
                .push(active.then(|| truth(top) ^ (current.opcode == 0x64))),
            0x67 => {
                if let Some(Some(flag)) = self.conditions.last_mut() {
                    *flag = !*flag;
                }
            }
            0x68 => {
                self.conditions.pop();
            }
            _ => (),
        }
        Some(())
    }
}

// The VM formats the stack before calling the hook. Bound the scratch
// buffer separately from the child process address-space and wall limits.
struct Frame(Vec<u8>);
impl Write for Frame {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        if data.len() > MAX_LINE.saturating_sub(self.0.len()) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        self.0.extend_from_slice(data);
        Ok(data.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Write for Observer {
    // txscript uses writeln!(). Never forward output or return an error to
    // its unwrap(). If the hook format changes, withhold the entire trace.
    fn write_fmt(&mut self, args: std::fmt::Arguments<'_>) -> io::Result<()> {
        if self.valid {
            let mut line = Frame(Vec::new());
            self.valid = line.write_fmt(args).is_ok() && self.observe(&line.0).is_some();
            line.0.fill(0);
        }
        Ok(())
    }
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.valid = false;
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn inspect(wire: &[u8]) -> Option<Value> {
    let (tx, entries, index) = transaction(wire)?;
    let instructions = schedule(&tx, &entries[index], index)?;
    let operations = instructions.iter().filter(|op| op.redeem).count();
    let mut log = Observer {
        instructions,
        seen: 0,
        rows: vec![],
        conditions: vec![],
        remaining: MAX_LOG,
        valid: true,
    };
    let allowed = tx.inputs[index].compute_commit.allowed_script_units();
    let populated = PopulatedTransaction::new(&tx, entries);
    let cache = Cache::new(16);
    let reused = SigHashReusedValuesUnsync::new();
    let ctx = EngineCtx::new(&cache).with_reused(&reused);
    let (result, sigops, units) = {
        let mut engine = TxScriptEngine::from_transaction_input_with_script_units_limit(
            &populated,
            &populated.tx.inputs[index],
            index,
            &populated.entries[index],
            ctx,
            post_toccata_flags(),
            allowed,
        )
        .with_opcode_execution_log_buffer(&mut log);
        let result = engine.execute();
        (result, engine.used_sig_ops(), engine.used_script_units().0)
    };
    if !log.valid || log.rows.is_empty() || result.is_ok() && log.seen != log.instructions.len() {
        return None;
    }
    let error = result.err().map(|e| {
        format!("{e:?}")
            .split(['(', ' '])
            .next()
            .unwrap_or("")
            .to_string()
    });
    Some(
        json!({"version":1,"vm":"2.0.1","index":index,"error":error,"operations":operations,
        "used_units":units,"allowed_units":allowed.0,"used_sigops":sigops,"rows":log.rows}),
    )
}

fn main() {
    std::panic::set_hook(Box::new(|_| {}));
    let mut wire = vec![];
    let stdin = io::stdin().lock();
    if stdin
        .take((MAX_WIRE + 1) as u64)
        .read_to_end(&mut wire)
        .is_err()
    {
        std::process::exit(2)
    }
    let result = inspect(&wire);
    wire.fill(0);
    if let Some(report) = result {
        if serde_json::to_writer(io::stdout().lock(), &report).is_ok() {
            return;
        }
    }
    std::process::exit(2)
}

#[cfg(test)]
mod tests {
    use super::*;
    use covex_toccata_engine::execute_replay;

    fn data(target: &mut Vec<u8>, raw: &[u8]) {
        target.extend_from_slice(&(raw.len() as u32).to_le_bytes());
        target.extend_from_slice(raw);
    }

    fn sample(redeem: &[u8], pushes: &[u8]) -> Vec<u8> {
        let mut wire = vec![0; 14]; // version, lock time, payload length
        wire.extend_from_slice(&1u16.to_le_bytes());
        wire.extend_from_slice(&[0; 44]); // outpoint and sequence
        wire.push(1);
        let mut sig = pushes.to_vec();
        match redeem.len() {
            1..=75 => sig.push(redeem.len() as u8),
            76..=255 => sig.extend_from_slice(&[0x4c, redeem.len() as u8]),
            _ => {
                sig.push(0x4d);
                sig.extend_from_slice(&(redeem.len() as u16).to_le_bytes());
            }
        }
        sig.extend_from_slice(redeem);
        data(&mut wire, &sig);
        wire.extend_from_slice(&100_000_000u64.to_le_bytes());
        wire.extend_from_slice(&0u16.to_le_bytes());
        data(&mut wire, pay_to_script_hash_script(redeem).script());
        wire.extend_from_slice(&1u64.to_le_bytes());
        wire.push(0);
        wire.extend_from_slice(&1u16.to_le_bytes());
        wire.extend_from_slice(&99_900_000u64.to_le_bytes());
        wire.extend_from_slice(&0u16.to_le_bytes());
        data(&mut wire, &[0x51]);
        wire.extend_from_slice(&0u16.to_le_bytes());
        wire
    }

    fn parity(redeem: &[u8], pushes: &[u8], expected: Option<&str>) -> Value {
        let wire = sample(redeem, pushes);
        let primary = execute_replay(&wire);
        let report = inspect(&wire).expect("recorded");
        let primary_error = primary
            .as_ref()
            .err()
            .map(|text| text.split(['(', ' ']).next().unwrap());
        assert_eq!(primary_error, expected);
        assert_eq!(report["error"].as_str(), primary_error);
        report
    }

    #[test]
    fn pre_op_rows_match_reference_for_normal_and_skipped_paths() {
        let code = [0x63, 0x51, 0x67, 0x00, 0x68];
        let good = parity(&code, &[0x51], None);
        assert_eq!(
            good["rows"],
            json!([
                [0, 99, 1, 0, true],
                [1, 81, 0, 0, true],
                [2, 103, 1, 0, true],
                [3, 0, 1, 0, false],
                [4, 104, 1, 0, false]
            ])
        );
        for false_value in [vec![0], vec![1, 0], vec![1, 0x80], vec![2, 0, 0x80]] {
            let failed = parity(&code, &false_value, Some("EvalFalse"));
            assert_eq!(failed["rows"][1][4], false);
            assert_eq!(failed["rows"][3][4], true);
        }
        let nested = parity(
            &[0x63, 0x64, 0x51, 0x67, 0, 0x68, 0x67, 0x51, 0x68],
            &[0],
            None,
        );
        assert_eq!(nested["rows"][2][4], false);
        assert_eq!(nested["rows"][4][4], false);
        assert_eq!(nested["rows"][7][4], true);
        let inverted = parity(&[0x64, 0x51, 0x67, 0x00, 0x68], &[0], None);
        assert_eq!(inverted["rows"][1][4], true);
        let alt = parity(&[0x51, 0x6b, 0x6c], &[], None);
        assert_eq!(alt["rows"][2], json!([2, 108, 0, 1, true]));
    }

    #[test]
    fn equality_uses_exact_bytes_and_visits_are_not_failure_claims() {
        parity(&[1, 0, 0x87], &[1, 0], None);
        parity(&[1, 0, 0x87], &[0], Some("EvalFalse"));
        parity(&[0, 0x87], &[0], None);
        parity(&[0, 0x87], &[1, 0], Some("EvalFalse"));
        parity(&[0, 0x87], &[], Some("InvalidStackOperation"));
        parity(&[0], &[], Some("EvalFalse"));
        parity(&[0x51, 0x51], &[], Some("CleanStack"));
        parity(&[0x51, 0xb0], &[], Some("UnsatisfiedLockTime"));
        let verify = parity(&[0, 0x69, 0x51], &[], Some("VerifyError"));
        assert_eq!(verify["rows"].as_array().unwrap().len(), 2);
        // The VM checks disabled bytes before calling its hook.
        let disabled = parity(&[0x51, 0x80], &[], Some("OpcodeDisabled"));
        assert_eq!(disabled["rows"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn never_returns_stack_content_or_push_payloads() {
        let report = parity(
            &[0x75, 1, 0xa6, 0x75, 0x51],
            &[4, 0xde, 0xad, 0xbe, 0xef],
            None,
        );
        assert_eq!(report["rows"][2][0], 3);
        let raw = report.to_string();
        for word in ["deadbeef", "0x", "stack", "Executing", "OpData"] {
            assert!(!raw.contains(word));
        }
        let mut frame = Frame(vec![]);
        assert!(frame.write_all(&vec![0; MAX_LINE + 1]).is_err());
        assert!(frame.0.is_empty());
    }

    #[test]
    fn malformed_expensive_or_unsupported_replays_have_no_recording() {
        let original = sample(&[0x51], &[]);
        for i in 0..original.len() {
            assert!(inspect(&original[..i]).is_none());
        }
        for i in [0, 10, 14, original.len() - 1] {
            let mut invalid = original.clone();
            invalid[i] = 9;
            assert!(inspect(&invalid).is_none());
        }
        let mut trailing = original.clone();
        trailing.push(0);
        assert!(inspect(&trailing).is_none());
        assert!(inspect(&vec![0; MAX_WIRE + 1]).is_none());
        assert!(inspect(&sample(&[0xa6], &[])).is_none());
        assert!(inspect(&sample(&[0x4c], &[])).is_none());
        assert!(inspect(&sample(&[0x61; MAX_OPS + 1], &[])).is_none());
        assert!(inspect(&sample(&[0x51], &[0; 65])).is_none());
        assert!(inspect(&sample(&[0x51], &[0x76])).is_none());
        // Valid but expensive log stream. Refuse rather than returning
        // apparently complete visits or tripping an unbounded allocation.
        let mut witness = vec![0x4d, 0x08, 0x07];
        witness.extend_from_slice(&[0x51; 1800]);
        let mut program = vec![0x76; 20];
        program.push(0x51);
        assert!(inspect(&sample(&program, &witness)).is_none());
    }
}
