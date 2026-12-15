// CC-POLISH-CHECKERS (grokbot2): deposit wording, one primary action in the hero and start panel,
// the real event fee, and a plain words summary without board encodings.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { rowStats } from '../siteKinds.js';
import { extractSpec, summarize, creatorNote } from '../../lib/covenantSpec/extract.js';

const SRC = (p) => readFileSync(resolve(__dirname, '..', p), 'utf8');

describe('checkers polish', () => {
  it('says deposit, never stake, on game pages', () => {
    for (const f of ['siteKinds.js', 'SiteCreateFlow.jsx', 'CovenantSite.jsx']) {
      const code = SRC(f).split('\n').filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l)).join('\n');
      expect(code).not.toMatch(/['"`>]\s*Stake\b/);
    }
    const st = rowStats('checkers', { kind: 'checkers', placement: 'waiting', current_coin: { value_sompi: 1010000000 }, state: { stake: 1000000000, fee_bps: 200 } });
    expect(st.some(([k]) => /stake/i.test(k))).toBe(false);
  });

  it('the hero flow has no second start button and the start panel uses the event fee', () => {
    const site = SRC('CovenantSite.jsx');
    expect(site).toMatch(/<StartFlow joinHint=/);
    expect(site).toMatch(/<dd>\{feePercent\(game\?\.fee\?\.default_bps\) \|\| '2%'\}<\/dd>/);
    expect(site).toMatch(/<WalletPill quiet \/>/);
    expect(SRC('eventLayout.css')).toMatch(/\.cs-hero-boarded \.cs-hero-board \{ display: none; \}/);
  });

  it('plain words leave out board encodings and formulas and start sentences with a capital', () => {
    const src = [
      '// Checkers. American rules on an 8 by 8 board, one coin per match.',
      '// Square = row * 8 + col. 0 empty, 1 player one man, 2 player one king, 3 player two man.',
      '// Player one starts on rows 0 to 2. check_in: the holder signs.',
      'pragma silverscript ^0.1.0;',
      'contract Board(pubkey a) {',
      '  entrypoint function resign(sig s) { require(checkSig(s, a)); }',
      '}',
    ].join('\n');
    const spec = extractSpec(src);
    spec.header = ['Checkers. American rules on an 8 by 8 board, one coin per match.', 'Square = row * 8 + col. 0 empty, 1 player one man, 2 player one king, 3 player two man.', 'Player one starts on rows 0 to 2. check_in: the holder signs.'];
    if (spec.annotations) spec.annotations.summary = '';
    const lead = creatorNote(spec);
    // Covex's own summary never starts with the creator's comment (details stream, 2026-12-10).
    expect(summarize(spec).join(' ')).not.toContain(lead.slice(0, 20));
    expect(lead).toMatch(/^Checkers\. American rules/);
    expect(lead).not.toMatch(/Square|row \* 8|0 empty/);
    expect(lead).toMatch(/Check in: the holder signs\./);
  });
});
