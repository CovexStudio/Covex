#!/usr/bin/env bash
# deploy/sqlite-to-pg.sh - one-off SQLite -> Postgres data copier (Phase 4 cutover).
#
# Copies every SURVIVING table from the production covex.db into schema `app` of
# the target Postgres database, via `sqlite3` CSV export + `psql \copy` import.
#
#   usage: deploy/sqlite-to-pg.sh /path/to/covex.db [<psql-dsn>]
#
#   <psql-dsn> defaults to "postgresql:///covex_app" (local socket, current user).
#   Run as a role with INSERT+DELETE on schema app (covex_priv, or postgres).
#
# Safety contract:
#   * EMPTY-TARGET ONLY. The import refuses (exit non-zero, nothing written) if
#     any target table already has rows - there is NO silent merge. The one
#     exception is crawler_state, which 0001_schema.sql seeds with three pristine
#     zero-watermark rows: those seeds (and ONLY untouched seeds) are deleted and
#     replaced by the real rows, inside the same transaction as the import.
#   * ONE TRANSACTION. All checks, imports and identity realignments run in a
#     single BEGIN/COMMIT with ON_ERROR_STOP, so a failure at any point leaves
#     the target exactly as it was. Safe to re-run after fixing the cause.
#   * ROW-COUNT PARITY. After commit, every table's Postgres count must equal its
#     SQLite count or the script exits non-zero (the cutover gate).
#   * NULL fidelity. sqlite3's CSV mode writes NULL and '' identically, which
#     would corrupt nullable columns. We set .nullvalue to a sentinel no real
#     value can plausibly equal and import with NULL '<sentinel>' so NULL and
#     empty string round-trip exactly. (A real field equal to the sentinel would
#     be misread; the sentinel is chosen to make that impossible in practice.)
#   * Identity columns. payments.id / generated_uis.id / events.id are GENERATED
#     ALWAYS AS IDENTITY. COPY (unlike INSERT) writes explicit values into
#     identity columns without an OVERRIDING SYSTEM VALUE clause, preserving the
#     original ids; each identity sequence is then realigned to max(id) so future
#     app inserts continue above the copied range.
#
# Expected production volumes (2026-07): covenants 8943, payments 1, accounts 1,
# events 5000, generated_uis 15140, visibilities 15140, crawler_state 1,
# p2sh_covenants 0, auth_tokens 0.
set -euo pipefail

SQLITE_DB="${1:?usage: $0 /path/to/covex.db [psql-dsn]}"
PG_DSN="${2:-postgresql:///covex_app}"
NULLS='__COVEX_NULL__'

[ -r "$SQLITE_DB" ] || { echo "FATAL: cannot read SQLite file: $SQLITE_DB" >&2; exit 2; }
command -v sqlite3 >/dev/null || { echo "FATAL: sqlite3 CLI not found" >&2; exit 2; }
command -v psql >/dev/null || { echo "FATAL: psql not found" >&2; exit 2; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# Surviving tables in import order. The schema has no foreign keys, so any order
# is FK-safe; this order simply goes core-data-first (covenants, payments,
# accounts, auth_tokens, generated_uis, visibilities, crawler_state, events,
# p2sh_covenants). Explicit column lists on BOTH sides make the copy immune to
# on-disk column order (the SQLite shapes accreted via ALTER TABLE).
TABLES=(covenants payments accounts auth_tokens generated_uis visibilities crawler_state events p2sh_covenants)

cols() {
  case "$1" in
    covenants)      echo "tx_id, address, amount_kaspa, script_hash, script_hex, covenant_type, category, creator_addr, description, verified_tier, verified_payment_tx, verified_at, custom_ui_enabled, full_logic_summary, receiving_addresses, is_active, block_daa_score, timestamp, tier_rank, network, block_hash, reorged" ;;
    payments)       echo "id, tx_id, from_address, to_address, amount_sompi, amount_kaspa, tier, confirmations, status, covenant_id, timestamp, network" ;;
    accounts)       echo "address, tier, payment_tx_id, paid_at, expires_at, max_deployments, deployments_used, is_active, created_at, network" ;;
    auth_tokens)    echo "token, address, network, tier, used_for_deploy, created_at, expires_at" ;;
    generated_uis)  echo "id, covenant_id, owner_address, tier, ui_html, ui_config, slug, is_published, featured, ui_generated_at, created_at" ;;
    visibilities)   echo "covenant_id, tier, featured, priority, custom_domain" ;;
    crawler_state)  echo "id, network, last_scanned_daa, backfill_gap_top, backfill_covered_top, backfill_seed_top, backfill_cursor_daa, backfill_cursor_hash" ;;
    events)         echo "id, event_type, covenant_id, network, amount_kaspa, detail, timestamp" ;;
    p2sh_covenants) echo "tx_id, network, p2sh_address, redeem_script_hex, redeem_kind, amount_sompi, outpoint_index, owner_addr, spent_tx_id, created_at" ;;
    *) echo "FATAL: unknown table $1" >&2; exit 2 ;;
  esac
}

echo "== exporting from $SQLITE_DB =="
for t in "${TABLES[@]}"; do
  c="$(cols "$t")"
  sqlite3 "$SQLITE_DB" <<SQL
.headers off
.mode csv
.nullvalue $NULLS
.output $TMP/$t.csv
SELECT $c FROM $t;
SQL
  # Source-of-truth counts for the parity gate below.
  sqlite3 "$SQLITE_DB" "SELECT COUNT(*) FROM $t;" > "$TMP/$t.count"
  echo "  $t: $(cat "$TMP/$t.count") rows exported"
done

echo "== importing into $PG_DSN (single transaction) =="
# Build one psql script: emptiness gates, crawler_state seed handling, \copy per
# table, identity realignment - all inside BEGIN/COMMIT with ON_ERROR_STOP.
PSQL_SCRIPT="$TMP/import.psql"
{
  echo "\\set ON_ERROR_STOP on"
  echo "BEGIN;"

  # Refuse a non-empty target (no silent merge). crawler_state is gated separately:
  # 0001 seeds it, so "empty" there means "only pristine zero-watermark seed rows".
  for t in "${TABLES[@]}"; do
    if [ "$t" = "crawler_state" ]; then
      cat <<'EOSQL'
DO $$
DECLARE touched bigint;
BEGIN
  SELECT count(*) INTO touched FROM app.crawler_state
   WHERE last_scanned_daa <> 0 OR backfill_gap_top <> 0 OR backfill_covered_top <> 0
      OR backfill_seed_top <> 0 OR backfill_cursor_daa <> 0 OR backfill_cursor_hash IS NOT NULL;
  IF touched > 0 THEN
    RAISE EXCEPTION 'target app.crawler_state has % non-pristine row(s); refusing to copy (no silent merge)', touched;
  END IF;
END $$;
-- Replace the 0001 seed rows with the real production watermarks.
DELETE FROM app.crawler_state;
EOSQL
    else
      cat <<EOSQL
DO \$\$
DECLARE n bigint;
BEGIN
  SELECT count(*) INTO n FROM app.$t;
  IF n > 0 THEN
    RAISE EXCEPTION 'target app.$t is non-empty (% rows); refusing to copy (no silent merge)', n;
  END IF;
END \$\$;
EOSQL
    fi
  done

  for t in "${TABLES[@]}"; do
    c="$(cols "$t")"
    echo "\\copy app.$t ($c) FROM '$TMP/$t.csv' WITH (FORMAT csv, NULL '$NULLS')"
  done

  # Realign each identity sequence to max(id) so future inserts continue above the
  # copied range (setval(.., max) with is_called=true => nextval = max+1; an empty
  # table resets to 1 with is_called=false => nextval = 1).
  for t in payments generated_uis events; do
    cat <<EOSQL
SELECT CASE WHEN EXISTS (SELECT 1 FROM app.$t)
  THEN setval(pg_get_serial_sequence('app.$t', 'id'), (SELECT max(id) FROM app.$t))
  ELSE setval(pg_get_serial_sequence('app.$t', 'id'), 1, false) END;
EOSQL
  done

  echo "COMMIT;"
} > "$PSQL_SCRIPT"

psql "$PG_DSN" -q -f "$PSQL_SCRIPT"

echo "== row-count parity check =="
FAIL=0
for t in "${TABLES[@]}"; do
  want="$(cat "$TMP/$t.count")"
  got="$(psql "$PG_DSN" -tA -c "SELECT count(*) FROM app.$t;")"
  if [ "$want" = "$got" ]; then
    echo "  OK  $t: $got rows"
  else
    echo "  MISMATCH $t: sqlite=$want postgres=$got" >&2
    FAIL=1
  fi
done

if [ "$FAIL" -ne 0 ]; then
  echo "PARITY FAIL: row counts diverge; investigate before cutover." >&2
  exit 1
fi
echo "COPY COMPLETE: all ${#TABLES[@]} tables imported with matching row counts."
