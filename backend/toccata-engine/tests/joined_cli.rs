//! Unsigned v0 compatibility vectors. Exercise the binary so a missing
//! command cannot pass through a library-only test.
use kaspa_txscript::opcodes::codes::*;
use std::fmt::Write;
use std::process::Command;

fn check(args: &[String], refusal: Option<&str>) {
    let output = Command::new(env!("CARGO_BIN_EXE_toccata-exec"))
        .args(args)
        .output()
        .unwrap();
    let error = String::from_utf8_lossy(&output.stderr);
    assert!(output.stdout.is_empty());
    assert_eq!(
        output.status.code(),
        Some(i32::from(refusal.is_some())),
        "{error}"
    );
    if let Some(reason) = refusal {
        assert!(error.starts_with(reason), "{error}");
    } else {
        assert!(error.is_empty(), "{error}");
    }
}

fn hex(bytes: &[u8]) -> String {
    let mut text = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        write!(text, "{byte:02x}").unwrap();
    }
    text
}

fn equal(script: &[u8], fault: u8) -> Vec<String> {
    let one = hex(&1u64.to_le_bytes());
    vec![
        "equal-inputs".into(),
        hex(script),
        "51".into(),
        "03".into(),
        one.clone(),
        hex(&[fault]),
        one,
        "51".into(),
    ]
}

#[test]
fn equal_faults_change_only_the_last_utxo_and_the_script_decides() {
    let value = [OpDrop, OpTxInputIndex, OpTxInputAmount, Op1, OpEqual];
    let id = [
        OpDrop,
        OpTxInputIndex,
        OpInputCovenantId,
        Op0,
        OpInputCovenantId,
        OpEqual,
    ];
    for fault in 0..=2 {
        check(
            &equal(&value, fault),
            (fault == 1).then_some("input 2: EvalFalse"),
        );
        check(
            &equal(&id, fault),
            (fault == 2).then_some("input 2: EvalFalse"),
        );
    }
}

fn joined(n: u8) -> Vec<String> {
    let mut args = vec!["joined-inputs".into(), hex(&[n])];
    for i in 0..n {
        let id = [32 + i; 32];
        // Bind this witness to its own amount and ID. Check the matching
        // output and ensure input zero authorizes every output in the group.
        let mut redeem = vec![
            OpTxInputIndex,
            OpTxInputAmount,
            OpEqualVerify,
            OpTxInputIndex,
            OpInputCovenantId,
            OpData32,
        ];
        redeem.extend(id);
        redeem.extend([
            OpEqualVerify,
            OpTxInputIndex,
            OpTxInputAmount,
            OpTxInputIndex,
            OpTxOutputAmount,
            OpEqualVerify,
            OpTxInputIndex,
            OpOutputAuthorizingInput,
            Op0,
            OpEqualVerify,
            OpTxInputIndex,
            OpOutputCovenantId,
            Op0,
            OpInputCovenantId,
            OpEqual,
        ]);
        args.extend([
            hex(&redeem),
            hex(&[Op1 + i]),
            hex(&(1 + u64::from(i)).to_le_bytes()),
            hex(&id),
        ]);
    }
    for i in 0..n {
        args.extend([hex(&(1 + u64::from(i)).to_le_bytes()), "51".into()]);
    }
    args
}

#[test]
fn joined_checks_each_leg_in_one_shared_transaction() {
    for n in 2..=8 {
        check(&joined(n), None);
    }
    for index in 0..8 {
        let mut args = joined(8);
        args[3 + index * 4] = "00".into();
        check(&args, Some(&format!("input {index}: ")));
    }
    // Swap witnesses, stakes, IDs or output amounts between the two seats.
    for (a, b) in [(3, 7), (4, 8), (5, 9), (10, 12)] {
        let mut args = joined(2);
        args.swap(a, b);
        check(&args, Some("input 0: "));
    }
}

#[test]
fn multi_input_bounds_and_malformed_fields_are_refused() {
    for n in [1, 9] {
        check(&joined(n), Some("this local check runs 2 to 8 inputs"));
    }
    let mut args = joined(2);
    args.truncate(10);
    check(&args, Some("this local check runs 1 to 8 outputs"));
    let mut args = joined(8);
    args.extend([hex(&1u64.to_le_bytes()), "51".into()]);
    check(&args, Some("this local check runs 1 to 8 outputs"));
    for (field, value, reason) in [
        (2, "", "each redeem"),
        (3, "", "each redeem"),
        (4, "0000000000000000", "each stake"),
        (4, "ff", "each input"),
        (5, "ff", "each input"),
        (10, "ff", "each output"),
        (11, "", "each output"),
    ] {
        let mut args = joined(2);
        args[field] = value.into();
        check(&args, Some(reason));
    }
    check(&equal(&[OpDrop, Op1], 3), Some("the fault byte"));
}
