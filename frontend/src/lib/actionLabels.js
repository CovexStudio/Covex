/**
 * actionLabels - the ONE source for how an indexed action is named on screen.
 *
 * Two surfaces render the same rows: the covenant artifact header's "Latest
 * activity" line (and its full Activity History list) and the hero ticker. They
 * used to carry separate maps, and the drift between them put a raw indexer
 * identifier on the highest-trust card in the product: one map dropped its
 * `game_update` entry as dead, the other never had one, and both fell back to
 * printing `action` verbatim, so the canonical covenant page rendered
 * "LATEST ACTIVITY game_update" - the only lowercase_underscore token on the
 * page, carrying retired vocabulary onto a trust surface.
 *
 * Two rules make that unrepeatable:
 *   1. ONE map. Both surfaces read `actionLabel()`, so a type cannot be named
 *      two ways, and adding a type here fixes it everywhere at once.
 *   2. The function is TOTAL and never echoes its input. An unknown identifier
 *      resolves to a neutral label, not to a humanized version of the
 *      identifier's own words: humanizing `game_update` still prints "Game",
 *      which is the token that should never have reached the card. The row's
 *      `detail` string, which is human copy, still carries the specifics.
 *
 * `action` values come from the events table's free-form `event_type` column
 * (backend/src/main.rs, covenant_actions_handler), so historical rows written by
 * removed modules are reachable today. That is precisely why the fallback has to
 * be safe rather than optimistic.
 */

// The known indexed action types. `t` is the display text, `c` the ink class the
// covenant page uses, `dot` the hex the ticker paints its event dot with.
// Keys are backend enum values, not copy: they are matched, never rendered.
export const ACTION_LABELS = Object.freeze({
  deployed: { t: 'Deployed on-chain', c: 'text-kaspa-green', dot: '#49EACB' },
  covenant_deployed: { t: 'Deployed on-chain', c: 'text-kaspa-green', dot: '#49EACB' },
  covenant_discovered: { t: 'Indexed by crawler', c: 'text-kaspa-green', dot: '#49EACB' },
  tier_verified: { t: 'Tier verified', c: 'text-amber-300', dot: '#E8AF34' },
  tier_upgraded: { t: 'Tier payment confirmed', c: 'text-amber-300', dot: '#E8AF34' },
  resolution_signed: { t: 'Outcome resolved by resolver', c: 'text-purple-300', dot: '#C084FC' },
  // A legacy row type still present in the events table (backend/src/main.rs
  // names it in covenant_actions_handler's own doc comment). It records that the
  // covenant's indexed record changed after deploy; the row's detail says which
  // part. It gets a label so the identifier itself never renders.
  game_update: { t: 'Covenant record updated', c: 'text-gray-300', dot: '#9CA3AF' },
});

// What an identifier with no entry above resolves to. Deliberately generic and
// deliberately not derived from the identifier.
export const UNKNOWN_ACTION_LABEL = Object.freeze({
  t: 'Indexed activity',
  c: 'text-gray-300',
  dot: '#9CA3AF',
});

/**
 * Name an indexed action for display. Total: every input, including null,
 * undefined, an empty string and a type nobody has ever seen, resolves to a
 * label object whose `t` is human copy. It can never return the raw identifier.
 */
export function actionLabel(action) {
  const key = typeof action === 'string' ? action.trim() : '';
  return ACTION_LABELS[key] || UNKNOWN_ACTION_LABEL;
}

/** Every display string this module can ever render. Used by the render guards. */
export const ALL_ACTION_LABEL_TEXTS = Object.freeze([
  ...new Set([...Object.values(ACTION_LABELS).map((v) => v.t), UNKNOWN_ACTION_LABEL.t]),
]);
