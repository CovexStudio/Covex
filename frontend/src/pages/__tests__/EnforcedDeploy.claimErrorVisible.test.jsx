import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MAINNET_REDEEM_GUARD_COPY } from '../../lib/enforcement-copy.js';

// /claim's SPEND BUTTON WAS A SILENT NO-OP.
//
// Measured on the working tree at localhost:5199/claim: clicking "Spend this
// covenant (non-custodial)" with the fields empty left document.body.innerHTML
// byte-identical, produced no toast, no [role=alert], and no red text anywhere,
// and the handler's own sentence ("Supply the redeem script hex and the funding
// tx id.") never appeared. Collapsing the panel in the same tab with the same
// click mechanism moved 1,964 bytes, so the click path was alive; only this
// button produced nothing.
//
// The cause was placement, not logic. The page's ONE render site for `error` sat
// inside {!claimOnly && (...)}, and /claim mounts <EnforcedDeploy claimOnly />
// (App.jsx) - the only route that mounts this page at all, since /deploy,
// /deploy/enforced and /deploy/paid all redirect to it. So every setError on the
// claim path was set and shown to nobody: the empty-field refusal, every
// "Refusing to sign" tripwire, and the mainnet non-custodial guard, whose whole
// job is to explain why nothing happened and to offer the cold-recovery link
// that is the way out.
//
// This pins both halves: the notice is rendered OUTSIDE every mode gate, exactly
// once, and it carries the recovery hint that used to be stranded beside it.

let walletState;
vi.mock('../../components/WalletContext', () => ({
  useWallet: () => walletState,
  getCurrentNetwork: () => 'mainnet',
}));
walletState = {
  address: '',
  isDevMode: false,
  devMode: null,
  DevConnectPanel: () => null,
  canSignCovenant: false,
  covenantSignReason: 'No sign-capable wallet connected.',
  signCovenantSpend: vi.fn(),
  signCovenantDeploy: vi.fn(),
  activeWalletId: null,
  walletMeta: {},
};

const { DeployFailureNotice } = await import('../EnforcedDeploy.jsx');

// Line endings are NORMALISED before any structural search. Every .jsx file in this repo is
// stored CRLF in the index, so splitting on "\n" left a trailing "\r" on every line and the
// exact-match probes below stopped matching, failing this test on the checkout rather than on
// the code it grades. What the test asserts is unchanged.
const SRC = readFileSync(
  fileURLToPath(new URL('../EnforcedDeploy.jsx', import.meta.url)),
  'utf8',
).replace(/\r\n/g, '\n');
const LINES = SRC.split('\n');

const render = (el) => renderToStaticMarkup(<MemoryRouter>{el}</MemoryRouter>);

describe('the claim-path failure notice actually renders on /claim', () => {
  it('is rendered once, and after the claim-mode gate has closed', () => {
    // The parameter panel is the block /claim switches off. Find where it opens
    // and where it closes (its own indentation level), then require the notice to
    // be outside it. This is the exact structural property that was violated.
    const gateOpens = LINES.map((l, i) => [l, i]).filter(([l]) => l === '      {!claimOnly && (');
    expect(gateOpens.length, 'the claim-mode gate must still exist').toBeGreaterThan(0);
    const lastGateOpen = gateOpens[gateOpens.length - 1][1];
    // Its close is the next line back at the same top-level indentation.
    const gateClose = LINES.findIndex((l, i) => i > lastGateOpen && l === '      )}');
    expect(gateClose).toBeGreaterThan(lastGateOpen);

    const usages = LINES.map((l, i) => [l, i]).filter(([l]) => l.includes('<DeployFailureNotice'));
    expect(usages, 'exactly one render site, so it cannot drift out of sync').toHaveLength(1);
    expect(usages[0][1], 'the notice must render outside the claim-mode gate').toBeGreaterThan(gateClose);
  });

  it('has no other place that renders the error state', () => {
    // The defect was one render site in the wrong place. Two render sites would be
    // the next defect: the same message in two spots, one of them stale.
    const body = SRC.slice(SRC.indexOf('export default function EnforcedDeploy'));
    expect(body).not.toMatch(/\{error &&/);
    expect(body).not.toMatch(/\{error \?/);
    expect(body).not.toMatch(/\{recoverTx &&/);
  });

  it('shows the handler sentence that the claim page used to swallow', () => {
    const html = render(<DeployFailureNotice error="Supply the redeem script hex and the funding tx id." />);
    expect(html).toContain('Supply the redeem script hex and the funding tx id.');
    expect(html).toContain('role="alert"');
  });

  it('shows the mainnet non-custodial refusal together with its way out', () => {
    const tx = 'c23935a160c343032cf209c7e07ee6e3c5211ed56919e479b34c07d149989c08';
    const html = render(<DeployFailureNotice error={MAINNET_REDEEM_GUARD_COPY} recoverTx={tx} />);
    expect(html).toContain(MAINNET_REDEEM_GUARD_COPY.slice(0, 40));
    // The refusal is only actionable with the recovery link, so they travel together.
    expect(html).toContain(`/recover?id=${tx}`);
  });

  it('renders nothing at all when there is nothing to report', () => {
    expect(render(<DeployFailureNotice />)).toBe('');
    expect(render(<DeployFailureNotice error={null} recoverTx={null} />)).toBe('');
  });
});
