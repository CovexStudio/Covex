// The bench edits complete instructions. Never reassemble untouched pushes
// from their payloads. Non-minimal prefixes also commit to different P2SH bytes.
import { hexToBytes } from '@noble/hashes/utils';
import { EDITOR_REDEEM_LIMIT, normalizeScriptHex, scriptDefect, walkOpcodes } from './kaspaScript.js';
import { palette, push } from './logicProject.js';
import { scriptNumberLE } from './composer/redeem.js';
import { listOpcodes } from './opcodeListing.js';
import { isRawRedeemHex, resolveKaspaScript } from './opcodeScript.js';
import { opcodeCategory } from './opcodeReference.js';

const MAX_NUMBER = 9223372036854775807n;
const requireValid = (ok, message) => { if (!ok) throw new Error(message); };
const checkedSize = hex => {
  requireValid(hex.length <= EDITOR_REDEEM_LIMIT * 2, 'The editor limit is 10,000 bytes. Shorten a push or remove an instruction.');
  return hex;
};

function byteText(text, allowEmpty = false) {
  const hex = normalizeScriptHex(text);
  requireValid((hex || (allowEmpty && !text.trim())) && /^(?:[0-9a-f]{2})*$/.test(hex),
    'Enter whole bytes as pairs of hex digits, for example 00 ff.');
  return checkedSize(hex);
}

// Script numbers are signed magnitude, not two's complement or the unsigned
// lock-time encoding. BigInt preserves every bit beyond Number.MAX_SAFE_INTEGER.
export function literalHex(kind, input) {
  requireValid(typeof input === 'string', 'Enter the literal as text.');
  if (kind === 'bytes') return checkedSize(push(hexToBytes(byteText(input))));
  requireValid(kind === 'integer', 'Choose bytes or an integer.');
  const value = input.trim();
  requireValid(/^-?(?:0|[1-9][0-9]{0,18})$/.test(value) && value !== '-0',
    'Use a signed decimal integer without fractions, leading zeros or negative zero.');
  const n = BigInt(value);
  requireValid(n >= -MAX_NUMBER && n <= MAX_NUMBER, 'Use an integer between −9223372036854775807 and 9223372036854775807.');
  const data = scriptNumberLE(n < 0n ? -n : n);
  if (n < 0n) data[data.length - 1] |= 0x80;
  return push(data);
}

// Choosing a specific data opcode is distinct from inserting a literal.
// For instance OpPushData2 with one payload byte needs exactly 4d 01 00.
export function instructionHex(byte, input = '') {
  const ref = palette[byte];
  requireValid(Number.isInteger(byte) && ref?.usable, 'This byte is available for reference only.');
  if (byte < 1 || byte > 0x4e) {
    requireValid(input === '', 'This opcode does not carry data.');
    return ref.hex;
  }
  const hex = byteText(input, true);
  const size = hex.length / 2;
  if (byte <= 75) {
    requireValid(size === byte, ref.name + ' requires exactly ' + byte + (byte === 1 ? ' byte.' : ' bytes.'));
    return ref.hex + hex;
  }
  const width = 2 ** (byte - 0x4c);
  requireValid(size < 2 ** (8 * width), 'OpPushData1 can hold at most 255 bytes. Choose OpPushData2 or add a literal.');
  const prefix = Array.from({ length: width }, (_, i) =>
    ((size >>> (8 * i)) & 255).toString(16).padStart(2, '0')).join('');
  return checkedSize(ref.hex + prefix + hex);
}

export function disassemble(hex) {
  const code = byteText(hex);
  // Check boundaries independent of policy so disabled and unknown bytes stay
  // visible. The lower-level reader also catches a missing PushData1 length.
  const ops = walkOpcodes(code);
  if (!ops) throw new Error(scriptDefect(code) || 'Finish the truncated data push before editing.');
  const { rows, cut } = listOpcodes(code);
  requireValid(!cut && rows.length === ops.length, 'Cannot determine every instruction boundary. Check the push lengths.');
  return rows.map((row, index) => {
    const end = rows[index + 1]?.offset ?? code.length / 2;
    return {
      ...row, index, ref: palette[row.byte], length: end - row.offset,
      hex: code.slice(2 * row.offset, 2 * end),
    };
  });
}

// Preserve comments and formatting until the user expressly chooses conversion.
// Read invalid branch structures too, so users can insert a missing ENDIF.
export function inspectProgram(raw, view) {
  const source = !raw.trim() ? 'rules' : isRawRedeemHex(raw) ? 'hex' : 'assembly';
  try {
    let code;
    if (source === 'rules') {
      if (!view?.redeem || view.error) throw new Error('Complete the visual rules to load their bytes, or start a separate raw script.');
      code = view.redeem;
    } else if (source === 'hex') {
      code = raw;
    } else {
      const result = resolveKaspaScript(raw);
      requireValid(result.ok, result.error);
      code = result.hex;
    }
    const hex = normalizeScriptHex(code);
    return { source, hex, rows: disassemble(hex) };
  } catch (e) {
    return { source, hex: '', rows: [], error: e.message };
  }
}

// Return both the new buffer and the next selection. A removal of the final
// instruction returns the empty raw buffer, which restores the rule preview.
export function editProgram(hex, index, action, fragment = '') {
  const rows = hex ? disassemble(hex) : [];
  const parts = rows.map(r => r.hex);
  if (action !== 'append') requireValid(Number.isInteger(index) && rows[index], 'Select an instruction first.');
  let next = index;
  if (['append', 'before', 'after', 'replace'].includes(action)) {
    const inserted = disassemble(fragment);
    requireValid(inserted.length === 1 && inserted[0].ref.usable, 'Insert one authorable instruction at a time.');
    next = action === 'append' ? parts.length : index + (action === 'after' ? 1 : 0);
    parts.splice(next, action === 'replace' ? 1 : 0, inserted[0].hex);
  } else if (action === 'remove') {
    parts.splice(index, 1);
    next = Math.max(0, Math.min(index, parts.length - 1));
  } else if (action === 'duplicate') {
    requireValid(rows[index].ref.usable, 'Reference-only instructions cannot be duplicated.');
    next = index + 1;
    parts.splice(next, 0, parts[index]);
  } else if (action === 'up' || action === 'down') {
    next += action === 'up' ? -1 : 1;
    requireValid(next >= 0 && next < parts.length, 'This instruction is already at the edge.');
    [parts[index], parts[next]] = [parts[next], parts[index]];
  } else {
    throw new Error('Choose an instruction edit.');
  }
  return { hex: checkedSize(parts.join('')), index: next };
}

const searchable = text => text.toLowerCase().replace(/[_\s-]/g, '');
const entries = palette.map(ref => ({
  ref,
  category: opcodeCategory(ref.byte, ref.class),
  terms: [ref.name, ...(ref.also_known_as || []), ref.family, ref.text, ref.stack, ref.class].map(searchable),
}));

export function findOpcodes(query, group = '', authorableOnly = false) {
  const q = searchable(query);
  const byte = /^(?:0x)?[0-9a-f]{2}$/.test(q) ? q.slice(-2) : null;
  return entries.filter(({ ref, category, terms }) =>
    (!authorableOnly || ref.usable) && (!group || category === group) &&
    (byte ? ref.hex === byte : terms.some(term => term.includes(q)))).map(x => x.ref);
}
