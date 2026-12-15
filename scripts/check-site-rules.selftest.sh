#!/usr/bin/env bash
# Proves scripts/check-site-rules.sh can pass, can go red, and refuses an empty tree.
set -uo pipefail

GATE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/check-site-rules.sh"
[ -f "$GATE" ] || { echo "CANNOT VERIFY: gate not found beside this selftest: $GATE"; exit 2; }

EM=$(printf '\xe2\x80\x94')
pass=0
fail=0
note() {
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
    printf 'ok   [%s]: exit %s as demanded\n' "$1" "$3"
  else
    fail=$((fail + 1))
    printf 'SELFTEST FAIL: [%s]: expected exit %s, got %s\n' "$1" "$2" "$3"
  fi
}

TMP=$(mktemp -d) || { echo "CANNOT VERIFY: no temp dir"; exit 2; }
trap 'rm -rf "$TMP"' EXIT

write_clean() {
  mkdir -p "$TMP/frontend/src/components" "$TMP/frontend/public"
  cat > "$TMP/frontend/src/siteRules.js" << 'EOF'
// These rules do not change.
// The browser tab title is exactly Covex on every page of this site.
// This site never shows an em dash. A missing figure is a hyphen.
// Text stays inside its box. A long id must not paint past a card or a table.

export const SITE_TAB_TITLE = 'Covex';
export const EMPTY_MARK = '-';
EOF
  cat > "$TMP/frontend/src/components/RouteMeta.jsx" << 'EOF'
export default function RouteMeta() {
  document.title = SITE_TAB_TITLE;
  return null;
}
EOF
  printf '<title>Covex</title>\n' > "$TMP/frontend/index.html"
  printf 'export const label = "plain hyphen";\n' > "$TMP/frontend/src/components/Clean.jsx"
  cat > "$TMP/frontend/src/index.css" << 'EOF'
/* Text stays inside its box. A long id must not paint past a card or a table. */
p, li, dd, dt, td, th, h1, h2, h3, h4, figcaption, label, a {
  overflow-wrap: anywhere;
}
EOF
}

run_gate() {
  SITE_RULES_ROOT="$TMP" bash "$GATE" >"$TMP/out" 2>&1
  echo $?
}

write_clean
rc=$(run_gate)
note "clean tree" 0 "$rc"
grep -q 'tab title Covex' "$TMP/out" || { fail=$((fail + 1)); echo "SELFTEST FAIL: a pass must name the tab rule"; }
grep -q 'no em dash' "$TMP/out" || { fail=$((fail + 1)); echo "SELFTEST FAIL: a pass must name the dash rule"; }

printf 'export const bad = "%s";\n' "$EM" >> "$TMP/frontend/src/components/Clean.jsx"
rc=$(run_gate)
note "em dash in a shipped file" 1 "$rc"
grep -q 'FAIL: the site contains an em dash' "$TMP/out" || { fail=$((fail + 1)); echo "SELFTEST FAIL: red, but without naming the dash rule"; }

write_clean
printf 'document.title = "About";\n' > "$TMP/frontend/src/components/RouteMeta.jsx"
rc=$(run_gate)
note "tab title leaves Covex" 1 "$rc"
grep -q 'document.title = SITE_TAB_TITLE' "$TMP/out" || { fail=$((fail + 1)); echo "SELFTEST FAIL: red, but without naming the tab assignment"; }

write_clean
printf 'export const SITE_TAB_TITLE = "Covex Studio";\n' > "$TMP/frontend/src/siteRules.js"
rc=$(run_gate)
note "pinned rule text removed" 1 "$rc"

write_clean
printf 'p { color: white; }\n' > "$TMP/frontend/src/index.css"
rc=$(run_gate)
note "long text can leave its box" 1 "$rc"
grep -q 'Text stays inside its box' "$TMP/out" || { fail=$((fail + 1)); echo "SELFTEST FAIL: red, but without naming the box rule"; }

rm -rf "$TMP/frontend/src"
rc=$(run_gate)
note "source tree missing" 2 "$rc"

if [ "$fail" -ne 0 ]; then
  echo "SELFTEST FAIL: $fail case(s) failed, $pass passed"
  exit 1
fi
echo "OK: site-rules selftest ($pass checks)."
