// every event page has one Details control, drawn by Covex at the top right, that opens
// the compiled code and the event facts, whether or not the creator wrote anything.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as h } from 'react';
import { wantsDetails, detailsHref } from '../detailsState.js';
import CompiledCode from '../CompiledCode.jsx';
import { siteTabLabels, SITE_KIND_KEYS } from '../../../sites/siteKinds.js';

const SRC = (p) => readFileSync(resolve(__dirname, '../../..', p), 'utf8');
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');

describe('Details deep links', () => {
  it('opens for ?details, #details and the older tab links', () => {
    expect(wantsDetails('?details', '')).toBe(true);
    expect(wantsDetails('?details=1&x=2', '')).toBe(true);
    expect(wantsDetails('?tab=details', '')).toBe(true);
    expect(wantsDetails('?tab=terminal', '')).toBe(true);
    expect(wantsDetails('', '#details')).toBe(true);
    expect(wantsDetails('?tab=create', '')).toBe(false);
    expect(wantsDetails('', '')).toBe(false);
  });
  it('writes and clears ?details and keeps every other parameter', () => {
    expect(detailsHref('https://covex.studio/studio/c/pool_event?tab=games', true)).toBe('/studio/c/pool_event?tab=games&details');
    expect(detailsHref('https://covex.studio/studio/c/pool_event?tab=games&details', false)).toBe('/studio/c/pool_event?tab=games');
    expect(detailsHref('https://covex.studio/studio/c/x?tab=terminal#details', false)).toBe('/studio/c/x');
    expect(detailsHref('https://covex.studio/studio/c/x', true)).toBe('/studio/c/x?details');
  });
});

describe('the control is built into every event shell', () => {
  it('SiteBackBar draws one control for the selected event and none on an empty shell', () => {
    const bar = strip(SRC('sites/SiteBackBar.jsx'));
    expect(bar).toMatch(/import DetailsSheet from '\.\.\/components\/details\/DetailsSheet\.jsx'/);
    expect(bar).toMatch(/<DetailsSheet icon title=\{detailsTitle\}>\{details\}<\/DetailsSheet>/);
    expect(bar).toMatch(/details \?\s*<DetailsSheet/);
    expect(strip(SRC('pages/CovenantEmbed.jsx'))).not.toContain('DetailsSheet');
  });
  it('every event shell hands its Details content to the bar', () => {
    expect(strip(SRC('sites/CovenantSite.jsx'))).toMatch(/<SiteBackBar details=\{game && \(row \|\| eventListing\) \? <CovenantDetails /);
    expect(strip(SRC('sites/raffle/RaffleSite.jsx'))).toMatch(/<SiteBackBar details=\{row \? <CovenantDetails kind="raffle"/);
    expect(strip(SRC('components/ChessGamePage.jsx'))).toMatch(/<SiteBackBar details=\{data\.row \?.*? : null\}/);
    expect(strip(SRC('components/ChessGamePage.jsx'))).toMatch(/<SiteBackBar details=\{data\.row \? <CovenantDetails kind="chess"/);
    expect(strip(SRC('pages/StudioGames.jsx'))).toMatch(/<SiteBackBar details=\{game \? \(kind === 'chess' \? <CovenantDetails kind="chess"/);
    expect(strip(SRC('sites/ClaimedSite.jsx'))).toMatch(/<SiteBackBar details=\{!error && data && claim \? <Details claim=\{claim\} spec=\{spec\} evidence=\{evidence\} liveAddress=\{liveAddress\} \/> : null\}/);
    // CC-111: creator events have no strip; Details sits in the compact header action.
    const ev = strip(SRC('sites/CreatorEventPage.jsx'));
    expect(ev).not.toMatch(/<SiteBackBar/);
    expect(ev).toMatch(/<DetailsSheet icon>\{project \? <EventDetails project=\{project\} embedded /);
  });
  it('the old Details tab is no longer drawn in the tab bar, its links open the sheet', () => {
    const site = strip(SRC('sites/CovenantSite.jsx'));
    expect(site).toMatch(/siteTabLabels\(kind, \{ instance: !!covenantId \}\)\.filter\(\(\[id\]\) => id !== 'terminal'\)/);
    expect(site).not.toMatch(/tab === 'terminal' \?/);
    for (const kind of SITE_KIND_KEYS) expect(siteTabLabels(kind, {}).length).toBeGreaterThan(1);
  });
  it('the control sits at the right end of the back row, the back control at the left', () => {
    expect(SRC('components/details/detailsSheet.css')).toMatch(/\.cxd-btn \{[^}]*margin-left: auto;/);
    expect(SRC('sites/SiteBackBar.css')).toMatch(/\.cs-backbar \{[^}]*justify-content: space-between;/);
  });
});

describe('compiled code block', () => {
  it('shows size, the pinned compiler, the hash and the opcode listing', () => {
    const hex = '20' + 'ab'.repeat(32) + 'ac51';
    const html = renderToStaticMarkup(h(CompiledCode, { hex, name: 'Lock', hash: 'cd'.repeat(32) }));
    expect(html).toContain('data-compiled-code="1"');
    expect(html).toContain('35 bytes');
    expect(html).toContain('silverc 1548bbdd');
    expect(html).toContain('cd'.repeat(32));
    expect(html).toContain('Download hex');
    expect(html).toContain('data-opcode-listing');
    expect(html).not.toMatch(/[\u2013\u2014\u2022]/);
  });
  it('draws nothing without a script', () => {
    expect(renderToStaticMarkup(h(CompiledCode, { hex: '' }))).toBe('');
  });
});

it('loads the ordered Details styles inside the shadow root without injecting inline CSS', () => {
  const component = SRC('components/details/DetailsSheet.jsx');
  expect(component).toContain("from './detailsShadow.css?url'");
  expect(component).toMatch(/createElement\('link'\)/);
  expect(component).toMatch(/\.rel = 'stylesheet'/);
  expect(component).toMatch(/root\.appendChild\(/);
  expect(component).not.toMatch(/\.css\?inline|createElement\('style'\)/);
  const css = SRC('components/details/detailsShadow.css');
  expect(Array.from(css.matchAll(/@import ['"]([^'"]+)['"]/g), match => match[1])).toEqual([
    './detailsSheet.css', './eventDetails.css', './covenantDetails.css', '../ChainId.css',
    './detailsFixed.css', './publishedSource.css', './eventReplay.css', './detailsPolish.css',
  ]);
});
