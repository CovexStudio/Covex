import { EXECUTABLE_OPCODES, opcodeFamily } from './opcodeScript.js';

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
