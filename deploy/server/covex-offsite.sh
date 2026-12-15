#!/bin/bash
# Ship the age-encrypted Covex archives OFF this box, and prove they arrived.
#
# Why this exists: until now every Covex backup lived on the same disk as the database it
# protects. A disk loss, an accidental rm, or a compromised box took the backups with it.
# /var/backups/covex/last-offsite.txt did not exist, because nothing ever left. This copies a
# bounded window of the ciphertext to a DIFFERENT provider (GitHub), under the Covex-only account,
# so that no single machine holds both the data and its only copy.
#
# Why GitHub is an acceptable destination: what is pushed is ciphertext only. Every archive is
# age-encrypted to a recipient (/etc/covex/backup-recipient.pub) whose PRIVATE half is not on this
# box and not in that repository. GitHub cannot read them and neither can anyone who obtains the
# repo. This script refuses to push anything that is not ciphertext, and it checks the CONTENT,
# not the filename.
#
# Credential: an ed25519 DEPLOY KEY scoped to the one destination repository, not the account-wide
# token. Verified: `ssh -T git@github.com` with this key answers "Hi CovexStudio/covex-backups!",
# i.e. it can reach that repo and nothing else. If this box is compromised the attacker gains write
# access to a repository of ciphertext and no other Covex asset.
#
# ---------------------------------------------------------------------------------------------
# WHY A BOUNDED WINDOW, AND HOW BIG (measured on this box 2026-08-05, not guessed)
# ---------------------------------------------------------------------------------------------
# age ciphertext is incompressible and every night's archive is entirely new bytes, so git can
# never delta them: a destination that appends forever grows by the full archive size every day.
# Measured here: /var/backups/covex is 5.8 GB and one covex_app archive is 16.88 MB, so an
# append-forever destination would pass 6 GB inside a year and be useless long before that.
#
# So the destination is a MIRROR, not an archive. Each run rebuilds the tree to exactly the newest
# DAYS generations and force-pushes a single root commit, which is what actually bounds the size:
# `git rm` alone would not, because the deleted blobs stay reachable from history. The trade is
# explicit - the destination keeps no history, only the current window. History is not what an
# offsite copy is for; being restorable after the box is gone is.
#
# Sizing arithmetic, from real files on this box:
#   one generation = covex_app 16.88 MB + covex_wallets/history/backup ~1.4 KB each = 16.89 MB
#   DAYS=3           ->  3 x 16.89 MB  =  50.7 MB today
#
#   covex_app growth, measured over the plaintext dump series 2026-07-24 to 2026-08-05:
#     5,688,389 B -> 16,881,616 B over 12 days = 932,769 B/day = 0.889 MB/day
#
#   projected destination size after 12 months (365 d) at that rate:
#     per generation  16.88 + 365 x 0.889  =  341.4 MB
#     destination     3 x 341.4 MB         =  1,024 MB  (about 1.02 GB)
#   at the slower median daily delta (0.578 MB/day) the same arithmetic gives 683 MB.
#
# THE CEILING ARRIVES FIRST, AND THIS SCRIPT IS THE ALARM FOR IT. GitHub hard-rejects any pushed
# file over 100 MB. covex_app crosses that at (100 - 16.88) / 0.889 = 93.5 days, about 2026-11-07
# (about 2026-12-27 at the slower rate). At that point a git destination stops being viable and the
# archives have to move to object storage. This script does not paper over that: MAX_FILE_MB is the
# ceiling, the newest covex_app archive MUST be shipped or the run dies, and the PASS line always
# prints the newest archive size against the ceiling so the deadline is visible every single day
# rather than discovered on the day it breaks.
#
# The retired covex_sqlite archives (182.6 MB each) are already over that ceiling. They are
# excluded and named in SKIPPED.txt rather than silently dropped, and they age out of the window
# on their own because the nightly sqlite copy has been retired.
#
# ---------------------------------------------------------------------------------------------
# THE GATE
# ---------------------------------------------------------------------------------------------
# Pushing is not proof. After the push this re-downloads what GitHub actually stored and compares
# the SHA-256 of EVERY shipped archive against the file in /var/backups/covex - source to remote,
# end to end, not staged copy to remote. A push that "worked" but stored the wrong bytes, or stored
# nothing, is caught here and reported loudly.
#
# Exit codes:  0 = verified   1 = real failure   2 = could not verify.
# 2 is deliberately not 0. A check that inspected nothing is not a pass.
#
# Install with:
#   install -m 700 deploy/server/covex-offsite.sh /usr/local/sbin/covex-offsite.sh
set -uo pipefail

# Defaults are the production values. They are env-overridable ONLY so that the failure injections
# in the pull request can point the script at a scratch source and a scratch destination; nothing
# in the units sets them.
SRC="${COVEX_OFFSITE_SRC:-/var/backups/covex}"
WORK="${COVEX_OFFSITE_WORK:-/var/lib/covex-offsite}"
REPO="${COVEX_OFFSITE_REPO:-git@github.com:CovexStudio/covex-backups.git}"
KEY="${COVEX_OFFSITE_KEY:-/root/.ssh/covex_offsite_ed25519}"
STATUS="${COVEX_OFFSITE_STATUS:-$SRC/last-offsite.txt}"
LOCK="${COVEX_OFFSITE_LOCK:-/var/lock/covex-offsite.lock}"

DAYS="${COVEX_OFFSITE_DAYS:-3}"              # generations kept at the destination
MAX_FILE_MB="${COVEX_OFFSITE_MAX_FILE_MB:-95}"   # GitHub hard-rejects a pushed file over 100 MB
WARN_FILE_MB="${COVEX_OFFSITE_WARN_FILE_MB:-50}" # GitHub warns here; this is the runway marker
MAX_AGE_H="${COVEX_OFFSITE_MAX_AGE_H:-48}"   # nightly dump + 06:00 encrypt = 27 h worst case
UIS_COMPANION_CUTOFF=20260904T000000Z
SELECTION_CHECK_ONLY="${COVEX_OFFSITE_SELECTION_CHECK_ONLY:-0}"

export GIT_SSH_COMMAND="ssh -i $KEY -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o BatchMode=yes"
export GIT_TERMINAL_PROMPT=0

die()  { printf 'FAIL %s %s\n' "$(date -u +%FT%TZ)" "$1" > "$STATUS"; echo "OFFSITE FAILED: $1" >&2; exit 1; }
punt() { printf 'UNVERIFIED %s %s\n' "$(date -u +%FT%TZ)" "$1" > "$STATUS"; echo "OFFSITE UNVERIFIED: $1" >&2; exit 2; }

# Pessimistic status first: a SIGKILL, an OOM or a power loss must never leave a stale PASS behind.
# The file's existence is never evidence of success, only its contents are.
printf 'FAIL %s run started but did not complete\n' "$(date -u +%FT%TZ)" > "$STATUS"

# One run at a time. The timer must not overlap a slow push of a 50 MB tree.
exec 9>"$LOCK"
flock -n 9 || die "another run holds the lock"

[ -d "$SRC" ] || punt "source dir $SRC does not exist - nothing to ship"

# ---- select the window: the newest DAYS distinct UTC dates, latest generation within each ----
#
# Grouping by DATE and taking the latest stamp of each date (rather than the newest DAYS stamps) is
# deliberate. Stamps are not one per day: this box has 20260804T032002Z, 20260804T231215Z and
# 20260804T231240Z, three generations 25 seconds and 20 hours apart. "Newest 3 stamps" would have
# spent two of the three slots on the same evening and collapsed the offsite window to six hours of
# coverage. Newest 3 DATES, latest per date, always gives DAYS restore points DAYS days apart.
mapfile -t DATES < <(find "$SRC" -maxdepth 1 -type f -name 'covex_app_*.dump.age' -printf '%f\n' 2>/dev/null \
  | sed -n 's/.*_\([0-9]\{8\}\)T[0-9]\{6\}Z\..*/\1/p' | sort -u | tail -n "$DAYS")
[ "${#DATES[@]}" -gt 0 ] \
  || punt "no dated .age archives in $SRC - refusing to report success on an empty backup set"

SRC_FILES=(); SKIPPED=(); total_bytes=0
for d in "${DATES[@]}"; do
  stamp=$(find "$SRC" -maxdepth 1 -type f -name "covex_app_${d}T*Z.dump.age" -printf '%f\n' 2>/dev/null \
    | sed -n "s/^covex_app_\(${d}T[0-9]\{6\}Z\)\.dump\.age$/\1/p" | sort -u | tail -1)
  [ -n "$stamp" ] || continue
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    sz=$(stat -c%s "$f")
    if [ "$sz" -gt $(( MAX_FILE_MB * 1024 * 1024 )) ]; then
      SKIPPED+=("$(basename "$f") $sz")
      continue
    fi
    SRC_FILES+=("$f"); total_bytes=$(( total_bytes + sz ))
  done < <(find "$SRC" -maxdepth 1 -type f -name "*_${stamp}."'*age' | sort)
done

[ "${#SRC_FILES[@]}" -gt 0 ] || punt "the newest $DAYS generations hold no shippable archive"

# ---- the invariant that actually matters, and that can actually fail ----
# covex_app is the database. Everything else in a generation is a 1.4 KB schema shell. If the
# newest covex_app archive on the box is not in the set about to be shipped - because the backup
# timer stopped, because the encrypt step stopped, or because it has grown past the ceiling - then
# this run would be shipping decoration and reporting success. That is the exact failure this
# whole leg exists to prevent, so it is a hard death.
newest_app_src=$(find "$SRC" -maxdepth 1 -type f -name 'covex_app_*.dump.age' -printf '%f\n' 2>/dev/null | sort | tail -1)
[ -n "$newest_app_src" ] || punt "no covex_app archive in $SRC at all"
shipped_app=""
for f in "${SRC_FILES[@]}"; do [ "$(basename "$f")" = "$newest_app_src" ] && shipped_app="$f"; done
if [ -z "$shipped_app" ]; then
  app_sz=$(stat -c%s "$SRC/$newest_app_src" 2>/dev/null || echo 0)
  if [ "$app_sz" -gt $(( MAX_FILE_MB * 1024 * 1024 )) ]; then
    die "newest covex_app archive $newest_app_src is $(( app_sz / 1048576 )) MB, over the ${MAX_FILE_MB} MB ceiling - a git destination can no longer hold it, move the archives to object storage"
  fi
  die "newest covex_app archive $newest_app_src is not in the newest $DAYS generations - the backup or encrypt timer has stopped"
fi

# A post-cutover covex_app restore point is incomplete without its row-count bracket and the three
# encrypted Studio companion files. Validate EVERY selected generation, not only the newest. The
# remote advertises a multi-day restore window; one complete newest generation must not mask a
# broken older restore point inside that same advertised window.
selected_app_count=0
for selected in "${SRC_FILES[@]}"; do
  selected_name=$(basename "$selected")
  case "$selected_name" in covex_app_*.dump.age) : ;; *) continue ;; esac
  selected_app_count=$((selected_app_count + 1))
  app_stamp=${selected_name#covex_app_}
  app_stamp=${app_stamp%.dump.age}
  case "$app_stamp" in
    [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z) : ;;
    *) die "selected covex_app archive has an unreadable timestamp: $selected_name" ;;
  esac
  if [[ "$app_stamp" > "$UIS_COMPANION_CUTOFF" || "$app_stamp" = "$UIS_COMPANION_CUTOFF" ]]; then
    for suffix in rows.age uis.csv.age uis.count.age uis.sha256.age; do
      required="covex_app_${app_stamp}.${suffix}"
      [ -s "$SRC/$required" ] \
        || die "selected covex_app generation $app_stamp is incomplete: $required is missing or empty"
      included=0
      for f in "${SRC_FILES[@]}"; do
        [ "$(basename "$f")" = "$required" ] && included=1
      done
      [ "$included" -eq 1 ] \
        || die "selected covex_app generation $app_stamp companion $required is not in the offsite window"
    done
  fi
  for db in covex_wallets covex_history covex_backup; do
    required="${db}_${app_stamp}.dump.age"
    [ -s "$SRC/$required" ] \
      || die "selected database generation $app_stamp is incomplete: $required is missing or empty"
    included=0
    for f in "${SRC_FILES[@]}"; do
      [ "$(basename "$f")" = "$required" ] && included=1
    done
    [ "$included" -eq 1 ] \
      || die "selected database generation $app_stamp member $required is not in the offsite window"
  done
done
[ "$selected_app_count" -gt 0 ] || die "the selected offsite window contains no covex_app dump"

# ---- staleness, checked BEFORE anything is pushed ----
# Without this the script would cheerfully re-ship the same old archive forever and report PASS
# every day while the box quietly stopped taking backups. Checked before the push so a dead
# pipeline never overwrites a good offsite copy with the same stale bytes and a fresh timestamp.
age_h=$(( ( $(date -u +%s) - $(stat -c %Y "$shipped_app") ) / 3600 ))
[ "$age_h" -le "$MAX_AGE_H" ] \
  || die "newest covex_app archive is ${age_h}h old (over ${MAX_AGE_H}h) - the local backup or encrypt timer has stopped"

if [ "$SELECTION_CHECK_ONLY" = "1" ]; then
  printf 'PASS %s selection-only generations=%s newest=%s\n' \
    "$(date -u +%FT%TZ)" "$selected_app_count" "$newest_app_src" > "$STATUS"
  echo "OFFSITE SELECTION CHECK: PASS ($selected_app_count complete covex_app generation(s))"
  exit 0
fi

# ---- refresh the working clone ----
if [ ! -d "$WORK/.git" ]; then
  rm -rf "$WORK"
  git clone --quiet "$REPO" "$WORK" 2>/dev/null || die "clone failed (deploy key or network)"
fi
cd "$WORK" || die "cannot enter $WORK"
git config user.name  "covex-box"
git config user.email "backups@covex.studio"
git fetch --quiet origin 2>/dev/null || die "fetch failed (deploy key or network)"
git reset --quiet --hard origin/HEAD 2>/dev/null || git reset --quiet --hard origin/main 2>/dev/null || true

# What the destination holds right now, captured before the tree is rebuilt.
remote_before_count=$(find "$WORK/archives" -maxdepth 1 -type f -name '*.age' 2>/dev/null | wc -l)
remote_before_app=$(find "$WORK/archives" -maxdepth 1 -type f -name 'covex_app_*.dump.age' -printf '%f\n' 2>/dev/null | sort | tail -1)

# ---- stage exactly the window ----
rm -rf "$WORK/archives"
mkdir -p "$WORK/archives"
for f in "${SRC_FILES[@]}"; do
  cp -a "$f" "$WORK/archives/" || die "copying $(basename "$f") failed"
done

# ---- refuse to push anything that is not ciphertext ----
# This reads the CONTENT. Checking that a staged name ends in .age could never fire, because the
# copy above only ever copies files already matched as *.age - the check would be inspecting a set
# it had itself filtered, and would pass a file NAMED .age whose contents are plaintext. Every age
# file begins with the literal header below; reading it catches both a stray plaintext file and the
# far more dangerous mislabelled one. A plaintext leak to a remote is irreversible.
for f in "$WORK/archives"/*; do
  [ -e "$f" ] || continue
  hdr=$(head -c 21 "$f" 2>/dev/null)
  if [ "$hdr" != "age-encryption.org/v1" ]; then
    echo "NOT ENCRYPTED: $f (header: '${hdr:0:21}')" >&2
    rm -rf "$WORK/archives"
    die "a staged file is not age ciphertext - refusing to push"
  fi
done
if find "$WORK/archives" -maxdepth 1 -type f ! -name '*.age' | grep -q .; then
  find "$WORK/archives" -maxdepth 1 -type f ! -name '*.age' >&2
  rm -rf "$WORK/archives"
  die "a non-ciphertext file is staged - refusing to push"
fi

staged_count=$(find "$WORK/archives" -maxdepth 1 -type f -name '*.age' | wc -l)
staged_app=$(find "$WORK/archives" -maxdepth 1 -type f -name 'covex_app_*.dump.age' -printf '%f\n' | sort | tail -1)

# ---- never destroy a good offsite copy ----
# The push is a force-push of a rebuilt tree, so a bad window does not just fail to add, it
# DELETES. Two ways that goes wrong, and both are hard deaths.
#
# Going BACKWARDS. Archive names are timestamps, so they compare chronologically. If the newest
# covex_app about to be shipped is older than the one already offsite, the box is offering an
# older world than the one already saved - a restored old backup directory, a clock that went
# backwards, a source pointed somewhere stale. Mirroring that would trade a good copy for a worse
# one, which is strictly worse than doing nothing at all.
if [ -n "$remote_before_app" ] && [[ "$staged_app" < "$remote_before_app" ]]; then
  die "refusing to overwrite a newer offsite copy with an older one: staging $staged_app while $remote_before_app is already offsite"
fi
# SHRINKING without progress. A smaller set whose newest covex_app is no newer than the one
# already offsite means the source lost files, and mirroring that loss would destroy the last
# copy that survived it.
if [ "$staged_count" -lt "$remote_before_count" ] && [ -n "$remote_before_app" ] \
   && ! [[ "$staged_app" > "$remote_before_app" ]]; then
  die "refusing to shrink the offsite set without progress: staging $staged_count archives against $remote_before_count already offsite, newest covex_app $staged_app is not newer than $remote_before_app"
fi

# ---- manifest, readme, and a loud record of anything excluded ----
( cd "$WORK/archives" && find . -maxdepth 1 -type f -name '*.age' | sort | xargs -r sha256sum ) \
  > "$WORK/archives/MANIFEST.sha256"
rm -f "$WORK/SKIPPED.txt"
if [ "${#SKIPPED[@]}" -gt 0 ]; then
  {
    echo "# Archives inside the window that were NOT shipped, and why."
    echo "# Over the ${MAX_FILE_MB} MB per-file ceiling. Recorded here rather than dropped silently."
    printf '%s\n' "${SKIPPED[@]}"
  } > "$WORK/SKIPPED.txt"
fi

cat > "$WORK/README.md" <<MD
# covex-backups

Offsite copies of the Covex box backups. **Ciphertext only.**

Every file under \`archives/\` is age-encrypted to a recipient whose private half is **not** on the
box and **not** in this repository. Without that key these files are noise. Never add the key here.

This repository is a **mirror of the newest ${DAYS} backup generations, not an archive.** Each sync
rebuilds the tree and force-pushes a single root commit, because age ciphertext cannot be delta
compressed and an append-forever history would grow by a full archive every night. There is
deliberately no history here; the box keeps 14 days locally.

Written automatically by \`covex-offsite.service\`, using a deploy key scoped to this repository
alone. \`archives/MANIFEST.sha256\` is generated from the shipped files, and every shipped file is
verified by re-downloading it from GitHub after the push and comparing its SHA-256 against the
original in /var/backups/covex.
MD

# ---- commit and push, but only when the tree actually changed ----
git add -A
pushed=no
if git diff --cached --quiet; then
  echo "no change since the last sync - verifying what is already offsite"
else
  # A ROOT commit (no parent) is what bounds the repository. A normal commit would leave every
  # superseded archive reachable from history, so pruning the working tree would free nothing and
  # the destination would still grow by a full archive every night.
  #
  # Built with plumbing rather than `git checkout --orphan <name>`, and that is not a style
  # preference. The working clone under /var/lib is PERSISTENT, so after the first push it is
  # already sitting on the orphan branch, and the second push dies on "a branch named 'sync'
  # already exists". Every test that pushed had started from a fresh clone, so the failure was
  # invisible until the working clone was inspected directly: the leg would have gone green on the
  # day it was installed and broken the next morning, the first time the window actually slid.
  # write-tree plus commit-tree carries no branch state and cannot develop that fault.
  tree=$(git write-tree) || die "could not write the archive tree"
  commit=$(git commit-tree "$tree" \
    -m "offsite sync $(date -u +%FT%TZ) (${staged_count} archives, newest ${staged_app})") \
    || die "commit failed"
  git push --quiet --force origin "$commit:refs/heads/main" 2>/dev/null || die "push failed"
  git reset --quiet --hard "$commit" 2>/dev/null || true
  pushed=yes
fi

# ================= THE GATE: read back what GitHub actually stored =================
TMP=$(mktemp -d) || punt "cannot make a temp dir"
trap 'rm -rf "$TMP"' EXIT
git clone --quiet --depth 1 "$REPO" "$TMP/verify" 2>/dev/null || punt "verification clone failed"

verified=0
for f in "${SRC_FILES[@]}"; do
  name=$(basename "$f")
  remote_file="$TMP/verify/archives/$name"
  [ -f "$remote_file" ] || die "VERIFY FAILED: $name is not in the remote after the sync"
  local_sum=$(sha256sum "$f" | awk '{print $1}')
  remote_sum=$(sha256sum "$remote_file" | awk '{print $1}')
  [ "$local_sum" = "$remote_sum" ] \
    || die "VERIFY FAILED: checksum mismatch for $name (source $local_sum vs remote $remote_sum)"
  verified=$(( verified + 1 ))
done
[ "$verified" -eq "${#SRC_FILES[@]}" ] || die "VERIFY FAILED: only $verified of ${#SRC_FILES[@]} archives verified"

# ---- bound the LOCAL clone, now that the remote is proven to hold the new tree ----
# The root-commit design above bounds the REMOTE: GitHub only ever keeps the one force-pushed
# commit's objects. It did not bound this persistent working clone. `git reset --hard` above
# orphans yesterday's commit, the reflog keeps it alive, and nothing ever pruned, so every night's
# ~70 MB ciphertext blob stayed on disk as a loose object forever. Measured 2026-09-05: 292 loose
# objects, 1.41 GiB, against 6 packed objects totalling 3.7 KiB; 276 of them (1,271 MiB) reachable
# from nothing but the reflog. That is the whole of the "offsite repo growth" that was being
# read as a retention problem. It is hygiene, and it belongs HERE, after the verify gate, so the
# only commit left reachable is the one GitHub has just been proven to hold byte for byte.
# The working tree (archives/) is not an object store and is untouched; the restore drill reads it.
if [ "$pushed" = yes ]; then
  git reflog expire --expire=now --all 2>/dev/null || true
  git gc --prune=now --quiet 2>/dev/null || echo "note: local gc failed; the sync itself is verified, this only affects disk"
fi

remote_count=$(find "$TMP/verify/archives" -maxdepth 1 -type f -name '*.age' | wc -l)
[ "$remote_count" -eq "$staged_count" ] \
  || die "VERIFY FAILED: remote holds $remote_count archives, this run shipped $staged_count"

# ---- runway against the per-file ceiling, printed every run so the deadline is never a surprise ----
app_mb=$(( $(stat -c%s "$shipped_app") / 1048576 ))
warn=""
[ "$app_mb" -ge "$WARN_FILE_MB" ] \
  && warn=" WARN newest covex_app is ${app_mb}MB of the ${MAX_FILE_MB}MB ceiling - plan the move to object storage"
skipped_note=""
[ "${#SKIPPED[@]}" -gt 0 ] && skipped_note=" skipped=${#SKIPPED[@]} (over ${MAX_FILE_MB}MB, see SKIPPED.txt)"

printf 'PASS %s %s archives (%sMB) over %s generations, newest %s (%sh old, %sMB/%sMB), pushed=%s, all re-downloaded and sha256 matched%s%s\n' \
  "$(date -u +%FT%TZ)" "$remote_count" "$(( total_bytes / 1048576 ))" "${#DATES[@]}" \
  "$(basename "$shipped_app")" "$age_h" "$app_mb" "$MAX_FILE_MB" "$pushed" "$skipped_note" "$warn" > "$STATUS"
cat "$STATUS"
