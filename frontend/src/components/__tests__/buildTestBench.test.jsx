// grokbot3 CS-30: the Build test bench renders for any compiled SilverScript covenant and only then.
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import BuildTestBench, { defaultArgs } from '../BuildTestBench.jsx';
import FX from '../../lib/platform/__tests__/covenantKit.fixtures.json';
import { contractOf } from '../../lib/platform/covenantKit.js';

describe('BuildTestBench', () => {
  it('asks for a compile first', () => {
    const html = renderToStaticMarkup(<BuildTestBench source="" compiled={null} />);
    expect(html).toContain('Test spend paths');
    expect(html).toContain('data-testid="test-bench-empty"');
  });
  it('opens on a compiled covenant with its name and test keys', () => {
    const html = renderToStaticMarkup(<BuildTestBench source={FX.owned.source} compiled={{ ...FX.owned.compile, constructor_args: FX.owned.ctor }} />);
    expect(html).toContain('Write tests for Owned');
    expect(html).toContain('Test keys and starting values');
    expect(html).toContain('Load tests from a file');
    expect(html).toContain('init_owner');
  });
  it('fills sensible arguments for a new test', () => {
    const c = contractOf(FX.mix.compile);
    expect(defaultArgs(c.entries.only, ['alice'])).toEqual({ x: 'true', m: '0' });
    expect(defaultArgs(contractOf(FX.owned.compile).entries.take, ['bob'])).toEqual({ s: 'key:bob' });
  });
  it('keeps the copy rules', () => {
    const src = readFileSync(fileURLToPath(new URL('../BuildTestBench.jsx', import.meta.url)), 'utf8');
    const text = src.replace(/\/\/[^\n]*/g, '');
    expect(text).not.toMatch(/[\u2013\u2014]/);
    expect(text.toLowerCase()).not.toContain('template');
    expect(text).not.toMatch(/\u2022/);
  });
});
