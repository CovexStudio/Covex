import { describe, expect, it } from 'vitest';
import { parseTimedecayRedeem } from './timedecaySpend.js';
import { buildSatisfier, OPCODES, sigOpCount } from './covenantRedeemer.js';

const KEY_A = '11'.repeat(32);
const KEY_B = '22'.repeat(32);

function script() {
  const now = `52${'20' + KEY_A}${'20' + KEY_B}52ae`;
  const after = `51${'20' + KEY_A}${'20' + KEY_B}52ae`;
  return `63${now}670105b0${after}68`;
}

describe('time-decaying multisig', () => {
  it('reads both quorums and the DAA lock from the script', () => {
    const parsed = parseTimedecayRedeem(script());
    expect(parsed.lockDaa).toBe(5);
    expect(parsed.now.required).toBe(2);
    expect(parsed.after.required).toBe(1);
    expect(parsed.now.members).toEqual([KEY_A, KEY_B]);
    expect(parsed.after.members).toEqual(parsed.now.members);
    expect(sigOpCount('timedecay', { total: parsed.now.total })).toBe(4);
  });

  it('refuses a script that is only one multisig', () => {
    expect(() => parseTimedecayRedeem(`51${'20' + KEY_A}51ae`)).toThrow(/OP_IF/);
  });

  it('puts OP_TRUE after the now signatures and OP_FALSE after the later ones', () => {
    const sig = new Uint8Array(64);
    const now = buildSatisfier({ kind: 'timedecay', branch: 'now', multisigSigs: [sig, sig] });
    const later = buildSatisfier({ kind: 'timedecay', branch: 'after', multisigSigs: [sig] });
    expect(now[now.length - 1]).toBe(OPCODES.OpTrue);
    expect(later[later.length - 1]).toBe(OPCODES.OpFalse);
    expect(now.length).toBe(66 * 2 + 1);
    expect(later.length).toBe(66 + 1);
  });
});
