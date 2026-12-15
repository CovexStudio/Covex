// composerValidation.js - derive the always-spendable verdict for the readout
// (plan I4).
//
// readValidation is a PURE function of (tree, nowDaa reading, clock): it runs
// the engine's validateAlwaysSpendable with a MANDATORY live nowDaa and maps
// the network's degraded conditions onto fail-closed verdicts. There is no
// caching anywhere in this layer, so every tree edit and every reading refresh
// derives a fresh verdict for exactly the inputs it was given - a stale
// verdict (old tree, old nowDaa) cannot exist by construction, mirroring how
// readComposition keeps the description honest.
//
// THE FAIL-CLOSED LAW (plan section 2, step 3): nowDaa is ALWAYS supplied from
// a live network fetch; if the reading is missing, failed, or stale, the
// verdict is 'unavailable' - validation is treated as failed, never skipped,
// and nothing may render as valid. The engine's errors[] pass through
// verbatim: they are user-facing strings and rewording them here would put
// words in the engine's mouth.
//
// ctaGate keeps the deploy-facing CTA honest: the script preview (I5) is live
// and gated on the verdict, but deploy (I6) does not exist yet, so the CTA is
// disabled in EVERY state; only the reason differs. When deploy lands,
// 'validated-unwired' is the single state that may ever become enabled - the
// blocked states stay blocked forever.

import { validateAlwaysSpendable } from '../../lib/composer/validate';
import { isNowDaaUsable, NOW_DAA_MAX_AGE_MS } from '../../lib/composer/nowDaa';

export const DAA_PENDING_REASON =
  'waiting for the first live network reading (the current DAA score)';
export const DAA_STALE_REASON = `the last network reading is more than ${Math.round(
  NOW_DAA_MAX_AGE_MS / 1000,
)} seconds old and cannot be trusted as the current DAA score`;
export const DAA_UNAVAILABLE_FALLBACK_REASON = 'no live network reading is available';

/**
 * The verdict record the readout renders:
 *   { state: 'empty' }                                nothing to validate yet
 *   { state: 'unavailable', reason }                  DAA missing/failed/stale: fail-closed
 *   { state: 'valid', nowDaa }                        engine passed at this live nowDaa
 *   { state: 'invalid', errors, nowDaa }              engine errors, verbatim
 */
export function readValidation(root, daaReading, atMs = Date.now()) {
  if (!root) return { state: 'empty' };
  if (!daaReading || daaReading.state === 'pending') {
    return { state: 'unavailable', reason: DAA_PENDING_REASON };
  }
  if (daaReading.state !== 'live') {
    return { state: 'unavailable', reason: daaReading.reason || DAA_UNAVAILABLE_FALLBACK_REASON };
  }
  if (!isNowDaaUsable(daaReading, atMs)) {
    return { state: 'unavailable', reason: DAA_STALE_REASON };
  }
  const verdict = validateAlwaysSpendable(root, { nowDaa: daaReading.nowDaa });
  if (verdict.ok) return { state: 'valid', nowDaa: daaReading.nowDaa };
  return { state: 'invalid', errors: verdict.errors, nowDaa: daaReading.nowDaa };
}

/** The next-step CTA's visible label. Deliberately does not START with the
 * words Deploy/Validate/Preview: the page claims no capability it lacks, and
 * the step it names stays visibly locked until deploy is truly wired. */
export const CTA_LABEL = 'Continue to deploy';

/**
 * Gate the deploy-facing CTA from a verdict. Always { enabled: false } in I4;
 * the state string and reason keep the disabled button honest about WHY.
 * Unknown or missing verdicts fail closed as if no live reading existed.
 */
export function ctaGate(validation) {
  const blocked = (state, reason) => ({ enabled: false, state, reason });
  switch (validation && validation.state) {
    case 'valid':
      return blocked(
        'validated-unwired',
        'Validation passed and the script preview below is unlocked. Deploy is not wired for composed covenants yet, so this step stays locked and nothing can move funds.',
      );
    case 'invalid':
      return blocked('blocked-invalid', 'Locked: the always-spendable check found the problems listed above.');
    case 'empty':
      return blocked('blocked-empty', 'Locked: add at least one condition first.');
    default:
      return blocked(
        'blocked-network',
        'Locked: without a live network reading the always-spendable check fails closed and cannot pass.',
      );
  }
}
