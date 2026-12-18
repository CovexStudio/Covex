\set ON_ERROR_STOP on
-- Rehearsal only. No SQLx migration. Keep this out of application startup.
DO $$
BEGIN
  IF current_setting('covex.capacity_lab', true) IS DISTINCT FROM 'yes'
     OR to_regclass('public.covex_private_capacity_lab') IS NULL
     OR current_user <> 'capacity_fixture' OR inet_server_addr() IS NOT NULL
     OR to_regclass('app.idx_covenants_active_network_rank') IS NOT NULL
     OR to_regclass('app.idx_covenants_funded_network_rank') IS NOT NULL THEN
    RAISE EXCEPTION 'A fresh isolated capacity fixture is required';
  END IF;
END $$;
SET lock_timeout = '2s';
SET statement_timeout = '60s';
CREATE INDEX CONCURRENTLY idx_covenants_active_network_rank ON app.covenants (
  network, tier_rank DESC, (COALESCE(current_balance_kas, amount_kaspa)) DESC,
  timestamp DESC, tx_id ASC
) WHERE is_active = 1;
CREATE INDEX CONCURRENTLY idx_covenants_funded_network_rank ON app.covenants (
  network, tier_rank DESC, (COALESCE(current_balance_kas, amount_kaspa)) DESC,
  timestamp DESC, tx_id ASC
) WHERE balance_checked_at > 0 AND current_balance_kas > 0;
