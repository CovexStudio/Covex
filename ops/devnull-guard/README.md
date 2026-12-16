# Covex /dev/null guard

Keeps `/dev/null` as `root:root 0666` so `covex-backend` (runs as `covex`, `PrivateDevices=true`) can start `toccata-exec` for the engine pre-check.

On 16 Dec 2026 at 02:28 CET, a root `rsync -a` copied a `deploy:deploy 0644` source file (`StudioIDE.jsx.bak-cc12-20261215T2340Z`) onto `/dev/null`, which took that file's owner, mode and mtime. After the next backend restart (13:38 CET) the backend could not open `/dev/null` for writing, and every covenant broadcast check was refused with "The covenant ids of the spent coins could not be read from the node."

Installed on the server:

| Repo file | Server path |
|---|---|
| `ops/devnull-guard/covex-devnull-guard.sh` | `/usr/local/sbin/covex-devnull-guard.sh` |
| `ops/devnull-guard/covex-devnull-guard.service` | `/etc/systemd/system/covex-devnull-guard.service` |
| `ops/devnull-guard/covex-devnull-guard.timer` | `/etc/systemd/system/covex-devnull-guard.timer` |
| `deploy/live-box/covex-backend.service.d/dev-null.conf` | `/etc/systemd/system/covex-backend.service.d/dev-null.conf` |

The timer runs every minute. It resets `/dev/null` if owner or mode drifted. If the backend's private `/dev/null` is not 0666, it restarts only `covex-backend`. It never touches kaspad and sends no alerts. Log: `/srv/covex/guard/devnull-guard.log`.
