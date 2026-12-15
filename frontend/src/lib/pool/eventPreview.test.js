import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { savePoolEventPage } from '../covenantPage.js';
import { PRODUCT_DEPLOY_KINDS } from '../productDeployAvailability.js';
import { previewEventRedeem } from './eventPreview.js';
import { MAX_POSITIONS } from './script.js';

beforeEach(() => {
  const map = new Map();
  globalThis.localStorage = {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    get length() { return map.size; },
    key: (index) => [...map.keys()][index] ?? null,
  };
});

describe('event page preview', () => {
  it('compiles a settlement redeem the empty registry can still open', () => {
    const redeem = previewEventRedeem();
    expect(redeem).toBeInstanceOf(Uint8Array);
    expect(redeem.length).toBeGreaterThan(32);
    const saved = savePoolEventPage({ redeemHex: Buffer.from(redeem).toString('hex') });
    expect(saved.ok).toBe(true);
    expect(saved.address.startsWith('kaspa:')).toBe(true);
    expect(MAX_POSITIONS).toBe(8);
    expect(PRODUCT_DEPLOY_KINDS).not.toContain('two_outcome_pool');
    expect(PRODUCT_DEPLOY_KINDS).not.toContain('conditional_pool');
    const src = readFileSync(new URL('./eventPreview.js', import.meta.url), 'utf8');
    expect(src).not.toMatch(/fill\(9\)/);
    expect(src).not.toContain('High Table');
  });
});
