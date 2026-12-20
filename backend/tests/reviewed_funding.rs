//! Browser and pinned consensus library must name the same v0 funding and spending transactions.
use kaspa_consensus_core::subnets::SubnetworkId;
use kaspa_consensus_core::tx::{
    ScriptPublicKey, Transaction, TransactionInput, TransactionOutpoint, TransactionOutput,
};
use serde_json::Value;

#[test]
fn signed_and_unsigned_funding_ids_match_the_browser_receipt() {
    check_receipt(include_str!("fixtures/reviewed-funding.json"));
}

#[test]
fn signed_and_unsigned_spend_ids_match_the_browser_receipt() {
    check_receipt(include_str!("fixtures/reviewed-spend.json"));
}

fn check_receipt(source: &str) {
    let fixture: Value = serde_json::from_str(source).unwrap();
    let tx = &fixture["transaction"];
    let inputs = tx["inputs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| {
            let prev = &row["previousOutpoint"];
            TransactionInput {
                previous_outpoint: TransactionOutpoint {
                    transaction_id: prev["transactionId"].as_str().unwrap().parse().unwrap(),
                    index: prev["index"].as_u64().unwrap().try_into().unwrap(),
                },
                signature_script: vec![],
                sequence: row["sequence"].as_str().unwrap().parse().unwrap(),
                sig_op_count: 1,
            }
        })
        .collect();
    let outputs = tx["outputs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| {
            let spk = &row["scriptPublicKey"];
            TransactionOutput {
                value: row["amount"].as_str().unwrap().parse().unwrap(),
                script_public_key: ScriptPublicKey::new(
                    spk["version"].as_u64().unwrap().try_into().unwrap(),
                    hex::decode(spk["scriptPublicKey"].as_str().unwrap())
                        .unwrap()
                        .into(),
                ),
            }
        })
        .collect();
    let mut rebuilt = Transaction::new(
        tx["version"].as_u64().unwrap().try_into().unwrap(),
        inputs,
        outputs,
        tx["lockTime"].as_str().unwrap().parse().unwrap(),
        SubnetworkId::default(),
        tx["gas"].as_str().unwrap().parse().unwrap(),
        hex::decode(tx["payload"].as_str().unwrap()).unwrap(),
    );
    let id = fixture["txid"].as_str().unwrap();
    assert_eq!(rebuilt.id().to_string(), id);
    // Signature bytes do not participate in this transaction ID. Signature validity
    // is tested separately with the actual test identities by deploySubmission.test.js and p2shReceipt.test.js.
    for input in &mut rebuilt.inputs {
        input.signature_script = vec![1; 66];
    }
    rebuilt.finalize();
    assert_eq!(rebuilt.id().to_string(), id);
    rebuilt.outputs[0].value += 1;
    rebuilt.finalize();
    assert_ne!(rebuilt.id().to_string(), id);
}
