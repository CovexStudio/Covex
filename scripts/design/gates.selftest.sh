#!/usr/bin/env bash
# gates.selftest.sh - proves the four design gates can go red.
#
# AGENTS.md rule 6: a gate is not trusted until you have watched it fail. Each case below plants
# one specific defect the gate exists to catch, demands a non-zero exit, then confirms the same
# gate is green on the unmutated tree. A gate that stays green here is decoration, and this
# script fails loudly rather than letting it be trusted.
#
# The four defects are the ones the cohesion brief named:
#   (a) a raw hex in a component style          -> token-lint red
#   (b) a +30 degree hue shift on a dark accent -> hue-lock  red
#   (c) a 3px padding change in light only      -> parity    red
#   (d) an ink-muted value failing 4.5:1        -> contrast  red
#
# Everything happens in a sandbox copy. The real tree is never mutated, so an interrupted run
# cannot leave a planted defect behind - the failure mode that makes selftests dangerous.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SANDBOX="$(mktemp -d)"
trap 'rm -rf "$SANDBOX"' EXIT

mkdir -p "$SANDBOX/scripts/design" "$SANDBOX/frontend"
cp "$ROOT"/scripts/design/*.mjs "$SANDBOX/scripts/design/" || { echo "SELFTEST: CANNOT VERIFY - no gate scripts to copy"; exit 2; }
cp "$ROOT"/scripts/design/*.json "$SANDBOX/scripts/design/" || { echo "SELFTEST: CANNOT VERIFY - no token-lint baseline to copy"; exit 2; }

# The WHOLE source tree, not just index.css. token-lint holds a per-file line against a baseline
# naming 45 real files; a sandbox missing them makes the gate report CANNOT VERIFY on orphaned
# baseline entries, and a non-zero exit for that reason would let a dead gate look like a live
# one. Sources only, so this is a few MB and no node_modules.
cp -r "$ROOT/frontend/src" "$SANDBOX/frontend/src" || { echo "SELFTEST: CANNOT VERIFY - frontend/src missing"; exit 2; }

PRISTINE="$SANDBOX/pristine"
mkdir -p "$PRISTINE"
cp -r "$SANDBOX/scripts" "$SANDBOX/frontend" "$PRISTINE/"

fails=0
cases=0

restore() { rm -rf "$SANDBOX/scripts" "$SANDBOX/frontend"; cp -r "$PRISTINE/scripts" "$PRISTINE/frontend" "$SANDBOX/"; }

# want_red <label> <gate.mjs> - run the gate in the sandbox, demand a non-zero exit.
want_red() {
  local label="$1" gate="$2" out rc
  cases=$((cases + 1))
  out="$(cd "$SANDBOX" && node "scripts/design/$gate" . 2>&1)"; rc=$?
  if [ "$rc" -eq 0 ]; then
    echo "FAIL  $label"
    echo "      $gate exited 0 on a tree carrying the defect it exists to catch."
    echo "      $out"
    fails=$((fails + 1))
  else
    echo "ok    $label  ($gate exited $rc)"
    echo "      $(printf '%s' "$out" | head -2 | tail -1 | sed 's/^ *//')"
  fi
}

want_green() {
  local label="$1" gate="$2" out rc
  cases=$((cases + 1))
  out="$(cd "$SANDBOX" && node "scripts/design/$gate" . 2>&1)"; rc=$?
  if [ "$rc" -ne 0 ]; then
    echo "FAIL  $label"
    echo "      $gate exited $rc on the UNMUTATED tree, so its red above proves nothing."
    echo "      $out"
    fails=$((fails + 1))
  else
    echo "ok    $label  (clean tree, $gate exited 0)"
  fi
}

echo "=== baseline: every gate green on the unmutated tree ==="
want_green "token-lint clean" check-token-lint.mjs
want_green "hue-lock   clean" check-hue-lock.mjs
want_green "parity     clean" check-parity.mjs
want_green "contrast   clean" check-contrast.mjs

echo
echo "=== (a) a raw hex in a component style -> token-lint must go red ==="
mkdir -p "$SANDBOX/frontend/src/components"
printf 'export const Swatch = () => <div style={{ color: "#ff00ff" }} />;\n' \
  > "$SANDBOX/frontend/src/components/PlantedSwatch.jsx"
want_red "raw hex #ff00ff in a NEW component (no baseline line)" check-token-lint.mjs
restore

# The harder half, and the reason this gate holds a per-FILE line rather than one total. With
# 791 literals in the tree, a total-count ratchet catches a new hex only while nothing else is
# being removed; the moment phase 2 clears five from one file, three can be added to another and
# the total still falls. So plant one in a file that ALREADY carries literals and demand red.
printf '\nconst plantedSwatch = "#ff00ff";\n' >> "$SANDBOX/frontend/src/App.jsx"
want_red "raw hex added to App.jsx, which already carries literals" check-token-lint.mjs
restore

echo
echo "=== (b) a +30 degree hue shift on a dark accent token -> hue-lock must go red ==="
node -e '
  const fs = require("fs"), p = process.argv[1];
  let s = fs.readFileSync(p, "utf8");
  const before = s;
  s = s.replace(/(dark:[\s\S]*?)'"'"'accent-text'"'"': '"'"'oklch\(0\.8200 0\.1150 177\)'"'"'/,
                "$1'"'"'accent-text'"'"': '"'"'oklch(0.8200 0.1150 207)'"'"'");
  if (s === before) { console.error("PLANT FAILED: dark accent-text not found"); process.exit(9); }
  fs.writeFileSync(p, s);
' "$SANDBOX/scripts/design/tokens.mjs" || { echo "SELFTEST: CANNOT VERIFY - could not plant the hue shift"; exit 2; }
want_red "dark accent-text moved 177 -> 207" check-hue-lock.mjs
restore

echo
echo "=== (c) a 3px padding change in light theme only -> parity must go red ==="
printf '\n.light .intent-card { padding: 3px; }\n' >> "$SANDBOX/frontend/src/index.css"
want_red "light-only padding: 3px on .intent-card" check-parity.mjs
restore

echo
echo "=== (d) an ink-muted value failing 4.5:1 -> contrast must go red ==="
node -e '
  const fs = require("fs"), p = process.argv[1];
  let s = fs.readFileSync(p, "utf8");
  const before = s;
  s = s.replace(/'"'"'ink-muted'"'"': '"'"'oklch\(0\.4350 0\.0130 100\)'"'"'/,
                "'"'"'ink-muted'"'"': '"'"'oklch(0.7600 0.0130 100)'"'"'");
  if (s === before) { console.error("PLANT FAILED: light ink-muted not found"); process.exit(9); }
  fs.writeFileSync(p, s);
' "$SANDBOX/scripts/design/tokens.mjs" || { echo "SELFTEST: CANNOT VERIFY - could not plant the contrast defect"; exit 2; }
want_red "light ink-muted lifted to L 0.76 on a L 0.97 surface" check-contrast.mjs
restore

echo
echo "=== restored: every gate green again ==="
want_green "token-lint restored" check-token-lint.mjs
want_green "hue-lock   restored" check-hue-lock.mjs
want_green "parity     restored" check-parity.mjs
want_green "contrast   restored" check-contrast.mjs

echo
if [ "$fails" -ne 0 ]; then
  echo "DESIGN GATE SELFTEST: FAIL ($fails of $cases cases)"
  exit 1
fi
echo "DESIGN GATE SELFTEST: OK ($cases cases; all four gates went red on their own planted defect and green on the clean tree)"
