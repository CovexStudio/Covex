//! A synthetic input for a local design. No database, wallet or RPC access.
//! Only a script and a push-only stack for an invented outpoint can be replayed.
use crate::{
    covenant_builder as builder,
    toccata_oracle::{engine_replay_signed_spend, Preflight},
};
use axum::{http::StatusCode, Json};
use kaspa_consensus_core::{subnets::SubnetworkId, tx::*};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Scenario {
    redeem: String,
    items: Vec<String>,
    lock: String,
    sequence: String,
    output: String,
    value: String,
    sigops: u8,
}

fn number(n: &str) -> Result<u64, &'static str> {
    if n.len() > 20 || !n.bytes().all(|b| b.is_ascii_digit()) {
        return Err("Supply an unsigned decimal integer.");
    }
    n.parse()
        .map_err(|_| "The value must fit in an unsigned 64-bit integer.")
}
fn prepare(req: Scenario) -> Result<SignableTransaction, &'static str> {
    if req.items.len() > 64
        || req.redeem.is_empty()
        || req.redeem.len() > 20000
        || req.output.is_empty()
        || req.output.len() > 2000
        || req.sigops > 64
    {
        return Err("Check the script, output, or witness size for this scenario.");
    }
    let redeem = hex::decode(req.redeem).map_err(|_| "Invalid redeem script hex.")?;
    if crate::zk_proof_gate::script_executes_op_zk(&redeem) {
        return Err("This simulator does not accept proof programs.");
    }
    let spk = builder::p2sh_script_pubkey(&redeem);
    let mut witness = Vec::new();
    for item in req.items {
        if item.len() > 4096 || witness.len() + item.len() / 2 > 12000 {
            return Err("Use shorter simulation inputs.");
        }
        let bytes = hex::decode(item).map_err(|_| "Use even-length hex witness items.")?;
        builder::push_data_raw(&mut witness, &bytes).map_err(|_| "Unsupported witness item.")?;
    }
    let signature_script =
        builder::p2sh_sigscript(redeem, witness).map_err(|_| "Invalid P2SH script.")?;
    let value = number(&req.value)?;
    if value == 0 || value > 100_000_000 {
        return Err("The simulation input is one KAS. Choose a positive output up to one KAS.");
    }
    let output = hex::decode(req.output).map_err(|_| "Invalid output script hex.")?;
    let tx = Transaction::new(
        0,
        vec![TransactionInput {
            previous_outpoint: TransactionOutpoint {
                transaction_id: kaspa_hashes::Hash::from_bytes([0; 32]),
                index: 0,
            },
            signature_script,
            sequence: number(&req.sequence)?,
            sig_op_count: req.sigops,
        }],
        vec![TransactionOutput {
            value,
            script_public_key: ScriptPublicKey::new(0, output.into()),
        }],
        number(&req.lock)?,
        SubnetworkId::from_bytes([0; 20]),
        0,
        vec![],
    );
    Ok(SignableTransaction::with_entries(
        tx,
        vec![UtxoEntry {
            amount: 100_000_000,
            script_public_key: spk,
            block_daa_score: 1,
            is_coinbase: false,
        }],
    ))
}
fn unavailable() -> (StatusCode, Json<Value>) {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(
            json!({"result":"unavailable","error":"The reference engine is unavailable. Try again later."}),
        ),
    )
}
pub async fn simulate(Json(req): Json<Scenario>) -> (StatusCode, Json<Value>) {
    let tx = match prepare(req) {
        Ok(tx) => tx,
        Err(message) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({"result":"invalid","error":message})),
            )
        }
    };
    let Ok(permit) = crate::take_compile_slot().await else {
        return unavailable();
    };
    let result = tokio::task::spawn_blocking(move || {
        let _hold = permit;
        engine_replay_signed_spend(&tx, 0)
    })
    .await;
    let verdict = match result {
        Ok(Preflight::Accepted) => "accepted",
        Ok(Preflight::Rejected(_)) => "rejected",
        _ => return unavailable(),
    };
    (
        StatusCode::OK,
        Json(json!({"result":verdict,"context":"p2sh-v0-synthetic","broadcast":false})),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn example() -> Scenario {
        Scenario {
            redeem: "51".into(),
            items: vec![],
            lock: "0".into(),
            sequence: "0".into(),
            output: "51".into(),
            value: "99900000".into(),
            sigops: 1,
        }
    }
    #[test]
    fn exact_synthetic_context() {
        let tx = prepare(example()).unwrap();
        assert_eq!(tx.tx.inputs.len(), 1);
        assert_eq!(tx.tx.outputs[0].value, 99_900_000);
        assert_eq!(
            tx.tx.inputs[0].previous_outpoint.transaction_id.as_bytes(),
            [0; 32]
        );
        assert_eq!(tx.entries[0].as_ref().unwrap().amount, 100_000_000);
    }
    #[test]
    fn invalid_or_unavailable_context_cannot_pass() {
        for value in ["999.9", "100000001", "0", "18446744073709551616"] {
            let mut r = example();
            r.value = value.into();
            assert!(prepare(r).is_err());
        }
        let mut r = example();
        r.redeem = "a6".into();
        assert!(prepare(r).is_err());
        let mut r = example();
        r.items = vec!["ff".repeat(3000)];
        assert!(prepare(r).is_err());
        let mut r = example();
        r.items = vec!["51".into()];
        let tx = prepare(r).unwrap();
        assert_eq!(tx.tx.inputs[0].signature_script[0], 1);
    }
    #[tokio::test]
    async fn reference_pair_if_engine_installed() {
        if std::env::var_os("COVEX_TOCCATA_EXEC").is_none() {
            return;
        }
        for (code, expected) in [("51", "accepted"), ("00", "rejected")] {
            let mut r = example();
            r.redeem = code.into();
            let (status, Json(reply)) = simulate(Json(r)).await;
            assert_eq!(status, StatusCode::OK);
            assert_eq!(reply["result"], expected);
            assert_eq!(reply["broadcast"], false);
        }
    }
}
