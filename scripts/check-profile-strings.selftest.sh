#!/usr/bin/env bash
# Selftest for check-profile-strings.mjs: every refusal path watched red before the green is
# trusted (the check rule - a gate never seen red proves nothing).
#
# The gate is fed fixture trees through its --frontend / --backend / --inventory overrides while
# --root still points at the real checkout, because the parser lives under frontend/node_modules
# there. Nothing in the repository is modified.
#
# red 1 (exit 1): a person-composed name in a JSX href.
# red 2 (exit 1): the same name in dangerouslySetInnerHTML.
# red 3 (exit 1): the same name assigned into.innerHTML.
# red 4 (exit 1): a Rust format! that builds markup with the name and no escaper.
# red 5 (exit 2): the field inventory is missing.
# red 6 (exit 2): a graded name is no longer user-supplied in the inventory (the anti-rot pin).
# red 7 (exit 2): a frontend with no URL or markup positions at all (non-vacuity).
# red 8 (exit 2): a backend with no markup-building format! at all (non-vacuity).
# red 9 (exit 2): the parser is not installed.
# red 4b-d (exit 1): mixed escaping, raw literals and nested modules.
# green A: the SAME Rust markup, escaped, passes - so the escaper is what makes the
#                   difference, not the absence of the name.
# green B: the real tree.
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
GATE="$HERE/scripts/check-profile-strings.mjs"
INVENTORY="$HERE/docs/profile/field-inventory.json"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "SELFTEST FAIL: $1"; exit 1; }
[ -f "$GATE" ] || fail "the gate is missing: $GATE"
[ -f "$INVENTORY" ] || fail "no committed inventory to grade against; phase 0 generates it"

# Node resolves the path it is handed; a raw POSIX mktemp path is invisible to it on Windows.
N() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf %s "$1"; fi; }

# A frontend fixture that always contains at least one safe URL position, so non-vacuity is
# satisfied and each red below is about the planted line rather than about an empty scan.
make_frontend() { # $1 dir  $2 extra JSX/JS inside the component
  mkdir -p "$1"
  cat > "$1/Fixture.jsx" <<COMPONENT
import React from 'react';
export default function Fixture({ profile, covenantId }) {
  const display_name = profile.display_name;
  return (
    <div>
      <a href={\`/covenant/\${covenantId}\`}>a safe link built from an identifier</a>
      $2
    </div>
  );
}
COMPONENT
}

# A backend fixture that always contains one escaped markup template, so the backend half has
# something to grade even when the planted violation is absent.
make_backend() { # $1 dir  $2 extra Rust
  mkdir -p "$1"
  cat > "$1/fixture.rs" <<RUST
fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;")
}

pub fn safe_page(description: &str) -> String {
    format!("<div class=\"x\">{body}</div>", body = html_escape(description))
}
$2
RUST
}

run_gate() { # $1 frontend  $2 backend  $3 inventory
  node "$GATE" --root "$HERE" --frontend "$(N "$1")" --backend "$(N "$2")" --inventory "$(N "$3")" 2>&1
}

expect() { # $1 label  $2 wanted-exit  $3 needle  $4 frontend  $5 backend  $6 inventory
  local out rc
  out=$(run_gate "$4" "$5" "$6")
  rc=$?
  [ "$rc" -eq "$2" ] || fail "$1: expected exit $2, got $rc ($out)"
  echo "$out" | grep -qi "$3" || fail "$1: refusal must mention '$3' (got: $out)"
  echo "ok   [$1]: red, exit $rc"
}

# ── red 1: the name in an href ────────────────────────────────────────────────────────────────
make_frontend "$TMP/r1/fe" '<a href={display_name}>x</a>'
make_backend "$TMP/r1/be" ''
expect "name in an href" 1 "href receives display_name" "$TMP/r1/fe" "$TMP/r1/be" "$INVENTORY"

# ── red 2: the name as raw markup ─────────────────────────────────────────────────────────────
make_frontend "$TMP/r2/fe" '<div dangerouslySetInnerHTML={{ __html: display_name }} />'
make_backend "$TMP/r2/be" ''
expect "name in dangerouslySetInnerHTML" 1 "dangerouslySetInnerHTML receives display_name" "$TMP/r2/fe" "$TMP/r2/be" "$INVENTORY"

# ── red 3: the name assigned into the parser ──────────────────────────────────────────────────
make_frontend "$TMP/r3/fe" '<button onClick={() => { document.body.innerHTML = display_name; }}>go</button>'
make_backend "$TMP/r3/be" ''
expect "name assigned into innerHTML" 1 "assignment to .innerHTML" "$TMP/r3/fe" "$TMP/r3/be" "$INVENTORY"

# ── red 4: the escaper-bypassing path on the server ───────────────────────────────────────────
make_frontend "$TMP/r4/fe" ''
make_backend "$TMP/r4/be" '
pub fn unsafe_page(display_name: &str) -> String {
    format!("<h1>{}</h1>", display_name)
}'
expect "server markup without the escaper" 1 "without any of the escapers" "$TMP/r4/fe" "$TMP/r4/be" "$INVENTORY"

# Probe named captures, positional arguments and unrelated escapers separately.
make_backend "$TMP/r4/be" '
pub fn unsafe_capture(description: &str, display_name: &str) -> String {
    format!(r#"<p>{description} {}</p>"#, html_escape(display_name))
}'
expect "capture beside unrelated escaped value" 1 "interpolates description" "$TMP/r4/fe" "$TMP/r4/be" "$INVENTORY"
make_backend "$TMP/r4/be" '
pub fn unsafe_argument(description: &str, display_name: &str) -> String {
    format!("<p>{} {safe}</p>", description, safe = html_escape(display_name))
}'
expect "argument beside unrelated escaped value" 1 "interpolates description" "$TMP/r4/fe" "$TMP/r4/be" "$INVENTORY"
make_backend "$TMP/r4/be" ''
make_backend "$TMP/r4/be/nested" '
pub fn unsafe_raw(description: &str) -> String {
    format!(r##"<meta name="description" content="{}">"##, description)
}'
expect "raw string template inside nested module" 1 "interpolates description" "$TMP/r4/fe" "$TMP/r4/be" "$INVENTORY"

# ── green A: the same template, escaped, passes ───────────────────────────────────────────────
# This is the half of the proof that matters: it shows red 4 was caused by the MISSING ESCAPER
# and not merely by the name being present.
make_frontend "$TMP/gA/fe" ''
make_backend "$TMP/gA/be" '
pub fn now_safe_page(display_name: &str) -> String {
    format!("<h1>{}</h1>", html_escape(display_name))
}
pub fn escaped_and_literal(description: &str) -> String {
    format!(r#"<meta name="description" content="{description}">{{description}}"#, description = html_escape(description))
}
pub fn static_name() -> String {
    format!("<meta name=\"description\" content=\"{{description}}\">")
}'
out=$(run_gate "$TMP/gA/fe" "$TMP/gA/be" "$INVENTORY")
rc=$?
[ "$rc" -eq 0 ] || fail "escaped server markup: expected exit 0, got $rc ($out)"
echo "ok   [same template, escaped]: green - the escaper is what makes the difference"

# ── red 5: the inventory is missing ───────────────────────────────────────────────────────────
make_frontend "$TMP/r5/fe" ''
make_backend "$TMP/r5/be" ''
expect "inventory missing" 2 "CANNOT VERIFY" "$TMP/r5/fe" "$TMP/r5/be" "$TMP/r5/not-there.json"

# ── red 6: the anti-rot pin - a graded name is no longer user-supplied ────────────────────────
node -e '
const fs = require("fs");
const inv = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
inv.summary.user_supplied_columns = (inv.summary.user_supplied_columns || [])
  .filter((c) => !String(c).endsWith(".display_name"));
fs.writeFileSync(process.argv[2], JSON.stringify(inv, null, 2) + "\n");
' "$(N "$INVENTORY")" "$(N "$TMP/unpinned.json")" || fail "could not build the unpinned inventory"
make_frontend "$TMP/r6/fe" ''
make_backend "$TMP/r6/be" ''
expect "a graded name lost its user-supplied classification" 2 "no longer marks them user-supplied" "$TMP/r6/fe" "$TMP/r6/be" "$TMP/unpinned.json"

# ── red 7: a frontend with nothing to grade ───────────────────────────────────────────────────
mkdir -p "$TMP/r7/fe"
cat > "$TMP/r7/fe/Inert.jsx" <<'INERT'
export default function Inert({ profile }) {
  return <div>{profile.display_name}</div>;
}
INERT
make_backend "$TMP/r7/be" ''
expect "frontend with no URL or markup position" 2 "not one URL or markup position" "$TMP/r7/fe" "$TMP/r7/be" "$INVENTORY"

# ── red 8: a backend with nothing to grade ────────────────────────────────────────────────────
make_frontend "$TMP/r8/fe" ''
mkdir -p "$TMP/r8/be"
cat > "$TMP/r8/be/plain.rs" <<'PLAIN'
fn html_escape(s: &str) -> String {
    s.to_string()
}
pub fn adds(a: i64, b: i64) -> i64 {
    a + b
}
PLAIN
expect "backend with no markup-building format!" 2 "grading nothing" "$TMP/r8/fe" "$TMP/r8/be" "$INVENTORY"

# ── red 9: the parser is not installed ────────────────────────────────────────────────────────
mkdir -p "$TMP/r9/root"
make_frontend "$TMP/r9/fe" ''
make_backend "$TMP/r9/be" ''
out=$(node "$GATE" --root "$(N "$TMP/r9/root")" --frontend "$(N "$TMP/r9/fe")" --backend "$(N "$TMP/r9/be")" --inventory "$(N "$INVENTORY")" 2>&1)
rc=$?
[ "$rc" -eq 2 ] || fail "parser missing: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "CANNOT VERIFY" || fail "parser missing: refusal must say CANNOT VERIFY"
echo "ok   [parser not installed]: red, exit 2, cannot verify"

# ── green B: the real tree ────────────────────────────────────────────────────────────────────
out=$(node "$GATE" 2>&1)
rc=$?
[ "$rc" -eq 0 ] || fail "real tree: expected exit 0, got $rc ($out)"
echo "$out" | grep -q "no person-composed string reaches any of them" || fail "real tree: the pass line is missing"
echo "ok   [real tree]: green"

echo "SELFTEST PASS: twelve refusal paths seen red, and the escaped twin of the server violation seen green."
