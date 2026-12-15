// EnforcedDeploy.multisigI2.test.jsx - SSR gate for multi-party plan I2: the page's
// multisig copy must tell the NEW truth (true m-of-n spend with client-side
// co-signature validation is live) and stop telling the OLD one (that spending
// needs every member and m-of-n "ships in the next iteration").
//
// Same harness as EnforcedDeploy.multisigI1.test.jsx (renderToStaticMarkup + URL
// deep-link, mocked wallet/heavy children); that I1 file keeps running unchanged,
// so the copy must satisfy BOTH gates - which is exactly the honesty constraint:
// the phrases I1 pinned ("every member", "next iteration", extension truth) may
// only survive inside sentences that are still true after I2.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

const M1_ADDR = 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf';
const M2_XONLY = 'dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659';

const W = {
  net: 'testnet-10',
  address: 'kaspa:qr0lr4ml9fn3chekrqmjdkergxl93l4wrk3dankcgvjq776s9wn9jkdskewva',
  key: 'b7e151628aed2a6abf7158809cf4f3c762e7160f38b4da56a784d9045190cfef',
};

vi.mock('../../components/WalletContext', () => ({
  useWallet: () => ({
    address: W.address,
    isDevMode: !!W.key,
    devMode: W.key ? { privateKeyHex: W.key } : null,
    DevConnectPanel: () => React.createElement('div', { 'data-marker': 'dev-connect-panel' }, 'STUB_CONNECT'),
  }),
  getCurrentNetwork: () => W.net,
}));
vi.mock('../../lib/redeemer/covenantRedeemer', async (importOriginal) => {
  // Keep the PURE exports real (the page imports more than verifyAndSignSpend now);
  // only the wasm-touching verifier is stubbed.
  const real = await importOriginal();
  return { ...real, verifyAndSignSpend: vi.fn() };
});
vi.mock('../../components/DeployDisclosure', () => ({
  default: () => React.createElement('div', { 'data-marker': 'deploy-disclosure' }),
}));
vi.mock('../../components/ShareEmbedModal', () => ({
  default: () => React.createElement('div', { 'data-marker': 'share-embed-modal' }),
}));
vi.mock('../../components/ToastContext', () => ({
  toast: { error: () => {}, success: () => {}, info: () => {} },
}));

let originalFetch;
beforeEach(() => {
  originalFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(() => Promise.reject(new Error('fetch must not run during SSR render')));
  W.net = 'testnet-10';
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const EnforcedDeploy = (await import('../EnforcedDeploy.jsx')).default;

function renderAt(search) {
  return renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      { initialEntries: [`/deploy/enforced${search}`] },
      React.createElement(EnforcedDeploy)
    )
  );
}

const REAL = `?kind=multisig&members=${encodeURIComponent(`${M1_ADDR},${M2_XONLY}`)}&required=1`;

describe('I2: the spend boundary copy tells the new truth (m-of-n live, validated locally)', () => {
  it('says any m of the n member keys spend it - no longer every member', () => {
    const html = renderAt(REAL);
    expect(html).toMatch(/any 1 of the 2 member keys/i);
    expect(html).toMatch(/no longer (needs? )?every member/i);
  });

  it('says each pasted co-signature is verified in this browser before submit', () => {
    const html = renderAt(REAL);
    expect(html).toMatch(/verified in this browser/i);
    expect(html).toMatch(/before .*(submit|broadcast)/i);
  });

  it('the OLD boundary claim is gone (no "still requires every member" / hand-collection framing)', () => {
    const html = renderAt(REAL);
    expect(html).not.toMatch(/still requires every member/i);
    expect(html).not.toMatch(/spend flow ships in the next iteration/i);
  });

  it('keeps the honest interim-transport note: hand-pasted now, signing-request container next', () => {
    const html = renderAt(REAL);
    expect(html).toMatch(/signing-request container/i);
    expect(html).toMatch(/next iteration/i);
  });

  it('keeps the extension truth and sends signers to the cold-recovery tool', () => {
    const html = renderAt(REAL);
    expect(html).toMatch(/no browser wallet extension can sign/i);
    expect(html).toMatch(/cold-recovery tool/i);
    expect(html).toMatch(/does not take a private key/i);
  });

  it('still names the Covex-independent escape hatch (recovery bundle + tool)', () => {
    const html = renderAt(REAL);
    expect(html).toMatch(/recovery bundle/i);
    expect(html).toMatch(/recover-covenant\.mjs/);
  });
});

describe('I2 leaves the I1 deploy surfaces intact', () => {
  it('demo mode is untouched (faucet honesty, both mode buttons)', () => {
    const html = renderAt('?kind=multisig');
    expect(html).toMatch(/This server-assisted demo does not deploy on Kaspa/);
    expect(html).toContain('Real members (non-custodial)');
    expect(html).toContain('Dev-wallet demo (2-of-2)');
  });

  it('mainnet uses the real-member path instead of the server-assisted demo', () => {
    W.net = 'mainnet';
    const html = renderAt('?kind=multisig');
    expect(html).not.toContain('Live on Kaspa');
    expect(html).toContain('Member 1:');
    expect(html).not.toMatch(/disabled="" title="The non-custodial signing flow is built/);
  });
});
