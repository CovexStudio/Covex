\set ON_ERROR_STOP on
-- Only the isolated capacity harness has this marker, role and socket.
DO $$
BEGIN
  IF current_setting('covex.capacity_lab', true) IS DISTINCT FROM 'yes'
     OR to_regclass('public.covex_private_capacity_lab') IS NULL
     OR current_user <> 'capacity_fixture' OR inet_server_addr() IS NOT NULL THEN
    RAISE EXCEPTION 'Only the disposable Covex capacity lab can seed this fixture';
  END IF;
END $$;

-- Existing synthetic addresses are evenly split by last hex digit. The
-- application never receives a redeemable script, funded wallet or RPC link.
UPDATE app.covenants
SET balance_checked_at = 1700200000, current_balance_kas = amount_kaspa
WHERE right(tx_id, 1) IN ('0', '4', '8', 'c');

INSERT INTO app.p2sh_covenants
  (tx_id, network, p2sh_address, redeem_script_hex, redeem_kind, amount_sompi, outpoint_index, owner_addr, created_at)
SELECT tx_id, network, address, '00', 'capacity', 0, 0, creator_addr, timestamp
FROM app.covenants WHERE right(tx_id, 2) = '00';

VACUUM (ANALYZE) app.covenants;
VACUUM (ANALYZE) app.p2sh_covenants;
