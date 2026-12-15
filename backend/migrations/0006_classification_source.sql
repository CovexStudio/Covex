-- WHERE a row's covenant_type/category came from. `source` (migration 0002) says who
-- OBSERVED the covenant; this column says who CLASSIFIED it, because the two diverge:
-- a crawler-observed row can carry a classification adopted from the public archival
-- index (the crawler itself can only prove the exact P2SH wrapper shape).
--
--   'structural'     (default): derived from the script bytes we saw ourselves. Only
--                    ever the honest opaque ids (p2sh-commitment / raw-covenant /
--                    generic-covenant / unknown); shape says nothing about redeem logic.
--   'external-index': adopted from the public archival covenant index's revealed
--                    inscription-content classification (deploy/reclassify-covenants.sh).
--                    Third-party data, labeled as such wherever it is displayed.
--   'deploy-record': the covenant was deployed through Covex and the type is what the
--                    deploy record says it is.
--   'owner':         the covenant's owner set a custom category through the paid flow.
--
-- The reclassify script only ever REPLACES 'structural' and 'external-index' values;
-- 'deploy-record' and 'owner' always win. Display-only: no money path reads this.
ALTER TABLE app.covenants
    ADD COLUMN IF NOT EXISTS classification_source text NOT NULL DEFAULT 'structural';
