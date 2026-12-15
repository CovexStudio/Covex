#!/usr/bin/env bash
# Covex console-port gate: the admin console is LOOPBACK ONLY, reached over an SSH tunnel, and
# nginx must never proxy it. This gate holds that promise on the edge configuration:
#
#   1. The console port is read from the one place that defines it, the DEFAULT_CONSOLE_BIND
#      constant in backend/src/console.rs. The gate names no port of its own, so the constant
#      moving and the gate staying behind cannot happen.
#   2. Every nginx configuration under deploy/ (deploy/*.conf and deploy/server/*.conf) is
#      scanned, comments stripped, for that port in any position: a proxy_pass, an upstream, a
#      listen, a fastcgi_pass. One hit is red. The console was decided (owner decision 16,
#      2026-09-06) as a second listener that nginx never proxies; a proxy line is the one-line
#      configuration change that would put it on the internet, and this is the gate that
#      refuses it.
#   3. NON-VACUITY: the scan must find the backend port proxied in at least one of those files.
#      A scan that reads no nginx configuration, or reads files that proxy nothing, has graded
#      nothing and says so with exit 2.
#
# Exit codes: 0 pass; 1 the console port is named in an nginx configuration; 2 cannot verify
# (no console.rs, no DEFAULT_CONSOLE_BIND constant, no configuration files, or the backend port
# not found in any of them).
#
#   scripts/check-console-port-not-proxied.sh [--root DIR]
#
# --root exists for the selftest, which feeds this gate mutated copies of the tree and demands
# red (AGENTS.md rule 6: a gate never seen red proves nothing).
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
ROOT="$HERE"
while [ $# -gt 0 ]; do
  case "$1" in
    --root) [ $# -ge 2 ] || { echo "CANNOT VERIFY: --root needs a value"; exit 2; }; ROOT="$2"; shift 2 ;;
    *) echo "CANNOT VERIFY: unknown argument $1"; exit 2 ;;
  esac
done

CONSOLE_RS="$ROOT/backend/src/console.rs"
[ -f "$CONSOLE_RS" ] || { echo "CANNOT VERIFY: $CONSOLE_RS is missing, so the console port is unknown"; exit 2; }

# The constant, as the source states it: pub const DEFAULT_CONSOLE_BIND: &str = "127.0.0.1:3007";
CONSOLE_BIND="$(tr -d '\r' < "$CONSOLE_RS" | sed -n 's/^pub const DEFAULT_CONSOLE_BIND: &str = "\([^"]*\)";.*$/\1/p' | head -1)"
[ -n "$CONSOLE_BIND" ] || { echo "CANNOT VERIFY: backend/src/console.rs carries no DEFAULT_CONSOLE_BIND constant in the expected shape"; exit 2; }
CONSOLE_PORT="${CONSOLE_BIND##*:}"
case "$CONSOLE_PORT" in
  ''|*[!0-9]*) echo "CANNOT VERIFY: the console bind $CONSOLE_BIND carries no numeric port"; exit 2 ;;
esac

# The backend port, read the same way from main.rs, for the non-vacuity check.
MAIN_RS="$ROOT/backend/src/main.rs"
[ -f "$MAIN_RS" ] || { echo "CANNOT VERIFY: $MAIN_RS is missing"; exit 2; }
BACKEND_BIND="$(tr -d '\r' < "$MAIN_RS" | sed -n 's/^pub const DEFAULT_BIND_ADDR: &str = "\([^"]*\)";.*$/\1/p' | head -1)"
[ -n "$BACKEND_BIND" ] || { echo "CANNOT VERIFY: backend/src/main.rs carries no DEFAULT_BIND_ADDR constant, so the scan cannot prove it reads real proxy lines"; exit 2; }
BACKEND_PORT="${BACKEND_BIND##*:}"
[ "$BACKEND_PORT" != "$CONSOLE_PORT" ] || { echo "CONSOLE PORT GATE RED: the console port equals the backend port ($CONSOLE_PORT); the console must be a second listener"; exit 1; }

CONFS="$(find "$ROOT/deploy" -maxdepth 2 -type f -name '*.conf' 2>/dev/null | sort)"
[ -n "$CONFS" ] || { echo "CANNOT VERIFY: no *.conf under $ROOT/deploy, so nothing was scanned"; exit 2; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
scanned=0; backend_hits=0; : > "$TMP/hits.txt"
while IFS= read -r f; do
  [ -n "$f" ] || continue
  scanned=$((scanned + 1))
  # Comments stripped: a '#' comment may legitimately EXPLAIN that the console is never proxied.
  tr -d '\r' < "$f" | sed 's/#.*$//' > "$TMP/code.txt"
  n_backend="$(grep -cE "(^|[^0-9])${BACKEND_PORT}([^0-9]|$)" "$TMP/code.txt" || true)"
  backend_hits=$((backend_hits + n_backend))
  hits="$(grep -nE "(^|[^0-9])${CONSOLE_PORT}([^0-9]|$)" "$TMP/code.txt" || true)"
  if [ -n "$hits" ]; then
    printf '%s:\n' "${f#"$ROOT"/}" >> "$TMP/hits.txt"
    printf '%s\n' "$hits" | sed 's/^/    /' >> "$TMP/hits.txt"
  fi
done <<< "$CONFS"

[ "$backend_hits" -gt 0 ] || { echo "CANNOT VERIFY: the backend port $BACKEND_PORT appears in none of the $scanned configuration file(s) scanned, so this scan is not reading the proxy lines it claims to read"; exit 2; }

if [ -s "$TMP/hits.txt" ]; then
  echo "CONSOLE PORT GATE RED: the admin console port $CONSOLE_PORT is named in an nginx configuration. The console is loopback only and reached over an SSH tunnel (deploy/CONSOLE-TUNNEL.md); nginx must never proxy, upstream or listen on it:"
  sed 's/^/  /' "$TMP/hits.txt"
  exit 1
fi

echo "OK: the console port $CONSOLE_PORT (from DEFAULT_CONSOLE_BIND) appears in none of the $scanned nginx configuration file(s) under deploy/, which proxy the backend port $BACKEND_PORT $backend_hits time(s)."
exit 0
