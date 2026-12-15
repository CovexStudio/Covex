#!/usr/bin/env bash
# MVP launch-scope gate.
#
# The launch build ships chain-enforced covenant templates only. Deferred
# surfaces (games, poker, payment channels, prediction/bundled markets) are
# preserved on the feature/deferred branch and must never be registered in the
# live router again without a deliberate scope change.
#
# This gate scans ROUTE REGISTRATIONS in the backend source, not prose: it looks
# for axum `.route("<path>", ...)` and `.merge(<module>::…_routes())` calls, so a
# doc comment or a kept enum variant naming a deferred primitive does not trip
# it. Runs in CI; also runnable locally:
#
#   scripts/check-mvp-exclusions.sh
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

SRC="backend/src"
FAIL=0

# 1) Deferred route paths registered via .route("…")
#    Matches the path segment inside a route registration only.
ROUTE_HITS=$(git grep -nIE '\.route\(\s*"[^"]*/(games|poker|channel|covenant/market|covenant/bundle)' -- "$SRC" || true)
if [ -n "$ROUTE_HITS" ]; then
  echo "FAIL: a deferred route is registered in the live router:"
  echo "$ROUTE_HITS"
  FAIL=1
fi

# 2) Deferred router modules merged into the live router.
MERGE_HITS=$(git grep -nIE '\.merge\(\s*(games|poker|channel|market)(_routes)?::' -- "$SRC" || true)
if [ -n "$MERGE_HITS" ]; then
  echo "FAIL: a deferred router module is merged into the live router:"
  echo "$MERGE_HITS"
  FAIL=1
fi

# 3) The deferred modules themselves must not be back in the crate.
for m in games poker channel referee referee_zk; do
  if [ -f "$SRC/$m.rs" ]; then
    echo "FAIL: deferred module $SRC/$m.rs is back in the tree (it belongs on feature/deferred)."
    FAIL=1
  fi
  MOD_HIT=$(git grep -nIE "^\s*(pub )?mod\s+$m\s*;" -- "$SRC" || true)
  if [ -n "$MOD_HIT" ]; then
    echo "FAIL: deferred module '$m' is declared in the crate:"
    echo "$MOD_HIT"
    FAIL=1
  fi
done

if [ "$FAIL" -ne 0 ]; then
  echo "MVP EXCLUSION GATE: FAIL"
  exit 1
fi
echo "MVP EXCLUSION GATE: clean (no deferred routes, merges, or modules in the launch build)."
