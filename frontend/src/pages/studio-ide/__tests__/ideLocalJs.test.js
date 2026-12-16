import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { runLine } from '../ideTerminal.js';
import { runLocalJs, stopLocalJs, LOCAL_SRC } from '../ideLocalJs.js';

describe('terminal: plain JavaScript before the preview runs', () => {
  it('runs JavaScript through the local runner and shows its value or error', async () => {
    const calls = [];
    const localRepl = async (code, mode) => { calls.push([code, mode]); return code === 'bad(' ? { ok: false, text: 'SyntaxError: unexpected end' } : { ok: true, text: '3' }; };
    expect(await runLine('1 + 2', { hasPreview: false, localRepl })).toEqual([{ kind: 'out', text: '3' }]);
    expect((await runLine('bad(', { hasPreview: false, localRepl }))[0]).toEqual({ kind: 'err', text: 'SyntaxError: unexpected end' });
    expect((await runLine('document.title', { hasPreview: false, localRepl }))[0].kind).toBe('out');
    expect(calls.map((c) => c[0])).toEqual(['1 + 2', 'bad(', 'document.title']);
  });
  it('still names a mistyped command instead of running it as JavaScript', async () => {
    let ran = false;
    const localRepl = async () => { ran = true; return { ok: true, text: '' }; };
    const a = await runLine('nosuchcommand', { hasPreview: false, localRepl });
    expect(a[0].kind).toBe('err');
    expect(a[0].text).toMatch(/no command named nosuchcommand/);
    expect(a[0].text).toMatch(/help/);
    expect(ran).toBe(false);
  });
  it('keeps commands as commands and uses the preview once it runs', async () => {
    let local = 0; let preview = 0;
    const localRepl = async () => { local += 1; return { ok: true, text: 'local' }; };
    const repl = async () => { preview += 1; return { ok: true, text: 'preview' }; };
    expect(await runLine('clear', { hasPreview: false, localRepl })).toEqual([{ kind: 'clear' }]);
    expect((await runLine('help', { hasPreview: false, localRepl })).length).toBeGreaterThan(5);
    expect((await runLine('1 + 2', { hasPreview: true, localRepl, repl }))[0].text).toBe('preview');
    expect(local).toBe(0);
    expect(preview).toBe(1);
  });
  it('keeps the old note when no local runner is given', async () => {
    expect((await runLine('1 + 2', { hasPreview: false }))[0].text).toMatch(/^JavaScript runs in your preview/);
  });
});

// A small stand in for the page, since these tests run without a DOM.
function fakeDom() {
  const frames = [];
  const listeners = [];
  const makeFrame = () => {
    const attrs = {};
    const f = {
      attrs, isConnected: false, style: {}, contentWindow: { sent: [], postMessage(m) { this.sent.push(m); } },
      setAttribute(k, v) { attrs[k] = String(v); }, getAttribute(k) { return attrs[k] ?? null; },
      remove() { f.isConnected = false; const i = frames.indexOf(f); if (i >= 0) frames.splice(i, 1); },
    };
    return f;
  };
  globalThis.document = {
    createElement: () => makeFrame(),
    body: { appendChild(f) { f.isConnected = true; frames.push(f); } },
  };
  globalThis.window = { addEventListener(type, fn) { if (type === 'message') listeners.push(fn); } };
  return {
    frames,
    deliver(data, source) { for (const fn of listeners) fn({ data, source: source === undefined ? frames[frames.length - 1]?.contentWindow : source }); },
  };
}

describe('local JavaScript frame', () => {
  let dom;
  const saved = {};
  beforeEach(() => { saved.document = globalThis.document; saved.window = globalThis.window; dom = fakeDom(); });
  afterEach(() => { stopLocalJs(); vi.useRealTimers(); globalThis.document = saved.document; globalThis.window = saved.window; });

  it('makes one hidden frame sandboxed without same origin access', async () => {
    const p = runLocalJs('1 + 2');
    expect(dom.frames.length).toBe(1);
    expect(dom.frames[0].getAttribute('sandbox')).toBe('allow-scripts');
    expect(dom.frames[0].getAttribute('sandbox')).not.toMatch(/allow-same-origin/);
    runLocalJs('2 + 2');
    expect(dom.frames.length).toBe(1);
    expect(LOCAL_SRC).toBe('/site-sdk/studio-js.html');
    stopLocalJs();
    await Promise.all([p]);
  });
  it('sends the line to its frame and resolves with the answer from that frame only', async () => {
    const p = runLocalJs('1 + 2');
    const f = dom.frames[0];
    dom.deliver({ cvxLocal: 1, localReady: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(f.contentWindow.sent.length).toBe(1);
    expect(f.contentWindow.sent[0].code).toBe('1 + 2');
    const id = f.contentWindow.sent[0].id;
    dom.deliver({ cvxLocal: 1, localOut: id, ok: true, text: 'from elsewhere' }, {});
    dom.deliver({ cvxLocal: 1, localOut: id, ok: true, text: '3' });
    expect(await p).toEqual({ ok: true, text: '3' });
  });
  it('stops a line that never answers and starts a fresh frame next time', async () => {
    vi.useFakeTimers();
    const p = runLocalJs('new Promise(() => {})');
    const first = dom.frames[0];
    await vi.advanceTimersByTimeAsync(11000);
    const r = await p;
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/Stopped after 10 seconds/);
    expect(first.isConnected).toBe(false);
    const q = runLocalJs('1');
    expect(dom.frames.length).toBe(1);
    expect(dom.frames[0]).not.toBe(first);
    stopLocalJs();
    await q;
  });
});
