import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as e } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { installBrowserEnvStub } from '../../__tests__/helpers/browserEnvStub.js';
import IntentPaths from '../../components/IntentPaths.jsx';
import { eventCardTvl, eventCardStatus } from '../../lib/eventOrder.js';
import { lockedValueFoot } from '../../lib/standingEvents.js';

// Homepage hero, the four doors, and Explore chrome. Render is static markup.
// A laptop viewport and a real scroll are not available in this runner.

const srcRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => readFileSync(join(srcRoot, rel), 'utf8');
const EXPLORER = read('pages/Explorer.jsx');
const INTENT = read('components/IntentPaths.jsx');
const hero = EXPLORER.slice(EXPLORER.indexOf('<h1'), EXPLORER.indexOf('id="explorer-results"'));
const controls = EXPLORER.slice(EXPLORER.indexOf('id="explorer-search"'), EXPLORER.indexOf('{/* SEARCH TAB */}'));

beforeAll(() => { installBrowserEnvStub(); });

describe('home hero doors and CTAs', () => {
  const html = () => renderToStaticMarkup(e(MemoryRouter, null, e(IntentPaths)));

  it('renders the four canonical titles, bodies, and targets', () => {
    const out = html();
    expect(out.match(/<a\b/g)).toHaveLength(4);
    expect(out).toContain('Build a covenant');
    expect(out).toContain('Claim a covenant');
    expect(out).toContain('Outlive Covex');
    expect(out).toContain('See live events');
    expect(out).toContain('href="/sandbox"');
    expect(out).toContain('href="/sandbox#claim"');
    expect(out).toContain('href="/recover"');
    expect(out).toContain('href="/explore"');
    expect(INTENT).toContain('min-h-11');
    expect(INTENT).toContain('cvx-sheet');
    expect(INTENT).not.toContain('bg-[#0c0e14]');
    expect(out).not.toContain('<svg');
  });

  it('keeps the old wallet pitch and the banned phrases out of the home modules', () => {
    const home = `${INTENT}\n${hero}`;
    for (const phrase of ['Protect funds', 'Stay in control', 'See how it works', 'unlock vault', 'we hold', 'Release funds under conditions', 'Browse everything']) {
      expect(home).not.toContain(phrase);
    }
    expect(home).not.toMatch(/\bmagic\b/i);
    expect(home).not.toContain('\u2014');
    expect(EXPLORER).not.toContain('See how it works');
  });

  it('primary opens the Sandbox, and /studio is the empty canvas with tools', () => {
    const workspace = read('pages/StudioWorkspace.jsx');
    expect(workspace).toContain('<StudioCanvas');
    expect(workspace).not.toContain('Navigate to="/sandbox"');
    expect(hero).toContain('to="/sandbox"');
    expect(hero).toContain('Build a covenant');
    expect(hero).not.toContain('Start Building');
    expect(hero).not.toContain('Open Studio');
    expect(hero).not.toContain('to="/studio"');
    expect(EXPLORER).toContain('href="#explorer-results"');
    expect(EXPLORER).toContain('covex-first-screen');
    expect(EXPLORER).toContain('min-h-[calc(100dvh-4rem)]');
    expect(EXPLORER).toContain('firstScreenRef');
    expect(EXPLORER).toContain('scroll-mt-[4rem]');
    expect(EXPLORER).not.toContain('aria-label="Filter by kind"');
    expect(EXPLORER).not.toContain('id="covenant-type-panel"');
    expect(EXPLORER).not.toContain('Search by any word, kind, or address'); // empty field, aria-label Search
    expect(EXPLORER).toContain('data-community-hook="1"');
    expect(EXPLORER).toContain('Explore live events');
    expect(EXPLORER).toContain('className="covex-community-cta-kaspa">live events</span>');
    expect(EXPLORER).toContain('<CovenantDiagram />');
    expect(EXPLORER).not.toContain('On Covex');
    expect(EXPLORER).not.toContain('covex-community-cta-kicker');
    expect(EXPLORER).not.toContain('Live interfaces on funded locks. Open any of them.');
    expect(EXPLORER).toContain('data-community-hook="1"');
    expect(EXPLORER).toContain('covex-community-cta');
    expect(EXPLORER).toContain('lg:self-end');
    expect(EXPLORER).not.toContain('lg:self-center');
    expect(EXPLORER).toContain('lg:flex-1');
    expect(EXPLORER).toContain('lg:items-stretch');
    expect(EXPLORER).toContain('aria-label="Explore live events"');
    expect(EXPLORER).toContain('covex-community-cta-arrow covex-scroll-cue');
    expect(EXPLORER).toContain('covex-community-cta-chevron covex-scroll-cue');
    expect(EXPLORER).toContain('hidden md:block');
    expect(EXPLORER).toContain('md:hidden');
    expect(EXPLORER).toContain('lg:grid-cols-[minmax(0,32rem)_minmax(0,1fr)]');
    expect(EXPLORER).toContain('stroke="#49eacb"');
    expect(EXPLORER).not.toContain('stroke="#d63031"');
    expect(EXPLORER).not.toContain('Explore interactive covenants built by the');
    const css = read('index.css');
    const cta = css.slice(css.indexOf('.covex-community-cta {'), css.indexOf('.covex-community-cta-arrow'));
    expect(cta).toContain('background: transparent');
    expect(cta).toContain('border: 0');
    expect(cta).toContain('color: #f7f8fa');
    expect(cta).toContain('.covex-community-cta-kaspa');
    expect(cta).toContain('color: #49eacb');
    expect(cta).toContain('text-align: left');
    expect(cta).toContain('clamp(1.45rem, 2.8vw + 0.5vh, 2.15rem)');
    expect(cta).not.toContain('border: 1px solid');
    expect(cta).not.toContain('#d63031');
    expect(cta).not.toContain('#ff5a52');
    const arrow = css.slice(css.indexOf('.covex-community-cta-arrow'), css.indexOf('.explorer-search-shell:focus-within'));
    expect(arrow).toContain('rgba(73, 234, 203, 0.45)');
    expect(hero).toContain('Build a covenant');
    expect(hero).not.toContain('Start Building');
    expect(hero).toContain('Build a contract in');
    expect(hero).toContain('Kaspa checks the spending rules');
    expect(hero).toContain('design its interface in Studio');
    expect(hero).not.toContain('and publish it all with one signature.');
    expect(hero).toContain('SilverScript');
    expect(hero).toContain('<br />');
    expect(hero).not.toContain('Index every covenant, interact with any of them, or design and verify your own.');
    expect(hero).not.toContain('Non-custodial. Mainnet covenants on Kaspa.');
    expect(hero).toContain('gap-3');
    expect(hero).toContain('min-h-12');
    expect(hero).toContain('rounded-2xl');
    expect(hero).toContain('covex-build-cta');
    expect(hero).not.toContain('shimmer'); // owner: a plain button, no sweep or blur behind it
    expect(read('styles/covex-ds.css')).toContain('backdrop-filter: none !important');
    expect(EXPLORER).toContain('max-w-6xl mx-auto');
    expect(EXPLORER).toContain('min-w-0 flex-col justify-center py-4 text-left');
    const copyAt = EXPLORER.indexOf('Covenants on<br');
    expect(copyAt).toBeGreaterThan(-1);
    expect(EXPLORER).not.toContain('Covenants for');
    const copyPanel = EXPLORER.slice(EXPLORER.lastIndexOf('<div className="isolate relative z-10 flex h-full min-w-0', copyAt), EXPLORER.indexOf('Build a covenant', copyAt));
    expect(copyPanel).not.toContain('bg-[#12161e]');
    expect(copyPanel).not.toContain('backdrop-blur');
    expect(EXPLORER).not.toContain('shadow-[0_0_40px_28px_#07080c]');
    expect(hero).toContain('variant="kaspa"');
    const app = read('App.jsx');
    expect(read('pages/Chess.jsx')).not.toContain('setHostedSite');
    expect(read('pages/TicTacToe.jsx')).not.toContain('setHostedSite');
    expect(app).toContain("location.pathname === '/' && !siteMode");
    expect(app).toContain('path="/sandbox"');
    expect(app).toContain('path="/recover"');
    expect(EXPLORER).toContain('id="explorer-results"');
    const doorAt = EXPLORER.lastIndexOf('Build a covenant');
    const door = EXPLORER.slice(doorAt - 800, doorAt + 80);
    expect(doorAt).toBeGreaterThan(-1);
    expect(door).toContain('to="/sandbox"');
    // 2026-11-23: one button, no box around it. The mint fill
    // and 48px height live in index.css under a.covex-build-door.
    expect(door).toContain('covex-build-door');
    expect(door).not.toContain('bg-[#12161e]');
    expect(door).not.toContain('bg-[#111111]');
    expect(door).not.toContain('ShieldCheck');
    expect(door).not.toContain('ArrowRight');
    expect(EXPLORER).not.toContain('Prefer a consensus-enforced primitive? Deploy one directly.');
    expect(EXPLORER).not.toContain('ShieldCheck');
  });
});

describe('Explore catalog is read fresh', () => {
  it('keeps no session snapshot or TTL for Studio pages', () => {
    expect(EXPLORER).not.toContain('sessionStorage');
    expect(EXPLORER).not.toContain('STUDIO_CATALOG_TTL_MS');
    expect(EXPLORER).not.toContain('cachedAt');
    expect(EXPLORER).toContain('askedRef');
  });
});

describe('Explore chrome', () => {
  it('uses live counts without a second holding-funds line', () => {
    expect(EXPLORER).not.toContain('HOLDING FUNDS');
    expect(EXPLORER).not.toContain('Holding funds');
    expect(EXPLORER).not.toContain('${exactCount(listTotal)} in this view');
    expect(EXPLORER).not.toContain('<HeroStats');
    expect(EXPLORER).not.toContain('9,866');
    // 2026-11-23: no count in the filter row (no totals).
    expect(EXPLORER).not.toContain('exactCount(interactiveShown)');
    expect(EXPLORER).not.toContain('Interactive is above Indexed. Both counts stay as the index returned them.');
  });

  it('has no Open and Spent list filters and no Indexed tab', () => {
    expect(EXPLORER).toContain('Indexed: this output is on record here, but its redeem script is not, so Covex cannot spend it.');
    expect(EXPLORER).not.toContain('covex-mint-control'); // the Open and Spent chips are gone
    expect(EXPLORER).not.toContain('border-[#49eacb] bg-[#49eacb] text-black');
    expect(EXPLORER).toContain('const interactiveShown = publicEvents.length');
    expect(EXPLORER).not.toContain("['indexed', 'Indexed'");
  });

  it('labels the filters, keeps their values, and reserves the search field', () => {
    expect(EXPLORER).not.toContain("'Kind'");
    expect(EXPLORER).not.toContain('aria-label="Funding"');
    expect(EXPLORER).not.toContain("['verified', 'Open'");
    expect(EXPLORER).not.toContain("['spent', 'Spent'");
    expect(EXPLORER).not.toContain("label: 'All'");
    expect(EXPLORER).not.toContain('All funding');
    expect(EXPLORER).toContain('id="explorer-search"');
    expect(controls).not.toContain('Search by any word');
    expect(controls).toContain('aria-label="Search"');
    expect(controls).not.toContain('type="submit"'); // no visible Search word, Enter submits the form
    expect(controls).not.toContain('raffle, basketball');
    expect(controls).not.toContain('focus-within:ring');
    expect(controls).not.toContain('focus-visible:ring');
    expect(controls).toContain('type="text"');
    expect(controls).toContain('text-[#f7f8fa] caret-[#f7f8fa]');
    expect(controls).not.toContain('tracking-wide text-white'); // no visible Search word
    expect(controls).not.toContain('text-white/70');
    expect(controls).not.toContain('disabled:opacity-40');
    expect(EXPLORER).toContain('id="explorer-search"');
    expect(EXPLORER).toContain('explorer-search-shell');
    expect(EXPLORER).not.toContain('border-white/70 bg-transparent px-4');
    expect(EXPLORER).not.toContain('bg-[#10131a]');
    expect(EXPLORER).not.toContain('<span>Try:</span>');
    expect(EXPLORER).not.toContain('id="covenant-sort"');
    expect(EXPLORER).not.toContain('Tier, then value');
    expect(EXPLORER).toContain('expandSearchQuery');
    // Owner rule t55u: search finds no house pages or tables.
    expect(EXPLORER).not.toContain('namedEventIdsFor');
    expect(EXPLORER).not.toContain('standingHitsFor');
    expect(EXPLORER).toContain('!HOUSE_COVENANT_IDS.has(bareTx(row?.tx_id))');
    expect(EXPLORER).toContain('rankSearchRows');
    expect(EXPLORER).toContain('isOutdatedSearchId');
    expect(EXPLORER).toContain('No covenants match this search.');
    expect(EXPLORER).toContain('No results');
    expect(EXPLORER).toContain('Covex is on Kaspa. That address is not a Kaspa address, so it has no results here.');
    expect(EXPLORER).not.toContain('Kaspa mainnet address');
    const filterRow = EXPLORER.slice(
      EXPLORER.indexOf('<div className="explorer-toolbar'),
      EXPLORER.indexOf('{/* SEARCH TAB */}'),
    );
    expect(filterRow).not.toContain('bg-[var(--ds-surface-2)]');
    expect(filterRow).toContain('bg-transparent');
    expect(filterRow).not.toContain('covex-mint-control'); // the Open and Spent chips are gone
    expect(filterRow).not.toContain('explorer-funding'); // the Open and Spent group is gone
    expect(filterRow).toContain('explorer-search-form');
    expect(filterRow).not.toContain('explorer-slot-count m-0');
    // For this one placement the live event
    // count sits next to the search bar, from the same list the grid renders (publicEvents).
    expect(filterRow).toContain('explorer-live-count');
    expect(filterRow).toContain("{publicEvents.length} live {publicEvents.length === 1 ? 'event' : 'events'}");
    expect(filterRow).toContain('{liveCountReady ? (');
    expect(filterRow).not.toContain('border-[#49eacb] bg-[#49eacb]/[0.12]');
    expect(filterRow).not.toContain('bg-[#0c0e14]/75');
    expect(filterRow).not.toContain('live website');
    expect(filterRow).not.toContain('order-last m-0 basis-auto');
    const countCss = read('index.css').slice(read('index.css').indexOf('.explorer-toolbar-count'));
    expect(countCss).toContain('background: rgba(10, 14, 18, 0.42)');
    expect(countCss).toContain('backdrop-filter: blur(28px) saturate(1.4)');
    expect(countCss).toContain('width: fit-content');
    expect(countCss).not.toContain('rgba(12, 14, 20, 0.82)');
    const searchCss = read('index.css').slice(read('index.css').indexOf('.explorer-search-shell {'), read('index.css').indexOf('.explorer-toolbar {'));
    expect(searchCss).toContain('border: 1px solid rgba(73, 234, 203, 0.8)');
    expect(searchCss).toContain('border-radius: 1rem');
    expect(read('index.css')).toMatch(/\.explorer-search-form\s*\{[^}]*width:\s*min\(100%,\s*22rem\)/s);
    expect(filterRow).not.toContain('focus-visible:ring-[#49eacb]'); // that focus ring belonged to the Open and Spent chips
  });

  it('uses search as the kind filter and does not render a kind list', () => {
    expect(EXPLORER).not.toContain('Filter by kind');
    expect(EXPLORER).not.toContain('id="covenant-type-panel"');
    expect(EXPLORER).not.toContain('kind-sheet');
    expect(EXPLORER).not.toContain('KIND_GROUPS');
    expect(EXPLORER).not.toContain('All kinds');
    expect(EXPLORER).not.toContain('activeCategory');
    expect(EXPLORER).toContain('kindStemsFromRows');
    expect(EXPLORER).toContain('searchResultGroups');
    expect(EXPLORER).toContain('h-11 min-h-11');
    const filterRow = EXPLORER.slice(
      EXPLORER.indexOf('<div className="explorer-toolbar'),
      EXPLORER.indexOf('{/* SEARCH TAB */}'),
    );
    expect(filterRow).not.toContain('max-w-3xl');
    expect(filterRow).not.toContain('max-h-[60vh]');
    expect(filterRow).not.toContain('overflow-y-auto');
  });
});

describe('the share card matches the hero', () => {
  const HONEST = 'The studio for Kaspa covenants. Write the rules in SilverScript, build the event interface in Studio and publish both with one signature.';
  const JSON_LD_SITE = 'Live covenant events on Kaspa and the Studio to build your own. Every event holds real KAS under rules enforced by Kaspa consensus, never by Covex.';
  const indexHtml = readFileSync(join(srcRoot, '../index.html'), 'utf8');
  const manifest = readFileSync(join(srcRoot, '../public/manifest.json'), 'utf8');
  const routeMeta = read('components/RouteMeta.jsx');
  const shareCards = read('lib/shareCards.js');

  it('uses one description on the shell, the card, and the install manifest', () => {
    expect(shareCards).toContain(HONEST);
    expect(indexHtml).toContain(`<meta name="description" content="${HONEST}" />`);
    expect(indexHtml).toContain(`<meta property="og:description" content="${HONEST}" />`);
    expect(indexHtml).toContain(`<meta name="twitter:description" content="${HONEST}" />`);
    expect(manifest).toContain('"description": "The studio for Kaspa covenants. Write the rules in SilverScript, build the event interface in Studio and publish both with one signature."');
    // JSON-LD is application/ld+json: the browser never runs it, so the CSP hash gate
    // (scripts/check-csp-inline-hashes.mjs) ignores it and its text can change freely.
    expect(indexHtml).toContain(`"description": "${JSON_LD_SITE}"`);
    for (const text of [indexHtml, manifest, routeMeta]) {
      expect(text).not.toContain('interact with any of them');
      expect(text).not.toContain('Index every covenant');
    }
    const themeScript = indexHtml.slice(indexHtml.indexOf('<script>try{var d=document.documentElement;'), indexHtml.indexOf('</script>'));
    expect(themeScript).toContain("d.setAttribute('data-theme','dark')");
  });

  it('keeps a short tab name and a real icon while the share title stays long', () => {
    expect(indexHtml).toContain('<title>Covex</title>');
    expect(indexHtml).toContain('name="apple-mobile-web-app-title" content="Covex"');
    expect(indexHtml).toContain('rel="icon" href="/favicon.ico?v=icon1004"');
    expect(indexHtml).toContain('href="/apple-touch-icon.png"');
    expect(indexHtml).toContain('content="Covex: Build, publish and play covenant events on Kaspa"');
    expect(routeMeta).toContain("import { SITE_TAB_TITLE } from '../siteRules.js'");
    expect(read('siteRules.js')).toContain("export const SITE_TAB_TITLE = 'Covex'");
    // Pre-made pages are removed (t42u): no route meta for them.
    for (const gone of ['/vault', '/predict', '/raffle', '/raffle/', '/chess', '/markets', '/zk-market', '/pools']) {
      expect(shareCards).not.toContain(`{ p: '${gone}',`);
    }
    expect(shareCards).toContain("export const SHARE_TITLE = 'Covex: Build, publish and play covenant events on Kaspa'");
    expect(routeMeta).toContain('document.title = SITE_TAB_TITLE;');
    expect(routeMeta).toContain("setAttribute('content', shareTitle)");
    expect(manifest).toContain('"theme_color": "#05050A"');
    expect(manifest).toContain('/covex-logo-maskable-512.png?v=icon1004');
    expect(manifest).toContain('"protocol": "web+covex"');
    expect(manifest).toContain('focus-existing');
    expect(manifest).not.toContain('#49EACB');
    expect(indexHtml).toContain('property="og:image" content="%SITE_ORIGIN%/og/v3/main.png"');
    expect(indexHtml).toContain('name="twitter:image" content="%SITE_ORIGIN%/og/v3/main.png"');
    expect(indexHtml).toContain('name="twitter:card" content="summary_large_image"');
    expect(indexHtml).toContain('property="og:image:width" content="1200"');
    expect(indexHtml).toContain('property="og:image:height" content="630"');
    expect(indexHtml).toContain('og/v3/main.png');
    expect(indexHtml).toContain('summary_large_image');
  });
});

describe('event lock lines stay in KAS', () => {
  it('does not put a dollar, fiat unit, or spot quote on the lock line', () => {
    expect(eventCardTvl('Reading the lock')).toBe('-');
    expect(eventCardTvl('0 KAS')).toBe('0 KAS');
    expect(eventCardTvl('$12.00')).toBe('-');
    expect(eventCardTvl('12 KAS')).toBe('12 KAS');
    expect(lockedValueFoot(null)).toBe('Reading the lock');
    expect(lockedValueFoot(0)).toBe('0 KAS');
    expect(lockedValueFoot(3)).not.toMatch(/\$|USD|\bspot\b/i);
    expect(eventCardStatus('Open')).toBe('Open');
    // Owner rule t55u: the house market and standing cards are gone, with their ticket copy.
    expect(EXPLORER).not.toContain('function StudioMarketCard');
    expect(EXPLORER).not.toContain('function StandingEventCard');
    expect(EXPLORER).not.toContain('to="/chess"');
    expect(EXPLORER).not.toContain('MAKER_STANDING');
    expect(EXPLORER).not.toContain('OUTCOME_STANDING');
    expect(EXPLORER).not.toContain('New tickets stay closed.');
    expect(EXPLORER).not.toContain('marketLifecycleLabel');
    expect(EXPLORER).not.toMatch(/foot=\{[^}]*USD/);
  });
});

describe("hero Kaspa word has no halo", () => {
  it("is flat mint, with no drop-shadow, text-shadow, or clipped-gradient glow", () => {
    const ds = read("styles/covex-ds.css");
    const start = ds.indexOf("html .instrument-page .covex-first-screen .covex-hook-kaspa {");
    expect(start).toBeGreaterThan(-1);
    const block = ds.slice(start, ds.indexOf("}", start) + 1);
    expect(block).toContain("color: #49eacb");
    expect(block).toContain("-webkit-text-fill-color: #49eacb");
    expect(block).toContain("filter: none");
    expect(block).toContain("text-shadow: none");
    expect(block).not.toContain("drop-shadow");
    expect(block).not.toContain("background-clip: text");
    expect(block).not.toContain("-webkit-text-fill-color: transparent");
    const later = ds.slice(ds.indexOf("}", start) + 1);
    expect(later).not.toMatch(/covex-hook-kaspa[^{]*{[^}]*drop-shadow/);
  });
});

describe('Explore live event count next to the search bar', () => {
  it('counts the same live set the grid renders and waits until that list has answered', () => {
    expect(EXPLORER).toContain('const liveCountReady = !listBusy && cardsShown && !loading && !!studioCatalog.settled');
    expect(EXPLORER).toContain('!creatorEvents.loading && !creatorEvents.failed;');
    const HOOK = read('lib/platform/useCreatorEvents.js');
    expect(HOOK).toContain('failed: true');
  });
  it('is plain text with no box, border or fill over the DAG', () => {
    const css = read('index.css');
    const at = css.indexOf('.explorer-toolbar-count.explorer-live-count {');
    expect(at).toBeGreaterThan(0);
    const rule = css.slice(at, css.indexOf('}', at));
    expect(rule).toContain('border: 0');
    expect(rule).toContain('background: transparent');
  });
});
