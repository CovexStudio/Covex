/*
 * paidStatus.js - the ONE reading of the tier-status contract.
 *
 * GET /api/paid-status?address=&network= always answers HTTP 200 with:
 *   highest_tier    string|null  "BUILDER" | "PRO" | "MAX" while in force, else null
 *   status          "active" | "lapsed" | "free" | "unavailable"
 *   paid_at         int|null     unix seconds of the payment that set the tier
 *   expires_at      int|null     unix seconds, absolute
 *   expires_at_iso  string|null  the same instant as RFC3339 UTC, ready to render
 *   expires_in_secs int|null     seconds remaining, 0 when lapsed, null when free
 *   lapsed_tier     string|null  non-null ONLY when status == "lapsed"
 *   validity_secs   int          how long a payment buys, in seconds
 *   error           string       present ONLY when status == "unavailable"
 * POST /api/auth-session carries tier_status and tier_expires_at on its success path.
 *
 * WHY THIS FILE EXISTS. Before it, both consuming surfaces read only highest_tier and
 * substituted the literal FREE on every other answer, including a network error. That
 * made three different facts look identical to a customer: a tier that had lapsed, a
 * wallet that never paid, and a backend that could not answer at all. A customer whose
 * tier had ended saw exactly what a customer looking at an outage saw, which is the one
 * thing a paid surface may never do.
 *
 * TWO RULES THIS MODULE ENFORCES.
 *
 * 1. `status` is the only field that separates the three null-tier cases, so it is read
 *    first and a body without a recognised one is graded `unavailable`, never `free`.
 *    A missing field means the answer did not arrive; it is not an answer.
 *
 * 2. `unknown` is a CLIENT-SIDE state and is not one of the backend's four. It means
 *    nothing has been asked yet (no wallet connected, first paint before the fetch
 *    resolves). Surfaces render nothing for it. It exists so "not asked" can never be
 *    silently promoted into "asked and the answer was free".
 *
 * NO DURATION IS WRITTEN IN THIS FILE, on purpose. The window length is served as
 * `validity_secs` and rendered from that number. A literal here would be a second copy
 * of a backend constant, free to drift, and drift between what a customer is told and
 * what the server enforces is the whole defect this module exists to close.
 *
 * Pure functions only, no React and no fetch, so every branch is testable with a
 * literal object. See __tests__/tierValidityDisclosure.test.jsx.
 */

export const TIER_STATE_ACTIVE = 'active';
export const TIER_STATE_LAPSED = 'lapsed';
export const TIER_STATE_FREE = 'free';
export const TIER_STATE_UNAVAILABLE = 'unavailable';
// Client-side only. Not a value the backend can send.
export const TIER_STATE_UNKNOWN = 'unknown';

const BACKEND_STATES = [
  TIER_STATE_ACTIVE,
  TIER_STATE_LAPSED,
  TIER_STATE_FREE,
  TIER_STATE_UNAVAILABLE,
];

const EMPTY_VIEW = {
  state: TIER_STATE_UNKNOWN,
  tier: null,
  lapsedTier: null,
  expiresAtIso: null,
  expiresInSecs: null,
  validitySecs: null,
  error: null,
};

function positiveInt(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

function nonNegativeInt(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/**
 * Turn a raw /api/paid-status body (or an /api/auth-session success body, which carries
 * the same facts under tier_status) into the view every surface renders from.
 *
 * Anything that is not a recognised backend status becomes `unavailable`: null, a
 * rejected fetch's substitute, a body from an older build with no `status` field, or a
 * misspelled value. The one case that is NOT unavailable is a caller who has not asked
 * yet, which is `unknown` and renders as nothing.
 */
export function readTierStatus(raw) {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_VIEW };

  const reportedRaw = typeof raw.status === 'string' ? raw.status : raw.tier_status;
  const reported = typeof reportedRaw === 'string' ? reportedRaw.trim().toLowerCase() : '';
  const state = BACKEND_STATES.includes(reported) ? reported : TIER_STATE_UNAVAILABLE;

  const tierText = typeof raw.highest_tier === 'string' ? raw.highest_tier.toUpperCase() : null;
  const lapsedText = typeof raw.lapsed_tier === 'string' ? raw.lapsed_tier.toUpperCase() : null;

  return {
    state,
    // A tier name is only meaningful while the tier is in force. Every other state
    // reports null, exactly as the backend does.
    tier: state === TIER_STATE_ACTIVE && tierText && tierText !== 'FREE' ? tierText : null,
    lapsedTier: state === TIER_STATE_LAPSED ? lapsedText : null,
    expiresAtIso:
      (state === TIER_STATE_ACTIVE || state === TIER_STATE_LAPSED) &&
      typeof raw.expires_at_iso === 'string'
        ? raw.expires_at_iso
        : null,
    expiresInSecs:
      state === TIER_STATE_ACTIVE || state === TIER_STATE_LAPSED
        ? nonNegativeInt(raw.expires_in_secs)
        : null,
    validitySecs: positiveInt(raw.validity_secs),
    error: state === TIER_STATE_UNAVAILABLE && typeof raw.error === 'string' ? raw.error : null,
  };
}

// A displayable period is insufficient evidence for opening checkout. A
// wallet-less GET deliberately returns the public period in a missing-address
// response. Never treat that response as a connected wallet's status.
export function eligiblePaidStatus(raw, address) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
      !Number.isSafeInteger(raw.validity_secs) || raw.validity_secs <= 0 ||
      ['ok','success','available'].some(key=>key in raw && raw[key] !== true) ||
      ('stale' in raw && raw.stale !== false) || raw.unavailable_reason != null ||
      ('tier_status' in raw && raw.tier_status !== raw.status)) return false;

  const connected = address != null && address !== '';
  if (connected) {
    if (typeof address !== 'string' || raw.address !== address || raw.network !== 'mainnet') return false;
  } else if ((raw.address != null && raw.address !== '') ||
             (raw.network != null && raw.network !== 'mainnet')) return false;

  const publicPeriod = !connected && raw.status === TIER_STATE_UNAVAILABLE &&
    raw.error === 'missing address parameter';
  if (!publicPeriod && raw.error != null) return false;
  const renewal = raw.renewal;
  if (renewal != null && (typeof renewal !== 'object' || Array.isArray(renewal) ||
      !['due','not_due'].includes(renewal.prompt))) return false;
  if (publicPeriod || raw.status === TIER_STATE_FREE) {
    return raw.highest_tier == null && raw.lapsed_tier == null && raw.paid_at == null &&
      raw.expires_at == null && raw.expires_in_secs == null && raw.expires_at_iso == null &&
      (renewal == null || (renewal.prompt === 'not_due' && renewal.tier == null &&
        renewal.ends_at == null && renewal.ends_at_iso == null));
  }

  const active = raw.status === TIER_STATE_ACTIVE;
  if (!connected || (!active && raw.status !== TIER_STATE_LAPSED)) return false;
  const tier = active ? raw.highest_tier : raw.lapsed_tier;
  const end = raw.expires_at;
  const now = Math.floor(Date.now()/1000);
  if (!['BUILDER','PRO','MAX'].includes(tier) || (active ? raw.lapsed_tier : raw.highest_tier) != null ||
      !Number.isSafeInteger(raw.paid_at) || raw.paid_at <= 0 || raw.paid_at > now ||
      !Number.isSafeInteger(end) || end <= raw.paid_at || (end > now) !== active ||
      !Number.isSafeInteger(raw.expires_in_secs) || raw.expires_in_secs < 0 ||
      (raw.expires_in_secs > 0) !== active) return false;
  const matchesEnd = iso => iso == null || (typeof iso === 'string' && Date.parse(iso) === end*1000);
  if (!matchesEnd(raw.expires_at_iso)) return false;
  if (renewal == null) return true;
  if (!matchesEnd(renewal.ends_at_iso) || (renewal.ends_at != null && renewal.ends_at !== end)) return false;
  return renewal.prompt === 'due'
    ? renewal.tier === tier && renewal.ends_at === end
    : renewal.tier == null;
}

/**
 * What the wallet is entitled to RIGHT NOW, for gating placement. Fails
 * closed to FREE on every state but `active`, which is the
 * behaviour both surfaces already had. The difference is that failing closed is now
 * only an entitlement decision; what the customer is TOLD comes from readTierStatus,
 * so a lapse and an outage stop looking the same.
 */
export function entitledTier(raw) {
  const view = readTierStatus(raw);
  return view.state === TIER_STATE_ACTIVE && view.tier ? view.tier : 'FREE';
}

/**
 * Render `validity_secs` as the span a payment buys. Returns null when the backend did
 * not supply a usable number, so a caller can choose wording that states no figure it
 * cannot source, rather than inventing one.
 */
export function formatValiditySpan(secs) {
  const n = positiveInt(secs);
  if (n === null) return null;
  if (n % 86400 === 0) {
    const days = n / 86400;
    return days === 1 ? '1 day' : `${days} days`;
  }
  if (n % 3600 === 0) {
    const hours = n / 3600;
    return hours === 1 ? '1 hour' : `${hours} hours`;
  }
  return `${n} seconds`;
}

/**
 * The short header mark for a tier that is in force. The day is the date half of
 * the instant /api/paid-status already returned. A missing instant, a lapsed
 * tier, a free wallet, or an outage renders nothing, so the header never invents
 * a date and never grades a wallet the server did not grade.
 */
export function headerTierMark(raw) {
  const view = readTierStatus(raw);
  if (view.state !== TIER_STATE_ACTIVE || !view.tier || typeof view.expiresAtIso !== 'string') return null;
  const day = view.expiresAtIso.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  return {
    tier: view.tier,
    day,
    label: `${view.tier} until ${day}`,
    token: `${view.tier}-until-${day}`,
  };
}

/**
 * Render `expires_at_iso` for a reader. The backend already resolved the instant to
 * RFC3339 UTC, so this only reshapes the text it sent. No date arithmetic happens here,
 * and no local timezone is applied: the label always says UTC so two people comparing
 * screens are reading the same instant.
 */
export function formatUtcInstant(iso) {
  if (typeof iso !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso.trim());
  return m ? `${m[1]} ${m[2]} UTC` : null;
}

/**
 * Render `expires_in_secs` as time left. Deliberately coarse: an exact countdown on a
 * value the page fetched some seconds ago would be more precise than it is true.
 */
export function formatRemainingSpan(secs) {
  const n = nonNegativeInt(secs);
  if (n === null) return null;
  if (n === 0) return 'no time left';
  const days = Math.floor(n / 86400);
  if (days >= 1) return days === 1 ? '1 day left' : `${days} days left`;
  const hours = Math.floor(n / 3600);
  if (hours >= 1) return hours === 1 ? '1 hour left' : `${hours} hours left`;
  const minutes = Math.max(1, Math.floor(n / 60));
  return minutes === 1 ? '1 minute left' : `${minutes} minutes left`;
}

export const RENEWAL_DUE = 'due';
export const RENEWAL_NOT_DUE = 'not_due';
// Client-side only: the body carried no renewal object, or carried null. Nothing was asked.
export const RENEWAL_UNKNOWN = 'unknown';

const EMPTY_RENEWAL = {
  state: RENEWAL_UNKNOWN,
  promptEnabled: null,
  reason: null,
  tier: null,
  endsAtIso: null,
  leadSecs: null,
};

/**
 * Read the `renewal` object off a /api/paid-status body: whether this wallet should be
 * ASKED to renew. Asking is the whole of it. Nothing on Covex charges anyone; a renewal is a
 * prompt the person answers in their own wallet.
 *
 *   prompt_enabled  bool     the customer's setting; ON unless they turned it off
 *   prompt          "due" | "not_due"
 *   reason          "turned_off" | "no_paid_tier" | "not_yet" | null
 *   tier            the tier the question is about, when due
 *   ends_at_iso     RFC3339 UTC of the window end, when due or not yet
 *   lead_secs       how far ahead of the end the prompt becomes due
 *
 * A missing or null object is `unknown`, never `not_due`: an older backend that does not
 * send the field has not said "do not ask", it has said nothing. And a surface renders the
 * prompt ONLY for `due`, so the fail-closed direction is silence, which costs the customer
 * a reminder and never a charge.
 */
export function readRenewal(raw) {
  const r = raw && typeof raw === 'object' ? raw.renewal : null;
  if (!r || typeof r !== 'object') return { ...EMPTY_RENEWAL };
  const prompt = typeof r.prompt === 'string' ? r.prompt.trim().toLowerCase() : '';
  const state = prompt === RENEWAL_DUE ? RENEWAL_DUE : prompt === RENEWAL_NOT_DUE ? RENEWAL_NOT_DUE : RENEWAL_UNKNOWN;
  if (state === RENEWAL_UNKNOWN) return { ...EMPTY_RENEWAL };
  return {
    state,
    promptEnabled: typeof r.prompt_enabled === 'boolean' ? r.prompt_enabled : null,
    reason: state === RENEWAL_NOT_DUE && typeof r.reason === 'string' ? r.reason : null,
    tier: state === RENEWAL_DUE && typeof r.tier === 'string' ? r.tier.toUpperCase() : null,
    endsAtIso: typeof r.ends_at_iso === 'string' ? r.ends_at_iso : null,
    leadSecs: positiveInt(r.lead_secs),
  };
}

/**
 * The body a surface should store when its own fetch could not produce an answer: a
 * rejected promise, a non-2xx response, or a wallet-less page that still needs the
 * validity figure. It is shaped like the backend's own unavailable body so every
 * consumer takes the same branch.
 */
export function tierStatusUnreachable(reason) {
  return {
    highest_tier: null,
    status: TIER_STATE_UNAVAILABLE,
    paid_at: null,
    expires_at: null,
    expires_at_iso: null,
    expires_in_secs: null,
    lapsed_tier: null,
    validity_secs: null,
    renewal: null,
    error: reason || 'the tier status service could not be reached from this browser',
  };
}
