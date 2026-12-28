// siteKinds.js. One full site per covenant kind.
//
// Pure helpers behind /c/:kind and /c/:kind/:covenantId. Every number a site shows comes from
// the chain listing (GET /events/templates), the game limits (GET /games/kinds), or a signed
// price round. Nothing here signs, sends, or decides. The covenant on Kaspa decides.
import { unitAmount } from '../lib/eventAmountDisplay.js';
import { RECEIPT_VALUE_SOMPI } from '../lib/eventReceipt.js';
import { safeUint, uint64 } from '../lib/exactUint.js';
import { DAY_DAA, feePercent, kasText, kasToSompi } from '../lib/covenantGames.js';
import { formatDaaDeadline, spanText, tickDaa } from '../lib/daa.js';

export const DAA_PER_SECOND = 10;
export const HOUR_DAA = 36000;

/* * The kinds that have a site, in Explore order. Chess has its own page. */
/** The key that opened a row, read from its state or constructor values. */
function asHex(v) {
  if (Array.isArray(v)) return v.map((b) => Number(b).toString(16).padStart(2, '0')).join('');
  if (typeof v === 'string' && /^\d+(,\d+)+$/.test(v)) return asHex(v.split(','));
  return v ? String(v) : '';
}
export function creatorOf(kind, row) { return asHex(creatorRaw(kind, row)); }
function creatorRaw(kind, row) {
  const st = row?.state || {}; const cv = row?.ctor_values || {};
  if (kind === 'tic_match') return st.x_pk || '';
  if (kind === 'connect4' || kind === 'checkers') return st.p1_pk || '';
  if (EVENT_KIND_SET.has(kind)) return cv.init_owner || '';
  return st.owner_pk || st.holder_pk || st.owner || cv.init_owner || '';
}

// The finished bucket describes a script phase. A balance or an outstanding
// receipt needs its own evidence, including a recent read of this exact output.
const hexId = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
export function templateSettlement(kind, row, fresh = true) {
  if (!row || (kind !== 'tic_match' && !EVENT_KIND_SET.has(kind) && !GAME_KIND_SET.has(kind))) return null;
  const coin = row.current_coin;
  const index = safeUint(coin?.index);
  const unknown = { state:'unavailable' };
  const k = row.kind || kind;
  if (!fresh || (k !== kind && !(kind === 'guess_cent' && k === 'guess_pips')) ||
      !hexId(row.covenant_id) || !hexId(coin?.tx_id) || index === null || index > 0xffffffff ||
      [row.network, coin.network].some(n => n !== undefined && n !== 'mainnet')) return unknown;
  if (coin.unspent === false) return { state:'spent' };
  const st = row.state || {};
  if (coin.unspent !== true || !safeUint(coin.value_sompi)) return unknown;
  if (kind === 'dead_switch') return safeUint(st.interval) && hexId(st.holder_pk) ? { state:'available' } : unknown;
  const phase = safeUint(st.phase);
  if (phase === null ||
      (row.phase !== undefined && safeUint(row.phase) !== phase)) return unknown;
  if (k === 'connect4' || k === 'checkers') {
    if (phase > 3 || (phase === 0 && !row.legacy && !joinOffer(kind, row))) return unknown;
    return { state:'available' };
  }
  if (k === 'price_event' || k === 'pool_event') {
    if (phase > 4) return unknown;
    if (phase >= 3) {
      const counts = k === 'pool_event' ? [safeUint(st.n)] : [safeUint(st.n_h), safeUint(st.n_b)];
      const total = counts.reduce((a,b) => a+b, 0);
      const claimed = safeUint(st.claimed);
      if (counts.includes(null) || !Number.isSafeInteger(total) || claimed === null || claimed > total) return unknown;
      const outstanding = total - claimed;
      return { state:outstanding === 0 ? 'remaining' : phase === 4 ? 'refund' : 'payout', outstanding };
    }
  }
  if (k === 'tic_match' && phase === 3) return { state:'matchFee' };
  if (k === 'guess_pips' && phase === 5) return { state:'refund' };
  if ((k === 'guess_pips' && phase > 5) || (k === 'guess_cent' && phase > 3) ||
      (k === 'tic_match' && (phase > 4 || !safeUint(st.amount)))) return unknown;
  return { state:'available' };
}

export function templateBalance(kind, row, fresh = true) {
  const settlement = templateSettlement(kind, row, fresh);
  if (settlement?.state === 'unavailable') return 'Unavailable';
  if (settlement?.state === 'spent') return 'Output spent';
  return kasText(row?.current_coin?.value_sompi) || 'Unavailable';
}

// Preserve the script phase for inspection. A historical phase can still
// describe an open pool after the built-in page stopped accepting entries.
export function siteEntry(kind, row, fresh = true) {
  if (!row) return null;
  const settlement = templateSettlement(kind, row, fresh);
  if (settlement?.state === 'spent') return { status:'Output spent', action:'View details', stake:'Output spent' };
  if (settlement?.state === 'matchFee') return { status:'Match fee', action:'Review balance' };
  if (settlement?.state === 'refund') return { status:'Refund phase', action:'Review refunds' };
  if (settlement?.state === 'payout') return { status:'Payout phase', action:'Review payouts' };
  if (settlement?.state === 'remaining') return { status:'No outstanding receipts', action:'Review balance' };
  if (GAME_KIND_SET.has(kind) && row.covenant_id && settlement?.state === 'unavailable')
    return { status:'Balance unavailable', action:'View details' };
  if (legacyBoard(kind, row) && row.placement !== 'finished')
    return { status:row.placement === 'waiting' ? 'Creator cancellation only' : 'Pre-v5 board', action:'View match' };
  if (settlement?.state === 'unavailable' && row.covenant_id && safeUint(row.state?.phase) !== 0)
    return { status:'Balance unavailable', action:'View details', stake:'Unavailable' };
  if (row.placement === 'finished') return null;
  if (kind === 'tic_match' && row.placement === 'waiting') {
    return ticBelowMinimum(kind, row)
      ? { status:'Cannot be joined', action:'Details' }
      : { status:'New joins closed', action:'View match' };
  }
  if (EVENT_KIND_SET.has(kind)) {
    const status = Number(row.state?.phase) === 0 ? 'New deposits closed' : phaseLabel(kind, row);
    return { status, action:'View event' };
  }
  return null;
}

export function sitePhaseLabel(kind, row, fresh = true) {
  return siteEntry(kind, row, fresh)?.status ?? phaseLabel(kind, row);
}

export function lobbyRow(kind, row, nowDaa) {
  const value = uint64(row?.current_coin?.value_sompi);
  const offer = joinOffer(kind, row);
  const dl = nextDeadline(kind, row, nowDaa);
  const left = dl ? countdown(dl[1], nowDaa) : null;
  const waiting = row?.placement === 'waiting';
  const rowKind = row?.kind || kind;
  let action;
  if (row?.placement === 'finished') action = 'Payout';
  else if (EVENT_KIND_SET.has(rowKind)) action = Number(row?.state?.phase) === 0 ? 'Enter' : 'Follow';
  else if (kind === 'dead_switch') action = 'Open';
  else if (ticBelowMinimum(kind, row)) action = 'Details';
  else if (waiting && offer) action = `Join, ${kasText(offer.total)}`;
  else action = 'Watch';
  const fixedStake = rowKind === 'guess_pips' && row?.ctor_values?.stake != null ? unitAmount(row.ctor_values.stake) : null;
  return {
    status: phaseLabel(rowKind, row),
    stake: offer ? `${kasText(offer.stake)} each` : fixedStake ? `${kasText(fixedStake)} / guess, ${kasText(value) || 'Unavailable'} pool` : `${kasText(value) || 'Unavailable'} in`,
    time: dl ? (() => { const d = formatDaaDeadline(dl[1], nowDaa, Date.now()); const bits = [dl[0], d.daa, d.utc, left?.text && left.text !== 'reached' ? `in ${left.text}` : left?.text || ''].filter(Boolean); return bits.join(', '); })() : '',
    creator: creatorOf(rowKind, row),
    action,
    joinable: !!(waiting && offer && !ticBelowMinimum(kind, row)),
  };
}

/** What each kind is called: events are events, the switch is a vault, the rest are games. */
export function kindLabel(kind) {
  if (['price_event', 'pool_event', 'guess_cent', 'guess_pips'].includes(kind)) return 'KAS price event';
  if (kind === 'dead_switch') return 'Vault';
  if (kind === 'raffle') return 'Raffle';
  return 'Covenant game';
}

/** Board and match kinds only. Vaults, raffles and price events are not games. */
export const PLAY_GAME_KIND_SET = new Set(['tic_match', 'connect4', 'checkers', 'chess']);
export const isPlayGame = (kind) => PLAY_GAME_KIND_SET.has(kind);

export function listSectionLabel(kind) {
  if (kind === 'dead_switch') return 'Switches';
  if (kind === 'raffle') return 'Raffles';
  if (!isPlayGame(kind)) return 'Events';
  return 'Lobby';
}

export function actionSectionLabel(kind) {
  if (kind === 'dead_switch') return 'Check in';
  if (kind === 'raffle') return 'Buy tickets';
  if (EVENT_KIND_SET.has(kind)) return 'Event details';
  if (!isPlayGame(kind)) return 'Take part';
  return 'Play';
}

export function previewSectionLabel(kind) {
  if (kind === 'dead_switch') return 'Check in';
  if (kind === 'raffle') return 'Buy tickets';
  if (!isPlayGame(kind)) return 'Price';
  if (kind === 'tic_match' || kind === 'connect4' || kind === 'checkers') return 'Board';
  return 'Play';
}

export function heroPrimaryLabel(kind, row) {
  if (!row) {
    if (kind === 'dead_switch') return 'Lock KAS';
    if (kind === 'raffle') return 'Get tickets';
    if (!isPlayGame(kind)) return 'Start an event';
    return 'Start a game';
  }
  if (row.placement === 'finished') return 'See the payout';
  if (row.placement === 'waiting') {
    if (kind === 'dead_switch') return 'Open the switch';
    if (!isPlayGame(kind)) return 'Take part';
    if (ticBelowMinimum(kind, row)) return 'Details';
    return 'Join this game';
  }
  if (kind === 'dead_switch') return 'Check in';
  if (!isPlayGame(kind)) return 'Take part';
  return 'Play';
}

export function heroSecondaryLabel(kind, row) {
  if (row) {
    if (kind === 'dead_switch') return 'Create a switch';
    if (!isPlayGame(kind)) return 'Create an event';
    return 'Start your own';
  }
  if (kind === 'dead_switch') return 'View switches';
  if (!isPlayGame(kind)) return 'View events';
  return 'Open the lobby';
}

export function createLabel(kind) {
  if (kind === 'dead_switch') return 'Create a switch';
  if (kind === 'raffle') return 'Create a raffle';
  if (!isPlayGame(kind)) return 'Start an event';
  return 'Start a game';
}

export function feeVaultLine(kind) {
  if (kind === 'dead_switch') return 'Every switch pays it into the fee vault of the event\'s original creator.';
  if (kind === 'raffle') return 'Every raffle pays it into the fee vault of the event\'s original creator.';
  if (!isPlayGame(kind)) return 'Every entry pays it into the fee vault of the event\'s original creator.';
  return 'Every game of this event pays it into the fee vault of the event\'s original creator.';
}

export function siteTabLabels(kind, { instance } = {}) {
  const action = instance ? actionSectionLabel(kind) : previewSectionLabel(kind);
  const tabs = [
    ['games', listSectionLabel(kind)],
    ['play', action],
    ['create', 'Create'],
    ['how', 'How it works'],
  ];
  if (instance) tabs.push(['history', 'Transactions']);
  tabs.push(['terminal', 'Details']);
  return tabs;
}

export const SITE_KIND_KEYS = Object.freeze(['price_event', 'pool_event', 'guess_cent', 'tic_match', 'connect4', 'checkers', 'dead_switch']);

/** Friendly URL words that also open a site. */
export const SITE_ALIASES = Object.freeze({
  'higher-or-lower': 'price_event',
  'price-ranges': 'pool_event',
  'nearest-cent': 'guess_cent',
  // guess_pips events live on the KAS price guess site (one site for both guess kinds).
  guess_pips: 'guess_cent',
  'guess-pips': 'guess_cent',
  'price-guess': 'guess_cent',
  'tic-tac-toe': 'tic_match',
  'connect-4': 'connect4',
  'dead-mans-switch': 'dead_switch',
});

export function siteKindOf(param) {
  const p = String(param || '').trim().toLowerCase();
  if (SITE_KIND_KEYS.includes(p)) return p;
  return SITE_ALIASES[p] || '';
}

export const sitePath = (kind, covenantId) => (covenantId ? `/studio/c/${kind}/${covenantId}` : `/studio/c/${kind}`);

export const GAME_KIND_SET = new Set(['connect4', 'checkers', 'dead_switch']);
export const EVENT_KIND_SET = new Set(['price_event', 'pool_event', 'guess_cent', 'guess_pips']);

export const GUESS_STAKE_MIN_SOMPI = 100000000; // 1 KAS
export const GUESS_STAKE_MAX_SOMPI = 10000000 * 1000000; // 100,000 KAS

export function legacyBoard(kind, row) {
  return (kind === 'connect4' || kind === 'checkers') && row?.legacy === true;
}

export function boardGuide(kind) {
  return kind === 'tic_match' ? {
    steps: ['Find an existing match.', 'Check the board and deadlines.', 'Review any payout or return.'],
    joinHint: 'New joins are closed. An unmatched deposit may still be recoverable.',
  } : {
    steps: ['Open a table in the lobby.', 'Check the deposit and move window.', 'Review the total before joining an eligible table.'],
    joinHint: 'Older tables may allow only cancellation or payout.',
  };
}

/** Copy for each site: the hero line, how it works and how it pays. */
export const SITE_COPY = Object.freeze({
  price_event: {
    hero: 'The script checks a signed price round to decide which side of the line won.',
    accent: '#00E38C',
    how: [
      ['Price line', 'The event records a KAS price in USD and a closing time.'],
      ['Your receipt', `New deposits are closed. Your ${kasText(RECEIPT_VALUE_SOMPI)} receipt coin records the side you chose. Keep it until settlement.`],
      ['Signed price', 'The script checks a signed KAS-USD round against the price line. A price on the line counts as higher.'],
      ['Payouts', 'Winning deposits share the other side in proportion to their size, after the retained amount and fee. Check the receipt and network fee before a payout or refund.'],
    ],
    payout: 'After a final result, check the receipt on Kaspa. If it is still unpaid, review Send payout. The event fee goes to the event fee vault once every depositor is paid.',
  },
  pool_event: {
    hero: 'Four price ranges, one signed price round. The range the KAS price lands in shares the other three.',
    accent: '#FFB020',
    how: [
      ['Three prices, four pools', 'The creator sets three USD prices. They make four ranges: below the first, two in between, and the third or higher.'],
      ['Your range', `New deposits are closed. Check the range recorded on your ${kasText(RECEIPT_VALUE_SOMPI)} receipt coin. Keep it for payout or refund.`],
      ['Signed price', 'The script checks a signed KAS-USD round to select the winning range.'],
      ['Payouts', 'The winning pool shares the other pools after the retained amounts and fee. An empty winning pool or a refund phase lets participants review the return for each receipt.'],
    ],
    payout: 'Check the final result and each receipt before reviewing Send payout. The event fee goes to the event fee vault once every receipt is paid.',
  },
  guess_cent: {
    hero: 'The closest eligible guess to the KAS price in US dollars wins when a signed round settles the pool.',
    accent: '#E8C36A',
    how: [
      ['Pool terms', 'New guesses are closed. Check the original deposit, price precision and closing time for this pool.'],
      ['Your guess', `Use the separate ${kasText(RECEIPT_VALUE_SOMPI)} receipt coin to check your guess and any return.`],
      ['Signed price', 'A signed price round establishes the price to compare with the guesses. Check when the contract allows settlement.'],
      ['The closest is paid', 'The closest guess takes the pool less the contract fee. Keep the receipt until its return is confirmed.'],
    ],
    payout: 'Check the winning guess and transaction before treating a payout as complete. Receipt returns are separate. Check the contract and pool phase for refund eligibility and the network fee.',
  },
  tic_match: {
    hero: 'One coin is one match. First mover is drawn on chain, and every mark is checked by the covenant.',
    accent: '#2F5BEA',
    how: [
      ['Existing matches', 'New matches and joins are closed. Check the match board and its recorded deadlines.'],
      ['First move', 'On a seated match, the opener reveals the secret to draw who plays first. After 6,000 DAA without a reveal, anyone can submit a forfeit in favour of O.'],
      ['Play', 'Each mark is checked by the script: right turn, empty cell, before the play deadline.'],
      ['Finish', 'Three in a row wins. If the player to move stops, the other player takes the match after the deadline.'],
    ],
    payout: 'The winner is paid the game value minus the listed fee. Check the payout before using Claim. A draw returns both amounts, each paying half the fee. After the join window, an unmatched deposit can return to the opener, less the network fee.',
  },
  connect4: {
    hero: 'Drop a disc, connect four. First mover is drawn on chain, and every move is enforced on Kaspa.',
    accent: '#FFD23F',
    how: [
      ['Deposit', 'An eligible table requires the same deposit as the opener, plus 0.1 KAS for moves and the network fee.'],
      ['First move', 'The opener reveals the secret to draw who drops first. Once the window expires without a reveal, anyone can record a win for the second player.'],
      ['Drop discs', 'Each move is a transaction. The script checks the column, gravity and the turn.'],
      ['Four in a row', 'Four in a row wins. If the player to move misses the move window, anyone can end the game for the other player.'],
    ],
    payout: 'The winner receives the remaining game value after the event and network fees. A full board without a winning line splits that amount between both sides. Check the payout transaction.',
  },
  checkers: {
    hero: 'Eight by eight checkers with on-chain first-mover draw, forced captures, multi jumps and kings.',
    accent: '#D9A55B',
    how: [
      ['Deposit', 'An eligible table requires the same deposit as the opener, plus 0.1 KAS for moves and the network fee.'],
      ['First move', 'The opener reveals the secret to draw who moves first. Once the window expires without a reveal, anyone can record a win for the second player.'],
      ['Move', 'Steps and jumps are transactions. A capture must be taken. If a player skips one, anyone can prove it on chain and the other player wins.'],
      ['Finish', 'Taking the last piece, resignation or a timeout can end the game. Either side can offer a draw for the other to accept. The script also checks the move limit.'],
    ],
    payout: 'The winner receives the remaining game value after the event and network fees. A draw splits that amount between both sides. Check the payout transaction.',
  },
  dead_switch: {
    hero: 'Check the holder, heir and deadline on an existing switch. A confirmed check-in resets the clock.',
    accent: '#FF3B30',
    how: [
      ['Switch terms', 'The switch names a holder, an heir and a check-in interval. Its balance covers the check-in fees.'],
      ['Check in', 'Each check-in you sign resets the clock. You can also change the interval or the heir.'],
      ['Silence', 'Once the coin is older than the interval, the node accepts a keyless trigger from anyone.'],
      ['Cancel', 'The holder can request the balance back, less the event fee and network fee, while the coin remains unspent.'],
    ],
    payout: 'After the interval, anyone can submit the payment to the heir. The remaining balance covers the event and network fees. Check the transaction to confirm who received the funds.',
  },
});

// ── Fees ───────────────────────────────────────────────────────────────────────

/** What each contract checks on chain for fee_bps (read from the.sil sources). */
export const CONTRACT_FEE_RULE = Object.freeze({
  price_event: [0, 5000],
  pool_event: [0, 5000],
  guess_cent: [0, 5000],
  guess_pips: [100, 200],
  tic_match: [100, 200],
  connect4: [100, 200],
  checkers: [100, 200],
  dead_switch: [100, 200],
});

/* * the event creator picks the fee once at publish (1% to 2%); house events use 2%. */
export const PUBLISH_FEE_BPS = Object.freeze([100, 200]);
export const HOUSE_FEE_BPS = 200;
export const SITE_FEE_BPS = Object.freeze([HOUSE_FEE_BPS]);

/** The fee this event's creator locked at publish (from the listing), or the house 2%. */
export function eventFeeBps(kindsFee) {
  if (Number.isInteger(kindsFee?.fixed_bps)) return kindsFee.fixed_bps;
  if (Number.isInteger(kindsFee?.min_bps) && kindsFee.min_bps === kindsFee.max_bps) return kindsFee.min_bps;
  return HOUSE_FEE_BPS;
}

/** Games never pick a fee: the only choice is the event fee. */
export function feeChoices(kind, kindsFee) {
  return [eventFeeBps(kindsFee)];
}

export function feeRangeText(kind, kindsFee) {
  return feePercent(eventFeeBps(kindsFee));
}

/** "fee_bps 100 to 200 checked on chain" for the terminal. */
export function contractFeeText(kind) {
  const r = CONTRACT_FEE_RULE[kind];
  if (!r) return '';
  const who = kind === 'dead_switch' ? 'switch' : isPlayGame(kind) ? 'game' : 'entry';
  return `fee_bps checked on chain (${r[0]} to ${r[1]}); the event fee is set once by the event creator at publish and every ${who} pays it to the event fee vault`;
}

// ── Time ───────────────────────────────────────────────────────────────────────

export const TIME_PRESETS = Object.freeze({
  close: [['1 hour', HOUR_DAA], ['6 hours', 6 * HOUR_DAA], ['1 day', DAY_DAA], ['3 days', 3 * DAY_DAA], ['1 week', 7 * DAY_DAA]],
  move: [['10 min', 6000], ['1 hour', HOUR_DAA], ['6 hours', 6 * HOUR_DAA], ['1 day', DAY_DAA]],
  interval: [['1 day', DAY_DAA], ['1 week', 7 * DAY_DAA], ['30 days', 30 * DAY_DAA], ['90 days', 90 * DAY_DAA], ['1 year', 365 * DAY_DAA]],
});

export const TIME_LIMITS = Object.freeze({ close: [36000, 315360000], move: [600, 8640000], interval: [600, 3153600000] });

export function timeKindOf(kind) {
  if (kind === 'dead_switch') return 'interval';
  if (kind === 'connect4' || kind === 'checkers') return 'move';
  return 'close';
}

/** The DAA limits from /games/kinds when listed, else the template rule. */
export function timeLimits(kind, kindsRow) {
  const t = timeKindOf(kind);
  const listed = t === 'interval' ? kindsRow?.limits?.interval_daa : t === 'move' ? kindsRow?.limits?.move_window_daa : null;
  if (Array.isArray(listed) && listed.length === 2 && listed.every(Number.isInteger)) return listed;
  return TIME_LIMITS[t];
}

/** DAA as a short duration: "about 2 h 5 min". */
export function durationText(daa) {
  // One span format for every interval, window and countdown (lib/daa.js spanText).
  return spanText(daa);
}

/** Countdown to a DAA score from the live score: { left, done, text }. */
export function countdown(targetDaa, nowDaa) {
  const t = Number(targetDaa);
  const n = Number(nowDaa);
  if (!Number.isSafeInteger(t) || !Number.isSafeInteger(n) || n <= 0) return { left: null, done: false, text: '' };
  const left = Math.max(0, Math.round(t - n));
  return { left, done: left === 0, text: left === 0 ? 'reached' : durationText(left) };
}

/** Live DAA: the last listed score plus the measured rate since it was read. */
export function liveDaa(base, readAtMs, nowMs = Date.now()) {
  return tickDaa(base, readAtMs, nowMs);
}

// ── Instances ──────────────────────────────────────────────────────────────────

export function allRows(game) {
  if (!game) return [];
  return [
    ...(game.waiting || []).map((r) => ({ ...r, placement: 'waiting' })),
    ...(game.active || []).map((r) => ({ ...r, placement: 'active' })),
    ...(game.finished || []).map((r) => ({ ...r, placement: 'finished' })),
  ];
}

export function findRow(game, covenantId) {
  const id = String(covenantId || '').toLowerCase();
  if (!id) return null;
  const hit = allRows(game).find((r) => String(r.covenant_id || '').toLowerCase() === id);
  if (hit) return hit;
  // A legacy coin stays off the lobby lists but its own page must still open ( pass 4):
  // a funded legacy Nearest cent coin read as NOT IN THE LIVE LIST before this.
  const old = (game?.legacy || []).find((r) => String(r.covenant_id || '').toLowerCase() === id);
  return old ? { ...old, placement: old.legacy_from || 'finished' } : null;
}

const unitText = value => kasText(unitAmount(value)) || 'Unavailable';

/** The headline numbers of one instance, straight from its chain state. */
export function rowStats(kind, row, fresh = true) {
  const st = row?.state || {};
  // A standalone state summary can also describe a local snapshot with no chain identity.
  const value = !row?.covenant_id && GAME_KIND_SET.has(kind)
    ? kasText(row?.current_coin?.value_sompi) || 'Unavailable' : templateBalance(kind, row, fresh);
  const out = [[EVENT_KIND_SET.has(kind) ? 'Event value' : kind === 'dead_switch' ? 'Locked' : 'Game value', value]];
  if (kind === 'price_event') {
    out.push(['Higher side', `${unitText(st.total_h)}, ${safeUint(st.n_h) ?? 'unknown count'}`]);
    out.push(['Lower side', `${unitText(st.total_b)}, ${safeUint(st.n_b) ?? 'unknown count'}`]);
  } else if (kind === 'pool_event') {
    const pools = [0, 1, 2, 3].map(i => unitAmount(st[`p${i}`]));
    const total = pools.includes(null) ? null : pools.reduce((a,b) => a+b, 0n);
    out.push(['In the pools', kasText(total) || 'Unavailable']);
    out.push(['Deposits', String(safeUint(st.n) ?? 'Unavailable')]);
  } else if (kind === 'guess_pips' || row?.kind === 'guess_pips') {
    if (row?.ctor_values?.stake != null) out.push(['Per guess', unitText(row.ctor_values.stake)]);
    out.push(['Pool', unitText(st.pool)]);
    if (Number(st.best_set) === 1) out.push(['Closest so far', `$${(Number(st.best_pips) / 10000).toFixed(4)}`]);
  } else if (kind === 'guess_cent') {
    out.push(['Pool', unitText(st.pool)]);
    if (Number(st.best_set) === 1) out.push(['Closest so far', `$${(Number(st.best_cents) / 100).toFixed(2)}`]);
  } else if (kind === 'tic_match') {
    out.push(['Per player', unitText(st.amount)]);
    out.push(['Marks', String(safeUint(st.moves) ?? 'Unavailable')]);
  } else if (kind === 'connect4' || kind === 'checkers') {
    out.push(['Deposit each', kasText(st.stake) || 'Unavailable']);
    out.push([kind === 'checkers' ? 'Plies' : 'Discs', String(Number(kind === 'checkers' ? st.plies : st.moves) || 0)]);
    if (kind === 'checkers') out.push(['Pieces', `${Number(st.left1 ?? 12)} vs ${Number(st.left2 ?? 12)}`]);
  } else if (kind === 'dead_switch') {
    out.push(['Check-ins', String(Number(st.checkins || 0))]);
    out.push(['Interval', durationText(st.interval)]);
  }
  const f = feePercent(row?.fee_bps ?? st.fee_bps);
  if (f) out.push(['Fee', f]);
  return out;
}

const EVENT_PHASE = ['Open for deposits', 'Closed, waiting for the price', 'Price proposed', 'Final, paying out', 'Refunds open'];
const GUESS_PHASE = ['Open for guesses', 'Closed, waiting for the price', 'Finding the closest guess', 'Paid'];
const PIPS_PHASE = ['Open for guesses', 'Closed, waiting for the price', 'Price proposed', 'Price final, finding the closest guess', 'Paid', 'Refunds open'];

/** One short phase label for a row. */
export function phaseLabel(kind, row) {
  const k = row?.kind || kind;
  const st = row?.state || {};
  const p = Number(st.phase);
  if (k === 'price_event' || k === 'pool_event') return EVENT_PHASE[p] || 'Finished';
  if (k === 'guess_pips') return PIPS_PHASE[p] || 'Finished';
  if (k === 'guess_cent') return GUESS_PHASE[p] || 'Finished';
  if (k === 'dead_switch') return row?.placement === 'finished' ? 'Finished' : 'Armed';
  if (k === 'tic_match' && p === 4) return 'Seated, waiting for reveal';
  if ((k === 'connect4' || k === 'checkers') && p === 3) return 'Seated, waiting for reveal';
  if (ticBelowMinimum(k, row)) return 'Cannot be joined';
  if (row?.placement === 'waiting') return 'Waiting for a player';
  if (row?.placement === 'finished') {
    const w = Number(st.winner);
    return w === 3 ? 'Draw, payout open' : 'Won, payout open';
  }
  return 'In play';
}

/** The next deadline a row is waiting for, from its constructor values: [label, daa] or null. */
export function nextDeadline(kind, row, nowDaa) {
  const cv = row?.ctor_values || {};
  const st = row?.state || {};
  const p = Number(st.phase);
  const pick = (list) => {
    for (const [label, key] of list) {
      const v = Number(cv[key] ?? st[key]);
      if (Number.isSafeInteger(v) && v > 0 && (nowDaa == null || v > nowDaa)) return [label, v];
    }
    return null;
  };
  if (kind === 'price_event' || kind === 'pool_event') {
    if (p === 0) return pick([['Deposits close', 'close_daa'], ['Refunds open', 'refund_daa']]);
    if (p <= 2) return pick([['Result final', 'finalize_daa'], ['Refunds open', 'refund_daa']]);
    return null;
  }
  if (row?.kind === 'guess_pips' || kind === 'guess_pips') {
    if (p === 0) return pick([['Guesses close', 'close_daa'], ['Refunds open', 'refund_daa']]);
    if (p === 1) return pick([['Price round opens', 'attest_daa'], ['Refunds open', 'refund_daa']]);
    if (p === 2) return pick([['Result final', 'finalize_daa'], ['Refunds open', 'refund_daa']]);
    if (p === 3) return pick([['Pays out', 'pay_daa']]);
    return null;
  }
  if (kind === 'guess_cent') {
    if (p === 0) return pick([['Guesses close', 'close_daa']]);
    if (p === 1) return pick([['Price round opens', 'attest_daa']]);
    if (p === 2) return pick([['Pays out', 'finalize_daa']]);
    return null;
  }
  if (kind === 'tic_match') {
    if (p === 0) return pick([['Join window ends', 'join_deadline']]);
    if (p === 1) return pick([['Play deadline', 'play_deadline']]);
  }
  if (kind === 'connect4' || kind === 'checkers') {
    return pick([['Move window ends', 'move_deadline'], ['Move window ends', 'deadline'], ['Reveal window ends', 'reveal_deadline']]);
  }
  if (kind === 'dead_switch') {
    // The coin's own block DAA score (coin_daa, read from the node) plus the check-in interval.
    const base = Number(row?.coin_daa);
    const iv = Number(st.interval);
    return base > 0 && iv > 0 && Number.isSafeInteger(base) && Number.isSafeInteger(iv) && Number.isSafeInteger(base + iv) && row?.placement !== 'finished' ? ['Heir can be paid from', base + iv] : null;
  }
  return null;
}

/* * The signed price rounds as [ts, usd] sorted by time, newest last. Only verified rounds. */
export function koraclePoints(body, limit = 240) {
  const list = Array.isArray(body?.rounds) ? body.rounds : [];
  const pts = list
    .filter((r) => r && r.verified !== false && Number.isFinite(Number(r.ts)) && usdOfE8(r.price_e8) > 0)
    .map((r) => [Number(r.ts), usdOfE8(r.price_e8), Number(r.round)])
    .sort((a, b) => a[0] - b[0]);
  return pts.slice(-limit);
}

/** Where a price lands among pool_event's three lines: 0..3. */
export function rangeOf(usd, lines) {
  const [a, b, c] = lines.map(Number);
  if (usd < a) return 0;
  if (usd < b) return 1;
  if (usd < c) return 2;
  return 3;
}

/** Pool sizes for the bar chart (sompi), in range order. */
export function poolSizes(row) {
  const st = row?.state || {};
  return [0, 1, 2, 3].map((i) => unitAmount(st[`p${i}`]));
}

/** The four range labels from three USD lines. */
export function rangeLabels(lines) {
  const [a, b, c] = lines.map(chartPrice);
  return [`below ${a}`, `${a} to ${b}`, `${b} to ${c}`, `${c} or more`];
}

// The chart uses numbers for coordinates. Reject values that lose a price step.
export function usdOfE8(e8) {
  if (!/^\d{1,20}$/.test(String(e8)) || !['number', 'string', 'bigint'].includes(typeof e8)) return null;
  const n = Number(e8);
  const usd = n / 1e8;
  return Number.isSafeInteger(n) && BigInt(usd.toFixed(8).replace('.', '')) === BigInt(n) ? usd : null;
}

export function chartPrice(value) {
  return '$' + Number(value).toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
}

// ── Create flow ────────────────────────────────────────────────────────────────

export function createSteps(kind) {
  const steps = [['setup', kind === 'dead_switch' ? 'Heir and amount' : EVENT_KIND_SET.has(kind) ? 'The question' : 'Deposit']];
  steps.push(['time', kind === 'dead_switch' ? 'Check-in interval' : GAME_KIND_SET.has(kind) ? 'Move window' : kind === 'tic_match' ? 'Join window' : 'Close time']);
  steps.push(['review', 'Review and sign']);
  return steps;
}

/** Defaults for the guided form. */
export function defaultForm(kind) {
  return {
    feePercent: '2',
    lineUsd: '0.03',
    p1Usd: '0.02',
    p2Usd: '0.03',
    p3Usd: '0.05',
    amountKas: kind === 'dead_switch' ? '25' : GAME_KIND_SET.has(kind) ? '10' : '1',
    stakeKas: '5',
    initPoolKas: '0.2',
    closeInDaa: String(kind === 'dead_switch' ? 30 * DAY_DAA : GAME_KIND_SET.has(kind) ? HOUR_DAA : DAY_DAA),
    heirPk: '',
  };
}

/** Minimum amount in sompi a creator funds, from /games/kinds when listed. */
export function minAmountSompi(kind, kindsRow) {
  if (kind === 'dead_switch') return Number(kindsRow?.limits?.min_deposit_sompi) || 2010000000;
  if (kind === 'connect4' || kind === 'checkers') return Number(kindsRow?.limits?.min_stake_sompi) || 1000000000;
  if (kind === 'tic_match') return TIC_MIN_SOMPI;
  return 0;
}

/** tic_match listed(): amount >= 100 and <= 10000000 units of 0.01 KAS, checked by every entry. */
export const TIC_MIN_SOMPI = 100000000;
export const TIC_MAX_SOMPI = 10000000 * 1000000;
export const MAX_GAME_SOMPI = 100000000000000; // 1,000,000 KAS (connect4, checkers, dead_switch)
export const GUESS_SEED_MIN_SOMPI = 1000000; // 0.01 KAS
export const GUESS_PIPS_GAS_SOMPI = 20000000; // 0.2 KAS step reserve
// KIP-9 storage mass: pay() keeps the two percent fee as its own covenant coin (4 x 10^12 / value). With
// one guess the pool is the seed plus that guess; at 5 KAS the fee coin is 0.1 KAS and the pay
// weighs about 394,000 (limit 500,000). Below 4 KAS it cannot be sent at all.
export const GUESS_PAY_POOL_MIN_SOMPI = 500000000; // 5 KAS
export const GUESS_PAY_POOL_TEXT = `The starting pool plus one guess must be at least ${kasText(GUESS_PAY_POOL_MIN_SOMPI)} to cover the payout and its separate fee coin.`;

/** True for a tic tac toe coin opened below the script minimum: every entry refuses it. */
export function ticBelowMinimum(kind, row) {
  return kind === 'tic_match' && row?.state?.amount != null && Number(row.state.amount) * 1000000 < TIC_MIN_SOMPI;
}

/** The hero's Live and Finished counts. A coin the script refuses (tic tac toe below its minimum) is stuck, not live. */
export function heroCounts(kind, rows) {
  const list = Array.isArray(rows) ? rows : [];
  return {
    live: list.filter((r) => r.placement !== 'finished' && !ticBelowMinimum(kind, r)).length,
    finished: list.filter((r) => r.placement === 'finished').length,
  };
}

/** What a second player puts in to join a waiting game, read from the coin. */
export function joinOffer(kind, row) {
  const st = row?.state || {};
  if (legacyBoard(kind, row) || row?.current_coin?.unspent === false) return null;
  if (kind === 'tic_match') {
    const one = Number(st.amount || 0) * 1000000;
    return { stake: one, extra: 0, total: one, text: `${kasText(one)} as one exact coin, the same as the opener`, fee: 'plus the network fee from a second coin' };
  }
  if (kind === 'connect4' || kind === 'checkers') {
    const stake = safeUint(st.stake);
    // covex_games::build_action charges a fixed GAS reserve, even if the
    // listed coin value differs. The wallet quotes the network fee separately.
    const gas = 10_000_000;
    if (!stake || !Number.isSafeInteger(stake + gas)) return null;
    return { stake, extra: gas, total: stake + gas, text: `${kasText(stake)} deposit, the same as the opener`, fee: `plus ${kasText(gas)} for moves. The network fee is separate` };
  }
  return null;
}

/** A step's own check, before the server builds anything. Returns '' when the step is fine. */
export function stepError(kind, step, form, { kindsRow } = {}) {
  if (step === 'setup') {
    if (kind === 'price_event') {
      const n = Number(form.lineUsd);
      if (!/^\d{1,6}(\.\d{1,8})?$/.test(String(form.lineUsd || '').trim()) || !(n > 0)) return 'The line is a USD price such as 0.03.';
    }
    if (kind === 'pool_event') {
      const v = [form.p1Usd, form.p2Usd, form.p3Usd].map((x) => String(x || '').trim());
      if (v.some((x) => !/^\d{1,6}(\.\d{1,8})?$/.test(x) || !(Number(x) > 0))) return 'Each price is a USD price such as 0.03.';
      const n = v.map(Number);
      if (!(n[0] < n[1] && n[1] < n[2])) return 'The three prices must go up: lowest first.';
    }
    if (kind === 'guess_pips') {
      const st = String(form.stakeKas ?? '').trim();
      if (!/^\d{1,9}(\.\d{1,8})?$/.test(st)) return 'The deposit per guess is 1 to 100,000 KAS, in steps of 0.01.';
      const [sw, sf = ''] = st.split('.');
      const sSompi = Number(BigInt(sw) * 100000000n + BigInt((sf + '00000000').slice(0, 8)));
      if (sSompi % 1000000 !== 0) return 'The deposit per guess is KAS in steps of 0.01.';
      if (sSompi < GUESS_STAKE_MIN_SOMPI || sSompi > GUESS_STAKE_MAX_SOMPI) return 'The deposit per guess is 1 to 100,000 KAS.';
      const pt = String(form.initPoolKas ?? '').trim();
      if (!/^\d{1,9}(\.\d{1,8})?$/.test(pt)) return 'The starting pool is 0.01 to 100,000 KAS, in steps of 0.01.';
      const [pw, pf = ''] = pt.split('.');
      const pSompi = Number(BigInt(pw) * 100000000n + BigInt((pf + '00000000').slice(0, 8)));
      if (pSompi % 1000000 !== 0) return 'The starting pool is KAS in steps of 0.01.';
      if (pSompi < GUESS_SEED_MIN_SOMPI || pSompi > GUESS_STAKE_MAX_SOMPI) return 'The starting pool is 0.01 to 100,000 KAS.';
      if (sSompi + pSompi < GUESS_PAY_POOL_MIN_SOMPI) return GUESS_PAY_POOL_TEXT;
    }
    if (kind === 'tic_match' || GAME_KIND_SET.has(kind)) {
      const t = String(form.amountKas || '').trim();
      if (!/^\d{1,9}(\.\d{1,8})?$/.test(t)) return 'The amount is KAS, such as 10.';
      const [w, f = ''] = t.split('.');
      const s = Number(BigInt(w) * 100000000n + BigInt((f + '00000000').slice(0, 8)));
      const min = minAmountSompi(kind, kindsRow);
      const max = kind === 'tic_match' ? TIC_MAX_SOMPI : (Number(kindsRow?.limits?.max_stake_sompi || kindsRow?.limits?.max_deposit_sompi) || MAX_GAME_SOMPI);
      if (kind === 'tic_match' && s % 1000000 !== 0) return 'The amount is KAS in steps of 0.01.';
      if (s < min) return `The smallest amount is ${kasText(min)}.`;
      if (s > max) return `The largest amount is ${kasText(max)}.`;
    }
    if (kind === 'dead_switch' && !String(form.heirPk || '').trim()) return 'Name an heir: a Kaspa address or an x only key.';
  }
  if (step === 'time') {
    const [lo, hi] = timeLimits(kind, kindsRow);
    const n = Number(form.closeInDaa);
    if (!Number.isInteger(n) || n < lo || n > hi) return `Pick ${lo.toLocaleString('en-US')} to ${hi.toLocaleString('en-US')} DAA (${durationText(lo)} to ${durationText(hi)}).`;
  }
  if (step === 'fee') {
    const bps = Math.round(Number(form.feePercent) * 100);
    if (!feeChoices(kind, kindsRow?.fee).includes(bps)) return `The fee is ${feeRangeText(kind, kindsRow?.fee)}.`;
  }
  return '';
}

/** The generic createBody form keys for the guided form (moveWindowDaa and intervalDaa share closeInDaa). */
export function createFormFor(kind, form) {
  const out = { ...form };
  if (kind === 'connect4' || kind === 'checkers') out.moveWindowDaa = Number(form.closeInDaa);
  if (kind === 'dead_switch') out.intervalDaa = Number(form.closeInDaa);
  return out;
}

/** The value the creator's wallet funds for a create, as text, before the server builds it. */
export function fundText(kind, form, kindsRow) {
  const invalid = 'Enter an exact KAS amount.';
  const amount = kasToSompi(form.amountKas);
  if (kind === 'connect4' || kind === 'checkers') {
    const gas = uint64(kindsRow?.limits?.gas_sompi ?? 10000000);
    if (!amount || gas === null || uint64(BigInt(amount) + gas) === null) return invalid;
    return `${kasText(BigInt(amount) + gas)} (deposit plus ${kasText(gas)} for move fees)`;
  }
  if (kind === 'dead_switch' || kind === 'tic_match') return amount ? kasText(amount) : invalid;
  if (kind === 'guess_pips') {
    const seed = kasToSompi(form.initPoolKas ?? '0.2');
    if (!seed) return invalid;
    return `${kasText(BigInt(seed) + BigInt(GUESS_PIPS_GAS_SOMPI))} (${kasText(seed)} starting pool + 0.2 KAS step reserve)`;
  }
  if (kind === 'guess_cent') return '0.2 KAS starting pool';
  return '1 KAS opening coin (it pays the keeper network fees)';
}


// 2026-11-30: a price event is named by its settle day, not by the kind.
// resolve_ts is a constructor constant (unix seconds, UTC), so the KAS Jan 1, 2027
// event reads "KAS price on Jan 1, 2027". Other kinds keep the kind title.
const TITLE_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function priceDayTitle(row) {
  const ts = Number(row?.ctor_values?.resolve_ts);
  if (!Number.isSafeInteger(ts) || ts <= 0) return '';
  const d = new Date(ts * 1000);
  return `KAS price on ${TITLE_MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}
export function eventTitle(kind, row, game) {
  const fallback = game?.title || '';
  if (kind !== 'price_event') return fallback;
  if (row) return priceDayTitle(row) || fallback;
  const live = [...(game?.active || []), ...(game?.waiting || [])];
  const titles = [...new Set(live.map(priceDayTitle).filter(Boolean))];
  return live.length > 0 && titles.length === 1 && live.every((r) => priceDayTitle(r)) ? titles[0] : fallback;
}
