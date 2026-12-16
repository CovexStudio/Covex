#!/bin/sh
# Covex /dev/null guard. Keeps /dev/null as root:root 0666 so covex-backend (user covex,
# PrivateDevices=true) can start toccata-exec for the engine pre-check.
# On 16 Dec 2026 an rsync -a of a deploy:deploy 0644 file onto /dev/null copied that
# file's owner and mode, and every covenant broadcast check was refused.
# Restarts only covex-backend, and only when the backend's private /dev/null is wrong.
# Never touches kaspad. Sends no alerts.
set -u
LOG=/srv/covex/guard/devnull-guard.log
N=/dev/null
log() { echo "$(date -u +%FT%TZ) $*" >> "$LOG" 2>/dev/null || true; }
fixed=0
if [ ! -c "$N" ]; then
  log "/dev/null is missing or not a character device; not changing it"
  exit 0
fi
owner=$(stat -c '%U:%G' "$N"); mode=$(stat -c '%a' "$N")
if [ "$owner" != "root:root" ] || [ "$mode" != "666" ]; then
  chown root:root "$N" && chmod 666 "$N" && fixed=1
  log "host /dev/null was $owner $mode; reset to $(stat -c '%U:%G %a' "$N")"
fi
# The backend sees its own copy of /dev, made when it starts.
if systemctl is-active --quiet covex-backend; then
  pid=$(systemctl show covex-backend -p MainPID --value)
  if [ -n "$pid" ] && [ "$pid" != "0" ] && [ -c "/proc/$pid/root/dev/null" ]; then
    pmode=$(stat -c '%a' "/proc/$pid/root/dev/null")
    pown=$(stat -c '%U:%G' "/proc/$pid/root/dev/null")
    if [ "$pmode" != "666" ]; then
      log "backend private /dev/null is $pown $pmode (host fixed=$fixed); restarting covex-backend only"
      systemctl restart covex-backend
      sleep 2
      pid=$(systemctl show covex-backend -p MainPID --value)
      log "after restart: backend $(systemctl is-active covex-backend), private /dev/null $(stat -c '%U:%G %a' "/proc/$pid/root/dev/null" 2>/dev/null)"
    fi
  fi
fi
exit 0
