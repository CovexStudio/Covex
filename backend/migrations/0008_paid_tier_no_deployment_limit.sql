-- Paid tiers stop carrying a deployment limit.
--
-- THE PROMISE THIS ENFORCES. The pricing page tells customers: one payment, nothing
-- recurring; building and shipping any covenant is free, the website builder included;
-- paid tiers add placement and premium website templates, "never a technical capability
-- and never a higher limit", and those add-ons run for 30 days from the payment.
--
-- The accounts table contradicted that. `max_deployments` was granted per tier as
-- MAX 3 / PRO 2 / BUILDER 1, which is both a technical limit AND a limit that grew with
-- the price. Someone who paid for 30 days of placement could be refused their second
-- covenant on day one, from the same wallet, inside the window they had paid for.
--
-- The code path is fixed at the source (db.rs PAID_TIER_DEPLOYMENT_GRANT, identical for
-- every tier), so any NEW payment or renewal writes the open grant. This migration is for
-- the rows that already exist: a customer who paid before this change must not be left on
-- the old quota, because the promise was made to them too.
--
-- GUARDED, because `accounts` is not created by this migration chain: it is made by the
-- runtime schema bootstrap. In the sqlx test databases (and any fresh database that has
-- run only the migrations) the table does not exist yet, and an unguarded UPDATE aborts
-- the whole chain with 42P01. In that world there are no legacy rows to fix, so skipping
-- is not a silent failure - it is the correct answer.
--
-- WHY A FLOOR AND NOT AN OVERWRITE. `GREATEST` never lowers a value, so an account that
-- was manually granted something larger keeps it, and re-running this is a no-op.
-- `deployments_used` is deliberately NOT reset: it is the audit trail of tokens actually
-- spent, and the double-spend guard in consume_auth_token reads it. Raising the ceiling
-- is what removes the limit; erasing history would only hide it.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
     WHERE table_schema = current_schema() AND table_name = 'accounts'
  ) THEN
    UPDATE accounts
       SET max_deployments = GREATEST(COALESCE(max_deployments, 0), 1000000)
     WHERE COALESCE(max_deployments, 0) < 1000000;
  END IF;
END $$;
