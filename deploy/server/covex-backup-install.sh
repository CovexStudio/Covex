#!/usr/bin/env bash
# Install the complete Covex backup pipeline as one fail-closed transaction.
#
# No timer is left enabled while new bytes are being installed or proved. The installed scripts
# must create a NEW database generation, add deterministic Studio hashes where an older complete
# generation predates that sidecar, encrypt every part, restore it, and then push + re-download it
# from the offsite repository before the timers are enabled. A failed transition restores every
# prior script/unit byte and every timer's previous enabled/running state. Backup generations made
# during the proof are deliberately retained: they are evidence and may be the only fresh copy.
set -Eeuo pipefail

HERE=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cd "$HERE"

TEST_MODE=${COVEX_BACKUP_INSTALL_TEST_MODE:-0}
if [ "$TEST_MODE" != 1 ]; then
  [ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
fi

scripts=(covex-backup.sh covex-backup-encrypt.sh covex-offsite.sh covex-restore-drill.sh)
units=(
  covex-backup.service covex-backup.timer
  covex-backup-encrypt.service covex-backup-encrypt.timer
  covex-offsite.service covex-offsite.timer
  covex-restore-drill.service covex-restore-drill.timer
)
services=(covex-backup.service covex-backup-encrypt.service covex-offsite.service covex-restore-drill.service)
timers=(covex-backup.timer covex-backup-encrypt.timer covex-offsite.timer covex-restore-drill.timer)

# Overrides exist only for the hermetic self-test. The production services intentionally use the
# defaults below, so proving a different path here would say nothing about the scheduled jobs.
if [ "$TEST_MODE" = 1 ]; then
  SBIN_DIR=${COVEX_BACKUP_INSTALL_SBIN_DIR:?test SBIN_DIR is required}
  UNIT_DIR=${COVEX_BACKUP_INSTALL_UNIT_DIR:?test UNIT_DIR is required}
  BACKUP_ROOT=${COVEX_BACKUP_INSTALL_BACKUP_ROOT:?test BACKUP_ROOT is required}
  RECIPIENT=${COVEX_BACKUP_INSTALL_RECIPIENT:?test recipient is required}
  AGE_BIN=${COVEX_BACKUP_INSTALL_AGE_BIN:?test age binary is required}
  OFFSITE_KEY=${COVEX_BACKUP_INSTALL_OFFSITE_KEY:?test offsite key is required}
  OFFSITE_REPO=${COVEX_BACKUP_INSTALL_OFFSITE_REPO:?test offsite repository is required}
  OFFSITE_WORK=${COVEX_BACKUP_INSTALL_OFFSITE_WORK:?test offsite work dir is required}
  BACKUP_LOCK=${COVEX_BACKUP_INSTALL_BACKUP_LOCK:?test backup lock is required}
  OFFSITE_LOCK=${COVEX_BACKUP_INSTALL_OFFSITE_LOCK:?test offsite lock is required}
  EXPECT_UID=${COVEX_BACKUP_INSTALL_EXPECT_UID:-$(id -u)}
else
  SBIN_DIR=/usr/local/sbin
  UNIT_DIR=/etc/systemd/system
  BACKUP_ROOT=/var/backups/covex
  RECIPIENT=/etc/covex/backup-recipient.pub
  AGE_BIN=age
  OFFSITE_KEY=/root/.ssh/covex_offsite_ed25519
  OFFSITE_REPO=git@github.com:CovexStudio/covex-backups.git
  OFFSITE_WORK=/var/lib/covex-offsite
  BACKUP_LOCK=/var/lock/covex-backup.lock
  OFFSITE_LOCK=/var/lock/covex-offsite.lock
  EXPECT_UID=0
fi
SYSTEMCTL=${COVEX_BACKUP_INSTALL_SYSTEMCTL:-systemctl}
UIS_COMPANION_CUTOFF=20260904T000000Z

die() { echo "REFUSING BACKUP INSTALL: $*" >&2; exit 1; }
require_command() { command -v "$1" >/dev/null 2>&1 || die "required command '$1' is missing"; }

for cmd in "$SYSTEMCTL" "$AGE_BIN" git ssh sha256sum cmp find stat install mv cp flock \
  mktemp grep head sort awk comm wc tr chmod readlink dirname basename date sleep; do
  require_command "$cmd"
done
for file in "${scripts[@]}"; do
  [ -f "$file" ] || die "source script $file is missing"
  bash -n "$file" || die "source script $file has invalid shell syntax"
done
for file in "${units[@]}"; do [ -f "$file" ] || die "source unit $file is missing"; done

# These are fast, hermetic tests of the data-generation and encryption invariants. They run before
# any timer or installed file is touched.
[ -f ./covex-backup.selftest.sh ] || die "covex-backup.selftest.sh is missing"
[ -f ./covex-backup-encrypt.selftest.sh ] || die "covex-backup-encrypt.selftest.sh is missing"
bash ./covex-backup.selftest.sh
bash ./covex-backup-encrypt.selftest.sh

[ -d "$SBIN_DIR" ] || die "script target directory $SBIN_DIR does not exist"
[ -d "$UNIT_DIR" ] || die "unit target directory $UNIT_DIR does not exist"
mkdir -p -- "$BACKUP_ROOT"
[ -d "$BACKUP_ROOT" ] && [ -w "$BACKUP_ROOT" ] || die "$BACKUP_ROOT is not writable"

owner_uid() { stat -c %u -- "$1" 2>/dev/null || echo missing; }
[ -f "$RECIPIENT" ] && [ -s "$RECIPIENT" ] || die "age recipient $RECIPIENT is missing or empty"
[ "$(owner_uid "$RECIPIENT")" = "$EXPECT_UID" ] || die "age recipient must be owned by uid $EXPECT_UID"
if find "$RECIPIENT" -maxdepth 0 -perm /022 -print -quit | grep -q .; then
  die "age recipient $RECIPIENT is group/world-writable"
fi
[ -f "$OFFSITE_KEY" ] && [ -s "$OFFSITE_KEY" ] || die "offsite SSH key $OFFSITE_KEY is missing or empty"
[ "$(owner_uid "$OFFSITE_KEY")" = "$EXPECT_UID" ] || die "offsite SSH key must be owned by uid $EXPECT_UID"
[ "$(stat -c %a -- "$OFFSITE_KEY")" = 600 ] || die "offsite SSH key must have mode 600"

# Parse and use the public recipient before changing anything. The private age identity must never
# be installed on this host.
PREFLIGHT_TMP=$(mktemp -d "${TMPDIR:-/tmp}/covex-backup-preflight.XXXXXX")
trap 'rm -rf -- "$PREFLIGHT_TMP"' EXIT
printf 'covex backup installer recipient probe\n' > "$PREFLIGHT_TMP/plain"
if ! "$AGE_BIN" -R "$RECIPIENT" -o "$PREFLIGHT_TMP/plain.age" "$PREFLIGHT_TMP/plain" >/dev/null 2>&1; then
  die "age rejected $RECIPIENT"
fi
[ "$(head -c 21 "$PREFLIGHT_TMP/plain.age" 2>/dev/null)" = 'age-encryption.org/v1' ] \
  || die "age recipient probe did not produce age ciphertext"

export GIT_SSH_COMMAND="ssh -i $OFFSITE_KEY -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o BatchMode=yes"
export GIT_TERMINAL_PROMPT=0
git ls-remote "$OFFSITE_REPO" >/dev/null 2>&1 \
  || die "offsite repository is not reachable with the repository-scoped SSH key"
"$SYSTEMCTL" cat covex-alert@.service >/dev/null 2>&1 \
  || die "covex-alert@.service is not installed; backup failures would be silent"

service_is_busy() {
  local state
  state=$("$SYSTEMCTL" is-active "$1" 2>/dev/null || true)
  case "$state" in active|activating|reloading|deactivating) return 0 ;; *) return 1 ;; esac
}
for service in "${services[@]}"; do
  service_is_busy "$service" && die "$service is currently active; wait for the oneshot to finish"
done

rm -rf -- "$PREFLIGHT_TMP"
trap - EXIT

TXN=$(mktemp -d "${TMPDIR:-/tmp}/covex-backup-install.XXXXXX")
declare -A prior_exists prior_snapshot prior_enabled prior_active
staged_paths=()
transition_started=0
committed=0
rollback_running=0

target_for_source() {
  local source=$1
  case "$source" in
    *.sh) printf '%s/%s\n' "$SBIN_DIR" "$source" ;;
    *)    printf '%s/%s\n' "$UNIT_DIR" "$source" ;;
  esac
}

verify_saved_target() {
  local target=$1 snapshot=${prior_snapshot[$1]:-}
  if [ "${prior_exists[$target]:-0}" = 0 ]; then
    [ ! -e "$target" ] && [ ! -L "$target" ]
  elif [ -L "$snapshot" ]; then
    [ -L "$target" ] && [ "$(readlink -- "$target")" = "$(readlink -- "$snapshot")" ]
  else
    [ -f "$target" ] && cmp -s -- "$snapshot" "$target"
  fi
}

enabled_state() { "$SYSTEMCTL" is-enabled "$1" 2>/dev/null || true; }
active_bool() {
  local state
  state=$("$SYSTEMCTL" is-active "$1" 2>/dev/null || true)
  [ "$state" = active ] && printf 'active\n' || printf 'inactive\n'
}

restore_timer_state() {
  local timer=$1 wanted_enabled=${prior_enabled[$1]} wanted_active=${prior_active[$1]}
  "$SYSTEMCTL" stop "$timer" >/dev/null 2>&1 || true
  "$SYSTEMCTL" unmask "$timer" >/dev/null 2>&1 || true
  case "$wanted_enabled" in
    enabled)         "$SYSTEMCTL" enable "$timer" >/dev/null 2>&1 ;;
    enabled-runtime) "$SYSTEMCTL" enable --runtime "$timer" >/dev/null 2>&1 ;;
    disabled)        "$SYSTEMCTL" disable "$timer" >/dev/null 2>&1 ;;
    masked)          "$SYSTEMCTL" mask "$timer" >/dev/null 2>&1 ;;
    masked-runtime)  "$SYSTEMCTL" mask --runtime "$timer" >/dev/null 2>&1 ;;
    not-found)       : ;;
    *) echo "ROLLBACK ERROR: unsupported saved enabled state '$wanted_enabled' for $timer" >&2; return 1 ;;
  esac
  if [ "$wanted_active" = active ]; then
    "$SYSTEMCTL" start "$timer" >/dev/null 2>&1
  else
    "$SYSTEMCTL" stop "$timer" >/dev/null 2>&1 || true
  fi
}

rollback() {
  [ "$rollback_running" = 0 ] || return 1
  rollback_running=1
  local failed=0 target source snapshot stage timer now_enabled
  echo "backup installer failed; restoring prior files and timer state" >&2
  "$SYSTEMCTL" disable --now "${timers[@]}" >/dev/null 2>&1 || failed=1

  for source in "${scripts[@]}" "${units[@]}"; do
    target=$(target_for_source "$source")
    if [ "${prior_exists[$target]:-0}" = 1 ]; then
      snapshot=${prior_snapshot[$target]}
      stage="$(dirname -- "$target")/.covex-rollback.$(basename -- "$target").$$"
      rm -f -- "$stage"
      if cp -a -- "$snapshot" "$stage" && mv -fT -- "$stage" "$target"; then :; else failed=1; fi
    else
      rm -f -- "$target" || failed=1
    fi
  done
  "$SYSTEMCTL" daemon-reload >/dev/null 2>&1 || failed=1
  for timer in "${timers[@]}"; do restore_timer_state "$timer" || failed=1; done

  for source in "${scripts[@]}" "${units[@]}"; do
    target=$(target_for_source "$source")
    verify_saved_target "$target" || { echo "ROLLBACK ERROR: byte verification failed for $target" >&2; failed=1; }
  done
  for timer in "${timers[@]}"; do
    now_enabled=$(enabled_state "$timer")
    [ "$now_enabled" = "${prior_enabled[$timer]}" ] \
      || { echo "ROLLBACK ERROR: $timer enabled state is '$now_enabled', wanted '${prior_enabled[$timer]}'" >&2; failed=1; }
    [ "$(active_bool "$timer")" = "${prior_active[$timer]}" ] \
      || { echo "ROLLBACK ERROR: $timer active state was not restored" >&2; failed=1; }
  done
  [ "$failed" = 0 ] && echo "prior backup installation restored byte-for-byte; prior timer state restored" >&2
  return "$failed"
}

finish() {
  local rc=$?
  trap - EXIT INT TERM
  if [ "$transition_started" = 1 ] && [ "$committed" != 1 ]; then
    rollback || rc=1
  fi
  local path
  for path in "${staged_paths[@]}"; do rm -f -- "$path"; done
  rm -rf -- "$TXN"
  exit "$rc"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Snapshot every destination and every timer state before the first state change.
index=0
for source in "${scripts[@]}" "${units[@]}"; do
  target=$(target_for_source "$source")
  if [ -e "$target" ] || [ -L "$target" ]; then
    [ -f "$target" ] || [ -L "$target" ] || die "refusing to replace non-file target $target"
    snapshot="$TXN/prior.$index"
    cp -a -- "$target" "$snapshot"
    prior_exists["$target"]=1
    prior_snapshot["$target"]=$snapshot
  else
    prior_exists["$target"]=0
    prior_snapshot["$target"]=""
  fi
  index=$((index + 1))
done
for timer in "${timers[@]}"; do
  state=$(enabled_state "$timer")
  case "$state" in enabled|enabled-runtime|disabled|masked|masked-runtime|not-found) : ;;
    *) die "cannot guarantee rollback of unsupported $timer enabled state '$state'" ;;
  esac
  prior_enabled["$timer"]=$state
  prior_active["$timer"]=$(active_bool "$timer")
done

transition_started=1
"$SYSTEMCTL" disable --now "${timers[@]}" >/dev/null
for timer in "${timers[@]}"; do
  [ "$(active_bool "$timer")" = inactive ] || die "$timer did not stop for the install transition"
  [ "$(enabled_state "$timer")" = disabled ] || die "$timer did not disable for the install transition"
done
for service in "${services[@]}"; do
  service_is_busy "$service" && die "$service became active while timers were stopping"
done

# Stage every source beside its destination. Only after every staged byte matches do we replace a
# live path. Each final rename is atomic on the target filesystem.
for source in "${scripts[@]}" "${units[@]}"; do
  target=$(target_for_source "$source")
  stage="$(dirname -- "$target")/.${source}.new.$$"
  mode=0644
  case "$source" in *.sh) mode=0700 ;; esac
  if [ "$TEST_MODE" = 1 ]; then
    install -m "$mode" -- "$source" "$stage"
  else
    install -o root -g root -m "$mode" -- "$source" "$stage"
  fi
  cmp -s -- "$source" "$stage" || die "staged bytes differ for $source"
  staged_paths+=("$stage")
done
for source in "${scripts[@]}" "${units[@]}"; do
  target=$(target_for_source "$source")
  stage="$(dirname -- "$target")/.${source}.new.$$"
  mv -fT -- "$stage" "$target"
done
staged_paths=()
"$SYSTEMCTL" daemon-reload

for source in "${scripts[@]}" "${units[@]}"; do
  target=$(target_for_source "$source")
  cmp -s -- "$source" "$target" || die "installed bytes differ for $source"
done
for service in "${services[@]}"; do
  on_failure=$("$SYSTEMCTL" show -p OnFailure --value "$service" 2>/dev/null || true)
  case "$on_failure" in *covex-alert@*) : ;;
    *) die "$service has no effective covex-alert@ OnFailure unit" ;;
  esac
done

assert_quiescent() {
  local timer service
  for timer in "${timers[@]}"; do
    [ "$(enabled_state "$timer")" = disabled ] || die "$timer became enabled before all backup proofs passed"
    [ "$(active_bool "$timer")" = inactive ] || die "$timer became active before all backup proofs passed"
  done
  for service in "${services[@]}"; do
    service_is_busy "$service" && die "$service is active during the serialized install proof"
  done
  return 0
}

require_fresh_pass() {
  local status=$1 started=$2 label=$3 marker=${4:-}
  [ -s "$status" ] || die "$label did not write $status"
  [ "$(stat -c %Y -- "$status")" -ge "$started" ] || die "$label left a stale status file"
  grep -q '^PASS ' "$status" || die "$label did not record PASS"
  [ -z "$marker" ] || grep -q -- "$marker" "$status" || die "$label PASS lacks proof marker '$marker'"
}

assert_quiescent
# The backup script names a generation with second precision. Reserve a clear three-second window
# before starting it so a manual install at the exact timestamp of an existing generation cannot
# overwrite that generation and then fail the "NEW" proof. STAMP is assigned at script startup,
# before any database I/O.
stamp_window_clear=0
for attempt in 1 2 3 4 5; do
  stamp_window_clear=1
  for offset in 0 1 2; do
    candidate=$(date -u -d "+${offset} seconds" +%Y%m%dT%H%M%SZ)
    if [ -e "$BACKUP_ROOT/covex_app_${candidate}.dump" ]; then stamp_window_clear=0; break; fi
  done
  [ "$stamp_window_clear" = 1 ] && break
  sleep 3
done
[ "$stamp_window_clear" = 1 ] || die "could not find a collision-free timestamp for a NEW backup generation"
find "$BACKUP_ROOT" -maxdepth 1 -type f -name 'covex_app_*.dump' -printf '%f\n' | sort > "$TXN/app.before"
started=$(date -u +%s)
BACKUP_ROOT="$BACKUP_ROOT" COVEX_BACKUP_LOCK_FILE="$BACKUP_LOCK" "$SBIN_DIR/covex-backup.sh"
require_fresh_pass "$BACKUP_ROOT/last-backup.txt" "$started" "new backup"
find "$BACKUP_ROOT" -maxdepth 1 -type f -name 'covex_app_*.dump' -printf '%f\n' | sort > "$TXN/app.after"
comm -13 "$TXN/app.before" "$TXN/app.after" > "$TXN/app.new"
[ "$(wc -l < "$TXN/app.new")" -eq 1 ] || die "backup proof did not publish exactly one NEW covex_app generation"
new_app=$(cat "$TXN/app.new")
new_prefix="$BACKUP_ROOT/${new_app%.dump}"
for suffix in dump rows uis.csv uis.count uis.sha256; do
  [ -s "$new_prefix.$suffix" ] || die "new backup generation is missing $new_prefix.$suffix"
done

# Backfill only the content hash sidecar introduced at the fixed cutover. The digest is derived
# from the exact immutable CSV bytes. Existing hashes are verified and never rewritten; incomplete
# generations fail instead of being relabelled as complete.
backfilled=0
while IFS= read -r app_dump; do
  [ -n "$app_dump" ] || continue
  app_name=$(basename -- "$app_dump")
  stamp=${app_name#covex_app_}; stamp=${stamp%.dump}
  case "$stamp" in
    [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z) : ;;
    *) die "cannot grade Studio companions for timestamp-less dump $app_name" ;;
  esac
  [[ "$stamp" < "$UIS_COMPANION_CUTOFF" ]] && continue
  prefix=${app_dump%.dump}
  for suffix in rows uis.csv uis.count; do
    [ -s "$prefix.$suffix" ] || die "post-cutoff generation $stamp is missing $suffix"
  done
  digest=$(sha256sum -- "$prefix.uis.csv" | awk '{print $1}')
  if [ -e "$prefix.uis.sha256" ]; then
    saved=$(tr -d '\r\n' < "$prefix.uis.sha256")
    [ "$saved" = "$digest" ] || die "Studio hash mismatch in existing $prefix.uis.sha256"
  else
    hash_stage="$prefix.uis.sha256.new.$$"
    ( umask 077; printf '%s\n' "$digest" > "$hash_stage" )
    chmod 600 "$hash_stage"
    mv -f -- "$hash_stage" "$prefix.uis.sha256"
    backfilled=$((backfilled + 1))
  fi
done < <(find "$BACKUP_ROOT" -maxdepth 1 -type f -name 'covex_app_*.dump' -print | sort)
echo "Studio hash sidecars verified; deterministic backfills created: $backfilled"

assert_quiescent
started=$(date -u +%s)
BACKUP_ROOT="$BACKUP_ROOT" COVEX_BACKUP_RECIPIENT="$RECIPIENT" COVEX_BACKUP_AGE_BIN="$AGE_BIN" \
  "$SBIN_DIR/covex-backup-encrypt.sh"
require_fresh_pass "$BACKUP_ROOT/last-encrypt.txt" "$started" "backup encryption"
for suffix in dump rows uis.csv uis.count uis.sha256; do
  ciphertext="$new_prefix.$suffix.age"
  [ -s "$ciphertext" ] || die "new backup generation is missing ciphertext $ciphertext"
  [ "$(head -c 21 "$ciphertext" 2>/dev/null)" = 'age-encryption.org/v1' ] \
    || die "$ciphertext is not age ciphertext"
done

assert_quiescent
started=$(date -u +%s)
BACKUP_ROOT="$BACKUP_ROOT" "$SBIN_DIR/covex-restore-drill.sh"
require_fresh_pass "$BACKUP_ROOT/last-restore-drill.txt" "$started" "restore drill"

assert_quiescent
started=$(date -u +%s)
COVEX_OFFSITE_SRC="$BACKUP_ROOT" COVEX_OFFSITE_WORK="$OFFSITE_WORK" \
COVEX_OFFSITE_REPO="$OFFSITE_REPO" COVEX_OFFSITE_KEY="$OFFSITE_KEY" \
COVEX_OFFSITE_STATUS="$BACKUP_ROOT/last-offsite.txt" COVEX_OFFSITE_LOCK="$OFFSITE_LOCK" \
  "$SBIN_DIR/covex-offsite.sh"
require_fresh_pass "$BACKUP_ROOT/last-offsite.txt" "$started" "offsite backup" 're-downloaded and sha256 matched'

assert_quiescent
"$SYSTEMCTL" enable --now "${timers[@]}"
for timer in "${timers[@]}"; do
  [ "$(enabled_state "$timer")" = enabled ] || die "$timer is not enabled after the complete proof"
  [ "$(active_bool "$timer")" = active ] || die "$timer is not active after the complete proof"
done
for source in "${scripts[@]}" "${units[@]}"; do
  target=$(target_for_source "$source")
  cmp -s -- "$source" "$target" || die "post-activation bytes differ for $source"
done

committed=1
echo "backup pipeline installed byte-for-byte; NEW backup, hash backfill, encryption, restore and offsite re-download passed; all four timers enabled and active"
