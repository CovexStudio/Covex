// Runtime stream (gap audit 2026-12-10): site sandbox G3, file types G4, code cards G5, live
// updates G11 and caps G12. Pure checks; the browser runs are in gap-fixes/runtime/pw.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LIMITS, SITE_FILE_TYPES, fileLimit, magicProblem, checkBundle, hasInlineScript, importMapOk, inertScriptType, withoutOutsideLinks } from '../bundle.js';
import { METHODS, parseRequest, outsideUrl, messageSize, FRAME_ALLOW } from '../bridge.js';
import { siteStorageHandlers, memoryBackend, siteValueProblem, siteKeyProblem } from '../siteStorage.js';
import { parseLive, coinDiff, startLive, LIVE_MAX_BYTES } from '../siteLive.js';
import { cardCodeProblem, cardRefOk, CARD_CODE_MAX } from '../cardStyle.js';
import { CARD_TOKENS, cardTokenValues, siteFolder, inlineSiteFiles, fillCardTokens } from '../cardFrame.js';

const enc = (s) => new TextEncoder().encode(s);
const bytes = (...a) => new Uint8Array(a);

describe('G4 site files', () => {
  it('takes the web file types of heavy sites', () => {
    for (const t of ['wasm', 'glb', 'gltf', 'bin', 'avif', 'woff', 'woff2', 'ttf', 'otf', 'm4a', 'ogg', 'opus', 'flac', 'csv', 'json', 'glsl', 'vert', 'frag', 'wgsl', 'ktx2', 'webmanifest']) expect(SITE_FILE_TYPES).toContain(t);
    for (const t of ['exe', 'php', 'sh', 'html5', 'svgz']) expect(SITE_FILE_TYPES).not.toContain(t);
  });
  // 2026-12-24 storage upgrade: same numbers as platform.rs (16 MB code, 100 MB media, 250 MB video, 500 MB a site).
  it('limits by kind: 16 MB code, 100 MB media, 250 MB video, 500 MB and 1000 files a site', () => {
    expect(LIMITS).toMatchObject({ total: 500_000_000, file: 16 * 1048576, media: 100 * 1048576, video: 250 * 1048576, files: 1000 });
    expect(fileLimit('a.js')).toBe(LIMITS.file);
    expect(fileLimit('m/x.glb')).toBe(LIMITS.media);
    expect(fileLimit('s/x.m4a')).toBe(LIMITS.media);
    expect(fileLimit('v.mp4')).toBe(LIMITS.video);
  });
  it('checks that binary files are what their names say', () => {
    expect(magicProblem('a.wasm', bytes(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0))).toBe('');
    expect(magicProblem('a.wasm', enc('<script>'))).not.toBe('');
    expect(magicProblem('a.glb', enc('glTF\u0002\u0000\u0000\u0000'))).toBe('');
    expect(magicProblem('a.glb', enc('<html>'))).not.toBe('');
    expect(magicProblem('a.woff2', enc('wOF2abcd'))).toBe('');
    expect(magicProblem('a.ogg', enc('OggS\u0000\u0002'))).toBe('');
    expect(magicProblem('a.ogg', enc('RIFF'))).not.toBe('');
  });
  it('lets shaders, JSON and import maps of local files stay in a page, and nothing else inline', () => {
    expect(inertScriptType('x-shader/x-fragment')).toBe(true);
    expect(inertScriptType('application/json')).toBe(true);
    expect(inertScriptType('module')).toBe(false);
    expect(importMapOk('{"imports":{"three":"./lib/three.module.js"}}')).toBe(true);
    expect(importMapOk('{"imports":{"three":"https://cdn.example/three.js"}}')).toBe(false);
    expect(importMapOk('{"imports":{"three":"//cdn.example/three.js"}}')).toBe(false);
    expect(importMapOk('{"imports":{"x":"../../other/x.js"}}')).toBe(false);
    expect(hasInlineScript('<script type="x-shader/x-vertex">void main(){}</script>')).toBe(false);
    expect(hasInlineScript('<script type="importmap">{"imports":{"three":"./three.js"}}</script>')).toBe(false);
    expect(hasInlineScript('<script>alert(1)</script>')).toBe(true);
    expect(hasInlineScript('<script type="module">import "x"</script>')).toBe(true);
  });
  it('explains that import maps do not run (the edge policy has no inline scripts) and relative imports do', () => {
    const r = checkBundle({ 'index.html': enc('<script type="importmap">{"imports":{"three":"./lib/three.module.js"}}</script><script type="module" src="m.js"></script>'), 'm.js': enc("import * as T from './lib/three.module.js';"), 'lib/three.module.js': enc('export const x=1;') }, 'index.html');
    expect(r.join(' ')).toMatch(/import maps do not run/);
    expect(checkBundle({ 'index.html': enc('<script type="module" src="m.js"></script>'), 'm.js': enc("import * as T from './lib/three.module.js';"), 'lib/three.module.js': enc('export const x=1;') }, 'index.html')).toEqual([]);
  });
  it('lets plain links go out but keeps every source inside the bundle', () => {
    const ok = checkBundle({ 'index.html': enc('<a href="https://example.org">site</a><a href="mailto:a@b.co">mail</a><img src="i.png">'), 'i.png': bytes(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10) }, 'index.html');
    expect(ok).toEqual([]);
    expect(withoutOutsideLinks('<a href="https://x">')).not.toMatch(/href=/);
    for (const bad of ['<script src="https://cdn.x/a.js"></script>', '<img src="//x.org/i.png">', '<link href="https://x/s.css" rel="stylesheet">', '<iframe src="https://x"></iframe>', '<video poster="http://x/p.png"></video>']) {
      expect(checkBundle({ 'index.html': enc(bad) }, 'index.html').join(' ')).toMatch(/inside the bundle/);
    }
  });
  it('still refuses inline handlers and inline code', () => {
    expect(checkBundle({ 'index.html': enc('<button onclick="x()">') }, 'index.html').join(' ')).toMatch(/addEventListener/);
    expect(checkBundle({ 'index.html': enc('<script>steal()</script>') }, 'index.html').join(' ')).toMatch(/script src/);
  });
});

describe('G3 sandbox through the bridge', () => {
  it('never lets the frame have the Covex origin', () => {
    const page = readFileSync(join(process.cwd(), 'src/sites/CreatorEventPage.jsx'), 'utf8');
    const ide = readFileSync(join(process.cwd(), 'src/pages/studio-ide/StudioIDE.jsx'), 'utf8');
    for (const src of [page, ide]) {
      expect(src).not.toMatch(/allow-same-origin/);
      expect(src).not.toMatch(/allow-popups/);
      expect(src).not.toMatch(/allow-top-navigation/);
      expect(src).not.toMatch(/allow-modals/);
    }
    expect(FRAME_ALLOW).toBe('fullscreen *; autoplay *; gamepad *');
    expect(FRAME_ALLOW).not.toMatch(/camera|microphone|geolocation|payment|usb|clipboard|publickey/);
  });
  it('opens only http, https and mailto addresses, never scripts, files or logins', () => {
    expect(outsideUrl('https://example.org/a?b=1')).toBe('https://example.org/a?b=1');
    expect(outsideUrl('mailto:hello@example.org')).toBe('mailto:hello@example.org');
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'blob:https://covex.studio/x', 'https://user:pw@example.org', 'ftp://x', `https://x.org/${'a'.repeat(2001)}`, 'vbscript:x', 'mailto:']) expect(outsideUrl(bad)).toBe('');
    expect(METHODS['ui.open']({ url: 'javascript:alert(1)' })).not.toBe('');
  });
  it('has storage methods with their own checks and no method that reaches the wallet keys', () => {
    for (const m of ['storage.get', 'storage.set', 'storage.delete', 'storage.keys', 'storage.clear', 'storage.text', 'storage.estimate', 'live.state', 'ui.open']) expect(METHODS[m]).toBeTypeOf('function');
    for (const m of Object.keys(METHODS)) expect(m).not.toMatch(/key\.export|mnemonic|seed|private|cookie|eval/i);
    expect(METHODS['storage.set']({ key: '', value: 1 })).not.toBe('');
    expect(METHODS['storage.set']({ key: 'k', value: () => 1 })).not.toBe('');
    expect(siteKeyProblem('a'.repeat(201))).not.toBe('');
    expect(siteValueProblem('x'.repeat(5 * 1048576))).not.toBe('');
    expect(siteValueProblem(new Uint8Array(8 * 1048576))).toBe('');
  });
  it('takes 8 MB of bytes for storage.set but not for other methods', () => {
    const big = { cvx: 1, id: 'a', method: 'storage.set', params: { key: 'level', value: new Uint8Array(6 * 1048576) } };
    expect(parseRequest(big).ok).toBe(true);
    expect(parseRequest({ ...big, method: 'ui.toast', params: { text: 'x'.repeat(300000) } }).ok).toBe(false);
    expect(messageSize({ a: new Uint8Array(10) })).toBeLessThan(40);
  });
  it('keeps each event and the Studio preview in its own storage space', async () => {
    const backend = memoryBackend();
    const a = siteStorageHandlers({ projectId: 'AAAA', scope: 'live', backend });
    const b = siteStorageHandlers({ projectId: 'bbbb', scope: 'live', backend });
    const pa = siteStorageHandlers({ projectId: 'aaaa', scope: 'preview', backend });
    await a['storage.set']({ key: 'score', value: 7 });
    await a['storage.set']({ key: 'ls:theme', value: 'dark' });
    await a['storage.set']({ key: 'blob', value: new Uint8Array([1, 2, 3]) });
    expect(await a['storage.get']({ key: 'score' })).toEqual({ found: true, value: 7 });
    expect(await b['storage.get']({ key: 'score' })).toEqual({ found: false, value: null });
    expect(await pa['storage.get']({ key: 'score' })).toEqual({ found: false, value: null });
    expect((await a['storage.get']({ key: 'blob' })).value).toEqual(new Uint8Array([1, 2, 3]));
    expect((await a['storage.keys']()).sort()).toEqual(['blob', 'ls:theme', 'score']);
    expect(await a['storage.text']()).toEqual({ theme: 'dark' });
    expect((await a['storage.estimate']()).keys).toBe(3);
    await a['storage.clear']();
    expect(await a['storage.keys']()).toEqual([]);
    expect(await b['storage.keys']()).toEqual([]);
  });
  it('refuses more than 50 MB for one event', async () => {
    const s = siteStorageHandlers({ projectId: 'c', backend: memoryBackend() });
    for (let i = 0; i < 6; i += 1) await s['storage.set']({ key: `k${i}`, value: new Uint8Array(8 * 1048576) });
    await expect(s['storage.set']({ key: 'k9', value: new Uint8Array(8 * 1048576) })).rejects.toThrow(/50 MB/);
  });
});

describe('G11 live updates', () => {
  it('forwards any well named type and drops hello, junk and big messages', () => {
    expect(parseLive('{"type":"tip","data":{"daa":"5"}}')).toEqual({ type: 'tip', data: { daa: '5' } });
    expect(parseLive('{"type":"chat.message","data":{"n":1}}')).toEqual({ type: 'chat.message', data: { n: 1 } });
    expect(parseLive('{"type":"hello","data":{}}')).toBe(null);
    expect(parseLive('{"type":"<b>","data":1}')).toBe(null);
    expect(parseLive('not json')).toBe(null);
    expect(parseLive(JSON.stringify({ type: 'x', data: 'a'.repeat(LIVE_MAX_BYTES) }))).toBe(null);
  });
  it('reports new, moved and spent coins', () => {
    const a = { covenant_id: 'c1', txid: 't1', index: 0, value: '5', state_hex: 'aa' };
    const b = { covenant_id: 'c2', txid: 't2', index: 0, value: '9', state_hex: '' };
    const ev = coinDiff([a, b], [{ ...a, txid: 't3', value: '6' }, { covenant_id: 'c4', txid: 't4', index: 1, value: '1' }]);
    expect(ev.map((e) => `${e.covenant_id}:${e.unspent}`).sort()).toEqual(['c1:true', 'c2:false', 'c4:true']);
  });
  it('uses the socket, falls back to the page reads while it is down, and stops cleanly', async () => {
    const sent = [];
    let sock = null;
    class WS { constructor(u) { this.url = u; sock = this; } close() { this.onclose?.(); } }
    const timers = [];
    const stop = startLive({ url: 'wss://covex.studio/api/ws/site/x', send: (t, d) => sent.push([t, d]), readTip: async () => ({ daa: 9, at: 1 }), readCoins: async () => [], WS, setTimer: (f) => { timers.push(f); return timers.length; }, clearTimer: () => {} });
    expect(sock.url).toBe('wss://covex.studio/api/ws/site/x');
    sock.onopen();
    sock.onmessage({ data: '{"type":"tip","data":{"daa":"10","at":2}}' });
    sock.onmessage({ data: '{"type":"chat.message","data":{"text":"hi"}}' });
    sock.close();
    await new Promise((r) => setTimeout(r, 5));
    stop();
    const types = sent.map(([t, d]) => (t === 'live' ? `live:${d.state}` : t));
    expect(types).toEqual(['live:open', 'tip', 'chat.message', 'live:polling', 'tip', 'live:closed']);
  });
});

describe('G5 code cards with libraries', () => {
  it('allows library words and {{site}} files, and 512 KB', () => {
    expect(CARD_CODE_MAX).toBe(512 * 1024);
    const lib = '<canvas id=c></canvas><script>var u="https://threejs.org";fetch;new XMLHttpRequest;</script><script type="module" src="{{site}}/cover/main.js"></script><img src="{{site}}/still.webp"><style>@font-face{src:url({{site}}/f.woff2)}</style>';
    expect(cardCodeProblem(lib)).toBe('');
    expect(cardCodeProblem(`<script>${'x'.repeat(400 * 1024)}</script>`)).toBe('');
  });
  it('refuses outside sources, traversal, frames, forms and moving the page', () => {
    for (const bad of ['<script src="https://cdn.x/three.js"></script>', '<img src="https://x/a.png">', '<img src="{{site}}/../../other/a.png">', '<img src="/api/platform/x">', '<style>body{background:url(https://x/a.png)}</style>', '<iframe src="{{site}}/a.html"></iframe>', '<form></form>', '<script>top.location="x"</script>', '<a href="javascript:x">', '<style>@import "https://x/a.css";</style>']) expect(cardCodeProblem(bad)).not.toBe('');
    expect(cardRefOk('{{site}}/a//b')).toBe(false);
    expect(cardRefOk('data:image/png;base64,AA')).toBe(true);
    expect(cardRefOk('data:text/html,x')).toBe(false);
  });
  it('fills {{site}} with the live site folder only after review', () => {
    expect(CARD_TOKENS).toContain('site');
    const id = 'a'.repeat(64);
    expect(siteFolder({ id, ui: { review: 'passed', version: 3 } })).toBe(`/api/site-bundle/${id}/3`);
    expect(siteFolder({ id, ui: { review: 'pending', version: 3 } })).toBe('');
    expect(siteFolder({ id: '../x', ui: { review: 'passed', version: 3 } })).toBe('');
    const html = fillCardTokens('<script type="module" src="{{site}}/m.js"></script>', cardTokenValues({ locked: '1', counts: { open: 0, live: 0, done: 0 }, coins: 0, event: { name: 'n', line: '' }, tier: 'Free', site: `/api/site-bundle/${id}/3` }));
    expect(html).toContain(`src="/api/site-bundle/${id}/3/m.js"`);
  });
  it('puts classic scripts, styles and images inside the card for the Studio preview', () => {
    const { html, modules } = inlineSiteFiles('<script src="{{site}}/lib/pixi.js"></script><script type="module" src="{{site}}/m.js"></script><link rel="stylesheet" href="{{site}}/c.css"><img src="{{site}}/s.png">', { 'lib/pixi.js': { text: 'var P=1;"</script>"' }, 'c.css': { text: 'b{}' }, 's.png': { bytes: [1, 2] } });
    expect(html).toContain('<script>var P=1;"<\\/script>"</script>');
    expect(html).toContain('<style>b{}</style>');
    expect(html).toContain('src="data:image/png;base64,AQI="');
    expect(modules).toEqual(['m.js']);
  });
});

describe('G12 caps', () => {
  it('lets a project declare 64 steps', () => {
    const src = readFileSync(join(process.cwd(), 'src/lib/platform/workbench.js'), 'utf8');
    expect(src).toContain('at most 64 steps');
  });
});

describe('site kit runtime additions', () => {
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
  it('hands live updates to Covex.live.on by type and to * listeners', () => {
    const win = boot({}, []);
    const tips = [];
    const all = [];
    const off = win.Covex.live.on('tip', (d) => tips.push(d.daa));
    win.Covex.live.on('*', (t) => all.push(t));
    win.emit('tip', { daa: '1' });
    win.emit('chat.message', { text: 'x' });
    off();
    win.emit('tip', { daa: '2' });
    expect(tips).toEqual(['1']);
    expect(all).toEqual(['tip', 'chat.message', 'tip']);
  });
  it('reads and writes Covex.storage through the page', async () => {
    const calls = [];
    const kept = new Map();
    const win = boot({
      'storage.set': async ({ key, value }) => { kept.set(key, value); return true; },
      'storage.get': async ({ key }) => (kept.has(key) ? { found: true, value: kept.get(key) } : { found: false, value: null }),
    }, calls);
    await win.Covex.storage.set('best', 42);
    expect(await win.Covex.storage.get('best')).toBe(42);
    expect(await win.Covex.storage.get('none')).toBe(null);
    expect(win.Covex.ui.open).toBeTypeOf('function');
    expect(win.Covex.ui.fullscreen).toBeTypeOf('function');
    expect(win.Covex.assets.url).toBeTypeOf('function');
  });
});
