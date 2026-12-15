#!/usr/bin/env bash
# Covex performance gate: forbid NEW static `from 'lucide-react'` (barrel) imports.
#
# The lucide-react barrel re-exports ~1960 icons (~603KB raw / ~150KB gzip). A static
# import of it from any chunk drags the whole barrel onto that chunk's load - and from the
# eager graph, onto the HOMEPAGE critical path (modulepreloaded in index.html). To keep
# that off route loads:
#   - The eager shell deep-imports its icons from src/lib/icons.js (per-icon ESM modules).
#   - Lazy routes + the components they pull deep-import from src/lib/routeIcons.js.
#   - The Studio IconPicker, which genuinely needs the full set, loads it LAZILY via
#     src/lib/lucideLazy.jsx's cached `import('lucide-react')` (a dynamic import, allowed).
#
# This gate fails if a NON-allowlisted source file statically imports the barrel, so the
# 603KB chunk can never silently re-enter a route (or the homepage) again. Add the icon to
# icons.js / routeIcons.js instead of importing the barrel.
#
# Usage: scripts/check-no-lucide-barrel.sh
set -uo pipefail
# Resolve the repository root, and REFUSE if it cannot be resolved. The obvious one-liner,
# `cd "$(git rev-parse --show-toplevel)" || exit 2`, is DEAD CODE: when git fails the command
# substitution is empty, and `cd ""` returns 0 without changing directory, so the `|| exit 2`
# branch is unreachable. The script then carries on from whatever directory it happened to start
# in and grades that instead, which for a scan gate means an empty result, which means a pass.
# Measured 2026-09-11: with git off PATH, check-forbidden-names.sh printed
# "OK: no forbidden project/product names." and exited 0 having scanned nothing.
_top=$(git rev-parse --show-toplevel 2>/dev/null)
if [ -z "$_top" ]; then
  echo "CANNOT VERIFY: could not resolve the repository root, so this gate graded nothing." >&2
  exit 2
fi
cd "$_top" || { echo "CANNOT VERIFY: could not enter the repository root $_top." >&2; exit 2; }

# Files allowed to reference 'lucide-react':
#   icons.js / routeIcons.js    - the deep-import shims (per-icon re-exports, tree-shaken)
#   lucideLazy.jsx              - the ONLY dynamic `import('lucide-react')` (lazy, off entry)
#   Markets.jsx                - legacy, owned by another lane + currently routeless (no chunk)
ALLOW='frontend/src/lib/icons\.js|frontend/src/lib/routeIcons\.js|frontend/src/lib/lucideLazy\.jsx|frontend/src/pages/Markets\.jsx'

# SCOPE. This used to pass the pathspecs 'frontend/src/**/*.js' and 'frontend/src/**/*.jsx'
# straight to git grep, and that made the gate BLIND to the two files it most needed to see.
# A git pathspec without :(glob) magic is matched by wildmatch WITHOUT pathname mode, so `**`
# is just `*` and the literal `/` between it and `*.jsx` is still REQUIRED: the pattern only
# ever matched a file at least one directory deep. frontend/src/App.jsx and
# frontend/src/main.jsx - the eager entry pair, the exact chunk this gate exists to keep the
# 603KB barrel off - were never scanned, and neither were the five .ts/.tsx sources. Verified
# 2026-08-06: a `import { Zap } from "lucide-react"` planted in App.jsx left the gate printing
# OK and exiting 0; the same line in pages/About.jsx went red. Nothing else covers it - no
# frontend test mentions lucide at all.
#
# So the directory is handed over whole and the extension filter is applied to the RESULTS,
# where it is plain text matching with no pathspec semantics to get wrong. Adding a source
# extension here is a one-word edit; adding a directory level is not needed at all.
# scripts/check-no-lucide-barrel.selftest.sh plants the barrel import in the top-level entry,
# in a nested file and in a .tsx file and demands the gate go red for each.
#
# STATIC barrel imports only: `... from 'lucide-react'` / `import 'lucide-react'`.
# A dynamic `import('lucide-react')` (lucideLazy) does NOT match this and is fine.
HITS=$(git grep -nE "from[[:space:]]+['\"]lucide-react['\"]|^import[[:space:]]+['\"]lucide-react['\"]" -- frontend/src 2>/dev/null \
  | grep -E "^frontend/src/[^:]*\.(js|jsx|ts|tsx):" \
  | grep -vE "^($ALLOW):" \
  || true)

if [ -n "$HITS" ]; then
  echo "FAIL: a source file statically imports the lucide-react barrel (~603KB)."
  echo "Deep-import the icon from src/lib/icons.js (eager shell) or src/lib/routeIcons.js"
  echo "(lazy routes) instead, so the full barrel stays off the route + homepage critical path."
  echo "------------------------------------------------------------------"
  printf '%s\n' "$HITS" | head -50
  echo "------------------------------------------------------------------"
  exit 1
fi
echo "OK: no static lucide-react barrel imports outside the allowed shims."
