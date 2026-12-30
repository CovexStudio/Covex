// Public KAS-USD v2 observations. The funded constructor supplies the trust
// anchor. A receipt can never select a different verifier or quote currency.
import { blake2b } from '@noble/hashes/blake2b';
import { bytesToHex } from '@noble/hashes/utils';
import { decodeScript } from './covenantSpec/scriptOps.js';
import { safeUint } from './exactUint.js';
import { keyHex } from './keyHex.js';
import { assertSchnorrVerifies } from './redeemer/verifySchnorr.js';
import { readSpendJson } from './spendJson.js';
import { apiUrl } from './apiBase.js';

export const ROUND_BYTES = 4096;
const DOMAIN = 'koracle-price:v2:KAS-USD:';
const encoder = new TextEncoder();
const domainHex = bytesToHex(encoder.encode(DOMAIN));
const DIGITS = /^(?:0|[1-9][0-9]{0,11})$/;
const fields = ['price_e8', 'conf_e8', 'ts', 'round'];
const publicFields = new Set([...fields, 'message', 'signature', 'pubkey', 'symbol', 'digest', 'verified', 'fetched_at']);
const integer = v => typeof v === 'string' ? DIGITS.test(v) : Number.isSafeInteger(v) && !Object.is(v, -0) && DIGITS.test(String(v));

export function readPublicRound(text) {
  const record = readSpendJson(text, ROUND_BYTES);
  if (!record || typeof record !== 'object' || Array.isArray(record) ||
      Object.keys(record).some(k => !publicFields.has(k)) ||
      (Object.hasOwn(record, 'fetched_at') && !integer(record.fetched_at))) {
    throw new Error('Use just the public round object with its message and signature.');
  }
  return record;
}

// Parsing is separate from authentication. The caller must verify the
// signature and the event window before preparing a transaction.
export function roundFields(record) {
  const message = record?.message;
  const parts = typeof message === 'string' && message.startsWith(DOMAIN) ? message.slice(DOMAIN.length).split(':') : [];
  if (parts.length !== 4 || !parts.every(part => DIGITS.test(part))) {
    throw new Error('Expected the exact signed KAS-USD v2 message with four unsigned decimal fields.');
  }
  if ((Object.hasOwn(record, 'symbol') && record.symbol !== 'KAS-USD') ||
      fields.some((key, index) => Object.hasOwn(record, key) &&
        (!integer(record[key]) || String(record[key]) !== parts[index]))) {
    throw new Error('The round fields disagree with the signed message.');
  }
  return parts;
}

function publicKey(value) {
  if (typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value)) return value.toLowerCase();
  if (Array.isArray(value) && value.length === 32 && value.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
    return keyHex(value);
  }
  return '';
}

export function verifyEventRound(kind, row, record, daa) {
  const [price, confidence, time, number] = roundFields(record);
  const ts = Number(time);
  const cv = row?.ctor_values || {};
  const st = row?.state || {};
  const coin = row?.current_coin || {};
  const phase = Number(st.phase);
  const guess = kind === 'guess_cent' || kind === 'guess_pips';
  const phases = kind === 'guess_cent' ? [1] : guess ? [1, 2] : [0, 1, 2];
  if ((!guess && kind !== 'price_event' && kind !== 'pool_event') || (row?.kind && row.kind !== kind) ||
      !integer(st.phase) || !phases.includes(phase) || coin.unspent !== true ||
      !/^[a-f0-9]{64}$/i.test(row.covenant_id) || !/^[a-f0-9]{64}$/i.test(coin.tx_id) ||
      !integer(coin.index) || Number(coin.index) > 0xffffffff || !safeUint(coin.value_sompi) ||
      [row.network, coin.network].some(v => v != null && v !== 'mainnet')) {
    throw new Error('Refresh the event. An eligible unspent event output is required.');
  }
  const lines = [cv.t1_e8, cv.t2_e8, cv.t3_e8];
  if ((kind === 'price_event' && !integer(cv.threshold_e8)) ||
      (kind === 'pool_event' && !lines.every((n, i) => integer(n) && (!i || Number(n) > Number(lines[i - 1]))))) {
    throw new Error('Refresh the original event price conditions before checking the round.');
  }
  if (guess && (!integer(daa) || !integer(cv.attest_daa) || Number(daa) < Number(cv.attest_daa))) {
    throw new Error('The required DAA score for this round has not been reached or confirmed.');
  }
  const key = publicKey(cv.koracle_pk);
  const script = decodeScript(row.redeem_hex);
  // Older contracts push the constructor key next to the signature check.
  // Stateful versions carry it in a decoded state field instead.
  if (!key || !script?.some(op => op.data === domainHex) || !script.some(op => op.op === 0xd7) ||
      !script.some((op, i) => op.data === key && (script[i + 1]?.op === 0xd7 || publicKey(st.oracle_pk) === key)) ||
      (st.oracle_pk != null && publicKey(st.oracle_pk) !== key)) {
    throw new Error('The original signing key could not be matched to this event. Refresh its details.');
  }
  if (!integer(cv.resolve_ts) || !integer(cv.resolve_window) ||
      (st.resolve_from != null && String(st.resolve_from) !== String(cv.resolve_ts)) ||
      (st.resolve_span != null && String(st.resolve_span) !== String(cv.resolve_window))) {
    throw new Error('The original observation window is missing or inconsistent.');
  }
  const start = Number(cv.resolve_ts);
  const end = start + Number(cv.resolve_window);
  if (ts < start || ts > end) throw new Error('The signed time is outside this event’s observation window.');
  if (phase === 2 && (!integer(st.prop_ts) || ts >= Number(st.prop_ts))) {
    throw new Error('A replacement round must have an earlier signed time than the current proposal.');
  }
  const digest = blake2b(encoder.encode(record.message), { dkLen: 32 });
  if ((Object.hasOwn(record, 'pubkey') && publicKey(record.pubkey) !== key) ||
      (Object.hasOwn(record, 'digest') && record.digest !== bytesToHex(digest)) ||
      (Object.hasOwn(record, 'verified') && record.verified !== true)) {
    throw new Error('The supplied verification data conflicts with this event or message.');
  }
  if (typeof record.signature !== 'string' || !/^[a-f0-9]{128}$/i.test(record.signature)) {
    throw new Error('The public signature must be exactly 128 hexadecimal characters.');
  }
  assertSchnorrVerifies(record.signature, digest, key, 'The signature does not match the message and event signing key.');
  return {
    round: { message: record.message, signature: record.signature },
    price, confidence, ts, number, key, start, end, replaces: phase === 2,
  };
}

/** Read-only access to the public archive of signed rounds, for a covenant that checks this message. */
export function archivedRounds(signal, fetchImpl = globalThis.fetch) {
  const base = '/koracle/kas-usd';
  const get = async path => {
    const r = await fetchImpl(apiUrl(base + path), { signal, headers: { accept: 'application/json' }, cache: 'no-store' });
    if (!r.ok) throw new Error('The signed round archive did not answer.');
    return r.json();
  };
  let latest = null;
  return {
    fields,
    timeField: 'ts',
    priceField: 'price_e8',
    reads: source => typeof source === 'string' && source.toLowerCase().includes(domainHex),
    latest: () => (latest ||= get('/rounds?limit=1').then(j => j?.rounds?.[0] || null)),
    first: async (from, to) => {
      const j = await get('/first-at-or-after?ts=' + from + '&window=' + (BigInt(to) - BigInt(from)));
      return j?.ok && j.in_window !== false ? j.round || null : null;
    },
  };
}
