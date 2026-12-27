# Historical single-source operator runbook

> **Archived instructions for older installations only.** Use the [paired release procedure](../docs/deployment.md) for current releases. Keep the old timer inactive. Do not follow the installation, trigger or rollback commands below on paired systems.

This is the owner's keyboard-time procedure. Every command is run by a human: from the
workstation that holds the box key, or, where marked **on the box**, inside an ssh session.
Documenting the ssh commands here is deliberate; this file is for the person who is allowed to
run them. Credentials are read by name (`COVEX_GITHUB`, `COVEX_HOST`, `COVEX_SSH_KEY`) and never
printed, per [the check rule](../CONTRIBUTING.md).

## Right now (as of 2026-08-10): hosted CI is retired, and this runbook changed under it

The billing block that used to sit here is resolved **by decision, not by payment**: hosted CI
stays unpaid and is retired. The 2026-08-09 "no commit can ship" state is over, because shipping
no longer involves hosted CI at all:

- **The merge authority is the full local gate.** `ops\land.ps1` merges your branch into `main`
  locally, runs `ops\ci-full.ps1` on the merged tree, and pushes `main` together with an
  annotated `gate-pass/<sha12>` tag only on exit 0. The tag is the proof of grading.
- **The box builds from source.** `covex-autodeploy.timer` polls `main` every five minutes and
  builds backend and frontend ON THE BOX from the tagged commit
  ([server/AUTODEPLOY.md](server/AUTODEPLOY.md)). No artifact is downloaded from anywhere.
- **The staleness watchdog lives on the box too.** `covex-selfcheck.sh` compares what production
  serves against `origin/main` every 30 minutes and alerts once a gap outlasts its grace period.
  The retired 6-hourly hosted watcher is gone with the workflows that ran it.

One consequence to know before using section 5: `ship-backend.sh` and `ship-frontend.sh` still
speak the retired artifact protocol, so they can only ship commits whose artifacts were
published before 2026-08-08 and are inside the 30 day retention window. After that window they
ship nothing until they are re-plumbed to the source-build path.

---

## Before anything else: the node restart warning

**Never restart the Kaspa node blind.** `covex-kaspad` on this box is an archival node on the
money path. Restarting it while it is pruning, or close to a pruning point, risks a long resync
during which **payment verification is degraded or down**. None of the deploy tooling ever
restarts the node: `deploy/install-binary.sh` and the autodeploy restart `covex-backend` only,
and the autodeploy refuses to run at all if the node is unhealthy. If you believe the node
itself needs a restart, that is a separate decision, and you check pruning timing FIRST:

```bash
# on the box: is the node quiet, or is pruning/sync activity in progress right now?
sudo journalctl -u covex-kaspad --since "-30 min" --no-pager | grep -i -E "prun|sync|ibd" | tail -20
curl -s http://127.0.0.1:3006/status | python3 -c 'import json,sys; print(json.dumps(json.load(sys.stdin)["node_sync"], indent=2))'
```

`node_sync` holds one nested object per network, so a `grep -o` up to the first closing brace
shows only a fragment of the first network and hides the rest. python3 parses the whole object,
and it is already a hard dependency of this box: the autodeploy reads `/status` with it on every
tick, and [server/covex-autodeploy-install.sh](server/covex-autodeploy-install.sh) refuses to
install without it.

If pruning activity is present or recent, or `node_sync` shows anything but a settled, unstalled
tip, do not restart the node. Wait, re-check, and only act on a quiet node. When in doubt, do not
restart it at all in the same session as a deploy: one moving part at a time.

---

## 1. How shipping works now

Merging to `main` IS shipping, and landing is `ops\land.ps1`: it merges your branch into `main`
locally, runs the full local gate on the merged tree, and pushes `main` together with the
annotated `gate-pass/<sha12>` tag only on exit 0. `covex-autodeploy.timer` on the box then
verifies the tag, builds backend and frontend from that exact source, and installs what it
built, usually within minutes ([server/AUTODEPLOY.md](server/AUTODEPLOY.md)). Your default
Session A is therefore **verification, not shipping**: confirm the automation landed the commit
you merged.

The manual path ([ship-backend.sh](ship-backend.sh)) is the recovery and fallback route, for
exactly four situations (and see the Right-now note above: it still speaks the retired artifact
protocol, which bounds what it can ship today):

- deployment is paused by a structured control record or the timer unit is broken
- the commit you need is quarantined and you have decided, after reading why, to ship by hand
- the artifact for the commit expired (30 day retention) and you are shipping an older commit
- you need a specific commit that is not the head of `main`

## 2. Preconditions, for either path

1. **A `gate-pass/<sha12>` tag for the commit you expect to ship.** The tag is pushed by
   `ops\land.ps1` only after `ops\ci-full.ps1` exits 0 on exactly that tree; no tag, no build,
   no deploy. Prove it without touching the box:

```bash
git fetch -q origin main && git ls-remote origin "refs/tags/gate-pass/$(git rev-parse origin/main | cut -c1-12)"
```

   A line of output is the proof; empty output means the gate never went green on that commit.

2. For the manual path only: `COVEX_GITHUB`, `COVEX_HOST`, `COVEX_SSH_KEY` set in your shell,
   by name. `COVEX_HOST` already contains the user; never prepend one (the check rule).

## 3. Verifying an autodeploy landed (the default session)

From the workstation, no ssh needed:

```bash
git fetch origin main
git rev-parse origin/main
curl -s https://api.covex.studio/status | grep -o '"git_commit_full":"[^"]*"'
```

The two values must agree. `scripts/check-deploy-freshness.sh` runs the same comparison with
exit codes if you prefer a script. If they disagree, give a fresh merge five to ten minutes (the
timer ticks every five), then look at what the deployer last decided, **on the box**:

```bash
ssh -i "$COVEX_SSH_KEY" "$COVEX_HOST"
cat /var/lib/covex-autodeploy/last-run.txt
sudo journalctl -u covex-autodeploy.service -n 40 --no-pager
sudo cat /var/lib/covex-autodeploy/quarantine 2>/dev/null
sudo cat /srv/covex/bin/last-deploy.txt
```

Read the verdict line. A `SKIP` with a reason (node unhealthy, backup running, no gate-pass tag
yet, commit quarantined) is the system working: fix the reason or wait, do not force a manual
ship on top of it. A stale `last-run.txt` means the timer itself stopped; that is the thing to
repair, and `covex-selfcheck.sh` now alerts on exactly that within about 90 minutes.

## 4. When NOT to ship manually

- **An autodeploy may be in flight.** Within about ten minutes of a merge to `main`, assume the
  timer is racing you. A manual install that lands first turns the timer's next tick into a
  surprise second restart. If you must take over, park the automation first, **on the box**:

```bash
sudo covex-autodeploy-control.sh pause \
  --operator 'operator-name' \
  --reason 'manual recovery in progress' \
  --until '2026-09-20T12:00:00Z'
```

  and remove it when you are done:

```bash
sudo covex-autodeploy-control.sh resume
```

- **The commit is quarantined.** The quarantine exists because an install of that commit already
  failed and rolled back. Read the recorded reason before even considering overriding it.
- **The box refused for health reasons** (node down or resyncing, backup running, low disk).
  Every one of those refusals applies at least as strongly to a manual ship. Fix the box first.
- **There is no `gate-pass` tag for the commit.** The gate never went green on it, so the
  automation refuses it, and hand-shipping an ungraded commit is exactly the shortcut the tag
  exists to block. Land it properly with `ops\land.ps1` instead.

## 5. The manual ship path (fallback)

From the workstation, in increasing order of contact (artifact-era commands: see the Right-now
note at the top for what these can still ship):

```bash
bash deploy/ship-backend.sh --verify-only     # artifact exists and matches its sha256; no host contact
bash deploy/ship-backend.sh --check-only      # proves it WOULD install on the box; restarts nothing
bash deploy/ship-backend.sh                   # ship the tip of origin/main
bash deploy/ship-backend.sh <commit>          # ship a specific commit CI built
```

The installer it runs on the box ([install-binary.sh](install-binary.sh)) re-verifies the sha256,
checks the ELF header and shared libraries before touching the live binary, keeps the previous
binary, restarts, and demands `/status` serve the exact commit it was told to expect. Its refusal
and rollback paths are exercised by [install-binary.selftest.sh](install-binary.selftest.sh).
If you paused the autodeploy in step 4, run `sudo covex-autodeploy-control.sh resume` afterwards.

## 6. Post-install verification, both paths

```bash
curl -s https://api.covex.studio/status | grep -o '"git_commit_full":"[^"]*"'
curl -s https://api.covex.studio/status | grep -o '"node_connected":[a-z]*'
```

The commit must be the one you shipped, and `node_connected` must be `true`; if it is false,
payment verification is down, see section 2 of
[../docs/OPERATIONS_RUNBOOK.md](../docs/OPERATIONS_RUNBOOK.md). **On the box**,
`sudo cat /srv/covex/bin/last-deploy.txt` must start with `PASS` and name the same commit.

## 7. Rolling back

The installer rolls back automatically when the new binary does not come up healthy, and the
autodeploy then quarantines the commit so it is not retried. A manual rollback is for the other
case: the deploy was healthy but the commit itself turns out to be bad.

**Step 1: park the automation, BEFORE touching the binary.** The race is real: the moment your
rollback lands, `/status.git_commit_full` differs from the head of `main` again, the bad commit is
not yet quarantined, and the box reports healthy, which is exactly the state the autodeploy
exists to correct. The timer ticks every five minutes, so a tick landing between your rollback
and your quarantine line reinstalls the bad binary while you are still typing. Section 4
already teaches park-first for any manual takeover; a rollback is one. **On the box:**

```bash
sudo covex-autodeploy-control.sh pause \
  --operator 'operator-name' \
  --reason 'rollback in progress' \
  --until '2026-09-20T12:00:00Z'
```

Leave `covex-autodeploy.timer` enabled and active. Its ticks prove the loop still runs while the
structured record refuses installs. The mandatory deadline prevents an undocumented permanent
stop, and the self-check reports expired or malformed records.

**Step 2: quarantine the bad commit**, so the automation cannot converge back to it once
unparked (full 40-character sha, then a space, then your reason):

```bash
sudo sh -c 'echo "<full-sha> manually rolled back: <reason>" >> /var/lib/covex-autodeploy/quarantine'
```

Verify the line landed: `sudo grep "<full-sha> " /var/lib/covex-autodeploy/quarantine`. The match
is on the full sha followed by a space; a short sha will not protect you.

**Step 3: the rollback itself:**

```bash
sudo install -m 755 -o root -g root /srv/covex/bin/covex-backend.prev /srv/covex/bin/covex-backend
sudo systemctl restart covex-backend
curl -s http://127.0.0.1:3006/status | grep -o '"git_commit_full":"[^"]*"'
```

**Step 4: converge and unpark.** Fix or revert the commit on `main` so the automation has
something good to converge to, then run `sudo covex-autodeploy-control.sh resume`. There is exactly one
previous binary (`.prev`), so a rollback of a rollback needs the manual ship path with an older
commit.
