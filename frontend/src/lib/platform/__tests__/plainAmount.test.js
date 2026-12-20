import { describe, it, expect } from 'vitest';
import { plainAmount, plainPayee } from '../plainAmount.js';
import { conditionText } from '../eventDetails.js';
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

describe('conditions read as words', () => {
  it('turns arithmetic sides into plain amounts', () => {
    const t = conditionText({ left: 'state.stake * 2 - (state.stake * 100 / 10000) * 2 + state.tw', op: '>=', right: 'state.tb' });
    expect(t).not.toMatch(/[*\/]|10000/);
    expect(t).toMatch(/^198 percent of the stake plus .* is at least /);
  });
  it('keeps simple fields as before', () => {
    expect(conditionText({ left: 'state.stake', op: '>=', right: '300000000' })).toBe('stake is at least 300000000 sompi (3 KAS)');
  });
});

describe('nonlinear amounts read as words', () => {
  it('reads a variable fee rate', () => {
    expect(plainAmount('amount * fee_bps / 10000 * 2')).toBe('twice the fee bps rate of the amount');
  });
  it('speaks nested products with no symbols', () => {
    const t = plainAmount('fresh * lm * (coin_daa - t - cb * (2 - lm)-ca * (lm - 1))');
    expect(t).not.toMatch(/[*\/]/);
    expect(t).toContain('minus the ca times (the lm minus 1)');
  });
  it('reads a negative constant difference', () => {
    expect(plainAmount('0 - 1')).toBe('minus 1');
  });
});

describe('clock formulas and short field names read as plain English', () => {
  const checkers = "contract Checkers(int ta, int tb, byte[32] apk, byte[32] bpk) { int cb; int ca; // phase: 0 open, 1 live, 2 result. res: 1 opener wins, 2 joiner wins, 3 draw, 4 returned.";
  const chess = "contract ChessGame(int tw, int tb, byte[32] wpk, byte[32] bpk) { // res: 1 white wins, 2 black wins, 3 draw, 4 aborted (no fee).";
  it('says the clock formulas as short clauses with no brackets', async () => {
    const { clockCondition, clockLock } = await import('../plainAmount.js');
    expect(clockCondition({ left: 'fresh * lm * (coin_daa - t - cb * (2 - lm) - ca * (lm - 1))', op: '<=', right: '0' })).toBe('the last move was made in time');
    expect(clockCondition({ left: 'fresh * lm * (coin_daa - t - cb * (2 - lm) - ca * (lm - 1))', op: '>', right: '0' })).toBe('the last move came after its clock ran out');
    expect(clockCondition({ left: 'tip_daa', op: '>=', right: 't + cb * (2 - turn) + ca * (turn - 1) + fresh * (turn - lm) * (turn - lm) * (coin_daa - t) + 1' })).toBe('the side to move has run out of time');
    expect(clockCondition({ left: 'tip_daa', op: '>=', right: 'coin_daa + window' })).toBe('the move window has passed since the last move');
    expect(clockCondition({ left: 'moves % 2', op: '==', right: '0' })).toBe('the number of moves is even');
    expect(clockLock('t + cb * (2 - turn) + ca * (turn - 1) + fresh * (turn - lm) * (turn - lm) * (coin_daa - t) + 1')).toBe('the moment the side to move runs out of time');
  });
  it('spells out fee tanks, and the fee tank of the side to move', async () => {
    const { fieldLabels, labelWords, tankSelector } = await import('../plainAmount.js');
    const lc = fieldLabels(checkers);
    expect(lc.ta).toBe("opener's fee tank");
    expect(lc.tb).toBe("joiner's fee tank");
    expect(tankSelector('tb * (2 - turn) + ta * (turn - 1)', lc)).toBe('the fee tank of the side to move');
    expect(tankSelector('ta * (turn - 1) + tb * (2 - turn)', lc)).toBe('the fee tank of the side to move');
    expect(tankSelector('ta * (lm - 1) + tb * (2 - lm)', lc)).toBe('the fee tank of the side that moved last');
    expect(tankSelector('ta * (turn - 1) + tb * (2 - lm)', lc)).toBe('');
    expect(tankSelector('ta * (-1) + tb * (2 - turn)', lc)).toBe('');
    const lh = fieldLabels(chess);
    expect(labelWords("198 percent of the stake plus the tw is at least the tb", lh)).toBe("198 percent of the stake plus White's fee tank is at least Black's fee tank");
    expect(conditionText({ left: 'state.tb', op: '>=', right: 'fee' }, {}, lc)).toBe("the joiner's fee tank is at least the network fee");
  });
  it('reads the result field from the contract comment', async () => {
    const { fieldLabels } = await import('../plainAmount.js');
    expect(conditionText({ left: 'state.res', op: '==', right: '1' }, {}, fieldLabels(chess))).toBe('White wins');
    expect(conditionText({ left: 'state.res', op: '==', right: '2' }, {}, fieldLabels(checkers))).toBe('the joiner wins');
    expect(conditionText({ left: 'state.res', op: '==', right: '3' }, {}, fieldLabels(checkers))).toBe('the game is a draw');
  });
});
