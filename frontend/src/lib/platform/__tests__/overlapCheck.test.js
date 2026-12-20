// Overlap warning in Studio publish "Run the checks": geometry, wording and the wiring that keeps it a warning only.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHECK_WIDTHS, groupProblems, intersection, overlapPairs, resolveBundlePath, sentence } from '../overlapCheck.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const box = (left, top, right, bottom) => ({ left, top, right, bottom });
const item = (id, rect) => ({ id, label: `item ${id}`, rect });

describe('overlap check geometry', () => {
  it('runs at the seven widths the owner named', () => {
    expect([...CHECK_WIDTHS]).toEqual([320, 375, 390, 430, 440, 768, 1280]);
  });

  it('measures the overlap of two boxes, and none for boxes that only touch', () => {
    expect(intersection(box(0, 0, 100, 20), box(50, 10, 150, 30))).toEqual({ w: 50, h: 10, area: 500 });
    expect(intersection(box(0, 0, 100, 20), box(100, 0, 200, 20))).toBe(null);
  });

  it('flags text that sits on other text, not a graze or a tight fit', () => {
    const pairs = overlapPairs([item(1, box(0, 0, 100, 20)), item(2, box(0, 8, 100, 28)), item(3, box(0, 19, 100, 39)), item(4, box(300, 0, 400, 20))]);
    expect(pairs.map(([a, b]) => [a.id, b.id])).toEqual([[1, 2], [2, 3]]);
    expect(overlapPairs([item(1, box(0, 0, 100, 20)), item(2, box(98, 0, 200, 20))])).toEqual([]);
  });

  it('skips a pair when one is inside the other', () => {
    const a = { ...item(1, box(0, 0, 100, 20)), related: (id) => id === 2 };
    expect(overlapPairs([a, item(2, box(10, 2, 60, 18))])).toEqual([]);
  });
});

describe('overlap check wording', () => {
  it('names the page and the width in plain English', () => {
    expect(sentence({ kind: 'overlap', page: 'index.html', width: 375, a: 'the heading "Join"', b: 'the button "Go"' })).toBe('On the page index.html at 375 px wide, the heading "Join" and the button "Go" overlap.');
    expect(sentence({ kind: 'wide', page: 'about.html', width: 320, by: 40 })).toContain('40 px wider than the screen');
    expect(sentence({ kind: 'cut', page: 'card', width: 320, a: 'the text "Hello"' })).toBe('On the card at 320 px wide, the text "Hello" is cut off.');
    expect(sentence({ kind: 'covered', page: 'index.html', width: 768, a: 'the text "A"', b: 'the image "B"' })).toContain('is covered by');
  });

  it('joins one problem at several widths into one line, and keeps different problems apart', () => {
    const g = groupProblems([
      { kind: 'overlap', page: 'index.html', width: 390, a: 'A', b: 'B' },
      { kind: 'overlap', page: 'index.html', width: 320, a: 'A', b: 'B' },
      { kind: 'cut', page: 'index.html', width: 320, a: 'C' },
    ]);
    expect(g).toHaveLength(2);
    expect(g[0].text).toBe('On the page index.html at 320, 390 px wide, A and B overlap.');
    for (const x of g) expect(x.text).not.toMatch(/[\u2013\u2014]/);
  });

  it('resolves bundle paths and refuses outside links', () => {
    const files = { 'index.html': 1, 'css/a.css': 1, 'img/x.png': 1 };
    expect(resolveBundlePath('css/a.css', 'index.html', files)).toBe('css/a.css');
    expect(resolveBundlePath('../img/x.png', 'css/a.css', files)).toBe('img/x.png');
    expect(resolveBundlePath('/img/x.png', 'css/a.css', files)).toBe('img/x.png');
    expect(resolveBundlePath('https://example.com/a.css', 'index.html', files)).toBe('');
    expect(resolveBundlePath('missing.css', 'index.html', files)).toBe('');
  });
});

describe('overlap check wiring (warning only, script free)', () => {
  const src = read('../overlapCheck.js');
  const page = read('../../../pages/StudioPublish.jsx');

  it('draws the frames with no scripts and reads them from the parent page', () => {
    expect(src).toContain("setAttribute('sandbox', 'allow-same-origin')");
    expect(src.split('\n').filter((l) => l.includes('setAttribute(\'sandbox\'')).join('')).not.toContain('allow-scripts');
    expect(src).toContain('srcdoc');
    expect(src).toContain('inertCreatorPreviewHtml');
  });

  it('is a warning: Deploy depends on the checks, never on the overlap result', () => {
    expect(page).toContain('runOverlapCheck');
    expect(page).toMatch(/disabled=\{busy === 'deploy' \|\| !allReady \|\| !checks\?\.ok\}/);
    expect(page).not.toMatch(/disabled=\{[^}]*overlap/);
    expect(page).toContain('This is a warning. You can still publish.');
    expect(page).toContain('data-overlap=');
  });

  it('the warning list has no bullet markers', () => {
    expect(read('../../../pages/studioPublish.css')).toMatch(/\.sp-warn-list \{[^}]*list-style: none/);
  });
});
