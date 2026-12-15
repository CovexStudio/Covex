-- Provenance for covenant rows.
--
--   'crawler' (default): self-derived -- our own node's chain walk saw the
--                        covenant envelope. The only fully-verified provenance.
--   'import':            one-time bounded import of pre-launch history from a
--                        public archival covenant index. Held to VISIBLE
--                        provenance (row description states the origin) until
--                        the crawler independently re-observes it on-chain.
--
-- The crawler's upsert never writes this column, so a crawler re-observation of
-- an imported tx_id keeps the row but does not yet flip the label; flipping
-- source on crawler confirmation is a listed follow-up in MIGRATION-PLAN.md.
ALTER TABLE app.covenants
    ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'crawler';

CREATE INDEX IF NOT EXISTS idx_covenants_source ON app.covenants (source);
