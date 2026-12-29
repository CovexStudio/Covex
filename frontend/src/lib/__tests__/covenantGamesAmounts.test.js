import { describe, expect, it } from 'vitest';
import { gameLiveTvlKas, groupTemplates, instanceLockedSompi, instanceText } from '../covenantGames.js';

const row = (value_sompi, index = 0) => ({ current_coin: { value_sompi, index, tx_id: 'a'.repeat(64), unspent: true } });
const total = (...waiting) => gameLiveTvlKas({ waiting, active: [] });

describe('Explore game amounts', () => {
  it('keeps low bits and never adds decimal KAS using floating point', () => {
    expect(instanceLockedSompi(row('9007199254740993'))).toBe(9007199254740993n);
    expect(total(row('9007199254740993'), row(1, 1))).toBe('90071992.54740994');
    expect(gameLiveTvlKas({ tables: [{ tvl_kas: 0.1 }, { tvl_kas: '0.2' }] })).toBe(0.3);
    expect(gameLiveTvlKas({ tables: [{ tvl_sompi: '9007199254740993', tvl_kas: 90071992.54740992 }] })).toBe('90071992.54740993');
    expect(gameLiveTvlKas({ tvl_sompi: '1' })).toBe(0.00000001);
    expect(total(row('18446744073709551615'))).toBe('184467440737.09551615');
    expect(total(row('18446744073709551615'), row(1, 1))).toBeNull();
  });
  it('deduplicates outpoints, retains other indexes and withholds conflicts', () => {
    const one = row(100000001);
    const two = row(2, 1);
    two.current_coin.tx_id = two.current_coin.tx_id.toUpperCase();
    expect(gameLiveTvlKas({ waiting: [one, row(2, 1)], active: [two] })).toBe(1.00000003);
    expect(total(one, row(100000000))).toBeNull();
    expect(total({ current_coin: { unspent: false } })).toBe(0);
    expect(total({ current_coin: { value_sompi: 20, unspent: null } })).toBeNull();
    expect(total()).toBe(0);
    expect(gameLiveTvlKas({})).toBeNull();
  });
  it('uses only current waiting and in-play rows, even for grouped templates', () => {
    const templates = [
      { kind: 'guess_pips', tvl_sompi: 123000000, instances: { waiting: [row(123000000)], active: [], finished: [row(1, 1)] } },
      { kind: 'guess_cent', tvl_sompi: 700000000, instances: { waiting: [row(700000000, 2)], active: [] } },
    ];
    expect(gameLiveTvlKas(groupTemplates({ templates }).find(g => g.key === 'guess_cent'))).toBe(1.23);
  });
  it('withholds partial observations even if a rounded legacy summary is present', () => {
    for (const g of [{ tables: [{ tvl_kas: null }] }, { tvl_sompi: false, tvl_kas: 1 }, { tvl_kas: '0.000000001' },
      { waiting: [row(100), row(null, 1)], active: [], tvl_kas: 0.000001 }, { active: null, waiting: [] },
      { tables: [{ tvl_kas: 1 }, {}] }]) expect(gameLiveTvlKas(g)).toBeNull();
  });
  it('does not substitute a historical deposit for an unavailable current amount', () => {
    expect(instanceText({ ...row(null), deposit_sompi: 500000000 })).toBe('game value unavailable');
    expect(instanceText({ current_coin: { value_sompi: 6, unspent: null } })).toBe('game value unavailable');
    expect(instanceText({ current_coin: { value_sompi: 6, unspent: false } })).toBe('coin spent');
    expect(instanceText({ deposit_sompi: 500000000 })).toBe('deposit 5 KAS');
    expect(instanceText(row('9007199254740993'))).toBe('game value 90,071,992.54740993 KAS');
  });
  it.each([null, undefined, '1.23', '123e4', false, -1, 0.5, 9007199254740992, '18446744073709551616'])(
    'refuses a partial sum for invalid coin %#', value => {
      expect(instanceLockedSompi(row(value))).toBeNull();
      expect(total(row(1), row(value, 1))).toBeNull();
    });
});
