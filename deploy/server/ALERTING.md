# Alerting: making a failure arrive instead of waiting to be found

Every gate on this box already produced a verdict. The nightly dump writes `last-backup.txt`, the
encrypt step writes `last-encrypt.txt`, the weekly drill writes `last-restore-drill.txt`, units
write to the journal. All of it was correct, and all of it only helped somebody who went looking.
On 2026-08-04 payment verification was down for hours while the site served normally - the journal
knew, nobody did.

This is the part that does the telling.

## Shape

```
  a unit fails ─────────────┐
                            ├──► covex-alert@<unit>.service ──► issue in CovexStudio/covex
  covex-selfcheck.timer ────┘         (covex-alert.sh)
     every 30 min
     covex-selfcheck.sh exits non-zero
```

Three pieces, each with one job:

| File | Job |
|---|---|
| `covex-onfailure.conf` | A drop-in that adds `OnFailure=covex-alert@%n.service` to a unit. Installed for the backup, encrypt, drill, backend and kaspad units. |
| `covex-selfcheck.sh` | Reads the status files, unit states, TLS expiry, disk and the money path. Exits non-zero if anything is stale, missing or FAIL. Nothing else. |
| `covex-alert.sh` | Turns a failure into an issue on this project's own tracker, using this project's own token. |

`covex-selfcheck.service` carries the same `OnFailure=` hook, so **failing is reporting**. The
selfcheck knows nothing about GitHub; the alerter knows nothing about backups. The alert body is
built from the failing unit's journal, so whatever the selfcheck printed about *why* travels with
the alarm.

## Why an issue on our own tracker

It needs no new account, no new service, no payment, no terms to accept, and no mail server. The
credential already exists. GitHub does the notifying.

It is also the only shape that keeps this project separate. The token, the account, the repository
and the `User-Agent` are Covex-only - see `deploy/EGRESS.md`. A single alert channel shared with
anything else the operator runs would tie those identities together at the exact moment somebody
is looking at an incident.

## What is checked, and how stale is too stale

| Check | Threshold | Why that number |
|---|---|---|
| `last-backup.txt` | PASS and < 30h | Timer is daily ~03:2x; 30h is one missed run of slack. |
| `last-encrypt.txt` | PASS and < 30h | Timer is daily 06:00. |
| `last-restore-drill.txt` | PASS and < 216h (9d) | Timer is Sunday 04:10; allows one skipped Sunday, not two. |
| `last-offsite.txt` | PASS and < 30h | Timer is 06:30 and 18:30. A **missing** file is a failure, not a warning: the leg is live, so its absence means something stopped writing it. |
| units | `covex-backend`, `covex-kaspad`, `postgresql@18-main`, `nginx` active | |
| timers | all four backup timers active | A disabled timer is why a status file goes stale. |
| failed units | none, including units this script has never heard of | |
| TLS | > 21 days on `api.covex.studio` | certbot renews at 30d; 21d means renewal has been failing for over a week. |
| money path | `/status`: `status=ok`, `node_connected=true`, mainnet not stalled | **This is the 2026-08-04 check.** HTTP 200 is not health. |
| disk | `/` and `/srv/kaspa-data` under 90% | |
| alert delivery | nothing spooled, last attempt PASS | Who watches the watcher. |
| alert credential | it decrypts on this host, GitHub answers `200` to it, **and** it has more than 21 days left | Three separate facts, graded as separate verdicts. Decrypting is a statement about this box, not about whether GitHub still honours the value. Being honoured today is not being honoured next month, and the expiry is the one failure that arrives on a schedule nobody is watching. Same 21 day floor and same reasoning as TLS. |
| open resolver | no port-53 socket bound off `127.0.0.0/8` or `::1` | See "Egress" below. |
| egress budget | warning above 300 GB; hard failure above 600 GB out this month | The warning preserves the early signal; the hard limit keeps the health loop actionable while rate and socket gates catch active abuse. |
| egress rate | < 50 Mbit/s since the last sample | |
| outbound connections | no process holding > 40 established outbound sockets | |
| resolver supervisor | heartbeat within 1800s; not continuously PUBLIC > 1h; <= 8 failovers/24h | |

A status file must satisfy **both** conditions - it says PASS *and* it is recent. Checking only
contents passes forever after the timer dies. Checking only mtime passes a fresh FAIL.

The script also refuses to report success if it ran fewer than 21 checks. A check that inspected
nothing is not a pass. (The real count is 27; the floor is set below it so that a legitimately
skipped optional check does not fire it, while a whole block that stopped running does. Falsified
on 2026-08-08 by deleting the egress block from a copy: `checked=20`, exit 2.)

### Three verdicts, not two

`ok` and `FAIL` are not enough. A check can also be **blind** - the command it needs is gone, the
counter is unreadable, the table it parses came back empty. That used to be indistinguishable from
a pass, which is the worse of the two failures: a `FAIL` tells you the box is wrong, a silent pass
tells you nothing is wrong when nobody actually looked.

So there is a third verdict, `CANNOT VERIFY`, and it has its own exit code:

| exit | meaning |
|---|---|
| 0 | everything was checked and is healthy |
| 1 | at least one check FAILED |
| 2 | at least one check could not look at anything, or too few checks ran |

Blindness outranks failure. If both happen in one run the exit code is 2, because "the box is
wrong" is recoverable information and "this script cannot tell you" is not.

## Egress: outbound abuse, detected here instead of announced by the host

A previous server run by this operator was flagged by its host for outbound abuse. This box is a
plausible candidate for a repeat: it runs a Kaspa mainnet node, and a resolver-failover supervisor
that deliberately talks to PUBLIC community Kaspa resolver nodes whenever our own node is unhealthy
(`deploy/EGRESS.md`). Measured on 2026-08-08 none of that is abusive - 16.13 GB out since
2026-07-22 against a 21,990 GB allowance (0.073%), port 53 loopback-only, kaspad holding 8 outbound
peer sockets. **The point of these checks is not to fix a problem that is not there. It is that a
recurrence arrives as an issue on our own tracker rather than as an abuse notice from the host**,
which is the one channel where the first thing you learn is that it is already too late.

Nothing in this block calls the host's API. That credential can power off and rebuild this server,
so it does not live on the box; the monthly figure is reconstructed locally from `/proc/net/dev`
instead. That reconstruction is the only reason there is a state file: interface counters reset on
reboot, so a month total has to be accumulated across boots rather than read. Each run adds the
delta since the previous one, and a counter that went *backwards* is a reboot, so the whole current
counter is added instead - over-counting by at most one interval, never under-counting, which is
the right direction for a budget. A month boundary starts the total again (otherwise one bad month
would leave the check red forever, and a permanently red check gets muted), and the delta that
straddles the boundary is counted into the *new* month rather than dropped, so a flood starting
just before midnight on the 1st is still budgeted.

| Check | Limit | Env | Why that number |
|---|---|---|---|
| port 53 off-loopback | none allowed | - | An open recursive resolver is *the* classic amplification vector: one small spoofed query, a large answer at a victim, and the abuse report names this box. `127.0.0.0/8` and `::1` are unreachable from off-box; anything else is a hard failure with no threshold and no grace. |
| month's outbound warning | 300 GB | `EGRESS_MONTH_WARN_GB` | September 2026 crossed the former hard limit while the independent rate, resolver and socket checks remained healthy. The signal stays visible on every run without making the whole monitor permanently red. |
| month's outbound hard limit | 600 GB | `EGRESS_MONTH_MAX_GB` | 600 GB is 2.7% of the 21,990 GB allowance and covers the observed 0.14-1.386 Mbit/s mainnet-node range (roughly 45-449 GB over 30 days). A live spike is still a hard failure at 50 Mbit/s. |
| outbound rate | 50 Mbit/s | `EGRESS_RATE_MAX_MBIT` | The monthly cap alone is slow: a 10 Mbit/s leak takes ~3 days to trip it. Baseline is 0.088 Mbit/s averaged and 0.048 Mbit/s measured live, so 50 is ~500x normal yet only 1/20th of the NIC - a flood saturates the link and trips this on the first sample. |
| established outbound per process | 40 | `EGRESS_MAX_CONNS_PER_PROC` | Measured max is kaspad at 8-10 (its outbound peer target is 8); everything else is 0-2. 40 is ~4x the busiest real process and far below the hundreds a scanner holds open. Counts concurrency, not churn - a fast open/close loop is caught by the rate check instead. |
| continuous PUBLIC mode | 3600s | `EGRESS_MAX_PUBLIC_MODE_S` | `RECOVER_STABLE` is 60s, so a healthy recovery completes within ~90s of our node returning. An hour is 40x that and can only mean our node has been down the whole time. |
| failovers per 24h | 8 | `EGRESS_MAX_FAILOVERS` | Normal is 0; the busiest real day in the journal (2026-07-26) had 5. 8 is 1.6x that, and it closes the obvious way past the check above - repeatedly sitting on public nodes for just under an hour. |
| supervisor silence | 1800s | `EGRESS_SUP_MAX_SILENCE_S` | `HEARTBEAT_EVERY` is 600s, so this tolerates two consecutive misses. A backend restart re-arms the heartbeat within `TICK_SECS`(30), so a restart cannot open a gap this wide. |

"Outbound" is not "established": a socket counts only when the peer is off-box (not `127/8`, not
`::1` - those are backend->postgres and nginx->backend) **and** our local port is not one we listen
on (a socket on 443 or 22 is somebody connecting to *us*).

The percentage of the window spent on public nodes is printed but is deliberately **not** a gate.
The gate is the *continuous* run, because that is true while the bad state is happening and false
once it clears; a cumulative gate over a 24h window stays red for a day after the incident is over,
and an alarm that cannot be cleared is how alerting gets switched off. The percentage is still
worth saying out loud - on 2026-08-08 it read 93%.

### What this found on the day it was written

The 24h window on 2026-08-08 was 93% PUBLIC. Reading further back: `covex-backend` failed over to a
public resolver node at **2026-08-07 04:39 UTC and never recovered** - there is no `RECOVERED` line
until the process restarted at 03:04 the next morning, 22.4 hours later. 2026-08-01 to 08-03 look
the same shape (144 PUBLIC heartbeats a day is all day, every day). Over 8 days the split is 735
PUBLIC heartbeats to 420 OWN.

That is not a traffic problem - the volume stayed at 0.073% of the allowance, because the crawler's
deep backfill pauses on a public node and the forward walk clamps its window. It is a *dependency*
problem: for most of a week our chain reads were carried by other people's nodes, and nothing said
so. The continuous-PUBLIC check is what turns that into an alert; it would have been red from
05:39 on 08-07 straight through to the 03:04 restart.

The underlying cause - why our own node was not serving blocks for a day - is out of scope for the
guard and is not fixed here.

## Proving the egress gate can fail

`deploy/server/test-egress-guard.sh` drives every egress check three ways: **RED** (break it, see
FAIL), **GREEN** (restore it, see ok - a check that is always red proves nothing either), and
**BLIND** (point it at a state where it can observe nothing, see CANNOT VERIFY and exit 2). It
refuses to run at all unless the control is green first, because falsification against an
already-red check proves nothing.

```sh
sudo ./test-egress-guard.sh          # 34 assertions
```

Two of the cases are deliberately **real** rather than fixtures, because those are the two a
fixture could most easily flatter: an actual UDP socket bound on `0.0.0.0:53`, and 60 actual
outbound TCP connections to a throwaway listener. Both are cleaned up by the harness. The port-53
socket never answers anything and ufw's incoming policy is deny, so it is unreachable from off-box
for the ~2 seconds it exists.

Run against the installed script on the live box, 2026-08-08: **34 passed, 0 failed.** Beyond the
harness, the supervisor check was also replayed against the **real** 2026-08-07 journal - the
actual lines, with only the clock rebased so the last one lands at "now" - and went red at 4290s
into the real outage:

```
FAIL  resolver supervisor mode: stuck on PUBLIC resolver nodes -> mainnet(4290s) (limit 3600s)
```

The state file lives in `/var/lib/covex-egress`, which is why the unit now carries
`StateDirectory=covex-alert covex-egress`: `ProtectSystem=strict` makes `/var/lib` read-only and
that is the one writable hole for it.

## Delivery is not assumed

- If GitHub is unreachable, the payload is written to `/var/lib/covex-alert/spool/` and the script
  exits non-zero. Every later run drains the spool first.
- The verdict of the last attempt is written to `/var/lib/covex-alert/last-delivery.txt`.
- **The selfcheck reads both.** A growing spool or a FAIL verdict is itself an alertable
  condition, so "the alerter is broken" cannot be the one failure nothing reports.
- Repeat failures do not pile up: if an issue with the same title is already open, the alerter
  comments at most once every 6h, and stays silent otherwise. Close the issue when the cause is
  fixed; the next failure opens a fresh one.
- Journal output is redacted before it is posted (tokens, age identities, connection strings,
  `password=`/`token=`/`api_key=` pairs, private-key blocks). An alert that leaks a credential
  while reporting an outage has made the outage worse.

## Install

```sh
sudo ./covex-alerting-install.sh                              # units, hooks, timer
printf %s '<token>' | sudo ./covex-alerting-install.sh --with-token   # + the credential
```

The token is read from **stdin**, never an argument - an argument is visible in `ps`. It is stored
with `systemd-creds encrypt` (host-bound, root-only, `/etc/covex/covex-alert-token.cred`), so it is
not readable by the sandboxed unprivileged user the backend runs as, and it is not sitting in
plaintext in a backup or a disk image.

Installing never restarts `covex-backend`, `covex-kaspad`, `postgresql` or `nginx`. `OnFailure=`
arrives via a drop-in and is read at the moment a unit fails, so `daemon-reload` is enough.

## Proving the gate can fail

An untested alert is worse than none: it manufactures confidence. Every check has an env override
so it can be pointed at a fixture. Run these and watch each go red - and watch the control stay
green, or the falsification proves nothing:

```sh
mkdir -p /tmp/sc-fix
printf 'PASS now ok\n' | tee /tmp/sc-fix/last-backup.txt /tmp/sc-fix/last-encrypt.txt \
                             /tmp/sc-fix/last-restore-drill.txt >/dev/null
COVEX_SELFCHECK_BACKUPS=/tmp/sc-fix covex-selfcheck.sh; echo $?   # control: 0

touch -d '40 hours ago' /tmp/sc-fix/last-backup.txt               # stale     -> FAIL
printf 'FAIL something broke\n' > /tmp/sc-fix/last-encrypt.txt    # not PASS  -> FAIL
rm /tmp/sc-fix/last-restore-drill.txt                            # missing   -> FAIL
COVEX_SELFCHECK_HEALTH=http://127.0.0.1:3999/status covex-selfcheck.sh   # money path -> FAIL
openssl req -x509 -newkey rsa:2048 -keyout /tmp/k.pem -out /tmp/short.pem \
        -days 5 -nodes -subj /CN=fixture
COVEX_SELFCHECK_CERT=/tmp/short.pem covex-selfcheck.sh                   # TLS  -> FAIL
```

The alert credential is proven the same way, but automatically: `covex-selfcheck.selftest.sh`
(a hard step of `scripts/ci-local.sh`) plants the response GitHub would have sent and demands
each outcome. It grades the acceptance verdict and the expiry verdict as two independent lines,
because a single line would let a live token report green while its remaining lifetime was
never read. The cases it holds: a far-future expiry is `ok`; 21 days is still `ok` and 20 days
is `FAIL`, so the floor is where this file says it is; an expiry already in the past is `FAIL`;
a response with **no** expiry header is `CANNOT VERIFY` and never an `ok`, because an absent
header means the lifetime was not observed, not that the token has none; and a `401` is `FAIL`
on acceptance with its expiry separately `CANNOT VERIFY`, so neither verdict can carry the
other. The fixture stands in for the one authenticated response the probe already makes, so
none of this needs a token, a network or systemd; the service unit sets no fixture variable and
the real run still has to decrypt the credential and call GitHub.

And prove the whole path end to end with a unit that fails on purpose:

```sh
cat > /etc/systemd/system/covex-alert-selftest.service <<'U'
[Unit]
OnFailure=covex-alert@%n.service
[Service]
Type=oneshot
ExecStart=/bin/sh -c 'echo deliberate; exit 7'
U
systemctl daemon-reload && systemctl start covex-alert-selftest.service
# an issue appears on the tracker; then remove the unit and reset-failed
```

This was done on 2026-08-05. It caught two real bugs before the system was ever trusted:

1. `ExecStart=... --unit %I` - `%I` *unescapes* the instance name, and in systemd escaping a dash
   means a slash, so every alert would have named `covex/backup.service`, a unit that does not
   exist, and attached an empty status and empty journal. It is `%i`.
2. `LoadCredentialEncrypted=-covex_alert_token:...` - systemd 259 does not read the leading `-` as
   "optional"; it took it as part of the credential ID, refused to decrypt, and failed the unit at
   step CREDENTIALS *before* `ExecStart`. The one unit whose job is "do not fail silently" failed
   silently. The credential is now decrypted by the script itself, and a missing one is recorded
   as a delivery failure the selfcheck reports.

Neither was findable by reading the files.

### Re-proven on the live box, 2026-08-05 20:17-20:23 UTC

The install-time run above proved delivery once. It did not prove the properties an operator has to
be able to assume, so those were tripped separately, against the box as it actually runs today
(`covex-backend` had been redeployed 30 minutes earlier; nothing was restarted for the test):

| Claim | How it was falsified | Result |
|---|---|---|
| a failing unit reaches the tracker | throwaway `/bin/false` unit | issue **#17** opened, 1s after failure |
| a *second*, different failure is not swallowed by the first | second throwaway unit while #17 was open | separate issue **#18**, own fingerprint |
| the selfcheck's own failure is reported | started `covex-selfcheck.service` with the throwaways failed | issue **#19**, body carried the `FAIL failed units present:` line |
| a failed unit nobody declared is still caught | neither throwaway had an `OnFailure=` drop-in in the checked set | `FAIL failed units present: ...`, exit 1 |
| a repeat does not open a duplicate | re-ran the alerter for #17 with `COVEX_ALERT_COOLDOWN_S=0` | commented on #17, no second issue |
| redaction works on the **delivered** body | unit wrote 10 secret-shaped canaries to its journal, then the issue body was re-read back from the API | **0 of 10** reached the tracker; 20 `***REDACTED***` markers; the plain diagnostic line survived |

The redaction canaries covered a classic PAT, a fine-grained PAT, an age identity, a `postgres://`
connection string with a password, a `Bearer` header, `password=`, `api_key=`, `token=`, `secret=`
and a private-key header. Checking the code is not the test; the body that GitHub actually stored
is. All three issues were closed and annotated as deliberate.

The freshness thresholds were falsified the same day against **copies** in `/var/tmp`, so the real
`/var/backups/covex` files were never touched (sha256 and mtime identical before and after): an
aged `last-backup.txt`, `last-encrypt.txt`, `last-restore-drill.txt` and `last-offsite.txt` each
turned the run red, as did a fresh-mtime file whose contents said FAIL, and a missing one. The
control run with untouched copies stayed green, so the falsification means something.

That sweep is what found the offsite hole this file now describes: a **deleted** `last-offsite.txt`
was only a warning, so the run still exited 0. Fixed in the same change.

Everything here runs *on* the box. If the box is powered off, unreachable, or its disk is full
enough that systemd cannot start a unit, nothing is sent - and silence looks exactly like health.

**That case has had no automated watcher since 2026-08-10.** The 6-hourly hosted-CI leg
(`ops-watch.yml`) that used to probe from outside was retired with hosted CI, by owner decision.
This gap is stated here deliberately rather than papered over: a box cannot report its own
silence, so no on-box check can ever close it. What replaced the rest of that workflow's duties
lives on the box (the deploy-freshness and public-surface blocks in `covex-selfcheck.sh`); the
box-is-off case needs something external - a free uptime monitor pinging
`https://api.covex.studio/status`, or any second machine on a timer running the probe below.
That is an owner decision, tracked outside this file.

`deploy/server/covex-ops-watch.sh` remains the probe for exactly that job: runnable from any
machine with curl and python3, no credential needed, exit 0/1/2. It has been run and falsified
against the live endpoint (control green; unreachable host, unhealthy body and TLS threshold
each red):

```sh
bash deploy/server/covex-ops-watch.sh
```

## Residual risk to close

The credential installed today is the account-wide token. It is stored as safely as this box can
store it, but its scope is far wider than opening an issue. Replace it with a fine-grained token
limited to **this one repository** with **Issues: Read and write** and nothing else - it is free,
needs no new account, and requires **no change to any of these files**:

```sh
printf %s '<fine-grained-token>' | sudo ./covex-alerting-install.sh --with-token
sudo covex-selfcheck.sh    # confirms it decrypts, that GitHub accepts it, and how long it has left
```

---

# The money-path watchdog, and where alerts actually go

Two things were added on 2026-08-08. One decides whether the money path is broken. The other
decides who gets told. They are separate on purpose: a check should not have to know how to reach
a human, and a delivery mechanism should not have opinions about chain sync.

## The false alarm this fixes

`covex-selfcheck.sh` used to grade the node like this:

```py
if ns.get("stalled") is True: p.append("mainnet stalled: %s" % ns.get("stall_reason"))
```

A Kaspa node doing an initial block download has a tip that does **not** advance, for hours. It is
downloading and validating headers; the virtual chain it would report as "the tip" is not moving
yet. `/status` reports that honestly, and it is not an outage.

On the morning of 2026-08-08 the box was in exactly that state after an unclean stop. Real output
from the live box:

```
"stalled": true, "stall_reason": "node_tip_frozen", "tip_unchanged_secs": 10337, "behind_daa": 0
kaspad: IBD: Processed 531244 block headers (65%)
kaspad: Processed 0 blocks and 496 headers in the last 10.00s
```

The old line returned `BAD mainnet stalled: node_tip_frozen`. `covex-selfcheck.service` had been
failing every thirty minutes for three hours, and issue **#35**, "[ops] covex-selfcheck.service
failed on MainCovexBackend", was open on the tracker for a box that was completely healthy.

That is how an operator is trained to close this alarm without reading it, and the next one, the
real one, gets closed with it. Both the on-box check and the off-box `covex-ops-watch.sh` have
been changed so a frozen tip is a **question**, not a verdict.

## The five verdicts

`covex-node-watchdog.sh` never says "up" or "down". It says which of these it is, and why:

| verdict | meaning | exit |
|---|---|---|
| `OK` | node connected, indexer level with it, tip advancing | 0 |
| `CATCHING_UP` | the tip is frozen **and kaspad is doing chain work**, so this is a sync | 0 |
| `UNIT_DOWN` | a unit of the money path is not running or systemd marked it failed | 1 |
| `NO_ANSWER` | the units are running but `/status` does not answer with 200 | 1 |
| `UNHEALTHY` | it answers and names a reason | 1 |
| `CANNOT_VERIFY` | it could not observe enough to judge. **A failure, never a pass.** | 2 |

Telling `CATCHING_UP` from a real stall needs evidence `/status` does not carry: what kaspad is
actually **doing**. That comes from its journal. Three things still go red while a node is
"catching up":

- the tip is frozen and kaspad processed **zero** blocks and **zero** headers in the work window,
  so it is not catching up, it is wedged;
- kaspad has stopped logging entirely while its unit is still active;
- it has been catching up, but its own progress counter has not moved for six hours.

`CANNOT_VERIFY` deserves its own note. Run as a non-root user, `journalctl -u covex-kaspad.service`
prints **nothing and exits 0**. Silence, not an error. Without an explicit readability probe a
permission problem would look exactly like a node that stopped logging, and the check would report
the wrong outage confidently. So the journal is probed for readability first, and if it cannot be
read the verdict is `CANNOT_VERIFY` and nothing else.

## Thresholds, and why they are these numbers

- **5 minute timer, 3 consecutive bad probes before anyone is told.** About fifteen minutes. A
  RAM-rescale reboot, an nginx reload and a backend restart all finish well inside that, and all
  three would page on a threshold of 1. The failure this exists for (2026-08-04) lasted hours.
- **6 hours between repeats, 4 messages maximum per continuous incident.** Six hours matches what
  `covex-alert.sh` already uses; a different number would mean two alerters disagreeing about how
  often is too often. After a day of the same message, more of it is not information.
- **A change of verdict resets the count**, so a new problem serves its own debounce and pages in
  minutes rather than waiting out the old condition's cooldown.
- **Recovery is announced exactly once.**
- State lives in `/var/lib`, written atomically, never `/tmp`. This box has an automatic RAM
  rescale armed that stops services, powers off, resizes and reboots without warning, and a
  debounce that resets on every reboot would reset at exactly the wrong moment.

## The notifier

`covex-notify.sh` routes one alert to whichever backend the box actually has.

- **telegram** is enabled only when this project's own bot token and chat id are present, as a
  systemd credential or a `0600` root-owned file. A token file with any looser mode is **refused**
  and the refusal is reported, rather than being read anyway.
- **github** is the existing tracked-issue alerting, through `covex-alert.sh --raw`. It works
  today, so a missing Telegram credential degrades to it.
- **neither** is a hard failure: exit 3, "cannot notify". A notifier that quietly does nothing
  when unconfigured is the failure mode this design exists to avoid, and `covex-selfcheck.sh` now
  grades `covex-notify.sh --probe`, so "this box can tell nobody anything" is itself an alertable
  condition.

Both configured backends are used, not just the first. Telegram is the page you see in a minute;
the issue is the durable, de-duplicated record. `COVEX_NOTIFY_BACKENDS` narrows it.

### Separation: one project, one bot, one chat

The bot must be created for **this project alone**. A bot shared with anything else the operator
runs would put those identities in one chat history, behind one token, readable by anyone who ever
gets that token or that phone. Alerts arrive precisely when something is wrong and someone is
looking. That is the worst possible moment for a channel to link one thing the operator runs to
another. This is not a preference, it is the same rule the token, the account and the User-Agent
already follow in `deploy/EGRESS.md`.

Install the token on stdin, never as an argument. The chat id is optional: the box finds it by
itself (next section).

```sh
printf '%s\n' '<bot-token>' | sudo ./covex-alerting-install.sh --with-telegram
```

### Arming it: send /start, the box does the rest

The token can be sealed in advance. The chat id cannot: Telegram only hands it out after a human
has opened a chat with the bot and written to it, and the one API that reports it needs the
token. Getting it by hand means pasting the token into a terminal, which is the thing this whole
design refuses to do. So the box asks for itself:

| Piece | Job |
|---|---|
| `covex-telegram-chat-discover.sh` + `.service` + `.timer` | Every 10 minutes, until a chat is known: decrypt the sealed credential, ask Telegram who has messaged the bot, and once a **private** chat has, send it one confirmation and re-seal the credential with the chat id on line 2, which is exactly where `covex-notify.sh` reads it. |
| `covex-alert-telegram.conf` | Drop-in on `covex-alert@.service`: before the issue path runs, page the notifier with the failing unit's status and journal, narrowed to Telegram. Not armed: one journal line, nothing else changes. |

The owner's one step:

1. In Telegram, open a chat with this project's bot and send it `/start`.
2. Within ten minutes the box replies in that chat: **"Alerts from this box will arrive here."**

That reply is the proof. It was sent by the box, with the sealed token, to the chat it had just
recorded, and it was sent **before** the chat was recorded: a chat the bot cannot post to is not
an alert channel, so a refused confirmation is a failed run, retried on the next tick and visible
as a failed unit the self-check reports. From then on `covex-notify.sh --probe` says
`telegram: CONFIGURED`, and every failing unit pages Telegram first and opens the issue second.

If the reply does not come:

```sh
systemctl list-timers covex-telegram-chat-discover.timer          # next fire
journalctl -u covex-telegram-chat-discover.service -n 20            # "no chat yet" is normal until you write
sudo /usr/local/sbin/covex-telegram-chat-discover.sh; echo $?      # run it now; exit 1 says why
```

What it will and will not claim:

- Only a **private** chat is accepted; a group that says `/start` is ignored. An alert channel is
  one person's phone, not a room. `/start` beats any other text; among several of the same kind
  the newest wins.
- **Anyone who finds the bot can message it**, and the window between sealing the token and
  sending `/start` is the window in which a stranger could claim the channel. The journal line
  names who did (`claimed by start from @username, id N`). If that is not you: revoke the token
  with @BotFather, seal the new one with `--with-telegram`, and send `/start` promptly.
- The re-seal never writes the token to a file: the new plaintext goes from the shell straight
  into `systemd-creds encrypt` on stdin, the sealed output lands in a root-only temp file beside
  the credential, is read back, and only then moved over the old one. The old seal survives any
  failure along the way.
- Once the chat is sealed the timer keeps running and each run exits after one decrypt. Disable
  it if you like: `systemctl disable --now covex-telegram-chat-discover.timer`.

`covex-telegram-chat-discover.selftest.sh` runs in `scripts/ci-local.sh` and at install time. It
drives the discovery script against a fake Telegram and a fake `systemd-creds` for every state
above, opens the seal afterwards to see what is really in it, proves the token is in curl's stdin
config and nowhere in argv or output (including the curl error path, where curl echoes the URL),
and then lifts the drop-in's `ExecStartPre` line out of `covex-alert-telegram.conf` verbatim,
resolves `$$` and `%i` the way systemd does, and runs it: not armed prints one line and calls
nothing; armed calls the notifier with the unit's journal, narrowed to Telegram.

The token is never on a command line anywhere. `curl` reads the API URL from a `--config` file on
stdin, so the bot token does not appear in `ps` and cannot be read from another user's shell. That
was measured rather than assumed: 12486 samples of the full process table were taken while a
message was in flight, 80 of them catching a `curl` invocation, and the token appeared in none of
them. A control run that deliberately put the token in `argv` was found immediately by the same
probe, so the negative result means something.

### Redaction, proven on a body that really contains secrets

`covex-notify.sh --self-test` feeds the redactor a body full of real secret shapes and greps the
output for every one of them. It found a real leak on the day it was written. The old rule, shared
with `covex-alert.sh`, was:

```
(keyword)([=:][[:space:]]*|[[:space:]]+)[^[:space:]"]+
```

On the line `password = correcthorsebatterystaple` it matched `password`, the space, and the `=`
as the value, and produced:

```
password=***REDACTED***  correcthorsebatterystaple
```

The word REDACTED appeared and the secret was still there. Every eye that skimmed that alert would
have read it as safe. Both files now redact to end of line on a `key = value` or `key: value`
form, which also covers a twelve-word mnemonic, and the self-test additionally proves ordinary
operational text **survives**, so a redactor that deleted everything cannot pass either.

Real output, after the fix:

```
github classic: ***REDACTED-TOKEN***
telegram bot:   ***REDACTED-BOT-TOKEN***
database:       postgres://***REDACTED***
password=***REDACTED***
mnemonic=***REDACTED***
kaspa:***REDACTED-ADDRESS***
harmless: the node tip has not advanced in 9525 seconds
harmless: stall_reason node_tip_frozen at 61 percent, server_tokens off
REDACTION SELF-TEST PASS: every secret shape was masked and ordinary text survived
```

And an end-to-end send, against a stub Telegram API on loopback, with a secret-shaped body:

```
covex-notify: telegram delivered (root-only file ...)
covex-notify: delivered via 1 of 1 configured backend(s)
--- what the stub actually received ---
[covex/MainCovexBackend] covex money path UNHEALTHY
The mainnet node is wedged.
DATABASE_URL=postgres://***REDACTED***
password=***REDACTED***
tip_unchanged_secs 41000, stall_reason node_tip_frozen
```

## Proving the watchdog can fail

`covex-node-watchdog.selftest.sh` runs in CI on every pull request. It is hermetic: no network, no
systemd, no node, one temp directory. It shows the check a fixture for every state it claims to
distinguish and demands the right verdict, including the live IBD body and journal captured
verbatim from the production box.

```
PASS  1  a healthy money path is OK
PASS  2  a failed unit is UNIT_DOWN
PASS  3  units up but connection refused is NO_ANSWER
PASS  4  a 502 from the health endpoint is NO_ANSWER
PASS  5  a 200 that is not the expected JSON is CANNOT_VERIFY, never OK
PASS  6  a schema that dropped node_sync.mainnet is CANNOT_VERIFY, never OK
PASS  7  status != ok is UNHEALTHY
PASS  8  node_connected false is UNHEALTHY
PASS  9  an indexer far behind the node is UNHEALTHY
PASS  10 THE LIVE CASE: tip frozen 9525s during IBD is CATCHING_UP, NOT an outage
PASS  10a it says WHY it is not an outage
PASS  11 tip frozen + unreadable journal is CANNOT_VERIFY, not a guess
PASS  12 tip frozen + kaspad silent for the whole work window is UNHEALTHY
PASS  13 tip frozen + zero blocks and zero headers is UNHEALTHY (a real stall)
PASS  14 an IBD stuck at the same header count for 7h is UNHEALTHY
PASS  15 two consecutive bad probes do NOT page (debounce holds)
PASS  15a the third consecutive bad probe DOES page, exactly once
PASS  16 three more bad probes inside the cooldown stay quiet (no spam)
PASS  17 recovery is announced exactly once
PASS  17a a second healthy probe says nothing at all
PASS  18 a DIFFERENT failure serves its own debounce and pages, instead of waiting out the old cooldown
PASS  19 a failed notification exits 4 (could not reach a human)
PASS  19a the failed notification was NOT recorded as sent, so it retries
PASS  19b the very next run retries the delivery, and it succeeds
PASS  20 every fixture-mode run says so in its own output
```

Cases 5, 6 and 11 are the non-vacuity half: they point the check at a state where it can observe
nothing and demand `CANNOT_VERIFY`. A guard that passes when blind manufactures confidence.

## And on the live box

Run as root against the real production box on 2026-08-08 while it was mid-IBD:

```
CATCHING_UP: the tip is frozen because kaspad is doing an initial block download, which is correct
  - IBD progress: 531244 block headers (65%)
  - 8298 headers and 0 blocks processed in the last 180s
  - tip unchanged for 10337s, which is EXPECTED during IBD and is not an outage
    unit covex-backend.service             active/running
    unit covex-kaspad.service              active/running
    unit postgresql@18-main.service        active/running
    status http                            200
    kaspad journal readable                True
    mainnet.stalled                        True
    mainnet.stall_reason                   node_tip_frozen
    mainnet.tip_unchanged_secs             10337
    kaspad headers processed in 180s       8298
    kaspad IBD latest                      531244 headers (65%)
EXIT=0
```

And through `covex-selfcheck.sh`, which now delegates the question instead of answering it twice:

```
ok    health: status ok, node connected
ok    money path: CATCHING_UP: the tip is frozen because kaspad is doing an initial block download, which is correct
ok    alerting: 1 backend(s) configured
```

The same box, the same minute, with the old line: `BAD mainnet stalled: node_tip_frozen`.

## The off-box watcher

`covex-ops-watch.sh` runs off the box (by hand since the 2026-08-10 retirement of its hosted
scheduled leg; see the gap note earlier in this file), where there is no journal to read, so it
does not try to tell a sync from a stall. It reports a frozen tip only past a six hour ceiling,
which is longer than the watchdog's own stuck-sync ceiling and is therefore only reached if the
on-box alarm ALSO failed to reach anyone. It remains what its header says it is: the backstop
for total unreachability, not the primary. It also reports `node_sync.mainnet` going missing
from the response, rather than printing GOOD when it can no longer see the thing it grades.

Proven against three real bodies:

```
--- LIVE (mid-IBD, tip frozen ~2.9h) ---
GOOD
--- SAME BODY, tip frozen 8.3h (past the ceiling) ---
BAD the mainnet tip has not advanced in 8h (reason 'node_tip_frozen'). That is past the point
where an initial block download explains it, AND the on-box watchdog has not resolved it.
--- node_sync.mainnet removed (can observe nothing) ---
BAD node_sync.mainnet is absent from the response, so sync cannot be graded from here at all
```

## Install

```sh
sudo ./covex-alerting-install.sh
```

This now also installs `covex-notify.sh`, `covex-node-watchdog.sh` and its timer, and it **runs
the watchdog selftest and the redaction selftest first and refuses to install if either fails**.
A guard nobody has watched fail should not be put on a timer.
