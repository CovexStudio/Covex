// Controls must not burst out of their own boxes on a phone.
//
// TWO REAL DEFECTS, both reported from a phone screenshot at 320-390px:
//
// 1. THE FILTER ROW. Three controls each carried `flex-1`, i.e. flex-basis 0, so on a 320px
//    screen they split the row into roughly 90px each - narrower than the words inside them.
//    "All Covenant Types" wrapped onto three lines and the button grew past its 44px siblings,
//    so the row read as broken. The trigger now takes the whole first row on mobile
//    (basis-full) and every control in the row is whitespace-nowrap, so a long label can never
//    reshape the row again at any width.
//
// 2. THE PANEL THAT SWALLOWED ITS OWN CONTENT. The covenant-type panel is capped with
//    max-h-[60vh] and asks to scroll with overflow-y-auto, but index.css carried
//    `:where(.glass-panel:not(nav)) { overflow: hidden }` UNLAYERED. In the CSS cascade an
//    unlayered declaration beats any layered one regardless of specificity, and Tailwind v4
//    emits utilities into @layer utilities - so the utility lost, 92px of filter checkboxes
//    were clipped, and because the computed value was `hidden` rather than `auto` they could
//    not be scrolled to either. The bottom covenant types were unselectable on a phone. The
//    rule now opts out of any panel that declares its own overflow, and a companion rule keeps
//    the positioning context those panels still need.
//
// Source assertions: the failure mode is a utility being deleted or the CSS opt-out being
// "cleaned up", not a component throwing at runtime.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const EXPLORER = readFileSync(fileURLToPath(new URL('../pages/Explorer.jsx', import.meta.url)), 'utf8');
const CSS = readFileSync(fileURLToPath(new URL('../index.css', import.meta.url)), 'utf8');

// The controls row: from the wrapper to the closing of the sort select.
const ROW = EXPLORER.slice(
  EXPLORER.indexOf('<div className="explorer-toolbar'),
  EXPLORER.indexOf('{/* SEARCH TAB */}'),
);

describe('the explorer filter row survives a 320px phone', () => {
  it('keeps the filter row in page flow so it cannot cover the events', () => {
    expect(EXPLORER).toContain('explorer-toolbar');
    expect(CSS).toMatch(/\.explorer-toolbar\s*\{[^}]*position:\s*relative/s);
    expect(CSS).not.toMatch(/\.explorer-toolbar\s*\{[^}]*position:\s*sticky/s);
    expect(CSS).not.toMatch(/\.explorer-toolbar\s*\{[^}]*top:\s*calc\(76px/s);
    expect(CSS).toMatch(/html, body \{ overflow-x: clip !important; \}/);
    expect(CSS).toMatch(/#root \{ overflow-x: visible !important; \}/);
    expect(CSS).not.toMatch(/html, body, #root \{ overflow-x: clip !important; \}/);
    expect(CSS).not.toMatch(/html, body, #root \{ overflow-x: hidden !important; \}/);
  });

  it('keeps search as the only kind control', () => {
    expect(ROW).not.toMatch(/setShowCategoryPanel/);
    expect(ROW).not.toMatch(/Filter by kind/);
    expect(ROW).toMatch(/id="explorer-search"/);
    expect(ROW).toMatch(/h-11 min-h-11/);
    expect(ROW).not.toMatch(/className="flex-1 /);
  });

  it('has no Open and Spent filter chips (owner t277u: spent covenants are not shown)', () => {
    expect(ROW).not.toContain('covex-mint-control explorer-slot-');
    expect(ROW).not.toContain('aria-label="Funding"');
  });

  it('lets the search field shrink instead of widening the row', () => {
    expect(ROW).toMatch(/min-w-0/);
    expect(ROW).toMatch(/explorer-search-form/);
    expect(ROW).not.toMatch(/sm:max-w-md/);
    expect(CSS).toMatch(/grid-template-areas:\s*"open spent count search"/);
    expect(CSS).toMatch(/grid-template-areas:\s*"open spent count"\s*"search search search"/);
  });
});

describe('a glass panel never swallows content it was told to scroll', () => {
  it('the clipping rule opts out of panels that manage their own overflow', () => {
    expect(CSS).toMatch(/:where\(\.glass-panel:not\(nav\):not\(\[class\*="overflow-"\]\)\)/);
    // The unconditional form is what clipped the filter panel.
    expect(CSS).not.toMatch(/:where\(\.glass-panel:not\(nav\)\)\s*\{[^}]*overflow:\s*hidden/);
  });

  it('still gives those panels the positioning context the shimmer needs', () => {
    // Dropping overflow must not also drop position: relative, or absolutely-positioned
    // children inside a scrolling panel would escape to the page.
    expect(CSS).toMatch(/:where\(\.glass-panel:not\(nav\)\[class\*="overflow-"\]\)\s*\{\s*position:\s*relative/);
  });

  it('does not bring the kind sheet back over the results', () => {
    const toolbar = EXPLORER.slice(EXPLORER.indexOf('<div className="explorer-toolbar'), EXPLORER.indexOf('{/* SEARCH TAB */}'));
    expect(EXPLORER).not.toContain('id="covenant-type-panel"');
    expect(EXPLORER).not.toContain('kind-sheet');
    expect(EXPLORER).not.toContain('KIND_GROUPS');
    expect(toolbar).not.toMatch(/max-h-\[60vh\]/);
    expect(toolbar).not.toMatch(/overflow-y-auto/);
    expect(toolbar).not.toContain('max-w-3xl');
  });
});
