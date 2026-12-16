import { describe, it, expect } from 'vitest';
import { words, isCommand, testFromWords, runLine, HELP } from '../ideTerminal.js';

const entries = { claim: { name: 'claim', params: [{ name: 'sig', type: { kind: 'sig' } }, { name: 'n', type: { kind: 'int' } }] } };
const ctx = (over = {}) => ({
  hasPreview: true,
  files: { 'app.js': { text: 'x = 1' }, 'logo.png': { bytes: new Uint8Array(1) } },
  pages: () => [{ path: 'index.html', title: 'Home', home: true }, { path: 'rules.html', title: 'Rules', home: false }],
  openPage: () => {},
  repl: async (code, mode) => ({ ok: true, text: `${mode}:${code}` }),
  compile: async () => ({ name: 'C', size: 10, entries }),
  test: async (t) => ({ ok: true, accepted: true, text: 'The engine accepted this spend.', scriptBytes: 70, fee: 2000, t }),
  sim: () => ({ daa: '', wallet: undefined }),
  setSim: () => {},
  emit: () => {},
  ...over,
});

describe('studio terminal', () => {
  it('splits words with quotes', () => {
    expect(words('sim emit x "a b" \'c d\'')).toEqual(['sim', 'emit', 'x', 'a b', 'c d']);
  });
  it('tells commands from JavaScript', () => {
    expect(isCommand('help')).toBe(true);
    expect(isCommand('test claim sig=key:alice')).toBe(true);
    expect(isCommand('test(1)')).toBe(false);
    expect(isCommand('document.title')).toBe(false);
  });
  it('builds a test from words and refuses unknown names', () => {
    const t = testFromWords(['claim', 'sig=key:alice', 'n=3', 'input=2', 'out=1.9', 'expect=refuse'], entries);
    expect(t.entry).toBe('claim');
    expect(t.args).toEqual({ sig: 'key:alice', n: '3' });
    expect(t.input).toBe('2');
    expect(t.outputs[0].amount).toBe('1.9');
    expect(t.expect).toBe('refuse');
    expect(() => testFromWords(['nope'], entries)).toThrow(/no entry nope/);
    expect(() => testFromWords(['claim', 'zz=1'], entries)).toThrow(/no argument zz/);
  });
  it('runs JavaScript and files in the preview', async () => {
    expect(await runLine('1 + 1', ctx())).toEqual([{ kind: 'out', text: 'auto:1 + 1' }]);
    expect((await runLine('run app.js', ctx()))[0].kind).toBe('note');
    expect((await runLine('run logo.png', ctx()))[0].kind).toBe('err');
    expect((await runLine('1', ctx({ hasPreview: false })))[0].kind).toBe('err');
  });
  it('lists and opens pages, compiles, tests and simulates', async () => {
    let opened = '';
    expect((await runLine('pages', ctx()))[1].text).toContain('?page=rules');
    await runLine('open rules', ctx({ openPage: (p) => { opened = p; } }));
    expect(opened).toBe('rules.html');
    expect((await runLine('compile', ctx())).map((l) => l.text)).toEqual(['C: 10 bytes', '  claim(sig sig, int n)']);
    expect((await runLine('test claim sig=key:alice', ctx()))[0].text).toMatch(/accepted, as expected/);
    let sim = null;
    await runLine('sim daa 123', ctx({ setSim: (p) => { sim = p; } }));
    expect(sim).toEqual({ daa: '123' });
    expect((await runLine('sim daa x', ctx()))[0].kind).toBe('err');
    expect((await runLine('help', ctx())).length).toBe(HELP.length);
    expect(await runLine('clear', ctx())).toEqual([{ kind: 'clear' }]);
  });
  it('uses no dashes or bullets in its words', () => {
    for (const l of HELP) expect(l).not.toMatch(/[\u2013\u2014\u2022]/);
  });
});


describe('terminal: a mistyped command before the preview runs', () => {
  it('names the unknown command and points to help, and keeps the JavaScript note for code', async () => {
    const { runLine } = await import('../ideTerminal.js');
    const a = await runLine('nosuchcommand', { hasPreview: false });
    expect(a[0].kind).toBe('err');
    expect(a[0].text).toMatch(/no command named nosuchcommand/);
    expect(a[0].text).toMatch(/help/);
    const b = await runLine('1 + 2', { hasPreview: false });
    expect(b[0].text).toMatch(/^JavaScript runs in your preview/);
    const c = await runLine('document.title', { hasPreview: false });
    expect(c[0].text).toMatch(/^JavaScript runs in your preview/);
  });
});


describe('terminal: JavaScript keywords before the preview runs', () => {
  const mk = () => { const calls = []; return { calls, ctx: { hasPreview: false, localRepl: async (code, mode) => { calls.push([code, mode]); return { ok: true, text: 'ran ' + code }; }, files: { 'app.js': { text: 'var q = 1' }, 'logo.png': { bytes: new Uint8Array(1) } } } }; };
  it('runs lines that start with a JavaScript keyword or literal as JavaScript', async () => {
    const { calls, ctx } = mk();
    for (const line of ['typeof a', 'void 0', 'delete a', 'new Date', 'await x', 'throw err', 'function f', 'true', 'null', 'undefined', 'this', 'NaN', 'Infinity']) {
      const r = await runLine(line, ctx);
      expect(r[0].kind, line).toBe('out');
    }
    expect(calls.map((c) => c[0])).toContain('typeof a');
    expect(calls.every((c) => c[1] === 'auto')).toBe(true);
  });
  it('still names a genuinely unknown plain word or words', async () => {
    const { calls, ctx } = mk();
    for (const line of ['nosuchcommand', 'hello world', 'Typeof a', 'list files']) {
      const r = await runLine(line, ctx);
      expect(r[0].kind, line).toBe('err');
      expect(r[0].text, line).toMatch(/no command named/);
    }
    expect(calls.length).toBe(0);
  });
  it('keeps commands as commands even when they look like words', async () => {
    const { calls, ctx } = mk();
    expect((await runLine('help', ctx)).length).toBeGreaterThan(5);
    expect(await runLine('clear', ctx)).toEqual([{ kind: 'clear' }]);
    expect(calls.length).toBe(0);
  });
  it('runs a .js file locally before the preview, as a script in the same sandbox', async () => {
    const { calls, ctx } = mk();
    const r = await runLine('run app.js', ctx);
    expect(r[0].kind).toBe('note');
    expect(r[0].text).toBe('Ran app.js.');
    expect(calls).toEqual([['var q = 1', 'script']]);
    expect((await runLine('run logo.png', ctx))[0].kind).toBe('err');
    expect((await runLine('run missing.js', ctx))[0].kind).toBe('err');
  });
  it('keeps the preview message for run when there is no local runner', async () => {
    expect((await runLine('run app.js', { hasPreview: false, files: { 'app.js': { text: 'x' } } }))[0].text).toMatch(/preview/);
  });
  it('uses the preview for run once it runs', async () => {
    const calls = [];
    const ctx = { hasPreview: true, files: { 'app.js': { text: 'var q = 1' } }, repl: async (c, m) => { calls.push(['preview', m]); return { ok: true, text: '' }; }, localRepl: async (c, m) => { calls.push(['local', m]); return { ok: true, text: '' }; } };
    await runLine('run app.js', ctx);
    expect(calls).toEqual([['preview', 'script']]);
  });
});

describe("terminal: new is a command only with a file name", () => {
  it("treats new with a carried file name, or alone, as the command, and other new lines as JavaScript", () => {
    for (const line of ["new", "new app.tsx", "new app.js", "new pages/about.html", "new logo.png", "new notes.md"]) expect(isCommand(line), line).toBe(true);
    for (const line of ["new Date", "new Date()", "new Map()", "new.target", "new Foo bar"]) expect(isCommand(line), line).toBe(false);
  });
  it("runs new Date locally before the preview", async () => {
    const calls = [];
    const c = { hasPreview: false, localRepl: async (code, mode) => { calls.push([code, mode]); return { ok: true, text: "ran" }; }, extra: { new: () => [{ kind: "err", text: "command new" }] } };
    expect((await runLine("new Date", c))[0].kind).toBe("out");
    expect(calls).toEqual([["new Date", "auto"]]);
    expect((await runLine("new app.tsx", c))[0].text).toBe("command new");
  });
});

describe('terminal: new with a bare dotted name is JavaScript', () => {
  const mk = () => { const calls = []; return { calls, ctx: { hasPreview: false, localRepl: async (code, mode) => { calls.push([code, mode]); return { ok: true, text: 'ran ' + code }; }, extra: { new: ([f]) => [{ kind: 'note', text: 'command new ' + (f || '') }] } } }; };
  it('reads new Date.now and similar as JavaScript, and keeps new and new app.tsx as the file command', () => {
    for (const line of ['new Date.now', 'new Math.PI', 'new Foo.bar', 'new Promise.resolve', 'new Date.now.toString']) expect(isCommand(line), line).toBe(false);
    for (const line of ['new', 'new app.tsx', 'new app.js', 'new pages/about.html', 'new logo.png', 'new notes.md', 'new App.tsx', 'new src/main.ts']) expect(isCommand(line), line).toBe(true);
  });
  it('runs new Date.now locally before the preview', async () => {
    const { calls, ctx } = mk();
    for (const line of ['new Date.now', 'new Math.PI']) expect((await runLine(line, ctx))[0].kind, line).toBe('out');
    expect(calls.map((c) => c[0])).toEqual(['new Date.now', 'new Math.PI']);
    expect((await runLine('new', ctx))[0].text).toBe('command new ');
    expect((await runLine('new app.tsx', ctx))[0].text).toBe('command new app.tsx');
    const u = await runLine('nosuchcommand', ctx);
    expect(u[0].text).toMatch(/no command named nosuchcommand/);
  });
});

describe('terminal: new with a name whose last part is also a file type', () => {
  it('reads built in or capitalised objects and lines ending in ; as JavaScript', () => {
    for (const line of ['new Array.map', 'new Intl.data', 'new Foo.map', 'new Buffer.bin', 'new x.map;', 'new x.data ;', 'new app.tsx;']) expect(isCommand(line), line).toBe(false);
    for (const line of ['new x.map', 'new x.data', 'new maps/world.map', 'new assets/level.bin', 'new App.tsx', 'new About.html']) expect(isCommand(line), line).toBe(true);
  });
});
