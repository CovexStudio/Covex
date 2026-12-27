#!/usr/bin/env bash
# Selftest for check-csp-traces-measurement.mjs: watch every refusal path go red before trusting
# a green run (the check rule - a gate never seen red proves nothing).
#
# red 1 (exit 1): an origin nobody measured is planted in connect-src -> forward
# red 2 (exit 1): a MEASURED origin is removed from the policy -> reverse
# red 3 (exit 1): a fallback origin is removed from the policy -> shipped code
# red 4 (exit 1): 'unsafe-inline' is planted in script-src -> the trap
# red 5 (exit 1): a hash nobody measured is planted in script-src -> forward
# red 6 (exit 2): the measurement is missing -> cannot verify
# green: the real tree
#
# WHY RED 2 PLANTS INTO THE MEASUREMENT INSTEAD OF EDITING THE POLICY (2026-09-07).
# It used to remove a real third-party origin from the policy and rely on the measurement still
# recording that origin: first THIRD_PARTY.dagFrame, framed on 37 pages at load, and then, once
# the backdrop became click-to-load, THIRD_PARTY.fontStyles, fetched by every shell page. Both
# anchors died the same way, a day apart, because the whole point of the work was to stop
# contacting those hosts on a page load: the DAG frame on 2026-09-06 and the font provider on
# 2026-09-07. Each time, the gate still went red but on a DIFFERENT message than the one asserted
# here, which is failure shape (b) in the check rule exactly, a check pinned to a literal that
# stops matching. Red 3 was the third casualty of the same rot: it planted against the DAG frame
# until 2026-09-08, when the backdrop moved behind this origin and the visualizer host left the
# policy and the bundle together. It is anchored now on a FALLBACK socket, which is a shape that
# cannot rot the same way: a fallback is named in the shipped code and contacted by no page load,
# so the code half of the reverse check is the only half that can ever catch it.
#
# There is no third-party origin left to borrow: a page load now reaches none, which is the goal
# state and not a temporary one. So the reverse direction is proven by planting an origin into a
# COPY of the measurement and handing the gate that copy (--doc). It asks the same question the
# real reverse direction asks, "the measurement saw this contacted and no directive names it",
# and it cannot rot when the site stops contacting someone, because it never depended on the site
# contacting anyone. Red 3 keeps the DAG-frame mutation, which still exercises the other half of
# the reverse check: an origin the SHIPPED CODE names losing its directive.
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
GATE="$HERE/scripts/check-csp-traces-measurement.mjs"
MODULE="$HERE/deploy/security-headers.mjs"
export MSYS_NO_PATHCONV=1
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "SELFTEST FAIL: $1"; exit 1; }
npath() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
NGATE="$(npath "$GATE")"

plant() { # plant <out.mjs> <sed expression>
  sed "$2" "$MODULE" > "$1"
  cmp -s "$1" "$MODULE" && fail "the planted edit changed nothing: $2"
}

# -- red 1: an unmeasured origin -------------------------------------------------------------------------
plant "$TMP/unmeasured.mjs" 's#chainApi: .https://api.kaspa.org.,#chainApi: "https://nobody-measured.invalid",#'
out=$(node "$NGATE" --module "$(npath "$TMP/unmeasured.mjs")" 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "unmeasured origin: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "never measured" || fail "unmeasured origin: refusal must say never measured"
echo "ok   [origin nobody measured planted in connect-src]: red, exit 1"

# -- red 2: a MEASURED origin the policy does not name (planted into a copy of the measurement) ----------
# The host is a.invalid name, so it can never resolve and can never be a real contact; what is
# under test is that the gate reads the measurement's own governed_requests and demands a
# directive for every origin in it.
DOC="$HERE/docs/security/asset-graph.local.json"
[ -f "$DOC" ] || fail "no committed measurement to plant into: $DOC"
node -e '
const fs = require("fs");
const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const pages = d.canonical.pages;
const key = Object.keys(pages)[0];
if (!key) { console.error("the measurement records no pages"); process.exit(2); }
pages[key].canonical.governed_requests["https://planted-by-the-selftest.invalid"] =
  [{ directive: "connect-src", type: "fetch" }];
fs.writeFileSync(process.argv[2], JSON.stringify(d, null, 2) + "\n");
' "$(npath "$DOC")" "$(npath "$TMP/planted-doc.json")" || fail "could not plant into a copy of the measurement"
out=$(node "$NGATE" --doc "$(npath "$TMP/planted-doc.json")" 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "measured origin unnamed: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "no directive of the site policy names it" || fail "measured origin unnamed: refusal must name the reverse direction"
echo "ok   [measured origin the policy does not name]: red, exit 1"

# -- red 3: a FALLBACK origin removed (the second recovery node socket) ----------------------------------
# No page load opens it, so the measurement cannot catch this one; the shipped code still names
# it, and that half of the gate must refuse on its own.
plant "$TMP/removed-fallback.mjs" 's|${THIRD_PARTY.fallbackNodeSocket}||'
out=$(node "$NGATE" --module "$(npath "$TMP/removed-fallback.mjs")" 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "fallback origin removed: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "the shipped code uses wss://kas.fyi as connect-src" || fail "fallback origin removed: refusal must name the shipped-code direction"
echo "ok   [fallback origin removed from connect-src]: red, exit 1"

# -- red 3: 'unsafe-inline' in script-src ---------------------------------------------------------------------
plant "$TMP/unsafe-inline.mjs" "s|'wasm-unsafe-eval'|'unsafe-inline' 'wasm-unsafe-eval'|"
out=$(node "$NGATE" --module "$(npath "$TMP/unsafe-inline.mjs")" 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "unsafe-inline: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "voids the directive" || fail "unsafe-inline: refusal must say it voids the directive"
echo "ok   ['unsafe-inline' planted in script-src]: red, exit 1"

# -- red 4: a hash nobody measured -------------------------------------------------------------------------------
plant "$TMP/hash.mjs" "s#'sha256-AJhV00vQwZ6fc3fUaHbn2ESrbg0vDroNPSY8w7kZl1I=',#'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',#"
out=$(node "$NGATE" --module "$(npath "$TMP/hash.mjs")" 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "unmeasured hash: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "matches no inline script" || fail "unmeasured hash: refusal must name the hash"
echo "ok   [hash nobody measured planted in script-src]: red, exit 1"

# -- red 5: the measurement missing --------------------------------------------------------------------------------
out=$(node "$NGATE" --doc "$(npath "$TMP/not-there.json")" 2>&1); rc=$?
[ "$rc" -eq 2 ] || fail "measurement missing: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "CANNOT VERIFY" || fail "measurement missing: refusal must say CANNOT VERIFY"
echo "ok   [measurement missing]: red, exit 2, cannot verify"

# A missing pin is the reverse failure. No unused source remains to catch it.
plant "$TMP/missing-style.mjs" "/'sha256-USYauOhqyAE/d"
out=$(node "$NGATE" --module "$(npath "$TMP/missing-style.mjs")" 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "missing tool style: expected exit 1, got $rc ($out)"
echo "$out" | grep -q '/tools/daa/index.html: unpinned top-level style' || fail "missing style: expected DAA refusal"
echo "ok   [missing DAA style]: red, exit 1"

# -- green ---------------------------------------------------------------------------------------------------------------
out=$(node "$NGATE" 2>&1); rc=$?
[ "$rc" -eq 0 ] || fail "real tree: expected exit 0, got $rc ($out)"
echo "$out" | grep -q "^OK: " || fail "real tree: the pass line is missing"
echo "ok   [real tree]: green"

echo "SELFTEST PASS: six refusal paths seen red, the policy and the measurement trace both ways."
