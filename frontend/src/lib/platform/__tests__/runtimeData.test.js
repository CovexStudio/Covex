// Runtime stream, owner t307u and t308u: live data sources, chain feeds, bindings, time, QR,
// dialogs, sound and languages. Pure checks; browser runs are in gap-fixes/runtime/pw.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readDataConfig, writeDataConfig, pathProblem, pickPath, urlProblem, createDataHub, dataHandlers, DATA_NAME, kasOf, DATA_NOTE } from '../siteData.js';
import { METHODS } from '../bridge.js';
import { parseCoverValues, customCoverValues, sampleCoverValues, coverUsesData, dataCoverValue } from '../movingCover.js';
import { fillCardTokens, cardData, cardUsesData } from '../cardFrame.js';
import { leafPaths, bindingHtml } from '../../../pages/studio-ide/IdeData.jsx';

describe('data sources config', () => {
  it('reads sources the way the server does', () => {
    const { sources, problems } = readDataConfig('{"sources":[{"name":"price","url":"https://api.example.org/p","every":30,"fields":{"usd":"data.usd","first":"items[0].v"}},{"name":"w","url":"https://w.example.org/"}]}');
    expect(problems).toEqual([]);
    expect(sources[0]).toEqual({ name: 'price', url: 'https://api.example.org/p', every: 30, fields: { usd: 'data.usd', first: 'items[0].v' } });
    expect(sources[1]).toMatchObject({ every: 60, fields: { value: '' } });
    expect(readDataConfig(writeDataConfig(sources)).sources).toEqual(sources);
  });
  it('refuses what the server refuses', () => {
    for (const bad of [
      '{"sources":[{"name":"chainx","url":"https://a.example.org/"}]}', '{"sources":[{"name":"a","url":"http://a.example.org/"}]}',
      '{"sources":[{"name":"a","url":"https://a.example.org/","every":5}]}', '{"sources":[{"name":"a","url":"https://localhost/"}]}',
      '{"sources":[{"name":"a","url":"https://10.0.0.1/"}]}', '{"sources":[{"name":"a","url":"https://covex.studio/api/x"}]}',
      '{"sources":[{"name":"a","url":"https://a.example.org/","fields":{"x":"a..b"}}]}', 'nope',
    ]) expect(readDataConfig(bad).problems.length, bad).toBeGreaterThan(0);
    expect(urlProblem('https://u:p@x.example.org/')).toMatch(/no user name/);
    expect(urlProblem('https://x.example.org:8443/')).toMatch(/port/);
  });
  it('reads JSON paths', () => {
    const doc = { data: { usd: 0.1, list: [{ v: 3 }], 'a.b': 7 } };
    expect(pathProblem('data.list[0].v')).toBe('');
    expect(pathProblem('data..x')).not.toBe('');
    expect(pickPath(doc, 'data.usd')).toBe(0.1);
    expect(pickPath(doc, '$.data.list[0].v')).toBe(3);
    expect(pickPath(doc, 'data["a.b"]')).toBe(7);
    expect(pickPath(doc, 'data.none')).toBe(undefined);
    expect(leafPaths(doc).map((l) => l.path)).toEqual(['data.usd', 'data.list[0].v', 'data["a.b"]']);
  });
  it('says data is information only', () => {
    expect(DATA_NOTE).toMatch(/never settles the covenant/);
  });
});

describe('data hub on the page', () => {
  const ID = 'a'.repeat(64);
  it('reads a creator source through the Covex server and refreshes while watched', async () => {
    const urls = [];
    const emitted = [];
    const timers = [];
    const hub = createDataHub({ eventId: ID, emit: (n, v) => emitted.push([n, v.fields?.usd]), fetchJson: async (u) => { urls.push(u); return { ok: true, fields: { usd: urls.length }, at: 1, stale: false, every: 30 }; }, setTimer: (f, ms) => { timers.push([f, ms]); return timers.length; }, clearTimer: () => {} });
    expect(await hub.get('price.usd')).toBe(1);
    expect(urls[0]).toBe(`/api/site-data/${ID}/price`);
    await hub.watch('price');
    expect(timers[0][1]).toBe(30000);
    await timers[0][0]();
    expect(emitted.map((e) => e[1])).toEqual([2, 3]);
    hub.unwatch('price');
    hub.stop();
  });
  it('uses the test fetch for the Studio preview, at most once a minute', async () => {
    const urls = [];
    const timers = [];
    const hub = createDataHub({ preview: () => '{"sources":[{"name":"p","url":"https://api.example.org/x","every":10,"fields":{"usd":"a.b"}}]}', fetchJson: async (u) => { urls.push(u); return { ok: true, fields: { usd: 5 }, at: 1 }; }, setTimer: (f, ms) => { timers.push(ms); return 1; } });
    await hub.watch('p.usd');
    expect(urls[0]).toMatch(/^\/api\/site-data-test\?url=https%3A%2F%2Fapi\.example\.org%2Fx&fields=usd%3Da\.b$/);
    expect(timers[0]).toBe(60000);
    expect((await hub.list()).sources).toEqual([{ name: 'p', every: 10, fields: ['usd'] }]);
  });
  it('gives chain feeds from the live tip and coin updates', async () => {
    const emitted = [];
    const hub = createDataHub({ eventId: ID, emit: (n, v) => emitted.push([n, v]), readCoins: async () => [{ covenant_id: 'c1', txid: 't', index: 0, value: '150000000', unspent: true }] });
    expect(await hub.get('chain.locked')).toEqual({ sompi: '150000000', kas: '1.5' });
    await hub.watch('chain.activity');
    hub.onTip({ daa: '1000', at: 0 });
    hub.onTip({ daa: '1100', at: 10000 });
    expect((await hub.get('chain.daa')).bps).toBe(10);
    hub.onCoin({ covenant_id: 'c2', txid: 't2', index: 0, value: '50000000', unspent: true });
    await new Promise((r) => setTimeout(r, 5));
    expect((await hub.get('chain.locked')).kas).toBe('2');
    const act = emitted.filter(([n]) => n === 'chain.activity').pop()[1];
    expect(act.items[0]).toMatchObject({ kind: 'coin', covenant_id: 'c2', daa: '1100' });
    await expect(hub.get('chain.nothing')).rejects.toThrow();
    await expect(hub.get('../etc')).rejects.toThrow();
  });
  it('reads any address balance', async () => {
    const hub = createDataHub({ readBalance: async () => 123456789n });
    expect(await hub.get('chain.balance:kaspa:qr0lr4ml9fn3chekrqmjdkergxl93l4wrk3dankcgvjq776s9wn9jkdskewva')).toMatchObject({ kas: '1.23456789' });
    expect(kasOf(100000000n)).toBe('1');
  });
  it('has bridge methods with their own checks', () => {
    for (const m of ['data.get', 'data.watch', 'data.unwatch', 'data.list', 'ui.qr', 'ui.modal', 'ui.haptic']) expect(METHODS[m]).toBeTypeOf('function');
    expect(METHODS['data.get']({ name: 'price.usd' })).toBe('');
    expect(METHODS['data.get']({ name: 'chain.locked' })).toBe('');
    expect(METHODS['data.get']({ name: 'https://x' })).not.toBe('');
    expect(METHODS['ui.qr']({ text: 'kaspa:q', size: 192 })).toBe('');
    expect(METHODS['ui.qr']({ text: 'x'.repeat(601) })).not.toBe('');
    expect(METHODS['ui.modal']({ text: 'Sure?', ok: 'Yes', cancel: 'No' })).toBe('');
    expect(METHODS['ui.modal']({ text: 'x'.repeat(1001) })).not.toBe('');
    expect(METHODS['ui.haptic']({ pattern: [20, 40] })).toBe('');
    expect(METHODS['ui.haptic']({ pattern: [5000] })).not.toBe('');
    expect(DATA_NAME.test('chain.balance:kaspa:qr0lr4ml9fn3chekrqmjdkergxl93l4wrk3dankcgvjq776s9wn9jkdskewva')).toBe(true);
    const h = dataHandlers({ get: async () => 1, watch: async () => 2, unwatch: () => true, list: async () => ({}) });
    expect(Object.keys(h).sort()).toEqual(['data.get', 'data.list', 'data.unwatch', 'data.watch']);
  });
});

describe('covers and cards show data', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><metadata>{"covex_values":{"usd":{"from":"data:price.usd","format":"number","decimals":2,"prefix":"$","fallback":"..."}}}</metadata><text>{{usd}}</text></svg>';
  it('reads a data field in an SVG cover with format and fallback', () => {
    expect(parseCoverValues(svg).problem).toBe('');
    expect(coverUsesData(svg)).toBe(true);
    expect(customCoverValues(svg, { data: { price: { fields: { usd: 0.12345 }, stale: false } } })).toEqual({ usd: '$0.12' });
    expect(customCoverValues(svg, { data: { price: { fields: { usd: 0.1 }, stale: true } } })).toEqual({ usd: '...' });
    expect(customCoverValues(svg, {})).toEqual({ usd: '...' });
    expect(sampleCoverValues(svg)).toEqual({ usd: '$12.35' });
    expect(dataCoverValue({ format: 'kas' }, { fields: { v: '150000000' } }, 'v')).toBe('1.5 KAS');
    expect(parseCoverValues(svg.replace('data:price.usd', 'data:../x')).problem).not.toBe('');
  });
  it('fills {{data.source.field}} in a code card and hands d.data to it', () => {
    const d = cardData({ project: { id: 'b'.repeat(64) }, instances: [], data: { price: { fields: { usd: 0.1 }, stale: false } } });
    expect(d.data.price.fields.usd).toBe(0.1);
    expect(fillCardTokens('<b>{{data.price.usd}}</b><i>{{data.none.x}}</i><s>{{data.price.<x>}}</s>', { data: d.data })).toBe('<b>0.1</b><i></i><s>{{data.price.<x>}}</s>');
    expect(fillCardTokens('{{data.p.v}}', { data: { p: { fields: { v: '<script>' } } } })).toBe('&lt;script&gt;');
    expect(cardUsesData('covexCard.on(function (d) { d.data.price })')).toBe(true);
    expect(cardUsesData('<b>{{locked}}</b>')).toBe(false);
  });
});

describe('Studio Data panel helpers', () => {
  it('writes bindings as plain HTML', () => {
    expect(bindingHtml({ name: 'price.usd', format: 'number', decimals: '2', prefix: '$', suffix: '', fallback: 'Updating', rate: '' })).toBe('<span data-covex-value="price.usd" data-format="number" data-decimals="2" data-prefix="$" data-fallback="Updating"></span>');
    expect(bindingHtml({ name: 'chain.locked.kas', format: 'number', decimals: '', rate: 'price.usd', prefix: '"x' })).toContain('data-prefix="&quot;x"');
  });
});

describe('site kit data, bindings and languages', () => {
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
  it('gets a field and follows updates pushed by the page', async () => {
    const calls = [];
    const win = boot({ 'data.get': async ({ name }) => ({ value: { fields: { usd: 0.5 }, stale: false, name } }), 'data.watch': async () => ({ value: { fields: { usd: 1 } } }), 'data.unwatch': async () => true }, calls);
    expect(await win.Covex.data.get('price.usd')).toBe(0.5);
    expect(calls.find((c) => c.method === 'data.get').params).toEqual({ name: 'price' });
    const seen = [];
    const stop = win.Covex.data.subscribe('price.usd', (v) => seen.push(v));
    await new Promise((r) => setTimeout(r, 5));
    win.emit('data', { name: 'price', value: { fields: { usd: 2 } } });
    stop();
    await new Promise((r) => setTimeout(r, 5));
    win.emit('data', { name: 'price', value: { fields: { usd: 3 } } });
    expect(seen).toEqual([1, 2]);
    expect(calls.some((c) => c.method === 'data.unwatch')).toBe(true);
    expect(win.Covex.data.note).toMatch(/never settles/);
  });
  it('reads chain feed fields by name', async () => {
    const win = boot({ 'data.get': async ({ name }) => ({ value: name === 'chain.locked' ? { kas: '2.5', sompi: '250000000' } : null }) }, []);
    expect(await win.Covex.data.get('chain.locked.kas')).toBe('2.5');
  });
  it('formats numbers, KAS and spans', () => {
    const win = boot({}, []);
    expect(win.Covex.format.value(0.12345, { format: 'number', decimals: 2, prefix: '$', lang: 'en-US' })).toBe('$0.12');
    expect(win.Covex.format.value('150000000', { format: 'kas', decimals: 1, lang: 'en-US' })).toBe('1.5');
    expect(win.Covex.format.value('150000000', { format: 'kas', rate: 0.1, decimals: 3, lang: 'en-US' })).toBe('0.150');
    expect(win.Covex.format.value(null, {})).toBe(null);
    expect(win.Covex.format.value(1796900000000, { format: 'utc' })).toMatch(/UTC$/);
    expect(win.Covex.format.span(3725)).toBe('1 h 2 min');
  });
  it('asks the page for QR codes, dialogs and haptics', async () => {
    const calls = [];
    const win = boot({ 'ui.qr': async () => ({ svg: '<svg></svg>' }), 'ui.modal': async (p) => ({ ok: p.ok === 'Yes' }), 'ui.haptic': async () => true }, calls);
    expect(await win.Covex.ui.qr('kaspa:q')).toBe('<svg></svg>');
    expect(await win.Covex.ui.confirm({ text: 'Sure?', ok: 'Yes' })).toBe(true);
    await win.Covex.ui.haptic([20, 5000]);
    expect(calls.find((c) => c.method === 'ui.haptic').params).toEqual({ pattern: [20, 1000] });
  });
  it('picks texts in the visitor language', () => {
    const win = boot({}, []);
    const l = win.Covex.i18n.use({ en: { hi: 'Hello {name}' }, xx: { hi: 'Hej {name}' } }, 'xx');
    expect(l).toBe('xx');
    expect(win.Covex.i18n.t('hi', { name: 'Ana' })).toBe('Hej Ana');
    expect(win.Covex.i18n.t('missing')).toBe('missing');
  });
});
