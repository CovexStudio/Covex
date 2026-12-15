import { describe, it, expect } from 'vitest';
import {
  WALLETCONNECT_PROJECT_ID,
  hasWalletConnectProjectId,
  hasWalletConnectTransport,
  kaspireMobileAvailability,
  kaspireMobileRemaining,
} from '../walletConnect.js';
import { KASPIRE_WC_REMAINING } from '../walletAdapters.js';

// This module decides whether the connect drawer offers a Kaspire phone pairing, and the
// answer it gives today is no. The value of testing a hardcoded no is that it pins the SHAPE
// of the yes: the day a transport lands, these cases are what stop the row going live before
// the project id and the observed signature do.

describe('project id configuration', () => {
  it('is empty in a build that was not given one, and reads as unconfigured', () => {
    // import.meta.env has no VITE_WALLETCONNECT_PROJECT_ID under vitest, which is exactly the
    // state of every build shipped so far.
    expect(WALLETCONNECT_PROJECT_ID).toBe('');
    expect(hasWalletConnectProjectId()).toBe(false);
  });
});

describe('the Kaspire mobile path is not offered yet, and says why', () => {
  it('ships no pairing transport', () => {
    // The one line that flips when the sign-client dependency and pairing flow land.
    expect(hasWalletConnectTransport()).toBe(false);
  });

  it('reports disabled with both gaps named', () => {
    const a = kaspireMobileAvailability();
    expect(a.enabled).toBe(false);
    expect(a.missing).toContain('transport');
    expect(a.missing).toContain('projectId');
  });

  it('gives a reason a user can act on, not a shrug', () => {
    const { reason } = kaspireMobileAvailability();
    expect(reason).toBeTruthy();
    // It must state the unverified part plainly...
    expect(reason).toMatch(/no covenant signature has been seen/i);
    // ...and must not leave a phone visitor with nothing: the working path is named.
    expect(reason).toMatch(/in-browser key/i);
    // ...and must never read as an offer while it is off.
    expect(reason).not.toMatch(/tap to pair|scan to pair|connect now/i);
  });

  it('never promises the wallet cannot do it, only that Covex has not verified it', () => {
    // The distinction the whole roster turns on: documented is not verified, but undocumented
    // is a different (and false) claim about this wallet.
    const { reason } = kaspireMobileAvailability();
    expect(reason).not.toMatch(/cannot sign|does not support|no such/i);
  });

  it('sources the remaining work from walletAdapters so the two cannot drift', () => {
    expect(kaspireMobileRemaining()).toEqual([...KASPIRE_WC_REMAINING]);
    expect(kaspireMobileRemaining().length).toBeGreaterThan(0);
    // A returned copy, so a caller cannot mutate the shared list.
    const copy = kaspireMobileRemaining();
    copy.push('nonsense');
    expect(kaspireMobileRemaining()).not.toContain('nonsense');
  });
});
