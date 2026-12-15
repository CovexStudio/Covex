#!/bin/bash
set -euo pipefail
SC=${SILVERC_PATH:-/usr/local/bin/silverc}
TE=${1:-/srv/covex/studio/backend/toccata-engine}
CN=${2:-/srv/covex/studio/contracts-next}
EXPECTED_SHA="1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f"
ACTUAL_SHA=$(sha256sum "$SC" | cut -c1-64)
echo "silverc sha256: $ACTUAL_SHA"
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  echo "FAIL silverc sha256 mismatch"
  exit 1
fi

T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT

python3 - << PY
import json
z32 = [0]*32
z33 = [0]*33
z64 = [0]*64
z4 = [0]*4
z288 = [0]*288

with open("$T/open.ctor.json", "w") as f:
    json.dump([
        {"kind":"bytes","value":z32},
        {"kind":"int","value":1000000},
        {"kind":"int","value":1000},
        {"kind":"int","value":6000},
        {"kind":"int","value":1},
        {"kind":"int","value":10000},
        {"kind":"bytes","value":z32},
        {"kind":"bytes","value":z32},
    ], f)

with open("$T/clock.ctor.json", "w") as f:
    json.dump([
        {"kind":"bytes","value":z32},
        {"kind":"int","value":6000},
        {"kind":"int","value":18000},
        {"kind":"int","value":0},
        {"kind":"bytes","value":z32},
        {"kind":"bytes","value":z32},
        {"kind":"int","value":10000},
    ], f)

with open("$T/mux443.ctor.json", "w") as f:
    json.dump([
        {"kind":"bytes","value":z32},
        {"kind":"bytes","value":z288},
        {"kind":"bytes","value":z32},
        {"kind":"bytes","value":z32},
        {"kind":"bytes","value":z64},
        {"kind":"int","value":0},
        {"kind":"int","value":0},
        {"kind":"int","value":6000},
        {"kind":"bytes","value":z4},
        {"kind":"int","value":-1},
        {"kind":"int","value":-1},
        {"kind":"int","value":-1},
        {"kind":"int","value":0},
        {"kind":"int","value":0},
        {"kind":"int","value":3},
    ], f)
PY

for pair in \
  "sample_chess_open:$TE/samples/chess/open/chess_open.sil:$T/open.ctor.json" \
  "sample_chess_clock:$TE/samples/chess/clock/chess_clock.sil:$T/clock.ctor.json" \
  "vendored_443d519e_mux:$TE/samples/chess/443d519e/chess_mux.sil:$T/mux443.ctor.json"; do
  name=${pair%%:*}
  rest=${pair#*:}
  sil=${rest%%:*}
  ctor=${rest#*:}
  "$SC" "$sil" --ctor "$ctor" -o "$T/$name.json" > "$T/$name.log" 2>&1
  nbytes=$(python3 -c "import json;d=json.load(open('$T/$name.json'));x=list(d['contracts'].values())[0];print(len(x['compiled']['bytecode']))")
  echo "OK   $name $nbytes bytes"
done

for c in "$CN"/silverc-check/chess_*.ctor.json; do
  n=$(basename "$c" .ctor.json)
  f=$(cat "$CN/silverc-check/$n.src")
  "$SC" "$CN/chess/$f" --ctor "$c" -o "$T/$n.json" > "$T/$n.log" 2>&1
  got=$(python3 -c "import json;d=json.load(open('$T/$n.json'));x=list(d['contracts'].values())[0];print(bytes(x['compiled']['bytecode']).hex())")
  if [ "$got" == "$(cat "$CN/silverc-check/$n.hex")" ]; then
    echo "OK   $n $(( ${#got} / 2 )) bytes"
  else
    echo "DIFF $n"
    exit 1
  fi
done

# O-03 fee pins: additional sizes, original samples above stay unchanged.
FEE_CHECK="$(dirname "$0")/fee/check_fee.sh"
if [ -x "$FEE_CHECK" ]; then
  bash "$FEE_CHECK" "$CN"
fi
