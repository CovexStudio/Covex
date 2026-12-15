#!/usr/bin/env bash
# Put the frontend bundle CI already built and gated onto the production box, in one command, from
# the operator's own machine.
#
#   bash deploy/ship-frontend.sh                 # ship the tip of origin/main to PRODUCTION
#   bash deploy/ship-frontend.sh <commit>        # ship a specific commit CI built
#   bash deploy/ship-frontend.sh --staging       # ship it to STAGING instead
#   bash deploy/ship-frontend.sh --check-only    # prove it WOULD install, switch nothing
#   bash deploy/ship-frontend.sh --verify-only   # prove the artifact is real, never touch the box
#
# --staging targets staging.covex.studio: its own nginx site, its own root, its own releases
# directory and its own release history. It cannot touch production, because every path it writes
# is derived from the target and the two targets have none in common. See deploy/STAGING.md.
#
# The box also deploys STAGING to itself, on a timer, from the newest green CI artifact - see
# deploy/server/covex-staging-autodeploy.sh. This script stays the way a HUMAN ships, and remains
# the only way anything reaches production.
#
# WHY THE DEPLOY RUNS FROM HERE AND NOT FROM GITHUB ACTIONS
# This is the same argument deploy/ship-backend.sh makes, and it survives the move of the site onto
# this box - it is in fact the reason the move needed an answer at all.
#
# The old frontend deploy was automated because the credential it needed was a token for a
# third-party static host, and the worst that token could do was replace a static bundle this
# repository can rebuild. Serving from the box changes the credential, not the payload: automating
# it now means an SSH key for the machine that runs the mainnet node, Postgres and the service that
# confirms payments, sitting in repository secrets where anyone who can land a workflow file - and
# every third-party action any workflow pulls in - can reach it.
#
# The obvious objection is that the key could be scoped: a dedicated user, a forced command, sudo
# limited to reloading nginx. That is a real mitigation and it was considered rather than waved
# away. It was rejected because the scoping lives ON THE BOX, in sshd_config, authorized_keys and
# sudoers, and NOTHING IN CI CAN PROVE IT IS STILL IN PLACE. A gate nobody can watch fail is not a
# gate. The forced command would also have to unpack an attacker-supplied archive as its whole job,
# so its safety would rest on one hand-written extraction script being permanently free of a path
# traversal - on the money box, forever, unverified. Trading a reviewed human step for an
# unverifiable one is not automation, it is a longer fuse.
#
# The cost of that choice is a human step, and a human step is exactly what let the live site fall
# TEN DAYS behind main with no security headers and nothing red. So the missing half is not
# automation, it is an alarm - and since 2026-08-10 both halves live on the box: the autodeploy
# builds and installs the bundle from gate-pass-tagged source, and covex-selfcheck.sh alarms when
# what is serving falls behind origin/main. NOTE the same date retired hosted CI, so the workflow
# this script downloads bundles from is GONE: it can only ship bundles published before
# 2026-08-08, until it is re-plumbed to build from source. It remains the recovery path shape.
#
# WHAT IT DOES
#   1. resolves the commit and finds the bundle CI published for exactly that commit (it exists
#      only if the whole gate was green for that sha)
#   2. verifies the downloaded bytes against the sha256 CI published beside them
#   3. materializes deploy/install-frontend.sh, publish-wallet.sh and the nginx config from the
#      EXACT COMMIT named by the artifact, then copies those immutable bytes to the box
#   4. runs the installer there as root: it re-verifies the checksum, refuses unsafe archives,
#      unpacks to a new release directory, swaps a symlink atomically, reloads nginx, and then
#      proves over HTTP that the origin serves the expected commit with every security header -
#      rolling back to the previous release if it does not
#   5. re-checks from OUTSIDE that the public origin is serving the commit that was shipped
#
# ENVIRONMENT (all read by name; nothing is stored in this repository)
#   COVEX_GITHUB     a GitHub token that can read this repo's Actions artifacts
#   COVEX_HOST       the ssh destination, ALREADY including the user (user@host)
#   COVEX_SSH_KEY    path to the private key for that destination
#   COVEX_SITE       public origin for the final external check (default https://covex.studio)
#   COVEX_REPO_SLUG  owner/repo to pull artifacts from (default CovexStudio/covex)
set -uo pipefail

REPO_ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$REPO_ROOT" || exit 2

CHECK_ONLY=0
VERIFY_ONLY=0
TARGET=""
DEPLOY_TARGET=production
for arg in "$@"; do
  case "$arg" in
    --check-only) CHECK_ONLY=1 ;;
    # Downloads and checksums the bundle and stops there. No ssh, no scp, nothing on the box.
    --verify-only) VERIFY_ONLY=1 ;;
    --staging)    DEPLOY_TARGET=staging ;;
    --production) DEPLOY_TARGET=production ;;
    -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
    -*) echo "unknown option: $arg"; exit 2 ;;
    *) TARGET="$arg" ;;
  esac
done

# Which nginx site file and which public name belong to the chosen target. Nothing below hardcodes
# either, so there is no path by which a staging deploy computes a production one.
if [ "$DEPLOY_TARGET" = "staging" ]; then
  SITE_CONF_SRC=deploy/nginx-covex-staging.conf
  SITE_CONF_DST=/tmp/covex-nginx-staging.conf
  DEFAULT_PUBLIC=https://staging.covex.studio
else
  SITE_CONF_SRC=deploy/nginx-covex-site.conf
  SITE_CONF_DST=/tmp/covex-nginx-site.conf
  DEFAULT_PUBLIC=https://covex.studio
fi

SLUG=${COVEX_REPO_SLUG:-CovexStudio/covex}
SITE=${COVEX_SITE:-$DEFAULT_PUBLIC}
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

say() { echo "[ship-web:${DEPLOY_TARGET} $(date -u +%FT%TZ)] $*"; }
say "target: ${DEPLOY_TARGET} (${SITE})"

# ---- 1. Which commit? ---------------------------------------------------------------------------
if [ -z "$TARGET" ]; then
  TARGET=$(git rev-parse --verify --quiet origin/main) || {
    echo "FATAL: origin/main does not resolve here. Fetch first, or name a commit."; exit 2; }
  say "no commit given, using origin/main"
fi
FULL=$(git rev-parse --verify --quiet "${TARGET}^{commit}") || { echo "FATAL: '$TARGET' is not a commit in this checkout"; exit 2; }
SHORT=$(git rev-parse --short=8 "$FULL")
say "shipping $SHORT  $(git log -1 --format=%s "$FULL")"

# ---- 2. The bundle CI published for exactly that commit -----------------------------------------
gh_api() { curl -sS -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" "$@"; }

NAME="covex-frontend-${FULL}"
say "looking for artifact $NAME"
INFO=$(gh_api "https://api.github.com/repos/${SLUG}/actions/artifacts?name=${NAME}&per_page=1")
# The whitespace class is load-bearing: the API pretty-prints (`"id": 123`), and a pattern without
# it silently matched nothing and reported a perfectly good artifact as missing.
ART_ID=$(printf '%s' "$INFO"  | grep -o '"id":[[:space:]]*[0-9]*'      | head -1 | grep -o '[0-9]*$')
EXPIRED=$(printf '%s' "$INFO" | grep -o '"expired":[[:space:]]*[a-z]*' | head -1 | grep -o '[a-z]*$')

if [ -z "$ART_ID" ]; then
  echo "FATAL: CI published no frontend bundle for $SHORT."
  echo "  The bundle is only produced by a PUSH to main whose whole gate was green, so either this"
  echo "  commit is not on main, or its run is still going, or it failed. Check the Actions tab."
  exit 1
fi
if [ "$EXPIRED" = "true" ]; then
  echo "FATAL: the bundle for $SHORT has expired (30 day retention) and cannot be downloaded."
  echo "  Re-run the deploy workflow for that commit to rebuild it, or ship a newer commit."
  exit 1
fi

WORK=$(mktemp -d) || { echo "FATAL: mktemp -d failed"; exit 2; }
trap 'rm -rf "$WORK"' EXIT

# The support files are part of the release artifact's trust boundary. Reading them from the
# caller's working tree can silently mix commit A's bundle with commit B's installer or nginx
# policy (including uncommitted edits) while still reporting A as deployed. Materialize each file
# from FULL so every byte shipped is identified by the same reviewed commit.
materialize_commit_file() {
  path=$1
  destination=$2
  git cat-file -e "${FULL}:${path}" 2>/dev/null \
    || { echo "FATAL: $SHORT does not contain required release file $path"; exit 1; }
  git show "${FULL}:${path}" > "$destination" \
    || { rm -f "$destination"; echo "FATAL: could not materialize $path from $SHORT"; exit 1; }
  [ -s "$destination" ] \
    || { echo "FATAL: $path is empty in $SHORT"; exit 1; }
}

COMMIT_INSTALLER="$WORK/install-frontend.sh"
COMMIT_WALLET_PUBLISHER="$WORK/publish-wallet.sh"
COMMIT_SITE_CONF="$WORK/$(basename "$SITE_CONF_SRC")"
materialize_commit_file deploy/install-frontend.sh "$COMMIT_INSTALLER"
materialize_commit_file deploy/publish-wallet.sh "$COMMIT_WALLET_PUBLISHER"
materialize_commit_file "$SITE_CONF_SRC" "$COMMIT_SITE_CONF"
say "release support files materialized from $SHORT"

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

TARBALL="$WORK/covex-frontend.tar.gz"
[ -f "$TARBALL" ] || { echo "FATAL: the artifact did not contain covex-frontend.tar.gz"; exit 1; }
[ -f "$TARBALL.sha256" ] || { echo "FATAL: the artifact did not contain the published sha256"; exit 1; }
EXPECTED_SHA=$(cut -d' ' -f1 < "$TARBALL.sha256")
[ -n "$EXPECTED_SHA" ] || { echo "FATAL: the published sha256 file is empty"; exit 1; }

# Checked here as well as on the box: a corrupt download should be caught before it is copied to a
# production machine, and install-frontend.sh will check it again against the same published value.
ACTUAL_SHA=$(sha256sum "$TARBALL" | cut -d' ' -f1)
[ "$ACTUAL_SHA" = "$EXPECTED_SHA" ] || {
  echo "FATAL: sha256 mismatch after download."
  echo "  published $EXPECTED_SHA"
  echo "  got       $ACTUAL_SHA"
  exit 1; }
say "artifact verified: sha256 $ACTUAL_SHA ($(wc -c < "$TARBALL") bytes)"

if [ "$VERIFY_ONLY" = "1" ]; then
  say "VERIFY-ONLY: the bundle CI published for $SHORT exists, downloads, and matches its published"
  say "checksum. Nothing was copied and no host was contacted. Ship it with: bash deploy/ship-frontend.sh"
  exit 0
fi

# ---- 3. Copy the bundle, the installer, and the config that belongs with them --------------------
SSH="ssh -i $KEY -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o BatchMode=yes"
SCP="scp -i $KEY -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o BatchMode=yes"

say "copying to $HOST"
$SCP "$TARBALL" "$HOST:/tmp/covex-frontend.incoming.tar.gz" || { echo "FATAL: scp of the bundle failed"; exit 1; }
$SCP "$COMMIT_INSTALLER"        "$HOST:/tmp/covex-install-frontend.sh" || { echo "FATAL: scp of the installer failed"; exit 1; }
$SCP "$COMMIT_WALLET_PUBLISHER" "$HOST:/tmp/publish-wallet.sh" || { echo "FATAL: scp of the wallet target validator failed"; exit 1; }
$SCP "$COMMIT_SITE_CONF"        "$HOST:$SITE_CONF_DST" || { echo "FATAL: scp of the site config failed"; exit 1; }

cleanup_box() {
  $SSH "$HOST" "rm -f /tmp/covex-frontend.incoming.tar.gz /tmp/covex-install-frontend.sh /tmp/publish-wallet.sh $SITE_CONF_DST" >/dev/null 2>&1
}

# ---- 4. Install on the box (or just prove it would install) --------------------------------------
if [ "$CHECK_ONLY" = "1" ]; then
  say "CHECK-ONLY: verifying the bundle is installable and the config parses. Switching nothing."
  # `sudo env VAR=1 ...` rather than `sudo VAR=1 ...`: sudo refuses the second form outright unless
  # sudoers grants SETENV, and the dry run must not fail for a reason unrelated to the bundle.
  $SSH "$HOST" "sudo env COVEX_DEPLOY_CHECK_ONLY=1 COVEX_DEPLOY_TARGET=$DEPLOY_TARGET bash /tmp/covex-install-frontend.sh /tmp/covex-frontend.incoming.tar.gz $EXPECTED_SHA $FULL"
  rc=$?
  cleanup_box
  [ "$rc" -eq 0 ] && say "CHECK-ONLY PASS: $SHORT is deployable on this box. Nothing was changed."
  [ "$rc" -ne 0 ] && say "CHECK-ONLY FAILED (exit $rc). Do not deploy this bundle."
  exit "$rc"
fi

say "installing (the origin is proven over HTTP afterwards; the installer rolls back if it fails)"
$SSH "$HOST" "sudo env COVEX_DEPLOY_TARGET=$DEPLOY_TARGET bash /tmp/covex-install-frontend.sh /tmp/covex-frontend.incoming.tar.gz $EXPECTED_SHA $FULL"
rc=$?
cleanup_box
if [ "$rc" -ne 0 ]; then
  echo "FATAL: the install failed on the box (exit $rc)."
  echo "  Read the output above: install-frontend.sh either refused the bundle before switching the"
  echo "  root, or rolled back to the previous release. Confirm what is serving with:"
  echo "    curl -s $SITE/build-info.json"
  exit 1
fi

# ---- 5. Prove it from outside ---------------------------------------------------------------------
# The installer already proved the ORIGIN serves it, over loopback. This is the different question:
# does the PUBLIC surface, through DNS and the CDN, now serve the commit that was shipped. Before
# cutover the answer is legitimately no, because covex.studio still resolves elsewhere, so that case
# is reported as a reminder rather than a failure.
say "confirming over the public origin"
sleep 3
LIVE=$(curl -sS --max-time 25 "$SITE/build-info.json" | grep -o '"commit":"[^"]*"' | cut -d'"' -f4)
case "$LIVE" in
  "$FULL") say "DONE: $SITE is serving $LIVE" ;;
  *) echo "NOTE: the box now serves $SHORT, but $SITE reports commit '${LIVE:-unreachable}'."
     echo "  If DNS has not been cut over yet this is expected and correct: the public name still"
     echo "  points at the old host. See deploy/FRONTEND-ON-A-BOX.md. If it HAS been cut over, this"
     echo "  is a CDN cache or a DNS problem, not the bundle - investigate before assuming it landed."
     exit 1 ;;
esac
