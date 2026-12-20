//! Bounded P2SH v0 replay. The native engine executes one input at a time
//! against an identical populated transaction. This is not a mempool check.
use super::{builder, diagnostic, number, unavailable};
use crate::{broadcast, toccata_oracle::replay_blob};
use axum::{http::StatusCode, Json};
use kaspa_consensus_core::{constants::STORAGE_MASS_PARAMETER, subnets::SubnetworkId, tx::*};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{process::Stdio, time::Duration};
use tokio::{io::AsyncReadExt, process::Command};

const CONTEXT: &str = "p2sh-v0-transaction";
const BUDGET: u64 = 100_000_000_000;
const LIMIT: usize = 8;
const DEADLINE: Duration = Duration::from_secs(8);
type Response = (StatusCode, Json<Value>);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Batch {
    context: String,
    transaction: Spend,
    parent: Option<Parent>,
    inspect: Option<u8>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Parent {
    transaction: Spend,
    index: u8,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Spend {
    lock: String,
    inputs: Vec<Input>,
    outputs: Vec<Output>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    amount: String,
    sequence: String,
    daa: String,
    sigops: u8,
    redeem: String,
    items: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Output {
    value: String,
    output: String,
}

struct Plan {
    tx: SignableTransaction,
    parent: Option<SignableTransaction>,
}

fn decimal(n: &str) -> Result<u64, &'static str> {
    if n.len() > 1 && n.starts_with('0') {
        return Err("Use decimal strings without leading zeros.");
    }
    number(n)
}

fn amount(n: &str) -> Result<u64, &'static str> {
    let n = decimal(n)?;
    if !(1..=BUDGET).contains(&n) {
        return Err("Use a positive amount within the 1,000 KAS simulation limit.");
    }
    Ok(n)
}

// Match the pinned engine's canonical pushes. The older SDK treats a
// single 00 byte like an empty item, which can change the script result.
pub(super) fn push(stack: &mut Vec<u8>, bytes: &[u8]) {
    match bytes {
        [] => stack.push(0),
        [1..=16] => stack.push(0x50 + bytes[0]),
        [0x81] => stack.push(0x4f),
        _ => {
            match bytes.len() {
                1..=75 => stack.push(bytes.len() as u8),
                76..=255 => stack.extend([0x4c, bytes.len() as u8]),
                _ => {
                    stack.push(0x4d);
                    stack.extend((bytes.len() as u16).to_le_bytes());
                }
            }
            stack.extend(bytes);
        }
    }
}

fn prepare(
    spend: Spend,
    parent: Option<(&SignableTransaction, u8)>,
) -> Result<SignableTransaction, &'static str> {
    if !(1..=LIMIT).contains(&spend.inputs.len()) || !(1..=LIMIT).contains(&spend.outputs.len()) {
        return Err("Use one to eight inputs and one to eight outputs.");
    }
    if parent.is_some() && spend.inputs.len() != 1 {
        return Err("A follow-up transaction spends exactly one parent output.");
    }
    let mut inputs = Vec::new();
    let mut entries = Vec::new();
    let mut outputs = Vec::new();
    let mut total = 0;
    for (i, input) in spend.inputs.into_iter().enumerate() {
        let amount = amount(&input.amount)?;
        total += amount;
        if total > BUDGET {
            return Err("Combined inputs exceed the 1,000 KAS simulation limit.");
        }
        if input.items.len() > 64
            || input.redeem.is_empty()
            || input.redeem.len() > 20000
            || input.sigops > 64
        {
            return Err("Check redeem size, signature operation count and witness count.");
        }
        let redeem = hex::decode(input.redeem).map_err(|_| "Invalid redeem script hex.")?;
        if crate::zk_proof_gate::script_executes_op_zk(&redeem) {
            return Err("Proof programs are unavailable in this simulator.");
        }
        let spk = builder::p2sh_script_pubkey(&redeem);
        let previous_outpoint = match parent {
            Some((parent, index)) => {
                let coin = parent
                    .tx
                    .outputs
                    .get(index as usize)
                    .ok_or("Select an existing parent output.")?;
                if coin.value != amount || coin.script_public_key != spk {
                    return Err(
                        "The follow-up input must match the parent output amount and lock.",
                    );
                }
                TransactionOutpoint {
                    transaction_id: parent.tx.id(),
                    index: index.into(),
                }
            }
            None => TransactionOutpoint {
                transaction_id: kaspa_hashes::Hash::from_bytes([0; 32]),
                index: i as u32,
            },
        };
        let mut witness = Vec::new();
        for item in input.items {
            if item.len() > 4096 {
                return Err("Each sample witness item is limited to 2,048 bytes.");
            }
            push(
                &mut witness,
                &hex::decode(item).map_err(|_| "Use even-length hex witness items.")?,
            );
        }
        if witness.len() > 12000 {
            return Err("Each encoded sample witness is limited to 12,000 bytes.");
        }
        push(&mut witness, &redeem);
        inputs.push(TransactionInput {
            previous_outpoint,
            signature_script: witness,
            sequence: decimal(&input.sequence)?,
            sig_op_count: input.sigops,
        });
        entries.push(UtxoEntry {
            amount,
            script_public_key: spk,
            block_daa_score: decimal(&input.daa)?,
            is_coinbase: false,
        });
    }
    for output in spend.outputs {
        let value = amount(&output.value)?;
        total = total
            .checked_sub(value)
            .ok_or("Outputs exceed the sample inputs.")?;
        if output.output.is_empty() || output.output.len() > 2000 {
            return Err("Use a nonempty output script of at most 1,000 bytes.");
        }
        let script = hex::decode(output.output).map_err(|_| "Invalid output script hex.")?;
        outputs.push(TransactionOutput {
            value,
            script_public_key: ScriptPublicKey::new(0, script.into()),
        });
    }
    let tx = Transaction::new(
        0,
        inputs,
        outputs,
        decimal(&spend.lock)?,
        SubnetworkId::from_bytes([0; 20]),
        0,
        vec![],
    );
    Ok(SignableTransaction::with_entries(tx, entries))
}

fn plan(batch: Batch) -> Result<Plan, &'static str> {
    if batch.context != CONTEXT {
        return Err("Unknown simulation context.");
    }
    let parent = match batch.parent {
        Some(p) => Some((prepare(p.transaction, None)?, p.index)),
        None => None,
    };
    let tx = prepare(batch.transaction, parent.as_ref().map(|(p, i)| (p, *i)))?;
    Ok(Plan {
        tx,
        parent: parent.map(|(p, _)| p),
    })
}

// Neither simulator starts Cargo or inherits the backend
// environment. A single deadline covers all processes, including parent checks.
async fn check(engine: &str, wire: Vec<u8>) -> Option<diagnostic::Outcome> {
    check_wire(std::path::Path::new(engine), "replay", wire).await
}

pub(super) async fn check_wire(
    engine: &std::path::Path,
    mode: &'static str,
    wire: Vec<u8>,
) -> Option<diagnostic::Outcome> {
    let mut child = Command::new(engine)
        .arg(mode)
        .arg(hex::encode(wire))
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut stderr = child.stderr.take()?.take(4097);
    let mut bytes = Vec::new();
    let (status, len) = tokio::join!(child.wait(), stderr.read_to_end(&mut bytes));
    if len.ok()? > 4096 {
        return None;
    }
    let msg = std::str::from_utf8(&bytes).ok()?.trim();
    diagnostic::outcome(status.ok()?.code()?, msg)
}

fn invalid(message: &str) -> Response {
    (
        StatusCode::BAD_REQUEST,
        Json(json!({"result":"invalid","error":message,"broadcast":false})),
    )
}

async fn evaluate(plan: Plan, engine: &str) -> Option<Response> {
    if let Some(parent) = plan.parent.as_ref() {
        for i in 0..parent.tx.inputs.len() {
            if check(engine, replay_blob(parent, i).ok()?)
                .await?
                .error
                .is_some()
            {
                return Some(invalid(
                    "The reference engine rejected a parent input. No follow-up was run.",
                ));
            }
        }
    }
    let populated = &plan.tx;
    let tx = &populated.tx;
    let mut results = Vec::new();
    let mut accepted = true;
    for i in 0..tx.inputs.len() {
        let outcome = check(engine, replay_blob(populated, i).ok()?).await?;
        accepted &= outcome.error.is_none();
        results.push(json!({"index":i,"result":outcome.result(),"vm_error":outcome.error}));
    }
    let units =
        |spk: &ScriptPublicKey, v: u64| (broadcast::utxo_plurality(spk.script().len(), false), v);
    let ins = populated
        .entries
        .iter()
        .map(|e| {
            let e = e.as_ref()?;
            Some(units(&e.script_public_key, e.amount))
        })
        .collect::<Option<Vec<_>>>()?;
    let outs = tx
        .outputs
        .iter()
        .map(|o| units(&o.script_public_key, o.value))
        .collect::<Vec<_>>();
    let inputs = ins.iter().map(|v| v.1).sum::<u64>();
    let outputs = outs.iter().map(|v| v.1).sum::<u64>();
    let storage = broadcast::kip9_plurality_storage_mass(&ins, &outs, STORAGE_MASS_PARAMETER)?;
    let compute = broadcast::node_compute_mass(tx, &[], &[]);
    let transient = broadcast::node_normalized_transient_mass(tx, &[]);
    let fee_floor = broadcast::relay_fee_for_mass(compute.max(transient));
    let trace = hex::encode(Sha256::digest(replay_blob(populated, 0).ok()?));
    Some((
        StatusCode::OK,
        Json(json!({
            "context":CONTEXT,"broadcast":false,"parent_checked":plan.parent.is_some(),
            "result":if accepted{"accepted"}else{"rejected"},"inputs":results,
            "reference_id":tx.id().to_string(),"trace":trace,
            "input_sompi":inputs.to_string(),"output_sompi":outputs.to_string(),
            "fee_sompi":(inputs-outputs).to_string(),"relay_floor_sompi":fee_floor.to_string(),
            "mass":{"compute":compute.to_string(),"storage":storage.to_string(),
              "normalized_transient":transient.to_string(),"estimated_bytes":broadcast::node_estimated_serialized_size(tx,&[]).to_string()}
        })),
    ))
}

pub(super) async fn simulate(batch: Batch) -> Response {
    let inspect = match batch.inspect {
        None => None,
        Some(i) => match batch.transaction.inputs.get(i as usize) {
            Some(input) => Some((i as usize, input.redeem.clone())),
            None => return invalid("Select an existing input to inspect."),
        },
    };
    let plan = match plan(batch) {
        Ok(p) => p,
        Err(e) => return invalid(e),
    };
    run(plan, false, inspect).await
}

pub(super) async fn single(tx: SignableTransaction, inspect: Option<String>) -> Response {
    run(
        Plan { tx, parent: None },
        true,
        inspect.map(|code| (0, code)),
    )
    .await
}

async fn execute(plan: Plan, engine: &str, single: bool) -> Option<Response> {
    if !single {
        return evaluate(plan, engine).await;
    }
    let wire = replay_blob(&plan.tx, 0).ok()?;
    let trace = hex::encode(Sha256::digest(&wire));
    let outcome = check(engine, wire).await?;
    Some((
        StatusCode::OK,
        Json(json!({
            "result":outcome.result(),"vm_error":outcome.error,"trace":trace,
            "context":"p2sh-v0-synthetic",
            "broadcast":false
        })),
    ))
}

fn deferred(reason: &str, message: &str) -> Response {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(json!({"result":"unavailable","error":message,"reason":reason,"broadcast":false})),
    )
}

async fn run(plan: Plan, single: bool, inspect: Option<(usize, String)>) -> Response {
    let Ok(engine) = std::env::var("COVEX_TOCCATA_EXEC") else {
        return unavailable();
    };
    let engine = engine.trim();
    if engine.is_empty() {
        return unavailable();
    }
    let _permit = match crate::take_compile_slot().await {
        Ok(slot) => slot,
        Err(crate::CompileSlotError::Busy) => {
            return deferred("busy", "Simulation is busy. Wait a moment and retry.");
        }
        Err(crate::CompileSlotError::Unavailable) => return unavailable(),
    };
    let requested =
        inspect.and_then(|(index, code)| Some((index, code, replay_blob(&plan.tx, index).ok()?)));
    let (status, Json(mut body)) = bounded(plan, engine, single, DEADLINE).await;
    // The ordinary verdict must be complete before inspection. The optional
    // helper gets its own deadline while the queue permit is still held.
    if status == StatusCode::OK {
        if let Some((index, code, wire)) = requested {
            let primary = if single {
                &body
            } else {
                &body["inputs"][index]
            };
            let report = diagnostic::inspect(&wire, &code, index, primary).await;
            body["inspection"] = report;
        }
    }
    (status, Json(body))
}

async fn bounded(plan: Plan, engine: &str, single: bool, limit: Duration) -> Response {
    match tokio::time::timeout(limit, execute(plan, engine, single)).await {
        Ok(Some(reply)) => reply,
        Ok(None) => unavailable(),
        Err(_) => deferred(
            "timeout",
            "The simulator timed out. No verdict is available.",
        ),
    }
}

#[cfg(test)]
mod tests;
