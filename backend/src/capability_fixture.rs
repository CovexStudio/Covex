//! Unsigned shapes the local engine accepted or refused.
//!
//! The covenant id is 32 bytes of 0x07. That is the local simulation id.
//! It is not a chain id. These tests do not submit, do not set
//! `exec_verified`, and do not spend a live coin.

use serde_json::{json, Value};

fn engine() -> String {
    std::env::var("COVEX_TOCCATA_EXEC")
        .ok()
        .filter(|path| std::path::Path::new(path).is_absolute())
        .expect("Set COVEX_TOCCATA_EXEC to the absolute path of the local toccata-exec test binary")
}

const SIM: &str = "0707070707070707070707070707070707070707070707070707070707070707";
const PIN: &str = "1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f";

const EQUAL_SOURCE: &str = r#"pragma silverscript ^0.1.0;

contract EqualPay(byte[] lockA, byte[] lockB, int stake, int fee) {
    entry pay() {
        require(tx.outputs.length == 2);
        require(tx.inputs[this.activeInputIndex].value == stake + stake + fee);
        require(tx.outputs[0].value == stake);
        require(tx.outputs[1].value == stake);
        require(tx.outputs[0].scriptPubKey == lockA);
        require(tx.outputs[1].scriptPubKey == lockB);
    }
}
"#;

const SHARES_SOURCE: &str = r#"pragma silverscript ^0.1.0;

contract Shares(int fee) {
    entry split(int share0, int share1) {
        require(share0 > 0);
        require(share1 > 0);
        int parts = share0 + share1;
        int left = tx.inputs[this.activeInputIndex].value - fee;
        require(tx.outputs.length == 2);
        require(tx.outputs[0].value * parts == left * share0);
        require(tx.outputs[1].value * parts == left * share1);
    }
}
"#;

const THIRDS_SOURCE: &str = r#"pragma silverscript ^0.1.0;

contract Thirds(int fee) {
    entry split(int n0, int n1, int n2) {
        require(n0 > 0);
        require(n1 > 0);
        require(n2 > 0);
        int parts = (n0 + n1) + n2;
        int left = tx.inputs[this.activeInputIndex].value - fee;
        require(tx.outputs.length == 3);
        require(tx.outputs[0].value * parts == left * n0);
        require(tx.outputs[1].value * parts == left * n1);
        require(tx.outputs[2].value * parts == left * n2);
    }
}
"#;

const FOURTHS_SOURCE: &str = r#"pragma silverscript ^0.1.0;

contract Fourths(int fee) {
    entry split(int n0, int n1, int n2, int n3) {
        require(n0 > 0);
        require(n1 > 0);
        require(n2 > 0);
        require(n3 > 0);
        int parts = ((n0 + n1) + n2) + n3;
        int left = tx.inputs[this.activeInputIndex].value - fee;
        require(tx.outputs.length == 4);
        require(tx.outputs[0].value * parts == left * n0);
        require(tx.outputs[1].value * parts == left * n1);
        require(tx.outputs[2].value * parts == left * n2);
        require(tx.outputs[3].value * parts == left * n3);
    }
}
"#;

const EIGHTHS_SOURCE: &str = r#"pragma silverscript ^0.1.0;

contract Eighths(int fee) {
    entry split(int n0, int n1, int n2, int n3, int n4, int n5, int n6, int n7) {
        require(n0 > 0);
        require(n1 > 0);
        require(n2 > 0);
        require(n3 > 0);
        require(n4 > 0);
        require(n5 > 0);
        require(n6 > 0);
        require(n7 > 0);
        int parts = ((((((n0 + n1) + n2) + n3) + n4) + n5) + n6) + n7;
        int left = tx.inputs[this.activeInputIndex].value - fee;
        require(tx.outputs.length == 8);
        require(tx.outputs[0].value * parts == left * n0);
        require(tx.outputs[1].value * parts == left * n1);
        require(tx.outputs[2].value * parts == left * n2);
        require(tx.outputs[3].value * parts == left * n3);
        require(tx.outputs[4].value * parts == left * n4);
        require(tx.outputs[5].value * parts == left * n5);
        require(tx.outputs[6].value * parts == left * n6);
        require(tx.outputs[7].value * parts == left * n7);
    }
}
"#;

const ATTEST_SOURCE: &str = r#"pragma silverscript ^0.1.0;

contract Attest(pubkey oracle, int fee) {
    entry note(sig s) {
        require(checkSig(s, oracle));
        require(tx.outputs.length == 1);
        require(tx.outputs[0].value == tx.inputs[this.activeInputIndex].value - fee);
    }
}
"#;

const PAIR_SOURCE: &str = r#"pragma silverscript ^0.1.0;

contract Pair() {
    entry match() {
        require(tx.inputs.length == 2);
        require(tx.inputs[0].value == tx.inputs[1].value);
        byte[32] left = OpInputCovenantId(0);
        byte[32] right = OpInputCovenantId(1);
        require(left == right);
    }
}
"#;

const DIFFER_SOURCE: &str = r#"pragma silverscript ^0.1.0;

contract Pair() {
    entry differ() {
        require(tx.inputs.length == 2);
        require(tx.inputs[0].value != tx.inputs[1].value);
    }
}
"#;

const TRIO_SOURCE: &str = r#"pragma silverscript ^0.1.0;

contract Trio(byte[] lockA, byte[] lockB) {
    entry match() {
        require(tx.inputs.length == 3);
        require(tx.inputs[0].value == tx.inputs[1].value);
        require(tx.inputs[1].value == tx.inputs[2].value);
        byte[32] left = OpInputCovenantId(0);
        byte[32] mid = OpInputCovenantId(1);
        byte[32] right = OpInputCovenantId(2);
        require(left == mid);
        require(mid == right);
        require(tx.outputs.length == 2);
        require(tx.outputs[0].value == tx.inputs[0].value);
        require(tx.outputs[1].value == tx.inputs[0].value);
        require(tx.outputs[0].scriptPubKey == lockA);
        require(tx.outputs[1].scriptPubKey == lockB);
    }
}
"#;

const LEFT_SOURCE: &str = r#"pragma silverscript ^0.1.0;

contract Left(byte[32] partner) {
    entry settle() {
        require(tx.inputs.length == 2);
        require(tx.inputs[0].value == tx.inputs[1].value);
        byte[32] other = OpInputCovenantId(1);
        require(other == partner);
        require(tx.outputs.length == 1);
        require(tx.outputs[0].value == tx.inputs[0].value);
    }
}
"#;

const RIGHT_SOURCE: &str = r#"pragma silverscript ^0.1.0;

contract Right(byte[32] partner) {
    entry settle() {
        require(tx.inputs.length == 2);
        require(tx.inputs[0].value == tx.inputs[1].value);
        byte[32] other = OpInputCovenantId(0);
        require(other == partner);
        require(tx.outputs.length == 1);
        require(tx.outputs[0].value == tx.inputs[0].value);
    }
}
"#;

const STEP_NOTE_SOURCE: &str = r#"pragma silverscript ^0.1.0;

contract StepNote(pubkey oracle, int step) {
    int n = step;

    entry advance(sig s) {
        require(checkSig(s, oracle));
        State { n: int cur } = readInputState(this.activeInputIndex);
        require(cur == n);
        validateOutputState(0, State { n: cur + 1 });
        require(tx.outputs.length == 1);
        require(tx.outputs[0].value == tx.inputs[this.activeInputIndex].value - 1000);
    }
}
"#;

const STEPS_SOURCE: &str = r#"pragma silverscript ^0.1.0;

contract Steps(int step) {
    int n = step;

    entry advance() {
        State { n: int cur } = readInputState(this.activeInputIndex);
        require(cur == n);
        validateOutputState(0, State { n: cur + 1 });
        require(tx.outputs.length == 1);
        require(tx.outputs[0].value == tx.inputs[this.activeInputIndex].value - 1000);
    }

    entry finish() {
        State { n: int cur } = readInputState(this.activeInputIndex);
        require(cur == n);
        require(n >= 1);
        require(tx.outputs.length == 1);
        require(tx.outputs[0].value == tx.inputs[this.activeInputIndex].value - 1000);
    }
}
"#;

struct Out {
    amount: u64,
    redeem_hex: String,
}

fn hex_of(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn le64(value: u64) -> String {
    hex_of(&value.to_le_bytes())
}

fn le16(value: u16) -> String {
    hex_of(&value.to_le_bytes())
}

fn require_tools() {
    let engine = engine();
    assert!(
        std::path::Path::new(&engine).is_file(),
        "local toccata-exec is missing at {engine}"
    );
    let sha = crate::compiler::silverc_binary_sha256().expect("silverc file");
    assert_eq!(
        sha, PIN,
        "this fixture ran a compiler other than the pinned silverc"
    );
}

fn bytes_arg(raw: &[u8]) -> Value {
    let data: Vec<Value> = raw.iter().copied().map(|b| json!(b)).collect();
    json!({"kind": "bytes", "value": data, "data": data})
}

fn int_arg(value: i64) -> Value {
    json!({"kind": "int", "value": value, "data": value})
}

fn compile(source: &str, args: Value) -> (String, Value) {
    let out = crate::compiler::compile_silverscript(source, Some(&args)).expect("silverc");
    assert!(!out.script_hex.is_empty());
    (out.script_hex, out.abi_json)
}

fn tag_push(abi: &Value, contract: &str, entry: &str) -> String {
    let tag = abi["contracts"][contract]["entries"][entry]["dispatch_tag"]
        .as_str()
        .unwrap_or("");
    assert_eq!(tag.len(), 8, "dispatch tag for {contract}.{entry}");
    format!("04{tag}")
}

fn extra_leg(
    amount: u64,
    witness: &str,
    covenant_id: Option<&str>,
) -> crate::covenant_exec::CovenantInputIn {
    crate::covenant_exec::CovenantInputIn {
        amount: Some(amount),
        redeem_hex: None,
        witness_hex: Some(witness.to_string()),
        covenant_id: covenant_id.map(|id| id.to_string()),
    }
}

fn extra_leg_redeem(
    amount: u64,
    redeem_hex: &str,
    witness: &str,
    covenant_id: Option<&str>,
) -> crate::covenant_exec::CovenantInputIn {
    crate::covenant_exec::CovenantInputIn {
        amount: Some(amount),
        redeem_hex: Some(redeem_hex.to_string()),
        witness_hex: Some(witness.to_string()),
        covenant_id: covenant_id.map(|id| id.to_string()),
    }
}

fn plan_output(amount: u64, redeem_hex: &str) -> crate::covenant_exec::CovenantOutputIn {
    crate::covenant_exec::CovenantOutputIn {
        amount,
        redeem_hex: Some(redeem_hex.to_string()),
        covenant_id: None,
        pubkey_hex: None,
    }
}

fn assert_route_open(body: &serde_json::Value, accepted: bool) {
    if accepted {
        assert_eq!(body["engineAccepted"], true, "{body}");
        assert_eq!(body["success"], true, "{body}");
        let reason = body["reason"].as_str().unwrap_or("");
        assert!(
            reason.contains("does not") && reason.contains("submit"),
            "{reason}"
        );
    } else {
        assert_eq!(body["engineAccepted"], false, "{body}");
        let reason = body["reason"].as_str().unwrap_or("");
        assert!(
            reason.contains("VerifyError") || reason.contains("input "),
            "{reason}"
        );
    }
    assert_eq!(body["exec_verified"], false, "{body}");
    assert_eq!(body["submitted"], false, "{body}");
    assert_eq!(body["broadcast"], false, "{body}");
}

fn run(args: &[String]) -> Result<String, String> {
    let output = std::process::Command::new(engine())
        .args(args)
        .output()
        .map_err(|err| err.to_string())?;
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if output.status.success() {
        return Ok(stdout);
    }
    let err = String::from_utf8_lossy(&output.stderr);
    let line = err
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("engine rejected");
    Err(line.trim().to_string())
}

fn equal_inputs(
    redeem_hex: &str,
    witness_hex: &str,
    count: u8,
    value: u64,
    fault: u8,
    outputs: &[Out],
) -> Result<(), String> {
    let mut args = vec![
        "equal-inputs".to_string(),
        redeem_hex.to_string(),
        witness_hex.to_string(),
        hex_of(&[count]),
        le64(value),
        hex_of(&[fault]),
    ];
    for output in outputs {
        args.push(le64(output.amount));
        args.push(output.redeem_hex.clone());
    }
    run(&args).map(|_| ())
}

fn joined_inputs(legs: &[(&str, &str, u64, [u8; 32])], outputs: &[Out]) -> Result<(), String> {
    let mut args = vec!["joined-inputs".to_string(), hex_of(&[legs.len() as u8])];
    for (redeem, witness, value, id) in legs {
        args.push((*redeem).to_string());
        args.push((*witness).to_string());
        args.push(le64(*value));
        args.push(hex_of(id));
    }
    for output in outputs {
        args.push(le64(output.amount));
        args.push(output.redeem_hex.clone());
    }
    run(&args).map(|_| ())
}

fn amount_pair(
    program_hex: &str,
    witness_hex: &str,
    amount_redeem_hex: &str,
) -> Result<(), String> {
    run(&[
        "amount-pair".to_string(),
        program_hex.to_string(),
        witness_hex.to_string(),
        amount_redeem_hex.to_string(),
    ])
    .map(|_| ())
}

fn spend(redeem_hex: &str, witness_hex: &str, input: u64, outputs: &[Out]) -> Result<(), String> {
    let mut args = vec![
        "covenant-spend".to_string(),
        redeem_hex.to_string(),
        witness_hex.to_string(),
        SIM.to_string(),
        le64(input),
        le64(0),
        le16(0),
    ];
    for output in outputs {
        args.push(le64(output.amount));
        args.push(output.redeem_hex.clone());
    }
    run(&args).map(|_| ())
}

fn sighash(redeem_hex: &str, input: u64, outputs: &[Out]) -> String {
    let mut args = vec![
        "covenant-sighash".to_string(),
        redeem_hex.to_string(),
        SIM.to_string(),
        le64(input),
        le64(0),
        le16(0),
    ];
    for output in outputs {
        args.push(le64(output.amount));
        args.push(output.redeem_hex.clone());
    }
    let hash = run(&args).expect("covenant sighash");
    assert_eq!(hash.len(), 64, "sighash hex");
    hash
}

fn spk_bytes(redeem: &[u8]) -> Vec<u8> {
    let hash = hex::decode(crate::compiler::blake2b256_hex(redeem)).expect("blake2b");
    let mut out = Vec::with_capacity(37);
    out.extend_from_slice(&[0x00, 0x00, 0xaa, 0x20]);
    out.extend_from_slice(&hash);
    out.push(0x87);
    out
}

fn int_witness(values: &[i64], tag_push: &str) -> String {
    let mut out = String::new();
    for value in values {
        out.push_str("08");
        out.push_str(&le64(*value as u64));
    }
    out.push_str(tag_push);
    out
}

fn with_step(redeem_hex: &str, step: i64) -> String {
    let mut redeem = hex::decode(redeem_hex).expect("redeem hex");
    assert!(redeem.len() > 11, "state prefix");
    assert_eq!(redeem[0], 0x6b);
    assert_eq!(redeem[1], 8);
    assert_eq!(redeem[10], 0x6c);
    redeem[2..10].copy_from_slice(&step.to_le_bytes());
    hex_of(&redeem)
}

fn sign_witness(secret: &[u8; 32], sighash_hex: &str, tag_push: &str) -> String {
    let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, secret).expect("key");
    let hash = hex::decode(sighash_hex).expect("sighash");
    let msg = secp256k1::Message::from_digest_slice(&hash).expect("digest");
    let sig = kp.sign_schnorr(msg);
    let mut body = sig.as_ref().to_vec();
    body.push(0x01);
    assert_eq!(body.len(), 65);
    format!("41{}{tag_push}", hex_of(&body))
}

#[test]
fn equal_pay_accepts_two_equal_outputs_and_refuses_the_wrong_ones() {
    require_tools();
    let lock_a = spk_bytes(&[0x51]);
    let lock_b = spk_bytes(&[0x00]);
    let (redeem, abi) = compile(
        EQUAL_SOURCE,
        json!([
            bytes_arg(&lock_a),
            bytes_arg(&lock_b),
            int_arg(500),
            int_arg(1000)
        ]),
    );
    let witness = tag_push(&abi, "EqualPay", "pay");
    let honest = [
        Out {
            amount: 500,
            redeem_hex: "51".into(),
        },
        Out {
            amount: 500,
            redeem_hex: "00".into(),
        },
    ];
    spend(&redeem, &witness, 2_000, &honest).expect("equal outputs");
    let wrong_amount = [
        Out {
            amount: 500,
            redeem_hex: "51".into(),
        },
        Out {
            amount: 1_000,
            redeem_hex: "00".into(),
        },
    ];
    let amount = spend(&redeem, &witness, 2_000, &wrong_amount).expect_err("different amount");
    assert!(amount.contains("VerifyError"), "{amount}");
    let swapped = [
        Out {
            amount: 500,
            redeem_hex: "00".into(),
        },
        Out {
            amount: 500,
            redeem_hex: "51".into(),
        },
    ];
    let script = spend(&redeem, &witness, 2_000, &swapped).expect_err("swapped lock");
    assert!(script.contains("VerifyError"), "{script}");
    let contract = crate::contract_abi::stable_contract(
        "silverscript",
        "EqualPay",
        &hex::decode(&redeem).unwrap(),
        &abi,
        None,
    );
    assert!(contract.get("exec_verified").is_none());
    assert_eq!(contract["opcodes_scope"], "entry");
}

#[test]
fn shares_accept_a_one_to_two_split_and_refuse_equal_amounts() {
    require_tools();
    let (redeem, abi) = compile(SHARES_SOURCE, json!([int_arg(1000)]));
    let witness = int_witness(&[1, 2], &tag_push(&abi, "Shares", "split"));
    let honest = [
        Out {
            amount: 1_000,
            redeem_hex: "51".into(),
        },
        Out {
            amount: 2_000,
            redeem_hex: "00".into(),
        },
    ];
    spend(&redeem, &witness, 4_000, &honest).expect("one to two");
    let equal = [
        Out {
            amount: 1_000,
            redeem_hex: "51".into(),
        },
        Out {
            amount: 1_000,
            redeem_hex: "00".into(),
        },
    ];
    let refused = spend(&redeem, &witness, 4_000, &equal).expect_err("equal amounts");
    assert!(refused.contains("VerifyError"), "{refused}");
    let contract = crate::contract_abi::stable_contract(
        "silverscript",
        "Shares",
        &hex::decode(&redeem).unwrap(),
        &abi,
        None,
    );
    assert!(contract.get("exec_verified").is_none());
    assert_eq!(
        contract["entries"][0]["args"]
            .as_array()
            .map(|rows| rows.len()),
        Some(2)
    );
}

#[test]
fn thirds_accept_a_one_two_three_split_and_refuse_equal_amounts() {
    require_tools();
    let (redeem, abi) = compile(THIRDS_SOURCE, json!([int_arg(1000)]));
    let witness = int_witness(&[1, 2, 3], &tag_push(&abi, "Thirds", "split"));
    let honest = [
        Out {
            amount: 1_000,
            redeem_hex: "51".into(),
        },
        Out {
            amount: 2_000,
            redeem_hex: "00".into(),
        },
        Out {
            amount: 3_000,
            redeem_hex: "52".into(),
        },
    ];
    spend(&redeem, &witness, 7_000, &honest).expect("one two three");
    let equal = [
        Out {
            amount: 2_000,
            redeem_hex: "51".into(),
        },
        Out {
            amount: 2_000,
            redeem_hex: "00".into(),
        },
        Out {
            amount: 2_000,
            redeem_hex: "52".into(),
        },
    ];
    let refused = spend(&redeem, &witness, 7_000, &equal).expect_err("equal amounts");
    assert!(refused.contains("VerifyError"), "{refused}");
    let two = [
        Out {
            amount: 1_000,
            redeem_hex: "51".into(),
        },
        Out {
            amount: 2_000,
            redeem_hex: "00".into(),
        },
    ];
    let short = spend(&redeem, &witness, 7_000, &two).expect_err("two outputs");
    assert!(short.contains("VerifyError"), "{short}");
    let contract = crate::contract_abi::stable_contract(
        "silverscript",
        "Thirds",
        &hex::decode(&redeem).unwrap(),
        &abi,
        None,
    );
    assert!(contract.get("exec_verified").is_none());
    assert_eq!(
        contract["entries"][0]["args"]
            .as_array()
            .map(|rows| rows.len()),
        Some(3)
    );
}

#[test]
fn fourths_accept_a_one_two_three_four_split_and_refuse_equal_amounts() {
    require_tools();
    let (redeem, abi) = compile(FOURTHS_SOURCE, json!([int_arg(1000)]));
    let witness = int_witness(&[1, 2, 3, 4], &tag_push(&abi, "Fourths", "split"));
    let honest = [
        Out {
            amount: 1_000,
            redeem_hex: "51".into(),
        },
        Out {
            amount: 2_000,
            redeem_hex: "00".into(),
        },
        Out {
            amount: 3_000,
            redeem_hex: "52".into(),
        },
        Out {
            amount: 4_000,
            redeem_hex: "53".into(),
        },
    ];
    spend(&redeem, &witness, 11_000, &honest).expect("one two three four");
    let equal = [
        Out {
            amount: 2_500,
            redeem_hex: "51".into(),
        },
        Out {
            amount: 2_500,
            redeem_hex: "00".into(),
        },
        Out {
            amount: 2_500,
            redeem_hex: "52".into(),
        },
        Out {
            amount: 2_500,
            redeem_hex: "53".into(),
        },
    ];
    let refused = spend(&redeem, &witness, 11_000, &equal).expect_err("equal amounts");
    assert!(refused.contains("VerifyError"), "{refused}");
    let three = [
        Out {
            amount: 1_000,
            redeem_hex: "51".into(),
        },
        Out {
            amount: 2_000,
            redeem_hex: "00".into(),
        },
        Out {
            amount: 3_000,
            redeem_hex: "52".into(),
        },
    ];
    let short = spend(&redeem, &witness, 11_000, &three).expect_err("three outputs");
    assert!(short.contains("VerifyError"), "{short}");
    let contract = crate::contract_abi::stable_contract(
        "silverscript",
        "Fourths",
        &hex::decode(&redeem).unwrap(),
        &abi,
        None,
    );
    assert!(contract.get("exec_verified").is_none());
    assert_eq!(
        contract["entries"][0]["args"]
            .as_array()
            .map(|rows| rows.len()),
        Some(4)
    );
}

#[test]
fn eighths_accept_a_one_through_eight_split_and_refuse_equal_amounts() {
    require_tools();
    let (redeem, abi) = compile(EIGHTHS_SOURCE, json!([int_arg(1000)]));
    let witness = int_witness(
        &[1, 2, 3, 4, 5, 6, 7, 8],
        &tag_push(&abi, "Eighths", "split"),
    );
    let honest = [
        Out {
            amount: 1_000,
            redeem_hex: "51".into(),
        },
        Out {
            amount: 2_000,
            redeem_hex: "00".into(),
        },
        Out {
            amount: 3_000,
            redeem_hex: "52".into(),
        },
        Out {
            amount: 4_000,
            redeem_hex: "53".into(),
        },
        Out {
            amount: 5_000,
            redeem_hex: "54".into(),
        },
        Out {
            amount: 6_000,
            redeem_hex: "55".into(),
        },
        Out {
            amount: 7_000,
            redeem_hex: "56".into(),
        },
        Out {
            amount: 8_000,
            redeem_hex: "57".into(),
        },
    ];
    spend(&redeem, &witness, 37_000, &honest).expect("one through eight");
    let equal = [
        Out {
            amount: 4_500,
            redeem_hex: "51".into(),
        },
        Out {
            amount: 4_500,
            redeem_hex: "00".into(),
        },
        Out {
            amount: 4_500,
            redeem_hex: "52".into(),
        },
        Out {
            amount: 4_500,
            redeem_hex: "53".into(),
        },
        Out {
            amount: 4_500,
            redeem_hex: "54".into(),
        },
        Out {
            amount: 4_500,
            redeem_hex: "55".into(),
        },
        Out {
            amount: 4_500,
            redeem_hex: "56".into(),
        },
        Out {
            amount: 4_500,
            redeem_hex: "57".into(),
        },
    ];
    let refused = spend(&redeem, &witness, 37_000, &equal).expect_err("equal amounts");
    assert!(refused.contains("VerifyError"), "{refused}");
    let seven = [
        Out {
            amount: 1_000,
            redeem_hex: "51".into(),
        },
        Out {
            amount: 2_000,
            redeem_hex: "00".into(),
        },
        Out {
            amount: 3_000,
            redeem_hex: "52".into(),
        },
        Out {
            amount: 4_000,
            redeem_hex: "53".into(),
        },
        Out {
            amount: 5_000,
            redeem_hex: "54".into(),
        },
        Out {
            amount: 6_000,
            redeem_hex: "55".into(),
        },
        Out {
            amount: 7_000,
            redeem_hex: "56".into(),
        },
    ];
    let short = spend(&redeem, &witness, 37_000, &seven).expect_err("seven outputs");
    assert!(short.contains("VerifyError"), "{short}");
    let contract = crate::contract_abi::stable_contract(
        "silverscript",
        "Eighths",
        &hex::decode(&redeem).unwrap(),
        &abi,
        None,
    );
    assert!(contract.get("exec_verified").is_none());
    assert_eq!(
        contract["entries"][0]["args"]
            .as_array()
            .map(|rows| rows.len()),
        Some(8)
    );
}

#[test]
fn steps_advance_then_finish_and_a_stuck_state_is_refused() {
    require_tools();
    let (redeem, abi) = compile(STEPS_SOURCE, json!([int_arg(0)]));
    let bytes = hex::decode(&redeem).unwrap();
    let contract =
        crate::contract_abi::stable_contract("silverscript", "Steps", &bytes, &abi, None);
    assert!(contract.get("exec_verified").is_none());
    assert_eq!(contract["opcodes_scope"], "contract");
    assert_eq!(
        contract["entries"].as_array().map(|rows| rows.len()),
        Some(2)
    );
    assert_eq!(contract["state_layout"]["state_span"]["len"], 9);
    let advance_ops = contract["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["name"] == "advance")
        .unwrap();
    let finish_ops = contract["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["name"] == "finish")
        .unwrap();
    assert!(advance_ops["opcodes"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["data_hex"] == "1a41b11f"));
    assert!(!advance_ops["opcodes"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["data_hex"] == "63d8e831"));
    assert!(finish_ops["opcodes"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["data_hex"] == "63d8e831"));
    assert!(!finish_ops["opcodes"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["data_hex"] == "1a41b11f"));
    let advance_plan = &advance_ops["next_output"];
    let finish_plan = &finish_ops["next_output"];
    assert_eq!(advance_plan["built"], false);
    assert_eq!(finish_plan["built"], false);
    assert_eq!(advance_plan["transaction_id"], "");
    assert_eq!(finish_plan["transaction_id"], "");
    assert_eq!(advance_plan["inputs"], 1);
    assert_eq!(advance_plan["outputs"], 1);
    assert_eq!(advance_plan["extra_inputs"], false);
    assert!(advance_plan["amount_sompi"].is_null());
    assert!(advance_plan.get("exec_verified").is_none());
    assert!(finish_plan.get("exec_verified").is_none());
    assert_eq!(advance_plan["prefix_lengths"], json!([8]));
    assert_eq!(advance_plan["tail_hex"], finish_plan["tail_hex"]);
    let built = crate::contract_abi::stable_contract_with(
        "silverscript",
        "Steps",
        &bytes,
        &abi,
        None,
        crate::contract_abi::StableContractOpts {
            source: Some(STEPS_SOURCE),
            input_amount: Some(2_000),
        },
    );
    assert!(built.get("exec_verified").is_none());
    let built_advance = built["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["name"] == "advance")
        .unwrap();
    let built_finish = built["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["name"] == "finish")
        .unwrap();
    let built_plan = &built_advance["next_output"];
    assert_eq!(built_plan["built"], true);
    assert_eq!(built_plan["amount"], "1000");
    assert_eq!(built_plan["amount_sompi"], 1000);
    let step1 = with_step(&redeem, 1);
    let current_state = hex_of(&bytes[1..10]);
    let next_state = hex_of(&hex::decode(&step1).unwrap()[1..10]);
    assert_eq!(built_plan["current_state_hex"], current_state);
    assert_eq!(built_plan["state_hex"], next_state);
    assert_eq!(built_plan["redeem_hex"], step1);
    assert_eq!(built_plan["transaction_id"], "");
    assert!(built_plan.get("exec_verified").is_none());
    assert!(built_plan.get("transaction").is_none());
    assert_eq!(built_finish["next_output"]["built"], false);
    assert!(built_finish["next_output"]["amount_sompi"].is_null());
    assert_eq!(advance_plan["tag_in_tail"], true);
    assert_eq!(finish_plan["tag_in_tail"], true);
    assert_ne!(advance_plan["dispatch_tag"], finish_plan["dispatch_tag"]);
    let advance = tag_push(&abi, "Steps", "advance");
    let finish = tag_push(&abi, "Steps", "finish");
    let step1 = with_step(&redeem, 1);
    let next = [Out {
        amount: 1_000,
        redeem_hex: step1.clone(),
    }];
    spend(&redeem, &advance, 2_000, &next).expect("step 0 to 1");
    let step2 = with_step(&redeem, 2);
    let step3 = with_step(&redeem, 3);
    let second = [Out {
        amount: 1_000,
        redeem_hex: step2.clone(),
    }];
    spend(&step1, &advance, 2_000, &second).expect("step 1 to 2");
    let skip_second = [Out {
        amount: 1_000,
        redeem_hex: step3,
    }];
    let jumped_second =
        spend(&step1, &advance, 2_000, &skip_second).expect_err("skipped the second step");
    assert!(jumped_second.contains("VerifyError"), "{jumped_second}");
    let stuck = [Out {
        amount: 1_000,
        redeem_hex: redeem.clone(),
    }];
    let same = spend(&redeem, &advance, 2_000, &stuck).expect_err("unchanged state");
    assert!(same.contains("VerifyError"), "{same}");
    let skip = [Out {
        amount: 1_000,
        redeem_hex: step2,
    }];
    let jumped = spend(&redeem, &advance, 2_000, &skip).expect_err("skipped step");
    assert!(jumped.contains("VerifyError"), "{jumped}");
    let stayed = [Out {
        amount: 1_000,
        redeem_hex: step1.clone(),
    }];
    spend(&step1, &finish, 2_000, &stayed).expect("finish from step 1");
    let early = spend(&redeem, &finish, 2_000, &stuck).expect_err("finish from step 0");
    assert!(early.contains("VerifyError"), "{early}");
}

#[test]
fn equal_pay_two_outputs_are_bound_on_the_exec_route() {
    require_tools();
    let lock_a = spk_bytes(&[0x51]);
    let lock_b = spk_bytes(&[0x00]);
    let (redeem, abi) = compile(
        EQUAL_SOURCE,
        json!([
            bytes_arg(&lock_a),
            bytes_arg(&lock_b),
            int_arg(500),
            int_arg(1000)
        ]),
    );
    assert!(!redeem.is_empty());
    let witness = tag_push(&abi, "EqualPay", "pay");
    let honest = crate::covenant_exec::covenant_exec(&crate::covenant_exec::CovenantExecRequest {
        joined_sighash: None,
        source: Some(EQUAL_SOURCE.to_string()),
        entry: Some("pay".into()),
        constructor_args: Some(json!([
            bytes_arg(&lock_a),
            bytes_arg(&lock_b),
            int_arg(500),
            int_arg(1000)
        ])),
        script_hex: None,
        proof_hex: None,
        extra_inputs: Some(true),
        inputs: None,
        amount_pair: None,
        witness_hex: Some(witness.clone()),
        input_amount: Some(2_000),
        lock_time: None,
        tx_version: Some(0),
        pubkey_hex: None,
        signature_hex: None,
        outpoint_hex: None,
        node_url: None,
        covenant_id: None,
        outputs: Some(vec![plan_output(500, "51"), plan_output(500, "00")]),
    });
    assert_eq!(honest["engineAccepted"], true, "{honest}");
    assert_eq!(honest["success"], true, "{honest}");
    assert_eq!(honest["exec_verified"], false, "{honest}");
    assert_eq!(honest["submitted"], false, "{honest}");
    assert_eq!(honest["broadcast"], false, "{honest}");
    assert_eq!(honest["outputCount"], 2);
    assert_eq!(honest["outputs"][0]["amount"], "500");
    assert_eq!(honest["outputs"][1]["amount"], "500");
    let shifted = crate::covenant_exec::covenant_exec(&crate::covenant_exec::CovenantExecRequest {
        joined_sighash: None,
        source: Some(EQUAL_SOURCE.to_string()),
        entry: Some("pay".into()),
        constructor_args: Some(json!([
            bytes_arg(&lock_a),
            bytes_arg(&lock_b),
            int_arg(500),
            int_arg(1000)
        ])),
        script_hex: None,
        proof_hex: None,
        extra_inputs: Some(true),
        inputs: None,
        amount_pair: None,
        witness_hex: Some(witness),
        input_amount: Some(2_000),
        lock_time: None,
        tx_version: Some(0),
        pubkey_hex: None,
        signature_hex: None,
        outpoint_hex: None,
        node_url: None,
        covenant_id: None,
        outputs: Some(vec![plan_output(500, "51"), plan_output(1000, "00")]),
    });
    assert_eq!(shifted["engineAccepted"], false, "{shifted}");
    assert_eq!(shifted["submitted"], false, "{shifted}");
    assert_eq!(shifted["broadcast"], false, "{shifted}");
    assert_eq!(shifted["exec_verified"], false, "{shifted}");
    let reason = shifted["reason"].as_str().unwrap_or("");
    assert!(
        reason.contains("VerifyError") || reason.contains("input "),
        "{reason}"
    );
}

#[test]
fn a_one_output_lock_refuses_a_second_output_on_the_exec_route() {
    require_tools();
    let (redeem, abi) = compile(STEPS_SOURCE, json!([int_arg(0)]));
    let witness = tag_push(&abi, "Steps", "advance");
    let step1 = with_step(&redeem, 1);
    let refused = crate::covenant_exec::covenant_exec(&crate::covenant_exec::CovenantExecRequest {
        joined_sighash: None,
        source: Some(STEPS_SOURCE.to_string()),
        entry: Some("advance".into()),
        constructor_args: Some(json!([int_arg(0)])),
        script_hex: None,
        proof_hex: None,
        extra_inputs: Some(true),
        inputs: None,
        amount_pair: None,
        witness_hex: Some(witness),
        input_amount: Some(2_000),
        lock_time: None,
        tx_version: Some(0),
        pubkey_hex: None,
        signature_hex: None,
        outpoint_hex: None,
        node_url: None,
        covenant_id: None,
        outputs: Some(vec![plan_output(1_000, &step1), plan_output(1_000, "51")]),
    });
    assert_eq!(refused["engineAccepted"], false, "{refused}");
    assert_eq!(refused["submitted"], false, "{refused}");
    assert_eq!(refused["broadcast"], false, "{refused}");
    assert_eq!(refused["exec_verified"], false, "{refused}");
    let reason = refused["reason"].as_str().unwrap_or("");
    assert!(
        reason.contains("VerifyError") || reason.contains("input "),
        "{reason}"
    );
}

#[test]
fn steps_wrong_state_is_refused_on_the_exec_route() {
    require_tools();
    let (redeem, abi) = compile(STEPS_SOURCE, json!([int_arg(0)]));
    let witness = tag_push(&abi, "Steps", "advance");
    let step1 = with_step(&redeem, 1);
    let step2 = with_step(&redeem, 2);
    let honest = crate::covenant_exec::covenant_exec(&crate::covenant_exec::CovenantExecRequest {
        joined_sighash: None,
        source: Some(STEPS_SOURCE.to_string()),
        entry: Some("advance".into()),
        constructor_args: Some(json!([int_arg(0)])),
        script_hex: None,
        proof_hex: None,
        extra_inputs: None,
        inputs: None,
        amount_pair: None,
        witness_hex: Some(witness.clone()),
        input_amount: Some(2_000),
        lock_time: None,
        tx_version: Some(0),
        pubkey_hex: None,
        signature_hex: None,
        outpoint_hex: None,
        node_url: None,
        covenant_id: None,
        outputs: Some(vec![plan_output(1_000, &step1)]),
    });
    assert_eq!(honest["engineAccepted"], true, "{honest}");
    assert_eq!(honest["success"], true, "{honest}");
    assert_eq!(honest["exec_verified"], false, "{honest}");
    assert_eq!(honest["submitted"], false, "{honest}");
    assert_eq!(honest["broadcast"], false, "{honest}");
    let same = crate::covenant_exec::covenant_exec(&crate::covenant_exec::CovenantExecRequest {
        joined_sighash: None,
        source: Some(STEPS_SOURCE.to_string()),
        entry: Some("advance".into()),
        constructor_args: Some(json!([int_arg(0)])),
        script_hex: None,
        proof_hex: None,
        extra_inputs: None,
        inputs: None,
        amount_pair: None,
        witness_hex: Some(witness.clone()),
        input_amount: Some(2_000),
        lock_time: None,
        tx_version: Some(0),
        pubkey_hex: None,
        signature_hex: None,
        outpoint_hex: None,
        node_url: None,
        covenant_id: None,
        outputs: Some(vec![plan_output(1_000, &redeem)]),
    });
    assert_route_open(&same, false);
    let skipped = crate::covenant_exec::covenant_exec(&crate::covenant_exec::CovenantExecRequest {
        joined_sighash: None,
        source: Some(STEPS_SOURCE.to_string()),
        entry: Some("advance".into()),
        constructor_args: Some(json!([int_arg(0)])),
        script_hex: None,
        proof_hex: None,
        extra_inputs: None,
        inputs: None,
        amount_pair: None,
        witness_hex: Some(witness),
        input_amount: Some(2_000),
        lock_time: None,
        tx_version: Some(0),
        pubkey_hex: None,
        signature_hex: None,
        outpoint_hex: None,
        node_url: None,
        covenant_id: None,
        outputs: Some(vec![plan_output(1_000, &step2)]),
    });
    assert_route_open(&skipped, false);
}

#[test]
fn step_note_accepts_one_signed_step_and_refuses_a_skip() {
    require_tools();
    let secret = [9u8; 32];
    let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &secret).unwrap();
    let xonly = kp.x_only_public_key().0.serialize();
    let (redeem, abi) = compile(STEP_NOTE_SOURCE, json!([bytes_arg(&xonly), int_arg(0)]));
    let bytes = hex::decode(&redeem).unwrap();
    let contract =
        crate::contract_abi::stable_contract("silverscript", "StepNote", &bytes, &abi, None);
    assert!(contract.get("exec_verified").is_none());
    assert_eq!(contract["state_layout"]["state_span"]["len"], 9);
    assert_eq!(contract["entries"][0]["args"][0]["type"], "sig");
    let tag = tag_push(&abi, "StepNote", "advance");
    let step1 = with_step(&redeem, 1);
    let honest = [Out {
        amount: 1_000,
        redeem_hex: step1.clone(),
    }];
    let hash = sighash(&redeem, 2_000, &honest);
    let witness = sign_witness(&secret, &hash, &tag);
    assert!(witness.starts_with("41"));
    assert!(witness.contains(&format!("01{tag}")));
    spend(&redeem, &witness, 2_000, &honest).expect("signed step");
    let stuck = [Out {
        amount: 1_000,
        redeem_hex: redeem.clone(),
    }];
    let same_hash = sighash(&redeem, 2_000, &stuck);
    let same_witness = sign_witness(&secret, &same_hash, &tag);
    let same = spend(&redeem, &same_witness, 2_000, &stuck).expect_err("unchanged state");
    assert!(same.contains("VerifyError"), "{same}");
    let step2 = with_step(&redeem, 2);
    let skip = [Out {
        amount: 1_000,
        redeem_hex: step2.clone(),
    }];
    let skip_hash = sighash(&redeem, 2_000, &skip);
    let skip_witness = sign_witness(&secret, &skip_hash, &tag);
    let jumped = spend(&redeem, &skip_witness, 2_000, &skip).expect_err("skipped step");
    assert!(jumped.contains("VerifyError"), "{jumped}");
    let second = [Out {
        amount: 1_000,
        redeem_hex: step2,
    }];
    let second_hash = sighash(&step1, 2_000, &second);
    let second_witness = sign_witness(&secret, &second_hash, &tag);
    spend(&step1, &second_witness, 2_000, &second).expect("signed step 1 to 2");
    let step3 = with_step(&redeem, 3);
    let skip_next = [Out {
        amount: 1_000,
        redeem_hex: step3,
    }];
    let skip_next_hash = sighash(&step1, 2_000, &skip_next);
    let skip_next_witness = sign_witness(&secret, &skip_next_hash, &tag);
    let jumped_next =
        spend(&step1, &skip_next_witness, 2_000, &skip_next).expect_err("skipped the second step");
    assert!(jumped_next.contains("VerifyError"), "{jumped_next}");
    let other = [9u8; 31].into_iter().chain([8u8]).collect::<Vec<_>>();
    let mut wrong_secret = [0u8; 32];
    wrong_secret.copy_from_slice(&other);
    let wrong = sign_witness(&wrong_secret, &hash, &tag);
    let bad_key = spend(&redeem, &wrong, 2_000, &honest).expect_err("other key");
    assert!(
        bad_key.contains("Verify")
            || bad_key.contains("Sig")
            || bad_key.contains("False")
            || bad_key.contains("Eval"),
        "{bad_key}"
    );
}

#[test]
fn attest_accepts_one_signature_and_refuses_a_different_amount() {
    require_tools();
    let secret = [9u8; 32];
    let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &secret).unwrap();
    let xonly = kp.x_only_public_key().0.serialize();
    let (redeem, abi) = compile(ATTEST_SOURCE, json!([bytes_arg(&xonly), int_arg(1000)]));
    let tag = tag_push(&abi, "Attest", "note");
    let honest = [Out {
        amount: 1_000,
        redeem_hex: redeem.clone(),
    }];
    let hash = sighash(&redeem, 2_000, &honest);
    let witness = sign_witness(&secret, &hash, &tag);
    spend(&redeem, &witness, 2_000, &honest).expect("signed note");
    let other = [9u8; 31].into_iter().chain([8u8]).collect::<Vec<_>>();
    let mut wrong_secret = [0u8; 32];
    wrong_secret.copy_from_slice(&other);
    let wrong = sign_witness(&wrong_secret, &hash, &tag);
    let bad_key = spend(&redeem, &wrong, 2_000, &honest).expect_err("other key");
    assert!(
        bad_key.contains("Verify")
            || bad_key.contains("Sig")
            || bad_key.contains("False")
            || bad_key.contains("Eval"),
        "{bad_key}"
    );
    let short = [Out {
        amount: 900,
        redeem_hex: redeem.clone(),
    }];
    let short_hash = sighash(&redeem, 2_000, &short);
    let short_witness = sign_witness(&secret, &short_hash, &tag);
    let amount = spend(&redeem, &short_witness, 2_000, &short).expect_err("different amount");
    assert!(amount.contains("VerifyError"), "{amount}");
    let contract = crate::contract_abi::stable_contract(
        "silverscript",
        "Attest",
        &hex::decode(&redeem).unwrap(),
        &abi,
        None,
    );
    assert!(contract.get("exec_verified").is_none());
    assert_eq!(contract["entries"][0]["args"][0]["type"], "sig");
}

#[test]
fn two_inputs_of_equal_value_share_one_covenant_id() {
    require_tools();
    let (redeem, abi) = compile(PAIR_SOURCE, json!([]));
    let witness = tag_push(&abi, "Pair", "match");
    amount_pair(&redeem, &witness, "51").expect("two equal inputs");
    let alone = spend(
        &redeem,
        &witness,
        1_000,
        &[Out {
            amount: 1_000,
            redeem_hex: "51".into(),
        }],
    )
    .expect_err("one input");
    assert!(alone.contains("VerifyError"), "{alone}");
    let (differ, differ_abi) = compile(DIFFER_SOURCE, json!([]));
    let differ_witness = tag_push(&differ_abi, "Pair", "differ");
    let refused = amount_pair(&differ, &differ_witness, "51").expect_err("unequal requirement");
    assert!(refused.contains("VerifyError"), "{refused}");
    let closed = crate::covenant_exec::covenant_exec(&crate::covenant_exec::CovenantExecRequest {
        joined_sighash: None,
        source: Some(PAIR_SOURCE.to_string()),
        entry: Some("match".into()),
        constructor_args: Some(json!([])),
        script_hex: None,
        proof_hex: None,
        extra_inputs: Some(true),
        inputs: Some(vec![extra_leg(1_000, &witness, None)]),
        amount_pair: None,
        witness_hex: Some(witness.clone()),
        input_amount: Some(1_000),
        lock_time: None,
        tx_version: Some(0),
        pubkey_hex: None,
        signature_hex: None,
        outpoint_hex: None,
        node_url: None,
        covenant_id: None,
        outputs: Some(vec![plan_output(2_000, "51")]),
    });
    assert_route_open(&closed, true);
    assert_eq!(closed["inputCount"], 2);
    let lone = crate::covenant_exec::covenant_exec(&crate::covenant_exec::CovenantExecRequest {
        joined_sighash: None,
        source: Some(PAIR_SOURCE.to_string()),
        entry: Some("match".into()),
        constructor_args: Some(json!([])),
        script_hex: None,
        proof_hex: None,
        extra_inputs: Some(true),
        inputs: None,
        amount_pair: None,
        witness_hex: Some(witness.clone()),
        input_amount: Some(1_000),
        lock_time: None,
        tx_version: Some(0),
        pubkey_hex: None,
        signature_hex: None,
        outpoint_hex: None,
        node_url: None,
        covenant_id: None,
        outputs: Some(vec![plan_output(1_000, "51")]),
    });
    assert_route_open(&lone, false);
    assert_eq!(lone["inputCount"], 1);
    let unequal = crate::covenant_exec::covenant_exec(&crate::covenant_exec::CovenantExecRequest {
        joined_sighash: None,
        source: Some(PAIR_SOURCE.to_string()),
        entry: Some("match".into()),
        constructor_args: Some(json!([])),
        script_hex: None,
        proof_hex: None,
        extra_inputs: Some(true),
        inputs: Some(vec![extra_leg(999, &witness, None)]),
        amount_pair: None,
        witness_hex: Some(witness),
        input_amount: Some(1_000),
        lock_time: None,
        tx_version: Some(0),
        pubkey_hex: None,
        signature_hex: None,
        outpoint_hex: None,
        node_url: None,
        covenant_id: None,
        outputs: Some(vec![plan_output(1_999, "51")]),
    });
    assert_route_open(&unequal, false);
    assert_eq!(unequal["inputCount"], 2);
}

#[test]
fn three_equal_inputs_pay_two_fixed_outputs_and_a_different_stake_is_refused() {
    require_tools();
    let lock_a = spk_bytes(&[0x51]);
    let lock_b = spk_bytes(&[0x00]);
    let (redeem, abi) = compile(TRIO_SOURCE, json!([bytes_arg(&lock_a), bytes_arg(&lock_b)]));
    let witness = tag_push(&abi, "Trio", "match");
    let honest = [
        Out {
            amount: 1_000,
            redeem_hex: "51".into(),
        },
        Out {
            amount: 1_000,
            redeem_hex: "00".into(),
        },
    ];
    equal_inputs(&redeem, &witness, 3, 1_000, 0, &honest).expect("three equal inputs");
    let short = equal_inputs(&redeem, &witness, 3, 1_000, 1, &honest).expect_err("last value");
    assert!(
        short.contains("VerifyError") || short.contains("input "),
        "{short}"
    );
    let other =
        equal_inputs(&redeem, &witness, 3, 1_000, 2, &honest).expect_err("last covenant id");
    assert!(
        other.contains("VerifyError") || other.contains("input "),
        "{other}"
    );
    let two = equal_inputs(&redeem, &witness, 2, 1_000, 0, &honest).expect_err("two inputs");
    assert!(
        two.contains("VerifyError") || two.contains("input "),
        "{two}"
    );
    let swapped = [
        Out {
            amount: 1_000,
            redeem_hex: "00".into(),
        },
        Out {
            amount: 1_000,
            redeem_hex: "51".into(),
        },
    ];
    let script = equal_inputs(&redeem, &witness, 3, 1_000, 0, &swapped).expect_err("swapped lock");
    assert!(
        script.contains("VerifyError") || script.contains("input "),
        "{script}"
    );
    let ninth = equal_inputs(&redeem, &witness, 9, 1_000, 0, &honest).expect_err("nine inputs");
    assert!(ninth.contains("2 to 8"), "{ninth}");
    let ctor = json!([bytes_arg(&lock_a), bytes_arg(&lock_b)]);
    let payout = vec![plan_output(1_000, "51"), plan_output(1_000, "00")];
    let closed = crate::covenant_exec::covenant_exec(&crate::covenant_exec::CovenantExecRequest {
        joined_sighash: None,
        source: Some(TRIO_SOURCE.to_string()),
        entry: Some("match".into()),
        constructor_args: Some(ctor.clone()),
        script_hex: None,
        proof_hex: None,
        extra_inputs: Some(true),
        inputs: Some(vec![
            extra_leg(1_000, &witness, None),
            extra_leg(1_000, &witness, None),
        ]),
        amount_pair: None,
        witness_hex: Some(witness.clone()),
        input_amount: Some(1_000),
        lock_time: None,
        tx_version: Some(0),
        pubkey_hex: None,
        signature_hex: None,
        outpoint_hex: None,
        node_url: None,
        covenant_id: None,
        outputs: Some(payout.clone()),
    });
    assert_route_open(&closed, true);
    assert_eq!(closed["inputCount"], 3);
    assert_eq!(closed["outputCount"], 2);
    let short = crate::covenant_exec::covenant_exec(&crate::covenant_exec::CovenantExecRequest {
        joined_sighash: None,
        source: Some(TRIO_SOURCE.to_string()),
        entry: Some("match".into()),
        constructor_args: Some(ctor.clone()),
        script_hex: None,
        proof_hex: None,
        extra_inputs: Some(true),
        inputs: Some(vec![extra_leg(1_000, &witness, None)]),
        amount_pair: None,
        witness_hex: Some(witness.clone()),
        input_amount: Some(1_000),
        lock_time: None,
        tx_version: Some(0),
        pubkey_hex: None,
        signature_hex: None,
        outpoint_hex: None,
        node_url: None,
        covenant_id: None,
        outputs: Some(payout.clone()),
    });
    assert_route_open(&short, false);
    let unequal = crate::covenant_exec::covenant_exec(&crate::covenant_exec::CovenantExecRequest {
        joined_sighash: None,
        source: Some(TRIO_SOURCE.to_string()),
        entry: Some("match".into()),
        constructor_args: Some(ctor),
        script_hex: None,
        proof_hex: None,
        extra_inputs: Some(true),
        inputs: Some(vec![
            extra_leg(1_000, &witness, None),
            extra_leg(999, &witness, None),
        ]),
        amount_pair: None,
        witness_hex: Some(witness),
        input_amount: Some(1_000),
        lock_time: None,
        tx_version: Some(0),
        pubkey_hex: None,
        signature_hex: None,
        outpoint_hex: None,
        node_url: None,
        covenant_id: None,
        outputs: Some(payout),
    });
    assert_route_open(&unequal, false);
    let contract = crate::contract_abi::stable_contract(
        "silverscript",
        "Trio",
        &hex::decode(&redeem).unwrap(),
        &abi,
        None,
    );
    assert!(contract.get("exec_verified").is_none());
}

fn stake_source(count: usize) -> String {
    let mut body = format!(
        "pragma silverscript ^0.1.0;\n\ncontract Stake{count}(byte[] lockA, byte[] lockB) {{\n    entry match() {{\n        require(tx.inputs.length == {count});\n"
    );
    for index in 1..count {
        let prev = index - 1;
        body.push_str(&format!(
            "        require(tx.inputs[{prev}].value == tx.inputs[{index}].value);\n"
        ));
    }
    for index in 0..count {
        body.push_str(&format!(
            "        byte[32] id{index} = OpInputCovenantId({index});\n"
        ));
    }
    for index in 1..count {
        let prev = index - 1;
        body.push_str(&format!("        require(id{prev} == id{index});\n"));
    }
    body.push_str(
        "        require(tx.outputs.length == 2);\n        require(tx.outputs[0].value == tx.inputs[0].value);\n        require(tx.outputs[1].value == tx.inputs[0].value);\n        require(tx.outputs[0].scriptPubKey == lockA);\n        require(tx.outputs[1].scriptPubKey == lockB);\n    }\n}\n",
    );
    body
}

#[test]
fn four_through_eight_equal_inputs_pay_the_same_two_outputs() {
    require_tools();
    let lock_a = spk_bytes(&[0x51]);
    let lock_b = spk_bytes(&[0x00]);
    let honest = [
        Out {
            amount: 1_000,
            redeem_hex: "51".into(),
        },
        Out {
            amount: 1_000,
            redeem_hex: "00".into(),
        },
    ];
    let swapped = [
        Out {
            amount: 1_000,
            redeem_hex: "00".into(),
        },
        Out {
            amount: 1_000,
            redeem_hex: "51".into(),
        },
    ];
    for count in 4..=8 {
        let name = format!("Stake{count}");
        let source = stake_source(count);
        let (redeem, abi) = compile(&source, json!([bytes_arg(&lock_a), bytes_arg(&lock_b)]));
        let bytes = redeem.len() / 2;
        assert!(bytes <= 520, "{name} redeem is {bytes} bytes");
        let witness = tag_push(&abi, &name, "match");
        equal_inputs(&redeem, &witness, count as u8, 1_000, 0, &honest)
            .unwrap_or_else(|err| panic!("{name} rejected an even stake: {err}"));
        let short = equal_inputs(&redeem, &witness, count as u8, 1_000, 1, &honest)
            .expect_err("last value");
        assert!(
            short.contains("VerifyError") || short.contains("input "),
            "{name} last value: {short}"
        );
        let fewer = equal_inputs(&redeem, &witness, (count as u8) - 1, 1_000, 0, &honest)
            .expect_err("fewer inputs");
        assert!(
            fewer.contains("VerifyError") || fewer.contains("input "),
            "{name} fewer inputs: {fewer}"
        );
        if count == 4 || count == 8 {
            let other = equal_inputs(&redeem, &witness, count as u8, 1_000, 2, &honest)
                .expect_err("last covenant id");
            assert!(
                other.contains("VerifyError") || other.contains("input "),
                "{name} covenant id: {other}"
            );
            let script = equal_inputs(&redeem, &witness, count as u8, 1_000, 0, &swapped)
                .expect_err("swapped lock");
            assert!(
                script.contains("VerifyError") || script.contains("input "),
                "{name} swapped lock: {script}"
            );
        }
        let contract = crate::contract_abi::stable_contract(
            "silverscript",
            &name,
            &hex::decode(&redeem).unwrap(),
            &abi,
            None,
        );
        assert!(contract.get("exec_verified").is_none(), "{name}");
        assert_eq!(contract["entries"][0]["name"], "match");
    }
    let source4 = stake_source(4);
    let (_redeem4, abi4) = compile(&source4, json!([bytes_arg(&lock_a), bytes_arg(&lock_b)]));
    let witness4 = tag_push(&abi4, "Stake4", "match");
    let closed = crate::covenant_exec::covenant_exec(&crate::covenant_exec::CovenantExecRequest {
        joined_sighash: None,
        source: Some(source4),
        entry: Some("match".into()),
        constructor_args: Some(json!([bytes_arg(&lock_a), bytes_arg(&lock_b)])),
        script_hex: None,
        proof_hex: None,
        extra_inputs: Some(true),
        inputs: Some(vec![
            extra_leg(1_000, &witness4, None),
            extra_leg(1_000, &witness4, None),
            extra_leg(1_000, &witness4, None),
        ]),
        amount_pair: None,
        witness_hex: Some(witness4.clone()),
        input_amount: Some(1_000),
        lock_time: None,
        tx_version: Some(0),
        pubkey_hex: None,
        signature_hex: None,
        outpoint_hex: None,
        node_url: None,
        covenant_id: None,
        outputs: Some(vec![plan_output(1_000, "51"), plan_output(1_000, "00")]),
    });
    assert_route_open(&closed, true);
    assert_eq!(closed["inputCount"], 4);
}

#[test]
fn two_covenants_settle_only_when_each_names_the_other_id() {
    require_tools();
    let left_id = [7u8; 32];
    let right_id = [8u8; 32];
    let (left_redeem, left_abi) = compile(LEFT_SOURCE, json!([bytes_arg(&right_id)]));
    let (right_redeem, right_abi) = compile(RIGHT_SOURCE, json!([bytes_arg(&left_id)]));
    assert_ne!(left_redeem, right_redeem);
    let left_witness = tag_push(&left_abi, "Left", "settle");
    let right_witness = tag_push(&right_abi, "Right", "settle");
    let honest = [Out {
        amount: 1_000,
        redeem_hex: "51".into(),
    }];
    let legs = [
        (
            left_redeem.as_str(),
            left_witness.as_str(),
            1_000u64,
            left_id,
        ),
        (
            right_redeem.as_str(),
            right_witness.as_str(),
            1_000u64,
            right_id,
        ),
    ];
    joined_inputs(&legs, &honest).expect("two covenants");
    let mut uneven = legs;
    uneven[1].2 = 999;
    let short = joined_inputs(&uneven, &honest).expect_err("uneven stake");
    assert!(
        short.contains("VerifyError") || short.contains("input "),
        "{short}"
    );
    let low = [Out {
        amount: 900,
        redeem_hex: "51".into(),
    }];
    let amount = joined_inputs(&legs, &low).expect_err("output amount");
    assert!(
        amount.contains("VerifyError") || amount.contains("input "),
        "{amount}"
    );
    let (wrong_redeem, wrong_abi) = compile(LEFT_SOURCE, json!([bytes_arg(&[9u8; 32])]));
    let wrong_witness = tag_push(&wrong_abi, "Left", "settle");
    let wrong = [
        (
            wrong_redeem.as_str(),
            wrong_witness.as_str(),
            1_000u64,
            left_id,
        ),
        (
            right_redeem.as_str(),
            right_witness.as_str(),
            1_000u64,
            right_id,
        ),
    ];
    let partner = joined_inputs(&wrong, &honest).expect_err("wrong partner");
    assert!(
        partner.contains("VerifyError") || partner.contains("input "),
        "{partner}"
    );
    let alone = spend(&left_redeem, &left_witness, 1_000, &honest).expect_err("one covenant");
    assert!(alone.contains("VerifyError"), "{alone}");
    let mut both = left_abi.clone();
    both["contracts"]["Right"] = right_abi["contracts"]["Right"].clone();
    let refused = crate::contract_abi::stable_contract(
        "silverscript",
        "Left",
        &hex::decode(&left_redeem).unwrap(),
        &both,
        None,
    );
    assert_eq!(refused["refused"], "more than one contract");
    let left_contract = crate::contract_abi::stable_contract(
        "silverscript",
        "Left",
        &hex::decode(&left_redeem).unwrap(),
        &left_abi,
        None,
    );
    let right_contract = crate::contract_abi::stable_contract(
        "silverscript",
        "Right",
        &hex::decode(&right_redeem).unwrap(),
        &right_abi,
        None,
    );
    assert!(left_contract.get("exec_verified").is_none());
    assert!(right_contract.get("exec_verified").is_none());
    assert_eq!(left_contract["entries"].as_array().unwrap().len(), 1);
    assert_eq!(right_contract["entries"].as_array().unwrap().len(), 1);
    let closed = crate::covenant_exec::covenant_exec(&crate::covenant_exec::CovenantExecRequest {
        joined_sighash: None,
        source: Some(LEFT_SOURCE.to_string()),
        entry: Some("settle".into()),
        constructor_args: Some(json!([bytes_arg(&right_id)])),
        script_hex: None,
        proof_hex: None,
        extra_inputs: Some(true),
        inputs: Some(vec![extra_leg_redeem(
            1_000,
            &right_redeem,
            &right_witness,
            Some(&hex_of(&right_id)),
        )]),
        amount_pair: None,
        witness_hex: Some(left_witness),
        input_amount: Some(1_000),
        lock_time: None,
        tx_version: Some(0),
        pubkey_hex: None,
        signature_hex: None,
        outpoint_hex: None,
        node_url: None,
        covenant_id: Some(hex_of(&left_id)),
        outputs: Some(vec![plan_output(1_000, "51")]),
    });
    assert_route_open(&closed, true);
    assert_eq!(closed["inputCount"], 2);
}

fn sim_id(mark: u8) -> [u8; 32] {
    let mut id = [7u8; 32];
    id[0] = mark;
    id
}

fn seat_source(count: usize, index: usize) -> String {
    let next = (index + 1) % count;
    let mut body = format!(
        "pragma silverscript ^0.1.0;\n\ncontract Seat{index}(byte[32] partner) {{\n    entry settle() {{\n        require(tx.inputs.length == {count});\n"
    );
    for slot in 1..count {
        let prev = slot - 1;
        body.push_str(&format!(
            "        require(tx.inputs[{prev}].value == tx.inputs[{slot}].value);\n"
        ));
    }
    body.push_str(&format!(
        "        byte[32] other = OpInputCovenantId({next});\n        require(other == partner);\n        require(tx.outputs.length == 1);\n        require(tx.outputs[0].value == tx.inputs[0].value);\n    }}\n}}\n"
    ));
    body
}

#[test]
fn three_through_eight_covenants_settle_only_as_a_full_ring() {
    require_tools();
    let honest = [Out {
        amount: 1_000,
        redeem_hex: "51".into(),
    }];
    for count in 3..=8 {
        let mut seats = Vec::with_capacity(count);
        for index in 0..count {
            let id = sim_id(7 + index as u8);
            let next = sim_id(7 + ((index + 1) % count) as u8);
            let source = seat_source(count, index);
            let (redeem, abi) = compile(&source, json!([bytes_arg(&next)]));
            let bytes = redeem.len() / 2;
            assert!(bytes <= 520, "seat {index} of {count} is {bytes} bytes");
            let witness = tag_push(&abi, &format!("Seat{index}"), "settle");
            let contract = crate::contract_abi::stable_contract(
                "silverscript",
                &format!("Seat{index}"),
                &hex::decode(&redeem).unwrap(),
                &abi,
                None,
            );
            assert!(contract.get("exec_verified").is_none());
            assert_eq!(contract["entries"].as_array().unwrap().len(), 1);
            seats.push((redeem, witness, id));
        }
        let mut seen = std::collections::BTreeSet::new();
        for (redeem, _, _) in &seats {
            assert!(seen.insert(redeem.clone()), "duplicate redeem in {count}");
        }
        let legs = seats
            .iter()
            .map(|(redeem, witness, id)| (redeem.as_str(), witness.as_str(), 1_000u64, *id))
            .collect::<Vec<_>>();
        joined_inputs(&legs, &honest)
            .unwrap_or_else(|err| panic!("{count} rejected the ring: {err}"));
        let mut uneven = legs.clone();
        let last = count - 1;
        uneven[last].2 = 999;
        let short = joined_inputs(&uneven, &honest).expect_err("uneven stake");
        assert!(
            short.contains("VerifyError") || short.contains("input "),
            "{count} uneven: {short}"
        );
        let fewer = &legs[..count - 1];
        let dropped = joined_inputs(fewer, &honest).expect_err("dropped seat");
        assert!(
            dropped.contains("VerifyError") || dropped.contains("input "),
            "{count} dropped: {dropped}"
        );
        if count == 3 || count == 8 {
            let low = [Out {
                amount: 900,
                redeem_hex: "51".into(),
            }];
            let amount = joined_inputs(&legs, &low).expect_err("output amount");
            assert!(
                amount.contains("VerifyError") || amount.contains("input "),
                "{count} output: {amount}"
            );
            let (wrong_redeem, wrong_abi) =
                compile(&seat_source(count, 0), json!([bytes_arg(&sim_id(1))]));
            let wrong_witness = tag_push(&wrong_abi, "Seat0", "settle");
            let mut wrong = legs.clone();
            wrong[0].0 = wrong_redeem.as_str();
            wrong[0].1 = wrong_witness.as_str();
            let partner = joined_inputs(&wrong, &honest).expect_err("wrong partner");
            assert!(
                partner.contains("VerifyError") || partner.contains("input "),
                "{count} partner: {partner}"
            );
        }
    }
    let (first, first_abi) = compile(&seat_source(3, 0), json!([bytes_arg(&sim_id(8))]));
    let (_second, second_abi) = compile(&seat_source(3, 1), json!([bytes_arg(&sim_id(9))]));
    let mut both = first_abi.clone();
    both["contracts"]["Seat1"] = second_abi["contracts"]["Seat1"].clone();
    let refused = crate::contract_abi::stable_contract(
        "silverscript",
        "Seat0",
        &hex::decode(&first).unwrap(),
        &both,
        None,
    );
    assert_eq!(refused["refused"], "more than one contract");
    let mut ring = Vec::new();
    for index in 0..3 {
        let next = sim_id(8 + ((index + 1) % 3) as u8);
        let source = seat_source(3, index);
        let (redeem, abi) = compile(&source, json!([bytes_arg(&next)]));
        let witness = tag_push(&abi, &format!("Seat{index}"), "settle");
        ring.push((source, redeem, witness, sim_id(8 + index as u8)));
    }
    let closed = crate::covenant_exec::covenant_exec(&crate::covenant_exec::CovenantExecRequest {
        joined_sighash: None,
        source: Some(ring[0].0.clone()),
        entry: Some("settle".into()),
        constructor_args: Some(json!([bytes_arg(&sim_id(9))])),
        script_hex: None,
        proof_hex: None,
        extra_inputs: Some(true),
        inputs: Some(vec![
            extra_leg_redeem(1_000, &ring[1].1, &ring[1].2, Some(&hex_of(&ring[1].3))),
            extra_leg_redeem(1_000, &ring[2].1, &ring[2].2, Some(&hex_of(&ring[2].3))),
        ]),
        amount_pair: None,
        witness_hex: Some(ring[0].2.clone()),
        input_amount: Some(1_000),
        lock_time: None,
        tx_version: Some(0),
        pubkey_hex: None,
        signature_hex: None,
        outpoint_hex: None,
        node_url: None,
        covenant_id: Some(hex_of(&ring[0].3)),
        outputs: Some(vec![plan_output(1_000, "51")]),
    });
    assert_route_open(&closed, true);
    assert_eq!(closed["inputCount"], 3);
}

fn portion_source(count: usize, index: usize) -> String {
    let next = (index + 1) % count;
    let parts = count * (count + 1) / 2;
    let mut body = format!(
        "pragma silverscript ^0.1.0;\n\ncontract Portion{index}(byte[32] partner) {{\n    entry settle() {{\n        require(tx.inputs.length == {count});\n"
    );
    for slot in 1..count {
        let prev = slot - 1;
        body.push_str(&format!(
            "        require(tx.inputs[{prev}].value == tx.inputs[{slot}].value);\n"
        ));
    }
    body.push_str(&format!("        require(tx.outputs.length == {count});\n"));
    for slot in 0..count {
        let weight = slot + 1;
        body.push_str(&format!(
            "        require(tx.outputs[{slot}].value * {parts} == (tx.inputs[0].value * {count}) * {weight});\n"
        ));
    }
    body.push_str(&format!(
        "        byte[32] other = OpInputCovenantId({next});\n        require(other == partner);\n    }}\n}}\n"
    ));
    body
}

fn portion_outputs(count: usize) -> Vec<Out> {
    (0..count)
        .map(|slot| Out {
            amount: (count * (slot + 1)) as u64,
            redeem_hex: format!("{:02x}", 0x51 + slot),
        })
        .collect()
}

#[test]
fn two_through_eight_covenants_pay_proportional_outputs() {
    require_tools();
    for count in 2..=8 {
        let parts = count * (count + 1) / 2;
        let input = parts as u64;
        let outputs = portion_outputs(count);
        let total: u64 = outputs.iter().map(|row| row.amount).sum();
        assert_eq!(
            total,
            input * count as u64,
            "{count} outputs do not meet the inputs"
        );
        let mut seats = Vec::with_capacity(count);
        for index in 0..count {
            let id = sim_id(7 + index as u8);
            let next = sim_id(7 + ((index + 1) % count) as u8);
            let source = portion_source(count, index);
            let (redeem, abi) = compile(&source, json!([bytes_arg(&next)]));
            let bytes = redeem.len() / 2;
            assert!(bytes <= 520, "portion {index} of {count} is {bytes} bytes");
            let witness = tag_push(&abi, &format!("Portion{index}"), "settle");
            let contract = crate::contract_abi::stable_contract(
                "silverscript",
                &format!("Portion{index}"),
                &hex::decode(&redeem).unwrap(),
                &abi,
                None,
            );
            assert!(contract.get("exec_verified").is_none());
            assert_eq!(contract["entries"].as_array().unwrap().len(), 1);
            seats.push((redeem, witness, id));
        }
        let mut seen = std::collections::BTreeSet::new();
        for (redeem, _, _) in &seats {
            assert!(seen.insert(redeem.clone()), "duplicate redeem in {count}");
        }
        let legs = seats
            .iter()
            .map(|(redeem, witness, id)| (redeem.as_str(), witness.as_str(), input, *id))
            .collect::<Vec<_>>();
        joined_inputs(&legs, &outputs)
            .unwrap_or_else(|err| panic!("{count} rejected the split: {err}"));
        let flat = input;
        let equal = (0..count)
            .map(|slot| Out {
                amount: flat,
                redeem_hex: format!("{:02x}", 0x51 + slot),
            })
            .collect::<Vec<_>>();
        let same = joined_inputs(&legs, &equal).expect_err("equal outputs");
        assert!(
            same.contains("VerifyError") || same.contains("input "),
            "{count} equal: {same}"
        );
        let mut low = portion_outputs(count);
        low[0].amount -= 1;
        let short = joined_inputs(&legs, &low).expect_err("short first output");
        assert!(
            short.contains("VerifyError") || short.contains("input "),
            "{count} short: {short}"
        );
        if count == 2 {
            let dropped = joined_inputs(&legs[..1], &outputs).expect_err("one covenant");
            assert!(dropped.contains("2 to 8"), "{dropped}");
        } else {
            let fewer = &legs[..count - 1];
            let dropped = joined_inputs(fewer, &outputs).expect_err("dropped covenant");
            assert!(
                dropped.contains("VerifyError") || dropped.contains("input "),
                "{count} dropped: {dropped}"
            );
        }
        if count == 2 || count == 8 {
            let (wrong_redeem, wrong_abi) =
                compile(&portion_source(count, 0), json!([bytes_arg(&sim_id(1))]));
            let wrong_witness = tag_push(&wrong_abi, "Portion0", "settle");
            let mut wrong = legs.clone();
            wrong[0].0 = wrong_redeem.as_str();
            wrong[0].1 = wrong_witness.as_str();
            let partner = joined_inputs(&wrong, &outputs).expect_err("wrong partner");
            assert!(
                partner.contains("VerifyError") || partner.contains("input "),
                "{count} partner: {partner}"
            );
        }
    }
    let (first, first_abi) = compile(&portion_source(2, 0), json!([bytes_arg(&sim_id(8))]));
    let (_second, second_abi) = compile(&portion_source(2, 1), json!([bytes_arg(&sim_id(7))]));
    let mut both = first_abi.clone();
    both["contracts"]["Portion1"] = second_abi["contracts"]["Portion1"].clone();
    let refused = crate::contract_abi::stable_contract(
        "silverscript",
        "Portion0",
        &hex::decode(&first).unwrap(),
        &both,
        None,
    );
    assert_eq!(refused["refused"], "more than one contract");
    let mut split = Vec::new();
    for index in 0..2 {
        let next = sim_id(8 + ((index + 1) % 2) as u8);
        let source = portion_source(2, index);
        let (redeem, abi) = compile(&source, json!([bytes_arg(&next)]));
        let witness = tag_push(&abi, &format!("Portion{index}"), "settle");
        split.push((source, redeem, witness, sim_id(8 + index as u8)));
    }
    let closed = crate::covenant_exec::covenant_exec(&crate::covenant_exec::CovenantExecRequest {
        joined_sighash: None,
        source: Some(split[0].0.clone()),
        entry: Some("settle".into()),
        constructor_args: Some(json!([bytes_arg(&sim_id(9))])),
        script_hex: None,
        proof_hex: None,
        extra_inputs: Some(true),
        inputs: Some(vec![extra_leg_redeem(
            3,
            &split[1].1,
            &split[1].2,
            Some(&hex_of(&split[1].3)),
        )]),
        amount_pair: None,
        witness_hex: Some(split[0].2.clone()),
        input_amount: Some(3),
        lock_time: None,
        tx_version: Some(0),
        pubkey_hex: None,
        signature_hex: None,
        outpoint_hex: None,
        node_url: None,
        covenant_id: Some(hex_of(&split[0].3)),
        outputs: Some(vec![plan_output(2, "51"), plan_output(4, "52")]),
    });
    assert_route_open(&closed, true);
    assert_eq!(closed["inputCount"], 2);
    assert_eq!(closed["outputCount"], 2);
}
