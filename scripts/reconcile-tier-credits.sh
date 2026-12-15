#!/usr/bin/env bash
# Read-only inventory of payment facts that do not yet have one entitlement
# effect, plus confirmed payments that still have no chain fact. Repair is
# refused unless TIER_CREDIT_REPAIR=I_CONFIRM is set. This build writes no
# effect even after that confirm.
set -euo pipefail

if [[ "${1:-}" == "--help" ]]; then
  echo "Usage: DATABASE_URL=postgres://... bash scripts/reconcile-tier-credits.sh [--repair]"
  echo "Default is read-only. Repair requires TIER_CREDIT_REPAIR=I_CONFIRM."
  echo "This build still writes no effect."
  exit 0
fi

if [[ "${1:-}" == "--repair" && "${TIER_CREDIT_REPAIR:-}" != "I_CONFIRM" ]]; then
  echo "repair refused: set TIER_CREDIT_REPAIR=I_CONFIRM after reviewing the read-only list" >&2
  exit 1
fi

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "could not verify: DATABASE_URL is unset" >&2
  exit 2
fi

# CASE arms match classify_entitlement (payment_status, has_fact, has_effect).
# Crash window: pending + fact + no effect is pending, not contradictory.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "
SELECT tx_id,
       outpoint_index,
       payment_status,
       has_fact,
       has_effect,
       CASE
         WHEN payment_status = 'confirmed' AND has_fact AND has_effect THEN 'credited'
         WHEN payment_status = 'refused' AND NOT has_effect THEN 'refused'
         WHEN payment_status IS NULL AND NOT has_fact AND NOT has_effect THEN 'missing_evidence'
         WHEN (payment_status = 'confirmed' AND NOT has_fact AND has_effect)
           OR (payment_status IS NULL AND NOT has_fact AND has_effect)
           OR (payment_status IS NULL AND has_fact AND has_effect)
           THEN 'contradictory'
         ELSE 'pending'
       END AS entitlement_state
  FROM (
    SELECT f.tx_id,
           f.outpoint_index,
           p.status AS payment_status,
           true AS has_fact,
           EXISTS (
             SELECT 1 FROM app.internal_effects e
             WHERE e.effect_kind = 'tier_window'
               AND e.effect_key = 'tier:' || f.tx_id || ':' || f.outpoint_index::text
           ) AS has_effect
      FROM app.chain_facts f
      LEFT JOIN app.payments p ON p.tx_id = f.tx_id
    UNION ALL
    SELECT p.tx_id,
           0 AS outpoint_index,
           p.status AS payment_status,
           false AS has_fact,
           EXISTS (
             SELECT 1 FROM app.internal_effects e
             WHERE e.effect_kind = 'tier_window'
               AND e.effect_key LIKE 'tier:' || p.tx_id || ':%'
           ) AS has_effect
      FROM app.payments p
      WHERE NOT EXISTS (SELECT 1 FROM app.chain_facts f WHERE f.tx_id = p.tx_id)
  ) inventory
 ORDER BY tx_id, outpoint_index;
"

if [[ "${1:-}" == "--repair" ]]; then
  echo "repair confirmed; this build still writes no effect"
  exit 0
fi
