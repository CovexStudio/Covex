//! Verify the released binary entry point with unsigned synthetic input only.
use std::io::Write;
use std::process::{Command, Output, Stdio};

fn invoke(data: &[u8], args: &[&str]) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_toccata-exec"))
        .env_clear()
        .arg("genesis-deploy")
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(data).unwrap();
    child.wait_with_output().unwrap()
}

#[test]
fn private_genesis_rejects_positional_truncated_and_ambiguous_frames() {
    let mut b = b"GD01".to_vec();
    b.extend_from_slice(&[0; 31]);
    b.push(7);
    b.extend_from_slice(&11u32.to_le_bytes());
    for v in [
        9_007_199_254_741_103u64,
        9_007_199_254_600_000,
        10_000,
        512,
        474_165_565,
    ] {
        b.extend_from_slice(&v.to_le_bytes());
    }
    b.push(0x20);
    b.extend_from_slice(&[0xdb; 32]);
    b.push(0xac);
    b.extend_from_slice(&[1, 0, 0, 0, 0x51, 2, 0, 0, 0, 0xaa, 0xbb, 0]);
    let valid = invoke(&b, &[]);
    assert!(valid.status.success() && valid.stderr.is_empty());
    let json: serde_json::Value = serde_json::from_slice(&valid.stdout).unwrap();
    assert_eq!(
        json,
        serde_json::json!({
            "covenant_id":"dc0f2a7b3e9e30b7db57b5480f1ddaf941aaf6d71991ce7681e39d6c4444c9de",
            "sighash":"ee5d3974f7b945585d66c20944eecb4bb3aa8fc6b7eb678a9da84c671767f5b3",
            "version":1,"submit":false,"submitted":false,"broadcast":false,
            "outputs":2,"payload_len":2,"change_bound":false
        })
    );
    let positional = invoke(&[], &["synthetic-field"]);
    assert!(
        !positional.status.success()
            && positional.stdout.is_empty()
            && positional.stderr.is_empty()
    );
    let mut empty_redeem = b.clone();
    empty_redeem[114] = 0;
    let mut big = b.clone();
    big[114..118].copy_from_slice(&u32::MAX.to_le_bytes());
    let mut flags = b.clone();
    *flags.last_mut().unwrap() = 2;
    for invalid in [
        vec![],
        b[..b.len() - 1].to_vec(),
        [b, vec![0]].concat(),
        empty_redeem,
        big,
        flags,
    ] {
        let output = invoke(&invalid, &[]);
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
        assert_eq!(output.stderr, b"invalid genesis request\n");
    }
}
