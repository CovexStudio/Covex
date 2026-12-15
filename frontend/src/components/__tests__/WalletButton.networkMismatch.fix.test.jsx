import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Fix 3 (W1 batch): the wallet-vs-app network mismatch must be VISIBLE, not
// silently swallowed. WalletButton exports the presentational
// NetworkMismatchNotice so its honest copy is testable without a DOM.
//
// WalletButton imports useWallet + helpers from WalletContext, which statically
// pulls @kasflow/wallet-connector -> bare @onekeyfe/kaspa-wasm (no
// Node-resolvable entry), so - like WalletContext.devSign.test.js - the module
// graph is stubbed. Only the pure component and the wiring pin are exercised.
vi.mock('../WalletContext', () => ({
  useWallet: () => ({}),
  NETWORK_LABELS: {
    'testnet-12': 'TN12 (Toccata)',
    'testnet-10': 'TN10',
    'mainnet': 'MAINNET',
    'mainnet-1': 'MAINNET',
  },
  getCurrentNetwork: () => 'testnet-12',
  onNetworkChange: () => () => {},
  walletPrimaryAction: () => ({ kind: 'install', label: 'Install' }),
  isMobile: () => false,
}));

const { NetworkMismatchNotice } = await import('../WalletButton.jsx');
const btnSrc = readFileSync(fileURLToPath(new URL('../WalletButton.jsx', import.meta.url)), 'utf8');
expect(btnSrc).toContain("NETWORK_LABELS[network] || 'Kaspa'");
expect(btnSrc).not.toContain("NETWORK_LABELS[network] || 'MAINNET'");

describe('NetworkMismatchNotice (fix 3: visible wrong-network warning)', () => {
  it('names both networks and says sending is blocked', () => {
    const html = renderToStaticMarkup(
      <NetworkMismatchNotice mismatch={{ wallet: 'mainnet', app: 'testnet-12' }} />
    );
    expect(html).toContain('MAINNET');
    expect(html).toContain('TN12 (Toccata)');
    expect(html).toMatch(/wrong network/i);
    expect(html).toMatch(/blocked/i);
    // It is an alert, not decoration.
    expect(html).toContain('role="alert"');
  });

  it('falls back to the raw network id when no label exists', () => {
    const html = renderToStaticMarkup(
      <NetworkMismatchNotice mismatch={{ wallet: 'devnet', app: 'testnet-12' }} />
    );
    expect(html).toContain('devnet');
  });

  it('renders nothing when there is no mismatch', () => {
    expect(renderToStaticMarkup(<NetworkMismatchNotice mismatch={null} />)).toBe('');
  });

  it('is wired into the connected account panel with the context mismatch state', () => {
    const panel = btnSrc.slice(btnSrc.indexOf('aria-label="Account"'));
    expect(panel).toContain('<NetworkMismatchNotice mismatch={networkMismatch}');
    // And the state really comes from useWallet().
    expect(btnSrc).toMatch(/networkMismatch[\s\S]{0,200}= useWallet\(\)|useWallet\(\)[\s\S]{0,40}networkMismatch|networkMismatch \} = useWallet\(\)/);
  });
});
