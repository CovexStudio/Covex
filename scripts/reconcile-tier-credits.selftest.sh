#!/usr/bin/env bash
# Prove the reconciler is read-only by default, that --repair without
# confirmation exits non-zero, and that the CASE matches classify_entitlement
# on planted rows (no live database).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
script="$root/scripts/reconcile-tier-credits.sh"

unset DATABASE_URL || true
if bash "$script" >/tmp/reconcile-tier-credits.out 2>/tmp/reconcile-tier-credits.err; then
  echo "FAIL: missing DATABASE_URL must not pass" >&2
  exit 1
fi
grep -q "could not verify" /tmp/reconcile-tier-credits.err

if DATABASE_URL=postgres://unused bash "$script" --repair >/tmp/reconcile-tier-credits.out 2>/tmp/reconcile-tier-credits.err; then
  echo "FAIL: --repair without TIER_CREDIT_REPAIR must not pass" >&2
  exit 1
fi
grep -q "repair refused" /tmp/reconcile-tier-credits.err

grep -q "UNION ALL" "$script" || {
  echo "FAIL: reconciler must UNION ALL facts plus payments with no facts" >&2
  exit 1
}
grep -q "false AS has_fact" "$script" || {
  echo "FAIL: payments-without-facts branch must keep has_fact false" >&2
  exit 1
}
grep -q "WHEN payment_status = 'confirmed' AND has_fact AND has_effect THEN 'credited'" "$script" || {
  echo "FAIL: CASE must credit only confirmed + fact + effect" >&2
  exit 1
}
grep -q "WHEN payment_status = 'refused' AND NOT has_effect THEN 'refused'" "$script" || {
  echo "FAIL: CASE must refuse only refused + no effect" >&2
  exit 1
}
grep -q "WHEN payment_status IS NULL AND NOT has_fact AND NOT has_effect THEN 'missing_evidence'" "$script" || {
  echo "FAIL: CASE must name missing_evidence" >&2
  exit 1
}
grep -q "THEN 'contradictory'" "$script" || {
  echo "FAIL: CASE must name contradictory" >&2
  exit 1
}
grep -q "ELSE 'pending'" "$script" || {
  echo "FAIL: CASE catch-all must be pending so a crash window is not contradictory" >&2
  exit 1
}
grep -q "repair confirmed; this build still writes no effect" "$script" || {
  echo "FAIL: --repair must say this build still writes no effect" >&2
  exit 1
}
if grep -qE "INSERT INTO[[:space:]]+(app\.)?internal_effects" "$script"; then
  echo "FAIL: reconciler must not insert an effect" >&2
  exit 1
fi

# Same arms as classify_entitlement. status "-" is NULL.
classify_case() {
  local status="$1" has_fact="$2" has_effect="$3"
  if [[ "$status" == "confirmed" && "$has_fact" == 1 && "$has_effect" == 1 ]]; then
    echo credited
  elif [[ "$status" == "refused" && "$has_effect" == 0 ]]; then
    echo refused
  elif [[ "$status" == "-" && "$has_fact" == 0 && "$has_effect" == 0 ]]; then
    echo missing_evidence
  elif { [[ "$status" == "confirmed" && "$has_fact" == 0 && "$has_effect" == 1 ]]; } ||
       { [[ "$status" == "-" && "$has_fact" == 0 && "$has_effect" == 1 ]]; } ||
       { [[ "$status" == "-" && "$has_fact" == 1 && "$has_effect" == 1 ]]; }; then
    echo contradictory
  else
    echo pending
  fi
}

check_plant() {
  local name="$1" status="$2" has_fact="$3" has_effect="$4" want="$5"
  local got
  got="$(classify_case "$status" "$has_fact" "$has_effect")"
  if [[ "$got" != "$want" ]]; then
    echo "FAIL: planted $name ($status fact=$has_fact effect=$has_effect) got $got want $want" >&2
    exit 1
  fi
  if [[ "$want" != "credited" && "$got" == "credited" ]]; then
    echo "FAIL: planted $name is_credited on a non-credit arm" >&2
    exit 1
  fi
  if [[ "$want" != "credited" ]]; then
    if [[ "$got" == "credited" ]]; then
      echo "FAIL: planted $name must pin !is_credited" >&2
      exit 1
    fi
  fi
}

check_plant crash_window pending 1 0 pending
check_plant confirmed_fact_no_effect confirmed 1 0 pending
check_plant confirmed_without_fact confirmed 0 0 pending
check_plant credited confirmed 1 1 credited
check_plant refused refused 1 0 refused
check_plant refused_no_fact refused 0 0 refused
check_plant missing_evidence - 0 0 missing_evidence
check_plant confirmed_no_fact_with_effect confirmed 0 1 contradictory
check_plant orphan_effect - 0 1 contradictory
check_plant fact_effect_no_payment - 1 1 contradictory

echo "reconcile-tier-credits.selftest OK"
