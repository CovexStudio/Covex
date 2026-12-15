// The state prefix of a revealed covenant script.
// Pinned silverc 1548bbdd442ae3bc writes 0x6b, then the state bytes, then 0x6c.
// An int is a length byte 8 and eight little-endian bytes. A 35-byte lock has
// no state. This module does not build the next output and does not broadcast.

import { normalizeScriptHex } from './kaspaScript.js';

const OPEN = 0x6b;
const CLOSE = 0x6c;

function closed(reason) {
  return {
    decoded: false,
    stateHex: '',
    fields: [],
    transactionId: '',
    sendsKas: false,
    submit: false,
    broadcast: false,
    signable: false,
    reason,
  };
}

function hexOf(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function bytesOf(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function evenHex(raw) {
  const hex = normalizeScriptHex(raw);
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) return '';
  return hex;
}

function isLock(hex) {
  return hex.length === 70 && hex.startsWith('aa20') && hex.endsWith('87');
}

function i64String(chunk) {
  let value = 0n;
  for (let i = 0; i < 8; i += 1) value |= BigInt(chunk[i]) << BigInt(i * 8);
  if (value >= 0x8000000000000000n) value -= 0x10000000000000000n;
  return value.toString(10);
}

/** Length-prefixed elements. The closer 0x6c is not a length. */
function takeElements(bytes, start, stop) {
  const elements = [];
  let at = start;
  while (at < stop) {
    const size = bytes[at];
    if (size < 1 || size > 75 || at + 1 + size > stop) return null;
    elements.push(bytes.slice(at + 1, at + 1 + size));
    at += 1 + size;
  }
  return at === stop ? elements : null;
}

function walkPrefix(bytes) {
  if (bytes[0] !== OPEN) return null;
  let at = 1;
  while (at < bytes.length && bytes[at] !== CLOSE) {
    const size = bytes[at];
    if (size < 1 || size > 75 || at + 1 + size >= bytes.length) return null;
    at += 1 + size;
  }
  if (bytes[at] !== CLOSE) return null;
  return { state: bytes.slice(1, at), end: at };
}

function fieldRows(elements, names) {
  const rows = elements.map((chunk) => (
    chunk.length === 8
      ? { name: '', kind: 'int', text: i64String(chunk) }
      : { name: '', kind: 'bytes', text: hexOf(chunk) }
  ));
  if (!Array.isArray(names) || names.length === 0) return { rows, named: false };
  if (names.length !== rows.length) return { rows, named: false };
  const matched = names.every((field, index) => {
    const kind = String(field?.kind || field?.type?.kind || '');
    if (kind === 'int' || kind === 'integer') return rows[index].kind === 'int';
    if (kind === 'bytes' || kind === 'fixed_bytes') return rows[index].kind === 'bytes';
    return false;
  });
  if (!matched) return { rows, named: false };
  return {
    named: true,
    rows: rows.map((row, index) => ({ ...row, name: String(names[index].name || '') })),
  };
}

/**
 * Decode the state prefix of a revealed script.
 * `span` is the compiler state_span. It must name the same slice the bytes close.
 * A lock script is not a revealed script.
 */
export function decodeStatePrefix({ redeemHex = '', lockHex = '', span = null, fields = null } = {}) {
  const redeem = evenHex(redeemHex);
  const lock = evenHex(lockHex);
  if (!redeem) {
    if (isLock(lock)) {
      return closed('This output is a P2SH lock and the redeem is not on this page, so the state inside it is not visible. This page does not send KAS.');
    }
    return closed('There is no revealed script, so the state prefix is not visible. This page does not send KAS.');
  }
  if (isLock(redeem)) {
    return closed('This output is a P2SH lock and the redeem is not on this page, so the state inside it is not visible. This page does not send KAS.');
  }
  const bytes = bytesOf(redeem);
  const walked = walkPrefix(bytes);
  if (!walked) {
    if (bytes[0] !== OPEN) {
      return closed('This revealed script has no state prefix. This page does not invent one and does not send KAS.');
    }
    return closed('This script does not close the state prefix. This page does not invent the missing bytes and does not send KAS.');
  }
  if (span && typeof span === 'object') {
    const offset = Number(span.offset);
    const len = Number(span.len);
    if (!Number.isInteger(offset) || !Number.isInteger(len) || offset < 0 || len < 0) {
      return closed('The compiler span does not match this state prefix. This page does not send KAS.');
    }
    if (offset !== 1 || offset + len !== walked.end) {
      return closed('The compiler span does not match this state prefix. This page does not send KAS.');
    }
  }
  const elements = takeElements(walked.state, 0, walked.state.length);
  if (!elements) {
    return closed('This script does not close the state prefix. This page does not invent the missing bytes and does not send KAS.');
  }
  const named = fieldRows(elements, fields);
  const stateHex = hexOf(walked.state);
  const label = named.named ? '' : (Array.isArray(fields) && fields.length ? ' The field list does not match this prefix.' : '');
  return {
    decoded: true,
    stateHex,
    fields: named.rows,
    transactionId: '',
    sendsKas: false,
    submit: false,
    broadcast: false,
    signable: false,
    reason: `The state prefix is ${walked.state.length} bytes.${label} This page does not build the next output and does not send KAS.`,
  };
}
