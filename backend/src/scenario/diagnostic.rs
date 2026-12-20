//! Diagnostics for synthetic v0 script execution only. The optional helper
//! never replaces the ordinary replay verdict or participates in validation.
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
};

pub(super) struct Outcome {
    pub error: Option<&'static str>,
}
impl Outcome {
    pub fn result(&self) -> &'static str {
        if self.error.is_some() {
            "rejected"
        } else {
            "accepted"
        }
    }
}

// Compare the enum tag, never return VM parameters. Some error payloads
// contain full user data. Unknown errors are NOT a script verdict.
pub(super) fn outcome(code: i32, message: &str) -> Option<Outcome> {
    if code == 0 && message.is_empty() {
        return Some(Outcome { error: None });
    }
    if code != 1 || message.contains(['\n', '\r']) {
        return None;
    }
    let tag = message.split(['(', ' ']).next()?;
    let suffix = message.strip_prefix(tag)?;
    if !suffix.is_empty()
        && !(suffix.starts_with('(') && suffix.ends_with(')')
            || suffix.starts_with(" { ") && suffix.ends_with('}'))
    {
        return None;
    }
    const CODES: &[&str] = &[
        "MalformedPushSize",
        "MalformedPush",
        "InvalidInputIndex",
        "InvalidCovInputIndex",
        "StackSizeExceeded",
        "InvalidOpcode",
        "OpcodeReserved",
        "OpcodeDisabled",
        "EmptyStack",
        "CleanStack",
        "EvalFalse",
        "EarlyReturn",
        "VerifyError",
        "InvalidState",
        "InvalidPubkey",
        "InvalidSignature",
        "SigcacheSignatureInvalid",
        "TooManyOperations",
        "NotATransactionInput",
        "ElementTooBig",
        "NotMinimalData",
        "InvalidSource",
        "UnsatisfiedLockTime",
        "NumberTooBig",
        "NullFail",
        "InvalidSignatureCount",
        "InvalidPubKeyCount",
        "InvalidSigHashType",
        "PubKeyFormat",
        "NoScripts",
        "SignatureScriptNotPushOnly",
        "ErrUnbalancedConditional",
        "InvalidStackOperation",
        "ScriptSize",
        "InvalidOutputIndex",
        "Serialization",
        "ExceededSigOpLimit",
        "ExceededCommittedScriptUnits",
        "ZkIntegrity",
        "OutOfBoundsSubstring",
        "InvalidIndex",
        "InvalidRange",
        "InvalidLengthOfBlockHash",
        "BlockNotSelected",
        "BlockAlreadyPruned",
        "BlockIsTooDeep",
        "CovenantsError",
    ];
    Some(Outcome {
        error: Some(*CODES.iter().find(|&&name| name == tag)?),
    })
}

const MAX_WIRE: usize = 16_384;
const MAX_FRAME: usize = 16_384;
const MAX_OPS: usize = 256;
// kaspa-txscript v2.0.1 MAX_STACK_SIZE, combined data and alternate.
const MAX_DEPTH: usize = 244;
const DEADLINE: Duration = Duration::from_millis(750);
type Visit = (u16, u8, u16, u16, bool);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    version: u8,
    vm: String,
    index: usize,
    error: Option<String>,
    operations: usize,
    used_units: u64,
    allowed_units: u64,
    used_sigops: u16,
    rows: Vec<Visit>,
}

// Recover instruction boundaries independently. A pushed byte can never
// identify a visited opcode, even when the helper returns an invalid row.
fn boundaries(raw: &[u8]) -> Option<Vec<(usize, u8)>> {
    let mut at = 0;
    let mut ops = vec![];
    while at < raw.len() {
        if ops.len() >= MAX_OPS {
            return None;
        }
        let op = raw[at];
        ops.push((at, op));
        at += 1;
        let size = match op {
            0x01..=0x4b => op as usize,
            0x4c..=0x4e => {
                let n = 1usize << (op - 0x4c);
                let mut field = [0; 4];
                field[..n].copy_from_slice(raw.get(at..at + n)?);
                at += n;
                u32::from_le_bytes(field) as usize
            }
            _ => 0,
        };
        at = at.checked_add(size)?;
    }
    (at == raw.len() && !ops.is_empty()).then_some(ops)
}

fn validated(bytes: &[u8], ops: &[(usize, u8)], index: usize, primary: &Value) -> Option<Record> {
    let parsed: Record = serde_json::from_slice(bytes).ok()?;
    let accepted = match primary.get("result")?.as_str()? {
        "accepted" => true,
        "rejected" => false,
        _ => return None,
    };
    if parsed.version != 1
        || parsed.vm != "2.0.1"
        || parsed.index != index
        || parsed.operations != ops.len()
        || parsed.rows.is_empty()
        || parsed.rows.len() > ops.len()
        || parsed.allowed_units > 6_409_999
        || parsed.allowed_units % 100_000 != 9_999
        || parsed.used_sigops > 64
        || parsed.error.is_none() != accepted
        || parsed.error.as_deref() != primary["vm_error"].as_str()
        || parsed.used_units > parsed.allowed_units
        || parsed.used_units < 100_000 * u64::from(parsed.used_sigops)
        || accepted && parsed.rows.len() != ops.len()
    {
        return None;
    }
    for (row, &(offset, opcode)) in parsed.rows.iter().zip(ops) {
        if row.0 as usize != offset
            || row.1 != opcode
            || usize::from(row.2) + usize::from(row.3) > MAX_DEPTH
            || offset == 0 && (!row.4 || row.2 > 64 || row.3 != 0)
        {
            return None;
        }
    }
    Some(parsed)
}

async fn process(executable: &Path, wire: &[u8]) -> Option<Vec<u8>> {
    if !executable.is_absolute() || wire.len() > MAX_WIRE {
        return None;
    }
    // No shell, request arguments, inherited environment, core dump, stderr
    // forwarding or files. If prlimit is unavailable the trace is optional.
    let mut child = Command::new("/usr/bin/prlimit")
        .args([
            "--as=268435456",
            "--cpu=1",
            "--core=0",
            "--fsize=0",
            "--nofile=32",
            "--",
        ])
        .arg(executable)
        .env_clear()
        .current_dir("/")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut source = child.stdin.take()?;
    let mut sink = child.stdout.take()?.take(MAX_FRAME as u64 + 1);
    let mut bytes = vec![];
    let write = async move {
        source.write_all(wire).await?;
        source.shutdown().await
    };
    let (sent, read, status) = tokio::join!(write, sink.read_to_end(&mut bytes), child.wait());
    sent.ok()?;
    if read.ok()? > MAX_FRAME || !status.ok()?.success() {
        return None;
    }
    Some(bytes)
}

pub(super) async fn inspect(wire: &[u8], redeem: &str, index: usize, primary: &Value) -> Value {
    let Some(executable) = std::env::var_os("COVEX_TOCCATA_INSPECT") else {
        return json!({"state":"disabled"});
    };
    limited(
        Path::new(&executable),
        wire,
        redeem,
        index,
        primary,
        DEADLINE,
    )
    .await
}

async fn limited(
    executable: &Path,
    wire: &[u8],
    redeem: &str,
    index: usize,
    primary: &Value,
    deadline: Duration,
) -> Value {
    let Some(ops) = hex::decode(redeem)
        .ok()
        .filter(|code| code.len() <= 2048 && wire.len() <= MAX_WIRE)
        .and_then(|code| boundaries(&code))
    else {
        return json!({"state":"limit"});
    };
    let bytes = match tokio::time::timeout(deadline, process(executable, wire)).await {
        Ok(Some(bytes)) => bytes,
        Ok(None) => return json!({"state":"unavailable"}),
        Err(_) => return json!({"state":"timeout"}),
    };
    let Some(r) = validated(&bytes, &ops, index, primary) else {
        return json!({"state":"mismatch"});
    };
    // Build a fresh response from the whitelisted fields. No VM text or
    // helper-controlled keys can appear in the browser.
    json!({"state":"recorded","vm":r.vm,"index":index,
        "digest":hex::encode(Sha256::digest(wire)),"operations":r.operations,
        "used_units":r.used_units,"allowed_units":r.allowed_units,
        "used_sigops":r.used_sigops,"rows":r.rows})
}

#[cfg(test)]
mod tests;
