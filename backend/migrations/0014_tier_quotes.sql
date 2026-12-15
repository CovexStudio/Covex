-- The tier quote ledger: what the storefront told a payer a tier costs in KAS, and when.
--
-- WHY A TABLE. Since 2026-09-06 a paid tier is PRICED IN EUR and PAID IN KAS. The euro price
-- sits in the operator's pricing file (deploy/TIER-PRICING.md); the KAS figure a page shows is
-- that price converted at an exchange rate the backend fetches every few minutes
-- (backend/src/rate.rs). A rate that moves between the moment a page quoted a figure and the
-- moment the payment confirms would otherwise make an honest payer's payment come up short, or
-- let a late payer buy at a rate the storefront never showed. This table is the record of every
-- quote the storefront was allowed to show, so the payment verifier can grade a payment against
-- WHAT WAS QUOTED rather than against the rate of the moment it happens to look.
--
-- ONE ROW PER PAID TIER PER ISSUANCE. backend/src/rate.rs issues a quote whenever the rate is
-- refreshed (every RATE_REFRESH_SECS) or the pricing file changes, writes the rows here in one
-- transaction, and only THEN publishes the quote for /api/tiers to serve. A quote that could not
-- be recorded is never shown: the page says the price is unavailable rather than quoting a
-- figure the verifier would not honour. Free tiers (0 EUR) have no row, because there is
-- nothing to credit.
--
-- HOW IT IS READ. backend/src/db.rs min_quoted_sompi_valid_at: for each tier, the LOWEST sompi
-- among rows whose valid_until is still ahead of now. The verifier credits the most valuable tier
-- whose lowest still-valid quote the payment covers. So a payer who sent exactly what the page
-- said, up to QUOTE_VALIDITY_SECS ago, always credits, and nobody credits below a figure the
-- storefront actually quoted in that window. Rows are never updated or deleted by the service.
--
-- WHAT IS NOT HERE. No address, no payment, no visitor: a quote is a statement about the
-- storefront, not about anyone reading it. KAS-mode pricing files never write this table; the
-- verifier grades those against the file directly, exactly as before this migration.
--
-- Row volume: one row per paid tier per rate refresh while the file is in EUR, three rows every
-- five minutes at the live configuration, about three hundred thousand rows a year, never
-- deleted by the service.
CREATE TABLE IF NOT EXISTS app.tier_quotes (
    -- Same surrogate-key shape as 0012: Postgres reports an identity column as bigint, and the
    -- schema cross-check compares declared types against what Postgres reports.
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- One of the four fixed tier names (backend/src/pricing.rs TIER_NAMES).
    tier            text NOT NULL,
    -- The euro price this quote converted, in cents, as the pricing file stated it.
    eur_cents       bigint NOT NULL,
    -- The KAS figure the storefront showed for it, in sompi, rounded UP to a whole 0.01 KAS.
    sompi           bigint NOT NULL,
    -- The exchange rate used, in micro-euro per KAS (an integer, so the arithmetic is exact).
    rate_microeur   bigint NOT NULL,
    -- Unix seconds. valid_until is issued_at plus the QUOTE_VALIDITY_SECS in force at issuance;
    -- it is stored rather than derived so a later change to that constant cannot retroactively
    -- shorten a window a payer was already told about.
    issued_at       bigint NOT NULL,
    valid_until     bigint NOT NULL
);

-- The verifier's read is "every row still valid now"; the window is an hour, the table is years.
CREATE INDEX IF NOT EXISTS tier_quotes_valid_until_idx ON app.tier_quotes (valid_until);
