#!/usr/bin/env bash
# Focused regression test for install-frontend.sh's check-only state transaction.
# It exercises the real helper functions extracted from the installer, including its EXIT trap.
set -uo pipefail

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
INSTALLER="$SCRIPT_DIR/install-frontend.sh"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); printf 'ok %d - %s\n' "$PASS" "$1"; }
bad() { FAIL=$((FAIL + 1)); printf 'not ok - %s\n' "$1" >&2; }
assert() {
  local message="$1"
  shift
  if "$@"; then ok "$message"; else bad "$message"; fi
}

HELPERS="$TMP/check-only-helpers.sh"
sed -n '/^# BEGIN CHECK-ONLY STATE HELPERS$/,/^# END CHECK-ONLY STATE HELPERS$/p' \
  "$INSTALLER" > "$HELPERS"
grep -q '^check_only_cleanup()' "$HELPERS" \
  || { echo "FATAL: could not extract check-only helpers from $INSTALLER" >&2; exit 1; }
FULL_HELPERS="$TMP/full-install-helpers.sh"
sed -n '/^# BEGIN FULL-INSTALL STATE HELPERS$/,/^# END FULL-INSTALL STATE HELPERS$/p' \
  "$INSTALLER" > "$FULL_HELPERS"
grep -q '^full_install_cleanup()' "$FULL_HELPERS" \
  || { echo "FATAL: could not extract full-install helpers from $INSTALLER" >&2; exit 1; }
mkdir -p "$TMP/bin"
cat > "$TMP/bin/nginx" <<'SH'
#!/usr/bin/env bash
exit 0
SH
chmod +x "$TMP/bin/nginx"

metadata() { stat -c '%a:%u:%g:%s:%Y' "$1"; }

# Existing entries must come back byte-for-byte, with their file metadata and the raw (relative)
# symlink target unchanged, even when a failure exits through the trap.
CASE1="$TMP/existing"
mkdir -p "$CASE1/sites-available" "$CASE1/sites-enabled" "$CASE1/releases"
SITE1="$CASE1/sites-available/covex.conf"
ENABLED1="$CASE1/sites-enabled/covex.conf"
printf 'original config\nsecond line\n' > "$SITE1"
chmod 640 "$SITE1"
touch -t 202401020304.05 "$SITE1"
printf 'older rollback copy\n' > "${SITE1}.prev"
chmod 600 "${SITE1}.prev"
touch -t 202312010203.04 "${SITE1}.prev"
ln -s '../sites-available/original-relative.conf' "$ENABLED1"
HASH1=$(sha256sum "$SITE1" | cut -d' ' -f1)
META1=$(metadata "$SITE1")
PREV_HASH1=$(sha256sum "${SITE1}.prev" | cut -d' ' -f1)
PREV_META1=$(metadata "${SITE1}.prev")

set +e
(
  # shellcheck disable=SC1090
  source "$HELPERS"
  stamp() { printf 'test'; }
  die() { printf 'die: %s\n' "$*" >&2; exit 99; }
  SITE_AVAILABLE="$SITE1"
  SITE_ENABLED="$ENABLED1"
  RELEASES="$CASE1/releases"
  RELEASE="$RELEASES/candidate"
  STAGE="${RELEASE}.incoming"
  mkdir -p "$RELEASE" "$STAGE"
  capture_check_only_state

  printf 'candidate config\n' > "$SITE_AVAILABLE"
  chmod 644 "$SITE_AVAILABLE"
  rm -f "$SITE_ENABLED"
  ln -s '/wrong/absolute/target' "$SITE_ENABLED"
  printf 'candidate rollback copy\n' > "${SITE_AVAILABLE}.prev"
  exit 37
)
RC1=$?
set -e

assert "EXIT trap preserves the original failure status" test "$RC1" -eq 37
assert "sites-available bytes are restored" test "$(sha256sum "$SITE1" | cut -d' ' -f1)" = "$HASH1"
assert "sites-available metadata is restored" test "$(metadata "$SITE1")" = "$META1"
assert "sites-enabled raw target is restored" test "$(readlink "$ENABLED1")" = '../sites-available/original-relative.conf'
assert "pre-existing .prev bytes are restored" test "$(sha256sum "${SITE1}.prev" | cut -d' ' -f1)" = "$PREV_HASH1"
assert "pre-existing .prev metadata is restored" test "$(metadata "${SITE1}.prev")" = "$PREV_META1"
assert "candidate release is removed after failure" test ! -e "$CASE1/releases/candidate"
assert "incoming stage is removed after failure" test ! -e "$CASE1/releases/candidate.incoming"
assert "rollback snapshot is removed after successful restoration" test -z "$(find "$CASE1/releases" -maxdepth 1 -name '.check-only-state.*' -print -quit)"

# An initially absent site/config/backup must stay absent after a successful check-only cleanup.
CASE2="$TMP/absent"
mkdir -p "$CASE2/sites-available" "$CASE2/sites-enabled" "$CASE2/releases"
SITE2="$CASE2/sites-available/covex.conf"
ENABLED2="$CASE2/sites-enabled/covex.conf"
set +e
(
  # shellcheck disable=SC1090
  source "$HELPERS"
  stamp() { printf 'test'; }
  die() { printf 'die: %s\n' "$*" >&2; exit 99; }
  SITE_AVAILABLE="$SITE2"
  SITE_ENABLED="$ENABLED2"
  RELEASES="$CASE2/releases"
  RELEASE="$RELEASES/candidate"
  STAGE="${RELEASE}.incoming"
  mkdir -p "$RELEASE" "$STAGE"
  capture_check_only_state

  printf 'candidate config\n' > "$SITE_AVAILABLE"
  ln -s "$SITE_AVAILABLE" "$SITE_ENABLED"
  printf 'generated rollback copy\n' > "${SITE_AVAILABLE}.prev"
  exit 0
)
RC2=$?
set -e

assert "successful EXIT cleanup returns success" test "$RC2" -eq 0
assert "initially absent sites-available stays absent" test ! -e "$SITE2"
assert "initially absent sites-enabled stays absent" test ! -L "$ENABLED2"
assert "generated .prev is removed" test ! -e "${SITE2}.prev"
assert "candidate release is removed after success" test ! -e "$CASE2/releases/candidate"
assert "incoming stage is removed after success" test ! -e "$CASE2/releases/candidate.incoming"

# TERM must take the same transactional exit path and retain its conventional status.
CASE3="$TMP/signal"
mkdir -p "$CASE3/sites-available" "$CASE3/sites-enabled" "$CASE3/releases"
SITE3="$CASE3/sites-available/covex.conf"
ENABLED3="$CASE3/sites-enabled/covex.conf"
printf 'before signal\n' > "$SITE3"
chmod 640 "$SITE3"
ln -s '../sites-available/before-signal.conf' "$ENABLED3"
HASH3=$(sha256sum "$SITE3" | cut -d' ' -f1)
META3=$(metadata "$SITE3")
set +e
(
  # shellcheck disable=SC1090
  source "$HELPERS"
  stamp() { printf 'test'; }
  die() { printf 'die: %s\n' "$*" >&2; exit 99; }
  SITE_AVAILABLE="$SITE3"
  SITE_ENABLED="$ENABLED3"
  RELEASES="$CASE3/releases"
  RELEASE="$RELEASES/candidate"
  STAGE="${RELEASE}.incoming"
  mkdir -p "$RELEASE" "$STAGE"
  capture_check_only_state
  printf 'after signal\n' > "$SITE_AVAILABLE"
  rm -f "$SITE_ENABLED"
  ln -s '/wrong/signal/target' "$SITE_ENABLED"
  kill -TERM "$BASHPID"
)
RC3=$?
set -e
assert "TERM cleanup returns status 143" test "$RC3" -eq 143
assert "TERM restores sites-available bytes" test "$(sha256sum "$SITE3" | cut -d' ' -f1)" = "$HASH3"
assert "TERM restores sites-available metadata" test "$(metadata "$SITE3")" = "$META3"
assert "TERM restores the raw enabled target" test "$(readlink "$ENABLED3")" = '../sites-available/before-signal.conf'
assert "TERM removes the candidate release" test ! -e "$CASE3/releases/candidate"

# A failed full activation must restore the exact config, enabled link, root target, and prior
# .prev bytes. This models a swap failure or signal after config mutation.
CASE4="$TMP/full-existing"
mkdir -p "$CASE4/sites-available" "$CASE4/sites-enabled" "$CASE4/releases/previous"
SITE4="$CASE4/sites-available/covex.conf"
ENABLED4="$CASE4/sites-enabled/covex.conf"
ROOT4="$CASE4/root"
STATUS4="$CASE4/status.txt"
printf 'full original config\n' > "$SITE4"
printf 'full original prev\n' > "${SITE4}.prev"
ln -s '../sites-available/full-relative.conf' "$ENABLED4"
ln -s "$CASE4/releases/previous" "$ROOT4"
HASH4=$(sha256sum "$SITE4" | cut -d' ' -f1)
PREV_HASH4=$(sha256sum "${SITE4}.prev" | cut -d' ' -f1)
set +e
(
  source "$FULL_HELPERS"
  stamp() { printf 'test'; }
  die() { printf 'die: %s\n' "$*" >&2; exit 99; }
  PATH="$TMP/bin:$PATH"
  SITE_AVAILABLE="$SITE4"; SITE_ENABLED="$ENABLED4"; ROOT_LINK="$ROOT4"
  RELEASES="$CASE4/releases"; RELEASE="$RELEASES/candidate"; STAGE="${RELEASE}.incoming"
  STATUS="$STATUS4"
  mkdir -p "$RELEASE" "$STAGE"
  capture_full_install_state
  printf 'candidate config\n' > "$SITE_AVAILABLE"
  printf 'candidate prev\n' > "${SITE_AVAILABLE}.prev"
  rm -f "$SITE_ENABLED" "$ROOT_LINK"
  ln -s '/wrong/enabled' "$SITE_ENABLED"
  ln -s "$RELEASE" "$ROOT_LINK"
  exit 37
)
RC4=$?
set -e
assert "full EXIT trap preserves failure status" test "$RC4" -eq 37
assert "full failure restores config bytes" test "$(sha256sum "$SITE4" | cut -d' ' -f1)" = "$HASH4"
assert "full failure restores enabled raw target" test "$(readlink "$ENABLED4")" = '../sites-available/full-relative.conf'
assert "full failure restores prior root target" test "$(readlink "$ROOT4")" = "$CASE4/releases/previous"
assert "full failure restores pre-existing .prev" test "$(sha256sum "${SITE4}.prev" | cut -d' ' -f1)" = "$PREV_HASH4"
assert "full failure removes candidate release" test ! -e "$CASE4/releases/candidate"

# A first deploy has no prior root or nginx entries. Failure must restore that absence rather than
# leave an unverified candidate live.
CASE5="$TMP/full-first"
mkdir -p "$CASE5/sites-available" "$CASE5/sites-enabled" "$CASE5/releases"
SITE5="$CASE5/sites-available/covex.conf"; ENABLED5="$CASE5/sites-enabled/covex.conf"
ROOT5="$CASE5/root"; STATUS5="$CASE5/status.txt"
set +e
(
  source "$FULL_HELPERS"
  stamp() { printf 'test'; }
  die() { printf 'die: %s\n' "$*" >&2; exit 99; }
  PATH="$TMP/bin:$PATH"
  SITE_AVAILABLE="$SITE5"; SITE_ENABLED="$ENABLED5"; ROOT_LINK="$ROOT5"
  RELEASES="$CASE5/releases"; RELEASE="$RELEASES/candidate"; STAGE="${RELEASE}.incoming"
  STATUS="$STATUS5"
  mkdir -p "$RELEASE" "$STAGE"
  capture_full_install_state
  printf 'candidate config\n' > "$SITE_AVAILABLE"
  printf 'candidate prev\n' > "${SITE_AVAILABLE}.prev"
  ln -s "$SITE_AVAILABLE" "$SITE_ENABLED"
  ln -s "$RELEASE" "$ROOT_LINK"
  exit 42
)
RC5=$?
set -e
assert "first-deploy failure preserves status" test "$RC5" -eq 42
assert "first-deploy failure restores absent config" test ! -e "$SITE5"
assert "first-deploy failure restores absent enabled link" test ! -L "$ENABLED5"
assert "first-deploy failure restores absent root" test ! -L "$ROOT5"
assert "first-deploy failure removes generated .prev" test ! -e "${SITE5}.prev"
assert "first-deploy failure removes rejected release" test ! -e "$CASE5/releases/candidate"

# Structural assertions keep the transaction ordered around the real mutation sites.
CAPTURE_LINE=$(grep -n '^  capture_full_install_state$' "$INSTALLER" | cut -d: -f1)
INSTALL_LINE=$(grep -n 'install -m 644 -o root -g root "$SITE_SRC" "$SITE_AVAILABLE"' "$INSTALLER" | cut -d: -f1)
if [ -n "$CAPTURE_LINE" ] && [ -n "$INSTALL_LINE" ] && [ "$CAPTURE_LINE" -lt "$INSTALL_LINE" ]; then
  ok "full cleanup trap is armed before the nginx config install"
else
  bad "full cleanup trap is not armed before the nginx config install"
fi
assert "site enable failure is fatal" grep -qF \
  'ln -sfn "$SITE_AVAILABLE" "$SITE_ENABLED" || die "could not enable the site config"' "$INSTALLER"
assert "unsafe non-symlink sites-enabled entries are refused" grep -qF \
  'Refusing to replace an unsafe sites-enabled entry.' "$INSTALLER"

printf '1..%d\n' "$((PASS + FAIL))"
if [ "$FAIL" -ne 0 ]; then
  printf 'FAILED: %d assertions failed\n' "$FAIL" >&2
  exit 1
fi
printf 'PASS: %d assertions\n' "$PASS"
