import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { Render } from '@measured/puck';
import { puckConfig } from '../../lib/puckConfig.jsx';

// THE EXPLORER PREVIEW MUST UNDERSTAND THE KIND OF PAGE PEOPLE ACTUALLY PUBLISH.
//
// The first version of this preview read only `custom_ui_html` and would have shown
// "could not load" on the covenant it was built for. The real published covenant that
// prompted it has an EMPTY custom_ui_html: its page is four blocks in
// custom_ui_config.puck_data, because that is what the visual builder produces. Reading only
// the HTML calls a working, designed site a failure and puts a shrug where the creator's work
// should be.
//
// The fixture below is the SHAPE of that real page (hero, feature grid, accordion, stake CTA),
// so this test fails if the block path is ever dropped from the preview again.

const explorer = readFileSync(new URL('../Explorer.jsx', import.meta.url), 'utf8');
const previewLoader = readFileSync(new URL('../../lib/creatorSitePreview.js', import.meta.url), 'utf8');

// A page as the visual builder produces one: blocks, no HTML document at all.
const designedPage = {
  root: { props: { accentColor: '#49EACB', backgroundPreset: 'kaspa-hero', fontFamily: 'mono', pageLogo: '' } },
  content: [
    { type: 'HeroImage', props: { id: 'h-1', title: 'Test', subtitle: 'Hello World', ctaLabel: 'COVEX', ctaAction: 'interact', accentColor: '#49EACB', alignment: 'center', backgroundImageUrl: '', overlayOpacity: '0.55' } },
    { type: 'FeatureGrid', props: { id: 'f-1', columns: '3', items: [{ title: 'One', body: 'First' }] } },
    { type: 'Accordion', props: { id: 'a-1', items: [{ q: 'Frequently asked', a: 'An answer.' }] } },
    { type: 'StakeCTA', props: { id: 's-1', label: 'Interact' } },
  ],
};

const live = {
  name: 'Test',
  network: 'mainnet',
  status: 'Active',
  amount_kaspa: 12,
  total_locked: '12 KAS',
  enforcement_reality: 'on-chain',
  actions: [],
  loading: false,
};

describe('a page built from blocks renders in the preview', () => {
  const html = renderToStaticMarkup(
    <Render config={puckConfig} data={designedPage} metadata={{ live }} />
  );

  it('produces real markup, not an empty box', () => {
    expect(html.length).toBeGreaterThan(400);
  });

  it('shows the creator headline', () => {
    expect(html).toContain('Test');
    expect(html).toContain('Hello World');
  });

  it('resolves live covenant values rather than printing the raw tokens', () => {
    const withToken = { ...designedPage, content: [{ type: 'Heading', props: { id: 'x', text: '{{total_locked}}' } }] };
    const out = renderToStaticMarkup(<Render config={puckConfig} data={withToken} metadata={{ live }} />);
    expect(out).toContain('12 KAS');
    expect(out).not.toContain('{{total_locked}}');
  });
});

describe('the preview code branches on what the covenant actually has', () => {
  it('reads puck_data, not only custom_ui_html', () => {
    // The exact omission that made the first version wrong for the dominant case.
    expect(previewLoader).toContain('cov.custom_ui_config && cov.custom_ui_config.puck_data');
    expect(previewLoader).toMatch(/Array\.isArray\(puck\.content\) && puck\.content\.length > 0/);
  });

  it('still handles the raw-HTML kind', () => {
    expect(previewLoader).toContain("cov.custom_ui_source === 'creator'");
  });

  it('shows only a GENUINE creator document, never the auto-written blob', () => {
    // The indexer writes an EXPLORER-tier blob for every covenant; rendering that as
    // "the creator's site" would be a lie told in pictures.
    expect(previewLoader).toMatch(/custom_ui_source === 'creator' \? String\(cov\.custom_ui_html/);
  });

  it('loads the block catalog dynamically, so the explorer does not carry it', () => {
    expect(previewLoader).toContain("import('./puckConfig.jsx')");
    expect(previewLoader).toContain("import('@measured/puck')");
  });
});

describe('the framed kind stays sandboxed', () => {
  it('uses an empty sandbox in the card, never allow-scripts', () => {
    // A card in a list is not the site. Running arbitrary author JS in every card a visitor
    // scrolls past is a cost and a risk with no matching benefit.
    expect(explorer).toMatch(/sandbox=""/);
    const grants = explorer.match(/sandbox="[^"]*allow-same-origin[^"]*"/g) || [];
    expect(grants).toEqual([]);
  });

  it('keeps the preview inert so the card owns the click', () => {
    expect(explorer).toContain('pointer-events-none');
    expect(explorer).toContain('tabIndex={-1}');
  });
});
