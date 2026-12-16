# Covex node guard (disk, memory, inode and node health watchdog)

Automatic watchdog for the Covex server.

## Why
On 16 Dec 2026 the /tmp tmpfs (7.7 GB) filled to 100 percent, mostly with about 6.8 GB of old site build copies from publishes. covex-kaspad failed writing pruning temp files with "No space left on device" and restarted about every 40 s (NRestarts 80). Since then the node's temp files go to the data disk (/var/lib/kaspa-data, bind of /tmp/rusty-kaspa in the node mount namespace, plus TMPDIR drop-in for future starts). The guard adds the automatic prevention on top.

## Files
| Path | What |
| --- | --- |
| /usr/local/sbin/covex-disk-guard.sh | the guard, `--dry-run` supported |
| /etc/systemd/system/covex-disk-guard.service | oneshot, Nice 10, idle IO, 15 min timeout |
| /etc/systemd/system/covex-disk-guard.timer | every 5 min (OnCalendar=*:0/5), OnBootSec 2 min, Persistent=true, enabled |
| /srv/covex/guard/status.json | status of the last real run (a routine can read it) |
| /srv/covex/guard/status.dry-run.json | status of the last dry run |
| /srv/covex/guard/guard.log | append-only log, self rotating at 2 MB, keeps 10 gz copies |
| /srv/covex/guard/last-nrestarts | node restart counter from the previous run |
| /srv/covex/offload/<YYYYMMDD>/ | offload archive, bind mounted from /var/lib/kaspa-data/covex-offload (data disk), fstab entry with nofail |
| /srv/covex/offload.pre-bind-20261216/ | root disk copy of the first batch made before the bind, kept, not deleted |
| /etc/covex-guard-logrotate-rsyslog.conf | guard copy of the rsyslog logrotate config with "su root syslog" |
| /tmp/covex-studio-publish.sh | publish script, cleanup appended at the end |
| /srv/covex/guard/unit-backups-*/ | the old unused Oct 7 covex-disk-guard unit files |

## Thresholds
| Check | warn | danger |
| --- | --- | --- |
| disk used, / , /tmp, /srv | 80 percent | 90 percent |
| data disk /var/lib/kaspa-data | 80 percent | 90 percent (compress old offload batches only) |
| inodes | 80 percent | 90 percent (moves old /tmp build copies) |
| memory available | below 10 percent | below 5 percent (log only) |
| swap used | 60 percent | 85 percent (log only) |
| node | not active is danger, any restart since last run is warn, 3 or more is danger, node temp not on data disk is warn | |

level in status.json is the worst of all of these after the actions.

## What it moves (never deletes)
When any disk other than the data disk is at warn or danger, and no publish is running (fresh /tmp/covex-studio-loop.lock or a publish or overlay finish process):
1. /tmp directories named covex-studio-*, covex-studio-pubdist, covex-stage-studio, *-dist, *-build, *-stage, sd-stage, sd-pubbak, older than 1 h at warn or 20 min at danger (nothing inside newer), not open by any process (one lsof snapshot plus process cwd), not named keep, lock, live, rollback, secret or guard, and not holding .sh or COORDINATION.md files. Moved to /srv/covex/offload/<date>/tmp/.
2. journald vacuumed to 1G.
3. rotated logs over 20 MB compressed in place, active syslog, auth, nginx logs over 5 MB rotated with their own logrotate config (rotated copies kept).
4. site releases in /var/www/covex-releases beyond the newest 3, and wallet releases in /opt/covex-wallet/releases beyond the newest 6, except the live one, any target of a symlink in /var/www or /opt/covex-wallet/web (rollback and pinned links), any release named in the last 300 KB of COORDINATION.md, anything changed in the last 2 h, anything in use. Moved to /srv/covex/offload/<date>/site-releases or wallet-releases.

Never touched: node data, /srv/covex/app, backups, /srv/covex/tmp-offload-20261216, /srv/covex/tmp-archive-*, nginx, Docker, the live releases. It never restarts or kills anything.

Safe move: cp -a into a hidden .partial dir, compare entry count and bytes, rename into place, compare again, recheck the source did not change or get opened, only then remove the source. Any failure keeps the source. Each offload folder has MANIFEST.txt with original and new path, to restore use cp -a.

If the offload is not mounted on the data disk, the guard tries to mount it and otherwise moves nothing.

Runs never overlap: flock on /srv/covex/guard/guard.lock.

## Publish cleanup
After a successful publish, /tmp/covex-studio-publish.sh moves /tmp/covex-studio-pubdist and /tmp/covex-stage-studio to /srv/covex/offload/<date>/publish/<name>-<HHMMSS> with the same copy, verify, then remove pattern. Failures are printed and ignored, the exit code is unchanged, and it runs while the publish lock is still held. Only runs on success because earlier failures exit before the end. The layout gate reads the stage before the flip, so it is not affected. Backups: /tmp/covex-studio-publish.sh.bak-nodeguard-20261216T221103Z (original) and .bak-nodeguard2-* (first cleanup version, which had a pid bug and left two empty .partial dirs in offload/20261216/publish).

## Status
status.json fields: generated_at_utc, generated_at_cet, level (ok, warn, danger), filesystems (used before and after, inodes, avail), memory, swap, inodes, node (active_state, nrestarts, restarts_since_last_run, tmpdir_on_data_disk), actions, notes.

## Commands
    systemctl list-timers covex-disk-guard.timer
    /usr/local/sbin/covex-disk-guard.sh --dry-run
    cat /srv/covex/guard/status.json
    tail -50 /srv/covex/guard/guard.log

## Older disk-guard.timer (disabled)
The server also had disk-guard.timer (every 2 minutes, /usr/local/sbin/disk-guard.sh, from 19 Nov 2026). It deleted site releases beyond the newest 5 (about 2.3 GB each, last deletion 16 Dec 22:14 UTC) and ran docker builder prune when root had under 30 GB free. That conflicts with move only, so it was disabled and stopped on 16 Dec 2026 at 23:20 CET. Its unit files and script are backed up in /srv/covex/guard/unit-backups-disk-guard-old-*/ and left in place, not deleted. covex-disk-guard.timer is now the only disk guard. Side effect: the Docker build cache (about 8.6 GB) is no longer pruned automatically, and the guard never touches Docker, so watch /srv/covex/guard/status.json for root usage.

## Root disk
/ and /srv are the same root disk (/dev/sda1). It is checked with the same 80 percent warn and 90 percent danger thresholds. Its offload destination is /srv/covex/offload, which is bind mounted from the data disk /var/lib/kaspa-data/covex-offload, so moving off root really frees root space. On 16 Dec 23:20 CET root was 83 percent used, 25 GB free, level warn.
