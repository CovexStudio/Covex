//! The boot refusal, proven against the REAL binary.
//!
//! Covex holds no server signing key. That is the product's single load-bearing promise: it is
// ! stated in README.md, CONTRIBUTING.md and the contributor notes, and it is the first hard rule of the
//! operating contract. Until 2026-08-10 nothing tested it. A repo-wide grep for
//! `COVEX_ORACLE_KEY` returned `backend/src/main.rs` and three prose documents, and the check
//! lived inside `async fn main()` where no test could reach it.
//!
//! `main.rs` now has unit tests for the predicate. They are not enough on their own: a correct
// ! predicate that nobody calls is precisely the failure shape the contributor notes rules 6 and 7 are
//! written about, and this repository has met it twice (the lucide gate that scanned a set which
//! could not contain a violation, the backfill guard that accepted a renamed callee). So this
//! file spawns the actual compiled binary and reads its exit code and stderr.
//!
//! Every value used here is an obvious dummy. Never put a real or plausible secret in a test.

use std::path::PathBuf;
use std::process::{Command, Output};

/// The variables that must each, on their own, refuse the boot.
const SIGNING_VARS: [&str; 3] = [
    "COVEX_ORACLE_KEY",
    "REFEREE_KEY",
    "COVEX_REQUIRE_ORACLE_SIGNING",
];

/// A value that is obviously not a key, and is searched for in stderr to prove it never leaks.
const DUMMY: &str = "dummy-not-a-key";

/// Run the binary with a controlled environment and no database.
///
/// Two things are deliberate. The working directory is the system temp directory, because the
/// binary calls `dotenvy::dotenv()`, which walks UP from the current directory looking for a
/// `.env`: run from the crate root, a developer's own `.env` would leak into the result and the
/// test would pass or fail for reasons that have nothing to do with the code. And every variable
/// this test reasons about is explicitly removed first, so an inherited value cannot mask a
/// missing refusal.
fn run_with(vars: &[(&str, &str)]) -> Output {
    let exe = PathBuf::from(env!("CARGO_BIN_EXE_covex-backend"));
    let mut cmd = Command::new(exe);
    cmd.current_dir(std::env::temp_dir());
    cmd.env_remove("DATABASE_URL");
    // Scrubbed for the same reason as the signing variables: values exported in the
    // developer's shell would trip (or mask) the guards under test and make every test
    // here pass or fail for reasons unrelated to the code.
    cmd.env_remove("KASPA_NETWORK");
    cmd.env_remove("KASPA_WRPC_URL");
    cmd.env_remove("COVENANT_TREASURY_ADDRESS");
    for var in SIGNING_VARS {
        cmd.env_remove(var);
    }
    for (k, v) in vars {
        cmd.env(k, v);
    }
    cmd.output().expect("spawn the covex-backend binary")
}

/// Each signing variable, set on its own, must stop the boot and name itself.
#[test]
fn each_signing_variable_refuses_the_boot_and_names_itself() {
    for var in SIGNING_VARS {
        let out = run_with(&[(var, DUMMY)]);
        let stderr = String::from_utf8_lossy(&out.stderr);

        assert_eq!(
            out.status.code(),
            Some(1),
            "{var} set must exit 1, got {:?}. stderr:\n{stderr}",
            out.status.code()
        );
        assert!(
            stderr.contains(&format!("FATAL: {var} is set")),
            "the refusal must NAME the offending variable. stderr:\n{stderr}"
        );
        assert!(
            stderr.contains("Covex holds no server signing key"),
            "the refusal must say why. stderr:\n{stderr}"
        );

        // The name is reported, the VALUE never is. A refusal that echoes the secret it is
        // refusing would put it in every journal, alert and pasted bug report.
        assert!(
            !stderr.contains(DUMMY),
            "the refusal leaked the variable's VALUE. stderr:\n{stderr}"
        );

        // And it must stop at the guard, before anything else is reported. If the process got
        // as far as complaining about the database, the guard is not the thing that stopped it.
        assert!(
            !stderr.contains("DATABASE_URL"),
            "the signing guard must refuse BEFORE the database check. stderr:\n{stderr}"
        );
    }
}

/// The green half. Without the guard tripping, this binary must get PAST it.
///
/// This is what makes the test above meaningful. A binary that exits 1 on everything would pass
/// the refusal assertions while proving nothing, so here the process must fail for a DIFFERENT,
/// named reason: the missing DATABASE_URL, which is checked after the signing guard.
#[test]
fn a_clean_environment_gets_past_the_guard() {
    let out = run_with(&[]);
    let stderr = String::from_utf8_lossy(&out.stderr);

    assert!(
        stderr.contains("DATABASE_URL"),
        "with no signing variable set the boot must reach the database check. stderr:\n{stderr}"
    );
    for var in SIGNING_VARS {
        assert!(
            !stderr.contains(&format!("FATAL: {var} is set")),
            "{var} is not set, so it must not be named. stderr:\n{stderr}"
        );
    }
}

/// A CLEARED variable is not a set one.
///
/// `FOO=` is what a shell or a systemd unit leaves behind when a value is removed. Refusing on
/// that would turn the operator doing exactly the right thing into an outage, so an empty or
/// whitespace-only value must fall through to the same place a clean environment reaches.
#[test]
fn a_blank_value_does_not_refuse_the_boot() {
    for blank in ["", "   "] {
        for var in SIGNING_VARS {
            let out = run_with(&[(var, blank)]);
            let stderr = String::from_utf8_lossy(&out.stderr);
            assert!(
                !stderr.contains(&format!("FATAL: {var} is set")),
                "{var} set to a blank value must not refuse the boot. stderr:\n{stderr}"
            );
            assert!(
                stderr.contains("DATABASE_URL"),
                "a blank {var} must fall through to the database check. stderr:\n{stderr}"
            );
        }
    }
}

/// The boot-refusal ladder below the database rung (added 2026-08-10, the die-fast purge):
/// with a database configured, a missing KASPA_WRPC_URL must refuse the boot and name itself.
/// There is deliberately no node-URL default left in the binary, so the only acceptable
/// behaviours are "explicitly configured" and "refused, loudly".
#[test]
fn a_missing_node_url_refuses_the_boot_and_names_itself() {
    let out = run_with(&[("DATABASE_URL", "postgresql://dummy@127.0.0.1:5/none")]);
    let stderr = String::from_utf8_lossy(&out.stderr);

    assert_eq!(
        out.status.code(),
        Some(1),
        "missing KASPA_WRPC_URL must exit 1. stderr:
{stderr}"
    );
    assert!(
        stderr.contains("FATAL: KASPA_WRPC_URL is not set"),
        "the refusal must NAME the missing variable. stderr:
{stderr}"
    );
}

// ─── Mainnet only (owner directive 2026-08-10) ──────────────────────────────
//
// One network exists for this product. A process asked to be a testnet service must refuse
// before it touches anything, and the refusal must not be mistakable for a different failure.

/// Any explicit non-mainnet network stops the boot, names the value, and stops AT the guard.
#[test]
fn a_testnet_network_refuses_the_boot_and_names_the_value() {
    for net in ["testnet-12", "testnet-10", "simnet", "miannet"] {
        let out = run_with(&[("KASPA_NETWORK", net)]);
        let stderr = String::from_utf8_lossy(&out.stderr);

        assert_eq!(
            out.status.code(),
            Some(1),
            "KASPA_NETWORK={net} must exit 1, got {:?}. stderr:\n{stderr}",
            out.status.code()
        );
        assert!(
            stderr.contains(&format!("KASPA_NETWORK={net}")),
            "the refusal must name the offending value. stderr:\n{stderr}"
        );
        assert!(
            stderr.contains("mainnet-only"),
            "the refusal must say why. stderr:\n{stderr}"
        );
        // Stopped at the guard: a process that got as far as the database was not stopped
        // by the network check.
        assert!(
            !stderr.contains("DATABASE_URL"),
            "the network guard must refuse BEFORE the database check. stderr:\n{stderr}"
        );
    }
}

/// The green half: an explicit mainnet, and an unset network, both get PAST the guard and die
/// later for the unrelated, named reason (no database). Without this, a binary that refuses
/// everything would pass the red half while proving nothing.
#[test]
fn mainnet_and_unset_get_past_the_network_guard() {
    for vars in [&[("KASPA_NETWORK", "mainnet")][..], &[][..]] {
        let out = run_with(vars);
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert!(
            !stderr.contains("mainnet-only"),
            "this environment must not trip the network guard. stderr:\n{stderr}"
        );
        assert!(
            stderr.contains("DATABASE_URL"),
            "it must fall through to the database check. stderr:\n{stderr}"
        );
    }
}

/// `KASPA_NETWORK=` (cleared, not set) boots as mainnet, same convention as every other guard.
#[test]
fn a_blank_network_is_the_mainnet_default_not_a_refusal() {
    for blank in ["", "   "] {
        let out = run_with(&[("KASPA_NETWORK", blank)]);
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert!(
            !stderr.contains("mainnet-only"),
            "a blank KASPA_NETWORK must not refuse the boot. stderr:\n{stderr}"
        );
        assert!(
            stderr.contains("DATABASE_URL"),
            "a blank KASPA_NETWORK must fall through to the database check. stderr:\n{stderr}"
        );
    }
}
