import { blake2b } from '@noble/hashes/blake2b';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

const hex = (s) => typeof s === 'string' && /^(?:[0-9a-f]{2})+$/i.test(s);
const hash = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/i.test(s);
export function outputIndex(value) {
  const n = typeof value === 'string' && /^(?:0|[1-9][0-9]{0,9})$/.test(value) ? Number(value) : value;
  return indexOk(n) ? n : null;
}
const indexOk = (n) => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;

export function p2shOf(script) {
  if (!hex(script)) return '';
  return 'aa20' + bytesToHex(blake2b(hexToBytes(script), { dkLen: 32 })) + '87';
}

export function instanceIndex(row) {
  const coin = row?.current_coin;
  const ix = row?.genesis_outpoint_index ?? row?.outpoint_index
    ?? (coin?.tx_id === row?.genesis_tx_id ? coin?.index : null);
  return outputIndex(ix);
}

// A transaction can fund multiple independent events. Neither the array
// position nor another output matching a lock proves this outpoint.
export function acceptedOutput(tx, id, index) {
  if (!hash(id) || tx?.is_accepted !== true || !hash(tx.transaction_id) || tx.transaction_id.toLowerCase() !== id.toLowerCase()
    || !indexOk(index) || !Array.isArray(tx.outputs)) return null;
  const matches = tx.outputs.filter((o) => outputIndex(o?.index) === index);
  if (matches.length !== 1 || !hex(matches[0].script_public_key)) return null;
  return matches[0];
}

export function sameProgram(script, prefix, stateBytes, suffix) {
  if (!hex(script) || (prefix !== '' && !hex(prefix)) || !hex(suffix)
    || !Number.isSafeInteger(stateBytes) || stateBytes < 0) return false;
  return script.length === prefix.length + 2 * stateBytes + suffix.length
    && script.toLowerCase().startsWith(prefix.toLowerCase())
    && script.toLowerCase().endsWith(suffix.toLowerCase());
}

export function matchContract(versions, redeemHex, templateHash) {
  const tables = versions.some((v) => v.table);
  const hits = [];
  for (const version of versions) {
    // Several Chess clocks can share an identical worker. Bind the worker
    // to the original table instead of selecting the first clock.
    if (tables && templateHash && version.template_hash !== templateHash) continue;
    for (const contract of [version, ...(version.linked || [])]) {
      if (contract.verified === true && sameProgram(redeemHex, contract.prefix_hex, contract.state_len, contract.suffix_hex)) {
        hits.push({ version, contract, how: 'code' });
      }
    }
  }
  return hits.length === 1 ? hits[0] : null;
}

// The API returns the complete compiler artifact. Validate its identity,
// script and declared state span before using it as event-specific evidence.
export function checkedCompilation(result, compilerPin) {
  if (!result?.success || result.compiler !== 'silverscript' || result.compiler_release !== 'pinned' || !hash(compilerPin)
    || result.compiler_sha256 !== compilerPin || !hex(result.script_hex)) return null;
  const script = result.script_hex.toLowerCase();
  const lock = p2shOf(script);
  if (!hex(result.p2sh_script_hex) || lock !== result.p2sh_script_hex.toLowerCase()) return null;
  return { script, lock };
}

export function instanceLock(result, compilerPin, row) {
  const build = checkedCompilation(result, compilerPin);
  if (!build || !hash(row?.template_hash) || build.lock.slice(4, -2) !== row.template_hash.toLowerCase()) return null;
  const current = row.redeem_hex || row.current_coin?.redeem_hex;
  if (!hex(current)) return null;
  if (current.toLowerCase() === build.script) return build.lock;
  if (row.current_coin?.tx_id === row.genesis_tx_id) return null;
  const contracts = Object.values(result.abi?.contracts || {});
  if (contracts.length !== 1) return null;
  const compiled = contracts[0]?.compiled;
  const { offset, len } = compiled?.state_span || {};
  if (!Number.isSafeInteger(offset) || offset < 1 || !Number.isSafeInteger(len) || len <= 0
    || offset + len >= build.script.length / 2 || !Array.isArray(compiled.bytecode)
    || !compiled.bytecode.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    || bytesToHex(new Uint8Array(compiled.bytecode)) !== build.script) return null;
  const prefix = build.script.slice(0, 2 * offset);
  const suffix = build.script.slice(2 * (offset + len));
  return sameProgram(current, prefix, len, suffix) ? build.lock : null;
}

// An accepted transaction proves the presence of an output at that point
// in history. Current spendability and the result of a future spend need
// separate node and witness checks.
export function makeTransactionReader(base, fetchImpl = fetch) {
  const requests = new Map();
  return function read(txid, signal) {
    if (!hash(txid)) return Promise.reject(new Error('The recorded transaction ID is invalid.'));
    if (signal?.aborted) return Promise.reject(new Error('Transaction lookup cancelled.'));
    const prior = requests.get(txid);
    if (prior && (!prior.signal?.aborted || prior.complete)) return prior.promise;
    const url = base + '/transactions/' + txid + '?inputs=true&outputs=true&resolve_previous_outpoints=no';
    const promise = fetchImpl(url, {
      signal, redirect: 'error', credentials: 'omit', headers: { accept: 'application/json' },
    }).then(async (r) => {
      if (!r.ok) throw new Error('The Kaspa index is unavailable. Try again shortly.');
      const tx = await r.json();
      if (tx?.transaction_id !== txid || tx.is_accepted !== true) throw new Error('No acceptance record for this transaction yet.');
      const hit = requests.get(txid);
      if (hit?.promise === promise) hit.complete = true;
      return tx;
    }).catch((e) => {
      if (requests.get(txid)?.promise === promise) requests.delete(txid);
      throw e;
    });
    if (requests.size >= 24) requests.delete(requests.keys().next().value);
    requests.set(txid, { signal, promise });
    return promise;
  };
}

export function asSompi(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value);
  if (!/^(?:0|[1-9][0-9]{0,19})$/.test(text) || BigInt(text) > 18446744073709551615n) return null;
  return text;
}

// The public index does not always identify a covenant on the input. In
// particular, input zero could be a fee payment. Follow an unambiguous link
// only, and stop at a gap instead of presenting a wallet chain as event data.
export function historyStep(tx, point, genesis, cid) {
  const output = acceptedOutput(tx, point.txid, point.index);
  if (!output) throw new Error('The recorded output is absent or ambiguous in this transaction.');
  if (hash(cid) && output.covenant_id && output.covenant_id !== cid) {
    throw new Error('The previous output names a different covenant.');
  }
  const value = asSompi(output.amount);
  const isOrigin = point.txid === genesis.txid;
  if (isOrigin && genesis.index !== null && point.index !== genesis.index) {
    throw new Error('The transaction links to a different funding output.');
  }
  const inputs = Array.isArray(tx.inputs) ? tx.inputs : [];
  const parents = inputs.map((input) => ({
    txid: input.previous_outpoint_hash, index: outputIndex(input.previous_outpoint_index),
    cid: input.previous_outpoint_resolved?.covenant_id, input: outputIndex(input.index),
  })).filter((p) => hash(p.txid) && p.index !== null);
  const matches = parents.filter((p) =>
    (p.txid === genesis.txid && p.index === genesis.index) || (hash(cid) && p.cid === cid));
  const auth = hash(cid) && output.covenant_id === cid ? outputIndex(output.covenant_authorizing_input) : null;
  const linked = auth === null ? matches : parents.filter((p) => p.input === auth && (!p.cid || p.cid === cid));
  const previous = isOrigin ? null : linked.length === 1 ? linked[0]
    : auth === null && inputs.length === 1 && !parents[0]?.cid ? parents[0] ?? null : null;
  const amounts = inputs.map((i) => asSompi(i.previous_outpoint_resolved?.amount));
  const outputs = tx.outputs.map((o) => asSompi(o.amount));
  const total = (a) => a.reduce((n, v) => n + BigInt(v), 0n);
  const fee = amounts.length && !amounts.includes(null) && !outputs.includes(null)
    ? total(amounts) - total(outputs) : null;
  return {
    tx_id: point.txid, index: point.index, value, previous, isOrigin, time: Number(tx.block_time) || null,
    inputs: inputs.length, outputs: tx.outputs.length, script: output.script_public_key,
    fee: fee !== null && fee >= 0n ? String(fee) : null,
  };
}
