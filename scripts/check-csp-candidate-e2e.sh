#!/usr/bin/env bash
# Covex CSP candidate e2e: drive every page the site serves in a real browser with the
# REPORT-ONLY candidate from deploy/security-headers.mjs attached (the measurement's
# --candidate mode, which swaps the strict probe for the candidate rendered per variant) and
# demand that the browser reports ZERO violations, page by page. A violation here is a page the
# candidate would break under enforcement, found before enforcement.
#
# One exception is named, not hidden: the creator-page fixture. Creator-authored covenant HTML
# renders inside a srcdoc frame that inherits the page's policy, and a hash-pinned script-src
# blocks the inline script and handler such a page carries. That is a design decision recorded
# in the owner queue (a separate origin or a sandbox with its own policy), not a value this
# policy can carry, so the fixture's violations are PRINTED and counted separately, and the gate
# is red only if they change shape (anything beyond an inline script, an inline handler, an
# inline style attribute or a data: image inside the srcdoc frame).
#
# Exit codes: 0 pass; 1 a page reported a violation the candidate would enforce against; 2
# cannot verify (the browser run refused, or measured zero pages).
#
#   scripts/check-csp-candidate-e2e.sh [--module FILE] [--out FILE]
#
# --module feeds a mutated header source (the selftest removes a measured origin and demands
# the violations appear). --out keeps the measurement for a phase report.
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
export MSYS_NO_PATHCONV=1
npath() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }

MODULE="$HERE/deploy/security-headers.mjs"
OUT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --module) MODULE="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    *) echo "CANNOT VERIFY: unknown argument $1"; exit 2 ;;
  esac
done
command -v node >/dev/null 2>&1 || { echo "CANNOT VERIFY: node is not available"; exit 2; }
[ -f "$MODULE" ] || { echo "CANNOT VERIFY: header source missing: $MODULE"; exit 2; }
GEN="$HERE/frontend/scripts/measure-asset-graph.mjs"
[ -f "$GEN" ] || { echo "CANNOT VERIFY: generator missing: $GEN"; exit 2; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
DOC="${OUT:-$TMP/candidate.json}"
if ! node "$(npath "$GEN")" --target local --candidate "$(npath "$MODULE")" --out "$(npath "$DOC")" > "$TMP/gen.log" 2>&1; then
  rc=$?
  echo "CANNOT VERIFY: the candidate measurement refused (exit $rc):"
  tail -15 "$TMP/gen.log" | sed 's/^/  /'
  exit 2
fi

node -e '
  const fs = require("fs");
  const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const pages = Object.entries(d.canonical.pages || {});
  if (pages.length === 0) { console.log("CANNOT VERIFY: the candidate run measured zero pages"); process.exit(2); }
  const ALLOWED_IN_SRCDOC = new Set(["script-src-elem inline", "script-src-attr inline", "style-src-elem inline", "style-src-attr inline", "img-src data"]);
  // The origin of the site itself, written absolute in a static page (the DAA converter fetches the
  // production API by its full URL): cross-origin on a local preview, the page itself where served.
  const advertised = (d.canonical.build_inputs || {}).advertised_origin || null;
  let red = 0, exception = 0, checked = 0, selfAbsolute = 0;
  for (const [key, p] of pages) {
    checked += 1;
    const v = p.canonical.probe_violations || [];
    if (v.length === 0) continue;
    const isFixture = key.endsWith("#creator-page");
    for (const x of v) {
      const shape = `${x.directive} ${x.blocked}`;
      if (isFixture && (x.frame === "srcdoc" || x.frame === "creator-frame") && ALLOWED_IN_SRCDOC.has(shape)) { exception += 1; console.log(`  known exception (creator frame content, owner-queued): ${key}: ${shape}`); continue; }
      if (advertised && x.blocked === advertised) { selfAbsolute += 1; console.log(`  self, written absolute (the origin of the site itself, cross-origin only on a local preview): ${key}: ${shape}`); continue; }
      red += 1;
      console.log(`  RED ${key}: ${x.directive} would block ${x.blocked} in frame ${x.frame}`);
    }
  }
  if (red) { console.log(`CSP CANDIDATE E2E RED: ${red} violation(s) the candidate would enforce against, across ${checked} pages.`); process.exit(1); }
  console.log(`OK: the candidate reports zero enforceable violations across ${checked} pages (${exception} known creator-content exception(s) inside the fixture srcdoc frame, ${selfAbsolute} absolute self reference(s)).`);
' "$(npath "$DOC")"
