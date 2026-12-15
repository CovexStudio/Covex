// EnforcedDeploy.deadmanI6.test.jsx - SSR gate for multi-party plan I6: real-owner
// non-custodial dead-man's switch (owner = the USER's key, not dev wallet 1) with an
// heir address field, honest who-can-do-what-when copy, and deadman added to the
// non-custodial spend surfaces.
//
// Same harness as EnforcedDeploy.multisigI1/I2.test.jsx: renderToStaticMarkup +
// URL deep-link (?kind=deadman&heir=<addr> mirrors ?members=/?resolver=), mocked
// wallet/heavy children; the page under test is the REAL EnforcedDeploy.
//
// What this pins:
//  1. Default = the dev-wallet demo (zero regression, SSR-pinned like I1), with an
//     additive mode toggle to "Real heir (non-custodial)".
//  2. Real mode: the owner is the CONNECTED key (the backend derives the owner
//     branch from deployer_addr - no owner key ever travels in the spec), the heir
//     comes from a locally-decoded address, and the copy states the exact DAA-based
//     timeout semantics + the extension/raw-key/recovery-bundle boundary truths.
//  3. The external-covenant panel advertises deadman:DAA (deep-linked open via
//     ?panel=external, SSR-safe).
//  4. Testnet-first: the deadman tile stays disabled on mainnet, exactly as strict
//     as before; the mainnet banner stops claiming deadman is dev-wallet-only.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

// Ground-truth vectors captured from @onekeyfe/kaspa-wasm (see kaspaAddress.test.js).
const HEIR_ADDR = 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf';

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
  W.key = 'b7e151628aed2a6abf7158809cf4f3c762e7160f38b4da56a784d9045190cfef';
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

const REAL = `?kind=deadman&heir=${encodeURIComponent(HEIR_ADDR)}`;

describe('deadman demo mode (default): additive, still honestly labeled', () => {
  it('defaults to the dev-wallet demo with both mode choices visible', () => {
    const html = renderAt('?kind=deadman');
    expect(html).toContain('Real heir (non-custodial)');
    expect(html).toContain('Dev-wallet demo');
    // Demo explainer survives verbatim truths: dev wallet 1 is the demo owner.
    expect(html).toMatch(/owner \(dev wallet 1\)/i);
    expect(html).toMatch(/This server-assisted demo does not deploy on Kaspa/);
    // No heir field in demo mode (the tile chip may mention "heir address" in
    // prose; the FIELD is identified by its aria-label).
    expect(html).not.toContain('aria-label="Heir address or x-only pubkey"');
  });

  it('labels the testnet dev-wallet path honestly without a stale built-gated chip', () => {
    const html = renderAt('?kind=deadman');
    expect(html).toContain('Server-assisted demo');
    expect(html).not.toContain('Built, gated');
    // And no tile offers a testnet: the mainnet-only sweep removed every such offer.
    expect(html).not.toMatch(/non-custodial \(testnet\)/i);
  });
});

describe('deadman real-heir mode (?heir= deep link, like ?members=)', () => {
  it('renders the heir field prefilled from the deep link', () => {
    const html = renderAt(REAL);
    expect(html).toContain('aria-label="Heir address or x-only pubkey"');
    expect(html).toContain(HEIR_ADDR);
  });

  it('says the OWNER is the connected key and the deploy is non-custodial', () => {
    const html = renderAt(REAL);
    expect(html).toMatch(/owner is your connected key/i);
    expect(html).toMatch(/funding transaction locally/i);
    expect(html).toMatch(/server never holds/i);
    // The faucet hint is a demo-only truth and must NOT leak into real mode.
    expect(html).not.toMatch(/no live deploy path/i);
  });

  it('explains what the heir field accepts and what is rejected (decoded locally, ECDSA/P2SH refused)', () => {
    const html = renderAt(REAL);
    expect(html).toMatch(/decoded locally/i);
    expect(html).toMatch(/ECDSA/);
  });

  it('states the exact DAA-based timeout semantics: owner any time, heir only from the deadline', () => {
    const html = renderAt(REAL);
    expect(html).toMatch(/owner.*any time/i);
    expect(html).toMatch(/heir can claim only/i);
    expect(html).toMatch(/DAA/);
    expect(html).toMatch(/OpCheckLockTimeVerify/);
    expect(html).toMatch(/not a calendar date/i);
  });

  it('tells the truth that the deadline is fixed at deploy (refresh = redeem + redeploy)', () => {
    const html = renderAt(REAL);
    expect(html).toMatch(/fixed at deploy/i);
    expect(html).toMatch(/redeem .*redeploy|redeploy .*fresh/i);
  });

  it('tells the heir-side boundary truths: bundle handover, no extension signing, cold-recovery tool', () => {
    const html = renderAt(REAL);
    expect(html).toMatch(/give the heir the recovery bundle/i);
    expect(html).toMatch(/no browser wallet extension can sign/i);
    expect(html).toMatch(/cold-recovery tool/i);
    expect(html).toMatch(/recover-covenant\.mjs/);
  });

  it('the deploy CTA is the non-custodial lock, not the demo path', () => {
    const html = renderAt(REAL);
    expect(html).toMatch(/Dead-man/);
    expect(html).toMatch(/\(non-custodial\)/);
  });

  it('without a signing key, real mode refuses a private key instead of a dead deploy button', () => {
    W.key = null;
    const html = renderAt(REAL);
    expect(html).toMatch(/does not take a private key/i);
    expect(html).not.toContain('data-marker="dev-connect-panel"');
  });
});

describe('the external-covenant panel includes deadman (?panel=external deep link)', () => {
  it('advertises deadman:DAA among the spendable kind strings', () => {
    const html = renderAt('?panel=external');
    expect(html).toMatch(/deadman:DAA/);
  });
});

describe('mainnet deadman mode', () => {
  it('selects the real-key path and keeps the tile live on mainnet', () => {
    W.net = 'mainnet';
    const html = renderAt('?kind=deadman');
    expect(html).toContain('Your wallet signs the funding transaction in this browser');
    expect(html).not.toContain('Live on Kaspa');
    expect(html).toContain('aria-label="Heir address or x-only pubkey"');
    expect(html).not.toMatch(/disabled="" title="The non-custodial signing flow is built/);
  });

  it('the mainnet banner no longer lumps deadman with the dev-wallet-only kinds', () => {
    W.net = 'mainnet';
    const html = renderAt('?kind=singlesig');
    expect(html).toContain("Owner or heir funds from Build. This older form does not fund it.");
    expect(html).not.toMatch(/HTLC,\s*channel,\s*dead-man/i);
  });
});
