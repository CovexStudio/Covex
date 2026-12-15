-- Named-attestor parimutuel markets (hashlock-reveal, buyer-owned tickets).
CREATE TABLE IF NOT EXISTS app.markets (
    id              text PRIMARY KEY,
    request_id      text NOT NULL,
    hash_a          text NOT NULL,
    hash_b          text NOT NULL,
    question        text NOT NULL DEFAULT '',
    outcomes        jsonb NOT NULL DEFAULT '[]',
    fee_bps         integer NOT NULL DEFAULT 200,
    tx_fee_sompi    bigint NOT NULL DEFAULT 1000000,
    fee_xonly       text NOT NULL,
    csv_daa         bigint NOT NULL DEFAULT 432000,
    state           text NOT NULL DEFAULT 'joining',
    participants    jsonb NOT NULL DEFAULT '{}',
    settle_tx_id    text,
    revealed_secret text,
    winning_side    integer,
    frozen_at       timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app.market_bids (
    id           text PRIMARY KEY,
    market_id    text NOT NULL REFERENCES app.markets(id),
    side         integer NOT NULL,
    xonly_hex    text NOT NULL,
    stake_sompi  bigint NOT NULL,
    deploy_tx_id text,
    p2sh         text,
    state        text NOT NULL DEFAULT 'intent',
    created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_markets_state ON app.markets(state, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_market_bids_market ON app.market_bids(market_id);
