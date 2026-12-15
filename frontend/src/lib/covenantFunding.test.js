import { describe, it, expect } from 'vitest';
import {
  FUNDED,
  EMPTY,
  UNVERIFIED,
  fundingState,
  fundingStateWithLive,
  displayBalanceKas,
  displayBalanceWithLive,
  hopAwareFunding,
  holdingAddressFor,
  deployTimeKas,
  fundingLabel,
  formatBalanceKas,
  formatCount,
  fundingCoverageNote,
} from './covenantFunding.js';

// The deploy-time amount on every fixture is huge and distinctive, so "the answer is not this
// number" is a real assertion. 40,350,955 KAS is the actual figure the 2026-08-04 audit found in
// one row the explorer had labelled spent.
const DEPLOY = 40_350_955;

const cov = (over = {}) => ({
  tx_id: 'abc',
  amount_kaspa: DEPLOY,
  is_active: true,
  ...over,
});

describe('fundingState', () => {
  it('trusts the state the backend served', () => {
    expect(fundingState(cov({ funding_state: 'funded' }))).toBe(FUNDED);
    expect(fundingState(cov({ funding_state: 'empty' }))).toBe(EMPTY);
    expect(fundingState(cov({ funding_state: 'unverified' }))).toBe(UNVERIFIED);
  });

  it('derives funded from a check that found value', () => {
    expect(fundingState(cov({ balance_checked_at: 1786000000, current_balance_kas: 12.5 })))
      .toBe(FUNDED);
  });

  it('derives empty from a check that found nothing - and empty is NOT funded', () => {
    const c = cov({ balance_checked_at: 1786000000, current_balance_kas: 0 });
    expect(fundingState(c)).toBe(EMPTY);
    expect(fundingState(c)).not.toBe(FUNDED);
  });

  // THE regression. This is the row the old code counted as active because it still carried a
  // deploy-time amount and an is_active flag.
  it('reports a never-checked covenant as unverified, not funded and not empty', () => {
    const c = cov({ balance_checked_at: 0, current_balance_kas: null });
    expect(fundingState(c)).toBe(UNVERIFIED);
    expect(fundingState(c)).not.toBe(FUNDED);
    expect(fundingState(c)).not.toBe(EMPTY);
  });

  it('never lets amount_kaspa or is_active decide the state', () => {
    // A rich, flagged-active, never-checked covenant is still unknown.
    expect(fundingState(cov({ amount_kaspa: 999999, is_active: true }))).toBe(UNVERIFIED);
    // And an archived covenant that the chain says holds value is FUNDED. The 2026-08-04 audit
    // found nine such rows, one holding 40,350,955 KAS, all labelled "spent" by the old rule.
    expect(fundingState(cov({ is_active: false, balance_checked_at: 1786000000, current_balance_kas: DEPLOY })))
      .toBe(FUNDED);
  });

  it('treats a timestamp with no balance as unverified, never as empty', () => {
    expect(fundingState(cov({ balance_checked_at: 1786000000, current_balance_kas: null })))
      .toBe(UNVERIFIED);
  });

  it('treats a balance with no timestamp as unverified', () => {
    expect(fundingState(cov({ balance_checked_at: 0, current_balance_kas: 500 })))
      .toBe(UNVERIFIED);
  });

  it('ignores a funding_state it does not recognise rather than trusting it', () => {
    expect(fundingState(cov({ funding_state: 'probably fine' }))).toBe(UNVERIFIED);
  });

  it('treats a missing covenant as unverified', () => {
    expect(fundingState(undefined)).toBe(UNVERIFIED);
    expect(fundingState(null)).toBe(UNVERIFIED);
  });
});

describe('displayBalanceKas', () => {
  it('returns null for an unverified covenant so the caller must say so', () => {
    const c = cov({ balance_checked_at: 0, current_balance_kas: null });
    expect(displayBalanceKas(c)).toBeNull();
    // The load-bearing part: it must NOT be the deploy-time amount.
    expect(displayBalanceKas(c)).not.toBe(DEPLOY);
  });

  it('returns a real zero for a verified-empty covenant', () => {
    expect(displayBalanceKas(cov({ funding_state: 'empty' }))).toBe(0);
  });

  it('returns the verified balance for a funded covenant', () => {
    expect(displayBalanceKas(cov({ funding_state: 'funded', current_balance_kas: 7.25 })))
      .toBe(7.25);
  });

  it('keeps the deploy-time figure reachable, but only under its own name', () => {
    expect(deployTimeKas(cov())).toBe(DEPLOY);
  });
});

describe('a fresher live reading', () => {
  it('overrides the server state when the fetch SUCCEEDED', () => {
    const stale = cov({ funding_state: 'funded', current_balance_kas: 100 });
    expect(fundingStateWithLive(stale, { status: 'ok', sompi: 0 })).toBe(EMPTY);
    expect(displayBalanceWithLive(stale, { status: 'ok', sompi: 0, kas: 0 })).toBe(0);
  });

  it('changes nothing on a failed or in-flight fetch', () => {
    const verified = cov({ funding_state: 'funded', current_balance_kas: 100 });
    for (const live of [undefined, null, { status: 'error' }, { status: 'loading' }]) {
      expect(fundingStateWithLive(verified, live)).toBe(FUNDED);
      expect(displayBalanceWithLive(verified, live)).toBe(100);
    }
  });

  it('does not promote an unverified covenant on a failed fetch', () => {
    const unknown = cov({ balance_checked_at: 0, current_balance_kas: null });
    expect(fundingStateWithLive(unknown, { status: 'error' })).toBe(UNVERIFIED);
    expect(displayBalanceWithLive(unknown, { status: 'error' })).toBeNull();
  });
});

describe('labels and formatting', () => {
  it('gives the three states three distinct words', () => {
    const labels = [fundingLabel(FUNDED), fundingLabel(EMPTY), fundingLabel(UNVERIFIED)];
    expect(new Set(labels).size).toBe(3);
    expect(labels).toEqual(['ACTIVE', 'SPENT', 'UNVERIFIED']);
  });

  it('renders an unknown balance as N/A, never as zero', () => {
    expect(formatBalanceKas(null)).toBe('N/A');
    expect(formatBalanceKas(undefined)).toBe('N/A');
    expect(formatBalanceKas(NaN)).toBe('N/A');
    expect(formatBalanceKas(0)).toBe('0');
    expect(formatBalanceKas(1234.5)).toBe('1,234.5');
  });

  // The backend serves these counts as null on a database error ON PURPOSE, so the UI cannot
  // print "0 funded" and have it read as a fully-checked corpus holding nothing.
  it('renders an unknown count as N/A, never as zero', () => {
    expect(formatCount(null)).toBe('N/A');
    expect(formatCount(undefined)).toBe('N/A');
    expect(formatCount(0)).toBe('0');
    expect(formatCount(25814)).toBe('25,814');
  });
});

describe('fundingCoverageNote', () => {
  it('says the funded number is unverifiable when the backend could not answer', () => {
    expect(fundingCoverageNote({ funded_covenants: null })).toBe('funding not verified');
    expect(fundingCoverageNote({})).toBe('funding not verified');
  });

  // The whole reason the count is served with its coverage: these two must not read the same.
  it('distinguishes a complete survey from a partial one', () => {
    const complete = fundingCoverageNote({ funded_covenants: 2026, unverified_covenants: 0 });
    const partial = fundingCoverageNote({ funded_covenants: 2026, unverified_covenants: 9607 });
    expect(complete).toBe('2,026 funded, all checked');
    expect(partial).toBe('2,026 funded, 9,607 unchecked');
    expect(complete).not.toBe(partial);
  });

  it('falls back to the bare funded count when coverage is not served', () => {
    expect(fundingCoverageNote({ funded_covenants: 2026 })).toBe('2,026 verified funded');
  });

  it('accepts the legacy active_covenants key, which now means verified funded', () => {
    expect(fundingCoverageNote({ active_covenants: 2026, unverified_covenants: 0 }))
      .toBe('2,026 funded, all checked');
  });
});

// The live-read type guards: a public node's null or malformed balance must never
// become a verdict. Number(null) === 0, so a coercion here would relabel a funded
// covenant as SPENT on a malformed response (the exact hazard audited 2026-08-08).
describe('live-reading type guards', () => {
  const verifiedFunded = cov({ balance_checked_at: 1786000000, current_balance_kas: 12.5 });

  it('a null live sompi changes nothing', () => {
    expect(fundingStateWithLive(verifiedFunded, { status: 'ok', sompi: null })).toBe(FUNDED);
  });

  it('a string live sompi changes nothing', () => {
    expect(fundingStateWithLive(verifiedFunded, { status: 'ok', sompi: '' })).toBe(FUNDED);
  });

  it('a numeric live zero is still a real spent verdict', () => {
    expect(fundingStateWithLive(verifiedFunded, { status: 'ok', sompi: 0 })).toBe(EMPTY);
  });

  it('a null live kas falls back to the server balance', () => {
    expect(displayBalanceWithLive(verifiedFunded, { status: 'ok', kas: null })).toBe(12.5);
  });
});

describe('holdingAddressFor', () => {
  const indexed = 'kaspa:qqindexed';
  const hop = 'kaspa:qqhop';
  const emptyGenesis = {
    address: indexed,
    funding_state: 'empty',
    current_balance_kas: 0,
    balance_checked_at: 10,
    custom_ui_config: { theme: { live_lock: { address: hop } } },
  };

  it('stays empty when the shown balance is the indexed address balance', () => {
    expect(holdingAddressFor({
      covenant: { ...emptyGenesis, funding_state: 'funded', current_balance_kas: 5 },
      lockedKas: 5,
      liveFollow: { address: hop },
      followBal: 5,
    })).toBe('');
  });

  it('names the continuation when the shown balance is not the indexed balance', () => {
    expect(holdingAddressFor({
      covenant: emptyGenesis,
      lockedKas: 6,
      liveFollow: { address: hop },
      followBal: 6,
    })).toBe(hop);
  });

  it('uses the published lock address until a live follow address arrives', () => {
    expect(holdingAddressFor({
      covenant: emptyGenesis,
      lockedKas: 6,
      liveFollow: null,
      followBal: 0,
    })).toBe(hop);
  });

  it('does not invent an address for an unverified row', () => {
    expect(holdingAddressFor({
      covenant: { address: indexed, funding_state: 'unverified', custom_ui_config: emptyGenesis.custom_ui_config },
      lockedKas: null,
    })).toBe('');
  });
});

describe('hopAwareFunding', () => {
  const genesisEmpty = cov({ funding_state: 'empty', current_balance_kas: 0, address: 'kaspa:genesis' });

  it('uses a live hop address that still holds KAS', () => {
    expect(hopAwareFunding({
      cov: genesisEmpty,
      live: { status: 'ok', sompi: 600000000, kas: 6 },
      kitKas: 6,
    })).toEqual({ state: FUNDED, kas: 6 });
  });

  it('lets a successful zero on the hop address beat a stale kit figure', () => {
    expect(hopAwareFunding({
      cov: genesisEmpty,
      live: { status: 'ok', sompi: 0, kas: 0 },
      kitKas: 6,
    })).toEqual({ state: EMPTY, kas: 0 });
  });

  it('uses the published kit when the live hop read did not answer', () => {
    expect(hopAwareFunding({
      cov: genesisEmpty,
      live: null,
      kitKas: 6,
    })).toEqual({ state: FUNDED, kas: 6 });
  });
});
