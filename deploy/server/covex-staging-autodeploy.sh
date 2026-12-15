#!/bin/bash
# Put the newest GREEN CI build on STAGING, by itself, without anyone typing anything.
#
# =================================================================================================
# WHY THIS PULLS INSTEAD OF LETTING CI PUSH
# =================================================================================================
# The obvious way to auto-deploy from CI is an SSH key in repository secrets and a workflow that
# connects to the box. deploy/ship-frontend.sh already argues at length why that is refused for
# production, and the argument does not get weaker just because the target is staging:
#
#   the box that would receive that key runs the mainnet node, Postgres and the service that
#   confirms payments, and anyone who can land a workflow file - plus every third-party action any
#   workflow pulls in - can reach a repository secret.
#
# The usual answer is "scope the key": a dedicated user, a forced command, sudo limited to one
# script. That is a real mitigation, and it is still refused for the reason the other file gives:
# the scoping lives on the box, in sshd_config and sudoers, and NOTHING IN CI CAN PROVE IT IS
# STILL IN PLACE. A gate nobody can watch fail is not a gate.
#
# So the direction is inverted. Nothing is granted access to the box. The box asks GitHub what the
# newest green build is, and installs it to staging itself. What that costs is a credential ON the
# box - and that trade is worth taking here, unlike for production, for four reasons:
#
#   1. The box ALREADY holds a GitHub token of exactly this kind, sealed with systemd-creds, for
#      covex-alert.sh. This is a second sealed credential of a kind already accepted, not a new
#      class of secret. (install-frontend.sh's header says no credential is added to this box.
#      That sentence predates the alerting work and is no longer true; it is corrected in
#      deploy/STAGING.md rather than quietly left standing.)
#   2. It is READ-ONLY and scoped to Actions artifacts. Stolen, it lets an attacker download a
#      public-facing static bundle this repository can rebuild. An SSH key, stolen, is the box.
#   3. The blast radius is staging. Every path written here is derived from
#      COVEX_DEPLOY_TARGET=staging, and this script REFUSES to run with any other target - see
#      the guard below, which is the first thing it does.
#   4. This box power-cycles without warning: an automatic RAM rescale stops services, powers off,
#      resizes and reboots. A CI push-deploy aimed at a box that is off simply fails and the build
#      is never installed. A timer on the box catches up on the next tick, and `Persistent=true`
#      makes it catch up immediately after a reboot.
#
# PRODUCTION IS NOT AUTOMATED AND MUST NOT BE. Production remains `bash deploy/ship-frontend.sh`,
# typed by a human. The guard below is not a formality: it is the whole reason this file is
# allowed to exist.
#
# WHAT "GREEN" MEANS HERE
# STALE SINCE 2026-08-10: hosted CI is retired and the workflow that published the
# `covex-frontend-<sha>` artifact was deleted with it, so NO NEW ARTIFACT APPEARS for any commit
# and staging freezes at the last pre-retirement bundle until this script is re-plumbed to the
# source-build path production uses (covex-autodeploy.sh). As designed: the artifact was
# published only for a SUCCESS conclusion of ci on a push to main, its existence WAS the gate,
# and this script verified the bytes against the sha256 published beside them before
# install-frontend.sh refused or accepted the bundle on its own terms.
#
# EXIT CODES
#   0  staging is now serving the newest green build, or already was
#   1  something failed and a human has been notified
#  78  not configured (no CI token installed) - the timer should not be enabled in this state
set -uo pipefail

# =================================================================================================
# THE GUARD. First statement with any effect, before a token is read or a byte is downloaded.
# =================================================================================================
TARGET="${COVEX_DEPLOY_TARGET:-staging}"
if [ "$TARGET" != "staging" ]; then
  echo "covex-staging-autodeploy: REFUSING to run with COVEX_DEPLOY_TARGET='$TARGET'." >&2
  echo "  This script exists to deploy STAGING automatically. Production is deployed by a human" >&2
  echo "  running deploy/ship-frontend.sh, deliberately, and that is not negotiable from here." >&2
  exit 2
fi
export COVEX_DEPLOY_TARGET=staging

SLUG=${COVEX_STAGING_SLUG:-CovexStudio/covex}
API=${COVEX_STAGING_API:-https://api.github.com}
UA="covex-box-staging"            # Covex-only identity. Never reuse this string anywhere else.
INSTALLER=${COVEX_STAGING_INSTALLER:-/usr/local/sbin/covex-install-frontend.sh}
SITE_CONF=${COVEX_STAGING_SITE_CONF:-/etc/covex/nginx-covex-staging.conf}
NOTIFY=${COVEX_NOTIFY:-/usr/local/sbin/covex-notify.sh}
STATE=${COVEX_STAGING_STATE:-/var/lib/covex-staging-autodeploy}
CRED_FILE=${COVEX_CI_CRED:-/etc/covex/covex-ci-token.cred}
LIVE_URL=${COVEX_STAGING_LIVE_URL:-https://staging.covex.studio/build-info.json}
DRY_RUN=0
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1

say() { echo "[staging-autodeploy $(date -u +%FT%TZ)] $*"; }

mkdir -p "$STATE" 2>/dev/null || { echo "cannot create $STATE" >&2; exit 1; }
chmod 700 "$STATE" 2>/dev/null || true
WORK=$(mktemp -d) || exit 1
trap 'rm -rf "$WORK"' EXIT

# A failure here is silent by nature: nobody is watching a timer that quietly stopped shipping.
# So every failure path goes through the notifier, and the notifier itself fails loudly when it
# has no backend.
bail() { # bail <one-line reason> [detail...]
  local reason="$1"; shift
  say "FAILED: $reason"
  { echo "Staging auto-deploy failed on $(hostname -s)."
    echo
    echo "reason: $reason"
    echo
    for l in "$@"; do echo "$l"; done
    echo
    echo "Production is unaffected: this script cannot write a production path."
    echo "Staging is still serving whatever it was serving before."
  } > "$WORK/body.txt"
  [ -x "$NOTIFY" ] && "$NOTIFY" --subject "covex staging auto-deploy is failing" \
                                --body-file "$WORK/body.txt" --fingerprint "covex-staging-deploy" >&2
  exit 1
}

# ---- the token ---------------------------------------------------------------------------------
TOKEN=""
if [ -n "${CREDENTIALS_DIRECTORY:-}" ] && [ -r "$CREDENTIALS_DIRECTORY/covex_ci_token" ]; then
  TOKEN=$(tr -d '\r\n' < "$CREDENTIALS_DIRECTORY/covex_ci_token")
elif [ -r "$CRED_FILE" ]; then
  TOKEN=$(systemd-creds decrypt --name=covex_ci_token "$CRED_FILE" - 2>/dev/null | tr -d '\r\n')
fi
if [ -z "$TOKEN" ]; then
  say "NOT CONFIGURED: no covex_ci_token credential on this box, so staging auto-deploy is off."
  say "This is not a failure, it is an uninstalled feature. See deploy/STAGING.md to turn it on."
  say "The timer should not be enabled until it is: covex-staging-autodeploy-install.sh handles that."
  exit 78
fi

gh() { # gh <path> [curl args...]  -- token in a header from stdin, never in argv
  local path="$1"; shift
  printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" \
    | curl -sS --max-time 40 --config - \
        -H "Accept: application/vnd.github+json" -H "User-Agent: $UA" "$@" "${API}${path}"
}

# ---- 1. what is the newest green bundle? ---------------------------------------------------------
# Artifacts are listed newest first. Anything expired or already deleted is skipped rather than
# treated as the answer, or the box would try to install a bundle that no longer downloads and
# report a failure every five minutes for thirty days.
gh "/repos/${SLUG}/actions/artifacts?per_page=60" -o "$WORK/arts.json" >/dev/null \
  || bail "could not list artifacts from GitHub"
read -r ART_ID ART_SHA ART_NAME <<EOF
$(python3 - "$WORK/arts.json" <<'PY'
import json, sys
try: d = json.load(open(sys.argv[1]))
except Exception: print(""); raise SystemExit
best = None
for a in d.get("artifacts", []):
    n = a.get("name", "")
    if not n.startswith("covex-frontend-"): continue
    if a.get("expired"): continue
    # created_at is ISO-8601 Z, so a string compare is a correct time ordering here.
    if best is None or a.get("created_at", "") > best.get("created_at", ""): best = a
if best: print(best["id"], best["name"][len("covex-frontend-"):], best["name"])
PY
)
EOF
[ -n "${ART_ID:-}" ] || bail "GitHub returned no unexpired covex-frontend-<sha> artifact" \
  "The bundle is only published for a commit whose whole CI gate went green on a push to main." \
  "Either nothing has merged in 30 days, or the token cannot read Actions artifacts."
say "newest green bundle: $ART_NAME (artifact $ART_ID)"

# ---- 2. is staging already serving it? ------------------------------------------------------------
# Two sources, and the WEAKER one is not trusted alone: the recorded state file says what this
# script last installed, but the live endpoint says what nginx is actually serving. If a rollback
# or a hand edit moved them apart, the live answer wins and the bundle is reinstalled.
LIVE_SHA=$(curl -sk --max-time 15 --resolve staging.covex.studio:443:127.0.0.1 "$LIVE_URL" 2>/dev/null \
           | grep -o '"commit":"[^"]*"' | cut -d'"' -f4)
say "staging currently serves: ${LIVE_SHA:-(nothing yet)}"
case "$ART_SHA" in
  "${LIVE_SHA:-__none__}"*)
    say "already up to date; nothing to do"
    printf 'UPTODATE %s %s\n' "$(date -u +%FT%TZ)" "$ART_SHA" > "$STATE/last-run.txt"
    exit 0 ;;
esac
if [ "$DRY_RUN" = "1" ]; then
  say "DRY RUN: would install $ART_SHA to staging. Downloading and switching nothing."
  exit 0
fi

# ---- 3. download and verify ------------------------------------------------------------------------
# The download endpoint answers 302 to a signed storage URL that REJECTS an Authorization header,
# so the redirect is followed as a separate UNAUTHENTICATED request rather than with curl -L.
DL=$(gh "/repos/${SLUG}/actions/artifacts/${ART_ID}/zip" -o /dev/null -w '%{redirect_url}')
[ -n "$DL" ] || bail "GitHub gave no download URL for artifact $ART_ID"
curl -sS --max-time 300 -o "$WORK/a.zip" "$DL" || bail "downloading the bundle failed"
python3 -c 'import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' "$WORK/a.zip" "$WORK" \
  || bail "the artifact is not a readable zip"
[ -f "$WORK/covex-frontend.tar.gz" ] && [ -f "$WORK/covex-frontend.tar.gz.sha256" ] \
  || bail "the artifact did not contain the bundle and its published checksum"
EXPECTED=$(cut -d' ' -f1 < "$WORK/covex-frontend.tar.gz.sha256")
ACTUAL=$(sha256sum "$WORK/covex-frontend.tar.gz" | cut -d' ' -f1)
[ "$EXPECTED" = "$ACTUAL" ] || bail "sha256 mismatch after download" \
  "published $EXPECTED" "got       $ACTUAL" \
  "The bytes that arrived are not the bytes CI signed off. Nothing was installed."
say "bundle verified: $ACTUAL"

# ---- 4. install, with the reviewed installer and the reviewed config ----------------------------------
[ -x "$INSTALLER" ] || bail "the installer is not at $INSTALLER"
[ -f "$SITE_CONF" ] || bail "the staging nginx config is not at $SITE_CONF"
say "installing to STAGING (the installer proves the origin over HTTP and rolls back if it fails)"
if COVEX_DEPLOY_TARGET=staging COVEX_SITE_CONF="$SITE_CONF" \
     "$INSTALLER" "$WORK/covex-frontend.tar.gz" "$ACTUAL" "$ART_SHA" > "$WORK/install.log" 2>&1; then
  tail -5 "$WORK/install.log"
  printf 'PASS %s %s\n' "$(date -u +%FT%TZ)" "$ART_SHA" > "$STATE/last-run.txt"
  say "staging now serves $ART_SHA"
  exit 0
fi
printf 'FAIL %s %s\n' "$(date -u +%FT%TZ)" "$ART_SHA" > "$STATE/last-run.txt"
bail "install-frontend.sh refused or rolled back the newest green bundle on staging" \
  '```' "$(tail -40 "$WORK/install.log")" '```' \
  "This is what staging is FOR: the bundle that would have gone to production does not install cleanly." \
  "Do not ship this commit to production until this is understood."
