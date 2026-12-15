// kaspaLogo.test.js - owner t38u: the Kaspa mark is the official one from kaspa.org/assets, stored
// locally, and no homemade K stands in for it on the site wallet menu or in the wallet.
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const rel = (p) => fileURLToPath(new URL(p, import.meta.url));
const OFFICIAL_K_PATH = 'M149.42,76.34c-2.8-6.76-7.22-13.03-12.32-18.12';

describe('official Kaspa icon', () => {
  it('the site ships the official green icon (teal coin, white K) as a local file', () => {
    const p = rel('../../../public/kaspa-icon-green.svg');
    expect(existsSync(p)).toBe(true);
    const svg = readFileSync(p, 'utf8');
    expect(svg).toContain('#70c7ba');
    expect(svg).toContain('#fff');
    expect(svg).toContain(OFFICIAL_K_PATH);
    expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
  });

  it('the site wallet menu shows it unmodified', () => {
    const btn = readFileSync(rel('../../components/WalletButton.jsx'), 'utf8');
    expect(btn).toContain('src="/kaspa-icon-green.svg"');
    expect(btn).not.toContain('/kaspa-k.png');
    const css = readFileSync(rel('../../index.css'), 'utf8');
    const rule = css.slice(css.indexOf('.wallet-menu .wallet-menu-kas {'));
    const block = rule.slice(0, rule.indexOf('}'));
    expect(block).not.toMatch(/padding|background:\s*#/);
  });

  it('the wallet draws the official icon with the white K, and keeps the file local', () => {
    const html = readFileSync(rel('../../../../wallet/web/index.html'), 'utf8');
    const mark = html.slice(html.indexOf('asset-mark kaspa-mark'), html.indexOf('asset-copy'));
    expect(mark).toContain(OFFICIAL_K_PATH);
    expect(mark).toContain('fill="#fff"');
    expect(mark).not.toContain('#1a1a1a');
    expect(existsSync(rel('../../../../wallet/web/icons/kaspa-icon-green.svg'))).toBe(true);
  });
});
