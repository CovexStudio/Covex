#!/usr/bin/env bash
# The gate always runs raw audits. Prove the known SQL alerts actually return
# a failure before classification, without parking or modifying the config.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 2
if [[ ${COVEX_RUSTSEC_OFFLINE_COMMIT+x} && ${CARGO_NET_OFFLINE:-} != true ]]; then
  echo "CANNOT VERIFY: pinned review requires CARGO_NET_OFFLINE=true" >&2
  exit 2
fi
cfg=backend/.cargo/audit.toml
before=$(sha256sum "$cfg") || exit 2
if ! grep -q 'RUSTSEC-2023-0071' "$cfg" || ! grep -q 'Reviewed 20' "$cfg" ||
   ! grep -q 'cargo tree -i rsa' "$cfg"; then
  echo "SELFTEST: FAIL (missing documented database dependency review)"
  exit 1
fi

bash scripts/check-no-mysql.selftest.sh || exit $?
status=0
bash scripts/check-cargo-audit.sh --selftest || status=$?
after=$(sha256sum "$cfg") || exit 2
if [[ $before != "$after" ]]; then
  echo "CANNOT VERIFY: audit configuration changed"
  exit 2
fi
if (( status != 0 )); then exit "$status"; fi
echo "SELFTEST: PASS (raw SQL alerts, graph, scope, invalid reports and both lockfiles)"
