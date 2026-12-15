#!/usr/bin/env bash
# VERIFY THE VERIFIER for scripts/check-deploy-freshness.sh.
#
# That script is the only thing standing between "the backend is fifty commits behind production"
# and nobody noticing, and it will spend almost all of its life printing PASS. A green tick from a
# check that cannot go red is worse than no check at all, because it buys false confidence - so
# this feeds it known-bad worlds and demands each one goes red, and one known-good world and
# demands that stays green (a check that always fails would "catch" everything and be just as
# useless).
#
# It is hermetic: a throwaway git repository with a synthetic history, and the live status served
# from a FILE rather than the network, so it grades the logic and never the weather. It touches
# nothing outside its own temporary directory and reaches no host.
#
#   bash scripts/check-deploy-freshness.selftest.sh
#
# Exit 0 only if every case behaved exactly as demanded.
set -uo pipefail

CHECKER="$(cd "$(dirname "$0")" && pwd)/check-deploy-freshness.sh"
[ -f "$CHECKER" ] || { echo "FAIL: cannot find $CHECKER"; exit 2; }

WORK=$(mktemp -d 2>/dev/null) || { echo "FAIL: mktemp -d does not work here, so nothing can be tested"; exit 2; }
trap 'rm -rf "$WORK"' EXIT

FIXTURE="$WORK/repo"
NOW=$(date -u +%s)
FAILURES=0
CASES=0

# ---- a synthetic main, with dates we control ----------------------------------------------------
# The commit dates are the input to the grace period, so they are set explicitly rather than
# inherited from whenever this test happens to run.
mkdir -p "$FIXTURE"
git init -q "$FIXTURE" || { echo "FAIL: git init does not work here"; exit 2; }
git -C "$FIXTURE" symbolic-ref HEAD refs/heads/main
# Only so a git-bash run is not buried in line-ending warnings about the fixture's own scratch file.
git -C "$FIXTURE" config core.autocrlf false
export GIT_AUTHOR_NAME=CovexStudio GIT_COMMITTER_NAME=CovexStudio
export GIT_AUTHOR_EMAIL=307423056+CovexStudio@users.noreply.github.com
export GIT_COMMITTER_EMAIL=307423056+CovexStudio@users.noreply.github.com

commit_at() { # <hours-ago> <message>
  local when="@$(( NOW - ($1 * 3600) )) +0000"
  echo "$2" >> "$FIXTURE/log.txt"
  git -C "$FIXTURE" add -A
  GIT_AUTHOR_DATE="$when" GIT_COMMITTER_DATE="$when" git -C "$FIXTURE" commit -q -m "$2"
}

commit_at 200 "c1 the commit production is running in the stale cases"
C1=$(git -C "$FIXTURE" rev-parse HEAD)
commit_at 72  "c2 merged three days ago and never deployed"
commit_at 71  "c3"
commit_at 70  "c4"
HEAD_SHA=$(git -C "$FIXTURE" rev-parse HEAD)

# A commit that is NOT on main: what a hand-built or branch-built binary looks like.
git -C "$FIXTURE" checkout -q -b sidebranch "$C1"
commit_at 5 "s1 built from a branch that was never merged"
SIDE=$(git -C "$FIXTURE" rev-parse HEAD)
git -C "$FIXTURE" checkout -q main

# A second history where everything undeployed is FRESH, to prove the grace period is what decides
# and not the mere fact of being behind.
FRESH_REPO="$WORK/fresh"
cp -r "$FIXTURE" "$FRESH_REPO"
FIXTURE_SAVE="$FIXTURE"; FIXTURE="$FRESH_REPO"
commit_at 0 "c5 merged just now"
FRESH_HEAD_PARENT=$(git -C "$FRESH_REPO" rev-parse HEAD~1)
FIXTURE="$FIXTURE_SAVE"

status_file() { # <file> <git_commit value or RAW:...>
  case "$2" in
    RAW:*) printf '%s' "${2#RAW:}" > "$1" ;;
    *)     printf '{"status":"ok","app":"Covex v1.0.0","git_commit":"%.8s","git_commit_full":"%s","node_connected":true}' "$2" "$2" > "$1" ;;
  esac
  printf '%s' "$1"
}

expect() { # <expected-exit> <label> <env=value>...
  local want="$1" label="$2"; shift 2
  CASES=$((CASES + 1))
  local out rc
  out=$(env "$@" bash "$CHECKER" 2>&1); rc=$?
  if [ "$rc" -eq "$want" ]; then
    printf 'ok    [exit %s] %s\n' "$rc" "$label"
  else
    FAILURES=$((FAILURES + 1))
    printf 'FAIL  [exit %s, wanted %s] %s\n' "$rc" "$want" "$label"
    printf '%s\n' "$out" | sed 's/^/        | /'
  fi
}

REPO_ENV="COVEX_REPO_DIR=$FIXTURE"
MAIN_ENV="COVEX_MAIN_REF=main"

# ---- the one case that must stay GREEN ----------------------------------------------------------
expect 0 "running the tip of main is fresh" \
  "$REPO_ENV" "$MAIN_ENV" "COVEX_STATUS_JSON=$(status_file "$WORK/head.json" "$HEAD_SHA")"

expect 0 "behind main but every undeployed commit is recent (inside the grace period)" \
  "COVEX_REPO_DIR=$FRESH_REPO" "$MAIN_ENV" "COVEX_MAX_DEPLOY_LAG_HOURS=24" \
  "COVEX_STATUS_JSON=$(status_file "$WORK/pending.json" "$FRESH_HEAD_PARENT")"

# ---- every case that must go RED ----------------------------------------------------------------
expect 1 "behind by a commit merged seconds ago, with the limit set to 0h (strict: no drift allowed)" \
  "COVEX_REPO_DIR=$FRESH_REPO" "$MAIN_ENV" "COVEX_MAX_DEPLOY_LAG_HOURS=0" \
  "COVEX_STATUS_JSON=$WORK/pending.json"

expect 1 "three commits behind, oldest merged 72h ago, limit 24h" \
  "$REPO_ENV" "$MAIN_ENV" "COVEX_MAX_DEPLOY_LAG_HOURS=24" \
  "COVEX_STATUS_JSON=$(status_file "$WORK/stale.json" "$C1")"

expect 1 "the same drift is judged by the limit, not by taste: 1h limit fails it too" \
  "$REPO_ENV" "$MAIN_ENV" "COVEX_MAX_DEPLOY_LAG_HOURS=1" \
  "COVEX_STATUS_JSON=$WORK/stale.json"

expect 0 "and a limit longer than the drift passes it, so the threshold is really the decider" \
  "$REPO_ENV" "$MAIN_ENV" "COVEX_MAX_DEPLOY_LAG_HOURS=999" \
  "COVEX_STATUS_JSON=$WORK/stale.json"

expect 1 "git_commit_full is 'unknown' (a binary built outside a checkout)" \
  "$REPO_ENV" "$MAIN_ENV" "COVEX_STATUS_JSON=$(status_file "$WORK/unknown.json" "unknown")"

expect 1 "the status JSON has no git_commit_full field at all" \
  "$REPO_ENV" "$MAIN_ENV" "COVEX_STATUS_JSON=$(status_file "$WORK/nofield.json" 'RAW:{"status":"ok"}')"

expect 1 "the legacy short git_commit alone is not exact release identity" \
  "$REPO_ENV" "$MAIN_ENV" "COVEX_STATUS_JSON=$(status_file "$WORK/legacy.json" "RAW:{\"status\":\"ok\",\"git_commit\":\"${HEAD_SHA:0:8}\"}")"

expect 1 "the endpoint answers with something that is not JSON" \
  "$REPO_ENV" "$MAIN_ENV" "COVEX_STATUS_JSON=$(status_file "$WORK/html.json" 'RAW:<html>502 Bad Gateway</html>')"

expect 1 "running a commit that exists but is NOT an ancestor of main" \
  "$REPO_ENV" "$MAIN_ENV" "COVEX_STATUS_JSON=$(status_file "$WORK/side.json" "$SIDE")"

expect 1 "running a commit this repository has never seen" \
  "$REPO_ENV" "$MAIN_ENV" "COVEX_STATUS_JSON=$(status_file "$WORK/ghost.json" "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef")"

# ---- a check that cannot check must not pass ----------------------------------------------------
expect 2 "the health endpoint is unreachable (exit 2: could not check, NOT a pass)" \
  "$REPO_ENV" "$MAIN_ENV" "COVEX_STATUS_URL=http://127.0.0.1:1/status"

expect 2 "the status fixture does not exist" \
  "$REPO_ENV" "$MAIN_ENV" "COVEX_STATUS_JSON=$WORK/does-not-exist.json"

expect 2 "the repository directory is not a repository" \
  "COVEX_REPO_DIR=$WORK" "$MAIN_ENV" "COVEX_STATUS_JSON=$WORK/head.json"

expect 2 "the ref to compare against does not exist" \
  "$REPO_ENV" "COVEX_MAIN_REF=refs/heads/nope" "COVEX_STATUS_JSON=$WORK/head.json"

echo "------------------------------------------------------------------"
if [ "$FAILURES" -ne 0 ]; then
  echo "SELFTEST FAILED: $FAILURES of $CASES cases behaved wrongly."
  echo "check-deploy-freshness.sh is NOT to be trusted until this is green: it is either blind to a"
  echo "drift it must catch, or it fails on a healthy deploy and will be muted within a week."
  exit 1
fi
echo "SELFTEST PASS: all $CASES cases behaved exactly as demanded (it goes red on every kind of"
echo "drift, green on a healthy deploy, and refuses to pass when it cannot check at all)."
exit 0
