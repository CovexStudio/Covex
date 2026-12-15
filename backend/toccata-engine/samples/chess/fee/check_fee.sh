#!/bin/bash
set -euo pipefail
SC=${SILVERC_PATH:-/usr/local/bin/silverc}
CN=${1:-/srv/covex/studio/contracts-next}
EXPECTED_SHA="1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f"
ACTUAL_SHA=$(sha256sum "$SC" | cut -c1-64)
echo "silverc sha256: $ACTUAL_SHA"
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  echo "FAIL silverc sha256 mismatch"
  exit 1
fi
expect() {
  local n=$1 want=$2
  local got=$(wc -c < "$CN/silverc-check/$n.hex")
  # hex file is 2 chars per byte plus newline
  local bytes=$(( (got - 1) / 2 ))
  if [ "$bytes" -eq "$want" ]; then
    echo "OK   $n $bytes bytes"
  else
    echo "FAIL $n $bytes bytes (want $want)"
    exit 1
  fi
}
# Byte-for-byte compile is already in silverc-check/check.sh. This only confirms the fee pin sizes.
expect chess_mux 3199
expect chess_open_10min 1002
expect chess_open_30min 1002
expect chess_pawn 2282
expect chess_knight 1917
expect chess_vert 2449
expect chess_horiz 2448
expect chess_diag 2415
expect chess_king 1944
expect chess_castle 1981
expect chess_castle_challenge 2072
echo "OK   fee pin sizes"
