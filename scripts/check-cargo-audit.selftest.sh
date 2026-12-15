#!/usr/bin/env bash
# Prove the cargo-audit gate can go red BEFORE trusting it (AGENTS.md rule 6).
#
# The known failure to plant is the real one this gate first caught: RUSTSEC-2023-0071 sits in
# backend/Cargo.lock and is suppressed only by the documented exception in
# backend/.cargo/audit.toml. Run the audit WITHOUT that exception and the gate must fail; run
# it WITH the exception and it must pass. A gate that is green both ways grades nothing.
#
# Exit codes: 0 all demands hold; 1 a demand failed; 2 could not observe (tool/db missing).
set -u

cd "$(dirname "$0")/.." || exit 2

if ! cargo audit --version >/dev/null 2>&1; then
  echo "CANNOT VERIFY: cargo-audit is not installed; the selftest observed nothing."
  exit 2
fi

fails=0
ok() { echo "ok   [$1]"; }
bad() { echo "FAIL [$1]"; fails=1; }

# 1. RED: with the exception config moved aside, the known lockfile advisory must fail the
#    audit. cargo-audit has no --config flag; the only way to run without the committed
#    exceptions is to take the file away, so it is moved and ALWAYS restored (trap), and the
#    restore is verified before the verdict.
cfg=backend/.cargo/audit.toml
mv "$cfg" "$cfg.selftest-parked" || { echo "CANNOT VERIFY: could not park $cfg"; exit 2; }
trap 'test -f "$cfg.selftest-parked" && mv -f "$cfg.selftest-parked" "$cfg"' EXIT
out=$(cd backend && cargo audit 2>&1)
status=$?
mv -f "$cfg.selftest-parked" "$cfg" || { echo "CANNOT VERIFY: could not restore $cfg"; exit 2; }
if [ ! -f "$cfg" ]; then echo "CANNOT VERIFY: $cfg missing after restore"; exit 2; fi
if printf '%s\n' "$out" | grep -qiE "couldn't fetch|failed to fetch|unable to update"; then
  echo "CANNOT VERIFY: advisory database unreachable; the selftest observed nothing."
  exit 2
fi
if [ "$status" -ne 0 ] && printf '%s\n' "$out" | grep -q "RUSTSEC-2023-0071"; then
  ok "exception removed: the known advisory goes red, and is the one named"
else
  bad "exception removed: expected red naming RUSTSEC-2023-0071, got exit $status"
fi

# 2. GREEN: with the committed config, the same audit passes (the exception is what passes it,
#    with its evidence recorded beside it).
out=$(cd backend && cargo audit 2>&1)
if [ $? -eq 0 ]; then
  ok "committed config: audit passes on the documented exception"
else
  bad "committed config: audit should pass; output tail: $(printf '%s\n' "$out" | tail -3)"
fi

# 3. The exception file carries its evidence: the id, a review date, and the reachability proof.
if grep -q "RUSTSEC-2023-0071" "$cfg" && grep -q "Reviewed 20" "$cfg" && grep -q "cargo tree -i rsa" "$cfg"; then
  ok "exception is documented with date and evidence"
else
  bad "exception in $cfg is missing its id, review date, or evidence"
fi

if [ "$fails" -ne 0 ]; then
  echo "SELFTEST: FAIL"
  exit 1
fi
echo "SELFTEST: PASS (3 demands: red without the exception, green with it, evidence recorded)."
exit 0
