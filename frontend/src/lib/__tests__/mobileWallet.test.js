import { describe, it, expect, vi, afterEach } from 'vitest';

// Shared mobile/payment lib: validated kaspa: payment URIs (the exact dialect Kaspium's own
// deep-link parser reads: amount is a WHOLE-KAS decimal per lib/kaspa/types/amount.dart in
// github.com/azbuky/kaspium_wallet), local-QR props, the verified WALLET_FACTS table, and the
// honest per-device connect action resolver. Covers:
// - buildKaspaUri happy path + prefix cleaning (clean-then-rebuild, never kaspa:kaspa:)
// - amount edge cases: integer, exactly 8 decimals, reject 9 decimals / negative / NaN / zero
// - mainnet-only: kaspatest:/kaspadev:/kaspasim: addresses throw
//   - label/message URL-encoding
// - WALLET_FACTS invariants: Kastle mobileDapp false, Kaspium canSignCovenants false,
//     no Tangem/KSPR keys, table deep-frozen
// - mobileConnectAction: provider / kaspaUri / hint / install branches
import {
  buildKaspaUri,
  kaspaUriQrProps,
  isMobile,
  WALLET_FACTS,
  mobileConnectAction,
  rosterAction,
  tierPaymentMessage,
  hasInjectedKaspaProvider,
} from '../mobileWallet.js';

// Real mainnet address shapes (bech32 charset): 61 chars for schnorr/P2SH, 63 for ECDSA.
// Deliberately NOT the treasury: buildKaspaUri takes the address as an argument and never reads
// src/config/treasury.js, so this is only a well-formed mainnet address to build URIs out of. It
// is the same neutral fixture the multiparty tests use. Do not swap in the live treasury address -
// that would imply a coupling this module does not have and send anyone changing the treasury
// hunting through tests that had nothing to do with it.
const MAINNET_BODY = 'qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf';
const MAINNET_ADDR = `kaspa:${MAINNET_BODY}`;
const TESTNET_ADDR = 'kaspatest:qq0f8f9ge3hylqdx8w54mfmdcpjxlvtejkzy8jkvyfcuewvhdmz25ypvqfyzd';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('buildKaspaUri', () => {
  it('builds the kaspa:<addr>?amount=<KAS decimal> happy path', () => {
    expect(buildKaspaUri({ address: MAINNET_ADDR, amountKas: '1.5' }))
      .toBe(`kaspa:${MAINNET_BODY}?amount=1.5`);
  });

  it('accepts a bare address body and adds the kaspa: prefix', () => {
    expect(buildKaspaUri({ address: MAINNET_BODY, amountKas: '2' }))
      .toBe(`kaspa:${MAINNET_BODY}?amount=2`);
  });

  it('strips a duplicated kaspa: prefix (clean-then-rebuild), never emits kaspa:kaspa:', () => {
    expect(buildKaspaUri({ address: `kaspa:kaspa:${MAINNET_BODY}`, amountKas: '1' }))
      .toBe(`kaspa:${MAINNET_BODY}?amount=1`);
  });

  it('builds an address-only URI when no amount is given (wallet asks for the amount)', () => {
    expect(buildKaspaUri({ address: MAINNET_ADDR })).toBe(`kaspa:${MAINNET_BODY}`);
  });

  it('accepts an integer amount, as string and as number', () => {
    expect(buildKaspaUri({ address: MAINNET_ADDR, amountKas: '100' }))
      .toBe(`kaspa:${MAINNET_BODY}?amount=100`);
    expect(buildKaspaUri({ address: MAINNET_ADDR, amountKas: 100 }))
      .toBe(`kaspa:${MAINNET_BODY}?amount=100`);
  });

  it('accepts exactly 8 fraction digits (1 sompi)', () => {
    expect(buildKaspaUri({ address: MAINNET_ADDR, amountKas: '0.00000001' }))
      .toBe(`kaspa:${MAINNET_BODY}?amount=0.00000001`);
  });

  it('expands a scientific-notation number (String(1e-8) === "1e-8") losslessly', () => {
    expect(buildKaspaUri({ address: MAINNET_ADDR, amountKas: 0.00000001 }))
      .toBe(`kaspa:${MAINNET_BODY}?amount=0.00000001`);
  });

  it('canonicalizes the amount: trims trailing fraction zeros and leading whole zeros', () => {
    expect(buildKaspaUri({ address: MAINNET_ADDR, amountKas: '01.50000000' }))
      .toBe(`kaspa:${MAINNET_BODY}?amount=1.5`);
    expect(buildKaspaUri({ address: MAINNET_ADDR, amountKas: '.5' }))
      .toBe(`kaspa:${MAINNET_BODY}?amount=0.5`);
  });

  it('rejects 9 fraction digits (below 1 sompi resolution)', () => {
    expect(() => buildKaspaUri({ address: MAINNET_ADDR, amountKas: '0.000000001' }))
      .toThrow(/8 decimal places/);
    // Even a trailing zero does not excuse a 9th fraction digit.
    expect(() => buildKaspaUri({ address: MAINNET_ADDR, amountKas: '1.000000010' }))
      .toThrow(/8 decimal places/);
  });

  it.each([
    ['-1', 'negative string'],
    [-1, 'negative number'],
    [NaN, 'NaN'],
    [Infinity, 'Infinity'],
    ['abc', 'non-numeric string'],
    ['1.2.3', 'double dot'],
    ['1e8', 'scientific-notation string'],
    ['0', 'zero'],
    ['0.0', 'zero with fraction'],
  ])('rejects invalid amount %s (%s)', (bad) => {
    expect(() => buildKaspaUri({ address: MAINNET_ADDR, amountKas: bad })).toThrow(/amount/i);
  });

  it('treats empty-string amount as omitted (address-only URI)', () => {
    expect(buildKaspaUri({ address: MAINNET_ADDR, amountKas: '' })).toBe(`kaspa:${MAINNET_BODY}`);
  });

  it('rejects testnet addresses: payment URIs are mainnet only', () => {
    expect(() => buildKaspaUri({ address: TESTNET_ADDR, amountKas: '1' }))
      .toThrow(/mainnet only/i);
    expect(() => buildKaspaUri({ address: 'kaspadev:' + MAINNET_BODY, amountKas: '1' }))
      .toThrow(/mainnet only/i);
  });

  it('rejects malformed addresses (bad charset / bad length / missing)', () => {
    expect(() => buildKaspaUri({ address: 'kaspa:notARealAddress', amountKas: '1' }))
      .toThrow(/address/i);
    expect(() => buildKaspaUri({ address: `kaspa:${MAINNET_BODY.slice(0, 30)}`, amountKas: '1' }))
      .toThrow(/address/i);
    expect(() => buildKaspaUri({ amountKas: '1' })).toThrow(/address/i);
  });

  it('URL-encodes label and message params (Kaspium reads both)', () => {
    const uri = buildKaspaUri({
      address: MAINNET_ADDR,
      amountKas: '1',
      label: 'Covex tier #1',
      message: 'COVEX-PRO & thanks',
    });
    expect(uri).toBe(
      `kaspa:${MAINNET_BODY}?amount=1`
      + `&label=${encodeURIComponent('Covex tier #1')}`
      + `&message=${encodeURIComponent('COVEX-PRO & thanks')}`
    );
    // The raw reserved characters must not leak into the URI unencoded.
    expect(uri).not.toContain('#');
    expect(uri).not.toContain('& thanks');
  });

  it('omits empty label/message instead of emitting empty params', () => {
    expect(buildKaspaUri({ address: MAINNET_ADDR, amountKas: '1', label: '', message: '' }))
      .toBe(`kaspa:${MAINNET_BODY}?amount=1`);
  });
});

describe('kaspaUriQrProps', () => {
  it('returns local-render QRCodeSVG props for a kaspa: URI', () => {
    const uri = buildKaspaUri({ address: MAINNET_ADDR, amountKas: '1.5' });
    const props = kaspaUriQrProps(uri);
    expect(props.value).toBe(uri);
    expect(props.size).toBe(180);
    expect(props.level).toBe('H');
    expect(props.bgColor).toBe('#ffffff');
    expect(props.fgColor).toBe('#000000');
    expect(props['aria-label']).toMatch(/scan/i);
  });

  it('honors size and ariaLabel overrides', () => {
    const props = kaspaUriQrProps(`kaspa:${MAINNET_BODY}`, { size: 160, ariaLabel: 'Pay 1 KAS' });
    expect(props.size).toBe(160);
    expect(props['aria-label']).toBe('Pay 1 KAS');
  });

  it('refuses a non-kaspa: value (QRs must carry a validated payment URI)', () => {
    expect(() => kaspaUriQrProps('https://evil.example')).toThrow(/kaspa:/);
  });
});

describe('WALLET_FACTS (verified per-wallet truth)', () => {
  it('lists exactly the verified roster: KasWare, Kastle, Covex, CovexWeb, Kaspire, Kasperia, OKX, Kaspium', () => {
    expect(Object.keys(WALLET_FACTS).sort()).toEqual(['CovexWeb', 'Kastle', 'KasWare', 'Covex', 'Kaspire', 'Kasperia', 'Kaspium', 'OKX'].sort());
  });

  it('Covex (ours) advertises its tested signer and states the Android browser limits', () => {
    const covex = WALLET_FACTS.Covex;
    expect(covex.canSignCovenants).toBe(true);
    expect(covex.mobileApp).toBe(false);
    expect(covex.mobileDapp).toBe(false);
    expect(covex.kaspaUriHandler).toBe(false);
    expect(covex.injectedProvider).toBe('window.covex');
    expect(covex.mobileHint).toMatch(/Chrome on Android does not run browser extensions/i);
    expect(covex.mobileHint).toMatch(/Firefox for Android.*release candidate/i);
  });

  // The claim that matters in this whole table: mobileDapp means "a phone can connect to Covex
  // through this today". Every other entry is false, several after an explicit check that their
  // in-app browser is not shipped yet. This one is true, and it is true for a structural reason
  // rather than a hopeful one - it is a web page, so a phone browser reaches it exactly like a
  // desktop one. If this ever needs to become false, the connect drawer's phone story goes with
  // it, which is why it is pinned here rather than left implicit.
  it('CovexWeb is the one entry a phone can connect through, and says why', () => {
    const hosted = WALLET_FACTS.CovexWeb;
    expect(hosted.mobileDapp).toBe(true);
    expect(hosted.hosted).toBe(true);
    // No app to install and no extension to inject: those fields are false BECAUSE it is a
    // page, not because something is missing.
    expect(hosted.mobileApp).toBe(false);
    expect(hosted.desktopExtension).toBe(false);
    expect(hosted.injectedProvider).toBe(null);
    expect(hosted.canSignCovenants).toBe(true);
    expect(hosted.covenantSignMethod).toBe('signPskt');
    expect(hosted.paymentsOnly).toBe(false);
  });

  it('has NO Tangem or KSPR entries (removed from the roster)', () => {
    expect(WALLET_FACTS).not.toHaveProperty('Tangem');
    expect(WALLET_FACTS).not.toHaveProperty('KSPR');
  });

  it('Kastle mobileDapp is false (in-app dApp browser is "coming soon" per docs.kastle.cc FAQ)', () => {
    expect(WALLET_FACTS.Kastle.mobileDapp).toBe(false);
    expect(WALLET_FACTS.Kastle.mobileApp).toBe(true);
    expect(WALLET_FACTS.Kastle.covenantSignMethod).toBe('signTx');
  });

  it('Kaspium canSignCovenants is false: payments only via its kaspa: handler', () => {
    expect(WALLET_FACTS.Kaspium.canSignCovenants).toBe(false);
    expect(WALLET_FACTS.Kaspium.covenantSignMethod).toBeNull();
    expect(WALLET_FACTS.Kaspium.injectedProvider).toBeNull();
    expect(WALLET_FACTS.Kaspium.kaspaUriHandler).toBe(true);
    expect(WALLET_FACTS.Kaspium.paymentsOnly).toBe(true);
  });

  it('KasWare: desktop extension, signPskt, no mobile app, no kaspa: handler', () => {
    expect(WALLET_FACTS.KasWare.desktopExtension).toBe(true);
    expect(WALLET_FACTS.KasWare.covenantSignMethod).toBe('signPskt');
    expect(WALLET_FACTS.KasWare.mobileApp).toBe(false);
    expect(WALLET_FACTS.KasWare.kaspaUriHandler).toBe(false);
  });

  // Kaspire is the one roster entry with a documented REMOTE signing contract (an encrypted
  // WalletConnect v2 session carrying kaspa_signPskt). The whole point of this table is that a
  // documented capability nobody here has watched work is not advertised as available, so the
  // fields stay conservative and the hint carries the caveat rather than a promise.
  it('Kaspire: documented signPskt, Android-only mobile app, and NO advertised mobile connect', () => {
    expect(WALLET_FACTS.Kaspire.providerDocumented).toBe(true);
    expect(WALLET_FACTS.Kaspire.covenantSignMethod).toBe('signPskt');
    expect(WALLET_FACTS.Kaspire.mobileApp).toBe(true);
    // No in-app dApp browser and no verified pairing => no mobile connect path is offered.
    expect(WALLET_FACTS.Kaspire.mobileDapp).toBe(false);
    expect(WALLET_FACTS.Kaspire.kaspaUriHandler).toBe(false);
  });

  it('Kaspire mobile hint states the pairing is documented but unverified, and stays platform-honest', () => {
    const hint = WALLET_FACTS.Kaspire.mobileHint;
    expect(hint).toMatch(/android/i);
    expect(hint).toMatch(/mainnet only/i);
    expect(hint).toMatch(/not.*verified|no covenant signature has been verified/i);
    // It must never read as an available option, which is the exact overclaim this table exists
    // to prevent.
    expect(hint).not.toMatch(/scan to connect|connect from your phone|tap to pair/i);
  });

  it('OKX: provider NOT officially documented, honest runtime-detection label, secondary tier', () => {
    expect(WALLET_FACTS.OKX.providerDocumented).toBe(false);
    expect(WALLET_FACTS.OKX.rosterTier).toBe('secondary');
    expect(WALLET_FACTS.OKX.detectedLabel).toMatch(/detected in your browser/i);
    expect(WALLET_FACTS.OKX.detectedLabel).not.toMatch(/documented|full support/i);
  });

  it('is deep-frozen: neither the table nor an entry can be mutated', () => {
    expect(Object.isFrozen(WALLET_FACTS)).toBe(true);
    for (const entry of Object.values(WALLET_FACTS)) {
      expect(Object.isFrozen(entry)).toBe(true);
    }
    // ES modules are strict mode, so writing to a frozen object throws TypeError.
    expect(() => { WALLET_FACTS.Kaspium.canSignCovenants = true; }).toThrow(TypeError);
  });
});

describe('mobileConnectAction', () => {
  // A minimal provider that passes looksLikeKaspaProvider (accounts method + tx method).
  const fakeProvider = { requestAccounts: () => {}, sendKaspa: () => {} };

  it('returns provider connect when the wallet global is actually injected (KasWare)', () => {
    vi.stubGlobal('window', { kasware: fakeProvider });
    const action = mobileConnectAction('KasWare');
    expect(action.kind).toBe('provider');
    expect(action.walletId).toBe('KasWare');
    expect(action.canSignCovenants).toBe(true);
    expect(action.signMethod).toBe('signPskt');
  });

  it('OKX only becomes connectable when window.okxwallet.kaspa is detected, with the honest label', () => {
    vi.stubGlobal('window', {});
    expect(mobileConnectAction('OKX').kind).toBe('install'); // desktop, not detected
    vi.stubGlobal('window', { okxwallet: { kaspa: fakeProvider } });
    const action = mobileConnectAction('OKX');
    expect(action.kind).toBe('provider');
    expect(action.label).toMatch(/detected in your browser/i);
  });

  it('Kaspium resolves to a kaspa: URI payment action that says it cannot sign covenants', () => {
    vi.stubGlobal('window', {});
    const action = mobileConnectAction('Kaspium');
    expect(action.kind).toBe('kaspaUri');
    expect(action.canSignCovenants).toBe(false);
    expect(action.note).toMatch(/cannot sign covenants/i);
  });

  it('Kastle on mobile gets an honest hint (no fake mobile connect), citing the FAQ status', () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('navigator', { userAgent: 'iPhone', maxTouchPoints: 5 });
    const action = mobileConnectAction('Kastle');
    expect(action.kind).toBe('hint');
    expect(action.message).toMatch(/coming soon/i);
  });

  it('Kaspire on mobile gets its own hint, never the "not in the verified roster" fallback', () => {
    // Kaspire IS in the roster, so the generic stranger message would be false about it. It is
    // also the entry most likely to be asked about on a phone, since its WalletConnect surface
    // is documented; the hint has to name the caveats rather than the capability.
    vi.stubGlobal('window', {});
    vi.stubGlobal('navigator', { userAgent: 'Android', maxTouchPoints: 5 });
    const action = mobileConnectAction('Kaspire');
    expect(action.kind).toBe('hint');
    expect(action.message).not.toMatch(/not in the verified roster/i);
    expect(action.message).toMatch(/android/i);
    expect(action.message).toMatch(/desktop browser|recovery key tool/i);
  });

  it('KasWare on mobile gets an honest hint: no mobile app, no kaspa: handler', () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('navigator', { userAgent: 'Android', maxTouchPoints: 5 });
    const action = mobileConnectAction('KasWare');
    expect(action.kind).toBe('hint');
    expect(action.message).toMatch(/desktop browser/i);
  });

  it('desktop without the extension resolves to a real install link', () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', maxTouchPoints: 0 });
    const action = mobileConnectAction('Kastle');
    expect(action.kind).toBe('install');
    expect(action.url).toMatch(/^https:\/\/chromewebstore\.google\.com\//);
  });

  it('accepts a wallet object with an .id (ALL_WALLETS entry shape)', () => {
    vi.stubGlobal('window', { kastle: fakeProvider });
    expect(mobileConnectAction({ id: 'Kastle', name: 'Kastle' }).kind).toBe('provider');
  });

  it('unknown wallets resolve to an honest hint, never a fabricated link', () => {
    vi.stubGlobal('window', {});
    const action = mobileConnectAction('Tangem');
    expect(action.kind).toBe('hint');
    expect(action.url).toBeUndefined();
  });

  it('a phone row for an uninjected desktop extension is a hint, and a desktop row is an install', () => {
    const kasware = { id: 'KasWare', name: 'KasWare Wallet', platform: 'desktop', detect: () => false };
    const kastle = { id: 'Kastle', name: 'Kastle', platform: 'desktop', detect: () => false };
    vi.stubGlobal('window', {});
    vi.stubGlobal('navigator', { userAgent: 'Android', maxTouchPoints: 5 });
    expect(rosterAction(kasware).kind).toBe('hint');
    expect(rosterAction(kasware).label).toMatch(/desktop browser/i);
    expect(rosterAction(kasware).label).not.toMatch(/open in/i);
    expect(rosterAction(kastle).kind).toBe('hint');
    expect(rosterAction(kastle).label).toMatch(/coming soon/i);
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', maxTouchPoints: 0 });
    const desktop = rosterAction(kasware);
    expect(desktop.kind).toBe('install');
    expect(desktop.label).toBe('Install KasWare');
  });

  it('an injected phone provider stays a connect row and does not mark a different wallet installed', () => {
    const injected = { requestAccounts() {}, sendKaspa() {} };
    vi.stubGlobal('window', { kasware: injected });
    vi.stubGlobal('navigator', { userAgent: 'Android', maxTouchPoints: 5 });
    const kasware = { id: 'KasWare', name: 'KasWare Wallet', platform: 'desktop', detect: () => true };
    const kastle = { id: 'Kastle', name: 'Kastle', platform: 'desktop', detect: () => false };
    expect(rosterAction(kasware).kind).toBe('connect');
    expect(rosterAction(kastle).kind).toBe('hint');
  });

  it('re-exports the shared isMobile (single detection source of truth)', () => {
    vi.stubGlobal('navigator', { userAgent: 'iPhone', maxTouchPoints: 5 });
    expect(isMobile()).toBe(true);
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0)', maxTouchPoints: 0 });
    expect(isMobile()).toBe(false);
  });
});

describe('tierPaymentMessage (ONE standardized payment note for every surface)', () => {
  it('formats covex-upgrade:<TIER>', () => {
    expect(tierPaymentMessage('PRO')).toBe('covex-upgrade:PRO');
    expect(tierPaymentMessage('BUILDER')).toBe('covex-upgrade:BUILDER');
    expect(tierPaymentMessage('MAX')).toBe('covex-upgrade:MAX');
  });

  it('URL-encodes cleanly into the URI message param and round-trips', () => {
    const message = tierPaymentMessage('PRO');
    const uri = buildKaspaUri({ address: MAINNET_ADDR, amountKas: 500, message });
    expect(uri).toBe(`kaspa:${MAINNET_BODY}?amount=500&message=covex-upgrade%3APRO`);
    expect(decodeURIComponent(uri.split('message=')[1])).toBe(message);
  });
});

describe('hasInjectedKaspaProvider (provider-presence check for payment surfaces)', () => {
  const fakeProvider = { requestAccounts: () => {}, sendKaspa: () => {} };

  it('false with no injected globals (the mobile no-provider payment path)', () => {
    vi.stubGlobal('window', {});
    expect(hasInjectedKaspaProvider()).toBe(false);
  });

  it('true when any verified-roster provider global is present', () => {
    vi.stubGlobal('window', { kasware: fakeProvider });
    expect(hasInjectedKaspaProvider()).toBe(true);
    vi.stubGlobal('window', { kastle: fakeProvider });
    expect(hasInjectedKaspaProvider()).toBe(true);
    vi.stubGlobal('window', { okxwallet: { kaspa: fakeProvider } });
    expect(hasInjectedKaspaProvider()).toBe(true);
  });

  it('Kaspium never counts: it has no injected provider (payments only)', () => {
    vi.stubGlobal('window', { kaspium: fakeProvider });
    expect(hasInjectedKaspaProvider()).toBe(false);
  });
});

it.each([1.5e-8, 9.9e-9, ['1'], '184467440737.09551616', 90071992.54740992])(
  'refuses a URI amount that would round or cross its supported integer range (%j)', amountKas => {
    expect(() => buildKaspaUri({ address: MAINNET_ADDR, amountKas })).toThrow(/amount/i);
  },
);
