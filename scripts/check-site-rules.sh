#!/usr/bin/env bash
# Two site rules, and they do not change.
# 1. The browser tab title is exactly Covex on every page of this site.
# 2. This site never shows an em dash. A missing figure is a hyphen.
#
# The whole shipped frontend is graded, not the diff. A grandfathered em dash
# on a page the visitor can open is still a failure.
#
# SITE_RULES_ROOT overrides the repository root so the selftest can plant a
# tiny tree. Unset, this grades the real checkout.
set -uo pipefail

if [ -n "${SITE_RULES_ROOT:-}" ]; then
  ROOT="$SITE_RULES_ROOT"
else
  ROOT=$(cd "$(dirname "$0")/.." && pwd) || {
    echo "CANNOT VERIFY: could not resolve the repository root, so this gate graded nothing."
    exit 2
  }
fi

SRC="$ROOT/frontend/src"
INDEX="$ROOT/frontend/index.html"
RULES="$SRC/siteRules.js"
META="$SRC/components/RouteMeta.jsx"

[ -d "$SRC" ] || { echo "CANNOT VERIFY: $SRC is absent, so this gate graded nothing."; exit 2; }
[ -f "$RULES" ] || { echo "FAIL: $RULES is missing."; exit 1; }
[ -f "$META" ] || { echo "FAIL: $META is missing."; exit 1; }
[ -f "$INDEX" ] || { echo "FAIL: $INDEX is missing."; exit 1; }

fail=0
need() {
  if ! grep -F -q -- "$2" "$1"; then
    echo "FAIL: $1 is missing the pinned rule: $2"
    fail=1
  fi
}

CSS="$SRC/index.css"
[ -f "$CSS" ] || { echo "FAIL: $CSS is missing."; exit 1; }

need "$RULES" "The browser tab title is exactly Covex on every page of this site."
need "$RULES" "This site never shows an em dash. A missing figure is a hyphen."
need "$RULES" "Text stays inside its box. A long id must not paint past a card or a table."
need "$RULES" "export const SITE_TAB_TITLE = 'Covex';"
need "$INDEX" "<title>Covex</title>"
need "$CSS" "Text stays inside its box. A long id must not paint past a card or a table."
need "$CSS" "p, li, dd, dt, td, th, h1, h2, h3, h4, figcaption, label, a {
  overflow-wrap: anywhere;
}"

assigns=$(grep -n 'document\.title[[:space:]]*=' "$META" || true)
if [ -z "$assigns" ]; then
  echo "FAIL: RouteMeta never assigns document.title."
  fail=1
else
  count=$(printf '%s\n' "$assigns" | grep -c .)
  if [ "$count" -ne 1 ] || ! printf '%s\n' "$assigns" | grep -q 'document\.title = SITE_TAB_TITLE;'; then
    echo "FAIL: the tab title assignment must be the single line document.title = SITE_TAB_TITLE;"
    printf '%s\n' "$assigns"
    fail=1
  fi
fi

EM=$(printf '\xe2\x80\x94')
scanned=0
hits=""

scan_tree() {
  local dir="$1"
  [ -d "$dir" ] || return 0
  while IFS= read -r -d '' file; do
    case "$file" in
      *.test.js|*.test.jsx|*.spec.js|*.spec.jsx) continue ;;
    esac
    scanned=$((scanned + 1))
    if LC_ALL=C grep -F -q -- "$EM" "$file"; then
      hits="${hits}${file}"$'\n'
    fi
  done < <(find "$dir" \
    -type d \( -name node_modules -o -name dist -o -name __tests__ \) -prune -o \
    -type f \( -name '*.js' -o -name '*.jsx' -o -name '*.css' -o -name '*.html' \) \
    -print0)
}

scan_tree "$SRC"
scan_tree "$ROOT/frontend/public"
scanned=$((scanned + 1))
if LC_ALL=C grep -F -q -- "$EM" "$INDEX"; then
  hits="${hits}${INDEX}"$'\n'
fi

if [ "$scanned" -lt 1 ]; then
  echo "CANNOT VERIFY: the site scan read zero files, so this gate graded nothing."
  exit 2
fi

if [ -n "$hits" ]; then
  echo "FAIL: the site contains an em dash. Use a hyphen."
  printf '%s' "$hits"
  fail=1
fi

if [ "$fail" -ne 0 ]; then
  exit 1
fi

echo "OK: site rules hold ($scanned files, tab title Covex, no em dash, text stays in its box)."
