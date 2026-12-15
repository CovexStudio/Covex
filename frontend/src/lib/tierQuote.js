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
//   { tiers: [{ name, currency, price_eur, list_eur, price_kas, price_sompi, ... }],
//     currency: "EUR" | "KAS",
//     on_sale: bool,
//     rate: { status: "fresh" | "stale" | "unavailable" | "not_applicable",
//             eur_per_kas, source, fetched_at, stale },
//     quote_valid_until: unix seconds | null }
//
// The rule every reader follows: a KAS figure is rendered ONLY when the body carries one.
// `price_kas: null` is "the tier is off sale right now" (no fresh rate behind its euro price,
// or no pricing file at all), and it is rendered as unavailable, never as a number and never
// as free. A euro price with no KAS figure is still shown, because it is known and true; what
// cannot be shown is the amount to send.

/** A positive finite number, or null. */
function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * Read the /api/tiers body into one plain object. Never throws on a strange body: a body
 * that carries no tiers reads as `{ byName: {} }`, which every caller treats as unavailable.
 */
export function readTierQuote(body) {
  const tiers = Array.isArray(body?.tiers) ? body.tiers : [];
  const byName = {};
  for (const t of tiers) {
    if (!t || typeof t.name !== 'string') continue;
    byName[t.name] = {
      name: t.name,
      currency: t.currency === 'EUR' ? 'EUR' : 'KAS',
      priceEur: num(t.price_eur),
      listEur: num(t.list_eur),
      priceKas: num(t.price_kas),
      priceSompi: num(t.price_sompi),
    };
  }
  const rate = body?.rate && typeof body.rate === 'object' ? body.rate : {};
  return {
    currency: body?.currency === 'EUR' ? 'EUR' : 'KAS',
    onSale: body?.on_sale !== false,
    rate: {
      status: typeof rate.status === 'string' ? rate.status : 'unavailable',
      eurPerKas: num(rate.eur_per_kas),
      fetchedAt: num(rate.fetched_at),
      stale: rate.stale === true,
      source: typeof rate.source === 'string' ? rate.source : null,
    },
    quoteValidUntil: num(body?.quote_valid_until),
    byName,
  };
}

/** Format a KAS figure for display: integers stay clean, fractional figures keep their decimals. */
export function formatKasPrice(kas) {
  if (typeof kas !== 'number' || !Number.isFinite(kas)) return null;
  return Number.isInteger(kas) ? kas.toLocaleString() : String(kas);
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
 *   sendLine  "Send exactly N KAS (EUR X at R EUR/KAS, quote valid until HH:MM UTC)"
 *   amount    "N KAS (EUR X at R EUR/KAS, quote valid until HH:MM UTC)"
 */
export function tierPriceWords(tier, quote) {
  const currency = tier?.currency === 'EUR' ? 'EUR' : 'KAS';
  const priceEur = num(tier?.priceEur);
  const listEur = num(tier?.listEur);
  const priceKas = num(tier?.priceKas ?? tier?.price);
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
  if (status === 'fresh' && rate !== null && until !== null) {
    return `${lead} The KAS figures shown were made at ${rate} EUR/KAS (${RATE_REFRESH_NOTE}) and are honoured until ${until}; after that the figure is remade at the rate then in force.`;
  }
  if (status === 'stale') {
    return `${lead} The last exchange rate is too old to quote from, so no KAS amount is shown and nothing can be bought until a fresh rate arrives.`;
  }
  return `${lead} The exchange rate is unavailable right now, so no KAS amount is shown and nothing can be bought until it returns.`;
}
