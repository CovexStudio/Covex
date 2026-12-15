import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const buttonSource = readFileSync(fileURLToPath(new URL('../WalletButton.jsx', import.meta.url)), 'utf8');

describe('connect drawer names only the proved wallet', () => {
  it('does not put Recover on the connect sheet', () => {
    const start = buttonSource.indexOf('id="wallet-connect-dialog"');
    const drawer = buttonSource.slice(start, buttonSource.indexOf('aria-label="Connect wallet"'));
    expect(start).toBeGreaterThan(-1);
    expect(drawer.length).toBeGreaterThan(200);
    expect(drawer).not.toContain('wallet-connect-recover');
    expect(drawer).not.toContain('href="/recover"');
    expect(drawer).not.toContain('MobileConnectHelp');
    expect(drawer).not.toMatch(/In-browser key|Ready on this device/);
  });

  it('does not list a second wallet or a local-key peer in the drawer', () => {
    expect(buttonSource).not.toContain('Ready on this device');
    expect(buttonSource).not.toContain('Use a local key');
    expect(buttonSource).not.toContain('<InBrowserKeyRow');
    expect(buttonSource).not.toContain('Funds and spends covenants here.');
    expect(buttonSource).toContain('w.hosted');
    expect(buttonSource).toContain('aria-label="Covex Wallet"');
    expect(buttonSource).toContain('Open Covex Wallet');
    expect(buttonSource).toContain('wallet-connect-lede');
    expect(buttonSource).toContain('wallet-choice-orb');
    expect(buttonSource).not.toContain('wallet-choice-lockup');
    expect(buttonSource).toContain('Your key stays on this device.');
    expect(buttonSource).not.toContain('Open Covex Wallet to approve.');
    const drawer = buttonSource.slice(
      buttonSource.indexOf('id="wallet-connect-dialog"'),
      buttonSource.indexOf('aria-label="Connect wallet"'),
    );
    expect(drawer).toContain('CovexMark size={40}');
    expect(drawer.indexOf('wallet-choice-orb')).toBeLessThan(drawer.indexOf('wallet-choice--offered'));
    expect(drawer).not.toContain('sr-only');
  });
});
