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
LOCK = "1e5670e616e606d7d75143d29dfaeb0323fe8cd9e1547ffd4efb3c4527eeec8e"
REFERENCE = "a8b7a56644823b4cdfe59e3d16483ac8721b750fddc733c12cb1aafda45984f7"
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
    subprocess.run(["cargo", "update", "--offline", "-p", "js-sys", "-p", "wasm-bindgen",
                    "-p", "web-sys", "-p", "wasm-bindgen-futures"], cwd=folder, check=True)
    lock = folder / "Cargo.lock"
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
    require(len(tests) >= 52 and len(set(tests)) == len(tests), "Missing or duplicate test cases")
    for test in ("tests::disabled_and_invalid_stay_closed",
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
