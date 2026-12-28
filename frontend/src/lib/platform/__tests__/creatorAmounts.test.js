import { describe, expect, it } from 'vitest';
import { creatorEventRow, eventCardFacts, lockedSompi } from '../creatorEvents.js';
import { childSompi, observedBalance, withChildSompi } from '../childCoins.js';
import { computeCoverValue, coverTokenValues } from '../movingCover.js';
import { readEventHoldings } from '../eventCoins.js';
import { cardData } from '../cardFrame.js';

const project = { id: 'a'.repeat(64), record: {} };
const point = { txid: 'b'.repeat(64), index: 0 };
const high = '9007199254740993';
const observed = { ...point, value: Number(high), unspent: true, observation: { ...point, value_sompi: high } };
const second = { ...point, index: 1, value: '100000001', unspent: true };
const metric = { from: 'value', op: 'sum', format: 'kas', scale: '1', offset: '0' };

describe('Studio and Explore displayed creator balances', () => {
  it('uses the exact observation on two distinct outputs in one transaction, even for custom cover amounts', () => {
    const row = creatorEventRow(project, [observed, second, { ...point, index: 2, unspent: false }]);
    expect(String(row.sompi)).toBe('9007199354740994');
    expect(coverTokenValues(row).pot).toBe('90071993.54740994 KAS');
    expect(cardData(row).locked).toBe('90071993.54740994 KAS');
    expect(computeCoverValue(metric, project, [observed])).toBe('90071992.54740993 KAS');
  });

  it('includes exact child balances once and refuses a conflicting or repeated output', () => {
    const children = { coins: [second], count: 1, sompi: second.value, complete: true, checked_at: 300 };
    const got = { project: project.id, instances: [observed], children };
    const total = withChildSompi(creatorEventRow(project, got.instances), childSompi(got));
    expect(String(total.sompi)).toBe('9007199354740994');
    expect(readEventHoldings(got, 300000, project).value).toBe(9007199354740994n);
    expect(readEventHoldings({ ...got, instances: [second] }, 300000, project).complete).toBe(false);
    expect(lockedSompi([second, { ...second, txid: point.txid.toUpperCase() }])).toBeNull();
    expect(lockedSompi([second, { ...second, value: 1 }])).toBeNull();
  });

  it('withholds the dashboard total on a failed or conflicting read and recovers on a complete one', () => {
    const children = { coins: [second], count: 1, sompi: second.value, complete: true, checked_at: 300 };
    const got = { project: project.id, instances: [observed], children };
    for (const patch of [
      { node_read: false }, { truncated: true }, { instances: [observed, second] },
      { instances: [{ ...observed, project_id: 'c'.repeat(64) }] },
      { instances: [{ ...observed, value: 5 }] },
      { instances: [{ ...point, unspent: true, value: '18446744073709551615' }] },
      { children: { ...children, complete: false } }, { children: { ...children, checked_at: 254 } },
    ]) expect(observedBalance({ ...got, ...patch }, project, 300000)).toBeNull();
    expect(observedBalance(got, project, 300000)).toBe(9007199354740994n);
    expect(observedBalance({ project: project.id, instances: [] }, project, 300000)).toBe(0n);
  });

  it('does not turn a failed child read, overflow or missing parent into a total', () => {
    const row = creatorEventRow(project, [second]);
    expect(childSompi({ children: { complete: false, sompi: '0' } })).toBeNull();
    expect(childSompi({ children: { sompi: 'invalid' } })).toBeNull();
    expect(withChildSompi(row, null).sompi).toBeNull();
    expect(withChildSompi(row, 18446744073709551615n).sompi).toBeNull();
    expect(withChildSompi({ ...row, sompi: null }, 1n).sompi).toBeNull();
    expect(coverTokenValues({ ...row, sompi: null }).pot).toBe('Unavailable');
    expect(eventCardFacts({ project, sompi: null }).status).toBe('Balance unavailable');
  });

  it('distinguishes confirmed empty from missing and contradictory rows', () => {
    expect(lockedSompi([])).toBe(0n);
    expect(lockedSompi([{ unspent: false }])).toBe(0n);
    expect(lockedSompi(null)).toBeNull();
    for (const bad of [null, {}, { unspent: null, value: '0' }, { ...observed, value: 5 }, { ...second, unspent_from: 'last_good' }]) {
      expect(lockedSompi([second, bad])).toBeNull();
    }
  });

  it.each([null, '4.1', '1e8', true, -1, 0.1, 9007199254740992, '18446744073709551616'])(
    'marks the whole balance unavailable for invalid coin %#', value => {
      const bad = { ...point, value, unspent: true };
      const row = creatorEventRow(project, [second, bad]);
      expect(row.sompi).toBeNull();
      expect(row.tvl_kas).toBeNull();
      expect(coverTokenValues(row).pot).toBe('Unavailable');
      expect(computeCoverValue(metric, project, [second, bad])).toBe('Unavailable');
    });
});
