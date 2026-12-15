-- 0005_covenant_liveness.sql
--
-- WHY THIS EXISTS
-- `amount_kaspa` is the value an output held when the crawler FIRST SAW IT, and nothing has ever
-- re-checked it. `is_active` was never a funding signal either: the only automatic path that clears
-- it is the 30-day archiver in main.rs, a TIME rule. So a covenant whose funds were spent long ago
-- still reads is_active = 1 with its original amount, and the explorer's `state=spent` filter -
-- which maps straight to is_active = 0 - returns archived-but-still-funded rows instead.
--
-- Measured against the live chain on 2026-08-04 via api.kaspa.org:
--   * 42 of the largest "active" mainnet covenants  -> 42 empty, 0 KAS, 0 UTXOs
--   * 12 rows the explorer labels "spent"           -> 9 still funded, one holding 40,350,955 KAS
-- The headline figure of ~662,000,000 KAS is therefore arithmetically correct over state that no
-- longer exists; 30 random rows from the bucket carrying 96% of that value returned 0.0000%.
--
-- The fix keeps the two ideas SEPARATE instead of overloading one column:
--   amount_kaspa        - value at deploy time. Unchanged, and still what "Total funded at deploy"
--                         on /stats honestly means.
--   current_balance_kas - what the chain says the address holds NOW. NULL until first checked, so
--                         "not yet verified" can never be mistaken for "verified empty".
--   balance_checked_at  - unix seconds of the last successful check; 0 = never.
--
-- NULL-vs-0 is load-bearing. A refresher that has not reached a row yet must not make that row look
-- spent, or the site would swap one wrong number for a different wrong number.

-- Every object is `app.`-qualified, per the rule stated in 0001_schema.sql:36-39 - a migration runs
-- before any session search_path can be relied on, so an unqualified name fails with
-- `relation "covenants" does not exist` (which is exactly what CI caught on the first attempt).
ALTER TABLE app.covenants ADD COLUMN IF NOT EXISTS current_balance_kas double precision;
ALTER TABLE app.covenants ADD COLUMN IF NOT EXISTS balance_checked_at  bigint NOT NULL DEFAULT 0;

-- The refresher always asks for the STALEST rows first, so this index is the whole scheduler.
CREATE INDEX IF NOT EXISTS idx_covenants_balance_checked ON app.covenants(balance_checked_at);

-- Serving "show me what is actually funded" is a hot path once the UI stops lying.
CREATE INDEX IF NOT EXISTS idx_covenants_current_balance ON app.covenants(current_balance_kas);
