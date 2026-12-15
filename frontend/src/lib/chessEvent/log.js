import { sha256 } from '@noble/hashes/sha256';

const DOMAIN = 'kaspa-chess-event:v1';

function hexToBytes(hex) {
  const h = String(hex || '').replace(/^0x/, '').toLowerCase();
  if (!h || h.length % 2) throw new Error('bad hex');
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function genesisHash(potId) {
  const msg = new TextEncoder().encode(`${DOMAIN}|genesis|${String(potId || '').toLowerCase()}`);
  return bytesToHex(sha256(msg));
}

export function plyHash(prevHash, plyIndex, uci, remainingClockMs) {
  const msg = new TextEncoder().encode(
    `${DOMAIN}|${String(prevHash || '').toLowerCase()}|${Number(plyIndex)}|${String(uci).toLowerCase()}|${Number(remainingClockMs)}`,
  );
  return bytesToHex(sha256(msg));
}

/** Canonical message the mover signs. Anyone can recompute this from the log. */
export function plyMessage({ potId, plyIndex, prevHash, uci, remainingClockMs }) {
  return [
    DOMAIN,
    `pot=${String(potId || '').toLowerCase()}`,
    `ply=${Number(plyIndex)}`,
    `prev=${String(prevHash || '').toLowerCase()}`,
    `uci=${String(uci).toLowerCase()}`,
    `clock=${Number(remainingClockMs)}`,
  ].join('\n');
}

export function emptyLog(potId) {
  return {
    potId: String(potId || '').toLowerCase(),
    genesis: genesisHash(potId),
    plies: [],
  };
}

export function lastHash(log) {
  if (!log?.plies?.length) return log.genesis;
  return log.plies[log.plies.length - 1].stateHash;
}

export function appendPly(log, { uci, remainingClockMs, signature, signerAddress, elapsedMs }) {
  const plyIndex = log.plies.length;
  const prevHash = lastHash(log);
  const stateHash = plyHash(prevHash, plyIndex, uci, remainingClockMs);
  const message = plyMessage({
    potId: log.potId,
    plyIndex,
    prevHash,
    uci,
    remainingClockMs,
  });
  const ply = {
    plyIndex,
    uci: String(uci).toLowerCase(),
    remainingClockMs: Number(remainingClockMs),
    elapsedMs: Number(elapsedMs) || 0,
    prevHash,
    stateHash,
    message,
    signature: signature || '',
    signerAddress: signerAddress || '',
  };
  return { ...log, plies: log.plies.concat([ply]) };
}

export function verifyHashChain(log) {
  if (!log || genesisHash(log.potId) !== log.genesis) {
    throw new Error('genesis hash does not match match id');
  }
  let prev = log.genesis;
  for (let i = 0; i < log.plies.length; i++) {
    const p = log.plies[i];
    if (p.plyIndex !== i) throw new Error(`ply index mismatch at ${i}`);
    if (p.prevHash !== prev) throw new Error(`hash chain break at ply ${i}`);
    const expect = plyHash(prev, i, p.uci, p.remainingClockMs);
    if (p.stateHash !== expect) throw new Error(`state hash mismatch at ply ${i}`);
    if (p.message !== plyMessage({
      potId: log.potId,
      plyIndex: i,
      prevHash: prev,
      uci: p.uci,
      remainingClockMs: p.remainingClockMs,
    })) {
      throw new Error(`signed message mismatch at ply ${i}`);
    }
    prev = p.stateHash;
  }
  return true;
}

export { hexToBytes, bytesToHex };
