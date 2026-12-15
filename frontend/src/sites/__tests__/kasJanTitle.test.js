import { describe, expect, it } from 'vitest';
import { eventTitle, priceDayTitle } from '../siteKinds.js';
import { dropUnbackedOwnerClaim } from '../../lib/covenantSpec/extract.js';

const jan1 = { covenant_id: 'cd35851a', ctor_values: { resolve_ts: 1798761600 } };
const game = { key: 'price_event', title: 'Higher or lower', active: [jan1], waiting: [] };

describe('KAS Jan 1, 2027 event page (covexbot 2026-11-30)', () => {
  it('names a price event by its settle day', () => {
    expect(priceDayTitle(jan1)).toBe('KAS price on Jan 1, 2027');
    expect(eventTitle('price_event', jan1, game)).toBe('KAS price on Jan 1, 2027');
    expect(eventTitle('price_event', null, game)).toBe('KAS price on Jan 1, 2027');
  });
  it('keeps the kind title when live events settle on different days or for other kinds', () => {
    const other = { ctor_values: { resolve_ts: 1801440000 } };
    expect(eventTitle('price_event', null, { ...game, active: [jan1, other] })).toBe('Higher or lower');
    expect(eventTitle('price_event', null, { ...game, active: [] })).toBe('Higher or lower');
    expect(eventTitle('connect4', null, { title: 'Connect 4' })).toBe('Connect 4');
  });
  it('drops an owner claim sentence when the script has no owner entry', () => {
    const line = 'KAS price on Jan 1, 2027: two sided event state coin. Deposits close by time. The owner key may claim at any time and must leave at least 1 percent of the coin. That entry does not set the result. The side that is right shares.';
    const entries = ['deposit', 'close', 'propose', 'finalize', 'to_refund', 'pay', 'sweep'].map((name) => ({ name }));
    const [out] = dropUnbackedOwnerClaim([line], entries);
    expect(out).not.toMatch(/owner key|any time|That entry/);
    expect(out).toContain('Deposits close by time.');
    expect(out).toContain('The side that is right shares.');
    expect(dropUnbackedOwnerClaim([line], [...entries, { name: 'owner_claim' }])[0]).toBe(line);
  });
});
