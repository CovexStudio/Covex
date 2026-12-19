import { describe, expect, it } from 'vitest';
import { EXECUTABLE_OPCODES } from '../../lib/opcodeScript.js';
import { matchOpcode, opcodeChoices, opcodeSuffix } from '../../lib/opcodeChoices.js';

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

describe('Appending to a script', () => {
  const dup = EXECUTABLE_OPCODES.find(op => op.name === 'OpDup');
  it('preserves a SilverScript buffer and never fills in a partial push with an instruction', () => {
    for (const source of ['contract Box() {}', '// example\npragma silverscript ^0.1.0;']) {
      expect(opcodeSuffix(source, dup)).toEqual({error: expect.stringMatching(/SilverScript/)});
    }
    for (const source of ['01', '514c', '4d0100', '0x4e 01 00 00 00', '02ff']) {
      expect(opcodeSuffix(source, dup)).toEqual({error: expect.stringMatching(/data push/)});
    }
  });
  it('starts on a fresh line after comments, or appends bytes to complete hex', () => {
    expect(opcodeSuffix('OP_1 # comment', dup)).toEqual({suffix:'\nOpDup\n'});
    expect(opcodeSuffix('// contract Box() {}\n', dup)).toEqual({suffix:'OpDup\n'});
    expect(opcodeSuffix('0x51 01 FF ', dup)).toEqual({suffix:'76'});
  });
});
