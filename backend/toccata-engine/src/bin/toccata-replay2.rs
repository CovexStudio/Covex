//! Offline v1 replay and v0 authoring checks. Only standard input carries transaction bytes.
use covex_toccata_engine::{author_replay_v0, execute_replay_v1, REPLAY_V1_LIMIT};
use std::io::{self, Read};
use std::process::ExitCode;

// Keep the scenario diagnostic vocabulary, except malformed pushes. A bad
// frame or an unknown VM diagnostic cannot establish a rejection verdict.
const UNAVAILABLE: &str = "replay record is incomplete or unsupported";
const CATEGORIES: &[&str] = &[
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

fn category(reason: &str) -> &'static str {
    if reason == "invalid covenant context" {
        return "CovenantsError";
    }
    let tag = reason.split(['(', ' ']).next().unwrap_or_default();
    let suffix = &reason[tag.len()..];
    if reason.contains(['\r', '\n'])
        || !(suffix.is_empty()
            || suffix.starts_with('(') && suffix.ends_with(')')
            || suffix.starts_with(" { ") && suffix.ends_with('}'))
    {
        return UNAVAILABLE;
    }
    CATEGORIES
        .iter()
        .copied()
        .find(|&name| name == tag)
        .unwrap_or(UNAVAILABLE)
}

fn run() -> Result<u64, &'static str> {
    let mut args = std::env::args_os().skip(1);
    let replay = match args.next().as_deref().and_then(|op| op.to_str()) {
        Some("replay2-stdin") => execute_replay_v1,
        Some("author-v0-stdin") => author_replay_v0,
        _ => return Err("replay requires a single stdin record"),
    };
    if args.next().is_some() {
        return Err("replay requires a single stdin record");
    }
    let mut bytes = Vec::new();
    io::stdin()
        .lock()
        .take(REPLAY_V1_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "replay input unavailable")?;
    replay(&bytes)
        .map(|report| report.used_script_units)
        .map_err(|why| category(&why))
}

fn main() -> ExitCode {
    std::panic::set_hook(Box::new(|_| {}));
    match run() {
        Ok(units) => {
            println!("script_units_used={units}");
            ExitCode::SUCCESS
        }
        Err(reason) => {
            eprintln!("{reason}");
            ExitCode::FAILURE
        }
    }
}

#[test]
fn only_known_native_categories_can_be_verdicts() {
    for name in [
        "NullFail",
        "EmptyStack",
        "InvalidSignature",
        "VerifyError",
        "UnsatisfiedLockTime",
    ] {
        assert_eq!(category(name), name);
    }
    assert_eq!(
        category("InvalidStackOperation(1, 0)"),
        "InvalidStackOperation"
    );
    assert_eq!(
        category("ExceededCommittedScriptUnits { used: 10032, limit: 9999 }"),
        "ExceededCommittedScriptUnits"
    );
    assert_eq!(
        category("CovenantsError(WrongGenesisCovenantId(0, private))"),
        "CovenantsError"
    );
    for invalid in [
        "EvalFalse private",
        "NullFail\nprivate",
        "InvalidSignature(private",
        "MalformedPushSize(1)",
        "replay incomplete",
        "unexpected error",
    ] {
        assert_eq!(category(invalid), UNAVAILABLE);
    }
}
