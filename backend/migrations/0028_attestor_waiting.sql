-- The named attestor can still be waiting on its wall-clock schedule after the stored
-- DAA number has passed. The projection must not call that overdue.

ALTER TABLE app.markets
    ADD COLUMN IF NOT EXISTS attestor_waiting_for_deadline boolean NOT NULL DEFAULT false;
