-- Only a newly observed integer output can establish this value. Legacy
-- amount_kaspa is double precision and cannot safely be backfilled.
ALTER TABLE app.covenants
    ADD COLUMN IF NOT EXISTS deploy_amount_sompi bigint
    CHECK (deploy_amount_sompi >= 0);
