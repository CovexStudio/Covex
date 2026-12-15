// The Studio compile panel may show bytes as soon as silverc returns them.
// That state is unchecked. The verified label is only for a body whose
// success, exec_verified, verification, and preflight fields all say the
// engine passed with the server preflight on. An absent flag is unchecked.

export const EXEC_VERIFIED = 'exec-verified';
export const EXEC_UNCHECKED = 'unchecked';

export const LABEL_UNCHECKED = 'Compiled. Not yet test-run.';
export const LABEL_VERIFIED = 'Compiled + exec-verified';

// Witness lengths the toccata-exec modes require. null is any even-length hex.
const EXEC_ARG_BYTES = Object.freeze({
  singlesig: [32],
  hashlock: [32, null],
  timelock: [32, 8],
  csv: [32, 8],
  htlc: [32, 8, 1, null],
  channel: [32, 32, 8, 1],
  deadman: [32, 8, 1],
  binary: [32, 8, 1, null],
  p2sh: [null],
  standalone: [],
});

export const EXEC_MODES = Object.freeze(Object.keys(EXEC_ARG_BYTES));

const FIELD_LABELS = Object.freeze({
  singlesig: ['32-byte key'],
  hashlock: ['32-byte key', 'Preimage'],
  timelock: ['32-byte key', 'Lock time, 8 little-endian bytes'],
  csv: ['32-byte key', 'Sequence, 8 little-endian bytes'],
  htlc: ['32-byte key', 'Lock time, 8 little-endian bytes', 'Branch byte', 'Preimage'],
  channel: ['First 32-byte key', 'Second 32-byte key', 'Lock time, 8 little-endian bytes', 'Branch byte'],
  deadman: ['32-byte key', 'Lock time, 8 little-endian bytes', 'Branch byte'],
  binary: ['32-byte key', 'Sequence, 8 little-endian bytes', 'Branch byte', 'Preimage'],
  p2sh: ['Satisfier hex'],
});

const BRANCH_PLACEHOLDER = Object.freeze({
  htlc: '00 or 01',
  channel: '00 or 01',
  deadman: '00 or 01',
  binary: '00, 01, or 02',
});

/** Labeled witness slots for one engine mode. Standalone has none. */
export function execArgFields(mode) {
  const spec = EXEC_ARG_BYTES[mode];
  const labels = FIELD_LABELS[mode];
  if (!spec || !labels || labels.length !== spec.length) return [];
  return spec.map((bytes, index) => ({
    index,
    bytes,
    label: labels[index],
    placeholder: bytes == null
      ? 'even-length hex'
      : (bytes === 1 && BRANCH_PLACEHOLDER[mode] ? BRANCH_PLACEHOLDER[mode] : `${bytes * 2} hex characters`),
  }));
}

/** Join field values in mode order. Empty fields stay closed when parsed. */
export function witnessTextFromValues(mode, values) {
  const fields = execArgFields(mode);
  if (!fields.length) return '';
  return fields
    .map((field) => String(values?.[field.index] ?? '').trim())
    .join(' ')
    .trim();
}

export function isExecVerified(body) {
  return Boolean(
    body
    && body.success === true
    && body.exec_verified === true
    && body.verification === EXEC_VERIFIED
    && body.preflight === 'on',
  );
}

export function compileStatusLabel(verified) {
  return verified ? LABEL_VERIFIED : LABEL_UNCHECKED;
}

export const SCRIPT_EXEC_VERIFIED = 'script-exec-verified';
export const LABEL_SCRIPT_ACCEPTED = 'Engine accepted this satisfier.';

/**
 * A Kaspa-script engine body. True only when mode p2sh accepted the satisfier
 * with the preflight on, and the body is not a SilverScript success.
 */
export function isScriptExecVerified(body) {
  return Boolean(
    body
    && body.success === false
    && body.exec_verified === false
    && body.script_exec_verified === true
    && body.preflight === 'on'
    && body.verification === SCRIPT_EXEC_VERIFIED
    && body.mode === 'p2sh',
  );
}

/**
 * Satisfier for mode p2sh. An empty field is the empty witness.
 * Odd length and non-hex stay closed.
 */
export function parseScriptSatisfier(text) {
  const raw = String(text ?? '').trim().replace(/^0x/i, '').replace(/\s+/g, '');
  if (!raw) return { args: [''] };
  if (!/^[0-9a-fA-F]+$/.test(raw) || raw.length % 2 !== 0) {
    return { error: 'The satisfier is an even number of hex bytes.' };
  }
  return { args: [raw.toLowerCase()] };
}

/**
 * Split a witness field into the hex args a mode requires.
 * Returns `{ args }` or `{ error }` so a short witness cannot be sent.
 */
export function parseExecArgs(mode, text) {
  const spec = EXEC_ARG_BYTES[mode];
  if (!spec) return { error: 'This engine mode is not available.' };
  const parts = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length !== spec.length) {
    return { error: 'The run stays closed until the witness matches this mode.' };
  }
  const args = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i].replace(/^0x/i, '');
    if (!/^[0-9a-fA-F]+$/.test(part) || part.length % 2 !== 0) {
      return { error: 'Witness values are even-length hex.' };
    }
    const want = spec[i];
    if (want != null && part.length !== want * 2) {
      return { error: 'A witness value has the wrong length for this mode.' };
    }
    args.push(part.toLowerCase());
  }
  return { args };
}

export function execModeHint(mode) {
  switch (mode) {
    case 'singlesig':
      return 'One 32-byte key, as hex. The engine signs a version-0 spend of this redeem. The run stays closed until that key is here.';
    case 'hashlock':
      return 'A 32-byte key, then the preimage, as two hex values. The run stays closed until both are here.';
    case 'timelock':
      return 'A 32-byte key, then the lock time as 8 little-endian bytes.';
    case 'csv':
      return 'A 32-byte key, then the sequence as 8 little-endian bytes.';
    case 'htlc':
      return 'A 32-byte key, an 8-byte lock time, a branch byte 00 or 01, then the preimage hex.';
    case 'channel':
      return 'Two 32-byte keys, an 8-byte lock time, and a branch byte 00 or 01.';
    case 'deadman':
      return 'A 32-byte key, an 8-byte lock time, and a branch byte 00 or 01.';
    case 'binary':
      return 'A 32-byte key, an 8-byte sequence, a branch byte 00, 01, or 02, then the preimage hex.';
    case 'p2sh':
      return 'The raw satisfier hex. The run stays closed until it is here.';
    case 'standalone':
      return 'Runs the script alone, with no witness. This does not sign a spend.';
    default:
      return 'The run stays closed until the witness matches this mode.';
  }
}
