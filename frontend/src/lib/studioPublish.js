// Whether a Studio page may be signed onto the index.
// A device draft stays on this device. A typed transaction id is not a binding.
// This module does not invent a witness and does not broadcast.

function seenOutpoint(value) {
  if (!value || value.seenOnNode !== true) return false;
  const txid = String(value.txid || '').trim().toLowerCase();
  const id = String(value.covenantId || '').trim().toLowerCase();
  const index = Number(value.index);
  return /^[0-9a-f]{64}$/.test(txid) && /^[0-9a-f]{64}$/.test(id) && Number.isInteger(index) && index >= 0;
}

/**
 * `network` is true only for an indexed lock the wallet can sign.
 * A program page with a node-seen state outpoint stays unpublished until that
 * outpoint is the indexed lock. There is no account.
 */
export function studioPublishDecision({ deviceOnly = false, idKind = '', lockAddress = '', stateOutpoint = null } = {}) {
  if (deviceOnly) {
    return {
      ok: true,
      network: false,
      bound: seenOutpoint(stateOutpoint) ? 'state' : '',
      reason: 'Saved on this device. This page is not published. There is no account. This page does not send KAS.',
    };
  }
  const lock = String(lockAddress || '').startsWith('kaspa:');
  const program = idKind === 'program';
  if (lock && !program) {
    return { ok: true, network: true, bound: 'lock', reason: '' };
  }
  if (program && seenOutpoint(stateOutpoint)) {
    return {
      ok: false,
      network: false,
      bound: 'state',
      reason: 'The node returned this state outpoint. This page is not in the index, so it is not published. There is no account. This page does not send KAS.',
    };
  }
  if (program || !lock) {
    return {
      ok: false,
      network: false,
      bound: '',
      reason: 'Publish needs the lock Kaspa holds, or a state outpoint the node returned. A typed transaction id is not published. This page does not send KAS.',
    };
  }
  return { ok: true, network: true, bound: 'lock', reason: '' };
}
