-- Exact ticket outpoints and a durable settlement outbox for parimutuel markets.
ALTER TABLE app.markets
    ADD COLUMN IF NOT EXISTS creator_address text NOT NULL DEFAULT '';

ALTER TABLE app.market_bids
    ADD COLUMN IF NOT EXISTS deploy_outpoint_index bigint;

ALTER TABLE app.market_bids
    ADD CONSTRAINT market_bids_outpoint_index_valid
    CHECK (deploy_outpoint_index IS NULL OR deploy_outpoint_index BETWEEN 0 AND 4294967295) NOT VALID;

ALTER TABLE app.market_bids
    ADD CONSTRAINT market_bids_locked_outpoint_complete
    CHECK (
        state = 'intent'
        OR (
            deploy_tx_id IS NOT NULL
            AND p2sh IS NOT NULL
            AND deploy_outpoint_index IS NOT NULL
        )
    ) NOT VALID;

CREATE TABLE IF NOT EXISTS app.market_settlement_outbox (
    market_id          text PRIMARY KEY REFERENCES app.markets(id),
    status             text NOT NULL,
    claim_token        text NOT NULL,
    claim_expires_at   timestamptz NOT NULL,
    tx_id              text,
    submission_anchor  text,
    transaction_json   jsonb,
    input_outpoints    jsonb NOT NULL DEFAULT '[]'::jsonb,
    output_outpoints   jsonb NOT NULL DEFAULT '[]'::jsonb,
    winning_side       integer NOT NULL,
    revealed_secret    text NOT NULL,
    attempt_count      integer NOT NULL DEFAULT 1,
    last_error         text,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE app.market_settlement_outbox
    ADD CONSTRAINT market_settlement_outbox_status_valid
    CHECK (status IN ('building', 'prepared', 'submitted', 'reconcile_required', 'finalized'));

ALTER TABLE app.market_settlement_outbox
    ADD CONSTRAINT market_settlement_outbox_side_valid
    CHECK (winning_side IN (0, 1));

ALTER TABLE app.market_settlement_outbox
    ADD CONSTRAINT market_settlement_outbox_anchor_shape
    CHECK (submission_anchor IS NULL OR submission_anchor ~ '^[0-9a-f]{64}$');

ALTER TABLE app.market_settlement_outbox
    ADD CONSTRAINT market_settlement_outbox_tx_shape
    CHECK (
        status = 'building'
        OR (
            tx_id ~ '^[0-9a-f]{64}$'
            AND transaction_json IS NOT NULL
            AND jsonb_array_length(input_outpoints) > 0
            AND jsonb_array_length(output_outpoints) > 0
        )
    );

CREATE UNIQUE INDEX IF NOT EXISTS ux_market_settlement_outbox_tx_id
    ON app.market_settlement_outbox (tx_id)
    WHERE tx_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_market_settlement_outbox_reconcile
    ON app.market_settlement_outbox (status, claim_expires_at)
    WHERE status <> 'finalized';

-- The lock API records the exact output, and one output can fund only one ticket. This is partial
-- so untouched intents remain unrestricted. Deployment must stop for operator reconciliation if
-- a historical duplicate exists; the migration never deletes or rewrites fund history.
CREATE UNIQUE INDEX IF NOT EXISTS ux_market_bids_exact_deploy_outpoint
    ON app.market_bids ((lower(btrim(deploy_tx_id))), deploy_outpoint_index)
    WHERE deploy_tx_id IS NOT NULL AND deploy_outpoint_index IS NOT NULL;
