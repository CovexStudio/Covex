#!/usr/bin/env bash
# VERIFY THE VERIFIER for scripts/check-no-lucide-barrel.sh.
#
# That gate spends its whole life printing OK, and until 2026-08-06 it printed OK for a tree
# where the barrel had been imported straight into the eager entry. Its git pathspec
# ('frontend/src/**/*.jsx') required at least one directory level, so frontend/src/App.jsx and
# frontend/src/main.jsx - the two files whose chunk IS the homepage critical path, the single
# thing the gate exists to protect - were outside the scan, along with every .ts/.tsx source.
# The gate was strictly weakest exactly where it mattered most, and nothing else covered it: no
# frontend test mentions lucide.
#
# So this feeds it broken worlds and demands each one goes red, and one good world and demands
# that stays green (a check that always fails catches everything and is equally worthless). The
# cases are chosen around the way a path-scoped grep rots: the file that matters is not in the
# scan, so the grep finds nothing and the gate reports success having inspected an empty set.
#
# It is hermetic: fixture trees are throwaway git repositories under a temporary directory
# (the gate runs `git rev-parse --show-toplevel` and `git grep`, so it needs a real one). It
# touches nothing outside that directory, compiles nothing, and reaches no host.
#
#   bash scripts/check-no-lucide-barrel.selftest.sh
#
# Exit 0 only if every case behaved exactly as demanded.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
CHECKER="$HERE/check-no-lucide-barrel.sh"
[ -f "$CHECKER" ] || { echo "FAIL: cannot find $CHECKER"; exit 2; }

WORK=$(mktemp -d 2>/dev/null) || { echo "FAIL: mktemp -d does not work here, so nothing can be tested"; exit 2; }
trap 'rm -rf "$WORK"' EXIT

CASES=0
FAILURES=0

# A static barrel import, assembled rather than written out, so this selftest can never trip the
# real gate when the gate scans the repository it lives in.
BARREL="import { Zap } from '""lucide-react""'"

# ---- fixture: the smallest tree with the shape the real one has ---------------------------------
# Two top-level entry files, one nested page, one nested .tsx component, and the allowlisted
# shims. Every file starts clean; each case breaks exactly one of them.
new_tree() { # <name> -> echoes the path of a fresh good fixture, or returns 1
  local dir="$WORK/$1"
  rm -rf "$dir"
  mkdir -p "$dir/frontend/src/pages" "$dir/frontend/src/lib" "$dir/frontend/src/components" || return 1
  printf 'export default function App() { return null }\n'        > "$dir/frontend/src/App.jsx"
  printf 'import App from "./App.jsx"\nexport { App }\n'          > "$dir/frontend/src/main.jsx"
  printf 'export function About() { return null }\n'              > "$dir/frontend/src/pages/About.jsx"
  printf 'export const Toggle = () => null\n'                     > "$dir/frontend/src/components/ThemeToggle.tsx"
  printf 'export const cn = (x) => x\n'                           > "$dir/frontend/src/lib/utils.ts"
  printf 'body { color: red }\n'                                  > "$dir/frontend/src/index.css"
  # The allowlisted shims: these DO import the barrel and must stay green.
  printf '%s\nexport { Zap }\n' "$BARREL"                         > "$dir/frontend/src/lib/icons.js"
  printf '%s\nexport { Zap }\n' "$BARREL"                         > "$dir/frontend/src/lib/routeIcons.js"
  printf 'export const load = () => import("lucide-""react")\n'   > "$dir/frontend/src/lib/lucideLazy.jsx"
  (
    cd "$dir" || exit 1
    git init -q . || exit 1
    git add -A || exit 1
  ) >/dev/null 2>&1 || { echo "FAIL: could not build a git fixture in $dir" >&2; return 1; }
  printf '%s' "$dir"
}

# `git add` is what puts a file in the scan: git grep only reads tracked files, exactly as it
# does in CI on a fresh checkout. Breaking a case therefore means writing the file AND adding it.
break_with_barrel() { # <tree> <relative path>
  printf '%s\n' "$BARREL" >> "$1/$2"
  ( cd "$1" && git add -A ) >/dev/null 2>&1
}

# ---- case runner --------------------------------------------------------------------------------
expect_red() { # <name> <tree>
  local name="$1" tree="$2" out rc
  CASES=$((CASES + 1))
  out=$( cd "$tree" && bash "$CHECKER" 2>&1 ); rc=$?
  if [ "$rc" = "0" ]; then
    echo "FAIL [$name]: the gate PASSED a tree that statically imports the barrel. This is the"
    echo "             vacuous-pass failure mode the gate exists to avoid."
    printf '%s\n' "$out" | sed 's/^/             | /'
    FAILURES=$((FAILURES + 1)); return
  fi
  echo "ok   [$name]: red (exit $rc)"
}

expect_green() { # <name> <tree>
  local name="$1" tree="$2" out rc
  CASES=$((CASES + 1))
  out=$( cd "$tree" && bash "$CHECKER" 2>&1 ); rc=$?
  if [ "$rc" != "0" ]; then
    echo "FAIL [$name]: the gate went RED on a clean tree. A check that always fails is as"
    echo "             useless as one that never does."
    printf '%s\n' "$out" | sed 's/^/             | /'
    FAILURES=$((FAILURES + 1)); return
  fi
  echo "ok   [$name]: green"
}

echo "== verifying that the lucide-barrel gate can actually FAIL =="

# The one case that must pass. Without it the gate could be `exit 1` and look thorough.
t=$(new_tree good) || exit 2
expect_green "clean tree, only the allowlisted shims import the barrel" "$t"

# THE REGRESSION. Top-level entry files: invisible to the old pathspec, and the worst possible
# place for the barrel to land, because their chunk is modulepreloaded on the homepage.
t=$(new_tree entry_app) || exit 2
break_with_barrel "$t" frontend/src/App.jsx
expect_red "barrel imported by the top-level App.jsx (eager entry)" "$t"

t=$(new_tree entry_main) || exit 2
break_with_barrel "$t" frontend/src/main.jsx
expect_red "barrel imported by the top-level main.jsx (eager entry)" "$t"

# The case the old pathspec did catch. It must keep working.
t=$(new_tree nested_page) || exit 2
break_with_barrel "$t" frontend/src/pages/About.jsx
expect_red "barrel imported by a nested page" "$t"

# TypeScript sources were outside the scan entirely, at any depth.
t=$(new_tree tsx_component) || exit 2
break_with_barrel "$t" frontend/src/components/ThemeToggle.tsx
expect_red "barrel imported by a .tsx component" "$t"

t=$(new_tree ts_lib) || exit 2
break_with_barrel "$t" frontend/src/lib/utils.ts
expect_red "barrel imported by a .ts module" "$t"

# A file git does not track is genuinely out of scope: CI grades a checkout, and a file that was
# never added is not in it. A modification to a file that IS tracked, on the other hand, is caught
# in the working tree - which is what makes the gate useful before the commit as well as after.
# Both behaviours are asserted rather than assumed.
t=$(new_tree untracked) || exit 2
printf '%s\n' "$BARREL" > "$t/frontend/src/Scratch.jsx"   # never git added
expect_green "a file git does not track is out of scope, as it is in CI" "$t"

t=$(new_tree uncommitted_edit) || exit 2
printf '%s\n' "$BARREL" >> "$t/frontend/src/App.jsx"      # tracked file, edit left unstaged
expect_red "an unstaged edit to a tracked entry file is still caught" "$t"

t=$(new_tree stylesheet) || exit 2
break_with_barrel "$t" frontend/src/index.css
expect_green "a stylesheet is not a source file and is not reported" "$t"

echo
# Non-vacuity: if the case list were ever emptied, this must not report a pass.
if [ "$CASES" -lt 6 ]; then
  echo "SELFTEST: only $CASES cases ran - this is not testing anything, refusing to pass."
  exit 2
fi
if [ "$FAILURES" -ne 0 ]; then
  echo "SELFTEST: FAIL - $FAILURES of $CASES cases missed. The lucide-barrel gate cannot be trusted."
  exit 1
fi
echo "SELFTEST: PASS ($CASES cases: the gate is green on a clean tree and red for a barrel import"
echo "          in the eager entry, a nested page, a .tsx and a .ts source)."
