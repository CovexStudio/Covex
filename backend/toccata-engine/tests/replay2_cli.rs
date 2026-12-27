//! Fictional outpoints, no keys. The two sides of the wire format are encoded independently.
use covex_toccata_engine::{execute_replay_v1, REPLAY_V1_LIMIT};
use kaspa_consensus_core::constants::MAX_SOMPI;
use std::{
    io::Write,
    process::{Command, Output, Stdio},
};

const COIN: u64 = 12_345_678;
const FEE: u64 = 4_000;
fn frame(
    coins: &[(u8, u64, u8)],
    out: u64,
    selected: u16,
    bound: bool,
    expensive: bool,
) -> Vec<u8> {
    let mut b = vec![1, 0];
    b.extend([0; 12]);
    b.extend((coins.len() as u16).to_le_bytes());
    for &(id, amount, op) in coins {
        b.extend([id; 32]);
        b.extend(7u32.to_le_bytes());
        b.extend([0; 8]);
        b.extend([0, 1, 1, 0]);
        if expensive {
            b.extend(5003u32.to_le_bytes());
            b.extend([0x4d, 0x88, 0x13]);
            b.extend([0x11; 5000]);
        } else {
            b.extend([0; 4]);
        }
        b.extend(amount.to_le_bytes());
        b.extend([0; 2]);
        if expensive {
            b.extend([3, 0, 0, 0, 0xaa, 0x75, op]);
        } else {
            b.extend([1, 0, 0, 0, op]);
        }
        b.extend(474165565u64.to_le_bytes());
        b.extend([0, bound as u8]);
        if bound {
            b.extend([7; 32]);
        }
    }
    b.extend(1u16.to_le_bytes());
    b.extend(out.to_le_bytes());
    b.extend([0, 0, 1, 0, 0, 0, 0x51, bound as u8]);
    if bound {
        b.extend([0, 0]);
        b.extend([7; 32]);
    }
    b.extend(selected.to_le_bytes());
    b
}
fn probe(data: &[u8], args: &[&str]) -> Output {
    let mut job = Command::new(env!("CARGO_BIN_EXE_toccata-replay2"))
        .args(args)
        .stdin(Stdio::piped())
        .stderr(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    job.stdin.take().unwrap().write_all(data).unwrap();
    job.wait_with_output().unwrap()
}
#[test]
fn exact_cost_and_budget_boundary() {
    let mut v = frame(&[(3, COIN, 0x51)], COIN - FEE, 0, false, true);
    let output = probe(&v, &["replay2-stdin"]);
    assert!(output.status.success());
    assert_eq!(output.stdout, b"script_units_used=10032\n");
    assert!(output.stderr.is_empty());
    v[62] = 0; // 9,999 free script units
    let denial = probe(&v, &["replay2-stdin"]);
    assert!(!denial.status.success() && denial.stdout.is_empty());
    assert_eq!(denial.stderr, b"ExceededCommittedScriptUnits\n");
}
#[test]
fn requires_exact_record_and_stdin_only() {
    let v = frame(&[(3, COIN, 0x51)], COIN - FEE, 0, true, false);
    assert_eq!(execute_replay_v1(&v).unwrap().used_script_units, 0);
    for n in 0..v.len() {
        assert!(execute_replay_v1(&v[..n]).is_err(), "length {n}");
    }
    for (pos, value) in [
        (0, 2),
        (0, 0),
        (14, 0),
        (14, 17),
        (60, 1),
        (61, 0),
        (61, 2),
        (91, 2),
        (92, 2),
        (v.len() - 37, 2),
        (v.len() - 36, 1),
        (v.len() - 3, 5),
        (v.len() - 2, 1),
    ] {
        let mut invalid = v.clone();
        invalid[pos] = value;
        assert!(execute_replay_v1(&invalid).is_err(), "position {pos}");
    }
    let mut extra = v.clone();
    extra.push(0);
    assert!(execute_replay_v1(&extra).is_err());
    assert!(execute_replay_v1(&vec![0; REPLAY_V1_LIMIT + 1]).is_err());
    for args in [
        vec![],
        vec!["replay2", "private-input"],
        vec!["replay2-stdin", "private-input"],
    ] {
        let denial = probe(&[], &args);
        assert!(!denial.status.success() && denial.stdout.is_empty());
        assert_eq!(denial.stderr, b"replay requires a single stdin record\n");
    }
}
#[test]
fn selected_script_has_an_independent_verdict_and_inputs_must_be_distinct() {
    let coins = [(1, COIN, 0x51), (2, COIN, 0x00)];
    let record = |c: &[(u8, u64, u8)], i| frame(c, COIN * 2 - FEE, i, false, false);
    assert!(execute_replay_v1(&record(&coins, 0)).is_ok());
    assert!(execute_replay_v1(&record(&coins, 1)).is_err());
    assert!(execute_replay_v1(&record(&[coins[0]; 2], 0)).is_err());
}
#[test]
fn rejects_future_scripts_and_impossible_sums_before_execution() {
    for (a, b, out) in [
        (0, COIN, 1),
        (1, COIN, 0),
        (1, COIN, COIN + 2),
        (MAX_SOMPI, 1, COIN),
        (u64::MAX, COIN, COIN),
    ] {
        assert!(
            execute_replay_v1(&frame(&[(1, a, 0x51), (2, b, 0x51)], out, 0, false, false)).is_err(),
            "{a} {b} {out}"
        );
    }
    let v = frame(&[(3, MAX_SOMPI, 0x51)], MAX_SOMPI - FEE, 0, false, false);
    assert!(execute_replay_v1(&v).is_ok());
    for pos in [76, v.len() - 10] {
        let mut invalid = v.clone();
        invalid[pos] = 1;
        assert!(
            execute_replay_v1(&invalid).is_err(),
            "unsupported script version at {pos}"
        );
    }
}

fn denied(record: &[u8], category: &str) {
    let output = probe(record, &["replay2-stdin"]);
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
    assert_eq!(output.stderr, format!("{category}\n").as_bytes());
}

#[test]
fn malformed_records_and_pushes_are_not_script_verdicts() {
    let malformed = "replay record is incomplete or unsupported";
    let v = frame(&[(3, COIN, 0x51)], COIN - FEE, 0, true, false);
    denied(&v[..v.len() - 1], malformed);
    for (pos, value) in [(0, 2), (76, 1), (v.len() - 2, 1)] {
        let mut bad = v.clone();
        bad[pos] = value;
        denied(&bad, malformed);
    }
    denied(
        &frame(&[(3, COIN, 0x4c)], COIN - FEE, 0, false, false),
        malformed,
    );
}

#[test]
fn rejection_tags_preserve_no_native_error_payloads() {
    let mut invalid = frame(&[(3, COIN, 0x51)], COIN - FEE, 0, true, false);
    // Mismatched covenant in the output, with a valid authorizing index.
    let id_byte = invalid.len() - 3;
    invalid[id_byte] ^= 1;
    denied(&invalid, "CovenantsError");

    // Empty witness before DROP, then a script ending in false.
    denied(
        &frame(&[(3, COIN, 0x75)], COIN - FEE, 0, false, false),
        "InvalidStackOperation",
    );
    denied(
        &frame(&[(3, COIN, 0)], COIN - FEE, 0, false, false),
        "EvalFalse",
    );
}

#[test]
fn legacy_labs_have_a_distinct_mode_and_reject_mixed_wire_formats() {
    // Drop the budget and two optional flags for a one-input v0 fixture.
    let v1 = frame(&[(3, COIN, 0x51)], COIN - FEE, 0, false, false);
    let mut v0 = v1.clone();
    v0[0] = 0;
    v0.remove(v0.len() - 3);
    v0.remove(92);
    v0.drain(61..64);
    let output = probe(&v0, &["author-v0-stdin"]);
    assert!(output.status.success());
    assert_eq!(output.stdout, b"script_units_used=0\n");
    for (wire, mode) in [(&v1, "author-v0-stdin"), (&v0, "replay2-stdin")] {
        let rejected = probe(wire, &[mode]);
        assert!(!rejected.status.success());
        assert!(rejected.stdout.is_empty());
    }
}
