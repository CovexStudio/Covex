# Historical single-source deployment timer

> **Archived instructions for older installations only.** Use the [paired release procedure](../../docs/deployment.md) for current releases. Keep the old timer inactive. Do not follow the installation, trigger or rollback commands below on paired systems.

Production used to fall behind `main` and stay there. Fifty commits on 2026-08-05, twenty on
2026-08-08. The freshness alarm worked both times; an alarm is not a fix, because every merge still
needed a human at a keyboard, so the gap reopened as soon as nobody was looking.

This is the fix. The box asks GitHub what `main` is, every five minutes, verifies the commit
carries a `gate-pass/<sha12>` tag (the proof the FULL local gate went green on exactly that
tree), builds backend and frontend from that source ON THE BOX, and installs what it built - if
and only if it is well enough to take it.

**Since 2026-08-10 there is no CI artifact in this path.** Hosted CI is retired by owner
decision. The proof-of-grading is the annotated tag `ops/land.ps1` pushes after
`ops/ci-full.ps1` exits 0, and the build happens here, from the proven source, with `--locked`
pinning the dependency graph to the committed Cargo.lock. No compiled binary is ever uploaded
to this box (owner directive, same date).

---

## Why the box pulls instead of anything pushing

Deploying from outside means a credential for this box sitting somewhere else. This box holds
the mainnet node, Postgres, and the service that confirms payments. Anyone holding that
credential, or compromising whatever holds it, would be one step from all three.

So the direction is reversed. The box reaches out, and **nothing outside gains any power over
it**. The token this uses is the one `covex-alert.sh` has already read since 2026-08-05, so no
new secret was added to the money box either.

The other side of that sharing is that one deadline ends both. When the token lapses, this unit
stops deploying at the same moment the alerter loses the only channel it had for saying so, and
neither of them says anything on the way out. That is why `covex-selfcheck.sh` reads the token's
own expiry out of the response to the call it already makes, and fails at 21 days left.

That token should be scoped down. This unit needs exactly two things:

| Permission | Why |
|---|---|
| `contents: read` | read the head of `main`, list `gate-pass/*` tags, clone/fetch the source |
| `issues: write` | what the alerter already needed |

`actions: read` is no longer needed by THIS unit (the staging autodeploy still downloads CI
artifacts and keeps needing it until it moves to the same source-build path). Anything beyond
that is blast radius for no benefit.

---

## What has to be true before anything is installed

In order. Any one of these refuses the run, and a refusal exits 0 and files no alert, because an
alarm that fires when the system correctly declines to act is an alarm people mute.

1. **No active structured pause.** `/etc/covex/auto-deploy.disabled` is data with exactly four
   fields: `version=1`, `operator`, `reason`, and a UTC `expires_at`. A valid unexpired record
   parks deployment. An expired record resumes deployment and stays visible as a self-check
   failure until it is removed. A malformed record, including the old zero-byte switch, fails
   closed and makes the deploy unit fail loudly. A pause can be at most seven days by default
   (`COVEX_AUTODEPLOY_MAX_PAUSE_SECS=604800`); extending it requires a new explicit operator action.
2. **Only one run at a time.** `flock`, so a timer tick during a 60 second health wait cannot start
   a second install against the same binary path.
3. **There is something to do.** The full `/status.git_commit_full` differs from the full object id at
   the head of `main`; abbreviated hashes are never deployment identity. The legacy `git_commit`
   field remains eight characters for the already-installed deployer's bootstrap run only. A new
   deploy must publish `git_commit_full` before either installer can report success.
4. **The commit is not quarantined** (see below).
5. **The node is healthy.** `status` is `ok`, `node_connected` and
   `node_sync.mainnet.connected` are literally `true`, `node_sync.mainnet.stalled` is literally
   `false`, and `behind_daa` is zero. Anything unreadable, missing, truncated, or the string
   `"true"` instead of the boolean counts as unhealthy. The same checks run again after restart.
   A resyncing node means payment verification is already degraded, and restarting on top of that
   turns one incident into two.
6. **No backup is running.** `covex-backup`, `covex-backup-encrypt`, `covex-restore-drill`,
   `covex-offsite`. A restart mid-archive can leave a torn one.
7. **The box's other services are up.** `postgresql@18-main`, `nginx`, `covex-kaspad`.
8. **At least 12 GB free on `/`** (raised from 5 with the move to on-box builds: the persistent
   checkout and cargo target cache live here, and running out of disk mid-build next to Postgres
   is worse than refusing early).
9. **Under the rate limit.** 4 install attempts per hour, counting attempts rather than successes,
   so a crash loop is throttled as hard as a merge storm.
10. **The full local gate actually proved that commit.** The annotated tag `gate-pass/<sha12>`
    is pushed by exactly one path (`ops/land.ps1`, after `ops/ci-full.ps1` exits 0 on exactly
    that tree), so the annotated tag object plus its peeled target **existing is the proof it was
    tested**. The match is exact; a lightweight tag, prefix, missing peeled target, or peeled target
    for another commit never satisfies it.
11. **The checkout is at exactly that commit** (`git rev-parse HEAD` must equal the wanted sha
    before anything is built), the backend builds `--locked` against the committed Cargo.lock,
    and the sha256 of what was built is handed to `install-binary.sh`, which checks it again.
    A build failure QUARANTINES the commit: source that was green on the gate machine but does
    not build here is a difference someone must look at, not something to retry every 5 minutes.

On-box builds can run for long enough that the initial checks become stale. Immediately before
either installer changes production, the deployer rechecks the structured pause, the head of
`main`, mainnet status, backup units, and required services. A pause, new commit, backup, node lag,
or service failure that appears during the build discards that build without a restart.

Then `deploy/install-binary.sh` takes over, taken from the verified checkout **at the commit
being deployed**, never from a stale copy on the box. After the backend is confirmed serving
the exact full commit and the mainnet health invariants still pass, the frontend bundle built from
the same checkout (stamped via `COVEX_COMMIT_SHA`,
cross-checked by `install-frontend.sh` against `build-info.json`) is installed the same way. `/srv/covex/app` was found on 2026-08-08 sitting at `e9856794` with no
`deploy/` directory at all, which is exactly the stale-copy failure this avoids.
The binary installer records the previous runtime identity before mutation and will call a rollback
successful only after the restored process serves that same identity and passes the full mainnet
health verdict through a bounded readiness window. Restore, restart, identity, or health failure
stays red and explicitly requires intervention.

**The nginx site config travels with the commit too, and until 2026-08-14 it did not.**
`install-frontend.sh` reads it from `COVEX_SITE_CONF`, defaulting to `/tmp/covex-nginx-site.conf`
- the path `deploy/ship-frontend.sh` scp's it to on the **manual** path. This script never set
the variable and never wrote that file, so every autodeploy took the installer's other branch,
*"no site config supplied; keeping the one already installed"*, and left whatever config the last
manual ship had put there. Verified on the box that day: `/tmp/covex-nginx-site.conf` did not
exist, so the edge config had not been touched by a deploy since the 2026-08-09 cutover, and a
reviewed, merged, gate-passed change to `deploy/nginx-covex-site.conf` would have reached
production never. It is now passed from the verified checkout like the two installers, and a
checkout missing the file is refused rather than deployed with a config nobody reviewed. This
mattered immediately: the fix for the `www` POST-body outage that same day is a change to
exactly that file.

The installer keeps the previous binary, installs atomically, restarts, and demands the service come
back healthy **and serving the commit it was asked for**. If it does not, it puts the old binary back
and confirms that one is healthy.

---

## Quarantine, the thing that stops one bad deploy becoming an outage loop

If an install fails, the commit is written to `/var/lib/covex-autodeploy/quarantine` and is never
retried. Without this, a bad commit that rolls back is retried every five minutes, forever, and the
money daemon restarts twelve times an hour until somebody notices.

A quarantined commit is a **deliberate stop**. Read why, fix the commit or decide it is fine, then
clear it by hand:

```bash
sudo cat /var/lib/covex-autodeploy/quarantine
```

```bash
sudo rm /var/lib/covex-autodeploy/quarantine
```

---

## Operating it

Install with deployment paused for a named maintenance window. The timer remains enabled and
active so both systemd and the self-check can prove the loop still exists:

```bash
sudo /srv/covex/deploy-server/covex-autodeploy-install.sh --paused \
  --pause-operator 'operator-name' \
  --pause-reason 'planned maintenance' \
  --pause-until '2026-09-20T12:00:00Z'
```

Install or refresh it without creating a pause:

```bash
sudo /srv/covex/deploy-server/covex-autodeploy-install.sh
```

An unpaused refresh refuses before replacing files when the existing pause record is expired,
malformed, or the old zero-byte form. Choose `resume` explicitly or re-run the installer with
complete `--paused` metadata. This keeps an upgrade from turning legacy state into a five-minute
service failure loop.

Pause it. The deadline is mandatory and deployment resumes after that instant; the stale record
then stays red in `covex-selfcheck` until the operator clears it:

```bash
sudo covex-autodeploy-control.sh pause \
  --operator 'operator-name' \
  --reason 'incident investigation' \
  --until '2026-09-20T12:00:00Z'
```

Inspect or resume it:

```bash
sudo covex-autodeploy-control.sh status
sudo covex-autodeploy-control.sh resume
```

Do not stop or disable `covex-autodeploy.timer` for maintenance. The self-check grades
`systemctl is-enabled` and `systemctl is-active` independently and reports either state red.

See what it last decided, and why:

```bash
cat /var/lib/covex-autodeploy/last-run.txt; sudo journalctl -u covex-autodeploy.service -n 40 --no-pager
```

Run it once by hand, right now:

```bash
sudo systemctl start covex-autodeploy.service; sudo journalctl -u covex-autodeploy.service -n 40 --no-pager
```

Exercise everything except the install itself:

```bash
sudo COVEX_AUTODEPLOY_DRY_RUN=1 /usr/local/sbin/covex-autodeploy.sh
```

---

## What it does NOT do

- **It does not download binaries.** It builds, on this box, from the tagged source; the two
  bullets that used to sit here ("it does not build", "it does not deploy the frontend") died
  with the 2026-08-10 move to on-box builds. Backend and frontend both come from the same
  verified checkout now.
- **It does not write to the issue tracker on success.** The "[ops] a backend deploy is pending"
  issue was owned by the retired hosted-CI workflow `deploy-backend.yml` and nothing raises that
  title any more. Pending-ness is visible in `last-run.txt`, and a lasting gap is escalated by
  the deploy-freshness check in `covex-selfcheck.sh` through this box's alert path.
- **It does not alert on refusals.** Only a deploy that was attempted and did not end healthy exits
  non-zero, which fires `OnFailure=covex-alert@%n.service`, the same delivery path every other unit
  here uses and the only one proven to work.

---

## Grading it

`covex-autodeploy.selftest.sh` runs as a step of `scripts/ci-local.sh` (which the full local gate
`ops/ci-full.ps1` runs on every land) and needs no root, no network and no systemd. It drives the
decision functions with the shapes a real box produces when it is unwell, including the exact
`/status` payload served during the 2026-08-08 resync, and demands a refusal for every one; it also
runs the whole script end to end against a fake GitHub that answers 401, and demands a non-zero
exit, a FATAL line and a FAIL verdict, because a correct verdict function is worth nothing if the
plumbing around it swallows the verdict.

It has been watched failing, which is the only reason to trust it. Three mutations were planted and
each turned it red:

| Mutation | Result |
|---|---|
| `node_verdict` always returns OK | 13 of 22 cases failed |
| the quarantine match drops its trailing space, so a short sha matches a full one | 1 case failed |
| an active structured pause is bypassed | 1 case failed |
| a pause loses its reason, operator, or expiry | the malformed-record cases failed |
| the timer reports disabled or inactive | the independent timer-state cases failed |

Restoring the file returned it to `passed=22 failed=0`.
