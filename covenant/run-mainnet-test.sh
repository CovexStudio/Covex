#!/usr/bin/env bash
# Run a MAINNET on-chain covenant test - MANUAL ONLY. Nothing schedules this; it runs when a
# human runs it (directly or via covenant/tui.sh). There is deliberately no timer, no loop.
#
#   usage: run-mainnet-test.sh [--dry-run] [--wallet 1|2] [TEST_FILTER]
#     --dry-run      everything except the cargo test (proves env/preflight wiring; 0 KAS)
#     --wallet N     sign with dev wallet 1 (default) or 2
#     TEST_FILTER    cargo test filter; default covenant_onchain_mainnet (the hashlock proof)
#
# Env resolution (first hit wins), so nothing needs exporting by hand:
#   1. variables already exported in the calling environment
#   2. covenant/.env               (working-dir env; gitignored, never committed)
#   3. /etc/covex/onchain-test.env (root:root 0600; canonical on the box)
# The file carries both dev wallets - either the hex inline (COVEX_DEV_WALLET_N_KEY) or a
# path to a root-readable file holding the hex (COVEX_DEV_WALLET_N_KEY_FILE) - plus the two
# ack strings. Pasting them there once IS the standing human authorization; this script never
# invents an ack and never echoes a key.
#
# Preflight refuses to spend against a disconnected/stalled/behind node (backend /status -
# the exact 2026-08-08 node_tip_frozen failure mode). The gate itself is Kaspa consensus:
# every test proves reject(forged) AND accept(real), so a vacuous green is impossible.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(dirname "$SCRIPT_DIR")"
ENV_FILE="${COVEX_ONCHAIN_ENV_FILE:-/etc/covex/onchain-test.env}"
LOCAL_ENV="$SCRIPT_DIR/.env"
STATUS_URL="${COVEX_STATUS_URL:-http://127.0.0.1:3006/status}"

MODE=live; WALLET=1; FILTER=covenant_onchain_mainnet
while [ $# -gt 0 ]; do
    case "$1" in
        --dry-run) MODE=dryrun; shift ;;
        --wallet) WALLET="${2:?--wallet needs 1 or 2}"; shift 2 ;;
        --*) echo "usage: $0 [--dry-run] [--wallet 1|2] [TEST_FILTER]" >&2; exit 2 ;;
        *) FILTER="$1"; shift ;;
    esac
done
case "$WALLET" in 1|2) ;; *) echo "--wallet must be 1 or 2" >&2; exit 2 ;; esac

fail() { echo "REFUSING TO RUN: $*" >&2; exit 1; }

echo "=== covenant on-chain test (mainnet, wallet $WALLET, filter '$FILTER', $MODE) ==="

# ---- 1. Env: shell exports win; else working-dir .env; else the canonical box file. ----
if [ -z "${COVEX_DEV_WALLET_1_KEY:-}${COVEX_DEV_WALLET_1_KEY_FILE:-}" ]; then
    for f in "$LOCAL_ENV" "$ENV_FILE"; do
        if [ -r "$f" ]; then
            # shellcheck disable=SC1090
            set -a; . "$f"; set +a
            echo "env: loaded $f"
            break
        fi
    done
fi

# ---- 2. Resolve BOTH wallets. The selected one becomes the PRIMARY the tests read as
# COVEX_DEV_WALLET_1_KEY; the other becomes COVEX_DEV_WALLET_2_KEY, which the 2-actor
# tests (2-of-2 multisig, the binary oracle select, the table settlement) use as the
# counterparty - those tests SKIP loudly when it is absent.
resolve_key() { # $1 = wallet index; prints the hex key or nothing
    local kv="COVEX_DEV_WALLET_$1_KEY" fv="COVEX_DEV_WALLET_$1_KEY_FILE" k
    k="${!kv:-}"
    if [ -z "$k" ] && [ -n "${!fv:-}" ] && [ -r "${!fv}" ]; then
        k="$(tr -d ' \n\r\t' < "${!fv}")"
    fi
    case "$k" in REPLACE-*|*your_key*) k="" ;; esac
    printf '%s' "$k"
}
OTHER=$((3 - WALLET))
PRIMARY_KEY="$(resolve_key "$WALLET")"
OTHER_KEY="$(resolve_key "$OTHER")"
[ -n "$PRIMARY_KEY" ] \
    || fail "no key for dev wallet $WALLET (unset or still the placeholder - edit $ENV_FILE)"
export COVEX_DEV_WALLET_1_KEY="$PRIMARY_KEY"
if [ -n "$OTHER_KEY" ]; then
    export COVEX_DEV_WALLET_2_KEY="$OTHER_KEY"
    echo "wallets: primary dev-$WALLET, counterparty dev-$OTHER (2-actor tests enabled)"
else
    unset COVEX_DEV_WALLET_2_KEY || true
    echo "wallets: primary dev-$WALLET only (2-actor tests will SKIP)"
fi
unset PRIMARY_KEY OTHER_KEY

[ "${COVEX_ONCHAIN_TEST_ACK:-}" = "yes-run-onchain-tests" ] \
    || fail "COVEX_ONCHAIN_TEST_ACK missing/wrong (in shell or $ENV_FILE)"
[ "${COVEX_ONCHAIN_TEST_MAINNET_ACK:-}" = "i-understand-this-spends-real-kas" ] \
    || fail "COVEX_ONCHAIN_TEST_MAINNET_ACK missing/wrong (in shell or $ENV_FILE)"

# ---- 3. Node sync preflight (authoritative: the backend's own view). ----
command -v jq >/dev/null || fail "jq is required for the sync preflight"
STATUS_JSON="$(curl -fsS --max-time 10 "$STATUS_URL")" \
    || fail "backend status endpoint unreachable at $STATUS_URL"
SYNC="$(jq -er '.node_sync.mainnet' <<<"$STATUS_JSON")" \
    || fail "status JSON has no .node_sync.mainnet - cannot verify sync"
CONNECTED="$(jq -r '.connected' <<<"$SYNC")"
STALLED="$(jq -r '.stalled' <<<"$SYNC")"
STALL_REASON="$(jq -r '.stall_reason' <<<"$SYNC")"
BEHIND="$(jq -r '.behind_daa' <<<"$SYNC")"
TIP_AGE="$(jq -r '.tip_unchanged_secs' <<<"$SYNC")"
echo "node: connected=$CONNECTED stalled=$STALLED behind_daa=$BEHIND tip_unchanged_secs=$TIP_AGE"
[ "$CONNECTED" = "true" ] || fail "backend reports the mainnet node DISCONNECTED"
[ "$STALLED" = "false" ]  || fail "mainnet node is STALLED ($STALL_REASON) - wait for recovery"
[ "$BEHIND" = "0" ]       || fail "mainnet node is $BEHIND DAA behind the tip - wait for sync"

# ---- 4. wRPC URL: explicit export wins; else mirror the running backend's systemd env. ----
# (client_for_network() -> wrpc::url_for_network() reads KASPA_WRPC_URL_MAINNET, then falls back
# to plain KASPA_WRPC_URL. There is NO port default: with neither set it ERRORS instead of
# guessing a node. 16111 is P2P, never RPC.)
if [ -z "${KASPA_WRPC_URL_MAINNET:-}" ]; then
    FROM_UNIT="$(systemctl show covex-backend --property=Environment 2>/dev/null \
        | tr ' ' '\n' | sed -n 's/^KASPA_WRPC_URL_MAINNET=//p' | head -n1 || true)"
    if [ -n "$FROM_UNIT" ]; then
        export KASPA_WRPC_URL_MAINNET="$FROM_UNIT"
        echo "wRPC: using the backend service's KASPA_WRPC_URL_MAINNET ($KASPA_WRPC_URL_MAINNET)"
    else
        if [ -n "${KASPA_WRPC_URL:-}" ]; then
            echo "wRPC: KASPA_WRPC_URL_MAINNET unset; falling back to plain KASPA_WRPC_URL ($KASPA_WRPC_URL)"
        else
            echo "wRPC: neither KASPA_WRPC_URL_MAINNET nor KASPA_WRPC_URL is set - the run will ERROR (no default node)"
        fi
    fi
else
    echo "wRPC: using exported KASPA_WRPC_URL_MAINNET ($KASPA_WRPC_URL_MAINNET)"
fi

# ---- 5. Toolchain. ----
export COVEX_ONCHAIN_RECEIPT_DIR="${COVEX_ONCHAIN_RECEIPT_DIR:-$SCRIPT_DIR/receipts}"
export RUSTUP_HOME="${RUSTUP_HOME:-/opt/rustup}"
export CARGO_HOME="${CARGO_HOME:-/var/lib/covex-autodeploy/cargo}"
TOOLCHAIN_BIN="$RUSTUP_HOME/toolchains/stable-x86_64-unknown-linux-gnu/bin"
[ -d "$TOOLCHAIN_BIN" ] && export PATH="$TOOLCHAIN_BIN:$PATH"
command -v cargo >/dev/null || fail "cargo not found (RUSTUP_HOME=$RUSTUP_HOME)"

if [ "$MODE" = dryrun ]; then
    echo "=== DRY RUN: env + wallet $WALLET + preflight + toolchain all OK; skipping cargo (0 KAS moved) ==="
    exit 0
fi

echo "=== preflight PASSED - running '$FILTER' (txids will print live) ==="
cd "$REPO_ROOT/backend"
exec cargo test --release --bin covex-backend "$FILTER" -- \
    --ignored --nocapture --test-threads=1
