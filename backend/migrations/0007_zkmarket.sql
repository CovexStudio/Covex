-- ZK Market storage (docs/ZK-MARKET.md, backend section): one row per escrow-backed
-- proving job, one row per WINNING proof. Two deliberate shape decisions, both from
-- the house patterns this schema already uses:
--
--   1. NO stored state word. A job's state (open / proved / settled / refunded) is
--      DERIVED at query time from evidence: the existence of a zkmarket_proofs row
--      and the spent_tx_id of the p2sh_covenants deploy record it keys against.
--      This is the liveness-model shape (migration 0005): the flag an API advertises
--      is computed from the same columns the refusing handler reads, so the two can
--      never drift.
--
--   2. zkmarket_proofs.job_id is the PRIMARY KEY, not a surrogate id. The market pays
--      the FIRST valid proof; a second verified proof for the same job must lose the
--      race at the database, not in application logic. The insert uses
--      ON CONFLICT DO NOTHING and treats rows_affected() == 0 as the refusal, the
--      same first-writer-wins contract claim_p2sh_covenant uses for spend marking.
--
-- The verifying key is stored PER JOB (vk_hex, captured at job creation from the
-- deployed escrow's redeem script): the circuit registry was removed 2026-08-12, so
-- the deployed script bytes are the only ground truth for what the escrow verifies
-- against. vk_hash is blake2b-256 of those vk bytes, the display form the job pages
-- render.
--
-- Every object is app.-qualified, per the rule stated in 0001_schema.sql: a migration
-- runs before any session search_path can be relied on. Every statement is idempotent
-- (IF NOT EXISTS), because the #[sqlx::test] harness applies this file twice per test
-- database (once on the raw connection, once under the app search_path).

CREATE TABLE IF NOT EXISTS app.zkmarket_jobs (
    -- The BARE deploy txid (no ':0' suffix), keyed the way p2sh_covenants keys it,
    -- so the state-deriving join needs no normalization.
    deploy_tx_id       text PRIMARY KEY,
    network            text NOT NULL,
    circuit_id         text NOT NULL DEFAULT 'custom',
    -- ark-serialize COMPRESSED BN254 VerifyingKey hex, extracted from the deployed
    -- redeem script at job creation (the script is the source of truth; this column
    -- is the verifier's working copy).
    vk_hex             text NOT NULL,
    -- blake2b-256 of the vk bytes, hex. Display + cross-check form.
    vk_hash            text NOT NULL,
    -- JSON array string of the JOB's baked public inputs (32-byte LE Fr hex each),
    -- WITHOUT the trailing prover-payout binding input, which is computed per proof
    -- submission from the prover's payout script pubkey.
    public_inputs_hex  text NOT NULL DEFAULT '[]',
    bounty_sompi       bigint NOT NULL,
    -- The fixed 5 KAS marketplace fee, locked beside the bounty at deploy.
    fee_sompi          bigint NOT NULL,
    -- Where the fee output routes per deploy-time config: 'treasury' | 'pot'.
    fee_to             text NOT NULL DEFAULT 'treasury',
    -- Relative-timelock (CSV) DAA blocks until the refund branch unlocks.
    deadline_daa       bigint NOT NULL,
    origin_covenant_id text,
    creator_addr       text NOT NULL DEFAULT '',
    escrow_address     text NOT NULL,
    outpoint_index     bigint NOT NULL DEFAULT 0,
    created_at         bigint NOT NULL DEFAULT (extract(epoch from now())::bigint)
);

-- The feed's default order is newest first within a network; the composite matches
-- that ORDER BY exactly (the idx_covenants_rank precedent).
CREATE INDEX IF NOT EXISTS idx_zkmarket_jobs_network ON app.zkmarket_jobs(network);
CREATE INDEX IF NOT EXISTS idx_zkmarket_jobs_feed
    ON app.zkmarket_jobs(network, created_at DESC);

CREATE TABLE IF NOT EXISTS app.zkmarket_proofs (
    -- PRIMARY KEY = first valid proof wins (see header).
    job_id             text PRIMARY KEY,
    -- The full ark-compressed Groth16 proof as submitted, verified off-chain against
    -- the job's vk BEFORE this row exists. A row here means VERIFIED; there is no
    -- unverified-proof storage (docs/ZK-MARKET.md: verify before storing).
    proof_hex          text NOT NULL,
    -- JSON array string of the FULL verified input vector: the job's baked inputs
    -- plus the trailing payout-binding input actually used in verification.
    public_inputs_hex  text NOT NULL,
    prover_payout_addr text NOT NULL,
    verified_at        bigint NOT NULL DEFAULT (extract(epoch from now())::bigint),
    created_at         bigint NOT NULL DEFAULT (extract(epoch from now())::bigint)
);

-- The prover directory (GET /zkmarket/provers) groups by payout address.
CREATE INDEX IF NOT EXISTS idx_zkmarket_proofs_prover
    ON app.zkmarket_proofs(prover_payout_addr);
