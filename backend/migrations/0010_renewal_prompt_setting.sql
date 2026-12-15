-- The renewal prompt becomes a setting, and it defaults to ON.
--
-- WHAT THIS COLUMN GOVERNS, and the whole of it: whether this wallet is ASKED to renew as its
-- window approaches its end. That is all. It does not decide entitlement, it does not decide
-- what tier is in force, it cannot create a payment, and turning it off does not cancel
-- anything, because there is nothing to cancel: no payment method is stored anywhere and
-- nothing here can move a customer's funds without their signature on that exact transaction.
--
-- WHY IT DEFAULTS TO ON. A customer whose placement is about to lapse and who is never told is
-- a customer who finds out by noticing their covenant slipped down a list. The prompt is the
-- honest half of a window that expires: the tier is served with its end date on
-- /api/paid-status precisely so a lapse is never a silent disappearance, and the prompt is the
-- same promise made in time to act on. Someone who does not want to be asked turns it off.
--
-- ADDITIVE, and it edits no landed migration. `accounts` is created by 0001_schema.sql in this
-- same chain, so on a fresh database the table is there by the time this runs; the IF NOT
-- EXISTS makes re-running it a no-op, and the guard keeps the chain alive on any database
-- where the runtime bootstrap made the table instead.
--
-- NOT NULL DEFAULT 1 rather than a nullable flag: every existing row gets the ON that a new row
-- gets, so there is no third state meaning "we never asked", and no read anywhere has to decide
-- what a NULL here would mean. The upgrade path's ON CONFLICT list does not mention this
-- column, so a renewal preserves whatever the customer chose.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
     WHERE table_schema = current_schema() AND table_name = 'accounts'
  ) THEN
    ALTER TABLE accounts
      ADD COLUMN IF NOT EXISTS renewal_prompt_enabled smallint NOT NULL DEFAULT 1;
  END IF;
END $$;
