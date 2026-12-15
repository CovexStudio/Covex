import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../../components/WalletContext', () => ({
  useWallet: () => ({ address: '', balance: null, sendPayment: vi.fn(), buildUri: vi.fn(), signMessage: vi.fn(), connecting: false }),
  getCurrentNetwork: () => 'mainnet',
  NETWORK_LABELS: { mainnet: 'Mainnet' },
}));

const { CovenantLogicDisclosure } = await import('../CovenantInteractive.jsx');

const RAW_SUMMARY = 'Pays 95% to the <b>winner</b> & 5% fee "immediately"';
const ESCAPED_SUMMARY = 'Pays 95% to the &lt;b&gt;winner&lt;/b&gt; &amp; 5% fee &quot;immediately&quot;';

const baseCov = {
  name: 'Winner Takes All',
  tx_id: 'abc123def456',
  creator_addr: 'kaspa:qqcreator',
  amount_kaspa: 1000,
  category: 'Games',
  verified_tier: 'PRO',
  network: 'mainnet',
  enforcement_reality: 'on-chain',
  timestamp: 1750000000,
  full_logic_summary: RAW_SUMMARY,
  description: 'A test covenant',
};

const render = (covenant = baseCov) => renderToStaticMarkup(
  React.createElement(CovenantLogicDisclosure, { covenant })
);

describe('native covenant logic disclosure', () => {
  it('always renders the indexed full_logic_summary in its own native section', () => {
    const html = render();
    expect(html).toContain('Full Covenant Logic (public by default)');
    expect(html).toContain(ESCAPED_SUMMARY);
  });

  it('keeps the logic inside the matching disclosure container', () => {
    const html = render();
    const sectionStart = html.indexOf('Full Covenant Logic (public by default)');
    const logicAt = html.indexOf(ESCAPED_SUMMARY);
    expect(sectionStart).toBeGreaterThan(-1);
    expect(logicAt).toBeGreaterThan(sectionStart);
  });

  it('escapes indexed content instead of executing stored markup', () => {
    const html = render({ ...baseCov, full_logic_summary: 'Sends all funds <script>alert(1)</script> to the winner' });
    expect(html).not.toContain('<script');
    expect(html).toContain('Sends all funds &lt;script&gt;alert(1)&lt;/script&gt; to the winner');
  });

  it('renders the indexed summary exactly once', () => {
    const html = render();
    expect(html.split(ESCAPED_SUMMARY).length - 1).toBe(1);
  });
});
