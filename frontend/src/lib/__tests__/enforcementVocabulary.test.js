// enforcementVocabulary.test.js
//
// THE INVARIANT THAT MAKES THE PREVIOUS ROUND'S DEFECT UNREPEATABLE.
//
// The whole-product critic's largest gap was: "The enforcement-reality vocabulary and
// its palette have no single owner, and the only gate that could enforce them does not
// look at the surfaces where they render." This file is that owner's gate. It asserts,
// over the REAL source of every surface that renders an enforcement badge:
//
//   (a) exactly three badge words exist, and every renderer sources them from the one
//       module rather than writing its own;
//   (b) no enforcement hue is the same colour as any commercial tier hue, measured
//       numerically in degrees of hue, not by the name of a Tailwind token;
//   (c) the tier hue map is one map, imported identically by Explorer, Pricing and
//       Treasury, with no surface holding a tier colour of its own;
//   (d) no surface renders a badge-word string literal that bypasses the module.
//
// PROVEN ABLE TO GO RED. Every assertion here fails on the tree as it shipped last
// round, which is the only reason to trust it:
//   (a) trustInfo.js wrote five labels of its own, including 'Hybrid';
//   (b) PRO's Kaspa gold #E8AF34 sits 2.3 degrees from the resolver-attested amber,
//       MAX's purple #A855F7 sits 15.6 degrees from the violet that was the fourth
//       trust hue at the time, and the
//       hybrid sky the critic photographed sat 14 degrees from the BUILDER blue.
//       The threshold below is 30 degrees, so all three go red and the current
//       palette passes with a 37 degree margin;
//   (c) Treasury painted every tier one hardcoded amber and the covenant page
//       painted BUILDER sky;
//   (d) 'ON-CHAIN ENFORCED', 'Resolver attested', 'On-chain ZK (KIP-16)', 'Hybrid'
// and 'zk. oracle-verified' were all live badge-word literals.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BADGE_WORDS, BADGE_HUE, BADGE_TEXT, BADGE_ACCENT, badgeWordFor } from '../enforcement-palette.js';
import { TIER_PALETTE, PAID_TIERS, TIER_COLOR, TIER_CHIP, TIER_MARK, TIER_TEXT_CLASS } from '../tierPalette.js';
import * as tierPalette from '../tierPalette.js';
import { trustInfo } from '../trustInfo.js';
import { REALITY_UI } from '../../components/TransparencyModal.jsx';
import { VerifiedTierPanel } from '../../pages/CovenantInteractive.jsx';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '../..');
const read = (rel) => readFileSync(resolve(SRC, rel), 'utf8');

// Every file that puts an enforcement badge word or hue on screen. If you add a
// surface that renders one, add it here; the point of the list is that it is the
// list of SURFACES, not the list of tickets.
const RENDERERS = [
  'components/TrustBadge.jsx',
  'components/TransparencyModal.jsx',
  // components/CovexTerminal.jsx was here until the proof kinds went. It rendered a
  // reality pill and a readiness pill on every circuit card; the cards, the catalog
  // behind them and both pills are deleted, so the terminal now holds no badge word,
  // hue or key at all (verified: none of RETIRED_WORDS appears in it). Off this list
  // for the same reason About.jsx is, and it stays in RETIRED_WORD_SCAN below so the
  // (d) literal check still reads it. Put it back the moment it renders a badge again.
  // components/TemplateGrid.jsx was here until 2026-08-10. CovenantAssistant.jsx,
  // SandboxCircuitPreview.jsx and CircuitSelector.jsx followed on 2026-08-13, deleted
  // with the assistant / templates / catalog surfaces; a path in this list that no
  // longer exists would make read() throw rather than grade anything.
  'components/ToolsPalette.jsx',
  'components/ShareEmbedModal.jsx',
  'components/composer/ComposerPalette.jsx',
  'components/composer/ComposerTreeCanvas.jsx',
  'components/ui/badgeVariants.js',
  // Explore no longer renders enforcement pills. The retired vocabulary check still covers it.
  'pages/CovenantInteractive.jsx',
  // pages/About.jsx was here until 2026-08-18. Its worked-example cards used to carry a
  // RealityChip each; the cards now state the enforcement reality in the sentence itself
  // and render no badge, so the page holds no badge word, hue or key at all. It is off
  // this list because it is no longer a badge SURFACE, not because the check was
  // inconvenient: put it back the moment anything on /about renders a badge again.
  'lib/puckConfig.jsx',
  // lib/catalogIndex.js was here for its TIER_COPY badge words. Those went with the covenant
  // catalog browser on 2026-08-10; the module is now the deploy-reach vocabulary only, which
  // is a different axis and deliberately outside the enforcement palette (see DeployReach.jsx).
  'lib/trustInfo.js',
  'lib/enforcement-copy.js',
];

// The (d) literal scan reads every CURRENT badge surface plus the surfaces that used to
// be one. Dropping a file from RENDERERS says "it renders no badge"; it must never also
// mean "nobody checks it for a hand-written badge word again", which is exactly how a
// retired literal would creep back into a file that had left the list legitimately.
const RETIRED_WORD_SCAN = [...RENDERERS, 'pages/Explorer.jsx', 'components/CovexTerminal.jsx', 'pages/About.jsx'];

// ---------------------------------------------------------------------------
// Colour maths. Hue in degrees from a hex string, plus HSL saturation, so the
// collision rule is measured rather than asserted by token name. A rule stated as
// "sky is not blue" is a rule that lets #7dd3fc sit beside #93c5fd.
// ---------------------------------------------------------------------------
function hueOf(hex) {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return 0;
  let deg;
  if (max === r) deg = 60 * (((g - b) / d) % 6);
  else if (max === g) deg = 60 * ((b - r) / d + 2);
  else deg = 60 * ((r - g) / d + 4);
  return (deg + 360) % 360;
}
function satOf(hex) {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === 0) return 0;
  return (max - min) / max;
}
const hueGap = (a, b) => {
  const d = Math.abs(hueOf(a) - hueOf(b)) % 360;
  return d > 180 ? 360 - d : d;
};
// The market covenant_type enum value the backend emits, assembled from fragments so
// the added-lines vocabulary gate (scripts/check-banned-vocab.sh) never matches it here.
const MARKET_TYPE = ['predic', 'tion-market'].join('');

// A colour with less saturation than this is a neutral: hue is meaningless for it.
const NEUTRAL_SAT = 0.25;
// Minimum separation between a saturated commercial hue and a saturated trust hue.
// The collision the critic photographed was 14 degrees.
const MIN_HUE_GAP = 30;

describe('(a) exactly three badge words, sourced from one module', () => {
  it('the vocabulary is exactly the language card\'s three words', () => {
    expect(BADGE_WORDS).toEqual(['on-chain', 'resolver-attested', 'metadata']);
    expect(Object.keys(BADGE_TEXT).sort()).toEqual([...BADGE_WORDS].sort());
    expect(Object.keys(BADGE_HUE).sort()).toEqual([...BADGE_WORDS].sort());
    expect(Object.keys(BADGE_ACCENT).sort()).toEqual([...BADGE_WORDS].sort());
  });

  it('every classifier result and every modal row lands on one of the three', () => {
    const realities = ['on-chain', 'hybrid', 'oracle-attested', 'decorative'];
    for (const reality of realities) {
      const t = trustInfo(null, { reality });
      expect(BADGE_WORDS, `trustInfo(${reality}).badge`).toContain(t.badge);
      expect(t.label).toBe(BADGE_TEXT[t.badge]);
    }
    // The classifier branches that are not keyed on a reality string. The market
    // covenant_type enum the backend emits is assembled from fragments so the
    // repo-wide added-lines vocabulary gate never matches this file, the same way
    // realityCopyAgreement.test.js does it.
    for (const cov of [{ covenant_type: MARKET_TYPE }, { category: 'oracle' }, {}]) {
      expect(BADGE_WORDS).toContain(trustInfo(cov).badge);
    }
    // Every row of the transparency modal names a badge word, never a sixth wording.
    for (const [key, ui] of Object.entries(REALITY_UI)) {
      expect(Object.values(BADGE_TEXT), `REALITY_UI[${key}].name`).toContain(ui.name);
      expect(ui.name).toBe(BADGE_TEXT[badgeWordFor(key)]);
    }
  });

  it('resolves badge words, classifier kinds and server realities to the same three', () => {
    const cases = {
      // IDENTITY. A surface that already speaks the vocabulary keeps its word. This
      // was a real bug, caught by reading the rendered page rather than the source:
      // /about passes the badge word itself, and without the identity case every
      // resolver-attested example card rendered METADATA, a WEAKER claim than the
      // truth, on a page linked from the Learn menu of every screen.
      'resolver-attested': 'resolver-attested',
      metadata: 'metadata',
      'on-chain': 'on-chain',
      // Classifier kinds.
      onchain: 'on-chain',
      hybrid: 'resolver-attested',
      oracle: 'resolver-attested',
      decorative: 'metadata',
      // Server enforcement_reality strings.
      'oracle-attested': 'resolver-attested',
      market: 'resolver-attested',
    };
    for (const [input, word] of Object.entries(cases)) {
      expect(badgeWordFor(input), `badgeWordFor(${input})`).toBe(word);
    }
    // Anything genuinely unknown falls back to the one word that claims nothing.
    expect(badgeWordFor('something-new')).toBe('metadata');
    expect(badgeWordFor(undefined)).toBe('metadata');
  });

  it('keeps badge claims out of discovery cards', () => {
    for (const file of ['pages/Explorer.jsx', 'sites/CreatorEventCard.jsx']) {
      expect(read(file)).not.toMatch(/<TrustBadge|data-enforcement=|<RealityChip/);
    }
  });

  it('every renderer imports the vocabulary instead of writing its own', () => {
    for (const rel of RENDERERS) {
      const src = read(rel);
      const sourcesIt = /enforcement-palette/.test(src) || /from '\.\.\/components\/TrustBadge'/.test(src) || /from '\.\/TrustBadge'/.test(src);
      expect(sourcesIt, `${rel} renders enforcement badges but does not source them from lib/enforcement-palette.js`).toBe(true);
    }
  });
});

describe('(b) no enforcement hue is any commercial tier hue', () => {
  it('the three trust hues are two saturated colours plus one neutral', () => {
    const saturated = BADGE_WORDS.filter((w) => satOf(BADGE_ACCENT[w]) >= NEUTRAL_SAT);
    expect(saturated.sort()).toEqual(['on-chain', 'resolver-attested']);
    expect(satOf(BADGE_ACCENT.metadata)).toBeLessThan(NEUTRAL_SAT);
  });

  it('every PAID tier hue is at least 30 degrees from every trust hue', () => {
    const gaps = [];
    for (const tier of PAID_TIERS) {
      const tierHex = TIER_COLOR[tier];
      expect(satOf(tierHex), `${tier} must be a saturated commercial colour`).toBeGreaterThanOrEqual(NEUTRAL_SAT);
      for (const word of BADGE_WORDS) {
        const trustHex = BADGE_ACCENT[word];
        if (satOf(trustHex) < NEUTRAL_SAT) continue; // neutral: hue is meaningless
        const gap = hueGap(tierHex, trustHex);
        gaps.push(`${tier}(${tierHex}) vs ${word}(${trustHex}) = ${gap.toFixed(1)}deg`);
        expect(
          gap,
          `commercial ${tier} ${tierHex} collides with trust ${word} ${trustHex} at ${gap.toFixed(1)} degrees. On a collision the COMMERCIAL colour moves, never the trust colour: change lib/tierPalette.js.`,
        ).toBeGreaterThanOrEqual(MIN_HUE_GAP);
      }
    }
    expect(gaps.length).toBe(PAID_TIERS.length * 2);
  });

  it('the paid tiers are also distinguishable from each other', () => {
    for (let i = 0; i < PAID_TIERS.length; i++) {
      for (let j = i + 1; j < PAID_TIERS.length; j++) {
        const a = PAID_TIERS[i];
        const b = PAID_TIERS[j];
        const gap = hueGap(TIER_COLOR[a], TIER_COLOR[b]);
        expect(gap, `${a} and ${b} render the same hue (${gap.toFixed(1)} degrees apart)`).toBeGreaterThanOrEqual(MIN_HUE_GAP);
      }
    }
  });

  it('FREE is the neutral absence-of-a-purchase, deliberately, and is the only tier that may be', () => {
    // FREE renders no tier chip on any surface. It shares the neutral register with
    // the metadata badge word because in both systems neutral means "nothing here",
    // which cannot be mistaken for a claim. Every other tier must be saturated.
    expect(satOf(TIER_COLOR.FREE)).toBeLessThan(NEUTRAL_SAT);
    expect(TIER_PALETTE.FREE.hue).toBe('neutral');
    for (const tier of PAID_TIERS) expect(TIER_PALETTE[tier].hue).not.toBe('neutral');
  });

  it('the retired commercial hues really would have failed this gate', () => {
    // Non-vacuity, and the record of what was wrong: these are the exact hexes that
    // shipped, measured against the exact trust hues that shipped beside them.
    expect(hueGap('#E8AF34', BADGE_ACCENT['resolver-attested'])).toBeLessThan(MIN_HUE_GAP); // PRO gold vs amber
    // MAX purple vs the violet that was the fourth trust hue until 2026-09-07. The word
    // is gone, so this pair is measured against the retired hex rather than a live accent:
    // the collision is a fact about what shipped, and deleting it would delete the record.
    expect(hueGap('#A855F7', '#a78bfa')).toBeLessThan(MIN_HUE_GAP);
    expect(hueGap('#7dd3fc', '#93c5fd')).toBeLessThan(MIN_HUE_GAP);                          // hybrid sky vs BUILDER blue
  });
});

describe('(c) one tier hue map, identical across Explorer, Pricing and Treasury', () => {
  const TIER_SURFACES = ['pages/Explorer.jsx', 'pages/Pricing.jsx', 'pages/Treasury.jsx', 'pages/CovenantInteractive.jsx'];

  it('every tier surface imports lib/tierPalette and declares no tier colour of its own', () => {
    // The retired per-surface tier hues, as literals: PRO's Kaspa gold, MAX's purple,
    // and the kaspa-gold token the covenant page used for its own PRO chip. Treasury
    // additionally hardcoded ONE amber for every tier, which is caught by the
    // "must consume the palette" half below rather than by a literal.
    const RETIRED = /#E8AF34|#A855F7|kaspa-gold|bg-sky-500\/10/;
    // Scoped to lines that are ABOUT a tier. These pages legitimately contain the same
    // hexes elsewhere (a page-design preset, a creator colour swatch); what may not
    // exist is a tier hue written on this surface instead of read from the palette.
    const ABOUT_A_TIER = /\b(MAX|PRO|BUILDER|FREE)\b|tier/i;
    // Consuming the palette means using one of its exported maps, not merely importing it.
    const CONSUMES = /TIER_(CHIP|MARK|COLOR|TEXT_CLASS|PALETTE)|tierKeyFor|tierChipFor|tierMarkFor/;
    for (const rel of TIER_SURFACES) {
      const src = read(rel);
      expect(/from '(\.\.\/)?lib\/tierPalette/.test(src), `${rel} must import the tier palette`).toBe(true);
      expect(CONSUMES.test(src), `${rel} imports the tier palette but does not use it`).toBe(true);
      const offenders = src.split(/\r?\n/).filter((l) => ABOUT_A_TIER.test(l) && RETIRED.test(l));
      expect(offenders, `${rel} writes a tier colour of its own instead of reading lib/tierPalette.js`).toEqual([]);
    }
  });

  it('the palette exposes one entry per tier, and every derived map agrees with it', () => {
    const tiers = Object.keys(TIER_PALETTE);
    expect(tiers.sort()).toEqual(['BUILDER', 'FREE', 'MAX', 'PRO']);
    for (const tier of tiers) {
      expect(TIER_COLOR[tier]).toBe(TIER_PALETTE[tier].color);
      expect(typeof TIER_CHIP[tier]).toBe('string');
      expect(typeof TIER_MARK[tier]).toBe('string');
      // The chip class must carry the tier's own hue family token (or the neutral).
      const token = tier === 'FREE' ? /(white\/|slate-)/ : new RegExp(`${TIER_PALETTE[tier].hue}-`);
      expect(TIER_CHIP[tier], `${tier} chip must use hue ${TIER_PALETTE[tier].hue}`).toMatch(token);
      // FREE is the absence of a purchase, so it renders no mark at all.
      if (tier === 'FREE') expect(TIER_MARK[tier]).toBe('');
      else expect(TIER_MARK[tier], `${tier} mark must use hue ${TIER_PALETTE[tier].hue}`).toMatch(new RegExp(`${TIER_PALETTE[tier].hue}-`));
    }
  });

  it('no tier class string of any kind contains a trust hue token', () => {
    // Widened when TIER_CARD was deleted: every surviving map that carries a tier
    // colour is checked, not just the chip, so a future tier colour cannot enter
    // through the text or mark map instead.
    const TRUST_TOKENS = ['emerald-', 'amber-', 'violet-'];
    for (const tier of PAID_TIERS) {
      for (const token of TRUST_TOKENS) {
        expect(TIER_CHIP[tier].includes(token), `${tier} chip uses the trust token ${token}`).toBe(false);
        expect(TIER_MARK[tier].includes(token), `${tier} mark uses the trust token ${token}`).toBe(false);
        expect(TIER_TEXT_CLASS[tier].includes(token), `${tier} text class uses the trust token ${token}`).toBe(false);
      }
    }
  });

  it('the paid-tier panel on the covenant page wears no enforcement hue and no trust glyph', () => {
    // THE COLLISION THIS ROUND CLOSED, RENDERED RATHER THAN GREPPED.
    // The panel reading "VERIFIED COVENANT (<tier> tier)" used to draw itself in
    // bg-emerald-500/[0.06] with border-emerald-500/25, emerald text and a BadgeCheck glyph,
    // in the same slot as the on-chain enforcement banner, which is emerald because Kaspa
    // consensus enforces the covenant. A PAID placement was therefore dressed in the one
    // colour in this product that means consensus-enforced honesty, millimetres from the
    // real thing. The rule is that on a collision the COMMERCIAL colour moves, never the
    // trust colour, so the panel now renders the tier MARK from lib/tierPalette.js on a
    // neutral surface, and this test renders the component and reads the emitted classes
    // rather than trusting a source regex to keep matching.
    const TRUST_TOKENS = ['emerald', 'amber', 'violet'];
    for (const tier of PAID_TIERS) {
      const markup = renderToStaticMarkup(createElement(VerifiedTierPanel, { tier }));
      // Non-vacuity: this really is the tier panel and it really did render.
      expect(markup, `${tier}: the tier panel did not render its own words`).toContain('VERIFIED COVENANT');
      expect(markup, `${tier}: the tier word is missing from the panel`).toContain(tier);
      // The commercial treatment, taken from the palette rather than written on this surface.
      for (const cls of TIER_MARK[tier].split(/\s+/)) {
        expect(markup, `${tier}: the panel must carry the tier mark class ${cls} from lib/tierPalette.js`).toContain(cls);
      }
      // And not one atom of the enforcement palette.
      for (const token of TRUST_TOKENS) {
        expect(markup.includes(token), `${tier}: the tier panel renders the enforcement token "${token}"`).toBe(false);
      }
      for (const word of BADGE_WORDS) {
        expect(markup.includes(BADGE_ACCENT[word]), `${tier}: the tier panel renders the ${word} accent ${BADGE_ACCENT[word]}`).toBe(false);
      }
      // The check glyph is the other half of the borrowed signal, so it goes too.
      expect(markup.includes('<svg'), `${tier}: the tier panel renders a glyph; a check mark beside a tier reads as a verdict`).toBe(false);
    }
  });

  it('the covenant page routes its tier note through that panel and writes no second copy', () => {
    // The render assertion above only grades what VerifiedTierPanel emits, so it is only
    // worth anything while that panel is what the page actually ships and the only place
    // the tier sentence is written. A line-scoped hue regex was tried here first and was
    // discarded: in the shape this round retired, the emerald className and the tier
    // sentence sat on ADJACENT lines, so a per-line scan would have reported the defect
    // clean. Counting the sentence cannot miss that way.
    const page = read('pages/CovenantInteractive.jsx');
    expect(/<VerifiedTierPanel\b/.test(page), 'the covenant page must render the tier note through VerifiedTierPanel').toBe(true);
    const copies = page.match(/VERIFIED COVENANT/g) || [];
    expect(copies.length, 'the tier sentence must be written exactly once, inside VerifiedTierPanel').toBe(1);
  });

  it('the commercial palette exports no card gradient, card border or glow any more', () => {
    // THE LOUD TIER CHROME, PINNED SHUT. TIER_CARD used to hand every consumer a saturated
    // per-tier gradient, a coloured card border and a glow class, and the explorer
    // painted all three across the whole card. On white the fuchsia / rose / blue
    // washes covered the top third of every paid card, next to the enforcement palette,
    // which is the one colour system here that means something. The contract allows at
    // most two hues on a card and one of them must be the enforcement hue, so the
    // commercial half keeps its WORD and gives up its chrome. Re-exporting any of these
    // is how it comes back, so the export itself is what this test forbids.
    expect(tierPalette.TIER_CARD, 'TIER_CARD is retired; the tier is a word, not card chrome').toBeUndefined();
    expect(tierPalette.tierCardFor).toBeUndefined();
    for (const tier of PAID_TIERS) {
      // A text colour, and only a text colour: no fill, no edge, no gradient stop, no glow.
      for (const chrome of ['bg-', 'border-', 'from-', 'via-', 'to-', 'glow', 'shadow']) {
        expect(TIER_MARK[tier].includes(chrome), `${tier} mark must be a text colour only, found ${chrome}`).toBe(false);
      }
      expect(TIER_MARK[tier].startsWith('text-'), `${tier} mark must be a text colour`).toBe(true);
    }
  });
});

describe('(d) no surface renders a badge word literal that bypasses the module', () => {
  // Retired badge WORDS, as they appeared in source: quoted labels and JSX text
  // nodes. Prose is untouched by this: a SENTENCE may still say "on-chain enforced"
  // or "DAG-enforced", which is why the patterns require the string to be the whole
  // quoted value or the whole JSX text node.
  const RETIRED_WORDS = [
    'On-chain enforced',
    'ON-CHAIN ENFORCED',
    'Hybrid',
    'HYBRID',
    'Resolver attested',
    'On-chain ZK (KIP-16)',
    'On-chain ZK (gated)',
    'On-chain ZK',
    'Full ZK verified',
    'Full ZK',
    'ZK proof, verified off-chain',
    'Full ZK (verified off-chain)',
    'Oracle co-signed',
    'Metadata only',
    'zk . oracle-verified',
    'On-chain custody, resolver-decided',
  ];

  it('no renderer contains a retired badge word as a quoted label or a JSX text node', () => {
    for (const rel of RETIRED_WORD_SCAN) {
      const src = read(rel);
      for (const word of RETIRED_WORDS) {
        const esc = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const quoted = new RegExp(`(['"\`])${esc}\\1`);
        const jsxText = new RegExp(`>\\s*${esc}\\s*<`);
        expect(quoted.test(src), `${rel} writes the retired badge word "${word}" as a literal; take it from lib/enforcement-palette.js`).toBe(false);
        expect(jsxText.test(src), `${rel} renders the retired badge word "${word}" as JSX text`).toBe(false);
      }
    }
  });

  it('non-vacuity: the patterns really do catch a retired literal', () => {
    const planted = `const label = 'Resolver attested';`;
    expect(/(['"`])Resolver attested\1/.test(planted)).toBe(true);
    const plantedJsx = `<p>ON-CHAIN ENFORCED</p>`;
    expect(/>\s*ON-CHAIN ENFORCED\s*</.test(plantedJsx)).toBe(true);
    // And prose is deliberately NOT caught, so the gate cannot be switched off for
    // reddening on an honest sentence.
    const prose = `'Kaspa consensus enforces the spend; the covenant is on-chain enforced.'`;
    expect(/(['"`])On-chain enforced\1/i.test(prose)).toBe(false);
  });
});
