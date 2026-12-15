// noncustodialSpend.test.js - the exact-set tripwire for WHICH covenant kinds take
// the in-browser non-custodial redeem path (multi-party plan I6 adds deadman; the
// exclusion was frontend-only - the backend prepare-spend has allowed deadman all
// along, covenant_builder.rs ~4773).
//
// Widening this list is a conscious act that must turn THIS suite red first: every
// kind here gets prepare-spend -> local verify-before-sign -> submit-signed with
// only signatures leaving the browser, so adding a kind whose satisfier the
// backend cannot assemble non-custodially would strand users at the node.

import { describe, it, expect } from 'vitest';
import { NONCUSTODIAL_SPEND_KINDS, isNoncustodialSpendKind, EXTERNAL_BRANCH_OPTIONS } from '../noncustodialSpend';
import { MAINNET_CAPABLE_KINDS } from '../deployGating';

describe('NONCUSTODIAL_SPEND_KINDS (exact set)', () => {
  it('is the kinds this page can spend in the browser', () => {
    expect([...NONCUSTODIAL_SPEND_KINDS].sort()).toEqual(
      ['binary_oracle_select', 'channel', 'deadman', 'hashlock', 'htlc', 'multisig', 'parimutuel_bid', 'rcsv', 'singlesig', 'timelock', 'timedecay'].sort()
    );
  });

  it('rcsv is IN (backend prepare-spend commits min_sequence; signs locally like timelock - GAP 7)', () => {
    expect(isNoncustodialSpendKind('rcsv')).toBe(true);
  });

  it('deadman is IN (both branches spend through prepare-spend/submit-signed)', () => {
    expect(isNoncustodialSpendKind('deadman')).toBe(true);
  });

  it('timedecay is IN: the live API spent both rungs', () => {
    expect(isNoncustodialSpendKind('timedecay')).toBe(true);
  });

  it('oracle kinds stay OUT: they require the server oracle co-signature by design', () => {
    for (const k of ['oracle', 'oracle_enforced', 'oracle_escrow']) {
      expect(isNoncustodialSpendKind(k)).toBe(false);
    }
    expect(isNoncustodialSpendKind('binary_oracle_select')).toBe(true);
    expect(isNoncustodialSpendKind('timedecay')).toBe(true);
    expect(isNoncustodialSpendKind('keep')).toBe(false);
    expect(isNoncustodialSpendKind('whitelist')).toBe(false);
  });

  it('takes the BASE kind only - "deadman:12345" must be split by the caller first', () => {
    expect(isNoncustodialSpendKind('deadman:12345')).toBe(false);
  });

  it('fails closed on garbage', () => {
    expect(isNoncustodialSpendKind('')).toBe(false);
    expect(isNoncustodialSpendKind(undefined)).toBe(false);
  });
});

describe('EXTERNAL_BRANCH_OPTIONS (the panel labels the backend accepts verbatim)', () => {
  it('deadman offers owner (default, IF arm) then heir (ELSE/CLTV arm)', () => {
    expect([...EXTERNAL_BRANCH_OPTIONS.deadman]).toEqual(['owner', 'heir']);
  });

  it('htlc and channel keep their pre-I6 options with the default first', () => {
    expect([...EXTERNAL_BRANCH_OPTIONS.htlc]).toEqual(['claim', 'refund']);
    expect([...EXTERNAL_BRANCH_OPTIONS.channel]).toEqual(['close', 'refund']);
  });

  it('covers exactly the multi-branch kinds the panel picks branches for', () => {
    expect(Object.keys(EXTERNAL_BRANCH_OPTIONS).sort()).toEqual(
      ['binary_oracle_select', 'channel', 'deadman', 'htlc', 'parimutuel_bid', 'timedecay']
    );
  });
  it('offers YES, NO, and the refund for a conditional outcome, and only the refund for a ticket', () => {
    expect([...EXTERNAL_BRANCH_OPTIONS.binary_oracle_select]).toEqual(['reveal_a', 'reveal_b', 'refund']);
    expect([...EXTERNAL_BRANCH_OPTIONS.parimutuel_bid]).toEqual(['refund']);
    expect([...EXTERNAL_BRANCH_OPTIONS.timedecay]).toEqual(['now', 'after']);
  });
});

describe('testnet-first cross-pin (I6 does NOT touch mainnet gating)', () => {
  it('deadman is mainnet-capable through its real-owner non-custodial path', () => {
    expect(MAINNET_CAPABLE_KINDS.includes('deadman')).toBe(true);
  });
});
