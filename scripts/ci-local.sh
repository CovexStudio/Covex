#!/usr/bin/env bash
# Covex local CI. There is NO GitHub CI: the workflows were deleted by owner decision
# (2026-08-10) so that a broken build dies here, on this machine, loudly - instead of
# rotting in an unpaid remote queue. This script plus ops/ci-full.ps1 (which adds
# fmt/clippy, cargo audit, the Postgres-backed #[sqlx::test] run and npm audit) IS the
# merge authority. Nothing lands on main without a green run you watched finish.
#
#   bash scripts/ci-local.sh
#
# Backend note: the release build+test runs in ops/ci-full.ps1, and the box builds and installs
# from the source that gate proved (deploy/server/AUTODEPLOY.md). The old pre-repo deploy gate
# that used to live under /tmp is gone; see the header of deploy/install-binary.sh for why. The
# cargo step below is advisory and only runs a fast slice of the suite - `cargo test --release`
# in the full gate is the gate.
set -uo pipefail
# Resolve the repository root, and REFUSE if it cannot be resolved. The obvious one-liner,
# `cd "$(git rev-parse --show-toplevel)" || exit 2`, is DEAD CODE: when git fails the command
# substitution is empty, and `cd ""` returns 0 without changing directory, so the `|| exit 2`
# branch is unreachable. The script then carries on from whatever directory it happened to start
# in and grades that instead, which for a scan gate means an empty result, which means a pass.
# Measured 2026-09-11: with git off PATH, check-forbidden-names.sh printed
# "OK: no forbidden project/product names." and exited 0 having scanned nothing.
_top=$(git rev-parse --show-toplevel 2>/dev/null)
if [ -z "$_top" ]; then
  echo "CANNOT VERIFY: could not resolve the repository root, so this gate graded nothing." >&2
  exit 2
fi
cd "$_top" || { echo "CANNOT VERIFY: could not enter the repository root $_top." >&2; exit 2; }
fail=0
unverified=0
# Record every step that actually runs, and GRADE its exit code honestly.
#
# Two jobs here. First the inventory: AGENTS.md rule 6 asks that "a step that silently stops
# running would be NOTICED", and nothing enforced that for this script.
#
# Second, rule 7. Every call site is written `run "..." cmd || fail=1`, which records a child that
# exited 2 ("could not verify") identically to one that exited 1 ("found a violation"). Eight of the
# gates this script calls have exit-2 paths, 36 of them between them, so that distinction is real
# and was being thrown away: a run where a gate could not observe its subject reported
# "CI-LOCAL: FAIL" and sent the reader hunting for a violation that does not exist, while a run
# where several could not observe anything looked exactly like one real failure.
#
# A child exiting 2 therefore sets `unverified` and returns 0, so the trailing `|| fail=1` does not
# fire. Every other non-zero is returned unchanged and the existing `|| fail=1` behaves as before,
# so no call site needs to change. The verdict block already ranks FAIL above COULD NOT VERIFY.
STEP_LOG=$(mktemp) || { echo "CANNOT VERIFY: could not create the step inventory file"; exit 2; }
trap 'rm -f "$STEP_LOG"' EXIT
run() {
  echo ""; echo "== $1 =="
  printf '%s\n' "$1" >> "$STEP_LOG"
  shift
  "$@"
  local rc=$?
  if [ "$rc" -eq 2 ]; then
    echo "   (this step COULD NOT VERIFY: exit 2, which is not a pass and not a violation)"
    unverified=1
    return 0
  fi
  return "$rc"
}

# Forward-only gates need the RIGHT base. Their no-arg local mode falls back to
# "the last commit" on a clean tree, which on a multi-commit branch grades one
# commit and silently skips the rest: a violation in an earlier branch commit
# sails through every branch-level run and only dies at land time, inside the
# full gate's merge diff (proven 2026-08-12: the design loop's iter-01 scanner
# carried two vocab hits through a green ci-local exactly this way). On a
# non-main branch with a resolvable origin/main, grade the whole branch range;
# on main and on detached HEADs (gate worktrees, plain checkouts of a sha) the empty
# base keeps today's behavior byte-for-byte.
GATE_BASE=""
if branch=$(git symbolic-ref --short -q HEAD) && [ "$branch" != "main" ]; then
  GATE_BASE=$(git merge-base HEAD origin/main 2>/dev/null || true)
  [ -n "$GATE_BASE" ] && echo "(forward-only gates grade the full branch range: $(git rev-parse --short "$GATE_BASE")...HEAD)"
fi

run "meta: every scan gate refuses when it cannot find the repo root (gate)" bash scripts/check-repo-root-guard.selftest.sh || fail=1
run "style: emdash selftest, verify the verifier first (gate)" bash scripts/check-no-emdash.selftest.sh || fail=1
run "style: no new em/en dashes (gate)" bash scripts/check-no-emdash.sh ${GATE_BASE:+"$GATE_BASE"} || fail=1
run "site rules: tab is Covex and the site has no em dash (verifier first)" bash scripts/check-site-rules.selftest.sh || fail=1
run "site rules: tab is Covex and the site has no em dash (gate)" bash scripts/check-site-rules.sh || fail=1
run "neutrality: no forbidden project/product names (gate)" bash scripts/check-forbidden-names.sh || fail=1
run "separation: identity ratchet selftest (gate)" bash scripts/separation-guard.selftest.sh || fail=1
run "scope: no deferred route, module or router merge in the launch build (gate)" bash scripts/check-mvp-exclusions.sh || fail=1
run "separation: no unrelated organisation or legacy host in the tree, remotes, authors or messages (gate)" bash scripts/separation-guard.sh || fail=1
run "postgres-only: mysql never enters the build (gate)" bash scripts/check-no-mysql.sh || fail=1
run "deps: cargo advisories graded, verifier first (gate)" bash -c 'bash scripts/check-cargo-audit.selftest.sh && bash scripts/check-cargo-audit.sh' || fail=1
run "spa-only: no server rendering (gate for the audit exception)" bash scripts/check-spa-only.sh || fail=1
run "docs: every relative README/doc link resolves (gate)" bash scripts/check-doc-links.sh || fail=1
run "honesty: payment-marker selftest, verify the verifier first (gate)" bash scripts/check-no-payment-just-confirmed.selftest.sh || fail=1
run "honesty: no new payment_just_confirmed (gate)" bash scripts/check-no-payment-just-confirmed.sh ${GATE_BASE:+"$GATE_BASE"} || fail=1
run "honesty: privacy-mixer selftest, verify the verifier first (gate)" bash scripts/check-no-privacy-mixer.selftest.sh || fail=1
run "honesty: no privacy-mixer co-sign dispatch (gate)" bash scripts/check-no-privacy-mixer.sh || fail=1
run "scope: the removed identity circuit stays out of the tree, verifier first (gate)" bash -c 'bash scripts/check-identity-circuit-removed.selftest.sh && bash scripts/check-identity-circuit-removed.sh' || fail=1
run "honesty: banned-vocab selftest, verify the verifier first (gate)" bash scripts/check-banned-vocab.selftest.sh || fail=1
run "honesty: banned vocabulary off the trust surfaces and out of new lines (gate)" bash scripts/check-banned-vocab.sh ${GATE_BASE:+--diff "$GATE_BASE"} || fail=1
run "money: the displayed treasury IS the monitored treasury, verifier first (gate)" bash -c 'bash scripts/check-treasury-address-agreement.selftest.sh && bash scripts/check-treasury-address-agreement.sh' || fail=1
run "edge: the API is proxied on every hostname, never redirected, verifier first (gate)" bash -c 'bash scripts/check-www-api-no-redirect.selftest.sh && bash scripts/check-www-api-no-redirect.sh' || fail=1
run "edge: every security header block is what deploy/security-headers.mjs renders, verifier first (gate)" bash -c 'bash scripts/check-security-headers-parity.selftest.sh && bash scripts/check-security-headers-parity.sh' || fail=1
run "covenant: every TUI filter names a real test, verifier first (gate)" bash -c 'bash scripts/check-covenant-tui-filters.selftest.sh && bash scripts/check-covenant-tui-filters.sh' || fail=1
run "atlas: the covenant Atlas matches its sources, verifier first (gate)" bash -c 'bash scripts/check-covenant-atlas-drift.selftest.sh && bash scripts/check-covenant-atlas-drift.sh' || fail=1
run "atlas: the /atlas page reads the Atlas source byte for byte and types no registry name, verifier first (gate)" bash -c 'bash scripts/check-atlas-frontend-copy.selftest.sh && bash scripts/check-atlas-frontend-copy.sh' || fail=1
run "exposure: the admin console exposure budget matches the schema, verifier first (gate)" bash -c 'bash scripts/check-exposure-budget-drift.selftest.sh && bash scripts/check-exposure-budget-drift.sh' || fail=1
run "console: the read-only console role is generated from the exposure budget and grants nothing wider, verifier first (gate)" bash -c 'bash scripts/check-console-grants-drift.selftest.sh && bash scripts/check-console-grants-drift.sh' || fail=1
run "console: the console port is named by no nginx configuration under deploy/, verifier first (gate)" bash -c 'bash scripts/check-console-port-not-proxied.selftest.sh && bash scripts/check-console-port-not-proxied.sh' || fail=1
run "profile: the field inventory matches its sources and classifies every column by provenance, verifier first (gate)" bash -c 'bash scripts/check-profile-inventory-drift.selftest.sh && bash scripts/check-profile-inventory-drift.sh' || fail=1
run "profile: no person-composed string reaches a URL or markup position, verifier first (gate)" bash -c 'bash scripts/check-profile-strings.selftest.sh && node scripts/check-profile-strings.mjs' || fail=1
run "accounts: the account lifecycle truth table matches its sources, verifier first (gate)" bash -c 'bash scripts/check-account-lifecycle-drift.selftest.sh && bash scripts/check-account-lifecycle-drift.sh' || fail=1
run "price: every stated discount adds up and no shipped surface types a price, verifier first (gate)" bash -c 'bash scripts/check-price-claims.selftest.sh && node scripts/check-price-claims.mjs' || fail=1
run "honesty: no shipped surface claims a charge happens by itself, verifier first (gate)" bash -c 'bash scripts/check-no-automatic-charge-claims.selftest.sh && node scripts/check-no-automatic-charge-claims.mjs' || fail=1
run "actions: descriptors pinned to the Atlas branch-for-branch, verifier first (gate)" bash -c 'bash scripts/check-action-descriptors.selftest.sh && node scripts/check-action-descriptors.mjs' || fail=1
run "packs: hostile-input gauntlet on every covenant pack, verifier first (gate)" bash -c 'bash scripts/check-covenant-packs.selftest.sh && node scripts/check-covenant-packs.mjs' || fail=1
run "deploy: installer refusal and rollback paths all go red on demand (gate)" bash deploy/install-binary.selftest.sh || fail=1
run "deploy: archival reclassification mapping proven, mutation caught (gate)" bash deploy/reclassify-covenants.selftest.sh || fail=1
run "deploy: display-name takedown deletes, re-reads the live service, and goes red when the name is still served (gate)" bash deploy/takedown-display-name.selftest.sh || fail=1
run "ops: the reclassify timer entry point refuses loudly, mutes no verdict (gate)" bash deploy/server/covex-reclassify.selftest.sh || fail=1
run "ops: the on-box freshness and public-surface watchdogs can go red (gate)" bash deploy/server/covex-selfcheck.selftest.sh || fail=1
run "ops: a NEW failure is not swallowed by an old one inside the alert cooldown (gate)" bash deploy/server/covex-alert.selftest.sh || fail=1
run "ops: the auto-deployer refuses a sick box and DIES loudly on a dead credential (gate)" bash deploy/server/covex-autodeploy.selftest.sh || fail=1
run "ops: the Telegram chat is confirmed before it is sealed, and an armed bot is paged for every failing unit (gate)" bash deploy/server/covex-telegram-chat-discover.selftest.sh || fail=1
run "frontend: sandbox guard SELFTEST (proves it can go red)" bash -c 'cd frontend && bash scripts/check-sandbox.selftest.sh' || fail=1
run "frontend: sandbox guard (gate)" bash -c 'cd frontend && node scripts/check-sandbox.mjs' || fail=1
run "design: visual-defect scan, verifier first (gate)" bash -c 'bash tools/design-scan.selftest.sh && node tools/design-scan.mjs' || fail=1
run "perf: no static lucide-react barrel imports, verifier first (gate)" bash -c 'bash scripts/check-no-lucide-barrel.selftest.sh && bash scripts/check-no-lucide-barrel.sh' || fail=1
# (The backfill-public-guard gate died 2026-08-10 with the resolver failover itself:
# there is no public-node mode left to guard - the crawler can only ever talk to our
# own node, so a "never bulk-walk public nodes" check has nothing to observe.)
run "frontend: vitest (gate)" bash -c 'cd frontend && npx vitest run' || fail=1
run "frontend: vite build (gate)" bash -c 'cd frontend && npm run build' || fail=1
# Placed immediately AFTER the build on purpose: it grades frontend/dist/index.html, the file
# nginx actually serves. Run before the build it would read a stale bundle, which is the false
# green it exists to prevent.
run "csp: pinned inline-script hashes match the built html, verifier first (gate)" bash -c 'bash scripts/check-csp-inline-hashes.selftest.sh && node scripts/check-csp-inline-hashes.mjs' || fail=1
# Same placement rule, same reason: it enumerates the origins the BUILT bundle can reach and
# demands the policy account for every one. This is the gate that found the promotion would
# have cut both websocket nodes out of the in-browser recovery path.
run "csp: built bundle reaches no origin the policy forbids, verifier first (gate)" bash -c 'bash scripts/check-csp-origins.selftest.sh && node scripts/check-csp-origins.mjs' || fail=1
# The header SET, per block. The config repeats its headers in seven blocks because a location
# that sets any add_header inherits none of the server-level ones, and that asymmetry has already
# shipped a header to some blocks and not others. This also pins the one deliberate omission:
# X-Frame-Options must stay OUT of /embed/, whose widget other sites are meant to frame.
run "security: every header block carries the whole set, embed carve-out intact, verifier first (gate)" bash -c 'bash scripts/check-security-headers.selftest.sh && bash scripts/check-security-headers.sh' || fail=1
# The API vhost is a SEPARATE, hand-maintained config: the renderer owns the site and staging
# files, and the gate above defaults to the site config, so nothing inspected the API at all.
# It was serving no Permissions-Policy on the wire while that gate reported OK.
run "deploy: API header gate SELFTEST (proves it can go red)" bash scripts/check-api-headers.selftest.sh || fail=1
run "deploy: the API vhost carries the whole header set (gate)" bash scripts/check-api-headers.sh || fail=1
# The browser asset graph is measured on the artifact the step above just built, so this step
# stays directly after it (the same ordering the cold-tool gates below rely on). ONE browser
# regeneration serves both the selftest and the gate: the generator writes it to a scratch
# file, the selftest proves the gate goes red on planted mutations against it, and the gate
# then compares it with the committed document. The gate itself refuses a supplied file whose
# build stamp is not this artifact's, so the shortcut cannot grade a stale measurement.
# MSYS_NO_PATHCONV: Git Bash would otherwise rewrite route keys such as "/" into Windows paths.
run "security: the browser asset graph is measured, not remembered - verifier first (gate)" bash -c '
  export MSYS_NO_PATHCONV=1
  R=$(mktemp -d) || exit 2
  RN=$R; command -v cygpath >/dev/null 2>&1 && RN=$(cygpath -m "$R")
  node frontend/scripts/measure-asset-graph.mjs --target local --out "$RN/asset-graph.local.json" || exit $?
  bash scripts/check-asset-graph-drift.selftest.sh --regenerated "$R/asset-graph.local.json" || exit $?
  bash scripts/check-asset-graph-drift.sh --regenerated "$R/asset-graph.local.json"
' || fail=1
# The report-only candidate against the measurement, both ways, then against the browser: every
# policy value traces to a measured line and every measured origin has a directive (no browser),
# and the candidate attached to every page reports zero enforceable violations (browser).
run "csp: the report-only candidate traces to the measurement both ways, verifier first (gate)" bash -c 'bash scripts/check-csp-traces-measurement.selftest.sh && node scripts/check-csp-traces-measurement.mjs' || fail=1
run "csp: the candidate reports zero enforceable violations in a real browser, verifier first (gate)" bash -c 'bash scripts/check-csp-candidate-e2e.selftest.sh' || fail=1
run "cold-tool: claimability matrix matches KIND_CLAIM_MATRIX (gate)" bash -c 'cd frontend && npm run check:cold-tool' || fail=1
run "cold-tool: satisfier matches cross-language golden (gate)" bash -c 'cd frontend && npm run check:cold-tool-satisfier' || fail=1
run "cold-tool: wasm-glue gate SELFTEST (proves it can go red)" bash -c 'cd frontend && bash scripts/check-cold-tool-wasm-glue.selftest.sh' || fail=1
run "cold-tool: built tool can actually initialize wasm and sign (gate)" bash -c 'cd frontend && npm run check:cold-tool-wasm-glue' || fail=1
# BLOCKING since 2026-09-08, and this is why. eslint was advisory here, so a merge that left
# behind an identifier no longer defined (tierPrices, removed when pricing moved to EUR) went
# to production and crashed the pricing page with "tierPrices is not defined". 3035 unit tests
# passed, because nothing renders that page with a renewal-due status, and the page-level
# suites SSR only the exported sub-components. no-undef catches that class everywhere without
# rendering anything, which no test here can do. An advisory gate is not a gate.
run "frontend: eslint (BLOCKING: no-undef is the merge-artifact guard)" bash -c 'cd frontend && npm run lint' || fail=1
if command -v cargo >/dev/null 2>&1; then
  # A FAST, DATABASE-FREE slice. The full suite lives in ops/ci-full.ps1, which stands up a
  # Postgres; the three modules named here are pure.
  #
  # THIS STEP HAD NEVER RUN A SINGLE TEST until 2026-08-10. Two faults, both worth keeping in
  # view because they are the same shape as the ones rule 6 in AGENTS.md is written about:
  #
  #   1. The filters were POSITIONAL. `cargo test` accepts exactly ONE TESTNAME, so passing two
  #      of them ("signer:: main::") failed argument parsing with
  #      `error: unexpected argument 'main::' found`
  #      before running anything at all, and the trailing `|| echo "(advisory...)"` swallowed the
  #      failure so CI-LOCAL still printed PASS. `git log -L` shows the line has carried multiple
  #      positional filters since the initial commit. Filters now go after `--`, where libtest
  #      receives them, and libtest does accept several.
  #   2. `main::` matched no test whatsoever - there is no `main` test module - which is exactly
  #      the trap the old note about `games::` described while the line itself was broken.
  #
  # It is a gate now rather than advisory: these tests need nothing but a compiler, so "they did
  # not run" is a real failure, not a local inconvenience.
  #
  # `signer::` was dropped from the filter list on 2026-09-07 when backend/src/signer.rs was
  # deleted with the server-side signing route. A filter that can no longer match anything is
  # fault 2 above wearing a different name, and the non-vacuous check below counts the WHOLE
  # run, so a permanently-empty filter would hide behind the other modules rather than fail.
  run "backend: cargo test, fast slice (gate)" bash -c '
    cd backend || exit 2
    # phase54_ is the non-ZK fuzz (crawler, indexer, metrics, malformed witness, redeem cap).
    # ZK reject fuzz is not in this filter. ZK_FUZZ stays HUMAN-GATED until Phase 5.3.
    if ! out=$(cargo test --release -p covex-backend --bin covex-backend -- \
                 server_signing_key_refusal_tests:: mainnet_preflight_tests:: \
                 atlas_antifp_tests:: action_witness_corpus:: covenant_pack_fixtures:: \
                 phase54_ 2>&1); then
      printf "%s\n" "$out" | tail -30
      exit 1
    fi
    printf "%s\n" "$out" | tail -3
    # NON-VACUOUS. A filter that matches nothing prints "0 passed" and exits 0, which is precisely
    # how this step managed to look healthy while grading nothing. Demand that tests really ran.
    ran=$(printf "%s\n" "$out" | sed -n "s/^test result: ok\. \([0-9][0-9]*\) passed.*/\1/p" | head -1)
    if [ -z "$ran" ] || [ "$ran" -eq 0 ]; then
      echo "VERIFY: the filters matched no tests, so this step graded nothing."
      exit 2
    fi
    echo "backend fast slice: $ran test(s) actually ran."
  ' || fail=1
else
  echo ""; echo "== backend: cargo test, fast slice =="
  echo "backend: cargo test, fast slice (gate)" >> "$STEP_LOG"
  echo "VERIFY: cargo is not available, so the backend slice graded nothing."
  echo "(ops/ci-full.ps1 runs the real build and full suite)"
  unverified=1
fi

# --- step inventory: did every step this script promises actually run? --------------------------
# A run that grades 40 steps and a run that grades 60 both print PASS, and nothing distinguishes
# them. AGENTS.md rule 6 asks that "a step that silently stops running would be NOTICED"; for
# hosted CI that job belonged to check-ci-gates-ran.sh, deleted 2026-09-06 with the last workflow
# file, and nothing took it over here. scripts/ci-local.steps is the committed expectation.
STEP_MANIFEST="scripts/ci-local.steps"
if [ ! -f "$STEP_MANIFEST" ]; then
  echo ""
  echo "CANNOT VERIFY: $STEP_MANIFEST is missing, so a step that stopped running could not be noticed."
  unverified=1
else
  STEP_MISSING=$(comm -23 <(sort -u "$STEP_MANIFEST") <(sort -u "$STEP_LOG"))
  STEP_EXTRA=$(comm -13 <(sort -u "$STEP_MANIFEST") <(sort -u "$STEP_LOG"))
  if [ -n "$STEP_MISSING" ]; then
    echo ""
    echo "STEP INVENTORY: expected step(s) did NOT run. A gate that stops running is a gate you no"
    echo "longer have, and this run would otherwise have reported a pass over a smaller set:"
    printf '%s\n' "$STEP_MISSING" | sed 's/^/    /'
    fail=1
  fi
  if [ -n "$STEP_EXTRA" ]; then
    echo ""
    echo "STEP INVENTORY: step(s) ran that $STEP_MANIFEST does not list. If you added a gate, add it"
    echo "there too, so the next deletion is still noticed:"
    printf '%s\n' "$STEP_EXTRA" | sed 's/^/    /'
    fail=1
  fi
  if [ -z "$STEP_MISSING" ] && [ -z "$STEP_EXTRA" ]; then
    echo ""
    echo "STEP INVENTORY: all $(sort -u "$STEP_MANIFEST" | wc -l | tr -d ' ') expected step(s) ran."
  fi
fi

echo ""
if [ "$fail" != 0 ]; then
  echo "============================="
  echo " CI-LOCAL: FAIL - fix before pushing"
  echo "============================="
  exit 1
fi
if [ "$unverified" != 0 ]; then
  # Rule 7: a stage that could not OBSERVE what it grades is not a pass. This branch exists
  # because the cargo-absent path below used to fall straight through to PASS, so a machine
  # with cargo merely off PATH printed "safe to push" having graded no backend test at all.
  echo "============================="
  echo " CI-LOCAL: COULD NOT VERIFY - this is NOT a pass"
  echo "============================="
  exit 2
fi
echo "============================="
echo " CI-LOCAL: PASS - safe to push"
echo "============================="
