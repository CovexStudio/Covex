#!/usr/bin/env bash
# Dependency advisories must be graded on every land, not discovered by accident.
#
# Runs `cargo audit` against backend/Cargo.lock. Before 2026-08-11 no gate ran it at all, and
# the first manual run found RUSTSEC-2023-0071 (rsa, Marvin timing sidechannel) sitting in the
# lockfile - unreachable (see backend/.cargo/audit.toml for the evidence), but nothing would
# have said so if it had been real.
#
# Exit codes follow the standing repo rule that "cannot verify" must never look like a pass:
#   0  audit ran and found nothing above the documented exceptions
#   1  audit ran and found a real advisory - fix it or document a dated exception WITH evidence
#   2  audit could not run (tool missing, advisory DB unreachable), so nothing was graded
#
# The 7 "unmaintained/unsound" informational warnings from the upstream node dependency tree
# are warnings, not failures, and stay visible in the output on every run. Do not silence
# them: the day one becomes a real advisory, this gate goes red.
set -u

cd "$(dirname "$0")/.." || exit 2

if ! command -v cargo-audit >/dev/null 2>&1 && ! cargo audit --version >/dev/null 2>&1; then
  echo "CANNOT VERIFY: cargo-audit is not installed, so no advisory was graded."
  echo "               cargo install cargo-audit --locked"
  exit 2
fi

out=$(cd backend && cargo audit 2>&1)
status=$?

# Surface the summary lines either way; the full advisory text is in the output on failure.
printf '%s\n' "$out" | tail -20

if printf '%s\n' "$out" | grep -qiE "couldn't fetch|failed to fetch|error: failed to download|unable to update"; then
  echo "CANNOT VERIFY: the advisory database could not be fetched, so nothing was graded."
  exit 2
fi

if [ "$status" -ne 0 ]; then
  echo "CARGO AUDIT GATE: FAIL (a real advisory is present above the documented exceptions)"
  exit 1
fi

echo "CARGO AUDIT GATE: PASS (advisories graded against backend/.cargo/audit.toml exceptions)"
exit 0
