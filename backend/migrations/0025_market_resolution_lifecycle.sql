-- Keep outcome truth, resolver diagnostics, and the resolver's chain deadline separate.
-- Only a settlement-usable reveal is an outcome resolution. A closed, quarantined, or
-- malformed response is still useful operational evidence, but it must never be presented as
-- a resolved outcome.
ALTER TABLE app.markets
    ADD COLUMN IF NOT EXISTS outcome_resolved_at timestamptz;

ALTER TABLE app.markets
    ADD COLUMN IF NOT EXISTS resolution_deadline_daa bigint;

ALTER TABLE app.markets
    ADD COLUMN IF NOT EXISTS attestor_observed_tip_daa bigint;

-- Legacy expired rows are re-observed once after this migration so old resolver incidents gain
-- their truthful terminal status. Settled rows are never reprocessed.
ALTER TABLE app.markets
    ADD COLUMN IF NOT EXISTS attestor_lifecycle_version smallint NOT NULL DEFAULT 0;

-- A bid's workflow state and the chain's current UTXO truth are separate. A refund or another
-- valid spend can remove the exact locked outpoint without Covex being the broadcaster. Keep that
-- observation reversible so a reorg that restores the outpoint also restores the live view.
ALTER TABLE app.market_bids
    ADD COLUMN IF NOT EXISTS chain_spent boolean NOT NULL DEFAULT false;

ALTER TABLE app.market_bids
    ADD COLUMN IF NOT EXISTS chain_spent_checked_at timestamptz;

ALTER TABLE app.markets
    DROP CONSTRAINT IF EXISTS markets_attestor_status_valid;

ALTER TABLE app.markets
    ADD CONSTRAINT markets_attestor_status_valid
    CHECK (attestor_status IN ('pending', 'usable', 'closed_unusable', 'quarantined', 'invalid', 'unavailable')) NOT VALID;

ALTER TABLE app.markets
    ADD CONSTRAINT markets_resolution_deadline_daa_valid
    CHECK (resolution_deadline_daa IS NULL OR resolution_deadline_daa >= 0) NOT VALID;

ALTER TABLE app.markets
    ADD CONSTRAINT markets_attestor_observed_tip_daa_valid
    CHECK (attestor_observed_tip_daa IS NULL OR attestor_observed_tip_daa >= 0) NOT VALID;

ALTER TABLE app.markets
    ADD CONSTRAINT markets_attestor_lifecycle_version_valid
    CHECK (attestor_lifecycle_version >= 0) NOT VALID;

-- Historical rows are usable only when the retained resolver metadata proves the result was
-- observed at or after the request deadline. Rows without that proof retain their secret and
-- side for recovery and audit, but are quarantined and remain unresolved.
UPDATE app.markets
SET outcome_resolved_at = attestor_checked_at
WHERE outcome_resolved_at IS NULL
  AND state <> 'settled'
  AND attestor_status = 'usable'
  AND revealed_secret IS NOT NULL
  AND winning_side IN (0, 1)
  AND attestor_checked_at IS NOT NULL
  AND resolution_deadline_daa IS NOT NULL
  AND attestor_observed_tip_daa >= resolution_deadline_daa;

UPDATE app.markets
SET attestor_status = 'quarantined',
    attestor_last_error = COALESCE(
        attestor_last_error,
        'historical result lacks proof that it was observed at or after the stored deadline'
    ),
    outcome_resolved_at = NULL,
    admission_open = false,
    state = CASE WHEN state IN ('joining', 'frozen', 'funded') THEN 'expired' ELSE state END,
    attestor_lifecycle_version = 1
WHERE attestor_status = 'usable'
  AND state <> 'settled'
  AND NOT COALESCE((
      revealed_secret IS NOT NULL
      AND winning_side IN (0, 1)
      AND attestor_checked_at IS NOT NULL
      AND resolution_deadline_daa IS NOT NULL
      AND attestor_observed_tip_daa >= resolution_deadline_daa
  ), false);

-- Mark only coherent, time-proven historical reveals as migrated. The relayer continues checking
-- usable rows so an explicit later quarantine can revoke settlement usability.
UPDATE app.markets
SET attestor_lifecycle_version = 1
WHERE attestor_status = 'usable'
  AND state <> 'settled'
  AND revealed_secret IS NOT NULL
  AND winning_side IN (0, 1)
  AND attestor_checked_at IS NOT NULL
  AND resolution_deadline_daa IS NOT NULL
  AND attestor_observed_tip_daa >= resolution_deadline_daa;

CREATE INDEX IF NOT EXISTS idx_markets_resolution_lifecycle
    ON app.markets (state, attestor_status, outcome_resolved_at DESC);
