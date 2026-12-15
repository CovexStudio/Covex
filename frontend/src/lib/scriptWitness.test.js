import { describe, expect, it } from 'vitest';
import { EXECUTABLE_OPCODES, resolveKaspaScript } from './opcodeScript.js';
import { stackEffect, witnessReport } from './scriptWitness.js';

describe('script witness model', () => {
  it('covers every executable opcode except the six with a count on the stack', () => {
    const open = new Set([0x73, 0xa6, 0xa9, 0xae, 0xaf]);
    const indexed = new Set([0x79, 0x7a]);
    for (const row of EXECUTABLE_OPCODES) {
      const effect = stackEffect(row.byte);
      if (row.byte <= 0x4e || row.byte === 0x4f || (row.byte >= 0x51 && row.byte <= 0x60)) {
        expect(effect, row.name).toBeNull();
        continue;
      }
      expect(effect, row.name).toBeTruthy();
      if (effect.fail) expect(effect.fail, row.name).toEqual(expect.any(String));
      else if (effect.branch) expect(effect.branch, row.name).toMatch(/^(if|notif|else|endif)$/);
      else if (effect.fromAlt) expect(effect.fromAlt, row.name).toBe(true);
      else if (open.has(row.byte)) expect(effect.open, row.name).toBeTruthy();
      else if (indexed.has(row.byte)) expect(effect.pick || effect.roll, row.name).toBeTruthy();
      else expect(effect.need, row.name).toEqual(expect.any(Number));
    }
  });

  it('names the signature and key a bare checksig pops', () => {
    const report = witnessReport(resolveKaspaScript('OP_CHECKSIG').hex);
    expect(report.modeled).toBe(true);
    expect(report.bytes).toBe(1);
    expect(report.fitsElement).toBe(true);
    expect(report.fields).toEqual(['signature', 'public key']);
    expect(report.sentence).toContain('a signature, then a public key');
    expect(report.sentence).not.toContain('does not fund');
    expect(report.sentence).not.toContain('proof');
  });

  it('treats true as a push, not a witness item', () => {
    const report = witnessReport(resolveKaspaScript('OP_TRUE').hex);
    expect(report.fields).toEqual([]);
    expect(report.sentence).toContain('supplies nothing');
    expect(report.sentence).toContain('leaves 1 value');
  });

  it('consumes a lock time and does not leave it for a later drop', () => {
    const report = witnessReport(resolveKaspaScript('OP_CHECKLOCKTIMEVERIFY').hex);
    expect(report.fields).toEqual(['lock time']);
    expect(report.sentence).toContain('leaves nothing');
  });

  it('reads output 0 from a script number, with an empty witness', () => {
    const report = witnessReport(resolveKaspaScript('0\nOP_TXOUTPUTSPK').hex);
    expect(report.ok).toBe(true);
    expect(report.fields).toEqual([]);
    expect(report.bytes).toBe(2);
    expect(report.sentence).toContain('supplies nothing');
  });

  it('splits an if into the two branch witnesses', () => {
    const report = witnessReport(resolveKaspaScript('OP_IF\nOP_TRUE\nOP_ELSE\nOP_FALSE\nOP_ENDIF').hex);
    expect(report.modeled).toBe(true);
    expect(report.fields).toEqual(['branch choice']);
    expect(report.sentence).toContain('The true branch supplies nothing');
    expect(report.sentence).toContain('The false branch supplies nothing');
  });

  it('counts the values under a literal pick', () => {
    const report = witnessReport(resolveKaspaScript('OP_2\nOP_PICK').hex);
    expect(report.modeled).toBe(true);
    expect(report.fields).toEqual(['value', 'value', 'value']);
  });

  it('refuses to invent a witness for the precompile', () => {
    const report = witnessReport('a6');
    expect(report.modeled).toBe(false);
    expect(report.fields).toEqual([]);
    expect(report.sentence).toContain('does not build a proof');
    expect(report.sentence).not.toContain('does not fund');
  });

  it('marks a redeem past one element', () => {
    const report = witnessReport(`4d${(521).toString(16).padStart(4, '0').match(/../g).reverse().join('')}${'11'.repeat(521)}`);
    expect(report.ok).toBe(true);
    expect(report.bytes).toBe(524);
    expect(report.fitsElement).toBe(true);
    expect(report.sentence).not.toContain('past the 520-byte pre-activation push');
    expect(report.sentence).not.toContain('does not fund');
  });
});
