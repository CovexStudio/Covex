import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as e } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { installBrowserEnvStub } from '../../__tests__/helpers/browserEnvStub.js';
import IntentPaths from '../../components/IntentPaths.jsx';
import { DiscoveryTools } from '../DiscoveryTools.jsx';
import { eventCardTvl, eventCardStatus } from '../../lib/eventOrder.js';
import { lockedValueFoot } from '../../lib/standingEvents.js';

// Homepage hero, the four doors, and Explore chrome. Render is static markup.
// A laptop viewport and a real scroll are not available in this runner.

const srcRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => readFileSync(join(srcRoot, rel), 'utf8');
const EXPLORER = read('pages/Explorer.jsx');
const INTENT = read('components/IntentPaths.jsx');
const hero = EXPLORER.slice(EXPLORER.indexOf('<h1'), EXPLORER.indexOf('See what the'));
const controls = EXPLORER.slice(EXPLORER.indexOf('id="explorer-search"'), EXPLORER.indexOf('{/* SEARCH TAB */}'));

beforeAll(() => { installBrowserEnvStub(); });

describe('home hero doors and CTAs', () => {
  const listing = ({total = 2, home = true, ended = true, query = '', saved = false} = {}) => {
    const directory = {filters:{query, ended, saved}, total, matches:1, rows:[{}], mutes:{}, display:{count:String}};
    return renderToStaticMarkup(e(MemoryRouter, null, e(DiscoveryTools, {directory, home, ready:true})));
  };
  it('opens the corresponding public event view and counts only that status', () => {
    const ended = listing();
    expect(ended).toContain('2 ended events');
    expect(ended).toContain('href="/explore#events?view=ended"');
    expect(ended).not.toContain('live events');
    expect(listing({total:1, home:false})).toContain('1 ended event');
    expect(listing({ended:false})).toContain('href="/explore"');
    expect(listing({ended:false, home:false})).not.toContain('community-directory');
  });
  it('keeps filtered counts local without a link that discards or exposes the selection', () => {
    for (const html of [listing({query:'private search text'}), listing({saved:true})]) {
      expect(html).toContain('1 of 2 ended events');
      expect(html).not.toContain('community-directory');
      expect(html).not.toContain('private search text');
    }
  });
  const html = () => renderToStaticMarkup(e(MemoryRouter, null, e(IntentPaths)));

  it('renders the four canonical titles, bodies, and targets', () => {
    const out = html();
    expect(out.match(/<a\b/g)).toHaveLength(4);
    expect(out).toContain('Build a covenant');
    expect(out).toContain('Claim a covenant');
    expect(out).toContain('Recover funds');
    expect(out).toContain('See live events');
    expect(out).toContain('href="/build"');
    expect(out).toContain('href="/build#claim"');
    expect(out).toContain('href="/recover"');
    expect(out).toContain('href="/explore"');
    expect(INTENT).toContain('min-h-11');
    expect(out.match(/class="covex-build-link"/g)).toHaveLength(1);
    expect(out).not.toMatch(/intent-card|cvx-sheet/);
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

  it('keeps Studio instructions out of the results and its actions available in Studio', () => {
    const results = EXPLORER.slice(EXPLORER.indexOf('id="explorer-results"'));
    expect(results).not.toMatch(/studio-project-links|Studio projects|In Studio,|Design without a wallet|Approve funding and publication separately/);
    expect(results).not.toMatch(/to="\/studio\?(new|import)=1"/);
    expect(read('styles/covex-ds.css')).not.toContain('.studio-project-links');
    const studio = read('pages/studio-ide/LocalGallery.jsx');
    expect(studio).toContain('Start blank');
    expect(studio).toContain('Import project');
  });

  it('keeps Roadmap in Docs and Developers while every social footer stays consistent', () => {
    const app = read('App.jsx');
    const footers = app.match(/<footer\b[\s\S]*?<\/footer>/g);
    expect(footers).toHaveLength(1);
    const [footer] = footers;
    expect(footer).not.toMatch(/roadmap|navSec/i);
    expect(footer.match(/<(?:Link|a)\b/g)).toHaveLength(3);
    expect(read('components/LearnMenu.jsx')).toContain("['Roadmap', '/roadmap']");
    expect(read('pages/Developers.jsx')).toContain('to="/roadmap"');
    expect(read('pages/Readme.jsx')).toContain('to="/roadmap"');
    expect(app).toContain('<Route path="/roadmap"');
    expect(footer).toContain('https://github.com/CovexStudio');
    expect(footer).toContain('https://x.com/covexstudio');
  });

  it('primary opens Build, and /studio is the empty canvas with tools', () => {
    const workspace = read('pages/StudioWorkspace.jsx');
    expect(workspace).toContain('<StudioCanvas');
    expect(workspace).not.toContain('Navigate to="/sandbox"');
    expect(read('pages/studio-ide/StudioLanding.jsx')).toContain('<IdePicker');
    expect(read('pages/studio-ide/IdePicker.jsx')).toContain('<LocalGallery');
    const gallery=read('pages/studio-ide/LocalGallery.jsx');
    expect(gallery).toContain('Start blank');
    expect(gallery).toContain('Import project');
    expect(gallery).not.toMatch(/StudioExample|Nightwalk|Open example/);
    expect(hero).toContain('to="/build"');
    expect(hero).toContain('Build your own Covenant');
    expect(hero).not.toContain('Start Building');
    expect(hero).not.toContain('Open Studio');
    expect(hero).not.toContain('to="/studio"');
    expect(EXPLORER).toContain('href="#explorer-results"');
    // On a slow return from Studio the temporary list may disappear mid-jump.
    const jump = EXPLORER.slice(EXPLORER.indexOf('href="#explorer-results"'), EXPLORER.indexOf('<h2 className="covex-community-cta-copy"'));
    expect(jump).toContain("liveCountReady && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches");
    expect(jump).toContain("behavior: smooth ? 'smooth' : 'instant'");
    expect(jump.indexOf('node.focus({ preventScroll: true })')).toBeGreaterThan(-1);
    expect(jump.indexOf('node.scrollIntoView')).toBeGreaterThan(jump.indexOf('node.focus'));
    const listingTools = read('pages/DiscoveryTools.jsx');
    expect(listingTools).toContain('<Link className="community-directory" to={eventFilterLink({ended})}>');
    expect(listingTools).toContain('Explore events');
    expect(EXPLORER).toContain('covex-first-screen');
    expect(EXPLORER).toContain('min-h-[calc(100dvh-4rem)]');
    expect(EXPLORER).toContain('firstScreenRef');
    // Account for the fixed header exactly once when jumping to listings.
    expect(read('index.css')).toContain('scroll-padding-top: calc(4rem + 20px)');
    expect(EXPLORER).not.toMatch(/id="explorer-results"[^>]+scroll-mt-/);
    expect(read('index.css')).toMatch(/#explorer-results\s*\{\s*scroll-margin-top:\s*env\(safe-area-inset-top, 0px\)/);
    expect(EXPLORER).not.toContain('aria-label="Filter by kind"');
    expect(EXPLORER).not.toContain('id="covenant-type-panel"');
    expect(EXPLORER).not.toContain('Search by any word, kind, or address'); // empty field, aria-label Search
    expect(EXPLORER).toContain('data-community-hook="1"');
    expect(EXPLORER).toContain('See what the');
    expect(EXPLORER).toContain('className="covex-community-cta-kaspa">Kaspa</span> community');
    expect(EXPLORER).toContain('has built');
    expect(EXPLORER).not.toContain('On Covex');
    expect(EXPLORER).not.toContain('covex-community-cta-kicker');
    expect(EXPLORER).not.toContain('Live interfaces on funded locks. Open any of them.');
    expect(EXPLORER).toContain('data-community-hook="1"');
    expect(EXPLORER).toContain('covex-community-cta');
    expect(EXPLORER).toContain('lg:self-end');
    expect(EXPLORER).not.toContain('lg:self-center');
    expect(EXPLORER).toContain('lg:flex-1');
    expect(EXPLORER).toContain('lg:items-stretch');
    expect(EXPLORER).toContain('See what the<br />');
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
    // The entire link already has a focus ring, including its arrow.
    expect(css).not.toMatch(/\.covex-community-cta:focus-visible\s+\.covex-community-cta-copy\s*\{[^}]*outline\s*:/);
    expect(cta).toContain('color: #49eacb');
    expect(cta).toContain('text-align: left');
    expect(cta).toContain('clamp(1.45rem, 2.8vw + 0.5vh, 2.15rem)');
    expect(cta).not.toContain('border: 1px solid');
    expect(cta).not.toContain('#d63031');
    expect(cta).not.toContain('#ff5a52');
    const arrow = css.slice(css.indexOf('.covex-community-cta-arrow'), css.indexOf('.explorer-search-shell:focus-within'));
    expect(arrow).toContain('rgba(73, 234, 203, 0.45)');
    expect(hero).toContain('Build your own Covenant');
    expect(hero).not.toContain('Start Building');
    expect(hero).toContain('Write spending rules in');
    expect(hero).toContain('Kaspa enforces them.');
    expect(hero).not.toContain('one signature');
    expect(hero).toContain('SilverScript');
    expect(hero).toContain('<br />');
    expect(hero).not.toContain('Index every covenant, interact with any of them, or design and verify your own.');
    expect(hero).not.toContain('Non-custodial. Mainnet covenants on Kaspa.');
    expect(hero).toContain('gap-3');
    const style=read('styles/covex-ds.css');
    const action=style.slice(style.indexOf('a.covex-build-link {'),style.indexOf('/* Scroll cue:'));
    expect(action).toContain('min-block-size: max(48px, 3rem)');
    expect(action).toContain('border-radius:');
    expect(action).toContain('inline-size: max-content');
    // The arrow must reserve intrinsic room or Firefox wraps the label.
    expect(action).toMatch(/a\.covex-build-link::after\s*\{[^}]*inline-size:\s*1\.25em;[^}]*flex:\s*0 0 1\.25em;/);
    expect(read('pages/portfolio.css')).toMatch(/\.cv-public \.cv-empty \.covex-build-link\s*\{\s*margin-block-start:\s*16px/);
    expect(action).toContain('max-inline-size: 100%');
    expect(action).toContain('focus-visible');
    expect(action).toContain('prefers-reduced-motion: no-preference');
    expect(hero).toContain('covex-build-link');
    expect(hero).not.toContain('shimmer'); // owner: a plain button, no sweep or blur behind it
    expect(read('styles/covex-ds.css')).toContain('backdrop-filter: none !important');
    expect(EXPLORER).toContain('max-w-6xl mx-auto');
    expect(EXPLORER).toContain('min-w-0 flex-col justify-center py-4 text-left');
    const copyAt = EXPLORER.indexOf('Covenants on<br');
    expect(copyAt).toBeGreaterThan(-1);
    expect(EXPLORER).not.toContain('Covenants for');
    const copyPanel = EXPLORER.slice(EXPLORER.lastIndexOf('<div className="isolate relative z-10 flex h-full min-w-0', copyAt), EXPLORER.indexOf('Build your own Covenant', copyAt));
    expect(copyPanel).not.toContain('bg-[#12161e]');
    expect(copyPanel).not.toContain('backdrop-blur');
    expect(EXPLORER).not.toContain('shadow-[0_0_40px_28px_#07080c]');
    expect(action).toContain('var(--cx-mint');
    expect(action).not.toMatch(/shimmer|blur\(/);
    expect(hero).not.toContain('animate-[slide-up');
    const targets = EXPLORER.match(/<Link to="\/build" className="covex-build-link">Build a covenant<\/Link>/g);
    expect(targets).toHaveLength(3);
    expect(EXPLORER.match(/<Link to="\/build" className="covex-build-link">Build your own Covenant<\/Link>/g)).toHaveLength(2);
    expect(read('pages/AddressPortfolio.jsx')).toContain(targets[0]);
    const app = read('App.jsx');
    expect(read('pages/Chess.jsx')).not.toContain('setHostedSite');
    expect(read('pages/TicTacToe.jsx')).not.toContain('setHostedSite');
    expect(app).toContain("location.pathname === '/' && !siteMode");
    expect(app).toContain('path="/sandbox"');
    expect(app).toContain('path="/recover"');
    expect(EXPLORER).toContain('id="explorer-results"');
    const doorAt = EXPLORER.lastIndexOf('Build your own Covenant');
    const door = EXPLORER.slice(doorAt - 800, doorAt + 80);
    expect(doorAt).toBeGreaterThan(-1);
    expect(door).toContain('to="/build"');
    expect(door).toContain('covex-build-link');
    expect(door).toContain('explore-build-band');
    expect(door).not.toMatch(/glass-panel|btn-shimmer/);
    expect(door).not.toContain('bg-[#12161e]');
    expect(door).not.toContain('bg-[#111111]');
    expect(door).not.toContain('ShieldCheck');
    expect(door).not.toContain('ArrowRight');
    expect(EXPLORER).not.toContain('Prefer a consensus-enforced primitive? Deploy one directly.');
    expect(EXPLORER).not.toContain('ShieldCheck');
  });
});

it('gives the opening screen one Build action and one jump to the listings', () => {
  expect(hero.match(/<Link\s/g)).toHaveLength(1);
  expect(hero.match(/<a\s/g)).toHaveLength(1);
  expect(hero.match(/<p\s/g)).toHaveLength(1);
  expect(hero).toContain('href="#explorer-results"');
  expect(hero).not.toMatch(/studio-options|studio-consent|community-directory|studio\?new|studio\?import/);
  expect(hero.indexOf('Build your own Covenant')).toBeLessThan(hero.indexOf('data-community-hook'));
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
    expect(controls).toContain('aria-label="Search covenants by title, creator, address or ID"');
    expect(controls).not.toContain('type="submit"'); // no visible Search word, Enter submits the form
    expect(controls).not.toContain('raffle, basketball');
    expect(controls).not.toContain('focus-within:ring');
    expect(controls).not.toContain('focus-visible:ring');
    expect(controls).toContain('type="search"');
    expect(controls).toContain('placeholder="Search covenants"');
    expect(controls).not.toContain('tracking-wide text-white'); // no visible Search word
    expect(controls).not.toContain('text-white/70');
    expect(controls).not.toContain('disabled:opacity-40');
    expect(EXPLORER).toContain('id="explorer-search"');
    expect(EXPLORER).toContain('ev-search-shell');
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
      EXPLORER.indexOf('<DiscoveryTools directory='),
      EXPLORER.indexOf('{/* SEARCH TAB */}'),
    );
    const directory=read('pages/DiscoveryTools.jsx');
    expect(filterRow).toContain('className="ev-search"');
    expect(filterRow).toContain('ready={liveCountReady}');
    expect(filterRow.match(/id="explorer-search"/g)).toHaveLength(1);
    expect(filterRow).not.toMatch(/explorer-live-count|covex-mint-control|explorer-funding/);
    expect(directory).not.toMatch(/<select|Sort events|Newest first|Name, A to Z/);
    expect(directory).toContain('<Heading className="sr-only"');
    expect(directory).toContain('listingCount(total,matches,filtered,display.count,ended)');
    expect(directory).toContain('data-listed-count={ready&&!failed?total:undefined}');
    expect(directory).not.toMatch(/Card estimate|Search all listings|How are listings ordered/);
    const css=read('pages/discoveryTools.css');
    expect(css).toContain('.ev-search-shell:focus-within');
    expect(css).toMatch(/#explorer-search:focus[^}]*outline:none!important/);
    expect(css).toContain('minmax(0,1fr) auto');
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
      EXPLORER.indexOf('<DiscoveryTools directory='),
      EXPLORER.indexOf('{/* SEARCH TAB */}'),
    );
    expect(filterRow).not.toContain('max-w-3xl');
    expect(filterRow).not.toContain('max-h-[60vh]');
    expect(filterRow).not.toContain('overflow-y-auto');
  });
});

describe('the share card matches the hero', () => {
  const HONEST = 'Write, compile, test and fund a Kaspa covenant in Build. Design, preview and publish its event interface in Studio.';
  const JSON_LD_SITE = 'Explore published events on Kaspa. Review available source, spending conditions and funding evidence before participating.';
  const indexHtml = readFileSync(join(srcRoot, '../index.html'), 'utf8');
  const manifest = readFileSync(join(srcRoot, '../public/manifest.json'), 'utf8');
  const routeMeta = read('components/RouteMeta.jsx');
  const shareCards = read('lib/shareCards.js');

  it('uses one description on the shell, the card, and the install manifest', () => {
    expect(shareCards).toContain(HONEST);
    expect(indexHtml).toContain(`<meta name="description" content="${HONEST}" />`);
    expect(indexHtml).toContain(`<meta property="og:description" content="${HONEST}" />`);
    expect(indexHtml).toContain(`<meta name="twitter:description" content="${HONEST}" />`);
    expect(manifest).toContain('"description": "Write, compile, test and fund a Kaspa covenant in Build. Design, preview and publish its event interface in Studio."');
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

  it('keeps a short tab name and a real icon alongside the homepage share title', () => {
    expect(indexHtml).toContain('<title>Covex</title>');
    expect(indexHtml).toContain('name="apple-mobile-web-app-title" content="Covex"');
    expect(indexHtml).toContain('rel="icon" href="/favicon.ico?v=icon1004"');
    expect(indexHtml).toContain('href="/apple-touch-icon.png"');
    expect(indexHtml).toContain('content="Interactive Covenants on Kaspa"');
    expect(routeMeta).toContain("import { SITE_TAB_TITLE } from '../siteRules.js'");
    expect(read('siteRules.js')).toContain("export const SITE_TAB_TITLE = 'Covex'");
    // Pre-made pages are removed (t42u): no route meta for them.
    for (const gone of ['/vault', '/predict', '/raffle', '/raffle/', '/chess', '/markets', '/zk-market', '/pools']) {
      expect(shareCards).not.toContain(`{ p: '${gone}',`);
    }
    expect(shareCards).toContain("export const SHARE_TITLE = 'Interactive Covenants on Kaspa'");
    expect(routeMeta).toContain('document.title = SITE_TAB_TITLE;');
    expect(routeMeta).toContain("setAttribute('content', shareTitle)");
    expect(manifest).toContain('"theme_color": "#05050A"');
    expect(manifest).toContain('/covex-logo-maskable-512.png?v=icon1004');
    expect(manifest).toContain('"protocol": "web+covex"');
    expect(manifest).toContain('focus-existing');
    expect(manifest).not.toContain('#49EACB');
    expect(indexHtml).toContain('property="og:image" content="%SITE_ORIGIN%/og/v5/main.png"');
    expect(indexHtml).toContain('name="twitter:image" content="%SITE_ORIGIN%/og/v5/main.png"');
    expect(indexHtml).toContain('name="twitter:card" content="summary_large_image"');
    expect(indexHtml).toContain('property="og:image:width" content="1200"');
    expect(indexHtml).toContain('property="og:image:height" content="630"');
    expect(indexHtml).toContain('og/v5/main.png');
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
