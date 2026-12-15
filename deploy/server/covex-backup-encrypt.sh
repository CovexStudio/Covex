#!/usr/bin/env bash
# Encrypt a COPY of every plaintext Covex archive to an age recipient whose private half is NOT on
# this box. Runs AFTER the nightly dump and AFTER the weekly restore drill, and BEFORE anything
# leaves the machine.
#
# IT DOES NOT DELETE THE PLAINTEXT SERIES INSIDE THE DRILL'S WINDOW, and that is load-bearing:
# covex-restore-drill.sh selects the archive to drill with `ls -1t "$DEST/${db}_"*.dump`, and
# '<name>.age' does not match that glob. Deleting the plaintext would make the drill fail
# "no dump for covex_app" on its very next run - turning a working weekly gate into a red one, while
# this script cheerfully reported PASS. Plaintext is pruned only OUTSIDE the drill's window
# (PLAINTEXT_KEEP_DAYS, which must exceed the 6-day continuity window) and only where the
# ciphertext already exists.
#
# The point of the encryption is the blob LEAVING the box. Plaintext dumps sitting on the box are
# the status quo and the weaker half of the threat model anyway: anything that can read them can
# already read the live database.
set -uo pipefail
BACKUP_ROOT="${BACKUP_ROOT:-/var/backups/covex}"
RECIP="${COVEX_BACKUP_RECIPIENT:-/etc/covex/backup-recipient.pub}"
AGE_BIN="${COVEX_BACKUP_AGE_BIN:-age}"
STATUS="${BACKUP_ROOT}/last-encrypt.txt"
PLAINTEXT_KEEP_DAYS="${PLAINTEXT_KEEP_DAYS:-10}"   # MUST exceed the drill's continuity window (6d)
UIS_COMPANION_CUTOFF=20260904T000000Z
PATTERNS=( -name '*.dump' -o -name '*.db' -o -name '*.rows' -o -name '*.uis.csv' -o -name '*.uis.count' -o -name '*.uis.sha256' )

printf 'FAIL %s encrypt started but did not complete\n' "$(date -u +%FT%TZ)" > "$STATUS"
[ -s "$RECIP" ] || { printf 'FAIL %s recipient file %s missing or empty\n' "$(date -u +%FT%TZ)" "$RECIP" > "$STATUS"; exit 1; }

n=0; skipped=0
while IFS= read -r f; do
  [ -f "${f}.age" ] && { skipped=$((skipped+1)); continue; }   # dated archives are immutable once written
  "$AGE_BIN" -R "$RECIP" -o "${f}.age.tmp" "$f" \
    || { printf 'FAIL %s age failed on %s\n' "$(date -u +%FT%TZ)" "$f" > "$STATUS"; exit 1; }
  mv -f "${f}.age.tmp" "${f}.age"     # atomic: a killed run never leaves a half-written .age
  touch -r "$f" "${f}.age"            # inherit the archive mtime so "freshness" measures the DATA's age
  chmod 600 "${f}.age"
  n=$((n+1))
done < <(find "$BACKUP_ROOT" -type f \( "${PATTERNS[@]}" \) ! -name '*.age' ! -name '*.age.tmp')

# The invariant that can actually FAIL. A count threshold cannot: a legitimate re-run encrypts
# nothing, so `n > 0` would be red for a correct run. "The newest plaintext archive has a .age
# beside it" is true after every correct run and false the moment the pipeline breaks.
newest_plain=$(find "$BACKUP_ROOT" -type f \( "${PATTERNS[@]}" \) ! -name '*.age' ! -name '*.age.tmp' \
                 -printf '%T@ %p\n' | sort -rn | head -1 | cut -d' ' -f2-)
[ -n "$newest_plain" ] \
  || { printf 'FAIL %s no plaintext archive under %s - is covex-backup.timer running?\n' "$(date -u +%FT%TZ)" "$BACKUP_ROOT" > "$STATUS"; exit 1; }
[ -f "${newest_plain}.age" ] \
  || { printf 'FAIL %s newest archive %s has no .age\n' "$(date -u +%FT%TZ)" "$newest_plain" > "$STATUS"; exit 1; }

# app.generated_uis is intentionally excluded from the main dump, so every generation created
# after that cutover is one indivisible restore point: dump, covenant row bracket, Studio CSV,
# Studio row bracket, and Studio content hash. Encrypting only the dump would create ciphertext
# that restores successfully while silently losing creator-authored Studio pages.
newest_app=$(find "$BACKUP_ROOT" -maxdepth 1 -type f -name 'covex_app_*.dump' -printf '%f\n' \
  | sort | tail -1)
[ -n "$newest_app" ] \
  || { printf 'FAIL %s no covex_app dump under %s\n' "$(date -u +%FT%TZ)" "$BACKUP_ROOT" > "$STATUS"; exit 1; }
app_stamp=${newest_app#covex_app_}
app_stamp=${app_stamp%.dump}
case "$app_stamp" in
  [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z) : ;;
  *) printf 'FAIL %s newest covex_app dump has an unreadable timestamp: %s\n' "$(date -u +%FT%TZ)" "$newest_app" > "$STATUS"; exit 1 ;;
esac
if [[ "$app_stamp" > "$UIS_COMPANION_CUTOFF" || "$app_stamp" = "$UIS_COMPANION_CUTOFF" ]]; then
  for suffix in rows uis.csv uis.count uis.sha256; do
    companion="$BACKUP_ROOT/covex_app_${app_stamp}.${suffix}"
    [ -s "$companion" ] \
      || { printf 'FAIL %s current generation is incomplete: %s missing or empty\n' "$(date -u +%FT%TZ)" "$companion" > "$STATUS"; exit 1; }
    [ -s "${companion}.age" ] \
      || { printf 'FAIL %s current generation companion has no ciphertext: %s.age\n' "$(date -u +%FT%TZ)" "$companion" > "$STATUS"; exit 1; }
  done
fi

# covex_app_<stamp>.dump is published last by covex-backup.sh only when every database in that
# generation exists. Preserve that invariant through encryption: a PASS requires ciphertext for
# the three auxiliary databases with the exact same stamp, never merely whichever dump is newest.
for db in covex_wallets covex_history covex_backup; do
  companion="$BACKUP_ROOT/${db}_${app_stamp}.dump"
  [ -s "$companion" ] \
    || { printf 'FAIL %s current generation is incomplete: %s missing or empty\n' "$(date -u +%FT%TZ)" "$companion" > "$STATUS"; exit 1; }
  [ -s "${companion}.age" ] \
    || { printf 'FAIL %s current generation database has no ciphertext: %s.age\n' "$(date -u +%FT%TZ)" "$companion" > "$STATUS"; exit 1; }
done

# Prune plaintext ONLY outside the drill window and ONLY where the ciphertext exists.
find "$BACKUP_ROOT" -type f \( "${PATTERNS[@]}" \) ! -name '*.age' -mtime +"$PLAINTEXT_KEEP_DAYS" \
  | while read -r old; do [ -f "${old}.age" ] && rm -f "$old"; done

( cd "$BACKUP_ROOT" && find . -type f -name '*.age' | sort | xargs -r sha256sum ) > "${BACKUP_ROOT}/MANIFEST.sha256"
printf 'PASS %s encrypted=%s skipped=%s newest=%s\n' "$(date -u +%FT%TZ)" "$n" "$skipped" "$(basename "$newest_plain")" > "$STATUS"
echo "encrypt complete: ${n} new, ${skipped} already done"
