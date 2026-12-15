-- deploy/pg-roles.sql  (formerly backend/migrations/0002_roles.sql)
-- Covex backend: least-privileged roles for the `app` schema.
--
-- OPERATOR-APPLIED, ONCE, AS SUPERUSER - deliberately NOT a sqlx migration.
-- sqlx runs every numbered .sql in backend/migrations/ as the APP role at boot,
-- but CREATE ROLE / ALTER ROLE / ALTER DEFAULT PRIVILEGES need superuser (or at
-- least CREATEROLE + ownership), so this file must never enter that flow. Apply
-- on the box AFTER the app has booted once (so 0001 has created schema `app`):
--
--     sudo -u postgres psql -d covex_app -f deploy/pg-roles.sql
--
-- Idempotent: safe to re-run.
--
-- THREE roles (the original 4-role plan had an `oracle` role for bundle_markets /
-- oracle_payout_sessions; that role is DROPPED because those tables are gone from
-- the MVP -- oracle_payout_sessions is DROP-ed in db.rs:346, the market_* tables are
-- excluded from this migration):
--
--   1. covex_app_writer   -- writer / indexer. Full DML on every app table. This is
--                            what the CURRENT single-process backend connects as
--                            (background workers + money paths both read and write
--                            everything). Maps to the box login role `covex_priv`.
--   2. covex_app_web      -- HTTP request-handler surface, least privilege. SELECT on
--                            all tables + INSERT/UPDATE only on the tables handlers
--                            actually write; NO DELETE. Provisioned for when the HTTP
--                            surface is split from the background workers. Maps to the
--                            box login role `covex_web`.
--   3. covex_app_readonly -- SELECT only. For analytics, the health-report script,
--                            and backup / restore-drill verification. NOT yet
--                            provisioned on the box (only covex_web / covex_priv
--                            exist there) -- see MIGRATION-PLAN.md provisioning note.
--
-- These three are NOLOGIN privilege-holding (group) roles. The actual LOGIN roles
-- and their PASSWORDS are provisioned OUT OF BAND on the box (systemd-creds), NEVER
-- in this file. Wire a login role to a privilege set with, e.g.:
--     GRANT covex_app_writer TO covex_priv;
--     GRANT covex_app_web    TO covex_web;
-- (those GRANT-membership statements are intentionally left commented at the bottom
-- so applying this migration on a fresh cluster does not fail on absent login roles.)
--
-- Role names are declared ONCE in the DO block below (edit them there); the GRANT /
-- REVOKE statements that follow use the same three names verbatim so they are easy
-- to grep and change together.

-- ---------------------------------------------------------------------------
-- Create the three privilege roles idempotently (Postgres has no CREATE ROLE IF
-- NOT EXISTS). NOLOGIN, no password: they only hold grants.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    r_writer   text := 'covex_app_writer';
    r_web      text := 'covex_app_web';
    r_readonly text := 'covex_app_readonly';
    rname      text;
BEGIN
    FOREACH rname IN ARRAY ARRAY[r_writer, r_web, r_readonly]
    LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = rname) THEN
            EXECUTE format('CREATE ROLE %I NOLOGIN', rname);
        END IF;
    END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- Schema usage. All three may resolve objects in `app`; none may create objects
-- in it THROUGH THESE PRIVILEGE ROLES. NOTE: the backend applies sqlx migrations
-- at boot as its LOGIN role, so that login role (covex_priv on the box) needs
-- CREATE on the database (for CREATE SCHEMA IF NOT EXISTS app) and CREATE on
-- schema app (for the migrator's CREATE TABLE) granted DIRECTLY - see the
-- membership-wiring section at the bottom. The web/readonly surfaces never
-- migrate and stay CREATE-less.
-- ---------------------------------------------------------------------------
GRANT USAGE ON SCHEMA app TO covex_app_writer, covex_app_web, covex_app_readonly;
REVOKE CREATE ON SCHEMA app FROM covex_app_writer, covex_app_web, covex_app_readonly;

-- Load-bearing: the Rust code uses UNQUALIFIED table names, so every role must find
-- `app` on its search_path. Set it as a per-role default in this database.
ALTER ROLE covex_app_writer   IN DATABASE covex_app SET search_path = app, public;
ALTER ROLE covex_app_web      IN DATABASE covex_app SET search_path = app, public;
ALTER ROLE covex_app_readonly IN DATABASE covex_app SET search_path = app, public;

-- ---------------------------------------------------------------------------
-- 1) covex_app_writer : full DML on every app table.
--    Why full: the crawler/indexer (insert_covenant, crawler_state upserts,
--    note_backfill), the payment verifier (insert_payment, confirm_payment,
--    upgrade_account, upgrade_covenant_record, record_event, save_generated_ui,
--    set_visibility), and the archiver (UPDATE covenants) touch every table, and
--    the events retention trim (db.rs:963) needs DELETE.
--    Identity columns (payments/generated_uis/events.id) are GENERATED ALWAYS AS
--    IDENTITY, whose sequence is driven by INSERT privilege -- no separate sequence
--    GRANT is required (a benefit over serial).
-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA app TO covex_app_writer;

-- ---------------------------------------------------------------------------
-- 2) covex_app_web : read everything; write only what request handlers write.
--    Read: every table feeds a GET handler (/covenants, /stats, /events,
--    covenant detail, paywall status).
--    Writes handlers perform:
--      auth_tokens     -- create_auth_token (INSERT), consume_auth_token (UPDATE)
--      accounts        -- consume_auth_token increments deployments_used (UPDATE)
--      covenants       -- set_claimed_metadata / save_ui_trust_config category (UPDATE)
--      generated_uis   -- save_generated_ui / save_ui_trust_config (INSERT/UPDATE)
--      visibilities    -- set_visibility (INSERT/UPDATE upsert)
--      p2sh_covenants  -- insert_p2sh_covenant / mark_p2sh_spent (INSERT/UPDATE)
--      events          -- record_event / record_event_once (INSERT)
--    No DELETE anywhere; no INSERT into covenants (only the indexer creates rows) or
--    payments (only the verifier). crawler_state is read-only to the web role.
-- ---------------------------------------------------------------------------
GRANT SELECT ON ALL TABLES IN SCHEMA app TO covex_app_web;
GRANT INSERT, UPDATE ON app.auth_tokens    TO covex_app_web;
GRANT UPDATE          ON app.accounts       TO covex_app_web;
GRANT UPDATE          ON app.covenants      TO covex_app_web;
GRANT INSERT, UPDATE ON app.generated_uis  TO covex_app_web;
GRANT INSERT, UPDATE ON app.visibilities   TO covex_app_web;
GRANT INSERT, UPDATE ON app.p2sh_covenants TO covex_app_web;
GRANT INSERT          ON app.events         TO covex_app_web;

-- ---------------------------------------------------------------------------
-- 3) covex_app_readonly : SELECT only, everywhere. No write of any kind.
-- ---------------------------------------------------------------------------
GRANT SELECT ON ALL TABLES IN SCHEMA app TO covex_app_readonly;

-- ---------------------------------------------------------------------------
-- Future tables: keep grants correct automatically for anything a later migration
-- adds to `app` (run as the migration owner so DEFAULT PRIVILEGES attach correctly).
-- ---------------------------------------------------------------------------
ALTER DEFAULT PRIVILEGES IN SCHEMA app
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO covex_app_writer;
ALTER DEFAULT PRIVILEGES IN SCHEMA app
    GRANT SELECT ON TABLES TO covex_app_readonly;
-- (covex_app_web is deliberately NOT given blanket default privileges: new tables
-- must have their handler-write grants added explicitly, so the least-privilege
-- surface never widens by accident.)

-- ---------------------------------------------------------------------------
-- Membership wiring to the box's out-of-band LOGIN roles. Left COMMENTED so this
-- migration applies cleanly on a fresh cluster where those roles do not exist yet;
-- run these on the box (or add them once the login roles are provisioned):
--
--   GRANT covex_app_writer TO covex_priv;   -- background workers + money paths
--   GRANT covex_app_web    TO covex_web;     -- (future) split HTTP surface
--   -- covex_app_readonly has no box login role yet; provision one out of band.
--
--   -- REQUIRED for the boot-time sqlx migrator (db::open_db runs
--   -- CREATE SCHEMA IF NOT EXISTS app + backend/migrations/*.sql as the login
--   -- role the service connects with):
--   GRANT CREATE ON DATABASE covex_app TO covex_priv;
--   GRANT CREATE ON SCHEMA app TO covex_priv;
-- ---------------------------------------------------------------------------
