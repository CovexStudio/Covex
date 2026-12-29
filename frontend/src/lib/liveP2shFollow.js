import { explorePageKey } from './explorePageKey.js';
// A raffle ticket spend consumes the previous P2SH and locks a larger coin at a
// new script hash. Explore and the hall still name the original deploy tx, so
// they must follow that hop or the event looks spent.

import { uint64, safeUint } from './exactUint.js';
import { lockedSompiFromKas } from './deployQuote.js';
import {
  acceptedRow, boundedPageRead, p2shScript, pagePoint, samePoint, verifiedPageCoins,
} from './pageOutpoint.js';

function spends(input, point) {
  // The transaction's input position is not the previous output index.
  const refs = [];
  if (input?.previous_outpoint_hash != null) refs.push([input.previous_outpoint_hash, input.previous_outpoint_index]);
  if (input?.previousOutpoint != null) refs.push([input.previousOutpoint.transactionId, input.previousOutpoint.index]);
  if (!refs.length) refs.push([input?.transactionId, input?.index]);
  return refs.every(([txid, index]) => index != null && typeof txid === 'string' &&
    txid.length === 64 && samePoint(point, pagePoint(txid, index)));
}

function outputAddress(output) {
  return String(
    output?.script_public_key_address
    || output?.scriptPublicKeyAddress
    || output?.address
    || '',
  );
}

function txIdOf(row) {
  const ids = [row?.transaction_id, row?.transactionId, row?.tx_id].filter(v => v != null);
  const id = typeof ids[0] === 'string' ? ids[0].toLowerCase() : '';
  return ids.every(v => typeof v === 'string' && v.toLowerCase() === id) ? id : '';
}

/** Data pushes of a signature script, in order. */
export function dataPushesHex(scriptHex) {
  const h = String(scriptHex || '').toLowerCase().replace(/^0x/, '');
  if (!/^(?:[a-f0-9]{2})+$/.test(h)) return [];
  let i = 0;
  const out = [];
  while (i + 2 <= h.length) {
    const op = parseInt(h.slice(i, i + 2), 16);
    i += 2;
    let n;
    if (op >= 1 && op <= 75) n = op;
    else if (op === 0x4c) {
      if (i + 2 > h.length) return [];
      n = parseInt(h.slice(i, i + 2), 16);
      i += 2;
    } else if (op === 0x4d) {
      if (i + 4 > h.length) return [];
      n = parseInt(h.slice(i, i + 2), 16) + (parseInt(h.slice(i + 2, i + 4), 16) << 8);
      i += 4;
    } else if (op === 0x4e) {
      if (i + 8 > h.length) return [];
      n = parseInt(h.slice(i, i + 2), 16)
        + (parseInt(h.slice(i + 2, i + 4), 16) << 8)
        + (parseInt(h.slice(i + 4, i + 6), 16) << 16)
        + (parseInt(h.slice(i + 6, i + 8), 16) * 0x1000000);
      i += 8;
    } else {
      continue;
    }
    const end = i + n * 2;
    if (end > h.length) return [];
    out.push(h.slice(i, end));
    i = end;
  }
  return out;
}

export function lastDataPushHex(scriptHex) {
  const pushes = dataPushesHex(scriptHex);
  return pushes[pushes.length - 1] || '';
}

export function redeemHexFromP2shSignatureScript(scriptHex) {
  const last = lastDataPushHex(scriptHex);
  if (!last.startsWith('4d') || last.length < 8) return '';
  return last;
}

// A signature script reveals the SPENT output's redeem only. Even a
// unique P2SH output is a candidate until its own script is checked.
export function pickContinuationOutput(tx, originTxId) {
  const origin = pagePoint(originTxId);
  const txId = txIdOf(tx);
  if (!origin || !acceptedRow(tx) || !/^[0-9a-f]{64}$/.test(txId) || origin.txid === txId ||
      !Array.isArray(tx.inputs) || tx.inputs.filter(input => spends(input, origin)).length !== 1 ||
      !Array.isArray(tx.outputs)) return null;
  let candidate = null;
  for (const [index, output] of tx.outputs.entries()) {
    const address = outputAddress(output);
    const scripts = [output?.script_public_key, output?.scriptPublicKey?.scriptPublicKey, output?.scriptHex]
      .filter(v => v != null).map(v => typeof v === 'string' ? v.toLowerCase().replace(/^0000/, '') : '');
    const addresses = [output?.script_public_key_address, output?.scriptPublicKeyAddress, output?.address];
    if (!addresses.some(a => typeof a === 'string' && a.startsWith('kaspa:p')) &&
        !scripts.some(s => s.startsWith('aa20'))) continue;
    const amountSompi = uint64(output?.amount ?? output?.value);
    const expected = p2shScript(address);
    // A row may carry both RPC and explorer field names. Disagreement
    // invalidates this observation, even if one spelling looks correct.
    if (candidate || !expected || !amountSompi || scripts.some(s => s !== expected) ||
        addresses.some(a => a != null && a !== address) ||
        [output.amount, output.value].some(v => v != null && uint64(v) !== amountSompi) ||
        (output.index !== undefined && safeUint(output.index) !== index) ||
        [output.script_public_key_version, output.scriptPublicKey?.version]
          .some(v => v !== undefined && safeUint(v) !== 0)) return null;
    candidate = { txId, index, address, amountSompi };
  }
  return candidate;
}

export async function followLiveP2sh({
  originTxId, originIndex, originAddress, fetchUtxos, fetchTxs, signal, timeoutMs = 12000,
} = {}) {
  const first = pagePoint(originTxId, originIndex);
  if (!first || !p2shScript(originAddress) || typeof fetchUtxos !== 'function') return null;
  try {
    return await boundedPageRead(async readSignal => {
      let point = first;
      let address = originAddress;
      let expected;
      const seen = new Set();
      for (let hop = 0; hop <= 64; hop += 1) {
        const key = point.txid + ':' + point.index;
        if (seen.has(key) || readSignal.aborted) return null;
        seen.add(key);
        const coins = verifiedPageCoins(await fetchUtxos(address, readSignal), address);
        const exact = coins.find(coin => samePoint(point, coin));
        if (exact) {
          if (expected !== undefined && expected !== exact.amountSompi) return null;
          return { txId: point.txid, index: point.index, address, amountSompi: exact.amountSompi, hop };
        }
        if (hop === 64 || typeof fetchTxs !== 'function' || readSignal.aborted) return null;
        const rows = await fetchTxs(address, readSignal);
        if (!Array.isArray(rows)) return null;
        const spenders = rows.filter(tx => acceptedRow(tx) &&
          Array.isArray(tx.inputs) && tx.inputs.some(input => spends(input, point)));
        if (spenders.length !== 1) return null;
        const next = pickContinuationOutput(spenders[0], key);
        if (!next) return null;
        point = pagePoint(next.txId, next.index);
        address = next.address;
        expected = next.amountSompi;
      }
      return null;
    }, signal, timeoutMs);
  } catch { return null; }
}

export function followKeyOf(row) {
  return explorePageKey(row?.tx_id || row?.id, row?.outpoint_index)?.key;
}

/** Prefer the continuation coin so a ticket spend is not labelled SPENT/Settled. */
export function liveReadingWithFollow(covenant, liveBalances, follows) {
  const id = followKeyOf(covenant);
  const hop = id && follows?.[id];
  const sompi = safeUint(hop?.amountSompi ?? lockedSompiFromKas(String(hop?.kas)));
  if (sompi) {
    return { status: 'ok', sompi, kas: sompi / 1e8 };
  }
  const addr = covenant && covenant.address;
  return addr && liveBalances ? liveBalances[addr] : undefined;
}
