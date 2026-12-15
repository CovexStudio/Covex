import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import TrustBadge from '../../components/TrustBadge.jsx';
import HonestLimits from '../../components/HonestLimits.jsx';

vi.mock('../../components/WalletContext', () => ({
  useWallet: () => ({ address: '', balance: null, sendPayment: vi.fn(), buildUri: vi.fn(), signMessage: vi.fn(), connecting: false }),
  getCurrentNetwork: () => 'mainnet',
  NETWORK_LABELS: { mainnet: 'Mainnet' },
}));

const { unlockConditionSummary } = await import('../CovenantInteractive.jsx');

const RETIRED_ADJECTIVE = new RegExp('recompu' + 'table', 'i');
const RETIRED_ENGINE = new RegExp('Cove' + 'x engine', 'i');

const renderTrust = (covenant) => renderToStaticMarkup(
  React.createElement(React.Fragment, null,
    React.createElement(TrustBadge, { covenant, inspect: false }),
    React.createElement(HonestLimits, { covenant })
  )
);

describe('native covenant trust copy', () => {
  it('labels attested records without claiming their assertion is script-gated', () => {
    const covenant = { enforcement_reality: 'oracle-attested', redeem_kind: 'oracle_escrow' };
    const html = renderTrust(covenant);
    const summary = unlockConditionSummary(covenant);
    expect(html).toMatch(/RESOLVER-ATTESTED/i);
    expect(html).toContain('off-chain assertion');
    expect(html).toContain('not necessarily script-gated');
    expect(summary).toContain('configured signature condition');
    expect(summary).toContain('recovery-only');
  });

  it('describes hybrid input types without assuming every covenant uses a signature', () => {
    const html = renderTrust({ enforcement_reality: 'hybrid' });
    expect(html).toContain('committed secret reveal');
    expect(html).toContain('configured attestor signature');
    expect(html).toContain('Inspect the exact script');
    expect(html).toContain('not trustless');
  });

  it('uses consensus-enforced wording for on-chain covenants', () => {
    const html = renderTrust({ enforcement_reality: 'on-chain', redeem_kind: 'timelock' });
    expect(html).toMatch(/ON-CHAIN/i);
    expect(html).toContain('enforced by any Kaspa node at spend');
    expect(html).not.toMatch(/RESOLVER-ATTESTED/i);
  });

  it('states that metadata-only records enforce no spend condition', () => {
    const covenant = { enforcement_reality: 'decorative', redeem_kind: 'singlesig' };
    const html = renderTrust(covenant);
    const summary = unlockConditionSummary(covenant);
    expect(html).toMatch(/METADATA/i);
    expect(html).toContain('NOT enforced by Kaspa consensus');
    expect(summary).toContain('no on-chain unlock condition is enforced');
    expect(html).not.toMatch(/RESOLVER-ATTESTED/i);
  });

  it('never revives the retired operated-engine language', () => {
    for (const reality of ['oracle-attested', 'hybrid', 'on-chain', 'decorative']) {
      const html = renderTrust({ enforcement_reality: reality, redeem_kind: 'oracle_escrow' });
      expect(html).not.toMatch(RETIRED_ADJECTIVE);
      expect(html).not.toMatch(RETIRED_ENGINE);
      expect(html).not.toMatch(/replays the public move log/i);
    }
  });
});
