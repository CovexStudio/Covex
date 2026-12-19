import { EXECUTABLE_OPCODES, opcodeFamily, isRawRedeemHex, fragmentHex, walkOpcodes } from './opcodeScript.js';

const known = new Set(EXECUTABLE_OPCODES.map(op => op.hex));
export function opcodeChoices(value) {
  const clean = list => [...new Set(Array.isArray(list) ? list.filter(hex => known.has(hex)) : [])];
  return { favorites: clean(value?.favorites), recent: clean(value?.recent).slice(0, 12) };
}

export function matchOpcode(row, query) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (q.startsWith('0x')) return row.hex === q.slice(2);
  const name = q.replace(/[_\s-]+/g, '');
  return Boolean(name && (row.name.toLowerCase().includes(name)
    || row.hex === q || opcodeFamily(row.byte).toLowerCase().includes(q)));
}

// Appending must preserve the complete buffer and start a new instruction.
// A partial raw data push would otherwise consume the chosen opcode as data.
export function opcodeSuffix(text, row) {
  if (/^\s*(?:pragma\s+silverscript\b|contract\s+\w+)/im.test(text)) {
    return { error: 'This looks like SilverScript. Copy it to Source before adding opcodes here.' };
  }
  if (isRawRedeemHex(text)) {
    if (!walkOpcodes(text)) {
      return { error: 'Complete the final data push before adding an opcode. Your script is unchanged.' };
    }
    return { suffix: fragmentHex(row) };
  }
  return { suffix: (text && !text.endsWith('\n') ? '\n' : '') + row.name + '\n' };
}
