import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { barePath, sectionOpeningLabel, sectionOpenPath } from '../sectionOpen.js';

const ORIGIN = 'https://covex.studio';

function click(href, extra = {}) {
  const node = {
    href,
    target: extra.target || '',
    hasAttribute: (name) => name === 'download' && extra.download === true,
    closest(sel) { return sel === 'a[href]' ? node : null; },
  };
  return {
    button: extra.button ?? 0,
    metaKey: extra.metaKey === true,
    ctrlKey: extra.ctrlKey === true,
    shiftKey: extra.shiftKey === true,
    altKey: extra.altKey === true,
    defaultPrevented: extra.defaultPrevented === true,
    target: node,
  };
}

describe('sectionOpenPath', () => {
  it('opens Pricing while the build page is still the one on screen', () => {
    const path = sectionOpenPath(click(`${ORIGIN}/pricing`), '/sandbox', '/sandbox', ORIGIN);
    expect(path).toBe('/pricing');
  });

  it('still opens after the router has moved the address and cancelled the browser load', () => {
    const path = sectionOpenPath(
      click(`${ORIGIN}/pricing`, { defaultPrevented: true }),
      '/sandbox',
      '/pricing',
      ORIGIN,
    );
    expect(path).toBe('/pricing');
  });

  it('ignores a cancelled click that left the address on the current page', () => {
    const path = sectionOpenPath(
      click(`${ORIGIN}/pricing`, { defaultPrevented: true }),
      '/sandbox',
      '/sandbox',
      ORIGIN,
    );
    expect(path).toBe('');
  });

  it('ignores the page that is already showing, new tabs, and other interfaces', () => {
    expect(sectionOpenPath(click(`${ORIGIN}/pricing`), '/pricing', '/pricing', ORIGIN)).toBe('');
    expect(sectionOpenPath(click(`${ORIGIN}/pricing`, { metaKey: true }), '/sandbox', '/sandbox', ORIGIN)).toBe('');
    expect(sectionOpenPath(click(`${ORIGIN}/pricing`, { ctrlKey: true }), '/sandbox', '/sandbox', ORIGIN)).toBe('');
    expect(sectionOpenPath(click(`${ORIGIN}/pricing`, { target: '_blank' }), '/sandbox', '/sandbox', ORIGIN)).toBe('');
    expect(sectionOpenPath(click(`${ORIGIN}/pricing`, { download: true }), '/sandbox', '/sandbox', ORIGIN)).toBe('');
    expect(sectionOpenPath(click('https://example.com/pricing'), '/sandbox', '/sandbox', ORIGIN)).toBe('');
    expect(sectionOpenPath(click(`${ORIGIN}/pricing`, { button: 1 }), '/sandbox', '/sandbox', ORIGIN)).toBe('');
  });

  it('strips a trailing slash so the opening screen can clear', () => {
    expect(barePath('/pricing/')).toBe('/pricing');
    expect(sectionOpenPath(click(`${ORIGIN}/pricing/`), '/sandbox', '/sandbox', ORIGIN)).toBe('/pricing');
    expect(sectionOpeningLabel('/pricing')).toBe('Pricing');
    expect(sectionOpeningLabel('/nope')).toBe('this section');
  });
});

describe('section open wiring', () => {
  const app = readFileSync(fileURLToPath(new URL('../../App.jsx', import.meta.url)), 'utf8');

  it('paints header sections from this file and does not defer the route change', () => {
    expect(app).toContain("import Pricing from './pages/Pricing'");
    expect(app).toContain("import About from './pages/About'");
    expect(app).toContain("import Readme from './pages/Readme'");
    expect(app).toContain("import WhatIsKaspaPage from './pages/WhatIsKaspa'");
    expect(app).toContain("import Whitepaper from './pages/Whitepaper'");
    expect(app).not.toContain("import Atlas from './pages/Atlas'");
    expect(app).toContain("const OpcodeCookbook = lazy(() => import('./pages/OpcodeCookbook'))");
    expect(app).toContain("import Treasury from './pages/Treasury'");
    expect(app).toContain("import Developers from './pages/Developers'");
    expect(app).toContain("import Recover from './pages/Recover'");
    expect(app).not.toContain("void import('./pages/Sandbox')");
    expect(app).toContain("'/build': warmBuild");
    expect(app).toContain("location.pathname === '/sandbox'");
    expect(app).toContain('Loading the covenant editor');
    expect(app).toContain('className="desk-heading">Build a ');
    expect(app).toContain('<BrowserRouter useTransitions={false}>');
    expect(app).not.toContain('flushSync');
    expect(app).not.toContain('startTransition');
    expect(app).not.toContain("lazy(() => import('./pages/Pricing'))");
  });
});
