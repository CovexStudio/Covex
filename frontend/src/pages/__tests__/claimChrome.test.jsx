import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { claimInputHint, parseClaimInput } from '../../lib/claim/claimModel.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// the Claim page is gone; its lookup and proof are ClaimForm in Build.
const page = readFileSync(path.join(here, '../../components/ClaimForm.jsx'), 'utf8');
const section = readFileSync(path.join(here, '../../components/BuildClaim.jsx'), 'utf8');
const sectionCss = readFileSync(path.join(here, '../../components/buildClaim.css'), 'utf8');
const css = readFileSync(path.join(here, '../claimCovenant.css'), 'utf8');

describe('Claim in Build chrome', () => {
  it('drops eyebrows, step pills and status dots', () => {
    expect(page).not.toContain('cs-label');
    expect(page).not.toContain('cl-steps');
    expect(page).not.toContain('cs-live-dot');
    expect(page).not.toContain('What a claim is');
    expect(page).not.toContain('Spend a coin instead?');
    expect(page).not.toContain('cs-kicker');
    expect(page).not.toMatch(/[\u2013\u2014]/);
    expect(css).not.toMatch(/[\u2013\u2014]/);
    expect(css).not.toMatch(/::before/);
  });

  it('is one small section in Build with a find field, and no page of its own', () => {
    expect(page).not.toContain('HexStepTrack');
    expect(page).not.toContain('cl-hero"');
    expect(page).not.toMatch(/useSearchParams|navigate\(/);
    expect(page).toContain('cl-hero-field');
    expect(page).toContain('cl-hero-go');
    expect(page).toContain('claimInputHint');
    expect(section).toContain('Made a covenant elsewhere?');
    expect(section).toContain('Claim it');
    expect(section.includes("id={first ? undefined : 'claim'}") || section.includes('id="claim"')).toBe(true); // the first-placed claim section has no fragment target
    for (const t of [page, section, sectionCss]) {
      expect(t).not.toMatch(/[\u2013\u2014]/);
      expect(t).not.toMatch(/\b(bet|wager|odds|jackpot|gamble|casino|lottery|pot|gate|stake)\b/i);
    }
    expect(sectionCss).not.toMatch(/background:\s*(#[0-9a-f]{3,6}|rgba?\()/i);
  });

});

describe('claimInputHint', () => {
  it('names the pasted value quietly', () => {
    expect(parseClaimInput('').kind).toBe('empty');
    expect(claimInputHint('')).toMatch(/redeem script hex/);
    expect(claimInputHint('kaspa:qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq')).toMatch(/wallet address|does not decode|covenant address/);
    expect(claimInputHint('ab'.repeat(32))).toBe('That looks like a transaction id or a covenant id.');
    expect(claimInputHint(`${'ab'.repeat(32)}:1`)).toBe('That looks like one output of a transaction.');
    expect(claimInputHint('ab'.repeat(40))).toBe('That looks like a redeem script.');
    expect(claimInputHint('hello')).toMatch(/Paste a covenant address/);
  });
});
