#!/usr/bin/env bash
# Is the backend that is actually SERVING the same code as `main`?
#
# WHY THIS EXISTS
# On 2026-08-05 the live backend was found to be FIFTY commits behind `main`. Nothing was red.
# The service was up, CI was green, every PR was merged - the box was simply running an older
# binary, and no check anywhere compared the two. The frontend had the identical problem (ten days
# behind, serving no security headers). This script is the alarm that makes a stale deploy
# impossible to sit on quietly.
#
# WHERE IT RUNS (updated 2026-08-10)
# The scheduled leg that used to run this from hosted CI every 6 hours retired with hosted CI.
# The always-on watchdog is now the deploy-freshness block of deploy/server/covex-selfcheck.sh,
# on the box, every 30 minutes; the argument for why nothing pushes to the box is at the top of
# deploy/server/covex-autodeploy.sh. THIS script stays what it always was underneath: the same
# comparison, runnable from any workstation with curl and this repository, no credential needed.
#
# It compares one fact against another fact:
#   * what the live service says it is running   -> /status.git_commit_full, baked into the binary at
#     compile time by backend/build.rs, so it cannot be faked by a runtime directory reset
#   * what the default branch says it should be  -> the tip of main in this repository
#
# WHY A GRACE PERIOD, AND WHY IT IS SHORT
# A backend deploy restarts a live money service, so there is a real gap between "merged" and
# "deployed" while a human picks the moment. If this went red the instant a merge landed, red
# would be the normal state of the repository within a day, and an alarm that is always on is an
# alarm that gets muted - which is exactly how the 50-commit drift survived. So a deploy that is
# merely PENDING is reported and not judged; a deploy that has been pending longer than
# COVEX_MAX_DEPLOY_LAG_HOURS is a failure. The default of 24h bounds the worst case at about a day
# of drift instead of the ten days and fifty commits that actually happened.
#
# USAGE
#   bash scripts/check-deploy-freshness.sh
#   COVEX_STATUS_URL=... COVEX_MAX_DEPLOY_LAG_HOURS=6 bash scripts/check-deploy-freshness.sh
#
# ENVIRONMENT (all optional; every one of them exists so this check can be FALSIFIED against a
# fixture rather than believed - see scripts/check-deploy-freshness.selftest.sh)
#   COVEX_STATUS_URL             the health endpoint to ask (default the production API)
#   COVEX_STATUS_JSON            read that JSON from a FILE instead, so the test needs no network
#   COVEX_REPO_DIR               the repository to compare against (default: this one)
#   COVEX_MAIN_REF               the ref that is "what should be live" (default origin/main, then main)
#   COVEX_MAX_DEPLOY_LAG_HOURS   how long a pending deploy may stay pending (default 24)
#
# EXIT CODES
#   0  the live commit is the tip of main, or is behind it but still inside the grace period
#   1  STALE, or running something that is not on main at all, or reporting no provenance
#   2  could not check (unreachable endpoint, unusable repository). A check that inspected
#      nothing must never report success.
set -uo pipefail

URL=${COVEX_STATUS_URL:-https://api.covex.studio/status}
STATUS_JSON=${COVEX_STATUS_JSON:-}
REPO=${COVEX_REPO_DIR:-$(cd "$(dirname "$0")/.." && pwd)}
MAX_LAG_H=${COVEX_MAX_DEPLOY_LAG_HOURS:-24}

cd "$REPO" 2>/dev/null || { echo "CANNOT CHECK: no such directory: $REPO"; exit 2; }
git rev-parse --git-dir >/dev/null 2>&1 || { echo "CANNOT CHECK: $REPO is not a git repository"; exit 2; }

# ---- 1. What is live? ---------------------------------------------------------------------------
if [ -n "$STATUS_JSON" ]; then
  [ -f "$STATUS_JSON" ] || { echo "CANNOT CHECK: no such status fixture: $STATUS_JSON"; exit 2; }
  BODY=$(cat "$STATUS_JSON")
  SOURCE="fixture $STATUS_JSON"
else
  BODY=$(curl -sS --max-time 25 "$URL" 2>&1)
  rc=$?
  [ "$rc" -eq 0 ] || { echo "CANNOT CHECK: \`$URL\` could not be reached (curl exit $rc): $(printf '%s' "$BODY" | head -c 200)"; exit 2; }
  SOURCE="$URL"
fi

# Parsed the same way deploy/install-binary.sh parses it, and for the same reason: no python and
# no jq, so this runs identically on a runner, on the box and on a maintainer's machine.
RUNNING=$(printf '%s' "$BODY" | grep -o '"git_commit_full":"[^"]*"' | cut -d'"' -f4)

case "$RUNNING" in
  *[!0-9a-f]*|'') RUNNING_VALID=0 ;;
  *) case "${#RUNNING}" in 40|64) RUNNING_VALID=1 ;; *) RUNNING_VALID=0 ;; esac ;;
esac
if [ "$RUNNING_VALID" -ne 1 ]; then
  echo "DEPLOY FRESHNESS FAILED"
  echo "- the live service at $SOURCE reports git_commit_full='${RUNNING:-<missing>}', so there is no way to"
  echo "  tell what code is serving. That is not a pass: provenance is the whole point of the field."
  echo "  backend/build.rs bakes the commit at build time, so 'unknown' means the binary was built"
  echo "  outside a checkout - it did not come from CI, and nothing knows what is in it."
  exit 1
fi

# ---- 2. What should be live? --------------------------------------------------------------------
MAIN_REF=${COVEX_MAIN_REF:-}
if [ -z "$MAIN_REF" ]; then
  for candidate in origin/main main; do
    if git rev-parse --verify --quiet "${candidate}^{commit}" >/dev/null; then MAIN_REF=$candidate; break; fi
  done
fi
[ -n "$MAIN_REF" ] || { echo "CANNOT CHECK: neither origin/main nor main exists in $REPO"; exit 2; }
MAIN_SHA=$(git rev-parse --verify --quiet "${MAIN_REF}^{commit}") \
  || { echo "CANNOT CHECK: '$MAIN_REF' does not resolve to a commit in $REPO"; exit 2; }

# ---- 3. Is the live commit even a commit we know? -----------------------------------------------
# A shallow clone would resolve nothing and every run would look stale, so say which it is: a
# missing object here is "could not check", not "stale".
RUNNING_FULL="$RUNNING"
if ! git cat-file -e "${RUNNING_FULL}^{commit}" 2>/dev/null; then
  if [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" = "true" ]; then
    echo "CANNOT CHECK: commit $RUNNING is unknown to this SHALLOW clone. Check out with fetch-depth: 0."
    exit 2
  fi
  echo "DEPLOY FRESHNESS FAILED"
  echo "- the live service is running commit \`$RUNNING\`, which does not exist in this repository at all."
  echo "  Either it was built from an unpushed tree, or the branch it came from was rewritten. Nothing"
  echo "  in git describes what is serving mainnet traffic right now. Find out what it is before"
  echo "  anything else."
  exit 1
fi

# ---- 4. Fresh, pending, or stale? ---------------------------------------------------------------
if [ "$RUNNING_FULL" = "$MAIN_SHA" ]; then
  echo "deploy freshness PASS: the live backend is running the tip of $MAIN_REF ($RUNNING)"
  exit 0
fi

if ! git merge-base --is-ancestor "$RUNNING_FULL" "$MAIN_SHA"; then
  echo "DEPLOY FRESHNESS FAILED"
  echo "- the live service is running \`$RUNNING\`, which is NOT an ancestor of $MAIN_REF"
  echo "  ($(git rev-parse --short=8 "$MAIN_SHA")). Production is serving code that is not on the default"
  echo "  branch: a hand-built binary, a branch build, or a history that was rewritten under it."
  echo "  Whatever is live was never reviewed as part of main."
  exit 1
fi

BEHIND=$(git rev-list --count "${RUNNING_FULL}..${MAIN_SHA}")
OLDEST=$(git rev-list "${RUNNING_FULL}..${MAIN_SHA}" | tail -1)
STALE_SINCE=$(git show -s --format=%ct "$OLDEST")
NOW=$(date -u +%s)
LAG_H=$(( (NOW - STALE_SINCE) / 3600 ))
SUMMARY="the live backend is $BEHIND commit(s) behind $MAIN_REF: running $RUNNING, $MAIN_REF is at $(git rev-parse --short=8 "$MAIN_SHA"). The oldest undeployed commit landed ${LAG_H}h ago."

# Strictly less than, so the knob means what it says at both ends: COVEX_MAX_DEPLOY_LAG_HOURS=0 is
# "any drift at all is a failure" rather than "anything under an hour is fine", and the default 24
# fails exactly when the oldest undeployed commit turns a day old.
if [ "$LAG_H" -lt "$MAX_LAG_H" ]; then
  echo "deploy freshness PASS (deploy PENDING, inside the ${MAX_LAG_H}h grace period)"
  echo "- $SUMMARY"
  echo "- Ship it with: bash deploy/ship-backend.sh"
  exit 0
fi

echo "DEPLOY FRESHNESS FAILED"
echo "- $SUMMARY That is past the ${MAX_LAG_H}h limit (COVEX_MAX_DEPLOY_LAG_HOURS)."
echo "- Undeployed commits, oldest first:"
git log --reverse --format='    %h %ad %s' --date=short "${RUNNING_FULL}..${MAIN_SHA}" | head -30
[ "$BEHIND" -gt 30 ] && echo "    ... and $((BEHIND - 30)) more"
echo "- Ship it with: bash deploy/ship-backend.sh    (then this alarm clears itself)"
echo "- Every commit above is code that is reviewed, merged, gate-green and NOT running. Anything"
echo "  the repository claims about production is only true of the tree, not of the service."
exit 1
