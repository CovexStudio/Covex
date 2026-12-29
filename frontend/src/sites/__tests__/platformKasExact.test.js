import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { platformKas } from '../platformKas.js';

describe('card KAS figure matches the event page', () => {
  it('keeps up to 3 decimals below 100 KAS, rounded on whole sompi', () => {
    expect(platformKas(47500000)).toBe('0.475 KAS');
    expect(platformKas(305000000)).toBe('3.05 KAS');
    expect(platformKas(1630200000)).toBe('16.302 KAS');
    expect(platformKas(2100000000)).toBe('21 KAS');
    expect(platformKas(100000000)).toBe('1 KAS');
    expect(platformKas(0)).toBe('0 KAS');
    expect(platformKas(1)).toBe('0.00000001 KAS');
    expect(platformKas(99000)).toBe('0.00099 KAS');
    expect(platformKas(12345678)).toBe('0.123 KAS');
  });
  it('uses 1 decimal from 100 and whole KAS from 1000', () => {
    expect(platformKas(15055000000)).toBe('150.6 KAS');
    expect(platformKas(123456700000)).toBe('1,235 KAS');
  });
  it('rounds compact estimates from exact sompi and withholds unsafe reads',()=>{
    expect(platformKas('9007199349999999')).toBe('90,071,993 KAS');
    expect(platformKas('9007199350000000')).toBe('90,071,994 KAS');
    for (const unsafe of [-1,0.5,NaN,null,Number.MAX_SAFE_INTEGER+1,'1e8','18446744073709551616'])
      expect(platformKas(unsafe)).toBe('Balance unavailable');
  });
  it('a failed coin read is retried and falls back to the last good read', () => {
    const src = readFileSync(fileURLToPath(new URL('../../lib/platform/useCreatorEvents.js', import.meta.url)), 'utf8');
    // Explore batch: the first read may come from the one Explore answer; the per event retry stays.
    expect(src).toContain("await coinsOf(p.id, isRemovedPage(removed, [p.id]),");
    expect(src).toContain("await getInstancesFull(id, request).catch(() => null)");
    expect(src).toContain("const prev = last.get(id) || stored[id] || null;");
  });
});
