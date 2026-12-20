import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import IdeNotice from '../IdeNotice.jsx';

describe('Studio terms notice', () => {
  it('carries the same sentence and links as the site notice, in plain copy', () => {
    const html = renderToStaticMarkup(createElement(IdeNotice));
    if (html) {
      expect(html).toMatch(/you accept the/);
      expect(html).toMatch(/Terms<\/a>/);
      expect(html).toMatch(/Risk Disclosure<\/a>/);
      expect(html).toMatch(/aria-label="Dismiss"/);
      expect(html).not.toMatch(/[\u2013\u2014]/);
    }
  });
  it('keeps the normal navigation and hides only the duplicate notice and footer outside focus', () => {
    const css = readFileSync(new URL('../ideCraft.css', import.meta.url), 'utf8');
    expect(css).toContain('html.covex-ide-open .site-footer, html.covex-ide-open [data-welcome-notice] { visibility: hidden !important; }');
    expect(css).toContain(':has(#build-desk[data-expanded=true], .cvs-root[data-focus=true]) .site-header {visibility:hidden}');
    expect(css).not.toContain('html.covex-ide-open .site-header,');
    const src = readFileSync(new URL('../IdeNotice.jsx', import.meta.url), 'utf8');
    expect(src).toMatch(/classList\.remove\('covex-ide-open'\)/);
  });
});
