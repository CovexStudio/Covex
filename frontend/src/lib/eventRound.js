// Public KAS-USD v2 observations. The funded constructor supplies the trust
// anchor. A receipt can never select a different verifier or quote currency.
import { parseHistoricalMessage, verifyHistoricalUse } from './observations/historical.js';
import { safeUint } from './exactUint.js';
import { keyHex } from './keyHex.js';
import { readSpendJson } from './spendJson.js';
import { historicalRoundReader } from './observations/historical.js';

export const ROUND_BYTES = 4096;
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
  const { parts } = parseHistoricalMessage(message);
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

export function checkRoundMetadata(record, verified) {
  if ((Object.hasOwn(record, 'pubkey') && publicKey(record.pubkey) !== verified.key) ||
      (Object.hasOwn(record, 'digest') && record.digest !== verified.digest) ||
      (Object.hasOwn(record, 'verified') && record.verified !== true)) {
    throw new Error('The supplied verification data conflicts with this event or message.');
  }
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
  // This is a local signature preflight. The transaction review must separately
  // check the accepted output, state and every destination before a spend.
  const verified = verifyHistoricalUse(
    { message: record.message, signature: record.signature },
    { scriptHex: row.redeem_hex, constructorValues: cv, verifiedStateKey: st.oracle_pk ?? null },
    {
      mode: kind, phase: st.phase,
      thresholds: guess ? [] : kind === 'price_event' ? [cv.threshold_e8] : lines,
      windowStart: cv.resolve_ts, windowSeconds: cv.resolve_window,
      stateWindowStart: st.resolve_from, stateWindowSeconds: st.resolve_span,
      minimumDaa: cv.attest_daa, currentDaa: daa, priorTime: st.prop_ts,
      funded: {
        verified: false, network: coin.network ?? row.network ?? 'mainnet',
        covenantId: row.covenant_id, txid: coin.tx_id, index: coin.index,
        amountSompi: coin.value_sompi, scriptHex: coin.script_hex,
      },
    },
  );
  checkRoundMetadata(record, verified);
  return {
    round: { message: record.message, signature: record.signature },
    price, confidence, ts, number, key: verified.key, scope: verified.scope, start, end, replaces: phase === 2,
  };
}

// A caller can supply a private, read-only archive for the original funded
// script. There is no global reader, automatic refresh or fallback origin.
export function archivedRounds(signal, adapter) {
  const script=adapter?.binding?.scriptHex;
  const read=typeof adapter?.read==='function' && typeof script==='string'
    ? historicalRoundReader(adapter.binding) : null;
  const rows=async criteria=>{
    signal?.throwIfAborted();
    if(!read)throw Error('Choose a matching historical archive or import the original signed record.');
    const text=await adapter.read(criteria,signal);
    signal?.throwIfAborted();
    if(text===null)return null;
    const record=readPublicRound(text);
    const verified=read({message:record.message,signature:record.signature});
    checkRoundMetadata(record,verified);
    const ts=BigInt(verified.time);
    if(criteria.operation==='first' && (ts<BigInt(criteria.from)||ts>BigInt(criteria.to))) {
      throw Error('The archived record is outside the requested window.');
    }
    return record;
  };
  return {
    fields: [...fields], timeField:'ts', priceField:'price_e8',
    reads:source=>!!read && typeof source==='string' && source===script,
    latest:()=>rows({operation:'latest'}),
    first:async(from,to)=>{
      if(!integer(from)||!integer(to)||BigInt(to)<BigInt(from))throw Error('Check the archive window.');
      return rows({operation:'first',from:String(from),to:String(to)});
    },
  };
}
