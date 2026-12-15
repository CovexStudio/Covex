-- 0009_address_display_name.sql
--
-- The first string this product will store because a stranger typed it about THEMSELVES.
--
-- WHY A NEW TABLE AND NOT A COLUMN ON app.accounts.
-- `accounts` has exactly one live writer, `upgrade_account_exec` in backend/src/db.rs, and it
-- runs when a payment is credited. A row therefore exists only for an address that has PAID.
-- A display name has to be settable by any address, so putting it on `accounts` would mean
-- minting account rows for non-payers - polluting the table the tier reads, the deployment
-- quota and the platform stats are computed from, and doing it with hostile input. The profile
-- track's own rule is that a name is decoration on top of an address and never authoritative
-- for anything; keeping it in its own table is that rule expressed in the schema. Nothing in
-- the money path joins to this table, and nothing here is ever read to decide a tier, a
-- payment or a destination.
--
-- ABSENCE IS THE ONLY "NO NAME".
-- `display_name` is NOT NULL and clearing a name DELETES the row, so there is exactly one
-- representation of "this address has no name". The alternative (a nullable column, or an
-- empty string) gives two, and migration 0005 in this same directory is a written record of
-- what that ambiguity costs: NULL-vs-0 there is load-bearing precisely because "not checked
-- yet" and "checked and empty" had to stop looking alike.
--
-- WHAT THIS TABLE DELIBERATELY DOES NOT CARRY.
--   * No uniqueness constraint on display_name. Uniqueness would turn the first write into a
--     land grab and invite squatting on names that look like this product; the address stays
--     the canonical identifier either way. If the owner ever wants uniqueness it is a later,
--     additive migration plus a policy for who arbitrates a collision.
--   * No moderation or takedown state. That belongs with the public-exposure phase, which is
--     blocked on the owner's takedown decision; building the column now would imply a
--     publishing system that does not exist yet.
--   * No index beyond the primary key. The only query phase 1 supports is "the name for this
--     one address". A name-to-address lookup is a search feature, and a search feature over
--     stranger-typed strings is a design decision, not a schema detail.
--
-- Every object is `app.`-qualified, per the rule stated in 0001_schema.sql: a migration runs
-- before any session search_path can be relied on, so an unqualified name fails with
-- `relation "..." does not exist`.

CREATE TABLE IF NOT EXISTS app.address_profiles (
    -- The wallet address this profile belongs to, and the only identifier that is canonical.
    address       text PRIMARY KEY,
    -- The stranger-typed string. Validated and capped on the way in, escaped on the way out,
    -- and never rendered as, or adjacent to, a payment destination.
    display_name  text NOT NULL,
    -- Which network the address belongs to, recorded for provenance. The service is
    -- mainnet-only by boot refusal, so this is 'mainnet' in practice.
    network       text NOT NULL DEFAULT 'mainnet',
    -- When the current name was set. Service clock, not a chain fact.
    name_set_at   bigint NOT NULL DEFAULT (extract(epoch from now())::bigint),
    created_at    bigint NOT NULL DEFAULT (extract(epoch from now())::bigint)
);
