import { describe, expect, it } from 'vitest';
import { EXECUTABLE_OPCODES } from '../../lib/opcodeScript.js';
import { matchOpcode, opcodeChoices } from '../../lib/opcodeChoices.js';

describe('Opcode picker preferences', () => {
  it('allows only known unique executable bytes and keeps the last twelve uses in order', () => {
    const bytes = EXECUTABLE_OPCODES.slice(0, 15).map(op => op.hex);
    const saved = opcodeChoices({
      favorites: ['bad', null, { name: 'OpDup' }, bytes[0], bytes[0]],
      recent: [bytes[1], ...bytes], source: 'omit',
    });
    expect(saved).toEqual({ favorites: [bytes[0]], recent: [bytes[1], bytes[0], ...bytes.slice(2, 12)] });
    expect(opcodeChoices({ recent: 'broken' })).toEqual({ recent: [], favorites: [] });
  });
  it('matches assembly names, hex, and families without confusing byte and name', () => {
    const matches = term => EXECUTABLE_OPCODES.filter(row => matchOpcode(row, term)).map(row => row.name);
    expect(matches(' OP_CHECKSIG ')).toContain('OpCheckSig');
    expect(matches('0X76')).toEqual(['OpDup']);
    expect(matches('Signatures')).toContain('OpCheckSig');
    expect(matches('0x')).toEqual([]);
    expect(matches('unknown')).toEqual([]);
  });
});
