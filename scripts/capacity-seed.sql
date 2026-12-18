\set ON_ERROR_STOP on
-- Only the isolated capacity harness sets this session flag and installs the marker.
DO $$
BEGIN
  IF current_setting('covex.capacity_lab', true) IS DISTINCT FROM 'yes'
     OR to_regclass('public.covex_private_capacity_lab') IS NULL
     OR current_user <> 'capacity_fixture' OR inet_server_addr() IS NOT NULL THEN
    RAISE EXCEPTION 'Only the disposable Covex capacity lab can seed this fixture';
  END IF;
END $$;

BEGIN;
INSERT INTO app.covenants (
  tx_id, address, amount_kaspa, script_hash, script_hex, covenant_type, category,
  creator_addr, description, is_active, block_daa_score, timestamp, network
)
SELECT lpad(to_hex(i),64,'0'), 'local-lock-' || i, (i%1000+1)/100.0,
       lpad(to_hex(i),64,'0'), 'aa20' || lpad(to_hex(i),64,'0') || '87',
       'synthetic', 'capacity', 'local-creator-' || (i % 10000),
       'Local isolated test contract ' || i, 1, 2000000000 + i, 1700000000 + i, 'mainnet'
FROM generate_series(1,100000) AS i;

INSERT INTO app.event_identities(event_id,source,reviewed_by,notes)
SELECT 'lab-' || i, 'reviewed_legacy','capacity-fixture','Local synthetic event'
FROM generate_series(1,100000) AS i;
INSERT INTO app.event_covenant_links(event_id,covenant_tx_id)
SELECT 'lab-' || i, lpad(to_hex(i),64,'0') FROM generate_series(1,100000) AS i;

-- Interleaved synthetic history, ten records per contract.
INSERT INTO app.events(event_type,covenant_id,network,amount_kaspa,detail,timestamp)
SELECT 'lab_history', lpad(to_hex(1 + ((i-1)%100000)),64,'0'), 'mainnet', (i%1000+1)/100.0,
       'Local history record ' || i, 1700100000 + i FROM generate_series(1,1000000) AS i;
COMMIT;
VACUUM (ANALYZE) app.covenants;
VACUUM (ANALYZE) app.event_identities;
VACUUM (ANALYZE) app.event_covenant_links;
VACUUM (ANALYZE) app.events;
