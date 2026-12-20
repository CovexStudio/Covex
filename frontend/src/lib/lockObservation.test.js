import { describe, expect, it } from 'vitest';
import { observedBalance, outpointDaa } from './lockObservation.js';
import { absoluteProgress, csvProgress, refundPathAgeNote } from './liveTrackers.js';
import { fetchAddressBalanceSompi, fetchAddressUtxos } from './kaspaPublicApi.js';

const txid = 'a0'.repeat(32);
const other = 'b1'.repeat(32);
const coin = { txid, index: 1, amountSompi: '1201', daaScore: 999 };
const rows = [{ ...coin, txid: other, daaScore: 120 }, { ...coin, index: 0, daaScore: 450 }, coin];
const read = value => ({ fetchImpl: async () => ({ ok: true, json: async () => value }), fallback: false });

describe('relative conditions use the selected coin', () => {
  it('distinguishes all outputs at the same address', () => {
    expect(outpointDaa(rows, txid + ':1')).toBe(999);
    expect(outpointDaa(rows, txid, 1)).toBe(999);
    expect(outpointDaa(rows, txid)).toBe(450);
    expect(outpointDaa(rows, txid + ':1', 0)).toBeNull();
    expect(outpointDaa(rows, txid + ':1:0')).toBeNull();
    expect(outpointDaa(rows, 'c2'.repeat(32))).toBeNull();
    const status = tipDaa => csvProgress({ utxoDaa: outpointDaa(rows, txid, 1), tipDaa, csvBlocks: 120 });
    expect(status(1000)).toMatchObject({ elapsed: false, aged: 1, remaining: 119 });
    expect(status(1118).elapsed).toBe(false);
    expect(status(1119).elapsed).toBe(true);
    expect(status(980).remaining).toBeNull();
    expect(outpointDaa([...rows, coin], txid, 1)).toBeNull();
  });
  it.each([{ pending: true }, { reorged: true }, { index: false }, { amountSompi: null },
    { daaScore: 0 }, { daaScore: '1e10' }, { daaScore: 2 ** 53 }])('ignores stale or malformed evidence %j', patch => {
    expect(outpointDaa([{...coin, ...patch}], txid, 1)).toBeNull();
  });
  it.each([undefined, null, '', true, false, '0', 0, -1, 0.1, '1e4', 2 ** 53])('missing scores cannot mature a refund %j', score => {
    const status = csvProgress({ tipDaa: 1000, utxoDaa: score, csvBlocks: 1 });
    expect(status).toMatchObject({ elapsed: false, remaining: null, aged: null });
    expect(absoluteProgress({ tipDaa: score, lockDaa: 1, deployedDaa: 1 })).toMatchObject({ remaining: null, elapsed: false });
    expect(refundPathAgeNote({ confidence: 'verified', kind: 'conditional_outcome',
      minSequence: 10, tipDaa: 500, utxoDaa: score })).not.toContain('has aged');
  });
  it.each([true, false, -1, 2 ** 53, ' ', [], ['1'], 0.5, '1e2', '1KAS'])('does not convert %j to an address balance', async value => {
    expect(observedBalance(value).status).toBe('unavailable');
    await expect(fetchAddressBalanceSompi('kaspa:fixture', 'mainnet', null, read({ balance: value }))).rejects.toThrow(/balance/);
  });
  it('preserves one sompi and reports malformed node rows as unavailable', async () => {
    expect(observedBalance('100000003')).toMatchObject({ display: '1.00000003', sompi: 100000003 });
    expect(observedBalance(1).display).toBe('0.00000001');
    expect(observedBalance(0).display).toBe('0');
    await expect(fetchAddressUtxos('kaspa:fixture', 'mainnet', null, read({}))).rejects.toThrow(/unspent/);
    const invalid = [{outpoint: { transactionId: txid }, utxoEntry: { blockDaaScore: true, amount: ['3'] }}];
    const result = await fetchAddressUtxos('kaspa:fixture', 'mainnet', null, read(invalid));
    expect(result[0]).toMatchObject({ index:null, amountSompi:null, daaScore:null });
  });
});
