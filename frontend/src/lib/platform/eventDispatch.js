// An event can return the exact spend released by the trusted host. Keep
// only its digest, locally in this document, until it is consumed or expires.
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { canonical } from './partialSpend.js';
import { submitCovenantSpend } from '../submitCovenantSpend.js';

function snapshot(body) {
  if (!body?.transaction || body.network !== 'mainnet' ||
      (body.check_only !== undefined && typeof body.check_only !== 'boolean')) {
    throw new Error('Review a complete Kaspa mainnet transaction first.');
  }
  const wire = JSON.stringify(body);
  if (!wire || wire.length > 512 * 1024) throw new Error('The event transaction is too large.');
  const copy = JSON.parse(wire);
  if (canonical(copy) !== canonical(body)) throw new Error('The transaction must contain plain JSON data.');
  const check = copy.check_only === true;
  delete copy.check_only;
  const id = bytesToHex(sha256(new TextEncoder().encode(canonical(copy))));
  return { copy, id, check };
}

export function createEventDispatch({ now = Date.now, timeout = 120000, submit = submitCovenantSpend } = {}) {
  const permits = new Map();
  function valid(permit, signal) {
    const age = now() - permit.started;
    return permit.signal === signal && !signal.aborted && age >= 0 && age < timeout;
  }
  function release(body, signal) {
    signal.throwIfAborted();
    const { id, check } = snapshot(body);
    if (check) return;
    for (const [key, permit] of permits) if (!valid(permit, signal)) permits.delete(key);
    if (permits.size >= 8) permits.delete(permits.keys().next().value);
    permits.set(id, { signal, started: now() });
  }
  async function send({ body, check_only: checkOnly = false }, signal) {
    signal.throwIfAborted();
    if (typeof checkOnly !== 'boolean') throw new Error('Select whether to test or submit.');
    const { id, copy, check } = snapshot(body);
    if (checkOnly) return submit({ ...copy, check_only: true }, { signal });
    const permit = permits.get(id);
    if (check || !permit || !valid(permit, signal)) {
      throw new Error('No current approval matches this transaction. Review it again before submitting.');
    }
    // Consume before the first await. Repeating send cannot race the check.
    permits.delete(id);
    await submit({ ...copy, check_only: true }, { signal });
    signal.throwIfAborted();
    if (!valid(permit, signal)) throw new Error('Approval expired during the check. Review the transaction again.');
    return submit(copy, { signal });
  }
  return { release, send, clear: () => permits.clear() };
}
