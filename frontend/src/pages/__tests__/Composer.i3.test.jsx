import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import Composer from '../Composer.jsx';

// Page-level pins for composer iteration I3: with the flag ON, /composer now
// mounts the real workbench (palette + tree canvas + live readout) while the
// initial render stays honest about what does NOT work yet (validation,
// script preview, deploy). Composer.shell.test.jsx keeps pinning the flag-OFF
// fail-closed state and the no-capability-CTA rules; this file pins what I3
// ADDED. Default node env (no jsdom): initial SSR markup only.

const render = () =>
  renderToStaticMarkup(
    <MemoryRouter initialEntries={['/composer']}>
      <Composer />
    </MemoryRouter>,
  );

const orig = import.meta.env.VITE_COVEX_COMPOSER;
beforeEach(() => {
  import.meta.env.VITE_COVEX_COMPOSER = '1';
});
afterAll(() => {
  if (orig === undefined) delete import.meta.env.VITE_COVEX_COMPOSER;
  else import.meta.env.VITE_COVEX_COMPOSER = orig;
});

describe('Composer page (flag ON): I3 workbench mounted', () => {
  it('renders palette, tree canvas and live readout regions', () => {
    const html = render();
    expect(html).toMatch(/aria-label="Block palette"/);
    expect(html).toMatch(/aria-label="Covenant tree"/);
    expect(html).toMatch(/aria-label="Live readout"/);
  });

  it('uses the canonical page scaffold with the phi two-track split', () => {
    const html = render();
    expect(html).toContain('golden-container');
    expect(html).toContain('golden-grid');
    expect(html).toContain('kicker');
    expect(html).toContain('h-page');
    expect(html).toContain('glass-panel');
  });

  it('stays honest about missing capability: no deploy path, nothing moves funds', () => {
    const html = render();
    expect(html).toMatch(/not yet functional/i);
    expect(html).toMatch(/nothing on this page can move funds/i);
    expect(html).toMatch(/cannot deploy from this page yet/i);
  });

  it('initial render carries no inputs (empty tree) but a working palette of add buttons', () => {
    const html = render();
    expect(html).not.toMatch(/<input|<select|<textarea|<form/i);
    expect(html).toMatch(/aria-label="Add /);
  });
});
