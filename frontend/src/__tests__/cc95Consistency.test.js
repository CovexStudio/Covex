import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// Owner request (2026-12-17): consistency pass. Every page opens at the top, text pages sit on one shared
// surface, and the account menu stays reachable on short landscape phones.
const src = (p) => fs.readFileSync(path.resolve(__dirname, '..', p), 'utf8');

describe('consistency: consistency pass', () => {
  it('/claim opens at the top: the claim section renders first and nothing scrolls it into view', () => {
    const sandbox = src('pages/Sandbox.jsx');
    expect(sandbox).toMatch(/const claimFirst = location\.hash === '#claim'/);
    expect(sandbox).toContain('data-claim-first="1"');
    const claim = src('components/BuildClaim.jsx');
    expect(claim).not.toMatch(/scrollIntoView/);
    expect(claim).toMatch(/window\.scrollTo\(0, 0\)/);
  });
  it('legal pages and My covenants use the shared surface and page heading', () => {
    for (const f of ['pages/Terms.jsx', 'pages/Privacy.jsx', 'pages/Risk.jsx']) expect(src(f)).toContain('cx-surface cx-prose');
    const mine = src('pages/MyCovenants.jsx');
    expect(mine).toContain('cx-mine-page');
    expect(mine).toContain('h-display');
    expect(src('main.jsx')).toContain("import './styles/consistency.css'");
    const css = src('styles/consistency.css');
    expect(css).toMatch(/\.cx-surface \{/);
    expect(css).not.toMatch(/[\u2013\u2014]/);
  });
  it('keeps the short landscape account menu anchored and scrollable with an accessible exit', () => {
    const btn = src('components/WalletButton.jsx');
    const css = src('components/walletMenuPortal.css');
    expect(btn).toContain('window.visualViewport');
    expect(btn).toContain('r.bottom) + 6');
    expect(btn).toContain('aria-label="Close account menu"');
    expect(btn).toContain('aria-expanded={!!panel}');
    expect(btn).not.toContain('wallet-account-tail');
    expect(btn).toMatch(/className="wallet-menu-controls"[\s\S]*className="wallet-menu-disconnect"/);
    expect(css).toContain('max-height: calc(var(--wallet-space)');
    expect(css).toContain('env(safe-area-inset-bottom');
    expect(css).toMatch(/\.wallet-menu-head \{\s*position: sticky/);
    expect(css).not.toContain('is-sheet');
  });
});

describe('consistency: claim fragment', () => {
  it('RouteMeta opens /sandbox#claim at the top and does not follow the fragment', () => {
    const rm = fs.readFileSync(path.resolve(__dirname, '..', 'components/RouteMeta.jsx'), 'utf8');
    expect(rm).toContain("const claimTop = pathname === '/sandbox' && hash === '#claim';");
    expect(rm).toContain('useEffect(() => (claimTop ? scrollToTopSettled() : undefined), [claimTop, key]);');
    expect(fs.readFileSync(path.resolve(__dirname, '..', 'components/BuildClaim.jsx'), 'utf8')).toContain("id={first ? undefined : 'claim'}");
  });
});

describe('consistency: MAX trust line', () => {
  it('a MAX creator event does not say "by its creator" in the trust line', () => {
    const page = fs.readFileSync(path.resolve(__dirname, '..', 'sites/CreatorEventPage.jsx'), 'utf8');
    // CC-111: the trust line and the strip are gone from creator event pages.
    expect(page).not.toContain('by its creator');
    expect(page).not.toContain('ps-trust');
  });
});
