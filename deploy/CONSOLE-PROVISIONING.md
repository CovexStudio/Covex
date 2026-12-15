# Console provisioning: the read-only role, on the box, by hand

This is the operator step that makes the admin console's read-only database role REAL on the
production box. Nothing in the autodeploy does it, nothing in a migration does it, and until it
has been done the role does not exist there and the console cannot connect. Everything below is
run as root over the existing SSH session; there is no new credential, no password, and no new
network surface anywhere in it.

What is being provisioned, and why it is shaped this way:

| Piece | What it is | Where it comes from |
|---|---|---|
| `covex_console` | A NOLOGIN Postgres role holding exactly the column-level `SELECT` grants the exposure budget allows. No `INSERT`, `UPDATE` or `DELETE` anywhere, never `ON ALL TABLES`, no default privileges, member of nothing. | [pg-console-role.sql](pg-console-role.sql), GENERATED from `docs/admin-console/exposure-budget.json` by `scripts/generate-console-grants.mjs` and byte-compared by `scripts/check-console-grants-drift.sh`. Never edited by hand. |
| `covex_console_login` | The LOGIN role the console process connects as. Its ONLY privilege is membership of `covex_console`, so everything it can read is decided by the generated file above. It has no password: it authenticates by operating-system identity (peer authentication) over the Postgres UNIX socket. | Created below, by hand, once. |
| `covex-console` | The operating-system user `covex-console.service` runs as. `pg_ident.conf` maps it to `covex_console_login` and nothing else. | Created below, by hand, once (`covex-console-install.sh` also creates it if absent). |

The generated file grants nothing to the login role and the suite in
`backend/src/console_role_tests.rs` asserts that (zero `pg_auth_members` rows for the generated
role). The one membership grant on this page is the one deliberate exception, made by the
operator, and it is the whole reason the login role exists: a role with a login and nothing of
its own, inheriting a role with grants and no login.

## 1. Apply the generated grants (idempotent, re-run after every land that changes them)

The app must have booted at least once so that schema `app` and every table exist. Then:

```bash
cd /srv/covex-src/covex
sudo -u postgres psql -d covex_app -v ON_ERROR_STOP=1 -f deploy/pg-console-role.sql
```

`ON_ERROR_STOP=1` is load-bearing: without it psql keeps going past a failed statement and exits
0, and a role with half its grants would look provisioned. The file converges: its `REVOKE`
lines drop whatever an earlier version granted before the `GRANT` lines run, so re-running it
after the budget moves narrows the role as well as widening it.

## 2. Create the operating-system user (once)

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin covex-console
```

`covex-console-install.sh` performs this step too, so it is safe to have done it here first.

## 3. Create the login role (once)

```bash
sudo -u postgres psql -d covex_app -v ON_ERROR_STOP=1 -c "CREATE ROLE covex_console_login LOGIN INHERIT IN ROLE covex_console;"
```

Nothing else is ever granted to `covex_console_login` directly. If a later need appears, it
goes into the exposure policy, through the generator, into the generated file, and through the
gate; a direct `GRANT ... TO covex_console_login` would bypass every check this track built.

## 4. Peer authentication, no password (once)

Add ONE line to `pg_hba.conf`, ABOVE the general `local` lines so it is matched first
(`sudo -u postgres psql -tAc 'show hba_file'` prints the path):

```
# TYPE  DATABASE   USER                  ADDRESS   METHOD
local   covex_app  covex_console_login             peer map=covex_console
```

And one line to `pg_ident.conf` (`show ident_file`):

```
# MAPNAME        SYSTEM-USERNAME   PG-USERNAME
covex_console    covex-console     covex_console_login
```

Then `sudo systemctl reload postgresql`. The mapping is one-to-one on purpose: only the
`covex-console` operating-system user can become `covex_console_login`, and it can become
nothing else.

## 4b. Let it connect to the database (once)

Provisioning on 2026-09-08 stopped dead here, and the runbook did not say why: every probe below
returned `FATAL: permission denied for database "covex_app"`, `User does not have CONNECT
privilege`. On a box where `PUBLIC`'s connect right has been revoked, and it has been on this one,
a role that is granted schema `USAGE` and column-level `SELECT` still cannot open a connection.

`deploy/pg-console-role.sql` does not grant this and MUST NOT: its drift gate allows exactly two
GRANT shapes, `USAGE` on the schema and a column-list `SELECT` on one table, and refuses anything
else in that file. A database-level privilege belongs here instead, granted once by the operator.

```bash
sudo -u postgres psql -d covex_app -v ON_ERROR_STOP=1 -c "GRANT CONNECT ON DATABASE covex_app TO covex_console;"
```

That is the whole of it. `CONNECT` lets the role open a session; it grants no read of any table,
which is still governed entirely by the generated file.

## 5. Prove it, before anything is started

Every line below is run AS the console's operating-system user, against the real database. Each
names the role explicitly with `-U`: psql otherwise connects as the OPERATING-SYSTEM username,
`covex-console`, which is not a Postgres role at all, and the probe fails with
`FATAL: role "covex-console" does not exist` before it ever reaches the privilege being tested. The
first two must be refused, the third must succeed; any other outcome means step 1, 3 or 4 is
not what this page says.

```bash
sudo -u covex-console psql -U covex_console_login -d covex_app -c "INSERT INTO app.events (event_type) VALUES ('provisioning-probe');"
#   expected: ERROR:  permission denied for table events
sudo -u covex-console psql -U covex_console_login -d covex_app -c "SELECT token FROM app.auth_tokens LIMIT 1;"
#   expected: ERROR:  permission denied for table auth_tokens
sudo -u covex-console psql -U covex_console_login -d covex_app -tAc "SELECT current_user, count(*) FROM app.accounts;"
#   expected: covex_console_login|<a number>
```

The refusals are the point. A console whose role can write is not the console this track
built, and the suite that proves the generated file cannot write (`cargo test --release
console_role_tests`, against a scratch database) says nothing about a box where the file was
never applied. That is what the three lines above are for.

## 6. Point the console at it

The console reads its connection string from `COVEX_CONSOLE_DATABASE_URL` in
`/etc/covex/console.env` (template installed by `covex-console-install.sh`), and refuses to
boot if the backend's `DATABASE_URL` is present in its environment at all. Over the socket, with
peer authentication, the string carries no password:

```
COVEX_CONSOLE_DATABASE_URL=postgresql:///covex_app?host=/var/run/postgresql&user=covex_console_login
```

What comes next (the unit, the journal namespace, the tunnel) is in
[CONSOLE-TUNNEL.md](CONSOLE-TUNNEL.md).

## What this page does NOT do

- It does not touch `deploy/pg-roles.sql` or its three roles. The console role is not built on
  `covex_app_readonly`, which is granted every table and every future table; the two must
  never be joined by a membership grant.
- It does not add a password, a TCP listener, an `md5` or `scram` line, or a `host` entry. If a
  connection string with a password ever appears in `console.env`, something on this page was
  skipped.
- It does not run at deploy time. Re-running step 1 after a land that changed the generated
  file is an operator action, and the console's `/healthz` and pipeline panel show the role it is
  connected as so a stale role is visible rather than silent.
