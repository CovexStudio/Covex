#!/usr/bin/env bash
# Put the binary CI already built and tested onto the production box, in one command, from the
# operator's own machine.
#
#   bash deploy/ship-backend.sh                 # ship the tip of origin/main
#   bash deploy/ship-backend.sh <commit>        # ship a specific commit that CI built
#   bash deploy/ship-backend.sh --check-only    # prove it WOULD install, restart nothing
#   bash deploy/ship-backend.sh --verify-only   # prove the artifact is real, never touch the box
#
# WHY THE DEPLOY RUNS FROM HERE AND NOT FROM GITHUB ACTIONS
# Automating this in CI means putting an SSH credential for the production box into repository
# secrets. That box holds the money path: the mainnet node, Postgres, and the service that
# confirms payments. A credential there is not equivalent to a static-host token that ships the
# frontend - that one can replace a static bundle, this one is root on the machine. Anyone who can
# land a workflow file, and every third-party action a workflow pulls in, would be one step from
# it. deploy/install-binary.sh already refuses to put a GitHub token ON the box for the mirror
# image of this reason; putting a box key in GitHub is the same trade in the other direction.
#
# The cost of that choice is a human step, and a human step is exactly what let the running binary
# fall FIFTY commits behind main without anything going red. So the missing half is not automation,
# it is an alarm: scripts/check-deploy-freshness.sh compares what is serving against main every six
# hours and opens a tracked issue and a red run once a pending deploy gets old. Staleness is now
# loud, and shipping is one command. That is the trade this script exists to make.
#
# WHAT IT DOES
#   1. resolves the commit and finds the artifact CI published for exactly that commit
#      (the artifact only exists if fmt + build + test + clippy were green for that sha)
#   2. verifies the downloaded bytes against the sha256 CI published beside them
#   3. copies the binary AND deploy/install-binary.sh from THIS checkout to the box
#   4. runs install-binary.sh there as root: it re-verifies the sha256, checks the ELF and the
#      shared libraries, installs atomically, restarts, waits for /status to report the expected
#      commit, and rolls back to the previous binary if it does not
#   5. re-checks from OUTSIDE, over the public API, that the commit now serving is the one shipped
#
# ENVIRONMENT (all read by name; nothing is stored in this repository)
#   COVEX_GITHUB     a GitHub token that can read this repo's Actions artifacts
#   COVEX_HOST       the ssh destination, already including the user (user@host)
#   COVEX_SSH_KEY    path to the private key for that destination
#   COVEX_API        public API base for the final external check (default https://api.covex.studio)
#   COVEX_REPO_SLUG  owner/repo to pull artifacts from (default CovexStudio/covex)
set -uo pipefail

REPO_ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$REPO_ROOT" || exit 2

CHECK_ONLY=0
VERIFY_ONLY=0
TARGET=""
for arg in "$@"; do
  case "$arg" in
    --check-only) CHECK_ONLY=1 ;;
    # Downloads and checksums the artifact and stops there. No ssh, no scp, nothing on the box.
    # This is the half of the pipeline that can be exercised from anywhere, at any time, without
    # asking a production money service to restart - so it is the half that gets tested often.
    --verify-only) VERIFY_ONLY=1 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    -*) echo "unknown option: $arg"; exit 2 ;;
    *) TARGET="$arg" ;;
  esac
done

SLUG=${COVEX_REPO_SLUG:-CovexStudio/covex}
API=${COVEX_API:-https://api.covex.studio}
TOKEN=${COVEX_GITHUB:-${GH_TOKEN:-}}
HOST=${COVEX_HOST:-}
KEY=${COVEX_SSH_KEY:-}

# Fail loudly and IMMEDIATELY on a missing credential, before anything is downloaded or any
# connection is opened. A deploy that dies halfway with a cryptic ssh error is how a box ends up in
# a state nobody can describe.
missing=
[ -n "$TOKEN" ] || missing="$missing COVEX_GITHUB"
if [ "$VERIFY_ONLY" = "0" ]; then
  [ -n "$HOST" ] || missing="$missing COVEX_HOST"
  [ -n "$KEY" ]  || missing="$missing COVEX_SSH_KEY"
fi
if [ -n "$missing" ]; then
  echo "FATAL: missing environment:$missing"
  echo "These are read by name and never printed. Set them in the shell you run this from."
  exit 2
fi
if [ "$VERIFY_ONLY" = "0" ]; then
  [ -f "$KEY" ] || { echo "FATAL: COVEX_SSH_KEY does not point at a file"; exit 2; }
  case "$HOST" in
    *@*) : ;;
    *) echo "FATAL: COVEX_HOST must already include the user (user@host). Prepending one by hand is how"
       echo "       an agent got a box's fail2ban to lock it out for an hour and a half."; exit 2 ;;
  esac
fi

say() { echo "[ship $(date -u +%FT%TZ)] $*"; }

# ---- 1. Which commit? ---------------------------------------------------------------------------
if [ -z "$TARGET" ]; then
  TARGET=$(git rev-parse --verify --quiet origin/main) || {
    echo "FATAL: origin/main does not resolve here. Fetch first, or name a commit."; exit 2; }
  say "no commit given, using origin/main"
fi
FULL=$(git rev-parse --verify --quiet "${TARGET}^{commit}") || { echo "FATAL: '$TARGET' is not a commit in this checkout"; exit 2; }
SHORT=$(git rev-parse --short=8 "$FULL")
say "shipping $SHORT  $(git log -1 --format=%s "$FULL")"

# ---- 2. The artifact CI published for exactly that commit ---------------------------------------
gh_api() { curl -sS -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" "$@"; }

NAME="covex-backend-${FULL}"
say "looking for artifact $NAME"
INFO=$(gh_api "https://api.github.com/repos/${SLUG}/actions/artifacts?name=${NAME}&per_page=1")
# The query is filtered by exact name with per_page=1, so the first "id" in the payload is this
# artifact's. The whitespace class is load-bearing: the API pretty-prints (`"id": 123`), and a
# pattern without it silently matched nothing and reported a perfectly good artifact as missing.
ART_ID=$(printf '%s' "$INFO"  | grep -o '"id":[[:space:]]*[0-9]*'      | head -1 | grep -o '[0-9]*$')
EXPIRED=$(printf '%s' "$INFO" | grep -o '"expired":[[:space:]]*[a-z]*' | head -1 | grep -o '[a-z]*$')

if [ -z "$ART_ID" ]; then
  echo "FATAL: CI published no binary for $SHORT."
  echo "  The artifact is only produced by a PUSH to main whose whole gate was green, so either this"
  echo "  commit is not on main, or its CI run is still going, or it failed. Check the Actions tab."
  exit 1
fi
if [ "$EXPIRED" = "true" ]; then
  echo "FATAL: the artifact for $SHORT has expired (30 day retention) and cannot be downloaded."
  echo "  Re-run the ci workflow for that commit to rebuild it, or ship a newer commit."
  exit 1
fi

WORK=$(mktemp -d) || { echo "FATAL: mktemp -d failed"; exit 2; }
trap 'rm -rf "$WORK"' EXIT

# The download endpoint answers 302 to a signed storage URL that REJECTS an Authorization header,
# so the redirect is followed as a second, unauthenticated request rather than with curl -L.
DL=$(gh_api -o /dev/null -w '%{redirect_url}' "https://api.github.com/repos/${SLUG}/actions/artifacts/${ART_ID}/zip")
[ -n "$DL" ] || { echo "FATAL: no download URL for artifact $ART_ID (is the token allowed to read Actions?)"; exit 1; }
curl -sS -o "$WORK/artifact.zip" "$DL" || { echo "FATAL: downloading the artifact failed"; exit 1; }

if command -v unzip >/dev/null 2>&1; then
  unzip -q -o "$WORK/artifact.zip" -d "$WORK" || { echo "FATAL: could not unpack the artifact"; exit 1; }
elif command -v python3 >/dev/null 2>&1; then
  python3 -c 'import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' "$WORK/artifact.zip" "$WORK" \
    || { echo "FATAL: could not unpack the artifact"; exit 1; }
else
  echo "FATAL: neither unzip nor python3 is available to unpack the artifact"; exit 2
fi

BIN="$WORK/covex-backend"
[ -f "$BIN" ] || { echo "FATAL: the artifact did not contain covex-backend"; exit 1; }
[ -f "$WORK/covex-backend.sha256" ] || { echo "FATAL: the artifact did not contain the published sha256"; exit 1; }
EXPECTED_SHA=$(cut -d' ' -f1 < "$WORK/covex-backend.sha256")
[ -n "$EXPECTED_SHA" ] || { echo "FATAL: the published sha256 file is empty"; exit 1; }

# Checked here as well as on the box: a corrupt download should be caught before it is copied to a
# production machine, and install-binary.sh will check it again against the same published value.
ACTUAL_SHA=$(sha256sum "$BIN" | cut -d' ' -f1)
[ "$ACTUAL_SHA" = "$EXPECTED_SHA" ] || {
  echo "FATAL: sha256 mismatch after download."
  echo "  published $EXPECTED_SHA"
  echo "  got       $ACTUAL_SHA"
  exit 1; }
say "artifact verified: sha256 $ACTUAL_SHA ($(wc -c < "$BIN") bytes)"

if [ "$VERIFY_ONLY" = "1" ]; then
  say "VERIFY-ONLY: the binary CI published for $SHORT exists, downloads, and matches its published"
  say "checksum. Nothing was copied and no host was contacted. Ship it with: bash deploy/ship-backend.sh"
  exit 0
fi

# ---- 3. Copy the binary AND the installer that belongs with it ----------------------------------
# install-binary.sh is copied from THIS checkout every time rather than trusting a copy on the box,
# so the deploy procedure is always the reviewed one from the repository.
SSH="ssh -i $KEY -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o BatchMode=yes"
SCP="scp -i $KEY -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o BatchMode=yes"

say "copying to $HOST"
$SCP "$BIN" "$HOST:/tmp/covex-backend.incoming" || { echo "FATAL: scp of the binary failed"; exit 1; }
$SCP "$REPO_ROOT/deploy/install-binary.sh" "$HOST:/tmp/covex-install-binary.sh" || { echo "FATAL: scp of the installer failed"; exit 1; }

# ---- 4. Install on the box (or just prove it would install) -------------------------------------
if [ "$CHECK_ONLY" = "1" ]; then
  say "CHECK-ONLY: verifying the binary is installable on the box, restarting nothing"
  # `sudo env VAR=1 ...` rather than `sudo VAR=1 ...`: sudo refuses the second form outright unless
  # sudoers grants SETENV, and the dry run must not fail for a reason that has nothing to do with
  # the binary.
  $SSH "$HOST" "sudo env COVEX_DEPLOY_CHECK_ONLY=1 bash /tmp/covex-install-binary.sh /tmp/covex-backend.incoming $EXPECTED_SHA $FULL"
  rc=$?
  $SSH "$HOST" "rm -f /tmp/covex-backend.incoming /tmp/covex-install-binary.sh" >/dev/null 2>&1
  [ "$rc" -eq 0 ] && say "CHECK-ONLY PASS: $SHORT is deployable on this box. Nothing was changed."
  [ "$rc" -ne 0 ] && say "CHECK-ONLY FAILED (exit $rc). Do not deploy this binary."
  exit "$rc"
fi

say "installing (the service restarts; install-binary.sh rolls back if it does not come up healthy)"
$SSH "$HOST" "sudo bash /tmp/covex-install-binary.sh /tmp/covex-backend.incoming $EXPECTED_SHA $FULL"
rc=$?
$SSH "$HOST" "rm -f /tmp/covex-backend.incoming /tmp/covex-install-binary.sh" >/dev/null 2>&1
if [ "$rc" -ne 0 ]; then
  echo "FATAL: the install failed on the box (exit $rc)."
  echo "  Read the output above: install-binary.sh either refused the binary before touching the live"
  echo "  one, or rolled back to the previous binary. Confirm what is serving with:"
  echo "    curl -s $API/status | grep -o '\"git_commit_full\":\"[^\"]*\"'"
  exit 1
fi

# ---- 5. Prove it from outside ------------------------------------------------------------------
# install-binary.sh already waited for the loopback health endpoint. This is the different question:
# does the PUBLIC surface, through the edge, now serve the commit that was shipped. That is what
# every other check in this repository compares against.
say "confirming over the public API"
sleep 3
LIVE=$(curl -sS --max-time 25 "$API/status" | grep -o '"git_commit_full":"[^"]*"' | cut -d'"' -f4)
case "$LIVE" in
  "$FULL") say "DONE: $API is serving $LIVE" ;;
  *) echo "WARNING: the box reported a healthy install of $SHORT but $API/status says '$LIVE'."
     echo "  The install itself succeeded, so this is the edge or a cache, not the binary. Investigate"
     echo "  before assuming the deploy landed."
     exit 1 ;;
esac
