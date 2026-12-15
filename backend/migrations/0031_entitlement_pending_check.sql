-- Safety check: a confirmed payment must name a transaction id. Missing
-- evidence cannot be represented as confirmed. Existing confirmed rows keep
-- their status. This constraint is NOT VALID first so a dirty table fails
-- the migration instead of locking writes, then VALIDATE.

ALTER TABLE app.payments
    ADD CONSTRAINT payments_confirmed_has_txid
    CHECK (status <> 'confirmed' OR (tx_id IS NOT NULL AND btrim(tx_id) <> ''))
    NOT VALID;

ALTER TABLE app.payments
    VALIDATE CONSTRAINT payments_confirmed_has_txid;
