#!/bin/bash
# covex-disk-guard: keeps the Covex server disks, especially the /tmp tmpfs, from filling up,
# so the Kaspa node (covex-kaspad) never fails again with "No space left on device".
# Installed 2026-12-16.
#
# Runs every 5 minutes from covex-disk-guard.timer. Fully automatic and self-sufficient:
#   * moves (never deletes) old Covex build copies and publish leftovers to the data disk
#   * moves old site and wallet releases that are not live, not a rollback target and not referenced
#   * vacuums the journal to a size cap and rotates large logs (rotated copies are kept)
#   * compresses old offload batches if the data disk itself gets high (never deletes them)
#   * records memory, swap and inode pressure and node health (log only, never kills or restarts anything)
#   * rotates its own log
# Safe move: copy with cp -a into a .partial dir, verify (file count and bytes), rename into place,
# verify again, and only then remove the source. If anything fails the source stays untouched.
# Usage: covex-disk-guard.sh [--dry-run]
set -uo pipefail
export LC_ALL=C
umask 022

DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1

STATE=${GUARD_STATE:-/srv/covex/guard}
OFFLOAD_ROOT=${GUARD_OFFLOAD:-/srv/covex/offload}
TMPD=${GUARD_TMP:-/tmp}
DATA_MOUNT=${GUARD_DATA_MOUNT:-/var/lib/kaspa-data}
FS_LIST=${GUARD_FS_LIST:-"/ /tmp /srv /var/lib/kaspa-data"}
SITE_RELEASES=${GUARD_SITE_RELEASES:-/var/www/covex-releases}
SITE_LIVE=${GUARD_SITE_LIVE:-/var/www/covex}
SITE_LINKDIR=${GUARD_SITE_LINKDIR:-/var/www}
WALLET_RELEASES=${GUARD_WALLET_RELEASES:-/opt/covex-wallet/releases}
WALLET_LIVE=${GUARD_WALLET_LIVE:-/opt/covex-wallet/web/dist}
WALLET_LINKDIR=${GUARD_WALLET_LINKDIR:-/opt/covex-wallet/web}
PUBLISH_LOCK=/tmp/covex-studio-loop.lock
COORD=${GUARD_COORD:-/srv/covex/studio/COORDINATION.md}

WARN=${GUARD_WARN:-80}
DANGER=${GUARD_DANGER:-90}
INODE_WARN=80
INODE_DANGER=90
MEM_WARN=10
MEM_DANGER=5
SWAP_WARN=60
SWAP_DANGER=85
KEEP_SITE=${GUARD_KEEP_SITE:-3}
KEEP_WALLET=${GUARD_KEEP_WALLET:-6}
TMP_AGE_WARN_MIN=${GUARD_TMP_AGE_WARN_MIN:-60}
TMP_AGE_DANGER_MIN=${GUARD_TMP_AGE_DANGER_MIN:-20}
JOURNAL_CAP=1G
LOG_ROTATE_BYTES=$((5*1024*1024))
GUARD_LOG_MAX=$((2*1024*1024))
GUARD_LOG_KEEP=10

mkdir -p "$STATE" 2>/dev/null
LOG=$STATE/guard.log
STATUS=$STATE/status.json
RUN_ID=$(date -u +%Y%m%dT%H%M%SZ)
TODAY=$(date -u +%Y%m%d)
ACTIONS_FILE=$(mktemp)
NOTES_FILE=$(mktemp)
trap 'rm -f "$ACTIONS_FILE" "$NOTES_FILE" "${OPEN_LIST:-}"' EXIT

tag() { if [ $DRY = 1 ]; then echo " [dry-run]"; fi; }
log() {
  echo "$(date -u +%FT%TZ) [$RUN_ID]$(tag) $*" >> "$LOG"
  [ "${GUARD_VERBOSE:-0}" = 1 ] && echo "$(date -u +%FT%TZ)$(tag) $*"
  return 0
}
note() { echo "$*" >> "$NOTES_FILE"; log "note: $*"; }
action() { echo "$*" >> "$ACTIONS_FILE"; log "action: $*"; }

exec 9>"$STATE/guard.lock"
if ! flock -n 9; then
  echo "$(date -u +%FT%TZ) [$RUN_ID] another guard run holds the lock, skipping" >> "$LOG"
  exit 0
fi

rotate_own_log() {
  [ -f "$LOG" ] || return 0
  local sz; sz=$(stat -c %s "$LOG" 2>/dev/null || echo 0)
  [ "$sz" -gt "$GUARD_LOG_MAX" ] || return 0
  [ $DRY = 1 ] && return 0
  local i
  for ((i=GUARD_LOG_KEEP; i>=1; i--)); do
    if [ -f "$LOG.$i.gz" ]; then
      if [ $i -ge $GUARD_LOG_KEEP ]; then rm -f "$LOG.$i.gz"; else mv -f "$LOG.$i.gz" "$LOG.$((i+1)).gz"; fi
    fi
  done
  cp -a "$LOG" "$LOG.1" && gzip -f "$LOG.1" && : > "$LOG"
  return 0
}

fs_source() { df -P "$1" 2>/dev/null | awk 'NR==2 {print $1}'; }
fs_pct() {
  local m=$1
  local key="GUARD_FAKE_PCT_$(echo "$m" | tr -c 'A-Za-z0-9' '_' | sed 's/_*$//')"
  if [ -n "${!key:-}" ]; then echo "${!key}"; return; fi
  df -P "$m" 2>/dev/null | awk 'NR==2 {gsub("%","",$5); print $5}'
}
fs_inode_pct() { df -Pi "$1" 2>/dev/null | awk 'NR==2 {gsub("%","",$5); print $5}'; }
fs_avail_kb() { df -P "$1" 2>/dev/null | awk 'NR==2 {print $4}'; }
mounted() { findmnt -rn --target "$1" >/dev/null 2>&1; }
level_rank() { case "$1" in danger) echo 2;; warn) echo 1;; *) echo 0;; esac; }
max_level() { if [ "$(level_rank "$1")" -ge "$(level_rank "$2")" ]; then echo "$1"; else echo "$2"; fi; }

declare -A PCT IPCT SRC PCT_AFTER
DISK_LEVEL=ok
DATA_LEVEL=ok
INODE_LEVEL=ok
PRESSURED=()
DATA_SRC=$(fs_source "$DATA_MOUNT")
for m in $FS_LIST; do
  mounted "$m" || { note "filesystem $m not found, skipped"; continue; }
  p=$(fs_pct "$m"); ip=$(fs_inode_pct "$m")
  [ -n "$p" ] || continue
  PCT[$m]=$p; IPCT[$m]=${ip:-0}; SRC[$m]=$(fs_source "$m")
  l=ok
  [ "$p" -ge "$WARN" ] && l=warn
  [ "$p" -ge "$DANGER" ] && l=danger
  il=ok
  [ "${ip:-0}" -ge "$INODE_WARN" ] && il=warn
  [ "${ip:-0}" -ge "$INODE_DANGER" ] && il=danger
  INODE_LEVEL=$(max_level "$INODE_LEVEL" "$il")
  if [ "${SRC[$m]}" = "$DATA_SRC" ]; then
    DATA_LEVEL=$(max_level "$DATA_LEVEL" "$l")
  else
    DISK_LEVEL=$(max_level "$DISK_LEVEL" "$l")
    [ "$l" != ok ] && PRESSURED+=("$m")
  fi
done

# the offload must live on the data disk; if the bind mount is missing, remount it, else do not move
OFFLOAD_OK=1
if [ "${GUARD_SKIP_OFFLOAD_MOUNT_CHECK:-0}" != 1 ]; then
  if ! mountpoint -q "$OFFLOAD_ROOT" || [ "$(fs_source "$OFFLOAD_ROOT")" != "$DATA_SRC" ]; then
    [ $DRY = 1 ] || mount "$OFFLOAD_ROOT" >>"$LOG" 2>&1 || true
    if ! mountpoint -q "$OFFLOAD_ROOT" || [ "$(fs_source "$OFFLOAD_ROOT")" != "$DATA_SRC" ]; then
      OFFLOAD_OK=0
      note "offload $OFFLOAD_ROOT is not on the data disk, nothing will be moved this run"
    fi
  fi
fi

publish_running() {
  if [ -f "$PUBLISH_LOCK" ]; then
    local age=$(( $(date +%s) - $(awk '{print $2}' "$PUBLISH_LOCK" 2>/dev/null || echo 0) ))
    [ "$age" -lt 1200 ] && return 0
  fi
  pgrep -f 'covex-studio-publish|overlay-finish' >/dev/null 2>&1 && return 0
  return 1
}

OPEN_LIST=""
build_open_list() {
  OPEN_LIST=$(mktemp)
  if command -v lsof >/dev/null 2>&1; then
    lsof -nP -w -F n 2>/dev/null | grep '^n/' | cut -c2- | sort -u > "$OPEN_LIST" || true
  fi
  local c
  for c in /proc/[0-9]*/cwd /proc/[0-9]*/root; do readlink "$c" 2>/dev/null; done | grep '^/' | sort -u >> "$OPEN_LIST" || true
}
in_use() {
  local p=$1
  [ -n "$OPEN_LIST" ] || build_open_list
  grep -qF -- "$p" "$OPEN_LIST"
}

tree_sig() {
  if [ -d "$1" ]; then
    find "$1" -printf '%y %s %P\n' 2>/dev/null | awk '{n++; if ($1=="f") s+=$2} END {printf "%d %d", n+0, s+0}'
  else
    stat -c '1 %s' "$1"
  fi
}

protected_path() {
  case "$1" in
    /var/lib/kaspa-data|/var/lib/kaspa-data/*|/srv/kaspa-data|/srv/kaspa-data/*) return 0;;
    /srv/covex/app|/srv/covex/app/*|/srv/covex/backups|/srv/covex/backups/*|/srv/covex/studio/backups|/srv/covex/studio/backups/*) return 0;;
    /srv/covex/tmp-offload-20261216|/srv/covex/tmp-offload-20261216/*|/srv/covex/tmp-archive-*|/srv/covex/data|/srv/covex/data/*) return 0;;
    /etc/nginx|/etc/nginx/*|/var/lib/docker|/var/lib/docker/*|/var/lib/nginx|/var/lib/nginx/*) return 0;;
    "$OFFLOAD_ROOT"|"$OFFLOAD_ROOT"/*) return 0;;
  esac
  local live
  live=$(readlink -f "$SITE_LIVE" 2>/dev/null || true); [ -n "$live" ] && [ "$(readlink -f "$1")" = "$live" ] && return 0
  live=$(readlink -f "$WALLET_LIVE" 2>/dev/null || true); [ -n "$live" ] && [ "$(readlink -f "$1")" = "$live" ] && return 0
  return 1
}

safe_move() {
  local src=$1 destdir=$2 base dest part sig_src sig_dst sz
  if [ "$OFFLOAD_OK" != 1 ]; then note "offload unavailable, kept: $src"; return 1; fi
  base=$(basename "$src")
  if protected_path "$src"; then note "protected, not moved: $src"; return 1; fi
  [ -e "$src" ] || return 1
  [ -L "$src" ] && { note "symlink, not moved: $src"; return 1; }
  sz=$(du -sh "$src" 2>/dev/null | cut -f1)
  if [ $DRY = 1 ]; then action "would move $src ($sz) to $destdir/"; return 2; fi
  mkdir -p "$destdir" 2>>"$LOG" || { note "cannot create $destdir, source kept: $src"; return 1; }
  dest="$destdir/$base"
  [ -e "$dest" ] && dest="$destdir/$base.$(date -u +%H%M%S)"
  part="$destdir/.partial.$base.$$"
  rm -rf "$part"
  sig_src=$(tree_sig "$src")
  if [ -d "$src" ]; then
    mkdir -p "$part"
    if ! cp -a "$src/." "$part/" 2>>"$LOG"; then note "copy failed, source kept: $src"; rm -rf "$part"; return 1; fi
  else
    if ! cp -a "$src" "$part" 2>>"$LOG"; then note "copy failed, source kept: $src"; rm -rf "$part"; return 1; fi
  fi
  sig_dst=$(tree_sig "$part")
  if [ "$sig_src" != "$sig_dst" ]; then note "verify failed ($sig_src vs $sig_dst), source kept: $src"; rm -rf "$part"; return 1; fi
  if ! mv -T "$part" "$dest" 2>>"$LOG"; then note "rename into place failed, source kept: $src"; rm -rf "$part"; return 1; fi
  if [ "$(tree_sig "$dest")" != "$sig_src" ]; then note "verify after rename failed, source kept: $src"; return 1; fi
  if [ "$(tree_sig "$src")" != "$sig_src" ] || in_use "$src"; then note "source changed or opened during copy, source kept, copy kept at $dest"; return 1; fi
  if rm -rf -- "$src"; then
    action "moved $src ($sz) to $dest"
    [ -f "$destdir/MANIFEST.txt" ] || echo "# original -> offload copy. To restore: cp -a <copy> <original>" > "$destdir/MANIFEST.txt"
    echo "$(date -u +%FT%TZ) $src -> $dest" >> "$destdir/MANIFEST.txt"
    return 0
  fi
  note "could not remove source after verified copy: $src (copy kept at $dest)"
  return 1
}

tmp_candidates() {
  local age=$1 d b
  [ -d "$TMPD" ] || return 0
  for d in "$TMPD"/*; do
    [ -d "$d" ] && [ ! -L "$d" ] || continue
    b=$(basename "$d")
    case "$b" in
      *keep*|*KEEP*|*lock*|*live*|*rollback*|*secret*|*guard*) continue;;
      covex-studio-pubdist|covex-stage-studio|covex-studio-*|*-dist|*-build|*-stage|sd-stage|sd-pubbak) ;;
      *) continue;;
    esac
    find "$d" -maxdepth 1 -type f \( -name '*.sh' -o -name 'COORDINATION.md' \) | grep -q . && continue
    [ -n "$(find "$d" -maxdepth 0 -mmin +"$age" 2>/dev/null)" ] || continue
    [ -z "$(find "$d" -mmin -"$age" -print -quit 2>/dev/null)" ] || continue
    echo "$d"
  done
}

relieve_tmp_like() {
  local age=$1 d
  if publish_running; then note "publish running, /tmp build copies left alone this run"; return 0; fi
  while IFS= read -r d; do
    [ -n "$d" ] || continue
    if in_use "$d"; then note "in use, left alone: $d"; continue; fi
    safe_move "$d" "$OFFLOAD_ROOT/$TODAY/tmp"
  done < <(tmp_candidates "$age")
  return 0
}

referenced_targets() {
  local l
  for l in "$1"/* "$1"/.[!.]*; do
    [ -L "$l" ] || continue
    readlink -f "$l" 2>/dev/null
    readlink -m "$l" 2>/dev/null
  done
}

relieve_releases() {
  local rel=$1 live_link=$2 linkdir=$3 keep_n=$4 pattern=$5 label=$6
  [ -d "$rel" ] || return 0
  if publish_running; then note "publish running, $label releases left alone this run"; return 0; fi
  local live; live=$(readlink -f "$live_link" 2>/dev/null || true)
  [ -n "$live" ] && [ -d "$live" ] || { note "$label live target missing, releases left alone"; return 0; }
  local refs; refs=$(referenced_targets "$linkdir" | sort -u)
  local -a dirs=()
  local d
  while IFS= read -r d; do dirs+=("$d"); done < <(find "$rel" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\n' | sort -nr | awk '{print $2}')
  local i=0 b
  for d in "${dirs[@]}"; do
    b=$(basename "$d")
    [[ "$b" =~ $pattern ]] || continue
    i=$((i+1))
    [ $i -le "$keep_n" ] && continue
    [ "$(readlink -f "$d")" = "$live" ] && continue
    if printf '%s\n' "$refs" | grep -qxF "$(readlink -f "$d")"; then note "$label release $b is a rollback or pinned target, kept"; continue; fi
    if [ -f "$COORD" ] && tail -c 300000 "$COORD" | grep -q "$b"; then note "$label release $b named in recent coordination, kept"; continue; fi
    [ -n "$(find "$d" -mmin -120 -print -quit 2>/dev/null)" ] && continue
    in_use "$d" && { note "in use, left alone: $d"; continue; }
    safe_move "$d" "$OFFLOAD_ROOT/$TODAY/$label-releases"
  done
  return 0
}

relieve_journal() {
  [ "${GUARD_SKIP_SYSTEM:-0}" = 1 ] && return 0
  local used; used=$(journalctl --disk-usage 2>/dev/null | grep -oE '[0-9.]+[BKMGT]' | tail -1)
  if [ $DRY = 1 ]; then action "would vacuum journald (now $used) to $JOURNAL_CAP"; return 0; fi
  journalctl --vacuum-size=$JOURNAL_CAP >/dev/null 2>&1 && action "vacuumed journald (was $used) to $JOURNAL_CAP"
  return 0
}

relieve_logs() {
  [ "${GUARD_SKIP_SYSTEM:-0}" = 1 ] && return 0
  local f sz conf
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    if [ $DRY = 1 ]; then action "would compress rotated log $f"; continue; fi
    gzip "$f" && action "compressed rotated log $f"
  done < <(find /var/log -maxdepth 2 -type f \( -name '*.log.[0-9]' -o -name '*.[0-9]' \) ! -name '*.gz' -size +20M 2>/dev/null)
  for f in /var/log/syslog /var/log/kern.log /var/log/auth.log /var/log/fail2ban.log /var/log/nginx/access.log /var/log/nginx/error.log; do
    [ -f "$f" ] || continue
    sz=$(stat -c %s "$f" 2>/dev/null || echo 0)
    [ "$sz" -gt "$LOG_ROTATE_BYTES" ] || continue
    if [ $DRY = 1 ]; then action "would rotate large log $f ($((sz/1024/1024)) MB)"; continue; fi
    case "$f" in
      /var/log/nginx/*) conf=/etc/logrotate.d/nginx;;
      /var/log/fail2ban.log) conf=/etc/logrotate.d/fail2ban;;
      *) conf=/etc/logrotate.d/rsyslog;;
    esac
    [ -f "$conf" ] || continue
    # /var/log is group writable by syslog, which makes logrotate skip the rsyslog files unless told
    # which user to use. Use a guard copy of the config with "su root syslog"; the system config is untouched.
    runconf=$conf
    if [ "$conf" = /etc/logrotate.d/rsyslog ]; then
      runconf=/etc/covex-guard-logrotate-rsyslog.conf
      { echo "su root syslog"; cat "$conf"; } > "$runconf"
    fi
    if logrotate -f "$runconf" >>"$LOG" 2>&1; then action "rotated logs with $conf ($f was $((sz/1024/1024)) MB)"; fi
  done
  return 0
}

compress_offload() {
  [ -d "$OFFLOAD_ROOT" ] || return 0
  local b t p n_dir n_tar
  for b in "$OFFLOAD_ROOT"/*/; do
    b=${b%/}
    [[ "$(basename "$b")" =~ ^[0-9]{8}$ ]] || continue
    [ "$(basename "$b")" = "$TODAY" ] && continue
    [ -e "$b.tar.gz" ] && continue
    if [ $DRY = 1 ]; then action "would compress offload batch $b"; continue; fi
    t="$b.tar.gz"; p="$b.tar.gz.partial"
    if tar -C "$OFFLOAD_ROOT" -czf "$p" "$(basename "$b")" 2>>"$LOG" && tar -tzf "$p" >/dev/null 2>&1; then
      n_dir=$(find "$b" -type f | wc -l); n_tar=$(tar -tzvf "$p" | awk '$1 ~ /^-/' | wc -l)
      if [ "$n_dir" = "$n_tar" ]; then
        mv -T "$p" "$t" && rm -rf -- "$b" && action "compressed offload batch $b to $t ($n_dir files verified)"
      else
        note "offload compress verify mismatch for $b ($n_dir vs $n_tar), kept uncompressed"; rm -f "$p"
      fi
    else
      note "offload compress failed for $b, kept uncompressed"; rm -f "$p"
    fi
  done
  return 0
}

if [ "$DISK_LEVEL" != ok ]; then
  log "disk level $DISK_LEVEL on: ${PRESSURED[*]:-}"
  age=$TMP_AGE_WARN_MIN; [ "$DISK_LEVEL" = danger ] && age=$TMP_AGE_DANGER_MIN
  relieve_tmp_like "$age"
  relieve_journal
  relieve_logs
  relieve_releases "$SITE_RELEASES" "$SITE_LIVE" "$SITE_LINKDIR" "$KEEP_SITE" '^[0-9a-f]{12}-20[0-9]{6}T[0-9]{6}Z$' site
  relieve_releases "$WALLET_RELEASES" "$WALLET_LIVE" "$WALLET_LINKDIR" "$KEEP_WALLET" '^[0-9a-f]{12}$' wallet
fi
if [ "$DATA_LEVEL" != ok ]; then
  log "data disk level $DATA_LEVEL"
  compress_offload
fi
if [ "$INODE_LEVEL" != ok ] && [ "$DISK_LEVEL" = ok ]; then
  log "inode level $INODE_LEVEL"
  relieve_tmp_like "$TMP_AGE_WARN_MIN"
fi

MEM_LEVEL=ok
read -r mem_total mem_avail < <(awk '/^MemTotal:/ {t=$2} /^MemAvailable:/ {a=$2} END {print t, a}' /proc/meminfo)
mem_avail_pct=$(( mem_avail * 100 / (mem_total>0 ? mem_total : 1) ))
[ "$mem_avail_pct" -lt "$MEM_WARN" ] && MEM_LEVEL=warn
[ "$mem_avail_pct" -lt "$MEM_DANGER" ] && MEM_LEVEL=danger
read -r swap_total swap_free < <(awk '/^SwapTotal:/ {t=$2} /^SwapFree:/ {f=$2} END {print t, f}' /proc/meminfo)
swap_used_pct=0
[ "${swap_total:-0}" -gt 0 ] && swap_used_pct=$(( (swap_total - swap_free) * 100 / swap_total ))
SWAP_LEVEL=ok
[ "$swap_used_pct" -ge "$SWAP_WARN" ] && SWAP_LEVEL=warn
[ "$swap_used_pct" -ge "$SWAP_DANGER" ] && SWAP_LEVEL=danger
psi_mem=$(awk '/^some/ {for(i=1;i<=NF;i++) if ($i ~ /^avg60=/) {split($i,a,"="); print a[2]}}' /proc/pressure/memory 2>/dev/null)
oom_recent=0
if [ "${GUARD_SKIP_SYSTEM:-0}" != 1 ]; then
  oom_recent=$(journalctl -k --since "-10 min" --no-pager 2>/dev/null | grep -ciE 'out of memory|oom-kill' || true)
fi
[ "${oom_recent:-0}" -gt 0 ] && MEM_LEVEL=$(max_level "$MEM_LEVEL" warn)

NODE_STATE=${GUARD_NODE_STATE:-$(systemctl show covex-kaspad -p ActiveState --value 2>/dev/null)}
NODE_SUB=$(systemctl show covex-kaspad -p SubState --value 2>/dev/null)
NODE_RESTARTS=${GUARD_NODE_RESTARTS:-$(systemctl show covex-kaspad -p NRestarts --value 2>/dev/null)}
NODE_RESTARTS=${NODE_RESTARTS:-0}
PREV_RESTARTS=$(cat "$STATE/last-nrestarts" 2>/dev/null || echo "$NODE_RESTARTS")
DELTA=$(( NODE_RESTARTS - PREV_RESTARTS ))
[ $DELTA -lt 0 ] && DELTA=$NODE_RESTARTS
[ $DRY = 1 ] || echo "$NODE_RESTARTS" > "$STATE/last-nrestarts"
NODE_LEVEL=ok
[ "$NODE_STATE" = active ] || NODE_LEVEL=danger
[ "$DELTA" -gt 0 ] && NODE_LEVEL=$(max_level "$NODE_LEVEL" warn)
[ "$DELTA" -ge 3 ] && NODE_LEVEL=danger

NODE_TMP_OK=unknown
pid=$(systemctl show covex-kaspad -p MainPID --value 2>/dev/null || echo 0)
if [ "${pid:-0}" != 0 ] && [ -r "/proc/$pid/mountinfo" ]; then
  # Where does the node write rusty-kaspa temp files? Either $TMPDIR/rusty-kaspa or /tmp/rusty-kaspa
  # (PrivateTmp). The running node since 2026-12-16 has /tmp/rusty-kaspa bind mounted from the data disk.
  data_dev=$(findmnt -rn -o MAJ:MIN --target "$DATA_MOUNT" 2>/dev/null)
  nt=$(tr '\0' '\n' < "/proc/$pid/environ" 2>/dev/null | awk -F= '/^TMPDIR=/ {print $2}')
  tp="${nt:-/tmp}/rusty-kaspa"
  best=""; bestlen=-1
  while read -r maj dev mp; do
    case "$tp/" in "$mp"/*|"$mp/") if [ ${#mp} -gt $bestlen ]; then best=$dev; bestlen=${#mp}; fi;; esac
  done < <(awk '{print $1, $3, $5}' "/proc/$pid/mountinfo")
  if [ -n "$best" ] && [ "$best" = "$data_dev" ]; then NODE_TMP_OK=yes; else NODE_TMP_OK=no; fi
fi

AFTER_LEVEL=ok
for m in "${!PCT[@]}"; do
  p=$(fs_pct "$m"); PCT_AFTER[$m]=$p
  l=ok; [ "$p" -ge "$WARN" ] && l=warn; [ "$p" -ge "$DANGER" ] && l=danger
  AFTER_LEVEL=$(max_level "$AFTER_LEVEL" "$l")
done
LEVEL=$(max_level "$AFTER_LEVEL" "$INODE_LEVEL")
LEVEL=$(max_level "$LEVEL" "$MEM_LEVEL")
LEVEL=$(max_level "$LEVEL" "$SWAP_LEVEL")
LEVEL=$(max_level "$LEVEL" "$NODE_LEVEL")
[ "$NODE_TMP_OK" = no ] && LEVEL=$(max_level "$LEVEL" warn)

{
  echo "{"
  echo "  \"generated_at_utc\": \"$(date -u +%FT%TZ)\","
  echo "  \"generated_at_cet\": \"$(TZ=Europe/Copenhagen date +%FT%T%:z)\","
  echo "  \"run_id\": \"$RUN_ID\","
  echo "  \"dry_run\": $( [ $DRY = 1 ] && echo true || echo false ),"
  echo "  \"level\": \"$LEVEL\","
  echo "  \"disk_level_before\": \"$(max_level "$DISK_LEVEL" "$DATA_LEVEL")\","
  echo "  \"thresholds\": {\"disk_warn_pct\": $WARN, \"disk_danger_pct\": $DANGER, \"inode_warn_pct\": $INODE_WARN, \"inode_danger_pct\": $INODE_DANGER, \"mem_available_warn_below_pct\": $MEM_WARN, \"mem_available_danger_below_pct\": $MEM_DANGER, \"swap_used_warn_pct\": $SWAP_WARN, \"swap_used_danger_pct\": $SWAP_DANGER},"
  echo "  \"filesystems\": ["
  first=1
  for m in $FS_LIST; do
    [ -n "${PCT[$m]:-}" ] || continue
    [ $first = 1 ] || echo ","
    first=0
    printf '    {"mount": "%s", "device": "%s", "used_pct_before": %s, "used_pct_after": %s, "inode_used_pct": %s, "avail_mb": %s}' \
      "$m" "${SRC[$m]}" "${PCT[$m]}" "${PCT_AFTER[$m]:-${PCT[$m]}}" "${IPCT[$m]}" "$(( $(fs_avail_kb "$m") / 1024 ))"
  done
  echo
  echo "  ],"
  echo "  \"memory\": {\"available_pct\": $mem_avail_pct, \"level\": \"$MEM_LEVEL\", \"psi_some_avg60\": \"${psi_mem:-}\", \"oom_kills_last_10min\": ${oom_recent:-0}},"
  echo "  \"swap\": {\"used_pct\": $swap_used_pct, \"level\": \"$SWAP_LEVEL\"},"
  echo "  \"inodes\": {\"level\": \"$INODE_LEVEL\"},"
  echo "  \"node\": {\"unit\": \"covex-kaspad\", \"active_state\": \"$NODE_STATE\", \"sub_state\": \"$NODE_SUB\", \"nrestarts\": $NODE_RESTARTS, \"restarts_since_last_run\": $DELTA, \"level\": \"$NODE_LEVEL\", \"tmpdir_on_data_disk\": \"$NODE_TMP_OK\"},"
  echo "  \"offload_dir\": \"$OFFLOAD_ROOT\","
  echo "  \"actions\": $(python3 -c 'import json,sys; print(json.dumps([l for l in open(sys.argv[1]).read().splitlines() if l]))' "$ACTIONS_FILE"),"
  echo "  \"notes\": $(python3 -c 'import json,sys; print(json.dumps([l for l in open(sys.argv[1]).read().splitlines() if l]))' "$NOTES_FILE")"
  echo "}"
} > "$STATUS.tmp.$$"
if python3 -m json.tool "$STATUS.tmp.$$" >/dev/null 2>&1; then
  if [ $DRY = 1 ]; then mv -f "$STATUS.tmp.$$" "$STATE/status.dry-run.json"; else mv -f "$STATUS.tmp.$$" "$STATUS"; fi
else
  note "status json invalid, not replaced"; rm -f "$STATUS.tmp.$$"
fi

n_act=$(grep -c . "$ACTIONS_FILE" || true)
log "level=$LEVEL disks=$(for m in $FS_LIST; do [ -n "${PCT[$m]:-}" ] && printf '%s:%s%% ' "$m" "${PCT_AFTER[$m]:-${PCT[$m]}}"; done) node=$NODE_STATE restarts_delta=$DELTA mem_avail=${mem_avail_pct}% swap_used=${swap_used_pct}% actions=$n_act"
rotate_own_log
exit 0
