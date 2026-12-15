// Decide a post for the named amount-state redeem.
// No node is connected. This module does not submit on any network.

import { AMOUNT_REDEEM_HEX } from './covenantTx.js';

export const TESTNET_POST_ENABLED = false;

function clean(value) {
  return String(value || '').replace(/\s+/g, '').toLowerCase();
}

export function decideTestnetPost({ enabled = TESTNET_POST_ENABLED, network, scriptHex, signature } = {}) {
  const closed = { ok: false, submitted: false, broadcast: false, fundable: false };
  if (enabled !== true) {
    return {
      ...closed,
      reason: 'No node is connected. A signature is required before any submit. This page does not submit.',
    };
  }
  if (!String(signature || '').trim()) {
    return { ...closed, reason: 'A signature is required. This page does not submit.' };
  }
  if (clean(scriptHex) !== AMOUNT_REDEEM_HEX) {
    return { ...closed, reason: 'The script is not the named amount-state redeem. This page does not submit.' };
  }
  return {
    ok: true,
    submitted: false,
    broadcast: false,
    fundable: false,
    reason: 'The named script and a signature are present. No node is connected. This page does not submit.',
  };
}

export function rememberPost(store, record) {
  const id = clean(record?.covenantId);
  if (id.length !== 64) return { ok: false, error: 'An id is 64 hex characters.' };
  const next = { ...(store || {}) };
  next[id] = {
    covenantId: id,
    txId: clean(record.txId),
    scriptHash: clean(record.scriptHash),
    address: String(record.address || ''),
  };
  return { ok: true, store: next };
}

export function readPost(store, covenantId) {
  const id = clean(covenantId);
  const row = store && store[id];
  if (!row) return { ok: false, sentence: 'This id is not in the testnet post index.' };
  return {
    ok: true,
    record: row,
    sentence: `Posted id ${row.covenantId}. Transaction ${row.txId}. This lookup does not decode extra state beyond the bytes that were posted.`,
  };
}
