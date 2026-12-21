#!/usr/bin/env bash
# Requires unprivileged user namespaces, Kaspad 2.1, matching RPC protos and grpcio-tools.
set -euo pipefail
export FRONTEND="$(cd "$(dirname "$0")/../frontend" && pwd)"
export PYTHON="$(command -v "${PYTHON:-python3}")"
export NODE_BIN="$(realpath "${KASPAD:?Select the verified Kaspad 2.1 executable}")"
proto="${KASPA_SOURCE:?Select the matching Rusty Kaspa source checkout}/rpc/grpc/core/proto"
test -f "$proto/messages.proto"
modes=(--interleaved --witness --confirmed --rapid)
if [[ -n "${SILVERC_PATH:-}" || -n "${ARGENTC_PATH:-}" ]]; then
  export SILVERC_PATH="$(realpath "${SILVERC_PATH:?Set both compiler paths}")"
  export ARGENTC_PATH="$(realpath "${ARGENTC_PATH:?Set both compiler paths}")"
  test -x "$SILVERC_PATH" && test -x "$ARGENTC_PATH" || exit 1
  modes+=(--compiled --compiled-argent --compiled-raw)
else
  echo 'Skipping compiled cases. Set both SILVERC_PATH and ARGENTC_PATH to run them.'
fi
umask 077
dir=$(mktemp -d)
trap 'rm -rf -- "$dir"' EXIT
cp "$FRONTEND/../scripts/check-spend-simnet.py" "$dir/test.py"
"$PYTHON" -m grpc_tools.protoc -I "$proto" --python_out="$dir" --grpc_python_out="$dir" "$proto"/*.proto
cd "$dir"
export COVEX_SIM_WORK="$dir"
unshare -Urn bash -eus -- "${modes[@]}" <<'ISOLATED'
ip link set lo up
test "$(ip -o link show | cut -d: -f2 | xargs)" = lo
test "$("$NODE_BIN" --version)" = 'kaspad 2.1.0'
for mode in "$@"; do
  "$NODE_BIN" --simnet --appdir="$PWD/$mode" --disable-upnp --nodnsseed --outpeers=0 --utxoindex \
    --rpclisten=127.0.0.1:29110 --listen=127.0.0.1:29111 --enable-unsynced-mining --ram-scale=.3 >"node-$mode.log" 2>&1 &
  pid=$!
  trap 'kill -INT "$pid" 2>/dev/null || true; wait "$pid" || true' EXIT
  "$PYTHON" -u test.py "$mode"
  kill -INT "$pid"
  wait "$pid" || { test "$?" = 130; }
  trap - EXIT
done
ISOLATED
