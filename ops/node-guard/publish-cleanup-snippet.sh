
# 2026-12-16 node guard: after a successful publish, move this publish's own build copies out of the
# /tmp tmpfs onto the data disk, so old build copies can never fill /tmp and crash the node again.
# Moved, never deleted: /srv/covex/offload/<date>/publish/. Any problem here is logged and ignored,
# the publish result and exit code stay exactly as before. Runs while the publish lock is still held.
guard_offload_build_copies() {
  local day dest d base stamp sig_a sig_b pid=$BASHPID
  day=$(date -u +%Y%m%d); stamp=$(date -u +%H%M%S)
  dest=/srv/covex/offload/$day/publish
  if ! mountpoint -q /srv/covex/offload; then mount /srv/covex/offload 2>/dev/null || true; fi
  if ! mountpoint -q /srv/covex/offload; then echo "guard cleanup: /srv/covex/offload is not mounted on the data disk, build copies kept in /tmp"; return 0; fi
  for d in /tmp/covex-studio-pubdist /tmp/covex-stage-studio; do
    [ -d "$d" ] && [ ! -L "$d" ] || continue
    base=$(basename "$d")
    mkdir -p "$dest" 2>/dev/null || { echo "guard cleanup: cannot create $dest, $d kept"; return 0; }
    rm -rf "$dest/.partial.$base.$pid"
    mkdir -p "$dest/.partial.$base.$pid" 2>/dev/null || { echo "guard cleanup: cannot write $dest, $d kept"; continue; }
    if cp -a "$d/." "$dest/.partial.$base.$pid/" 2>/dev/null; then
      sig_a=$(find "$d" -printf '%y %s %P\n' | sort | md5sum); sig_b=$(find "$dest/.partial.$base.$pid" -printf '%y %s %P\n' | sort | md5sum)
      if [ "$sig_a" = "$sig_b" ] && mv -T "$dest/.partial.$base.$pid" "$dest/$base-$stamp" && rm -rf -- "$d"; then
        echo "guard cleanup: moved $d to $dest/$base-$stamp"
        echo "$(date -u +%FT%TZ) $d -> $dest/$base-$stamp" >> "$dest/MANIFEST.txt"
      else
        rm -rf "$dest/.partial.$base.$pid"; echo "guard cleanup: verify failed, $d kept"
      fi
    else
      rm -rf "$dest/.partial.$base.$pid"; echo "guard cleanup: copy failed, $d kept"
    fi
  done
  echo "$(date -u +%FT%TZ) publish cleanup ran" >> /srv/covex/guard/guard.log 2>/dev/null || true
  return 0
}
guard_offload_build_copies || true
