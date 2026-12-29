// disclosure.js - what a person is told BEFORE the renewal control can lead to a signature.
//
// The renewal prompt on the pricing page carries one control that leads to a payment, and the
// owner's decision for this phase is that the control is not offered until every element of the
// disclosure can be stated from a source, never invented:
//
//   amount    the price in KAS, and in EUR when the priced API serves one, read off /api/tiers
// (price_kas, price_eur). EUR absent: KAS only. KAS absent or zero: "Price
//             unavailable" and NO control, because the exact KAS amount is what the wallet sends
//             and a customer who sends "some amount" is credited nothing.
//   period    how long the payment buys, read off /api/paid-status (validity_secs). Never typed.
//   address   where the payment goes, from the committed treasury file (config/treasury.js)
//             and nowhere else.
// expiry what happens when the window ends: placement drops, published content stays, and
//             there is no grace period.
// opt-out how to stop being asked: one signed message, changing nothing else.
//   tier      which tier the question is about, from the renewal object the backend served.
//
// This module is a pure function of its inputs so a unit test can prove each missing element
// withholds the control, and so the component that renders it cannot reach a different answer.
// The browser spec (e2e/local/renewal.spec.js) proves the same thing against the built app.
//
// Nothing here charges anyone. Hyphens only, never an em dash or en dash (strict byte gate).
import { readRenewal, formatValiditySpan, RENEWAL_DUE } from '../paidStatus.js';
import { readTierPrice, formatKasPrice } from '../tierQuote.js';

/** The number, when the API served a finite non-negative one; null otherwise. */
function money(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

/**
 * Read the two prices off one tier object as /api/tiers serves it ({ price_kas, price_eur,... }).
 * Null-safe in every direction: a missing object, a missing field, a string, NaN or a negative
 * number all read as "not served".
 */
export function readQuote(served) {
  if (!served || typeof served !== 'object') return { kas: null, eur: null };
  if ('priceKas' in served) {
    return { kas: formatKasPrice(served.priceKas) === null ? null : served.priceKas, eur: money(served.priceEur) };
  }
  return { kas: readTierPrice(served).priceKas, eur: money(served.price_eur) };
}

/** A KAS amount for display: integers stay clean, fractional prices keep their decimals. */
export function formatKas(kas) {
  const n = formatKasPrice(kas);
  if (n === null) return null;
  if (n.includes('.')) return `${n} KAS`;
  const grouped = String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${grouped} KAS`;
}

/** A EUR amount for display, always to the cent, so two people reading two screens agree. */
export function formatEur(eur) {
  const n = money(eur);
  if (n === null) return null;
  const cents = Math.round(n * 100);
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = String(abs % 100).padStart(2, '0');
  return `EUR ${sign}${whole}.${frac}`;
}

export const PRICE_UNAVAILABLE = 'Price unavailable';

// What happens at the end of the window. The owner's recorded default for a lapse, in the
// customer's words: placement drops, nothing goes dark, and there is no grace period.
export const EXPIRY_TEXT =
  'Paid Explorer placement stops at the instant the window ends. Everything you deployed and every page you published stays up, and nothing you already paid for is taken back. There is no grace period.';

// How to stop being asked. Two spellings, because the control is only offered when a wallet that
// can sign is connected, and the sentence must be true either way.
export const OPT_OUT_TEXT_WITH_CONTROL =
  "To stop being asked, press Don't ask again below. It signs one message with your wallet, saves the choice for this address, and changes nothing about your tier, your window, or any payment.";
export const OPT_OUT_TEXT_WITHOUT_CONTROL =
  "To stop being asked, connect a wallet that can sign messages and press Don't ask again on this page. It signs one message, saves the choice for this address, and changes nothing about your tier, your window, or any payment.";

const ADDRESS_SHAPE = /^kaspa:[qp][0-9a-z]{50,}$/;

/**
 * Everything the prompt must state before it may offer the control, and whether it can.
 *
 * `complete` is true ONLY when every sourced element is present. `missing` names the absent
 * ones, so the prompt can say why the control is not offered instead of offering it anyway.
 */
export function renewalDisclosure({ status = null, quote = null, treasuryAddress = null, canDisable = false } = {}) {
  const renewal = readRenewal(status);
  const due = renewal.state === RENEWAL_DUE;
  const tier = due ? renewal.tier : null;
  const { kas, eur } = readQuote(quote);
  const payable = kas !== null && !/^0+(?:\.0+)?$/.test(String(kas));
  const period = formatValiditySpan(status?.validity_secs);
  const address =
    typeof treasuryAddress === 'string' && ADDRESS_SHAPE.test(treasuryAddress.trim())
      ? treasuryAddress.trim()
      : null;

  const missing = [];
  if (!due) missing.push('due');
  if (!tier) missing.push('tier');
  if (!payable) missing.push('amount');
  if (!period) missing.push('period');
  if (!address) missing.push('address');

  const kasText = payable ? formatKas(kas) : null;
  const eurText = payable ? formatEur(eur) : null;
  const amountText = kasText === null ? PRICE_UNAVAILABLE : eurText === null ? kasText : `${kasText} (${eurText})`;

  return {
    due,
    tier,
    kas: payable ? kas : null,
    eur: payable ? eur : null,
    period,
    address,
    endsAtIso: renewal.endsAtIso,
    amountText,
    expiryText: EXPIRY_TEXT,
    optOutText: canDisable ? OPT_OUT_TEXT_WITH_CONTROL : OPT_OUT_TEXT_WITHOUT_CONTROL,
    missing,
    complete: missing.length === 0,
  };
}

/** Why the control is withheld, in a sentence, for the prompt to show in its place. */
export function withheldReason(missing) {
  const why = [];
  if (missing.includes('amount')) why.push('the price could not be read from the pricing service');
  if (missing.includes('period')) why.push('the benefit period could not be read');
  if (missing.includes('address')) why.push('the payment address could not be read');
  if (missing.includes('tier')) why.push('the tier to pay for was not named');
  if (why.length === 0) return null;
  return `Pay again is not offered right now because ${why.join(', and ')}. Nothing can be signed until every line above can be stated. Reload to try again.`;
}
