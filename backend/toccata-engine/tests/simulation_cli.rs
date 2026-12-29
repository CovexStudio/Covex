//! Unsigned examples for the offline compatibility command.
use serde_json::Value;
use std::process::Command;

fn run(args: &[&str]) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_toccata-exec"))
        .arg("estimate-compute")
        .args(args)
        .output()
        .unwrap()
}

fn measure(args: &[&str]) -> Value {
    let output = run(args);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

#[test]
fn legacy_estimator_preserves_the_native_cost_and_scan() {
    let simple = measure(&["51"]);
    assert_eq!(simple["script_units"], 35);
    assert_eq!(simple["compute_budget"], 0);
    assert_eq!(simple["compute_budget_max"], 65535);
    let hash = measure(&["aa7551", &format!("4d8813{}", "11".repeat(5000))]);
    assert_eq!(hash["compute_budget"], 1);
    assert!((10_000..20_000).contains(&hash["script_units"].as_u64().unwrap()));
    for n in [15, 16] {
        let skipped = measure(&[&format!("64{}675168", "ac".repeat(n)), "51"]);
        assert_eq!(skipped["scanned_sig_ops"], n);
        assert_eq!(skipped["used_sig_ops"], 0);
        assert_eq!(skipped["sig_ops_warning"], n > 15);
    }
}

#[test]
fn malformed_or_failing_simulations_return_no_amount() {
    for input in ["", "+1", "5", "5é0", "00", "7551"] {
        let output = run(&[input]);
        assert!(!output.status.success());
        assert_ne!(output.status.code(), Some(101));
        assert!(output.stdout.is_empty());
    }
    assert!(!run(&["51", "00", "01"]).status.success());
}
