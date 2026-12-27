# Operations Runbook

This guide combines historical observations and operating procedures. Confirm the installed units and current release before relying on them. Exercise failure paths on a disposable fixture.

---

## 1. Is the service healthy?

```bash
curl -s https://api.covex.studio/status
```

Start with these fields.

| Field | Good value | If it is wrong |
|---|---|---|
| `node_connected` | `true` | §2. The node link is down and **payment verification is down with it** |
| `node_sync.mainnet.stalled` | `false` | §2 |
| `node_sync.mainnet.submit_ready` | `true` | Check node identity, synchronization and advancing observations in §7 |
| `node_sync.mainnet.behind_daa` | small, near 0 | Indexing is lagging; check the node is syncing |
| `mainnet_covenants_enabled` | `true` | Mainnet indexing is switched off |

`mainnet_wrpc_configured` only indicates that the mainnet override variable exists. Verify actual advancement and readiness independently.

---

## 2. The node connection

The main backend crawler requires `KASPA_WRPC_URL`. Independently created mainnet clients use `KASPA_WRPC_URL_MAINNET` when present and otherwise use `KASPA_WRPC_URL`. Check that both select the expected, synchronized node. A working HTTP site can continue serving cached pages during a node outage.

Inspect presence and equality without printing either URL, credentials or other environment values.

```bash
pid=$(systemctl show -p MainPID --value covex-backend)
sudo python3 - "$pid" <<'PY'
from pathlib import Path
import sys
pid = int(sys.argv[1])
raw = Path(f"/proc/{pid}/environ").read_bytes()
pairs = dict(item.split(b"=", 1) for item in raw.split(b"\0") if b"=" in item)
primary = pairs.get(b"KASPA_WRPC_URL", b"").strip()
override = pairs.get(b"KASPA_WRPC_URL_MAINNET", b"").strip()
print("crawler target set", bool(primary))
print("override set", bool(override))
print("same configured target", bool(primary) and (not override or override == primary))
PY
```

If the targets differ, check the protected service configuration and involve the duty operator. Verify the pinned node identity, synchronization and UTXO index after an authorized change. Wait for fresh advancing observations before declaring the service restored.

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

Both status files must start with `PASS`. They are written **pessimistically**. `FAIL` goes in
first and is only overwritten at the end of a successful run, so a crash cannot leave a stale `PASS`.

**Counting archives.** The backup directory is mode 700 owned by `postgres`, so let root expand the
pattern:

```bash
sudo sh -c 'ls -1 /var/backups/covex/*.age | wc -l'
```

Running `sudo ls /var/backups/covex/*.age` instead returns **zero**. The shell expands the pattern
as your unprivileged user, which cannot read the directory, so it matches nothing and reports
"no backups" on a perfectly healthy system. This exact mistake caused a false alarm on 2026-08-04.

**The archives cannot be read on the server, by design.** They are encrypted to a key whose private
half lives only on the workstation and on paper. `age -d` on the box fails with
"no identity matched any of the recipients". That is correct behaviour, not a fault.

---

## 4. Security posture you can verify yourself

```bash
bash deploy/postdeploy-check.sh <public-ip> https://api.covex.studio
```

Run it **from your own machine, never from the server**. From on the box everything looks like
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
loopback only: 5432 Postgres, 3006 the backend, 16110/17110 the node. Port 16111 is deliberately
public so other Kaspa nodes can peer.

---

## 5. Covenant data is verified against the chain, not remembered

`amount_kaspa` is the value a covenant held **when it was first indexed**. It is not current, and it
never was. Three separate columns carry three separate facts:

| Column | Meaning |
|---|---|
| `amount_kaspa` | value at deploy time |
| `is_active` | archival / reorg state. **Nothing to do with money** |
| `current_balance_kas` | what the chain says now; `NULL` until checked |

`balance_checked_at = 0` means nobody has looked yet, and such rows are reported as neither funded
nor spent. Set `COVEX_BALANCE_REFRESH=1` to run the refresher, which walks stalest-first.

**Spot-check any covenant against the public chain:**

```bash
curl -s "https://api.kaspa.org/addresses/<covenant-address>/balance"
```

This is the check that matters, and anyone can run it. On 2026-08-04 it showed the 42 largest
"active" covenants were all empty, which is why these columns now exist.

---

## 6. Deploying the backend

Use the [paired release procedure](deployment.md) for Covex, Covex-Wallet and covex-recovery. Merging a change does not establish which executable, web roots or cached worker the public is using. Verify the reviewed source pins, CI records, runtime pair and checksums, and identify any deployment already in progress before taking the lock. Never let a manual release and an automated installer compete.

Keep the single-source deployment timer inactive for a paired release. The historical installer and tag do not carry the independent wallet identity. Leave credentials on the operator's approved systems. Do not copy deployment keys into a hosted workflow.

Before unlocking, run the [active release comparison](deployment.md#compare-the-active-pair). Check the public API, site, wallet, roadmap and recovery files from an independent client. Compare the observed identities to the release inventory and report stale caches separately. If a check fails, keep the previous pair available and follow the [rollback instructions](rollback.md).

The historical self-check and freshness scripts remain useful for single-source installations. Their timer and branch assumptions cannot certify a paired release.

---

## 7. On-call response

The primary is the Covex backend operator on duty. The backup is the independent infrastructure operator on duty. Record the assigned people and approved destinations in the private on-call roster before rollout. Keep their credentials outside the repository. Treat missing roster entries, unknown routing and failed delivery as open release risks.

The node watchdog runs every five minutes and pages after three consecutive failed probes of the same kind. The server may already have stopped writes. Check [write thresholds and operator measurements](production-health.md). An initial block download can explain slow progress. It does not establish recovery. A broken or unrecognizable status response needs investigation.

1. The primary should acknowledge within five minutes of delivery. Use the incident ID from the notification or local state. Run `covex-node-watchdog.sh --ack "$INCIDENT_ID" primary` on the monitored host. Record the corresponding roster entry in the private incident system.
2. On delivery failure the watchdog calls the independently configured executable in `COVEX_WD_BACKUP_NOTIFY` with a controlled summary. It uses the same subject, body-file and fingerprint arguments as the primary. Configure a separate root-controlled executable and delivery path. The default has no secondary path. Exit 4 signals primary failure even when backup delivery succeeds. Failure on both routes leaves delivery pending for the next run.
3. If there is no acknowledgment in five minutes, the duty manager contacts the backup directly. The backup acknowledges with `covex-node-watchdog.sh --ack "$INCIDENT_ID" backup`. Use an independent channel if automated delivery is broken. Escalate to the incident lead by ten minutes and update every fifteen minutes until resolved.
4. Save the private incident record before the next incident. `covex-node-watchdog.sh --status` includes the most recent incident, delivery, acknowledgment and restoration timestamps in Unix seconds. Verify fresh advancing readings, current release identity and outbox reconciliation. Confirm recovery reaches the backup if that route was used. Never resubmit an unresolved transaction to test recovery.

Suggested public message

> Chain updates are delayed. We’ve paused affected transactions. You can still inspect or export your records. If you already sent a transaction, keep its ID and check its status before trying again.

Run `bash deploy/server/covex-node-watchdog.selftest.sh` to exercise local notification stubs, rejection of unknown acknowledgments and failure recovery without contacting a real operator. Run an authorized delivery drill separately for each installed route. Verify backup units and their own failure handlers independently.

## 8. Release inputs

Use Python 3.11 or later to compare the candidate dependency locks with the last reviewed source tree.

```bash
python3 deploy/dependency_inventory.py --baseline "$REVIEWED_COVEX_CHECKOUT" > "$PRIVATE_REPORT_DIR/locks.json"
```

Exit 1 requires review of changed locks. Exit 2 means the inventory is incomplete or invalid. Inspect install scripts, bundled packages, signer libraries, compiler and runtime identities. The inventory includes optional packages, build tools and transitive lock entries. It cannot prove which modules a bundler retained. Run locked builds and the separate release-set checks on the actual staged artifacts. Confirm every signature, check and rollback target before release. Missing evidence leaves the release on hold.
