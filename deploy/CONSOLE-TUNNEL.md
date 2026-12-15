# The console tunnel: one command, loopback to loopback

The admin console is served by `covex-backend --console` on the box, on `127.0.0.1:3007`, and
nowhere else: the process refuses to boot on any other address, the unit's sandbox denies every
packet to or from anything but localhost, nginx never proxies the port (a gate proves it), and
the box's selfcheck fails if the port is ever bound off-loopback. There is no hostname, no
password and no login page, because there is nothing to log into from outside: the only way to
reach the console is to already be able to reach the box over SSH.

## Open it

From your own machine, with `COVEX_HOST` set to the box's full ssh destination (`user@host`,
the same variable the deploy scripts use, and never with a user prepended by hand):

```bash
ssh -N -L 127.0.0.1:3007:127.0.0.1:3007 "$COVEX_HOST"
```

Then open <http://127.0.0.1:3007/> in a browser on your machine. That is the whole recipe.

- `-N` opens no shell: the session exists only to carry the tunnel, and closing the terminal
  closes the console.
- The local side is bound to `127.0.0.1` explicitly. Without it, ssh binds the local port on
  loopback anyway on every current release, but the explicit form is the one that stays true if
  a `GatewayPorts` setting ever changes on your machine.
- There is NO `autossh`, no reconnect loop, no systemd unit on your machine and no timer. The
  tunnel is a manual, attended action, opened when the owner wants to look and gone when the
  terminal closes. A tunnel that keeps itself alive is a standing door, and the design decision
  here (owner decision 16, 2026-09-06) was no standing door.

## What you will see

Four panels, all read-only, all rendered on the box as plain HTML with no script and no
external asset:

| Panel | Route | What it shows |
|---|---|---|
| Subscriptions | `/subscriptions` | Every paid account by tier, active or lapsed, with the window derived at read time from `paid_at` plus the thirty-day validity constant, exactly as the public `/paid-status` derives it. |
| Expiry horizon | `/expiry` | Active windows ending within 7, 14 and 30 days, soonest first. |
| Payment history | `/payments` | The last 50 treasury payments: transaction id, payer, tier, amount, the verifier's status as it stands (pending or confirmed, never folded into a total), confirmations, and when the verifier first recorded it. |
| Pipeline health | `/pipeline` | Aggregate counts only: payments by status, the age of the oldest pending one, pending payments grouped by the reason the verifier's own classifier gives for not crediting them yet, token counters (labelled attacker-influenceable, because the public token routes let anyone move them), crawler watermarks, and the backend's own `/status` read over loopback for the node link and the payer resolver's last outcome. |

`/healthz` answers 200 when the console can reach its database AND the role it reached it as is
still powerless: no `INSERT`, `UPDATE` or `DELETE` on `app.accounts`, `app.payments` or
`app.events`, and no `SELECT` on the bearer credential column. Anything else, including a probe
that could not run at all, is 503, and the body says which power was found. It names the role it
is connected as. That second half was added on 2026-09-07 after a hostile critic pointed out
that the console read the role's NAME and believed it, which a login role created `IN ROLE` a
writer group walks straight past. `/openapi.json` describes these routes; the PUBLIC API's
`/openapi.json` does not list any of them, and a test holds that.

## What is logged, and for how long

One journal line per request: timestamp, method, the route TEMPLATE, status, duration, and the
loopback peer port. Never a path value, never a query value, never an address, never a
transaction id; a test in `backend/src/console.rs` renders a request carrying both and asserts
the line carries neither. The lines live in their own journal namespace
(`journalctl --namespace=console -u covex-console.service`) under
`deploy/server/journald@console.conf`: ninety days, 200 MB cap (owner decision 20, 2026-09-06).
There is no query log, by design: a log of what was read would be a second copy of the data.

## Why it is shaped like this

The console's product is aggregation: one list of every paying address instead of one public
`/paid-status` query per address. That aggregation is also exactly what a breach would export.
Reaching it only through a tunnel means the console adds no new credential, no new listener
reachable from the internet, and no new authentication design to get wrong: the box's SSH key,
which already exists and already guards everything else, is the whole of the access control.

What the console cannot do, and what stops it:

| It cannot | Because |
|---|---|
| write anything | its Postgres role has no `INSERT`, `UPDATE` or `DELETE` on any table, proven per table and per verb by `backend/src/console_role_tests.rs` against a real database ([CONSOLE-PROVISIONING.md](CONSOLE-PROVISIONING.md)) |
| read the bearer credential or any never-read column | the grants are column-level, generated from the exposure budget, and every refusal in the budget is asserted as SQLSTATE 42501 |
| be reached from the internet | it binds loopback and refuses anything else at boot, AND refuses the backend's own port even though that is loopback; `IPAddressDeny=any` in the unit; nginx never names the console's port; the selfcheck reads the configured bind out of `console.env` and fails on a wide one or on the backend's port |
| be widened by configuration alone | the five things that would do it (a non-loopback bind, a bind on the BACKEND's port, a proxy line, a CORS edit, a `BIND_ADDR` change) are each held by a test or a gate. The second of those was found by a hostile critic on 2026-09-07 and was NOT held before: `COVEX_CONSOLE_BIND=127.0.0.1:3006` passed the loopback rung, and nginx proxies exactly that port |
| talk to the payer resolver itself | the sandbox allows loopback only; it reads the resolver's last outcome from the backend's `/status` instead, and says so on the panel |

## Install and operate (on the box)

1. Provision the role by hand: [CONSOLE-PROVISIONING.md](CONSOLE-PROVISIONING.md).
2. `cd /srv/covex-src/covex/deploy/server && sudo ./covex-console-install.sh` (unit, journal
   namespace, OnFailure drop-in, environment template; starts nothing).
3. `sudo systemctl enable --now covex-console.service`.
4. `journalctl --namespace=console -u covex-console.service -n 20` should end with the console
   naming its bind and its database role. A `FATAL` line names what is wrong.
5. Open the tunnel from your machine, as above.

The console is `PartOf=covex-backend.service`: a backend restart restarts it, and a stopped
backend stops it. Restarting the console alone (`systemctl restart covex-console`) never
touches the backend.
