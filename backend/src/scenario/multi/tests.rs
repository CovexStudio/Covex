use super::*;

fn batch() -> Value {
    // First input requires 2 inputs, 2 outputs. The second requires index 1.
    json!({"context":CONTEXT,"transaction":{"lock":"0","inputs":[
      {"amount":"110000000","redeem":"b3529db4529c","sequence":"0","daa":"5","items":[],"sigops":1},
      {"amount":"70000000","redeem":"b9519c","sequence":"1","daa":"6","items":[],"sigops":1}
    ],"outputs":[
      {"value":"100000000","output":hex::encode(builder::p2sh_script_pubkey(&[0x51]).script())},
      {"value":"79000000","output":"51"}
    ]}})
}

fn prepare_test(body: Value) -> Result<Plan, &'static str> {
    plan(serde_json::from_value(body).unwrap())
}

#[test]
fn amounts_outpoints_and_context_are_fixed() {
    let p = prepare_test(batch()).unwrap();
    assert_eq!(p.tx.tx.inputs.len(), 2);
    assert_eq!(p.tx.tx.inputs[1].previous_outpoint.index, 1);
    assert_eq!(
        p.tx.tx.inputs[0]
            .previous_outpoint
            .transaction_id
            .as_bytes(),
        [0; 32]
    );
    assert_eq!(p.tx.entries[1].as_ref().unwrap().block_daa_score, 6);
    let mut invalid = batch();
    invalid["transaction"]["inputs"][0]["txid"] = json!("foreign");
    assert!(serde_json::from_value::<super::super::Request>(invalid).is_err());
    let mut invalid = batch();
    invalid["transaction"]["outputs"][1]["value"] = json!("80000001");
    assert!(prepare_test(invalid).is_err());
    let mut invalid = batch();
    invalid["transaction"]["inputs"][0]["redeem"] = json!("a6");
    assert!(prepare_test(invalid).is_err());
    for field in ["inputs", "outputs"] {
        let mut bad = batch();
        bad["transaction"][field] = json!([]);
        assert!(prepare_test(bad).is_err());
        let mut bad = batch();
        bad["transaction"][field] = json!(vec![bad["transaction"][field][0].clone(); 9]);
        assert!(prepare_test(bad).is_err());
    }
    for n in [
        "0",
        "-1",
        "1.1",
        "01",
        "100000000001",
        "18446744073709551616",
    ] {
        assert!(amount(n).is_err());
    }
}

#[test]
fn byte_zero_and_empty_are_distinct() {
    let mut bytes = Vec::new();
    for b in [&[][..], &[0], &[1], &[16], &[0x81], &[0x51]] {
        push(&mut bytes, b);
    }
    assert_eq!(bytes, [0, 1, 0, 0x51, 0x60, 0x4f, 1, 0x51]);
}

fn child() -> Value {
    json!({"context":CONTEXT,"parent":{"transaction":batch()["transaction"],"index":0},
      "transaction":{"lock":"2","inputs":[
        {"amount":"100000000","redeem":"51","sequence":"1","daa":"7","items":[],"sigops":1}
      ],"outputs":[{"value":"99000000","output":"51"}]}})
}

#[test]
fn link_requires_value_and_lock() {
    let p = prepare_test(child()).unwrap();
    assert_eq!(
        p.tx.tx.inputs[0].previous_outpoint.transaction_id,
        p.parent.unwrap().tx.id()
    );
    for (field, val) in [("amount", "100000001"), ("redeem", "52")] {
        let mut bad = child();
        bad["transaction"]["inputs"][0][field] = json!(val);
        assert!(prepare_test(bad).is_err());
    }
    let mut bad = child();
    bad["parent"]["index"] = json!(4);
    assert!(prepare_test(bad).is_err());
}

async fn via_handler(body: Value) -> (StatusCode, Value) {
    let (status, Json(reply)) =
        super::super::simulate(Json(serde_json::from_value(body).unwrap())).await;
    (status, reply)
}

#[tokio::test]
async fn native_multi_and_link_if_configured() {
    if std::env::var_os("COVEX_TOCCATA_EXEC").is_none() {
        return;
    }
    let (status, good) = via_handler(batch()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(good["context"], CONTEXT);
    assert_eq!(good["result"], "accepted");
    assert_eq!(good["fee_sompi"], "1000000");
    assert_eq!(good["broadcast"], false);
    assert!(
        good["mass"]["compute"]
            .as_str()
            .unwrap()
            .parse::<u64>()
            .unwrap()
            > 2000
    );
    assert_eq!(good["trace"].as_str().unwrap().len(), 64);
    let mut bad = batch();
    bad["transaction"]["outputs"].as_array_mut().unwrap().pop();
    let (_, reply) = via_handler(bad).await;
    assert_eq!(reply["result"], "rejected");
    assert_eq!(reply["inputs"][0]["result"], "rejected");
    assert_eq!(reply["inputs"][1]["result"], "accepted");
    let mut bad = batch();
    bad["transaction"]["inputs"][1]["redeem"] = json!("b9009c");
    let (_, reply) = via_handler(bad).await;
    assert_eq!(reply["result"], "rejected");
    assert_eq!(reply["inputs"][0]["result"], "accepted");
    assert_eq!(reply["inputs"][1]["result"], "rejected");
    let (_, next) = via_handler(child()).await;
    assert_eq!(next["result"], "accepted");
    assert_eq!(next["parent_checked"], true);
    let mut bad = child();
    bad["parent"]["transaction"]["inputs"][0]["redeem"] = json!("00");
    assert_eq!(via_handler(bad).await.0, StatusCode::BAD_REQUEST);
    assert!(evaluate(
        prepare_test(batch()).unwrap(),
        "/nonexistent/reference-engine"
    )
    .await
    .is_none());
}

#[tokio::test]
async fn no_verdict_for_unavailable_or_expired_simulation() {
    for legacy in [true, false] {
        let (status, Json(body)) = bounded(
            prepare_test(batch()).unwrap(),
            "/does/not/exist",
            legacy,
            DEADLINE,
        )
        .await;
        assert_eq!(status, 503);
        assert_eq!(body["result"], "unavailable");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("covex_delay_{}", uuid::Uuid::new_v4()));
        std::os::unix::fs::DirBuilderExt::mode(&mut std::fs::DirBuilder::new(), 0o700)
            .create(&dir)
            .unwrap();
        let delay = dir.join("delay");
        std::fs::write(&delay, "#!/bin/sh\nexec /bin/sleep 1\n").unwrap();
        std::fs::set_permissions(&delay, std::fs::Permissions::from_mode(0o700)).unwrap();
        for legacy in [true, false] {
            let (status, Json(body)) = bounded(
                prepare_test(batch()).unwrap(),
                delay.to_str().unwrap(),
                legacy,
                Duration::from_millis(50),
            )
            .await;
            assert_eq!(status, 503);
            assert_eq!(body["reason"], "timeout");
            assert_eq!(body["result"], "unavailable");
        }
        std::fs::remove_file(delay).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
