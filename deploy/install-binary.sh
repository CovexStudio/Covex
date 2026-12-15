#!/usr/bin/env bash
# Install a new covex-backend binary, prove it came up healthy, and put the old one back if it did
# not. Runs ON the server.
#
#   sudo deploy/install-binary.sh <new-binary> <expected-sha256> <expected-git-commit>
#   sudo deploy/install-binary.sh --bootstrap-legacy-unidentified <new-binary> <sha256> <full-commit>
#   sudo deploy/install-binary.sh --rollback-prev <failed-full-commit>
#
# WHY THIS EXISTS
# The previous deploy gate lived at /tmp/hard_deploy.sh, existed in no repository, and was destroyed
# by a reboot that cleared /tmp. Nothing replaced it, so `main` and the running binary were free to
# drift apart with no way to tell. This script lives in the repo precisely so that cannot happen
# again.
#
# WHY IT DOES NOT BUILD OR FETCH
# Build orchestration checks out one exact, gate-approved source object and compiles it with the
# pinned on-box toolchain. This installer deliberately starts after that step: it verifies the
# caller-supplied bytes, sha256 and full runtime commit, then owns only the atomic swap, health
# proof and rollback. Keeping source credentials and build policy in the fetch/build layer prevents
# a manual installer invocation from silently choosing different source or dependency inputs.
#
# THE SAFETY PROPERTY
# A deploy either ends with a healthy service on the NEW binary, or a healthy service on the OLD one.
# It must never end with a broken service and no way back, so the previous binary is kept and
# restored automatically if the health check fails.
set -uo pipefail

ACTION=install
FAILED_COMMIT=""
LEGACY_BOOTSTRAP=0
LEGACY_IDENTITY="legacy-unidentified"
case "${1:-}" in
  --rollback-prev)
    ACTION=rollback
    FAILED_COMMIT="${2:-}"
    NEW_BIN=""
    EXPECTED_SHA=""
    EXPECTED_COMMIT=""
    ;;
  --bootstrap-legacy-unidentified)
    # This explicit escape hatch exists only for the one production binary that predates runtime
    # commit metadata. It never assigns that binary a commit. Instead, it preserves the exact bytes
    # under a named non-commit identity so a later coordinated rollback can still be proven.
    LEGACY_BOOTSTRAP=1
    NEW_BIN="${2:-}"
    EXPECTED_SHA="${3:-}"
    EXPECTED_COMMIT="${4:-}"
    ;;
  *)
    NEW_BIN="${1:-}"
    EXPECTED_SHA="${2:-}"
    EXPECTED_COMMIT="${3:-}"
    ;;
esac

# Reject an incomplete or abbreviated release identity before even resolving the live paths. This
# is an argument error, not a failed deployment, so it must not rewrite last-deploy.txt. Every
# ordinary install and check-only run is bound to one exact source object. The explicit legacy
# bootstrap below is only an exception for identifying the PREVIOUS binary; the new binary still
# requires the same full commit identity.
argument_error() {
  echo "FATAL: $*" >&2
  exit 2
}
if [ "$ACTION" = "rollback" ]; then
  case "$FAILED_COMMIT" in *[!0-9a-f]*|'') argument_error "rollback target must be a full lowercase object id" ;; esac
  case "${#FAILED_COMMIT}" in
    40|64) : ;;
    *) argument_error "rollback target must be a full 40- or 64-character object id" ;;
  esac
else
  [ -n "$NEW_BIN" ] && [ -n "$EXPECTED_SHA" ] && [ -n "$EXPECTED_COMMIT" ] \
    || argument_error "usage: install-binary.sh <new-binary> <sha256> <full-commit> | --bootstrap-legacy-unidentified <new-binary> <sha256> <full-commit> | --rollback-prev <failed-full-commit>"
  case "$EXPECTED_COMMIT" in
    *[!0-9a-f]*|'') argument_error "expected git commit must be a full lowercase object id" ;;
  esac
  case "${#EXPECTED_COMMIT}" in
    40|64) : ;;
    *) argument_error "expected git commit must be a full 40- or 64-character object id, got ${#EXPECTED_COMMIT}" ;;
  esac
fi

# Every knob below can be overridden from the environment. Production never sets these - the
# defaults ARE production. The overrides exist so deploy/install-binary.selftest.sh can drive this
# exact script, unmodified, against a sandbox tree with no root, no systemd and no network. A copy
# of the script with paths edited would prove nothing about the file that actually ships.
BIN_DIR="${COVEX_DEPLOY_BIN_DIR:-/srv/covex/bin}"
LIVE="$BIN_DIR/covex-backend"
PREV="$BIN_DIR/covex-backend.prev"
PREV_META="$BIN_DIR/covex-backend.prev.meta"
LIVE_META="$BIN_DIR/covex-backend.live.meta"
STATUS="$BIN_DIR/last-deploy.txt"
SERVICE="${COVEX_DEPLOY_SERVICE:-covex-backend}"
HEALTH="${COVEX_DEPLOY_HEALTH:-http://127.0.0.1:3006/status}"
HEALTH_TRIES="${COVEX_DEPLOY_HEALTH_TRIES:-20}"
HEALTH_GAP="${COVEX_DEPLOY_HEALTH_GAP:-3}"
CHECK_ONLY="${COVEX_DEPLOY_CHECK_ONLY:-0}"

stamp() { date -u +%FT%TZ; }
say()  { echo "[deploy $(stamp)] $*"; }
die()  {
  echo "[deploy $(stamp)] FATAL: $*" >&2
  # A preflight describes a candidate, not the live service. Preserve the last real deployment
  # verdict even when a check-only run refuses the candidate.
  if [ "$CHECK_ONLY" != "1" ]; then
    ( printf 'FAIL %s %s\n' "$(stamp)" "$*" > "$STATUS" ) 2>/dev/null || true
  fi
  exit 1
}

write_binary_meta() {
  local destination="$1" commit="$2" sha="$3"
  {
    printf 'commit=%s\n' "$commit"
    printf 'sha256=%s\n' "$sha"
  } > "${destination}.incoming" || return 1
  chmod 600 "${destination}.incoming" || return 1
  mv -f "${destination}.incoming" "$destination"
}

write_legacy_meta() {
  local destination="$1" sha="$2"
  {
    printf 'identity=%s\n' "$LEGACY_IDENTITY"
    printf 'sha256=%s\n' "$sha"
  } > "${destination}.incoming" || return 1
  chmod 600 "${destination}.incoming" || return 1
  mv -f "${destination}.incoming" "$destination"
}

# status_verdict <expected-commit-or-empty> <<< <status-json>
# A process answering HTTP is not enough for a mainnet money service. The payload must prove the
# service is the intended build and its node is connected, unstalled, and exactly at the network tip.
status_verdict() {
  local expected="${1:-}"
  "$PY" -c '
import json,sys
expected = sys.argv[1]
try:
    d = json.load(sys.stdin)
except Exception:
    print("REFUSE /status did not parse as JSON"); raise SystemExit
if not isinstance(d, dict):
    print("REFUSE /status was not an object"); raise SystemExit
running_full = d.get("git_commit_full")
running_legacy = d.get("git_commit")
if expected:
    running = running_legacy if len(expected) == 8 else running_full
    if not running:
        field = "git_commit" if len(expected) == 8 else "git_commit_full"
        print("REFUSE /status names no %s" % field); raise SystemExit
    if running != expected:
        print("REFUSE runtime commit is %r not %r" % (running, expected)); raise SystemExit
if d.get("status") != "ok":
    print("REFUSE /status is %r, not ok" % (d.get("status"),)); raise SystemExit
if d.get("node_connected") is not True:
    print("REFUSE node_connected is %r" % (d.get("node_connected"),)); raise SystemExit
sync = d.get("node_sync")
mainnet = sync.get("mainnet") if isinstance(sync, dict) else None
if not isinstance(mainnet, dict):
    print("REFUSE /status names no node_sync.mainnet object"); raise SystemExit
if mainnet.get("connected") is not True:
    print("REFUSE node_sync.mainnet.connected is %r" % (mainnet.get("connected"),)); raise SystemExit
if mainnet.get("stalled") is not False:
    print("REFUSE node_sync.mainnet.stalled is %r" % (mainnet.get("stalled"),)); raise SystemExit
lag = mainnet.get("behind_daa")
if type(lag) is not int or lag != 0:
    print("REFUSE node_sync.mainnet.behind_daa is %r, not the integer zero" % (lag,)); raise SystemExit
print("OK")
' "$expected" 2>/dev/null || echo "REFUSE could not evaluate /status"
}

# status_identity <<< <status-json> -> exact full identity, or the legacy eight-character identity
# only for the pre-upgrade binary that does not publish git_commit_full yet.
status_identity() {
  "$PY" -c '
import json,re,sys
try:
    d = json.load(sys.stdin)
except Exception:
    raise SystemExit
full = d.get("git_commit_full")
legacy = d.get("git_commit")
if isinstance(full, str) and re.fullmatch(r"[0-9a-f]{40}([0-9a-f]{24})?", full):
    print(full)
elif full is None and isinstance(legacy, str) and re.fullmatch(r"[0-9a-f]{8}", legacy):
    print(legacy)
' 2>/dev/null
}

# The legacy bootstrap may be used only when the healthy pre-upgrade process publishes no runtime
# identity fields at all. A malformed or partial identity is not "unidentified" and must not turn
# this narrow path into a way around normal commit matching.
status_anonymous_verdict() {
  "$PY" -c '
import json,sys
try:
    d = json.load(sys.stdin)
except Exception:
    print("REFUSE /status did not parse as JSON"); raise SystemExit
if not isinstance(d, dict):
    print("REFUSE /status was not an object"); raise SystemExit
present = [k for k in ("git_commit", "git_commit_full") if k in d]
if present:
    print("REFUSE legacy-unidentified runtime unexpectedly publishes identity field(s): %s" % ", ".join(present))
else:
    print("OK")
' 2>/dev/null || echo "REFUSE could not evaluate anonymous runtime identity"
}

# release_verdict <commit|legacy> <commit-or-empty> <sha256> <binary> <<< <status-json>
# Commit releases are tied to both their metadata hash and runtime commit. The one historical
# unidentified release is tied only to the exact preserved binary hash, an anonymous runtime, and
# the same full mainnet health contract. No synthetic commit is ever created for it.
release_verdict() {
  local kind="$1" expected_commit="$2" expected_sha="$3" binary="$4"
  local body actual_sha health identity
  body=$(cat)
  actual_sha=$(sha256sum "$binary" 2>/dev/null | cut -d' ' -f1) \
    || { echo "REFUSE could not hash restored binary $binary"; return; }
  [ "$actual_sha" = "$expected_sha" ] \
    || { echo "REFUSE restored binary sha256 is $actual_sha, expected $expected_sha"; return; }
  if [ "$kind" = "commit" ]; then
    printf '%s' "$body" | status_verdict "$expected_commit"
    return
  fi
  [ "$kind" = "legacy" ] \
    || { echo "REFUSE unknown release identity kind '$kind'"; return; }
  health=$(printf '%s' "$body" | status_verdict "")
  [ "$health" = "OK" ] || { echo "$health"; return; }
  identity=$(printf '%s' "$body" | status_anonymous_verdict)
  [ "$identity" = "OK" ] || { echo "$identity"; return; }
  echo "OK"
}

# The outer autodeployer cannot protect a mutation until this installer returns. Keep an exact
# private snapshot of the live binary and its identity metadata, then restore it on every
# non-successful exit, including INT and TERM. The success bit is consumed only by an EXIT with
# code zero, so a signal arriving after the final health check still rolls the unpublished change
# back instead of leaving a backend the caller never learned was active.
TXN_ACTIVE=0
TXN_SUCCESS=0
TXN_LIVE_PRESENT=0
TXN_META_PRESENT=0
TXN_REQUIRE_HEALTH=0
TXN_EXPECTED_KIND=""
TXN_EXPECTED_COMMIT=""
TXN_EXPECTED_SHA=""
TXN_LIVE_BACKUP=""
TXN_META_BACKUP=""

transaction_clear() {
  [ -z "$TXN_LIVE_BACKUP" ] || rm -f "$TXN_LIVE_BACKUP"
  [ -z "$TXN_META_BACKUP" ] || rm -f "$TXN_META_BACKUP"
  TXN_ACTIVE=0
}

transaction_arm() { # <identity-kind> <commit-or-empty> <sha-or-empty> <require-healthy: 0|1>
  TXN_EXPECTED_KIND="${1:-}"
  TXN_EXPECTED_COMMIT="${2:-}"
  TXN_EXPECTED_SHA="${3:-}"
  TXN_REQUIRE_HEALTH="${4:-0}"
  TXN_LIVE_BACKUP="$BIN_DIR/.covex-backend.transaction.$$"
  TXN_META_BACKUP="$BIN_DIR/.covex-backend.live.meta.transaction.$$"
  TXN_LIVE_PRESENT=0
  TXN_META_PRESENT=0
  if [ -f "$LIVE" ]; then
    cp -a "$LIVE" "$TXN_LIVE_BACKUP" || die "could not snapshot the live binary before mutation"
    TXN_LIVE_PRESENT=1
  fi
  if [ -f "$LIVE_META" ]; then
    cp -a "$LIVE_META" "$TXN_META_BACKUP" || {
      rm -f "$TXN_LIVE_BACKUP"
      die "could not snapshot live identity metadata before mutation"
    }
    TXN_META_PRESENT=1
  fi
  TXN_ACTIVE=1
  say "transaction armed before live mutation"
}

transaction_restore() {
  local restore_ok=1 restored_healthy=0 restore_body restore_verdict i
  # Disarm before running recovery commands so a failure inside recovery cannot recurse forever.
  TXN_ACTIVE=0
  say "transaction did not commit; restoring the exact prior backend and identity metadata"
  rm -f "${LIVE}.incoming" "${LIVE_META}.incoming"
  if [ "$TXN_LIVE_PRESENT" -eq 1 ]; then
    cp -a "$TXN_LIVE_BACKUP" "${LIVE}.incoming" 2>/dev/null \
      && mv -f "${LIVE}.incoming" "$LIVE" 2>/dev/null \
      || restore_ok=0
  else
    rm -f "$LIVE" || restore_ok=0
  fi
  if [ "$TXN_META_PRESENT" -eq 1 ]; then
    cp -a "$TXN_META_BACKUP" "${LIVE_META}.incoming" 2>/dev/null \
      && mv -f "${LIVE_META}.incoming" "$LIVE_META" 2>/dev/null \
      || restore_ok=0
  else
    rm -f "$LIVE_META" || restore_ok=0
  fi

  if [ "$TXN_LIVE_PRESENT" -eq 1 ]; then
    restore_migration_26_checksum
    if ! systemctl restart "$SERVICE"; then
      restore_ok=0
    elif [ "$TXN_REQUIRE_HEALTH" -eq 1 ]; then
      restore_verdict="REFUSE restored backend health was never observed"
      for i in $(seq 1 "$HEALTH_TRIES"); do
        sleep "$HEALTH_GAP"
        restore_body=$(curl -fsS --max-time 5 "$HEALTH" 2>/dev/null) || continue
        restore_verdict=$(printf '%s' "$restore_body" | release_verdict \
          "$TXN_EXPECTED_KIND" "$TXN_EXPECTED_COMMIT" "$TXN_EXPECTED_SHA" "$LIVE")
        [ "$restore_verdict" = "OK" ] || continue
        restored_healthy=1
        break
      done
      [ "$restored_healthy" -eq 1 ] || restore_ok=0
    fi
  else
    # A first-ever install has no prior executable or process to restore. Removing the file is not
    # enough after the new service has started: Linux keeps the deleted executable mapped and the
    # unacknowledged backend would continue serving from memory. Stop it and prove it is inactive.
    if ! systemctl stop "$SERVICE"; then
      restore_ok=0
    elif systemctl is-active --quiet "$SERVICE"; then
      restore_ok=0
    fi
  fi

  rm -f "$TXN_LIVE_BACKUP" "$TXN_META_BACKUP"
  if [ "$restore_ok" -eq 1 ]; then
    printf 'FAIL %s interrupted deployment transaction restored prior binary and metadata\n' "$(stamp)" > "$STATUS"
    say "transaction recovery OK - prior backend and metadata restored"
    return 0
  fi
  printf 'FAIL %s deployment transaction recovery failed - MANUAL INTERVENTION\n' "$(stamp)" > "$STATUS"
  say "transaction recovery FAILED - MANUAL INTERVENTION"
  return 1
}

transaction_exit() {
  local rc="$1"
  trap - EXIT INT TERM
  if [ "$TXN_ACTIVE" -eq 1 ]; then
    if [ "$rc" -eq 0 ] && [ "$TXN_SUCCESS" -eq 1 ]; then
      transaction_clear
    elif ! transaction_restore; then
      rc=1
    fi
  fi
  exit "$rc"
}

# Migration 0026's file changed after production applied it. The new backend
# rewrites that one stored checksum on boot so sqlx will start. Snapshot the
# applied digest before the new process runs, and put it back if this install
# restores the previous binary. Selftests use a throwaway BIN_DIR and skip this.
MIGRATION_26_CHECKSUM_SNAP="$BIN_DIR/sqlx-migration-26-checksum.prev"

snapshot_migration_26_checksum() {
  [ "$BIN_DIR" = "/srv/covex/bin" ] || return 0
  command -v psql >/dev/null 2>&1 || die "psql is required to snapshot rewritten migration checksums before restart"
  : > "${MIGRATION_26_CHECKSUM_SNAP}.incoming" \
    || die "could not write the migration checksum snapshot"
  local ver hex
  for ver in 26 28; do
    hex=$(sudo -n -u postgres psql -d covex_app -Atqc \
      "SELECT encode(checksum, 'hex') FROM app._sqlx_migrations WHERE version = ${ver}") \
      || die "could not read the applied migration ${ver} checksum"
    case "$hex" in
      *[!0-9a-f]*|'') die "migration ${ver} checksum was not hex" ;;
    esac
    [ "${#hex}" -eq 96 ] || die "migration ${ver} checksum was ${#hex} hex chars, expected 96"
    printf '%s %s\n' "$ver" "$hex" >> "${MIGRATION_26_CHECKSUM_SNAP}.incoming"
  done
  mv -f "${MIGRATION_26_CHECKSUM_SNAP}.incoming" "$MIGRATION_26_CHECKSUM_SNAP" \
    || die "could not publish the migration checksum snapshot"
  say "snapshotted rewritten migration checksums before restart"
}

restore_migration_26_checksum() {
  [ "$BIN_DIR" = "/srv/covex/bin" ] || return 0
  [ -f "$MIGRATION_26_CHECKSUM_SNAP" ] || return 0
  local ver hex
  while read -r ver hex; do
    case "$ver" in
      26|28) ;;
      *) say "migration checksum snapshot has an unexpected version; leaving the stored checksums"; return 0 ;;
    esac
    case "$hex" in
      *[!0-9a-f]*|'') say "migration checksum snapshot is not hex; leaving the stored checksums"; return 0 ;;
    esac
    [ "${#hex}" -eq 96 ] || { say "migration checksum snapshot has the wrong length; leaving the stored checksums"; return 0; }
    if ! sudo -n -u postgres psql -d covex_app -v ON_ERROR_STOP=1 \
        -c "UPDATE app._sqlx_migrations SET checksum = decode('${hex}', 'hex') WHERE version = ${ver}" \
        >/dev/null; then
      say "could not restore migration ${ver} checksum; the previous binary may refuse to boot"
      return 0
    fi
  done < "$MIGRATION_26_CHECKSUM_SNAP"
  say "restored rewritten migration checksums from the pre-restart snapshot"
}

discard_migration_26_checksum_snapshot() {
  rm -f "$MIGRATION_26_CHECKSUM_SNAP" "${MIGRATION_26_CHECKSUM_SNAP}.incoming"
}

# A hermetic selftest hook. It sends a real signal to this process at named mutation boundaries;
# production never sets it, and an unknown value has no effect.
transaction_fault_point() {
  [ "${COVEX_DEPLOY_TEST_SIGNAL_AT:-}" = "$1" ] || return 0
  say "SELFTEST: sending TERM at transaction boundary $1"
  kill -TERM "$$"
}

trap 'transaction_exit $?' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# ---- 0. announce and assert the effective paths --------------------------------------------------
# The comment above says production never sets these. NOTHING enforced that, and the path that
# runs this script in production inherits an environment it does not control:
# the (deleted 2026-08-10) autodeploy sourced /etc/covex/autodeploy.env into its own environment and
# then invokes this script as root, so one stray COVEX_DEPLOY_BIN_DIR= or COVEX_DEPLOY_HEALTH=
# line in that file would redirect what this script believes is the live binary or the health
# endpoint. Neither value was ever printed, so a redirected run was indistinguishable from a
# normal one in the journal and in last-deploy.txt.
#
# Two cheap properties fix that, and neither changes a default:
#   1. the effective values are printed on every run, before anything is touched;
#   2. an override that is not an absolute path (or, for the endpoint, an absolute URL with a
#      path) is refused outright rather than half-working somewhere unexpected.
# The named-variable test is `${VAR+x}`, so this reports the override ITSELF rather than
# comparing against a second copy of the default that could drift from the real one.
OVERRIDDEN=""
for v in COVEX_DEPLOY_BIN_DIR COVEX_DEPLOY_SERVICE COVEX_DEPLOY_HEALTH COVEX_DEPLOY_HEALTH_TRIES COVEX_DEPLOY_HEALTH_GAP; do
  eval "[ -z \"\${$v+x}\" ]" || OVERRIDDEN="$OVERRIDDEN $v"
done
say "paths: live=$LIVE prev=$PREV status=$STATUS service=$SERVICE health=$HEALTH"
if [ -n "$OVERRIDDEN" ]; then
  say "NOTE: these came from the environment, not from this script's defaults:$OVERRIDDEN"
fi
case "$BIN_DIR" in
  /*) : ;;
  *)  die "COVEX_DEPLOY_BIN_DIR must be an absolute path, got '$BIN_DIR'. Refusing: a relative
       binary directory resolves against whatever directory the caller happened to be in." ;;
esac
case "$HEALTH" in
  http://*/*|https://*/*) : ;;
  *)  die "COVEX_DEPLOY_HEALTH must be an absolute http(s) URL with a path, got '$HEALTH'." ;;
esac

if [ "$LEGACY_BOOTSTRAP" -eq 1 ]; then
  say "legacy bootstrap selected: the previous runtime may be unidentified, but the candidate is bound to full commit $EXPECTED_COMMIT"
fi
PY=$(command -v python3 2>/dev/null || command -v python 2>/dev/null || true)
[ -n "$PY" ] || die "python is required to verify structured mainnet health"
[ "$(id -u)" -eq 0 ] || die "must run as root (systemctl restart + writing to /srv/covex/bin)"

if [ "$ACTION" = "rollback" ]; then
  printf 'FAIL %s coordinated rollback started but did not complete\n' "$(stamp)" > "$STATUS"
  [ -f "$LIVE" ] || die "cannot roll back: live binary $LIVE is missing"
  [ -f "$PREV" ] || die "cannot roll back: previous binary $PREV is missing"
  [ -f "$PREV_META" ] || die "cannot roll back: previous binary metadata $PREV_META is missing"

  [ -f "$LIVE_META" ] || die "cannot roll back: live binary metadata $LIVE_META is missing"
  LIVE_COMMIT=$(sed -n 's/^commit=//p' "$LIVE_META")
  LIVE_SHA=$(sed -n 's/^sha256=//p' "$LIVE_META")
  [ "$(grep -c '^commit=' "$LIVE_META" 2>/dev/null)" -eq 1 ] \
    && [ "$(grep -c '^sha256=' "$LIVE_META" 2>/dev/null)" -eq 1 ] \
    || die "live binary metadata is malformed"
  [ "$LIVE_COMMIT" = "$FAILED_COMMIT" ] \
    || die "refusing coordinated rollback because live metadata names commit '$LIVE_COMMIT', not failed target '$FAILED_COMMIT'"
  case "$LIVE_SHA" in *[!0-9a-f]*|'') die "live binary metadata carries no valid sha256" ;; esac
  [ "${#LIVE_SHA}" -eq 64 ] || die "live binary metadata sha256 has an invalid length"
  ACTUAL_LIVE_SHA=$(sha256sum "$LIVE" | cut -d' ' -f1)
  [ "$ACTUAL_LIVE_SHA" = "$LIVE_SHA" ] \
    || die "refusing coordinated rollback because live binary sha256 is $ACTUAL_LIVE_SHA, metadata expected $LIVE_SHA"

  CURRENT_WAS_HEALTHY=0
  if CURRENT_BODY=$(curl -fsS --max-time 5 "$HEALTH" 2>/dev/null); then
    CURRENT_RUNTIME_COMMIT=$(printf '%s' "$CURRENT_BODY" | status_identity)
    [ "$CURRENT_RUNTIME_COMMIT" = "$FAILED_COMMIT" ] \
      || die "refusing coordinated rollback because the answering backend names commit '${CURRENT_RUNTIME_COMMIT:-none}', not failed target '$FAILED_COMMIT'"
    CURRENT_WAS_HEALTHY=1
    say "failed target identity agrees across live metadata, binary sha256, and runtime"
  else
    say "failed target is not answering; live metadata and binary sha256 prove the exact rollback target"
  fi

  PREVIOUS_SHA=$(sed -n 's/^sha256=//p' "$PREV_META")
  [ "$(grep -c '^sha256=' "$PREV_META" 2>/dev/null)" -eq 1 ] \
    || die "previous binary metadata is malformed"
  case "$PREVIOUS_SHA" in *[!0-9a-f]*|'') die "previous binary metadata carries no valid sha256" ;; esac
  [ "${#PREVIOUS_SHA}" -eq 64 ] || die "previous binary metadata sha256 has an invalid length"
  PREVIOUS_KIND=""
  PREVIOUS_COMMIT=""
  if [ "$(grep -c '^commit=' "$PREV_META" 2>/dev/null)" -eq 1 ] \
    && [ "$(grep -c '^identity=' "$PREV_META" 2>/dev/null)" -eq 0 ]; then
    PREVIOUS_KIND=commit
    PREVIOUS_COMMIT=$(sed -n 's/^commit=//p' "$PREV_META")
    case "$PREVIOUS_COMMIT" in *[!0-9a-f]*|'') die "previous binary metadata carries no valid commit" ;; esac
    case "${#PREVIOUS_COMMIT}" in 8|40|64) : ;; *) die "previous binary metadata commit has an invalid length" ;; esac
  elif [ "$(grep -c '^commit=' "$PREV_META" 2>/dev/null)" -eq 0 ] \
    && [ "$(grep -c '^identity=' "$PREV_META" 2>/dev/null)" -eq 1 ] \
    && [ "$(sed -n 's/^identity=//p' "$PREV_META")" = "$LEGACY_IDENTITY" ]; then
    PREVIOUS_KIND=legacy
  else
    die "previous binary metadata has neither a valid commit nor the exact $LEGACY_IDENTITY identity"
  fi
  ACTUAL_PREV_SHA=$(sha256sum "$PREV" | cut -d' ' -f1)
  [ "$ACTUAL_PREV_SHA" = "$PREVIOUS_SHA" ] \
    || die "previous binary sha256 mismatch - got $ACTUAL_PREV_SHA, expected $PREVIOUS_SHA"
  HDR=$(head -c 20 "$PREV" | od -An -tx1 | tr -d ' \n')
  case "$HDR" in 7f454c4602*) : ;; *) die "previous binary is not a 64-bit ELF executable" ;; esac
  [ "$(echo "$HDR" | cut -c37-40)" = "3e00" ] || die "previous binary is not x86-64"
  MISSING=$(ldd "$PREV" 2>/dev/null | grep 'not found' || true)
  [ -z "$MISSING" ] || die "previous binary has missing shared libraries: $MISSING"

  transaction_arm commit "$FAILED_COMMIT" "$LIVE_SHA" "$CURRENT_WAS_HEALTHY"
  FAILED_COPY="$BIN_DIR/covex-backend.failed"
  cp -a "$LIVE" "$FAILED_COPY" || die "could not preserve the failed-target binary"
  install -m 755 -o root -g root "$PREV" "${LIVE}.incoming" \
    && mv -f "${LIVE}.incoming" "$LIVE" \
    || die "could not atomically restore the previous binary"
  transaction_fault_point rollback_after_swap
  if ! systemctl restart "$SERVICE"; then
    install -m 755 -o root -g root "$FAILED_COPY" "$LIVE" 2>/dev/null || true
    systemctl restart "$SERVICE" >/dev/null 2>&1 || true
    die "previous binary restart failed; attempted to restore the failed target - MANUAL INTERVENTION"
  fi
  transaction_fault_point rollback_after_restart

  rollback_healthy=0
  ROLLBACK_VERDICT="REFUSE rollback health was never observed"
  for i in $(seq 1 "$HEALTH_TRIES"); do
    sleep "$HEALTH_GAP"
    ROLLBACK_BODY=$(curl -fsS --max-time 5 "$HEALTH" 2>/dev/null) || continue
    ROLLBACK_VERDICT=$(printf '%s' "$ROLLBACK_BODY" | release_verdict \
      "$PREVIOUS_KIND" "$PREVIOUS_COMMIT" "$PREVIOUS_SHA" "$LIVE")
    [ "$ROLLBACK_VERDICT" = "OK" ] || continue
    rollback_healthy=1
    break
  done
  if [ "$rollback_healthy" -ne 1 ]; then
    install -m 755 -o root -g root "$FAILED_COPY" "${LIVE}.incoming" 2>/dev/null \
      && mv -f "${LIVE}.incoming" "$LIVE" 2>/dev/null \
      && systemctl restart "$SERVICE" >/dev/null 2>&1 || true
    printf 'FAIL %s coordinated rollback unhealthy - MANUAL INTERVENTION: %s\n' \
      "$(stamp)" "$ROLLBACK_VERDICT" > "$STATUS"
    say "COORDINATED ROLLBACK FAILED - MANUAL INTERVENTION: $ROLLBACK_VERDICT"
    exit 1
  fi
  rm -f "$FAILED_COPY"
  if [ "$PREVIOUS_KIND" = "commit" ]; then
    write_binary_meta "$LIVE_META" "$PREVIOUS_COMMIT" "$PREVIOUS_SHA" \
      || die "rollback succeeded but live binary metadata could not be published - MANUAL INTERVENTION"
    printf 'FAIL %s release rejected; COORDINATED ROLLBACK to commit=%s sha256=%s, service healthy\n' \
      "$(stamp)" "$PREVIOUS_COMMIT" "$PREVIOUS_SHA" > "$STATUS"
    say "COORDINATED ROLLBACK OK - service healthy on previous commit $PREVIOUS_COMMIT"
  else
    write_legacy_meta "$LIVE_META" "$PREVIOUS_SHA" \
      || die "rollback succeeded but legacy live identity metadata could not be published - MANUAL INTERVENTION"
    printf 'FAIL %s release rejected; COORDINATED ROLLBACK to identity=%s sha256=%s, service healthy\n' \
      "$(stamp)" "$LEGACY_IDENTITY" "$PREVIOUS_SHA" > "$STATUS"
    say "COORDINATED ROLLBACK OK - exact legacy-unidentified binary and full mainnet health verified"
  fi
  TXN_SUCCESS=1
  exit 0
fi

[ -f "$NEW_BIN" ] || die "no such file: $NEW_BIN"

# Pessimistic status: written FIRST for a real deployment, so a machine that dies mid-deploy
# cannot leave a stale PASS. A check-only run must leave the live deployment record untouched.
if [ "$CHECK_ONLY" != "1" ]; then
  printf 'FAIL %s deploy started but did not complete\n' "$(stamp)" > "$STATUS"
fi

# ---- 1. Is this the binary we were promised? ---------------------------------------------------
ACTUAL_SHA=$(sha256sum "$NEW_BIN" | cut -d' ' -f1)
[ "$ACTUAL_SHA" = "$EXPECTED_SHA" ] \
  || die "sha256 mismatch - got $ACTUAL_SHA, expected $EXPECTED_SHA. Refusing to install."
say "sha256 verified: $ACTUAL_SHA"

# ---- 2. Will it even run here? -----------------------------------------------------------------
# Checked WITHOUT executing it: a wrong architecture or a missing shared library is caught before
# the live binary is touched, rather than after the service is already down.
#
# The header bytes are read directly rather than via `file`, which is NOT installed on this box -
# proven 2026-08-04, when a file-based version of this check refused a known-good binary. A check
# that depends on an absent tool fails on everything: a gate that can never pass.
#   bytes 0-3   7f 45 4c 46   ELF magic
#   byte  4     02            64-bit
#   bytes 18-19 3e 00         e_machine = x86-64 (little-endian)
HDR=$(head -c 20 "$NEW_BIN" | od -An -tx1 | tr -d ' \n')
case "$HDR" in
  7f454c4602*) : ;;
  *) die "not a 64-bit ELF executable (header: $(echo "$HDR" | cut -c1-12)...)" ;;
esac
[ "$(echo "$HDR" | cut -c37-40)" = "3e00" ] || die "ELF but not x86-64 (e_machine bytes: $(echo "$HDR" | cut -c37-40))"
MISSING=$(ldd "$NEW_BIN" 2>/dev/null | grep 'not found' || true)
[ -z "$MISSING" ] || die "missing shared libraries on this host:
$MISSING"
say "binary is x86-64 ELF and every shared library resolves"

# Validate-only mode: everything above ran (sha, ELF header, shared libraries) and nothing below
# will. This is how a binary is proven deployable on THIS box without deploying it - and what lets
# both the refusal paths and the accept path be tested against production safely.
if [ "$CHECK_ONLY" = "1" ]; then
  say "CHECK-ONLY: deployable on this host (sha verified, ELF x86-64, libraries resolve)"
  exit 0
fi

# ---- 3. Prove and keep the old one ---------------------------------------------------------------
PREVIOUS_KIND=""
PREVIOUS_COMMIT=""
PREVIOUS_SHA=""
[ "$LEGACY_BOOTSTRAP" -eq 0 ] || [ -f "$LIVE" ] \
  || die "legacy-unidentified bootstrap requires an existing live backend binary to preserve"
if [ -f "$LIVE" ]; then
  PREVIOUS_BODY=$(curl -fsS --max-time 5 "$HEALTH" 2>/dev/null) \
    || die "the existing backend is not answering; refusing to layer a deploy onto an outage"
  PREVIOUS_VERDICT=$(printf '%s' "$PREVIOUS_BODY" | status_verdict "")
  [ "$PREVIOUS_VERDICT" = "OK" ] \
    || die "the existing backend is not healthy: $PREVIOUS_VERDICT"
  PREVIOUS_COMMIT=$(printf '%s' "$PREVIOUS_BODY" | status_identity)
  if [ -n "$PREVIOUS_COMMIT" ]; then
    [ "$LEGACY_BOOTSTRAP" -eq 0 ] \
      || die "legacy-unidentified bootstrap refused because the existing backend publishes commit '$PREVIOUS_COMMIT'; use the normal exact-commit path"
    PREVIOUS_KIND=commit
  else
    [ "$LEGACY_BOOTSTRAP" -eq 1 ] \
      || die "the existing backend names no usable full or legacy commit identity; the only allowed recovery is the explicit --bootstrap-legacy-unidentified path"
    ANONYMOUS_VERDICT=$(printf '%s' "$PREVIOUS_BODY" | status_anonymous_verdict)
    [ "$ANONYMOUS_VERDICT" = "OK" ] \
      || die "legacy-unidentified bootstrap refused: $ANONYMOUS_VERDICT"
    PREVIOUS_KIND=legacy
  fi

  LIVE_BEFORE_SHA=$(sha256sum "$LIVE" | cut -d' ' -f1) \
    || die "could not hash the existing live binary"
  case "$LIVE_BEFORE_SHA" in *[!0-9a-f]*|'') die "existing live binary has no valid sha256" ;; esac
  [ "${#LIVE_BEFORE_SHA}" -eq 64 ] || die "existing live binary sha256 has an invalid length"

  # A coordinated rollback may have already published this exact legacy identity. Accepting that
  # state makes a retry safe, while any other metadata on an anonymous process is contradictory.
  if [ "$PREVIOUS_KIND" = "legacy" ] && [ -f "$LIVE_META" ]; then
    LEGACY_META_IDENTITY=$(sed -n 's/^identity=//p' "$LIVE_META")
    LEGACY_META_SHA=$(sed -n 's/^sha256=//p' "$LIVE_META")
    [ "$(grep -c '^identity=' "$LIVE_META" 2>/dev/null)" -eq 1 ] \
      && [ "$(grep -c '^sha256=' "$LIVE_META" 2>/dev/null)" -eq 1 ] \
      && [ "$(grep -c '^commit=' "$LIVE_META" 2>/dev/null)" -eq 0 ] \
      && [ "$LEGACY_META_IDENTITY" = "$LEGACY_IDENTITY" ] \
      && [ "$LEGACY_META_SHA" = "$LIVE_BEFORE_SHA" ] \
      || die "legacy-unidentified bootstrap refused because existing live metadata does not match the exact live binary"
  fi

  cp -a "$LIVE" "${PREV}.incoming" || die "could not back up the live binary"
  PREVIOUS_SHA=$(sha256sum "${PREV}.incoming" | cut -d' ' -f1) \
    || die "could not hash the previous binary snapshot"
  [ "$PREVIOUS_SHA" = "$LIVE_BEFORE_SHA" ] \
    || die "previous binary snapshot sha256 changed during copy"
  mv -f "${PREV}.incoming" "$PREV" || die "could not publish the previous binary snapshot"
  if [ "$PREVIOUS_KIND" = "commit" ]; then
    write_binary_meta "$PREV_META" "$PREVIOUS_COMMIT" "$PREVIOUS_SHA" \
      || die "could not publish previous binary metadata"
    say "previous binary saved to $PREV (commit $PREVIOUS_COMMIT sha256 $PREVIOUS_SHA)"
  else
    write_legacy_meta "$PREV_META" "$PREVIOUS_SHA" \
      || die "could not publish legacy previous-binary metadata"
    say "legacy-unidentified bootstrap armed: exact previous binary saved to $PREV (sha256 $PREVIOUS_SHA); no git commit was invented"
  fi
fi

# ---- 4. Install atomically ----------------------------------------------------------------------
# Copy beside the target then rename: a rename within one filesystem is atomic, so there is no
# instant where the path holds a half-written file.
if [ -n "$PREVIOUS_KIND" ]; then
  transaction_arm "$PREVIOUS_KIND" "$PREVIOUS_COMMIT" "$PREVIOUS_SHA" 1
else
  transaction_arm "" "" "" 0
fi
install -m 755 -o root -g root "$NEW_BIN" "${LIVE}.incoming" || die "could not stage the new binary"
mv -f "${LIVE}.incoming" "$LIVE" || die "could not swap in the new binary"
say "installed"
transaction_fault_point install_after_swap

# ---- 5. Restart and demand evidence it is healthy -----------------------------------------------
rollback() {
  say "ROLLING BACK to the previous binary"
  restore_migration_26_checksum
  if [ -f "$PREV" ]; then
    if ! install -m 755 -o root -g root "$PREV" "$LIVE"; then
      say "ROLLBACK RESTORE FAILED - the previous binary could not be installed; manual intervention required"
      printf 'FAIL %s rollback restore failed - MANUAL INTERVENTION\n' "$(stamp)" > "$STATUS"
      exit 1
    fi
    if ! systemctl restart "$SERVICE"; then
      say "ROLLBACK RESTART FAILED - the previous binary could not be restarted; manual intervention required"
      printf 'FAIL %s rollback restart failed - MANUAL INTERVENTION\n' "$(stamp)" > "$STATUS"
      exit 1
    fi

    rollback_healthy=0
    ROLLBACK_VERDICT="REFUSE rollback health was never observed"
    for i in $(seq 1 "$HEALTH_TRIES"); do
      sleep "$HEALTH_GAP"
      ROLLBACK_BODY=$(curl -fsS --max-time 5 "$HEALTH" 2>/dev/null) || continue
      ROLLBACK_VERDICT=$(printf '%s' "$ROLLBACK_BODY" | release_verdict \
        "$PREVIOUS_KIND" "$PREVIOUS_COMMIT" "$PREVIOUS_SHA" "$LIVE")
      [ "$ROLLBACK_VERDICT" = "OK" ] || continue
      rollback_healthy=1
      break
    done
    if [ "$rollback_healthy" -eq 1 ]; then
      if [ "$PREVIOUS_KIND" = "commit" ]; then
        say "rollback succeeded - service healthy on previous commit $PREVIOUS_COMMIT"
        printf 'FAIL %s new binary unhealthy; ROLLED BACK to previous commit=%s, service healthy\n' \
          "$(stamp)" "$PREVIOUS_COMMIT" > "$STATUS"
      else
        say "rollback succeeded - exact legacy-unidentified binary and full mainnet health verified"
        printf 'FAIL %s new binary unhealthy; ROLLED BACK to identity=%s sha256=%s, service healthy\n' \
          "$(stamp)" "$LEGACY_IDENTITY" "$PREVIOUS_SHA" > "$STATUS"
      fi
    else
      say "ROLLBACK ALSO UNHEALTHY - manual intervention required: $ROLLBACK_VERDICT"
      printf 'FAIL %s new binary unhealthy AND rollback unhealthy - MANUAL INTERVENTION\n' "$(stamp)" > "$STATUS"
    fi
    # The intended rollback has restored the transaction's exact binary and the live metadata was
    # never committed. Do not let the EXIT guard repeat a completed recovery.
    transaction_clear
  else
    # There is nothing to roll back TO (a first-ever install). This is the worst state this script
    # can end in, and it must sound like it: the service did not come up, the unproven binary is
    # still at $LIVE, and nothing here can improve that. The earlier version of this branch said
    # only "no previous binary to restore", which reads like a shrug while the money daemon is
    # down - proven in a sandbox drill of this exact path.
    printf 'FAIL %s new binary unhealthy and no previous binary to restore - MANUAL INTERVENTION\n' "$(stamp)" > "$STATUS"
    say "FAIL: no previous binary at $PREV - nothing to roll back to"
    say "FAIL: the service is NOT healthy; the transaction guard will remove the unproven binary and stop the service"
    say "FAIL: MANUAL INTERVENTION required before any first deployment is retried"
  fi
  exit 1
}

snapshot_migration_26_checksum
systemctl restart "$SERVICE" || rollback
say "restarted, waiting for health"
transaction_fault_point install_after_restart

healthy=0
for i in $(seq 1 "$HEALTH_TRIES"); do
  sleep "$HEALTH_GAP"
  BODY=$(curl -fsS --max-time 5 "$HEALTH" 2>/dev/null) || continue
  VERDICT=$(printf '%s' "$BODY" | status_verdict "$EXPECTED_COMMIT")
  if [ "$VERDICT" != "OK" ]; then
    say "serving, but ${VERDICT#REFUSE } (try $i)"
    continue
  fi
  healthy=1
  say "healthy after $((i * HEALTH_GAP))s"
  break
done

[ "$healthy" -eq 1 ] || { say "did not become healthy within $((HEALTH_TRIES * HEALTH_GAP))s"; rollback; }

# ---- 6. Report ----------------------------------------------------------------------------------
RUNNING=$(printf '%s' "$BODY" | status_identity)
[ -n "$RUNNING" ] || { say "healthy response names no usable commit identity"; rollback; }
if ! write_binary_meta "$LIVE_META" "$RUNNING" "$ACTUAL_SHA"; then
  say "could not publish live binary identity metadata"
  rollback
fi
discard_migration_26_checksum_snapshot
printf 'PASS %s commit=%s sha256=%s\n' "$(stamp)" "${RUNNING:-unknown}" "$ACTUAL_SHA" > "$STATUS"
say "DEPLOY OK - running commit ${RUNNING:-unknown}"
say "mainnet health verified: connected, unstalled, behind_daa=0"
TXN_SUCCESS=1
exit 0
