#!/usr/bin/env bash
# Install a frontend bundle CI already built, prove the origin actually serves it with every
# security header intact, and put the previous release back if it does not. Runs ON the server.
#
#   sudo deploy/install-frontend.sh <bundle.tar.gz> <expected-sha256> <expected-commit>
#
# WHY THIS EXISTS
# The site used to be served by a third-party static host, and the bytes it served were rebuilt on
# that host from uploaded sources. Nothing on either side could say which commit was live: the
# provenance file the build writes reports "unknown" in production to this day. This script is the
# other half of fixing that. It installs the exact bytes CI built and checksummed, and refuses to
# leave them serving unless the origin proves, over HTTP, that it is serving them.
#
# WHY IT DOES NOT BUILD (updated 2026-08-10)
# This script installs and verifies; it never builds. The reasoning changed with the hardware:
# the paragraph that used to live here said "no node on this box, 3.8 GB of RAM", which stopped
# being true with the cx43 (8 cores / 15 GiB, node v22 installed 2026-08-10). The bundle is now
# built ON this box (the autodeploy that did this died 2026-08-10; a manual or future server-build
# path does it now), niced to the leftovers, from source verified to be
# at the exact gate-pass-tagged commit - but in a separate step, BEFORE this installer runs, so
# a build failure changes nothing under nginx and this script's contract stays what it was:
# given a bundle, install it atomically or leave the previous release serving.
#
# THE CREDENTIAL STORY (updated 2026-08-10)
# The old header said no token belongs on this box. That stopped describing reality on
# 2026-08-05: the sealed alerter token (contents:read, issues:write) lives here and the
# the deploy path uses it to read source. This installer itself still needs NO credential: it is
# handed a local bundle path, a sha256 and a commit, and touches only the filesystem and the
# local origin.
#
# THE SAFETY PROPERTY
# A deploy ends with the origin serving the NEW release and passing every assertion, or serving
# the PREVIOUS release. It never ends with a half-extracted directory under nginx's root: each
# release lands in its own directory and /var/www/covex is a symlink swapped atomically, so the
# switch is a single rename and the way back is the same rename in reverse.
set -uo pipefail

BUNDLE="${1:-}"
EXPECTED_SHA="${2:-}"
EXPECTED_COMMIT="${3:-}"

# ---- WHICH SITE IS THIS ---------------------------------------------------------------------
# COVEX_DEPLOY_TARGET selects production (the default, and byte-for-byte the behaviour this file
# has always had) or staging.
#
# WHY ONE SCRIPT AND NOT TWO
# A second installer would be a copy of this one that starts identical and stops being identical
# the first time only one of them is fixed. Everything that makes a deploy safe here - the
# checksum, the archive-safety scan, the provenance match, the atomic symlink swap, the HTTP
# assertions, the rollback that restores the config and the content together - would then exist in
# two versions, and the staging one would be the stale one. Worse, the point of staging is to
# rehearse the production deploy; rehearsing it with a different script rehearses nothing.
#
# WHY STAGING STILL CANNOT TOUCH PRODUCTION
# Every path this script writes is derived from the target below, and the two targets share none
# of them: not the symlink, not the releases directory, not the release history, not the status
# file, not the TLS directory, not the nginx site file. A staging deploy cannot reach a production
# path even if it wants to, because it never computes one. deploy/STAGING.md records the proof
# that a staging deploy leaves the production symlink and the production bundle byte-identical.
TARGET="${COVEX_DEPLOY_TARGET:-production}"
case "$TARGET" in
  production)
    SITE_HOST=covex.studio
    WALLET_HOST=wallet.covex.studio
    ROOT_LINK=/var/www/covex
    RELEASES=/var/www/covex-releases
    TLS_DIR=/etc/nginx/tls/covex.studio
    SITE_NAME=covex-site.conf
    SITE_SRC_DEFAULT=/tmp/covex-nginx-site.conf
    DAG_CACHE=/var/cache/nginx/covex-dag
    WALLET_HOST_PREFIX=wallet.
    ;;
  staging)
    SITE_HOST=staging.covex.studio
    WALLET_HOST=wallet.staging.covex.studio
    ROOT_LINK=/var/www/covex-staging
    RELEASES=/var/www/covex-staging-releases
    TLS_DIR=/etc/nginx/tls/staging.covex.studio
    SITE_NAME=covex-staging.conf
    SITE_SRC_DEFAULT=/tmp/covex-nginx-staging.conf
    DAG_CACHE=/var/cache/nginx/covex-staging-dag
    # A DIFFERENT host prefix, deliberately. Section 7b resolves the wallet root by asking nginx
    # which root serves this prefix; with the production prefix here, a staging deploy would
    # resolve the PRODUCTION wallet root and overwrite it. Every other path in this file is
    # derived from TARGET and this one now is too.
    WALLET_HOST_PREFIX=wallet.staging.
    ;;
  *) echo "FATAL: COVEX_DEPLOY_TARGET must be 'production' or 'staging', not '$TARGET'" >&2; exit 2 ;;
esac
STATUS="${RELEASES}/last-deploy.txt"
SITE_AVAILABLE="/etc/nginx/sites-available/${SITE_NAME}"
SITE_ENABLED="/etc/nginx/sites-enabled/${SITE_NAME}"
KEEP_RELEASES=5
BACKEND_HEALTH="${COVEX_BACKEND_HEALTH:-http://127.0.0.1:3006/status}"

stamp() { date -u +%FT%TZ; }
say()   { echo "[web-deploy:${TARGET} $(stamp)] $*"; }
die()   {
  echo "[web-deploy $(stamp)] FATAL: $*" >&2
  # A preflight must not replace the last real deployment result with its rehearsal result.
  if [ "${CHECK_ONLY:-0}" != "1" ]; then
    ( printf 'FAIL %s %s\n' "$(stamp)" "$*" > "$STATUS" ) 2>/dev/null || true
  fi
  exit 1
}

CHECK_ONLY="${COVEX_DEPLOY_CHECK_ONLY:-0}"

[ -n "$BUNDLE" ] && [ -n "$EXPECTED_SHA" ] && [ -n "$EXPECTED_COMMIT" ] \
  || die "usage: install-frontend.sh <bundle.tar.gz> <sha256> <commit>"
case "$EXPECTED_COMMIT" in *[!0-9a-f]*|'') die "expected commit must be a full lowercase object id" ;; esac
case "${#EXPECTED_COMMIT}" in
  40|64) : ;;
  *) die "expected commit must be a full 40- or 64-character object id, got ${#EXPECTED_COMMIT}" ;;
esac
[ "$(id -u)" -eq 0 ] || die "must run as root (writes under /var/www and reloads nginx)"
[ -f "$BUNDLE" ] || die "no such file: $BUNDLE"

mkdir -p "$RELEASES" || die "could not create $RELEASES"

# Pessimistic status, written FIRST, so a machine that dies mid-deploy cannot leave a stale PASS.
[ "$CHECK_ONLY" = "1" ] || printf 'FAIL %s deploy started but did not complete\n' "$(stamp)" > "$STATUS"

# ---- 1. Is this the bundle we were promised? ----------------------------------------------------
ACTUAL_SHA=$(sha256sum "$BUNDLE" | cut -d' ' -f1)
[ "$ACTUAL_SHA" = "$EXPECTED_SHA" ] \
  || die "sha256 mismatch - got $ACTUAL_SHA, expected $EXPECTED_SHA. Refusing to install."
say "sha256 verified: $ACTUAL_SHA"

# ---- 2. Refuse a tarball that would write outside the release directory -------------------------
# A bundle is an archive from elsewhere, and tar will happily follow an absolute path or a ..
# segment out of the directory it was pointed at. This is checked BEFORE anything is written,
# because "extract and then look" is not a check.
# Every grep below reads a here-string rather than a pipe. `grep -q` closes the pipe the moment it
# matches, killing the writer with SIGPIPE, and `pipefail` then turns that successful match into a
# non-zero pipeline. See the long note at the HTTP assertions; it cost a rollback of a good deploy.
LISTING=$(tar -tzf "$BUNDLE" 2>/dev/null) || die "not a readable gzip tar archive"
BAD=$(grep -E '^/|(^|/)\.\.(/|$)' <<<"$LISTING" || true)
[ -z "$BAD" ] || die "the bundle contains unsafe paths and will not be extracted:
$BAD"

# ---- 3. Does it contain an app at all? -----------------------------------------------------------
for required in index.html build-info.json; do
  grep -qxF "./$required" <<<"$LISTING" || grep -qxF "$required" <<<"$LISTING" \
    || die "the bundle has no $required, so it is not a built frontend"
done
ASSETS=$(grep -c '^\./assets/.\|^assets/.' <<<"$LISTING" || true)
[ "${ASSETS:-0}" -gt 0 ] || die "the bundle contains no assets/ entries, so the app has no code"
say "bundle contents look like a build: index.html, build-info.json, $ASSETS asset entries"

# ---- 4. Unpack to a release of its own -----------------------------------------------------------
SHORT=$(printf '%s' "$EXPECTED_COMMIT" | cut -c1-12)
RELEASE="${RELEASES}/${SHORT}-$(date -u +%Y%m%dT%H%M%SZ)"
STAGE="${RELEASE}.incoming"
rm -rf "$STAGE"
mkdir -p "$STAGE" || die "could not create $STAGE"
tar -xzf "$BUNDLE" -C "$STAGE" || { rm -rf "$STAGE"; die "extraction failed"; }

# The stamp must match the commit that was asked for. A bundle whose provenance disagrees with the
# commit being deployed is exactly the confusion this whole change exists to end.
STAMPED=$(grep -o '"commit":"[^"]*"' "$STAGE/build-info.json" 2>/dev/null | cut -d'"' -f4)
[ "$STAMPED" = "$EXPECTED_COMMIT" ] \
  || { rm -rf "$STAGE"; die "build-info.json says commit '$STAMPED' but this deploy is for '$EXPECTED_COMMIT'"; }
SITE_PROTOCOL=$(grep -o '"protocol_version":[0-9]*' "$STAGE/build-info.json" 2>/dev/null | cut -d: -f2)
case "$SITE_PROTOCOL" in *[!0-9]*|'') rm -rf "$STAGE"; die "site build-info.json carries no numeric protocol_version" ;; esac
say "build-info.json provenance agrees: commit=$STAMPED protocol=$SITE_PROTOCOL"

# nginx reads these as www-data; root-owned and world-readable is what every other served path here
# uses. Directories need +x to be traversable.
chown -R root:root "$STAGE"
find "$STAGE" -type d -exec chmod 755 {} +
find "$STAGE" -type f -exec chmod 644 {} +
mv -T "$STAGE" "$RELEASE" || { rm -rf "$STAGE"; die "could not finalise $RELEASE"; }
say "unpacked to $RELEASE"

# The hosted wallet is the other half of the site's signing protocol, so it is part of this
# release rather than an optional follow-up. Validate its identity and its deterministic publish
# target before changing nginx, the site symlink, or the wallet symlink.
for required in index.html app.js style.css sw.js manifest.webmanifest build-info.json; do
  [ -f "$RELEASE/_wallet/$required" ] \
    || { rm -rf "$RELEASE"; die "the bundle has no _wallet/$required, so site and wallet cannot be activated together"; }
done
WALLET_STAMPED=$(grep -o '"commit":"[^"]*"' "$RELEASE/_wallet/build-info.json" 2>/dev/null | cut -d'"' -f4)
[ "$WALLET_STAMPED" = "$EXPECTED_COMMIT" ] \
  || { rm -rf "$RELEASE"; die "wallet build-info.json says commit '$WALLET_STAMPED' but this deploy is for '$EXPECTED_COMMIT'"; }
WALLET_PROTOCOL=$(grep -o '"protocol_version":[0-9]*' "$RELEASE/_wallet/build-info.json" 2>/dev/null | cut -d: -f2)
case "$WALLET_PROTOCOL" in *[!0-9]*|'') rm -rf "$RELEASE"; die "wallet build-info.json carries no numeric protocol_version" ;; esac
[ "$WALLET_PROTOCOL" = "$SITE_PROTOCOL" ] \
  || { rm -rf "$RELEASE"; die "site protocol $SITE_PROTOCOL and hosted-wallet protocol $WALLET_PROTOCOL do not match"; }
WALLET_SHELL_HASH=$(grep -o '"shell_hash":"[0-9a-f]*"' "$RELEASE/_wallet/build-info.json" 2>/dev/null | cut -d'"' -f4)
case "$WALLET_SHELL_HASH" in
  [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) : ;;
  *) rm -rf "$RELEASE"; die "wallet build-info.json carries no valid 12-character shell_hash" ;;
esac
WALLET_PUBLISHER="$(dirname "$0")/publish-wallet.sh"
[ -f "$WALLET_PUBLISHER" ] \
  || { rm -rf "$RELEASE"; die "$WALLET_PUBLISHER is missing, so the wallet target cannot be validated"; }
WALLET_TARGET=$(COVEX_WALLET_HOST_PREFIX="$WALLET_HOST_PREFIX" \
  bash "$WALLET_PUBLISHER" --print-target "$RELEASE/_wallet" 2>/dev/null || true)
[ -n "$WALLET_TARGET" ] \
  || { rm -rf "$RELEASE"; die "nginx names no hosted-wallet document root"; }
WALLET_CHECK=$(COVEX_WALLET_HOST_PREFIX="$WALLET_HOST_PREFIX" COVEX_SITE_ROOT="$ROOT_LINK" \
  bash "$WALLET_PUBLISHER" --check-only "$RELEASE/_wallet" 2>&1)
WALLET_CHECK_RC=$?
[ "$WALLET_CHECK_RC" -eq 0 ] \
  || { rm -rf "$RELEASE"; die "hosted-wallet preflight failed (exit $WALLET_CHECK_RC): $WALLET_CHECK"; }
if [ -e "$WALLET_TARGET" ] && [ ! -L "$WALLET_TARGET" ]; then
  rm -rf "$RELEASE"
  die "$WALLET_TARGET is a real directory. Convert the wallet nginx root to a release symlink before atomic deploys."
fi
WALLET_ATOMIC_TARGET="${ROOT_LINK}/_wallet"
[ -L "$WALLET_TARGET" ] \
  || { rm -rf "$RELEASE"; die "$WALLET_TARGET must already be a stable symlink to $WALLET_ATOMIC_TARGET before atomic deploys"; }
[ "$(readlink "$WALLET_TARGET" 2>/dev/null)" = "$WALLET_ATOMIC_TARGET" ] \
  || { rm -rf "$RELEASE"; die "$WALLET_TARGET must point to $WALLET_ATOMIC_TARGET so one site-symlink swap activates site and wallet together"; }
say "wallet provenance agrees: commit=$WALLET_STAMPED protocol=$WALLET_PROTOCOL shell=$WALLET_SHELL_HASH target=$WALLET_TARGET"

# Validate the current rollback target before touching nginx configuration. In particular, a
# check-only run on a box awaiting one-time identity normalization must leave the active config
# byte-identical even though it refuses the release.
PREV_RELEASE=""
[ -L "$ROOT_LINK" ] && PREV_RELEASE=$(readlink -f "$ROOT_LINK" 2>/dev/null || true)
case "$PREV_RELEASE" in "$ROOT_LINK") PREV_RELEASE="" ;; esac
if [ -e "$ROOT_LINK" ] && [ ! -L "$ROOT_LINK" ]; then
  rm -rf "$RELEASE"
  die "$ROOT_LINK exists and is not a symlink. Refusing to replace a real directory; move it aside first."
fi
PREV_SITE_COMMIT=""; PREV_SITE_PROTOCOL=""; PREV_WALLET_COMMIT=""; PREV_WALLET_PROTOCOL=""; PREV_WALLET_SHELL_HASH=""
if [ -n "$PREV_RELEASE" ]; then
  [ -f "$PREV_RELEASE/build-info.json" ] && [ -f "$PREV_RELEASE/_wallet/build-info.json" ] \
    || { rm -rf "$RELEASE"; die "the current release has no complete site/wallet build identity, so rollback could not be proven"; }
  PREV_SITE_COMMIT=$(grep -o '"commit":"[^"]*"' "$PREV_RELEASE/build-info.json" | cut -d'"' -f4)
  PREV_SITE_PROTOCOL=$(grep -o '"protocol_version":[0-9]*' "$PREV_RELEASE/build-info.json" | cut -d: -f2)
  PREV_WALLET_COMMIT=$(grep -o '"commit":"[^"]*"' "$PREV_RELEASE/_wallet/build-info.json" | cut -d'"' -f4)
  PREV_WALLET_PROTOCOL=$(grep -o '"protocol_version":[0-9]*' "$PREV_RELEASE/_wallet/build-info.json" | cut -d: -f2)
  PREV_WALLET_SHELL_HASH=$(grep -o '"shell_hash":"[0-9a-f]*"' "$PREV_RELEASE/_wallet/build-info.json" | cut -d'"' -f4)
  [ -n "$PREV_SITE_COMMIT" ] && [ -n "$PREV_SITE_PROTOCOL" ] \
    && [ -n "$PREV_WALLET_COMMIT" ] && [ -n "$PREV_WALLET_PROTOCOL" ] \
    && [ -n "$PREV_WALLET_SHELL_HASH" ] \
    || { rm -rf "$RELEASE"; die "the current release identity is incomplete, so rollback could not be graded"; }
  [ "$PREV_SITE_COMMIT" = "$PREV_WALLET_COMMIT" ] \
    && [ "$PREV_SITE_PROTOCOL" = "$PREV_WALLET_PROTOCOL" ] \
    || { rm -rf "$RELEASE"; die "the current site and wallet are already skewed; normalize them before deploying"; }
fi

# sites-enabled entries are links by contract. `ln -sfn` does not safely replace a directory (and
# replacing a regular file here would destroy operator-owned state), so refuse either shape before
# a config byte is touched. A broken symlink is still a symlink and is safe to snapshot/replace.
if { [ -e "$SITE_ENABLED" ] || [ -L "$SITE_ENABLED" ]; } && [ ! -L "$SITE_ENABLED" ]; then
  rm -rf "$RELEASE"
  die "$SITE_ENABLED exists and is not a symlink. Refusing to replace an unsafe sites-enabled entry."
fi

# BEGIN CHECK-ONLY STATE HELPERS
# A check-only run installs the candidate config at its real path so `nginx -t` grades it in the
# full configuration. That makes an EXIT trap mandatory: any error after the install, including a
# signal or a failed `ln`, must put the exact file metadata and raw symlink target back before the
# process exits. The helper block is exercised directly by install-frontend.selftest.sh.
CHECK_ONLY_STATE_DIR=""
CHECK_ONLY_CLEANUP_ARMED=0
CHECK_ONLY_SITE_AVAILABLE_PRESENT=0
CHECK_ONLY_SITE_ENABLED_PRESENT=0
CHECK_ONLY_SITE_ENABLED_TARGET=""
CHECK_ONLY_PREV_PRESENT=0

check_only_cleanup() {
  local original_rc="${1:-1}"
  local cleanup_failed=0
  local available_cleared=1
  local enabled_cleared=1
  local prev_cleared=1

  trap - EXIT INT TERM
  [ "${CHECK_ONLY_CLEANUP_ARMED:-0}" = "1" ] || return "$original_rc"

  if [ -e "$SITE_AVAILABLE" ] || [ -L "$SITE_AVAILABLE" ]; then
    if [ -d "$SITE_AVAILABLE" ] && [ ! -L "$SITE_AVAILABLE" ]; then
      echo "[web-deploy $(stamp)] CHECK-ONLY CLEANUP FAILED: $SITE_AVAILABLE became a directory" >&2
      cleanup_failed=1
      available_cleared=0
    else
      rm -f -- "$SITE_AVAILABLE" || { cleanup_failed=1; available_cleared=0; }
    fi
  fi
  if [ "$CHECK_ONLY_SITE_AVAILABLE_PRESENT" -eq 1 ] && [ "$available_cleared" -eq 1 ]; then
    cp -a -- "$CHECK_ONLY_STATE_DIR/site-available" "$SITE_AVAILABLE" || cleanup_failed=1
  fi

  if [ -e "$SITE_ENABLED" ] || [ -L "$SITE_ENABLED" ]; then
    if [ -d "$SITE_ENABLED" ] && [ ! -L "$SITE_ENABLED" ]; then
      echo "[web-deploy $(stamp)] CHECK-ONLY CLEANUP FAILED: $SITE_ENABLED became a directory" >&2
      cleanup_failed=1
      enabled_cleared=0
    else
      rm -f -- "$SITE_ENABLED" || { cleanup_failed=1; enabled_cleared=0; }
    fi
  fi
  if [ "$CHECK_ONLY_SITE_ENABLED_PRESENT" -eq 1 ] && [ "$enabled_cleared" -eq 1 ]; then
    ln -s -- "$CHECK_ONLY_SITE_ENABLED_TARGET" "$SITE_ENABLED" || cleanup_failed=1
  fi

  if [ -e "${SITE_AVAILABLE}.prev" ] || [ -L "${SITE_AVAILABLE}.prev" ]; then
    if [ -d "${SITE_AVAILABLE}.prev" ] && [ ! -L "${SITE_AVAILABLE}.prev" ]; then
      echo "[web-deploy $(stamp)] CHECK-ONLY CLEANUP FAILED: ${SITE_AVAILABLE}.prev became a directory" >&2
      cleanup_failed=1
      prev_cleared=0
    else
      rm -f -- "${SITE_AVAILABLE}.prev" || { cleanup_failed=1; prev_cleared=0; }
    fi
  fi
  if [ "$CHECK_ONLY_PREV_PRESENT" -eq 1 ] && [ "$prev_cleared" -eq 1 ]; then
    cp -a -- "$CHECK_ONLY_STATE_DIR/site-available.prev" "${SITE_AVAILABLE}.prev" || cleanup_failed=1
  fi

  rm -rf -- "$STAGE" "$RELEASE" || cleanup_failed=1
  CHECK_ONLY_CLEANUP_ARMED=0

  if [ "$cleanup_failed" -ne 0 ]; then
    echo "[web-deploy $(stamp)] CHECK-ONLY CLEANUP FAILED: snapshot kept at $CHECK_ONLY_STATE_DIR for manual recovery" >&2
    return 1
  fi
  rm -rf -- "$CHECK_ONLY_STATE_DIR" || {
    echo "[web-deploy $(stamp)] CHECK-ONLY CLEANUP FAILED: could not remove $CHECK_ONLY_STATE_DIR" >&2
    return 1
  }
  return "$original_rc"
}

capture_check_only_state() {
  CHECK_ONLY_STATE_DIR=$(mktemp -d "${RELEASES}/.check-only-state.XXXXXX") \
    || { rm -rf "$RELEASE"; die "could not create the check-only rollback snapshot"; }

  if [ -e "$SITE_AVAILABLE" ] || [ -L "$SITE_AVAILABLE" ]; then
    if [ -d "$SITE_AVAILABLE" ] && [ ! -L "$SITE_AVAILABLE" ]; then
      rm -rf "$CHECK_ONLY_STATE_DIR" "$RELEASE"
      die "$SITE_AVAILABLE is a directory, not an nginx site file"
    fi
    cp -a -- "$SITE_AVAILABLE" "$CHECK_ONLY_STATE_DIR/site-available" \
      || { rm -rf "$CHECK_ONLY_STATE_DIR" "$RELEASE"; die "could not snapshot $SITE_AVAILABLE"; }
    CHECK_ONLY_SITE_AVAILABLE_PRESENT=1
  fi

  if [ -L "$SITE_ENABLED" ]; then
    CHECK_ONLY_SITE_ENABLED_TARGET=$(readlink "$SITE_ENABLED") \
      || { rm -rf "$CHECK_ONLY_STATE_DIR" "$RELEASE"; die "could not read $SITE_ENABLED"; }
    CHECK_ONLY_SITE_ENABLED_PRESENT=1
  fi

  if [ -e "${SITE_AVAILABLE}.prev" ] || [ -L "${SITE_AVAILABLE}.prev" ]; then
    if [ -d "${SITE_AVAILABLE}.prev" ] && [ ! -L "${SITE_AVAILABLE}.prev" ]; then
      rm -rf "$CHECK_ONLY_STATE_DIR" "$RELEASE"
      die "${SITE_AVAILABLE}.prev is a directory, so it cannot be restored safely"
    fi
    cp -a -- "${SITE_AVAILABLE}.prev" "$CHECK_ONLY_STATE_DIR/site-available.prev" \
      || { rm -rf "$CHECK_ONLY_STATE_DIR" "$RELEASE"; die "could not snapshot ${SITE_AVAILABLE}.prev"; }
    CHECK_ONLY_PREV_PRESENT=1
  fi

  CHECK_ONLY_CLEANUP_ARMED=1
  trap 'cleanup_rc=$?; check_only_cleanup "$cleanup_rc"; exit $?' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
}
# END CHECK-ONLY STATE HELPERS

# BEGIN FULL-INSTALL STATE HELPERS
FULL_STATE_DIR=""
FULL_CLEANUP_ARMED=0
FULL_SITE_AVAILABLE_PRESENT=0
FULL_SITE_ENABLED_PRESENT=0
FULL_SITE_ENABLED_TARGET=""
FULL_PREV_PRESENT=0
FULL_ROOT_PRESENT=0
FULL_ROOT_TARGET=""

full_install_cleanup() {
  local original_rc="${1:-1}" cleanup_failed=0
  trap - EXIT INT TERM
  [ "${FULL_CLEANUP_ARMED:-0}" = "1" ] || return "$original_rc"

  rm -f -- "$SITE_AVAILABLE" 2>/dev/null || cleanup_failed=1
  if [ "$FULL_SITE_AVAILABLE_PRESENT" -eq 1 ]; then
    cp -a -- "$FULL_STATE_DIR/site-available" "$SITE_AVAILABLE" || cleanup_failed=1
  fi

  rm -f -- "$SITE_ENABLED" 2>/dev/null || cleanup_failed=1
  if [ "$FULL_SITE_ENABLED_PRESENT" -eq 1 ]; then
    ln -s -- "$FULL_SITE_ENABLED_TARGET" "$SITE_ENABLED" || cleanup_failed=1
  fi

  rm -f -- "${SITE_AVAILABLE}.prev" 2>/dev/null || cleanup_failed=1
  if [ "$FULL_PREV_PRESENT" -eq 1 ]; then
    cp -a -- "$FULL_STATE_DIR/site-available.prev" "${SITE_AVAILABLE}.prev" || cleanup_failed=1
  fi

  rm -f -- "${ROOT_LINK}.new" 2>/dev/null || cleanup_failed=1
  if [ -e "$ROOT_LINK" ] || [ -L "$ROOT_LINK" ]; then
    if [ -L "$ROOT_LINK" ]; then
      rm -f -- "$ROOT_LINK" || cleanup_failed=1
    else
      echo "[web-deploy $(stamp)] FULL CLEANUP FAILED: $ROOT_LINK became a real path" >&2
      cleanup_failed=1
    fi
  fi
  if [ "$FULL_ROOT_PRESENT" -eq 1 ] && [ ! -e "$ROOT_LINK" ] && [ ! -L "$ROOT_LINK" ]; then
    ln -s -- "$FULL_ROOT_TARGET" "$ROOT_LINK" || cleanup_failed=1
  fi

  if ! nginx -t >/dev/null 2>&1 || ! nginx -s reload >/dev/null 2>&1; then
    cleanup_failed=1
  fi
  rm -rf -- "$STAGE" "$RELEASE" 2>/dev/null || cleanup_failed=1
  FULL_CLEANUP_ARMED=0
  if [ "$cleanup_failed" -ne 0 ]; then
    printf 'FAIL %s full install cleanup failed - MANUAL INTERVENTION snapshot=%s\n' \
      "$(stamp)" "$FULL_STATE_DIR" > "$STATUS" 2>/dev/null || true
    echo "[web-deploy $(stamp)] FULL CLEANUP FAILED: snapshot kept at $FULL_STATE_DIR" >&2
    return 1
  fi
  rm -rf -- "$FULL_STATE_DIR" || return 1
  printf 'FAIL %s release activation interrupted; exact prior site, wallet, and nginx state restored\n' \
    "$(stamp)" > "$STATUS" 2>/dev/null || true
  return "$original_rc"
}

capture_full_install_state() {
  FULL_STATE_DIR=$(mktemp -d "${RELEASES}/.full-install-state.XXXXXX") \
    || { rm -rf "$RELEASE"; die "could not create the full-install rollback snapshot"; }
  if [ -e "$SITE_AVAILABLE" ] || [ -L "$SITE_AVAILABLE" ]; then
    if [ -d "$SITE_AVAILABLE" ] && [ ! -L "$SITE_AVAILABLE" ]; then
      rm -rf "$FULL_STATE_DIR" "$RELEASE"
      die "$SITE_AVAILABLE is a directory, not an nginx site file"
    fi
    cp -a -- "$SITE_AVAILABLE" "$FULL_STATE_DIR/site-available" \
      || { rm -rf "$FULL_STATE_DIR" "$RELEASE"; die "could not snapshot $SITE_AVAILABLE"; }
    FULL_SITE_AVAILABLE_PRESENT=1
  fi
  if [ -L "$SITE_ENABLED" ]; then
    FULL_SITE_ENABLED_TARGET=$(readlink "$SITE_ENABLED") \
      || { rm -rf "$FULL_STATE_DIR" "$RELEASE"; die "could not read $SITE_ENABLED"; }
    FULL_SITE_ENABLED_PRESENT=1
  fi
  if [ -e "${SITE_AVAILABLE}.prev" ] || [ -L "${SITE_AVAILABLE}.prev" ]; then
    if [ -d "${SITE_AVAILABLE}.prev" ] && [ ! -L "${SITE_AVAILABLE}.prev" ]; then
      rm -rf "$FULL_STATE_DIR" "$RELEASE"
      die "${SITE_AVAILABLE}.prev is a directory, so it cannot be restored safely"
    fi
    cp -a -- "${SITE_AVAILABLE}.prev" "$FULL_STATE_DIR/site-available.prev" \
      || { rm -rf "$FULL_STATE_DIR" "$RELEASE"; die "could not snapshot ${SITE_AVAILABLE}.prev"; }
    FULL_PREV_PRESENT=1
  fi
  if [ -L "$ROOT_LINK" ]; then
    FULL_ROOT_TARGET=$(readlink "$ROOT_LINK") \
      || { rm -rf "$FULL_STATE_DIR" "$RELEASE"; die "could not read $ROOT_LINK"; }
    FULL_ROOT_PRESENT=1
  fi
  FULL_CLEANUP_ARMED=1
  trap 'cleanup_rc=$?; full_install_cleanup "$cleanup_rc"; exit $?' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
}

commit_full_install_state() {
  trap - EXIT INT TERM
  FULL_CLEANUP_ARMED=0
  rm -rf -- "$FULL_STATE_DIR" || die "release is live but the rollback snapshot could not be removed"
}
# END FULL-INSTALL STATE HELPERS

if [ "$CHECK_ONLY" = "1" ]; then
  capture_check_only_state
else
  capture_full_install_state
fi

# ---- 5. TLS material -----------------------------------------------------------------------------
# The site config names symlinks under /etc/nginx/tls/covex.studio rather than a letsencrypt path,
# because covex.studio does not resolve to this box yet and an HTTP-01 challenge therefore cannot
# succeed. A self-signed pair is created here so nginx loads and the whole configuration can be
# proven with a Host header before any DNS is touched. If the symlinks already point somewhere,
# they are left alone: that is how the cutover survives the next deploy.
mkdir -p "${TLS_DIR}/self"
if [ ! -e "${TLS_DIR}/fullchain.pem" ] || [ ! -e "${TLS_DIR}/privkey.pem" ]; then
  if [ ! -s "${TLS_DIR}/self/fullchain.pem" ]; then
    openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
      -keyout "${TLS_DIR}/self/privkey.pem" -out "${TLS_DIR}/self/fullchain.pem" \
      -subj "/CN=${SITE_HOST}" -addext "subjectAltName=DNS:${SITE_HOST},DNS:www.${SITE_HOST}" \
      >/dev/null 2>&1 || die "could not generate the placeholder certificate"
    chmod 600 "${TLS_DIR}/self/privkey.pem"
    say "generated a PLACEHOLDER self-signed certificate (not trusted by anything, by design)"
  fi
  ln -sfn "${TLS_DIR}/self/fullchain.pem" "${TLS_DIR}/fullchain.pem"
  ln -sfn "${TLS_DIR}/self/privkey.pem"   "${TLS_DIR}/privkey.pem"
fi
CERT_TARGET=$(readlink -f "${TLS_DIR}/fullchain.pem")
case "$CERT_TARGET" in
  /etc/letsencrypt/*) say "TLS: real certificate in use ($CERT_TARGET)" ;;
  *) say "TLS: PLACEHOLDER certificate in use. Browsers will refuse this until cutover step 4." ;;
esac

# ---- 6. The nginx site ---------------------------------------------------------------------------
# Copied from the repository checkout on every deploy rather than trusted to be current on the box,
# so what is serving is always the reviewed file. covex-api.conf is never read or written here.
SITE_SRC="${COVEX_SITE_CONF:-$SITE_SRC_DEFAULT}"
# The proxy_cache_path the site config declares for the relayed DAG backdrop. nginx will create
# this itself on most boxes, but "most" is not a property to reload production on: a cache path
# nginx cannot create is a failed reload, so it is made here, before the config is installed,
# and it is one of the two paths that differ per target like every other path in this file.
mkdir -p "$DAG_CACHE" || die "could not create the DAG relay cache directory $DAG_CACHE"
if [ -f "$SITE_SRC" ]; then
  # Kept so a rollback can restore it. The failure that makes this necessary is a CONFIG failure:
  # if a bad site file is what broke the origin, putting the previous release back does not fix
  # anything, because the new config is still the one serving. The content and the config have to
  # roll back together or the rollback is theatre.
  [ -f "$SITE_AVAILABLE" ] && cp -a "$SITE_AVAILABLE" "${SITE_AVAILABLE}.prev" \
    || { [ ! -f "$SITE_AVAILABLE" ] || die "could not preserve the previous site config"; }
  install -m 644 -o root -g root "$SITE_SRC" "$SITE_AVAILABLE" || die "could not install the site config"
  ln -sfn "$SITE_AVAILABLE" "$SITE_ENABLED" || die "could not enable the site config"
  say "site config installed and enabled"
else
  [ -f "$SITE_AVAILABLE" ] || die "no site config at $SITE_SRC and none installed at $SITE_AVAILABLE"
  say "no site config supplied; keeping the one already installed"
fi

# ---- 7. Point the root at the new release, atomically --------------------------------------------
swap_to() { ln -sfn "$1" "${ROOT_LINK}.new" && mv -Tf "${ROOT_LINK}.new" "$ROOT_LINK"; }

if [ "$CHECK_ONLY" = "1" ]; then
  # Everything that can REFUSE a bundle has now run: checksum, archive safety, contents,
  # provenance, and the config's own syntax below. Nothing that serves it will.
  # The config is tested where it will actually live, symlinked into sites-enabled, because that
  # is the only place `nginx -t` can catch a clash with the other site (a duplicate limit_req_zone
  # name, a second default_server, a listen conflict). Then it is put back exactly as it was.
  nginx -t >/tmp/covex-nginx-t.log 2>&1
  rc=$?
  check_only_cleanup "$rc"
  cleanup_rc=$?
  [ "$rc" -eq 0 ] || die "nginx -t failed:
$(cat /tmp/covex-nginx-t.log)"
  [ "$cleanup_rc" -eq 0 ] || die "check-only validation passed, but restoring the prior nginx state failed"
  say "CHECK-ONLY: this bundle is installable here and the config parses in context."
  say "CHECK-ONLY: nothing is switched; nginx config bytes, metadata, and symlink target are restored."
  exit 0
fi

swap_to "$RELEASE" || die "could not point $ROOT_LINK at $RELEASE"
say "$ROOT_LINK -> $RELEASE"

rollback() {
  echo "[web-deploy $(stamp)] ROLLING BACK" >&2
  rollback_failed=0
  # The config first: a failed assertion is at least as likely to be caused by the site file as by
  # the bundle, and restoring the bundle under a broken config would report a rollback that fixed
  # nothing. Only restored if it still parses, so a rollback cannot itself take nginx down.
  if [ -f "${SITE_AVAILABLE}.prev" ]; then
    cp -a "$SITE_AVAILABLE" "${SITE_AVAILABLE}.failed" 2>/dev/null || true
    cp -a "${SITE_AVAILABLE}.prev" "$SITE_AVAILABLE" || rollback_failed=1
    if nginx -t >/dev/null 2>&1; then
      echo "[web-deploy $(stamp)] restored the previous site config (the rejected one is kept at ${SITE_AVAILABLE}.failed)" >&2
    else
      cp -a "${SITE_AVAILABLE}.failed" "$SITE_AVAILABLE" 2>/dev/null || true
      echo "[web-deploy $(stamp)] the PREVIOUS site config no longer parses either; left the new one in place" >&2
      rollback_failed=1
    fi
  fi
  # The content. On a FIRST deploy there is nothing to go back to, which is not an error: the site
  # was not being served from this box a minute ago either. The config restore above still has to
  # take effect, so the reload happens in both branches.
  if [ -n "$PREV_RELEASE" ] && [ -d "$PREV_RELEASE" ]; then
    if swap_to "$PREV_RELEASE"; then
      WENT_BACK_TO="$PREV_RELEASE"
    else
      WENT_BACK_TO=""
      rollback_failed=1
      echo "[web-deploy $(stamp)] could not restore the previous site symlink" >&2
    fi
  else
    WENT_BACK_TO=""
  fi
  rm -f "${ROOT_LINK}.new" 2>/dev/null || true
  if ! nginx -t >/dev/null 2>&1 || ! nginx -s reload; then
    rollback_failed=1
  fi
  sleep 2
  if [ -z "$WENT_BACK_TO" ]; then
    printf 'FAIL %s new release rejected; there was no previous release to restore\n' "$(stamp)" > "$STATUS"
    echo "[web-deploy $(stamp)] no previous release to restore - this box was not serving the site before" >&2
  elif [ "$rollback_failed" -eq 0 ] && rollback_probe_ok; then
    printf 'FAIL %s new release rejected; ROLLED BACK to %s, site and wallet identities verified\n' "$(stamp)" "$WENT_BACK_TO" > "$STATUS"
    echo "[web-deploy $(stamp)] rollback succeeded - previous site and wallet identities verified" >&2
  else
    printf 'FAIL %s new release rejected AND rollback unhealthy - MANUAL INTERVENTION\n' "$(stamp)" > "$STATUS"
    echo "[web-deploy $(stamp)] ROLLBACK ALSO UNHEALTHY - manual intervention required" >&2
  fi
  exit 1
}

# ---- 8. Reload, then DEMAND evidence over HTTP ----------------------------------------------------
# The origin is asked the same questions an outside client would ask, through the real TLS listener,
# with the Host header that selects this server block. Loopback is used because covex.studio does
# not resolve to this box yet AND the firewall only admits Cloudflare ranges on 443, so an external
# probe cannot reach it; -k because the placeholder certificate is not meant to be trusted.
ORIGIN="https://${SITE_HOST}"
CURL="curl -sk --max-time 15 --resolve ${SITE_HOST}:443:127.0.0.1"

probe_ok() {
  # No pipeline, for the SIGPIPE reason spelled out below.
  [ "$($CURL -o /dev/null -w '%{http_code}' "$ORIGIN/")" = "200" ]
}

rollback_probe_ok() {
  local site_info wallet_info site_commit site_protocol wallet_commit wallet_protocol wallet_shell
  [ -n "$PREV_SITE_COMMIT" ] && [ -n "$PREV_WALLET_COMMIT" ] || return 1
  site_info=$($CURL "$ORIGIN/build-info.json?rollback=$SHORT") || return 1
  wallet_info=$($WALLET_CURL "$WALLET_ORIGIN/build-info.json?rollback=$SHORT") || return 1
  site_commit=$(grep -o '"commit":"[^"]*"' <<<"$site_info" | cut -d'"' -f4)
  site_protocol=$(grep -o '"protocol_version":[0-9]*' <<<"$site_info" | cut -d: -f2)
  wallet_commit=$(grep -o '"commit":"[^"]*"' <<<"$wallet_info" | cut -d'"' -f4)
  wallet_protocol=$(grep -o '"protocol_version":[0-9]*' <<<"$wallet_info" | cut -d: -f2)
  wallet_shell=$(grep -o '"shell_hash":"[0-9a-f]*"' <<<"$wallet_info" | cut -d'"' -f4)
  [ "$site_commit" = "$PREV_SITE_COMMIT" ] \
    && [ "$site_protocol" = "$PREV_SITE_PROTOCOL" ] \
    && [ "$wallet_commit" = "$PREV_WALLET_COMMIT" ] \
    && [ "$wallet_protocol" = "$PREV_WALLET_PROTOCOL" ] \
    && [ "$wallet_shell" = "$PREV_WALLET_SHELL_HASH" ]
}

WALLET_ORIGIN="https://${WALLET_HOST}"
WALLET_CURL="curl -sk --max-time 15 --resolve ${WALLET_HOST}:443:127.0.0.1"
say "$WALLET_TARGET follows $ROOT_LINK/_wallet; the site symlink activates both origins atomically"

nginx -t >/tmp/covex-nginx-t.log 2>&1 || { echo "nginx -t FAILED: $(cat /tmp/covex-nginx-t.log)" >&2; rollback; }
nginx -s reload || rollback
say "nginx reloaded"
sleep 2

fail=0
note() { echo "[web-deploy $(stamp)]   FAILED ASSERTION: $*" >&2; fail=1; }

CODE=$($CURL -o /dev/null -w '%{http_code}' "$ORIGIN/")
[ "$CODE" = "200" ] || note "GET / returned $CODE"

# A deep client-side route must render the shell rather than 404, or the SPA fallback is broken.
DEEP=$($CURL -o /dev/null -w '%{http_code}' "$ORIGIN/explorer")
[ "$DEEP" = "200" ] || note "GET /explorer returned $DEEP (SPA fallback is not working)"

# A missing hashed asset must 404, NOT be answered with the app shell under a 200.
MISS=$($CURL -o /dev/null -w '%{http_code}' "$ORIGIN/assets/definitely-not-a-real-file.js")
[ "$MISS" = "404" ] || note "a missing /assets/ file returned $MISS instead of 404"

# The commit actually being served. This is the whole point of the change.
SITE_INFO=$($CURL "$ORIGIN/build-info.json?release=$SHORT")
SERVING=$(grep -o '"commit":"[^"]*"' <<<"$SITE_INFO" | cut -d'"' -f4)
SERVING_PROTOCOL=$(grep -o '"protocol_version":[0-9]*' <<<"$SITE_INFO" | cut -d: -f2)
if [ "$SERVING" = "$EXPECTED_COMMIT" ]; then
  say "origin is serving commit $SERVING"
else
  note "origin serves commit '$SERVING', expected '$EXPECTED_COMMIT'"
fi
[ "$SERVING_PROTOCOL" = "$SITE_PROTOCOL" ] \
  || note "site serves protocol '$SERVING_PROTOCOL', expected '$SITE_PROTOCOL'"

WALLET_CODE=$($WALLET_CURL -o /dev/null -w '%{http_code}' "$WALLET_ORIGIN/build-info.json?release=$SHORT")
[ "$WALLET_CODE" = "200" ] || note "hosted wallet build-info returned $WALLET_CODE"
WALLET_INFO=$($WALLET_CURL "$WALLET_ORIGIN/build-info.json?release=$SHORT")
WALLET_SERVING=$(grep -o '"commit":"[^"]*"' <<<"$WALLET_INFO" | cut -d'"' -f4)
WALLET_SERVING_PROTOCOL=$(grep -o '"protocol_version":[0-9]*' <<<"$WALLET_INFO" | cut -d: -f2)
WALLET_SERVING_SHELL_HASH=$(grep -o '"shell_hash":"[0-9a-f]*"' <<<"$WALLET_INFO" | cut -d'"' -f4)
[ "$WALLET_SERVING" = "$EXPECTED_COMMIT" ] \
  || note "hosted wallet serves commit '$WALLET_SERVING', expected '$EXPECTED_COMMIT'"
[ "$WALLET_SERVING_PROTOCOL" = "$WALLET_PROTOCOL" ] \
  || note "hosted wallet serves protocol '$WALLET_SERVING_PROTOCOL', expected '$WALLET_PROTOCOL'"
[ "$WALLET_SERVING_SHELL_HASH" = "$WALLET_SHELL_HASH" ] \
  || note "hosted wallet serves shell '$WALLET_SERVING_SHELL_HASH', expected '$WALLET_SHELL_HASH'"
[ "$SERVING_PROTOCOL" = "$WALLET_SERVING_PROTOCOL" ] \
  || note "site protocol '$SERVING_PROTOCOL' and wallet protocol '$WALLET_SERVING_PROTOCOL' are skewed"

# The three surfaces form one release. Confirm the API process still serves the same exact commit
# while both browser origins serve their matching artifacts.
BACKEND_INFO=$(curl -fsS --max-time 10 "$BACKEND_HEALTH" 2>/dev/null || true)
BACKEND_SERVING=$(grep -o '"git_commit_full":"[^"]*"' <<<"$BACKEND_INFO" | cut -d'"' -f4)
[ "$BACKEND_SERVING" = "$EXPECTED_COMMIT" ] \
  || note "backend serves commit '$BACKEND_SERVING', expected '$EXPECTED_COMMIT'"

# Every security header, on the shell, on a deep route and on a hashed asset.
#
# NEVER decide any of these with `something | grep -q`. `grep -q` exits the instant it MATCHES,
# which closes the pipe and kills the upstream command with SIGPIPE (exit 141); under `pipefail`
# the pipeline then reports 141, so a SUCCESSFUL match is read as a failure. It is racy, so it
# looks like flakiness rather than a bug: the first real run of this script rolled a perfectly
# good deploy back and named three headers that were demonstrably present, and a rerun named a
# different three. The headers are lowercased ONCE into a variable and every test is a here-string
# from then on, which is not a pipeline and cannot raise the signal.
has() { grep -q "$1" <<<"$2"; }

ASSET=$($CURL "$ORIGIN/" | grep -o '/assets/[A-Za-z0-9._-]*\.js' | head -1)
for path in "/" "/index.html" "/explorer" "${ASSET:-/}"; do
  HDRS=$($CURL -D - -o /dev/null "$ORIGIN$path" | tr 'A-Z' 'a-z')
  for h in strict-transport-security x-content-type-options referrer-policy content-security-policy; do
    has "^$h:" "$HDRS" || note "$h is missing from $path"
  done
  has "frame-ancestors 'self'" "$HDRS" || note "$path does not carry frame-ancestors 'self'"
done

# The embed carve-out, which is the assertion most likely to rot: an internal redirect to
# /index.html would silently restore the restrictive CSP here and break every embedded widget
# while every check above still passed.
EMB=$($CURL -D - -o /dev/null "$ORIGIN/embed/covenant/abc" | tr 'A-Z' 'a-z')
has 'frame-ancestors \*' "$EMB" || note "/embed/ is NOT sending frame-ancestors * (the carve-out is broken)"
for h in strict-transport-security x-content-type-options referrer-policy content-security-policy; do
  has "^$h:" "$EMB" || note "$h is missing from /embed/"
done

# ---- staging-only: it must be impossible to find ---------------------------------------------
# A staging copy of a product that takes money is a liability the moment a search engine indexes
# it: it competes with the real site for the real name, and it invites people who do not know it
# is a rehearsal to use it as if it were not. Two independent mechanisms, because one of them
# will eventually be edited out of the config by accident and a single mechanism fails silently.
#
# This block also proves the negative on production: the header must NOT be there, or a config
# copied from staging in the wrong direction would quietly de-index the live site.
if [ "$TARGET" = "staging" ]; then
  for path in "/" "/explorer" "/embed/covenant/abc" "/build-info.json"; do
    HDRS=$($CURL -D - -o /dev/null "$ORIGIN$path" | tr 'A-Z' 'a-z')
    has '^x-robots-tag:.*noindex' "$HDRS" || note "$path is missing X-Robots-Tag: noindex, so staging is indexable"
  done
  ROBOTS=$($CURL "$ORIGIN/robots.txt")
  case "$ROBOTS" in
    *[Dd]isallow:\ /*) say "robots.txt disallows crawling" ;;
    *) note "robots.txt does not disallow crawling (got: $(printf '%s' "$ROBOTS" | head -c 120))" ;;
  esac
  RCODE=$($CURL -o /dev/null -w '%{http_code}' "$ORIGIN/robots.txt")
  [ "$RCODE" = "200" ] || note "GET /robots.txt returned $RCODE"
else
  HDRS=$($CURL -D - -o /dev/null "$ORIGIN/" | tr 'A-Z' 'a-z')
  has '^x-robots-tag:.*noindex' "$HDRS" && note "PRODUCTION is sending X-Robots-Tag: noindex - the staging config has been installed over the live site"

  # ---- the www hostname must not redirect the API ----------------------------------------------
  # Production only: staging has no www variant. Until 2026-08-14 the www block was a bare
  # server-level `return 301` to the apex, and a client is allowed to reissue a redirected POST as
  # a bodiless GET on a 301 - every client does - so the backend received an empty body and
  # answered 400 EOF. EVERY POST endpoint was broken on that hostname, the money path included,
  # while the apex was perfectly healthy and every assertion above this line passed: they are all
  # GETs, and a GET has no body to lose.
  #
  # DELIBERATELY ASKS ONLY "IS THIS A REDIRECT". A 200 would additionally require the backend to
  # be up, and this script must not roll a good bundle back because the API happened to be
  # restarting - that would couple the frontend deploy to backend health for no gain. Anything
  # that is not a 3xx proves the request reached the /api/ location instead of a redirect, which
  # is the whole property. 502 from a stopped backend passes here and is the right answer.
  WWW_HOST="www.${SITE_HOST}"
  WCURL="curl -sk --max-time 15 --resolve ${WWW_HOST}:443:127.0.0.1"
  WPOST=$($WCURL -o /dev/null -w '%{http_code}' -X POST "https://${WWW_HOST}/api/compile" \
            -H 'Content-Type: application/json' -d '{"source":"probe"}')
  case "$WPOST" in
    3*) note "POST https://${WWW_HOST}/api/compile returned $WPOST - the API is REDIRECTED on the www hostname, so every POST body is dropped on the hop. The www block must proxy /api/, not redirect it." ;;
    "")  note "POST https://${WWW_HOST}/api/compile returned no status at all, so this assertion graded nothing" ;;
    *)  say "www serves /api/ without a redirect (POST answered $WPOST)" ;;
  esac
  # Documents SHOULD redirect to the apex, but only with a code a client may not rewrite the
  # method on. 301/302 here is the same landmine one route away.
  WGET=$($WCURL -o /dev/null -w '%{http_code}' "https://${WWW_HOST}/")
  case "$WGET" in
    301|302) note "GET https://${WWW_HOST}/ returned $WGET - use 308, which a client may not turn into a bodiless GET" ;;
    *) say "www redirects documents with $WGET" ;;
  esac
fi

[ "$fail" -eq 0 ] || rollback
commit_full_install_state

# ---- 9. Tidy and report ---------------------------------------------------------------------------
# Keep a few releases so a rollback has somewhere to go; the previous one is never pruned.
WALLET_RELEASE="$RELEASE"
ls -1dt "${RELEASES}"/*/ 2>/dev/null | tail -n +$((KEEP_RELEASES + 1)) | while read -r old; do
  old=${old%/}
  [ "$old" = "$RELEASE" ] && continue
  [ "$old" = "$PREV_RELEASE" ] && continue
  [ -n "$WALLET_RELEASE" ] && [ "$old" = "$WALLET_RELEASE" ] && continue
  rm -rf "$old"
done

printf 'PASS %s backend_commit=%s site_commit=%s wallet_commit=%s protocol=%s wallet_shell=%s sha256=%s release=%s\n' \
  "$(stamp)" "$BACKEND_SERVING" "$SERVING" "$WALLET_SERVING" "$WALLET_SERVING_PROTOCOL" \
  "$WALLET_SERVING_SHELL_HASH" "$ACTUAL_SHA" "$RELEASE" > "$STATUS"
say "DEPLOY OK - backend, site, and hosted wallet serve $SERVING at protocol $WALLET_SERVING_PROTOCOL"
case "$CERT_TARGET" in
  /etc/letsencrypt/*) : ;;
  *) say "REMINDER: TLS is still the placeholder certificate and covex.studio still resolves elsewhere."
     say "          See deploy/FRONTEND-ON-A-BOX.md for the cutover runbook." ;;
esac
