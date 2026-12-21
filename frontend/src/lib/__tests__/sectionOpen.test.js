import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { eagerClosure, relFromSrc } from '../../__tests__/helpers/eagerGraphWalker.js';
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

  it('warms each secondary route on intent and keeps its page out of discovery startup', () => {
    const eager = new Set([...eagerClosure().files].map(relFromSrc));
    expect(eager.has('pages/Explorer.jsx')).toBe(true);
    for (const page of ['Pricing', 'About', 'Readme', 'WhatIsKaspa', 'Whitepaper', 'Treasury',
      'Developers', 'Recover', 'Terms', 'Privacy', 'Risk']) {
      const path = page === 'WhatIsKaspa' ? '/kaspa' : '/' + page.toLowerCase();
      const component = page === 'WhatIsKaspa' ? 'WhatIsKaspaPage' : page;
      expect(eager.has(`pages/${page}.jsx`)).toBe(false);
      expect(app).toContain(`'${path}': () => import('./pages/${page}')`);
      expect(app).toContain(`const ${component} = lazy(SECTION_LOADERS['${path}'])`);
      expect(app).toContain(`<Route path="${path}" element={<${component} />} />`);
      expect(sectionOpeningLabel(path)).not.toBe('this section');
    }
    expect(app).toContain('...SECTION_LOADERS');
    for (const event of ['pointerover', 'focusin', 'touchstart']) {
      expect(app).toContain(`addEventListener('${event}', warmFrom`);
    }
  });

  it('changes routes without deferring the browser response and announces the destination while loading', () => {
    expect(app).toContain('Loading {sectionOpeningLabel(location.pathname)}');
    const routeBoundary = app.slice(app.indexOf('<Suspense key={location.pathname}'), app.indexOf('</Routes>') + 100);
    expect(routeBoundary).toMatch(/<\/Routes>\s*<RouteFragment \/>\s*<\/Suspense>/);
    expect(app).toContain('<ErrorBoundary resetKey={location.pathname}>');
    expect(app).not.toContain("import Atlas from './pages/Atlas'");
    expect(app).toContain("const OpcodeCookbook = lazy(() => import('./pages/OpcodeCookbook'))");
    expect(app).not.toContain("void import('./pages/Sandbox')");
    expect(app).toContain("'/build': warmBuild");
    expect(app).toContain("location.pathname === '/sandbox'");
    expect(app).toContain('Loading the covenant editor');
    expect(app).toContain('className="desk-heading">Build a ');
    expect(app).toContain('<BrowserRouter useTransitions={false}>');
    expect(app).not.toContain('flushSync');
    expect(app).not.toContain('startTransition');
  });
});
