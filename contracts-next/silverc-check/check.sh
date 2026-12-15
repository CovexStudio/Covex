#!/bin/bash
# Compile every exported case on the pinned silverc and compare with the test harness bytecode.
# Usage: check.sh <contracts-next dir> [silverc]
D=${1:-/srv/covex/studio/contracts-next}; SC=${2:-/usr/local/bin/silverc}
echo "silverc sha256: $(sha256sum $SC | cut -c1-64)"
T=$(mktemp -d); fail=0
for c in $D/silverc-check/*.ctor.json; do
  n=$(basename $c .ctor.json); f=$(cat $D/silverc-check/$n.src)
  case $f in chess_*) s=$D/chess/$f;; *) s=$D/kas-jan-2027/$f;; esac
  if ! $SC $s --ctor $c -o $T/$n.json >$T/$n.log 2>&1; then echo "FAIL compile $n"; cat $T/$n.log; fail=1; continue; fi
  got=$(python3 -c "import json,sys;d=json.load(open('$T/$n.json'));x=list(d['contracts'].values())[0];print(bytes(x['compiled']['bytecode']).hex())")
  if [ "$got" == "$(cat $D/silverc-check/$n.hex)" ]; then echo "OK   $n $(( ${#got} / 2 )) bytes"; else echo "DIFF $n"; fail=1; fi
done
rm -rf $T; exit $fail
