// Wallet stream: the plain words review of a spend, read from the transaction itself.
import { describe, it, expect } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { spendStory, shortAddress } from '../spendStory.js';

const hex = (b) => Buffer.from(b).toString('hex');
const X = (n) => hex(schnorr.getPublicKey(sha256(new TextEncoder().encode(`covex test key:${n}`))));
const p2pk = (x) => `000020${x}ac`;
const tx = (ins, outs) => ({
  inputs: ins.map(([spk, amount]) => ({ utxo: { scriptPublicKey: spk, amount: String(amount) }, signatureScript: '' })),
  outputs: outs.map(([spk, value]) => ({ scriptPublicKey: spk, value: String(value) })),
});

describe('spendStory', () => {
  const me = X('alice');
  const bob = X('bob');
  it('says from where, to where, how much and the fee', () => {
    const s = spendStory({ tx: tx([[p2pk(me), 300000000]], [[p2pk(bob), 200000000], [p2pk(me), 99990000]]), planInputs: 0, walletXonly: me });
    const t = s.lines.join('\n');
    expect(t).toMatch(/It takes 3(\.0+)? KAS from your wallet\./);
    expect(t).toMatch(/It pays 2(\.0+)? KAS to kaspa:/);
    expect(t).toMatch(/It pays 0\.9999 KAS to your wallet\./);
    expect(t).toMatch(/The network fee is 0\.0001 KAS\./);
    expect(s.fee).toBe(10000n);
  });
  it('names who still has to sign, and counted coins say any M of N', () => {
    const slots = [{ input: 0, signer: me, signed: true }, { input: 0, signer: bob, signed: false }, { input: 1, signer: X('carol'), signed: false }, { input: 1, signer: X('dave'), signed: true }];
    const s = spendStory({ tx: tx([[p2pk(me), 100000000], [p2pk(bob), 100000000]], [[p2pk(bob), 199990000]]), planInputs: 0, walletXonly: me, slots, counts: [{ input: 1, min: 1, of: 2, have: 1 }] });
    const t = s.lines.join('\n');
    expect(t).toMatch(/It needs signatures from you \(signed\), kaspa:\S+ \(waiting\)\./);
    expect(t).toMatch(/Coin 2 needs any 1 of 2 signatures, from kaspa:\S+, kaspa:\S+ \(signed\)\. 1 is in\./);
  });
  it('explains a signature that does not seal the whole spend', () => {
    const s = spendStory({ tx: tx([[p2pk(me), 100000000]], [[p2pk(bob), 99990000]]), planInputs: 0, walletXonly: me, slots: [{ input: 0, signer: me, sighash: 0x81 }] });
    expect(s.lines.some((l) => l.startsWith('Your signature on coin 1:'))).toBe(true);
  });
  it('warns about a script it cannot read and never uses dashes or bullets', () => {
    const s = spendStory({ tx: tx([[p2pk(me), 100000000]], [['0000' + '51', 99990000]]), planInputs: 0, walletXonly: me });
    const t = s.lines.join('\n');
    expect(t).toMatch(/a script Covex cannot read\. Only sign if you know what it is\./);
    expect(t).not.toMatch(/[\u2013\u2014\u2022]/);
  });
  it('shortens long addresses only', () => {
    expect(shortAddress('kaspa:short')).toBe('kaspa:short');
    expect(shortAddress('kaspa:' + 'q'.repeat(60))).toMatch(/^kaspa:qqqqqq…q{6}$/);
  });
});
