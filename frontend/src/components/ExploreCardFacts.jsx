// ExploreCardFacts.jsx - shared facts for Explore cards (owner pt5u, t63u).
// Creator tier still orders Explore (Max, then Pro, then Builder, then everyone else, each by locked KAS).
// Covex does not draw tier or locked-KAS badges on the card. Creators add their own figures if they want them.
// The helpers stay so sorting and older tests can still read a tier label or a KAS amount.
import { kasText } from '../lib/covenantGames.js';
import { tierKeyFor } from '../lib/tierPalette.js';

/** Max, Pro, Builder or Free. Free is only for a lapsed or unpaid window. */
export function creatorTierLabel(tier) {
  const key = tierKeyFor(tier);
  if (key === 'MAX') return 'Max';
  if (key === 'PRO') return 'Pro';
  if (key === 'BUILDER') return 'Builder';
  return 'Free';
}

function coinSompi(row) {
  const v = Number(row?.current_coin?.value_sompi ?? row?.value_sompi ?? 0);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/** Live rows and the KAS they hold, for a whole kind (no row) or one row. */
export function exploreFacts(game, row = null) {
  if (row) {
    const sompi = coinSompi(row);
    return { live: row.placement === 'finished' ? 0 : 1, sompi, finished: row.placement === 'finished' };
  }
  const rows = [...(game?.waiting || []), ...(game?.active || [])];
  return { live: rows.length, sompi: rows.reduce((n, r) => n + coinSompi(r), 0), finished: false };
}

/** The TVL tag text from sompi. */
export function tvlTagText(sompi) {
  return kasText(Number(sompi) > 0 ? Number(sompi) : 0) || '0 KAS';
}

/** Covex no longer draws badges on Explore cards (owner t63u). Kept as a no-op so older call sites stay safe. */
export function ExploreCardBadges({ tier, sompi }) {
  return null;
}
