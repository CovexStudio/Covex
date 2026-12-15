// Named-attestor bookings (Koracle on this host). A paid request publishes two
// blake2b hashes. The winning secret is revealed after the deadline. Covex
// never holds that secret. The script binds the hashes, not a signing key.

import { apiUrl } from './apiBase.js';

export function parseRequestId(raw) {
  const id = String(raw || '').trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(id)) {
    throw new Error('Paste the 64-character attestor request id.');
  }
  return id;
}

export function parseHashlocks(body) {
  if (!body || body.ok === false) {
    throw new Error(body?.error || 'The attestor did not return hashes for this request.');
  }
  const locks = body.hashlocks;
  if (!Array.isArray(locks) || locks.length < 2) {
    throw new Error('This request does not have two outcome hashes yet.');
  }
  const hashA = String(locks[0] || '').toLowerCase();
  const hashB = String(locks[1] || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hashA) || !/^[0-9a-f]{64}$/.test(hashB)) {
    throw new Error('The attestor hashes are not 32-byte hex.');
  }
  if (hashA === hashB) {
    throw new Error('The two outcome hashes are the same. The lock would not distinguish the two outcomes.');
  }
  return {
    requestId: String(body.request_id || '').toLowerCase(),
    hashA,
    hashB,
    outcomes: Array.isArray(body.outcomes) ? body.outcomes.map((row) => String(row)) : ['Yes', 'No'],
    scheme: String(body.scheme || ''),
  };
}

export function refundBlocksSuggested({ deadlineDaa, tipDaa, floor = 864000 } = {}) {
  const deadline = Number(deadlineDaa);
  const tip = Number(tipDaa);
  const base = Number.isFinite(floor) && floor > 0 ? Math.floor(floor) : 864000;
  if (!Number.isFinite(deadline) || deadline <= 0) return base;
  if (!Number.isFinite(tip) || tip <= 0) return base;
  const remain = Math.floor(deadline - tip);
  return remain > base ? remain : base;
}

async function readJson(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

export async function loadAttestorHashlocks(requestId, fetchImpl = fetch) {
  const id = parseRequestId(requestId);
  const res = await fetchImpl(apiUrl(`/attestor/hashlocks?request_id=${id}`));
  return parseHashlocks(await readJson(res));
}

export async function loadAttestorStatus(requestId, fetchImpl = fetch) {
  const id = parseRequestId(requestId);
  const res = await fetchImpl(apiUrl(`/attestor/status?request_id=${id}`));
  const body = await readJson(res);
  if (!body || body.ok === false) {
    throw new Error(body?.error || 'The attestor did not return this request.');
  }
  return {
    requestId: id,
    question: String(body.request?.question || body.question || ''),
    outcomes: body.request?.outcomes || body.outcomes || [],
    deadlineDaa: Number(body.deadline_daa || body.request?.deadline_daa || 0),
    paid: Boolean(body.paid),
    status: String(body.status || ''),
    waiting: Boolean(body.waiting_for_deadline),
    resolved: Boolean(body.resolved),
    settlementUsable: Boolean(body.settlement_usable),
    tipDaa: Number(body.tip_daa || 0),
  };
}

export async function loadAttestorBooking(requestId, fetchImpl = fetch) {
  const hashes = await loadAttestorHashlocks(requestId, fetchImpl);
  let status = null;
  try {
    status = await loadAttestorStatus(requestId, fetchImpl);
  } catch {
    status = null;
  }
  if (status && status.paid === false) {
    throw new Error('Pay the attestor booking before locking KAS to these hashes.');
  }
  return {
    ...hashes,
    question: status?.question || '',
    deadlineDaa: status?.deadlineDaa || 0,
    paid: status ? status.paid : null,
    status: status?.status || '',
    waiting: status?.waiting ?? null,
    tipDaa: status?.tipDaa || 0,
    refundBlocks: refundBlocksSuggested({
      deadlineDaa: status?.deadlineDaa,
      tipDaa: status?.tipDaa,
    }),
  };
}
