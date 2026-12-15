import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

// ZK Market page contract (docs/ZK-MARKET.md): while the backend routes have
// not landed, the page renders the honest pre-open state and never fakes rows;
// the fee everywhere is the single MARKET_FEE_KAS constant.
//
// WalletContext transitively pulls bare kaspa-wasm (unresolvable under vitest's
// node env); mock it exactly like the other page tests do.
vi.mock('../../components/WalletContext', () => ({
  useWallet: () => ({ address: '' }),
  getCurrentNetwork: () => 'mainnet',
}));

const { default: ZkMarket } = await import('../ZkMarket.jsx');
const { MARKET_FEE_KAS } = await import('../../lib/zkmarket/jobsApi.js');

const html = renderToStaticMarkup(
  <MemoryRouter>
    <ZkMarket />
  </MemoryRouter>
);

describe('the ZK Market page', () => {
  it('renders the market framing and the three-step explainer', () => {
    expect(html).toContain('Market');
    expect(html).toContain('Post the job');
    expect(html).toContain('Provers compete');
    expect(html).toContain('You get paid, automatically');
  });

  it('states the fee from the single constant, never a re-typed number', () => {
    expect(MARKET_FEE_KAS).toBe(5);
    expect(html).toContain(`${MARKET_FEE_KAS} KAS`);
  });

  it('promises the automatic payout, and that self-proving stays free', () => {
    // The core mechanic (owner directive 2026-08-13): the winner never claims.
    expect(html).toMatch(/automatically/i);
    expect(html).toMatch(/nothing to come back and claim/i);
    expect(html).toMatch(/free, always/i);
  });

  it('speaks to users, never in internal release vocabulary', () => {
    // This page shipped ahead of its backend, and the empty state named the
    // repository, the doc file and the deploy pipeline. Users read this.
    for (const jargon of ['backend', 'landing', 'docs/', 'repository', 'gate-pass', 'production']) {
      expect(html.toLowerCase()).not.toContain(jargon.toLowerCase());
    }
  });

  it('shows the loading state on first paint and never a fabricated job row', () => {
    // SSR renders the pre-fetch frame: the loading state, no job cards, and no
    // invented figures.
    expect(html).toMatch(/Loading jobs/i);
    expect(html).not.toMatch(/Open job/);
  });

  it('carries no em dash, en dash, or circled-i glyph', () => {
    const EM = String.fromCharCode(0x2014);
    const EN = String.fromCharCode(0x2013);
    expect(html.includes(EM)).toBe(false);
    expect(html.includes(EN)).toBe(false);
    expect(html).not.toContain('lucide-info');
  });
});
