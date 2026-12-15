import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

// THE INDEXED-COVENANT CARD CONTRACT.
//
// This is the unit roughly nine explorer rows in ten render, so it is the single
// most-seen thing in the product. It shipped for three rounds titled with the literal
// word `unknown`, carrying the same boilerplate paragraph cut mid-word on 27 cards out
// of 30, wearing a per-tx_id decorative hue, and presenting its OWN address as its
// deployer with a link to a portfolio for it. Every one of those is asserted dead here,
// against the exact row an archival import writes.
//
// WalletContext transitively pulls bare kaspa-wasm (unresolvable under vitest's node
// env); mock it exactly like the other page tests do.
vi.mock('../../components/WalletContext', () => ({
  useWallet: () => ({ address: '', balance: null, sendPayment: vi.fn(), buildUri: vi.fn(), signMessage: vi.fn(), connecting: false }),
  getCurrentNetwork: () => 'mainnet',
  NETWORK_LABELS: { mainnet: 'Mainnet' },
}));

const { CovenantCard } = await import('../Explorer.jsx');

const IMPORT_DESC = 'Pre-launch covenant imported from a public archival covenant index; not yet independently re-observed by the Covex crawler. Balance is verifiable live on-chain.';

// An IMPORTED / INDEXED UTXO LOCK, exactly as the import writes it and the serializer
// serves it: covenant_type 'unknown' (so "name" is the word unknown on the wire), no
// creator, block_daa_score 0 (so the backend annotates finality 'pending' onto history
// that is years old), enforcement 'decorative', interactive false.
const indexedLock = {
  tx_id: '766d02768e11223344556677889900aabbccddeeff00112233445566778899aa',
  interactive: false,
  address: 'kaspa:qwdv6p9m3x2c7v8b4n5k6j7h8g9f0d1s2a3z4x5c6v7b8n9m0jrhjs5s8e',
  amount_kaspa: 9842.6,
  current_balance_kas: 9842.6,
  funding_state: 'funded',
  balance_checked_at: 1754740800,
  covenant_type: 'unknown',
  name: 'unknown',
  category: 'P2SH Commitments',
  creator_addr: '',
  description: IMPORT_DESC,
  verified_tier: 'EXPLORER',
  block_daa_score: 0,
  timestamp: 1736251200,
  network: 'mainnet',
  source: 'import',
  finality: 'pending',
  enforcement_reality: 'decorative',
  custom_ui_config: { expanded: false, priority: 0, label: 'FREE' },
};

const claimable = {
  ...indexedLock,
  tx_id: 'a3c9f04d1e8b6275',
  interactive: true,
  covenant_type: 'timelock:112640000',
  name: 'timelock:112640000',
  category: 'Vesting & Timelocks',
  creator_addr: 'kaspa:qk3ccreator000000000000000000000000000000000000000000000000',
  description: 'Quarterly contributor vesting. Funds unlock at fixed DAA checkpoints.',
  verified_tier: 'MAX',
  creator_tier: 'MAX',
  source: 'crawler',
  finality: 'final',
  enforcement_reality: 'on-chain',
  amount_kaspa: 12500,
  current_balance_kas: 12500,
  custom_ui_config: { name: 'Meridian Vesting Vault', description: 'Quarterly contributor vesting.' },
};

const render = (covenant, props = {}) => renderToStaticMarkup(
  <MemoryRouter>
    <CovenantCard covenant={covenant} {...props} />
  </MemoryRouter>
);

describe('the indexed-covenant card', () => {
  it('never prints the word unknown, and leads with the type phrase that is actually true', () => {
    const html = render(indexedLock);
    expect(html).not.toMatch(/>unknown</i);
    expect(html).not.toMatch(/\bunknown\b/i);
    expect(html).toContain('Script Commitment');
  });

  it('does not render the import boilerplate as if it were this covenant\'s own copy', () => {
    const html = render(indexedLock);
    expect(html).not.toContain('archival covenant index');
    // Nor the invented substitute sentence that used to fill the same hole on 27 cards.
    expect(html).not.toContain('committed by hash');
  });

  it('leads with the facts that are known and differ per row: the amount and the address', () => {
    const html = render(indexedLock);
    expect(html).toContain('9,842.60');            // full precision, never 9.8K
    expect(html).not.toContain('9.8K');
    expect(html).toContain('kaspa:qwdv6p');        // middle-truncated identity line
    expect(html).toContain('Locked now');
  });

  it('renders dust as dust, never rounded down to a fabricated zero', () => {
    const html = render({ ...indexedLock, amount_kaspa: 0.00021, current_balance_kas: 0.00021 });
    expect(html).toContain('0.00021');
  });

  it('says the deployer is not recorded rather than presenting the covenant as its own creator', () => {
    const html = render(indexedLock);
    expect(html).toContain('Publisher not recorded');
    // The fabricated attribution: the card used to link its OWN address as a portfolio.
    expect(html).not.toContain(`/address/${encodeURIComponent(indexedLock.address)}`);
  });

  it('shows no Pending chip on archival history whose only evidence is block_daa_score 0', () => {
    // Amber is the resolver-attested hue. Borrowing it for a non-honesty claim, on a
    // lock years old, was two defects in one chip.
    const html = render(indexedLock);
    expect(html).not.toMatch(/Pending/i);
    expect(html).not.toContain('amber');
  });

  it('offers a destination, not a disabled action, and explains the word instead', () => {
    const html = render(indexedLock);
    expect(html).toContain('Inspect');
    expect(html).toContain('Indexed');
    expect(html).not.toMatch(/disabled/);
    expect(html).not.toContain('Claim & build');
  });

  it('lets a visitor take both identifiers off the row without opening it', () => {
    const html = render(indexedLock);
    // Two copy targets: the address goes into a wallet or a node, the txid into a
    // chain lookup. Both are permanently rendered, because hover-only content does
    // not exist on touch.
    // covexbot 2026-11-30: since gb3hero (owner t132u) both ids render through ChainId,
    // one shortened line each with its own Copy word, no copy glyphs.
    expect(html).toContain('data-kind="address"');
    expect(html).toContain('data-kind="txid"');
    expect(html).toContain('aria-label="Copy Address"');
    expect(html).toContain('aria-label="Copy Transaction id"');
    expect((html.match(/lucide-copy/g) || []).length).toBe(0);
  });

  it('gives every nested control a 44px tap box at 375 without growing the line box', () => {
    const html = render(indexedLock);
    // min-h with a negative margin: the hit area grows, the rendered row does not.
    // sm: resets both, so the desktop grid is untouched.
    // covexbot 2026-11-23: a 20px badge plus a 12px invisible ring each side
    // (before:-inset-3) is a 44px hit box that does not grow the badge.
    const hits = (html.match(/min-h-\[44px\]/g) || []).length + (html.match(/before:-inset-3/g) || []).length;
    expect(hits, 'the class-word explainer').toBeGreaterThanOrEqual(1);
    // covexbot 2026-11-30: address and txid copy are ChainId Copy buttons (ChainId.css).
    expect((html.match(/class="cvx-id-copy"/g) || []).length).toBeGreaterThanOrEqual(2);
  });

  it('leads with its stored classification, never the METADATA enforcement word', () => {
    // Owner directive 2026-08-13: a crawled row's chip is its CATEGORY (what the
    // indexed object IS), not an enforcement word that read as "metadata" on nine
    // rows in ten. Only deploy-record covenants keep the enforcement TrustBadge.
    const html = render(indexedLock);
    expect(html).toContain('Script Commitment');   // the classification chip
    expect(html).not.toMatch(/METADATA/i);
    // The retired decoration, by its rendered fingerprints.
    expect(html).not.toContain('holo-border');
    expect(html).not.toContain('hsl(');            // the per-tx_id identity hue
    expect(html).not.toContain('linear-gradient');
    expect(html).not.toContain('CURATED');
  });
});

describe('the claimable covenant card', () => {
  it('titles itself with the ONE display name, never the machine id', () => {
    const html = render(claimable);
    expect(html).toContain('Meridian Vesting Vault');
    expect(html).not.toContain('timelock:112640000');
  });

  it('prints the same number the covenant page prints', () => {
    expect(render(claimable)).toContain('12,500');
  });

  it('carries the one green action word and the class marker', () => {
    const html = render(claimable);
    expect(html).toContain('Open');
    expect(html).toContain('Interactive');
    expect(html).toContain('border-l-kaspa-green/40');
  });

  it('renders its tier as a word in the tier hue, with no chip fill, border or glyph', () => {
    const html = render(claimable);
    expect(html).toContain('MAX');
    expect(html).toContain('title="kaspa:qk3ccreator000000000000000000000000000000000000000000000000"');
    // covexbot 2026-11-30: since gb3hero (owner t132u) the creator line is a ChainId; the tier stays a plain word.
    expect(html).not.toContain('bg-fuchsia-500/10');
    expect(html).not.toContain('tier-glow-max');
  });

  it('does not treat a stored tier word as the live subscription', () => {
    const html = render({ ...claimable, creator_tier: undefined });
    expect(html).toContain('title="kaspa:qk3ccreator000000000000000000000000000000000000000000000000"');
    expect(html).not.toContain('text-fuchsia-400');
  });

  it('never paints the title in a customer-supplied colour', () => {
    const themed = { ...claimable, custom_ui_config: { ...claimable.custom_ui_config, theme: { accent: '#ff00aa' } } };
    expect(render(themed)).not.toContain('#ff00aa');
  });
});
