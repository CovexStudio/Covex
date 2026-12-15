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
