import { describe, expect, it } from 'vitest';
import { EATER_BASE_PX, EATER_GROW_PER_EAT, EATER_MAX_PX, eaterSizeAfterEats } from '../eaterSize.js';

describe('eater size', () => {
  it('gets bigger on every eat and stops at the cap', () => {
    expect(EATER_GROW_PER_EAT).toBeLessThanOrEqual(4);
    expect(eaterSizeAfterEats(0)).toBe(EATER_BASE_PX);
    expect(eaterSizeAfterEats(1)).toBe(EATER_BASE_PX + EATER_GROW_PER_EAT);
    expect(eaterSizeAfterEats(2)).toBeGreaterThan(eaterSizeAfterEats(1));
    let size = eaterSizeAfterEats(0);
    for (let n = 1; n < 40; n += 1) {
      const next = eaterSizeAfterEats(n);
      expect(next).toBeGreaterThanOrEqual(size);
      expect(next - size === 0 || next - size === EATER_GROW_PER_EAT).toBe(true);
      size = next;
    }
    expect(eaterSizeAfterEats(100)).toBe(EATER_MAX_PX);
    expect(EATER_MAX_PX).toBeGreaterThan(EATER_BASE_PX + EATER_GROW_PER_EAT);
  });
});
