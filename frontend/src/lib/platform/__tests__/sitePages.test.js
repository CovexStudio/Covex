import { describe, it, expect } from 'vitest';
import { pageFromParam, paramFromPage, pageList, readPagesJson, pageFileName, newPageHtml, titleOf, pagesJsonText, isUnknownSitePage } from '../sitePages.js';
import { parsePage, parseReplOut, METHODS } from '../bridge.js';

describe('site pages', () => {
  it('maps deep link params to page files and back', () => {
    expect(pageFromParam('rules')).toBe('rules.html');
    expect(pageFromParam('docs/intro')).toBe('docs/intro.html');
    expect(pageFromParam('index')).toBe('');
    expect(pageFromParam('../etc/passwd')).toBe('');
    expect(pageFromParam('a b')).toBe('');
    expect(paramFromPage('rules.html')).toBe('rules');
    expect(paramFromPage('index.html')).toBe('');
  });
  it('lists pages with home first, pages.json order and titles', () => {
    const files = {
      'index.html': { text: '<title>Home page</title>' },
      'b.html': { text: '<title>Bee</title>' },
      'a.html': { text: '' },
      'pages.json': { text: JSON.stringify([{ path: 'b.html', title: 'Second' }, { path: 'gone.html' }]) },
      'app.js': { text: '' },
    };
    expect(pageList(files)).toEqual([
      { path: 'index.html', title: 'Home page', home: true },
      { path: 'b.html', title: 'Second', home: false },
      { path: 'a.html', title: 'a', home: false },
    ]);
  });
  it('reads pages.json defensively', () => {
    expect(readPagesJson('nope')).toEqual([]);
    expect(readPagesJson('{"pages":["x.html","x.html","../y.html"]}')).toEqual([{ path: 'x.html', title: '' }]);
    expect(JSON.parse(pagesJsonText([{ path: 'a.html', title: 'A', home: false }]))).toEqual([{ path: 'a.html', title: 'A' }]);
  });
  it('names and builds new pages from the home page head', () => {
    expect(pageFileName('How it works')).toBe('how-it-works.html');
    expect(pageFileName('  ')).toBe('');
    const home = '<!doctype html><html><head><title>Home</title><link rel="stylesheet" href="style.css"></head><body><script src="/site-sdk/v1.js"></script><script src="app.js"></script></body></html>';
    const page = newPageHtml(home, 'Rules');
    expect(titleOf(page)).toBe('Rules');
    expect(page).toContain('href="style.css"');
    expect(page).toContain('<script src="/site-sdk/v1.js"></script>');
    expect(page).toContain('<script src="app.js"></script>');
  });
  it('bridge accepts only page paths and terminal answers as side messages', () => {
    expect(parsePage({ cvx: 1, page: 'rules.html' })).toBe('rules.html');
    expect(parsePage({ cvx: 1, page: 'https://x.y/a.html' })).toBe(null);
    expect(parsePage({ cvx: 1, page: 'a.html', method: 'x' })).toBe(null);
    expect(parseReplOut({ cvx: 1, replOut: 't1', ok: true, text: '2' })).toEqual({ id: 't1', ok: true, text: '2' });
    expect(Object.prototype.hasOwnProperty.call(METHODS, 'pages.list')).toBe(true);
  });
});

describe('unknown event page (owner 2026-12-09)', () => {
  const files = { 'index.html': { sha256: 'a' }, 'rules.html': { sha256: 'b' }, 'app.js': { sha256: 'c' } };
  const project = (recDigest = 'd1', liveDigest = 'd1', f = files) => ({
    record: { ui: { digest: recDigest, entry: 'index.html', files: f } },
    ui: { digest: liveDigest, version: 3, review: 'passed' },
  });
  it('a ?page= value that is not one of the site pages is unknown', () => {
    expect(isUnknownSitePage(project(), pageFromParam('nosuchpage'))).toBe(true);
    expect(isUnknownSitePage(project(), pageFromParam('docs/intro'))).toBe(true);
  });
  it('the home page and real pages are known', () => {
    expect(isUnknownSitePage(project(), pageFromParam(''))).toBe(false);
    expect(isUnknownSitePage(project(), pageFromParam('index'))).toBe(false);
    expect(isUnknownSitePage(project(), pageFromParam('rules'))).toBe(false);
    expect(isUnknownSitePage(project(), 'rules.html')).toBe(false);
  });
  it('without a trustworthy file list nothing is called unknown', () => {
    expect(isUnknownSitePage(project('d1', 'd2'), 'nosuchpage.html')).toBe(false);
    expect(isUnknownSitePage({ record: {}, ui: {} }, 'nosuchpage.html')).toBe(false);
    expect(isUnknownSitePage(project('d1', 'd1', {}), 'nosuchpage.html')).toBe(false);
    expect(isUnknownSitePage(null, 'nosuchpage.html')).toBe(false);
  });
});
