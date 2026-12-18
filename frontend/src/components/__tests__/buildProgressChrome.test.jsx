import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import BuildProgress from '../BuildProgress.jsx';

const html = (el) => renderToStaticMarkup(createElement(MemoryRouter, null, el));

describe('Contextual Build feedback', () => {
  it('keeps the initial editor quiet without a numbered sequence or deploy link', () => {
    const out = html(createElement(BuildProgress, { source: '', compiled: null, stage: 'script' }));
    expect(out).toContain('data-testid="build-progress"');
    expect(out).toContain('role="status"></p>');
    expect(out).not.toMatch(/build-progress-(path|compact|node|hex|track)|Step \d|01|04|Deploy|Studio|<button/);
    expect(out).not.toMatch(/[\u2013\u2014]/);
  });

  it('shows a current review, then removes all output after source or value changes', () => {
    const compiled = { result: { success: true, script_hex: 'aa', bytecode_len: 2, entries: [{}] }, stale: false };
    const props = { source: 'contract X(){}', compiled, stage: 'script' };
    const out = html(createElement(BuildProgress, props));
    expect(out).toContain('data-active="fund"');
    expect(out).toContain('2 bytes with 1 spend path');
    expect(out).not.toContain('build-step-fund');
    expect(out).not.toContain('<button');
    const changed = html(createElement(BuildProgress, { ...props, compiled: { ...compiled, stale: true } }));
    expect(changed).toContain('Compile again');
    expect(changed).not.toContain('2 bytes');
    expect(changed).toContain('data-active="compile"');
  });

  it('offers a direct return from an uncompiled funding link', () => {
    const out = html(createElement(BuildProgress, { source: '', stage: 'fund' }));
    expect(out).toContain('Compile your covenant first.');
    expect(out).toContain('Back to the editor');
    expect(out).not.toContain('Deploy on Kaspa');
  });
});

describe('hex node fills', () => {
  it('uses opaque fills so the track cannot show through a node', () => {
    const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../buildProgress.css'), 'utf8');
    const fills = [...css.matchAll(/\.build-progress(?:-hex|-node)[^{]*\{[^}]*fill:\s*([^;]+);/g)].map((m) => m[1].trim());
    expect(fills.length).toBeGreaterThanOrEqual(3);
    for (const fill of fills) {
      expect(fill).not.toMatch(/transparent/i);
      const rgba = fill.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
      if (rgba && rgba[4] !== undefined) {
        expect(Number(rgba[4])).toBe(1);
      }
      const hexa = fill.match(/^#([0-9a-f]{8})$/i);
      if (hexa) {
        expect(hexa[1].slice(6).toLowerCase()).toBe('ff');
      }
    }
  });
});

describe('step track surface and mobile labels', () => {
  it('has no panel or scrim behind the track, and keeps names visible on small screens', () => {
    const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../buildProgress.css'), 'utf8');
    expect(css).toMatch(/background:\s*transparent\s*!important/);
    expect(css).not.toMatch(/rgba\(7,\s*10,\s*14,\s*0\.78\)/);
    expect(css).toMatch(/backdrop-filter:\s*none\s*!important/);
    const mobile = css.slice(css.indexOf('@media (max-width: 639px)'));
    expect(mobile).toMatch(/build-progress-compact[^]*display:\s*none\s*!important/);
    expect(mobile).not.toMatch(/build-progress-name\s*\{\s*display:\s*none/);
    expect(mobile).toMatch(/build-progress-name/);
  });
});
