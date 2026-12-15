import { describe, expect, it } from 'vitest';
import { compileProject, parseCode, serializeCode, transpileFile } from '../codeCompile.js';

describe('transpile TSX', () => {
  it('strips types and compiles JSX to covex.h', async () => {
    const source = `type N = { n: number };
export function App(props: N) {
  const value: number = props.n;
  return <div id="out">{value}</div>;
}`;
    const result = await transpileFile(source, 'main.tsx');
    expect(result.ok).toBe(true);
    expect(result.code).toContain('covex.h');
    expect(result.code).toMatch(/covex.h[(]['"]div['"]/);
    expect(result.code).not.toMatch(/type N/);
    expect(result.code).not.toMatch(/props: N/);
  });
});

describe('multi-file import graph', () => {
  it('bundles a relative TypeScript import into the preview', async () => {
    const value = {
      entry: 'index.html',
      files: {
        'index.html': '<!doctype html><html><body><div id="app"></div><script type="module" src="./main.tsx"></script></body></html>',
        'main.tsx': 'import { label } from "./label.ts";\nconst el = document.getElementById("app");\nif (el) el.textContent = label(2);\n',
        'label.ts': 'export function label(n: number): string { return "n=" + n; }\n',
      },
    };
    const result = await compileProject(value);
    expect(result.ok).toBe(true);
    expect(result.js).toMatch(/n=/);
    expect(result.js).toMatch(/function label|label\s*=/);
    expect(result.srcdoc).toContain("connect-src 'none'");
    expect(result.srcdoc).toContain('covex');
  });

  it('refuses a bare package import and explains that there is no network', async () => {
    const value = {
      entry: 'index.html',
      files: {
        'index.html': '<!doctype html><html><body><script type="module" src="./main.tsx"></script></body></html>',
        'main.tsx': 'import { something } from "left-pad";\n',
      },
    };
    const result = await compileProject(value);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/no network/i);
    expect(result.error).toMatch(/left-pad/);
  });
});

describe('serialize and parse', () => {
  it('round trips { files, entry }', () => {
    const input = {
      files: {
        'index.html': '<!doctype html>',
        'main.tsx': '// Write the page here.\n',
        'lib/util.ts': 'export const n = 1;\n',
      },
      entry: 'index.html',
    };
    const serialized = serializeCode(input);
    const parsed = parseCode(serialized);
    expect(parsed).toEqual(serialized);
    expect(parsed.files['lib/util.ts']).toBe('export const n = 1;\n');
    expect(JSON.parse(JSON.stringify(serialized))).toEqual(parsed);
  });

  it('opens the earlier html/css/script shape', () => {
    const parsed = parseCode({ html: '<p>Hi</p>', css: 'p{color:#fff}', script: 'void 0;', scriptLang: 'ts', markdown: '' });
    expect(parsed.entry).toBe('index.html');
    expect(parsed.files['index.html']).toBe('<p>Hi</p>');
    expect(parsed.files['styles.css']).toBe('p{color:#fff}');
    expect(parsed.files['main.ts']).toBe('void 0;');
  });
});
