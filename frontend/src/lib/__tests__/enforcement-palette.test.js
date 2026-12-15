// enforcement-palette.test.js
//
// The structural cure for honesty-palette drift. The same enforcement-reality word must render
// the same HUE everywhere or readers stop trusting any of them. This test pins the sacred hue
// per BADGE WORD and asserts that every source agrees:
//   1. lib/enforcement-palette.js    (the single source: badge words, hues, chips, icons)
//   2. components/ui/badgeVariants.js (the cva variant map, kept as inline literals for the JIT)
//   3. components/ui/Badge.jsx        (the leading status dot, one class per variant)
//   4. lib/enforcement-copy.js        (the copy half: every reality has a badge label)
// Any future edit that drifts one source's hue away from the others fails here, in CI, before
// it can ship.
//
// A GATE BUG THIS ROUND FIXED, RECORDED SO IT DOES NOT COME BACK: the previous version of the
// drift guard read only components/ui/Badge.jsx and regexed for `variant: 'classes'`. The cva
// variant map does not live in that file (it moved to badgeVariants.js), so what the regex
// actually matched was Badge.jsx's DOT map. The guard was green because it was reading a set
// that could not contain the drift it existed to catch. Both files are read now, and the
// non-vacuity assertions below fail if either stops containing what is being matched.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  BADGE_WORDS,
  BADGE_HUE,
  BADGE_TEXT,
  BADGE_CHIP,
  BADGE_SOFT_CHIP,
  BADGE_ICON,
  BADGE_TO_VARIANT,
  ENFORCEMENT_KINDS,
  KIND_HUE,
  KIND_TO_BADGE,
  KIND_TO_BADGE_VARIANT,
  TRUSTBADGE_STYLES,
  KIND_ICON,
  COMPACT_LABEL,
  badgeWordFor,
} from '../enforcement-palette.js';
import { REALITY_BADGE_LABEL, KNOWN_REALITIES } from '../enforcement-copy.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const badgeSrc = readFileSync(resolve(HERE, '../../components/ui/Badge.jsx'), 'utf8');
const variantsSrc = readFileSync(resolve(HERE, '../../components/ui/badgeVariants.js'), 'utf8');

// The sacred hue per badge word. This object is the contract; if a hue must legitimately
// change, it changes HERE and in the palette together, deliberately, never by accident.
// It never changes because a commercial colour moved next to it: on a collision the
// COMMERCIAL colour is the one that moves (see lib/tierPalette.js).
const SACRED = {
  'on-chain': 'emerald',
  'resolver-attested': 'amber',
  metadata: 'slate',
};

// The four classifier kinds and the badge word each collapses into. Two more (fullzk,
// onchainzk) and a fourth word (full-zk, violet) went with the proof-settled covenant
// kinds on 2026-09-07: nothing in the product verifies a proof, so a word for it is a
// claim with nothing behind it.
const KIND_WORD = {
  onchain: 'on-chain',
  hybrid: 'resolver-attested',
  oracle: 'resolver-attested',
  decorative: 'metadata',
};

describe('enforcement palette single source', () => {
  it('exports exactly the three canonical badge words, no more no less', () => {
    expect([...BADGE_WORDS].sort()).toEqual(Object.keys(SACRED).sort());
  });

  it('the palette hue matches the sacred hue for every badge word', () => {
    for (const word of BADGE_WORDS) {
      expect(BADGE_HUE[word]).toBe(SACRED[word]);
    }
  });

  it('exactly three hues, and no two badge words share one', () => {
    const hues = BADGE_WORDS.map((w) => BADGE_HUE[w]);
    expect(hues.length).toBe(3);
    expect(new Set(hues).size).toBe(3);
  });

  it('every classifier kind collapses into one of the three words', () => {
    expect([...ENFORCEMENT_KINDS].sort()).toEqual(Object.keys(KIND_WORD).sort());
    for (const kind of ENFORCEMENT_KINDS) {
      expect(KIND_TO_BADGE[kind]).toBe(KIND_WORD[kind]);
      expect(BADGE_WORDS).toContain(KIND_TO_BADGE[kind]);
      expect(KIND_HUE[kind]).toBe(SACRED[KIND_WORD[kind]]);
    }
  });

  it('resolves server reality strings and classifier kinds to the same three words', () => {
    const cases = {
      'on-chain': 'on-chain',
      onchain: 'on-chain',
      hybrid: 'resolver-attested',
      oracle: 'resolver-attested',
      'oracle-attested': 'resolver-attested',
      market: 'resolver-attested',
      decorative: 'metadata',
      metadata: 'metadata',
    };
    for (const [input, word] of Object.entries(cases)) {
      expect(badgeWordFor(input), `badgeWordFor(${input})`).toBe(word);
    }
    // Anything unknown falls back to the one word that claims nothing. The retired
    // proof-settled strings are UNKNOWN now, deliberately: a stored row carrying one
    // must under-claim rather than resolve to a word that no longer means anything.
    for (const retired of ['on-chain-zk', 'onchainzk', 'full-zk', 'fullzk', 'zk']) {
      expect(badgeWordFor(retired), `retired reality ${retired}`).toBe('metadata');
    }
    expect(badgeWordFor('something-new')).toBe('metadata');
    expect(badgeWordFor(undefined)).toBe('metadata');
  });

  it('chip classes carry the sacred hue token for every badge word', () => {
    for (const word of BADGE_WORDS) {
      for (const cls of [BADGE_CHIP[word], BADGE_SOFT_CHIP[word]]) {
        expect(typeof cls).toBe('string');
        // The metadata chip is a neutral white/slate wash rather than a `slate-500/10`
        // token, so accept either spelling of the neutral.
        const token = word === 'metadata' ? /(slate-|white\/)/ : new RegExp(`${SACRED[word]}-`);
        expect(cls, `${word} chip must use hue ${SACRED[word]}`).toMatch(token);
      }
    }
  });

  it('kind-keyed views are derived, so a kind cannot carry an off-vocabulary value', () => {
    for (const kind of ENFORCEMENT_KINDS) {
      const word = KIND_WORD[kind];
      expect(TRUSTBADGE_STYLES[kind]).toBe(BADGE_CHIP[word]);
      expect(KIND_ICON[kind]).toBe(BADGE_ICON[word]);
      expect(COMPACT_LABEL[kind]).toBe(BADGE_TEXT[word].toUpperCase());
      expect(KIND_TO_BADGE_VARIANT[kind]).toBe(BADGE_TO_VARIANT[word]);
    }
  });

  it('the compact chip label is the SAME word, never a shortened different one', () => {
    for (const kind of ENFORCEMENT_KINDS) {
      const word = KIND_WORD[kind];
      expect(COMPACT_LABEL[kind].toLowerCase()).toBe(BADGE_TEXT[word].toLowerCase());
    }
  });

  it('badgeVariants.js cva variants use the SAME sacred hue as the palette (drift guard)', () => {
    // Non-vacuity: this file really is the cva map, and it really defines variants.
    expect(variantsSrc).toContain('cva(');
    for (const word of BADGE_WORDS) {
      const variant = BADGE_TO_VARIANT[word];
      const re = new RegExp(`(?:'${variant}'|\\b${variant})\\s*:\\s*'([^']*)'`);
      const m = variantsSrc.match(re);
      expect(m, `badgeVariants.js must define variant "${variant}"`).toBeTruthy();
      const token = word === 'metadata' ? /slate-/ : new RegExp(`${SACRED[word]}-`);
      expect(m[1], `variant "${variant}" must use hue "${SACRED[word]}"`).toMatch(token);
    }
  });

  it('every alias variant is byte-identical to the word it collapses into', () => {
    // An alias that drifts is a fifth hue by another name, which is exactly how sky
    // and teal became enforcement hues.
    const ALIASES = { hybrid: 'resolver-attested', oracle: 'resolver-attested', decorative: 'metadata' };
    const classesOf = (src, key) => {
      const m = src.match(new RegExp(`(?:'${key}'|\\b${key})\\s*:\\s*'([^']*)'`));
      return m && m[1];
    };
    for (const [alias, word] of Object.entries(ALIASES)) {
      const canonical = classesOf(variantsSrc, BADGE_TO_VARIANT[word]);
      expect(canonical, `variant for ${word} must exist`).toBeTruthy();
      expect(classesOf(variantsSrc, alias), `alias variant "${alias}" drifted from "${word}"`).toBe(canonical);
    }
  });

  it('Badge.jsx status dots use the SAME sacred hue as the palette', () => {
    expect(badgeSrc).toContain('const DOT');
    for (const word of BADGE_WORDS) {
      const variant = BADGE_TO_VARIANT[word];
      const m = badgeSrc.match(new RegExp(`(?:'${variant}'|\\b${variant})\\s*:\\s*'([^']*)'`));
      expect(m, `Badge.jsx DOT must define "${variant}"`).toBeTruthy();
      expect(m[1], `dot "${variant}" must use hue "${SACRED[word]}"`).toMatch(new RegExp(`${SACRED[word]}-`));
    }
  });

  it('enforcement-copy has a non-empty badge label for every known reality', () => {
    for (const reality of KNOWN_REALITIES) {
      expect(typeof REALITY_BADGE_LABEL[reality]).toBe('string');
      expect(REALITY_BADGE_LABEL[reality].length).toBeGreaterThan(0);
    }
  });
});
