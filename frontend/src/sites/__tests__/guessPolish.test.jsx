// CC-POLISH-GUESS (grokbot2): plain words without design asides, version tags or the word stake;
// a readable phase label; full desktop width.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { phaseLabel } from '../siteKinds.js';
import { extractSpec, summarize, creatorNote } from '../../lib/covenantSpec/extract.js';

const SRC = (p) => readFileSync(resolve(__dirname, '..', p), 'utf8');

describe('guess polish', () => {
  it('plain words drop asides and version tags, keep amounts, say deposit', () => {
    const spec = extractSpec('pragma silverscript ^0.1.0;\ncontract GuessPips(pubkey a) {\n  entrypoint function no_winner() { require(tx.time >= 5); }\n}\n');
    spec.header = ['Guess pool v9 (every number is a state field that never changes; one code per kind).', 'One coin is one pool; pools (Hightable style tables) differ only in the fixed stake.', 'Every guess is a KAS-USD price in pips (0.0001 USD).'];
    if (spec.annotations) spec.annotations.summary = '';
    const lead = creatorNote(spec);
    // Covex's own summary never starts with the creator's comment (details stream, 2026-12-10).
    expect(summarize(spec).join(' ')).not.toContain(lead.slice(0, 20));
    expect(lead).toBe('Guess pool. One coin is one pool; pools differ only in the fixed deposit. Every guess is a KAS-USD price in pips (0.0001 USD).');
  });
  it('phase 3 of a guess pool reads as words', () => {
    expect(phaseLabel('guess_pips', { kind: 'guess_pips', state: { phase: 3 } })).toBe('Price final, finding the closest guess');
  });
  it('the guess site uses the full desktop width', () => {
    expect(SRC('eventLayout.css')).toMatch(/\[data-site-kind='guess_cent'\] \.cs-body \{ max-width: 1240px; \}/);
  });
});
