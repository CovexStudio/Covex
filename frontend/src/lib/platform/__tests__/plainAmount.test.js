import { describe, it, expect } from 'vitest';
import { plainAmount, plainPayee } from '../plainAmount.js';
import { feeRows } from '../detailsCategories.js';
import { coinCountText, addressOnlyCount } from '../../../components/details/EventDetails.jsx';

describe('plain English payouts', () => {
  it('turns fee arithmetic into real percentages', () => {
    expect(plainAmount('(stake * 100 / 10000) * 2')).toBe('2 percent of the stake');
    expect(plainAmount('stake * 200 / 10000')).toBe('2 percent of the stake');
    expect(plainAmount('state.stake * 2')).toBe('twice the stake');
    expect(plainAmount('value - fee')).toBe("the coin's value minus the network fee");
    expect(plainAmount('stake * 2 - stake * 200 / 10000')).toBe('198 percent of the stake');
    expect(plainAmount('pot')).toBe('the pot');
    expect(plainAmount('100000000')).toBe('1 KAS');
  });
  it('falls back to words for anything that is not a plain sum', () => {
    const t = plainAmount('a * b');
    expect(t).not.toMatch(/[*/]/);
    expect(t).toContain('times');
  });
  it('names a contract payee in words', () => {
    expect(plainPayee('ChessVault (kaspa:pqxyz)')).toBe('the Chess vault');
    expect(plainPayee('the wallet key held in the winner field')).toBe('the wallet key held in the winner field');
  });
  it('fee rows never show code', () => {
    const d = { contracts: [{ name: 'ChessGame', ctor: [], entries: [] }], steps: [{ label: 'Pay the winner', pays: [{ to: 'ChessVault (kaspa:pq1)', value: '( stake * 100 / 10000 ) * 2', raw: '(stake * 100 / 10000) * 2', keeps: [] }] }] };
    const rows = feeRows(d);
    expect(rows[0].value).toBe('2 percent of the stake goes to the Chess vault.');
    for (const r of rows) expect(String(r.value)).not.toMatch(/[*/]|10000/);
  });
});

describe('coin count wording matches the total', () => {
  it('counts coins at a contract address that are not followed', () => {
    const coins = [{ txid: 'aa', index: 0 }];
    const at = { ChessTable: [{ txid: 'aa', index: 0, amount: '50000000' }], ChessVault: [{ txid: 'bb', index: 1, amount: '100000000' }] };
    expect(addressOnlyCount(at, coins)).toBe(1);
    expect(coinCountText(1, 1)).toBe(", in 2 coins: 1 followed coin and 1 coin at a contract's own address");
    expect(coinCountText(3, 0)).toBe(', in 3 coins');
    expect(coinCountText(0, 2)).toBe(", in 2 coins at the contracts' own addresses");
    expect(coinCountText(0, 0)).toBe('');
  });
});
