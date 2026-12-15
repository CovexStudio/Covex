// Owner t60u, t61u, t63u: creator designed cards. The rules mirror platform.rs normalize_card and
// review_card_code, and the custom card document is sealed (lib/platform/cardFrame.js).
import { describe, it, expect } from 'vitest';
import {
  normalizeCard, cardProblem, contrast, parseHex, cardTextProblem, cardCodeProblem, cardLabel, storedCard, cardVars, cardFigures,
  CARD_CODE_MAX, CARD_CODE_STARTER, CARD_DEFAULT_BG,
} from '../cardStyle.js';
import { cardDocument, stillCardDocument, fillCardTokens, cardData, cardTokenValues } from '../cardFrame.js';

const c = (s) => parseHex(s);

describe('card style rules', () => {
  it('defaults are readable and add no figures', () => {
    const n = normalizeCard({});
    expect(n.mode).toBe('style');
    expect(n.button).toBe('filled');
    expect(n.show).toEqual([]);
    expect(contrast(c(n.button_fg), c(n.accent))).toBeGreaterThanOrEqual(4.5);
    expect(normalizeCard(null)).toBe(null);
  });

  it('any accent gets AA button text', () => {
    for (const hex of ['#777777', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#7f7f00', '#123', '#fff', '#000']) {
      const n = normalizeCard({ accent: hex });
      expect(contrast(c(n.accent), c(n.button_fg))).toBeGreaterThanOrEqual(4.5);
    }
    const o = normalizeCard({ accent: '#202040', button: 'outline' });
    expect(contrast(c(o.button_fg), c(CARD_DEFAULT_BG))).toBeGreaterThanOrEqual(4.5);
    const s = normalizeCard({ accent: '#3355ff', button: 'soft' });
    expect(contrast(c(s.button_fg), c(CARD_DEFAULT_BG))).toBeGreaterThanOrEqual(4.5);
    const g = normalizeCard({ bg: 'gradient', bg_a: '#ffffff', bg_b: '#eeeeee', title: '#f0f0f0' });
    expect(contrast(c(g.title), [255, 255, 255])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c(g.title), [238, 238, 238])).toBeGreaterThanOrEqual(4.5);
  });

  it('labels and badges cannot pose as Covex', () => {
    expect(normalizeCard({ label: '  Bet   now ' }).label).toBe('Bet now');
    expect(cardProblem({ label: 'Fifteen chars!!' })).toMatch(/14/);
    for (const bad of ['Covex', 'C0VEX play', 'Official', 'Verified', 'Claim reward', 'Airdrop', 'c-o-v-e-x']) {
      expect(cardProblem({ label: bad })).not.toBe('');
      expect(cardProblem({ badge: bad })).not.toBe('');
    }
    expect(cardProblem({ badge: 'Thirteen chrs' })).toMatch(/12/);
    expect(cardTextProblem('<b>', 12, 'badge')).not.toBe('');
    expect(normalizeCard({ badge: 'Season 2' }).badge).toBe('Season 2');
  });

  it('choices, figures, crop and code', () => {
    expect(cardProblem({ button: 'neon' })).not.toBe('');
    expect(cardProblem({ hover: 'spin' })).not.toBe('');
    expect(cardProblem({ accent: 'teal' })).not.toBe('');
    expect(normalizeCard({ show: ['tier', 'pot', 'pot'] }).show).toEqual(['pot', 'tier']);
    expect(cardProblem({ show: ['tvl'] })).not.toBe('');
    const n = normalizeCard({ fit: 'contain', focus_x: 120, focus_y: 12.4, angle: 400 });
    expect([n.focus_x, n.focus_y, n.angle]).toEqual([100, 12, 40]);
    expect(cardProblem({ mode: 'code' })).not.toBe('');
    expect(normalizeCard({ mode: 'code', code: { sha256: 'ab'.repeat(32), size: 900 } }).code.size).toBe(900);
    expect(cardProblem({ mode: 'code', code: { sha256: 'ab'.repeat(32), size: CARD_CODE_MAX + 1 } })).not.toBe('');
    expect(normalizeCard({ mode: 'style', code: { sha256: 'ab'.repeat(32), size: 9 } }).code).toBeUndefined();
  });

  it('button label falls back to the event action, then Open; code cards use the action too, Details is its own button', () => {
    expect(cardLabel(null, 'Join')).toBe('Join');
    expect(cardLabel({ label: 'Bet' }, 'Join')).toBe('Bet');
    expect(cardLabel({ label: 'Covex' }, 'Join')).toBe('Join');
    expect(cardLabel({ label: '' }, 'Official prize')).toBe('Open');
    expect(cardLabel({ mode: 'code', label: '' }, 'Join')).toBe("Join");
  });

  it('a stored card is re-checked; a broken one falls back to the Covex card', () => {
    expect(storedCard({})).toBe(null);
    expect(storedCard({ card: { label: 'Covex' } })).toBe(null);
    const n = storedCard({ card: { accent: '#ff0066', bg: 'gradient', bg_a: '#101010', bg_b: '#302030' } });
    expect(cardVars(n)['--cxc-bg']).toMatch(/^linear-gradient\(180deg, #101010, #302030\)$/);
    expect(cardFigures({ show: ['pot', 'coins'] }, { pot: '3 KAS', coins: '1' }).map((f) => f.text)).toEqual(['3 KAS', '1 coin']);
    expect(cardFigures({ show: [] }, {})).toEqual([]);
  });
});

describe('custom card code', () => {
  it('the starter passes and is self contained', () => {
    expect(cardCodeProblem(CARD_CODE_STARTER)).toBe('');
    expect(CARD_CODE_STARTER).not.toMatch(/https?:/);
  });

  it('the review refuses outside sources, frames, forms and moving the page', () => {
    for (const bad of [
      "<img src='https://x.example/a.png'>", '<img src="//x.example/a.png">', '<script src="/site-sdk/v1.js"></script>', '<iframe></iframe>',
      '<form></form>', '<link rel=stylesheet href=a.css>', '<meta http-equiv=refresh content=0>', "<script>top.location='x'</script>",
      "<script>parent.location='x'</script>", "<a href='javascript:alert(1)'>x</a>", "<style>@import 'x.css';</style>", '',
    ]) expect(cardCodeProblem(bad), bad).not.toBe('');
    expect(cardCodeProblem('a'.repeat(CARD_CODE_MAX + 1))).not.toBe('');
    expect(cardCodeProblem('<svg xmlns="http://www.w3.org/2000/svg"><circle r="3"/></svg><img src="data:image/png;base64,AAAA">')).toBe('');
  });

  it('tokens are filled escaped; unknown tokens vanish', () => {
    expect(fillCardTokens('{{locked}} {{name}} {{nope}}', { locked: '1 KAS', name: '<b>x</b>' })).toBe('1 KAS &lt;b&gt;x&lt;/b&gt; ');
  });

  it('the running document puts the Covex API first; the still one has no script or SMIL', () => {
    const html = '<html><head><title>t</title></head><body><svg><animate attributeName="x"/></svg><p onclick="x()">{{locked}}</p><script>covexCard.on(function(){})</script></body></html>';
    const run = cardDocument(html, { locked: '2 KAS' });
    expect(run.indexOf('covexCard')).toBeLessThan(run.indexOf('<title>'));
    expect(run).toContain("e.source!==window.parent");
    expect(run).toContain('2 KAS');
    const still = stillCardDocument(html, { locked: '2 KAS' });
    expect(still).not.toMatch(/<script/i);
    expect(still).not.toMatch(/<animate/i);
    expect(still).not.toMatch(/onclick/i);
    expect(still).toContain('animation:none!important');
    expect(still).toContain('2 KAS');
    expect(cardDocument('<p>x</p>', {})).toMatch(/^<!doctype html><html><head>/);
  });

  it('card data is read only facts of the event', () => {
    const row = { project: { id: 'ab'.repeat(32), record: { name: 'N', summary: 'S' } }, instances: [{ value: 150000000, unspent: true, contract: 'C' }, { value: 5, unspent: false }], counts: { open: 1, live: 2, done: 3 } };
    const d = cardData(row, { tier: 'Pro' });
    expect(d.assets[0]).toMatchObject({ symbol: 'KAS', decimals: 8, amount: '150000000' });
    expect(d.coins).toBe(1);
    expect(d.instances).toHaveLength(2);
    expect(d.counts).toEqual({ open: 1, live: 2, done: 3 });
    expect(cardTokenValues(d)).toMatchObject({ name: 'N', line: 'S', open: '1', tier: 'Pro' });
  });
});
