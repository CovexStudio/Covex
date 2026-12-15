// Read one funding coin from a node response. A typed transaction id is not enough.
// This module does not broadcast.

import { normalizeScriptHex } from './kaspaScript.js';

function scriptHexOf(raw) {
  const hex = normalizeScriptHex(typeof raw === 'string' ? raw : (raw?.scriptPublicKey || raw?.script || raw?.script_public_key || ''));
  if (!hex || !/^[0-9a-f]+$/.test(hex) || hex.length % 2 !== 0) return '';
  if (hex.length > 4 && hex.startsWith('0000') && /^(?:20|21|aa)/.test(hex.slice(4))) return hex.slice(4);
  return hex;
}

function amountText(value) {
  if (typeof value === 'bigint') return value >= 0n ? value.toString(10) : '';
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? String(value) : '';
  const text = String(value ?? '').trim();
  return /^\d+$/.test(text) ? BigInt(text).toString(10) : '';
}

function outputList(tx) {
  if (Array.isArray(tx?.outputs)) return tx.outputs;
  if (Array.isArray(tx?.transaction?.outputs)) return tx.transaction.outputs;
  return [];
}

function txIdOf(tx, fallback) {
  const id = normalizeScriptHex(tx?.transaction_id || tx?.transactionId || tx?.txId || fallback);
  return /^[0-9a-f]{64}$/.test(id) ? id : '';
}

/**
 * The output the node returned, or null when that response has no such output.
 * This does not decide that the coin is unspent.
 */
export function outputFromTransaction(tx, index, txid) {
  const at = Number(index);
  if (!Number.isInteger(at) || at < 0) return null;
  const rows = outputList(tx);
  const row = rows.find((item) => Number(item?.index) === at) || rows[at];
  if (!row || Number(row.index ?? at) !== at) return null;
  const scriptHex = scriptHexOf(row.script_public_key || row.scriptPublicKey);
  const amountSompi = amountText(row.amount ?? row.value);
  if (!scriptHex || !amountSompi) return null;
  const id = txIdOf(tx, txid);
  if (!id) return null;
  return {
    txid: id,
    index: at,
    amountSompi,
    scriptHex,
    address: typeof row.script_public_key_address === 'string' ? row.script_public_key_address : (row.address || ''),
  };
}

/**
 * Confirm the coin is still unspent. `utxos` is the list from the address read.
 * A transaction output that is not in that list does not become a covenant id.
 */
export function unspentFundingCoin(output, utxos) {
  if (!output) return null;
  const rows = Array.isArray(utxos) ? utxos : [];
  const coin = rows.find((row) => {
    const id = normalizeScriptHex(row?.txid || row?.transactionId || row?.outpoint?.transactionId);
    const index = Number(row?.index ?? row?.outpoint?.index);
    return id === output.txid && index === output.index;
  });
  if (!coin) return null;
  const amountSompi = amountText(coin.amountSompi ?? coin?.utxoEntry?.amount);
  if (!amountSompi || amountSompi !== output.amountSompi) return null;
  const scriptHex = scriptHexOf(coin.scriptHex) || output.scriptHex;
  if (!scriptHex) return null;
  return {
    txid: output.txid,
    index: output.index,
    amountSompi,
    scriptHex,
    scriptVersion: 0,
    seenOnNode: true,
  };
}
