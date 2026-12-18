// Read an indexed covenant coin. The covenant id comes from the node output.
// The coin is live only when a second read lists the same output, index, and
// amount, and the index revealed the script. This module does not broadcast
// and does not invent a transaction id.

import { normalizeScriptHex, p2shLockHex } from './kaspaScript.js';
import { apiUrl } from './apiBase.js';
import { fetchAddressUtxos, fetchTransaction } from './kaspaPublicApi.js';
import { outputFromTransaction } from './readFundingOutpoint.js';

const SIMULATION_ID = '07'.repeat(32);

function hexId(raw) {
  const id = normalizeScriptHex(raw);
  return /^[0-9a-f]{64}$/.test(id) ? id : '';
}

function lockHex(raw) {
  const hex = normalizeScriptHex(typeof raw === 'string' ? raw : (raw?.scriptPublicKey || raw?.script || raw?.script_public_key || ''));
  if (!hex || !/^[0-9a-f]+$/.test(hex) || hex.length % 2 !== 0) return '';
  if (hex.length > 4 && hex.startsWith('0000') && /^(?:20|21|aa)/.test(hex.slice(4))) return hex.slice(4);
  return hex;
}

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function outputRows(tx) {
  if (Array.isArray(tx?.outputs)) return tx.outputs;
  if (Array.isArray(tx?.transaction?.outputs)) return tx.transaction.outputs;
  return [];
}

function amountText(value) {
  if (typeof value === 'bigint') return value >= 0n ? value.toString(10) : '';
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? String(value) : '';
  const text = String(value ?? '').trim();
  return /^\d+$/.test(text) ? BigInt(text).toString(10) : '';
}

function closed(reason, seenCovenantId = '') {
  return {
    live: false,
    covenantId: '',
    seenCovenantId,
    utxo: null,
    revealedScript: '',
    amountSompi: '',
    transactionId: '',
    sendsKas: false,
    submit: false,
    broadcast: false,
    signable: false,
    reason,
  };
}

function rowAt(tx, index) {
  const at = Number(index);
  if (!Number.isInteger(at) || at < 0) return null;
  const rows = outputRows(tx);
  const row = rows.find((item) => Number(item?.index) === at) || rows[at];
  if (!row || Number(row.index ?? at) !== at) return null;
  return row;
}

function nodeCovenantId(row) {
  const id = hexId(row?.covenant_id || row?.covenantId || row?.covenant?.covenantId || row?.covenant?.covenant_id);
  return id && id !== SIMULATION_ID ? id : '';
}

/** Output index from the index row, or the one output whose lock matches. */
export function indexedOutputIndex(index, tx) {
  const raw = index?.outpoint_index;
  if (raw !== undefined && raw !== null && raw !== '') {
    const at = Number(raw);
    return Number.isInteger(at) && at >= 0 ? at : null;
  }
  const lock = lockHex(index?.script_hex);
  if (!lock) return null;
  const hits = outputRows(tx).filter((row, ordinal) => {
    const at = Number(row?.index ?? ordinal);
    return lockHex(row?.script_public_key || row?.scriptPublicKey) === lock && Number.isInteger(at);
  });
  if (hits.length !== 1) return null;
  const row = hits[0];
  const ordinal = outputRows(tx).indexOf(row);
  return Number(row.index ?? ordinal);
}

function revealOf(index, lock) {
  const hex = lockHex(index?.redeem_script_hex);
  if (!hex || hex === lock) return { hex: '', mismatch: false };
  if (lock.length === 70 && lock.startsWith('aa20') && lock.endsWith('87') && p2shLockHex(hexToBytes(hex)) !== lock) {
    return { hex: '', mismatch: true };
  }
  return { hex, mismatch: false };
}

function sameCoin(output, row) {
  const id = normalizeScriptHex(row?.txid || row?.transactionId || row?.outpoint?.transactionId);
  const index = Number(row?.index ?? row?.outpoint?.index);
  return id === output.txid && index === output.index;
}

/**
 * Two node reads plus the index row. `utxos` is the second read. Omitting it
 * is one read, and one read is not a live coin. Deploy-time amount_kaspa is ignored.
 */
export function liveCoinFromReads({ askedId, index, transaction, utxos }) {
  const asked = hexId(askedId);
  const txid = hexId(index?.tx_id || index?.txId);
  if (!asked || !txid) {
    return closed('The index did not return that covenant. This page does not send KAS.');
  }
  if (asked === SIMULATION_ID) {
    return closed('The local simulation id is not a live coin. This page does not send KAS.');
  }
  if (index?.reorged || transaction?.is_accepted === false || transaction?.isAccepted === false ||
      transaction?.pending || transaction?.reorged) {
    return closed('The transaction is pending or no longer accepted. Refresh after the node confirms its status.');
  }
  const seenTx = hexId(transaction?.transaction_id || transaction?.transactionId || transaction?.txId);
  if (!seenTx || seenTx !== txid) {
    return closed('The transaction is not the indexed output. This page does not send KAS.');
  }
  const at = indexedOutputIndex(index, transaction);
  if (at === null) {
    return closed('The node did not return one indexed output. This page does not send KAS.');
  }
  const row = rowAt(transaction, at);
  const output = outputFromTransaction(transaction, at, txid);
  if (!row || !output?.address) {
    return closed('The node did not return that output. An amount that is not a decimal string is refused. This page does not send KAS.');
  }
  const seenCovenantId = nodeCovenantId(row);
  if (!seenCovenantId) {
    return closed('The output has no covenant id. This page does not invent one. This page does not send KAS.');
  }
  if (asked !== seenCovenantId && asked !== txid) {
    return closed('The output names a different covenant id. This page does not send KAS.', seenCovenantId);
  }
  const lock = lockHex(index?.script_hex);
  if (!lock || lock !== output.scriptHex) {
    return closed('The transaction output is not the indexed lock. This page does not send KAS.', seenCovenantId);
  }
  const indexAddress = String(index?.p2sh_address || index?.address || '').trim();
  if (indexAddress && indexAddress !== output.address) {
    return closed('The output address is not the indexed address. This page does not send KAS.', seenCovenantId);
  }
  if (!Array.isArray(utxos)) {
    return closed('One read is not a live coin. This page does not send KAS.', seenCovenantId);
  }
  const spent = typeof index?.spent_tx_id === 'string' && index.spent_tx_id.trim() !== '';
  const listed = utxos.find((item) => sameCoin(output, item));
  if (!listed) {
    const spentText = spent ? 'The index records a spend. ' : '';
    const reveal = revealOf(index, lock);
    const revealText = reveal.hex
      ? 'The index revealed the script. '
      : 'The index did not reveal the script. ';
    return closed(`${spentText}The address read did not list that coin. It is not unspent. ${revealText}The deploy-time amount is not the balance. This page does not send KAS.`, seenCovenantId);
  }
  if (listed.pending || listed.reorged || listed.is_accepted === false || listed.isAccepted === false ||
      (listed.covenantId && listed.covenantId !== seenCovenantId)) {
    return closed('The second read has no confirmed matching covenant context. Refresh before using this coin.', seenCovenantId);
  }
  const secondAmount = amountText(listed.amountSompi ?? listed?.utxoEntry?.amount);
  if (!secondAmount) {
    return closed('The second read amount is not a decimal string. This page does not send KAS.', seenCovenantId);
  }
  if (secondAmount !== output.amountSompi) {
    return closed('The second read does not name the same amount. This page does not send KAS.', seenCovenantId);
  }
  const listedLock = lockHex(listed.scriptHex || listed.script_public_key || listed.scriptPublicKey || listed?.utxoEntry?.scriptPublicKey);
  if (listedLock && listedLock !== output.scriptHex) {
    return closed('The second read does not name the same lock. This page does not send KAS.', seenCovenantId);
  }
  if (spent) {
    return closed('The index records a spend. This page does not show a live coin. This page does not send KAS.', seenCovenantId);
  }
  const reveal = revealOf(index, lock);
  if (reveal.mismatch) {
    return closed('The revealed script does not hash to this lock. This page does not send KAS.', seenCovenantId);
  }
  if (!reveal.hex) {
    return closed('The second read names the same output, index, and amount. The index did not reveal the script, so this is not a live coin. The state inside the lock is not visible. This page does not send KAS.', seenCovenantId);
  }
  return {
    live: true,
    covenantId: seenCovenantId,
    seenCovenantId,
    utxo: {
      txid: output.txid,
      index: output.index,
      amountSompi: secondAmount,
      scriptHex: output.scriptHex,
    },
    revealedScript: reveal.hex,
    amountSompi: secondAmount,
    transactionId: '',
    sendsKas: false,
    submit: false,
    broadcast: false,
    signable: false,
    reason: 'The second read names the same output, index, and amount. The index revealed the script. This read is not a spend. This page does not send KAS.',
  };
}

export async function fetchCovenantIndex(covenantId, fetchImpl = globalThis.fetch) {
  const id = hexId(covenantId);
  if (!id) throw new Error('Enter the covenant id from the index.');
  if (typeof fetchImpl !== 'function') throw new Error('The index did not return that covenant.');
  const response = await fetchImpl(apiUrl(`/covenants/${encodeURIComponent(id)}`));
  if (!response || response.ok !== true) throw new Error('The index did not return that covenant.');
  return response.json();
}

/**
 * Index row, then the transaction, then the address coins. Both node reads
 * are required. This does not sign and does not broadcast.
 */
export async function readIndexedCoin({
  covenantId,
  fetchIndex = fetchCovenantIndex,
  fetchTx = (txid) => fetchTransaction(txid, 'mainnet', undefined, { fallback: false }),
  fetchUtxos = (address) => fetchAddressUtxos(address, 'mainnet', undefined, { fallback: false }),
} = {}) {
  const asked = hexId(covenantId);
  if (!asked || asked === SIMULATION_ID) {
    return closed('Enter the covenant id from the index. A typed id alone is not a live coin. This page does not send KAS.');
  }
  if (typeof fetchIndex !== 'function' || typeof fetchTx !== 'function' || typeof fetchUtxos !== 'function') {
    return closed('One read is not a live coin. This page does not send KAS.');
  }
  let body;
  try {
    body = await fetchIndex(asked);
  } catch (error) {
    return closed(error?.message || 'The index did not return that covenant. This page does not send KAS.');
  }
  const index = body?.covenant && typeof body.covenant === 'object' ? body.covenant : body;
  const txid = hexId(index?.tx_id || index?.txId);
  if (!txid) return closed('The index did not return that covenant. This page does not send KAS.');
  let transaction;
  try {
    transaction = await fetchTx(txid);
  } catch (error) {
    return closed(error?.message || 'The node did not return that transaction. This page does not send KAS.');
  }
  const output = outputFromTransaction(transaction, indexedOutputIndex(index, transaction), txid);
  if (!output?.address) {
    return liveCoinFromReads({ askedId: asked, index, transaction, utxos: undefined });
  }
  let utxos;
  try {
    utxos = await fetchUtxos(output.address);
  } catch (error) {
    return closed(error?.message || 'The second read did not return. One read is not a live coin. This page does not send KAS.');
  }
  return liveCoinFromReads({ askedId: asked, index, transaction, utxos });
}
