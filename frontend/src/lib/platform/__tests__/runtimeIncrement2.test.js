import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRequest, parsePage, parsePageParams, METHODS } from '../bridge.js';
import { historyUrl, historyHandlers, EMPTY_STATE } from '../siteHistory.js';
import { SDK } from '../../../pages/studio-ide/ideSdk.js';
import { cleanParams, paramsFromSearch, withParams, frameQuery, sameParams, shareLink, shareImageUrl, deepLink, shareRedirectTarget } from '../siteRoute.js';
import { shouldResetScroll, keepScrollOnNextNavigation } from '../../scrollToTop.js';
import { cardRefOk, cardCodeProblem, CARD_KIT_REF } from '../cardStyle.js';

const ID = 'ab'.repeat(32);
const req = (method, params) => parseRequest({ cvx: 1, id: 'r1', method, params });

describe('history reads for event sites', () => {
  it('preserves exact totals and explains how missing address information affects estimates', async () => {
    const state = { indexed: 3, excluded_amounts: 1, unattributed_transactions: 1, unattributed_deposited: '9007199254740993' };
    const stats = { ...state, deposited: '9007199254740994', received: '0' };
    const h = historyHandlers({ eventId: ID, fetchJson: async () => ({ stats, state }) });
    expect(await h['history.stats']()).toEqual({ stats, state });
    const info = (name) => SDK.flatMap(g => g.items).find(item => item.name === name);
    const entry = info('Covex.history.stats()');
    expect(entry.ret).toContain('state');
    expect(entry.info).toMatch(/sompi strings/);
    expect(entry.info).toMatch(/includes unattributed_deposited/);
    expect(entry.info).toContain('excluded_amounts');
    const board = info('Covex.history.leaderboard(options)');
    expect(board.ret).toContain('state');
    expect(board.info).toMatch(/estimated.*change/);
    expect(board.info).toMatch(/unattributed_transactions/);
  });
  it('builds addresses only for a real event id and keeps known options', () => {
    expect(historyUrl('nope', 'list')).toBe('');
    expect(historyUrl(ID, 'list', { limit: 500 })).toMatch(new RegExp(`/site-history/${ID}\\?limit=200$`));
    expect(historyUrl(ID, 'list', { kind: 'bogus', before: 'x', limit: 5 })).toMatch(/\?limit=5$/);
    expect(historyUrl(ID, 'leaderboard', { by: 'moves', limit: 3, since: 10 })).toMatch(/\/leaderboard\?by=moves&limit=3&since=10$/);
    expect(historyUrl(ID, 'leaderboard', { by: 'evil' })).toMatch(/by=received/);
    expect(historyUrl(ID, 'stats')).toMatch(new RegExp(`/site-history/${ID}/stats$`));
  });
  it('answers empty lists for a draft that has no event yet', async () => {
    const h = historyHandlers({ eventId: '', fetchJson: async () => { throw new Error('must not read'); } });
    expect((await h['history.list']({})).items).toEqual([]);
    expect((await h['history.leaderboard']({ by: 'moves' })).rows).toEqual([]);
    expect((await h['history.stats']()).stats.txs).toBe(0);
    expect((await h['history.stats']()).state).toEqual(EMPTY_STATE);
  });
  it('reads through the given fetch for a real event', async () => {
    const seen = [];
    const h = historyHandlers({ eventId: ID, fetchJson: async (u) => { seen.push(u); return { items: [1] }; } });
    expect((await h['history.list']({ limit: 7 })).items).toEqual([1]);
    expect(seen[0]).toContain('limit=7');
  });
  it('the bridge checks every history call', () => {
    expect(req('history.list', { limit: 50, kind: 'move' }).ok).toBe(true);
    expect(req('history.list').ok).toBe(true);
    expect(req('history.list', { limit: 201 }).ok).toBe(false);
    expect(req('history.list', { kind: 'x' }).ok).toBe(false);
    expect(req('history.list', { before: `1-${ID}` }).ok).toBe(true);
    expect(req('history.list', { before: 'junk' }).ok).toBe(false);
    expect(req('history.leaderboard', { by: 'spent', limit: 100, since: 1 }).ok).toBe(true);
    expect(req('history.leaderboard', { by: 'power' }).ok).toBe(false);
    expect(req('history.leaderboard', { limit: 101 }).ok).toBe(false);
    expect(req('history.stats', {}).ok).toBe(true);
  });
});

describe('route values and deep links', () => {
  it('cleans route values', () => {
    expect(cleanParams({ level: 3, tab: 'a b', gone: null }).params).toEqual({ level: '3', tab: 'a b' });
    expect(cleanParams({ 'bad key': 1 }).ok).toBe(false);
    expect(cleanParams({ a: 'x'.repeat(201) }).ok).toBe(false);
    expect(cleanParams(Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, 'v']))).ok).toBe(false);
    expect(cleanParams([1]).ok).toBe(false);
    expect(cleanParams(undefined).params).toEqual({});
  });
  it('keeps route values in the event address as p.<name>', () => {
    const s = new URLSearchParams('page=rules&p.level=3&other=1&p.t=a%20b');
    expect(paramsFromSearch(s)).toEqual({ level: '3', t: 'a b' });
    const n = withParams(s, { tab: 'x' });
    expect(n.get('page')).toBe('rules');
    expect(n.get('other')).toBe('1');
    expect(n.get('p.level')).toBe(null);
    expect(n.get('p.tab')).toBe('x');
    expect(frameQuery({ level: '3', t: 'a b' })).toBe('?level=3&t=a+b');
    expect(frameQuery({})).toBe('');
    expect(sameParams({ a: '1' }, { a: '1' })).toBe(true);
    expect(sameParams({ a: '1' }, { a: '2' })).toBe(false);
  });
  it('builds share and deep links', () => {
    expect(shareLink('https://covex.studio', ID.toUpperCase(), '', 'rules.html', { level: '3' })).toBe(`https://covex.studio/covenant/e/${ID}?page=rules&p.level=3`);
    expect(shareLink('https://covex.studio', ID, ID, '', {})).toBe(`https://covex.studio/covenant/e/${ID}/${ID}`);
    expect(deepLink('https://covex.studio', `/studio/c/${ID}`, 'a.html', { x: '1' })).toBe(`https://covex.studio/studio/c/${ID}?page=a&p.x=1`);
    expect(shareImageUrl('https://covex.studio', '/api/og-event/x/card.png')).toBe('https://covex.studio/api/og-event/x/card.png');
    expect(shareImageUrl('https://covex.studio', 'https://api.covex.studio/og-event/x/card.png')).toBe('https://api.covex.studio/og-event/x/card.png');
  });
  it('a shared address sends people to the event page with the page and values kept', () => {
    expect(shareRedirectTarget(ID.toUpperCase(), '', '?page=rules&p.level=3')).toBe(`/studio/c/${ID}?page=rules&p.level=3`);
    expect(shareRedirectTarget(ID, ID, '')).toBe(`/studio/c/${ID}/${ID}`);
    expect(shareRedirectTarget('nope', '', '')).toBe('/explore');
    expect(shareRedirectTarget(ID, 'zz', '')).toBe('/explore');
  });
  it('the bridge checks route calls and page links carry only clean values', () => {
    expect(req('page.params', { params: { tab: 'x' }, push: true, top: true }).ok).toBe(true);
    expect(req('page.params', { params: { 'a b': 'x' } }).ok).toBe(false);
    expect(req('page.params', { params: {}, push: 'yes' }).ok).toBe(false);
    expect(req('page.link', { page: 'rules.html', params: { a: '1' } }).ok).toBe(true);
    expect(req('page.link', { params: 5 }).ok).toBe(false);
    expect(req('page.route', {}).ok).toBe(true);
    expect(req('page.back', {}).ok).toBe(true);
    expect(parsePage({ cvx: 1, page: 'rules.html', params: { a: '1' } })).toBe('rules.html');
    expect(parsePageParams({ cvx: 1, page: 'rules.html', params: { a: '1' } })).toEqual({ a: '1' });
    expect(parsePageParams({ cvx: 1, page: 'rules.html', params: { 'x y': '1' } })).toEqual({});
    expect(parsePageParams({ cvx: 1, page: 'rules.html' })).toEqual({});
    for (const m of ['history.list', 'history.stats', 'history.leaderboard', 'page.params', 'page.link', 'page.route', 'page.back']) expect(Object.prototype.hasOwnProperty.call(METHODS, m)).toBe(true);
  });
  it('a value change keeps the scroll of the Covex page, a page change resets it', () => {
    expect(shouldResetScroll({ navigationType: 'PUSH', hash: '' })).toBe(true);
    keepScrollOnNextNavigation();
    expect(shouldResetScroll({ navigationType: 'REPLACE', hash: '' })).toBe(false);
    expect(shouldResetScroll({ navigationType: 'REPLACE', hash: '' })).toBe(true);
    keepScrollOnNextNavigation(() => Date.now() - 5000);
    expect(shouldResetScroll({ navigationType: 'PUSH', hash: '' })).toBe(true);
    expect(shouldResetScroll({ navigationType: 'POP', hash: '' })).toBe(false);
  });
});

describe('site kit routes and history (kit script)', () => {
  const SRC = readFileSync(join(process.cwd(), 'public/site-sdk/v1.js'), 'utf8');
  function boot(handlers, calls) {
    const listeners = [];
    const win = { addEventListener: (t, fn) => { if (t === 'message') listeners.push(fn); }, parent: null };
    win.parent = { postMessage: (msg) => {
      calls.push(msg);
      if (!msg.method) return;
      Promise.resolve().then(async () => {
        let out;
        try { out = { cvx: 1, id: msg.id, ok: true, result: await handlers[msg.method](msg.params) }; } catch (e) { out = { cvx: 1, id: msg.id, ok: false, error: e.message }; }
        listeners.forEach((fn) => fn({ source: win.parent, data: out }));
      });
    } };
    new Function('window', 'setTimeout', 'clearTimeout', SRC)(win, setTimeout, clearTimeout);
    win.emit = (event, data) => listeners.forEach((fn) => fn({ source: win.parent, data: { cvx: 1, event, data } }));
    return win;
  }
  it('sets, reads and hears route values', async () => {
    const calls = [];
    const win = boot({ 'page.params': async (p) => ({ params: p.params }) }, calls);
    expect(win.Covex.pages.params()).toEqual({});
    const r = await win.Covex.pages.set({ tab: 'rules', n: 2 }, { push: true, top: true });
    expect(r).toEqual({ tab: 'rules', n: '2' });
    expect(calls.find((c) => c.method === 'page.params').params).toEqual({ params: { tab: 'rules', n: '2' }, push: true, top: true });
    expect(win.Covex.pages.params()).toEqual({ tab: 'rules', n: '2' });
    await win.Covex.pages.set({ n: null });
    expect(win.Covex.pages.params()).toEqual({ tab: 'rules' });
    const seen = [];
    const stop = win.Covex.pages.on((x) => seen.push(x));
    win.emit('route', { page: 'index.html', params: { tab: 'prizes' } });
    expect(win.Covex.pages.params()).toEqual({ tab: 'prizes' });
    stop();
    win.emit('route', { page: 'index.html', params: {} });
    expect(seen).toEqual([{ page: 'index.html', params: { tab: 'prizes' } }]);
    await expect(win.Covex.pages.set({ 'bad key': 1 })).rejects.toThrow(/route name/);
  });
  it('opens a page with values and asks for a link', async () => {
    const calls = [];
    const win = boot({ 'page.link': async (p) => ({ url: `L:${p.page}:${JSON.stringify(p.params)}` }) }, calls);
    await win.Covex.pages.go('board', { level: 3 });
    expect(calls.find((c) => c.page).params).toEqual({ level: '3' });
    expect(calls.find((c) => c.page).page).toBe('board.html');
    await win.Covex.pages.go('plain.html');
    expect(calls.filter((c) => c.page)[1].params).toBeUndefined();
    expect(await win.Covex.pages.link('board.html', { level: 3 })).toBe('L:board.html:{"level":"3"}');
    await expect(win.Covex.pages.go('nope.txt')).rejects.toThrow(/\.html/);
  });
  it('reads history, stats, the leaderboard and every page of history', async () => {
    const calls = [];
    const pages = { first: { items: [{ txid: 'a' }, { txid: 'b' }], next: `5-${ID}`, state: { indexed: 3 } }, second: { items: [{ txid: 'c' }], next: null, state: { indexed: 3 } } };
    const win = boot({
      'history.list': async (p) => (p.before ? pages.second : pages.first),
      'history.stats': async () => ({ stats: { txs: 3 } }),
      'history.leaderboard': async (p) => ({ rows: [{ rank: 1, by: p.by }] }),
    }, calls);
    expect((await win.Covex.history.stats()).stats.txs).toBe(3);
    expect((await win.Covex.history.leaderboard({ by: 'moves' })).rows[0].by).toBe('moves');
    const all = await win.Covex.history.all({ kind: 'move' }, 10);
    expect(all.items.map((x) => x.txid)).toEqual(['a', 'b', 'c']);
    expect(calls.filter((c) => c.method === 'history.list').map((c) => c.params.limit)).toEqual([200, 200]);
    const capped = await win.Covex.history.all({}, 2);
    expect(capped.items).toHaveLength(2);
  });
  it('has share card and a note that history is information only', async () => {
    const calls = [];
    const win = boot({ 'page.link': async () => ({ url: 'u', image: 'i' }) }, calls);
    expect(await win.Covex.page.shareCard()).toEqual({ url: 'u', image: 'i' });
    expect(calls.some(m => m.method === 'page.share')).toBe(false);
    expect(calls.find(m => m.method === 'page.link').params.card).toBe(true);
  });
});

describe('graphics kit for cards and sites', () => {
  const SRC = readFileSync(join(process.cwd(), 'public/site-sdk/gfx.js'), 'utf8');
  function load(extra = {}) {
    const win = { document: { hidden: false }, matchMedia: () => ({ matches: false }), requestAnimationFrame: (f) => setTimeout(() => f(performance.now()), 1), cancelAnimationFrame: (t) => clearTimeout(t), devicePixelRatio: 2, addEventListener() {}, removeEventListener() {}, ...extra };
    new Function('window', SRC)(win);
    return win;
  }
  it('fits an image inside a box without cropping, or fills it', () => {
    const { CovexGfx: g } = load();
    const c = g.fit(200, 100, 100, 100, 'contain');
    expect(c).toMatchObject({ x: 0, y: 25, w: 100, h: 50 });
    const f = g.fit(200, 100, 100, 100, 'cover');
    expect(f).toMatchObject({ x: -50, y: 0, w: 200, h: 100 });
  });
  it('shrinks text to fit and shortens only at the smallest size', () => {
    const { CovexGfx: g } = load();
    const ctx = { font: '', measureText(t) { const m = /(\d+)px/.exec(this.font); return { width: t.length * Number(m[1]) * 0.5 }; } };
    const a = g.fitText(ctx, 'Hello', 100, { max: 40, min: 10 });
    expect(a.text).toBe('Hello');
    expect(a.size).toBe(40);
    const b = g.fitText(ctx, 'A very long name that cannot fit at all', 100, { max: 40, min: 10 });
    expect(b.size).toBe(10);
    expect(b.text.endsWith('\u2026')).toBe(true);
    expect(ctx.measureText(b.text.slice(0, -1) + '\u2026').width <= 100).toBe(true);
  });
  it('gives the same random numbers for the same seed', () => {
    const { CovexGfx: g } = load();
    const a = g.rng(7), b = g.rng(7);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
    expect(g.rng(8)()).not.toBe(g.rng(7)());
  });
  it('draws one still frame when the visitor prefers reduced motion', () => {
    const { CovexGfx: g } = load({ matchMedia: () => ({ matches: true }) });
    const seen = [];
    const l = g.loop((t) => seen.push(t), { stillAt: 1.5 });
    expect(l.still).toBe(true);
    expect(seen).toEqual([1.5]);
  });
  it('runs frames and stops', async () => {
    const { CovexGfx: g } = load();
    const seen = [];
    const l = g.loop((t, dt, n) => seen.push(n));
    await new Promise((r) => setTimeout(r, 40));
    l.stop();
    const n = seen.length;
    await new Promise((r) => setTimeout(r, 30));
    expect(n).toBeGreaterThan(1);
    expect(seen.length).toBe(n);
  });
  it('sizes a canvas by the screen density and draws in CSS pixels', () => {
    const calls = [];
    const ctx = { setTransform: (...a) => calls.push(a) };
    const cv = { tagName: 'CANVAS', width: 0, height: 0, style: {}, getContext: () => ctx, getBoundingClientRect: () => ({ width: 300, height: 150 }), clientWidth: 300, clientHeight: 150 };
    const { CovexGfx: g } = load();
    const c = g.canvas(cv);
    expect(cv.width).toBe(600);
    expect(cv.height).toBe(300);
    expect(c.width).toBe(300);
    expect(calls.at(-1)).toEqual([2, 0, 0, 2, 0, 0]);
    expect(() => g.canvas({ tagName: 'DIV' })).toThrow(/canvas/);
  });
  it('is frozen and loads nothing by itself', () => {
    const w = load();
    expect(Object.isFrozen(w.CovexGfx)).toBe(true);
    expect(SRC).not.toMatch(/fetch\(|XMLHttpRequest|WebSocket|eval\(|new Function/);
  });
});

describe('cards may load only the graphics kit from Covex', () => {
  it('allows {{kit}}/gfx.js and nothing else under {{kit}}', () => {
    expect(CARD_KIT_REF).toBe('{{kit}}/gfx.js');
    expect(cardRefOk(CARD_KIT_REF)).toBe(true);
    expect(cardRefOk('{{kit}}/v1.js')).toBe(false);
    expect(cardRefOk('{{kit}}/../x.js')).toBe(false);
    expect(cardCodeProblem('<canvas id="c"></canvas><script src="{{kit}}/gfx.js"></script>')).toBe('');
    expect(cardCodeProblem('<script src="{{kit}}/v1.js"></script>')).not.toBe('');
    expect(cardCodeProblem('<script src="https://evil.example/x.js"></script>')).not.toBe('');
  });
});
