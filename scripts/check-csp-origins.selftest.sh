#!/usr/bin/env bash
# Selftest for check-csp-origins.mjs. AGENTS.md rule 6: a gate is not trusted until it has been
# watched failing.
#
# The gate exists because a policy was about to be promoted from Report-Only to enforcing on the
# strength of "zero violations observed", when nothing anywhere was collecting violations. What
# it has to catch is an origin the bundle reaches and the policy does not permit. The two cases
# that matter most are the last two, and they are the ones that were actually got wrong:
#
#   red 1 (exit 1): an origin appears that is in neither the policy nor the ledger
#   red 2 (exit 1): a third-party CSS @import survives the build
#   red 3 (exit 2): no dist to grade                    -> CANNOT VERIFY, never a pass
#   red 4 (exit 2): a dist holding no html/js/css       -> it graded nothing
#   red 5 (exit 2): the nginx config is missing
#   red 6 (exit 1): connect-src loses wss://kas.fyi     -> the recovery path's fallback node
#   red 7 (exit 1): connect-src loses wss://api.kaspa.org while https://api.kaspa.org REMAINS.
#                   This is the sharp one. The natural reading of the spec is that an https
#                   source also covers wss on the same host, so a policy carrying only the https
#                   origin looks complete. The browser reports both websocket URLs anyway,
#                   confirmed live. If this arm does not go red the gate has quietly adopted the
#                   same wrong assumption and would wave the outage straight through.
#   green:          the real tree
#
# Exit 0 all cases behaved, 1 any case did not, 2 could not observe.
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
GATE="$HERE/scripts/check-csp-origins.mjs"
CONF="$HERE/deploy/nginx-covex-site.conf"
DIST="$HERE/frontend/dist"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
PASS=0; FAIL=0

command -v node >/dev/null 2>&1 || { echo "FATAL: node is unavailable, so this grades nothing"; exit 2; }
[ -f "$GATE" ] || { echo "FATAL: gate missing: $GATE"; exit 2; }
[ -f "$CONF" ] || { echo "FATAL: nginx config missing: $CONF"; exit 2; }
[ -d "$DIST" ] || { echo "FATAL: no frontend/dist to grade; run npm run build in frontend/ first"; exit 2; }

# Paths handed to node must be node-visible; a raw POSIX mktemp path is not, on Windows.
n() { command -v cygpath >/dev/null 2>&1 && cygpath -m "$1" || printf '%s' "$1"; }

check() { # check <label> <want-exit> <must-mention> <args...>
  local label="$1" want="$2" needle="$3"; shift 3
  local out rc
  out=$(node "$GATE" "$@" 2>&1); rc=$?
  if [ "$rc" -eq "$want" ] && printf '%s' "$out" | grep -qi -- "$needle"; then
    PASS=$((PASS+1)); printf 'ok    %-58s -> exit %s\n' "$label" "$rc"
  else
    FAIL=$((FAIL+1)); printf 'FAIL  %-58s -> wanted exit %s mentioning "%s", got exit %s: %s\n' \
      "$label" "$want" "$needle" "$rc" "$(printf '%s' "$out" | head -3 | tr '\n' ' ')"
  fi
}

# -- red 1: an unaccounted origin ---------------------------------------------------------------
mkdir -p "$TMP/newhost"
printf 'const x = "https://telemetry.example.net/collect";\n' > "$TMP/newhost/app.js"
check "an origin in neither the policy nor the ledger" 1 "telemetry.example.net" \
  --dist "$(n "$TMP/newhost")" --conf "$(n "$CONF")"

# -- red 2: a third-party @import survives -------------------------------------------------------
mkdir -p "$TMP/imp"
printf '@import "https://rsms.me/inter/inter.css";\nbody{color:red}\n' > "$TMP/imp/a.css"
check "a third-party css @import survived the build" 1 "@import" \
  --dist "$(n "$TMP/imp")" --conf "$(n "$CONF")"

# -- red 3: nothing to grade ---------------------------------------------------------------------
check "no built frontend to grade" 2 "CANNOT VERIFY" \
  --dist "$(n "$TMP/absent")" --conf "$(n "$CONF")"

# -- red 4: a dist that holds nothing gradeable --------------------------------------------------
mkdir -p "$TMP/empty"; printf 'not a web asset\n' > "$TMP/empty/README.txt"
check "a dist holding no html/js/css" 2 "CANNOT VERIFY" \
  --dist "$(n "$TMP/empty")" --conf "$(n "$CONF")"

# -- red 5: the config is missing ------------------------------------------------------------------
check "the nginx config is missing" 2 "CANNOT VERIFY" \
  --dist "$(n "$DIST")" --conf "$(n "$TMP/no-such.conf")"

# -- red 6: the recovery path's FALLBACK node loses its permission --------------------------------
sed 's| wss://kas\.fyi;|;|g' "$CONF" > "$TMP/no-fallback.conf"
if cmp -s "$CONF" "$TMP/no-fallback.conf"; then
  FAIL=$((FAIL+1)); echo "FAIL  could not remove wss://kas.fyi from the config (policy shape changed?)"
else
  check "connect-src loses the recovery fallback node" 1 "wss://kas.fyi" \
    --dist "$(n "$DIST")" --conf "$(n "$TMP/no-fallback.conf")"
fi

# -- red 7: the PRIMARY websocket goes, while the https origin of the same host stays -------------
# The whole point: https://api.kaspa.org is still permitted, so a gate that believed an https
# source covers wss would report green here. It must not.
sed 's| wss://api\.kaspa\.org | |g' "$CONF" > "$TMP/no-wss.conf"
if cmp -s "$CONF" "$TMP/no-wss.conf"; then
  FAIL=$((FAIL+1)); echo "FAIL  could not remove wss://api.kaspa.org from the config (policy shape changed?)"
elif ! grep -q "https://api.kaspa.org" "$TMP/no-wss.conf"; then
  FAIL=$((FAIL+1)); echo "FAIL  mutation removed the https origin too; this case would prove nothing"
else
  check "wss primary dropped while its https origin remains" 1 "wss://api.kaspa.org" \
    --dist "$(n "$DIST")" --conf "$(n "$TMP/no-wss.conf")"
fi

# -- green: the real tree --------------------------------------------------------------------------
check "the real tree" 0 "every one accounted for" --dist "$(n "$DIST")" --conf "$(n "$CONF")"

# -- the sinkless-Report-Only note, both directions -----------------------------------------------
# Not a red arm: whether to collect violations is a real decision and this gate must not force it.
# But the note is the thing that stops a quiet soak being read as evidence a second time, so it has
# to be proven to appear when there is no sink AND to shut up when there is one. A note that is
# always printed is wallpaper; a note that never prints is absent.
#
# THE TWO ARMS SWAPPED SIDES ON 2026-09-06, and which side the real tree sits on is the point.
# Until then no Report-Only policy named a sink, so the real config was the sinkless case and the
# mutation added one. The CSP track's phase 3 landed the sink (deploy/security-headers.mjs names
# `report-uri /api/csp-report` and `report-to csp`, backend/src/csp_report.rs collects them), so
# the real config is now the case where the note must be SILENT, and the mutation is the one that
# takes the sink away. Both directions are still proven; a selftest that assumed which side the
# tree was on would have gone red the moment the tree improved, which is exactly what it did.
check "every policy has a sink: the note is silent" 0 "every one accounted for" \
  --dist "$(n "$DIST")" --conf "$(n "$CONF")"
out=$(node "$GATE" --dist "$(n "$DIST")" --conf "$(n "$CONF")" 2>&1)
if printf '%s' "$out" | grep -qi "NOTHING collects"; then
  FAIL=$((FAIL+1)); printf 'FAIL  %-58s -> the note fired although every policy names a sink\n' "every policy has a sink: the note is silent"
fi

# Strip the sink tokens from every Report-Only policy. Anchored on the two directives themselves
# rather than on where they sit, so a later directive added after them does not silently make this
# mutation a no-op (the arm below catches that anyway, and says so).
sed -E 's|; report-uri [^;"]+||g; s|; report-to [^;"]+||g' "$CONF" > "$TMP/nosink.conf"
if cmp -s "$CONF" "$TMP/nosink.conf"; then
  FAIL=$((FAIL+1)); echo "FAIL  could not remove the report sink from the policies (policy shape changed?)"
else
  out=$(node "$GATE" --dist "$(n "$DIST")" --conf "$(n "$TMP/nosink.conf")" 2>&1); rc=$?
  if [ "$rc" -eq 0 ] && printf '%s' "$out" | grep -qi "NOTHING collects"; then
    PASS=$((PASS+1)); printf 'ok    %-58s -> exit 0\n' "no sink anywhere: the soak-proves-nothing note appears"
  else
    FAIL=$((FAIL+1)); printf 'FAIL  %-58s -> wanted exit 0 WITH the note, got exit %s\n' \
      "no sink anywhere: the soak-proves-nothing note appears" "$rc"
  fi
fi

echo "---"
echo "passed=$PASS failed=$FAIL"
[ "$FAIL" -eq 0 ] || { echo "SELFTEST FAILED"; exit 1; }
echo "csp-origins selftest PASS"
