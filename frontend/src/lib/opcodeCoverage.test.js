import { describe, expect, it } from 'vitest';
import { compilingOpcodeButtons } from './buildOpcodeButtons.js';
import { opcodeCoverage } from './opcodeCoverage.js';

describe('opcode coverage', () => {
  it('assigns every executable opcode to a SilverScript rule or the script lane', () => {
    const table = opcodeCoverage();
    expect(table.executable).toBe(210);
    expect(table.refused).toBe(46);
    expect(table.silver + table.script).toBe(210);
    expect(table.silver).toBe(compilingOpcodeButtons().length);
    const names = new Set(table.rows.map((row) => row.name));
    expect(names.has('OpLeft')).toBe(false);
    expect(names.has('OpVerIf')).toBe(false);
    expect(names.has('OpVerNotIf')).toBe(false);
    expect(names.has('OpCheckSig')).toBe(true);
    const check = table.rows.find((row) => row.name === 'OpCheckSig');
    expect(check.surface).toBe('silver');
    const spk = table.rows.find((row) => row.name === 'OpTxOutputSpk');
    expect(spk.surface).toBe('silver');
    expect(spk.note).toBe('SilverScript rule');
    const zk = table.rows.find((row) => row.name === 'OpZkPrecompile');
    expect(zk.surface).toBe('silver');
    const left = table.rows.find((row) => row.name === 'OpLeft');
    expect(left).toBeUndefined();
    for (const row of table.rows) {
      expect(row.surface === 'silver' || row.surface === 'script').toBe(true);
      expect(row.spelling).toBe(row.name);
    }
  });
});
