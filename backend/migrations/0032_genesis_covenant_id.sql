-- The product submit stores the genesis covenant id here.
-- A later chain crawl may replace address and script_hex. It does not clear this column.
ALTER TABLE app.covenants
    ADD COLUMN IF NOT EXISTS genesis_covenant_id text NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_covenants_genesis_id
    ON app.covenants (genesis_covenant_id);

UPDATE app.covenants
SET genesis_covenant_id = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8'
WHERE tx_id = 'b33958b97a87128feb27231dfbf1650b3fdc8aaf5fa794121fa2f443768dde7f'
  AND genesis_covenant_id = '';
