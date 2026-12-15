// redeemRefusalCopy.test.js - the mainnet redeem fall-through must name the blocker that
// actually fired, not the first plausible one.
//
// Measured on /claim with the header showing CONNECT WALLET (no wallet attached): a redeem
// script + funding tx id + kind typed as "singlesig" produced MAINNET_REDEEM_GUARD_COPY,
// "This covenant type cannot be redeemed non-custodially yet", for a covenant the card
// rendered by that same click labels "singlesig" - the exact kind that sentence lists as
// redeemable one clause later. The real blocker, that no wallet and no local key were
// present so nothing on the page could sign, was never mentioned, and the same text came
// back with the kind field blank and with a deliberately invalid destination, i.e. it was
// a catch-all. Beside mainnetRedeemGuardCopy.test.js, which pins the other refusal.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  redeemRefusalCopy,
  NO_SIGNER_REDEEM_GUARD_COPY,
  MAINNET_REDEEM_GUARD_COPY,
} from '../enforcement-copy';

describe('redeemRefusalCopy - the refusal matches the blocker', () => {
  it('does NOT blame the covenant type when the kind is wallet-signable and no signer exists', () => {
    const copy = redeemRefusalCopy({ hasSigner: false, kindWalletSignable: true });
    expect(copy).toBe(NO_SIGNER_REDEEM_GUARD_COPY);
    expect(copy).not.toMatch(/covenant type cannot be redeemed/i);
  });

  it('names the missing signer, which is what actually stopped the spend', () => {
    const copy = redeemRefusalCopy({ hasSigner: false, kindWalletSignable: true });
    expect(copy).toMatch(/no wallet is connected/i);
    expect(copy).toMatch(/no local signing key/i);
  });

  it('keeps the kind-based refusal when a signer IS present (that case really is the kind)', () => {
    expect(redeemRefusalCopy({ hasSigner: true, kindWalletSignable: true }))
      .toBe(MAINNET_REDEEM_GUARD_COPY);
  });

  it('keeps the kind-based refusal for kinds the wallet popup cannot sign, so no dead-end referral', () => {
    // Fail-closed direction: pointing a multisig / htlc / channel / dead-man holder at the
    // wallet popup would be the same dead-end referral mainnetRedeemGuardCopy.test.js exists
    // to prevent, because signCovenantSpend covers the single-signer kinds only.
    expect(redeemRefusalCopy({ hasSigner: false, kindWalletSignable: false }))
      .toBe(MAINNET_REDEEM_GUARD_COPY);
  });
});

describe('NO_SIGNER_REDEEM_GUARD_COPY - honest, and only paths that exist', () => {
  it('keeps the custody promise', () => {
    expect(NO_SIGNER_REDEEM_GUARD_COPY).toMatch(/never leaves this device/i);
  });

  it('points at the wallet popup for exactly the kinds that path signs', () => {
    expect(NO_SIGNER_REDEEM_GUARD_COPY).toMatch(/Connect Covex Wallet from the header/);
    expect(NO_SIGNER_REDEEM_GUARD_COPY.toLowerCase())
      .toContain('single-key, hashlock, timelock, relative-timelock');
  });

  it('keeps the second path that exists: the recovery bundle plus the served offline tool', () => {
    expect(NO_SIGNER_REDEEM_GUARD_COPY).toMatch(/recovery bundle/i);
    expect(NO_SIGNER_REDEEM_GUARD_COPY).toMatch(/offline cold-recovery tool/i);
    expect(NO_SIGNER_REDEEM_GUARD_COPY).toMatch(/\/tools\/cold-recovery\//);
  });

  it('never refers a user to the repo file the public cannot fetch, and never to a signMessage extension path', () => {
    expect(NO_SIGNER_REDEEM_GUARD_COPY).not.toMatch(/recover-covenant\.mjs/i);
    expect(NO_SIGNER_REDEEM_GUARD_COPY).toMatch(/cannot sign covenant inputs/i);
  });

  it('carries no em dash or en dash (house rule, forward-only gate)', () => {
    // Escaped, because the gate scans this file too and a literal here would fail it.
    expect(NO_SIGNER_REDEEM_GUARD_COPY).not.toMatch(/[\u2013\u2014]/);
  });
});

// Non-vacuity: the selector has to be what the redeem fall-through calls, fed the real
// signer signal. The guard lives inside an async handler that needs a wallet and a network
// round trip, so it is pinned by source shape, the same way EnforcedDeploy.test.jsx pins
// the oracle-key guard inside deploy().
const ENFORCED_SRC = readFileSync(
  fileURLToPath(new URL('../../pages/EnforcedDeploy.jsx', import.meta.url)),
  'utf8',
);

describe('the /claim redeem fall-through routes through the selector', () => {
  it('no longer sets the kind-based copy unconditionally', () => {
    expect(ENFORCED_SRC).not.toContain('setError(MAINNET_REDEEM_GUARD_COPY)');
  });

  it('feeds the selector both signer sources and the wallet-signable kind test', () => {
    expect(ENFORCED_SRC).toContain('setError(redeemRefusalCopy({');
    expect(ENFORCED_SRC).toContain('hasSigner: Boolean(myKey) || Boolean(canSignCovenant)');
    expect(ENFORCED_SRC).toContain('kindWalletSignable: SINGLE_SIGNER.includes(kindBase)');
  });
});
