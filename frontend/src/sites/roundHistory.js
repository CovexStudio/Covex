import { checkRoundMetadata, readPublicRound, roundFields } from '../lib/eventRound.js';
import { historicalRoundReader } from '../lib/observations/historical.js';
import { ensure, fieldsOnly, parseWire } from '../lib/observations/wire.js';
import { usdOfE8 } from './siteKinds.js';

export const HISTORY_BYTES = 2 * 1024 * 1024;
const invalid = 'Use up to 2,048 distinct signed rounds from the same event source.';

export function historyContext(row) {
  // Remount the file control and abort unfinished work when the binding changes.
  return JSON.stringify([row?.network, row?.kind, row?.covenant_id, row?.current_coin?.tx_id,
    row?.current_coin?.index, row?.redeem_hex, row?.ctor_values, row?.state?.oracle_pk]);
}

export async function importHistory(raw, row, signal) {
  signal?.throwIfAborted();
  const doc = parseWire(raw, { maxBytes: HISTORY_BYTES });
  const list = Array.isArray(doc) ? doc : doc && Object.hasOwn(doc, 'rounds')
    ? fieldsOnly(doc, ['rounds']).rounds : [doc];
  ensure(Array.isArray(list) && list.length > 0 && list.length <= 2048, invalid);
  const verify = historicalRoundReader({ scriptHex: row?.redeem_hex,
    constructorValues: row?.ctor_values, verifiedStateKey: row?.state?.oracle_pk ?? null });
  const times = new Set(), numbers = new Set(), points = [], rounds = [];
  let started = performance.now();
  for (const data of list) {
    if (performance.now() - started >= 12) {
      await new Promise(resolve => setTimeout(resolve, 0));
      started = performance.now();
    }
    signal?.throwIfAborted();
    const record = readPublicRound(JSON.stringify(data));
    roundFields(record);
    const original = { message: record.message, signature: record.signature };
    const checked = verify(original);
    checkRoundMetadata(record, checked);
    const price = usdOfE8(checked.price);
    ensure(price > 0 && !times.has(checked.time) && !numbers.has(checked.round), invalid);
    times.add(checked.time);
    numbers.add(checked.round);
    rounds.push(original);
    points.push([Number(checked.time), price, Number(checked.round)]);
  }
  // Sorting is exclusively for plotting. Preserve input order for export and
  // never infer that a record is final, uniquely eligible or a preferred spend.
  points.sort((a, b) => a[0] - b[0]);
  return { points: points.slice(-240), total: rounds.length, file: JSON.stringify({ rounds }) };
}
