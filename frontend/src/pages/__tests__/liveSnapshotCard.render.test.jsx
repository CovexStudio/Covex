import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { LiveSnapshotCard } from '../Explorer.jsx';
import { EMPTY_MARK } from '../../siteRules.js';

const FIGURES = {
  indexed_count: 76832,
  holding_count: 3311,
  holding_sompi: '1260000000000000',
  deploy_amount_sompi: '1',
  unchecked_count: 0,
};

describe('LiveSnapshotCard renders the scoreboard facts', () => {
  it('shows holding_sompi and holding_count', () => {
    const html = renderToStaticMarkup(
      <LiveSnapshotCard stats={FIGURES} netLabel="KASPA" network="mainnet" />
    );
    expect(html).toContain('12,600,000');
    expect(html).toContain('3,311');
    expect(html).toContain('holding_sompi');
    expect(html).toContain('holding_count');
    expect(html).toContain('Locked on Kaspa');
    expect(html).not.toContain('Network snapshot');
    expect(html).not.toContain('12.60M');
    expect(html).not.toContain('Total funded at deploy');
    expect(html).not.toContain('Verified active');
  });

  it('a payload that only has the old balance fields renders N/A', () => {
    const html = renderToStaticMarkup(
      <LiveSnapshotCard stats={{ totalTVL: 12600000, indexed: 76832, verifiedFunded: 3311, liveVerifiedKas: 9 }} netLabel="KASPA" network="mainnet" />
    );
    // covexx pass 4: unknown figures use the site wide EMPTY_MARK, not N/A.
    expect(html).toContain(`>${EMPTY_MARK}<`);
    expect(html).not.toContain('12,600,000');
    expect(html).not.toContain('76,832');
  });

  it('null stats renders N/A for the locked and funded facts', () => {
    const html = renderToStaticMarkup(
      <LiveSnapshotCard stats={null} netLabel="KASPA" network="mainnet" />
    );
    expect(html.split(`>${EMPTY_MARK}<`).length - 1).toBe(2);
    expect(html).not.toContain('>0<');
    expect(html).toContain('Locked on Kaspa');
  });

  it('a real zero renders 0', () => {
    const html = renderToStaticMarkup(
      <LiveSnapshotCard stats={{ indexed_count: 0, holding_count: 0, holding_sompi: '0' }} netLabel="KASPA" network="mainnet" />
    );
    expect(html.match(/>0</g)?.length).toBe(2);
    expect(html).not.toContain('N/A');
  });
});

describe('Explorer.jsx hero wiring stays on the five facts', () => {
  const src = readFileSync(new URL('../../pages/Explorer.jsx', import.meta.url), 'utf8');

  it('the hero shows no totals (owner rule, covexbot v4)', () => {
    expect(src.length).toBeGreaterThan(1000);
    expect(src).not.toContain('function HeroStats(');
    expect(src).not.toContain('<HeroStats');
    const hero = src.slice(src.indexOf('covex-first-screen relative'), src.indexOf('id="explorer-results"'));
    expect(hero).not.toContain('Locked now');
    expect(hero).not.toContain('holding_');
    const card = src.slice(src.indexOf('export function LiveSnapshotCard('), src.indexOf('// Memoized mount:'));
    expect(card).toContain('holding_sompi');
    expect(card).toContain('holding_count');
  });

  it('the list payload no longer feeds a hero scoreboard', () => {
    expect(src).not.toContain('const noteStats = (data) => {');
    expect(src).not.toMatch(/\[stats, setStats\] = useState\(null\)/);
  });
});
