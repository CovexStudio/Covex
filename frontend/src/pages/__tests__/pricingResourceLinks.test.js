import { describe, it, expect } from 'vitest';
import { storagePlans } from '../../lib/planCapacity.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The two pricing resource links were 20px tall. A finger misses a link that short.
// min-h-11 is 44px. The labels and destinations stay.
const SRC = readFileSync(fileURLToPath(new URL('../Pricing.jsx', import.meta.url)), 'utf8');

describe('pricing resource links', () => {
  it('paints one Pricing title word in Kaspa green', () => {
    expect(SRC).toContain('text-[12px] font-bold uppercase tracking-[0.22em] text-kaspa-green mb-4">Pricing</p>');
    expect(SRC).toContain('h-display text-white light:text-slate-900 mb-5">Reusable storage and <span className="text-kaspa-green light:text-teal-700">placement</span>.</h1>');
  });

  it('leaves Learn about Kaspa and Treasury in the footer, not under the price cards', () => {
    expect(SRC).not.toContain('aria-label="Pricing resources"');
    expect(SRC).not.toContain('Learn about Kaspa');
    expect(SRC).not.toContain('Treasury and ranking transparency');
    expect(SRC).not.toContain('Top of Explore');
    expect(storagePlans.at(-1)).toMatchObject({id:'MAX', placement:'Above PRO'});
    expect(SRC).toContain('{tier.placement} on Explore');
    expect(SRC).toContain('Manual renewal only');
    expect(SRC).toContain('one payment, ${validitySpan}');
    expect(SRC).not.toContain('30 days');
  });
});
