// gate every event page carries a Details section that Covex writes from the
// stored source and the chain. Creator events show EventDetails on the Covex page, outside the
// creator's frame and unconditionally; built in kinds show CovenantDetails. This fails if any event
// page renders without it.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as h } from 'react';
import EventDetails from '../components/details/EventDetails.jsx';
import { siteTabLabels, SITE_KIND_KEYS } from '../sites/siteKinds.js';
import { detailsFixture } from '../lib/platform/__tests__/eventDetailsFixture.js';

const SRC = (p) => readFileSync(resolve(__dirname, '..', p), 'utf8');
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('every event page has a Details section', () => {
  it('a Covex assigned event id opens CreatorEventPage', () => {
    const app = strip(SRC('App.jsx'));
    expect(app).toMatch(/\[0-9a-f\]\{64\}\$\/\.test\(String\(kind \|\| ''\)\)\) return <Suspense fallback=\{null\}><CreatorEventPage \/>/);
    expect(app).toMatch(/path="\/studio\/c\/:kind" element=\{(?:<RemovedPageGate[^>]*>)?<EventRoute \/>/);
    expect(app).toMatch(/path="\/studio\/c\/:kind\/:covenantId" element=\{(?:<RemovedPageGate[^>]*>)?<EventRoute \/>/);
  });

  it('CreatorEventPage renders EventDetails in the Covex Details sheet, outside the frame and with no condition', () => {
    const page = strip(SRC('sites/CreatorEventPage.jsx'));
    expect(page).toMatch(/import EventDetails from '\.\.\/components\/details\/EventDetails\.jsx'/);
    // CC-111: no platform strip above the event; the Details sheet is held by the compact icon control.
    const at = page.indexOf('<DetailsSheet icon>{project ? <EventDetails project={project} embedded ');
    expect(at).toBeGreaterThan(0);
    expect(page).not.toContain('<SiteBackBar');
    expect(page).not.toContain('ps-trust');
    expect(page.slice(page.lastIndexOf('return (', at), at)).toMatch(/<main className="ps-page"/);
    // The bridge the creator's code talks to has no way to touch it.
    expect(page).not.toMatch(/'ui\.(details|hide)/);
    expect(page).not.toMatch(/setDetails/);
  });

  it('EventDetails renders the Details heading closed, and the categorised sections with the code when open', () => {
    const closed = renderToStaticMarkup(h(EventDetails, { project: detailsFixture() }));
    expect(closed).toContain('data-covex-details="event"');
    expect(closed).toContain('>Details</h2>');
    expect(closed).toContain('aria-expanded="false"');
    const open = renderToStaticMarkup(h(EventDetails, { project: detailsFixture(), defaultOpen: true }));
    for (const g of ['Overview', 'Value', 'How it works', 'Identity', 'Source code']) expect(open).toContain('>' + g + '</h3>');
    expect(open).toContain('Lock.sil');
    expect(open).toContain('Compile it again now');
    expect(open).toContain('Constructor values (2)');
    expect(open).not.toMatch(/[\u2013\u2014]/);
  });

  it('every built in kind keeps its Details, now in the fixed control of its back bar', () => {
    for (const kind of SITE_KIND_KEYS) {
      for (const instance of [false, true]) {
        expect(siteTabLabels(kind, { instance }).some(([id, label]) => id === 'terminal' && label === 'Details')).toBe(true);
      }
    }
    const site = strip(SRC('sites/CovenantSite.jsx'));
    expect(site).toMatch(/<SiteBackBar details=\{game && \(row \|\| eventListing\) \? <CovenantDetails /);
  });

  it('raffle, chess tables and chess games render CovenantDetails', () => {
    expect(strip(SRC('sites/raffle/RaffleSite.jsx'))).toMatch(/<CovenantDetails kind="raffle"/);
    expect(strip(SRC('components/ChessGamePage.jsx'))).toMatch(/<CovenantDetails kind="chess"/);
    expect(strip(SRC('pages/StudioGames.jsx'))).toMatch(/<CovenantDetails kind="chess"/);
  });
});

it('the creator cannot remove the host Details control by reporting its own', () => {
  const page = strip(SRC('sites/CreatorEventPage.jsx'));
  expect(page).not.toContain('hideTrigger=');
  expect(page.indexOf('<DetailsSheet icon>')).toBeGreaterThan(0);
  expect(page.indexOf('<DetailsSheet icon>')).toBeLessThan(page.indexOf('<iframe'));
});

it('separates creator refund claims from the supplied entry points', () => {
  const project = detailsFixture();
  project.record.name = 'Guaranteed refund';
  project.record.summary = 'Everyone gets their deposit back.';
  const html = renderToStaticMarkup(h(EventDetails,{project,defaultOpen:true}));
  expect(html).toContain('Creator title');
  expect(html).toContain('Creator description');
  expect(html).toContain('No refund branch identified');
  expect(html).not.toMatch(/<button[^>]*>Refund/i);
  project.record.contracts[0].source = '';
  const missing = renderToStaticMarkup(h(EventDetails,{project,defaultOpen:true}));
  expect(missing).toContain('Source unavailable');
  expect(missing).not.toContain('No refund branch identified');
});

it('shows full wallet cost, returned value, refund limits and declared external evidence', async () => {
  const {default:EventReviewFacts} = await import('../components/details/EventReviewFacts.jsx');
  const summary={fromWallet:1200000001n,networkFee:100001n,rows:[
    {to:'your wallet (change)',sompi:700000000n},{to:'your wallet',sompi:100000000n},
  ]};
  const review = renderToStaticMarkup(h(EventReviewFacts,{project:detailsFixture(),summary}));
  expect(review).toContain('12.00000001 KAS');
  expect(review).toContain('11.00000001 KAS');
  expect(review).toContain('No refund branch identified');
  expect(review).toContain('signed data source');
  expect(review).toContain('Wallet fees');
});

it('treats a refund name as a hint only and rejects misleading substrings', () => {
  function inspect(name) {
    const project = detailsFixture();
    project.record.name = 'Guaranteed refund';
    project.compiled.Lock.entries = { [name]: { params: [] } };
    return renderToStaticMarkup(h(EventDetails,{project,defaultOpen:true}));
  }
  for (const misleading of ['noRefund','nonrefundable','disableRefund','refundDisabled','refund_fee']) {
    const html = inspect(misleading);
    expect(html, misleading).toContain('No refund branch identified');
    expect(html, misleading).not.toMatch(/<button[^>]*>Refund/i);
  }
  for (const name of ['refund','Refund']) {
    expect(inspect(name)).toContain('A published entry is named “refund”. Its name alone does not establish a right to a refund.');
  }
});
