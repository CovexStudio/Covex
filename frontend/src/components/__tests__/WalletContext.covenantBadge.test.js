import { describe, it, expect } from 'vitest';

// WalletContext statically imports the kasflow connector graph, which transitively pulls bare
// @onekeyfe/kaspa-wasm with no Node-resolvable entry. Stub the import graph exactly like the
// sibling WalletContext tests so the module loads; we only exercise the PURE, network-aware
// walletCovenantBadge helper here (no wasm, no wallet popup).
import { vi } from 'vitest';
vi.mock('@kasflow/wallet-connector/react', () => ({}));
vi.mock('@onekeyfe/kaspa-wasm', () => ({ default: () => {}, initSync: () => {} }));
vi.mock('@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin?url', () => ({ default: '' }));

const { walletCovenantBadge, ALL_WALLETS } = await import('../WalletContext.jsx');

// HONESTY (roster curation 2026-07-06): OKX's official provider docs cover 17 chains and NONE
// is Kaspa, so the KasWare-shaped window.okxwallet.kaspa is an UNDOCUMENTED assumption. The
// picker therefore lists OKX ONLY while that provider is really injected (detectedOnly), with
// the honest "Detected in your browser" sub and NO fabricated mobile deep link (the in-app
// dApp-browser claim is unverified). These pin that posture so a regression back to an
// unconditional listing or an unverified deep link fails CI.
describe('OKX is detection-gated (undocumented provider, no unverified claims)', () => {
  const okx = ALL_WALLETS.find((w) => w.id === 'OKX');
  it('OKX is detectedOnly and carries NO mobile deep link', () => {
    expect(okx).toBeTruthy();
    expect(okx.detectedOnly).toBe(true);
    expect(okx.deepLink).toBeUndefined();
  });
  it("OKX platform stays 'both' (a really-injected provider surfaces on desktop AND inside a mobile in-app browser)", () => {
    expect(okx.platform).toBe('both');
  });
  it('OKX sub is the honest runtime-detection label, never "documented"/"full support"', () => {
    expect(okx.sub).toMatch(/detected in your browser/i);
    expect(okx.sub).not.toMatch(/documented|full support/i);
  });
});

// GAP 5: the green "Signs covenants" badge OVERCLAIMED for Kastle on the default network.
// Kastle covenant signing is mainnet/TN10 only, but DEFAULT_NETWORK is testnet-12, so a first-time
// visitor saw Kastle promising covenant signing while every TN12 deploy/redeem would be refused.
// The badge is now computed per ACTIVE network via walletCovenantBadge(id, network): green only
// when the wallet can truly sign on that network; a muted "Unsupported network" chip for Kastle on
// a network it cannot sign. These pin that contract so a regression re-introducing the unconditional badge fails CI.
describe('walletCovenantBadge (network-aware covenant-sign badge)', () => {
  it('Kastle on TN12 does NOT get the green "Signs covenants" badge (the overclaim)', () => {
    const b = walletCovenantBadge('Kastle', 'testnet-12');
    expect(b.canSign).toBe(false);            // no green badge
    expect(b.networkLimited).toBe(true);      // shown as the muted chip instead
    // Network-relative note (COPY-05: no testnet enumeration in rendered strings on the
    // mainnet-only public site); the contract that matters is canSign=false + networkLimited.
    expect(b.note).toMatch(/unsupported network/i);
  });

  it('Kastle on TN12 is network-limited even though DEFAULT_NETWORK is TN12', () => {
    // The default a brand-new visitor lands on must not flip the badge to green for Kastle.
    expect(walletCovenantBadge('Kastle', 'testnet-12').canSign).toBe(false);
  });

  it('Kastle on mainnet gets the green badge; any non-mainnet degrades to the muted chip', () => {
    expect(walletCovenantBadge('Kastle', 'mainnet')).toMatchObject({
      canSign: true, networkLimited: false, probed: false, cannotSign: false, note: null,
      tier: 'documented', label: 'Signs covenants',
    });
    expect(walletCovenantBadge('Kastle', 'mainnet-1').canSign).toBe(true);
    // Defense in depth: if the app network ever regressed off mainnet, the badge must
    // degrade honestly instead of overclaiming a signing path.
    const tn = walletCovenantBadge('Kastle', 'testnet-10');
    expect(tn.canSign).toBe(false);
    expect(tn.networkLimited).toBe(true);
  });

  it('KasWare / OKX / InApp (kasware family) sign covenants on every selectable network', () => {
    for (const net of ['mainnet', 'testnet-10', 'testnet-12']) {
      expect(walletCovenantBadge('KasWare', net).canSign).toBe(true);
      expect(walletCovenantBadge('OKX', net).canSign).toBe(true);
      expect(walletCovenantBadge('InApp', net).canSign).toBe(true);
    }
  });

  it('KasWare / Kastle / Kaspire are documented, so the chip is not qualified as probed', () => {
    for (const id of ['KasWare', 'Kastle', 'Kaspire']) {
      const b = walletCovenantBadge(id, 'mainnet');
      expect(b.probed, id).toBe(false);
      expect(b.tier, id).toBe('documented');
      expect(b.label, id).toBe('Signs covenants');
      expect(b.can, id).toMatch(/documented/i);
    }
  });

  // THE BADGE THE OWNER CAUGHT LYING. 'InApp' is not a wallet: it is whatever Kaspa provider a
  // phone's in-app browser happened to inject, resolved by a probe that accepts ANY Kaspa marker
  // (sendKaspa is enough). It was badged exactly like KasWare - a flat "Signs covenants",
  // probed: false - which promised a capability nobody had checked for a wallet Covex cannot even
  // name. Its evidence tier is 'probed', and the chip has to say so.
  it('the unidentified mobile in-app provider is PROBED, not documented', () => {
    const b = walletCovenantBadge('InApp', 'mainnet');
    expect(b.canSign).toBe(true);
    expect(b.probed).toBe(true);
    expect(b.tier).toBe('probed');
    expect(b.label).toMatch(/probed at runtime/i);
    expect(b.cannot).toMatch(/cannot tell which wallet this is/i);
  });

  // Every claim on the chip has to have a sentence behind it, on both sides. A badge that can
  // say what a wallet does but not what it cannot is the shape that produced the overclaim.
  it('every roster entry carries both a can and a cannot sentence', () => {
    for (const w of ALL_WALLETS) {
      const b = walletCovenantBadge(w.id, 'mainnet');
      expect(b.can, `${w.id} can`).toBeTruthy();
      expect(b.cannot, `${w.id} cannot`).toBeTruthy();
      expect(b.label, `${w.id} label`).toBeTruthy();
    }
  });

  // A documented signing method is not a watched signature, and conflating the two is what put
  // "SIGNS COVENANTS" next to a wallet that then could not create one. The residual belongs on
  // screen, in the wallet's own row, not in a commit message.
  it('a documented signer names what is NOT proven about it', () => {
    for (const id of ['KasWare', 'Kastle', 'Kaspire']) {
      expect(walletCovenantBadge(id, 'mainnet').cannot, id).toMatch(/refused rather than broadcast/i);
    }
  });

  it('OKX badge is flagged probed: the chip must say runtime-probed, never "documented"', () => {
    const b = walletCovenantBadge('OKX', 'mainnet');
    expect(b.canSign).toBe(true);
    expect(b.probed).toBe(true);
    expect(b.note).toMatch(/probed at runtime/i);
    expect(b.note).not.toMatch(/documented|full support/i);
  });

  // Kaspire's signPskt takes the SAME { txJsonString, options: { signInputs: [{ index,
  // sighashType }] } } shape and the SAME consensus sighash numbering (All = 1) as KasWare, so it
  // is in the 'kasware' family and the green badge is honest rather than aspirational. Its
  // provider IS documented, unlike OKX's, so the chip must never degrade to "probed at runtime".
  it('Kaspire carries the green "Signs covenants" badge, unqualified', () => {
    expect(walletCovenantBadge('Kaspire', 'mainnet')).toMatchObject({
      canSign: true, networkLimited: false, probed: false, cannotSign: false, note: null,
      tier: 'documented', label: 'Signs covenants',
    });
  });

  it('Kaspire signs on every selectable network (kasware family, not network-limited)', () => {
    for (const net of ['mainnet', 'mainnet-1', 'testnet-10', 'testnet-12']) {
      const b = walletCovenantBadge('Kaspire', net);
      expect(b.canSign, `Kaspire on ${net}`).toBe(true);
      expect(b.networkLimited).toBe(false);
      expect(b.cannotSign).toBe(false);
    }
  });

  it('a wallet outside any signer family gets NO badge (neither green nor the limited chip)', () => {
    const b = walletCovenantBadge('Kaspium', 'testnet-12');
    // The chip is now explicit rather than absent: a wallet with no signing primitive says so.
    expect(b).toMatchObject({
      canSign: false, networkLimited: false, probed: false, cannotSign: true,
      note: 'Cannot sign covenants', tier: 'none', label: 'Cannot sign covenants',
    });
    // And it says what it CAN do, so the row is a statement of capability rather than a scolding.
    expect(b.can).toMatch(/hold, send and receive/i);
  });
});
