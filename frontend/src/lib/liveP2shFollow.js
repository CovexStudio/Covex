// A raffle ticket spend consumes the previous P2SH and locks a larger coin at a
// new script hash. Explore and the hall still name the original deploy tx, so
// they must follow that hop or the event looks spent.

function prevOutpoint(input) {
  const nested = input?.previousOutpoint && typeof input.previousOutpoint === 'object'
    ? input.previousOutpoint
    : null;
  const tx = String(
    input?.previous_outpoint_hash
    || nested?.transactionId
    || input?.transactionId
    || '',
  ).toLowerCase();
  const index = Number(
    input?.previous_outpoint_index
    ?? nested?.index
    ?? input?.index
    ?? 0,
  );
  return { tx, index };
}

function outputAddress(output) {
  return String(
    output?.script_public_key_address
    || output?.scriptPublicKeyAddress
    || output?.address
    || '',
  );
}

function outputAmount(output) {
  const raw = output?.amount ?? output?.value ?? 0;
  try {
    const n = BigInt(String(raw));
    return n > 0n ? n : 0n;
  } catch {
    return 0n;
  }
}

function txIdOf(row) {
  return String(row?.transaction_id || row?.transactionId || row?.tx_id || '').toLowerCase();
}

/** Data pushes of a signature script, in order. */
export function dataPushesHex(scriptHex) {
  const h = String(scriptHex || '').toLowerCase().replace(/^0x/, '');
  if (!h || h.length % 2) return [];
  let i = 0;
  const out = [];
  while (i + 2 <= h.length) {
    const op = parseInt(h.slice(i, i + 2), 16);
    i += 2;
    let n = 0;
    if (op >= 1 && op <= 75) n = op;
    else if (op === 0x4c) {
      if (i + 2 > h.length) break;
      n = parseInt(h.slice(i, i + 2), 16);
      i += 2;
    } else if (op === 0x4d) {
      if (i + 4 > h.length) break;
      n = parseInt(h.slice(i, i + 2), 16) + (parseInt(h.slice(i + 2, i + 4), 16) << 8);
      i += 4;
    } else if (op === 0x4e) {
      if (i + 8 > h.length) break;
      n = parseInt(h.slice(i, i + 2), 16)
        + (parseInt(h.slice(i + 2, i + 4), 16) << 8)
        + (parseInt(h.slice(i + 4, i + 6), 16) << 16)
        + (parseInt(h.slice(i + 6, i + 8), 16) << 24);
      i += 8;
    } else {
      continue;
    }
    const end = i + n * 2;
    if (end > h.length) break;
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

function signatureScriptOf(tx) {
  const input = Array.isArray(tx?.inputs) ? tx.inputs[0] : null;
  return String(input?.signature_script || input?.signatureScript || input?.script_sig || '');
}

export function pickContinuationOutput(tx, originTxId) {
  const origin = String(originTxId || '').split(':')[0].toLowerCase();
  if (!origin || !/^[0-9a-f]{64}$/.test(origin) || !tx) return null;
  const inputs = Array.isArray(tx.inputs) ? tx.inputs : [];
  const spends = inputs.some((input) => prevOutpoint(input).tx === origin);
  if (!spends) return null;
  const outputs = Array.isArray(tx.outputs) ? tx.outputs : [];
  let best = null;
  for (const output of outputs) {
    const address = outputAddress(output);
    const amountSompi = outputAmount(output);
    if (!address.startsWith('kaspa:p') || amountSompi <= 0n) continue;
    if (!best || amountSompi > best.amountSompi) {
      best = { txId: txIdOf(tx), address, amountSompi };
    }
  }
  if (best) {
    const redeemHex = redeemHexFromP2shSignatureScript(signatureScriptOf(tx));
    if (redeemHex) best.redeemHex = redeemHex;
  }
  return best;
}

export async function followLiveP2sh({
  originTxId,
  originAddress,
  fetchUtxos,
  fetchTxs,
} = {}) {
  const origin = String(originTxId || '').split(':')[0].toLowerCase();
  const address = String(originAddress || '').trim();
  if (!origin || !address) return null;
  if (typeof fetchUtxos === 'function') {
    try {
      const utxos = await fetchUtxos(address);
      const rows = Array.isArray(utxos) ? utxos : [];
      let total = 0n;
      for (const row of rows) {
        try { total += BigInt(row.amountSompi ?? row.amount ?? 0); } catch { /* skip */ }
      }
      if (total > 0n) {
        return {
          txId: String(rows[0]?.txid || origin).toLowerCase(),
          address,
          amountSompi: total,
          hop: 0,
        };
      }
    } catch { /* try the spend hop */ }
  }
  if (typeof fetchTxs !== 'function') return null;
  let currentId = origin;
  let currentAddr = address;
  for (let hopCount = 1; hopCount <= 64; hopCount += 1) {
    let txs = [];
    try {
      txs = await fetchTxs(currentAddr);
    } catch {
      return null;
    }
    let next = null;
    for (const tx of (Array.isArray(txs) ? txs : [])) {
      const hop = pickContinuationOutput(tx, currentId);
      if (hop) {
        next = hop;
        break;
      }
    }
    if (!next) return null;
    if (typeof fetchUtxos === 'function') {
      try {
        const utxos = await fetchUtxos(next.address);
        const rows = Array.isArray(utxos) ? utxos : [];
        let total = 0n;
        for (const row of rows) {
          try { total += BigInt(row.amountSompi ?? row.amount ?? 0); } catch { /* skip */ }
        }
        if (total > 0n) return { ...next, amountSompi: total, hop: hopCount };
      } catch { /* keep walking */ }
    } else {
      return { ...next, hop: hopCount };
    }
    currentId = next.txId;
    currentAddr = next.address;
  }
  return null;
}

export function followKeyOf(row) {
  return String(row?.tx_id || row?.id || '').split(':')[0].toLowerCase();
}

/** Prefer the continuation coin so a ticket spend is not labelled SPENT/Settled. */
export function liveReadingWithFollow(covenant, liveBalances, follows) {
  const id = followKeyOf(covenant);
  const hop = follows && follows[id];
  if (hop && Number(hop.kas) > 0) {
    const kas = Number(hop.kas);
    return { status: 'ok', sompi: Math.round(kas * 1e8), kas };
  }
  const addr = covenant && covenant.address;
  return addr && liveBalances ? liveBalances[addr] : undefined;
}
