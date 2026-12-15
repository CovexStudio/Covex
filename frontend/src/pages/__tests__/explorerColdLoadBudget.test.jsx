import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { marketVolumesFromLiveBalances } from '../Explorer.jsx';

const explorer = readFileSync(new URL('../Explorer.jsx', import.meta.url), 'utf8');
const preview = (() => {
  const start = explorer.indexOf('function CreatorSitePreview');
  const end = explorer.indexOf('export function CovenantCard');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return explorer.slice(start, end);
})();

describe('Explorer cold-load request budget', () => {
  it('does not subscribe Explore or a catalogue preview to a spot feed', () => {
    expect(preview).not.toContain('/attestor/feed/');
    expect(explorer).not.toContain('/attestor/feed/');
  });

  it('does not fetch a covenant document for every card on the page', () => {
    const call = preview.indexOf('loadCreatorSitePreview(');
    const guard = preview.indexOf('previewHtml.length <= 10');
    expect(guard).toBeGreaterThan(-1);
    expect(call).toBeGreaterThan(guard);
    expect(explorer).toContain('pacedFetch(');
    expect(explorer).toContain('priority: 0');
  });

  it('has no per-pool balance fetcher or five-second address polling loop', () => {
    expect(explorer).not.toContain('fetchAddrKas');
    expect(explorer).not.toContain('useMarketVolumes');
    expect(explorer).not.toMatch(/setInterval\(tick,\s*5000\)/);
    expect(explorer).toContain('useLiveBalances(liveBalanceAddrs, kaspaNetwork)');
  });
});

describe('pool totals from the shared batch result', () => {
  const pools = {
    market: { kind: 'market', yes_address: 'yes', no_address: 'no' },
    seats: { kind: 'seats', white_address: 'white', black_address: 'black' },
  };

  it('projects verified batch balances into market and seat totals', () => {
    const result = marketVolumesFromLiveBalances(pools, {
      yes: { status: 'ok', kas: 2 },
      no: { status: 'ok', kas: 3 },
      white: { status: 'ok', kas: 4 },
      black: { status: 'ok', kas: 5 },
    });
    expect(result.market).toMatchObject({ yes: 2, no: 3, total: 5 });
    expect(result.seats).toMatchObject({ white: 4, black: 5, total: 9 });
  });

  it('omits an unresolved pool instead of turning a failed read into zero', () => {
    const result = marketVolumesFromLiveBalances(pools, {
      yes: { status: 'ok', kas: 2 },
      no: { status: 'error', kas: null },
      white: { status: 'ok', kas: 4 },
    });
    expect(result).toEqual({});
  });
});
