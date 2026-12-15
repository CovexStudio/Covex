// mainnetRedeemGuardCopy.test.js - honest-copy gate for the mainnet non-custodial
// redeem guard (multi-party plan I1: "fix the dead-end copy").
//
// The old EnforcedDeploy guard told mainnet users to "use a wallet extension" to
// redeem covenant types the local signer does not cover. That was a dead end: no
// Kaspa browser extension exposes covenant-input (raw tx sighash / PSKT) signing -
// signMessage is a different hash domain - and nothing on the page ever invoked
// one. The honesty rule (enforcement-copy.js header) is that copy never points at
// a path that does not exist. This suite pins the corrected copy so the dead end
// cannot quietly return.

import { describe, it, expect } from 'vitest';
import { MAINNET_REDEEM_GUARD_COPY } from '../enforcement-copy';

describe('MAINNET_REDEEM_GUARD_COPY', () => {
  it('exists and is real user-facing copy', () => {
    expect(typeof MAINNET_REDEEM_GUARD_COPY).toBe('string');
    expect(MAINNET_REDEEM_GUARD_COPY.length).toBeGreaterThan(80);
  });

  it('never advises the nonexistent extension signing path', () => {
    expect(MAINNET_REDEEM_GUARD_COPY).not.toMatch(/use a wallet extension/i);
    expect(MAINNET_REDEEM_GUARD_COPY).not.toMatch(/redeem with a wallet extension/i);
  });

  it('states the extension limitation honestly instead of hiding it', () => {
    expect(MAINNET_REDEEM_GUARD_COPY).toMatch(/extension/i);
    expect(MAINNET_REDEEM_GUARD_COPY).toMatch(/cannot sign/i);
  });

  it('points at the path that actually exists: the recovery bundle + the served offline tool', () => {
    expect(MAINNET_REDEEM_GUARD_COPY).toMatch(/recovery bundle/i);
    expect(MAINNET_REDEEM_GUARD_COPY).toMatch(/offline cold-recovery tool/i);
    expect(MAINNET_REDEEM_GUARD_COPY).toMatch(/\/tools\/cold-recovery\//);
  });

  it('never refers a user to the repo file, which the public cannot fetch today', () => {
    // Same honesty rule as the extension path above, applied to the second dead end found
    // in iter-01: the source repository is not public today, so a user without repo access
    // cannot obtain tools/recover-covenant.mjs. The file is real and stays in the repo for
    // maintainers; user-facing copy must route to the served, self-contained tool instead.
    expect(MAINNET_REDEEM_GUARD_COPY).not.toMatch(/recover-covenant\.mjs/i);
    expect(MAINNET_REDEEM_GUARD_COPY).not.toMatch(/in the repo\b/i);
  });

  it('keeps the custody promise and the locally-signable kinds list intact', () => {
    expect(MAINNET_REDEEM_GUARD_COPY).toMatch(/never leaves this device/i);
    for (const kind of ['single-key', 'hashlock', 'timelock', 'multisig', 'htlc', 'channel', 'dead-man', 'time-decaying', 'conditional-outcome', 'ticket-refund']) {
      expect(MAINNET_REDEEM_GUARD_COPY.toLowerCase()).toContain(kind);
    }
  });
});
