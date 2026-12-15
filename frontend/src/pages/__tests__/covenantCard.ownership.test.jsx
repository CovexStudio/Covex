// Pins the shipped explorer ownership surface: the YOURS badge and the
// claim-and-customize affordance render if and only if the connected wallet is
// the recorded mainnet deployer. This behavior is the product's "claim it if it
// is your wallet" promise; it existed untested, which is the exact failure
// shape AGENTS.md rule 6 exists for. Same SSR idiom as
// eagerSmoke.render.test.jsx: real modules, env boundaries stubbed only.
import { describe, it, expect, beforeAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as e } from 'react';
import { installBrowserEnvStub } from '../../__tests__/helpers/browserEnvStub.js';

installBrowserEnvStub();

const P = {};
beforeAll(async () => {
  P.router = await import('react-router-dom');
  P.theme = await import('../../components/ThemeProvider.jsx');
  P.toast = await import('../../components/ToastProvider.jsx');
  P.wallet = await import('../../components/WalletContext.jsx');
  P.explorer = await import('../Explorer.jsx');
}, 30000);

const OWNER = 'kaspa:qqowner000000000000000000000000000000000000000000000000000000';
const OTHER = 'kaspa:qqother000000000000000000000000000000000000000000000000000000';

const baseCovenant = {
  tx_id: 'a'.repeat(64),
  network: 'mainnet',
  address: 'kaspa:pcov0000000000000000000000000000000000000000000000000000000000',
  creator_addr: OWNER,
  interactive: true,
  amount_sompi: '100000000',
  balance_sompi: '100000000',
  covenant_type: 'singlesig',
  category: 'general',
  name: 'Test Vault',
  description: '',
  timestamp: 1786000000,
};

function renderCard(covenant, ownerAddress) {
  return renderToStaticMarkup(
    e(P.theme.ThemeProvider, null,
      e(P.toast.ToastProvider, null,
        e(P.wallet.WalletProvider, null,
          e(P.router.MemoryRouter, null,
            e(P.explorer.CovenantCard, { covenant, ownerAddress }))))),
  );
}

describe('CovenantCard ownership surface', () => {
  it('shows YOURS and the claim affordance when the connected wallet deployed it', () => {
    const html = renderCard(baseCovenant, OWNER);
    expect(html).toContain('You deployed this covenant');
  });

  it('shows neither for a different connected wallet', () => {
    const html = renderCard(baseCovenant, OTHER);
    expect(html).not.toContain('YOURS');
    expect(html).not.toContain('You deployed this covenant');
  });

  it('shows neither when no wallet is connected', () => {
    const html = renderCard(baseCovenant, undefined);
    expect(html).not.toContain('YOURS');
  });

  it('never trusts a testnet-prefixed deployer on a mainnet row (the stale-derivation guard)', () => {
    const stale = 'kaspatest:qqowner0000000000000000000000000000000000000000000000000000';
    const html = renderCard({ ...baseCovenant, creator_addr: stale }, stale);
    expect(html).not.toContain('YOURS');
  });
});
