// explorerQuery.js - pure assembly of the Explorer's /covenants list query.
// No React, no fetches: the honesty-relevant routing decisions (which filter
// uses the exact server-side category= filter vs a q= keyword search, when the
// sort/state params are sent at all) live here so they are unit-testable in
// isolation, matching the explorerResponse.js pattern.
//
// TAXONOMY (owner directive 2026-08-13): the filter list is covenant-first and
// honest about what the index actually stores. Covenant TYPE filters search the
// stored covenant_type ids that the backend genuinely writes (deploy-record
// kind stems from covenant_builder.rs kind_str(), plus the structural ids), so
// a chip can only ever find rows the backend could have produced. The old
// keyword fictions ('DeFi', 'Flash Covenants', 'ZK Proofs', 'Auctions', ...)
// matched nothing in the index and are gone. Token, collectible and name
// activity (KRC-20 / KRC-721 / KNS / Inscriptions) stays indexed but is NOT a
// covenant and does not render in this explorer at all (second ruling, same
// day); see ARTIFACT_CATEGORIES below.

// Covenant-type filters: pipe-separated OR terms sent as the server-side q=
// search, which matches covenant_type (among other columns) in backend db.rs.
// Terms are the machine id stems the backend writes ('p2sh-singlesig',
// 'timelock:110524301', 'oracle_escrow', ...), so each chip is a genuine
// covenant-type search, not a vibe. A chip that finds nothing shows the honest
// empty state: most deploy kinds have few or zero live rows today.
export const CATEGORY_QUERY = {
  'Single-Key Vault': 'singlesig',
  'Multisig': 'multisig',
  'Time Decay': 'timedecay',
  'Hashlock': 'hashlock',
  'Timelock & Vesting': 'timelock',
  'Output Age': 'rcsv',
  'HTLC / Atomic Swap': 'htlc',
  'Escrow': 'escrow',
  'Two-Key Escrow': 'escrow_bound',
  'Resolver-Conditioned': 'oracle',
  'Pay One Key': 'winner_bound',
  'Conditional Outcome': 'binary_oracle_select',
  'Parimutuel Ticket': 'parimutuel_bid',
  'Two-Ticket Pool': 'conditional_pool',
  'Ten-Seat Board': 'raffle_ten',
  'Fifty-Seat Board': 'raffle_lucky',
  'Refreshing Lock': 'p2sh-keep',
  'Pay List': 'p2sh-whitelist',
  'Dead-Man Switch': 'deadman',
  'State Channel': 'channel',
  'Seats': 'silverscript',
  'Clocked table': 'chess_clock|chess',
  'Grid table': 'tictactoe_grid|tictactoe',
  'ZK Chess': 'zk_chess_event',
  'ZK Market': 'zk_market_escrow',
  'Raw / Generic Script': 'raw-covenant|generic-covenant',
};

// Filters that are EXACT stored category values and therefore use the precise
// server-side category= filter instead of a q= search. The strings must match
// the database values byte for byte. 'P2SH Commitments' is written by the
// structural classifier (covenant_types.rs) and the archival import.
export const SERVER_CATEGORIES = ['P2SH Commitments'];

// Token, collectible and name inscription envelopes (KRC-20 / KRC-721 / KNS /
// Inscriptions) are NOT covenants (owner directive 2026-08-13, second ruling):
// they are excluded from the covenant explorer entirely, filter and rows both.
// The stored category values live here so the row-level exclusion has one
// source of truth; the data stays indexed and reachable by direct search/id.
export const ARTIFACT_CATEGORIES = ['KRC-20', 'KRC-721', 'KNS', 'Inscriptions'];

// THE TOCCATA FLOOR (owner directive 2026-08-13). Covenant opcodes are
// consensus-INVALID on Kaspa mainnet before the Toccata hard fork, so a script
// output older than the activation cannot be a covenant, whatever its bytes look
// like. backend/src/crawler.rs already refuses to index pre-fork blocks
// (TOCCATA_MAINNET_ACTIVATION_DAA, same number), but the archival import
// bypassed that floor and pulled in third-party rows going back to 2023 with no
// DAA score at all. Those are ordinary pay-to-script-hash outputs, not
// covenants, and they do not belong in a covenant explorer.
export const TOCCATA_MAINNET_ACTIVATION_DAA = 474_165_565;

/**
 * True when a row is a covenant this product can honestly show: observed at or
 * after the fork that made covenants possible. A row with no DAA score of its
 * own cannot clear the floor, and is therefore not shown as a covenant: the
 * archival import wrote those and never proved when they were created.
 */
export function isPostToccataCovenant(c) {
  if (!c) return false;
  const net = String(c.network || 'mainnet');
  if (!net.startsWith('mainnet')) return true; // testnets are never floored
  const daa = Number(c.block_daa_score);
  return Number.isFinite(daa) && daa >= TOCCATA_MAINNET_ACTIVATION_DAA;
}
export const isArtifactRow = (c) => ARTIFACT_CATEGORIES.includes((c && c.category) || '');

// The sort control's options. 'tier' is the server default (today's exact
// order: paid tier first, then TVL, then recency), so it is omitted from the
// URL entirely and absent params keep yesterday's requests byte-identical.
export const SORT_OPTIONS = [
  { value: 'tier', label: 'Tier, then value' },
  { value: 'tvl', label: 'Locked value' },
  { value: 'oldest', label: 'Oldest in tier' },
];
const SORT_VALUES = new Set(SORT_OPTIONS.map((o) => o.value));

// Build the /covenants query string (no leading '?'). Defaults reproduce the
// pre-sort/state request exactly: only network/limit/offset (+ include_raw and
// the category's q term) are emitted unless a non-default sort or the spent
// state is explicitly selected. Unknown sort/state values are dropped here as
// well (the backend whitelist would ignore them anyway; not sending them keeps
// the URL honest about what is being asked).
export function buildCovenantListParams({
  network,
  limit,
  offset,
  category = 'All',
  includeRaw = false,
  sort = 'tier',
  state = 'active',
  covenantClass = 'all',
} = {}) {
  const p = new URLSearchParams();
  p.set('network', network);
  p.set('limit', String(limit));
  p.set('offset', String(offset));
  if (category && category !== 'All') {
    if (SERVER_CATEGORIES.includes(category)) p.set('category', category);
    else if (CATEGORY_QUERY[category]) p.set('q', CATEGORY_QUERY[category]);
  }
  // By default the backend curates to covenants with real metadata (paid tier /
  // genuine description) and hides bare opaque crawled P2SH commitments;
  // include_raw=1 is the explorer's "Show all" toggle.
  if (includeRaw) p.set('include_raw', '1');
  if (SORT_VALUES.has(sort) && sort !== 'tier') p.set('sort', sort);
  // 'active' (the backend's archival default) emits nothing. Every other value
  // the backend whitelists is sent explicitly - including 'funded', the
  // chain-verified liveness view the Explorer now uses as its default state.
  if (state === 'spent' || state === 'all' || state === 'funded' || state === 'unverified') p.set('state', state);
  // interactive and indexed partition the list. "all" sends nothing.
  if (covenantClass === 'interactive' || covenantClass === 'indexed') p.set('class', covenantClass);
  return p.toString();
}
