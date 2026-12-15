#!/usr/bin/env bash
# Hermetic transaction test for covex-backup-install.sh. No system unit, database, network, or live
# backup path is touched.
set -euo pipefail

HERE=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
INSTALLER="$HERE/covex-backup-install.sh"
TMP=$(mktemp -d)
trap 'rm -rf -- "$TMP"' EXIT

scripts=(covex-backup.sh covex-backup-encrypt.sh covex-offsite.sh covex-restore-drill.sh)
units=(
  covex-backup.service covex-backup.timer
  covex-backup-encrypt.service covex-backup-encrypt.timer
  covex-offsite.service covex-offsite.timer
  covex-restore-drill.service covex-restore-drill.timer
)
timers=(covex-backup.timer covex-backup-encrypt.timer covex-offsite.timer covex-restore-drill.timer)

fail() { echo "backup installer selftest FAIL: $*" >&2; exit 1; }
line_of() {
  local pattern=$1 file=$2
  grep -n -m1 -- "$pattern" "$file" | cut -d: -f1
}

make_fake_tools() {
  local root=$1
  mkdir -p "$root/bin"
  cat > "$root/bin/age" <<'SH'
#!/usr/bin/env bash
set -eu
out=""; input=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -R) shift 2 ;;
    -o) out=$2; shift 2 ;;
    *) input=$1; shift ;;
  esac
done
[ -n "$out" ] && [ -n "$input" ]
{ printf 'age-encryption.org/v1\n'; cat "$input"; } > "$out"
SH
  cat > "$root/bin/git" <<'SH'
#!/usr/bin/env bash
set -eu
printf 'git:%s\n' "$*" >> "$MOCK_LOG"
case "${1:-}" in
  ls-remote) printf '%040d\tHEAD\n' 1 ;;
  *) exit 2 ;;
esac
SH
  cat > "$root/bin/ssh" <<'SH'
#!/usr/bin/env bash
exit 0
SH
  cat > "$root/bin/systemctl" <<'SH'
#!/usr/bin/env bash
set -u
cmd=${1:-}; [ "$#" -gt 0 ] && shift
printf 'systemctl:%s:%s\n' "$cmd" "$*" >> "$MOCK_LOG"
state_file() { printf '%s/%s.%s\n' "$MOCK_STATE" "$1" "$2"; }
get_state() {
  local file; file=$(state_file "$1" "$2")
  if [ -s "$file" ]; then cat "$file"; else printf '%s\n' "$3"; fi
}
set_state() { printf '%s\n' "$3" > "$(state_file "$1" "$2")"; }

case "$cmd" in
  cat)
    [ "${MOCK_ALERT_MISSING:-0}" != 1 ] && [ "${1:-}" = covex-alert@.service ]
    ;;
  is-enabled)
    value=$(get_state "$1" enabled disabled); printf '%s\n' "$value"
    [ "$value" = enabled ] || [ "$value" = enabled-runtime ] || [ "$value" = masked ] || [ "$value" = masked-runtime ]
    ;;
  is-active)
    value=$(get_state "$1" active inactive); printf '%s\n' "$value"; [ "$value" = active ]
    ;;
  show)
    # The installer asks only for the effective OnFailure property.
    unit=${*: -1}; printf 'covex-alert@%s.service\n' "$unit"
    ;;
  daemon-reload) : ;;
  disable)
    now=0; [ "${1:-}" = --now ] && { now=1; shift; }
    for unit in "$@"; do set_state "$unit" enabled disabled; [ "$now" = 1 ] && set_state "$unit" active inactive; done
    ;;
  enable)
    now=0; runtime=0
    while [ "$#" -gt 0 ]; do
      case "$1" in --now) now=1; shift ;; --runtime) runtime=1; shift ;; *) break ;; esac
    done
    for unit in "$@"; do
      if [ "$now" = 1 ] && [ -n "${MOCK_FAIL_ENABLE_TIMER:-}" ] && [ "$unit" = "$MOCK_FAIL_ENABLE_TIMER" ]; then
        exit 47
      fi
      [ "$runtime" = 1 ] && set_state "$unit" enabled enabled-runtime || set_state "$unit" enabled enabled
      [ "$now" = 1 ] && set_state "$unit" active active
    done
    ;;
  stop) for unit in "$@"; do set_state "$unit" active inactive; done ;;
  start) for unit in "$@"; do set_state "$unit" active active; done ;;
  unmask)
    for unit in "$@"; do
      value=$(get_state "$unit" enabled disabled)
      case "$value" in masked|masked-runtime) set_state "$unit" enabled disabled ;; esac
    done
    ;;
  mask)
    runtime=0; [ "${1:-}" = --runtime ] && { runtime=1; shift; }
    for unit in "$@"; do [ "$runtime" = 1 ] && set_state "$unit" enabled masked-runtime || set_state "$unit" enabled masked; done
    ;;
  *) echo "unexpected systemctl command: $cmd $*" >&2; exit 90 ;;
esac
SH
  chmod +x "$root/bin/age" "$root/bin/git" "$root/bin/ssh" "$root/bin/systemctl"
}

make_sources() {
  local root=$1
  mkdir -p "$root/src"
  cp "$INSTALLER" "$root/src/covex-backup-install.sh"
  cat > "$root/src/covex-backup.selftest.sh" <<'SH'
#!/usr/bin/env bash
exit 0
SH
  cat > "$root/src/covex-backup-encrypt.selftest.sh" <<'SH'
#!/usr/bin/env bash
exit 0
SH
  cat > "$root/src/covex-backup.sh" <<'SH'
#!/usr/bin/env bash
set -eu
printf 'proof:backup\n' >> "$MOCK_LOG"
[ "${MOCK_FAIL_PROOF:-}" != backup ] || exit 31
stamp=$(date -u +%Y%m%dT%H%M%SZ)
prefix="$BACKUP_ROOT/covex_app_${stamp}"
printf 'new dump\n' > "$prefix.dump"
printf '7 7\n' > "$prefix.rows"
printf 'covenant_id,ui_html\nnew,<main>new</main>\n' > "$prefix.uis.csv"
printf '1 1\n' > "$prefix.uis.count"
sha256sum "$prefix.uis.csv" | awk '{print $1}' > "$prefix.uis.sha256"
printf 'PASS now %s.dump 9 bytes\n' "$(basename "$prefix")" > "$BACKUP_ROOT/last-backup.txt"
SH
  cat > "$root/src/covex-backup-encrypt.sh" <<'SH'
#!/usr/bin/env bash
set -eu
printf 'proof:encrypt\n' >> "$MOCK_LOG"
[ "${MOCK_FAIL_PROOF:-}" != encrypt ] || exit 32
find "$BACKUP_ROOT" -maxdepth 1 -type f \( -name '*.dump' -o -name '*.rows' -o -name '*.uis.csv' -o -name '*.uis.count' -o -name '*.uis.sha256' \) | while IFS= read -r file; do
  { printf 'age-encryption.org/v1\n'; cat "$file"; } > "$file.age"
done
printf 'PASS now encrypted and exact\n' > "$BACKUP_ROOT/last-encrypt.txt"
SH
  cat > "$root/src/covex-restore-drill.sh" <<'SH'
#!/usr/bin/env bash
set -eu
printf 'proof:restore\n' >> "$MOCK_LOG"
if [ "${MOCK_FAIL_PROOF:-}" = restore ]; then printf 'FAIL restore\n' > "$BACKUP_ROOT/last-restore-drill.txt"; exit 33; fi
printf 'PASS now restore exact\n' > "$BACKUP_ROOT/last-restore-drill.txt"
SH
  cat > "$root/src/covex-offsite.sh" <<'SH'
#!/usr/bin/env bash
set -eu
printf 'proof:offsite\n' >> "$MOCK_LOG"
if [ "${MOCK_FAIL_PROOF:-}" = offsite ]; then printf 'FAIL offsite\n' > "$COVEX_OFFSITE_STATUS"; exit 34; fi
printf 'PASS now all re-downloaded and sha256 matched\n' > "$COVEX_OFFSITE_STATUS"
SH
  chmod +x "$root/src"/*.sh
  local unit
  for unit in "${units[@]}"; do printf '[Unit]\nDescription=new %s\n' "$unit" > "$root/src/$unit"; done
}

make_case() {
  local name=$1
  CASE="$TMP/$name"
  mkdir -p "$CASE/sbin" "$CASE/units" "$CASE/backups" "$CASE/state" "$CASE/work"
  : > "$CASE/log"
  make_fake_tools "$CASE"
  make_sources "$CASE"
  printf 'age1installer-selftest\n' > "$CASE/recipient.pub"
  printf 'fake private key\n' > "$CASE/offsite.key"
  chmod 600 "$CASE/recipient.pub" "$CASE/offsite.key"

  local item
  for item in "${scripts[@]}"; do printf 'old script %s\n' "$item" > "$CASE/sbin/$item"; chmod 700 "$CASE/sbin/$item"; done
  for item in "${units[@]}"; do printf 'old unit %s\n' "$item" > "$CASE/units/$item"; done
  ( cd "$CASE" && find sbin units -type f -print0 | sort -z | xargs -0 sha256sum ) > "$CASE/prior.sha256"

  printf enabled > "$CASE/state/covex-backup.timer.enabled"
  printf active > "$CASE/state/covex-backup.timer.active"
  printf disabled > "$CASE/state/covex-backup-encrypt.timer.enabled"
  printf inactive > "$CASE/state/covex-backup-encrypt.timer.active"
  printf enabled > "$CASE/state/covex-offsite.timer.enabled"
  printf inactive > "$CASE/state/covex-offsite.timer.active"
  printf disabled > "$CASE/state/covex-restore-drill.timer.enabled"
  printf active > "$CASE/state/covex-restore-drill.timer.active"
  cp -a "$CASE/state" "$CASE/prior-state"

  # A complete post-cutoff generation from before hashes were introduced. The installer may add
  # exactly the digest sidecar; it must never rewrite or delete these backup bytes on rollback.
  prefix="$CASE/backups/covex_app_20260910T010203Z"
  printf 'old dump\n' > "$prefix.dump"
  printf '5 5\n' > "$prefix.rows"
  printf 'covenant_id,ui_html\nold,<main>old</main>\n' > "$prefix.uis.csv"
  printf '1 1\n' > "$prefix.uis.count"
}

run_case() {
  env \
    PATH="$CASE/bin:$PATH" \
    MOCK_LOG="$CASE/log" MOCK_STATE="$CASE/state" \
    COVEX_BACKUP_INSTALL_TEST_MODE=1 \
    COVEX_BACKUP_INSTALL_SBIN_DIR="$CASE/sbin" \
    COVEX_BACKUP_INSTALL_UNIT_DIR="$CASE/units" \
    COVEX_BACKUP_INSTALL_BACKUP_ROOT="$CASE/backups" \
    COVEX_BACKUP_INSTALL_RECIPIENT="$CASE/recipient.pub" \
    COVEX_BACKUP_INSTALL_AGE_BIN="$CASE/bin/age" \
    COVEX_BACKUP_INSTALL_OFFSITE_KEY="$CASE/offsite.key" \
    COVEX_BACKUP_INSTALL_OFFSITE_REPO=git@example.invalid:covex/backups.git \
    COVEX_BACKUP_INSTALL_OFFSITE_WORK="$CASE/work" \
    COVEX_BACKUP_INSTALL_BACKUP_LOCK="$CASE/backup.lock" \
    COVEX_BACKUP_INSTALL_OFFSITE_LOCK="$CASE/offsite.lock" \
    COVEX_BACKUP_INSTALL_EXPECT_UID="$(id -u)" \
    COVEX_BACKUP_INSTALL_SYSTEMCTL=systemctl \
    "${@}" bash "$CASE/src/covex-backup-install.sh"
}

assert_prior_files() {
  ( cd "$CASE" && sha256sum -c prior.sha256 >/dev/null ) || fail "$1 did not restore every prior file byte"
}
assert_prior_state() {
  local timer
  for timer in "${timers[@]}"; do
    [ "$(cat "$CASE/prior-state/$timer.enabled")" = "$(cat "$CASE/state/$timer.enabled")" ] \
      || fail "$1 changed $timer enabled state"
    [ "$(cat "$CASE/prior-state/$timer.active")" = "$(cat "$CASE/state/$timer.active")" ] \
      || fail "$1 changed $timer active state"
  done
}
assert_hash_backfill() {
  local prefix="$CASE/backups/covex_app_20260910T010203Z"
  [ -s "$prefix.uis.sha256" ] || fail "$1 did not retain deterministic hash backfill"
  [ "$(cat "$prefix.uis.sha256")" = "$(sha256sum "$prefix.uis.csv" | awk '{print $1}')" ] \
    || fail "$1 wrote a non-deterministic hash backfill"
}

echo '== refuses while a oneshot is active =='
make_case active-refusal
printf active > "$CASE/state/covex-backup-encrypt.service.active"
if run_case >/dev/null 2>&1; then fail 'active oneshot was accepted'; fi
grep -q 'systemctl:disable:' "$CASE/log" && fail 'active-oneshot refusal changed timer state'
assert_prior_files active-refusal

echo '== refuses missing production prerequisites before transition =='
make_case config-refusal
rm -f "$CASE/offsite.key"
if run_case >/dev/null 2>&1; then fail 'missing offsite key was accepted'; fi
grep -q 'systemctl:disable:' "$CASE/log" && fail 'configuration refusal changed timer state'
assert_prior_files config-refusal

echo '== proof failure rolls back bytes and exact prior timer state =='
make_case proof-rollback
if run_case MOCK_FAIL_PROOF=offsite >/dev/null 2>&1; then fail 'failed offsite proof was accepted'; fi
assert_prior_files proof-rollback
assert_prior_state proof-rollback
assert_hash_backfill proof-rollback
[ "$(find "$CASE/backups" -maxdepth 1 -name 'covex_app_*.dump' | wc -l)" -ge 2 ] \
  || fail 'rollback deleted the fresh generated backup'
grep -q '^proof:backup$' "$CASE/log" || fail 'backup proof did not run'
grep -q '^proof:encrypt$' "$CASE/log" || fail 'encrypt proof did not run'
grep -q '^proof:restore$' "$CASE/log" || fail 'restore proof did not run'
grep -q '^proof:offsite$' "$CASE/log" || fail 'offsite failure was not reached'
if grep -q 'systemctl:enable:--now' "$CASE/log"; then fail 'timers activated after a failed proof'; fi

echo '== partial activation failure also rolls back =='
make_case activation-rollback
if run_case MOCK_FAIL_ENABLE_TIMER=covex-backup-encrypt.timer >/dev/null 2>&1; then
  fail 'partial timer activation failure was accepted'
fi
assert_prior_files activation-rollback
assert_prior_state activation-rollback
assert_hash_backfill activation-rollback
offsite_line=$(line_of '^proof:offsite$' "$CASE/log")
enable_line=$(line_of '^systemctl:enable:--now ' "$CASE/log")
[ "$offsite_line" -lt "$enable_line" ] || fail 'timer activation began before offsite re-download passed'

echo '== successful install keeps timers off through every proof, then activates all =='
make_case success
run_case >/dev/null
for item in "${scripts[@]}"; do cmp -s "$CASE/src/$item" "$CASE/sbin/$item" || fail "success installed wrong $item bytes"; done
for item in "${units[@]}"; do cmp -s "$CASE/src/$item" "$CASE/units/$item" || fail "success installed wrong $item bytes"; done
assert_hash_backfill success
for timer in "${timers[@]}"; do
  [ "$(cat "$CASE/state/$timer.enabled")" = enabled ] || fail "$timer was not enabled after proof"
  [ "$(cat "$CASE/state/$timer.active")" = active ] || fail "$timer was not started after proof"
done
disable_line=$(line_of '^systemctl:disable:--now ' "$CASE/log")
backup_line=$(line_of '^proof:backup$' "$CASE/log")
encrypt_line=$(line_of '^proof:encrypt$' "$CASE/log")
restore_line=$(line_of '^proof:restore$' "$CASE/log")
offsite_line=$(line_of '^proof:offsite$' "$CASE/log")
enable_line=$(line_of '^systemctl:enable:--now ' "$CASE/log")
[ "$disable_line" -lt "$backup_line" ] \
  && [ "$backup_line" -lt "$encrypt_line" ] \
  && [ "$encrypt_line" -lt "$restore_line" ] \
  && [ "$restore_line" -lt "$offsite_line" ] \
  && [ "$offsite_line" -lt "$enable_line" ] \
  || fail 'transition ordering is not disable -> backup -> encrypt -> restore -> offsite -> enable'

echo 'covex-backup-install self-test: PASS (preflight refusal, atomic rollback, preserved generations, exact timer state, proof-before-activation ordering)'
