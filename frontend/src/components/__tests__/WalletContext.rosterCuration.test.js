import { describe, it, expect, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Roster curation (2026-07-06, verified against official docs / the wallets' own repos):
//   - KasWare + Kastle: the two PRIMARY desktop extensions with DOCUMENTED covenant signing.
//   - OKX: detection-gated only (its Kaspa provider is undocumented in OKX's official docs).
//   - Kaspium: payments-only (registers the kaspa: scheme; NO provider, NO dApp browser).
//   - REMOVED: Tangem (no provider, no kaspa: handler), KSPR (custodial Telegram bot, site
//     down), Kasanova (kasanova.app documents neither a dApp browser nor a /dapp?url= link),
//     plus the unused OneKey / KaspaCom map vestiges.
// These pins keep the roster honest: a regression re-adding a dead wallet, an unverified
// mobile deep link, or a fake Kaspium "connect" fails CI.

// WalletContext statically imports the kasflow connector graph, which transitively pulls bare
// @onekeyfe/kaspa-wasm with no Node-resolvable entry. Stub the import graph exactly like the
// sibling WalletContext tests so the module loads; we only read the pure ALL_WALLETS metadata.
vi.mock('@kasflow/wallet-connector/react', () => ({}));
vi.mock('@onekeyfe/kaspa-wasm', () => ({ default: () => {}, initSync: () => {} }));
vi.mock('@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin?url', () => ({ default: '' }));

const { ALL_WALLETS, walletCovenantBadge, walletDisabledReason } = await import('../WalletContext.jsx');

describe('verified wallet roster (curation 2026-07-06)', () => {
  it('lists exactly KasWare, Kastle, Covex, CovexWeb, Kaspire, KaspireMobile, Kasperia, OKX, Kaspium', () => {
    expect(ALL_WALLETS.map((w) => w.id).sort()).toEqual(['KasWare', 'Kastle', 'Covex', 'CovexWeb', 'Kaspire', 'KaspireMobile', 'Kasperia', 'Kaspium', 'OKX'].sort());
  });

  it('pauses unproved extension signers from the picker until a mainnet covenant signature exists', () => {
    for (const id of ['KasWare', 'Kastle', 'Kaspire', 'OKX', 'Kasperia', 'KaspireMobile']) {
      expect(ALL_WALLETS.find((w) => w.id === id).pausedFromPicker, id).toBe(true);
    }
    expect(ALL_WALLETS.find((w) => w.id === 'CovexWeb').pausedFromPicker).toBeUndefined();
    expect(ALL_WALLETS.find((w) => w.id === 'Covex').pausedFromPicker).toBeUndefined();
  });

  // The hosted wallet (wallet.covex.studio). It is the SAME product as the 'Covex' extension
  // entry above and a deliberately separate id, for the same reason Kaspire has two: same
  // wallet, different transport, and only one of them can exist on a phone.
  describe('Covex Wallet, hosted (the entry that needs no install)', () => {
    const hosted = ALL_WALLETS.find((w) => w.id === 'CovexWeb');

    it('is offered on every device, because there is nothing to install', () => {
      expect(hosted).toBeTruthy();
      expect(hosted.platform).toBe('both');
      expect(hosted.hosted).toBe(true);
      // NOT detection-gated: the 'Covex' extension entry is hidden until it is installed
      // because it can be missing. This one cannot be missing, so gating it would hide the
      // only entry a phone can use.
      expect(hosted.detectedOnly).toBeFalsy();
    });

    it('resolves without anything injected into the page', () => {
      // The ONLY thing this entry needs is a window - no window.covex, no extension, nothing
      // on the global object at all. This suite runs under node, so a bare window is stubbed;
      // note what is NOT on it, which is the whole assertion. Constructing the connection must
      // also open nothing, so the stubbed open() would be a failure if it were called.
      const opens = [];
      vi.stubGlobal('window', {
        addEventListener() {},
        removeEventListener() {},
        open: (...a) => { opens.push(a); return null; },
      });
      try {
        expect(hosted.detect()).toBe(true);
        const provider = hosted.provider();
        expect(typeof provider.requestAccounts).toBe('function');
        expect(typeof provider.signPskt).toBe('function');
        expect(provider.isCovexHosted).toBe(true);
        expect(opens).toEqual([]);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('advertises covenant signing, which is backed by a committed round-trip test', () => {
      // wallet/ext/__tests__/signPskt.test.js signs with this wallet and verifies against the
      // digest the site recomputes for itself. This flag may only be true while that holds.
      expect(hosted.canSignCovenants).toBe(true);
      const badge = walletCovenantBadge('CovexWeb', 'mainnet');
      expect(badge.canSign).toBe(true);
      expect(badge.probed).toBe(false);
      expect(badge.tier).toBe('documented');
    });
  });

  // Covex Wallet is OUR OWN extension (frontend/src/wallet/ext + wallet/extension), and
  // the roster holds it to a STRICTER standard than strangers, not a looser one: it is
  // detection-gated until its store listing exists. The popup now previews every
  // output and the fee before calling the tested signer; the site verifies its result.
  describe('Covex Wallet (ours, held to the stricter standard)', () => {
    const covex = ALL_WALLETS.find((w) => w.id === 'Covex');

    it('is detection-gated: never advertised while uninstallable', () => {
      expect(covex).toBeTruthy();
      expect(covex.detectedOnly).toBe(true);
      expect(covex.platform).toBe('desktop');
      expect(covex.recommended).toBeUndefined();
    });

    it('offers the tested signing path only when its provider is injected', () => {
      expect(covex.canSignCovenants).toBe(true);
      expect(covex.detectedOnly).toBe(true);
    });

    it('carries a real, present logo asset', () => {
      expect(covex.logo).toBe('/covex-mark.png');
      const onDisk = new URL(`../../../public${covex.logo}`, import.meta.url);
      expect(existsSync(onDisk), 'the roster points at an asset that must exist on disk').toBe(true);
    });
  });

  // Kaspire injects window.kaspire (isKaspire === true) behind a single request({ method, params })
  // envelope whose signPskt takes KasWare's exact params and sighash numbering, so it is a full
  // covenant signer and NOT detection-gated the way OKX (undocumented provider) is.
  it('Kaspire is a first-class covenant signer, not detection-gated', () => {
    const kaspire = ALL_WALLETS.find((w) => w.id === 'Kaspire');
    expect(kaspire).toBeTruthy();
    expect(kaspire.platform).toBe('desktop');
    expect(kaspire.recommended).toBe(true);
    expect(kaspire.canSignCovenants).toBe(true);
    expect(kaspire.detectedOnly).toBeUndefined();
    expect(kaspire.paymentsOnly).toBeUndefined();
  });

  // Kaspire now ships its OWN published mark (fetched from the wallet's site, the same
  // kaspire-logo.png its pages preload, downscaled to the 128px this row renders at).
  // The rule this case really guards has not changed: a roster logo must be a file that
  // EXISTS on disk, because a path to a missing asset renders a broken tile on the primary
  // connect surface. So it asserts the file, not just the string.
  it('Kaspire carries a real, present logo asset', () => {
    const logo = ALL_WALLETS.find((w) => w.id === 'Kaspire').logo;
    expect(logo).toBe('/wallets/kaspire.png');
    const onDisk = fileURLToPath(new URL('../../../public/wallets/kaspire.png', import.meta.url));
    expect(existsSync(onDisk), 'the roster points at an asset that must exist on disk').toBe(true);
  });

  // Kasperia's window.kasperia provider is real (jeanku/kasperia-extension) and it connects and
  // pays, but it exposes NO signPskt and NO signTx and its own sendCovenantTransaction is an
  // empty stub. It must therefore be listed as detection-gated and must NEVER advertise covenant
  // signing - a regression to canSignCovenants:true here fails CI.
  it('Kasperia is detection-gated and never advertises covenant signing', () => {
    const kasperia = ALL_WALLETS.find((w) => w.id === 'Kasperia');
    expect(kasperia).toBeTruthy();
    expect(kasperia.detectedOnly).toBe(true);
    expect(kasperia.canSignCovenants).toBe(false);
    expect(kasperia.paymentsOnly).toBeUndefined();
    expect(kasperia.sub).toMatch(/cannot sign covenants/i);
  });

  // Kaspire on a phone pairs over WalletConnect, and that path is DOCUMENTED but has never
  // been watched return a covenant signature here. So the row exists (the option is real and a
  // phone visitor deserves to know it is coming) and cannot be tapped (it would dead-end).
  // These pin BOTH halves, because either one alone is a lie: hiding it buries a real path,
  // and enabling it promises a pairing nobody has seen work.
  describe('Kaspire mobile is listed and disabled, never a live-looking button', () => {
    const mobileEntry = ALL_WALLETS.find((w) => w.id === 'KaspireMobile');

    it('is a mobile entry with no provider and no detection', () => {
      expect(mobileEntry).toBeTruthy();
      expect(mobileEntry.platform).toBe('mobile');
      expect(mobileEntry.disabled).toBe(true);
      expect(mobileEntry.detect()).toBe(false);
      expect(mobileEntry.provider()).toBe(null);
      // Separate id from the desktop entry so one can never borrow the other's badge.
      expect(ALL_WALLETS.find((w) => w.id === 'Kaspire').disabled).toBeUndefined();
    });

    it('carries a reason that names what is actually missing', () => {
      const reason = walletDisabledReason('KaspireMobile');
      expect(reason).toBeTruthy();
      // Whichever gap is current, the reason must say a signature has not been seen and must
      // point at the path that DOES work on this device, never leave the user with nothing.
      expect(reason).toMatch(/in-browser key/i);
      expect(reason).toMatch(/no pairing transport|project id/i);
    });

    it('gets NEITHER covenant chip: not the green promise, not "cannot sign"', () => {
      // Its signPskt is documented and takes Covex's exact request object, so "cannot sign
      // covenants" would be false in the other direction. The honest statement is that Covex
      // cannot ask it yet, which the row renders as its own reason instead.
      const b = walletCovenantBadge('KaspireMobile', 'mainnet');
      expect(b.canSign).toBe(false);
      expect(b.cannotSign).toBe(false);
      expect(b.unavailable).toBe(true);
    });

    it('an enabled wallet is NOT flagged unavailable (non-vacuity)', () => {
      expect(walletCovenantBadge('KasWare', 'mainnet').unavailable).toBeUndefined();
      expect(walletDisabledReason('KasWare')).toBeNull();
    });

    it('is untappable on the remaining roster surface', () => {
      // Connect no longer lists paused or disabled wallets. The covenant-page wallet
      // modal still can, so it must branch on the disabled action before it builds a button.
      const src = readFileSync(fileURLToPath(new URL('../DevWalletModal.jsx', import.meta.url)), 'utf8');
      const guard = src.indexOf("action.kind === 'disabled'");
      expect(guard, 'DevWalletModal must handle the disabled action').toBeGreaterThan(-1);
      expect(src).toMatch(/walletDisabledReason\(wallet\.id\)/);
    });
  });

  it('contains NO removed wallets (Tangem, KSPR, Kasanova, OneKey, KaspaCom)', () => {
    const ids = ALL_WALLETS.map((w) => w.id);
    for (const removed of ['Tangem', 'KSPR', 'Kasanova', 'OneKey', 'KaspaCom']) {
      expect(ids).not.toContain(removed);
    }
  });

  it('NO wallet carries a mobile deep link (none is verified)', () => {
    for (const w of ALL_WALLETS) {
      expect(w.deepLink, `${w.id} must not advertise an unverified deep link`).toBeUndefined();
    }
  });

  it('KasWare is the recommended primary desktop extension', () => {
    const kasware = ALL_WALLETS.find((w) => w.id === 'KasWare');
    expect(kasware.recommended).toBe(true);
    expect(kasware.platform).toBe('desktop');
    expect(kasware.canSignCovenants).toBe(true);
  });

  it('Kastle stays a desktop extension and is NEVER a mobile connect option', () => {
    const kastle = ALL_WALLETS.find((w) => w.id === 'Kastle');
    expect(kastle.platform).toBe('desktop');
    expect(kastle.sub).toBe('Chrome extension');
    expect(kastle.deepLink).toBeUndefined();
    expect(kastle.paymentsOnly).toBeUndefined();
  });

  it('Kaspium is payments-only with the official logo and an honest sub', () => {
    const kaspium = ALL_WALLETS.find((w) => w.id === 'Kaspium');
    expect(kaspium.paymentsOnly).toBe(true);
    expect(kaspium.logo).toBe('/wallets/kaspium.png');
    expect(kaspium.sub).toMatch(/payments only/i);
    expect(kaspium.platform).toBe('mobile');
    // It can never connect: no provider, no detection, no covenant signing claim.
    expect(kaspium.detect()).toBe(false);
    expect(kaspium.provider()).toBe(null);
    expect(kaspium.canSignCovenants).toBeUndefined();
  });

  // Was "every wallet has a logo". Kaspire ships no mark under public/wallets/, and the honest
  // answer to a missing asset is the letter tile, not a src pointing at a 404. So the rule is now
  // the one that actually protects the surface: a DECLARED logo must be local, same-origin AND
  // really on disk (an external CDN was unreachable on phones; a missing file renders broken).
  it('every wallet has a real install URL, and every DECLARED logo is a local file that exists', async () => {
    const { existsSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    for (const w of ALL_WALLETS) {
      expect(w.url, `${w.id} install url`).toMatch(/^https:\/\//);
      if (!w.logo) continue; // no mark bundled: WalletLogo draws the letter tile instead
      if (w.id === 'Covex' || w.id === 'CovexWeb') {
        expect(w.logo, `${w.id} logo`).toBe('/covex-mark.png');
      } else {
        expect(w.logo, `${w.id} logo`).toMatch(/^\/wallets\//);
      }
      const asset = fileURLToPath(new URL(`../../../public${w.logo}`, import.meta.url));
      expect(existsSync(asset), `${w.id} logo asset ${w.logo} is referenced but not in public/`).toBe(true);
    }
  });
});

// The narrowed mobile probe (P2) must route the generic window-key scan through the
// fail-closed hasKaspaMarker gate. Source-level pin (the probe closes over module scope and
// jsdom is deliberately not a dependency here).
describe('mobile probe narrowing wiring', () => {
  it('mobileProviderProbe requires hasKaspaMarker on generically scanned providers', async () => {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const src = readFileSync(fileURLToPath(new URL('../WalletContext.jsx', import.meta.url)), 'utf8');
    const probe = src.slice(src.indexOf('function mobileProviderProbe'), src.indexOf('// ── Wallet covenant-signing capability map ──'));
    expect(probe).toContain('hasKaspaMarker(v)');
    // The removed KSPR globals must not be probed anymore.
    expect(probe).not.toMatch(/kspr/i);
  });
});
