// tierQuote.js - how a tier price is READ off GET /api/tiers and RENDERED, in one place.
//
// PRICES ARE NOT IN THIS FILE, and no figure is typed anywhere in the interface. Since
// 2026-09-06 a paid tier is PRICED IN EUR and PAID IN KAS: the backend's pricing file states
// the euro price, the backend converts it at an exchange rate it refreshes every five minutes,
// records the resulting quote, and only then serves it. Every surface that shows a price
// (the pricing cards, the payment sheet, the terminal's tier panel, the transparency block)
// reads THIS module's reading of that body, so the same body renders the same words on all
// of them and none of them can drift from what the payment verifier will honour.
//
// The body shape (backend/src/covenant_types.rs payload_for):
//
// { tiers: [{ name, currency, price_eur, list_eur, price_kas, price_sompi,... }],
// currency: "EUR" | "KAS",
// on_sale: bool,
// rate: { status: "fresh" | "stale" | "unavailable" | "not_applicable",
//             eur_per_kas, source, fetched_at, stale },
// quote_valid_until: unix seconds | null }
//
// The rule every reader follows: a KAS figure is rendered ONLY when the body carries one.
// `price_kas: null` is "the tier is off sale right now" (no fresh rate behind its euro price,
// or no pricing file at all), and it is rendered as unavailable, never as a number and never
// as free. A euro price with no KAS figure is still shown, because it is known and true; what
// cannot be shown is the amount to send.

import { legacyKasDecimal, lockedSompiFromKas } from './deployQuote.js';
import { uint64 } from './exactUint.js';

const NO_PRICE = Object.freeze({ priceKas: null, priceSompi: null });

// Keep exact strings on the new wire. A contradictory legacy alias is a
// failed quote. It must not be possible to display one amount and pay another.
export function readTierPrice(t) {
  if (!t || typeof t !== 'object' || t.unavailable_reason) return NO_PRICE;
  const hasExact = 'price_kas_exact' in t || 'price_sompi_exact' in t;
  if (hasExact) {
    const text = t.price_kas_exact;
    const atomic = t.price_sompi_exact;
    if (typeof text !== 'string' || text !== text.trim() || typeof atomic !== 'string') return NO_PRICE;
    const n = lockedSompiFromKas(text);
    if (n === null || n.toString() !== atomic ||
        (t.price_sompi != null && uint64(t.price_sompi) !== n) ||
        (t.price_kas != null && lockedSompiFromKas(legacyKasDecimal(t.price_kas)) !== n)) return NO_PRICE;
    return { priceKas: n === 0n ? 0 : text, priceSompi: atomic };
  }
  const n = lockedSompiFromKas(legacyKasDecimal(t.price_kas));
  if (n === null || ('price_sompi' in t && uint64(t.price_sompi) !== n)) return NO_PRICE;
  return { priceKas: t.price_kas, priceSompi: t.price_sompi ?? null };
}

function consistentStatus(value) {
  return !value.error && !value.unavailable_reason &&
    ['ok', 'success', 'available', 'on_sale'].every(k => !(k in value) || value[k] === true) &&
    (!('network' in value) || value.network === 'mainnet') &&
    (!('stale' in value) || value.stale === false);
}

function denomination(value) {
  return value === 'EUR' || value === 'KAS' ? value : null;
}

/** A finite number, or null. */
function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * Read the /api/tiers body into one plain object. Never throws on a strange body: a body
 * that carries no tiers reads as `{ byName: {} }`, which every caller treats as unavailable.
 */
export function readTierQuote(body) {
  const tiers = Array.isArray(body?.tiers) ? body.tiers : [];
  const byName = Object.create(null);
  for (const t of tiers) {
    if (!t || typeof t.name !== 'string') continue;
    if (Object.hasOwn(byName,t.name)) {
      byName[t.name] = {...byName[t.name],...NO_PRICE};
      continue;
    }
    byName[t.name] = {
      name: t.name,
      currency: denomination(t.currency),
      priceEur: num(t.price_eur),
      listEur: num(t.list_eur),
      ...(consistentStatus(t) ? readTierPrice(t) : NO_PRICE),
    };
  }
  const rate = body?.rate && typeof body.rate === 'object' ? body.rate : {};
  return {
    currency: denomination(body?.currency),
    onSale: body?.on_sale === true && consistentStatus(body),
    rate: {
      status: typeof rate.status === 'string' ? rate.status : 'unavailable',
      eurPerKas: num(rate.eur_per_kas),
      fetchedAt: num(rate.fetched_at),
      stale: body?.currency === 'EUR' && (!consistentStatus(rate) ||
        ('fetched_at' in rate && (!Number.isSafeInteger(rate.fetched_at) || rate.fetched_at <= 0))),
      source: typeof rate.source === 'string' ? rate.source : null,
    },
    quoteValidUntil: num(body?.quote_valid_until),
    byName,
  };
}

// Match backend/src/rate.rs. The server continues honouring a quoted
// transfer after the rate can no longer be used to open a new purchase.
const STALE_AFTER_SECS = 1800;
export function tierSaleDeadline(quote) {
  if (quote?.currency !== 'EUR' || !Number.isSafeInteger(quote.quoteValidUntil)) return null;
  const fetched = quote.rate.fetchedAt;
  // Older payloads carry the quote deadline and status only.
  return fetched == null ? quote.quoteValidUntil :
    Math.min(quote.quoteValidUntil, fetched + STALE_AFTER_SECS + 1);
}

// A free build remains available during a rate outage. A fixed KAS price
// has no FX deadline. EUR quotes must still be valid at the approval step.
export function availableTierPrice(quote, tierName, now) {
  const row = quote?.byName?.[tierName];
  if (!row) return null;
  if (tierName === 'EXPLORER') return row.priceKas === 0 ? 0 : null;
  if (!quote.onSale || !denomination(quote.currency) || !['BUILDER','PRO','MAX'].includes(tierName) ||
      row.currency !== quote.currency || !row.priceKas) return null;
  if (quote.currency === 'EUR' && (quote.rate.status !== 'fresh' || quote.rate.stale ||
      !(quote.rate.eurPerKas > 0) || !(row.priceEur > 0) || !Number.isSafeInteger(now) ||
      (quote.rate.fetchedAt != null && quote.rate.fetchedAt > now) ||
      !(tierSaleDeadline(quote) > now))) return null;
  return row.priceKas;
}

/** Format a KAS figure for display: integers stay clean, fractional figures keep their decimals. */
export function formatKasPrice(kas) {
  if (typeof kas === 'string') return lockedSompiFromKas(kas) === null ? null : kas.trim();
  const decimal = legacyKasDecimal(kas);
  return decimal !== null && Number.isInteger(kas) ? kas.toLocaleString() : decimal;
}

/** Format a euro amount: whole euros stay clean, cents show two places. */
export function formatEurAmount(eur) {
  if (typeof eur !== 'number' || !Number.isFinite(eur)) return null;
  if (Number.isInteger(eur)) return eur.toLocaleString();
  // toFixed rounds the BINARY value, and 20.005 is stored just below 20.005, so toFixed(2)
  // gives "20.00" and the page states a cent less than the backend charges. The backend
  // holds prices as integer cents, so round to whole cents through a precision-normalised
  // value and the half cent goes up, the way it does there.
  const cents = Math.round(Number((eur * 100).toPrecision(12)));
  return (cents / 100).toFixed(2);
}

/** "EUR N" or "EUR N.NN"; null when there is no figure. */
export function formatEur(eur) {
  const s = formatEurAmount(eur);
  return s === null ? null : `EUR ${s}`;
}

/** The exchange rate as the page states it: up to six decimals, trailing zeros trimmed. */
export function formatRate(eurPerKas) {
  if (typeof eurPerKas !== 'number' || !Number.isFinite(eurPerKas) || eurPerKas <= 0) return null;
  return eurPerKas.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
}

/** "HH:MM UTC" for a unix-seconds instant, so two people comparing screens read the same clock. */
export function formatUtcTime(unixSecs) {
  if (typeof unixSecs !== 'number' || !Number.isFinite(unixSecs)) return null;
  const d = new Date(unixSecs * 1000);
  if (Number.isNaN(d.getTime())) return null;
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm} UTC`;
}

/** How often the backend refreshes the rate, as the page says it. Words, not a typed number. */
export const RATE_REFRESH_NOTE = 'refreshed every 5 minutes';

/**
 * The words for one tier's price, from what the body carries and nothing else. Every field
 * is null when the body does not support it, so a surface never states what it cannot source.
 *
 * (X, Y, N and R below stand for figures the body carries; no figure is typed in this file.)
 *
 *   heading   "EUR X per month"                                    (EUR mode, priced)
 *   list      "EUR Y"                                              (EUR mode, list price served)
 *   kasLine   "= N KAS at the current rate (refreshed every 5 minutes)"
 *   kasNote   "KAS amount unavailable right now"                    (EUR mode, no fresh rate)
 * sendLine "Send exactly N KAS (EUR X at R EUR/KAS, quote valid until HH:MM UTC)"
 * amount "N KAS (EUR X at R EUR/KAS, quote valid until HH:MM UTC)"
 */
export function tierPriceWords(tier, quote) {
  const currency = tier?.currency === 'EUR' ? 'EUR' : 'KAS';
  const priceEur = num(tier?.priceEur);
  const listEur = num(tier?.listEur);
  const priceKas = tier?.priceKas ?? tier?.price;
  const kas = priceKas === null ? null : formatKasPrice(priceKas);
  if (currency !== 'EUR' || priceEur === null) {
    return {
      currency,
      heading: kas === null ? null : `${kas} KAS`,
      list: null,
      kasLine: null,
      kasNote: kas === null ? 'price unavailable right now' : null,
      sendLine: kas === null ? null : `Send exactly ${kas} KAS`,
      amount: kas === null ? null : `${kas} KAS`,
    };
  }
  const eur = formatEur(priceEur);
  const rate = formatRate(quote?.rate?.eurPerKas ?? tier?.rateEurPerKas);
  const until = formatUtcTime(quote?.quoteValidUntil ?? tier?.quoteValidUntil);
  const detail =
    kas !== null && rate !== null && until !== null
      ? `${eur} at ${rate} EUR/KAS, quote valid until ${until}`
      : kas !== null
        ? `${eur} at the current rate`
        : null;
  return {
    currency,
    heading: `${eur} per month`,
    list: listEur !== null && listEur > priceEur ? formatEur(listEur) : null,
    kasLine: kas === null ? null : `= ${kas} KAS at the current rate (${RATE_REFRESH_NOTE})`,
    kasNote: kas === null ? 'KAS amount unavailable right now' : null,
    sendLine: kas === null ? null : `Send exactly ${kas} KAS (${detail})`,
    amount: kas === null ? null : `${kas} KAS (${detail})`,
  };
}

// These are display units for a supplied duration, never a source of
// entitlement or a default period. The exact span stays on the payment line.
export function pricePeriodLabel(span) {
  switch (span) {
    case '1 day': return 'per day';
    case '7 days': return 'per week';
    case '30 days': return 'per month';
    case '365 days': return 'per year';
    default: return null;
  }
}

/**
 * One sentence on how a euro price becomes a KAS amount, for the transparency block, from the
 * /api/tiers body alone. Null for a KAS-priced body (there is nothing to say) and for no body
 * at all, so a surface that has not asked the backend states nothing.
 */
export function quoteRateWords(quote) {
  if (!quote || quote.currency !== 'EUR') return null;
  const lead = 'Paid tiers are priced in EUR and paid in KAS.';
  const status = quote.rate?.status;
  const rate = formatRate(quote.rate?.eurPerKas);
  const until = formatUtcTime(quote.quoteValidUntil);
  if (status === 'fresh' && !quote.rate.stale && quote.onSale && rate !== null && until !== null) {
    return `${lead} The KAS figures shown were made at ${rate} EUR/KAS (${RATE_REFRESH_NOTE}) and are honoured until ${until}; after that the figure is remade at the rate then in force.`;
  }
  if (status === 'stale') {
    return `${lead} The last exchange rate is too old to quote from, so no KAS amount is shown and nothing can be bought until a fresh rate arrives.`;
  }
  return `${lead} The exchange rate is unavailable right now, so no KAS amount is shown and nothing can be bought until it returns.`;
}
