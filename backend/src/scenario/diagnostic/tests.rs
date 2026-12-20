use super::*;

#[test]
fn variant_names_only_and_no_operational_error_as_a_script_verdict() {
    assert_eq!(outcome(0, "").unwrap().result(), "accepted");
    for (message, name) in [
        ("InvalidStackOperation(1, 0)", "InvalidStackOperation"),
        ("EvalFalse", "EvalFalse"),
        ("InvalidSource(\"private bytes\")", "InvalidSource"),
        (
            "ExceededCommittedScriptUnits { used: 10, limit: 9 }",
            "ExceededCommittedScriptUnits",
        ),
    ] {
        let record = outcome(1, message).unwrap();
        assert_eq!(record.result(), "rejected");
        assert_eq!(record.error, Some(name));
    }
    for (code, message) in [
        (1, ""),
        (0, "EvalFalse"),
        (1, "unknown mode"),
        (1, "InvalidStackOperation(garbage"),
        (1, "replay payload is too large"),
        (1, "InvalidSource(message)\nmore"),
        (2, "EvalFalse"),
        (1, "NewUnrecognizedError(arg)"),
        (1, "EvalFalse panic"),
    ] {
        assert!(outcome(code, message).is_none());
    }
}

fn expected() -> Value {
    json!({"result":"accepted","vm_error":null})
}
fn recorded() -> Value {
    json!({"version":1,"vm":"2.0.1","index":0,"error":null,"operations":2,
        "used_units":100,"allowed_units":109999,"used_sigops":0,
        "rows":[[0,1,1,0,true],[2,135,2,0,true]]})
}

#[test]
fn offsets_must_land_on_the_instruction_and_match_the_primary_verdict() {
    for invalid in [
        vec![],
        vec![0x4c],
        vec![0x4d, 1],
        vec![0x4e, 1, 2],
        vec![0x01],
        vec![0x51; MAX_OPS + 1],
    ] {
        assert!(boundaries(&invalid).is_none());
    }
    let ops = boundaries(&[1, 0, 0x87]).unwrap();
    assert_eq!(ops, vec![(0, 1), (2, 0x87)]);
    let check =
        |v: &Value| validated(&serde_json::to_vec(v).unwrap(), &ops, 0, &expected()).is_some();
    assert!(check(&recorded()));
    for (field, wrong) in [
        ("unknown", json!("discard")),
        ("index", json!(1)),
        ("version", json!(2)),
        ("vm", json!("2.1.0")),
        ("error", json!("EvalFalse")),
        ("allowed_units", json!(0)),
        ("used_units", json!(110000)),
        ("operations", json!(3)),
        ("used_sigops", json!(65)),
        ("rows", json!([])),
        ("rows", json!([[0, 1, 1, 0, true]])),
        ("rows", json!([[0, 1, 1, 0, true], [1, 135, 2, 0, true]])),
        ("rows", json!([[0, 1, 1, 0, true], [2, 135, 244, 1, true]])),
        (
            "rows",
            json!([[0, 1, 1, 0, true], [2, 135, 2, 0, true, "no"]]),
        ),
        ("rows", json!([[0, 1, 1, 0, false], [2, 135, 2, 0, false]])),
    ] {
        let mut data = recorded();
        data[field] = wrong;
        assert!(!check(&data));
    }
    let mut rejected = recorded();
    rejected["error"] = json!("EvalFalse");
    let bytes = serde_json::to_vec(&rejected).unwrap();
    for (reason, valid) in [("EvalFalse", true), ("CleanStack", false)] {
        let primary = json!({"result":"rejected","vm_error":reason});
        assert_eq!(validated(&bytes, &ops, 0, &primary).is_some(), valid);
    }
}

#[tokio::test]
async fn bounds_and_missing_helper_have_no_verdict() {
    let primary = expected();
    let executable = Path::new("not-an-absolute-path");
    for (code, wire_len, state) in [
        ("51", 1, "unavailable"),
        ("51", MAX_WIRE + 1, "limit"),
        ("4c", 1, "limit"),
    ] {
        let reply = limited(executable, &vec![0; wire_len], code, 0, &primary, DEADLINE).await;
        assert_eq!(reply, json!({"state":state}));
    }
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn helper_is_capped_and_can_never_override_a_verdict() {
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    if !Path::new("/usr/bin/prlimit").exists() {
        return;
    }
    let dir = std::env::temp_dir().join(format!("covex-inspector-{}", uuid::Uuid::new_v4()));
    std::fs::DirBuilder::new().mode(0o700).create(&dir).unwrap();
    let script = dir.join("fixture");
    let primary = expected();
    for (cmd, state, ms) in [
        ("exec /bin/sleep 1", "timeout", 60),
        ("printf 'discard private message'", "mismatch", 750),
        ("exec /usr/bin/head -c 17000 /dev/zero", "unavailable", 750),
        ("exit 1", "unavailable", 750),
    ] {
        std::fs::write(&script, format!("#!/bin/sh\n/bin/cat >/dev/null\n{cmd}\n")).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).unwrap();
        let reply = limited(
            &script,
            b"fixture",
            "51",
            0,
            &primary,
            Duration::from_millis(ms),
        )
        .await;
        assert_eq!(reply, json!({"state":state}));
        assert_eq!(primary, expected());
    }
    std::fs::remove_file(script).unwrap();
    std::fs::remove_dir(dir).unwrap();
}

async fn via(body: Value) -> (axum::http::StatusCode, Value) {
    let (status, axum::Json(reply)) =
        super::super::simulate(axum::Json(serde_json::from_value(body).unwrap())).await;
    (status, reply)
}
fn sample(redeem: &str, items: Value) -> Value {
    json!({"redeem":redeem,"items":items,"output":"51","lock":"0","sequence":"0","value":"99900000","sigops":1})
}
fn batch() -> Value {
    json!({"context":"p2sh-v0-transaction","transaction":{"lock":"0","inputs":[
      {"amount":"110000000","redeem":"b3529db4529c","sequence":"0","daa":"5","items":[],"sigops":1},
      {"amount":"70000000","redeem":"b9519c","sequence":"1","daa":"6","items":[],"sigops":1}
    ],"outputs":[
      {"value":"100000000","output":"51"},
      {"value":"79000000","output":"51"}
    ]}})
}

#[tokio::test]
async fn inspection_rejects_bad_indices_before_execution() {
    for (mut body, index) in [(sample("51", json!([])), 1), (batch(), 2)] {
        body["inspect"] = json!(index);
        let (status, reply) = via(body).await;
        assert_eq!(status, 400);
        assert_eq!(reply["result"], "invalid");
    }
}
#[tokio::test]
async fn parity_for_literal_zero_empty_push_no_push_and_control_flow_if_configured() {
    if std::env::var_os("COVEX_TOCCATA_EXEC").is_none() {
        return;
    }
    for (script, items, error) in [
        ("010087", json!(["00"]), None),
        ("010087", json!([""]), Some("EvalFalse")),
        ("0087", json!([""]), None),
        ("0087", json!(["00"]), Some("EvalFalse")),
        ("0087", json!([]), Some("InvalidStackOperation")),
        ("00", json!([]), Some("EvalFalse")),
        ("6351670068", json!(["01"]), None),
        ("6351670068", json!(["80"]), Some("EvalFalse")),
        ("01a67551", json!([]), None),
        ("51b0", json!([]), Some("UnsatisfiedLockTime")),
        ("006951", json!([]), Some("VerifyError")),
        ("5151", json!([]), Some("CleanStack")),
    ] {
        let mut request = sample(script, items);
        let (status, legacy) = via(request.clone()).await;
        assert_eq!(status, 200);
        assert_eq!(legacy["broadcast"], false);
        assert_eq!(legacy["vm_error"].as_str(), error);
        assert_eq!(
            legacy["result"],
            if error.is_none() {
                "accepted"
            } else {
                "rejected"
            }
        );
        request["inspect"] = json!(0);
        let (status, mut response) = via(request).await;
        assert_eq!(status, 200);
        let report = response
            .as_object_mut()
            .unwrap()
            .remove("inspection")
            .unwrap();
        assert_eq!(legacy, response);
        if std::env::var_os("COVEX_TOCCATA_INSPECT").is_some() {
            assert_eq!(report["state"], "recorded");
            assert_eq!(report["digest"], legacy["trace"]);
            assert_eq!(report["vm"], "2.0.1");
            assert_eq!(report["allowed_units"], 109999);
            if script == "6351670068" {
                assert_eq!(report["rows"][1][4], error.is_none());
                assert_eq!(report["rows"][3][4], error.is_some());
            }
        } else {
            assert_eq!(report["state"], "disabled");
        }
    }
}

#[tokio::test]
async fn selected_input_digest_and_rejection_are_independent_if_configured() {
    if std::env::var_os("COVEX_TOCCATA_EXEC").is_none()
        || std::env::var_os("COVEX_TOCCATA_INSPECT").is_none()
    {
        return;
    }
    for code in ["b9519c", "b9009c"] {
        let mut req = batch();
        req["transaction"]["inputs"][1]["redeem"] = json!(code);
        req["inspect"] = json!(1);
        let (status, reply) = via(req).await;
        assert_eq!(status, 200);
        assert_eq!(reply["inputs"][0]["result"], "accepted");
        assert_eq!(
            reply["inputs"][1]["result"],
            if code == "b9519c" {
                "accepted"
            } else {
                "rejected"
            }
        );
        assert_eq!(reply["inspection"]["state"], "recorded");
        assert_eq!(reply["inspection"]["index"], 1);
        assert_ne!(reply["inspection"]["digest"], reply["trace"]);
        assert_eq!(reply["inspection"]["rows"][0], json!([0, 185, 0, 0, true]));
    }
}
