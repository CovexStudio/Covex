import { describe, expect, it } from 'vitest';
import { packedScriptPublicKey, restTransaction, walletTxJson } from '../poolBuy.js';
import { splitScriptPublicKey } from '../../wallet/ext/signPskt.js';

describe('walletTxJson for Covex Wallet', () => {
  it('packs scriptPublicKey as version-prefixed hex', () => {
    const packed = packedScriptPublicKey(0, '20' + 'ab'.repeat(32) + 'ac');
    expect(packed).toMatch(/^000020[0-9a-f]{64}ac$/);
    const split = splitScriptPublicKey(packed, 'Input 0');
    expect(split.version).toBe(0);
    expect(split.script).toBe('20' + 'ab'.repeat(32) + 'ac');
  });

  it('emits hex scriptPublicKey so the wallet can read input 0', () => {
    const json = JSON.parse(walletTxJson({
      lockTime: 0n,
      payloadHex: '',
      inputs: [{
        transactionId: 'aa'.repeat(32),
        index: 0,
        amountSompi: 300000000n,
        sequence: 0n,
        sigOpCount: 1,
        prevSpkVersion: 0,
        prevSpkHex: '20' + 'cd'.repeat(32) + 'ac',
        signatureScriptHex: '',
      }],
      outputs: [{
        valueSompi: 200000000n,
        scriptVersion: 0,
        scriptHex: 'aa20' + 'ef'.repeat(32) + '87',
      }],
    }));
    expect(typeof json.inputs[0].utxo.scriptPublicKey).toBe('string');
    expect(json.inputs[0].utxo.scriptPublicKey).toMatch(/^[0-9a-f]+$/);
    expect(json.inputs[0].transactionId).toBe('aa'.repeat(32));
    expect(json.inputs[0].previousOutpoint.transactionId).toBe('aa'.repeat(32));
    expect(json.lockTime).toBe('0');
    expect(() => splitScriptPublicKey(json.inputs[0].utxo.scriptPublicKey, 'Input 0')).not.toThrow();
    expect(() => splitScriptPublicKey(json.outputs[0].scriptPublicKey, 'Output 0')).not.toThrow();
  });

  it('packs an object scriptPublicKey the wallet would otherwise stringify', () => {
    const packed = packedScriptPublicKey(0, { version: 0, scriptPublicKey: '20' + 'ab'.repeat(32) + 'ac' });
    expect(packed).toMatch(/^000020[0-9a-f]{64}ac$/);
    expect(() => splitScriptPublicKey(packed, 'Input 0')).not.toThrow();
    const twice = packedScriptPublicKey(0, packed);
    expect(twice).toBe(packed);
  });
});

describe('restTransaction keeps the covenant redeem', () => {
  const redeem = `4d${'ab'.repeat(4000)}`;
  const buyerA = '11'.repeat(64);
  const buyerB = '22'.repeat(64);
  const plan = {
    lockTime: 0n,
    payloadHex: '',
    buyerIndexes: [1, 2],
    inputs: [
      {
        transactionId: 'aa'.repeat(32),
        index: 0,
        amountSompi: 200000000n,
        sequence: 0n,
        sigOpCount: 1,
        prevSpkVersion: 0,
        prevSpkHex: 'aa20' + 'cd'.repeat(32) + '87',
        signatureScriptHex: redeem,
      },
      {
        transactionId: 'bb'.repeat(32),
        index: 1,
        amountSompi: 60000000n,
        sequence: 0n,
        sigOpCount: 1,
        prevSpkVersion: 0,
        prevSpkHex: '20' + 'ee'.repeat(32) + 'ac',
        signatureScriptHex: '',
      },
      {
        transactionId: 'cc'.repeat(32),
        index: 0,
        amountSompi: 70000000n,
        sequence: 0n,
        sigOpCount: 1,
        prevSpkVersion: 0,
        prevSpkHex: '20' + 'ee'.repeat(32) + 'ac',
        signatureScriptHex: '',
      },
    ],
    outputs: [{
      valueSompi: 300000000n,
      scriptVersion: 0,
      scriptHex: 'aa20' + 'ff'.repeat(32) + '87',
    }],
  };

  it('keeps a sigOpCount-1 P2SH redeem on input 0 and only wraps buyer signatures', () => {
    const rest = restTransaction(plan, [
      { index: 1, signature_hex: buyerA },
      { index: 2, signature_hex: buyerB },
    ]);
    expect(rest.transaction.inputs[0].signatureScript).toBe(redeem);
    expect(rest.transaction.inputs[1].signatureScript).toBe(`41${buyerA}01`);
    expect(rest.transaction.inputs[2].signatureScript).toBe(`41${buyerB}01`);
  });

  it('does not demand a wallet signature on the covenant input', () => {
    expect(() => restTransaction(plan, [
      { index: 1, signature_hex: buyerA },
      { index: 2, signature_hex: buyerB },
    ])).not.toThrow();
  });

  it('still refuses a missing buyer signature', () => {
    expect(() => restTransaction(plan, [
      { index: 1, signature_hex: buyerA },
    ])).toThrow(/did not sign input 2/);
  });

  it('wraps every input when the plan is a seed send', () => {
    const seed = {
      lockTime: 0n,
      payloadHex: '',
      buyerIndexes: [0],
      inputs: [{
        transactionId: 'dd'.repeat(32),
        index: 0,
        amountSompi: 250000000n,
        sequence: 0n,
        sigOpCount: 1,
        prevSpkVersion: 0,
        prevSpkHex: '20' + 'ee'.repeat(32) + 'ac',
        signatureScriptHex: '',
      }],
      outputs: [{
        valueSompi: 200000000n,
        scriptVersion: 0,
        scriptHex: 'aa20' + 'ff'.repeat(32) + '87',
      }],
    };
    const rest = restTransaction(seed, [{ index: 0, signature_hex: buyerA }]);
    expect(rest.transaction.inputs[0].signatureScript).toBe(`41${buyerA}01`);
  });
});
