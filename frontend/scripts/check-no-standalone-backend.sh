#!/usr/bin/env bash
# check-no-standalone-backend.sh (owner t227u to t231u). Fails if the backend serves creator HTML
# outside the event frame, keeps a standalone site upload, or lets a record pick its listing.
# Usage: check-no-standalone-backend.sh <backend src dir>
set -u
SRC="${1:-/srv/covex/studio/backend/src}"; P="$SRC/platform.rs"; bad=0
fail() { echo "check-no-standalone-backend: $1"; bad=1; }
[ -f "$P" ] || { echo "no $P"; exit 2; }
for r in '/platform/site-digest' '/platform/projects/:key/site"' '/platform/projects/:key/site/live'; do
  grep -F ".route(\"$r" "$P" | grep -q 'gone_handler' || fail "retired route $r is not 410"
done
grep -q 'frame-ancestors' "$P" || fail "SITE_CSP has no frame-ancestors"
grep -q 'frame_request_ok(&path' "$P" || fail "bundle_handler does not refuse top level HTML"
grep -q '"listed": true,' "$P" || fail "normalize_record lets a record pick its listing"
grep -q 'fn root_claim_ok' "$P" || fail "no claim check for roots"
grep -q 'let ui = normalize_ui(&raw\["ui"\])?;' "$P" || fail "a deploy without its UI is accepted"
# Any other module that serves HTML from creator data must be named here first.
others=$(grep -l 'site-bundle\|creator_html' "$SRC"/*.rs 2>/dev/null | grep -v '/platform.rs$' | grep -v '/main.rs$' || true)
[ -z "$others" ] || fail "creator HTML served from $others"
[ $bad = 0 ] && echo "check-no-standalone-backend: ok"
exit $bad
