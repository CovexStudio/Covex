-- 0001_schema.sql
-- Covex backend: the LIVE schema. Applied at startup by db::open_db via
-- sqlx::migrate!("./migrations"), and per-test by #[sqlx::test].
--
-- This is the ONLY sqlx migration: role/grant setup needs superuser and is
-- operator-applied ONCE from deploy/pg-roles.sql, never through the sqlx
-- migrator (which runs as the app role). Keep this file conservative: plain
-- CREATE SCHEMA / TABLE / INDEX IF NOT EXISTS plus one idempotent seed insert,
-- all transaction-safe.
--
-- Generated originally in Phase 1 by reading the old SQLite open_db() end to end
-- and applying every subsequent "ALTER TABLE ADD COLUMN" so each CREATE below
-- reflects the FINAL post-ALTER shape of a surviving table.
--
-- Design decisions (full rationale in MIGRATION-PLAN.md):
--   * ONE database, ONE schema `app`. NOT physically separate databases: the
--     archiver (covenants x events) and platform-stats paths JOIN/subquery across
--     these tables, which a cross-database split would break.
--   * SQLite INTEGER is always 64-bit, so every non-bool integer maps to `bigint`
--     (amount_sompi and DAA scores in particular need the full 64-bit range).
--   * INTEGER-as-bool columns map to `smallint` (NOT boolean). The live Rust SQL
--     compares these to integer literals (e.g. `WHERE is_active = 1` at db.rs:1641,
--     `DEFAULT 0/1`), and rusqlite already round-trips them as integers. smallint
--     keeps every existing `= 1` / `= 0` predicate and integer literal valid under
--     Postgres; boolean would force rewriting each comparison and each INSERT
--     literal. Consistency: ALL eight bool-ish columns are smallint.
--   * AUTOINCREMENT / INTEGER PRIMARY KEY -> `bigint generated always as identity`.
--     The app never inserts an explicit id, so GENERATED ALWAYS is safe at runtime;
--     the one-off data copier must use OVERRIDING SYSTEM VALUE (see the plan).
--   * TEXT -> text, REAL -> double precision. No BLOB columns survive.
--   * `(unixepoch())` DEFAULTs and runtime `unixepoch()` calls -> the Postgres
--     equivalent `extract(epoch from now())::bigint`.
--
-- IMPORTANT (load-bearing): the Rust code queries UNQUALIFIED table names
-- (`FROM covenants`, ...). For those to resolve to app.<table>, EVERY connection
-- must carry `search_path = app, public` - the pool sets it at connect time in
-- db::open_db (options startup parameter), and deploy/pg-roles.sql additionally
-- pins it per role as defense in depth. Tables are created schema-qualified here
-- so the objects land in `app` regardless of the creating session's search_path.

CREATE SCHEMA IF NOT EXISTS app;

-- ============================================================================
-- covenants  (db.rs:134 base; + network db.rs:398, + block_hash/reorged db.rs:421-422)
--   tier_rank appears BOTH in the base CREATE (db.rs:153) and as a conditional
--   ALTER (db.rs:440); on a fresh DB the base wins and the ALTER is skipped, so the
--   final shape has tier_rank exactly once. Row volume: LARGE (every indexed P2SH /
--   covenant across all networks; tens of thousands+, the hot read table).
-- ============================================================================
CREATE TABLE IF NOT EXISTS app.covenants (
    tx_id               text PRIMARY KEY,
    address             text NOT NULL,
    amount_kaspa        double precision NOT NULL DEFAULT 0,
    script_hash         text NOT NULL DEFAULT '',
    script_hex          text NOT NULL DEFAULT '',
    covenant_type       text NOT NULL DEFAULT '',
    category            text NOT NULL DEFAULT 'general',
    creator_addr        text NOT NULL DEFAULT '',
    description         text NOT NULL DEFAULT '',
    verified_tier       text NOT NULL DEFAULT 'FREE',
    verified_payment_tx text,
    verified_at         bigint,
    custom_ui_enabled   smallint NOT NULL DEFAULT 0,   -- bool
    full_logic_summary  text NOT NULL DEFAULT '',
    receiving_addresses text NOT NULL DEFAULT '',
    is_active           smallint NOT NULL DEFAULT 1,   -- bool
    block_daa_score     bigint NOT NULL DEFAULT 0,
    timestamp           bigint NOT NULL DEFAULT (extract(epoch from now())::bigint),
    tier_rank           bigint NOT NULL DEFAULT 0,
    network             text NOT NULL DEFAULT 'testnet-12',
    block_hash          text NOT NULL DEFAULT '',
    reorged             smallint NOT NULL DEFAULT 0    -- bool
);
CREATE INDEX IF NOT EXISTS idx_covenants_address       ON app.covenants(address);
CREATE INDEX IF NOT EXISTS idx_covenants_type          ON app.covenants(covenant_type);
CREATE INDEX IF NOT EXISTS idx_covenants_category      ON app.covenants(category);
CREATE INDEX IF NOT EXISTS idx_covenants_timestamp     ON app.covenants(timestamp);
CREATE INDEX IF NOT EXISTS idx_covenants_active        ON app.covenants(is_active);
CREATE INDEX IF NOT EXISTS idx_covenants_verified      ON app.covenants(verified_tier);
CREATE INDEX IF NOT EXISTS idx_covenants_creator       ON app.covenants(creator_addr);
CREATE INDEX IF NOT EXISTS idx_covenants_network       ON app.covenants(network);
CREATE INDEX IF NOT EXISTS idx_covenants_net_scripthex ON app.covenants(network, script_hex);
CREATE INDEX IF NOT EXISTS idx_covenants_block_hash    ON app.covenants(block_hash);
-- Composite sort index, ordered EXACTLY like the /covenants ORDER BY so Postgres
-- can walk it in reverse for `ORDER BY ... DESC LIMIT` without a sort (db.rs:447).
CREATE INDEX IF NOT EXISTS idx_covenants_rank
    ON app.covenants(is_active, tier_rank DESC, amount_kaspa DESC, timestamp DESC);

-- ============================================================================
-- payments  (db.rs:168 base; + network db.rs:454)
--   amount_sompi is bigint: sompi = KAS * 1e8, so a whole-supply amount exceeds
--   int4. Row volume: MODERATE (one row per detected treasury payment).
-- ============================================================================
CREATE TABLE IF NOT EXISTS app.payments (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tx_id           text NOT NULL UNIQUE,
    from_address    text NOT NULL,
    to_address      text NOT NULL,
    amount_sompi    bigint NOT NULL,
    amount_kaspa    double precision NOT NULL DEFAULT 0,
    tier            text NOT NULL,
    confirmations   bigint NOT NULL DEFAULT 0,
    status          text NOT NULL DEFAULT 'pending',
    covenant_id     text,
    timestamp       bigint NOT NULL DEFAULT (extract(epoch from now())::bigint),
    network         text NOT NULL DEFAULT 'testnet-12'
);
CREATE INDEX IF NOT EXISTS idx_payments_tier    ON app.payments(tier);
CREATE INDEX IF NOT EXISTS idx_payments_status  ON app.payments(status);
CREATE INDEX IF NOT EXISTS idx_payments_from    ON app.payments(from_address);
CREATE INDEX IF NOT EXISTS idx_payments_network ON app.payments(network);

-- ============================================================================
-- accounts  (db.rs:185 base; max_deployments/deployments_used already in base at
--   db.rs:191-192, the ALTER at db.rs:474 is a no-op on a fresh DB; + network db.rs:463)
--   Row volume: SMALL-MODERATE (one row per paying address per network).
-- ============================================================================
CREATE TABLE IF NOT EXISTS app.accounts (
    address          text PRIMARY KEY,
    tier             text NOT NULL DEFAULT 'FREE',
    payment_tx_id    text,
    paid_at          bigint,
    expires_at       bigint,
    max_deployments  bigint NOT NULL DEFAULT 1,
    deployments_used bigint NOT NULL DEFAULT 0,
    is_active        smallint NOT NULL DEFAULT 1,   -- bool
    created_at       bigint NOT NULL DEFAULT (extract(epoch from now())::bigint),
    network          text NOT NULL DEFAULT 'testnet-12'
);
CREATE INDEX IF NOT EXISTS idx_accounts_tier    ON app.accounts(tier);
CREATE INDEX IF NOT EXISTS idx_accounts_network ON app.accounts(network);

-- ============================================================================
-- auth_tokens  (db.rs:199)  one-time paywall deploy tokens.
--   Row volume: MODERATE, short-lived (expires_at default now()+3600).
-- ============================================================================
CREATE TABLE IF NOT EXISTS app.auth_tokens (
    token           text PRIMARY KEY,
    address         text NOT NULL,
    network         text NOT NULL,
    tier            text NOT NULL,
    used_for_deploy smallint NOT NULL DEFAULT 0,   -- bool
    created_at      bigint NOT NULL DEFAULT (extract(epoch from now())::bigint),
    expires_at      bigint NOT NULL DEFAULT (extract(epoch from now())::bigint + 3600)
);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_addr_net ON app.auth_tokens(address, network);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_expires  ON app.auth_tokens(expires_at);

-- ============================================================================
-- generated_uis  (db.rs:211)  generated / trust-config covenant UIs.
--   slug is UNIQUE and is the upsert conflict target (id is identity, never the
--   conflict key). Row volume: MODERATE.
-- ============================================================================
CREATE TABLE IF NOT EXISTS app.generated_uis (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    covenant_id     text NOT NULL,
    owner_address   text NOT NULL,
    tier            text NOT NULL,
    ui_html         text NOT NULL DEFAULT '',
    ui_config       text NOT NULL DEFAULT '{}',
    slug            text NOT NULL UNIQUE,
    is_published    smallint NOT NULL DEFAULT 1,   -- bool
    featured        smallint NOT NULL DEFAULT 0,   -- bool
    ui_generated_at bigint NOT NULL DEFAULT (extract(epoch from now())::bigint),
    created_at      bigint NOT NULL DEFAULT (extract(epoch from now())::bigint)
);
CREATE INDEX IF NOT EXISTS idx_uis_covenant ON app.generated_uis(covenant_id);
CREATE INDEX IF NOT EXISTS idx_uis_owner    ON app.generated_uis(owner_address);
CREATE INDEX IF NOT EXISTS idx_uis_featured ON app.generated_uis(featured);

-- ============================================================================
-- visibilities  (db.rs:228)  per-covenant tier / featured / priority overrides.
--   Row volume: SMALL-MODERATE (keyed by covenant_id, one per curated covenant).
-- ============================================================================
CREATE TABLE IF NOT EXISTS app.visibilities (
    covenant_id   text PRIMARY KEY,
    tier          text NOT NULL DEFAULT 'FREE',
    featured      smallint NOT NULL DEFAULT 0,   -- bool
    priority      bigint NOT NULL DEFAULT 0,
    custom_domain text
);
CREATE INDEX IF NOT EXISTS idx_vis_tier     ON app.visibilities(tier);
CREATE INDEX IF NOT EXISTS idx_vis_featured ON app.visibilities(featured);

-- ============================================================================
-- crawler_state  (db.rs:252 base / recreated db.rs:525; + backfill_* db.rs:550-554)
--   Per-network scan + backfill watermarks. Composite PK (id, network); id is a
--   constant 1. Row volume: TINY (a handful of network rows). Seeded below with the
--   same three networks the code seeds (db.rs:531-533).
-- ============================================================================
CREATE TABLE IF NOT EXISTS app.crawler_state (
    id                   bigint NOT NULL DEFAULT 1,
    network              text NOT NULL DEFAULT 'testnet-12',
    last_scanned_daa     bigint NOT NULL DEFAULT 0,
    backfill_gap_top     bigint NOT NULL DEFAULT 0,
    backfill_covered_top bigint NOT NULL DEFAULT 0,
    backfill_seed_top    bigint NOT NULL DEFAULT 0,
    backfill_cursor_daa  bigint NOT NULL DEFAULT 0,
    backfill_cursor_hash text,
    PRIMARY KEY (id, network)
);
-- Seed rows (db.rs:531-533). ON CONFLICT DO NOTHING == the SQLite INSERT OR IGNORE.
INSERT INTO app.crawler_state (id, network, last_scanned_daa) VALUES
    (1, 'testnet-12', 0),
    (1, 'testnet-10', 0),
    (1, 'mainnet',    0)
ON CONFLICT (id, network) DO NOTHING;

-- ============================================================================
-- events  (db.rs:274)  activity log (tier_upgraded, etc). Trimmed to the most
--   recent 5000 rows by a retention DELETE (db.rs:963). Row volume: BOUNDED ~5000.
--   idx_events_time is a DESC index to match `ORDER BY timestamp DESC`.
-- ============================================================================
CREATE TABLE IF NOT EXISTS app.events (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_type   text NOT NULL,
    covenant_id  text NOT NULL DEFAULT '',
    network      text NOT NULL DEFAULT 'testnet-12',
    amount_kaspa double precision NOT NULL DEFAULT 0,
    detail       text NOT NULL DEFAULT '',
    timestamp    bigint NOT NULL DEFAULT (extract(epoch from now())::bigint)
);
CREATE INDEX IF NOT EXISTS idx_events_time     ON app.events(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_events_network  ON app.events(network);
CREATE INDEX IF NOT EXISTS idx_events_covenant ON app.events(covenant_id);

-- ============================================================================
-- p2sh_covenants  (db.rs:329)  redeemable script-locked custody records.
--   SURVIVING (not in the excluded/deferred set): written by insert_p2sh_covenant
--   (db.rs:2117), read by get_p2sh_covenant (db.rs:2145), spent-marked by
--   mark_p2sh_spent (db.rs:2167); referenced from the live covenant path
--   (main.rs:1265). created_at has NO default in the source (always supplied by the
--   insert), preserved here. Row volume: MODERATE.
-- ============================================================================
CREATE TABLE IF NOT EXISTS app.p2sh_covenants (
    tx_id             text PRIMARY KEY,
    network           text NOT NULL,
    p2sh_address      text NOT NULL,
    redeem_script_hex text NOT NULL,
    redeem_kind       text NOT NULL,
    amount_sompi      bigint NOT NULL,
    outpoint_index    bigint NOT NULL,
    owner_addr        text NOT NULL,
    spent_tx_id       text,
    created_at        bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_p2sh_address ON app.p2sh_covenants(p2sh_address);
