#!/usr/bin/env bash
# Covex's frontend is a browser-only Vite SPA. This proves it stays that way.
#
# WHY THIS EXISTS
# The frontend audit runs at --audit-level=critical rather than =high, and the single reason it is
# not =high is GHSA-qwww-vcr4-c8h2: "React Router: RSC Mode CSRF Bypass Allows Action Execution
# Before 400 Response" (high) affecting react-router 7.12.0 - 8.2.0. We run 7.18.2.
#
# It is NOT reachable here. The bug is in React Server Components mode - a SERVER feature. Covex
# ships `vite build` static assets, mounts BrowserRouter, imports nothing from react-router's server
# entrypoints, and has no SSR entry file. There is no server to CSRF.
#
# It is also NOT fixable forward: the vulnerable range has no patched release above it, so npm's
# only offered "fix" is to DOWNGRADE react-router-dom 7.18.2 -> 7.11.0, giving up seven minor
# versions to land before the bug was introduced. Trading working software for a vulnerability we
# cannot reach is a bad trade.
#
# So the exception is justified by an architectural fact, and this script is what stops that fact
# from silently changing. If Covex ever adopts server rendering or RSC mode, this goes red and the
# audit level must be revisited that same day.
set -uo pipefail
cd "$(dirname "$0")/../frontend" || exit 2

fail=0
bad() { echo "SPA GUARD: $1"; fail=1; }

[ -d src ] || { echo "SPA GUARD: no frontend/src - cannot verify anything, refusing to pass"; exit 2; }

# 1. No imports from react-router's server-side entrypoints. These are what enable the vulnerable
#    RSC/static-handler paths.
SERVER_IMPORTS=$(grep -rlE "react-router/server|react-router/rsc|@react-router/node|createStaticHandler|StaticRouter|unstable_RSC" src/ 2>/dev/null || true)
if [ -n "$SERVER_IMPORTS" ]; then
  bad "react-router SERVER entrypoints are now imported - RSC/CSRF advisory GHSA-qwww-vcr4-c8h2 may apply:"
  echo "$SERVER_IMPORTS" | sed 's/^/         /'
fi

# 2. No server entry file. Its presence is the clearest signal the app stopped being browser-only.
for f in src/entry.server.jsx src/entry.server.tsx src/entry.server.js src/entry.server.ts; do
  [ -f "$f" ] && bad "server entry $f exists - this is no longer a browser-only SPA"
done

# 3. The build must still be a plain static Vite build. `vite build` emits static assets; a
#    react-router server build would not.
BUILD=$(node -e "process.stdout.write(require('./package.json').scripts.build||'')" 2>/dev/null)
case "$BUILD" in
  *"vite build"*) : ;;
  "") bad "no build script found - cannot confirm this is still a static SPA" ;;
  *)  bad "build script is now '$BUILD', not a plain 'vite build' - re-check the audit level" ;;
esac

[ "$fail" -eq 0 ] && echo "SPA GUARD: clean - browser-only SPA, react-router server paths unused (GHSA-qwww-vcr4-c8h2 unreachable)"
exit "$fail"
