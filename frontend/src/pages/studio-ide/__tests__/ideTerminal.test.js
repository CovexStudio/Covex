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
