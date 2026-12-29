//! Exact synthetic v1 transition for the Studio transaction editor.
//! This path never looks up an outpoint and has no access to wallet or RPC.
use super::{builder, multi, number, unavailable, Json, StatusCode, Value};
use crate::{broadcast, toccata_oracle as oracle};
use kaspa_consensus_core::{constants::STORAGE_MASS_PARAMETER, subnets::SubnetworkId, tx::*};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::time::Duration;

const CONTEXT: &str = "covenant-v1-transition";
type Response = (StatusCode, Json<Value>);
const MAX: u64 = 2_100_000_000_000_000_000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Spend {
    context: String,
    covenant: String,
    amount: String,
    sequence: String,
    daa: String,
    lock: String,
    payload: String,
    budget: u16,
    redeem: String,
    witness: String,
    outputs: Vec<Destination>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Destination {
    value: String,
    output: String,
    bound: bool,
}

struct Plan {
    budget: u16,
    wire: Vec<u8>,
    fee: u64,
    floor: u64,
    compute: u64,
    storage: u64,
    transient: u64,
    relay: Option<String>,
}

fn decimal(s: &str) -> Result<u64, &'static str> {
    let n = number(s)?;
    if n.to_string() != s {
        return Err("Use whole decimal numbers without leading zeros.");
    }
    Ok(n)
}

fn prepare(req: Spend) -> Result<Plan, &'static str> {
    if req.context != CONTEXT
        || !(1..=8).contains(&req.outputs.len())
        || req.payload.len() > 4096
        || req.redeem.is_empty()
        || req.redeem.len() > 20000
        || req.witness.len() > 24000
        || req.budget > 500
        || req.covenant.len() != 64
    {
        return Err(
            "Check the transaction context, output count, script sizes and compute budget.",
        );
    }
    let id = hex::decode(req.covenant)
        .ok()
        .and_then(|bytes| <[u8; 32]>::try_from(bytes).ok())
        .ok_or("Supply a 32-byte covenant ID.")?;
    let amount = decimal(&req.amount)?;
    if !(1..=MAX).contains(&amount) {
        return Err("The input amount is outside the simulation range.");
    }
    let redeem = hex::decode(req.redeem).map_err(|_| "Invalid redeem script hex.")?;
    if crate::zk_proof_gate::script_executes_op_zk(&redeem) {
        return Err("Proof programs are unavailable in this simulator.");
    }
    let spk = builder::p2sh_script_pubkey(&redeem);
    let mut witness = hex::decode(req.witness).map_err(|_| "Invalid witness hex.")?;
    if !oracle::parse_ops(&witness).is_some_and(|ops| {
        ops.len() <= 256 && ops.iter().all(|(op, _)| matches!(*op,0..=0x4f|0x51..=0x60))
    }) {
        return Err("Use at most 256 data pushes in the witness.");
    }
    multi::push(&mut witness, &redeem);
    let mut remaining = amount;
    let mut outputs = Vec::new();
    let mut bindings = Vec::new();
    let mut cov = Vec::new();
    let mut units = Vec::new();
    for dest in req.outputs {
        let value = decimal(&dest.value)?;
        if value == 0 || dest.output.is_empty() || dest.output.len() > 2000 {
            return Err("Each output needs a positive amount and up to 1,000 script bytes.");
        }
        remaining = remaining
            .checked_sub(value)
            .ok_or("Outputs exceed the input. This scenario has no wallet fee inputs.")?;
        let bytes = hex::decode(dest.output).map_err(|_| "Invalid destination script hex.")?;
        units.push((broadcast::utxo_plurality(bytes.len(), dest.bound), value));
        outputs.push(TransactionOutput {
            value,
            script_public_key: ScriptPublicKey::new(0, bytes.into()),
        });
        bindings.push(dest.bound.then_some((0, id)));
        cov.push(dest.bound);
    }
    let input = TransactionInput {
        previous_outpoint: TransactionOutpoint {
            transaction_id: kaspa_hashes::Hash::from_bytes([0; 32]),
            index: 0,
        },
        signature_script: witness,
        sequence: decimal(&req.sequence)?,
        sig_op_count: 0,
    };
    let tx = Transaction::new(
        1,
        vec![input],
        outputs,
        decimal(&req.lock)?,
        SubnetworkId::from_bytes([0; 20]),
        0,
        hex::decode(req.payload).map_err(|_| "Invalid payload hex.")?,
    );
    let extra = oracle::V1ReplayExtras {
        budgets: vec![Some(req.budget)],
        coin_covenant_ids: vec![Some(id)],
        bindings,
    };
    let compute = broadcast::node_compute_mass(&tx, &extra.budgets, &cov);
    let transient = broadcast::node_normalized_transient_mass(&tx, &cov);
    let floor = broadcast::relay_fee_for_mass(compute.max(transient));
    let storage = broadcast::kip9_plurality_storage_mass(
        &[(broadcast::utxo_plurality(spk.script().len(), true), amount)],
        &units,
        STORAGE_MASS_PARAMETER,
    )
    .ok_or("The storage mass could not be calculated.")?;
    let signable = SignableTransaction::with_entries(
        tx,
        vec![UtxoEntry {
            amount,
            script_public_key: spk,
            block_daa_score: decimal(&req.daa)?,
            is_coinbase: false,
        }],
    );
    let relay = broadcast::node_standardness_refusal_v1(&signable, &[true], &cov, &extra.budgets);
    let wire = oracle::replay_blob_v2(&signable, &extra, 0)
        .map_err(|_| "Could not encode the transition.")?;
    Ok(Plan {
        budget: req.budget,
        wire,
        fee: remaining,
        floor,
        compute,
        storage,
        transient,
        relay,
    })
}

async fn check(engine: &std::path::Path, plan: &Plan) -> Option<super::diagnostic::Outcome> {
    let oracle::ToccataExecOutcome::Finished(out) =
        oracle::replay2_at(engine, &plan.wire, plan.budget).await
    else {
        return None;
    };
    super::diagnostic::outcome(
        out.status.code()?,
        std::str::from_utf8(&out.stderr).ok()?.trim(),
    )
}

pub(super) async fn simulate(req: Spend) -> Response {
    let plan = match prepare(req) {
        Ok(plan) => plan,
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
    let Ok(_permit) = crate::take_compile_slot().await else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(
                json!({"result":"unavailable","error":"Simulation is busy. Wait a moment and retry.","broadcast":false}),
            ),
        );
    };
    let trace = hex::encode(Sha256::digest(&plan.wire));
    let Ok(Some(outcome)) =
        tokio::time::timeout(Duration::from_secs(8), check(&engine, &plan)).await
    else {
        return unavailable();
    };
    (
        StatusCode::OK,
        Json(json!({
            "context":CONTEXT,"trace":trace,"broadcast":false,"result":outcome.result(),"reason":outcome.error,
            "fee":plan.fee.to_string(),"fee_floor":plan.floor.to_string(),"relay_issue":plan.relay,
            "storage_mass":plan.storage.to_string(),"compute_mass":plan.compute.to_string(),"normalized_transient_mass":plan.transient.to_string()
        })),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> Spend {
        Spend {
            context: CONTEXT.to_owned(),
            covenant: "ab".repeat(32),
            amount: "100000000".into(),
            sequence: "0".into(),
            daa: "1".into(),
            lock: "0".into(),
            payload: String::new(),
            budget: 10,
            redeem: "5253935587".into(),
            witness: String::new(),
            outputs: vec![
                Destination {
                    value: "60000000".into(),
                    output: format!("20{}ac", "33".repeat(32)),
                    bound: false,
                },
                Destination {
                    value: "39900000".into(),
                    output: format!("aa20{}87", "44".repeat(32)),
                    bound: true,
                },
            ],
        }
    }
    #[test]
    fn exact_outputs_and_costs() {
        let a = prepare(sample()).unwrap();
        assert_eq!(a.fee, 100000);
        assert!(a.compute > 0 && a.transient > 0 && a.storage > 0 && a.floor > 0);
        let mut b = sample();
        b.outputs[0].bound = true;
        let b = prepare(b).unwrap();
        assert_ne!(a.wire, b.wire);
        assert_eq!(a.compute + 34, b.compute);
        let mut b = sample();
        b.outputs.swap(0, 1);
        assert_ne!(a.wire, prepare(b).unwrap().wire);
    }
    #[test]
    fn no_replacement_outputs_or_unfunded_value() {
        let mut b = sample();
        b.outputs.clear();
        assert!(prepare(b).is_err());
        let mut b = sample();
        b.outputs[1].value = "40000001".into();
        assert!(prepare(b).is_err());
        let mut b = sample();
        b.amount = "2100000000000000001".into();
        assert!(prepare(b).is_err());
        let mut b = sample();
        b.outputs[1].value = "1.5".into();
        assert!(prepare(b).is_err());
        let mut b = sample();
        b.outputs[0].output = "a".into();
        assert!(prepare(b).is_err());
    }
    #[test]
    fn limits_and_denied_contexts() {
        let mut b = sample();
        b.budget = 501;
        assert!(prepare(b).is_err());
        let mut b = sample();
        b.witness = "76".into();
        assert!(prepare(b).is_err());
        let mut b = sample();
        b.witness = "4c02ff".into();
        assert!(prepare(b).is_err());
        let mut b = sample();
        b.redeem = "a6".into();
        assert!(prepare(b).is_err());
        let mut b = sample();
        b.covenant.clear();
        assert!(prepare(b).is_err());
        let mut b = sample();
        b.sequence = "18446744073709551616".into();
        assert!(prepare(b).is_err());
        let mut b = sample();
        b.payload = "ff".repeat(2049);
        assert!(prepare(b).is_err());
    }
    #[tokio::test]
    async fn native_success_and_rejection() {
        let Some(engine) = oracle::replay2_binary() else {
            eprintln!("optional replay2 unavailable");
            return;
        };
        for (redeem, expected) in [("5253935587", "accepted"), ("5253935487", "rejected")] {
            let mut s = sample();
            s.redeem = redeem.into();
            let plan = prepare(s).unwrap();
            let ans = check(&engine, &plan).await.unwrap();
            assert_eq!(ans.result(), expected);
        }
    }
}
