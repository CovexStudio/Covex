// Independent observations are separate from the public project and approval
// ID. Refreshing time never alters an outpoint, witness, fee or recipient.
import { readSpendJson } from '../../src/lib/spendJson.js';

export const MAX_RECORD = 32768;
const LIFETIME = 15 * 60 * 1000;
const fields = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj,k));
const hash = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x) && !/^0+$/.test(x);
const score = x => typeof x === 'string' && /^[1-9]\d{0,19}$/.test(x) && BigInt(x) <= 0xffffffffffffffffn;
const check = (ok, message) => { if (!ok) throw Error(message); };
const point = c => c.txid + ':' + c.index;
const expired = 'The coin check expired or the clock changed. Obtain a fresh independent coin record and review again.';

export function readProjectEvidence(text, count) {
  const data = readSpendJson(text, MAX_RECORD);
  check(fields(data,['network','coins','observation']) && data.network === 'mainnet' && Array.isArray(data.coins) &&
    data.coins.length === count && count >= 1 && count <= 8,
    'Supply a current independent mainnet coin record with one row per input.');
  const o = data.observation;
  check(fields(o,['schema','tipHash','tipDaaScore','observedAtMs','synced']) &&
    o.schema === 'covex.unspent.v1' && hash(o.tipHash) && score(o.tipDaaScore) && o.synced === true &&
    Number.isSafeInteger(o.observedAtMs) && o.observedAtMs > 0,
    'Obtain a current independent coin record from a synchronized mainnet node.');
  const coins = new Map();
  for (const c of data.coins) {
    check(c?.unspent === true, 'An input is spent or its status is missing. Check the original outpoint and any successor.');
    check(fields(c,['txid','index','amountSompi','version','scriptHex','isCoinbase','covenantId','unspent','blockDaaScore']) &&
      hash(c.txid) && Number.isInteger(c.index) && c.index >= 0 && c.index <= 0xffffffff &&
      score(c.blockDaaScore) && BigInt(c.blockDaaScore) <= BigInt(o.tipDaaScore) &&
      typeof c.amountSompi === 'string' && /^[1-9]\d{0,18}$/.test(c.amountSompi) && BigInt(c.amountSompi) <= 2100000000000000000n &&
      c.version === 0 && c.isCoinbase === false && c.covenantId === null &&
      typeof c.scriptHex === 'string' && /^aa20[a-f0-9]{64}87$/.test(c.scriptHex),
    'Use unbound v0 P2SH records, lowercase hex, exact whole sompi and the confirmed output DAA score.');
    check(!coins.has(point(c)), 'The independent record repeats an outpoint.');
    // Preserve the original approval identity across a new observation.
    coins.set(point(c), {
      txid:c.txid, index:c.index, amountSompi:c.amountSompi, version:0,
      scriptHex:c.scriptHex, isCoinbase:false, covenantId:null,
    });
  }
  const expiresAt = o.observedAtMs + LIFETIME;
  let previous = o.observedAtMs;
  let stale = false;
  const observers = new Set();
  // A suspended tab can receive a click before its timeout. Both paths retire
  // the same review immediately, even if the clock is later corrected.
  const expire = () => {
    stale = true;
    for (const notify of observers) notify();
  };
  const assertCurrent = () => {
    const now = Date.now();
    if (!Number.isSafeInteger(now) || now < previous || now >= expiresAt) expire();
    previous = now;
    check(!stale,expired);
  };
  const watch = onExpiry => {
    assertCurrent();
    const timer = setTimeout(expire, Math.max(0, expiresAt - Date.now()));
    const stop = () => {
      clearTimeout(timer);
      observers.delete(notify);
    };
    const notify = () => { stop(); onExpiry(expired); };
    observers.add(notify);
    return stop;
  };
  assertCurrent();
  const summary = 'Unspent at ' + new Date(o.observedAtMs).toISOString() + ' · DAA ' + o.tipDaaScore +
    ' · Tip ' + o.tipHash + '. Save your work before ' + new Date(expiresAt).toISOString() +
    '. Check each output again before signing or submitting.';
  return { coins, snapshot:Object.freeze({expiresAt, summary, assertCurrent, watch}) };
}

export function matchSingleCoin(text, coin) {
  const {coins, snapshot} = readProjectEvidence(text, 1);
  const c = coins.get(point(coin));
  check(c && c.amountSompi === coin.amountSompi &&
    (coin.scriptHex === c.scriptHex || coin.scriptHex === '0000'+c.scriptHex),
    'The previous output, amount or lock differs from the independent coin record.');
  return snapshot;
}
