// Phase 2.5 refusal gate. No constructed OpZkPrecompile artifact is on file.
// A comment, an empty buffer, or a known dummy must not become success,
// exec-verified, or a claim that opcode 0xa6 was checked.
// The Atlas mark that the opcode is executable is not a verified proof.

export const ZK_COMMENT_REFUSAL = 'A verifying-key comment is not a constructed proof. This page does not build a proof. The comment is not part of the script Kaspa runs.';
export const ZK_DUMMY_REFUSAL = 'An empty proof and a dummy proof are refused. Neither one is a constructed proof, and this page has no proof artifact.';
export const ZK_SUBMITTED_REFUSAL = 'A submitted proof is refused. No constructed proof is on file for this page. The Atlas mark that OpZkPrecompile is executable is not a verified proof.';
export const ZK_OPCODE_REFUSAL = 'Opcode 0xa6 would execute. OpZkPrecompile is executable on Kaspa and needs a constructed proof in the witness. This page does not build one.';

const DUMMY_WORDS = new Set([
  '0',
  '00',
  '0x',
  '0x00',
  'dummy',
  'proof',
  'test',
  'placeholder',
  'dead',
  'deadbeef',
  'aa',
  'ff',
  'true',
  'false',
]);

export function normalizeProofHex(value) {
  return String(value ?? '').trim().replace(/^0x/i, '').toLowerCase();
}

/** Empty, non-hex, all-zero, repeated dummy bytes, or shorter than 32 bytes. */
export function isEmptyOrDummyProof(value) {
  if (value == null) return true;
  const raw = String(value).trim().toLowerCase();
  if (!raw || DUMMY_WORDS.has(raw)) return true;
  const hex = normalizeProofHex(raw);
  if (!hex || !/^[0-9a-f]+$/.test(hex) || hex.length % 2 !== 0) return true;
  if (/^0+$/.test(hex)) return true;
  if (hex.length < 64) return true;
  if (/^(aa)+$/.test(hex) || /^(ff)+$/.test(hex) || /^(deadbeef)+$/.test(hex)) return true;
  return false;
}

/** A `ZkKey` or `Verifier` directive. The compiler drops it. It is not a proof. */
export function sourceHasProofCheck(source) {
  return String(source || '').split('\n').some((line) => {
    const trimmed = line.trim();
    let rest = null;
    if (trimmed.startsWith(';;')) rest = trimmed.slice(2).trim();
    else if (trimmed.startsWith('//')) rest = trimmed.slice(2).trim();
    if (rest == null) return false;
    const head = rest.split(/[\s:]/)[0] || '';
    return head.toLowerCase() === 'zkkey' || head.toLowerCase() === 'verifier';
  });
}

/**
 * True when opcode 0xa6 would execute. Bytes inside a push are not the opcode.
 * A truncated script that still contains 0xa6 fails closed.
 */
export function scriptExecutesZkPrecompile(scriptHex) {
  const hex = normalizeProofHex(scriptHex);
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) return false;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  let i = 0;
  while (i < bytes.length) {
    const op = bytes[i];
    i += 1;
    if (op === 0xa6) return true;
    let dataLen = null;
    if (op >= 0x01 && op <= 0x4b) dataLen = op;
    else if (op === 0x4c) {
      if (i >= bytes.length) return bytes.includes(0xa6);
      dataLen = bytes[i];
      i += 1;
    } else if (op === 0x4d) {
      if (i + 1 >= bytes.length) return bytes.includes(0xa6);
      dataLen = bytes[i] | (bytes[i + 1] << 8);
      i += 2;
    } else if (op === 0x4e) {
      if (i + 3 >= bytes.length) return bytes.includes(0xa6);
      dataLen = bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24);
      i += 4;
    }
    if (dataLen != null) {
      if (i + dataLen > bytes.length) return bytes.includes(0xa6);
      i += dataLen;
    }
  }
  return false;
}

/**
 * Null when this call is not a ZK claim.
 * A string when success would imply OpZkPrecompile was checked.
 * `proof` is omitted when the caller did not submit a proof field.
 * Any submitted proof is refused: no artifact is on file.
 */
export function sourceWithoutProofCheck(source) {
  return String(source || '')
    .split('\n')
    .filter((line) => !sourceHasProofCheck(`${line}\n`))
    .join('\n');
}

export function zkSuccessRefusal({ source, proof, scriptHex } = {}) {
  const proofSubmitted = proof !== undefined;
  const comment = sourceHasProofCheck(source);
  const opcode = scriptExecutesZkPrecompile(scriptHex);
  if (!proofSubmitted && !comment && !opcode) return null;
  if (comment) return ZK_COMMENT_REFUSAL;
  if (proofSubmitted && isEmptyOrDummyProof(proof)) return ZK_DUMMY_REFUSAL;
  if (proofSubmitted) return ZK_SUBMITTED_REFUSAL;
  return ZK_OPCODE_REFUSAL;
}
