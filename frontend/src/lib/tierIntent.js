// Pay for placement from any Kaspa wallet, for any address.
//
// Two ways a payment names the address it is for (backend/src/tier_intent.rs):
// 1. A payment note, the main path. Covex Wallet pays the plain tier price and
// writes `covex:tier:v1:<TIER>:<address>` into the transaction payload.
// 2. A permanent amount tag, for any other wallet. The tier price plus a unique
// sompi tag that belongs to the named address forever: the same request always returns the
//      same amount, and every payment of it credits that address.
// This file is the one place the frontend talks to that API and turns it into words and a URI.
import { MAINNET_TREASURY_ADDRESS } from '../config/treasury.js';
import { apiUrl } from './apiBase';
import { buildKaspaUri } from './mobileWallet.js';
import { legacyKasDecimal, lockedSompiFromKas } from './deployQuote.js';
import { uint64 } from './exactUint.js';
import { readSpendJson } from './spendJson.js';

// The wallet-note path pays the base price. The external-wallet amount
// additionally carries the permanent, nonzero tag issued by tier_intent.rs.
export function validTierAmounts(intent, quotedKas) {
  function read(key) {
    const kas = intent?.[key + '_kas'];
    const exact = intent?.[key + '_sompi_exact'];
    const legacy = intent?.[key + '_sompi'];
    if (typeof kas !== 'string' || kas.trim() !== kas) return null;
    const n = lockedSompiFromKas(kas);
    if (!n || (exact !== undefined && exact !== n.toString()) ||
        (legacy != null && uint64(legacy) !== n)) return null;
    return n;
  }
  const price = read('price');
  const tagged = read('amount');
  if (!price || !tagged || tagged <= price || tagged - price > 9999999n) return false;
  if (quotedKas === undefined) return true;
  const shown = typeof quotedKas === 'string' ? quotedKas : legacyKasDecimal(quotedKas);
  return lockedSompiFromKas(shown) === price;
}

// Shape check only (prefix, bech32 charset, length). The checksum is verified by the backend,
// which answers with a plain sentence when it fails.
export function checkPlacementAddress(raw) {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value) return { ok: false, value, error: 'Type the Kaspa address the placement is for.' };
  if (!value.startsWith('kaspa:')) {
    if (/^[a-z]+:/.test(value)) return { ok: false, value, error: 'Use a kaspa: mainnet address.' };
    return { ok: false, value, error: 'The address starts with kaspa:' };
  }
  try {
    buildKaspaUri({ address: value });
  } catch {
    return { ok: false, value, error: 'That does not look like a full Kaspa address. Check it and try again.' };
  }
  return { ok: true, value, error: null };
}

// The tier id the Pricing cards use, mapped to the API name.
const API_TIER = { BUILDER: 'BUILDER', PRO: 'PRO', MAX: 'MAX' };
export function apiTierName(tierId) {
  return API_TIER[String(tierId || '').toUpperCase()] || null;
}

async function readJson(res) {
  try {
    // The wire format uses decimal strings and safe integer counters. Reject
    // repeated keys before a later success can overwrite a negative verdict.
    if (typeof res.text === 'function') return readSpendJson(await res.text());
    return await res.json();
  } catch {
    return null;
  }
}

// paid-status predates the ok flag. A waiting payment may omit the network.
// When supplied, both fields must agree with the reviewed mainnet request.
function consistentReply(body, requireOk = true) {
  return body !== null && typeof body === 'object' && !Array.isArray(body) &&
    (body.ok === true || (!requireOk && !Object.hasOwn(body, 'ok'))) &&
    (!Object.hasOwn(body, 'success') || body.success === true) &&
    (!Object.hasOwn(body, 'network') || body.network === 'mainnet') &&
    body.error == null;
}

function refusal(body, fallback) {
  return body?.ok === false && body.status == null && (body.success === undefined || body.success === false) &&
    typeof body.error === 'string' && body.error.trim() ? body.error : fallback;
}

const paymentTx = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const validStatus = (body,required) => positive(required) && body.required_confirmations === required &&
  Number.isSafeInteger(body.confirmations) && body.confirmations >= 0 && body.confirmations <= required &&
  ((body.status === 'waiting' && body.confirmations === 0) || body.status === 'seen' ||
    (body.status === 'confirmed' && body.confirmations === required));

function validIntent(body, since) {
  if (body.network !== 'mainnet' || body.treasury_address !== MAINNET_TREASURY_ADDRESS ||
      typeof body.intent_id !== 'string' || !/^[a-zA-Z0-9]{1,64}$/.test(body.intent_id) ||
      !positive(body.as_of) || body.as_of < since || body.permanent !== true ||
      !validStatus(body,body.required_confirmations) ||
      (body.payment_uri != null && body.payment_uri !== intentPaymentUri(body)) ||
      (body.payment_note != null && body.payment_note !== tierPaymentNote(body.tier,body.beneficiary))) return false;
  if (body.status === 'waiting') return body.tx_id == null && body.payer == null;
  return paymentTx(body.tx_id) && checkPlacementAddress(body.payer).ok &&
    positive(body.seen_at) && body.seen_at >= since && body.seen_at <= body.as_of;
}

export async function createTierIntent({ beneficiary, tier, quotedKas }, fetchImpl = fetch) {
  const res = await fetchImpl(apiUrl('/tier-intents'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ beneficiary, tier, network: 'mainnet' }),
  });
  const body = await readJson(res);
  if (res?.ok !== true || !consistentReply(body)) {
    if (res.status === 429) throw new Error('Too many tries in a short time. Wait a moment and try again.');
    throw new Error(refusal(body, 'Could not start the payment right now. Try again in a minute.'));
  }
  if (body.tier !== tier || body.beneficiary !== beneficiary || !validTierAmounts(body, quotedKas) ||
      !validIntent(body,body.as_of)) {
    throw new Error('The payment details changed. Close this sheet and review the current price.');
  }
  return body;
}

// `since` (unix seconds, from the intent's own as_of) limits the status to payments seen after
// the sheet opened, so a renewal starts at waiting instead of showing last year's payment.
export async function readTierIntent(intentId, fetchImpl = fetch, since = null, reviewed = null) {
  const q = Number.isFinite(Number(since)) && Number(since) > 0 ? `?since=${Math.floor(Number(since))}` : '';
  const res = await fetchImpl(apiUrl(`/tier-intents/${encodeURIComponent(intentId)}${q}`), { cache: 'no-store' });
  const body = await readJson(res);
  if (res?.ok !== true || !consistentReply(body)) {
    throw new Error(refusal(body, 'Payment status is unavailable right now.'));
  }
  if (reviewed && (!validTierAmounts(body, reviewed.price_kas) || !validIntent(body,since) ||
      reviewed.required_confirmations !== body.required_confirmations ||
      (reviewed.tx_id != null && (reviewed.tx_id !== body.tx_id || reviewed.payer !== body.payer)) ||
      ['intent_id', 'tier', 'beneficiary', 'treasury_address', 'network', 'amount_kas']
        .some(field => reviewed[field] !== body[field]))) {
    throw new Error('The payment details changed. Review the current price before continuing.');
  }
  return body;
}

// Status of one payment by transaction id (the Covex Wallet note path).
export async function readTierPayment(txid, fetchImpl = fetch, reviewed = null) {
  const res = await fetchImpl(apiUrl(`/tier-payments/${encodeURIComponent(txid)}`), { cache: 'no-store' });
  const body = await readJson(res);
  if (res?.ok !== true || !consistentReply(body)) {
    throw new Error(refusal(body, 'Payment status is unavailable right now.'));
  }
  if (reviewed) {
    const { intent, via, payer } = reviewed;
    const field = via === 'tag' ? 'amount_kas' : 'price_kas';
    const amount = lockedSompiFromKas(intent[field]);
    if (!paymentTx(txid) || body.tx_id !== txid || !validStatus(body,intent.required_confirmations) ||
        (body.status !== 'waiting' && (!amount || body.amount_sompi_exact !== String(amount) ||
          body.network !== 'mainnet' || body.treasury_address !== MAINNET_TREASURY_ADDRESS ||
          body.via !== via || body.tier !== intent.tier || body.beneficiary !== intent.beneficiary ||
          !checkPlacementAddress(body.payer).ok || (payer && body.payer !== payer) ||
          (via === 'tag' && body.intent_id !== intent.intent_id)))) {
      throw new Error('The payment receipt does not match your review. Check your wallet history before paying again.');
    }
  }
  return body;
}

// The note Covex Wallet writes into the payment's payload. Parsed by tier_intent.rs parse_tier_note.
export function tierPaymentNote(tier, beneficiary) {
  const t = apiTierName(tier);
  const a = String(beneficiary || '').trim().toLowerCase();
  if (!t || !a) return '';
  return `covex:tier:v1:${t}:${a}`;
}

// The kaspa: URI the QR and the Open in wallet button carry: treasury plus the exact amount.
// Built with the shared validated builder so it can never disagree with the rest of the site.
export function intentPaymentUri(intent) {
  return buildKaspaUri({ address: intent.treasury_address, amountKas: intent.amount_kas });
}

// One plain sentence for the live status line. Takes an intent or a payment status; both carry
// status, confirmations and required_confirmations.
export function intentStatusWords(intent, tierName) {
  if (!intent) return { tone: 'idle', text: '' };
  const need = intent.required_confirmations || 6;
  switch (intent.status) {
    case 'confirmed':
      return { tone: 'done', text: `Payment confirmed for ${tierName} placement.` };
    case 'seen': {
      const n = Math.min(Number(intent.confirmations) || 0, need);
      return { tone: 'busy', text: `Payment seen on Kaspa. ${n} of ${need} confirmations.` };
    }
    default:
      return { tone: 'busy', text: 'Waiting for your payment. This page updates on its own.' };
  }
}

// A confirmed receipt remains in history after the associated placement ends.
// Only a fresh status for the reviewed beneficiary can describe current access.
export async function readPlacement(address, fetchImpl = fetch, now) {
  const res = await fetchImpl(apiUrl(`/paid-status?address=${encodeURIComponent(address)}&network=mainnet`), {cache:'no-store'});
  const body = await readJson(res);
  const current = now ?? Math.floor(Date.now()/1000);
  const state = body?.status;
  const tier = apiTierName(state === 'active' ? body?.highest_tier : body?.lapsed_tier);
  const until = body?.expires_at;
  if (res?.ok !== true || !consistentReply(body, false) || body.address !== address || body.network !== 'mainnet' ||
      !tier || !positive(until) || until > 8640000000000 ||
      !((state === 'active' && until > current) ||
        (state === 'lapsed' && until <= current && body.highest_tier === null))) {
    throw new Error('Current placement is unavailable. Check pricing later.');
  }
  return {state, tier, until};
}
