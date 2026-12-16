import { describe, it, expect } from 'vitest';
import { cardData, cardTokenValues } from '../cardFrame.js';

// The card figure counts the event's child coins (raffle ticket stubs, entry deposits).
const row = (extra = {}) => ({
  project: { id: 'a'.repeat(64), record: { name: 'New Year Raffle' } },
  instances: [{ contract: 'Raffle', txid: 'b'.repeat(64), index: 0, value: 250000000, unspent: true }],
  counts: { open: 0, live: 0, done: 0 },
  ...extra,
});

describe('cardData counts child coins', () => {
  it('uses row.sompi when it includes child coins', () => {
    const d = cardData(row({ sompi: 350000000, child_coins: 2 }));
    expect(d.locked).toBe('3.5 KAS');
    expect(cardTokenValues(d).pot).toBe('3.5 KAS');
    expect(d.coins).toBe(3);
    expect(d.assets[0].amount).toBe('350000000');
  });
  it('falls back to the followed coins without row.sompi', () => {
    const d = cardData(row());
    expect(d.locked).toBe('2.5 KAS');
    expect(d.coins).toBe(1);
  });
  it('never shows less than the followed coins', () => {
    expect(cardData(row({ sompi: 100000000 })).locked).toBe('2.5 KAS');
  });
});
