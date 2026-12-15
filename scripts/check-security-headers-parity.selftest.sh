#!/usr/bin/env bash
# Selftest for check-security-headers-parity.sh: watch every refusal path go red before trusting
# a green run (AGENTS.md rule 6 - a gate never seen red proves nothing).
#
#   red 1 (exit 1): a generated header line is edited in a copy of the site config
#   red 2 (exit 1): the header source is edited (Referrer-Policy) without re-rendering
#   red 3 (exit 2): the site config is missing
#   red 4 (exit 1): a managed block is stripped of its managed headers (nginx footgun 1: a
#                   location that sets any header inherits none, so a bare block serves none)
#   red 5 (exit 2): a config with no managed block at all (the renderer graded nothing)
#   green:          the real tree
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
GATE="$HERE/scripts/check-security-headers-parity.sh"
MODULE="$HERE/deploy/security-headers.mjs"
SITE="$HERE/deploy/nginx-covex-site.conf"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "SELFTEST FAIL: $1"; exit 1; }
[ -f "$SITE" ] || fail "no site config to mutate"

# -- red 1: a generated line edited ----------------------------------------------------------------
sed 's/add_header Referrer-Policy "no-referrer" always;/add_header Referrer-Policy "unsafe-url" always;/' "$SITE" > "$TMP/site-edited.conf"
grep -q 'unsafe-url' "$TMP/site-edited.conf" || fail "could not plant the edit"
out=$(bash "$GATE" --site "$TMP/site-edited.conf" 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "edited line: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "HEADER PARITY RED" || fail "edited line: refusal must name HEADER PARITY"
echo "ok   [generated line edited in the config]: red, exit 1"

# -- red 2: the source edited without re-rendering -------------------------------------------------
sed "s/export const REFERRER_POLICY = 'no-referrer';/export const REFERRER_POLICY = 'strict-origin';/" "$MODULE" > "$TMP/module-edited.mjs"
grep -q "strict-origin" "$TMP/module-edited.mjs" || fail "could not plant the source edit"
out=$(bash "$GATE" --module "$TMP/module-edited.mjs" 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "source edited: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "HEADER PARITY RED" || fail "source edited: refusal must name HEADER PARITY"
echo "ok   [source edited, config not re-rendered]: red, exit 1"

# -- red 3: the config missing ------------------------------------------------------------------------
out=$(bash "$GATE" --site "$TMP/not-there.conf" 2>&1); rc=$?
[ "$rc" -eq 2 ] || fail "config missing: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "CANNOT VERIFY" || fail "config missing: refusal must say CANNOT VERIFY"
echo "ok   [config missing]: red, exit 2, cannot verify"

# -- red 4: a managed block stripped of its managed headers --------------------------------------------
# Delete every managed add_header line inside the /assets/ location only. The block still sets
# Cache-Control, so under footgun 1 it would serve NO security header; the renderer puts the set
# back, the file on disk differs, red.
awk '
  /location \^~ \/assets\/ \{/ { inblock=1 }
  inblock && /add_header (Strict-Transport-Security|X-Content-Type-Options|X-Frame-Options|Referrer-Policy|Permissions-Policy|Content-Security-Policy)/ { next }
  inblock && /^    \}/ { inblock=0 }
  { print }
' "$SITE" > "$TMP/site-stripped.conf"
[ "$(grep -c 'add_header Content-Security-Policy' "$TMP/site-stripped.conf")" -lt "$(grep -c 'add_header Content-Security-Policy' "$SITE")" ] || fail "could not strip the block"
out=$(bash "$GATE" --site "$TMP/site-stripped.conf" 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "stripped block: expected exit 1, got $rc ($out)"
echo "ok   [managed block stripped of its headers]: red, exit 1"

# -- red 5: no managed block anywhere ----------------------------------------------------------------------
printf 'server {\n    listen 80;\n    location / { return 404; }\n}\n' > "$TMP/site-bare.conf"
out=$(bash "$GATE" --site "$TMP/site-bare.conf" 2>&1); rc=$?
[ "$rc" -eq 2 ] || fail "bare config: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "CANNOT VERIFY" || fail "bare config: refusal must say CANNOT VERIFY"
echo "ok   [config with no managed block]: red, exit 2, cannot verify"

# -- green: the real tree ------------------------------------------------------------------------------------
out=$(bash "$GATE" 2>&1); rc=$?
[ "$rc" -eq 0 ] || fail "real tree: expected exit 0, got $rc ($out)"
echo "$out" | grep -q "^OK: every managed header block" || fail "real tree: the pass line is missing"
echo "ok   [real tree]: green"

echo "SELFTEST PASS: five refusal paths seen red, green run matches the header source."
