import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { CARDS, ROUTES, SHARE_TITLE, DEFAULT_DESC, EVENT_DESC, EVENT_SHELLS, shareTitleOf, CARD_WIDTH, CARD_HEIGHT } from '../shareCards.js';

const pub = join(__dirname, '..', '..', '..', 'public');
const banned = /\b(bet|bets|wager|odds|jackpot|gamble|casino|lottery|pot|gate|stake|parimutuel|website|site)\b|winner takes|prediction market/i;

describe('share cards', () => {
  it('every card is a 1200 by 630 png in public', () => {
    for (const c of Object.values(CARDS)) {
      const p = join(pub, c.file);
      expect(existsSync(p)).toBe(true);
      const b = readFileSync(p);
      expect(b.readUInt32BE(16)).toBe(CARD_WIDTH);
      expect(b.readUInt32BE(20)).toBe(CARD_HEIGHT);
      expect(b.length).toBeLessThan(300 * 1024);
    }
  });
  it('every route names a known card', () => {
    for (const r of ROUTES) if (r.card) expect(CARDS[r.card]).toBeTruthy();
  });
  it('share copy has no dashes and no banned words', () => {
    const all = [SHARE_TITLE, DEFAULT_DESC, EVENT_DESC];
    for (const r of ROUTES) all.push(shareTitleOf(r), r.d);
    for (const c of Object.values(CARDS)) all.push(c.alt);
    for (const t of all) {
      expect(t).not.toMatch(/[\u2013\u2014]/);
      expect(t).not.toMatch(banned);
    }
  });
  it('the static head matches the home card', () => {
    const html = readFileSync(join(__dirname, '..', '..', '..', 'index.html'), 'utf8');
    expect(html).toContain('%SITE_ORIGIN%' + CARDS.main.file);
    expect(html).toContain(DEFAULT_DESC);
    expect(html).toContain('summary_large_image');
  });
});

describe('share titles are plain (no middle dot)', () => {
  it('every share title joins the page and Covex with a comma', () => {
    const all = [SHARE_TITLE, EVENT_SHELLS.title, ...ROUTES.map(shareTitleOf)];
    for (const x of all) expect(x).not.toMatch(/[·•–—]/);
    expect(shareTitleOf({ t: 'Pricing' })).toBe('Pricing, Covex');
    expect(shareTitleOf(ROUTES.find((r) => r.p === '/explore'))).toBe('Live covenant events on Kaspa, Covex');
  });
});
