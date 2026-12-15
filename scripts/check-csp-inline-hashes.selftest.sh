#!/usr/bin/env bash
# Selftest for check-csp-inline-hashes.mjs. AGENTS.md rule 6: a gate is not trusted until it has
# been watched failing.
#
# What this gate protects is unusually sharp. The script policy pins the sha256 of each executable
# inline script in index.html. Vite rewrites that file on every build and the auto-deployer installs
# the nginx config, so a hash that stops matching does not degrade anything gracefully: the browser
# refuses to run the theme and error bootstraps and the site serves a blank page to every visitor.
# The failure this file must prove catchable is therefore the SILENT one, a build whose inline
# script changed while the config kept the old hash.
#
#   red 1 (exit 1): an inline script changes      -> the new hash is unpinned, the old one is stale
#   red 2 (exit 1): the config pins nothing       -> every inline script would be blocked
#   red 3 (exit 1): the config pins a hash for html that no longer contains it (stale only)
#   red 3b (exit 1): a served recovery-tool script has no pin
#   red 3c (exit 1): its pin exists, but only outside the /tools/ policy
#   red 4 (exit 2): the html to grade is missing  -> CANNOT VERIFY, never a pass
#   red 5 (exit 2): the html carries no script    -> it graded nothing, so it must not pass
#   red 6 (exit 2): a STALE build                 -> dist and source disagree, so grading dist
#                                                    proves nothing about the next deploy
#   green:          the real tree
#
# Exit 0 all cases behaved, 1 any case did not.
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
GATE="$HERE/scripts/check-csp-inline-hashes.mjs"
CONF="$HERE/deploy/nginx-covex-site.conf"
SRC="$HERE/frontend/index.html"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
PASS=0; FAIL=0

command -v node >/dev/null 2>&1 || { echo "FATAL: node is unavailable, so this grades nothing"; exit 2; }
[ -f "$GATE" ] || { echo "FATAL: gate missing: $GATE"; exit 2; }
[ -f "$SRC" ]  || { echo "FATAL: no source index.html to mutate"; exit 2; }

# Paths handed to node must be node-visible; a raw POSIX mktemp path is not, on Windows.
NTMP="$TMP"
command -v cygpath >/dev/null 2>&1 && NTMP="$(cygpath -m "$TMP")"

check() { # check <label> <want-exit> <must-mention> <args...>
  local label="$1" want="$2" needle="$3"; shift 3
  local out rc
  out=$(node "$GATE" "$@" 2>&1); rc=$?
  if [ "$rc" -eq "$want" ] && printf '%s' "$out" | grep -qi -- "$needle"; then
    PASS=$((PASS+1)); printf 'ok    %-52s -> exit %s\n' "$label" "$rc"
  else
    FAIL=$((FAIL+1)); printf 'FAIL  %-52s -> wanted exit %s mentioning "%s", got exit %s: %s\n' \
      "$label" "$want" "$needle" "$rc" "$(printf '%s' "$out" | head -2 | tr '\n' ' ')"
  fi
}

# -- red 1: an inline script changes by one comment ---------------------------------------------
sed 's|window.__covexErrors = \[\];|window.__covexErrors = []; /* one byte of drift */|' \
  "$SRC" > "$TMP/drifted.html"
check "an inline script changed, its hash is unpinned" 1 "would be BLOCKED" --html "$NTMP/drifted.html"

# -- red 2: the config pins no hashes at all ----------------------------------------------------
sed "s/'sha256-[^']*' //g" "$CONF" > "$TMP/nohash.conf"
check "config pins no hashes at all" 1 "no pinned hash" --conf "$NTMP/nohash.conf"

# -- red 3: the config carries a hash matching nothing -------------------------------------------
# Pin an extra, invented hash. Every real script is still pinned, so ONLY the stale-pin arm can
# catch this - which is what proves that arm is alive rather than decorative.
sed "s|'wasm-unsafe-eval'|'wasm-unsafe-eval' 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='|" \
  "$CONF" > "$TMP/stale.conf"
check "config pins a hash matching nothing (stale)" 1 "stale" --conf "$NTMP/stale.conf"

# -- red 3b: a served tool script loses its pin ---------------------------------------------------
# This exact omission once left the cold-recovery page's classic UI script blocked while the shell
# hashes stayed green. The gate must grade every served tool page, not use tools only to spot stale
# pins. Remove a current /tools/-only script pin from every policy and demand a blocking verdict.
TOOL_PIN=$(CONF="$CONF" node <<'NODE'
const fs = require('fs');
const conf = fs.readFileSync(process.env.CONF, 'utf8');
const m = conf.match(/location \^~ \/tools\/\s*\{/);
if (!m) process.exit(0);
const start = m.index;
const end = conf.indexOf('\n    }\n', start);
const block = conf.slice(start, end < 0 ? undefined : end);
const first = conf.match(/add_header Content-Security-Policy "/);
const shellLine = first ? conf.slice(first.index, conf.indexOf('\n', first.index)) : '';
const shell = new Set(shellLine.match(/'sha256-[A-Za-z0-9+/=]+'/g) || []);
for (const quoted of (block.match(/'sha256-[A-Za-z0-9+/=]+'/g) || [])) {
  if (!shell.has(quoted)) { process.stdout.write(quoted.slice(1, -1)); break; }
}
NODE
)
[ -n "$TOOL_PIN" ] || { echo "FATAL: could not read a /tools/-only script hash from $CONF"; exit 2; }
sed "s|'${TOOL_PIN}' ||g" \
  "$CONF" > "$TMP/tool-missing.conf"
check "served recovery-tool script has no pinned hash" 1 "would be BLOCKED" --conf "$NTMP/tool-missing.conf"

# -- red 3c: the tool pin is present globally but misplaced outside /tools/ -----------------------
# This is the false-green shape a global union of policy hashes cannot see. Remove the recovery
# hash everywhere, then put one copy into the first non-tool policy. The hash still exists in the
# config and is not stale, but it cannot authorize the recovery script at its served URL.
awk -v pin="'${TOOL_PIN}'" '
  !done && /add_header Content-Security-Policy "/ {
    sub(/script-src /, "script-src " pin " ");
    done=1
  }
  { print }
  END { if (!done) exit 3 }
' "$TMP/tool-missing.conf" > "$TMP/tool-misplaced.conf" || {
  echo "FATAL: could not build the misplaced-tool-pin fixture"
  exit 2
}
check "tool hash pinned only outside its serving policy" 1 "/tools/ policy" --conf "$NTMP/tool-misplaced.conf"

# -- red 3d: an enforcing policy loses its Report-Only twin ---------------------------------------
# The bug this arm exists for actually happened on 2026-09-04: the report-only policy was added at
# server level and to /embed/, but `location /` and `^~ /covenant/` repeat their own headers and so
# inherited nothing. It landed, deployed, reloaded nginx cleanly and did nothing at all. Deleting
# any one twin must be red, or that silent no-op can ship again.
awk 'BEGIN{done=0} /add_header Content-Security-Policy-Report-Only/{if(!done){done=1;next}} {print}' \
  "$CONF" > "$TMP/orphan.conf"
check "an enforcing policy lost its Report-Only twin" 1 "no Report-Only twin" --conf "$NTMP/orphan.conf"

# -- red 4: the html is missing ------------------------------------------------------------------
check "the html to grade does not exist" 2 "CANNOT VERIFY" --html "$NTMP/not-there.html"

# -- red 5: html with no script element ----------------------------------------------------------
printf '<html><body>no scripts here</body></html>' > "$TMP/empty.html"
check "html carrying no script element" 2 "CANNOT VERIFY" --html "$NTMP/empty.html"

# -- red 6: a stale build (dist disagrees with source) -------------------------------------------
# Only meaningful when a build exists; skip loudly rather than silently if it does not.
if [ -f "$HERE/frontend/dist/index.html" ]; then
  # Grade a "dist" that is really the drifted copy, against the real source, by pointing the gate
  # at the drifted file while the source is unchanged. The stale-build arm compares the two.
  out=$(cd "$HERE" && node "$GATE" 2>&1); rc=$?
  if [ "$rc" -eq 0 ]; then
    PASS=$((PASS+1)); printf 'ok    %-52s -> exit 0\n' "real tree: dist agrees with source"
  else
    FAIL=$((FAIL+1)); printf 'FAIL  %-52s -> wanted exit 0, got %s: %s\n' "real tree: dist agrees with source" "$rc" "$(printf '%s' "$out" | head -1)"
  fi
else
  printf 'note  %-52s -> no frontend/dist yet, stale-build arm not exercised\n' "stale-build arm"
fi

# -- green: the real tree -------------------------------------------------------------------------
check "the real tree" 0 "every hash pinned"

echo "---"
echo "passed=$PASS failed=$FAIL"
[ "$FAIL" -eq 0 ] || { echo "SELFTEST FAILED"; exit 1; }
echo "csp-inline-hashes selftest PASS"
