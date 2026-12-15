-- Chain facts are what a node accepted. Internal effects are what Covex
-- claims because of a chain fact. An effect names its fact. A fact is
-- committed on its own, so a later effect failure cannot erase it.
--
-- Row volume: MODERATE

CREATE TABLE IF NOT EXISTS app.chain_facts (
    id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tx_id            text NOT NULL,
    outpoint_index   integer NOT NULL,
    amount_sompi     bigint,
    address          text,
    script_hex       text,
    accept_response  text NOT NULL,
    daa_score        bigint,
    observed_at      bigint NOT NULL DEFAULT (extract(epoch from now())::bigint),
    UNIQUE (tx_id, outpoint_index)
);

-- One posted consequence of a chain fact. The unique key is the retry
-- guard: posting the same effect again does not create a second row.
--
-- Row volume: MODERATE

CREATE TABLE IF NOT EXISTS app.internal_effects (
    id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    chain_fact_id      bigint NOT NULL REFERENCES app.chain_facts (id),
    effect_kind        text NOT NULL,
    effect_key         text NOT NULL,
    covenant_id        text,
    payment_id         bigint,
    tier_window_id     bigint,
    wallet_account_id  text,
    market_id          text,
    ticket_id          text,
    page_id            text,
    posted_at          bigint NOT NULL DEFAULT (extract(epoch from now())::bigint),
    UNIQUE (effect_kind, effect_key)
);

-- A hosted-wallet statement, recorded before the output is seen, that one
-- specific output may credit one tier. Knowledge of an address is not a row
-- here. A second output needs a second row.
--
-- Row volume: MODERATE

CREATE TABLE IF NOT EXISTS app.effect_authorizations (
    id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    nonce              text NOT NULL UNIQUE,
    signer_address     text NOT NULL,
    signed_statement   text NOT NULL,
    signature_hex      text NOT NULL,
    output_index       integer NOT NULL,
    amount_sompi       bigint NOT NULL,
    tier               text NOT NULL,
    tx_id              text,
    created_at         bigint NOT NULL DEFAULT (extract(epoch from now())::bigint),
    consumed_effect_id bigint
);

CREATE INDEX IF NOT EXISTS effect_authorizations_open_idx
    ON app.effect_authorizations (output_index, amount_sompi)
    WHERE consumed_effect_id IS NULL;
