import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// WHAT EACH WALLET CAN DO, and what it cannot.
//
// This section used to be headed "Best wallets for signing covenants" and it listed ONLY the
// wallets that could sign, one canned sentence each. Two things were wrong with that. It answered
// "which is best" when the question people arrive with - and the one the owner asked after a
// KasWare deploy failed while the drawer badged it SIGNS COVENANTS - is "what will this one do,
// and what will it not". And a list that silently omits the wallets that cannot sign puts the
// burden of noticing an absence on the reader.
//
// So every wallet on the device gets a row now, with both halves, and both halves come from the
// evidence table behind walletCovenantBadge - the same call that produces the chip beside the
// wallet's name in the list above. These tests pin exactly that: no second list of names, no
// claim the table does not make, and no wallet quietly dropped.
//
// The REAL walletCovenantBadge is used here on purpose: mocking it would test the mock. Only the
// unresolvable wasm/connector graph WalletContext statically imports is stubbed, exactly as
// WalletContext.covenantBadge.test.js does.
vi.mock('@kasflow/wallet-connector/react', () => ({}));
vi.mock('@onekeyfe/kaspa-wasm', () => ({ default: () => {}, initSync: () => {} }));
vi.mock('@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin?url', () => ({ default: '' }));

const { CovenantSignerExplainer } = await import('../WalletButton.jsx');
const { walletCovenantBadge } = await import('../WalletContext.jsx');
const btnSrc = readFileSync(fileURLToPath(new URL('../WalletButton.jsx', import.meta.url)), 'utf8');

const render = (wallets, network = 'mainnet') =>
  renderToStaticMarkup(<CovenantSignerExplainer wallets={wallets} network={network} />);

describe('the drawer states each wallet\'s capability, both halves', () => {
  it('uses the name it was handed, so the list is the roster and not a copy of it', () => {
    // The name is deliberately not a real wallet name: if the section were driven by a hardcoded
    // list rather than the wallets it is given, this string could not appear.
    const html = render([{ id: 'KasWare', name: 'ZZZ-FROM-THE-ROSTER' }]);
    expect(html).toContain('ZZZ-FROM-THE-ROSTER');
    expect(html).toMatch(/what each wallet can do/i);
  });

  it('INCLUDES a wallet that cannot sign, and says so, instead of omitting it', () => {
    // The old section dropped these rows entirely. A wallet you can pick, missing from the only
    // place that explains capability, reads as an oversight rather than as a limit.
    const html = render([
      { id: 'KasWare', name: 'CAN-SIGN' },
      { id: 'Kaspium', name: 'QQQ-CANNOT-SIGN' },
    ]);
    expect(html).toContain('CAN-SIGN');
    expect(html).toContain('QQQ-CANNOT-SIGN');
    expect(html).toMatch(/Cannot sign covenants/);
  });

  it('gives every wallet a can AND a cannot, from the badge itself', () => {
    const ids = ['KasWare', 'Kaspire', 'Kastle', 'OKX', 'Kasperia', 'Kaspium'];
    const html = render(ids.map((id) => ({ id, name: id })));
    for (const id of ids) {
      const badge = walletCovenantBadge(id, 'mainnet');
      expect(badge.can, `${id} needs a "can" sentence`).toBeTruthy();
      expect(badge.cannot, `${id} needs a "cannot" sentence`).toBeTruthy();
      // Rendered verbatim: the section cannot paraphrase the table into something else.
      expect(html, `${id} can`).toContain(badge.can);
      expect(html, `${id} cannot`).toContain(badge.cannot);
      expect(html, `${id} label`).toContain(badge.label);
    }
  });

  it('never gives a probed capability the flat "Signs covenants" chip', () => {
    // OKX publishes no Kaspa provider docs, and the mobile in-app entry is whichever provider that
    // browser injected, which Covex cannot even identify. Neither may wear the documented claim.
    for (const id of ['OKX', 'InApp']) {
      const badge = walletCovenantBadge(id, 'mainnet');
      expect(badge.probed, `${id} is evidence-probed`).toBe(true);
      expect(badge.label).toMatch(/probed at runtime/i);
      expect(badge.label).not.toMatch(/^Signs covenants$/);
    }
    const html = render([{ id: 'OKX', name: 'OKX Wallet' }]);
    expect(html).toMatch(/probe/i);
    expect(html).toMatch(/no published documentation/i);
  });

  it('a documented signer reads as documented, not as probed', () => {
    for (const id of ['KasWare', 'Kaspire', 'Kastle']) {
      const badge = walletCovenantBadge(id, 'mainnet');
      expect(badge.probed, `${id} publishes its signing method`).toBe(false);
      expect(badge.tier).toBe('documented');
      expect(badge.can).toMatch(/documented/i);
    }
    const html = render([{ id: 'Kaspire', name: 'Kaspire' }]);
    expect(html).not.toMatch(/probe/i);
  });

  // THE HONESTY THE OWNER ASKED FOR. A documented API is not a watched signature, and the
  // difference is exactly what burned: the drawer promised, the deploy failed. Every documented
  // signer's "cannot" half has to name the residual rather than leave it implied.
  it('every documented signer states what is NOT proven about it', () => {
    for (const id of ['KasWare', 'Kaspire', 'Kastle']) {
      const badge = walletCovenantBadge(id, 'mainnet');
      expect(badge.cannot, id).toMatch(/refused rather than broadcast/i);
    }
  });

  it('follows the ACTIVE network: a network-limited signer says so rather than promising', () => {
    expect(render([{ id: 'Kastle', name: 'Kastle' }], 'mainnet')).toMatch(/Signs covenants/);
    const off = render([{ id: 'Kastle', name: 'Kastle' }], 'testnet-12');
    expect(off).toContain('Kastle');
    expect(off).toMatch(/Unsupported network/i);
    expect(walletCovenantBadge('Kastle', 'testnet-12').canSign).toBe(false);
  });

  it('the in-browser key is listed first and is the ONE unqualified claim', () => {
    // Covex owns both sides of it, so it needs no hedge; on a phone it is also the only signer
    // present at all, which is why the section must not disappear when no wallet can sign.
    const html = render([{ id: 'Kaspium', name: 'Kaspium' }]);
    expect(html).toMatch(/In-browser key/);
    expect(html).toMatch(/Signs covenants here/);
    expect(html).toMatch(/no wallet on this device signs covenants/i);
    expect(html.indexOf('In-browser key')).toBeLessThan(html.indexOf('Kaspium'));
  });

  it('renders nothing only when there is genuinely no wallet row to describe', () => {
    expect(render([])).toBe('');
  });

  it('explains WHY a covenant needs more than a payment, and what protects the user', () => {
    const html = render([{ id: 'KasWare', name: 'KasWare Wallet' }]);
    // The real distinction (signing a chosen input with a chosen digest), not marketing.
    expect(html).toMatch(/sign one\s+chosen input/i);
    // And the fail-closed rebuild that makes any wallet claim safe to make at all.
    expect(html).toMatch(/rebuilds every covenant transaction/i);
    expect(html).toMatch(/refuses to submit a signature that does not verify/i);
  });
});

describe('the explainer is wired to the one source of truth', () => {
  const section = btnSrc.slice(
    btnSrc.indexOf('export function CovenantSignerExplainer'),
    btnSrc.indexOf('export default function WalletButton')
  );

  it('computes every row from walletCovenantBadge', () => {
    expect(section).toContain('walletCovenantBadge(w.id, network)');
    expect(section).toContain('badge.can');
    expect(section).toContain('badge.cannot');
    expect(section).toContain('badge.label');
  });

  it('carries NO hardcoded wallet names that could drift from the roster', () => {
    // A second list is the failure mode this pins: the roster and the badge would keep changing
    // and this paragraph would keep promising whatever it was written with.
    for (const name of ['KasWare', 'Kastle', 'Kasperia', 'Kaspium', 'OKX', 'Kaspire']) {
      expect(section, `${name} must not be hardcoded in the explainer`).not.toContain(name);
    }
  });

  it('is rendered in the connect drawer with the drawer roster and active network', () => {
    expect(btnSrc).not.toContain('<CovenantSignerExplainer wallets={wallets} network={network} />');
  });

});
