"""Cross-check two released Kaspa engines in disposable offline workspaces.

Run inside an isolated environment with both revisions in the Cargo cache.
The comparison tree is a test fixture. It cannot be used to stage a release.
"""
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
ENGINE = Path("backend/toccata-engine")
LOCK = "96507a14b573801fcf3a362b53c9eba6c6326a3807a3b5f330e8967fd67740d9"
REFERENCE = "957522b507d4fb08845209a80f8add4f5834dd43a793aa219d66da97eee931d2"
REFERENCE_TRANSITIVE = "a8b7a56644823b4cdfe59e3d16483ac8721b750fddc733c12cb1aafda45984f7"
REV = "2607c4629fe3eddad4e957247c6955358fc96e04"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def replace(path, before, after, count=1):
    text = path.read_text()
    require(text.count(before) == count, f"Review adapter after changes to {path.name}")
    path.write_text(text.replace(before, after))


def prepare_reference(folder):
    """Adapt only the second, disposable build to the released post-fork API."""
    require(digest(folder / "Cargo.lock") == LOCK, "Review the historical engine lock")
    replace(folder / "Cargo.toml", 'tag = "v2.0.1"', 'tag = "v2.3.0"', 4)
    # Resolve the original reference graph first. Its RPC types already
    # depend on workflow-serializer 0.19.0. Requesting the new direct pin
    # during resolution also changes unrelated Windows dependencies.
    manifest = folder / "Cargo.toml"
    replace(manifest, 'workflow-serializer = "=0.18.0"\n', "")
    subprocess.run(["cargo", "update", "--offline", "-p", "js-sys", "-p", "wasm-bindgen",
                    "-p", "web-sys", "-p", "wasm-bindgen-futures"], cwd=folder, check=True)
    lock = folder / "Cargo.lock"
    require(digest(lock) == REFERENCE_TRANSITIVE, "Reference graph changed before serializer promotion")
    replace(manifest, 'secp256k1 = "0.29.0"\n',
            'secp256k1 = "0.29.0"\nworkflow-serializer = "=0.19.0"\n')
    replace(lock, ' "serde_json",\n "tokio",\n]', ' "serde_json",\n "tokio",\n "workflow-serializer",\n]')
    require(digest(lock) == REFERENCE and f"tag=v2.3.0#{REV}" in lock.read_text(),
            "Reference dependencies changed. Recheck the locked graph before running.")
    library = folder / "src/lib.rs"
    replace(library, "EngineFlags { covenants_enabled: true, ..EngineFlags::default() }",
            "EngineFlags::default()")
    replace(library, """#[cfg(test)]
fn pre_toccata_flags() -> EngineFlags {
    EngineFlags { covenants_enabled: false, ..EngineFlags::default() }
}
""", "")
    # The historical check of Cat before activation must already have passed.
    # This engine only has post-activation behavior. Demand the opposite result.
    replace(library, """let err = execute_standalone(&cat, pre_toccata_flags()).unwrap_err();
        assert_eq!(error_kind(&err), "disabled", "{err}");""",
            'execute_standalone(&cat, post_toccata_flags()).expect("post-activation Cat");')
    # The historical v0 round trip and the plain v0 test run on the original.
    # Here the bound v0 vector MUST fail for the specific reason in RPC 2.3.
    replace(folder / "src/covenant_encode.rs",
            """let restored = kaspa_consensus_core::tx::Transaction::try_from(rpc).expect("version 0 mass");
    assert_eq!(restored.inputs[0].compute_commit.sig_op_count(), Some(160));
    assert!(restored.inputs[0].compute_commit.compute_budget().is_none());""",
            """let err = kaspa_consensus_core::tx::Transaction::try_from(rpc).expect_err("bound version 0");
    assert!(err.to_string().contains("covenant is not allowed in transaction version 0"), "{err}");""")
    replace(folder / "examples/toccata-inspect.rs", '"vm":"2.0.1"', '"vm":"2.3.0"')


def check(folder, expected):
    require(digest(folder / "Cargo.lock") == expected, "Unexpected lockfile")
    print("Checking", expected, flush=True)
    result = subprocess.run(["cargo", "test", "--locked", "--offline", "--no-fail-fast",
                             "--", "--test-threads=1"], cwd=folder, stdout=subprocess.PIPE,
                            text=True)
    print(result.stdout, flush=True)
    result.check_returncode()
    tests = sorted(re.findall(r"^test (\S+) \.\.\. ok$", result.stdout, re.M))
    require(len(tests) >= 75 and len(set(tests)) == len(tests), "Missing or duplicate test cases")
    for test in ("genesis::tests::matches_prior_unsigned_versions_and_keeps_change_unbound",
                 "genesis::tests::compares_exact_sompi_and_independent_outpoint_binding",
                 "genesis::tests::rejects_invalid_money_script_and_unverified_wallet_witnesses",
                 "private_genesis_rejects_positional_truncated_and_ambiguous_frames",
                 "bounded_private_errors_never_expose_field_contents_or_partial_hashes",
                 "every_input_executes_with_the_requested_lock_and_shared_outputs",
                 "stdin_requires_complete_counted_fields_and_exact_eof",
                 "exact_cost_and_budget_boundary",
                 "requires_exact_record_and_stdin_only",
                 "selected_script_has_an_independent_verdict_and_inputs_must_be_distinct",
                 "rejects_future_scripts_and_impossible_sums_before_execution",
                 "malformed_records_and_pushes_are_not_script_verdicts",
                 "rejection_tags_preserve_no_native_error_payloads",
                 "legacy_labs_have_a_distinct_mode_and_reject_mixed_wire_formats",
                 "tests::disabled_and_invalid_stay_closed",
                 "covenant_encode::a_version_0_rpc_input_keeps_the_sigop_count",
                 "covenant_encode::plain_version_zero_preserves_sigops_without_any_binding",
                 "covenant_encode::bound_outputs_require_version_one_for_every_non_simulated_outpoint"):
        require(test in tests, f"Missing required test {test}")
    require(" ... ignored" not in result.stdout, "Unexpected ignored test")
    return tests


def main():
    require(os.environ.get("CARGO_NET_OFFLINE") == "true", "Require CARGO_NET_OFFLINE=true")
    with tempfile.TemporaryDirectory(prefix="engine-check-") as directory:
        root = Path(directory)
        folder = root / ENGINE
        for name in ("src", "tests", "examples", "samples"):
            shutil.copytree(ROOT / ENGINE / name, folder / name)
        for name in ("backend/src/disassembler.rs", "frontend/src/lib/winnerPayout.js",
                     "frontend/src/lib/covenantCatalog.js", "frontend/src/lib/workers/sibling-touch.sil",
                     "frontend/src/lib/workers/sibling-alone.sil", ENGINE / "Cargo.toml", ENGINE / "Cargo.lock"):
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, root / name)
        historical = check(folder, LOCK)
        prepare_reference(folder)
        reference = check(folder, REFERENCE)
        require(historical == reference, "The two test inventories differ")
        print(f"Engine comparison passed for {len(historical)} paired cases. Authorizes no deployment.")


if __name__ == "__main__":
    main()
