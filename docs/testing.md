# Release checks

Use sibling main checkouts, Node 22, locked dependencies and isolated identities. The wallet repository uses the Covex frontend harness. Verify the shared tree before testing. Avoid production wallets, fund-bearing keys and production database URLs.

```sh
cd frontend
# Set both variables from the reviewed release record, independently of the checkouts.
: "${COVEX_COMMIT_SHA:?missing verified site revision}"
: "${COVEX_WALLET_COMMIT_SHA:?missing verified wallet revision}"
export COVEX_COMMIT_SHA COVEX_WALLET_COMMIT_SHA
npm ci
node scripts/check-wallet-parity.mjs
npm test -- --maxWorkers=6
npm run build:webwallet
npm run build:extension
npm run build
npm run test:e2e
node scripts/route-meta-shells.mjs dist --with-root
node scripts/check-shell-budget.mjs dist
node scripts/check-build-workspace.mjs
npm run check:route-loading
npm run check:placement-layout
npm run check:terminal-placement
node ../scripts/check-csp-inline-hashes.mjs
bash ../scripts/check-security-headers-parity.sh
ENGINES="chromium firefox webkit" node scripts/check-project-recovery.mjs
node scripts/check-no-undef.mjs
node scripts/check-render-routes.mjs dist
node scripts/check-phase1-mobile.mjs
node scripts/check-wallet-review.mjs chromium firefox webkit
node scripts/check-spend-recovery.mjs chromium firefox webkit
node scripts/check-phase1-pages.mjs
```

Use `npm run build:preview` for local work without release pins. Its output has `release: false`. Release builds require the site and sibling wallet checkout to match both full lowercase commit IDs. Set `SOURCE_DATE_EPOCH` to the recorded build time in seconds for repeatable site metadata. Never patch build metadata after compilation. Keep it out of source commits. Playwright needs all three browsers and their system libraries. The layout runner simulates unavailable services locally, checks twelve widths and two landscape sizes and saves reports outside the repository. Use `--public` only for low-volume GET checks. A successful layout run establishes page rendering and width constraints. Review the screenshots separately.

Run the backend in an isolated environment with a disposable migrated PostgreSQL instance and the reference fixtures mounted. Set `SILVERC_PATH` to the verified compiler. From the backend directory build the execution, metering, joined and replay tools together with `cargo build --manifest-path toccata-engine/Cargo.toml --release --locked --bins --example toccata-inspect`. Set `COVEX_TOCCATA_METER` to its absolute path and verify it against the release inventory. The signed input test requires native replay. Run `cargo test --manifest-path toccata-engine/Cargo.toml --locked --test toccata_meter` to exercise the framing, version and budget refusals. Serialize tests that share database state. Review the repository's ignored tests separately.

Set `COVEX_TOCCATA_EXEC`, `COVEX_TOCCATA_REPLAY2` and `COVEX_TOCCATA_JOINED` to the absolute paths of the independently verified executables. Use the same reviewed joined engine for the test helper. The backend's `joined_runs_` tests can return early without `COVEX_TEST_JOINED`. Before release, require both cases to run against that binary using only disposable test identities. Check the per-input signatures, swapped signatures and lock time changes. Check both joined interfaces, versioned replay, the authoring lab and genesis framing. Run `wv3_case_runner` with the reviewed replay helper in a disposable, disconnected environment. The two built-in check-only cases use 300,000,000 invented sompi in and 299,900,000 out. Require both inputs to run, with an explicit refusal on the second input in the negative case. Optional `WV3_CASES` must point to a nonempty directory of synthetic JSON cases with expected verdicts. An unavailable helper cannot establish a script refusal.

```sh
cd backend
for engine in "$COVEX_TOCCATA_EXEC" "$COVEX_TOCCATA_REPLAY2" "$COVEX_TOCCATA_JOINED" "$COVEX_TOCCATA_METER"
do
    test "${engine#/}" != "$engine" && test -f "$engine" && test -x "$engine" || exit 1
done
export COVEX_TEST_JOINED="$COVEX_TOCCATA_JOINED"
cargo test --locked --manifest-path toccata-engine/Cargo.toml --test joined_cli --test joined_binary --test replay2_cli --test genesis_cli
cargo test --locked wv3_case_runner -- --nocapture --test-threads=1
cargo test --locked joined_runs_ -- --test-threads=1
cargo test --locked -- --test-threads=1
cargo build --locked --release
cd toccata-engine
cargo test --locked
cargo build --locked
cd ../..
python3 scripts/check-phase1-opcodes.py "$RUSTY_KASPA_210/crypto/txscript/src/opcodes/mod.rs" --check --engine backend/toccata-engine/target/debug/toccata-exec
```

See [the matrix](kaspa-capability-matrix.md) for native reference checks. An isolated wallet test uses a mock relay and test keys. It cannot certify mainnet acceptance, physical mobile handoff, installed PWA recovery or extension-store distribution. Public verification should only read health, metadata, assets, public contracts, provider data and node information.

## Verify execution on one candidate

The GitHub authoring workflow covers a subset of checks. The local script runs the full frontend gate and a fast Rust slice. The PowerShell script runs the release Rust suite and the local script. Run the two isolated Linux suites as well. A single green stage cannot establish complete execution.

For the combined check use a clean Linux commit, Node 22, locked dependencies and a disposable migrated PostgreSQL database. Check the [historical reference fixtures](reference-fixtures.md) separately before and after the database run. Keep their contents private. Verify the pinned local compiler and execution tools. Set SILVERC_PATH and COVEX_SILVERC to the same reviewed binary. Configure ARGENTC_PATH, COVEX_TOCCATA_EXEC, COVEX_TOCCATA_INSPECT, COVEX_TOCCATA_REPLAY2, COVEX_TOCCATA_METER and COVEX_TOCCATA_JOINED. Export COVEX_TEST_JOINED with the same absolute path as COVEX_TOCCATA_JOINED. Enable COVEX_TEST_CHESS_TIMEOUT=1 with COVEX_CHESS_TABLE_REGISTRY pointing at the synthetic registry. Leave live-compile and replay URL variables unset. Build the locked release backend before starting the capacity commands.

Run from the root of the site repository under network isolation. Use an absolute, new path outside the checkout for each attempt. Keep the same path and commit throughout. In isolated wrappers pass the path explicitly to each stage.

```bash
set -eu
export COVEX_EXECUTION_DIR="$(mktemp -d)/run"
node --test scripts/critical-execution.test.mjs
node scripts/critical-execution.mjs start
node scripts/critical-execution.mjs frontend
RUST_TEST_THREADS=1 node scripts/critical-execution.mjs backend
python3 scripts/capacity-benchmark.py --compiler
python3 scripts/capacity-benchmark.py --transitions
node scripts/critical-execution.mjs verify
```

Keep the directory private. It contains test titles, outcomes, the commit, the policy digest and a run identifier. Verification checks the expected identities for each stage and refuses missing, repeated, inconsistent or stale results. A failed stage consumes its slot. Restart with an empty location after a repair. Commands without COVEX_EXECUTION_DIR still enforce individual test coverage but cannot produce a combined verdict.

### What the gate checks

[The reviewed manifest](../scripts/critical-tests.v1.json) names required assertions and the responsible roles for receipts, signatures, exact amounts, fees, replay, signer authority and deployment. The ordinary frontend run must report exactly seven designated skips. The compiler must execute two of those cases and the transition suite must execute four. Neither permits skips. The remaining exception is the browser bootstrap, which requires separate browser smoke evidence. The Linux backend has 33 approved ignores, including external calls, live transactions, fixture writers and isolated capacity probes. Never enable ignored cases to satisfy this gate. Compile-time platform exclusions are listed separately. They do not authorize any additional skips.

[The inventory](../scripts/critical-inventory.v1.tsv) records each test file and the sorted first 16 bytes of each full title's SHA-256 digest encoded as unpadded base64url. Rust uses the complete libtest name under the backend row. Repeated titles retain their multiplicity. New distinct passing assertions can run immediately. A replacement assertion cannot satisfy a removed identity. Include new tests in the next inventory review.

For an inventory update, retain the full unfiltered Vitest JSON and release Cargo output from the same checkout on Linux. Use the same isolated fixtures as above. Write the proposal outside the tree.

```bash
set -eu
review="$(mktemp -d)"
(cd frontend && node node_modules/vitest/vitest.mjs run --maxWorkers=2 --reporter=default --reporter=json --outputFile.json="$review/vitest.json")
(cd backend && RUST_TEST_THREADS=1 cargo test --release --locked -- --format=pretty --color=never > "$review/backend.log")
node scripts/critical-execution.mjs inventory "$review/vitest.json" "$review/backend.log" > "$review/proposed.tsv"
diff -u scripts/critical-inventory.v1.tsv "$review/proposed.tsv"
```

A changed proposal produces a nonzero diff. Review each removed or renamed assertion against the raw reports with the test owner. Require explicit review for new exceptions and their coverage. Replace the TSV and the manifest's inventorySha256 together only after review. The inventory command prints the digest and cannot record a passing stage. Re-run the verifier tests and all four suites from the resulting clean commit.

### Prove a financially important omission blocks the gate

Use an isolated disposable clone with the same native fixtures. This rehearsal removes one complete assertion, verifies the Finance diagnostic, restores the tracked bytes and reruns the identical command. The first Vitest run must itself report zero failures. Keep both logs outside the clone.

```bash
set -eu
unset COVEX_EXECUTION_DIR
rehearsal="$(mktemp -d)"
git clone --local --no-hardlinks . "$rehearsal/site"
cd "$rehearsal/site"
(cd frontend && npm ci --offline --ignore-scripts --no-audit --no-fund)
file=frontend/src/lib/__tests__/amountPrecision.test.js
python3 - "$file" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
s = p.read_text()
a = s.index("  it('accepts one sompi and the uint64 limit without silently rounding'")
b = s.index("\n  });", a) + len("\n  });")
p.write_text(s[:a] + s[b:])
PY
if node scripts/critical-execution.mjs frontend > "$rehearsal/excluded.log" 2>&1; then exit 1; fi
grep -F '[Finance]' "$rehearsal/excluded.log" | grep -F 'accepts one sompi and the uint64 limit'
git restore -- "$file"
git diff --exit-code -- "$file"
node scripts/critical-execution.mjs frontend > "$rehearsal/restored.log" 2>&1
```

## Check the compiler over HTTP without production access

Run this from the repository root as an ordinary Linux user. Install the frontend dependencies with Node 22 and `npm ci` in `frontend/`. The harness uses Python 3 with psutil, PostgreSQL 16 with pg_stat_statements, pg_config, iproute2 and unprivileged user and network namespaces. It checks for 5,000 MiB of available RAM and 6 GiB free under /tmp.

```bash
(cd backend && cargo build --locked --release --bin covex-backend)
export SILVERC_PATH="$(command -v silverc)"
python3 scripts/capacity-benchmark.py --compiler
```

The runner requires the Linux silverc binary with SHA-256 `1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f`. It starts a temporary database and an isolated API. It runs the compiler, opcode button and KCC-20 status suites against that API. Check the test summary for failures and skips. The fixtures compare compact and multiline programs, including their script bytes and P2SH locks. They also check diagnostics and known refusals. Success here establishes compilation behavior only. Execution, relay and wallet approval require separate checks.

## Protocol changes

Use the [versioned review procedure](protocol-readiness.md) to compare both interpreters, exercise the disabled operations and bind the results to the frozen candidate before promotion.

### Optional SQL drivers

Run `bash scripts/check-cargo-audit.selftest.sh` and `bash scripts/check-cargo-audit.sh` with the locked Rust dependencies available. Keep the unfiltered audit report for review. The SQLx facade locks optional drivers. This service uses PostgreSQL. On 27 December 2026, the host, Linux deployment and combined target graphs excluded MySQL, SQLite and their affected dependencies. The release gate checks those graphs on every run. It excludes [the SQLite advisory](https://rustsec.org/advisories/RUSTSEC-2026-0459.html) only after confirming the driver and native library are absent. Any enabled driver, missing PostgreSQL entry or unresolvable graph stops that check. The self-test enables each additional driver on a disposable copy to demonstrate the refusal. Review the exclusions again on any driver or SQLx change.

### Isolated RustSec verification

The default command fetches advisory data. A failed fetch remains a failure. For network-isolated CI, supply a full RustSec commit from a separate trusted online review of the same inputs. Keep its revision, UTC review time, lock digests and raw findings with the run. Never derive the expected revision from the cache under test.

Populate the dependency and registry caches during that trusted review. Keep the clean Git checkout under `$CARGO_HOME/advisory-db` (default `~/.cargo/advisory-db`) with origin `https://github.com/RustSec/advisory-db.git`. Run the following in an isolated shell with `REVIEWED_RUSTSEC_COMMIT` provided by the trusted review.

```bash
export CARGO_NET_OFFLINE=true
export COVEX_RUSTSEC_OFFLINE_COMMIT="${REVIEWED_RUSTSEC_COMMIT:?missing trusted RustSec revision}"
bash scripts/check-cargo-audit.selftest.sh && bash scripts/check-cargo-audit.sh
```

The same exports select this mode in `scripts/ci-local.sh`. The checker verifies the exact revision, tracked file contents and clean tree before and after the checks. It requires a working UTC clock and a commit no more than 24 hours old. A future timestamp, changed checkout, unavailable registry data or inconsistent audit report stops verification. Refresh the online evidence if it expires.

Both lockfiles still run through cargo-audit in a temporary Git checkout with `--no-fetch`. The graph guards, warning output, yanked package checks and SQL advisory policy still apply. Compare the findings, warnings and lock digests with the trusted online run. The isolated run reads the cached registry. Refresh online before release to pick up later advisories and registry changes.
