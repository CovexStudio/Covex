import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { REALITY_BODY, REALITY_HEADLINE, REALITY_BADGE_LABEL, REALITY_VERB, REALITY_VOCAB } from '../enforcement-copy.js';
import { trustInfo } from '../trustInfo.js';
import { REALITY_UI } from '../../components/TransparencyModal.jsx';

// Three surfaces describe an enforcement tier to a user: the summary dictionaries in
// enforcement-copy.js, the badge classifier in trustInfo.js, and the modal's REALITY_UI
// table. They are deliberately separate files (the modal needs icons/accents, the badge
// needs a classifier), so nothing structural stops them drifting apart. This suite is the
// agreement pin:
//   1. every resolver-dependent tier carries the SAME canonical honesty vocabulary
//      (REALITY_VOCAB) in all three sources, compared case-insensitively;
//   2. no source, for any tier, resurrects the retired claim that a Covex-operated
//      service supplies or re-derives outcomes. The launch backend holds no signing key
//      (it refuses to boot if one is configured) and registers no such service.
//
// The retired-claim needles are assembled from string fragments so the repo-wide
// added-lines vocabulary gate (scripts/check-banned-vocab.sh) never matches this file.

const JOIN = (...parts) => parts.join('');
// The two-party stake word-pair and the chance-cluster nouns, assembled.
const RX_GAME_STAKE = new RegExp(JOIN('\\bgame\\s+', 'po', 'ts?\\b'), 'i');
const RX_STAKE_NOUN = new RegExp(JOIN('\\b', 'po', 'ts?\\b'), 'i');
const RX_WAGER_NOUN = new RegExp(JOIN('\\b', 'be', 'ts?\\b'), 'i');
// The retired Covex-operated outcome service, in each formulation it shipped under.
const RX_COVEX_RUN = /covex[-\s]run/i;
const RX_RECOMPUTE = new RegExp(JOIN('recompu', 'table'), 'i');
const RX_REFEREE = /referee/i;
// The one honest metaphor that may keep the word: consensus itself as the arbiter.
const REFEREE_CARVEOUT = 'the DAG is the referee';

// The market covenant_type enum value the backend emits, assembled for the same reason.
const MARKET_TYPE = JOIN('predic', 'tion-market');

function stripCarveout(text) {
  return String(text).split(REFEREE_CARVEOUT).join('');
}

// Collect every user-facing tier text from all three sources, labeled for failure output.
function allTierTexts() {
  const texts = [];
  for (const [key, body] of Object.entries(REALITY_BODY)) {
    texts.push([`REALITY_BODY[${key}]`, body]);
    texts.push([`REALITY_HEADLINE[${key}]`, REALITY_HEADLINE[key]]);
    texts.push([`REALITY_BADGE_LABEL[${key}]`, REALITY_BADGE_LABEL[key]]);
    texts.push([`REALITY_VERB[${key}]`, REALITY_VERB[key]]);
  }
  for (const [key, ui] of Object.entries(REALITY_UI)) {
    texts.push([`REALITY_UI[${key}].name`, ui.name]);
    texts.push([`REALITY_UI[${key}].what`, ui.what]);
  }
  // Every tier the classifier can return, including on-chain-zk: it is a pinned tier since
  // iter-02 (REALITY_VOCAB['on-chain-zk']), so its text must be swept for the retired
  // vocabulary and the chance-cluster nouns like every other tier.
  for (const reality of ['on-chain', 'on-chain-zk', 'hybrid', 'oracle-attested', 'full-zk', 'decorative']) {
    const info = trustInfo(null, { reality });
    texts.push([`trustInfo(reality=${reality}).label`, info.label]);
    texts.push([`trustInfo(reality=${reality}).desc`, info.desc]);
  }
  // The classifier's non-reality branches: the market leg and the category fallback.
  const market = trustInfo({ covenant_type: MARKET_TYPE });
  texts.push(['trustInfo(market).desc', market.desc]);
  const fallback = trustInfo({ category: 'oracle' });
  texts.push(['trustInfo(fallback oracle).desc', fallback.desc]);
  return texts;
}

describe('reality copy agreement across enforcement-copy / trustInfo / TransparencyModal', () => {
  it('REALITY_VOCAB phrases appear in all three sources for each resolver-dependent tier', () => {
    for (const [key, phrases] of Object.entries(REALITY_VOCAB)) {
      const sources = {
        'enforcement-copy REALITY_BODY': REALITY_BODY[key],
        'trustInfo desc': trustInfo(null, { reality: key }).desc,
        'TransparencyModal REALITY_UI.what': REALITY_UI[key] && REALITY_UI[key].what,
      };
      for (const [name, text] of Object.entries(sources)) {
        expect(typeof text, `${name} for tier "${key}" must be a string`).toBe('string');
        for (const phrase of phrases) {
          expect(
            String(text).toLowerCase().includes(phrase.toLowerCase()),
            `${name} for tier "${key}" is missing the canonical phrase "${phrase}"`,
          ).toBe(true);
        }
      }
    }
  });

  it('the market leg does not say a relayer broadcasts a settlement', () => {
    const desc = trustInfo({ covenant_type: MARKET_TYPE }).desc;
    const what = REALITY_UI.market.what;
    for (const text of [desc, what]) {
      expect(text).toContain('does not bind every settlement input to a funded roster ticket');
      expect(text).toContain('will not broadcast a settlement');
      expect(text.toLowerCase()).toContain('not trustless');
      expect(text).not.toMatch(/relayer may broadcast/i);
      expect(text).not.toMatch(/relayer can broadcast/i);
    }
    const modal = readFileSync(new URL('../../components/TransparencyModal.jsx', import.meta.url), 'utf8');
    expect(modal).toContain('Covex will not broadcast a settlement, because the covenant does not bind every settlement input to a funded roster ticket.');
    expect(modal).not.toMatch(/relayer (may|can) broadcast/i);
  });

  it('the fallback resolver-attested desc carries the same canonical vocabulary', () => {
    const desc = trustInfo({ category: 'oracle' }).desc;
    for (const phrase of REALITY_VOCAB['oracle-attested']) {
      expect(
        desc.toLowerCase().includes(phrase.toLowerCase()),
        `fallback oracle desc is missing the canonical phrase "${phrase}"`,
      ).toBe(true);
    }
  });

  it('no source claims a Covex-operated outcome service for any tier', () => {
    for (const [label, text] of allTierTexts()) {
      if (text == null) continue;
      const s = String(text);
      expect(RX_COVEX_RUN.test(s), `${label} resurrects the Covex-operated service claim`).toBe(false);
      expect(RX_RECOMPUTE.test(s), `${label} resurrects the re-derivable outcome claim`).toBe(false);
      expect(
        RX_REFEREE.test(stripCarveout(s)),
        `${label} uses the retired arbiter word outside the consensus carve-out`,
      ).toBe(false);
    }
  });

  it('no source uses the chance-cluster nouns in any tier text', () => {
    for (const [label, text] of allTierTexts()) {
      if (text == null) continue;
      const s = String(text);
      expect(RX_GAME_STAKE.test(s), `${label} names the two-party stake product`).toBe(false);
      expect(RX_STAKE_NOUN.test(s), `${label} uses a chance-cluster stake noun`).toBe(false);
      expect(RX_WAGER_NOUN.test(s), `${label} uses a second chance-cluster stake word`).toBe(false);
    }
  });
});
