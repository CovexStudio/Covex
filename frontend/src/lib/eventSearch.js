import { explorePageKey, exploreRowId } from './explorePageKey.js';
import { sortExplorerCovenants } from './explorerSort.js';
import { chainTvlKas } from './eventOrder.js';
import { humanizeCovenantType } from './covenantType.js';
import { NIGHT_REVEAL_TX } from './nightReveal.js';
import { PUBLIC_LOCK_TX, TWO_PATHS_TX } from './outcomePages.js';
import {
  conceptsMatching,
  foldText,
  fuzzyWord,
  kindStemsFromRows,
  KNOWN_STEMS,
  mergeConceptQueries,
  searchTokens,
  stemHits,
  typeHasKind,
} from './searchConcepts.js';

export { kindStemsFromRows };

export const COURIER_SEAL_TX = 'c758dc803c3689c08603aa6dcf72a71ae80b9576e35f9dfdf4842596dbdc935d';
export const RAFFLE_KING_TX = '2a351f689231b3d4895ec7af8cce5eaa52b9fdd250f5f1f65b96438a1743d026';
export const LUCKY_KASPIAN_TX = 'd294126399a145e3d21281f85e8af1d42457fb735ed889320077fe7c27c4fcf1';
export const DEADMAN_SWITCH_TX = 'f010c76cf04ac928cfcaa3d359c52047fd53b42c203a1a521a1698586166cd2c';
export const KASPA_CHESS_TX = '6fedfc58cd64d7147af887cd481958bd3f97c4be5d4f0d965ac944936e2f3779';
export const KASPA_CHECKERS_TX = '02fa8e5d680dedeead3d00b6b8a838057c5b8d91f266de451fefdd47deaabc6c';
export const KASPA_ATH_TX = 'b296139e539a298736131ca983470af44fdaca5c2af4a43e71eb203d67058237';
export const KASPA_ATH_HOLD_TX = '026c8d708704f40ff5b02bb155d32d30433e07c49842c87ead26189628670679';
export const KASPA_FOUR_CENTS_TX = '7dcf49a0fef9c4ab545ef14d4d0eafc4fee0d202f027c318127007979d346636';
export const ETHEREUM_2600_TX = '06989b50cb9e0b1ebadd87820ed375dc610cab63eaa5466588ca412ecc64bf78';
export const BITCOIN_78000_TX = '75cd72554f9fe55560fe7a547d6cd8fef23ce3a03540e5f3d723fee069cf411c';
export const LUCKY_KASPIAN_SEED_TX = '25e200bd041340aaa2b7c2f05ac74e749b2670635135e9c68a1355ead0c13991';
export const YEAR_GATE_TX = 'f0e1daba64cd7101eb68beb12d685db164bd4f5b897b50fda71e56433631553f';

// Simple visitor words. The list endpoint only matches type, description, category,
// tx id, and address. Studio page titles live in terminal-config, so these aliases
// also fetch the known published sites by id. Chess maps to the live hall, not the
// old illustration coin.
export const SEARCH_ALIASES = Object.freeze({
  raffle: ['raffle', 'ticket', 'tickets', 'king', 'draw', 'hall', 'lucky', 'kaspian', 'seat', 'seats', 'lottery'],
  lucky: ['lucky', 'kaspian', 'ticket', 'tickets', 'raffle', 'seat', 'seats', 'draw'],
  switch: ['deadman', 'switch', 'heir', 'silence', 'gift'],
  basketball: ['basketball', 'hoops'],
  chess: ['chess', 'board', 'clocked', 'table'],
  lock: ['lock', 'vault', 'hashlock', 'timelock'],
  night: ['night', 'reveal'],
  courier: ['courier', 'seal', 'letter'],
  gift: ['gift', 'switch'],
  year: ['year', 'gate'],
  paths: ['paths', 'yes', 'no', 'outcome'],
});

export const SEARCH_INTENTS = Object.freeze({
  raffle: {
    terms: ['raffle', 'ticket', 'tickets', 'king', 'draw', 'hall', 'lucky', 'kaspian', 'seat', 'seats', 'lottery', 'giveaway'],
    ids: [RAFFLE_KING_TX, LUCKY_KASPIAN_TX],
    blocks: ['TicketBoard'],
    kinds: ['raffle_lucky', 'raffle_ten'],
  },
  chess: {
    terms: ['chess', 'clocked', 'fide'],
    blocks: ['ChessBoard', 'ChessLobby'],
    kinds: ['chess_clock'],
    exclude: [KASPA_CHESS_TX],
  },
  grid: {
    terms: ['tic', 'tac', 'toe', 'grid', 'tictactoe'],
    blocks: ['TicTacToeBoard', 'TicTacToeLobby'],
    kinds: ['tictactoe_grid'],
  },
  switch: {
    terms: ['deadman', 'switch', 'heir', 'silence'],
    ids: [DEADMAN_SWITCH_TX],
    blocks: ['SwitchBoard'],
    kinds: ['deadman'],
  },
  paths: {
    terms: ['paths', 'outcome', 'yes', 'no', 'reveal'],
    ids: [NIGHT_REVEAL_TX, PUBLIC_LOCK_TX, TWO_PATHS_TX, YEAR_GATE_TX],
    blocks: ['OutcomeBoard'],
    kinds: ['binary_oracle_select', 'conditional_outcome'],
  },
  vault: {
    terms: ['vault', 'timelock', 'time', 'lock'],
    blocks: [],
    kinds: ['timelock', 'relative_timelock', 'rcsv'],
  },
});

export const NAMED_EVENTS = Object.freeze([
  { terms: ['night', 'reveal', 'night reveal'], id: NIGHT_REVEAL_TX },
  { terms: ['public lock', 'public'], id: PUBLIC_LOCK_TX },
  { terms: ['two paths', 'paths'], id: TWO_PATHS_TX },
  { terms: ['courier', 'seal', 'letter', 'htlc'], id: COURIER_SEAL_TX },
  { terms: ['raffle', 'raffle king', 'ticket', 'tickets', 'king', 'draw', 'seat', 'seats', 'lucky', 'kaspian'], id: RAFFLE_KING_TX },
  { terms: ['lucky', 'kaspian', 'lucky kaspian', 'raffle', 'ticket', 'tickets', 'draw', 'seat', 'seats'], id: LUCKY_KASPIAN_TX },
  { terms: ['deadman', "dead man's", 'switch', 'heir'], id: DEADMAN_SWITCH_TX },
  { terms: ['checkers'], id: KASPA_CHECKERS_TX },
  { terms: ['ath', 'kaspa ath'], id: KASPA_ATH_TX },
  { terms: ['year gate', 'year'], id: YEAR_GATE_TX },
]);

// Owner rule t55u: no house tables or halls in search.
export const STANDING_SEARCH = Object.freeze([]);

// Published Studio pages this Explore visit should name and rank before first paint.
export const STUDIO_PREFETCH_IDS = Object.freeze([...new Set([
  LUCKY_KASPIAN_TX,
  RAFFLE_KING_TX,
  DEADMAN_SWITCH_TX,
  NIGHT_REVEAL_TX,
  PUBLIC_LOCK_TX,
  TWO_PATHS_TX,
  COURIER_SEAL_TX,
  YEAR_GATE_TX,
  KASPA_CHESS_TX,
  KASPA_ATH_TX,
  LUCKY_KASPIAN_SEED_TX,
])]);

const SERVER_TERM_CAP = 8;

// Published pages a concept should fetch by id. The lexicon itself stays free
// of transaction ids so a new kind does not need a new row here.
const CONCEPT_TX = Object.freeze({
  price: [KASPA_ATH_TX, KASPA_ATH_HOLD_TX, KASPA_FOUR_CENTS_TX, ETHEREUM_2600_TX, BITCOIN_78000_TX],
  sports: [KASPA_CHECKERS_TX],
  raffle: [RAFFLE_KING_TX, LUCKY_KASPIAN_TX],
  deadman: [DEADMAN_SWITCH_TX],
  night: [NIGHT_REVEAL_TX],
  courier: [COURIER_SEAL_TX],
  year: [YEAR_GATE_TX],
});

function tokensOf(raw) {
  return foldText(raw)
    .split(/[\s,/|+]+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2);
}

function termHits(rawHay, term) {
  const hay = foldText(rawHay);
  const needle = foldText(term);
  if (!hay || !needle) return false;
  if (hay === needle || hay.includes(needle)) return true;
  // A two-letter scrap must not pull every intent whose id merely contains it.
  return hay.length >= 4 && needle.includes(hay);
}

function pushServerTerm(out, seen, term) {
  const folded = foldText(term).replace(/\s+/g, '');
  if (!folded || seen.has(folded) || out.length >= SERVER_TERM_CAP) return;
  if (!/^[a-z0-9_-]+$/.test(folded)) return;
  seen.add(folded);
  out.push(folded);
}

function typeStemOf(covenant) {
  return foldText(covenant?.covenant_type || covenant?.redeem_kind || '').replace(/^p2sh-/, '').split(':')[0];
}

function tokenInHay(hay, token, alone) {
  if (!token || !hay) return false;
  if (token.length <= 2) return alone && hay.includes(token);
  if (token.length >= 4) return hay.includes(token);
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:[^a-z0-9]|$)`).test(hay);
}

// Search also indexes local named records without a transaction ID.
// They may match text, but cannot enter the public outpoint merge.
function searchKey(row) {
  const id = row?.tx_id;
  if (typeof id === 'string' && !id.includes(':') && id.length < 64) return id.toLowerCase();
  return exploreRowId(row);
}

export function isOutdatedSearchId(id) {
  return explorePageKey(id)?.key === KASPA_CHESS_TX;
}

function intentsMatching(raw) {
  const hay = foldText(raw);
  if (!hay) return [];
  return Object.values(SEARCH_INTENTS).filter((intent) => (
    intent.terms.some((term) => termHits(hay, term))
  ));
}

function matchedConcepts(raw) {
  return conceptsMatching(raw);
}

export function expandSearchQuery(raw, extraStems) {
  const tokens = tokensOf(raw);
  if (!tokens.length) return String(raw || '').trim();
  const out = [];
  const seen = new Set();
  // Raffle's published alias list already fills the eight server slots, and
  // "raffle" itself matches raffle_ten and raffle_lucky. Do not put stems in
  // front of ticket and king.
  if (tokens.length === 1 && tokens[0] === 'raffle') {
    for (const alias of SEARCH_ALIASES.raffle) pushServerTerm(out, seen, alias);
    return out.join('|');
  }
  const concepts = matchedConcepts(raw);
  if (concepts.length) {
    for (const term of mergeConceptQueries(concepts)) pushServerTerm(out, seen, term);
    for (const stem of stemHits(raw, extraStems)) pushServerTerm(out, seen, stem);
    return out.join('|');
  }
  for (const token of tokens) pushServerTerm(out, seen, token);
  for (const [key, aliases] of Object.entries(SEARCH_ALIASES)) {
    if (tokens.some((token) => token === key || aliases.includes(token) || token.includes(key))) {
      for (const alias of aliases) pushServerTerm(out, seen, alias);
    }
  }
  for (const stem of stemHits(raw, [...(extraStems || []), ...KNOWN_STEMS])) pushServerTerm(out, seen, stem);
  return out.join('|');
}

export function namedEventIdsFor(raw) {
  const hay = foldText(raw);
  if (!hay) return [];
  const ids = [];
  const seen = new Set();
  const push = (id) => {
    if (!id || isOutdatedSearchId(id) || seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };
  for (const event of NAMED_EVENTS) {
    if (event.terms.some((term) => termHits(hay, term))) push(event.id);
  }
  for (const intent of intentsMatching(raw)) {
    for (const id of intent.ids || []) push(id);
  }
  for (const concept of matchedConcepts(raw)) {
    for (const id of CONCEPT_TX[concept.id] || []) push(id);
  }
  return ids;
}

export function standingHitsFor(raw) {
  const hay = foldText(raw);
  if (!hay) return [];
  const ids = [];
  const seen = new Set();
  const push = (id) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };
  for (const row of STANDING_SEARCH) {
    if (row.terms.some((term) => termHits(hay, term))) push(row.id);
  }
  for (const concept of matchedConcepts(raw)) {
    for (const id of concept.standing || []) push(id);
  }
  return ids;
}

function blockTypes(catalog, id) {
  const rec = catalog && catalog[id];
  return new Set((Array.isArray(rec?.blocks) ? rec.blocks : []).map((row) => row && row.type).filter(Boolean));
}

function searchHay({ covenant, catalog, id }) {
  const rec = catalog && catalog[id];
  const types = [...blockTypes(catalog, id)].join(' ');
  return foldText([
    covenant?.name,
    covenant?.description,
    covenant?.covenant_type,
    covenant?.category,
    covenant?.redeem_kind,
    rec && rec.name,
    rec && rec.description,
    types,
  ].filter(Boolean).join('\n'));
}

export function rowMatchesSearch(covenant, catalog, raw) {
  const tokens = searchTokens(raw);
  if (!tokens.length || !covenant) return false;
  const id = searchKey(covenant);
  if (isOutdatedSearchId(id)) return false;
  const hay = searchHay({ covenant, catalog, id });
  if (tokens.some((token) => tokenInHay(hay, token, tokens.length === 1))) return true;
  if (namedEventIdsFor(raw).some((eventId) => eventId === id)) return true;
  const typeStem = typeStemOf(covenant);
  const rowStems = kindStemsFromRows([covenant]);
  if (tokens.some((token) => rowStems.some((stem) => fuzzyWord(token, stem)))) return true;
  for (const concept of matchedConcepts(raw)) {
    if ((CONCEPT_TX[concept.id] || []).includes(id)) return true;
    if ((concept.kinds || []).some((kind) => typeHasKind(typeStem, kind))) return true;
  }
  const types = blockTypes(catalog, id);
  for (const intent of intentsMatching(raw)) {
    if ((intent.ids || []).includes(id)) return true;
    if ((intent.blocks || []).some((block) => types.has(block))) return true;
    if ((intent.kinds || []).some((kind) => hay.includes(kind))) return true;
  }
  return false;
}

export function catalogIdsMatching(catalog, raw) {
  const tokens = tokensOf(raw);
  if (!tokens.length || !catalog || typeof catalog !== 'object') return [];
  const ids = [];
  for (const [id, rec] of Object.entries(catalog)) {
    if (!rec || typeof rec !== 'object' || id === 'queueKey') continue;
    if (isOutdatedSearchId(id)) continue;
    if (rowMatchesSearch({ tx_id: id }, catalog, raw)) ids.push(id);
  }
  return ids;
}

export function scoreSearchRow(covenant, catalog, raw) {
  const id = searchKey(covenant);
  if (!id) return 0;
  if (isOutdatedSearchId(id)) return -1000;
  const tokens = tokensOf(raw);
  const rec = catalog && catalog[id];
  const name = String(rec?.name || covenant?.name || '').toLowerCase();
  const hay = searchHay({ covenant, catalog, id });
  let score = 1;
  if (tokens.some((token) => name === token)) score += 80;
  if (tokens.some((token) => name.includes(token))) score += 40;
  if (namedEventIdsFor(raw).includes(id)) score += 50;
  const typeStem = typeStemOf(covenant);
  const types = blockTypes(catalog, id);
  for (const concept of matchedConcepts(raw)) {
    if ((CONCEPT_TX[concept.id] || []).includes(id)) score += 45;
    if ((concept.kinds || []).some((kind) => typeHasKind(typeStem, kind))) score += 30;
  }
  for (const intent of intentsMatching(raw)) {
    if ((intent.ids || []).includes(id)) score += 45;
    if ((intent.blocks || []).some((block) => types.has(block))) score += 40;
    if ((intent.kinds || []).some((kind) => hay.includes(kind))) score += 25;
  }
  if (types.has('TicketBoard') || types.has('SwitchBoard') || types.has('OutcomeBoard')) score += 8;
  return score;
}

export function rankSearchRows(rows, catalog, raw, nowSeconds = Math.floor(Date.now() / 1000)) {
  // search results use the same Max, Pro, TVL, newest order as Explore.
  // The keyword score only breaks remaining ties so a matching page stays ahead of a mute one.
  const list = Array.isArray(rows) ? rows : [];
  const scored = [...list].sort((a, b) => {
    const score = scoreSearchRow(b, catalog, raw) - scoreSearchRow(a, catalog, raw);
    if (score) return score;
    return 0;
  });
  // sortExplorerCovenants is stable on equal keys only after TVL and time; pre-sort
  // by score so equal-tier equal-TVL equal-time rows keep the better keyword match.
  return sortExplorerCovenants(scored, 'tier', (c) => chainTvlKas(c), nowSeconds);
}

export function searchResultGroups(rows) {
  const groups = [];
  const byLabel = new Map();
  for (const row of rows || []) {
    const stem = typeStemOf(row);
    const label = humanizeCovenantType(stem || row?.covenant_type || row?.redeem_kind || '') || 'Lock';
    let bucket = byLabel.get(label);
    if (!bucket) {
      bucket = { label, rows: [] };
      byLabel.set(label, bucket);
      groups.push(bucket);
    }
    bucket.rows.push(row);
  }
  return groups;
}

export function mergeSearchRows(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const row of list || []) {
      const id = exploreRowId(row);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(row);
    }
  }
  return out;
}
