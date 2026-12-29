import { describe, it, expect } from 'vitest';
import { runChecks, contrastRatio, parseColor, contrastPairs, budget, bytesText } from '../ideChecks.js';
import { canUndoBatch, replacementBatch, replacementFor, searchFiles, replaceText, searchPattern } from '../ideSearch.js';
import IdeSearch from '../IdeSearch.jsx';
import { writeZip, crc32 } from '../ideZip.js';
import { kindOf, assetList, snippetFor, clampCrop, fitSize, ratioOf, freePath, derivedPath, clock } from '../ideAssets.js';
import { readZip, LIMITS, fileLimit } from '../../../lib/platform/bundle.js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import IdeShortcuts from '../IdeShortcuts.jsx';

const T = (text) => ({ text });
const limits = { total: LIMITS.total, files: LIMITS.files, fileLimit };

describe('site checks', () => {
  it('reads colours and gives WCAG contrast', () => {
    expect(parseColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor('rgba(0, 0, 0, 0.5)').a).toBe(0.5);
    expect(parseColor('rgb(10 20 30 / 50%)').a).toBe(0.5);
    expect(contrastRatio('#000', '#fff')).toBe(21);
    expect(contrastRatio('#777', '#888')).toBeLessThan(1.5);
    expect(contrastRatio('nonsense', '#fff')).toBeNull();
  });
  it('finds weak text contrast, resolving var() and the page background', () => {
    const css = ':root { --ink: #333333; } body { background: #000000; color: #ffffff; } .low { color: var(--ink); } .ok { color: #eeeeee; }';
    const pairs = contrastPairs(css);
    expect(pairs.find((p) => p.selector === '.low').ratio).toBeLessThan(3);
    expect(pairs.find((p) => p.selector === '.ok').ratio).toBeGreaterThan(15);
    const r = runChecks({ 'index.html': T('<html lang="en"><head><meta name="viewport" content="width=device-width"><title>x</title></head></html>'), 'style.css': T(css) }, limits);
    expect(r.filter((x) => x.area === 'Contrast')).toHaveLength(1);
    expect(r.find((x) => x.area === 'Contrast').level).toBe('error');
  });
  it('flags missing files in html, css and js, but not outside or sdk links', () => {
    const files = {
      'index.html': T('<html lang="en"><head><meta name="viewport" content="x"><title>t</title><link rel="stylesheet" href="style.css"><script src="/site-sdk/v1.js"></script></head><body><img src="assets/a.png" alt="" width="2" height="2"><img src="assets/missing.png" alt=""></body></html>'),
      'style.css': T('body{background:url("assets/gone.webp")} .x{background:url(assets/a.png)}'),
      'app.js': T("import { a } from './lib/a.js';\nimport b from './nope.js';"),
      'lib/a.js': T('export const a = 1;'),
      'assets/a.png': { bytes: new Uint8Array(10) },
    };
    const links = runChecks(files, limits).filter((x) => x.area === 'Links');
    expect(links.map((x) => x.text).sort()).toEqual([
      './nope.js is imported but is not in the files.',
      'assets/gone.webp is used in url() but is not in the files.',
      'assets/missing.png is linked but is not in the files.',
    ]);
    expect(links.find((x) => x.file === 'app.js').line).toBe(2);
  });
  it('checks accessibility and phone fit', () => {
    const html = '<html><body><img src="a.png"><button></button><input id="q"><h1>a</h1><h3>b</h3><p id="d"></p><p id="d"></p><video src="v.mp4" autoplay></video></body></html>';
    const r = runChecks({ 'index.html': T(html), 'a.png': { bytes: new Uint8Array(1) }, 'v.mp4': { bytes: new Uint8Array(1) }, 'style.css': T('.w{width:1200px} .s{font-size:9px}') }, limits);
    const texts = r.map((x) => x.text).join('\n');
    expect(texts).toMatch(/lang/);
    expect(texts).toMatch(/viewport/);
    expect(texts).toMatch(/no alt text/);
    expect(texts).toMatch(/button has no text/);
    expect(texts).toMatch(/input has no label/);
    expect(texts).toMatch(/h3 follows h1/);
    expect(texts).toMatch(/"d" is used twice/);
    expect(texts).toMatch(/muted/);
    expect(texts).toMatch(/1200px/);
    expect(texts).toMatch(/9px/);
  });
  it('keeps the size budget', () => {
    const big = { 'index.html': T('<html lang="en"><meta name="viewport"><title>t</title></html>'), 'assets/v.png': { bytes: new Uint8Array(fileLimit('assets/v.png') + 1) } };
    const r = runChecks(big, limits);
    expect(r.some((x) => x.area === 'Size' && x.level === 'error' && x.file === 'assets/v.png')).toBe(true);
    const b = budget(big);
    expect(b.largest[0].path).toBe('assets/v.png');
    expect(b.kinds[0].kind).toBe('Images');
    expect(bytesText(1536)).toBe('1.5 KB');
    expect(bytesText(3 * 1024 * 1024)).toBe('3.0 MB');
  });
  it('a clean site passes every check', () => {
    const r = runChecks({
      'index.html': T('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Mine</title><link rel="stylesheet" href="style.css"></head><body><h1>Hi</h1><script src="app.js"></script></body></html>'),
      'style.css': T('body { background: #000; color: #fff; }'),
      'app.js': T('console.log(1)'),
    }, limits);
    expect(r).toEqual([]);
  });
});

describe('find and replace across files', () => {
  it('renders the isolated search panel without a browser', () => {
    const markup = renderToStaticMarkup(createElement(IdeSearch, {files:{}}));
    expect(markup).toContain('aria-label="Find in files"');
    expect(markup).toContain('aria-label="Only in files"');
  });
  it('previews and prepares the same replacement beyond 2000 hits, then protects newer edits during undo', () => {
    const files = {'a.txt':T('step A\n'.repeat(2001)), 'b.txt':T('step B'), 'other.txt':T('ignored')};
    const q = '^step (.)$', rep = 'move $1', opts = {regex:true};
    const { count, capped, results } = searchFiles(files,q,opts,2000,200);
    expect(count).toBe(2002);
    expect(capped).toBe(true);
    expect(results.map(r => r.hits.length)).toEqual([200,1]);
    const batch = replacementBatch(files,results,q,rep,opts);
    expect(batch[0].after).toBe('move A\n'.repeat(2001));
    expect(batch[1].after).toBe('move B');
    expect(replacementFor(results[1].hits[0].match,rep,opts)).toBe(batch[1].after);
    const applied = Object.fromEntries(batch.map(r=>[r.path,T(r.after)]));
    expect(canUndoBatch(applied,batch)).toBe(true);
    expect(canUndoBatch({...applied,'b.txt':T('changed')},batch)).toBe(false);
    expect(canUndoBatch({'a.txt':applied['a.txt']},batch)).toBe(false);
    expect(() => replacementBatch({...files,'b.txt':T('step C')},results,q,rep,opts)).toThrow(/changed/);
    expect(files['b.txt'].text).toBe('step B');
  });
  it('rejects oversize replacements before any write, even across a batch', () => {
    const files = {'a.txt':T('x'), 'b.txt':T('x'.repeat(4097))};
    const {results} = searchFiles(files, 'x');
    expect(() => replacementBatch(files,results,'x','y'.repeat(4096),{})).toThrow(/size limit/);
    expect(files['a.txt'].text).toBe('x');
  });
  it('keeps comma-separated folder and filename filters scoped to the intended paths', () => {
    const files = {'code/one.js':T('x'), 'mobile/code/one.js':T('x'), 'site.css':T('x'), 'site.css.map':T('x')};
    const {results} = searchFiles(files,'x',{include:'*.css, code/'});
    expect(results.map(row=>row.path)).toEqual(['code/one.js','site.css']);
  });
  it('uses the same line anchors and coordinates for search and replacement with mixed line endings', () => {
    const text = 'step A\r\nstep B\nstep C\rstep D';
    const pattern = '^step (.)$';
    const opts = { regex:true };
    const { count, results } = searchFiles({'steps.txt':T(text)}, pattern, opts);
    expect(count).toBe(4);
    expect(results[0].hits.map(h => [h.line,h.col,h.start,h.end])).toEqual([[1,1,0,6],[2,1,8,14],[3,1,15,21],[4,1,22,28]]);
    expect(replaceText(text, pattern, '$1 done', opts)).toEqual({text:'A done\r\nB done\nC done\rD done', n:count});
  });
  it('skips empty regex matches consistently, even beside nonempty matches', () => {
    const opts = {regex:true};
    expect(replaceText('ab\nab','(?=a)|b','X',opts)).toEqual({text:'aX\naX',n:2});
    expect(replaceText('ab','^','X',opts)).toEqual({text:'ab',n:0});
  });
  it('caps samples, never the number of matches or the list of affected files', () => {
    const files = {'z.css':T('x'), 'a.css':T('xxx'), 'ignored.css.map':T('x')};
    const opts = {include:'*.css'};
    const found = searchFiles(files,'x',opts,2);
    expect(found.count).toBe(4);
    expect(found.capped).toBe(true);
    expect(found.results.map(r=>[r.path,r.count])).toEqual([['a.css',3],['z.css',1]]);
    expect(found.results.flatMap(r=>r.hits)).toHaveLength(2);
    expect(searchFiles(files,'x',opts,4).capped).toBe(false);
  });
  it('only yields a sample to a later file if that file has a match', () => {
    const files = {'a.txt':T('xxx'), 'b.txt':T('y')};
    const exact = searchFiles(files,'x',{},3);
    expect(exact.capped).toBe(false);
    expect(exact.results[0].hits).toHaveLength(3);
    const extra = searchFiles({...files, 'c.txt':T('x')},'x',{},3);
    expect(extra.results.map(result => result.hits.length)).toEqual([2,1]);
  });
  it('expands regex captures once and preserves literal replacements', () => {
    expect(replaceText('a+b','a+b','$1 $$ $&')).toEqual({text:'$1 $$ $&',n:1});
    expect(replaceText('ab','(?<word>a)(b)','$$ $<word> $& $2 $3',{regex:true})).toEqual({text:'$ a ab b $3',n:1});
    expect(replaceText('[$&]','\\[(.+)\\]','$1',{regex:true})).toEqual({text:'$&',n:1});
  });
  const files = { 'a.js': T('let price = 1;\nprice += 2;\n'), 'b.css': T('.Price { color: red }'), 'img.png': { bytes: new Uint8Array(2) } };
  it('finds matches with line and column, case and whole word', () => {
    const r = searchFiles(files, 'price');
    expect(r.count).toBe(3);
    expect(r.results[0].hits[1]).toMatchObject({ line: 2, col: 1 });
    expect(searchFiles(files, 'price', { caseSensitive: true }).count).toBe(2);
    expect(searchFiles(files, 'pri', { wholeWord: true }).count).toBe(0);
    expect(searchFiles(files, 'price', { include: '*.css' }).results.map((x) => x.path)).toEqual(['b.css']);
  });
  it('supports patterns and reports bad ones', () => {
    expect(searchFiles(files, 'p\\w+e', { regex: true }).count).toBe(3);
    expect(searchPattern('(', { regex: true }).error).toMatch(/does not read/);
  });
  it('replaces plain text and pattern groups', () => {
    expect(replaceText('a.b a.b', 'a.b', 'x')).toEqual({ text: 'x x', n: 2 });
    expect(replaceText('w=1 h=2', '(\\w)=(\\d)', '$2:$1', { regex: true }).text).toBe('1:w 2:h');
  });
});

describe('project zip', () => {
  it('writes a zip Studio itself can read back', async () => {
    const enc = new TextEncoder();
    const bytes = writeZip({ 'index.html': '<h1>x</h1>', 'assets/a.bin': new Uint8Array([0, 1, 2, 255]) }, new Date(2026, 11, 10, 12, 0, 0));
    expect(crc32(enc.encode('123456789'))).toBe(0xcbf43926);
    const got = await readZip(new Blob([bytes]));
    const map = got.files || got;
    const names = Object.keys(map);
    expect(names.sort()).toEqual(['assets/a.bin', 'index.html']);
    expect(Array.from(map['assets/a.bin'])).toEqual([0, 1, 2, 255]);
    expect(new TextDecoder().decode(map['index.html'])).toBe('<h1>x</h1>');
  });
});

describe('assets helpers', () => {
  it('sorts media by kind and writes code to use them', () => {
    expect(kindOf('a/b.WEBP')).toBe('Images');
    expect(kindOf('x.woff2')).toBe('Fonts');
    expect(assetList({ 'index.html': T(''), 'assets/z.mp4': {}, 'assets/a.svg': T('') })).toEqual(['assets/a.svg', 'assets/z.mp4']);
    expect(snippetFor('assets/hero-shot.png', 'html', { width: 10, height: 5 })).toBe('<img src="assets/hero-shot.png" alt="hero shot" width="10" height="5" loading="lazy">');
    expect(snippetFor('assets/clip.mp4', 'html', { poster: 'assets/clip-poster.webp' })).toMatch(/poster="assets\/clip-poster.webp".*muted.*playsinline/);
    expect(snippetFor('assets/my-font.woff2', 'css')).toMatch(/font-family: "My Font";[\s\S]*format\("woff2"\)/);
  });
  it('keeps crops inside the image and on ratio', () => {
    expect(clampCrop({ x: -5, y: 900, w: 5000, h: 50 }, 1000, 800)).toEqual({ x: 0, y: 750, w: 1000, h: 50 });
    const r = clampCrop({ x: 0, y: 0, w: 1000, h: 800 }, 1000, 800, ratioOf('16:9'));
    expect(r.w / r.h).toBeCloseTo(16 / 9, 1);
    expect(fitSize(2000, 1000, 800)).toEqual({ w: 800, h: 400 });
    expect(fitSize(500, 400, 800)).toEqual({ w: 500, h: 400 });
  });
  it('names derived files without overwriting', () => {
    const f = { 'assets/a-small.webp': {}, 'assets/a.png': {} };
    expect(derivedPath(f, 'assets/a.png', '-small', 'webp')).toBe('assets/a-small-2.webp');
    expect(freePath(f, 'assets/b.webp')).toBe('assets/b.webp');
    expect(clock(75.25)).toBe('1:15.3');
  });
});

describe('shortcut sheet', () => {
  it('lists every group and no dashes in the copy', () => {
    const all = renderToStaticMarkup(createElement(IdeShortcuts));
    const groups = [...all.matchAll(/<h3[^>]*>([^<]+)<\/h3>/g)].map(match => match[1]);
    expect(groups).toEqual(['Studio', 'Go to a tool', 'Files', 'Editor', 'Canvas', 'Preview']);
    expect(all).not.toMatch(/[\u2013\u2014]/);
    expect(all).not.toMatch(/template/i);
    expect(all).toContain('Pan without moving layers');
    expect(all).toContain('Fit board or selection');
  });
});
