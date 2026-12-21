#!/usr/bin/env bash
# The simnet-only test fixture mines and spends synthetic coins. The inventory reader never submits.
set -euo pipefail
umask 077
export FRONTEND="$(cd "$(dirname "$0")/../frontend" && pwd)"
export PYTHON="$(command -v "${PYTHON:-python3}")"
export NODE_BIN="$(realpath "${KASPAD:?Select the verified kaspad 2.3.0 executable}")"
proto="${KASPA_SOURCE:?Select the matching Rusty Kaspa source checkout}/rpc/grpc/core/proto"
test -f "$proto/messages.proto"
dir=$(mktemp -d)
trap 'rm -rf -- "$dir"' EXIT
cp "$FRONTEND/../scripts/"{check-spend-simnet.py,native_inventory.py,check-native-inventory.py} "$dir/"
"$PYTHON" -m grpc_tools.protoc -I "$proto" --python_out="$dir" --grpc_python_out="$dir" "$proto"/*.proto
cd "$dir"
export COVEX_SIM_WORK="$dir"
unshare -Urn bash -eus <<'ISOLATED'
ip link set lo up
test "$(ip -o link show | cut -d: -f2 | xargs)" = lo
test "$("$NODE_BIN" --version)" = 'kaspad 2.3.0'
for mode in seed address covenant; do
  extra=()
  # Restart separate copies of the same cleanly stopped synthetic UTXO database.
  if [[ "$mode" != seed ]]; then
    cp -a --reflink=auto seed "$mode"
  fi
  if [[ "$mode" == covenant ]]; then
    extra+=(--covenant-index)
  fi
  start=$(date +%s%N)
  "$NODE_BIN" --simnet --appdir="$PWD/$mode" --disable-upnp --nodnsseed --outpeers=0 --utxoindex "${extra[@]}" \
    --rpclisten=127.0.0.1:29110 --listen=127.0.0.1:29111 --enable-unsynced-mining --ram-scale=.3 \
    </dev/null >"node-$mode.log" 2>&1 &
  pid=$!
  trap 'kill -INT "$pid" 2>/dev/null || true; wait "$pid" || true' EXIT
  "$PYTHON" -u check-native-inventory.py "$mode" "$start"
  grep -E '^Vm(HWM|RSS):' "/proc/$pid/status"
  kill -INT "$pid"
  wait "$pid" || { test "$?" = 130; }
  trap - EXIT
  echo "$mode UTXO index apparent bytes $(du -sb "$mode/kaspa-simnet/datadir/utxoindex" |cut -f1)"
  grep -iE 'resyncing|resynced|resync completed|Covenant index' "node-$mode.log" || true
done
ISOLATED
