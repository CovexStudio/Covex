#!/usr/bin/env bash
# Linux Cargo runner, only inside an existing isolated, disposable lab.
set -euo pipefail
: "${COVEX_REFERENCE_FIXTURES:?Set the private fixture directory}"
: "${SILVERC_PATH:?Set the pinned compiler path}"
root=$(cd "$(dirname "$0")/.." && pwd)
target="$root/backend/tests/fixtures"
if [[ $# -lt 1 || ! -x "$1" || ! -d "$target" || -L "$target" ]]; then
    echo "Expected a compiled test and an ordinary fixture directory" >&2
    exit 2
fi
# Do not run any test with a route off the lab network.
ip -j -d link show | python3 -c '
import json, sys
links = json.load(sys.stdin)
if not any(link.get("ifname") == "lo" for link in links) or any(
    link.get("ifname") != "lo" and (
        link.get("ifname") != "testonly" or link.get("linkinfo", {}).get("info_kind") != "dummy"
    ) for link in links
):
    sys.exit("Run the suite in an isolated network namespace")
'
for family in -4 -6; do
    routes=$(ip "$family" route list default)
    if [[ -n "$routes" ]]; then
        echo "Unexpected default route" >&2
        exit 2
    fi
done
exec unshare --mount --propagation private bash -euo pipefail -c '
    target=$1
    checker=$2
    shift 2
    mount --bind "$COVEX_REFERENCE_FIXTURES" "$target"
    mount -o remount,bind,ro "$target"
    python3 -B "$checker" --fixtures "$target" --silverc "$SILVERC_PATH" >&2
    exec "$@"
' -- "$target" "$root/scripts/check-reference-fixtures.py" "$@"
