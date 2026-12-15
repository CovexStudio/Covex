import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

// THE ARTIFACT PAGE FOR A COVENANT NOBODY CAN CLAIM HERE.
//
// `interactive` false means no UNSPENT p2sh_covenants row exists, so the redeem script
// is not on record and nothing can be authorized, claimed or spent through this site.
// Roughly nine explorer rows in ten are that case, so it is also nine covenant pages in
// ten.
//
// What this page did with that, before this round:
//   - it offered an "Amount to Lock (KAS)" field and a shimmering "Sign & Execute", and
//     handleExecute sends that amount to `covenant.address`. On a UTXO lock whose script
//     nobody here holds, that is not a dead control, it is an invitation to pay into an
//     address this site cannot help anyone unlock again.
//   - the sticky rail offered the same action as its one primary button.
//   - the lifecycle panel printed "Creator portfolio: <the covenant's OWN address>" and
//     linked to a portfolio for it, because the display helper fell back to c.address
//     when creator_addr was '' (the column default on every imported row). That is the
//     fabricated attribution the explorer card removed, still live one click away.
//   - the header opened with a bordered pill reading "EXPLORER TIER", announcing the
//     ABSENCE of a purchase as though it were one, on a surface whose own palette module
//     says in as many words that no surface renders a FREE tier chip.
//
// Every one of those is asserted dead here, and the honest replacements are asserted
// present, against the exact row an archival import writes.
//
// WalletContext transitively pulls bare kaspa-wasm (unresolvable under vitest's node
// env); mock it exactly like the other page tests do.
vi.mock('../../components/WalletContext', () => ({
  useWallet: () => ({
    address: '',
    balance: null,
    sendPayment: vi.fn(),
    buildUri: vi.fn(),
    signMessage: vi.fn(),
    connecting: false,
  }),
  getCurrentNetwork: () => 'mainnet',
  NETWORK_LABELS: { mainnet: 'Mainnet' },
}));

const { CovenantFactsHeader } = await import('../CovenantInteractive.jsx');
const SRC = readFileSync(new URL('../CovenantInteractive.jsx', import.meta.url), 'utf8');
const RAIL_SRC = readFileSync(
  new URL('../../components/StickyActionRail.jsx', import.meta.url),
  'utf8',
);

const indexedLock = {
  tx_id: '766d02768e11223344556677889900aabbccddeeff00112233445566778899aa',
  interactive: false,
  address: 'kaspa:qwdv6p9m3x2c7v8b4n5k6j7h8g9f0d1s2a3z4x5c6v7b8n9m0jrhjs5s8e',
  covenant_type: 'unknown',
  name: 'unknown',
  category: 'P2SH Commitments',
  creator_addr: '',
  verified_tier: 'EXPLORER',
  network: 'mainnet',
  source: 'import',
  enforcement_reality: 'decorative',
  block_daa_score: 0,
  timestamp: 1736251200,
  amount_kaspa: 750,
};

const paidClaimable = {
  ...indexedLock,
  tx_id: 'a3c9f04d1e8b6275',
  interactive: true,
  covenant_type: 'timelock:112640000',
  creator_addr: 'kaspa:qk3ccreator00000000000000000000000000000000000000000000000',
  verified_tier: 'MAX',
  enforcement_reality: 'on-chain',
  source: 'crawler',
};

const renderHeader = (covenant, props = {}) => renderToStaticMarkup(
  <MemoryRouter>
    <CovenantFactsHeader covenant={covenant} actions={[]} status="Active" {...props} />
  </MemoryRouter>,
);

describe('the tier on the artifact page is the same mark the card renders', () => {
  it('renders no tier mark at all for an unpaid covenant', () => {
    const html = renderHeader(indexedLock);
    expect(html).not.toMatch(/EXPLORER TIER/i);
    expect(html).not.toMatch(/FREE TIER/i);
    // The retired chip, by its rendered fingerprint: a bordered, filled pill.
    expect(html).not.toContain('light:bg-slate-100 light:text-slate-600 light:border-slate-300');
  });

  it('renders a paid tier as a word in the tier hue, with no fill, border or glyph', () => {
    const html = renderHeader(paidClaimable);
    expect(html).toContain('MAX');
    expect(html).toContain('text-fuchsia-400');
    expect(html).not.toContain('bg-fuchsia-500/10');
    expect(html).not.toMatch(/MAX TIER/i);
  });

  it('gives the recovery control its word instead of a ring-buoy glyph alone', () => {
    const html = renderHeader(indexedLock, { onRecover: () => {} });
    expect(html).toContain('Recover');
  });
});

describe('the indexed covenant page offers no control it cannot honour', () => {
  // Source-pinned: the lock form lives deep inside the page component, which needs the
  // full fetch/wallet stack to render. What matters is the GUARD, so the guard is what
  // is asserted, by name, along with the honest branch it selects.
  it('derives the class signal from the LIVE detail flag, not from a coerced truthiness', () => {
    expect(SRC).toContain('const indexedOnly = covenant?.interactive === false;');
  });

  it('replaces the lock form with a statement rather than disabling it', () => {
    expect(SRC).toContain('{indexedOnly ? (');
    expect(SRC).toContain('Indexed, not claimable here');
    // Not a greyed-out button wearing the same claim.
    const branch = SRC.slice(SRC.indexOf('Indexed, not claimable here'), SRC.indexOf('Indexed, not claimable here') + 2200);
    expect(branch).not.toMatch(/disabled/);
    // It says what sending KAS there would actually do.
    expect(branch).toContain('lock it behind a script Covex cannot reproduce');
    // And it hands over both identifiers.
    expect(branch).toContain('COPY ADDRESS');
    expect(branch).toContain('COPY TXID');
  });

  it('suppresses the metadata-only lock warning, which describes a control that is gone', () => {
    expect(SRC).toContain("covenant.enforcement_reality === 'decorative' && !covenant.redeem_kind && !indexedOnly");
  });

  it('gives the sticky rail a sentence instead of a primary action', () => {
    expect(SRC).toContain('primaryNote={indexedOnly');
    expect(RAIL_SRC).toContain('const primaryBtn = primaryNote ? (');
    expect(RAIL_SRC).toContain('max-h-[72px]');
  });
});

describe('no surface on this page presents a covenant as its own deployer', () => {
  it('recordedDeployerAddr never falls back to the covenant address', () => {
    // Extract and evaluate the real helper rather than a mirror of it: a mirror is a
    // second implementation that can quietly stop matching the one that ships.
    const start = SRC.indexOf('function recordedDeployerAddr(c) {');
    expect(start, 'recordedDeployerAddr must exist').toBeGreaterThan(-1);
    const end = SRC.indexOf('\n}', start) + 2;
    const recordedDeployerAddr = new Function(`${SRC.slice(start, end)}\nreturn recordedDeployerAddr;`)();

    expect(recordedDeployerAddr(indexedLock)).toBe('');
    expect(recordedDeployerAddr({ ...indexedLock, creator_addr: '   ' })).toBe('');
    // The mainnet / kaspatest guard the old helper carried is kept.
    expect(recordedDeployerAddr({ network: 'mainnet', creator_addr: 'kaspatest:qq0', address: 'kaspa:qq1' })).toBe('');
    // A genuine deployer still shows.
    expect(recordedDeployerAddr(paidClaimable)).toBe(paidClaimable.creator_addr);
  });

  it('both attribution surfaces read the non-fabricating helper', () => {
    // The lifecycle "Creator portfolio" line and the metadata-only warning's creator
    // link were the two places the covenant's own address was printed as its creator.
    expect(SRC).toContain('recordedDeployerAddr(covenant) ? (');
    expect(SRC).toContain('Publisher not recorded');
    expect(SRC).not.toContain('Creator portfolio: {(displayCreatorAddr(covenant)');
    expect(SRC).not.toContain('{displayCreatorAddr(covenant) && (');
  });
});
