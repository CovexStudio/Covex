import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import SiteTerminal, { SiteTerminalInspectButton } from '../SiteTerminal.jsx';

vi.mock('../../components/WalletContext', () => ({
  useWallet: () => ({ address: '' }),
}));

const KEY = '11'.repeat(32);
const singlesig = `20${KEY}ac`;

describe('SiteTerminal host chrome', () => {
  it('always paints the inspect dock', () => {
    const html = renderToStaticMarkup(
      <SiteTerminal
        covenant={{
          name: 'Vault',
          redeem_kind: 'singlesig',
          redeem_script_hex: singlesig,
          current_balance_kas: 3,
          network: 'mainnet',
        }}
        lockedKas={3}
        lockedVerified
      />,
    );
    expect(html).toContain('data-site-terminal="dock"');
    expect(html).toContain('Details');
    expect(html).toContain('Single-key lock');
    expect(html).toContain('data-site-terminal="host"');
  });

  it('header button names the sheet', () => {
    const html = renderToStaticMarkup(<SiteTerminalInspectButton open={false} onClick={() => {}} />);
    expect(html).toContain('data-site-terminal="open"');
    expect(html).toContain('Details');
    expect(html).toContain('aria-label="Details"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-controls="covex-details-sheet"');
    expect(html).toContain('data-covex-details-control="1"');
    const closed = renderToStaticMarkup(<SiteTerminalInspectButton open onClick={() => {}} />);
    expect(closed).toContain('data-site-terminal="close"');
    expect(closed).toContain('aria-label="Close details"');
    expect(closed).toContain('×');
  });

  it('open sheet shows a visual lock board with spend actions', () => {
    const html = renderToStaticMarkup(
      <SiteTerminal
        open
        covenant={{
          name: 'Vault',
          redeem_kind: 'singlesig',
          redeem_script_hex: singlesig,
          current_balance_kas: 3,
          network: 'mainnet',
        }}
        lockedKas={3}
        lockedVerified
      />,
    );
    expect(html).toContain('data-site-terminal="sheet"');
    expect(html).toContain('data-site-terminal="close"');
    expect(html).toContain('aria-label="Close details"');
    expect(html).toContain('×');
    expect(html).toContain('site-terminal-x');
    expect(html).toContain('data-site-terminal="briefing"');
    expect(html).toContain('Details');
    expect(html).toContain('Single-key lock');
    expect(html).toContain('data-site-terminal="act"');
    expect(html).toContain('data-site-terminal="disclosure"');
    expect(html).toContain('Not written');
    expect(html).toContain('data-site-terminal="input"');
    expect(html).toContain('aria-label="Covenant command"');
    expect(html).toContain('data-site-terminal="prompt"');
    expect(html).toContain('lock&gt;');
    expect(html).not.toContain('readOnly');
    expect(html).not.toContain('Type dump');
    expect(html).not.toContain('Ready. Type');
    expect(html).not.toContain('help | status | buy');
    expect(html).not.toContain('Tab completes');
    expect(html).not.toContain('Accepted commands for this page');
    expect(html).not.toMatch(/>Run</);
  });

  it('inline prompt is a console, not a help dump', () => {
    const html = renderToStaticMarkup(
      <SiteTerminal
        layout="inline"
        covenant={{
          name: 'Vault',
          redeem_kind: 'singlesig',
          redeem_script_hex: singlesig,
          current_balance_kas: 3,
          network: 'mainnet',
        }}
        lockedKas={3}
        lockedVerified
      />,
    );
    expect(html).toContain('data-site-terminal="inline"');
    expect(html).toContain('data-site-terminal="prompt"');
    expect(html).toContain('lock&gt;');
    expect(html).not.toContain('help | status | buy');
    expect(html).not.toContain('Tab completes');
    expect(html).not.toContain('Accepted commands for this page');
    expect(html).not.toMatch(/>Run</);
  });
});

describe('CovenantInteractive always mounts the terminal', () => {
  const page = readFileSync(new URL('../../pages/CovenantInteractive.jsx', import.meta.url), 'utf8');
  it('imports and mounts SiteTerminal outside a custom-surface gate', () => {
    expect(page).toContain("import SiteTerminal from '../components/SiteTerminal.jsx'");
    expect(page).toContain('<SiteTerminal');
    expect(page).toContain('setSiteDetails');
    const bar = readFileSync(new URL('../ExploreReturn.jsx', import.meta.url), 'utf8');
    expect(bar).toContain('SiteTerminalInspectButton');
    expect(bar).toContain("from './SiteTerminalInspectButton.jsx'");
    expect(bar).not.toMatch(/from ['"]\.\/SiteTerminal\.jsx['"]/);
    expect(bar).toContain('data-details-rail');
    const mount = page.lastIndexOf('<SiteTerminal');
    const lastCustom = page.lastIndexOf('{hasCustomSurface && (');
    expect(mount).toBeGreaterThan(lastCustom);
  });
});
