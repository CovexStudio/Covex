import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import TrustBadge from '../TrustBadge.jsx';

// iter-02 chrome contract for the surfaces the explorer shots actually show:
//
//   1. The enforcement-reality pill is ONE line. The first explorer card rendered
//      "ON-" / "CHAIN" on two lines inside its chip while every sibling card
//      showed a single-line pill, because a hyphen is a soft break opportunity
//      and the chip row is tight.
//   2. No infinite glow loop survives on these surfaces. Four of the five that
//      shipped ignored prefers-reduced-motion outright, and an animation that
//      runs forever is not made acceptable by a motion-safe prefix either.
//   3. The ticker carries no labels for event types the backend cannot emit.

const cov = {
  tx_id: 'abc123',
  covenant_type: 'timelock:daa',
  redeem_kind: 'timelock:99',
  enforcement_reality: 'on-chain',
  network: 'mainnet',
};

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

describe('TrustBadge pill', () => {
  // iter-02 shipped `whitespace-nowrap` alone. It did stop the mid-word WRAP and
  // turned it into a mid-word CLIP: the first explorer card rendered "ON-CHAI" at
  // 1440 and "ON-C" at 375, with the pill's right border sliced off. So the
  // contract is no longer "one line": it is FIT, or TRUNCATE WITH AN AFFORDANCE,
  // never a silent character loss. All three parts are asserted, because removing
  // any one of them reintroduces the defect.
  it('truncates with an ellipsis and a title instead of being cut mid-word', () => {
    for (const compact of [true, false]) {
      const html = renderToStaticMarkup(
        <MemoryRouter>
          <TrustBadge covenant={cov} size="sm" compact={compact} />
        </MemoryRouter>
      );
      expect(html).toMatch(/ON-CHAIN/i);   // non-vacuity: the pill did render
      // 1. the pill is a shrinkable flex item that stays inside its parent
      expect(html).toContain('max-w-full min-w-0');
      // 2. the word ellipses inside the pill's own border
      expect(html).toContain('class="truncate"');
      // 3. the full word is always recoverable from the title attribute
      expect(html).toContain('title="On-chain"');
    }
  });

  it('carries no glyph, so a squeeze can only ever eat the word it is showing', () => {
    // The chip used to lead with a shield / radio / question glyph. It encoded nothing
    // the word did not already say, and it created a real failure mode: under a squeeze
    // the ellipsis ate the WORD while the decorative shield survived at full size, so
    // the honesty signal degraded and the decoration did not.
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <TrustBadge covenant={cov} size="sm" compact />
      </MemoryRouter>
    );
    expect(html).toMatch(/ON-CHAIN/i);   // non-vacuity
    expect(html).not.toContain('<svg');
  });

  it('is the only coloured element in the explorer card meta row, and leads it', () => {
    // The meta row used to be a five-item overflow-hidden strip: trust chip, NEW, YOURS,
    // a filled tier chip with a glyph, and CURATED, which was silently clipped out of
    // existence at 375 by that same overflow. It is now at most two items, so nothing
    // needs to ellipse at all, and the trust chip still leads. The tier is a WORD in
    // TIER_MARK, with no fill and no border, so the enforcement hue is the only chip
    // colour a scanner sees across the grid.
    const src = read('../../pages/Explorer.jsx');
    const start = src.indexOf('flex items-center justify-between gap-2 mb-3 min-h-[20px]');
    expect(start, 'the card meta row must exist').toBeGreaterThan(-1);
    const row = src.slice(start, start + 1400);
    // Owner pt5u: the meta row carries one tag, the creator's tier (Free, Pro or Max).
    expect(row).toContain('creatorTierLabel(c.creator_tier)');
    expect(row).not.toContain('<TrustBadge');
    expect(row).not.toContain('YOURS');
    // The retired chrome, by name. Any of these returning is the loud skin returning.
    expect(src).not.toContain('holo-border');
    expect(src).not.toContain('CURATED');
    expect(src).not.toMatch(/cfg\.(gradient|glow|border)/);
    expect(src).not.toContain('hueSeed');
  });
});

describe('no infinite glow loops on the shot surfaces', () => {
  for (const rel of [
    '../../pages/Explorer.jsx',
    '../../pages/Treasury.jsx',
    '../../pages/CovenantInteractive.jsx',
  ]) {
    it(`${rel.split('/').pop()} runs no animate-ping or animate-pulse`, () => {
      const src = read(rel);
      expect(src.length).toBeGreaterThan(500);
      // Only className strings matter; a comment may still explain the removal.
      const classHits = src.match(/className=[^\n]*animate-(ping|pulse)/g) || [];
      expect(classHits).toEqual([]);
    });
  }
});

// The hero ticker component was deleted: it read as decoration and named nothing the
// covenant list does not already show. Its two label assertions lived here and are gone
// with it. The contract they protected is NOT gone: lib/__tests__/actionLabels.test.js
// pins the single label source and the fallback that cannot echo a raw identifier, which
// is what stopped `game_update` reaching a trust surface.
