//! Synthetic fields only. These tests never create a signature or contact a node.
use std::io::Write;
use std::process::{Command, Output, Stdio};

fn run(mode: &str, args: &[String], data: &[u8]) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_toccata-joined"))
        .arg(mode)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(data).unwrap();
    child.wait_with_output().unwrap()
}

fn accepted(output: Output) -> String {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(output.stderr.is_empty());
    String::from_utf8(output.stdout).unwrap()
}

fn refused(output: Output) -> String {
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
    String::from_utf8(output.stderr).unwrap()
}

fn le(value: u64) -> String {
    format!("{:016x}", value.swap_bytes())
}

fn fields(count: u8, time: u64, witness: &str) -> Vec<String> {
    let mut args = vec![format!("{count:02x}"), le(time)];
    for i in 0..count {
        args.extend([
            "7551".into(), // DROP TRUE
            witness.into(),
            le(1000 + u64::from(i)),
            format!("{:02x}", 7 + i).repeat(32),
        ]);
    }
    args.extend([le(1000), "51".into()]);
    args
}

fn frame(args: &[String], count: u8) -> Vec<u8> {
    let mut fields = args.to_vec();
    fields.insert(
        2 + 4 * usize::from(count),
        format!("{:02x}", (args.len() - 2 - 4 * usize::from(count)) / 2),
    );
    format!("{}\n", fields.join("\n")).into_bytes()
}

#[test]
fn ordered_native_hashes_match_the_retained_unsigned_fixture() {
    // Normal public CLI results from two synthetic legs under the retained
    // helper. These values are test vectors only, never runtime approval pins.
    let cases = [
        (
            0,
            concat!(
                "a3697f1d1f23c060a8f120d031154e322d98be57b0556788a27baf71857593da\n",
                "a9572689e95c425850c4f9fc4c0cb83c6cd74720656367998c4c62c9f033c852\n"
            ),
        ),
        (
            500_000_001_000,
            concat!(
                "aaeef9aea74ee4d0480628e07d88c2d8d953d059dea90840076ef68822830a49\n",
                "1055d4864e91105b55363ccd22a27be67360580660ddb467c2cba9c5e24deb44\n"
            ),
        ),
    ];
    for (time, expected) in cases {
        let args = fields(2, time, "");
        assert_eq!(accepted(run("joined-sighash", &args, &[])), expected);
        assert_eq!(
            accepted(run("joined-sighash-stdin", &[], &frame(&args, 2))),
            expected
        );
        refused(run("joined-spend-stdin", &[], &frame(&args, 2)));
    }
}

#[test]
fn every_input_executes_with_the_requested_lock_and_shared_outputs() {
    for n in 2..=8 {
        let mut args = fields(n, 1, "51");
        for i in 1..n {
            args.extend([le(1000 + u64::from(i)), "51".into()]);
        }
        let last = 2 + 4 * (usize::from(n) - 1);
        args[last] = "b051".into(); // CHECKLOCKTIMEVERIFY TRUE, consuming witness 1
        assert_eq!(accepted(run("joined-spend", &args, &[])), "ok\n");
        assert_eq!(
            accepted(run("joined-spend-stdin", &[], &frame(&args, n))),
            "ok\n"
        );
        let hashes = accepted(run("joined-sighash-stdin", &[], &frame(&args, n)));
        assert_eq!(hashes.lines().count(), usize::from(n));
        assert_eq!(hashes, accepted(run("joined-sighash", &args, &[])));
        args[1] = le(0);
        let reason = format!("input {}: UnsatisfiedLockTime", n - 1);
        assert!(refused(run("joined-spend", &args, &[])).starts_with(&reason));
        assert_eq!(
            refused(run("joined-spend-stdin", &[], &frame(&args, n))),
            format!("{reason}\n")
        );
    }
}

#[test]
fn stdin_requires_complete_counted_fields_and_exact_eof() {
    let mut args = fields(2, 0, "51");
    args.extend([le(999), "51".into()]);
    let good = String::from_utf8(frame(&args, 2)).unwrap();
    let mut rows: Vec<_> = good.strip_suffix('\n').unwrap().split('\n').collect();
    let index = 2 + 4 * 2;
    assert_eq!(rows[index], "02");
    for mode in ["joined-spend-stdin", "joined-sighash-stdin"] {
        accepted(run(mode, &[], good.as_bytes()));
        for invalid in ["", "00", "01", "03", "09", "0200", "gg"] {
            rows[index] = invalid;
            refused(run(mode, &[], format!("{}\n", rows.join("\n")).as_bytes()));
        }
        rows[index] = "02";
        for dropped in 1..=2 {
            // reject a partial pair or a complete missing pair
            let cut = &rows[..rows.len() - dropped];
            refused(run(mode, &[], format!("{}\n", cut.join("\n")).as_bytes()));
        }
        refused(run(mode, &[], good.trim_end().as_bytes()));
        refused(run(mode, &[], format!("{good}\n").as_bytes()));
        refused(run(mode, &[], good.replace('\n', "\r\n").as_bytes()));
        refused(run(mode, &["51".into()], &[]));
    }
}

#[test]
fn bounded_private_errors_never_expose_field_contents_or_partial_hashes() {
    let oversized = vec![b'0'; 2 * 1024 * 1024 + 1];
    let error = refused(run("joined-sighash-stdin", &[], &oversized));
    assert_eq!(error, "joined frame too large\n");
    let mut args = fields(2, 0, "51");
    args[6] = "b051".into();
    // A witness longer than eight bytes produces a native numeric error
    // containing stack data. Diagnostics on the private interface are fixed.
    args[7] = "09010203040506070809".into();
    assert_eq!(
        refused(run("joined-spend-stdin", &[], &frame(&args, 2))),
        "input 1: Rejected\n"
    );
    for (slot, value) in [
        (0, "01"),
        (1, "ff"),
        (2, ""),
        (4, "0000000000000000"),
        (5, "ff"),
        (6, "malformed"),
        (9, "0"),
        (10, "00"),
        (11, ""),
    ] {
        let mut fields = fields(2, 0, "51");
        fields[slot] = value.into();
        let err = refused(run("joined-sighash-stdin", &[], &frame(&fields, 2)));
        assert!(!err.contains("malformed"));
    }
}
