#!/usr/bin/env bash
# Raise, refresh or clear ONE tracked issue for an ops condition.
#
# WHY ONE ISSUE, AND WHY IT IS UPDATED RATHER THAN REPEATED
# An alarm that files a new issue every six hours gets muted inside a week, and the real ones get
# muted with it. So a condition owns exactly one open issue, identified by its exact title: raising
# it again REPLACES the body with the current facts (so the issue is never a stale snapshot), and
# clearing it closes the issue with a note saying what fixed it. A condition that is fixed and then
# recurs opens a fresh issue, which is the behaviour you want: it is a new event.
#
# USAGE
#   GH_TOKEN=... GITHUB_REPOSITORY=owner/repo scripts/ops-issue.sh raise "<title>" <body-file>
#   GH_TOKEN=... GITHUB_REPOSITORY=owner/repo scripts/ops-issue.sh clear "<title>" "<closing note>"
#
# The token is read by name from GH_TOKEN and never printed. In a hosted workflow that was the
# per-run GITHUB_TOKEN; from a workstation, use a fine-grained token scoped to this repository
# with Issues read/write.
#
# Note (2026-08-10): the hosted workflows that called this were retired with hosted CI, so
# nothing invokes it automatically any more. It stays as the one-command manual tool for the
# titles they used to own - for example, closing a leftover pending-deploy issue:
#   GH_TOKEN=... GITHUB_REPOSITORY=CovexStudio/covex \
#     bash scripts/ops-issue.sh clear "[ops] a backend deploy is pending" "Retired with hosted CI."
# The box's own alerter (covex-alert.sh) files its issues through its own proven path, not this.
set -uo pipefail

ACTION="${1:-}"
TITLE="${2:-}"
ARG3="${3:-}"
LABEL="${OPS_ISSUE_LABEL:-ops-alert}"
REPO="${GITHUB_REPOSITORY:-}"
TOKEN="${GH_TOKEN:-}"
# Exported because every python helper below reads them from the environment rather than from
# argv: a title or a label is text, and text on a command line eventually meets a quote.
export TITLE LABEL

[ -n "$ACTION" ] && [ -n "$TITLE" ] || { echo "usage: ops-issue.sh raise|clear <title> <body-file|note>"; exit 2; }
[ -n "$REPO" ]  || { echo "FAIL: GITHUB_REPOSITORY is not set"; exit 2; }
[ -n "$TOKEN" ] || { echo "FAIL: GH_TOKEN is not set, so nothing can be reported. Refusing to pretend the alarm was raised."; exit 2; }

case "$ACTION" in
  raise|clear) : ;;
  *) echo "FAIL: unknown action '$ACTION' (expected raise or clear)"; exit 2 ;;
esac

api() { # <method> <path> [data-file]
  local method="$1" path="$2" data="${3:-}"
  if [ -n "$data" ]; then
    curl -sS -X "$method" -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" \
      --data-binary "@$data" "https://api.github.com/repos/${REPO}${path}"
  else
    curl -sS -X "$method" -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" \
      "https://api.github.com/repos/${REPO}${path}"
  fi
}

EXISTING=$(api GET "/issues?state=open&labels=${LABEL}&per_page=100" \
  | python3 -c 'import json,sys,os
try: d=json.load(sys.stdin)
except Exception: d=[]
print(next((str(i["number"]) for i in d if isinstance(i,dict) and i.get("title")==os.environ["TITLE"]),""))' 2>/dev/null)

case "$ACTION" in
  raise)
    BODY_FILE="$ARG3"
    [ -f "$BODY_FILE" ] || { echo "FAIL: no such body file: $BODY_FILE"; exit 2; }
    python3 -c 'import json,os,sys
body=open(sys.argv[1],encoding="utf-8").read()
print(json.dumps({"title":os.environ["TITLE"],"body":body,"labels":[os.environ["LABEL"]]}))' "$BODY_FILE" > /tmp/ops-issue.json
    if [ -n "$EXISTING" ]; then
      api PATCH "/issues/${EXISTING}" /tmp/ops-issue.json >/dev/null \
        && echo "refreshed issue #${EXISTING} with the current state"
    else
      api POST "/issues" /tmp/ops-issue.json \
        | python3 -c 'import json,sys; d=json.load(sys.stdin); print("opened issue #%s"%d["number"] if "number" in d else "FAILED to open an issue: %s"%d)'
    fi
    ;;
  clear)
    if [ -z "$EXISTING" ]; then
      echo "nothing to clear: no open issue titled '${TITLE}'"
      exit 0
    fi
    NOTE="${ARG3:-The condition no longer holds.}"
    python3 -c 'import json,sys; print(json.dumps({"body":sys.argv[1]}))' "$NOTE" > /tmp/ops-issue-comment.json
    api POST "/issues/${EXISTING}/comments" /tmp/ops-issue-comment.json >/dev/null
    printf '{"state":"closed"}' > /tmp/ops-issue-close.json
    api PATCH "/issues/${EXISTING}" /tmp/ops-issue-close.json >/dev/null \
      && echo "closed issue #${EXISTING}"
    ;;
esac
