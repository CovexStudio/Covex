import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readSnapshotStats } from '../../lib/explorerResponse.js';

// THE PAGE OFFERED A RECONCILIATION THAT WAS FALSE.
//
// Measured on the live site 2026-08-15, one atomic read of the homepage DOM:
//
//   hero stat card    "3.3K"  / "VERIFIED HOLDING FUNDS RIGHT NOW"
//   list header below "1,067 funded on-chain"
//   that header title "... The hero card counts every covenant indexed on this
//                      network, including settled ones."
//
// Both numbers come from one API response (GET /covenants?state=funded&include_raw=1
// returns total=1067 and stats.verified_funded=3256), so two labels on one screen both
// said "funded right now" and differed by about 3x. The sentence offered to explain the
// gap described a THIRD figure: "every covenant indexed on this network" is
// total_covenants = 83,868 (what the footer renders as 83.9k), not the 3,256 the hero
// actually renders.
//
// The genuine difference is the filtering the SERVING path applies and the stats
// aggregate does not: query_covenants floors mainnet rows at the Toccata activation DAA
// and the default view curates to covenants with real metadata, while covenant_stats
// counts every funded row on the network. So the tooltip has to name THOSE, and must
// never again describe the hero figure as the indexed total.

const EXPLORER = readFileSync(fileURLToPath(new URL('../Explorer.jsx', import.meta.url)), 'utf8');

describe('the funded list header explains the hero figure it sits under', () => {
  it('asks the covenant list for the same network the list is showing', () => {
    expect(EXPLORER).toContain('network: kaspaNetwork');
    expect(EXPLORER).not.toContain('heroFigures(');
  });

  it('never calls the hero figure the indexed total', () => {
    expect(EXPLORER).not.toMatch(/every covenant indexed on this network/i);
    expect(EXPLORER).not.toMatch(/including settled ones/i);
    expect(EXPLORER).not.toMatch(/verified holding funds right now/);
    expect(EXPLORER).not.toContain('${exactCount(listTotal)} in this view');
  });

  it('keeps no count on the list and no second holding-funds line', () => {
    expect(EXPLORER).toContain('const interactiveShown = publicEvents.length');
    // covexbot 2026-11-23: the filter row prints no count (owner rule: no totals).
    expect(EXPLORER).not.toContain('exactCount(interactiveShown)');
    expect(EXPLORER).not.toContain("['indexed', 'Indexed'");
    expect(EXPLORER).not.toContain('Holding funds');
  });
});

describe('the premise: the hero figure is the verified-funded count, not the indexed one', () => {
  it('reads them from two different backend fields', () => {
    // The live mainnet payload shape, so the sentence above is checked against the same
    // numbers a reader sees rather than against the copy alone.
    const s = readSnapshotStats({ stats: { total: 1067, indexed: 83868, verified_funded: 3256 } });
    expect(s.verifiedFunded).toBe(3256);
    expect(s.indexed).toBe(83868);
    expect(s.verifiedFunded).not.toBe(s.indexed);
  });

  it('keeps totals off the hero (owner rule, covexbot v4)', () => {
    expect(EXPLORER).not.toContain('<HeroStats');
    expect(EXPLORER).toContain('holding_sompi');
    expect(EXPLORER.slice(EXPLORER.indexOf('covex-first-screen relative'), EXPLORER.indexOf('id="explorer-results"'))).not.toContain('Locked now');
  });
});
