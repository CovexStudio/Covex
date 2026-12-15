import { describe, it, expect } from 'vitest';
import { either, leaf } from '../../../lib/composer/tree';
import { validateAlwaysSpendable } from '../../../lib/composer/validate';
import { NOW_DAA_MAX_AGE_MS } from '../../../lib/composer/nowDaa';
import { addLeaf, updateLeafParamAt } from '../composerTreeState';
import {
  readValidation,
  ctaGate,
  DAA_PENDING_REASON,
  DAA_STALE_REASON,
} from '../composerValidation';

// Plan I4 gate: the validation verdict is derived from the tree AND a live
// nowDaa reading, fail-closed. A verdict may only ever say 'valid' when the
// engine's validateAlwaysSpendable passed against a live, fresh network DAA
// score; every degraded network condition (no reading yet, fetch failed,
// reading stale) blocks instead of skipping the check. readValidation is a
// PURE function of (root, reading, clock): no caching, so a refreshed reading
// always produces a verdict for THAT reading, never a stale one.

const HEX = (two) => two.repeat(32);
const NET = 'testnet-12';

const live = (nowDaa, fetchedAtMs = 0) => ({ state: 'live', nowDaa, network: NET, fetchedAtMs });

// The I3 state layer's own gated tree, fully filled in: OR(hashlock, rcsv backstop).
function validTree() {
  let root = addLeaf(null, 'hashlock').root;
  root = updateLeafParamAt(root, [0], 'hash32', HEX('ab')).root;
  root = updateLeafParamAt(root, [0], 'pubkey', HEX('cd')).root;
  root = updateLeafParamAt(root, [1], 'pubkey', HEX('ee')).root;
  return root;
}

// An absolute-timelock backstop, so the verdict genuinely depends on nowDaa.
function absoluteBackstopTree(lockDaa) {
  return either(
    leaf('hashlock', { hash32: HEX('ab'), pubkey: HEX('cd') }),
    leaf('timelock', { lock_daa: lockDaa, pubkey: HEX('ee'), signer: 'deployer' }, 'backstop'),
  );
}

describe('readValidation: verdicts against a live nowDaa', () => {
  it('a valid tree with a fresh live reading reads valid, carrying the nowDaa it was checked at', () => {
    const v = readValidation(validTree(), live(1_000), 0);
    expect(v).toEqual({ state: 'valid', nowDaa: 1_000 });
  });

  it('an invalid tree surfaces the engine errors verbatim (non-vacuous)', () => {
    const root = addLeaf(null, 'hashlock').root; // params still blank
    const engine = validateAlwaysSpendable(root, { nowDaa: 1_000 });
    expect(engine.ok).toBe(false);
    expect(engine.errors.length).toBeGreaterThan(0);
    const v = readValidation(root, live(1_000), 0);
    expect(v.state).toBe('invalid');
    expect(v.errors).toEqual(engine.errors);
    expect(v.nowDaa).toBe(1_000);
  });

  it('an expired absolute-timelock backstop is rejected against the live nowDaa', () => {
    const root = absoluteBackstopTree(100);
    const v = readValidation(root, live(5_000), 0);
    expect(v.state).toBe('invalid');
    expect(v.errors.join(' ')).toMatch(/in the past/);
  });

  it('the verdict follows a nowDaa refresh: same tree, new reading, new verdict', () => {
    const root = absoluteBackstopTree(2_000);
    expect(readValidation(root, live(1_000), 0).state).toBe('valid');
    // The chain advances past the lock; a refreshed reading must flip the verdict.
    const after = readValidation(root, live(3_000), 0);
    expect(after.state).toBe('invalid');
    expect(after.nowDaa).toBe(3_000);
  });

  it('an empty tree is its own state (nothing to validate, nothing claimed)', () => {
    expect(readValidation(null, live(1_000), 0)).toEqual({ state: 'empty' });
  });
});

describe('readValidation: fail-closed on DAA-unavailable (never skipped, never green)', () => {
  it('a PERFECTLY VALID tree still blocks while no reading has arrived', () => {
    const root = validTree();
    expect(readValidation(root, live(1_000), 0).state).toBe('valid'); // sanity: the tree itself is fine
    for (const reading of [undefined, null, { state: 'pending' }]) {
      const v = readValidation(root, reading, 0);
      expect(v.state).toBe('unavailable');
      expect(v.reason).toBe(DAA_PENDING_REASON);
      expect(v).not.toHaveProperty('nowDaa');
    }
  });

  it('a failed fetch blocks and passes the reading reason through verbatim', () => {
    const reading = { state: 'unavailable', reason: 'the node status feed returned HTTP 503', network: NET };
    const v = readValidation(validTree(), reading, 0);
    expect(v.state).toBe('unavailable');
    expect(v.reason).toBe(reading.reason);
  });

  it('a stale live reading blocks past exactly NOW_DAA_MAX_AGE_MS', () => {
    const root = validTree();
    const reading = live(1_000, 50_000);
    expect(readValidation(root, reading, 50_000 + NOW_DAA_MAX_AGE_MS).state).toBe('valid');
    const v = readValidation(root, reading, 50_000 + NOW_DAA_MAX_AGE_MS + 1);
    expect(v.state).toBe('unavailable');
    expect(v.reason).toBe(DAA_STALE_REASON);
  });

  it('is pure: each call answers ONLY for the reading it was given (no stale verdict can survive a refresh)', () => {
    const root = absoluteBackstopTree(2_000);
    expect(readValidation(root, live(1_000), 0).state).toBe('valid');
    expect(readValidation(root, { state: 'unavailable', reason: 'offline', network: NET }, 0).state).toBe('unavailable');
    expect(readValidation(root, live(9_000), 0).state).toBe('invalid');
    // and back: no memory of the failure or the old verdict
    expect(readValidation(root, live(1_000), 0)).toEqual({ state: 'valid', nowDaa: 1_000 });
  });
});

describe('ctaGate: the deploy-facing CTA stays OFF in I4, with the honest reason per state', () => {
  it('is disabled in EVERY state (preview/deploy are not wired yet)', () => {
    const states = [
      { state: 'empty' },
      { state: 'unavailable', reason: 'x' },
      { state: 'invalid', errors: ['e'], nowDaa: 1 },
      { state: 'valid', nowDaa: 1 },
      undefined,
      { state: 'something-new' },
    ];
    for (const v of states) {
      const gate = ctaGate(v);
      expect(gate.enabled, JSON.stringify(v)).toBe(false);
      expect(gate.reason).toBeTruthy();
      expect(gate.state).toBeTruthy();
    }
  });

  it('maps each verdict to its own honest CTA state', () => {
    expect(ctaGate({ state: 'empty' }).state).toBe('blocked-empty');
    expect(ctaGate({ state: 'unavailable', reason: 'x' }).state).toBe('blocked-network');
    expect(ctaGate({ state: 'invalid', errors: ['e'], nowDaa: 1 }).state).toBe('blocked-invalid');
    expect(ctaGate({ state: 'valid', nowDaa: 1 }).state).toBe('validated-unwired');
  });

  it('fails closed for unknown or missing verdicts (treated as no live reading)', () => {
    expect(ctaGate(undefined).state).toBe('blocked-network');
    expect(ctaGate({ state: 'garbage' }).state).toBe('blocked-network');
  });

  it('only the valid state may say validation passed, and even it says the step is not wired', () => {
    const valid = ctaGate({ state: 'valid', nowDaa: 1 });
    expect(valid.reason).toMatch(/validation passed/i);
    expect(valid.reason).toMatch(/not wired/i);
    for (const v of [{ state: 'empty' }, { state: 'unavailable' }, { state: 'invalid' }]) {
      expect(ctaGate(v).reason).not.toMatch(/validation passed/i);
    }
  });
});
