import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Render } from '@measured/puck';
import { puckConfig } from '../puckConfig.jsx';

// ODDSBAR MUST NOT INVENT A MARKET.
//
// The block computed `pctA = total > 0 ? Math.round(a / total * 100) : 50`, and BOTH liveData
// producers (the Studio preview and the public covenant page) set pool_yes / pool_no to the
// EMPTY STRING whenever the record carries no genuine two-sided split, because hasSides
// requires poolA + poolB > 0. toNum('') is 0, so total was 0 and the fallback ran.
//
// The visible result on a real page: a half-teal, half-pink bar reading "YES 50%" and
// "50% NO" above "pool 0". A visitor reads that as an evenly matched live market. It rendered
// that way for every timelock, escrow, vesting vault and dead-man's switch, and for every
// conditional-outcome covenant before its first stake, which is all of them at the moment
// they are published. Every other live block in the catalog (ActivityFeed, Leaderboard,
// PoolChart, Countdown) already had an honest empty state; this one fabricated data instead.

const BASE_LIVE = {
  name: 'Test Covenant', status: 'Active', network: 'mainnet',
  amount_kaspa: 1234, total_locked: '1,234 KAS', tx_count: 0,
  fee_pct: 2, rebate_pct: 1, creator: 'kaspa:q', actions: [],
  pool: { total: 1234 },
};

// A covenant with no two-sided pool: exactly what both producers emit.
const NO_SIDES = { ...BASE_LIVE, pool_total: 1234, pool_yes: '', pool_no: '', odds_yes: '', odds_no: '' };
// A real market that has taken stakes on both sides.
const TWO_SIDED = { ...BASE_LIVE, pool_total: 1234, pool_yes: 800, pool_no: 434, odds_yes: '1.50', odds_no: '2.80' };

const oddsBarPage = (props) => ({
  content: [{ type: 'OddsBar', props: { id: 'ob-1', ...props } }],
  root: { props: {} },
});

const render = (data, live) =>
  renderToStaticMarkup(<Render config={puckConfig} data={data} metadata={{ live }} />);

const DEFAULTS = { labelA: 'YES', valueA: '{{pool_yes}}', colorA: '#49EACB', labelB: 'NO', valueB: '{{pool_no}}', colorB: '#F472B6', showOdds: 'yes' };

// Scope assertions to the BLOCK, not the whole document: the page root paints a radial
// gradient positioned "at 50% -10%", so a bare search for "50%" over the full markup matches
// the wrapper's CSS and reports a failure that has nothing to do with this block.
const panelOf = (html) => {
  const i = html.indexOf('cvx-panel');
  return i === -1 ? '' : html.slice(i);
};

describe('OddsBar with no two-sided pool', () => {
  const html = render(oddsBarPage(DEFAULTS), NO_SIDES);
  const panel = panelOf(html);

  it('renders a panel at all, so the assertions below are not vacuous', () => {
    expect(panel.length).toBeGreaterThan(40);
  });

  it('never prints a fabricated percentage', () => {
    expect(panel).not.toContain('%');
  });

  it('never prints the fabricated outcome labels beside a share', () => {
    expect(panel).not.toMatch(/YES\s*50/);
    expect(panel).not.toMatch(/50\s*NO/);
  });

  it('never paints a half-and-half bar', () => {
    expect(panel).not.toMatch(/width:\s*50%/);
  });

  it('does not print a "pool 0" line implying a real but empty market', () => {
    expect(panel).not.toMatch(/pool\s*0/);
  });

  it('says plainly that there is no split, keeping the panel', () => {
    expect(html).toMatch(/cvx-panel/);
    expect(panel).toMatch(/no two-sided pool/i);
  });
});

describe('OddsBar with a genuine two-sided pool still works', () => {
  const html = render(oddsBarPage(DEFAULTS), TWO_SIDED);

  it('renders the real split, so the empty branch has not swallowed the feature', () => {
    // 800 / 1234 = 65 percent.
    expect(html).toContain('65%');
    expect(html).toContain('35%');
    expect(html).toMatch(/width:\s*65%/);
  });

  it('still shows the pool total', () => {
    expect(html).toMatch(/1,234/);
  });
});

describe('a creator can override the empty wording, and the default is never blank', () => {
  it('uses the supplied emptyText when present', () => {
    const html = render(oddsBarPage({ ...DEFAULTS, emptyText: 'No votes recorded on-chain yet.' }), NO_SIDES);
    expect(html).toContain('No votes recorded on-chain yet.');
  });

  it('falls back to a real sentence when the prop is absent entirely', () => {
    // Every page published before this change has props with NO emptyText key, and blk()
    // ships template props verbatim without merging defaultProps. If the default lived only
    // in defaultProps, all of those pages would render an empty paragraph.
    const withoutKey = { ...DEFAULTS };
    delete withoutKey.emptyText;
    const html = render(oddsBarPage(withoutKey), NO_SIDES);
    expect(html).toMatch(/no two-sided pool/i);
  });
});
