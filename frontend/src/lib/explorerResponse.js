// Pure helper for the covenant explorer's data layer. Kept dependency-free so the
// honesty-critical response interpretation is unit-testable in isolation (no React, no wasm).

// Interpret a /api/covenants response honestly. The backend returns HTTP 200 with
// {"total":0,"covenants":[],"error":"..."} when a DB query fails, so an empty covenants
// array is AMBIGUOUS: it can mean "no covenants" OR "the query errored". Rendering an error
// body as an empty list fabricates a "no covenants yet" state and hides a real backend
// failure (a honesty-gate violation). This makes the distinction explicit and testable.
//
// Returns { error, covenants, total } where error is a user-facing string or null.
export function readCovenantsResponse(data) {
  if (data && typeof data.error === 'string' && data.error.trim()) {
    return { error: 'Could not load covenants. Please try again.', covenants: [], total: 0 };
  }
  const covenants = Array.isArray(data && data.covenants) ? data.covenants : [];
  const rawTotal = data && data.total != null ? Number(data.total) : NaN;
  const total = Number.isFinite(rawTotal) ? rawTotal : covenants.length;
  return { error: null, covenants, total };
}

// Read the GLOBAL, network-scoped aggregates for the hero snapshot card.
// Deliberately ignores data.total: that field is the FILTERED row count for the
// caller's query, while data.stats is computed network-wide (active covenants
// only) by the backend's covenant_stats aggregate and is therefore independent
// of category, q, include_raw, sort and paging. The snapshot card must never
// move when a user filters.
//
// CONTRACT: "no stats block in this response" and "stats present" are distinct.
// stats rides along only on the first page (offset 0), so a missing stats block
// gives back prev unchanged: with a real prior payload that preserves the last real
// values; with no prior payload (prev = null, the default) it gives back null, and
// the card renders its honest unknown state. It must NEVER return fabricated
// zeros for figures the backend has not sent: unknown is not 0, but a true 0
// delivered by a real payload passes through, because a zero is a fact.
// Non-finite fields inside a present stats block fall back per-field to prev
// (or to null with no prior payload), never to 0, so a transient bad payload
// cannot blank the card or fake a figure.
export function readSnapshotStats(data, prev = null) {
  const s = data && data.stats;
  if (!s || typeof s !== 'object') return prev;
  const p = prev || {};
  const pick = (raw, fallback) => {
    if (raw == null) return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  };
  // The network-wide total reported by the public third-party covenant index, riding along
  // from the backend's external cross-check as an OBJECT ({covenants, source, ...}) or null.
  // DELIBERATELY never merged with our own counts: when the block is absent the value stays
  // null (or the previous third-party reading) and the hero renders N/A. Falling back to our
  // indexed subset here would silently swap the number's source, which is the one lie the
  // labelling rules exist to prevent.
  const nc = s.network_covenants;
  const ncIsBlock = nc != null && typeof nc === 'object';
  const ncCount = ncIsBlock ? Number(nc.covenants) : NaN;
  return {
    total: pick(s.total, p.total ?? null),
    // Every indexed covenant on the network. `total` is the default-view subset (used in the
    // list header); `indexed` is the platform headline the hero card shows. Falls back to total
    // so a backend that predates the field still renders a real number; with neither field nor
    // a prior payload it stays null (rendered as the unknown state, never as zero).
    indexed: pick(s.indexed, pick(s.total, p.indexed ?? p.total ?? null)),
    paidCount: pick(s.paid, p.paidCount ?? null),
    totalTVL: pick(s.tvl_kas, p.totalTVL ?? null),
    // Chain-verified live KAS (liveness.verified_balance_kas). Headline figure.
    // Deploy-time tvl_kas stays as totalTVL for the secondary caption.
    liveVerifiedKas: pick(s.verified_balance_kas ?? s.live_verified_kas, p.liveVerifiedKas ?? null),
    unverifiedCovenants: pick(s.unverified_covenants ?? s.balance_unverified, p.unverifiedCovenants ?? null),
    // OUR chain-verified figure: covenants the balance refresher confirmed are holding funds
    // on-chain right now (backend covenant_stats.verified_funded). Sits on the card next to
    // the third-party network total, and the two must never stand in for each other: this one
    // is verified by Covex, that one is reported by the third party.
    verifiedFunded: pick(s.verified_funded, p.verifiedFunded ?? null),
    networkTotal: Number.isFinite(ncCount) ? ncCount : (p.networkTotal ?? null),
    networkTotalSource:
      ncIsBlock && typeof nc.source === 'string' && nc.source
        ? nc.source
        : (p.networkTotalSource ?? null),
  };
}

// The homepage hero reads the local index. The integer keys are exact sompi.
// When those keys are absent, the same three facts are the balance refresher's
// own columns: indexed rows, locks it has checked and found holding KAS, and
// the sum of those checked balances. Deploy-time tvl_kas and the third-party
// network_covenants block are never a substitute.
function readCount(stats, key) {
  const raw = stats[key];
  if (typeof raw === 'number' && Number.isSafeInteger(raw)) return raw;
  if (typeof raw === 'string' && /^-?\d+$/.test(raw)) {
    const n = Number(raw);
    if (Number.isSafeInteger(n)) return n;
  }
  return null;
}

function readSompi(stats, key) {
  const raw = stats[key];
  if (typeof raw === 'string' && /^-?\d+$/.test(raw)) return raw;
  if (typeof raw === 'number' && Number.isSafeInteger(raw)) return String(raw);
  return null;
}

// Cent-rounded KAS, the shape verified_balance_kas already has, back to sompi.
// Half a cent rounds away from zero. A value that cannot be a safe cent count
// stays unknown instead of being rounded through a float a second time.
function kasCentsToSompi(kas) {
  if (typeof kas !== 'number' || !Number.isFinite(kas)) return null;
  const neg = kas < 0;
  const cents = Math.round((Math.abs(kas) + Number.EPSILON) * 100);
  if (!Number.isSafeInteger(cents)) return null;
  const sompi = BigInt(cents) * 1000000n;
  return neg ? `-${sompi.toString()}` : sompi.toString();
}

export function heroFigures(stats) {
  if (!stats || typeof stats !== 'object') return null;
  const indexed_count = readCount(stats, 'indexed_count');
  const holding_count = readCount(stats, 'holding_count');
  const holding_sompi = readSompi(stats, 'holding_sompi');
  if (indexed_count != null && holding_count != null && holding_sompi != null) {
    return {
      indexed_count,
      holding_count,
      holding_sompi,
      deploy_amount_sompi: readSompi(stats, 'deploy_amount_sompi'),
      unchecked_count: readCount(stats, 'unchecked_count'),
    };
  }
  const localIndexed = readCount(stats, 'indexed');
  const localHolding = readCount(stats, 'verified_funded');
  const localSompi = kasCentsToSompi(stats.verified_balance_kas);
  if (localIndexed == null || localHolding == null || localSompi == null) return null;
  return {
    indexed_count: localIndexed,
    holding_count: localHolding,
    holding_sompi: localSompi,
    deploy_amount_sompi: null,
    unchecked_count: readCount(stats, 'unverified'),
  };
}

// One conversion from the sompi integer to a KAS string. Integer division,
// so a sum past 2^53 sompi is not rounded through a JS number first.
export function holdingKas(sompi) {
  if (sompi == null) return null;
  let value;
  try {
    value = BigInt(sompi);
  } catch {
    return null;
  }
  const neg = value < 0n;
  const abs = neg ? -value : value;
  const whole = abs / 100000000n;
  const frac = (abs % 100000000n).toString().padStart(8, '0').replace(/0+$/, '');
  const text = frac ? `${whole.toString()}.${frac}` : whole.toString();
  return neg ? `-${text}` : text;
}

// The hero shows kas cents. A longer fraction wraps into the KAS label.
// Rounding stays in integer sompi: half a cent rounds away from zero, and
// 100 cents carries onto the whole coin. holdingKas keeps the full fraction.
export function formatHoldingKas(sompi) {
  if (sompi == null) return null;
  let value;
  try {
    value = BigInt(sompi);
  } catch {
    return null;
  }
  const neg = value < 0n;
  const abs = neg ? -value : value;
  let whole = abs / 100000000n;
  const frac = abs % 100000000n;
  let cents = (frac + 500000n) / 1000000n;
  if (cents >= 100n) {
    whole += 1n;
    cents = 0n;
  }
  const withCommas = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const text = cents === 0n ? withCommas : `${withCommas}.${cents.toString().padStart(2, '0')}`;
  return neg ? `-${text}` : text;
}

// Homepage LIVE STATS needs a short locked figure so the number and the KAS
// unit can sit on two lines. Millions and billions round to one decimal in
// integer sompi. Smaller amounts keep formatHoldingKas.
export function formatHoldingKasShort(sompi) {
  if (sompi == null) return null;
  let value;
  try {
    value = BigInt(sompi);
  } catch {
    return null;
  }
  const neg = value < 0n ? '-' : '';
  const abs = value < 0n ? -value : value;
  const whole = abs / 100000000n;
  const oneDecimal = (divisor) => {
    const tenth = divisor / 10n;
    const tenths = (whole + tenth / 2n) / tenth;
    const i = tenths / 10n;
    const f = tenths % 10n;
    return f === 0n ? i.toString() : `${i}.${f}`;
  };
  if (whole >= 1000000000n) return `${neg}${oneDecimal(1000000000n)}B`;
  if (whole >= 1000000n) {
    const tenths = (whole + 50000n) / 100000n;
    if (tenths >= 10000n) return `${neg}1B`;
    const i = tenths / 10n;
    const f = tenths % 10n;
    return `${neg}${f === 0n ? i.toString() : `${i}.${f}`}M`;
  }
  return formatHoldingKas(sompi);
}
