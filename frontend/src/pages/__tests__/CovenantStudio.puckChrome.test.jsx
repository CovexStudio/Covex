import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { Puck } from '@measured/puck';
import puckConfig from '../../lib/puckConfig.jsx';
import { STUDIO_PUCK_OVERRIDES, StudioChromeContext } from '../CovenantStudio.jsx';

// Regression guard for the Studio's single largest visual defect: the editor
// library's stock header stayed mounted underneath the Covex toolbar, so the
// surface carried TWO toolbars and TWO Publish buttons (a green one and the
// library's blue one), plus a redundant centered "Page" label and undo/redo
// stranded in a bar the product did not own.
//
// This mounts the REAL editor with the REAL overrides the Studio ships and
// counts what it renders. It is deliberately not a snapshot: it asserts the
// invariants a returning defect would break, and nothing about styling.

const EMPTY = { content: [], root: { props: {} } };
const noop = () => {};
// The same shape CovenantStudio hands its toolbar at runtime.
const CHROME = {
  covenantId: 'abc',
  title: 'Vesting Vault · Covenant Studio',
  saving: false,
  dirty: false,
  draftState: 'clean',
  revision: 7,
  detailsComplete: true,
  activeDrawer: null,
  openDrawer: noop,
  closeDrawer: noop,
  setActiveDrawer: noop,
  onAddBlock: noop,
  onPublish: noop,
  confirmLeave: () => true,
  toolsBtnRef: undefined,
  moreBtnRef: undefined,
};

function renderEditor(overrides, chrome = CHROME) {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={['/covenant/abc/studio']}>
      <StudioChromeContext.Provider value={chrome}>
        <Puck
          config={puckConfig}
          data={EMPTY}
          metadata={{ live: {} }}
          onPublish={() => {}}
          overrides={overrides}
        />
      </StudioChromeContext.Provider>
    </MemoryRouter>
  );
}

// Count the Covex Publish control by an explicit test hook rather than by its
// accessible name. It used to key on aria-label="Publish page", which was itself a
// defect: that label MASKED the button's visible text, so a screen reader announced
// "Publish page" while the button read "Publishing..." and the state change was
// inaudible. The label is gone (the visible text is now the accessible name, with
// aria-busy carrying the in-flight state), so the guard keys on the hook and the
// `>Publish<` count below still catches the library's own button coming back.
const publishControls = (html) => (html.match(/data-cvx-publish/g) || []).length;

describe('Studio editor chrome', () => {
  it('the stock library header really does ship a Publish of its own', () => {
    // Proves the guard below can go red: with no header override the library
    // renders its own Publish, and the Studio toolbar is absent.
    const html = renderEditor({});
    expect(html).toContain('>Publish<');
    expect(publishControls(html)).toBe(0);
    expect(html).not.toContain('cvx-studio-toolbar');
    expect(html).toMatch(/PuckHeader-title/);
  });

  it('renders exactly ONE Publish control with the Studio overrides applied', () => {
    const html = renderEditor(STUDIO_PUCK_OVERRIDES);
    expect(publishControls(html)).toBe(1);
    // One button says Publish, and it is the labelled one above. The library's
    // own menu bar (its stock Publish plus its stranded undo/redo) is gone.
    expect((html.match(/>Publish</g) || []).length).toBe(1);
    expect(html).not.toContain('_MenuBar_');
  });

  it('renders exactly ONE toolbar and no stock header title row', () => {
    const html = renderEditor(STUDIO_PUCK_OVERRIDES);
    expect((html.match(/cvx-studio-toolbar/g) || []).length).toBe(1);
    // The library's header element and its centered "Page" heading are gone.
    expect(html).not.toMatch(/class="[^"]*PuckHeader/);
    expect(html).not.toMatch(/PuckHeader-title/);
  });

  it('folds undo and redo into the one toolbar', () => {
    const html = renderEditor(STUDIO_PUCK_OVERRIDES);
    expect(html).toContain('aria-label="Undo"');
    expect(html).toContain('aria-label="Redo"');
  });

  it('distinguishes a local device draft, publishing, and the live revision', () => {
    const live = renderEditor(STUDIO_PUCK_OVERRIDES);
    const local = renderEditor(STUDIO_PUCK_OVERRIDES, { ...CHROME, dirty: true, draftState: 'saved' });
    const publishing = renderEditor(STUDIO_PUCK_OVERRIDES, { ...CHROME, dirty: true, draftState: 'saved', saving: true });
    expect(live).toContain('Live revision 7');
    expect(local).toContain('Saved on this device');
    expect(publishing).toContain('Publishing');
  });

  it('previews the phone at the exact 375px publishing width', () => {
    const src = readFileSync(new URL('../CovenantStudio.jsx', import.meta.url), 'utf8');
    expect(src).toMatch(/width:\s*375,\s*height:\s*'auto',\s*label:\s*'Phone'/);
  });

  it('keeps a live visitor pane that re-renders after every edit', () => {
    const src = readFileSync(new URL('../CovenantStudio.jsx', import.meta.url), 'utf8');
    expect(src).toContain('function LiveSitePane');
    expect(src).toContain('covex-studio-split');
    expect(src).toContain('setPreviewData(d)');
    expect(src).toContain('aria-label="Live page"');
    expect(src).toContain('This is the visitor page. Spend buttons work.');
    expect(src).toContain('window.addEventListener(COVENANT_ACTION_EVENT, onAction)');
    expect(src).toContain("setDevice(id)");
    expect(src).toContain('data-device={device}');
    expect(src).toContain("openDrawer('layers')");
    expect(src).toContain("key === 'l'");
  });

  // Deleting the library's header was right; deleting it took its two panel
  // toggles with it and nothing replaced them, so the canvas was locked at 813 of
  // 1440px with 579px of permanent panel, no full-width viewport and no keyboard
  // path. The capability is back on the toolbar that replaced them.
  it('gives the creator a control that collapses each panel', () => {
    const html = renderEditor(STUDIO_PUCK_OVERRIDES);
    expect(html).toContain('aria-label="Hide the blocks panel"');
    expect(html).toContain('aria-label="Hide the page panel"');
    // Both start visible, and each toggle announces which way it is set, so the
    // control is a state and not a mystery glyph.
    expect((html.match(/aria-pressed="true"/g) || []).length).toBe(2);
  });

  it('drives the SAME editor state the library keys its own layout on', () => {
    // Rule 6(b) shape: a control pinned to a literal that quietly stops matching
    // is a dead button that still renders. Assert both ends of the contract.
    const src = readFileSync(new URL('../CovenantStudio.jsx', import.meta.url), 'utf8');
    expect(src).toContain("type: 'setUi'");
    expect(src).toContain('leftSideBarVisible');
    expect(src).toContain('rightSideBarVisible');

    // ... and that the installed library still uses those two flags for its
    // layout. If an upgrade renames them, this goes red rather than shipping two
    // buttons that dispatch into nothing.
    const require = createRequire(import.meta.url);
    const puckCss = readFileSync(require.resolve('@measured/puck/dist/index.css'), 'utf8');
    expect(puckCss).toMatch(/PuckLayout--leftSideBarVisible/);
    expect(puckCss).toMatch(/PuckLayout--rightSideBarVisible/);
    expect(puckCss).toMatch(/grid-template-columns:\s*var\(--puck-left-side-bar-width\)/);
  });

  it('exposes a stable override identity so the header cannot remount per render', () => {
    // Puck copies `overrides` into its store; a freshly built function each
    // render would remount the header and drop the block-search query.
    expect(typeof STUDIO_PUCK_OVERRIDES.header).toBe('function');
    expect(typeof STUDIO_PUCK_OVERRIDES.drawer).toBe('function');
    expect(Object.isFrozen(STUDIO_PUCK_OVERRIDES)).toBe(true);
    // `components` is the deprecated name for `drawer` and logs a console
    // warning on every mount; the Studio must not be using it.
    expect(STUDIO_PUCK_OVERRIDES.components).toBeUndefined();
  });
});

describe('Studio editor palette', () => {
  // The measured defect: in the dark theme the library's whole body still
  // rendered in its stock LIGHT palette. Both 290px panels, the viewport bar and
  // the canvas gutter were white inside a near-black product, roughly 37% of the
  // dark viewport at or above 230 in all three channels, against 1.8% on the dark
  // hero and 0.1% on the dark explorer. The previous pass pinned individual
  // CONTROLS to the library's own greys "in BOTH themes", which bought legibility
  // by making the light palette permanent.
  //
  // The library drives every surface it paints from custom properties and
  // hardcodes none of them, so the fix is at the ramp, not at the controls. These
  // assert that the ramp really is rebound, and that light is left alone.
  const css = readFileSync(new URL('../../styles/covexPuck.css', import.meta.url), 'utf8');
  const darkBlock = css.slice(
    css.indexOf(':root:not(.light) .covex-studio {'),
    css.indexOf('}', css.indexOf(':root:not(.light) .covex-studio {'))
  );

  it('rebinds the library surface, border and ink tokens for the dark theme', () => {
    expect(darkBlock.length).toBeGreaterThan(0); // non-vacuity: the block exists
    // The four surfaces the measurement actually caught, plus the ink and border
    // roles that make them usable. Naming each one here is what stops a partial
    // fix (controls only, panels left white) from passing.
    for (const token of [
      '--puck-color-white',      // right panel, section title bands, fields
      '--puck-color-grey-12',    // left panel
      '--puck-color-grey-11',    // canvas gutter and viewport bar
      '--puck-color-grey-09',    // every hairline
      '--puck-color-grey-01',    // ink
      '--puck-color-black',      // ink
    ]) {
      expect(darkBlock).toContain(`${token}:`);
    }
  });

  it('binds every one of those to a dark value, not to another near-white', () => {
    const surfaces = ['--puck-color-white', '--puck-color-grey-12', '--puck-color-grey-11'];
    for (const token of surfaces) {
      const hex = darkBlock.match(new RegExp(`${token}:\\s*#([0-9a-fA-F]{6})`))?.[1];
      expect(hex, `${token} must be a hex literal`).toBeTruthy();
      const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
      expect(Math.max(r, g, b), `${token} is still a light surface`).toBeLessThan(40);
    }
    // ... and the ink went the other way, or the panels would be dark-on-dark.
    const ink = darkBlock.match(/--puck-color-grey-01:\s*#([0-9a-fA-F]{6})/)?.[1];
    const [ir, ig, ib] = [0, 2, 4].map((i) => parseInt(ink.slice(i, i + 2), 16));
    expect(Math.min(ir, ig, ib)).toBeGreaterThan(200);
  });

  it('leaves the light theme on the library ramp, by construction', () => {
    // The whole dark block is gated on `:root:not(.light)`, and there is no
    // `.light .covex-studio` variable block to disagree with it. That is what
    // makes "light must not regress" a property of the selector rather than a
    // promise about the values.
    expect(css).toContain(':root:not(.light) .covex-studio {');
    expect(css).not.toMatch(/\.light\s+\.covex-studio\s*\{[^}]*--puck-color/);
  });
});

describe('published page light surfaces', () => {
  const css = readFileSync(new URL('../../styles/covexPuck.css', import.meta.url), 'utf8');

  it('keeps the gold CTA on an explicit light background with dark title copy', () => {
    const rule = css.match(/\.light \.cvx-cta-gold\s*\{([^}]*)\}/)?.[1] || '';
    expect(rule).toContain('#fffbeb');
    expect(rule).not.toContain('whitebeb');
    expect(css).toMatch(/\.light \.cvx-cta-title\s*\{\s*color:\s*#0f172a;/);
  });
});
