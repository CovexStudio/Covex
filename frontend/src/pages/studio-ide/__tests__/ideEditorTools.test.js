import { describe, it, expect } from 'vitest';
import { EditorState } from '@codemirror/state';
import { javascript } from '@codemirror/lang-javascript';
import { css } from '@codemirror/lang-css';
import { json } from '@codemirror/lang-json';
import { html } from '@codemirror/lang-html';
import { markdown } from '@codemirror/lang-markdown';
import { syntaxProblems, formatState } from '../ideLint.js';
import { compareLayout, COMPARE } from '../IdeCompare.jsx';

const st = (doc, lang) => EditorState.create({ doc, extensions: [lang] });

describe('inline errors', () => {
  it('finds nothing in good code', () => {
    expect(syntaxProblems(st('const a = 1;\nfunction f(x) { return x * 2; }\n', javascript()), 'app.js')).toEqual([]);
    expect(syntaxProblems(st('body { color: red; }\n', css()), 'a.css')).toEqual([]);
  });
  it('marks the line where JavaScript breaks', () => {
    const p = syntaxProblems(st('const a = 1;\nconst b = (2 + ;\n', javascript()), 'app.js');
    expect(p.length).toBeGreaterThan(0);
    expect(p[0].line).toBe(2);
  });
  it('reports bad JSON with its line', () => {
    const p = syntaxProblems(st('{\n  "a": 1,\n  "b": \n}\n', json()), 'data.json');
    expect(p.length).toBeGreaterThan(0);
    expect(p.some((x) => x.line >= 3)).toBe(true);
  });
});

describe('format', () => {
  it('only changes JSON whitespace, retaining exact integers, key order, repeated keys and escapes', () => {
    const raw = '{"2":9007199254740993,"1":[-0,1e-8,1.00,1E+400,{},[]],"2":"a \\" \\u0041, : [ ] { }"}';
    const expected = [
      '{', '  "2": 9007199254740993,', '  "1": [', '    -0,', '    1e-8,', '    1.00,', '    1E+400,',
      '    {},', '    []', '  ],', '  "2": "a \\" \\u0041, : [ ] { }"', '}', '',
    ].join('\n');
    expect(formatState(st(raw, json()), 'data.json')).toBe(expected);
    expect(formatState(st(expected, json()), 'data.json')).toBe(expected);
  });
  it('keeps incomplete JSON exactly as typed', () => {
    const raw = '{\n"memo": "unfinished  \n\n\n';
    expect(formatState(st(raw, json()), 'data.json')).toBe(raw);
  });
  it('preserves a quoted token with escapes at the root and a deeply nested compact file', () => {
    const value = '  "price  \\\\ \\" \\t [ , }"  ';
    expect(formatState(st(value, json()), 'items.json')).toBe(value.trim()+'\n');
    const nested = '['.repeat(5000) + 'true' + ']'.repeat(5000);
    expect(formatState(st(nested, []), 'large.json')).toBe(nested);
  });
  it('keeps incomplete programs intact and still indents complete CSS', () => {
    const partial = 'const title = \x60unclosed  \n   body   ';
    expect(formatState(st(partial, javascript()), 'site.js')).toBe(partial);
    expect(formatState(st('body {\ncolor: red;   \n}', css()), 'site.css')).toBe('body {\n  color: red;\n}\n');
  });
  it('preserves significant whitespace in JS templates and multiline strings', () => {
    for (const literal of ['\x60line one  \n   line two\n\n\n\n     end\x60', '"line one\\\n    line two"']) {
      const code = 'function f() {\nreturn ' + literal + ';   \n}\n';
      const formatted = formatState(st(code, javascript()), 'app.js');
      expect(formatted).toContain(literal);
      expect(formatState(st(formatted, javascript()), 'app.js')).toBe(formatted);
    }
  });
  it('keeps JSX text, HTML, Markdown and plain data intact', () => {
    for (const [path, lang, text] of [
      ['page.jsx.txt', javascript({jsx:true}), 'const el = <pre>Text  \n\n\n   body</pre>;\n'],
      ['index.html', html(), '<pre>  title   \n   content\n\n\n\nend</pre>  '],
      ['note.md', markdown(), 'Hard break  \nline 2\n\n\n    code\t'],
      ['events.tsv', [], 'id\tamount\t\none\t20\t'],
    ]) expect(formatState(st(text, lang), path)).toBe(text);
  });
  it('pretty prints JSON', () => {
    expect(formatState(st('{"a":1,"b":[1,2]}', json()), 'x.json')).toBe('{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}\n');
  });
  it('re-indents code, trims trailing spaces and ends with one newline', () => {
    const out = formatState(st('function f() {\nreturn 1;   \n}\n\n\n\n', javascript()), 'a.js');
    expect(out).toBe('function f() {\n  return 1;\n}\n');
  });
});

describe('side by side preview', () => {
  it('fits all three in a row on a wide box', () => {
    const L = compareLayout(1800, 700);
    expect(L.mode).toBe('row');
    const w = L.devs.reduce((s, d) => s + d.w * L.scale, 0);
    expect(w).toBeLessThanOrEqual(1800);
    expect(L.devs.map((d) => d.id)).toEqual(COMPARE.map((d) => d.id));
  });
  it('stacks on a narrow box and turns phone and tablet', () => {
    const L = compareLayout(360, 600, true);
    expect(L.mode).toBe('column');
    expect(L.devs[0].w).toBe(844);
    expect(L.devs[2].w).toBe(1440);
  });
});

import { langOf, fileGroups } from '../ideCraft.js';
describe('workspace chrome helpers', () => {
  it('names languages', () => {
    expect(langOf('index.html')).toBe('HTML');
    expect(langOf('a/b/app.mjs')).toBe('JavaScript');
    expect(langOf('x.bin')).toBe('Plain text');
  });
  it('groups files in a fixed order and drops empty groups', () => {
    const g = fileGroups(['app.js', 'index.html', 'assets/a.png', 'rules.html', 'style.css', 'x.bin']);
    expect(g.map((x) => x.id)).toEqual(['pages', 'styles', 'scripts', 'images', 'other']);
    expect(g[0].paths).toEqual(['index.html', 'rules.html']);
  });
});

describe('compiledShape', () => {
  it('splits the script around the state like a published record', async () => {
    const { compiledShape } = await import('../ideCraft.js');
    const f = { contract: 'C', scriptHex: 'aabbccddeeff', address: 'kaspa:x', stateOffset: 1, stateLen: 2, fields: [{ name: 'n', type: { kind: 'int' } }], entryAbi: { go: { dispatch_tag: '01', params: [] } } };
    const r = compiledShape(f);
    expect(r.code_prefix_hex).toBe('aa');
    expect(r.code_suffix_hex).toBe('ddeeff');
    expect(r.code_prefix_hex + 'bbcc' + r.code_suffix_hex).toBe(f.scriptHex);
    expect(r.state_fields).toBe(f.fields);
    expect(r.entries.go.dispatch_tag).toBe('01');
    expect(r.contract_name).toBe('C');
  });
});
