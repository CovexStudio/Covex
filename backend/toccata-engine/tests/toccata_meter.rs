use covex_toccata_engine::{execute_replay, measured_replay, post_toccata_flags};
use kaspa_txscript::{pay_to_script_hash_script, pay_to_script_hash_signature_script_with_flags};
use std::io::Write;
use std::process::{Command, Output, Stdio};

// Independent fixture in the backend replay_blob field order.
fn replay(script: &[u8], witness: &[u8], sigops: u8, inputs: u16, outputs: u16) -> Vec<u8> {
    record(script, witness, sigops, inputs, outputs, 0, 0)
}

fn record(
    script: &[u8],
    witness: &[u8],
    sigops: u8,
    inputs: u16,
    outputs: u16,
    input_version: u16,
    output_version: u16,
) -> Vec<u8> {
    let mut blob = vec![0; 10]; // v0, lock time zero
    let field = |buf: &mut Vec<u8>, bytes: &[u8]| {
        buf.extend((bytes.len() as u32).to_le_bytes());
        buf.extend(bytes);
    };
    field(&mut blob, b"covex-p2sh-spend");
    blob.extend(inputs.to_le_bytes());
    for i in 0..inputs {
        blob.extend([0x3c; 32]);
        blob.extend(u32::from(i).to_le_bytes());
        blob.extend(0u64.to_le_bytes());
        blob.push(sigops);
        field(&mut blob, witness);
        blob.extend(10_000_000u64.to_le_bytes());
        blob.extend(input_version.to_le_bytes());
        field(&mut blob, script);
        blob.extend(1u64.to_le_bytes());
        blob.push(0);
    }
    blob.extend(outputs.to_le_bytes());
    for _ in 0..outputs {
        blob.extend(1_000_000u64.to_le_bytes());
        blob.extend(output_version.to_le_bytes());
        field(&mut blob, &[0x51]);
    }
    blob.extend(0u16.to_le_bytes());
    blob
}

fn meter(blob: &[u8], args: &[&str]) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_toccata-meter"))
        .env_clear()
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    if let Err(e) = child.stdin.take().unwrap().write_all(blob) {
        assert_eq!(e.kind(), std::io::ErrorKind::BrokenPipe);
    }
    let output = child.wait_with_output().unwrap();
    assert!(output.stderr.is_empty());
    output
}

fn refused(blob: &[u8]) {
    assert!(measured_replay(blob).is_err());
    let output = meter(blob, &[]);
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
}

fn accepted(blob: &[u8], allowance: u64) -> u64 {
    execute_replay(blob).unwrap();
    let result = measured_replay(blob).unwrap();
    assert_eq!(result.allowed_script_units, allowance);
    assert!(result.used_script_units > 0 && result.used_script_units <= allowance);
    assert_eq!(result.used_sig_ops, 0);
    let response = meter(blob, &[]);
    assert!(response.status.success());
    let mut expected = result.used_script_units.to_le_bytes().to_vec();
    expected.extend(allowance.to_le_bytes());
    expected.push(0);
    assert_eq!(response.stdout, expected);
    result.used_script_units
}

#[test]
fn reports_actual_p2sh_execution_and_preserves_input_allowance() {
    // OP_TRUE. A higher declared allowance does not create observed sigops.
    let redeem = [0x51];
    let spk = pay_to_script_hash_script(&redeem);
    let unlock = pay_to_script_hash_signature_script_with_flags(
        redeem.to_vec(),
        Vec::new(),
        post_toccata_flags(),
    )
    .unwrap();
    let free = replay(spk.script(), &unlock, 0, 1, 1);
    let paid = replay(spk.script(), &unlock, 1, 1, 1);
    assert_eq!(accepted(&free, 9_999), 35);
    assert_eq!(accepted(&paid, 109_999), 35);
    refused(&replay(spk.script(), &[1, 0], 1, 1, 1));
}

#[test]
fn refuses_out_of_budget_and_false_execution_without_reporting_partial_costs() {
    let mut push = vec![0x4d, 0x88, 0x13];
    push.extend([0x11; 5000]);
    use kaspa_txscript::opcodes::codes::{OpBlake2b, OpDrop, OpTrue};
    let script = [OpBlake2b, OpDrop, OpTrue];
    assert!(accepted(&replay(&script, &push, 1, 1, 1), 109_999) > 9_999);
    let exhausted = replay(&script, &push, 0, 1, 1);
    assert!(execute_replay(&exhausted).is_err());
    refused(&exhausted);
    refused(&replay(&[0x00], &[], 1, 1, 1));
}

#[test]
fn metering_rejects_non_preview_shapes_without_restricting_general_replay() {
    for (inputs, outputs) in [(2, 1), (1, 2)] {
        let multi = replay(&[0x51], &[], 1, inputs, outputs);
        execute_replay(&multi).unwrap();
        refused(&multi);
    }
    let mut wrong_index = replay(&[0x51], &[], 1, 1, 1);
    let end = wrong_index.len();
    wrong_index[end - 2] = 1;
    refused(&wrong_index);
    let mut wrong_version = replay(&[0x51], &[], 1, 1, 1);
    wrong_version[0] = 1;
    refused(&wrong_version);
}

#[test]
fn accepts_only_one_bounded_binary_stdin_record_without_arguments() {
    let blob = replay(&[0x51], &[], 1, 1, 1);
    let extra_arg = meter(&blob, &["unexpected"]);
    assert!(!extra_arg.status.success());
    assert!(extra_arg.stdout.is_empty());
    for length in 0..blob.len() {
        assert!(measured_replay(&blob[..length]).is_err());
    }
    refused(&[]);
    refused(&blob[..blob.len() - 1]);
    let mut trailing = blob;
    trailing.push(0);
    refused(&trailing);
    refused(&vec![0; 512 * 1024 + 1]);
}

#[test]
fn rejects_unknown_script_versions_that_cannot_prove_execution() {
    // The consensus engine deliberately skips an unknown script version.
    // Preview must never present that acceptance as a measured run.
    let skipped = record(&[0x00], &[], 1, 1, 1, 1, 0);
    execute_replay(&skipped).unwrap();
    refused(&skipped);
    refused(&record(&[0x51], &[], 1, 1, 1, 0, 1));
}
