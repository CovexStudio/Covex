import { opcodeReadiness } from './opcodePolicy.js';
import { encodeDataPush } from './rawInstruction.js';
import ATLAS from '../generated/covenant-atlas.json';
import { opcodeCapabilities } from './opcodeCapabilities.js';
import { opcodeReference } from './opcodeReference.js';
import { EXECUTABLE_OPCODES, opcodeFamily, opcodeLabel, isRawRedeemHex, fragmentHex, walkOpcodes, resolveKaspaScript } from './opcodeScript.js';

const known = new Map(EXECUTABLE_OPCODES.map(op => [op.hex, op]));

// Inspect the entire byte space. Only the exact fragment table can append to a script.
export const opcodeLibrary = ATLAS.opcodes.table.map(entry => {
  const name = opcodeLabel(entry);
  const { byte, hex, class: klass } = entry;
  const { stack, text } = opcodeReference(name, byte, klass);
  const { gate, mode, constraints, raw, fixtures } = opcodeCapabilities({ byte, name, klass, stack });
  const aliases = [...new Set([entry.name, ...(entry.also_known_as || [])])].filter(alias => alias !== name);
  return {
    byte, name, hex, stack, text, gate, mode, constraints, raw, aliases, fixtures,
    fragment: known.get(hex), family: known.has(hex) ? opcodeFamily(byte) : 'Inspection only',
  };
});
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
    || row.hex === q || (row.family || opcodeFamily(row.byte)).toLowerCase().includes(q)
    || row.aliases?.some(alias => alias.toLowerCase().replace(/[_\s-]+/g, '').includes(name))
    || [row.text, row.gate, row.mode, row.stack].some(part => part?.toLowerCase().includes(q))));
}

// Appending must preserve the complete buffer and start a new instruction.
// A partial raw data push would otherwise consume the chosen opcode as data.
export function opcodeSuffix(text, row) {
  const permitted = known.get(row?.hex);
  if (permitted && !opcodeReadiness(permitted.byte,'author').allowed) {
    return {error:opcodeReadiness(permitted.byte,'author').reason};
  }
  if (!permitted || permitted.byte !== row.byte || permitted.name !== row.name) {
    return { error: 'This byte is for inspection only. Your script is unchanged.' };
  }
  if (/^\s*(?:pragma\s+silverscript\b|contract\s+\w+)/im.test(text)) {
    return { error: 'This looks like SilverScript. Copy it to Source before adding opcodes here.' };
  }
  if (row.payload !== undefined) {
    const encoded = encodeDataPush(row.byte,row.payload);
    if (encoded.error) return encoded;
    const hex = Array.from(encoded.bytes,b=>b.toString(16).padStart(2,'0')).join('');
    const raw = isRawRedeemHex(text);
    const before = !text.trim() ? {hex:''} : resolveKaspaScript(text);
    if (before.error) return before;
    if (raw && !walkOpcodes(text)) return {error:'Complete the final data push first.'};
    const suffix = raw ? hex : (text && !text.endsWith('\n')?'\n':'')+row.name+':'+row.payload+'\n';
    const result = resolveKaspaScript(text+suffix);
    if (result.error || result.hex !== before.hex+hex) return {error:result.error || 'Check the current script encoding.'};
    return {suffix, hex, nonminimal:encoded.nonminimal};
  }
  if (isRawRedeemHex(text)) {
    if (!walkOpcodes(text)) {
      return { error: 'Complete the final data push before adding an opcode. Your script is unchanged.' };
    }
    return { suffix: fragmentHex(permitted) };
  }
  return { suffix: (text && !text.endsWith('\n') ? '\n' : '') + row.name + '\n' };
}
