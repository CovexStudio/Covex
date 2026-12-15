import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import Composer from '../Composer.jsx';

// Honesty pin for the /composer route SHELL (plan I1). The engine
// (lib/composer/) exists, but this page must not pretend any of it is wired
// up: no inputs, no deploy affordance, an explicit "experimental / not yet
// functional" framing, and a fail-closed not-enabled state when mounted with
// the flag off (defense in depth on top of the conditional route in App.jsx).
// Default node env (no jsdom), so we assert the SSR markup, the same approach
// GamePotPanelZk.test.jsx uses.

const render = () =>
  renderToStaticMarkup(
    <MemoryRouter initialEntries={['/composer']}>
      <Composer />
    </MemoryRouter>,
  );

const orig = import.meta.env.VITE_COVEX_COMPOSER;
beforeEach(() => {
  delete import.meta.env.VITE_COVEX_COMPOSER; // default OFF for each test
});
afterAll(() => {
  if (orig === undefined) delete import.meta.env.VITE_COVEX_COMPOSER;
  else import.meta.env.VITE_COVEX_COMPOSER = orig;
});

// House copy rules (design guide, Integrity Charter): no em/en dashes, no
// arrow glyphs, never "trustless"/"guaranteed"; both flag states must comply.
function expectHouseCopyRules(html) {
  expect(html).not.toContain(String.fromCharCode(0x2014)); // em dash
  expect(html).not.toContain(String.fromCharCode(0x2013)); // en dash
  for (const arrow of ['→', '←', '⇒', '⇨', '➔']) {
    expect(html, `arrow glyph U+${arrow.codePointAt(0).toString(16)} in copy`).not.toContain(arrow);
  }
  expect(html).not.toMatch(/trustless/i);
  expect(html).not.toMatch(/guaranteed/i);
}

describe('Composer shell: flag OFF (fail-closed even when mounted directly)', () => {
  it('renders the honest not-enabled state, never the composer shell', () => {
    const html = render();
    expect(html.replace(/<[^>]+>/g, '')).toMatch(/not\s+enabled\s+in this build/i);
    expect(html).not.toMatch(/not yet functional/i); // shell copy absent
    expectHouseCopyRules(html);
  });
});

describe('Composer shell: flag ON (explicit enable)', () => {
  beforeEach(() => {
    import.meta.env.VITE_COVEX_COMPOSER = '1';
  });

  it('frames itself as an experimental, not-yet-functional shell that moves no funds', () => {
    const html = render();
    expect(html).toMatch(/experimental/i);
    expect(html).toMatch(/not yet functional/i);
    expect(html).toMatch(/nothing on this page can move funds/i);
  });

  it('uses the canonical page scaffold (kicker + h-page + glass-panel)', () => {
    const html = render();
    expect(html).toContain('kicker');
    expect(html).toContain('h-page');
    expect(html).toContain('glass-panel');
  });

  it('claims no live capability: no inputs, no deploy/build CTA, no engine output', () => {
    const html = render();
    // A shell has nothing to type into and nothing to submit.
    expect(html).not.toMatch(/<input|<select|<textarea|<form/i);
    // No CTA that names a capability the page does not have.
    expect(html).not.toMatch(/>\s*Deploy\b/i);
    expect(html).not.toMatch(/>\s*Validate\b/i);
    expect(html).not.toMatch(/>\s*Preview\b/i);
    // The experimental chip carries the full honest phrase for assistive tech.
    expect(html).toMatch(/aria-label="[^"]*not yet functional[^"]*"/i);
  });

  it('obeys the house copy rules (no dashes, arrows, or overclaims)', () => {
    expectHouseCopyRules(render());
  });
});
