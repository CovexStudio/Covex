// Card image text check (owner t281u): text inside an uploaded SVG card image that the card crop cuts
// off, that a wider phone font would push past the edge, or that textLength squeezes hard, is named in
// plain English at the seven widths. Warning only, like the overlap check.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CARD_COVER_WIDTHS, COVER_CHECK_WIDTHS, COVER_SAFE, cardCoverWidth, coverTextProblems, coverSentence, familyGroup, fallbackFamilies, fitCoverSvg, groupCoverProblems } from '../coverTextCheck.js';
import { CHECK_WIDTHS } from '../overlapCheck.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const frame = { w: 320, h: 200 };
const t = (label, left, top, right, bottom, extra = {}) => ({ label, rect: { left, top, right, bottom }, grow: { left: 0, right: 0 }, fit: null, ...extra });

describe('card image text check geometry', () => {
  it('uses the same seven widths as the overlap check and the real card cover sizes', () => {
    expect([...COVER_CHECK_WIDTHS]).toEqual([...CHECK_WIDTHS]);
    for (const w of COVER_CHECK_WIDTHS) expect(CARD_COVER_WIDTHS[w]).toBeGreaterThan(200);
    expect(cardCoverWidth(390)).toBe(320);
    expect(cardCoverWidth(1280)).toBe(246);
    expect(COVER_SAFE).toEqual({ top: 0.14, right: 0.05, bottom: 0.06, left: 0.05 });
  });

  it('flags text the card crop cuts off, at its width', () => {
    const p = coverTextProblems({ width: 390, frame, texts: [t('the text "Kasparov"', 20, 60, 340, 90)] });
    expect(p).toEqual([{ kind: 'cover-cut', page: 'card image', width: 390, a: 'the text "Kasparov"' }]);
  });

  it('flags text that only a wider phone font would push past the edge', () => {
    const p = coverTextProblems({ width: 320, frame, texts: [t('the text "A"', 20, 60, 290, 90, { grow: { left: 0, right: 40 } })] });
    expect(p.map((x) => x.kind)).toEqual(['cover-font']);
    const end = coverTextProblems({ width: 320, frame, texts: [t('the text "B"', 30, 60, 300, 90, { grow: { left: 40, right: 0 } })] });
    expect(end.map((x) => x.kind)).toEqual(['cover-font']);
  });

  it('flags text outside the safe area marked on the preview, and passes text inside it', () => {
    expect(coverTextProblems({ width: 320, frame, texts: [t('the text "Top"', 20, 10, 200, 30)] }).map((x) => x.kind)).toEqual(['cover-edge']);
    expect(coverTextProblems({ width: 320, frame, texts: [t('the text "Fine"', 20, 40, 300, 180)] })).toEqual([]);
  });

  it('flags textLength that squeezes or stretches more than 10 percent in a common font', () => {
    const sq = coverTextProblems({ width: 320, frame, texts: [t('the text "Kasparov"', 20, 40, 120, 80, { fit: { length: 560, widest: 647, narrowest: 548 } })] });
    expect(sq).toEqual([{ kind: 'cover-squeeze', page: 'card image', width: 320, a: 'the text "Kasparov"', by: 16 }]);
    const st = coverTextProblems({ width: 320, frame, texts: [t('the text "Tic"', 20, 40, 120, 80, { fit: { length: 400, widest: 330, narrowest: 300 } })] });
    expect(st.map((x) => [x.kind, x.by])).toEqual([['cover-stretch', 25]]);
    expect(coverTextProblems({ width: 320, frame, texts: [t('the text "Ok"', 20, 40, 120, 80, { fit: { length: 500, widest: 540, narrowest: 470 } })] })).toEqual([]);
  });

  it('picks the common fonts of the text kind', () => {
    expect(familyGroup("Georgia,'Times New Roman',serif")).toBe('serif');
    expect(familyGroup("'Helvetica Neue',Arial,sans-serif")).toBe('sans');
    expect(familyGroup('ui-monospace,Menlo,monospace')).toBe('mono');
    expect(familyGroup('')).toBe('sans');
    expect(fallbackFamilies('Georgia, serif')).toContain('Georgia');
  });

  it('draws the image whole or filling the frame, as the card does', () => {
    expect(fitCoverSvg('<svg viewBox="0 0 16 10" preserveAspectRatio="none"></svg>')).toBe('<svg preserveAspectRatio="xMidYMid meet" viewBox="0 0 16 10"></svg>');
    expect(fitCoverSvg('<svg viewBox="0 0 16 10"></svg>', true)).toContain('xMidYMid slice');
  });
});

describe('card image text check wording', () => {
  it('says what is wrong in plain English, with no dashes', () => {
    expect(coverSentence({ kind: 'cover-cut', width: 390, a: 'the text "Kasparov"' })).toBe('In the card image at 390 px wide, the text "Kasparov" is cut off by the edge of the card.');
    const g = groupCoverProblems([
      { kind: 'cover-cut', page: 'card image', width: 390, a: 'A' },
      { kind: 'cover-cut', page: 'card image', width: 320, a: 'A' },
      { kind: 'cover-edge', page: 'card image', width: 320, a: 'B' },
      { kind: 'cover-squeeze', page: 'card image', width: 320, a: 'C', by: 12 },
      { kind: 'cover-squeeze', page: 'card image', width: 390, a: 'C', by: 16 },
    ]);
    expect(g.map((x) => x.kind)).toEqual(['cover-cut', 'cover-squeeze', 'cover-edge']);
    expect(g[0].text).toBe('In the card image at 320, 390 px wide, A is cut off by the edge of the card.');
    expect(g[1].text).toContain('up to 16 percent wider');
    for (const x of g) expect(x.text).not.toMatch(/[\u2013\u2014\u2022]/);
  });
});

describe('card image text check wiring (warning only)', () => {
  const page = read('../../../pages/StudioPublish.jsx');
  const src = read('../coverTextCheck.js');
  it('runs under Run the checks for a new or kept SVG card image and joins the overlap warning', () => {
    expect(page).toContain("import { checkCoverText } from '../lib/platform/coverTextCheck.js';");
    expect(page).toMatch(/checkCoverText\(\{ svgText: coverSvg, slice: coverSlice \}\)/);
    expect(page).toMatch(/lines: \[\.\.\.out\.lines, \.\.\.coverOut\.lines\]/);
    expect(page).not.toMatch(/disabled=\{[^}]*coverOut/);
  });
  it('draws the reviewed SVG still and runs nothing from it', () => {
    expect(src).toContain('{ reduced: true }');
    expect(src).not.toMatch(/\beval\(|new Function|<script/);
  });
});
