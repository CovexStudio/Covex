//! Single unbound v1 P2SH exit with a synthetic outpoint and no RPC access.
//! Only signature pushes and branch selectors are permitted as witness items.
//! Check both the proposed spend and the same spend minus one required signature.
use super::{builder, number, unavailable, Json, StatusCode, Value};
use crate::toccata_oracle as oracle;
use kaspa_consensus_core::{subnets::SubnetworkId, tx::*};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::io::AsyncReadExt;

type Response = (StatusCode, Json<Value>);
const CONTEXT: &str = "p2sh-v1-funding";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Exit {
    context: String,
    lock: String,
    sequence: String,
    amount: String,
    value: String,
    output: String,
    budget: u16,
    redeem: String,
    witness: String,
}

struct Pair {
    complete: Vec<u8>,
    missing: Vec<u8>,
}

fn decimal(s: &str) -> Result<u64, &'static str> {
    let n = number(s)?;
    if n.to_string() != s {
        return Err("Use whole decimal numbers without leading zeros.");
    }
    Ok(n)
}

fn prepare(req: Exit) -> Result<Pair, &'static str> {
    if req.context != CONTEXT
        || req.redeem.is_empty()
        || req.redeem.len() > 3168
        || req.witness.len() > 3300
        || !matches!(req.output.len(), 68 | 70)
    {
        return Err("Check the project context and script sizes.");
    }
    let lock = decimal(&req.lock)?;
    let sequence = decimal(&req.sequence)?;
    let amount = decimal(&req.amount)?;
    let value = decimal(&req.value)?;
    if lock >= 500_000_000_000
        || sequence > u32::MAX as u64
        || value == 0
        || amount > 2_100_000_000_000_000_000
        || amount <= value
        || amount - value > 5_000_000
        || (amount - value) * 10 > amount
    {
        return Err("Check the project amount, fee and time bounds.");
    }
    let redeem = hex::decode(req.redeem).map_err(|_| "Invalid redeem script.")?;
    if crate::zk_proof_gate::script_executes_op_zk(&redeem)
        || !matches!(oracle::sigops_upper_bound(&redeem), Some(1..=15))
    {
        return Err("Use a signed script within the project execution limit.");
    }
    let spk = builder::p2sh_script_pubkey(&redeem);
    let output = hex::decode(req.output).map_err(|_| "Invalid output.")?;
    if output != spk.script() && !(output.len() == 34 && output[0] == 0x20 && output[33] == 0xac) {
        return Err("Select a single public key destination or the same project lock.");
    }
    let witness = hex::decode(req.witness).map_err(|_| "Invalid witness.")?;
    let suffix = builder::p2sh_sigscript(redeem, vec![]).map_err(|_| "Invalid redeem script.")?;
    let mut prefix = witness
        .strip_suffix(suffix.as_slice())
        .ok_or("The witness does not include this redeem script.")?;
    let mut signatures = 0;
    while prefix.first() == Some(&0x41) {
        if prefix.get(65) != Some(&1) {
            return Err("Use a complete SIGHASH_ALL signature.");
        }
        signatures += 1;
        prefix = &prefix[66..];
    }
    if !(1..=15).contains(&signatures)
        || prefix.len() > 11
        || !prefix
            .strip_prefix(&[0x51])
            .unwrap_or(prefix)
            .iter()
            .all(|x| *x == 0)
        || oracle::compute_budget_p2sh(&witness) != Some(req.budget)
    {
        return Err("Check the signatures, branch selectors and compute budget.");
    }

    let tx = Transaction::new(
        1,
        vec![TransactionInput {
            previous_outpoint: TransactionOutpoint {
                transaction_id: kaspa_hashes::Hash::from_bytes([0; 32]),
                index: 0,
            },
            signature_script: witness,
            sequence,
            sig_op_count: 0,
        }],
        vec![TransactionOutput {
            value,
            script_public_key: ScriptPublicKey::new(0, output.into()),
        }],
        lock,
        SubnetworkId::from_bytes([0; 20]),
        0,
        vec![],
    );
    let mut signable = SignableTransaction::with_entries(
        tx,
        vec![UtxoEntry {
            amount,
            script_public_key: spk,
            block_daa_score: 1,
            is_coinbase: false,
        }],
    );
    let extra = oracle::V1ReplayExtras {
        budgets: vec![Some(req.budget)],
        coin_covenant_ids: vec![None],
        bindings: vec![None],
    };
    if crate::broadcast::node_standardness_refusal_v1(&signable, &[false], &[false], &extra.budgets)
        .is_some()
    {
        return Err("Check the output value, fee and mass against local relay estimates.");
    }
    let encode = |tx: &SignableTransaction| {
        oracle::replay_blob_v2(tx, &extra, 0).map_err(|_| "Could not encode the exit.")
    };
    let complete = encode(&signable)?;
    signable.tx.inputs[0].signature_script.drain(..66);
    Ok(Pair {
        complete,
        missing: encode(&signable)?,
    })
}

// A malformed replay, unrecognized diagnostic or process failure cannot count
// as the negative control. Never include a witness or child output in a reply.
async fn check(engine: &Path, wire: &[u8]) -> Option<&'static str> {
    let mut child = tokio::process::Command::new(engine)
        .arg("replay2")
        .arg(hex::encode(wire))
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut stderr = child.stderr.take()?.take(4097);
    let mut buf = Vec::new();
    let (status, read) = tokio::join!(child.wait(), stderr.read_to_end(&mut buf));
    if read.ok()? > 4096 {
        return None;
    }
    let message = std::str::from_utf8(&buf).ok()?.trim();
    match (status.ok()?.code()?, message) {
        (0, "") => Some("accepted"),
        (1, s)
            if [
                "InvalidStackOperation",
                "NullFail",
                "CheckSigVerify",
                "CheckMultiSigVerify",
                "InvalidSignature",
                "EmptyStack",
                "EvalFalse",
                "VerifyError",
                "EqualVerify",
                "NumEqualVerify",
                "UnsatisfiedLockTime",
            ]
            .iter()
            .any(|name| {
                s == *name
                    || s.strip_prefix(name).is_some_and(|args| {
                        args.starts_with('(') && args.ends_with(')') && !args.contains('\n')
                    })
            }) =>
        {
            Some("rejected")
        }
        _ => None,
    }
}

async fn execute(pair: Pair, engine: &Path) -> Option<Response> {
    let result = check(engine, &pair.complete).await?;
    let missing = check(engine, &pair.missing).await?;
    Some((
        StatusCode::OK,
        Json(json!({
            "context":CONTEXT,"broadcast":false,"result":result,"missing":missing,
            "trace":hex::encode(Sha256::digest(pair.complete)),
            "missing_trace":hex::encode(Sha256::digest(pair.missing))
        })),
    ))
}

async fn bounded(pair: Pair, engine: &Path, limit: Duration) -> Response {
    match tokio::time::timeout(limit, execute(pair, engine)).await {
        Ok(Some(reply)) => reply,
        Ok(None) => unavailable(),
        Err(_) => deferred(
            "timeout",
            "The exit check timed out. No verdict is available.",
        ),
    }
}

pub(super) async fn simulate(req: Exit) -> Response {
    let pair = match prepare(req) {
        Ok(pair) => pair,
        Err(error) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({"result":"invalid","error":error,"broadcast":false})),
            )
        }
    };
    let Some(engine) = oracle::replay2_binary() else {
        return unavailable();
    };
    with_slot(pair, &engine, crate::take_compile_slot().await).await
}

async fn with_slot(
    pair: Pair,
    engine: &Path,
    slot: Result<crate::CompilePermit<'_>, crate::CompileSlotError>,
) -> Response {
    let _slot = match slot {
        Ok(slot) => slot,
        Err(crate::CompileSlotError::Busy) => {
            return deferred("busy", "Simulation is busy. Wait a moment and retry.")
        }
        Err(crate::CompileSlotError::Unavailable) => return unavailable(),
    };
    bounded(pair, engine, Duration::from_secs(8)).await
}

fn deferred(reason: &str, error: &str) -> Response {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(json!({"result":"unavailable","error":error,"reason":reason,"broadcast":false})),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::Semaphore;

    // Drop the sample item. A skipped CHECKSIG contributes to the declared
    // budget. The browser suite tests real fixture signatures on typed rules.
    fn example() -> Value {
        let redeem = vec![0x75, 0x00, 0x63, 0xad, 0x68, 0x51];
        let mut item = vec![0x41];
        item.extend([0; 64]);
        item.push(1);
        let witness = builder::p2sh_sigscript(redeem.clone(), item).unwrap();
        json!({"context":CONTEXT,"lock":"0","sequence":"0","amount":"100000000",
          "value":"99500000","budget":oracle::compute_budget_p2sh(&witness).unwrap(),
          "output":hex::encode(builder::p2sh_script_pubkey(&redeem).script()),
          "redeem":hex::encode(redeem),"witness":hex::encode(witness)})
    }
    fn pair() -> Pair {
        prepare(serde_json::from_value(example()).unwrap()).unwrap()
    }
    #[test]
    fn bounded_synthetic_wire_without_external_outpoint() {
        let pair = pair();
        assert_eq!(&pair.complete[..2], &1u16.to_le_bytes());
        assert_eq!(&pair.complete[16..52], &[0; 36]);
        assert_eq!(pair.complete.len() - pair.missing.len(), 66);
        assert_ne!(pair.complete, pair.missing);
        for (k, v) in [
            ("amount", "100000001.0"),
            ("amount", "0100000000"),
            ("amount", "2100000000000000001"),
            ("amount", "150000000"),
            ("amount", "99500001"),
            ("value", "0"),
            ("value", "100000001"),
            ("lock", "500000000000"),
            ("sequence", "4294967296"),
            ("context", "p2sh-v0-synthetic"),
            ("output", "51"),
            ("redeem", "a6"),
            ("redeem", "51"),
            ("witness", "4101"),
        ] {
            let mut r = example();
            r[k] = json!(v);
            assert!(prepare(serde_json::from_value(r).unwrap()).is_err(), "{k}");
        }
        let mut r = example();
        r["budget"] = json!(0);
        assert!(prepare(serde_json::from_value(r).unwrap()).is_err());
        let mut r = example();
        r["output"] = json!(format!("aa20{}87", "11".repeat(32)));
        assert!(prepare(serde_json::from_value(r).unwrap()).is_err());
        for v in [
            "00".repeat(1651),
            format!("51{}", example()["witness"].as_str().unwrap()),
            example()["witness"]
                .as_str()
                .unwrap()
                .replacen("0106", "8106", 1),
        ] {
            let mut r = example();
            r["witness"] = json!(v);
            assert!(prepare(serde_json::from_value(r).unwrap()).is_err());
        }
        for field in [
            "txid",
            "index",
            "account",
            "preimages",
            "broadcast",
            "covenant_id",
        ] {
            let mut r = example();
            r[field] = json!("unsupported");
            assert!(serde_json::from_value::<super::super::Request>(r).is_err());
        }
    }

    #[tokio::test]
    async fn busy_closed_missing_and_timeout_never_issue_a_verdict() {
        let all = Semaphore::new(0);
        let queue = Semaphore::new(0);
        let engine = Path::new("/missing-scenario-engine");
        for (closed, reason) in [(false, Some("busy")), (true, None)] {
            if closed {
                all.close();
            }
            let slot =
                crate::reserve_compile_slot(&all, &queue, None, Duration::from_secs(1)).await;
            let (code, Json(body)) = with_slot(pair(), engine, slot).await;
            assert_eq!(code, StatusCode::SERVICE_UNAVAILABLE);
            assert_eq!(body["reason"].as_str(), reason);
            assert!(body.get("trace").is_none());
        }
        let (code, Json(body)) = bounded(pair(), engine, Duration::from_secs(2)).await;
        assert_eq!(code, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(body["result"], "unavailable");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let dir = std::env::temp_dir().join(format!("covex_pair_{}", uuid::Uuid::new_v4()));
            std::os::unix::fs::DirBuilderExt::mode(&mut std::fs::DirBuilder::new(), 0o700)
                .create(&dir)
                .unwrap();
            let slow = dir.join("slow");
            std::fs::write(&slow, "#!/bin/sh\nexec /bin/sleep 5\n").unwrap();
            std::fs::set_permissions(&slow, std::fs::Permissions::from_mode(0o700)).unwrap();
            let (code, Json(body)) = bounded(pair(), &slow, Duration::from_millis(100)).await;
            assert_eq!(code, StatusCode::SERVICE_UNAVAILABLE);
            assert_eq!(body["reason"], "timeout");
            assert!(body.get("trace").is_none());
            std::fs::remove_file(slow).unwrap();
            let slow = dir.join("malformed");
            std::fs::write(&slow, "#!/bin/sh\necho 'replay malformed' >&2\nexit 1\n").unwrap();
            std::fs::set_permissions(&slow, std::fs::Permissions::from_mode(0o700)).unwrap();
            let (code, Json(body)) = bounded(pair(), &slow, Duration::from_secs(2)).await;
            assert_eq!(code, StatusCode::SERVICE_UNAVAILABLE);
            assert!(body.get("missing").is_none());
            std::fs::remove_file(slow).unwrap();
            std::fs::remove_dir(dir).unwrap();
        }
    }
    #[tokio::test]
    async fn native_v1_pair_if_installed() {
        if oracle::replay2_binary().is_none() {
            return;
        }
        let req = serde_json::from_value(example()).unwrap();
        let (code, Json(body)) = super::super::simulate(Json(req)).await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(body["broadcast"], false);
        assert_eq!(body["result"], "accepted");
        assert_eq!(body["missing"], "rejected");
        assert_eq!(body["trace"], hex::encode(Sha256::digest(pair().complete)));
        assert_eq!(
            body["missing_trace"],
            hex::encode(Sha256::digest(pair().missing))
        );
    }
}
