// Looks up an id in the Covex index. It does not decode covenant state and it does not fund.

import { apiUrl } from './apiBase.js';
import { LOCAL_COVENANT_ID } from './covenantSpendBytes.js';

export { LOCAL_COVENANT_ID };

export async function lookupCovenantId(id, fetchImpl = globalThis.fetch) {
  const clean = String(id || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) {
    return { found: false, sentence: 'An id is 64 hex characters.' };
  }
  if (typeof fetchImpl !== 'function') {
    return { found: false, sentence: 'The Covex index did not answer.' };
  }
  let response;
  try {
    response = await fetchImpl(apiUrl(`/covenants/${clean}`));
  } catch {
    return { found: false, sentence: 'The Covex index did not answer.' };
  }
  if (!response || response.status === 404) {
    return { found: false, sentence: 'This id is not in the Covex index.' };
  }
  if (!response.ok) {
    return { found: false, sentence: 'The Covex index did not return this id.' };
  }
  let body = {};
  try {
    body = await response.json();
  } catch {
    body = {};
  }
  const record = body && typeof body.covenant === 'object' && body.covenant ? body.covenant : body;
  const name = typeof record?.name === 'string' && record.name ? record.name : 'Indexed covenant';
  const tx = typeof record?.tx_id === 'string' && record.tx_id ? record.tx_id : clean;
  return {
    found: true,
    name,
    txId: tx,
    sentence: `${name} is in the Covex index as ${tx}. This lookup does not decode covenant state.`,
  };
}
