# Operations Runbook

Everything here was verified against the running system, not copied from a design document. Where a
fact could change, the runbook tells you the command that re-checks it rather than asking you to
trust this page.

**A check you have never watched fail is not evidence.** Several procedures below end with a
deliberate breakage step. Do them at least once — a green tick from a check that cannot go red is
worse than no check, because it buys false confidence.

---

## 1. Is the service healthy?

```bash
curl -s https://api.covex.studio/status
```

Read four fields, in this order:

| Field | Good value | If it is wrong |
|---|---|---|
| `node_connected` | `true` | §2 — the node link is down and **payment verification is down with it** |
| `node_sync.mainnet.stalled` | `false` | §2 |
| `node_sync.mainnet.behind_daa` | small, near 0 | Indexing is lagging; check the node is syncing |
| `mainnet_covenants_enabled` | `true` | Mainnet indexing is switched off |

`mainnet_wrpc_configured` is **not** a health signal. It only reports that an environment variable
exists, and that variable is not the one the node client actually reads — see §2.

---

## 2. The node connection (and why it silently broke once)

The backend talks to its own Kaspa node over a websocket. If that link drops, the site keeps serving
but **the payment verifier stops confirming payments**, which is a money-path outage that looks like
nothing from outside.

**The trap (historical; the default is gone).** The client reads `KASPA_WRPC_URL`, whose built-in default
is `ws://127.0.0.1:17217` — a dead port. It does **not** read `KASPA_WRPC_URL_MAINNET`; that variable
is used only for a log line and the misleading status flag above. On 2026-08-04 the server had only
the latter set, so the backend dialled a closed port while `/status` cheerfully reported mainnet as
"configured". Since 2026-08-10 that default is deleted: `KASPA_WRPC_URL` is REQUIRED and the
backend refuses to boot without it (the third rung of the boot-refusal ladder in
`backend/src/main.rs`, pinned by `tests/boot_refusal.rs`), so this failure now announces itself
at start instead of indexing nothing against a dead port.

kaspad serves borsh wRPC on **17110** (`--rpclisten-borsh`), gRPC on 16110, peer-to-peer on 16111.

**Check what the process actually received:**

```bash
sudo sh -c "tr '\0' '\n' < /proc/$(systemctl show -p MainPID --value covex-backend)/environ" | grep KASPA
```

`KASPA_WRPC_URL=ws://127.0.0.1:17110` must be present. Note the `sudo sh -c` — with a bare
`sudo tr ... < file` the shell opens the file as *your* user, before sudo runs, and you get
permission denied.

**Fix:** add it to `/etc/covex/backend.env` (that file wins over systemd drop-ins on this box) and
`sudo systemctl restart covex-backend`. Confirm `node_connected` goes true within ~30 seconds.

---

## 3. Backups

Three timers, all on the box:

| Timer | When | What |
|---|---|---|
| `covex-backup.timer` | nightly 03:20 UTC | `pg_dump` of four databases + the legacy sqlite file |
| `covex-restore-drill.timer` | Sundays 04:10 UTC | restores a dump and checks the covenant row count |
| `covex-backup-encrypt.timer` | 06:00 UTC | age-encrypts each archive |

```bash
systemctl list-timers 'covex-*' --all
sudo cat /var/backups/covex/last-backup.txt
sudo cat /var/backups/covex/last-restore-drill.txt
```

Both status files must start with `PASS`. They are written **pessimistically** — `FAIL` goes in
first and is only overwritten at the end of a successful run, so a crash cannot leave a stale `PASS`.

**Counting archives.** The backup directory is mode 700 owned by `postgres`, so let root expand the
pattern:

```bash
sudo sh -c 'ls -1 /var/backups/covex/*.age | wc -l'
```

Running `sudo ls /var/backups/covex/*.age` instead returns **zero** — the shell expands the pattern
as your unprivileged user, which cannot read the directory, so it matches nothing and reports
"no backups" on a perfectly healthy system. This exact mistake caused a false alarm on 2026-08-04.

**The archives cannot be read on the server, by design.** They are encrypted to a key whose private
half lives only on the workstation and on paper. `age -d` on the box fails with
"no identity matched any of the recipients" — that is correct behaviour, not a fault.

---

## 4. Security posture you can verify yourself

```bash
bash deploy/postdeploy-check.sh <public-ip> https://api.covex.studio
```

Run it **from your own machine, never from the server** — from on the box everything looks like
loopback and nothing is actually tested.

It asserts that private ports refuse connections, that the origin only answers through Cloudflare,
that security headers are present, and that the API is serving.

**Prove the port probe can fail**, or its passes mean nothing:

```bash
IP=1.1.1.1; timeout 5 bash -c "</dev/tcp/${IP}/443" && echo "probe CAN see an open port"
```

If that prints nothing, `/dev/tcp` is unavailable in your shell and every previous green run was
vacuous.

**What should be listening:** 443/80 (public, Cloudflare ranges only), 22 (rate-limited), and on
loopback only — 5432 Postgres, 3006 the backend, 16110/17110 the node. Port 16111 is deliberately
public so other Kaspa nodes can peer.

---

## 5. Covenant data is verified against the chain, not remembered

`amount_kaspa` is the value a covenant held **when it was first indexed**. It is not current, and it
never was. Three separate columns carry three separate facts:

| Column | Meaning |
|---|---|
| `amount_kaspa` | value at deploy time |
| `is_active` | archival / reorg state — **nothing to do with money** |
| `current_balance_kas` | what the chain says now; `NULL` until checked |

`balance_checked_at = 0` means nobody has looked yet, and such rows are reported as neither funded
nor spent. Set `COVEX_BALANCE_REFRESH=1` to run the refresher, which walks stalest-first.

**Spot-check any covenant against the public chain:**

```bash
curl -s "https://api.kaspa.org/addresses/<covenant-address>/balance"
```

This is the check that matters, and anyone can run it. On 2026-08-04 it showed the 42 largest
"active" covenants were all empty — which is why these columns now exist.

---

## 6. Deploying the backend

Merging to `main` IS the deploy (since 2026-08-10, hosted CI retired by owner decision). Landing
is `ops\land.ps1`: it merges locally, runs the full local gate (`ops\ci-full.ps1`) on the merged
tree, and pushes `main` together with an annotated `gate-pass/<sha12>` tag only on exit 0. On
the box, `covex-autodeploy.timer` polls `main` every five minutes, verifies the tag, builds
backend and frontend from that exact source, and runs `deploy/install-binary.sh` for what it
built - if and only if the box is well enough to take it. The installer re-checks the checksum,
the ELF header and the shared libraries **before** touching the live binary, keeps the previous
one, restarts, waits for `/status` to report the commit it was told to expect, and rolls back
automatically if it does not. A deploy therefore ends with a healthy service on the new binary
or a healthy service on the old one, never with a broken one and no way back. The full
precondition list, quarantine behaviour and kill switch are in
[deploy/server/AUTODEPLOY.md](../deploy/server/AUTODEPLOY.md); the keyboard-time procedure is
[deploy/SESSION-A-RUNBOOK.md](../deploy/SESSION-A-RUNBOOK.md).

The manual fallback, `bash deploy/ship-backend.sh`, still speaks the retired hosted-CI artifact
protocol: it can only ship commits whose artifacts predate 2026-08-08 and are inside the 30 day
retention window. Treat it as a recovery tool with a shrinking reach until it is re-plumbed.

**Why nothing pushes to the box.** Deploying from a workflow means an SSH credential for this
box in repository secrets, which would put root on the machine that runs the node, the database
and the payment verifier one workflow file away from anyone who can push one. So the box pulls:
no credential for it exists anywhere else, and nothing outside gains power over it. The full
argument is at the top of `deploy/server/covex-autodeploy.sh`.

**What makes a stale deploy loud.** This is the failure that hid for weeks: on 2026-08-05 the box
was found running a binary fifty commits behind `main`, with nothing red anywhere.

- Every five minutes the auto-deployer writes its verdict to
  `/var/lib/covex-autodeploy/last-run.txt` - deployed, up to date, or a named refusal.
- Every 30 minutes the deploy-freshness check in `deploy/server/covex-selfcheck.sh` demands that
  verdict is fresh (a dead deploy loop is itself an alarm) and compares what production serves,
  backend `/status` commit and frontend `build-info.json` commit both, against `origin/main`.
  Past 24h of drift it goes **red**, which raises one tracked issue through the box's alert
  path.
- Run the same comparison yourself, any time, from anywhere:

```bash
bash scripts/check-deploy-freshness.sh
```

**Prove those checks can fail**, or their passes mean nothing:

```bash
bash deploy/server/covex-selfcheck.selftest.sh
bash scripts/check-deploy-freshness.selftest.sh
```

Each builds a synthetic history and fixture status files and demands red on every kind of drift:
behind and past the limit, running a commit that is not on `main`, reporting no commit at all,
a verdict file that stopped being written, and unable to observe at all. The first runs in the
local gate on every land.

And the one-line question, without any tooling:

```bash
curl -s https://api.covex.studio/status | grep -o '"git_commit_full":"[^"]*"'
```

Compare that against `git rev-parse origin/main`. If they differ, the box is behind.

---

## 7. What is missing, stated plainly

- **No alerting.** `OnFailure=` is empty on both backup units and no handler exists. A failed backup
  is silent outside the journal. Until that is fixed, §3 must be run by a human on a schedule.
- **The deploy is not automatic** (§6) - by decision, not by omission. The cost of that decision is
  that shipping needs a human with the box key; the drift it used to cause is now alarmed.
- **The staleness alarm depends on GitHub's scheduler.** GitHub silently disables scheduled
  workflows in a repository with 60 days of no commits. If the repo goes quiet for two months,
  check the Actions tab and re-enable, or the six-hourly check is simply not running.
- **A pending `libc6` reboot** was outstanding as of 2026-08-04.
