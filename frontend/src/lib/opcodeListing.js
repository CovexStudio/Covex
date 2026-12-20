// A readable listing of a redeem script for Build: one row per opcode with its
// byte offset, pushes kept with their data, and IF / ELSE / ENDIF depth so the
// branches read as blocks. Pure: nothing here fetches, signs, or sends KAS.
import { opcodeNameForByte } from './opcodeScript.js';

const FLOW_OPEN = new Set([0x63, 0x64]); // OpIf, OpNotIf
const FLOW_ELSE = 0x67;
const FLOW_END = 0x68;

function hexBytes(hex) {
  const h = String(hex || '').trim().toLowerCase().replace(/^0x/, '');
  if (!h || h.length % 2 || /[^0-9a-f]/.test(h)) return null;
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/**
 * Rows: { offset, byte, name, kind: 'op' | 'push' | 'const' | 'flow', data, size, depth }.
 * Returns { rows, bytes, opcodes, pushes, cut } or null when the hex is not a script.
 * cut is true when a push runs past the end; the rows stop there.
 */
export function listOpcodes(scriptHex) {
  const bytes = hexBytes(scriptHex);
  if (!bytes) return null;
  const rows = [];
  let depth = 0;
  let i = 0;
  let cut = false;
  while (i < bytes.length) {
    const offset = i;
    const op = bytes[i];
    let len = -1;
    let head = 1;
    if (op >= 0x01 && op <= 0x4b) len = op;
    else if (op === 0x4c) { head = 2; len = bytes[i + 1]; }
    else if (op === 0x4d) { head = 3; len = bytes[i + 1] | (bytes[i + 2] << 8); }
    else if (op === 0x4e) { head = 5; len = (bytes[i + 1] | (bytes[i + 2] << 8) | (bytes[i + 3] << 16)) + bytes[i + 4] * 0x1000000; }
    // A missing length byte is a truncated push, never a stand-alone op.
    if (i + head > bytes.length) { cut = true; break; }
    if (len >= 0) {
      if (i + head + len > bytes.length) { cut = true; break; }
      const data = bytes.slice(i + head, i + head + len);
      rows.push({ offset, byte: op, name: opcodeNameForByte(op), kind: 'push', data: toHex(data), size: len, depth });
      i += head + len;
      continue;
    }
    const name = opcodeNameForByte(op);
    let kind = 'op';
    if (op === 0x00 || op === 0x4f || (op >= 0x51 && op <= 0x60)) kind = 'const';
    if (FLOW_OPEN.has(op) || op === FLOW_ELSE || op === FLOW_END) kind = 'flow';
    if (op === FLOW_END || op === FLOW_ELSE) depth = Math.max(0, depth - 1);
    rows.push({ offset, byte: op, name, kind, data: '', size: 0, depth });
    if (FLOW_OPEN.has(op) || op === FLOW_ELSE) depth += 1;
    i += 1;
  }
  return {
    rows,
    bytes: bytes.length,
    opcodes: rows.filter((r) => r.kind !== 'push').length,
    pushes: rows.filter((r) => r.kind === 'push').length,
    cut,
  };
}

/**
 * Entry dispatch branches: OpDup, a 4-byte push, OpEqual, OpIf. When the number of
 * these equals the number of ABI entries, each branch is labelled with the entry in
 * ABI order; otherwise branches are numbered. Returns a Map of row index to label.
 */
export function entryBranchLabels(rows, entryNames = []) {
  const starts = [];
  for (let i = 0; i + 3 < rows.length; i += 1) {
    if (rows[i].byte === 0x76 && rows[i + 1].kind === 'push' && rows[i + 1].size === 4 && rows[i + 2].byte === 0x87 && FLOW_OPEN.has(rows[i + 3].byte)) starts.push(i);
  }
  const named = starts.length > 0 && starts.length === entryNames.length;
  const labels = new Map();
  starts.forEach((index, n) => labels.set(index, named ? `entry ${entryNames[n]}` : `branch ${n + 1}`));
  return labels;
}

/** The middle of a long hex string, shortened for display. The full value stays copyable. */
export function middleTruncate(hex, keep = 12) {
  const s = String(hex || '');
  if (s.length <= keep * 2 + 4) return s;
  return `${s.slice(0, keep)}\u2026${s.slice(-keep)}`;
}

/** Plain-text listing for Copy: offset, name, data. */
export function listingText(listing) {
  if (!listing) return '';
  return listing.rows
    .map((r) => `${r.offset.toString(16).padStart(4, '0')}  ${'  '.repeat(r.depth)}${r.name}${r.data ? ` ${r.data}` : ''}`)
    .join('\n');
}
