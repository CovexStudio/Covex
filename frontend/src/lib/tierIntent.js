// Pay for placement from any Kaspa wallet, for any address (owner t176u).
//
// Two ways a payment names the address it is for (backend/src/tier_intent.rs):
//   1. A payment note (owner t184u), the main path. Covex Wallet pays the plain tier price and
//      writes `covex:tier:v1:<TIER>:<address>` into the transaction payload.
//   2. A permanent amount tag (owner t182u), for any other wallet. The tier price plus a unique
//      sompi tag that belongs to the named address forever: the same request always returns the
//      same amount, and every payment of it credits that address.
// This file is the one place the frontend talks to that API and turns it into words and a URI.
import { apiUrl } from './apiBase';
import { buildKaspaUri } from './mobileWallet.js';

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
    return await res.json();
  } catch {
    return null;
  }
}

export async function createTierIntent({ beneficiary, tier }, fetchImpl = fetch) {
  const res = await fetchImpl(apiUrl('/tier-intents'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ beneficiary, tier, network: 'mainnet' }),
  });
  const body = await readJson(res);
  if (!res.ok || !body?.ok) {
    if (res.status === 429) throw new Error('Too many tries in a short time. Wait a moment and try again.');
    throw new Error(body?.error || 'Could not start the payment right now. Try again in a minute.');
  }
  return body;
}

// `since` (unix seconds, from the intent's own as_of) limits the status to payments seen after
// the sheet opened, so a renewal starts at waiting instead of showing last year's payment.
export async function readTierIntent(intentId, fetchImpl = fetch, since = null) {
  const q = Number.isFinite(Number(since)) && Number(since) > 0 ? `?since=${Math.floor(Number(since))}` : '';
  const res = await fetchImpl(apiUrl(`/tier-intents/${encodeURIComponent(intentId)}${q}`), { cache: 'no-store' });
  const body = await readJson(res);
  if (!res.ok || !body?.ok) throw new Error(body?.error || 'Payment status is unavailable right now.');
  return body;
}

// Status of one payment by transaction id (the Covex Wallet note path).
export async function readTierPayment(txid, fetchImpl = fetch) {
  const res = await fetchImpl(apiUrl(`/tier-payments/${encodeURIComponent(txid)}`), { cache: 'no-store' });
  const body = await readJson(res);
  if (!res.ok || !body?.ok) throw new Error(body?.error || 'Payment status is unavailable right now.');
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
      return { tone: 'done', text: `Payment confirmed. ${tierName} placement is active for this address.` };
    case 'seen': {
      const n = Math.min(Number(intent.confirmations) || 0, need);
      return { tone: 'busy', text: `Payment seen on Kaspa. ${n} of ${need} confirmations.` };
    }
    default:
      return { tone: 'busy', text: 'Waiting for your payment. This page updates on its own.' };
  }
}
