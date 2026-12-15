#!/usr/bin/env bash
# COVEX node health check - the canonical replacement for the ad-hoc ~/node-health.sh.
#
# Fixes the silent step-3 failure of the old script: every step either prints a real value
# or FAILS LOUDLY with a nonzero exit. Nothing here can produce a blank line and exit 0.
set -uo pipefail

STATUS_URL="${COVEX_STATUS_URL:-http://127.0.0.1:3006/status}"
RC=0
step_fail() { echo "    FAILED: $*"; RC=1; }

echo "--- COVEX NODE HEALTH CHECK ---"
date -R

echo "[1/5] services (systemd):"
for svc in covex-kaspad covex-backend; do
    STATE="$(systemctl is-active "$svc" 2>/dev/null || true)"
    echo "    $svc: ${STATE:-unknown}"
    [ "$STATE" = "active" ] || step_fail "$svc is not active"
done

echo "[2/5] backend status endpoint:"
if STATUS_JSON="$(curl -fsS --max-time 10 "$STATUS_URL")"; then
    echo "    reachable at $STATUS_URL"
else
    step_fail "unreachable at $STATUS_URL"
    STATUS_JSON=""
fi

echo "[3/5] mainnet node sync (authoritative, from the backend):"
if [ -n "$STATUS_JSON" ] && command -v jq >/dev/null; then
    if SYNC="$(jq -er '.node_sync.mainnet' <<<"$STATUS_JSON" 2>&1)"; then
        CONNECTED="$(jq -r '.connected' <<<"$SYNC")"
        STALLED="$(jq -r '.stalled' <<<"$SYNC")"
        REASON="$(jq -r '.stall_reason' <<<"$SYNC")"
        BEHIND="$(jq -r '.behind_daa' <<<"$SYNC")"
        TIP_AGE="$(jq -r '.tip_unchanged_secs' <<<"$SYNC")"
        DAA="$(jq -r '.tip_daa' <<<"$SYNC")"
        echo "    connected=$CONNECTED stalled=$STALLED behind_daa=$BEHIND tip_daa=$DAA tip_unchanged_secs=$TIP_AGE"
        if [ "$CONNECTED" != "true" ]; then step_fail "node DISCONNECTED";
        elif [ "$STALLED" != "false" ]; then step_fail "node STALLED: $REASON";
        elif [ "$BEHIND" != "0" ]; then step_fail "node $BEHIND DAA behind tip";
        else echo "    verdict: SYNCED"; fi
    else
        step_fail "could not parse .node_sync.mainnet from status JSON: $SYNC"
    fi
else
    step_fail "no status JSON or jq missing - sync NOT verified"
fi

echo "[4/5] kaspad wRPC port (borsh):"
# The backend's configured URL is the truth; 16111 is the P2P port, NOT an RPC endpoint.
WRPC="$(systemctl show covex-backend --property=Environment 2>/dev/null \
    | tr ' ' '\n' | sed -n 's/^KASPA_WRPC_URL_MAINNET=//p' | head -n1)"
PORT="$(sed -n 's#.*:\([0-9]\+\)$#\1#p' <<<"${WRPC:-}")"
PORT="${PORT:-17310}"
if timeout 3 bash -c "exec 3<>/dev/tcp/127.0.0.1/$PORT" 2>/dev/null; then
    echo "    port $PORT listening (${WRPC:-code default})"
else
    step_fail "wRPC port $PORT not accepting connections"
fi

echo "[5/5] backend health verdict:"
HEALTH="$(curl -fsS --max-time 10 "${STATUS_URL%/status}/health" 2>/dev/null | jq -r '.status' 2>/dev/null)"
echo "    /health status: ${HEALTH:-unreadable}"
[ "$HEALTH" = "ok" ] || step_fail "backend /health is not ok"

if [ "$RC" -eq 0 ]; then echo "--- ALL CHECKS PASSED ---"; else echo "--- CHECKS FAILED (see above) ---"; fi
exit "$RC"
