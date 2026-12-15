-- 0019 dropped these tables when the ZK Market service was removed. The service
-- was restored, and its tests and routes read app.zkmarket_jobs / app.zkmarket_proofs.
-- Recreate the 0007 shape. IF NOT EXISTS keeps a database that already has them.

CREATE TABLE IF NOT EXISTS app.zkmarket_jobs (
    deploy_tx_id       text PRIMARY KEY,
    network            text NOT NULL,
    circuit_id         text NOT NULL DEFAULT 'custom',
    vk_hex             text NOT NULL,
    vk_hash            text NOT NULL,
    public_inputs_hex  text NOT NULL DEFAULT '[]',
    bounty_sompi       bigint NOT NULL,
    fee_sompi          bigint NOT NULL,
    fee_to             text NOT NULL DEFAULT 'treasury',
    deadline_daa       bigint NOT NULL,
    origin_covenant_id text,
    creator_addr       text NOT NULL DEFAULT '',
    escrow_address     text NOT NULL,
    outpoint_index     bigint NOT NULL DEFAULT 0,
    created_at         bigint NOT NULL DEFAULT (extract(epoch from now())::bigint)
);

CREATE INDEX IF NOT EXISTS idx_zkmarket_jobs_network ON app.zkmarket_jobs(network);
CREATE INDEX IF NOT EXISTS idx_zkmarket_jobs_feed
    ON app.zkmarket_jobs(network, created_at DESC);

CREATE TABLE IF NOT EXISTS app.zkmarket_proofs (
    job_id             text PRIMARY KEY,
    proof_hex          text NOT NULL,
    public_inputs_hex  text NOT NULL,
    prover_payout_addr text NOT NULL,
    verified_at        bigint NOT NULL DEFAULT (extract(epoch from now())::bigint),
    created_at         bigint NOT NULL DEFAULT (extract(epoch from now())::bigint)
);

CREATE INDEX IF NOT EXISTS idx_zkmarket_proofs_prover
    ON app.zkmarket_proofs(prover_payout_addr);
