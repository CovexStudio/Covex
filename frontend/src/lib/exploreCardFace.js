// Explore cards and hosted pages use one chrome. A published page keeps the
// picture, title, and copy the builder saved. Kind names do not pick a skin.

const LOCK = Object.freeze({
  id: 'lock',
  invite: 'Open the lock',
  accent: '#F7F8FA',
  kicker: 'Covenant',
});

function publishedAccent(catalog) {
  const theme = catalog?.theme && typeof catalog.theme === 'object' ? catalog.theme : {};
  const raw = String(catalog?.accent || theme.accentColor || '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(raw) ? raw : '';
}

export function siteFaceFromLive() {
  return LOCK.id;
}

export function exploreCardFace({ catalog } = {}) {
  return {
    ...LOCK,
    accent: publishedAccent(catalog) || LOCK.accent,
  };
}

export const SHAPE_ART = Object.freeze({
  price_line: 'needle',
  price_guess: 'digits',
  chess: 'board',
  tictactoe: 'marks',
  matched: 'pair',
});

/** Coin cover props win. A match list supplies the shape art. An unknown shape adds nothing. */
export function cardCoverOf(blocks) {
  const rows = Array.isArray(blocks) ? blocks : [];
  const cover = rows.find((row) => row && row.type === 'CoinCover');
  if (cover) return cover.props || {};
  const match = rows.find((row) => row && row.type === 'MatchList');
  const art = SHAPE_ART[match?.props?.shape] || '';
  if (!art) return null;
  return { art, layout: 'split' };
}
