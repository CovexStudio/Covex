import { describe, expect, it } from 'vitest';
import { covenantLayout } from '../studioLayout.js';
import { validateButtonLabel } from '../studioLabels.js';

const LOCKS = [{ name: 'Shared savings', entries: [
  { name: 'withdraw', args: [{ name: 'sig', type: 'sig' }] },
  { name: '__leader_transfer', args: [{ name: 'amount', type: 'int' }] },
  { name: '__delegate', args: [] },
] }];

const all = (page) => [...page.content, ...Object.values(page.zones || {}).flat()];

describe('a first page made from the covenant', () => {
  it('places one wired entry button per entry, with checked labels', () => {
    const page = covenantLayout(LOCKS);
    const buttons = all(page).filter((b) => b.type === 'EntryButton');
    expect(buttons.map((b) => b.props.entry)).toEqual(['withdraw', '__leader_transfer', '__delegate']);
    for (const b of buttons) expect(b.props.lock).toBe(0);
    for (const b of buttons) expect(b.props.label).not.toMatch(/^_/);
    for (const b of buttons) expect(validateButtonLabel(b.props.label).ok).toBe(true);
  });

  it('names the covenant, its value and its address from the lock', () => {
    const page = covenantLayout(LOCKS);
    const blocks = all(page);
    expect(blocks.find((b) => b.type === 'Heading' && b.props.size === 'xl').props.text).toBe('Shared savings');
    expect(blocks.filter((b) => b.type === 'CoinValue').map((b) => b.props.field)).toEqual(['amount', 'address']);
  });

  it('every zone belongs to a block on the page and ids are unique', () => {
    for (const layout of ['column', 'split']) {
      const page = covenantLayout(LOCKS, { layout });
      const ids = all(page).map((b) => b.props.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const key of Object.keys(page.zones)) expect(ids).toContain(key.split(':')[0]);
      for (const key of Object.keys(page.zones)) expect(key).toMatch(/^[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/);
    }
  });

  it('uses neutral copy and no banned words or dashes', () => {
    const text = JSON.stringify(covenantLayout(LOCKS, { layout: 'split' }));
    expect(text).not.toMatch(/\b(bet|wager|odds|jackpot|gambl\w*|casino|lotter\w*|pot|gate|template|example)\b/i);
    expect(text).not.toMatch(/[\u2013\u2014]/);
    expect(text).not.toMatch(/Sign and spend|Settle|Refund|Open event|Spend this covenant|Continue to fund/);
  });

  it('a lock with no entries on this device says so instead of placing buttons', () => {
    const page = covenantLayout([{ name: '', entries: [] }]);
    expect(all(page).some((b) => b.type === 'EntryButton')).toBe(false);
    expect(JSON.stringify(page)).toContain('No entry of this covenant is on this device');
  });
});
