-- Resolver-attested names, phase 2 of the profile track.
--
-- WHAT THIS TABLE HOLDS, AND WHAT IT DELIBERATELY DOES NOT.
--
-- It holds a POINTER: which .kas domain an address says it owns. It does not hold a name, and
-- nothing that reads it may treat it as one. The name is decided by the KNS resolver, live, on
-- every read, because the entire value of an attested name is that a third party vouches for it
-- and a row in this database is not a third party.
--
-- That is why there is no `attested_name` column, no `verified` boolean, and no `last_verified_at`
-- here. Each of those would be a place for a stale answer to sit looking authoritative, and the
-- first time the resolver was slow somebody would read one instead of asking. Freshness lives in
-- an in-memory cache with a stated lifetime (backend/src/attested_name.rs), which cannot survive
-- a restart and therefore cannot quietly become the source of truth.
--
-- WHY A SEPARATE TABLE RATHER THAN A COLUMN ON app.address_profiles.
--
-- address_profiles holds the SELF-CHOSEN name: a person typed it and nobody vouches for it. The
-- two kinds of name must never be confused, and the cheapest way to guarantee that is to make it
-- impossible to read one while meaning the other. Separate tables mean separate queries and
-- separate types all the way up. A nullable column beside display_name would have put the two a
-- single typo apart, and would have broken the phase 1 test that pins address_profiles to its
-- exact column list, which exists precisely to make a change like that visible.
--
-- An address may claim at most one domain: the primary key is the address. A person who owns
-- several .kas domains picks which one represents them, the same way they pick one display name.

CREATE TABLE IF NOT EXISTS app.address_attestations (
    address     text PRIMARY KEY,
    -- The claimed domain, lowercase, already through the character policy in
    -- backend/src/attested_name.rs before it ever reaches here. Stored as written so the read
    -- path can re-parse it: a row saved before the policy tightened is refused on read rather
    -- than grandfathered into being renderable.
    kas_domain  text NOT NULL,
    network     text NOT NULL DEFAULT 'mainnet',
    claimed_at  bigint NOT NULL DEFAULT (extract(epoch from now())::bigint)
);

-- No index beyond the primary key. Every read is by address, which the primary key already
-- serves. An index on kas_domain would answer "who claims this domain", a question nothing asks
-- and which invites a reverse lookup this platform deliberately does not offer: the resolver, not
-- this table, is what says who owns a domain.
