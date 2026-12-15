import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

const markSrc = read('../HeaderTierMark.jsx');
const walletSrc = read('../WalletButton.jsx');
const appSrc = read('../../App.jsx');

describe('paid tier lives in the connected wallet, not the header', () => {
  it('App.jsx does not mount HeaderTierMark beside Connect', () => {
    expect(appSrc).not.toMatch(/import HeaderTierMark/);
    expect(appSrc).not.toMatch(/<HeaderTierMark/);
  });

  it('the connected pill and the account popover both render the mark', () => {
    expect(walletSrc).toMatch(/import HeaderTierMark from '\.\/HeaderTierMark'/);
    expect(walletSrc).toContain('<HeaderTierMark variant="chip" />');
    expect(walletSrc).toContain('<HeaderTierMark variant="panel" />');
    expect(walletSrc).toContain('id="wallet-account-popover"');
    const chipAt = walletSrc.indexOf('<HeaderTierMark variant="chip" />');
    const panelAt = walletSrc.indexOf('<HeaderTierMark variant="panel" />');
    const popoverAt = walletSrc.indexOf('id="wallet-account-popover"');
    expect(chipAt).toBeGreaterThan(-1);
    expect(panelAt).toBeGreaterThan(popoverAt);
    expect(chipAt).toBeLessThan(popoverAt);
  });

  it('the popover panel is a Membership row that names the served day', () => {
    expect(markSrc).toContain('variant === \'panel\'');
    expect(markSrc).toContain('Membership');
    expect(markSrc).toContain('Until ${mark.day}');
    expect(markSrc).not.toMatch(/See Pricing/);
    expect(markSrc).toContain('kicker mb-1.5');
  });
});
