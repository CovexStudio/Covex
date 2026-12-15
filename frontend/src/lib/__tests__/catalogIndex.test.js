import { describe, it, expect } from 'vitest';

// Unit tests for the deployment-reach vocabulary: how far a covenant kind can actually be
// deployed today, and the exact words every surface must use to say it.
//
// This file used to test a covenant-catalog INDEX over two hand-written frontend registries.
// Those registries and the two browsers that rendered them were deleted on 2026-08-10 (owner
// directive), so the tests for them went with the code. What is left is the part that still
// has live callers and is still the honesty core: a card must never advertise a reach that
// EnforcedDeploy would then refuse.
//
// What is pinned here:
//   1. every reach is DERIVED from the deploy gates, not written per covenant;
//   2. the mainnet set stays exactly the four kinds it is today, so widening it (a human-gated
//      act) has to turn this red first;
//   3. an unrecognised kind fails closed to the sandbox reach, never to a deploy claim;
//   4. no copy claims compiled covenant deploys are already enabled, which is an operator
//      environment fact the frontend cannot observe;
//   5. the custodial path is never described as non-custodial.
import {
  DEPLOY_MAINNET,
  DEPLOY_TESTNET,
  DEPLOY_TESTNET_CUSTODIAL,
  DEPLOY_SANDBOX,
  DEPLOY_COPY,
  kindDeployment,
} from '../catalogIndex.js';
import { MAINNET_CAPABLE_KINDS } from '../multiparty/deployGating.js';
import { PRODUCT_DEPLOY_KINDS } from '../productDeployAvailability.js';

describe('kindDeployment derives the reach from the real deploy gates', () => {
  it('every kind with a complete product funding and recovery path reads as mainnet', () => {
    expect(PRODUCT_DEPLOY_KINDS.length).toBeGreaterThan(0); // a zero-length loop grades nothing
    for (const k of PRODUCT_DEPLOY_KINDS) {
      expect(kindDeployment(k).key, k).toBe(DEPLOY_MAINNET);
    }
  });

  it('pins the product set, so adding a money path cannot happen silently', () => {
    expect([...PRODUCT_DEPLOY_KINDS].sort()).toEqual(
      ['binary_oracle_select', 'channel', 'deadman', 'escrow_bound', 'hashlock', 'htlc', 'keep', 'multisig', 'parimutuel_bid', 'relative_timelock', 'singlesig', 'timedecay', 'timelock', 'whitelist', 'winner_bound'],
    );
  });

  it('the deploy pin and the product list are the same set', () => {
    expect([...MAINNET_CAPABLE_KINDS].sort()).toEqual([...PRODUCT_DEPLOY_KINDS].sort());
  });

  it('kinds without a v2 product path stay closed', () => {
    for (const k of ['oracle_escrow', 'oracle_escrow_refundable', 'oracle_enforced', 'oracle_enforced_refundable', 'conditional_pool', 'silverscript']) {
      expect(kindDeployment(k).canDeploy, k).toBe(false);
    }
    expect(kindDeployment('timedecay').canDeploy).toBe(true);
  });

  it('fails closed on an unknown, empty or junk kind', () => {
    for (const k of ['not_a_kind', '', null, undefined, 42, {}]) {
      const d = kindDeployment(k);
      expect(d.key).toBe(DEPLOY_SANDBOX);
      expect(d.canDeploy).toBe(false);
    }
  });

  it('canDeploy is true ONLY for the mainnet reach - the gated reaches have no live path', () => {
    expect(kindDeployment('hashlock').canDeploy).toBe(true);
    expect(kindDeployment('conditional_pool').canDeploy).toBe(false);
    expect(kindDeployment('conditional_pool').key).toBe(DEPLOY_SANDBOX);
    expect(kindDeployment('multisig').canDeploy).toBe(true);
    expect(kindDeployment('oracle_enforced').canDeploy).toBe(false);
    expect(kindDeployment('channel').canDeploy).toBe(true);
    expect(kindDeployment('not_a_kind').canDeploy).toBe(false);
  });

  it('carries the full rendered shape, so no surface re-derives the wording', () => {
    const d = kindDeployment('hashlock');
    expect(d.label).toBe(DEPLOY_COPY[DEPLOY_MAINNET].label);
    expect(d.cta).toBe(DEPLOY_COPY[DEPLOY_MAINNET].cta);
    expect(d.detail).toBe(DEPLOY_COPY[DEPLOY_MAINNET].detail);
    expect(d.aria).toBe(DEPLOY_COPY[DEPLOY_MAINNET].aria);
  });
});

describe('the copy itself cannot overclaim', () => {
  it('every reach has a label, cta, detail and aria', () => {
    for (const key of [DEPLOY_MAINNET, DEPLOY_TESTNET, DEPLOY_TESTNET_CUSTODIAL, DEPLOY_SANDBOX]) {
      const c = DEPLOY_COPY[key];
      for (const field of ['label', 'cta', 'detail', 'aria']) {
        expect(typeof c[field], `${key}.${field}`).toBe('string');
        expect(c[field].length, `${key}.${field}`).toBeGreaterThan(0);
      }
    }
  });

  it('the mainnet copy states compiled deploys as a requirement, never as satisfied', () => {
    const c = DEPLOY_COPY[DEPLOY_MAINNET];
    expect(c.label).toBe('Deploys on Kaspa');
    expect(c.aria).toMatch(/^Deploys on Kaspa:/);
    expect(c.label).not.toMatch(/mainnet/i);
    expect(`${c.detail} ${c.aria}`).toMatch(/compiled covenant deploys/i);
    // "needs"/"requires", not "is enabled".
    expect(c.detail).toMatch(/needs the operator/i);
    expect(c.detail).not.toMatch(/already enabled/i);
  });

  it('the gated preview reach never claims a deploy path or non-custodial status', () => {
    const c = DEPLOY_COPY[DEPLOY_TESTNET_CUSTODIAL];
    expect(c.detail).toMatch(/no live deploy path/i);
    expect(c.detail).not.toMatch(/non-custodial deploy/i);
    expect(c.aria).toMatch(/no live deploy path/i);
  });

  it('the sandbox reach never claims anything reaches a chain', () => {
    const c = DEPLOY_COPY[DEPLOY_SANDBOX];
    expect(c.detail).toMatch(/does not put a covenant on chain/i);
  });
});
