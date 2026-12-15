-- Fail-closed lifecycle and resolver observations for parimutuel markets.
ALTER TABLE app.markets
    ADD COLUMN IF NOT EXISTS attestor_status text NOT NULL DEFAULT 'pending';

ALTER TABLE app.markets
    ADD COLUMN IF NOT EXISTS attestor_last_error text;

ALTER TABLE app.markets
    ADD COLUMN IF NOT EXISTS attestor_checked_at timestamptz;

ALTER TABLE app.markets
    ADD COLUMN IF NOT EXISTS request_claimed boolean NOT NULL DEFAULT true;

ALTER TABLE app.markets
    ADD COLUMN IF NOT EXISTS admission_open boolean NOT NULL DEFAULT true;

ALTER TABLE app.markets
    ADD COLUMN IF NOT EXISTS settlement_watch_anchor text;

ALTER TABLE app.market_bids
    ADD COLUMN IF NOT EXISTS legacy_below_minimum boolean NOT NULL DEFAULT false;

-- Preserve historical tickets created before the 0.5 KAS minimum. The application never writes
-- this marker, so every new ticket is still required to meet the current minimum.
UPDATE app.market_bids
SET legacy_below_minimum = true
WHERE stake_sompi < 50000000;

-- NOT VALID preserves readable historical rows while PostgreSQL enforces each rule for every
-- new insert and update. Operators can validate the constraints separately after auditing any
-- legacy rows instead of rewriting fund history during deployment.
ALTER TABLE app.markets
    ADD CONSTRAINT markets_state_valid
    CHECK (state IN ('joining', 'frozen', 'funded', 'expired', 'settled')) NOT VALID;

ALTER TABLE app.markets
    ADD CONSTRAINT markets_request_id_nonempty
    CHECK (char_length(btrim(request_id)) BETWEEN 1 AND 256) NOT VALID;

ALTER TABLE app.markets
    ADD CONSTRAINT markets_winning_side_valid
    CHECK (winning_side IS NULL OR winning_side IN (0, 1)) NOT VALID;

ALTER TABLE app.markets
    ADD CONSTRAINT markets_attestor_status_valid
    CHECK (attestor_status IN ('pending', 'usable', 'closed_unusable', 'invalid', 'unavailable')) NOT VALID;

ALTER TABLE app.markets
    ADD CONSTRAINT markets_settlement_watch_anchor_shape
    CHECK (settlement_watch_anchor IS NULL OR settlement_watch_anchor ~ '^[0-9a-f]{64}$') NOT VALID;

ALTER TABLE app.market_bids
    ADD CONSTRAINT market_bids_side_valid
    CHECK (side IN (0, 1)) NOT VALID;

ALTER TABLE app.market_bids
    ADD CONSTRAINT market_bids_stake_valid
    CHECK (stake_sompi >= 50000000 OR legacy_below_minimum) NOT VALID;

ALTER TABLE app.market_bids
    ADD CONSTRAINT market_bids_state_valid
    CHECK (state IN ('intent', 'locked', 'settled')) NOT VALID;

-- Historical deployments admitted the same request more than once. Preserve every row because
-- frozen rows can hold funds. Elect exactly one canonical claimant per request, preferring a
-- settled row and then the newest row, and enforce uniqueness only for canonical claimants.
-- Application inserts explicitly claim the request, so they cannot opt out of this index.
WITH ranked AS (
    SELECT id,
           row_number() OVER (
               PARTITION BY lower(btrim(request_id))
               ORDER BY (state = 'settled') DESC, created_at DESC, id DESC
           ) AS claim_rank
    FROM app.markets
)
UPDATE app.markets AS markets
SET request_claimed = (ranked.claim_rank = 1)
FROM ranked
WHERE markets.id = ranked.id;

DROP INDEX IF EXISTS app.ux_markets_request_id;
CREATE UNIQUE INDEX IF NOT EXISTS ux_markets_request_id_claimed
    ON app.markets ((lower(btrim(request_id))))
    WHERE request_claimed = true;

-- One wallet may hold one ticket on each side of a market. Production preflight confirmed there
-- are no historical duplicates for this normalized identity. Refuse a second same-side intent
-- regardless of stake so it cannot produce an ambiguous or repeated ticket covenant.
CREATE UNIQUE INDEX IF NOT EXISTS ux_market_bids_owner_side
    ON app.market_bids (market_id, side, (lower(btrim(xonly_hex))));
