//! The backend cannot link rusty-kaspa v2.0.1 (js-sys pin). The post-Toccata
//! engine is the standalone `toccata-exec` binary. Phase 1 tests and
//! `POST /script/exec` both go through `run_toccata_exec`.
//! `COVEX_TOCCATA_PREFLIGHT` is read here and is off when absent. This file
//! does not set it.

pub(crate) mod private_io;
use std::io::Read;
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

/// How long a warm `cargo run` of the oracle is allowed to take, including a
/// cold build of the separate toccata-engine workspace. Past this the child
/// is killed and the caller fails closed.
const ORACLE_TIMEOUT: Duration = Duration::from_secs(180);

pub enum ToccataExecOutcome {
    Finished(Output),
    FailedToStart(String),
    TimedOut,
}

fn toccata_command() -> Command {
    // An explicit binary skips the cargo build. An empty value does not count,
    // so a blank env file still uses the same cargo path the Phase 1 tests use.
    if let Ok(bin) = std::env::var("COVEX_TOCCATA_EXEC") {
        let bin = bin.trim();
        if !bin.is_empty() {
            return Command::new(bin);
        }
    }
    let manifest =
        std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("toccata-engine/Cargo.toml");
    let mut cmd = Command::new("cargo");
    cmd.arg("run")
        .arg("--quiet")
        .arg("--manifest-path")
        .arg(manifest)
        .arg("--bin")
        .arg("toccata-exec")
        .arg("--");
    // The parent `cargo test` holds the lock on its target dir. The oracle
    // build must use a different one. When the parent set CARGO_TARGET_DIR,
    // the sibling `<that>-toccata` directory is the oracle cache.
    if let Ok(parent) = std::env::var("CARGO_TARGET_DIR") {
        cmd.env("CARGO_TARGET_DIR", format!("{parent}-toccata"));
    }
    cmd
}

/// Run `toccata-exec <mode> <hex args...>`. Nothing is broadcast.
pub fn run_toccata_exec(mode: &str, hex_args: &[&str]) -> ToccataExecOutcome {
    run_engine_command(toccata_command(), mode, hex_args)
}

/// The dedicated v0 meter reads the signed transaction on stdin only.
/// It is deployed and reviewed alongside the other native runtimes.
pub fn meter_binary() -> Option<std::path::PathBuf> {
    let path = match std::env::var_os("COVEX_TOCCATA_METER") {
        Some(bin) => std::path::PathBuf::from(bin),
        None => std::path::PathBuf::from(std::env::var_os("COVEX_TOCCATA_EXEC")?)
            .parent()?
            .join("toccata-meter"),
    };
    (path.is_absolute() && path.is_file()).then_some(path)
}

fn installed(key: &str, filename: &str) -> Option<std::path::PathBuf> {
    let path = match std::env::var_os(key) {
        Some(bin) => std::path::PathBuf::from(bin),
        None => std::path::PathBuf::from(std::env::var_os("COVEX_TOCCATA_EXEC")?)
            .parent()?
            .join(filename),
    };
    (path.is_absolute() && path.is_file()).then_some(path)
}

/// Standalone v1 engine built from the same package as the meter.
pub fn replay2_binary() -> Option<std::path::PathBuf> {
    installed("COVEX_TOCCATA_REPLAY2", "toccata-replay2")
}

pub fn joined_binary() -> Option<std::path::PathBuf> {
    installed("COVEX_TOCCATA_JOINED", "toccata-joined")
}

fn verified_usage(bytes: &[u8], budget: u16) -> bool {
    let Some(value) = bytes
        .strip_prefix(b"script_units_used=")
        .and_then(|v| v.strip_suffix(b"\n"))
    else {
        return false;
    };
    if value.is_empty()
        || value.len() > 20
        || !value.iter().all(u8::is_ascii_digit)
        || (value.len() > 1 && value[0] == b'0')
    {
        return false;
    }
    let max = FREE_SCRIPT_UNITS_PER_INPUT + u64::from(budget) * SCRIPT_UNITS_PER_BUDGET_UNIT;
    std::str::from_utf8(value)
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .is_some_and(|cost| cost <= max)
}

pub(crate) async fn replay2_at(
    binary: &std::path::Path,
    wire: &[u8],
    budget: u16,
) -> ToccataExecOutcome {
    let outcome = private_io::invoke(binary, "replay2-stdin", wire).await;
    if let ToccataExecOutcome::Finished(out) = &outcome {
        if out.status.success() {
            if !out.stderr.is_empty() || !verified_usage(&out.stdout, budget) {
                return private_io::unavailable();
            }
        } else {
            let category = out
                .stderr
                .strip_suffix(b"\n")
                .and_then(|b| std::str::from_utf8(b).ok());
            if !out.stdout.is_empty() || !category.is_some_and(crate::scenario::verified_replay_tag)
            {
                return private_io::unavailable();
            }
        }
    }
    outcome
}

pub(crate) async fn run_replay2_exec(wire: &[u8], budget: u16) -> ToccataExecOutcome {
    match replay2_binary() {
        Some(bin) => replay2_at(&bin, wire, budget).await,
        None => private_io::unavailable(),
    }
}

fn joined_frame(args: &[&str]) -> Option<(usize, Vec<u8>)> {
    let count = args.first()?;
    if count.len() != 2 {
        return None;
    }
    let n = usize::from(u8::from_str_radix(count, 16).ok()?);
    if !(2..=8).contains(&n) {
        return None;
    }
    let split = 2 + 4 * n;
    let tail = args.len().checked_sub(split)?;
    if !(2..=16).contains(&tail) || tail % 2 != 0 {
        return None;
    }
    let mut size = 3usize;
    for field in args {
        size = size.checked_add(field.len() + 1)?;
        if size > private_io::MAX_FRAME
            || field.len() % 2 != 0
            || !field.bytes().all(|c| c.is_ascii_hexdigit())
        {
            return None;
        }
    }
    let mut wire = Vec::with_capacity(size);
    for (i, field) in args.iter().enumerate() {
        if i == split {
            wire.extend_from_slice(format!("{:02x}\n", tail / 2).as_bytes());
        }
        wire.extend_from_slice(field.as_bytes());
        wire.push(b'\n');
    }
    Some((n, wire))
}

fn joined_reply(mode: &str, n: usize, stdout: &[u8]) -> bool {
    match mode {
        "joined-spend" => stdout == b"ok\n",
        "joined-sighash" => {
            (2..=8).contains(&n)
                && stdout.len() == 65 * n
                && stdout.chunks_exact(65).all(|row| {
                    row[64] == b'\n'
                        && row[..64]
                            .iter()
                            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(c))
                })
        }
        _ => false,
    }
}

pub fn run_joined_exec(mode: &str, args: &[&str]) -> ToccataExecOutcome {
    let command = match mode {
        "joined-sighash" => "joined-sighash-stdin",
        "joined-spend" => "joined-spend-stdin",
        _ => return private_io::unavailable(),
    };
    let (Some(bin), Some((n, wire))) = (joined_binary(), joined_frame(args)) else {
        return private_io::unavailable();
    };
    let mut result = private_io::run(&bin, command, &wire);
    if let ToccataExecOutcome::Finished(out) = &mut result {
        if out.status.success() {
            if !out.stderr.is_empty() || !joined_reply(mode, n, &out.stdout) {
                return private_io::unavailable();
            }
        } else {
            // Only a known script rejection from the framed interface is a
            // verdict. Never surface process diagnostics or request values.
            let known = (0..n).any(|i| {
                [
                    "EvalFalse",
                    "VerifyError",
                    "UnsatisfiedLockTime",
                    "Rejected",
                ]
                .iter()
                .any(|tag| out.stderr == format!("input {i}: {tag}\n").as_bytes())
            });
            if !known || !out.stdout.is_empty() {
                return private_io::unavailable();
            }
        }
    }
    result
}

fn run_engine_command(mut cmd: Command, mode: &str, hex_args: &[&str]) -> ToccataExecOutcome {
    cmd.arg(mode);
    for arg in hex_args {
        cmd.arg(*arg);
    }
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) => return ToccataExecOutcome::FailedToStart(e.to_string()),
    };
    let deadline = Instant::now() + ORACLE_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let mut stdout = Vec::new();
                let mut stderr = Vec::new();
                if let Some(mut out) = child.stdout.take() {
                    let _ = out.read_to_end(&mut stdout);
                }
                if let Some(mut err) = child.stderr.take() {
                    let _ = err.read_to_end(&mut stderr);
                }
                return ToccataExecOutcome::Finished(Output {
                    status,
                    stdout,
                    stderr,
                });
            }
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return ToccataExecOutcome::TimedOut;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(40)),
            Err(e) => return ToccataExecOutcome::FailedToStart(e.to_string()),
        }
    }
}

/// Witness shape `toccata-exec` requires, checked before the process starts.
/// `None` means the arguments are acceptable. A length of `None` inside a mode
/// is "any even-length hex" (a preimage or a raw satisfier).
pub fn exec_arg_error(mode: &str, args: &[String]) -> Option<&'static str> {
    let spec: &[Option<usize>] = match mode {
        "singlesig" => &[Some(32)],
        "hashlock" => &[Some(32), None],
        "timelock" => &[Some(32), Some(8)],
        "csv" => &[Some(32), Some(8)],
        "htlc" => &[Some(32), Some(8), Some(1), None],
        "channel" => &[Some(32), Some(32), Some(8), Some(1)],
        "deadman" => &[Some(32), Some(8), Some(1)],
        "binary" => &[Some(32), Some(8), Some(1), None],
        "keep" => &[Some(32), Some(8), Some(1)],
        "whitelist" => &[Some(32), Some(8), Some(32), Some(1)],
        "pari-settle" => &[Some(1), None, None, None],
        "pari-refund" => &[Some(32), Some(8), Some(8), Some(8), Some(32)],
        "winner" => &[None, Some(8), Some(32), Some(1)],
        "escrow" => &[Some(32), Some(8), Some(8), Some(32), Some(1), Some(1)],
        "p2sh" => &[None],
        "standalone" => &[],
        _ => return Some("unknown mode"),
    };
    if args.len() != spec.len() {
        return Some("wrong number of witness arguments for this mode");
    }
    for (arg, want) in args.iter().zip(spec.iter()) {
        if arg.len() > 200_000 {
            return Some("witness argument is too large");
        }
        if arg.len() % 2 != 0 || !arg.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Some("witness arguments must be even-length hex");
        }
        if let Some(n) = want {
            if arg.len() != n * 2 {
                return Some("witness argument has the wrong length");
            }
        }
    }
    None
}

/// Report from the generic satisfier. An unrecognized redeem can be simulated.
/// The flags below stay false: an engine accept is not a spend and not a deploy.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg(test)]
pub struct UnrecognizedSim {
    pub recognized: bool,
    pub deploy_unlock: bool,
    pub spend_authorized: bool,
    pub engine_accepted: Option<bool>,
    pub report: String,
}

#[cfg(test)]
fn unrecognized_report(
    recognized: bool,
    engine_accepted: Option<bool>,
    report: String,
) -> UnrecognizedSim {
    UnrecognizedSim {
        recognized,
        deploy_unlock: false,
        spend_authorized: false,
        engine_accepted,
        report,
    }
}

/// Simulate one witness against a redeem the decompiler does not know.
/// A known template is not simulated. A missing oracle is not an accept.
#[cfg(test)]
pub fn simulate_unrecognized(redeem: &[u8], satisfier: &[u8]) -> UnrecognizedSim {
    let decoded = crate::decompiler::decompile(redeem);
    if decoded.matched {
        return unrecognized_report(
            true,
            None,
            format!(
                "This redeem matches a known template ({}). The generic simulation does not run it, does not authorize a spend, and does not open a deploy.",
                decoded.kind
            ),
        );
    }
    let redeem_hex = hex::encode(redeem);
    let sat_hex = hex::encode(satisfier);
    match run_toccata_exec("p2sh", &[&redeem_hex, &sat_hex]) {
        ToccataExecOutcome::Finished(out) if out.status.success() => unrecognized_report(
            false,
            Some(true),
            "toccata-exec accepted this unrecognized redeem with the supplied witness. This is a report of that simulation. It is not a spend authorization and it does not open a deploy. The simulation uses the p2sh harness, not a production transaction.".to_string(),
        ),
        ToccataExecOutcome::Finished(out) => {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            unrecognized_report(
                false,
                Some(false),
                format!(
                    "toccata-exec rejected this unrecognized redeem: {err}. This is not a spend and it does not open a deploy."
                ),
            )
        }
        ToccataExecOutcome::FailedToStart(e) => unrecognized_report(
            false,
            None,
            format!(
                "toccata-exec did not finish ({e}). The simulation has no result. That is not an accept, not a spend, and not a deploy."
            ),
        ),
        ToccataExecOutcome::TimedOut => unrecognized_report(
            false,
            None,
            "toccata-exec did not finish (oracle timed out). The simulation has no result. That is not an accept, not a spend, and not a deploy.".to_string(),
        ),
    }
}

#[cfg(test)]
fn cat_redeem(expected: &[u8]) -> Vec<u8> {
    // Op10, Op11, OpCat, a direct push of `expected`, OpEqual.
    // Op10 and Op11 are the canonical pushes of the bytes 0x0a and 0x0b.
    assert!(expected.len() <= 75);
    let mut script = vec![0x5a, 0x5b, 0x7e, expected.len() as u8];
    script.extend_from_slice(expected);
    script.push(0x87);
    script
}

#[cfg(test)]
fn hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0xf) as usize] as char);
    }
    out
}

#[cfg(test)]
fn oracle(mode: &str, script: &[u8], extras: &[&[u8]]) -> Output {
    let script_hex = hex(script);
    let extra_hex: Vec<String> = extras.iter().copied().map(hex).collect();
    let mut args = Vec::with_capacity(1 + extra_hex.len());
    args.push(script_hex.as_str());
    for extra in &extra_hex {
        args.push(extra.as_str());
    }
    match run_toccata_exec(mode, &args) {
        ToccataExecOutcome::Finished(out) => out,
        ToccataExecOutcome::FailedToStart(e) => panic!("oracle binary failed to start: {e}"),
        ToccataExecOutcome::TimedOut => panic!("oracle timed out"),
    }
}

#[test]
fn unrecognized_redeem_simulation_reports_on_v2_oracle() {
    let accept = simulate_unrecognized(&[0x51], &[]);
    assert!(!accept.recognized);
    assert!(!accept.deploy_unlock);
    assert!(!accept.spend_authorized);
    assert_eq!(accept.engine_accepted, Some(true), "{}", accept.report);
    assert!(accept.report.contains("not a spend authorization"));
    assert!(accept.report.contains("does not open a deploy"));

    let reject = simulate_unrecognized(&[0x00], &[]);
    assert!(!reject.recognized);
    assert!(!reject.deploy_unlock);
    assert!(!reject.spend_authorized);
    assert_eq!(reject.engine_accepted, Some(false), "{}", reject.report);
    assert!(reject.report.contains("not a spend"));

    let known = crate::covenant_builder::redeem_singlesig(&[0x11u8; 32]).unwrap();
    let skipped = simulate_unrecognized(&known, &[]);
    assert!(skipped.recognized);
    assert!(skipped.engine_accepted.is_none());
    assert!(!skipped.deploy_unlock);
    assert!(!skipped.spend_authorized);
    assert!(skipped.report.contains("does not authorize a spend"));
    assert!(skipped.report.contains("does not open a deploy"));
}

/// Production-marker singlesig. Outpoint id byte 14. The redeem key and the
/// signer are separate so a wrong key can be attached to the owner redeem.
#[cfg(test)]
fn production_marker_singlesig(
    owner_seed: u8,
    signer_seed: u8,
) -> kaspa_consensus_core::tx::SignableTransaction {
    use kaspa_consensus_core::subnets::SubnetworkId;
    use kaspa_consensus_core::tx::{
        SignableTransaction, Transaction, TransactionInput, TransactionOutpoint, TransactionOutput,
        UtxoEntry,
    };
    const INPUT: u64 = 100_000_000;
    let owner_secret = [owner_seed.max(1); 32];
    let signer_secret = [signer_seed.max(1); 32];
    let owner = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &owner_secret).unwrap();
    let signer =
        secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &signer_secret).unwrap();
    let xonly = owner.x_only_public_key().0.serialize();
    let redeem = crate::covenant_builder::redeem_singlesig(&xonly).unwrap();
    let lock = crate::covenant_builder::p2sh_script_pubkey(&redeem);
    let tx = Transaction::new_non_finalized(
        0,
        vec![TransactionInput {
            previous_outpoint: TransactionOutpoint {
                transaction_id: kaspa_hashes::Hash::from_bytes([14u8; 32]),
                index: 0,
            },
            signature_script: vec![],
            sequence: 0,
            sig_op_count: 1,
        }],
        vec![TransactionOutput {
            value: INPUT - 10_000_000,
            script_public_key: crate::covenant_builder::p2sh_script_pubkey(&redeem),
        }],
        0,
        SubnetworkId::from_bytes([0u8; 20]),
        0,
        crate::covenant_builder::SPEND_MARKER_PAYLOAD.to_vec(),
    );
    let unsigned = SignableTransaction::with_entries(
        tx,
        vec![UtxoEntry {
            amount: INPUT,
            script_public_key: lock,
            block_daa_score: 1,
            is_coinbase: false,
        }],
    );
    let sig =
        crate::covenant_builder::build_p2sh_signature_script(&unsigned, 0, &signer, &redeem, &[])
            .unwrap();
    let mut signed = unsigned;
    signed.tx.inputs[0].signature_script = sig;
    signed.tx.finalize();
    signed
}

#[test]
fn preflight_signed_spend_on_v2_oracle() {
    let _guard = preflight_env_guard();
    assert!(!preflight_enabled());
    let honest = production_marker_singlesig(11, 11);
    assert!(matches!(preflight_signed_spend(&honest, 0), Preflight::Off));
    assert!(spend_broadcast_block(&Preflight::Off).is_none());
    assert!(spend_broadcast_block(&Preflight::Accepted).is_none());
    match preflight_from_outcome(ToccataExecOutcome::FailedToStart("missing oracle".into())) {
        Preflight::Unavailable(err) => assert!(err.contains("missing oracle")),
        other => panic!("a missing oracle must not be an accept: {other:?}"),
    }
    assert!(matches!(
        preflight_from_outcome(ToccataExecOutcome::TimedOut),
        Preflight::Unavailable(_)
    ));

    for value in ["1", "true", "yes", "on", "TRUE", " On ", " 1 "] {
        std::env::set_var("COVEX_TOCCATA_PREFLIGHT", value);
        assert!(preflight_enabled(), "{value} must enable the preflight");
    }
    for value in ["", "0", "false", "no", "off", "2", "enabled"] {
        std::env::set_var("COVEX_TOCCATA_PREFLIGHT", value);
        assert!(!preflight_enabled(), "{value} must leave the preflight off");
    }

    std::env::set_var("COVEX_TOCCATA_PREFLIGHT", "1");
    match preflight_signed_spend(&honest, 0) {
        Preflight::Accepted => {}
        other => panic!(
            "production marker singlesig must be accepted when the preflight is on: {other:?}"
        ),
    }
    let wrong = production_marker_singlesig(11, 99);
    match preflight_signed_spend(&wrong, 0) {
        Preflight::Rejected(err) => {
            let blocked = spend_broadcast_block(&Preflight::Rejected(err)).unwrap();
            assert!(blocked.contains("was not broadcast"));
        }
        other => panic!("the wrong key must be rejected, not accepted: {other:?}"),
    }
    match preflight_signed_spend(&honest, 5) {
        Preflight::Unavailable(err) => assert!(!err.is_empty()),
        other => panic!("a bad execute index must not be an accept: {other:?}"),
    }

    std::env::remove_var("COVEX_TOCCATA_PREFLIGHT");
    assert!(matches!(preflight_signed_spend(&honest, 0), Preflight::Off));
}

/// An unsigned prepare plan is not a spend. Flag off does not start the oracle.
/// Flag on may run the script alone and still cannot verify a signature.
#[test]
fn phase54_unsigned_prepare_oracle_is_not_a_spend() {
    let _guard = preflight_env_guard();
    assert!(!preflight_enabled());
    let off = unsigned_prepare_oracle_blocking("00");
    assert!(!off.signed);
    assert!(!off.broadcast);
    assert!(!off.exec_verified);
    assert_eq!(off.preflight, "off");
    assert_eq!(off.oracle_simulate, "not checked");
    assert!(!off.oracle_simulate.contains("exec-verified"));

    std::env::set_var("COVEX_TOCCATA_PREFLIGHT", "1");
    let on = unsigned_prepare_oracle_blocking("00");
    assert!(!on.signed);
    assert!(!on.broadcast);
    assert!(!on.exec_verified);
    assert_eq!(on.preflight, "on");
    assert!(
        on.oracle_simulate == "standalone accept. Not a signed spend."
            || on.oracle_simulate == "standalone reject. Not a signed spend."
            || on.oracle_simulate == "oracle unavailable",
        "unexpected oracle label: {}",
        on.oracle_simulate
    );
    assert!(!on.oracle_simulate.contains("exec-verified"));
    std::env::remove_var("COVEX_TOCCATA_PREFLIGHT");
    let again = unsigned_prepare_oracle_blocking("00");
    assert_eq!(again.preflight, "off");
    assert_eq!(again.oracle_simulate, "not checked");
}

/// A corrupted production-marker signature script is not an accept.
/// Flag off stays Off. Flag on is Rejected. Neither path broadcasts.
#[test]
fn phase54_malformed_witness_preflight_never_accepts() {
    let _guard = preflight_env_guard();
    assert!(!preflight_enabled());
    let honest = production_marker_singlesig(11, 11);
    let original = honest.tx.inputs[0].signature_script.clone();
    assert!(!original.is_empty());

    let mut flipped = original.clone();
    let last = flipped.len() - 1;
    flipped[last] ^= 0xff;
    let mut truncated = original.clone();
    truncated.truncate(original.len() / 2);
    let mut extra = original.clone();
    extra.push(0xa6);
    let broken: [Vec<u8>; 5] = [Vec::new(), vec![0x00], flipped, truncated, extra];

    for sig in &broken {
        let mut tx = production_marker_singlesig(11, 11);
        tx.tx.inputs[0].signature_script = sig.clone();
        match preflight_signed_spend(&tx, 0) {
            Preflight::Off => {}
            other => panic!("flag off must stay Off, not {other:?}"),
        }
        assert!(spend_broadcast_block(&Preflight::Off).is_none());
    }

    std::env::set_var("COVEX_TOCCATA_PREFLIGHT", "1");
    match preflight_signed_spend(&honest, 0) {
        Preflight::Accepted => {}
        other => panic!("uncorrupted marker must still be accepted when the flag is on: {other:?}"),
    }
    for sig in &broken {
        let mut tx = production_marker_singlesig(11, 11);
        tx.tx.inputs[0].signature_script = sig.clone();
        match preflight_signed_spend(&tx, 0) {
            Preflight::Rejected(err) => {
                assert!(!err.is_empty());
                let blocked = spend_broadcast_block(&Preflight::Rejected(err.clone())).unwrap();
                assert!(blocked.contains("was not broadcast"));
                assert!(blocked.contains("rejected"));
            }
            other => panic!("malformed witness must be Rejected, not {other:?}"),
        }
    }
    std::env::remove_var("COVEX_TOCCATA_PREFLIGHT");
    assert!(matches!(preflight_signed_spend(&honest, 0), Preflight::Off));
}

#[test]
fn backend_invokes_v2_oracle_for_op_cat_p2sh() {
    let ok = oracle("p2sh", &cat_redeem(&[0x0a, 0x0b]), &[]);
    assert!(
        ok.status.success(),
        "OpCat spend rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&ok.stderr)
    );
    let bad = oracle("p2sh", &cat_redeem(&[0x0a, 0x0c]), &[]);
    assert!(!bad.status.success(), "mismatched OpCat must fail");
}

#[test]
fn builder_singlesig_spends_on_v2_oracle() {
    // Same test secret shape as covenant_builder's test_keypair(11): 32 copies of the seed.
    let secret = [11u8; 32];
    let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &secret).unwrap();
    let xonly = kp.x_only_public_key().0.serialize();
    let redeem = crate::covenant_builder::redeem_singlesig(&xonly).expect("singlesig redeem");
    let ok = oracle("singlesig", &redeem, &[&secret]);
    assert!(
        ok.status.success(),
        "builder singlesig rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&ok.stderr)
    );
    let wrong = [99u8; 32];
    let bad = oracle("singlesig", &redeem, &[&wrong]);
    assert!(
        !bad.status.success(),
        "wrong key must not spend the builder singlesig"
    );
}

#[test]
fn builder_hashlock_spends_on_v2_oracle() {
    let secret = [22u8; 32];
    let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &secret).unwrap();
    let xonly = kp.x_only_public_key().0.serialize();
    let preimage = b"covex-secret-preimage-v1".as_slice();
    let hash = crate::covenant_builder::blake2b256(preimage);
    let redeem = crate::covenant_builder::redeem_hashlock(&hash, &xonly).expect("hashlock redeem");
    let ok = oracle("hashlock", &redeem, &[&secret, preimage]);
    assert!(
        ok.status.success(),
        "builder hashlock rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&ok.stderr)
    );
    let bad_preimage = oracle("hashlock", &redeem, &[&secret, b"wrong-preimage"]);
    assert!(
        !bad_preimage.status.success(),
        "wrong preimage must not spend the builder hashlock"
    );
    let wrong = [98u8; 32];
    let bad_key = oracle("hashlock", &redeem, &[&wrong, preimage]);
    assert!(
        !bad_key.status.success(),
        "wrong key must not spend the builder hashlock"
    );
}

#[test]
fn builder_timelock_spends_on_v2_oracle() {
    let secret = [55u8; 32];
    let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &secret).unwrap();
    let xonly = kp.x_only_public_key().0.serialize();
    let lock_daa = 1_000_000u64;
    let redeem =
        crate::covenant_builder::redeem_timelock(lock_daa, &xonly).expect("timelock redeem");
    let lock_bytes = lock_daa.to_le_bytes();
    let ok = oracle("timelock", &redeem, &[&secret, &lock_bytes]);
    assert!(
        ok.status.success(),
        "builder timelock rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&ok.stderr)
    );
    let early = (lock_daa - 1).to_le_bytes();
    let too_soon = oracle("timelock", &redeem, &[&secret, &early]);
    assert!(
        !too_soon.status.success(),
        "a lock time before the script must not spend"
    );
    let wrong = [99u8; 32];
    let bad_key = oracle("timelock", &redeem, &[&wrong, &lock_bytes]);
    assert!(
        !bad_key.status.success(),
        "wrong key must not spend the builder timelock"
    );
}

#[test]
fn builder_relative_timelock_spends_on_v2_oracle() {
    let secret = [95u8; 32];
    let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &secret).unwrap();
    let xonly = kp.x_only_public_key().0.serialize();
    let min_seq = 100u64;
    let redeem =
        crate::covenant_builder::redeem_relative_timelock(min_seq, &xonly).expect("csv redeem");
    let seq_bytes = min_seq.to_le_bytes();
    let ok = oracle("csv", &redeem, &[&secret, &seq_bytes]);
    assert!(
        ok.status.success(),
        "builder relative timelock rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&ok.stderr)
    );
    let early = (min_seq - 1).to_le_bytes();
    let too_soon = oracle("csv", &redeem, &[&secret, &early]);
    assert!(
        !too_soon.status.success(),
        "a sequence one below the script must not spend"
    );
    let wrong = [96u8; 32];
    let bad_key = oracle("csv", &redeem, &[&wrong, &seq_bytes]);
    assert!(
        !bad_key.status.success(),
        "wrong key must not spend the builder relative timelock"
    );
}

#[test]
fn builder_htlc_spends_on_v2_oracle() {
    let receiver = [71u8; 32];
    let sender = [72u8; 32];
    let rkp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &receiver).unwrap();
    let skp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &sender).unwrap();
    let rpk = rkp.x_only_public_key().0.serialize();
    let spk = skp.x_only_public_key().0.serialize();
    let preimage = b"atomic-swap-secret".as_slice();
    let hash = crate::covenant_builder::blake2b256(preimage);
    let lock_daa = 2_000_000u64;
    let redeem =
        crate::covenant_builder::redeem_htlc(&hash, &rpk, lock_daa, &spk).expect("htlc redeem");
    let lock_bytes = lock_daa.to_le_bytes();
    let zero_lock = 0u64.to_le_bytes();
    let claim = [1u8];
    let refund = [0u8];
    let ok = oracle("htlc", &redeem, &[&receiver, &zero_lock, &claim, preimage]);
    assert!(
        ok.status.success(),
        "builder htlc claim rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&ok.stderr)
    );
    let bad_preimage = oracle("htlc", &redeem, &[&receiver, &zero_lock, &claim, b"wrong"]);
    assert!(
        !bad_preimage.status.success(),
        "wrong preimage must not spend the builder htlc"
    );
    let refunded = oracle("htlc", &redeem, &[&sender, &lock_bytes, &refund, b""]);
    assert!(
        refunded.status.success(),
        "builder htlc refund rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&refunded.stderr)
    );
    let early = (lock_daa - 1).to_le_bytes();
    let too_soon = oracle("htlc", &redeem, &[&sender, &early, &refund, b""]);
    assert!(
        !too_soon.status.success(),
        "a refund before the lock must not spend"
    );
}

#[test]
fn builder_channel_spends_on_v2_oracle() {
    let p1 = [71u8; 32];
    let p2 = [72u8; 32];
    let kp1 = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &p1).unwrap();
    let kp2 = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &p2).unwrap();
    let p1x = kp1.x_only_public_key().0.serialize();
    let p2x = kp2.x_only_public_key().0.serialize();
    let lock_daa = 5_000u64;
    let redeem =
        crate::covenant_builder::redeem_channel(&p1x, &p2x, lock_daa).expect("channel redeem");
    let lock_bytes = lock_daa.to_le_bytes();
    let zero_lock = 0u64.to_le_bytes();
    let close = [1u8];
    let timeout = [0u8];
    let ok = oracle("channel", &redeem, &[&p1, &p2, &zero_lock, &close]);
    assert!(
        ok.status.success(),
        "builder channel close rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&ok.stderr)
    );
    let wrong = [99u8; 32];
    let bad_cosigner = oracle("channel", &redeem, &[&p1, &wrong, &zero_lock, &close]);
    assert!(
        !bad_cosigner.status.success(),
        "a cooperative close with the wrong second key must not spend"
    );
    let early = oracle("channel", &redeem, &[&p1, &p2, &zero_lock, &timeout]);
    assert!(
        !early.status.success(),
        "a refund before the timeout must not spend"
    );
    let refunded = oracle("channel", &redeem, &[&p1, &p2, &lock_bytes, &timeout]);
    assert!(
        refunded.status.success(),
        "builder channel refund rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&refunded.stderr)
    );
}

#[test]
fn builder_deadman_spends_on_v2_oracle() {
    let owner = [91u8; 32];
    let heir = [92u8; 32];
    let okp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &owner).unwrap();
    let hkp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &heir).unwrap();
    let ox = okp.x_only_public_key().0.serialize();
    let hx = hkp.x_only_public_key().0.serialize();
    let lock_daa = 3_000_000u64;
    let redeem =
        crate::covenant_builder::redeem_deadman(&ox, &hx, lock_daa).expect("deadman redeem");
    let lock_bytes = lock_daa.to_le_bytes();
    let zero_lock = 0u64.to_le_bytes();
    let live = [1u8];
    let inherit = [0u8];
    let ok = oracle("deadman", &redeem, &[&owner, &zero_lock, &live]);
    assert!(
        ok.status.success(),
        "builder deadman owner path rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&ok.stderr)
    );
    let heir_now = oracle("deadman", &redeem, &[&heir, &zero_lock, &live]);
    assert!(
        !heir_now.status.success(),
        "the heir key must not spend the owner branch"
    );
    let claimed = oracle("deadman", &redeem, &[&heir, &lock_bytes, &inherit]);
    assert!(
        claimed.status.success(),
        "builder deadman inheritance rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&claimed.stderr)
    );
    let early = (lock_daa - 1).to_le_bytes();
    let too_soon = oracle("deadman", &redeem, &[&heir, &early, &inherit]);
    assert!(
        !too_soon.status.success(),
        "inheritance before the lock must not spend"
    );
}

#[test]
fn builder_binary_oracle_spends_on_v2_oracle() {
    let winner_a = [81u8; 32];
    let winner_b = [82u8; 32];
    let refund_key = [83u8; 32];
    let akp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &winner_a).unwrap();
    let bkp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &winner_b).unwrap();
    let rkp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &refund_key).unwrap();
    let ax = akp.x_only_public_key().0.serialize();
    let bx = bkp.x_only_public_key().0.serialize();
    let rx = rkp.x_only_public_key().0.serialize();
    let secret_a = b"outcome-A-secret-v1".as_slice();
    let secret_b = b"outcome-B-secret-v1".as_slice();
    let hash_a = crate::covenant_builder::blake2b256(secret_a);
    let hash_b = crate::covenant_builder::blake2b256(secret_b);
    let min_seq = 144u64;
    let redeem = crate::covenant_builder::redeem_binary_oracle_select(
        &hash_a, &ax, &hash_b, &bx, min_seq, &rx,
    )
    .expect("binary redeem");
    let zero = 0u64.to_le_bytes();
    let aged = min_seq.to_le_bytes();
    let branch_a = [1u8];
    let branch_b = [2u8];
    let branch_refund = [0u8];
    let outcome_a = oracle("binary", &redeem, &[&winner_a, &zero, &branch_a, secret_a]);
    assert!(
        outcome_a.status.success(),
        "builder outcome A rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&outcome_a.stderr)
    );
    let outcome_b = oracle("binary", &redeem, &[&winner_b, &zero, &branch_b, secret_b]);
    assert!(
        outcome_b.status.success(),
        "builder outcome B rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&outcome_b.stderr)
    );
    let bad = oracle("binary", &redeem, &[&winner_a, &zero, &branch_a, b"nope"]);
    assert!(
        !bad.status.success(),
        "a bad attestation must not spend outcome A"
    );
    let refunded = oracle(
        "binary",
        &redeem,
        &[&refund_key, &aged, &branch_refund, b""],
    );
    assert!(
        refunded.status.success(),
        "builder binary refund rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&refunded.stderr)
    );
    let early = (min_seq - 1).to_le_bytes();
    let too_soon = oracle(
        "binary",
        &redeem,
        &[&refund_key, &early, &branch_refund, b""],
    );
    assert!(
        !too_soon.status.success(),
        "a refund one sequence below the script must not spend"
    );
}

#[test]
fn builder_keep_spends_on_v2_oracle() {
    let secret = [11u8; 32];
    let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &secret).unwrap();
    let owner = kp.x_only_public_key().0.serialize();
    let fee = crate::continuation::KEEP_FEE_SOMPI;
    let redeem = crate::continuation::redeem_keep(&owner, fee).expect("keep redeem");
    let fee_bytes = fee.to_le_bytes();
    let continuation = [0u8];
    let redirect = [1u8];
    let skim = [2u8];
    let extra = [3u8];
    let ok = oracle("keep", &redeem, &[&secret, &fee_bytes, &continuation]);
    assert!(
        ok.status.success(),
        "builder keep continuation rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&ok.stderr)
    );
    let wrong = [99u8; 32];
    let bad_key = oracle("keep", &redeem, &[&wrong, &fee_bytes, &continuation]);
    assert!(
        !bad_key.status.success(),
        "wrong key must not refresh the lock"
    );
    let stolen = oracle("keep", &redeem, &[&secret, &fee_bytes, &redirect]);
    assert!(
        !stolen.status.success(),
        "a redirect must not refresh the lock: {}",
        String::from_utf8_lossy(&stolen.stderr)
    );
    let skimmed = oracle("keep", &redeem, &[&secret, &fee_bytes, &skim]);
    assert!(
        !skimmed.status.success(),
        "a short output must not refresh the lock"
    );
    let second = oracle("keep", &redeem, &[&secret, &fee_bytes, &extra]);
    assert!(
        !second.status.success(),
        "a second output must not refresh the lock"
    );
}

#[test]
fn builder_whitelist_spends_on_v2_oracle() {
    let secret = [11u8; 32];
    let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &secret).unwrap();
    let owner = kp.x_only_public_key().0.serialize();
    let listed_a = [0x22u8; 32];
    let listed_b = [0x33u8; 32];
    let stranger = [0x44u8; 32];
    let fee = crate::continuation::KEEP_FEE_SOMPI;
    let redeem = crate::continuation::redeem_whitelist(&owner, &[listed_a, listed_b], fee)
        .expect("whitelist redeem");
    let fee_bytes = fee.to_le_bytes();
    let pay = [0u8];
    let skim = [1u8];
    let extra = [2u8];
    let first = oracle(
        "whitelist",
        &redeem,
        &[&secret, &fee_bytes, &listed_a, &pay],
    );
    assert!(
        first.status.success(),
        "builder pay list rejected a listed key: {}",
        String::from_utf8_lossy(&first.stderr)
    );
    let second = oracle(
        "whitelist",
        &redeem,
        &[&secret, &fee_bytes, &listed_b, &pay],
    );
    assert!(
        second.status.success(),
        "builder pay list rejected the other listed key: {}",
        String::from_utf8_lossy(&second.stderr)
    );
    let stolen = oracle(
        "whitelist",
        &redeem,
        &[&secret, &fee_bytes, &stranger, &pay],
    );
    assert!(!stolen.status.success(), "an unlisted key must not be paid");
    let wrong = [99u8; 32];
    let bad_key = oracle("whitelist", &redeem, &[&wrong, &fee_bytes, &listed_a, &pay]);
    assert!(
        !bad_key.status.success(),
        "the wrong owner must not spend a pay list"
    );
    let skimmed = oracle(
        "whitelist",
        &redeem,
        &[&secret, &fee_bytes, &listed_a, &skim],
    );
    assert!(
        !skimmed.status.success(),
        "a short output must not spend a pay list"
    );
    let second_out = oracle(
        "whitelist",
        &redeem,
        &[&secret, &fee_bytes, &listed_a, &extra],
    );
    assert!(
        !second_out.status.success(),
        "a second output must not spend a pay list"
    );
}

#[test]
fn builder_parimutuel_spends_on_v2_oracle() {
    let secret = [11u8; 32];
    let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &secret).unwrap();
    let owner = kp.x_only_public_key().0.serialize();
    let no_key = [0x22u8; 32];
    let fee_pk = [0x55u8; 32];
    let stake = 50_000_000u64;
    let tx_fee = 1_000_000u64;
    let preimage_yes = b"yes-outcome-preimage-v1".as_slice();
    let preimage_no = b"no-outcome-preimage-v1".as_slice();
    let yes = crate::parimutuel_script::Leg {
        xonly: owner,
        stake,
    };
    let no = crate::parimutuel_script::Leg {
        xonly: no_key,
        stake,
    };
    let yes_params = crate::parimutuel_script::ParimutuelParams {
        owner,
        side: 0,
        stake_sompi: stake,
        h_a: crate::covenant_builder::blake2b256(preimage_yes),
        h_b: crate::covenant_builder::blake2b256(preimage_no),
        yes: vec![yes.clone()],
        no: vec![no.clone()],
        fee_bps: 200,
        tx_fee_sompi: tx_fee,
        fee_pk,
        min_sequence: 100,
    };
    let mut no_params = yes_params.clone();
    no_params.owner = no_key;
    no_params.side = 1;
    let yes_redeem =
        crate::parimutuel_script::redeem_parimutuel_bid(&yes_params).expect("yes redeem");
    let no_redeem = crate::parimutuel_script::redeem_parimutuel_bid(&no_params).expect("no redeem");
    let (yes_amounts, fee) = crate::parimutuel_script::payouts(&[yes], stake, 200, tx_fee).unwrap();
    let (no_amounts, no_fee) =
        crate::parimutuel_script::payouts(&[no], stake, 200, tx_fee).unwrap();
    assert_eq!(fee, 2_000_000);
    assert_eq!(no_fee, fee);
    assert_eq!(yes_amounts, vec![97_000_000]);
    assert_eq!(no_amounts, yes_amounts);
    let stakes = {
        let mut raw = Vec::new();
        raw.extend_from_slice(&stake.to_le_bytes());
        raw.extend_from_slice(&stake.to_le_bytes());
        raw
    };
    let yes_outs = output_records(&[(yes_amounts[0], owner), (fee, fee_pk)]);
    let no_outs = output_records(&[(no_amounts[0], no_key), (fee, fee_pk)]);
    let at_yes = [0u8];
    let at_no = [1u8];
    let settled_yes = oracle(
        "pari-settle",
        &yes_redeem,
        &[&at_yes, preimage_yes, &stakes, &yes_outs],
    );
    assert!(
        settled_yes.status.success(),
        "YES settlement rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&settled_yes.stderr)
    );
    let settled_no_ticket = oracle(
        "pari-settle",
        &no_redeem,
        &[&at_no, preimage_yes, &stakes, &yes_outs],
    );
    assert!(
        settled_no_ticket.status.success(),
        "the NO ticket rejected the same YES settlement: {}",
        String::from_utf8_lossy(&settled_no_ticket.stderr)
    );
    let settled_no = oracle(
        "pari-settle",
        &yes_redeem,
        &[&at_yes, preimage_no, &stakes, &no_outs],
    );
    assert!(
        settled_no.status.success(),
        "NO settlement rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&settled_no.stderr)
    );
    let bad_preimage = oracle(
        "pari-settle",
        &yes_redeem,
        &[&at_yes, b"nope", &stakes, &yes_outs],
    );
    assert!(
        !bad_preimage.status.success(),
        "a bad preimage must not settle"
    );
    let mut short_stakes = stakes.clone();
    sub_le64(&mut short_stakes, 8);
    let bad_stake = oracle(
        "pari-settle",
        &yes_redeem,
        &[&at_yes, preimage_yes, &short_stakes, &yes_outs],
    );
    assert!(!bad_stake.status.success(), "a short input must not settle");
    let mut short_out = yes_outs.clone();
    sub_le64(&mut short_out, 0);
    let bad_payout = oracle(
        "pari-settle",
        &yes_redeem,
        &[&at_yes, preimage_yes, &stakes, &short_out],
    );
    assert!(
        !bad_payout.status.success(),
        "a short payout must not settle"
    );
    let sequence = 100u64.to_le_bytes();
    let early = 99u64.to_le_bytes();
    let input_amt = stake.to_le_bytes();
    let refund_amt = (stake - tx_fee).to_le_bytes();
    let refunded = oracle(
        "pari-refund",
        &yes_redeem,
        &[&secret, &sequence, &input_amt, &refund_amt, &owner],
    );
    assert!(
        refunded.status.success(),
        "owner refund rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&refunded.stderr)
    );
    let too_soon = oracle(
        "pari-refund",
        &yes_redeem,
        &[&secret, &early, &input_amt, &refund_amt, &owner],
    );
    assert!(
        !too_soon.status.success(),
        "a refund before the relative lock must not spend"
    );
    let wrong = [99u8; 32];
    let bad_owner = oracle(
        "pari-refund",
        &yes_redeem,
        &[&wrong, &sequence, &input_amt, &refund_amt, &owner],
    );
    assert!(
        !bad_owner.status.success(),
        "the wrong owner must not refund"
    );
}

#[cfg(test)]
fn sub_le64(buf: &mut [u8], at: usize) {
    let mut bytes = [0u8; 8];
    bytes.copy_from_slice(&buf[at..at + 8]);
    let next = u64::from_le_bytes(bytes) - 1;
    buf[at..at + 8].copy_from_slice(&next.to_le_bytes());
}

#[cfg(test)]
#[test]
fn builder_winner_bound_spends_on_v2_oracle() {
    let secret = [11u8; 32];
    let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &secret).unwrap();
    let winner = kp.x_only_public_key().0.serialize();
    let stranger = [0x44u8; 32];
    let fee = 100_000u64;
    let signed = crate::covenant_builder::redeem_winner_takes_all_bound(&winner, fee, true)
        .expect("signed winner redeem");
    let open = crate::covenant_builder::redeem_winner_takes_all_bound(&winner, fee, false)
        .expect("unsigned winner redeem");
    let fee_bytes = fee.to_le_bytes();
    let pay = [0u8];
    let skim = [1u8];
    let extra = [2u8];
    let second = [3u8];
    let none = b"".as_slice();
    let ok = oracle("winner", &signed, &[&secret, &fee_bytes, &winner, &pay]);
    assert!(
        ok.status.success(),
        "signed winner binding rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&ok.stderr)
    );
    let stolen = oracle("winner", &signed, &[&secret, &fee_bytes, &stranger, &pay]);
    assert!(
        !stolen.status.success(),
        "a redirect must not spend the signed binding"
    );
    let skimmed = oracle("winner", &signed, &[&secret, &fee_bytes, &winner, &skim]);
    assert!(
        !skimmed.status.success(),
        "a short output must not spend the signed binding"
    );
    let second_out = oracle("winner", &signed, &[&secret, &fee_bytes, &winner, &extra]);
    assert!(
        !second_out.status.success(),
        "a second output must not spend the signed binding"
    );
    let second_in = oracle("winner", &signed, &[&secret, &fee_bytes, &winner, &second]);
    assert!(
        !second_in.status.success(),
        "a second input must not spend the signed binding"
    );
    let wrong = [99u8; 32];
    let bad_key = oracle("winner", &signed, &[&wrong, &fee_bytes, &winner, &pay]);
    assert!(
        !bad_key.status.success(),
        "the wrong key must not spend the signed binding"
    );
    let open_ok = oracle("winner", &open, &[&none, &fee_bytes, &winner, &pay]);
    assert!(
        open_ok.status.success(),
        "unsigned winner binding rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&open_ok.stderr)
    );
    let open_stolen = oracle("winner", &open, &[&none, &fee_bytes, &stranger, &pay]);
    assert!(
        !open_stolen.status.success(),
        "a redirect must not spend the unsigned binding"
    );
    let open_second = oracle("winner", &open, &[&none, &fee_bytes, &winner, &second]);
    assert!(
        !open_second.status.success(),
        "a second input must not spend the unsigned binding"
    );
}

#[test]
fn builder_escrow_bound_spends_on_v2_oracle() {
    let secret_a = [11u8; 32];
    let party_a = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &secret_a)
        .unwrap()
        .x_only_public_key()
        .0
        .serialize();
    let secret_b = [0x22u8; 32];
    let party_b = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &secret_b)
        .unwrap()
        .x_only_public_key()
        .0
        .serialize();
    let secret_r = [0x33u8; 32];
    let refund_key = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &secret_r)
        .unwrap()
        .x_only_public_key()
        .0
        .serialize();
    let stranger = [0x44u8; 32];
    let fee = 100_000u64;
    let redeem =
        crate::covenant_builder::redeem_escrow_bound(&party_a, &party_b, fee, 100, &refund_key)
            .expect("escrow redeem");
    let fee_bytes = fee.to_le_bytes();
    let now = 0u64.to_le_bytes();
    let aged = 100u64.to_le_bytes();
    let early = 99u64.to_le_bytes();
    let branch_a = [0u8];
    let branch_b = [1u8];
    let branch_refund = [2u8];
    let pay = [0u8];
    let skim = [1u8];
    let extra = [2u8];
    let second = [3u8];
    let paid_a = oracle(
        "escrow",
        &redeem,
        &[&secret_a, &fee_bytes, &now, &party_a, &branch_a, &pay],
    );
    assert!(
        paid_a.status.success(),
        "party A payment rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&paid_a.stderr)
    );
    let stolen_a = oracle(
        "escrow",
        &redeem,
        &[&secret_a, &fee_bytes, &now, &stranger, &branch_a, &pay],
    );
    assert!(
        !stolen_a.status.success(),
        "party A must not redirect the payment"
    );
    let skimmed = oracle(
        "escrow",
        &redeem,
        &[&secret_a, &fee_bytes, &now, &party_a, &branch_a, &skim],
    );
    assert!(
        !skimmed.status.success(),
        "a short output must not pay party A"
    );
    let second_out = oracle(
        "escrow",
        &redeem,
        &[&secret_a, &fee_bytes, &now, &party_a, &branch_a, &extra],
    );
    assert!(
        !second_out.status.success(),
        "a second output must not pay party A"
    );
    let second_in = oracle(
        "escrow",
        &redeem,
        &[&secret_a, &fee_bytes, &now, &party_a, &branch_a, &second],
    );
    assert!(
        !second_in.status.success(),
        "a second input must not pay party A"
    );
    let wrong_arm = oracle(
        "escrow",
        &redeem,
        &[&secret_b, &fee_bytes, &now, &party_a, &branch_a, &pay],
    );
    assert!(
        !wrong_arm.status.success(),
        "party B must not spend party A's arm"
    );
    let paid_b = oracle(
        "escrow",
        &redeem,
        &[&secret_b, &fee_bytes, &now, &party_b, &branch_b, &pay],
    );
    assert!(
        paid_b.status.success(),
        "party B payment rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&paid_b.stderr)
    );
    let stolen_b = oracle(
        "escrow",
        &redeem,
        &[&secret_b, &fee_bytes, &now, &stranger, &branch_b, &pay],
    );
    assert!(
        !stolen_b.status.success(),
        "party B must not redirect the payment"
    );
    let returned = oracle(
        "escrow",
        &redeem,
        &[
            &secret_r,
            &fee_bytes,
            &aged,
            &refund_key,
            &branch_refund,
            &pay,
        ],
    );
    assert!(
        returned.status.success(),
        "funder return rejected by the v2 oracle: {}",
        String::from_utf8_lossy(&returned.stderr)
    );
    let too_soon = oracle(
        "escrow",
        &redeem,
        &[
            &secret_r,
            &fee_bytes,
            &early,
            &refund_key,
            &branch_refund,
            &pay,
        ],
    );
    assert!(
        !too_soon.status.success(),
        "a return before the relative lock must not spend"
    );
    let wrong = [99u8; 32];
    let bad_key = oracle(
        "escrow",
        &redeem,
        &[&wrong, &fee_bytes, &aged, &refund_key, &branch_refund, &pay],
    );
    assert!(
        !bad_key.status.success(),
        "the wrong key must not sign the return"
    );
    let unbound_dest = oracle(
        "escrow",
        &redeem,
        &[
            &secret_r,
            &fee_bytes,
            &aged,
            &stranger,
            &branch_refund,
            &pay,
        ],
    );
    assert!(
        unbound_dest.status.success(),
        "the return arm binds an output the script does not check: {}",
        String::from_utf8_lossy(&unbound_dest.stderr)
    );
    let unbound_amount = oracle(
        "escrow",
        &redeem,
        &[
            &secret_r,
            &fee_bytes,
            &aged,
            &refund_key,
            &branch_refund,
            &skim,
        ],
    );
    assert!(
        unbound_amount.status.success(),
        "the return arm binds an amount the script does not check: {}",
        String::from_utf8_lossy(&unbound_amount.stderr)
    );
}

#[cfg(test)]
fn output_records(rows: &[(u64, [u8; 32])]) -> Vec<u8> {
    let mut raw = Vec::with_capacity(rows.len() * 40);
    for (amount, key) in rows {
        raw.extend_from_slice(&amount.to_le_bytes());
        raw.extend_from_slice(key);
    }
    raw
}

/// Verdict of one input on `toccata-exec replay`. `Unavailable` is not a
/// script rejection: a missing oracle must not look like a failed spend.
#[cfg(test)]
#[derive(Debug)]
pub enum V2Replay {
    Accepted,
    Rejected(String),
    Unavailable(String),
}

fn push_u16(out: &mut Vec<u8>, value: u16) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn push_u32(out: &mut Vec<u8>, value: u32) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn push_u64(out: &mut Vec<u8>, value: u64) {
    out.extend_from_slice(&value.to_le_bytes());
}

/// Encode one populated transaction for `execute_replay`. Outputs are copied
/// without a covenant. The caller chooses which input the oracle executes.
pub fn replay_blob(
    signable: &kaspa_consensus_core::tx::SignableTransaction,
    execute_index: usize,
) -> Result<Vec<u8>, String> {
    let tx = &signable.tx;
    if execute_index >= tx.inputs.len() {
        return Err("execute index is outside the inputs".to_string());
    }
    if tx.inputs.len() != signable.entries.len() {
        return Err("utxo entries do not match the inputs".to_string());
    }
    let mut out = Vec::new();
    push_u16(&mut out, tx.version);
    push_u64(&mut out, tx.lock_time);
    let payload_len =
        u32::try_from(tx.payload.len()).map_err(|_| "payload is too large".to_string())?;
    push_u32(&mut out, payload_len);
    out.extend_from_slice(&tx.payload);
    let input_count = u16::try_from(tx.inputs.len()).map_err(|_| "too many inputs".to_string())?;
    push_u16(&mut out, input_count);
    for (inp, entry) in tx.inputs.iter().zip(signable.entries.iter()) {
        let entry = entry
            .as_ref()
            .ok_or_else(|| "missing utxo entry".to_string())?;
        let txid = inp.previous_outpoint.transaction_id.as_bytes();
        out.extend_from_slice(&txid);
        push_u32(&mut out, inp.previous_outpoint.index);
        push_u64(&mut out, inp.sequence);
        out.push(inp.sig_op_count);
        let sig_len = u32::try_from(inp.signature_script.len())
            .map_err(|_| "signature script is too large".to_string())?;
        push_u32(&mut out, sig_len);
        out.extend_from_slice(&inp.signature_script);
        push_u64(&mut out, entry.amount);
        push_u16(&mut out, entry.script_public_key.version());
        let script = entry.script_public_key.script();
        let spk_len =
            u32::try_from(script.len()).map_err(|_| "locking script is too large".to_string())?;
        push_u32(&mut out, spk_len);
        out.extend_from_slice(script);
        push_u64(&mut out, entry.block_daa_score);
        out.push(u8::from(entry.is_coinbase));
    }
    let output_count =
        u16::try_from(tx.outputs.len()).map_err(|_| "too many outputs".to_string())?;
    push_u16(&mut out, output_count);
    for output in &tx.outputs {
        push_u64(&mut out, output.value);
        push_u16(&mut out, output.script_public_key.version());
        let script = output.script_public_key.script();
        let spk_len =
            u32::try_from(script.len()).map_err(|_| "output script is too large".to_string())?;
        push_u32(&mut out, spk_len);
        out.extend_from_slice(script);
    }
    let index =
        u16::try_from(execute_index).map_err(|_| "execute index does not fit".to_string())?;
    push_u16(&mut out, index);
    Ok(out)
}

/// Absent, empty, and every value other than `1`, `true`, `yes`, and `on`
/// leave the preflight off. This function does not set the variable.
pub fn preflight_enabled() -> bool {
    std::env::var("COVEX_TOCCATA_PREFLIGHT")
        .map(|value| {
            let value = value.trim().to_ascii_lowercase();
            value == "1" || value == "true" || value == "yes" || value == "on"
        })
        .unwrap_or(false)
}

/// Disclosure for an unsigned prepare-spend plan. `exec_verified` stays false.
/// Flag off does not start the oracle. Flag on runs the script alone and that
/// result is not a signed spend and not a broadcast.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnsignedPrepareOracle {
    pub signed: bool,
    pub broadcast: bool,
    pub exec_verified: bool,
    pub preflight: &'static str,
    pub oracle_simulate: String,
}

fn unsigned_prepare_off() -> UnsignedPrepareOracle {
    UnsignedPrepareOracle {
        signed: false,
        broadcast: false,
        exec_verified: false,
        preflight: "off",
        oracle_simulate: "not checked".to_string(),
    }
}

fn unsigned_prepare_unavailable() -> UnsignedPrepareOracle {
    UnsignedPrepareOracle {
        signed: false,
        broadcast: false,
        exec_verified: false,
        preflight: "on",
        oracle_simulate: "oracle unavailable".to_string(),
    }
}

fn standalone_spend_label(outcome: ToccataExecOutcome) -> String {
    match outcome {
        ToccataExecOutcome::Finished(out) if out.status.success() => {
            "standalone accept. Not a signed spend.".to_string()
        }
        ToccataExecOutcome::Finished(_) => "standalone reject. Not a signed spend.".to_string(),
        ToccataExecOutcome::FailedToStart(_) | ToccataExecOutcome::TimedOut => {
            "oracle unavailable".to_string()
        }
    }
}

/// Label an unsigned plan. When the preflight flag is off this does not start
/// the oracle. When the flag is on it runs `standalone` and still reports the
/// plan as unsigned.
pub fn unsigned_prepare_oracle_blocking(script_hex: &str) -> UnsignedPrepareOracle {
    if !preflight_enabled() {
        return unsigned_prepare_off();
    }
    let label = standalone_spend_label(run_toccata_exec("standalone", &[script_hex]));
    UnsignedPrepareOracle {
        signed: false,
        broadcast: false,
        exec_verified: false,
        preflight: "on",
        oracle_simulate: label,
    }
}

/// Same label as `unsigned_prepare_oracle_blocking`, with the oracle process
/// off the async worker. Flag off still does not start that process.
pub async fn unsigned_prepare_oracle(script_hex: &str) -> UnsignedPrepareOracle {
    if !preflight_enabled() {
        return unsigned_prepare_off();
    }
    let owned = script_hex.to_string();
    match tokio::task::spawn_blocking(move || unsigned_prepare_oracle_blocking(&owned)).await {
        Ok(note) => note,
        Err(_) => unsigned_prepare_unavailable(),
    }
}

/// Spend-preflight verdict. `Off` means the oracle was not started.
/// `Unavailable` means it did not return a script verdict. Neither is an accept.
#[derive(Debug)]
pub enum Preflight {
    Off,
    Accepted,
    Rejected(String),
    Unavailable(String),
}

fn preflight_from_outcome(outcome: ToccataExecOutcome) -> Preflight {
    match outcome {
        ToccataExecOutcome::Finished(out) if out.status.success() => Preflight::Accepted,
        ToccataExecOutcome::Finished(out) => {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            // A blob the oracle could not read is not a script rejection.
            if err.starts_with("replay ") || err.starts_with("hex length") {
                Preflight::Unavailable(err)
            } else {
                Preflight::Rejected(err)
            }
        }
        ToccataExecOutcome::FailedToStart(err) => Preflight::Unavailable(err),
        ToccataExecOutcome::TimedOut => Preflight::Unavailable("oracle timed out".to_string()),
    }
}

fn engine_replay_signed_spend(
    signable: &kaspa_consensus_core::tx::SignableTransaction,
    execute_index: usize,
) -> Preflight {
    let blob = match replay_blob(signable, execute_index) {
        Ok(blob) => blob,
        Err(err) => return Preflight::Unavailable(err),
    };
    let encoded = hex::encode(blob);
    preflight_from_outcome(run_toccata_exec("replay", &[&encoded]))
}

/// Replay one signed input when the preflight is on. When it is off, return
/// `Off` without starting the oracle.
#[cfg(test)]
pub fn preflight_signed_spend(
    signable: &kaspa_consensus_core::tx::SignableTransaction,
    execute_index: usize,
) -> Preflight {
    if !preflight_enabled() {
        return Preflight::Off;
    }
    engine_replay_signed_spend(signable, execute_index)
}

/// Same gate as `preflight_signed_spend`, with the oracle process off the
/// async worker. `Off` still does not start that process.
pub async fn preflight_signed_spend_async(
    signable: &kaspa_consensus_core::tx::SignableTransaction,
    execute_index: usize,
) -> Preflight {
    if !preflight_enabled() {
        return Preflight::Off;
    }
    engine_replay_signed_spend_async(signable, execute_index).await
}

async fn engine_replay_signed_spend_async(
    signable: &kaspa_consensus_core::tx::SignableTransaction,
    execute_index: usize,
) -> Preflight {
    let owned = signable.clone();
    match tokio::task::spawn_blocking(move || engine_replay_signed_spend(&owned, execute_index))
        .await
    {
        Ok(verdict) => verdict,
        Err(_) => Preflight::Unavailable("execution oracle unavailable".to_string()),
    }
}

/// `None` means submit may proceed. `Off` is how the live server runs: the
/// oracle is not started, and spends that already work still broadcast.
pub fn spend_broadcast_block(verdict: &Preflight) -> Option<String> {
    match verdict {
        Preflight::Accepted => None,
        Preflight::Off => None,
        Preflight::Rejected(reason) => Some(format!(
            "toccata-exec rejected this spend. It was not broadcast: {reason}"
        )),
        Preflight::Unavailable(reason) => Some(format!(
            "toccata-exec did not accept this spend. It was not broadcast: {reason}"
        )),
    }
}

// ── Kaspa version 1 replay (toccata-replay2 via standard input) ────────────────────────
//
// The vendored consensus types predate version 1, so the fields the node uses
// for a version 1 spend ride beside the SignableTransaction: the compute budget
// of every input, the covenant id of every spent coin, and the covenant binding
// of every output. None of these may be guessed; the gate refuses when one is
// missing on a version 1 spend.

/// Side data for a version 1 replay, one slot per input or output.
#[derive(Debug, Clone, Default)]
pub struct V1ReplayExtras {
    pub budgets: Vec<Option<u16>>,
    pub coin_covenant_ids: Vec<Option<[u8; 32]>>,
    pub bindings: Vec<Option<(u16, [u8; 32])>>,
}

/// Private frame for toccata-replay2. Layout documented in the engine's
/// `execute_replay_v1`.
pub fn replay_blob_v2(
    signable: &kaspa_consensus_core::tx::SignableTransaction,
    extras: &V1ReplayExtras,
    execute_index: usize,
) -> Result<Vec<u8>, String> {
    let tx = &signable.tx;
    if execute_index >= tx.inputs.len() {
        return Err("execute index is outside the inputs".to_string());
    }
    if tx.inputs.len() != signable.entries.len() {
        return Err("utxo entries do not match the inputs".to_string());
    }
    if extras.budgets.len() != tx.inputs.len() || extras.coin_covenant_ids.len() != tx.inputs.len()
    {
        return Err("version 1 input data does not match the inputs".to_string());
    }
    if extras.bindings.len() != tx.outputs.len() {
        return Err("version 1 output data does not match the outputs".to_string());
    }
    if tx.version != 1
        || !(1..=16).contains(&tx.inputs.len())
        || !(1..=16).contains(&tx.outputs.len())
        || tx.inputs.iter().any(|i| i.sig_op_count != 0)
        || extras.budgets.iter().any(Option::is_none)
        || extras
            .bindings
            .iter()
            .flatten()
            .any(|(i, _)| usize::from(*i) >= tx.inputs.len())
    {
        return Err("unsupported transaction shape or incomplete version 1 fields".into());
    }
    let mut out = Vec::new();
    push_u16(&mut out, tx.version);
    push_u64(&mut out, tx.lock_time);
    let payload_len =
        u32::try_from(tx.payload.len()).map_err(|_| "payload is too large".to_string())?;
    push_u32(&mut out, payload_len);
    out.extend_from_slice(&tx.payload);
    let input_count = u16::try_from(tx.inputs.len()).map_err(|_| "too many inputs".to_string())?;
    push_u16(&mut out, input_count);
    for (i, (inp, entry)) in tx.inputs.iter().zip(signable.entries.iter()).enumerate() {
        let entry = entry
            .as_ref()
            .ok_or_else(|| "missing utxo entry".to_string())?;
        out.extend_from_slice(&inp.previous_outpoint.transaction_id.as_bytes());
        push_u32(&mut out, inp.previous_outpoint.index);
        push_u64(&mut out, inp.sequence);
        out.push(inp.sig_op_count);
        match extras.budgets[i] {
            Some(b) => {
                out.push(1);
                push_u16(&mut out, b);
            }
            None => out.push(0),
        }
        let sig_len = u32::try_from(inp.signature_script.len())
            .map_err(|_| "signature script is too large".to_string())?;
        push_u32(&mut out, sig_len);
        out.extend_from_slice(&inp.signature_script);
        push_u64(&mut out, entry.amount);
        push_u16(&mut out, entry.script_public_key.version());
        let script = entry.script_public_key.script();
        let spk_len =
            u32::try_from(script.len()).map_err(|_| "locking script is too large".to_string())?;
        push_u32(&mut out, spk_len);
        out.extend_from_slice(script);
        push_u64(&mut out, entry.block_daa_score);
        out.push(u8::from(entry.is_coinbase));
        match &extras.coin_covenant_ids[i] {
            Some(id) => {
                out.push(1);
                out.extend_from_slice(id);
            }
            None => out.push(0),
        }
    }
    let output_count =
        u16::try_from(tx.outputs.len()).map_err(|_| "too many outputs".to_string())?;
    push_u16(&mut out, output_count);
    for (o, output) in tx.outputs.iter().enumerate() {
        push_u64(&mut out, output.value);
        push_u16(&mut out, output.script_public_key.version());
        let script = output.script_public_key.script();
        let spk_len =
            u32::try_from(script.len()).map_err(|_| "output script is too large".to_string())?;
        push_u32(&mut out, spk_len);
        out.extend_from_slice(script);
        match &extras.bindings[o] {
            Some((auth, id)) => {
                out.push(1);
                push_u16(&mut out, *auth);
                out.extend_from_slice(id);
            }
            None => out.push(0),
        }
    }
    let index =
        u16::try_from(execute_index).map_err(|_| "execute index does not fit".to_string())?;
    push_u16(&mut out, index);
    Ok(out)
}

/// Replay exactly one input. All input verdicts are required for an overall decision.
pub async fn engine_replay_v1_spend_async(
    signable: &kaspa_consensus_core::tx::SignableTransaction,
    extras: &V1ReplayExtras,
    execute_index: usize,
) -> Preflight {
    let blob = match replay_blob_v2(signable, extras, execute_index) {
        Ok(blob) => blob,
        Err(err) => return Preflight::Unavailable(err),
    };
    let Some(budget) = extras.budgets[execute_index] else {
        return Preflight::Unavailable("Missing input budget.".into());
    };
    preflight_from_outcome(run_replay2_exec(&blob, budget).await)
}

// ── Compute budget for prepared version 1 inputs ──────────────────────────────
//
// Same rule as rusty-kaspa 2.0.1 `estimate_script_units_upper_bound`: every
// signature opcode the redeem (or a plain locking script) can reach costs
// 100000 script units, plus 100 units per byte of signature script and locking
// script. One budget unit is 10000 script units on top of 9999 free units per
// input. The budget is not covered by the signature, it only adds mass.

pub const SCRIPT_UNITS_PER_SIGOP: u64 = 100_000;
pub const SCRIPT_UNITS_PER_BUDGET_UNIT: u64 = 10_000;
pub const FREE_SCRIPT_UNITS_PER_INPUT: u64 = 9_999;
const MAX_MULTISIG_KEYS: u64 = 20;

pub(crate) fn parse_ops(script: &[u8]) -> Option<Vec<(u8, &[u8])>> {
    let mut ops = Vec::new();
    let mut i = 0usize;
    while i < script.len() {
        let op = script[i];
        i += 1;
        let n = match op {
            0x01..=0x4b => op as usize,
            0x4c => {
                let n = *script.get(i)? as usize;
                i += 1;
                n
            }
            0x4d => {
                let b = script.get(i..i + 2)?;
                i += 2;
                u16::from_le_bytes([b[0], b[1]]) as usize
            }
            0x4e => {
                let b = script.get(i..i + 4)?;
                i += 4;
                u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize
            }
            _ => 0,
        };
        let data = script.get(i..i + n)?;
        i += n;
        ops.push((op, data));
    }
    Some(ops)
}

fn small_int(data: &[u8]) -> Option<u64> {
    if data.is_empty() || data.len() > 2 {
        return None;
    }
    let mut v: i64 = 0;
    for (k, b) in data.iter().enumerate() {
        v |= (*b as i64) << (8 * k);
    }
    let sign_bit = 0x80i64 << (8 * (data.len() - 1));
    if v & sign_bit != 0 {
        return None;
    }
    Some(v as u64).filter(|c| (1..=MAX_MULTISIG_KEYS).contains(c))
}

/// Upper bound of signature checks in a script, post-Toccata counting.
pub fn sigops_upper_bound(script: &[u8]) -> Option<u64> {
    let ops = parse_ops(script)?;
    let mut sigops = 0u64;
    let mut prev_count: Option<u64> = None;
    for (op, data) in ops {
        let count = prev_count.take();
        match op {
            0xab | 0xac | 0xad | 0xd7 | 0xd8 => sigops += 1,
            0xa9 | 0xae | 0xaf => sigops += count.unwrap_or(MAX_MULTISIG_KEYS),
            0x51..=0x60 => prev_count = Some((op - 0x50) as u64),
            0x00..=0x4e => prev_count = small_int(data),
            _ => {}
        }
    }
    Some(sigops)
}

/// Script units upper bound for one input. `spk` is the coin's locking script.
pub fn script_units_upper_bound(signature_script: &[u8], spk: &[u8]) -> Option<u64> {
    let is_p2sh = spk.len() == 35 && spk[0] == 0xaa && spk[1] == 0x20 && spk[34] == 0x87;
    let sigops = if is_p2sh {
        let ops = parse_ops(signature_script)?;
        let (_, redeem) = ops.last()?;
        sigops_upper_bound(redeem)?
    } else {
        sigops_upper_bound(spk)?
    };
    let len = (signature_script.len() + spk.len()) as u64;
    Some(sigops * SCRIPT_UNITS_PER_SIGOP + len * 100)
}

/// Compute budget that covers `script_units_upper_bound`.
pub fn compute_budget_for(signature_script: &[u8], spk: &[u8]) -> Option<u16> {
    let units = script_units_upper_bound(signature_script, spk)?;
    let over = units.saturating_sub(FREE_SCRIPT_UNITS_PER_INPUT);
    let budget = over.div_ceil(SCRIPT_UNITS_PER_BUDGET_UNIT);
    u16::try_from(budget).ok()
}

/// Budget for a P2SH covenant coin spent with `signature_script` (the last
/// push is the redeem).
pub fn compute_budget_p2sh(signature_script: &[u8]) -> Option<u16> {
    let ops = parse_ops(signature_script)?;
    let (_, redeem) = ops.last()?;
    let hash = blake2b_simd::Params::new().hash_length(32).hash(redeem);
    let mut spk = Vec::with_capacity(35);
    spk.push(0xaa);
    spk.push(0x20);
    spk.extend_from_slice(hash.as_bytes());
    spk.push(0x87);
    compute_budget_for(signature_script, &spk)
}

/// Budget for a wallet coin (Schnorr P2PK, 34-byte locking script) with a
/// 66-byte signature push.
pub const P2PK_COMPUTE_BUDGET: u16 = 11;

/// Mark a successful genesis plan with the compute budget of its one funding
/// input (a wallet P2PK coin), so a wallet that builds the version 1 spend
/// itself commits the same budget the engine used for the sighash plan.
pub fn add_funding_budget(plan: &mut serde_json::Value) {
    if plan.get("success") == Some(&serde_json::Value::Bool(true)) {
        plan["compute_budget"] = serde_json::json!(P2PK_COMPUTE_BUDGET);
        plan["inputs_compute_budget"] = serde_json::json!([P2PK_COMPUTE_BUDGET]);
    }
}

#[cfg(test)]
mod budget_tests {
    use super::*;

    #[test]
    fn p2pk_budget_matches_constant() {
        let mut spk = vec![0x20];
        spk.extend_from_slice(&[7u8; 32]);
        spk.push(0xac);
        let mut sig = vec![0x41];
        sig.extend_from_slice(&[0u8; 65]);
        assert_eq!(compute_budget_for(&sig, &spk), Some(P2PK_COMPUTE_BUDGET));
    }

    #[test]
    fn multisig_counts_keys() {
        // 2-of-3 multisig: OP_2 <3 keys> OP_3 OP_CHECKMULTISIG counts 3.
        let mut s = vec![0x52];
        for _ in 0..3 {
            s.push(0x20);
            s.extend_from_slice(&[1u8; 32]);
        }
        s.push(0x53);
        s.push(0xae);
        assert_eq!(sigops_upper_bound(&s), Some(3));
        assert_eq!(sigops_upper_bound(&[0xae]), Some(20));
        assert_eq!(sigops_upper_bound(&[0x4c]), None);
    }
}

#[cfg(test)]
pub static PREFLIGHT_ENV_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(test)]
pub struct PreflightEnvGuard {
    _lock: std::sync::MutexGuard<'static, ()>,
    saved: Option<String>,
}

#[cfg(test)]
impl Drop for PreflightEnvGuard {
    fn drop(&mut self) {
        match &self.saved {
            Some(value) => std::env::set_var("COVEX_TOCCATA_PREFLIGHT", value),
            None => std::env::remove_var("COVEX_TOCCATA_PREFLIGHT"),
        }
    }
}

/// Own `COVEX_TOCCATA_PREFLIGHT` for one test. The variable is cleared on
/// entry, including a value that arrived from the shell.
#[cfg(test)]
pub fn preflight_env_guard() -> PreflightEnvGuard {
    let lock = PREFLIGHT_ENV_TEST_LOCK
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    let saved = std::env::var("COVEX_TOCCATA_PREFLIGHT").ok();
    std::env::remove_var("COVEX_TOCCATA_PREFLIGHT");
    PreflightEnvGuard { _lock: lock, saved }
}

/// Run one input of this populated transaction on toccata-exec.
/// This path does not read the preflight flag. Builder goldens stay on it.
#[cfg(test)]
pub fn v2_replay(
    signable: &kaspa_consensus_core::tx::SignableTransaction,
    execute_index: usize,
) -> V2Replay {
    match engine_replay_signed_spend(signable, execute_index) {
        Preflight::Accepted => V2Replay::Accepted,
        Preflight::Rejected(err) => V2Replay::Rejected(err),
        Preflight::Unavailable(err) => V2Replay::Unavailable(err),
        Preflight::Off => V2Replay::Unavailable("replay verdict returned off".to_string()),
    }
}

/// `accept` is the spend claim. A missing oracle fails the test either way.
#[cfg(test)]
pub fn assert_v2(
    signable: &kaspa_consensus_core::tx::SignableTransaction,
    execute_index: usize,
    accept: bool,
    what: &str,
) {
    match v2_replay(signable, execute_index) {
        V2Replay::Accepted if accept => {}
        V2Replay::Rejected(_) if !accept => {}
        V2Replay::Accepted => panic!("{what}: toccata-exec accepted"),
        V2Replay::Rejected(e) => panic!("{what}: toccata-exec rejected: {e}"),
        V2Replay::Unavailable(e) => panic!("{what}: toccata-exec unavailable: {e}"),
    }
}

#[cfg(test)]
mod framed_tests {
    use super::*;
    #[test]
    fn exact_usage_is_required_and_must_fit_the_selected_input() {
        assert!(verified_usage(b"script_units_used=0\n", 0));
        assert!(verified_usage(b"script_units_used=9999\n", 0));
        assert!(!verified_usage(b"script_units_used=10000\n", 0));
        assert!(verified_usage(b"script_units_used=10032\n", 1));
        for reply in [
            "",
            "ok\n",
            "script_units_used=01\n",
            "script_units_used=-1\n",
            "script_units_used=+1\n",
            "script_units_used=\n",
            "script_units_used=19999",
            "script_units_used=20000\n",
            "script_units_used=18446744073709551616\n",
            "script_units_used=1\r\n",
            "script_units_used=1\n\n",
        ] {
            assert!(!verified_usage(reply.as_bytes(), 1));
        }
    }

    #[test]
    fn joined_frames_cover_each_input_and_explicitly_count_outputs() {
        let mut fields = [
            "02",
            "0000000000000000",
            "51",
            "",
            "0100000000000000",
            "ab",
            "52",
            "",
            "0200000000000000",
            "cd",
            "0300000000000000",
            "53",
        ];
        let (count, wire) = joined_frame(&fields).unwrap();
        assert_eq!(count, 2);
        let mut expected = fields.to_vec();
        expected.insert(10, "01");
        assert_eq!(wire, format!("{}\n", expected.join("\n")).as_bytes());
        assert!(joined_frame(&fields[..11]).is_none());
        for malformed in ["gg", "5", "\n\n", "00\r\n00"] {
            fields[3] = malformed;
            assert!(joined_frame(&fields).is_none());
        }
        let one = format!("{}\n", "f".repeat(64));
        let both = one.repeat(2);
        assert!(joined_reply("joined-sighash", 2, both.as_bytes()));
        assert!(joined_reply("joined-spend", 2, b"ok\n"));
        for malformed in ["", "ok\n", &one, &both.to_uppercase(), &one.repeat(3)] {
            assert!(!joined_reply("joined-sighash", 2, malformed.as_bytes()));
        }
        for malformed in ["", "ok", "ok\r\n", "ok\nextra", &both] {
            assert!(!joined_reply("joined-spend", 2, malformed.as_bytes()));
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn stale_or_malformed_helper_never_supplies_a_verdict() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("oracle-verdict-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let executable = dir.join("fixture");
        for (program, known) in [
            ("exit 0", false),
            ("echo ok", false),
            ("echo script_units_used=10000", false),
            ("echo script_units_used=100; echo detail >&2", false),
            ("echo EvalFalse >&2; exit 1", true),
            ("echo script_units_used=9", true),
            ("echo 'EvalFalse(data)' >&2; exit 1", false),
            ("echo 'replay malformed' >&2; exit 1", false),
            ("echo EvalFalse >&2; exit 2", false),
        ] {
            std::fs::write(&executable, format!("#!/bin/sh\nread -r word\n{program}\n")).unwrap();
            std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
            let result = replay2_at(&executable, b"synthetic\n", 0).await;
            assert_eq!(
                matches!(result, ToccataExecOutcome::Finished(_)),
                known,
                "{program}"
            );
        }
        std::fs::remove_file(executable).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
