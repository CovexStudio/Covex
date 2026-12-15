#!/usr/bin/env bash
set -uo pipefail

HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SCRIPT="$HERE/covex-backup-encrypt.sh"
OFFSITE_SCRIPT="$HERE/covex-offsite.sh"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }

mkdir -p "$TMP/bin"
cat > "$TMP/bin/age" <<'SH'
#!/usr/bin/env bash
set -eu
out=""
input=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -R) shift 2 ;;
    -o) out="$2"; shift 2 ;;
    *) input="$1"; shift ;;
  esac
done
[ -n "$out" ] && [ -n "$input" ]
{ printf 'age-encryption.org/v1\n'; cat "$input"; } > "$out"
SH
chmod +x "$TMP/bin/age"
printf 'age1selftest\n' > "$TMP/recipient.pub"

make_generation() {
  local root="$1" stamp="$2"
  mkdir -p "$root"
  printf 'dump\n' > "$root/covex_app_${stamp}.dump"
  for db in covex_wallets covex_history covex_backup; do
    printf '%s dump\n' "$db" > "$root/${db}_${stamp}.dump"
  done
  printf '1 1\n' > "$root/covex_app_${stamp}.rows"
  printf 'covenant_id,ui_html\nabc,hello\n' > "$root/covex_app_${stamp}.uis.csv"
  printf '1 1\n' > "$root/covex_app_${stamp}.uis.count"
  sha256sum "$root/covex_app_${stamp}.uis.csv" | awk '{print $1}' > "$root/covex_app_${stamp}.uis.sha256"
}

complete="$TMP/complete"
make_generation "$complete" 20260920T010203Z
BACKUP_ROOT="$complete" COVEX_BACKUP_RECIPIENT="$TMP/recipient.pub" \
  COVEX_BACKUP_AGE_BIN="$TMP/bin/age" PLAINTEXT_KEEP_DAYS=9999 bash "$SCRIPT" >/dev/null \
  || fail "complete Studio generation was rejected"
for suffix in dump rows uis.csv uis.count uis.sha256; do
  [ -s "$complete/covex_app_20260920T010203Z.${suffix}.age" ] \
    || fail "${suffix}.age was not created"
done
for db in covex_wallets covex_history covex_backup; do
  [ -s "$complete/${db}_20260920T010203Z.dump.age" ] \
    || fail "${db} ciphertext was not created"
done
grep -q '^PASS ' "$complete/last-encrypt.txt" || fail "complete generation did not record PASS"

# The offsite script must select the primary dump, not whichever Studio companion happens to
# sort last. This generation deliberately contains every companion name that exposed the bug.
selected_dump=$(find "$complete" -maxdepth 1 -type f -name 'covex_app_*.dump.age' -printf '%f\n' | sort | tail -1)
[ "$selected_dump" = "covex_app_20260920T010203Z.dump.age" ] \
  || fail "complete Studio generation did not select its primary dump"
primary_selectors=$(grep -c -- "covex_app_.*dump.age" "$OFFSITE_SCRIPT" || true)
[ "$primary_selectors" -ge 5 ] \
  || fail "offsite primary generation selectors are not all dump-specific"
if grep -q -- "-name 'covex_app_\*\.age'" "$OFFSITE_SCRIPT"; then
  fail "offsite still has a broad app selector that can choose a Studio companion"
fi

partial="$TMP/partial"
make_generation "$partial" 20260920T020304Z
rm -f "$partial/covex_app_20260920T020304Z.uis.sha256"
if BACKUP_ROOT="$partial" COVEX_BACKUP_RECIPIENT="$TMP/recipient.pub" \
  COVEX_BACKUP_AGE_BIN="$TMP/bin/age" PLAINTEXT_KEEP_DAYS=9999 bash "$SCRIPT" >/dev/null 2>&1; then
  fail "current generation passed without its Studio hash"
fi
grep -q '^FAIL ' "$partial/last-encrypt.txt" || fail "partial generation did not record FAIL"

missing_aux="$TMP/missing-aux"
make_generation "$missing_aux" 20260920T030405Z
rm -f "$missing_aux/covex_history_20260920T030405Z.dump"
if BACKUP_ROOT="$missing_aux" COVEX_BACKUP_RECIPIENT="$TMP/recipient.pub" \
  COVEX_BACKUP_AGE_BIN="$TMP/bin/age" PLAINTEXT_KEEP_DAYS=9999 bash "$SCRIPT" >/dev/null 2>&1; then
  fail "current generation passed without its covex_history dump"
fi
grep -q '^FAIL ' "$missing_aux/last-encrypt.txt" \
  || fail "missing auxiliary database did not record encryption FAIL"

legacy="$TMP/legacy"
mkdir -p "$legacy"
printf 'legacy dump with generated_uis in-band\n' > "$legacy/covex_app_20260903T235959Z.dump"
for db in covex_wallets covex_history covex_backup; do
  printf '%s legacy dump\n' "$db" > "$legacy/${db}_20260903T235959Z.dump"
done
BACKUP_ROOT="$legacy" COVEX_BACKUP_RECIPIENT="$TMP/recipient.pub" \
  COVEX_BACKUP_AGE_BIN="$TMP/bin/age" PLAINTEXT_KEEP_DAYS=9999 bash "$SCRIPT" >/dev/null \
  || fail "legacy in-dump generation was rejected"

make_encrypted_generation() {
  local root="$1" stamp="$2"
  mkdir -p "$root"
  for suffix in dump rows uis.csv uis.count uis.sha256; do
    printf 'age-encryption.org/v1\n%s\n' "$suffix" > "$root/covex_app_${stamp}.${suffix}.age"
  done
  for db in covex_wallets covex_history covex_backup; do
    printf 'age-encryption.org/v1\n%s\n' "$db" > "$root/${db}_${stamp}.dump.age"
  done
}

# The offsite mirror promises one usable restore point for every selected date. A complete newest
# generation must not hide a broken older generation inside that advertised window.
today=$(date -u +%Y%m%d)
yesterday=$(date -u -d '1 day ago' +%Y%m%d)
window="$TMP/offsite-window"
make_encrypted_generation "$window" "${yesterday}T010203Z"
make_encrypted_generation "$window" "${today}T010203Z"
# A later partial run of an unrelated database must not displace yesterday's latest complete app
# restore point. The old selector picked the latest stamp from any .age filename and silently
# collapsed a two-day app window to one day in exactly this shape.
printf 'age-encryption.org/v1\npartial unrelated archive\n' \
  > "$window/covex_metrics_${yesterday}T235959Z.dump.age"
COVEX_OFFSITE_SRC="$window" COVEX_OFFSITE_WORK="$TMP/offsite-work" \
  COVEX_OFFSITE_STATUS="$window/status.txt" COVEX_OFFSITE_LOCK="$TMP/offsite.lock" \
  COVEX_OFFSITE_DAYS=2 COVEX_OFFSITE_MAX_AGE_H=9999 COVEX_OFFSITE_SELECTION_CHECK_ONLY=1 \
  bash "$OFFSITE_SCRIPT" >/dev/null \
  || fail "two complete selected offsite generations were rejected"
grep -q 'generations=2 ' "$window/status.txt" \
  || fail "a later partial non-app run displaced an older complete app restore point"

rm -f "$window/covex_app_${yesterday}T010203Z.uis.sha256.age"
if COVEX_OFFSITE_SRC="$window" COVEX_OFFSITE_WORK="$TMP/offsite-work" \
  COVEX_OFFSITE_STATUS="$window/status.txt" COVEX_OFFSITE_LOCK="$TMP/offsite.lock" \
  COVEX_OFFSITE_DAYS=2 COVEX_OFFSITE_MAX_AGE_H=9999 COVEX_OFFSITE_SELECTION_CHECK_ONLY=1 \
  bash "$OFFSITE_SCRIPT" >/dev/null 2>&1; then
  fail "offsite selection accepted an older advertised generation without its Studio hash"
fi
grep -q '^FAIL ' "$window/status.txt" \
  || fail "partial older offsite generation did not record FAIL"

# Restore the Studio hash, then prove a selected generation missing one auxiliary database is also
# rejected. Presence of the app marker must never let an incomplete database set leave the box.
printf 'age-encryption.org/v1\nuis.sha256\n' \
  > "$window/covex_app_${yesterday}T010203Z.uis.sha256.age"
rm -f "$window/covex_history_${yesterday}T010203Z.dump.age"
if COVEX_OFFSITE_SRC="$window" COVEX_OFFSITE_WORK="$TMP/offsite-work" \
  COVEX_OFFSITE_STATUS="$window/status.txt" COVEX_OFFSITE_LOCK="$TMP/offsite.lock" \
  COVEX_OFFSITE_DAYS=2 COVEX_OFFSITE_MAX_AGE_H=9999 COVEX_OFFSITE_SELECTION_CHECK_ONLY=1 \
  bash "$OFFSITE_SCRIPT" >/dev/null 2>&1; then
  fail "offsite selection accepted a generation without its covex_history ciphertext"
fi
grep -q '^FAIL ' "$window/status.txt" \
  || fail "missing auxiliary offsite generation did not record FAIL"

echo "covex backup encryption selftest PASS"
