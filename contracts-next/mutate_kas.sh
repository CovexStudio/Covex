#!/bin/bash
# Mutation check for the KAS Jan 1 2027 event: each run deletes one require line (by line
# number); the test suite must then FAIL ("killed").
source ~/.cargo/env
cd /workspace/gb2-backend/ss/silverscript-master
BIN=$(ls -t target/release/build/silverscript-lang/*/out/covex_kas_event_tests-* | grep -v '\.d$' | head -1)
D=/workspace/gb2-backend/contracts-next/kas-jan-2027
for f in price_event.sil price_receipt.sil; do
  for n in $(grep -nE '^\s*require\(' $D/$f | cut -d: -f1); do
    T=$(mktemp -d); cp $D/*.sil $T/; l=$(sed -n "${n}p" $D/$f | sed 's/^ *//'); sed -i "${n}d" $T/$f
    if COVEX_KAS_DIR=$T $BIN --test-threads 8 >/tmp/mutk.log 2>&1; then echo "SURVIVED  $f:$n :: $l"; else echo "killed    $f:$n :: $l"; fi
    rm -rf $T
  done
done
# Double-guarded pairs (same rule in the state coin and in the receipt): delete both.
pair() {
  T=$(mktemp -d); cp $D/*.sil $T/; sed -i "$2d" $T/price_event.sil; sed -i "$3d" $T/price_receipt.sil
  if COVEX_KAS_DIR=$T $BIN --test-threads 8 >/tmp/mutk.log 2>&1; then echo "SURVIVED  pair $1"; else echo "killed    pair $1"; fi
  rm -rf $T
}
pair "phase final/refund (event:$(grep -n 'require(phase == 3 || phase == 4);' $D/price_event.sil | cut -d: -f1) + receipt)" $(grep -n 'require(phase == 3 || phase == 4);' $D/price_event.sil | cut -d: -f1) $(grep -n 'ev.phase == 3' $D/price_receipt.sil | cut -d: -f1)
pair "two covenant inputs" $(grep -n 'require(OpCovInputCount(cid) == 2);' $D/price_event.sil | cut -d: -f1) $(grep -n 'require(OpCovInputCount(cid) == 2);' $D/price_receipt.sil | cut -d: -f1)
pair "state coin is input 0" $(grep -n 'require(this.activeInputIndex == 0);' $D/price_event.sil | cut -d: -f1) $(grep -n 'require(OpCovInputIdx(cid, 0) == 0);' $D/price_receipt.sil | cut -d: -f1)
