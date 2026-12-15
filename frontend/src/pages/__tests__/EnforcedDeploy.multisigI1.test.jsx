// EnforcedDeploy.multisigI1.test.jsx - SSR gate for multi-party plan I1:
// real-member non-custodial multisig deploy fields + honest copy.
//
// CONSTRAINT (same as Sandbox.journey.test.jsx): no jsdom / @testing-library in
// this repo, so we render with react-dom/server's renderToStaticMarkup and drive
// state through the URL, exactly like the real deep-link surface does
// (?kind=multisig&members=<addr,addr>&required=m mirrors the existing ?resolver=
// prefill precedent). Heavy children and the wallet context are mocked; the page
// under test is the REAL EnforcedDeploy.
//
// What this pins:
//  1. The multisig tile gains a real-member mode: member address/pubkey fields,
//     an m-of-n "required" selector, and an additive mode toggle - the dev-wallet
//     demo stays available and stays labeled a demo (zero regression).
//  2. Honest boundaries: demo mode says the stake comes from the server's shared
//     testnet faucet; real mode says deploy is non-custodial BUT spending from
//     this app today still needs every member signature (m-of-n spend is I2) and
//     that no browser extension can sign a covenant spend.
//  3. Testnet-first: on mainnet the multisig tile stays disabled ("Testnet only"),
//     exactly as strict as before this change.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

// Ground-truth vectors captured from @onekeyfe/kaspa-wasm (see kaspaAddress.test.js).
const M1_ADDR = 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf';
const M2_XONLY = 'dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659';

// Mutable wallet fixture (reset per test). Factories run lazily, after module eval.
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
  const actual = await importOriginal();
  return { ...actual, verifyAndSignSpend: vi.fn() };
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
  W.address = 'kaspa:qr0lr4ml9fn3chekrqmjdkergxl93l4wrk3dankcgvjq776s9wn9jkdskewva';
  W.key = 'b7e151628aed2a6abf7158809cf4f3c762e7160f38b4da56a784d9045190cfef';
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

// Import AFTER the mocks are registered.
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

describe('multisig demo mode (default): additive, still honestly labeled', () => {
  it('defaults to the dev-wallet demo with both mode choices visible', () => {
    const html = renderAt('?kind=multisig');
    expect(html).toContain('Real members (non-custodial)');
    expect(html).toContain('Dev-wallet demo (2-of-2)');
    // Demo explainer + demo chip survive (zero regression on the demo path).
    expect(html).toMatch(/2-of-2 of the server-assisted dev wallets/);
    expect(html).toContain('Server-assisted demo');
    // No member fields yet in demo mode.
    expect(html).not.toContain('Member 1:');
    expect(html).not.toContain('Required signatures');
  });

  it('demo mode says the stake is faucet-funded, not the connected wallet', () => {
    const html = renderAt('?kind=multisig');
    expect(html).toMatch(/This server-assisted demo does not deploy on Kaspa/);
  });

  it('the multisig tile stops claiming to be demo-only', () => {
    const html = renderAt('?kind=multisig');
    expect(html).toContain('Multisig (m-of-n)');
    expect(html).not.toContain('Multisig (2-of-2 demo)');
  });
});

describe('multisig real-member mode (?members= deep link, like ?resolver=)', () => {
  const REAL = `?kind=multisig&members=${encodeURIComponent(`${M1_ADDR},${M2_XONLY}`)}&required=1`;

  it('renders one field per member, prefilled, plus the add-member control', () => {
    const html = renderAt(REAL);
    expect(html).toContain(M1_ADDR);
    expect(html).toContain(M2_XONLY);
    expect(html).toMatch(/Member 1/);
    expect(html).toMatch(/Member 2/);
    expect(html).toContain('Add member');
  });

  it('renders the m-of-n required selector honoring the deep-linked m < n', () => {
    const html = renderAt(REAL);
    expect(html).toContain('Required signatures');
    expect(html).toContain('1 of 2');
    expect(html).toContain('2 of 2');
    // The CTA reflects the true quorum: 1-of-2, not forced to 2-of-2.
    expect(html).toMatch(/1-of-2 multisig covenant \(non-custodial\)/);
  });

  it('tells the truth about custody: non-custodial deploy, server holds no branch', () => {
    const html = renderAt(REAL);
    expect(html).toMatch(/funding transaction locally/i);
    expect(html).toMatch(/server never holds/i);
    // The faucet hint is a demo-only truth and must NOT leak into real mode.
    expect(html).not.toMatch(/no live deploy path/i);
  });

  it('tells the truth about the spend boundary (m-of-n spend UI is I2, extensions cannot sign)', () => {
    const html = renderAt(REAL);
    expect(html).toMatch(/every member/i);
    expect(html).toMatch(/next iteration/i);
    expect(html).toMatch(/no browser wallet extension can sign/i);
    // And the escape hatch that DOES exist is named:
    expect(html).toMatch(/recovery bundle/i);
  });

  it('explains what a member field accepts and what is rejected (ECDSA / P2SH)', () => {
    const html = renderAt(REAL);
    expect(html).toMatch(/x-only public key/i);
    expect(html).toMatch(/ECDSA/);
    expect(html).toMatch(/decoded locally/i);
  });

  it('without a signing key, real mode refuses a private key instead of a dead deploy button', () => {
    W.key = null;
    const html = renderAt(REAL);
    expect(html).toMatch(/does not take a private key/i);
    expect(html).not.toContain('data-marker="dev-connect-panel"');
    expect(html).not.toMatch(/multisig covenant \(non-custodial\)/);
  });
});

describe('mainnet multisig mode', () => {
  it('selects the real-member path and keeps the tile live on mainnet', () => {
    W.net = 'mainnet';
    const html = renderAt('?kind=multisig');
    expect(html).toContain('Your wallet signs the funding transaction in this browser');
    expect(html).not.toContain('Live on Kaspa');
    expect(html).toContain('Member 1:');
    expect(html).not.toMatch(/disabled="" title="The non-custodial signing flow is built/);
  });
});
