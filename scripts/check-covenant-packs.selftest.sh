#!/usr/bin/env bash
# Selftest for check-covenant-packs.mjs: the five planted violations the phase oracle
# demands, each seen red before the gate's green is trusted (AGENTS.md rule 6).
#
#   red 1 (exit 1): bad schema (version outside the contract).
#   red 2 (exit 1): commitment mismatch (one redeem byte flipped; the recomputed
#                   blake2b-256 no longer matches the committed commitment).
#   red 3 (exit 1): an XSS string (markup in a display label).
#   red 4 (exit 1): a banner-override attempt (a reality-labeled key).
#   red 5 (exit 1): an oversize pack (over the 65536-byte cap).
#   green:          the real tree (the neutral fixture, Rust-graded on every CI run).
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
GATE="$HERE/scripts/check-covenant-packs.mjs"
FIXTURE="$HERE/tests/fixtures/pack_fixtures/neutral-pack.json"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "SELFTEST FAIL: $1"; exit 1; }
[ -f "$FIXTURE" ] || fail "no neutral pack fixture to mutate"

NTMP="$TMP"
command -v cygpath >/dev/null 2>&1 && NTMP="$(cygpath -m "$TMP")"

mutate() { # $1 out-file  $2 node mutation body (parsed fixture as d)
  node -e "
const fs = require('fs');
const d = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
$2
fs.writeFileSync(process.argv[2], JSON.stringify(d, null, 2) + '\n');
" "$FIXTURE" "$1" || fail "mutation helper failed"
}

expect_red() { # $1 label  $2 needle  $3 pack-file
  local out rc
  out=$(node "$GATE" --pack "$3" 2>&1)
  rc=$?
  [ "$rc" -eq 1 ] || fail "$1: expected exit 1, got $rc ($out)"
  echo "$out" | grep -qi "$2" || fail "$1: refusal must mention '$2'"
  echo "ok   [$1]: red, exit 1"
}

# -- red 1: bad schema -------------------------------------------------------------------------
mutate "$NTMP/bad-schema.json" "d.version = 2;"
expect_red "bad schema" "must equal 1" "$TMP/bad-schema.json"

# -- red 2: commitment mismatch ----------------------------------------------------------------
mutate "$NTMP/bad-commitment.json" "
const r = d.covenants[0].redeem_hex;
d.covenants[0].redeem_hex = (r[0] === '0' ? '1' : '0') + r.slice(1);
"
expect_red "commitment mismatch" "does not match blake2b-256" "$TMP/bad-commitment.json"

# -- red 3: XSS string -------------------------------------------------------------------------
mutate "$NTMP/xss.json" "d.covenants[0].display_label = 'Family <script>alert(1)</script>';"
expect_red "planted XSS string" "markup" "$TMP/xss.json"

# -- red 4: banner-override attempt ------------------------------------------------------------
mutate "$NTMP/banner.json" "d.enforcement_banner = 'the chain fully checks this';"
expect_red "banner-override attempt" "may not store" "$TMP/banner.json"

# -- red 5: oversize pack ----------------------------------------------------------------------
node -e "
const fs = require('fs');
const d = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
d._comment = 'x'.repeat(70000);
fs.writeFileSync(process.argv[2], JSON.stringify(d, null, 2) + '\n');
" "$FIXTURE" "$NTMP/oversize.json" || fail "oversize builder failed"
expect_red "oversize pack" "byte cap" "$TMP/oversize.json"

# -- red 6: an evidence-free recognition commitment (critic round) -----------------------------
mutate "$NTMP/free-recognition.json" "d.recognition.script_commitments.push('f'.repeat(64));"
expect_red "evidence-free recognition commitment" "no covenant evidence" "$TMP/free-recognition.json"

# -- red 7: reality wording in a string VALUE (critic round) -----------------------------------
mutate "$NTMP/reality-value.json" "d.covenants[0].display_label = 'fully checked and guaranteed by the chain';"
expect_red "reality wording in a value" "found in the value" "$TMP/reality-value.json"

# -- green: the real tree ----------------------------------------------------------------------
out=$(node "$GATE" 2>&1)
rc=$?
[ "$rc" -eq 0 ] || fail "real tree: expected exit 0, got $rc ($out)"
echo "$out" | grep -q "commitments recomputed" || fail "real tree: pass line missing"
echo "ok   [real tree]: green"

echo "SELFTEST PASS: seven planted violations seen red, green run recomputes every commitment."
