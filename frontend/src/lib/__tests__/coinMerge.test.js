// grokbot3 CC-13: one coin funding with a wallet split over many coins.
import { describe, it, expect, vi } from 'vitest';
import { mergePlan, mergeCoinsOrThrow, sompiText, sumSompi } from '../coinMerge.js';

const coin = (kas) => ({ txid: 'a'.repeat(64), index: Math.floor(Math.random() * 1e6), amount: BigInt(Math.round(kas * 1e8)) });

describe('coin merge', () => {
  it('formats sompi exactly', () => {
    expect(sompiText(1013000000n)).toBe('10.13');
    expect(sompiText(100000000n)).toBe('1');
    expect(sompiText(1n)).toBe('0.00000001');
    expect(sumSompi([coin(1), coin(2.5)])).toBe(350000000n);
  });
  it('plans a merge only when several coins together cover the need plus fees', () => {
    expect(mergePlan([coin(6), coin(6)], 1013000000n).kind).toBe('merge');
    expect(mergePlan([coin(6), coin(4.1)], 1013000000n).kind).toBe('short');
    expect(mergePlan([coin(30)], 1013000000n).kind).toBe('short');
    expect(mergePlan([], 1n).kind).toBe('short');
  });
  it('asks the wallet for one self transfer of need plus margin, then asks to press again', async () => {
    const sendPayment = vi.fn(async () => ({ success: true, txid: 'b'.repeat(64) }));
    const me = { address: 'kaspa:qself', sendPayment };
    await expect(mergeCoinsOrThrow(me, [coin(6), coin(6)], 1013000000n)).rejects.toThrow(/press the same button again/);
    expect(sendPayment).toHaveBeenCalledWith('kaspa:qself', '10.23', { purpose: 'combine-coins' });
  });
  it('reports a declined transfer and a real shortfall without sending', async () => {
    const declined = { address: 'kaspa:qself', sendPayment: vi.fn(async () => ({ success: false, error: 'rejected' })) };
    await expect(mergeCoinsOrThrow(declined, [coin(6), coin(6)], 1013000000n)).rejects.toThrow(/not approved \(rejected\)/);
    const poor = { address: 'kaspa:qself', sendPayment: vi.fn() };
    await expect(mergeCoinsOrThrow(poor, [coin(1), coin(1)], 1013000000n, { what: 'Creating' })).rejects.toThrow(/Creating needs 10.13 KAS in one coin and your wallet holds 2 KAS/);
    expect(poor.sendPayment).not.toHaveBeenCalled();
  });
});
