#!/usr/bin/env bash
# Covex browser asset-graph drift gate. docs/security/asset-graph.local.json is a GENERATED
# measurement of what the browser loads, executes and connects to on every page the site
# serves (frontend/scripts/measure-asset-graph.mjs). A Content-Security-Policy is derived from
# that document, so the document has to stay true. This gate holds five promises:
#
#   1. EVERY ROUTE IS MEASURED. The router's own route list (read from src/App.jsx by the one
#      shared reader) equals the set of routes the document measured, in both directions, and
#      the reader is cross-checked against an independent count of `<Route` tags so a router
#      refactor cannot shrink the measured set quietly. Every static HTML page in the artifact
#      is measured too, including the generated cold-recovery tool.
#   2. EVERY MEASURED PAGE REALLY LOADED. Evidence floors: the document answered, the app shell
#      mounted (or the route redirected), the app's own script loaded, the catch-all rendered
#      the not-found page, a flag-gated route stayed off, the creator page rendered its srcdoc
#      frame and the probe reported from it.
#   3. NO HAND-WRITTEN ROWS. Every origin, bare hostname and route path the document records is
#      extracted FROM the document and must not appear as a quoted literal in the generator or
#      its helpers, so the measurement cannot be edited into existence.
#   4. NO DRIFT, CHEAPLY FIRST. The artifact-derived part of the document (the static section,
#      the edge header inventory, the advertised origin) is regenerated without a browser and
#      compared. Then the whole canonical section is regenerated in a real browser and compared.
#      Counts and timings live in the `observed` section and are never compared.
#   5. THE ARTIFACT IS THE PINNED ONE. frontend/dist must exist, carry the generated pages,
#      be newer than every tracked frontend source, and have been built with no VITE_* variable
#      set, or the measurement is of some other site (exit 2, never a pass).
#
# Exit codes: 0 pass; 1 drift, a coverage gap, a hole, or a planted literal; 2 cannot verify
# (missing inputs, stale or unpinned artifact, a reader that disagrees with the tag count, a
# regeneration that could not run). Exit 2 is never a pass.
#
#   scripts/check-asset-graph-drift.sh [--doc FILE] [--generator FILE] [--router-file FILE]
#       [--root DIR] [--dist DIR] [--regenerated FILE] [--skip-browser]
#
# --regenerated FILE hands the gate a measurement produced moments ago by the generator on the
# SAME artifact (ci-local.sh does this so one browser run serves the selftest and the gate);
# the gate verifies the file's build stamp equals the artifact's before trusting it, and says on
# every line of its output that the regeneration was supplied, not performed. --skip-browser
# runs only the browser-free checks and says so; it exists for the selftest's structural
# mutations and is NEVER a pass on its own. The other overrides exist for the selftest, which
# feeds this gate mutated copies and demands red (AGENTS.md rule 6).
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"

DOC="$HERE/docs/security/asset-graph.local.json"
GEN="$HERE/frontend/scripts/measure-asset-graph.mjs"
ROUTER="$HERE/frontend/src/App.jsx"
ROOT="$HERE"
DIST=""
REGEN=""
SKIP_BROWSER=0
while [ $# -gt 0 ]; do
  case "$1" in
    --doc) DOC="$2"; shift 2 ;;
    --generator) GEN="$2"; shift 2 ;;
    --router-file) ROUTER="$2"; shift 2 ;;
    --root) ROOT="$2"; shift 2 ;;
    --dist) DIST="$2"; shift 2 ;;
    --regenerated) REGEN="$2"; shift 2 ;;
    --skip-browser) SKIP_BROWSER=1; shift ;;
    *) echo "CANNOT VERIFY: unknown argument $1"; exit 2 ;;
  esac
done
[ -n "$DIST" ] || DIST="$ROOT/frontend/dist"
# The helpers always come from the tree; --generator swaps only the generator file (the selftest
# hands in a copy with a planted literal, and that copy sits in a scratch directory on its own).
SCRIPTS_DIR="$HERE/frontend/scripts"
COMPARE="$SCRIPTS_DIR/asset-graph-compare.mjs"
ROUTES_MJS="$SCRIPTS_DIR/asset-graph-routes.mjs"
STATIC_MJS="$SCRIPTS_DIR/asset-graph-static.mjs"

# Git Bash converts an argument that looks like a POSIX path into a Windows path before node
# sees it; a route key such as "/" would arrive as the Git install directory.
export MSYS_NO_PATHCONV=1
npath() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }

command -v node >/dev/null 2>&1 || { echo "CANNOT VERIFY: node is not available, so nothing can be regenerated"; exit 2; }
[ -f "$DOC" ] || { echo "CANNOT VERIFY: committed measurement missing: $DOC"; exit 2; }
for f in "$GEN" "$COMPARE" "$ROUTES_MJS" "$STATIC_MJS"; do
  [ -f "$f" ] || { echo "CANNOT VERIFY: generator file missing: $f"; exit 2; }
done
[ -f "$ROUTER" ] || { echo "CANNOT VERIFY: router missing: $ROUTER"; exit 2; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
NDOC="$(npath "$DOC")"
NROOT="$(npath "$ROOT")"
NDIST="$(npath "$DIST")"
# Every path node receives goes through npath: with MSYS_NO_PATHCONV set, a POSIX path such as
# /c/Users/... would otherwise reach node verbatim and resolve to a directory that does not exist.
NGEN="$(npath "$GEN")"
NCOMPARE="$(npath "$COMPARE")"
NROUTES="$(npath "$ROUTES_MJS")"

# -- 5. the artifact is the pinned one -----------------------------------------------------------
[ -f "$DIST/index.html" ] || { echo "CANNOT VERIFY: no built artifact at $DIST (run the frontend build first)"; exit 2; }
if [ "$ROOT" = "$HERE" ]; then
  # Every static page the sources carry must be in the artifact, the generated one included.
  while IFS= read -r rel; do
    [ -n "$rel" ] || continue
    [ -f "$DIST/$rel" ] || { echo "CANNOT VERIFY: static page $rel exists in frontend/public but not in the artifact; the build is stale or its prebuild did not run"; exit 2; }
  done < <(cd "$ROOT/frontend/public" && find . -type f -name '*.html' | sed 's#^\./##')
  while IFS= read -r rel; do
    [ -n "$rel" ] || continue
    [ -f "$DIST/$rel" ] || { echo "CANNOT VERIFY: the generated page $rel named in .gitignore is missing from the artifact; run the frontend build"; exit 2; }
  done < <(grep -oE '^frontend/public/[^ ]+\.html' "$ROOT/.gitignore" | sed 's#^frontend/public/##')
  # Newer sources than the artifact means the artifact is not this tree's.
  stale="$(cd "$ROOT" && git ls-files frontend/src frontend/public frontend/index.html frontend/vite.config.js frontend/package-lock.json 2>/dev/null \
    | while IFS= read -r f; do [ -f "$f" ] && [ "$f" -nt "$DIST/index.html" ] && echo "$f"; done | head -3)"
  if [ -n "$stale" ]; then
    echo "CANNOT VERIFY: the artifact is older than tracked frontend sources; rebuild before grading:"
    echo "$stale" | sed 's/^/  /'
    exit 2
  fi
fi
vite_set="$(env | grep -E '^VITE_' | cut -d= -f1 | tr '\n' ' ')"
if [ -n "$vite_set" ]; then
  echo "CANNOT VERIFY: VITE_* is set in this environment ($vite_set); the artifact would not be the pinned one"
  exit 2
fi

# The preview server this measurement drives carries the DAG relay plugin, which answers /dag/
# with a first-party placeholder unless this variable turns the live relay on. With it on the
# measurement would reach a third party from node, which is neither hermetic nor repeatable, and
# the drift comparison would grade whatever that party served that minute.
if [ -n "${COVEX_DAG_RELAY:-}" ]; then
  echo "CANNOT VERIFY: COVEX_DAG_RELAY is set in this environment; the preview server would fetch the DAG backdrop from its upstream and the measurement would not be hermetic"
  exit 2
fi

# -- 1. every route is measured ------------------------------------------------------------------
if grep -qE 'useRoutes\(|createBrowserRouter\(|createRoutesFromElements\(' "$ROUTER"; then
  echo "CANNOT VERIFY: the router uses a shape the route reader does not read (useRoutes/createBrowserRouter); update frontend/scripts/asset-graph-routes.mjs and its selftest first"
  exit 2
fi
tag_count="$(grep -cE '<Route\b' "$ROUTER" || true)"
if ! node "$NROUTES" --root "$NROOT" > "$TMP/router-routes.jsonl" 2> "$TMP/router.err"; then
  echo "CANNOT VERIFY: the route reader refused:"; sed 's/^/  /' "$TMP/router.err"; exit 2
fi
if [ "$ROOT" != "$HERE" ] || [ "$ROUTER" != "$HERE/frontend/src/App.jsx" ]; then
  # An override points the reader at a copy: read that copy directly.
  # Paths travel in the environment, never as positional arguments: under `node -e` the first
  # argument becomes argv[1], which is where a module looks to decide whether it was run directly.
  AG_ROUTES_MJS="$NROUTES" AG_ROUTER="$(npath "$ROUTER")" node -e '
    const { pathToFileURL } = require("url");
    import(pathToFileURL(process.env.AG_ROUTES_MJS).href).then((m) => {
      const fs = require("fs");
      for (const r of m.extractRoutes(fs.readFileSync(process.env.AG_ROUTER, "utf8"))) console.log(JSON.stringify(r));
    }).catch((e) => { console.error(e.message); process.exit(2); });
  ' > "$TMP/router-routes.jsonl" 2> "$TMP/router.err" || {
    echo "CANNOT VERIFY: the route reader refused the router copy:"; sed 's/^/  /' "$TMP/router.err"; exit 2; }
fi
read_count="$(wc -l < "$TMP/router-routes.jsonl" | tr -d ' ')"
if [ "$tag_count" != "$read_count" ]; then
  echo "CANNOT VERIFY: the router carries $tag_count <Route> tag(s) but the reader extracted $read_count path(s); a route shape the reader cannot read is present"
  exit 2
fi
if [ "$read_count" -lt 30 ]; then
  echo "CANNOT VERIFY: only $read_count route(s) read from the router; the reader or the router is broken"
  exit 2
fi
node -e 'const fs=require("fs"); for (const l of fs.readFileSync(process.argv[1],"utf8").split("\n").filter(Boolean)) console.log(JSON.parse(l).path);' "$(npath "$TMP/router-routes.jsonl")" | sort > "$TMP/router-paths.txt"
node "$NCOMPARE" routes "$NDOC" | sort > "$TMP/doc-paths.txt" || { echo "CANNOT VERIFY: could not list the document's routes"; exit 2; }
missing="$(comm -23 "$TMP/router-paths.txt" "$TMP/doc-paths.txt")"
extra="$(comm -13 "$TMP/router-paths.txt" "$TMP/doc-paths.txt")"
if [ -n "$missing" ] || [ -n "$extra" ]; then
  echo "ASSET GRAPH RED: ROUTE COVERAGE - the measurement and the router disagree."
  [ -n "$missing" ] && { echo "  in the router, NOT measured:"; echo "$missing" | sed 's/^/    /'; }
  [ -n "$extra" ] && { echo "  measured, NOT in the router:"; echo "$extra" | sed 's/^/    /'; }
  echo "  Fix: regenerate with 'node frontend/scripts/measure-asset-graph.mjs --out docs/security/asset-graph.local.json' and commit it with the route change."
  exit 1
fi
(cd "$DIST" && find . -type f -name '*.html' | sed 's#^\./#/#' | grep -vx '/index.html' | sort) > "$TMP/dist-pages.txt"
node "$NCOMPARE" static-pages "$NDOC" | sort > "$TMP/doc-pages.txt" || { echo "CANNOT VERIFY: could not list the document's static pages"; exit 2; }
missing="$(comm -23 "$TMP/dist-pages.txt" "$TMP/doc-pages.txt")"
extra="$(comm -13 "$TMP/dist-pages.txt" "$TMP/doc-pages.txt")"
if [ -n "$missing" ] || [ -n "$extra" ]; then
  echo "ASSET GRAPH RED: STATIC PAGE COVERAGE - the artifact's HTML pages and the measurement disagree."
  [ -n "$missing" ] && { echo "  served, NOT measured:"; echo "$missing" | sed 's/^/    /'; }
  [ -n "$extra" ] && { echo "  measured, NOT served:"; echo "$extra" | sed 's/^/    /'; }
  exit 1
fi

# -- 2. every measured page really loaded ----------------------------------------------------------
if ! node "$NCOMPARE" floors "$NDOC" > "$TMP/floors.txt"; then
  echo "ASSET GRAPH RED: a measured page did not clear its evidence floor:"
  cat "$TMP/floors.txt"
  exit 1
fi

# -- 3. no hand-written rows -------------------------------------------------------------------------
if ! node "$NCOMPARE" canaries "$NDOC" > "$TMP/canaries.txt" 2> "$TMP/canaries.err"; then
  cat "$TMP/canaries.err"; exit 2
fi
canary_count="$(grep -c '^"' "$TMP/canaries.txt")"
hits="$(grep -nF -f "$TMP/canaries.txt" "$GEN" "$COMPARE" "$ROUTES_MJS" "$STATIC_MJS" || true)"
if [ -n "$hits" ]; then
  echo "ASSET GRAPH RED: the generator carries a measured origin, hostname or route as a literal (zero are allowed):"
  echo "$hits" | head -10 | sed 's/^/  /'
  exit 1
fi

# -- a supplied regeneration is validated and labelled BEFORE any drift verdict ---------------------------
# The header above promises that a supplied regeneration is labelled on every line of the
# output. It was not: the label was assigned inside 4b, so a drift the static leg (4a) caught
# first went out unlabelled. That made the selftest's "origin removed" case depend on WHICH
# origin its mutation happened to strip - a browser-only one was caught in 4b with the label,
# a static literal such as the font stylesheet in index.html was caught in 4a without it - and
# so on which measurement happened to be committed. Green on one tree, red on the next, with
# no change to the gate. Found 2026-09-05 when it blocked an unrelated land. Validating and
# labelling here, before either leg can exit, is the only ordering under which the promise
# holds; the build-stamp refusal is unchanged, it just happens earlier.
supplied=""
if [ -n "$REGEN" ]; then
  [ -f "$REGEN" ] || { echo "CANNOT VERIFY: --regenerated file missing: $REGEN"; exit 2; }
  want="$(node -e 'const fs=require("fs");try{console.log(JSON.parse(fs.readFileSync(process.argv[1],"utf8")).builtAt||"")}catch{console.log("")}' "$(npath "$DIST/build-info.json")")"
  have="$(node "$NCOMPARE" built-at "$(npath "$REGEN")")"
  if [ -z "$want" ] || [ "$want" != "$have" ]; then
    echo "CANNOT VERIFY: the supplied regeneration measured a build stamped '$have' but the artifact is stamped '$want'; it is not a measurement of this artifact"
    exit 2
  fi
  cp "$REGEN" "$TMP/fresh.json"
  supplied=" (REGENERATION SUPPLIED, NOT PERFORMED: $REGEN)"
fi

# -- 4a. drift, without a browser -----------------------------------------------------------------------
if ! node "$NGEN" --target local --static-only --root "$NROOT" --dist "$NDIST" --out "$(npath "$TMP/static.json")" > "$TMP/static.log" 2>&1; then
  echo "CANNOT VERIFY: the static scan refused:"; sed 's/^/  /' "$TMP/static.log"; exit 2
fi
if ! node "$NCOMPARE" diff-static "$NDOC" "$(npath "$TMP/static.json")" > "$TMP/static.diff"; then
  echo "ASSET GRAPH RED: DRIFT - the artifact and its sources no longer produce the committed static section.$supplied"
  cat "$TMP/static.diff"
  echo "  Fix: regenerate the measurement and commit it with the change that moved it. Never edit it by hand."
  exit 1
fi

# -- 4b. drift, in a real browser ----------------------------------------------------------------------------
if [ "$SKIP_BROWSER" = 1 ]; then
  echo "BROWSER REGENERATION SKIPPED (--skip-browser): this run proves the structural checks only and is not a pass of the gate."
  echo "OK-STRUCTURAL: $(node "$NCOMPARE" summary "$NDOC"); generator carries none of the $canary_count canaries; static section matches the artifact."
  exit 0
fi
if [ -z "$REGEN" ]; then
  if ! node "$NGEN" --target local --root "$NROOT" --dist "$NDIST" --out "$(npath "$TMP/fresh.json")" > "$TMP/gen.log" 2>&1; then
    rc=$?
    if [ "$rc" -eq 2 ]; then echo "CANNOT VERIFY: the generator refused (exit 2):"; else echo "ASSET GRAPH RED: the generator failed (exit $rc):"; fi
    tail -20 "$TMP/gen.log" | sed 's/^/  /'
    [ "$rc" -eq 2 ] && exit 2
    exit 1
  fi
fi
if ! node "$NCOMPARE" diff-canonical "$NDOC" "$(npath "$TMP/fresh.json")" > "$TMP/canonical.diff"; then
  echo "ASSET GRAPH RED: DRIFT - a fresh browser measurement does not reproduce the committed document.$supplied"
  cat "$TMP/canonical.diff"
  echo "  If the tree changed: regenerate and commit the measurement with the change. If nothing changed,"
  echo "  run the selftest's stability case: an unstable measurement is a bug in the instrument, not drift."
  exit 1
fi

echo "OK: asset graph matches its measurement$supplied: $(node "$NCOMPARE" summary "$NDOC"); every router route and every served page measured; generator carries none of the $canary_count canaries."
exit 0
