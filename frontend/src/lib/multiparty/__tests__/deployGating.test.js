import { describe, it, expect } from 'vitest';
import { MAINNET_CAPABLE_KINDS, isMainnetDeployBlocked } from '../deployGating';
import { PRODUCT_DEPLOY_KINDS } from '../../productDeployAvailability.js';

describe('MAINNET_CAPABLE_KINDS', () => {
  it('is the product deploy list, including multisig', () => {
    expect([...MAINNET_CAPABLE_KINDS].sort()).toEqual([...PRODUCT_DEPLOY_KINDS].sort());
    expect(MAINNET_CAPABLE_KINDS).toContain('multisig');
    for (const kind of MAINNET_CAPABLE_KINDS) {
      expect(isMainnetDeployBlocked(kind)).toBe(false);
    }
  });

  it('timedecay is on the product list after both rungs spent', () => {
    expect(isMainnetDeployBlocked('timedecay')).toBe(false);
    expect(MAINNET_CAPABLE_KINDS).toContain('timedecay');
  });

  it('the oracle family and conditional_pool stay blocked', () => {
    for (const kind of [
      'oracle_enforced',
      'oracle_enforced_refundable',
      'oracle_escrow',
      'oracle_escrow_refundable',
      'conditional_pool',
      'silverscript',
      'zk_game_settle',
    ]) {
      expect(isMainnetDeployBlocked(kind)).toBe(true);
      expect(MAINNET_CAPABLE_KINDS).not.toContain(kind);
    }
  });

  it('unknown / garbage kinds are blocked (fail closed)', () => {
    expect(isMainnetDeployBlocked('')).toBe(true);
    expect(isMainnetDeployBlocked(undefined)).toBe(true);
    expect(isMainnetDeployBlocked('multisig ')).toBe(true);
  });
});
