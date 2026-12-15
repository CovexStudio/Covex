import { describe, expect, it } from 'vitest';
import { DOTK_NOT_A_NAME } from '../dotkName.js';
import {
  featuredStudioNames,
  nameIsFree,
  nameIsTaken,
  nameKindLabel,
  normalizeDotkInput,
  parseStudioName,
  studioPriceTable,
  suggestStudioNames,
} from '../studioNames.js';

describe('Studio names reads', () => {
  it('classifies a .k name and never treats taken as a listing', () => {
    expect(normalizeDotkInput('Bitcoin')).toBe('Bitcoin.k');
    expect(parseStudioName('bitcoin.k')).toMatchObject({ ok: true, kind: 'name', parent: 'bitcoin', display: 'bitcoin.k' });
    expect(parseStudioName('not a name').ok).toBe(false);
    expect(parseStudioName('not a name').reason).toBe(DOTK_NOT_A_NAME);
    expect(nameIsFree('free')).toBe(true);
    expect(nameIsTaken('active')).toBe(true);
    expect(nameIsTaken('free')).toBe(false);
    expect(nameKindLabel('free')).toBe('Free');
    expect(nameKindLabel('active')).toBe('Taken');
    expect(nameKindLabel('pending')).toBe('Pending');
  });

  it('suggests directory names and marks featured taken only from the snapshot', () => {
    const deeds = [{ name: 'bitcoin', kind: 'active' }, { name: 'bit', kind: 'active' }, { name: 'kaspa', kind: 'active' }];
    expect(suggestStudioNames('bit', deeds).map((row) => row.name)).toEqual(['bitcoin', 'bit']);
    expect(featuredStudioNames('kaspa, xyzabc', deeds)).toEqual([
      { name: 'kaspa', kind: 'active', taken: true },
      { name: 'xyzabc', kind: '', taken: false },
    ]);
    const prices = studioPriceTable('kaspa:qzy92k0zrazjjlahckaqlkt00xavrlr6kmms4fxtwm95adrsphmjv2wd2eszv');
    expect(prices.ok).toBe(true);
    expect(prices.tiers[0].priceKas).toBe(40);
    expect(prices.venue).toContain('1 extra KAS');
  });
});
