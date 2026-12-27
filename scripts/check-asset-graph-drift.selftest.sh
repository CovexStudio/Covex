#!/usr/bin/env bash
# Selftest for check-asset-graph-drift.sh: watch every refusal path go red before trusting a
# green run (the check rule - a gate never seen red proves nothing).
#
#   red 1  (exit 1) a route deleted from a copy of the measurement      -> ROUTE COVERAGE
#   red 2  (exit 1) a phantom route added to the copy                   -> ROUTE COVERAGE
#   red 3  (exit 1) a route planted in a copy of the router             -> ROUTE COVERAGE
#   red 4  (exit 2) a <Route> with an unreadable path in the router copy -> reader vs tag count
#   red 5  (exit 1) a measured page stripped of its evidence            -> evidence floor
#   red 6  (exit 1) a measured hostname planted in a generator copy     -> hand-written row scan
#   red 7  (exit 2) the committed measurement missing                   -> CANNOT VERIFY
#   red 8  (exit 1) a new origin literal planted in a built chunk       -> static DRIFT
#   red 9  (exit 1) an origin removed from a page in the doc copy       -> DRIFT (static or browser leg,
#                   whichever sees it first; the supplied label must be present EITHER way)
#   red 10 (exit 2) a supplied regeneration of some other build         -> CANNOT VERIFY
#   stable (exit 2 if not) two browser measurements of the same pages agree
#   green          the real tree passes, with the supplied regeneration
#
# The browser is expensive, so it runs at most three times here: once for the drift and green
# cases (or zero times when --regenerated hands in a measurement ci-local.sh just made), and
# twice more, on two pages, for the stability case. Every structural case runs with
# --skip-browser, which the gate itself labels as not-a-pass on every line.
#
#   scripts/check-asset-graph-drift.selftest.sh [--regenerated FILE]
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
GATE="$HERE/scripts/check-asset-graph-drift.sh"
GEN="$HERE/frontend/scripts/measure-asset-graph.mjs"
DOC="$HERE/docs/security/asset-graph.local.json"
ROUTER="$HERE/frontend/src/App.jsx"
DIST="$HERE/frontend/dist"
REGEN=""
while [ $# -gt 0 ]; do
  case "$1" in
    --regenerated) REGEN="$2"; shift 2 ;;
    *) echo "SELFTEST FAIL: unknown argument $1"; exit 1 ;;
  esac
done
export MSYS_NO_PATHCONV=1
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "SELFTEST FAIL: $1"; exit 1; }
npath() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
[ -f "$DOC" ] || fail "no committed measurement to mutate; generate and commit it first"
[ -f "$DIST/index.html" ] || fail "no built artifact; the gate needs one and so does this selftest"
NTMP="$(npath "$TMP")"
NGEN="$(npath "$GEN")"
NCOMPARE="$(npath "$HERE/frontend/scripts/asset-graph-compare.mjs")"

mutate() { # mutate <out> <node body operating on `d`>
  node -e '
    const fs = require("fs");
    const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    eval(process.argv[3]);
    fs.writeFileSync(process.argv[2], JSON.stringify(d, null, 2) + "\n");
  ' "$(npath "$DOC")" "$(npath "$1")" "$2" || fail "could not build the mutated copy for: $2"
}

# -- red 1: a route deleted from the measurement ------------------------------------------------
mutate "$TMP/route-deleted.json" 'const k = Object.keys(d.canonical.pages).find((k) => d.canonical.pages[k].canonical.kind === "route" && d.canonical.pages[k].canonical.router_path.length > 2); delete d.canonical.pages[k];'
out=$(bash "$GATE" --doc "$TMP/route-deleted.json" --skip-browser 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "route deleted: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "ROUTE COVERAGE" || fail "route deleted: refusal must name ROUTE COVERAGE"
echo "ok   [route deleted from the measurement]: red, exit 1, route coverage"

# -- red 2: a phantom route added to the measurement ---------------------------------------------
mutate "$TMP/phantom-route.json" 'const src = Object.values(d.canonical.pages).find((p) => p.canonical.kind === "route"); d.canonical.pages["/planted-phantom"] = JSON.parse(JSON.stringify(src)); d.canonical.pages["/planted-phantom"].canonical.router_path = "/planted-phantom";'
out=$(bash "$GATE" --doc "$TMP/phantom-route.json" --skip-browser 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "phantom route: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "ROUTE COVERAGE" || fail "phantom route: refusal must name ROUTE COVERAGE"
echo "ok   [phantom route in the measurement]: red, exit 1, route coverage"

# -- red 3: a route planted in a copy of the router ----------------------------------------------
sed 's#<Route path="\*"#<Route path="/planted-in-router" element={<NotFound />} />\n              <Route path="*"#' "$ROUTER" > "$TMP/App.planted.jsx"
grep -q '/planted-in-router' "$TMP/App.planted.jsx" || fail "could not plant a route in the router copy"
out=$(bash "$GATE" --router-file "$TMP/App.planted.jsx" --skip-browser 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "route planted in router: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "ROUTE COVERAGE" || fail "route planted in router: refusal must name ROUTE COVERAGE"
echo "ok   [route planted in the router]: red, exit 1, route coverage"

# -- red 4: a <Route> the reader cannot read ---------------------------------------------------------
sed 's#<Route path="\*"#<Route path={UNREADABLE} element={<NotFound />} />\n              <Route path="*"#' "$ROUTER" > "$TMP/App.unreadable.jsx"
out=$(bash "$GATE" --router-file "$TMP/App.unreadable.jsx" --skip-browser 2>&1); rc=$?
[ "$rc" -eq 2 ] || fail "unreadable route: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "CANNOT VERIFY" || fail "unreadable route: refusal must say CANNOT VERIFY"
echo "ok   [route the reader cannot read]: red, exit 2, cannot verify"

# -- red 5: a measured page stripped of its evidence -----------------------------------------------
mutate "$TMP/evidence-stripped.json" 'const p = Object.values(d.canonical.pages).find((p) => p.canonical.kind === "route"); p.canonical.governed_requests = {};'
out=$(bash "$GATE" --doc "$TMP/evidence-stripped.json" --skip-browser 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "evidence stripped: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "evidence floor" || fail "evidence stripped: refusal must name the evidence floor"
echo "ok   [page listed, evidence stripped]: red, exit 1, evidence floor"

# -- red 5b: the instrument recorded only documents, so it fetched nothing ------------------------
# The global liveness backstop. Every page keeps its document request and loses every other kind,
# which is what a measurement taken by a browser that never really loaded these pages looks like.
# It replaced a floor that counted distinct ORIGINS and so quietly depended on a page load
# reaching a third party; this one depends on nothing but the site fetching its own assets.
mutate "$TMP/kinds-stripped.json" 'for (const p of Object.values(d.canonical.pages)) { const g = p.canonical.governed_requests || {}; for (const o of Object.keys(g)) { g[o] = (g[o] || []).filter((e) => e && e.type === "document"); if (g[o].length === 0) delete g[o]; } }'
out=$(bash "$GATE" --doc "$TMP/kinds-stripped.json" --skip-browser 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "kinds stripped: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "distinct request kind(s) across every page" || fail "kinds stripped: refusal must name the request-kind floor"
echo "ok   [only documents recorded]: red, exit 1, liveness floor"

# -- red 6: a measured hostname planted in a generator copy -------------------------------------------
host="$(node "$NCOMPARE" canaries "$(npath "$DOC")" | grep -E '^"[a-z0-9.-]+\.[a-z]+"$' | head -1 | tr -d '"')"
[ -n "$host" ] || fail "no bare hostname canary could be extracted from the measurement"
cp "$GEN" "$TMP/gen-planted.mjs"
printf '\nconst HAND_WRITTEN_ORIGIN = "%s";\n' "$host" >> "$TMP/gen-planted.mjs"
out=$(bash "$GATE" --generator "$TMP/gen-planted.mjs" --skip-browser 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "planted hostname: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "as a literal" || fail "planted hostname: refusal must name the literal scan"
echo "ok   [hostname planted in the generator]: red, exit 1, hand-written row scan"

# -- red 7: the committed measurement missing ------------------------------------------------------------
out=$(bash "$GATE" --doc "$TMP/not-there.json" --skip-browser 2>&1); rc=$?
[ "$rc" -eq 2 ] || fail "missing measurement: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "CANNOT VERIFY" || fail "missing measurement: refusal must say CANNOT VERIFY"
echo "ok   [measurement missing]: red, exit 2, cannot verify"

# -- red 8: a new origin literal planted in a built chunk ---------------------------------------------------
# A copy of the artifact with one more absolute origin in one chunk: the static section
# regenerated from it cannot match the committed one. Proves the artifact-side leg is live.
mkdir -p "$TMP/dist-planted"
cp -R "$DIST/." "$TMP/dist-planted/"
chunk="$(cd "$TMP/dist-planted/assets" && ls *.js | head -1)"
printf '\n/* planted */ const PLANTED = "https://planted.invalid/never";\n' >> "$TMP/dist-planted/assets/$chunk"
out=$(bash "$GATE" --dist "$TMP/dist-planted" --skip-browser 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "planted origin in artifact: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "DRIFT" || fail "planted origin in artifact: refusal must name DRIFT"
echo "ok   [origin literal planted in a built chunk]: red, exit 1, static drift"

# -- the browser leg: one regeneration, supplied or performed ---------------------------------------------
if [ -n "$REGEN" ]; then
  [ -f "$REGEN" ] || fail "--regenerated file missing: $REGEN"
  cp "$REGEN" "$TMP/fresh.json"
  echo "     (browser regeneration supplied by the caller: $REGEN)"
else
  node "$NGEN" --target local --out "$NTMP/fresh.json" > "$TMP/gen.log" 2>&1 || fail "the generator could not produce a fresh measurement: $(tail -5 "$TMP/gen.log")"
fi

# -- red 9: an origin removed from a page in the doc copy ----------------------------------------------------
mutate "$TMP/origin-removed.json" 'const p = Object.values(d.canonical.pages).find((p) => Object.keys(p.canonical.governed_requests).length > 1); const o = Object.keys(p.canonical.governed_requests).find((k) => k !== "self"); delete p.canonical.governed_requests[o];'
out=$(bash "$GATE" --doc "$TMP/origin-removed.json" --regenerated "$TMP/fresh.json" 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "origin removed: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "DRIFT" || fail "origin removed: refusal must name DRIFT"
echo "$out" | grep -q "SUPPLIED, NOT PERFORMED" || fail "origin removed: a supplied regeneration must be labelled as supplied"
# Which leg caught it depends on the origin the mutation stripped: a static literal is seen by
# 4a, a browser-only origin by 4b. Both are DRIFT and both must carry the label; say which.
leg=browser; echo "$out" | grep -q "committed static section" && leg=static
echo "ok   [origin removed from a measured page]: red, exit 1, $leg drift, labelled as supplied"

# -- red 10: a supplied regeneration of some other build ----------------------------------------------------
mutate "$TMP/other-build.json" 'd.observed.static.build_info = { commit: "other", builtAt: "1970-01-01T00:00:00.000Z" };'
out=$(bash "$GATE" --regenerated "$TMP/other-build.json" 2>&1); rc=$?
[ "$rc" -eq 2 ] || fail "other build supplied: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "CANNOT VERIFY" || fail "other build supplied: refusal must say CANNOT VERIFY"
echo "ok   [regeneration of another build supplied]: red, exit 2, cannot verify"

# -- stability: two measurements of the same pages agree ------------------------------------------------------
# The drift gate is only honest if a measurement of an unchanged tree is reproducible. Two runs
# over the two pages with the most moving parts (the home route with its idle-mounted frame and
# balance fetches, the creator page with its srcdoc frame) must agree byte for byte in their
# canonical section, or the instrument is unstable and no drift verdict can be trusted.
# /tool is in this list because it is the page that caught the instrument being unstable on
# 2026-09-06: it hard-navigates to the static cold-tool page, so whether the app shell it
# briefly mounts got its idle-mounted frame in before the new document committed was a race,
# and two runs of an unchanged tree disagreed. The measurement now records the document the
# visitor ENDS on and keeps the abandoned one in observed; this arm is what proves it.
pages="/,/covenant/:id#creator-page,/tool,/build,/roadmap,/pricing"
node "$NGEN" --target local --only "$pages" --out "$NTMP/run-a.json" > "$TMP/run-a.log" 2>&1 || fail "stability run A refused: $(tail -3 "$TMP/run-a.log")"
node "$NGEN" --target local --only "$pages" --out "$NTMP/run-b.json" > "$TMP/run-b.log" 2>&1 || fail "stability run B refused: $(tail -3 "$TMP/run-b.log")"
# Two early samples can agree while missing the same delayed request.
node -e '
  for (const input of process.argv.slice(1)) {
    const pages = JSON.parse(require("node:fs").readFileSync(input)).observed.pages;
    const tool = pages["/tool"];
    if (!tool.replaced_documents.some(doc => new URL(doc.url).pathname === "/tool") ||
        !tool.distinct_requests.some(line => line.endsWith("/tools/cold-recovery/")) ||
        tool.distinct_requests.some(line => line.includes("/dag/") || line.endsWith("/tool"))) {
      throw Error("The offline tool must keep its own document and separate the original shell");
    }
    for (const path of ["/build", "/roadmap", "/pricing"]) {
      const requests = pages[path]?.distinct_requests || [];
      if (!requests.some(line => /^GET fetch https?:\/\/[^/]+\/dag\/\?theme=/.test(line))) {
        throw Error("Missing first DAG relay check for " + path);
      }
    }
  }
' "$NTMP/run-a.json" "$NTMP/run-b.json" || fail "stability run missed a scheduled relay check"
if ! node "$NCOMPARE" diff-canonical "$NTMP/run-a.json" "$NTMP/run-b.json" > "$TMP/stability.diff"; then
  echo "CANNOT VERIFY: two measurements of an unchanged tree disagree; the instrument is unstable:"
  cat "$TMP/stability.diff"
  exit 2
fi
echo "ok   [two measurements of the same pages]: identical canonical sections"

# -- green: the real tree -----------------------------------------------------------------------------------------
out=$(bash "$GATE" --regenerated "$TMP/fresh.json" 2>&1); rc=$?
[ "$rc" -eq 0 ] || fail "real tree: expected exit 0, got $rc ($out)"
echo "$out" | grep -q "^OK: asset graph matches" || fail "real tree: the pass line is missing"
echo "ok   [real tree]: green"

echo "SELFTEST PASS: ten refusal paths seen red, the instrument reproduced itself, green run matches the committed measurement."
