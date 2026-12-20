// Public index evidence only. Keep the explicit transaction positions. Neither
// array order nor a missing amount coerced to zero is suitable for accounting.
export const hash = s => typeof s === 'string' && /^[a-f0-9]{64}$/i.test(s);
export const hex = s => typeof s === 'string' && /^(?:[a-f0-9]{2})+$/i.test(s);
const id = s => hash(s) ? s.toLowerCase() : null;
export const indexOk = n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;
export function outputIndex(value) {
  const n = typeof value === 'string' && /^(?:0|[1-9][0-9]{0,9})$/.test(value) ? Number(value) : value;
  return indexOk(n) ? n : null;
}

const MAX = 18446744073709551615n;
export function asSompi(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value);
  return /^(?:0|[1-9][0-9]{0,19})$/.test(text) && BigInt(text) <= MAX ? text : null;
}

const validSequence = (rows, count) => rows.length > 0
  && (count == null || rows.length === outputIndex(count))
  && rows.every((r, i) => r.position === i);
const lock = s => typeof s === 'string' && s.length <= 20000 && hex(s) ? s.toLowerCase() : null;
const order = (a, b) => a.position - b.position;
export const pointKey = p => p?.txid + ':' + p?.index;
const MAX_ROWS = 256;

// Deliberately exclude payloads, witnesses and unbounded text from the view.
export function indexedValues(tx, expectedId) {
  const txid = id(tx?.transaction_id);
  if (!txid || txid !== id(expectedId) || tx?.is_accepted !== true) return null;
  const rawIn = Array.isArray(tx.inputs) ? tx.inputs : [];
  const rawOut = Array.isArray(tx.outputs) ? tx.outputs : [];
  const inputs = rawIn.slice(0, MAX_ROWS).map(i => {
    const prev = i?.previous_outpoint_resolved;
    const source = id(i?.previous_outpoint_hash);
    const index = outputIndex(i?.previous_outpoint_index);
    const value = asSompi(prev?.amount ?? i?.previous_outpoint_amount);
    const cid = id(prev?.covenant_id ?? i?.covenant_id);
    const invalid = !source || source === txid || index == null
      || (i?.previous_outpoint_amount != null && (value == null || asSompi(i.previous_outpoint_amount) !== value))
      || (i?.covenant_id != null && (cid == null || cid !== id(i.covenant_id)))
      || (prev?.covenant_id != null && cid == null)
      || (prev?.transaction_id != null && id(prev.transaction_id) !== source)
      || (prev?.index != null && outputIndex(prev.index) !== index)
      || (prev?.amount != null && value == null)
      || (prev?.script_public_key != null && !lock(prev.script_public_key));
    return { position: outputIndex(i?.index), txid: source, index, value: invalid ? null : value,
      script: lock(prev?.script_public_key), cid, invalid };
  }).sort(order);
  const outputs = rawOut.slice(0, MAX_ROWS).map(o => ({
    position: outputIndex(o?.index), value: asSompi(o?.amount), script: lock(o?.script_public_key),
    cid: id(o?.covenant_id), auth: outputIndex(o?.covenant_authorizing_input),
  })).sort(order);
  const truncated = rawIn.length > MAX_ROWS || rawOut.length > MAX_ROWS;
  const inputsComplete = !truncated && tx.truncated !== true && tx.is_partial !== true
    && validSequence(inputs, tx.input_count ?? tx.inputs_count)
    && !inputs.some(i => i.invalid)
    && new Set(inputs.map(pointKey)).size === inputs.length;
  const complete = inputsComplete && validSequence(outputs, tx.output_count ?? tx.outputs_count)
    && !outputs.some(o => o.value == null || !o.script);
  const time = Number.isSafeInteger(tx.block_time) && tx.block_time > 0 && tx.block_time <= 8640000000000000
    ? tx.block_time : null;
  return { txid, inputs, outputs, inputsComplete, complete, truncated, time };
}

export function onlyOutput(record, index) {
  const hits = record?.outputs.filter(o => o.position === index);
  return index != null && hits?.length === 1 ? hits[0] : null;
}

// A parent amount may be known from its own previously loaded accepted
// transaction. Never fill gaps from a project declaration or the live balance.
export function transactionTotals(record, parents = []) {
  const unavailable = reason => ({ fee: null, reason });
  if (!record?.complete) return unavailable('Incomplete or ambiguous input and output records.');
  const amounts = [];
  for (const input of record.inputs) {
    const refs = parents.filter(r => r?.txid === input.txid);
    const prev = onlyOutput(refs[0], input.index);
    if (refs.length > 1 || (refs.length && (!refs[0].complete || !prev || prev.value == null))
      || (prev && ((input.value != null && input.value !== prev.value)
        || (input.script && input.script !== prev.script) || (input.cid && prev.cid && input.cid !== prev.cid)))) {
      return unavailable('Conflicting previous output records.');
    }
    const value = input.value ?? prev?.value;
    if (value == null) return unavailable('Missing previous output amounts.');
    amounts.push(value);
  }
  const totalIn = amounts.reduce((sum, value) => sum + BigInt(value), 0n);
  const totalOut = record.outputs.reduce((sum, o) => sum + BigInt(o.value), 0n);
  if (totalIn > MAX || totalOut > totalIn) return unavailable('Inconsistent transaction totals.');
  return { fee: String(totalIn - totalOut), totalIn: String(totalIn), totalOut: String(totalOut) };
}
