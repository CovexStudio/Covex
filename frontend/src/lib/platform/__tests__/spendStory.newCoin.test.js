// A new covenant coin the event cannot name must read as plain English.
import { describe, it, expect } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { spendStory } from '../spendStory.js';

const hex = (b) => Buffer.from(b).toString('hex');
const X = (n) => hex(schnorr.getPublicKey(sha256(new TextEncoder().encode(`covex test key:${n}`))));
const p2pk = (x) => `000020${x}ac`;
const p2sh = (h) => `0000aa20${h}87`;

describe('spendStory new covenant coin', () => {
  it('says "a new covenant coin" when the event cannot name the contract', () => {
    const me = X('alice');
    const tx = {
      inputs: [{ utxo: { scriptPublicKey: p2pk(me), amount: '600000000' }, signatureScript: '' }],
      outputs: [
        { scriptPublicKey: p2sh('11'.repeat(32)), value: '500000000', covenant: { covenantId: '22'.repeat(32) } },
        { scriptPublicKey: p2pk(me), value: '99000000' },
      ],
    };
    const t = spendStory({ tx, planInputs: 0, walletXonly: me }).lines.join('\n');
    expect(t).toMatch(/It starts a new covenant coin with 5(\.0+)? KAS\./);
    expect(t).not.toMatch(/new a covenant/);
  });
});
