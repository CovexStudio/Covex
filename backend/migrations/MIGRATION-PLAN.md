# Covex backend: SQLite to PostgreSQL migration plan

Status: PHASES 1-3 complete IN CODE (db.rs is sqlx/PgPool, every caller is async,
all 15 HTTP tests are ported - the 14 DB-touching ones run under `#[sqlx::test]`,
the signer-harness self-test stays a plain `#[test]` because it never opens a DB);
the box still owes `cargo` lock regeneration + the release-mode gate, and Phase 4
(running the copier + cutover) is an operator step using `deploy/sqlite-to-pg.sh`.

## Executed-state notes (Phase 2+3, code wins over plan where they differed)

* **Roles are NOT a sqlx migration any more.** sqlx runs every numbered `.sql`
  in `backend/migrations/` as the APP role at boot, but role/grant setup needs
  superuser. `0002_roles.sql` moved to **`deploy/pg-roles.sql`**, operator-applied
  ONCE (`sudo -u postgres psql -d covex_app -f deploy/pg-roles.sql`, idempotent).
  `0001_schema.sql` is the sole sqlx migration. The login role the service
  connects with additionally needs `CREATE` on the database and on schema `app`
  for the boot-time migrator (grants listed at the bottom of pg-roles.sql).
* **search_path is set by the POOL, not only the role**: `db::open_db` sends
  `-c search_path=app,public` in the startup packet of every connection
  (`PgConnectOptions::options`) - load-bearing for the unqualified table names;
  the per-role setting in pg-roles.sql is defense in depth.
* **Section 2 feature set changed by locked decision**: `tls-rustls` is NOT
  enabled (DATABASE_URL is loopback-only; no TLS surface) and `chrono` is not
  needed (all times are bigint epoch seconds). Features shipped:
  `runtime-tokio, postgres, migrate, macros` - runtime query API only, never
  `query!()`, so no DATABASE_URL at build time.
* **rusqlite/r2d2/r2d2_sqlite dropped immediately** (not "after cutover" as
  Section 2 suggested): the Phase-4 copier is `deploy/sqlite-to-pg.sh` (sqlite3
  CLI + psql \copy), not a Rust binary, so no SQLite dependency remains.
* **Section 1 CONFLICT already resolved by commit 8fbc593**: `count_pot_resolutions`,
  its `_conn` twin, `resolutions_tests`, and both `main.rs` callers were removed
  before this port (`resolutions` is hardcoded 0 in the analytics responses), so
  no `skill_games` dependency existed to port.
* **The `_conn` split is gone**: with async sqlx there is no blocking wrapper, so
  each `foo`/`foo_conn` pair collapsed into one `async fn foo(&Db, ...)`
  (`get_events`, `count_events`, `query_covenants`, `covenant_stats`,
  `get_covenant_by_txid`, `get_custom_ui_id_set[_cached]`).
* **Both 3f money paths are real transactions**: `consume_auth_token` (CAS +
  increment + remaining-read in one tx, `Ok(None)` fail-closed contract intact)
  and the new `db::confirm_payment_and_upgrade` (confirm + upgrade_account +
  upgrade_covenant_record in one tx; the payment verifier calls it; UI regen and
  the activity event stay outside as best-effort).
* **The gate needs Postgres**: the full local gate (`ops/ci-full.ps1`) provisions
  a postgres service container and exports `DATABASE_URL` for `cargo test`
  (`#[sqlx::test]` creates one ephemeral database per test; the login role must
  own CREATEDB, which the container superuser does).

The whole persistence layer today is one SQLite file whose schema is built inline in
`backend/src/db.rs` `open_db()` (`CREATE TABLE IF NOT EXISTS` + "probe a column,
`ALTER` if missing" migrations). This plan ports it to ONE Postgres database, schema
`app`, with three least-privilege roles.

---

## 1. Surviving-table inventory

Every table below is created in `open_db()` and its FINAL post-`ALTER` shape is in
`0001_schema.sql`. Line numbers are where each `CREATE TABLE` lives in `db.rs`.

| Table (`db.rs` line) | Purpose | Row volume |
|---|---|---|
| `covenants` (134) | Core indexed covenant / P2SH catalog; the hot read table (`/covenants`, `/stats`, detail). | LARGE (tens of thousands+, all networks) |
| `payments` (168) | Detected treasury payments driving tier upgrades. | MODERATE |
| `accounts` (185) | Per-address paid tier + deployment quota, per network. | SMALL to MODERATE |
| `auth_tokens` (199) | One-time paywall deploy tokens (short-lived). | MODERATE, churns |
| `generated_uis` (211) | Generated + trust-config covenant UIs (keyed externally by `slug`). | MODERATE |
| `visibilities` (228) | Per-covenant tier / featured / priority overrides. | SMALL to MODERATE |
| `crawler_state` (252 / recreated 525) | Per-network forward + backfill scan watermarks. | TINY (a few network rows) |
| `events` (274) | Activity log; retention-trimmed to newest ~5000 rows (db.rs:963). | BOUNDED ~5000 |
| `p2sh_covenants` (329) | Redeemable script-locked custody records. | MODERATE |

### Excluded, and why

| Excluded table (`db.rs` line) | Reason |
|---|---|
| `custom_ui_configs` (238) | DEAD. Only the `CREATE TABLE` + two indexes exist; grepping the whole crate finds zero reads/writes. Dropped from the port. |
| `skill_games` (259) | Deferred games surface (out of MVP scope). See the CONFLICT note below. |
| `poker_matches` (292), `poker_hands` (302), `poker_sessions` (316), `poker_nonces` (323) | Deferred poker surface (out of MVP scope). No live reads/writes. |
| `bundle_markets` (347), `market_orders` (367), `market_bundles` (379) | Deferred prediction/bundled-market surface (out of MVP scope). No live reads/writes. |
| `oracle_payout_sessions` | Already gone: `open_db()` DROPs it unconditionally (db.rs:346) since Covex holds no server signing key. Never recreated. |

### CONFLICT the brief flagged (code wins, noted here)

The brief states these deferred tables were "already DELETED". They are NOT deleted
from `db.rs`: `open_db()` still executes `CREATE TABLE IF NOT EXISTS skill_games`,
`poker_*`, `bundle_markets`, `market_orders`, `market_bundles` as dead DDL. The MVP
cut (`scripts/check-mvp-exclusions.sh`) only removes ROUTES and MODULES, not table
DDL. We follow the brief and EXCLUDE them from the Postgres schema, but two loose
ends need a reviewer decision BEFORE Phase 2:

1. **`skill_games` is still read by the LIVE stats router.** `count_pot_resolutions`
   (db.rs:1657, and its `_conn` twin db.rs:1668) runs
   `SELECT COUNT(*) FROM skill_games g JOIN p2sh_covenants c ON c.tx_id = g.pot_tx ...`
   and is called from `main.rs:2227` and `main.rs:2259` to produce the `resolutions`
   field on the per-creator and platform-stats responses. If `skill_games` does not
   exist in Postgres, this query errors. Because the MVP ships no games surface,
   `resolutions` is always 0 in practice. **Reviewer decision:** in Phase 2 either
   (a) delete `count_pot_resolutions` + its two callers and hardcode `resolutions: 0`
   (or drop the field), or (b) re-include `skill_games` in the schema. Recommended:
   (a) -- it removes the last live dependency on a deferred table. `p2sh_covenants`
   stays regardless (it has independent live callers).

2. **The excluded upsert/date sites in `db.rs` (Section 3) must be removed, not
   ported,** when db.rs is rewritten, or they will reference non-existent tables.

---

## 2. Driver + Cargo.toml (Phase 2)

Use **`sqlx` 0.8** (async, compile-time-checked queries, built-in migrator that runs
`backend/migrations/*.sql`). Add to `backend/Cargo.toml` `[dependencies]`:

```toml
sqlx = { version = "0.8", default-features = false, features = [
    "runtime-tokio",   # we already run on tokio (Cargo.toml:8)
    "tls-rustls",      # match the existing rustls-only posture (reqwest, Cargo.toml:42)
    "postgres",
    "macros",
    "migrate",
    "chrono",          # chrono is already a dep (Cargo.toml:35)
] }
```

Keep `rusqlite` (Cargo.toml:27) ONLY for the one-off copier (Section 4); drop it
(and `r2d2`, `r2d2_sqlite`, Cargo.toml:28-29) once cutover is done.

- Runs on the box, not here: `cargo update -p sqlx` (and a plain `cargo build`) to
  regenerate `Cargo.lock`. This repo's gate runs `cargo test`/`clippy` in
  `--release`; run the same on the box after wiring.
- `sqlx` migrations table (`_sqlx_migrations`) is created in the connection's
  search_path; with the per-role `search_path = app, public` (0002) it lands in
  `app`. Fine.

**Why sqlx over alternatives:** `tokio-postgres` alone gives no migrator and no
compile-time query checking; `diesel` is heavier, its async story is younger, and it
would force an ORM rewrite of hand-written SQL that is already tuned (the
`idx_covenants_rank` walk, the dynamic filter builder). `sqlx` keeps the SQL literal,
adds `async`, and its `migrate!` runs exactly the `.sql` files in this directory.

---

## 3. Risky SQL sites to port

Line numbers are `backend/src/db.rs` unless prefixed with a module. "EXCLUDED" =
deferred table, delete the site instead of porting it.

### 3a. `INSERT OR REPLACE` / `INSERT OR IGNORE` -> per-site `ON CONFLICT`

| Site | Table | Conflict target | Semantics | Port |
|---|---|---|---|---|
| 531-533 | `crawler_state` | `(id, network)` | IGNORE | `ON CONFLICT (id, network) DO NOTHING` (already reproduced as the seed in `0001_schema.sql`). |
| 1804 | `payments` | `(tx_id)` UNIQUE | IGNORE | `ON CONFLICT (tx_id) DO NOTHING`. |
| 1917 | `generated_uis` | `(slug)` UNIQUE | REPLACE | `ON CONFLICT (slug) DO UPDATE SET` covenant_id/owner_address/tier/ui_html/ui_config/is_published/featured/ui_generated_at/created_at = excluded.*. |
| 1944 | `generated_uis` | `(slug)` UNIQUE | REPLACE | same as 1917 (trust-config path, slug = `trust-<covenant_id>`). |
| 2080 | `visibilities` | `(covenant_id)` PK | REPLACE | `ON CONFLICT (covenant_id) DO UPDATE SET tier/featured/priority/custom_domain = excluded.*`. |
| 2117 | `p2sh_covenants` | `(tx_id)` PK | REPLACE | `ON CONFLICT (tx_id) DO UPDATE SET` all columns = excluded.*, INCLUDING `spent_tx_id = excluded.spent_tx_id` (the INSERT passes NULL) and `created_at`. See warning. |
| 2214 | `bundle_markets` | -- | -- | EXCLUDED (deferred). Delete. |
| 2365 | `market_orders` | -- | -- | EXCLUDED (deferred). Delete. |
| 2426 | `market_bundles` | -- | -- | EXCLUDED (deferred). Delete. |

**REPLACE vs DO UPDATE semantic warning.** SQLite `INSERT OR REPLACE` DELETEs the
conflicting row then INSERTs a fresh one (an identity `id` would change);
`ON CONFLICT DO UPDATE` keeps the existing row (and its `id`). For `generated_uis`
this is harmless (external key is `slug`, not `id`). For **`p2sh_covenants` (2117)
this is money-adjacent**: re-recording an already-spent p2sh under REPLACE resets
`spent_tx_id` to NULL. To preserve that exact behavior, the `DO UPDATE` MUST set
`spent_tx_id = excluded.spent_tx_id` (NULL). **Reviewer:** confirm reset-on-reinsert
is intended (it matches today's behavior) rather than "keep spent marker".

Also already using native `ON CONFLICT` (valid in PG as written, EXCEPT the 2-arg
`MAX`, see 3c): `accounts` upsert (1880, `ON CONFLICT(address)`), `note_backfill_gap`
(2493), `save_backfill_cursor` (2539), `complete_backfill` (2555).

### 3b. `LIKE` on user input -> `ILIKE` (case-sensitivity regression)

- **1142** (covenant search, `get_covenants` filter builder): five clauses
  `covenant_type LIKE ?{i} ESCAPE '\' OR description LIKE ... OR category ... OR
  tx_id ... OR address ...`. SQLite `LIKE` is case-INSENSITIVE for ASCII by default;
  Postgres `LIKE` is case-SENSITIVE. Port each `LIKE` to `ILIKE` (keeps `ESCAPE '\'`)
  to preserve the current search behavior on `/covenants?q=`. This is the only
  user-input `LIKE` in the crate.

### 3c. Scalar two-arg `MAX(a,b)` / `MIN(a,b)` -> `GREATEST` / `LEAST`

- **2496** `note_backfill_gap`: `MAX(backfill_gap_top, excluded.backfill_gap_top)`
  -> `GREATEST(backfill_gap_top, excluded.backfill_gap_top)`.
- **2558** `complete_backfill`: `MAX(backfill_covered_top, excluded.backfill_covered_top)`
  -> `GREATEST(...)`.

Both are inside `ON CONFLICT ... DO UPDATE` on `crawler_state`. In Postgres `MAX` is
an aggregate with no 2-arg scalar form, so these would FAIL LOUDLY at runtime (not
silently) until changed. No 2-arg `MIN` exists in the crate.

### 3d. Dynamic `IN (?, ?, ...)` lists -> `= ANY($1)`

- **735-744** `reconcile_reorgs`: builds `block_hash IN ({placeholders})` from
  `removed_block_hashes` via `format!` + positional binds. Port to
  `... WHERE network = $1 AND reorged = 0 AND is_active = 1 AND block_hash = ANY($2)`
  binding `removed_block_hashes` as a single `text[]`. This is a reorg-correctness
  path (marks covenants `reorged`/inactive), so verify parity carefully.

Not risky (leave as-is, valid PG): static literal `IN` lists at **1105**, the
`PAID_TIER_SQL` const **1174** (`IN ('BUILDER','PRO','MAX')`), and `main.rs:433`.

Subquery `IN`/`NOT IN` (valid PG, low risk): **963** `DELETE FROM events WHERE id NOT
IN (SELECT id FROM events ORDER BY id DESC LIMIT 5000)` and the archiver
`main.rs:435` `tx_id NOT IN (SELECT covenant_id FROM events WHERE ...)`. NULL-safety:
`NOT IN (subquery)` returns no rows if the subquery yields any NULL; both subqueries
select `NOT NULL` columns (`events.id`, `events.covenant_id NOT NULL DEFAULT ''`), so
they are safe. Note it in review.

### 3e. `date(x,'unixepoch')` / `strftime` and `unixepoch()` runtime calls

- **1326** (events daily timeline): `date(timestamp, 'unixepoch')` ->
  `to_char(to_timestamp(timestamp) AT TIME ZONE 'UTC', 'YYYY-MM-DD')`. SQLite
  `date(...,'unixepoch')` yields a UTC `YYYY-MM-DD` string; `AT TIME ZONE 'UTC'`
  preserves that day boundary. `GROUP BY day` (on the output alias) is a Postgres
  extension that works. No `strftime` exists in the crate.
- Runtime `unixepoch()` (a function call, distinct from column DEFAULTs) ->
  `extract(epoch from now())::bigint`, at: **672** (insert_covenant), **1782**
  (upgrade_covenant_record `verified_at`), **1805** (insert_payment), **1882/1884**
  (upgrade_account `paid_at`/`created_at`), **1918** (save_generated_ui), **1945**
  (save_ui_trust_config), **2119** (insert_p2sh_covenant), and `main.rs:434/437`
  (archiver `unixepoch() - 30*86400`). EXCLUDED deferred sites (delete, do not port):
  **2216, 2318, 2366, 2426**. (The column DEFAULTs are already translated in
  `0001_schema.sql`.)

### 3f. Missing `.transaction()` on money paths

There are ZERO explicit transactions in the crate today (`grep '.transaction('`
finds none), so every multi-statement path runs statement-by-statement. Two money
paths MUST become real transactions in the port, because under an async `PgPool` each
`.execute().await` can otherwise take a DIFFERENT pooled connection (SQLite's single
`db.lock()` hid this):

1. **`consume_auth_token` (2633-2677).** Three statements on one `db.lock()`:
   the atomic gate `UPDATE auth_tokens SET used_for_deploy = 1 WHERE ... AND
   used_for_deploy = 0 AND expires_at > ?` (rowcount CAS), then `UPDATE accounts SET
   deployments_used = deployments_used + 1`, then `SELECT max_deployments -
   deployments_used`. Wrap all three in `let mut tx = pool.begin().await?; ...;
   tx.commit().await?`. Keep the rowcount CAS as the gate (return `None` when 0 rows
   updated, still failing closed); the transaction makes the consume + increment
   atomic. This is the path the be877f0 fix hardened; the transaction finishes it.
2. **Payment-confirmed pipeline (`payment_verifier.rs:151-212`).** Guard
   `is_payment_confirmed` (151) then `confirm_payment` (152, UPDATE payments) ->
   `upgrade_account` (160) -> `record_event_once` (177, best-effort) ->
   `upgrade_covenant_record` (202): five separate `db.lock()` calls. A crash between
   `confirm_payment` and `upgrade_account` leaves `payments.status='confirmed'` while
   the account is NOT upgraded, and the `is_payment_confirmed` guard then blocks
   reprocessing forever (a permanently lost upgrade). Wrap `confirm_payment` +
   `upgrade_account` + `upgrade_covenant_record` in ONE transaction. Keep the UI
   regen (`save_generated_ui` 274 / `set_visibility` 284) OUTSIDE it: it is already a
   spawned best-effort task.

### 3g. r2d2 / `db.lock()` / `conn_or_log` / `db::blocking` -> async `PgPool`

This is the structural change; every caller becomes `.await`.

- `Db` + `lock()` (15-25): `r2d2::Pool<SqliteConnectionManager>` -> `sqlx::PgPool`.
  The `lock()` name was a shim so ~109 `let conn = db.lock().unwrap();` sites compiled
  unchanged; going async, those bodies become `sqlx::query(...).fetch_*/.execute(&pool)
  .await`. Every `pub fn` in `db.rs` that takes `&Db` (about 77 fn signatures)
  becomes `async fn`.
- `conn` / `conn_or_log` (49 / 74) and `POOL_CHECKOUT_ATTEMPTS` retry (30): replaced
  by `PgPool` acquire + `acquire_timeout`. `conn_or_log`'s "degrade on pool
  exhaustion" maps to handling `sqlx::Error::PoolTimedOut` (read handlers return
  empty, money gates fail closed).
- `db::blocking` (94, spawn_blocking wrapper for hot sync reads, ~10 call sites):
  removed; async sqlx queries are already non-blocking, so callers become direct
  `.await`.
- Ripple crates that gain `.await`: `main.rs`, `payment_verifier.rs`, `crawler.rs`,
  `indexer.rs`, `resolver_failover.rs`, `signer.rs`, `broadcast.rs`, `resolve.rs`,
  and the `http_integration.rs` test helpers. This is Phase 3.

---

## 4. One-off SQLite to Postgres copier (Phase 4)

A small standalone binary (e.g. `backend/src/bin/pg_copy.rs`, behind a feature so it
is not in the normal build), reading via `rusqlite` and writing via `sqlx`:

1. Read each surviving table from the live SQLite file in PK order.
2. Insert into `app.<table>` in batches inside one transaction per table (or `COPY`
   via `PgCopyIn` for `covenants` / `events`, the largest).
3. **Identity columns:** `payments`, `generated_uis`, `events` use
   `GENERATED ALWAYS AS IDENTITY`, which REJECTS explicit `id` inserts. Copy their
   rows with `INSERT INTO app.<t> (id, ...) OVERRIDING SYSTEM VALUE VALUES (...)` to
   preserve ids, then realign the identity:
   `SELECT setval(pg_get_serial_sequence('app.<t>','id'), (SELECT max(id) FROM app.<t>));`
4. Do NOT copy excluded tables. Do NOT copy `custom_ui_configs`.

**Parity checks after copy (must all match):**
- Row count per table: `SELECT count(*)` SQLite vs Postgres.
- `covenants`: `count(*) WHERE is_active = 1`; `sum(amount_kaspa) WHERE is_active=1`
  (the TVL basis, main.rs:2245); `count(*)` grouped by `network`; `max(timestamp)`.
- `payments`: `count(*) WHERE status='confirmed'`; `sum(amount_kaspa)` confirmed.
- `accounts`: `count(*)`, `sum(deployments_used)`, `sum(max_deployments)`.
- `events`: `count(*)`, `max(timestamp)`, `count(*)` grouped by `event_type`.
- `p2sh_covenants`: `count(*)`, `count(*) WHERE spent_tx_id IS NOT NULL`.
- `crawler_state`: exact row-by-row equality of every watermark column per network.

---

## 5. Parity gate

- **`backend/src/http_integration.rs`** (15 tests) MUST stay green against the
  Postgres-backed build: `harness_router_serves_health`,
  `harness_post_extractor_reaches_handler`, `harness_test_signer_matches_backend_verify`,
  `paywall_unpaid_address_gets_free_tier_no_token`, `paywall_paid_account_issues_token`,
  `paywall_exhausted_credits_refuses`,
  `paywall_consume_once_then_replay_and_expired_are_rejected`,
  `paywall_consume_unknown_token_rejected`, `custody_mainnet_dev_mode_signing_rejected`,
  `custody_mainnet_raw_key_signing_rejected`, `metadata_unsigned_write_rejected_and_no_row`,
  `metadata_valid_sign_succeeds_then_nonce_replay_rejected`, `metadata_wrong_creator_rejected`,
  `terminal_config_oversize_body_returns_413`, `middleware_rate_limiter_trips_after_capacity`.
  `fresh_db()` (http_integration.rs:52) must be switched to spin up an ephemeral
  Postgres schema (e.g. a per-test schema or a testcontainer) instead of the SQLite
  temp file, WITHOUT changing the assertions.
- Also keep green the in-`db.rs` unit tests that exercise ported SQL:
  `resolutions_tests` (db.rs:1693) and `perf_sort_tests` (db.rs:2693). Note:
  `resolutions_tests` covers `count_pot_resolutions` (the `skill_games` JOIN); it is
  removed or rewritten alongside the Section-1 CONFLICT decision.
- **Side-by-side JSON diff:** run the OLD SQLite build and the NEW Postgres build
  against the same copied dataset and `diff` the JSON responses of `/covenants` (list
  + `?q=` search + `?network=` + pagination), `/stats`, and `/events`. They must be
  byte-identical modulo intended differences. This is the gate that catches the
  `LIKE` -> `ILIKE` case behavior, the `date()` timeline translation, the reorg
  `= ANY` port, and the sort order (`idx_covenants_rank`).

---

## 6. Phased checklist (each phase has an objective gate)

- **Phase 1 (done):** `0001_schema.sql`, `0002_roles.sql`, this plan. Additive only.
  Gate: `bash scripts/separation-guard.sh` clean; no existing file modified.
- **Phase 2 (db.rs rewrite, on the box):** add sqlx deps (Section 2), regenerate
  `Cargo.lock`; rewrite `db.rs` to `PgPool` + async helpers; apply every Section-3
  translation; resolve the Section-1 `skill_games`/`count_pot_resolutions` decision.
  Gate: `cargo build --release` and `cargo clippy --release` clean; `sqlx migrate
  run` applies 0001+0002 to a scratch database with no error.
- **Phase 3 (async ripple):** add `.await` through `main.rs`, `payment_verifier.rs`,
  `crawler.rs`, `indexer.rs`, `resolver_failover.rs`, `signer.rs`, `broadcast.rs`,
  `resolve.rs`, and the test helpers; wrap the two money paths (3f) in transactions.
  Gate: `cargo test --release` green, INCLUDING all 15 `http_integration.rs` tests
  running against Postgres.
- **Phase 4 (copier + cutover):** build the copier (Section 4), copy the live data,
  run every Section-4 parity check, run the Section-5 JSON diff, then cut the service
  over. Gate: all parity checks equal AND the JSON diff is empty (modulo intended
  changes); then drop `rusqlite`/`r2d2`/`r2d2_sqlite`.

---

## 7. Provisioning mismatch vs. the box (flag before Phase 2)

The box has Postgres 18 with databases `covex_app` / `covex_history` /
`covex_wallets` / `covex_backup` and roles `covex_web` / `covex_priv`. Against this
design:

1. **4 databases vs. 1 database + schemas.** This design needs ONE database because
   the archiver (`main.rs:431`, `covenants` x `events` subquery) and platform-stats
   (`covenants` x `payments` x `events`) join across these tables, and Postgres
   cannot JOIN across separate databases without `dblink`/FDW. ALL Phase 1 surviving
   tables are app-domain, so they all live in ONE database (`covex_app`), schema
   `app` -> no cross-database JOIN is needed for Phase 1. If `history`/`wallets` data
   ever needs to JOIN app tables, they must become SCHEMAS in the same database, not
   separate databases. Confirm the target is `covex_app` and treat
   `covex_history`/`covex_wallets`/`covex_backup` as out of Phase 1 scope.
2. **2 roles vs. 3.** `covex_priv` maps to `covex_app_writer`; `covex_web` maps to
   `covex_app_web`; `covex_app_readonly` is NEW and is NOT provisioned on the box.
   Provision a read-only login role out of band (systemd-creds) if the health-report
   script / restore drills should use it.
3. **`search_path` is load-bearing.** The Rust code uses unqualified table names, so
   the box role setup must include `ALTER ROLE ... IN DATABASE covex_app SET
   search_path = app, public` (0002 does this for the three privilege roles; ensure
   the actual login roles inherit it or get it too).
4. **Passwords are out of band.** `0002_roles.sql` creates NOLOGIN privilege roles
   only; LOGIN + passwords are set via systemd-creds on the box, never in the repo.
