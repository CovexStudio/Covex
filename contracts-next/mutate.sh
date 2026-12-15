#!/bin/bash
# Mutation check: each mutation removes one safety line; the suite must then FAIL.
source ~/.cargo/env
cd /workspace/gb2-backend/ss/silverscript-master
BIN=$(ls -t target/release/deps/covex_chess_tests-* 2>/dev/null | grep -v '\.d$' | head -1)
[ -z "$BIN" ] && BIN=$(ls -t target/release/build/silverscript-lang/*/out/covex_chess_tests-* | grep -v '\.d$' | head -1)
run_mut() {
  T=$(mktemp -d); cp /workspace/gb2-backend/contracts-next/chess/*.sil $T/
  python3 - "$T/$1" "$2" <<'PY'
import sys; p,l=sys.argv[1],sys.argv[2]; s=open(p).read(); assert l in s,(p,l); open(p,'w').write(s.replace(l,'',1))
PY
  if COVEX_CHESS_DIR=$T $BIN --test-threads 8 >/tmp/mut.log 2>&1; then echo "SURVIVED  $1 :: $2"; else echo "killed    $1 :: $2"; fi
  rm -rf $T
}
run_mut chess_mux.sil 'require(tx.daa >= last_daa);'
run_mut chess_mux.sil 'require(this.ageDaa >= elapsed);'
run_mut chess_mux.sil 'require(last_daa >= last_move_daa + elapsed);'
run_mut chess_mux.sil 'require(elapsed < white_left);'
run_mut chess_mux.sil 'require(elapsed >= 0);'
run_mut chess_mux.sil 'require(this.ageDaa >= mover_left);'
run_mut chess_mux.sil 'require(tx.outputs[0].value == game_value);'
run_mut chess_mux.sil 'require(tx.outputs[0].scriptPubKey == byte[](white_spk));'
run_mut chess_mux.sil 'require(tx.outputs[1].value == black_share);'
run_mut chess_mux.sil 'require(status != 0 /*LIVE*/);'
run_mut chess_mux.sil 'require(byte[](pk) == byte[](white_player));'
run_mut chess_open.sil 'require(tx.inputs[this.activeInputIndex].value == deposit);'
run_mut chess_open.sil 'require(tx.outputs[output_idx].value == deposit * 2);'
run_mut chess_open.sil 'require(byte[](joiner_pk) != byte[](opener_pk));'
run_mut chess_open.sil 'require(checkSig(s, joiner_pk));'
run_mut chess_open.sil 'require(tx.daa >= start_daa);'
run_mut chess_open.sil 'require(checkSig(s, pubkey(opener_pk)));'
run_mut chess_open.sil 'require(tx.outputs[0].scriptPubKey == byte[](opener_spk));'
run_mut chess_open.sil 'require(tx.outputs[0].value + CANCEL_FEE_CAP >= tx.inputs[this.activeInputIndex].value);'
run_mut chess_pawn.sil 'require(this.ageDaa >= mover_left);'
run_mut chess_diag.sil 'require(this.ageDaa >= mover_left);'
run_mut chess_mux.sil 'require(tx.outputs[1].scriptPubKey == byte[](black_spk));'
run_mut chess_knight.sil 'require(this.ageDaa >= mover_left);'
run_mut chess_castle_challenge.sil 'require(this.ageDaa >= mover_left);'
run_mut chess_king.sil 'require(this.ageDaa >= mover_left);'
