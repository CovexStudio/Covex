// ── Mobile wallet + kaspa: payment helpers (no React, no DOM writes) ──
// Shared by the connect UI and payment surfaces so every mobile/payment path speaks ONE
// validated kaspa: URI dialect and ONE verified per-wallet fact table. Pure functions only;
// the stateful orchestration stays in WalletContext.jsx.
//
// Amount unit VERIFIED against Kaspium's own deep-link parser (github.com/azbuky/kaspium_wallet,
// checked 2026-07-06):
//   - lib/kaspa/types/kaspa_uri.dart: the 'amount' query param is parsed with
//     Decimal.tryParse(value) then wrapped as Amount.value(amountValue); 'label' and 'message'
//     params are read verbatim; the address (including its 'kaspa:' prefix) is the URI head,
//     parsed via Address.tryParse(uriParts.first, expectedPrefix: prefix).
//   - lib/kaspa/types/amount.dart: Amount.value(Decimal) => raw = value.shift(tokenInfo.decimals)
//     with Kaspa decimals = 8. So the URI amount is a WHOLE-KAS decimal ('1.5' = 1.5 KAS =
//     150,000,000 sompi), NOT sompi.
//   - android/app/src/main/AndroidManifest.xml (intent-filter) and ios/Runner/Info.plist
//     (CFBundleURLSchemes) register the kaspa: scheme, so kaspa: links open Kaspium natively
//     on both Android and iOS.

import { isMobile, detectWallet, walletPrimaryAction } from './walletProviderCore.js';
import { SITE_ORIGIN } from './siteOrigin.js';
import { WALLET_ORIGIN } from './walletOrigin.js';

// Single mobile-detection source of truth lives in walletProviderCore.js (includes the
// iPadOS-13+-Safari touch heuristic); re-exported here so payment surfaces need one import.
export { isMobile } from './walletProviderCore.js';

// ── kaspa: payment URI builder ──

// Bech32 charset used by Kaspa addresses (no '1', 'b', 'i', 'o'). Mainnet payload lengths:
// 61 chars for schnorr/P2SH, 63 for ECDSA.
const KASPA_ADDRESS_BODY = /^[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{61,63}$/;

// Non-mainnet address prefixes. Payment URIs here are MAINNET ONLY: a kaspatest:/kaspadev:/
// kaspasim: address in a payment QR would route real-money intent at a worthless network (or
// simply fail in the wallet), so we throw instead of building a misleading link.
const NON_MAINNET_PREFIX = /^(kaspatest|kaspadev|kaspasim):/;

// Normalize + validate a KAS amount into its canonical URI decimal string.
// BigInt-safe (same split/pad pattern as kasToSompi in WalletContext.jsx): never converts the
// value through a float, so 8-decimal amounts survive exactly. Accepts a decimal string or a
// finite positive number; throws a readable Error on anything else.
function normalizeKasAmount(amountKas) {
  let s;
  if (typeof amountKas === 'number') {
    if (!Number.isFinite(amountKas) || amountKas <= 0) {
      throw new Error('Invalid amount: expected a positive number of KAS.');
    }
    s = String(amountKas);
    // Small numbers stringify in scientific notation (String(1e-8) === '1e-8'); expand to a
    // plain decimal. Kaspa has 8 decimals, so toFixed(8) is lossless for any valid amount.
    if (/e/i.test(s)) s = amountKas.toFixed(8);
  } else {
    s = String(amountKas).trim();
  }
  if (s.startsWith('.')) s = `0${s}`;
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) {
    throw new Error(`Invalid amount "${amountKas}": expected a positive KAS decimal like "1.5".`);
  }
  const frac = m[2] || '';
  if (frac.length > 8) {
    throw new Error(
      `Invalid amount "${amountKas}": KAS has 8 decimal places (1 sompi = 0.00000001 KAS), got ${frac.length} fraction digits.`
    );
  }
  // BigInt-safe positivity check: whole * 1e8 + zero-padded fraction, no float in the path.
  const sompi = BigInt(m[1]) * 100_000_000n + BigInt((frac + '00000000').slice(0, 8));
  if (sompi <= 0n) {
    throw new Error(`Invalid amount "${amountKas}": the payment amount must be greater than zero.`);
  }
  // Canonical form: strip leading zeros in the whole part and trailing zeros in the fraction
  // ('01.50' -> '1.5') so the same value always yields the same URI (and the same QR).
  const whole = m[1].replace(/^0+(?=\d)/, '');
  const fracTrimmed = frac.replace(/0+$/, '');
  return fracTrimmed ? `${whole}.${fracTrimmed}` : whole;
}

// Build a validated 'kaspa:<address>?amount=<KAS decimal>' payment URI (the exact dialect
// Kaspium parses, see the verification block at the top of this file).
//   - address: mainnet kaspa: address, with or without the 'kaspa:' prefix. A duplicated
//     prefix ('kaspa:kaspa:...', e.g. from naive concatenation) is cleaned then rebuilt, the
//     same clean-then-rebuild pattern startPaymentForTier uses in CovexTerminal.jsx. Any
//     non-mainnet prefix throws: payment URIs are mainnet only.
//   - amountKas: optional positive KAS decimal (string or number), max 8 fraction digits,
//     validated BigInt-safe. Omit it for an address-only URI (wallet asks for the amount).
//   - label / message: optional strings, URL-encoded into the matching query params
//     (Kaspium reads both).
export function buildKaspaUri({ address, amountKas, label, message } = {}) {
  if (typeof address !== 'string' || !address.trim()) {
    throw new Error('Invalid address: expected a kaspa: mainnet address string.');
  }
  const raw = address.trim().toLowerCase();
  const nonMainnet = NON_MAINNET_PREFIX.exec(raw);
  if (nonMainnet) {
    throw new Error(
      `Payment URIs are mainnet only: got a ${nonMainnet[1]}: address. Use a kaspa: address.`
    );
  }
  // Clean-then-rebuild: strip every leading 'kaspa:' so a pre-prefixed or double-prefixed
  // input cannot produce 'kaspa:kaspa:...'.
  const body = raw.replace(/^(?:kaspa:)+/, '');
  if (!KASPA_ADDRESS_BODY.test(body)) {
    throw new Error(
      'Invalid address: not a well-formed kaspa: mainnet address (bech32 charset, 61-63 chars after the prefix).'
    );
  }
  const params = [];
  if (amountKas !== undefined && amountKas !== null && amountKas !== '') {
    params.push(`amount=${normalizeKasAmount(amountKas)}`);
  }
  if (typeof label === 'string' && label.length > 0) {
    params.push(`label=${encodeURIComponent(label)}`);
  }
  if (typeof message === 'string' && message.length > 0) {
    params.push(`message=${encodeURIComponent(message)}`);
  }
  return `kaspa:${body}${params.length > 0 ? `?${params.join('&')}` : ''}`;
}

// ── Standardized tier-upgrade payment note ──

// ONE format shared by EVERY tier payment surface: the Pricing QR / kaspa: anchor URI, the
// Pricing sendPayment memo, and the CovexTerminal in-terminal payment URI all carry exactly
// this string, so the paths can never drift apart. Informational only, VERIFIED against the
// backend: backend/src/payment_verifier.rs grants the tier from the payer address + treasury
// UTXO amount (tier_from_amount + the from_address == creator_addr binding); it never reads a
// memo or message. The enforcement-critical parts of a payment URI are the address and amount.
export function tierPaymentMessage(tierId) {
  return `covex-upgrade:${String(tierId || '').trim()}`;
}

// Is ANY verified-roster injected Kaspa provider present in this browser right now?
// Payment surfaces combine this with isMobile() to pick the honest path: with no provider on
// a phone there is nothing to "connect", so the QR + kaspa: link IS the payment path (never a
// live Send button that can only fail).
export function hasInjectedKaspaProvider() {
  return ['KasWare', 'Kastle', 'Kasperia', 'OKX'].some((id) => detectWallet(id));
}

// ── QR helper ──

// Props for a locally rendered payment QR (spread into <QRCodeSVG {...props} /> via
// components/LazyQRCode.jsx). Local rendering keeps the payment URI inside the browser
// (Pricing.jsx set this precedent); never route payment URIs through an external QR image
// service. Level 'H' for damage resilience, black-on-white for maximum scanner contrast in
// both themes (render it on a white chip, as Pricing.jsx does).
export function kaspaUriQrProps(uri, { size = 180, ariaLabel } = {}) {
  if (typeof uri !== 'string' || !uri.startsWith('kaspa:')) {
    throw new Error('kaspaUriQrProps expects a kaspa: URI (build it with buildKaspaUri).');
  }
  return {
    value: uri,
    size,
    level: 'H',
    bgColor: '#ffffff',
    fgColor: '#000000',
    'aria-label': ariaLabel || 'Kaspa payment QR code. Scan with a Kaspa mobile wallet to pay.',
  };
}

// ── Verified per-wallet facts ──
// ONE honest table the connect/payment UI reads instead of re-asserting capabilities inline.
// Every field below is sourced from official docs or the wallet's own repo (checked
// 2026-07-06, Kaspire added 2026-08-14); when a capability is not documented, the field says
// so instead of guessing, and a capability that is DOCUMENTED but has never been observed
// working here says that too (see the Kaspire notes: documented is not verified).
//   desktopExtension    browser extension exists and injects a provider on desktop
//   injectedProvider    the global the extension injects (null = no injected provider at all)
//   providerDocumented  the Kaspa provider API is covered by the wallet's OFFICIAL docs
//   canSignCovenants    the provider exposes a covenant-signing primitive (capability
//                       advertisement; the actual sign path stays fail-closed in walletSigner)
//   covenantSignMethod  'signPskt' (KasWare dialect) | 'signTx' (Kastle dialect) | null
//   mobileApp           an official mobile app exists
//   mobileDapp          that app has a WORKING in-app dApp browser that connects to Covex
//                       today (false until verified working, never "probably")
//   kaspaUriHandler     the app registers the kaspa: URI scheme (payment links open it)
//   paymentsOnly        can fund/pay an address but can never sign covenants
//   rosterTier          'primary' | 'secondary' (runtime-detect only) | 'payments'
//   installUrl          real install/store page (only shown where it is not a dead end)
//   detectedLabel       honest connect label once the provider is actually detected
//   mobileHint          honest copy for mobile when there is no working connect path

function deepFreeze(obj) {
  for (const v of Object.values(obj)) {
    if (v && typeof v === 'object') deepFreeze(v);
  }
  return Object.freeze(obj);
}

export const WALLET_FACTS = deepFreeze({
  KasWare: {
    id: 'KasWare',
    name: 'KasWare Wallet',
    desktopExtension: true,
    injectedProvider: 'window.kasware',
    providerDocumented: true, // docs.kasware.xyz documents signPskt({ txJsonString, options }) with per-input signInputs + sighashType
    canSignCovenants: true,
    covenantSignMethod: 'signPskt',
    mobileApp: false, // no mobile app documented
    mobileDapp: false,
    kaspaUriHandler: false, // no kaspa: handler documented
    paymentsOnly: false,
    rosterTier: 'primary',
    installUrl: 'https://chromewebstore.google.com/detail/kasware-wallet/hklhheigdmpoolooomdihmhlpjjdbklf',
    detectedLabel: 'Connect KasWare',
    mobileHint: 'KasWare is a desktop browser extension with no mobile app and no kaspa: link handler. Open Covex in a desktop browser to connect KasWare.',
  },
  Kastle: {
    id: 'Kastle',
    name: 'Kastle',
    desktopExtension: true,
    injectedProvider: 'window.kastle',
    providerDocumented: true, // docs.kastle.cc documents signTx(networkId, txJson, scripts) with explicit P2SH-spend scripts [{inputIndex, scriptHex, signType}]
    canSignCovenants: true,
    covenantSignMethod: 'signTx',
    mobileApp: true,
    // The Kastle mobile app exists, but its in-app dApp browser is officially "coming soon"
    // (docs.kastle.cc FAQ). Until it ships and is verified working, claiming Kastle works on
    // mobile would overclaim, so this stays false.
    mobileDapp: false,
    kaspaUriHandler: false,
    paymentsOnly: false,
    rosterTier: 'primary',
    installUrl: 'https://chromewebstore.google.com/detail/kastle/oambclflhjfppdmkghokjmpppmaebego',
    detectedLabel: 'Connect Kastle',
    mobileHint: 'Kastle has a mobile app, but its in-app dApp browser is still "coming soon" (docs.kastle.cc FAQ), so it cannot connect to Covex from a phone yet. Use the Kastle desktop extension.',
  },
  CovexWeb: {
    id: 'CovexWeb',
    name: 'Covex Wallet',
    // Not an extension at all, which is the entire point of this entry: it is a web app on its
    // own origin that a site opens in a named top-level window or mobile tab. So desktopExtension is false and there is no
    // injected global to name - the provider is built in the requesting tab
    // (wallet/hosted/hostedProvider.js) and posts to that top-level wallet surface.
    desktopExtension: false,
    injectedProvider: null,
    // Hosted: reachable without anything being injected or installed. mobileConnectAction reads
    // this so the entry resolves to a one-tap connect on EVERY device instead of falling through
    // to the "no path on this device" hint that every provider-less entry gets.
    hosted: true,
    // Documented by ourselves, in this repository, AND graded: the request shape is
    // providerShape.js, the boundary is hostedRouter.js, and signPskt.test.js signs with this
    // wallet then verifies against the sighash the site independently recomputes.
    providerDocumented: true,
    canSignCovenants: true,
    covenantSignMethod: 'signPskt',
    // 'mobileApp' asks whether a native phone app exists. None does, and none is needed: the
    // wallet is a page, so a phone browser reaches it exactly like a desktop one. mobileDapp is
    // the field that matters here and it is TRUE - a phone can connect to Covex through it
    // today, which no other entry in this table can say.
    mobileApp: false,
    mobileDapp: true,
    kaspaUriHandler: false,
    paymentsOnly: false,
    rosterTier: 'primary',
    installUrl: WALLET_ORIGIN,
    detectedLabel: 'Connect Covex Wallet',
    mobileHint: 'Covex Wallet runs at wallet.covex.studio with nothing to install. Connect opens it as a tab in Safari, Chrome, Firefox, Edge, and Samsung Internet. Allow pop-ups if the browser asks.',
  },
  Covex: {
    id: 'Covex',
    name: 'Covex Wallet',
    desktopExtension: true,
    injectedProvider: 'window.covex',
    // Documented by ourselves, in this repository: the provider is built by
    // frontend/src/wallet/ext/providerShape.js and its KasWare-shaped contract is pinned
    // by tests that drive walletProviderCore's own functions against it.
    providerDocumented: true,
    // The extension popup previews every output, fee, and digest before the tested
    // signPskt path returns a signature. The site still verifies the returned signature.
    canSignCovenants: true,
    covenantSignMethod: 'signPskt',
    mobileApp: false,
    mobileDapp: false,
    kaspaUriHandler: false,
    paymentsOnly: false,
    // detection-gated until the Chrome Web Store listing exists (wallet plan phase 6):
    // the picker must never advertise a wallet nobody can install yet.
    rosterTier: 'secondary',
    installUrl: SITE_ORIGIN, // no store listing yet (wallet plan phase 6); our site until then
    detectedLabel: 'Detected in your browser',
    mobileHint: 'Chrome on Android does not run browser extensions, so use the hosted Covex Wallet there. The Firefox for Android extension package remains a release candidate until signed-device verification is complete.',
  },
  OKX: {
    id: 'OKX',
    name: 'OKX Wallet',
    desktopExtension: true,
    injectedProvider: 'window.okxwallet.kaspa',
    // OKX's official provider docs cover 17 chains and none is Kaspa; Kaspa is supported at
    // wallet level (store/send/swap). The KasWare-compatible okxwallet.kaspa shape is trusted
    // ONLY when actually detected at runtime; the sign path stays fail-closed regardless.
    providerDocumented: false,
    canSignCovenants: true, // only meaningful when the provider is actually detected
    covenantSignMethod: 'signPskt',
    mobileApp: true,
    // The OKX app ships an in-app browser, but a Kaspa provider inside it is not documented;
    // false until a working connect is verified (runtime detection is the only trust signal).
    mobileDapp: false,
    kaspaUriHandler: false,
    paymentsOnly: false,
    rosterTier: 'secondary',
    installUrl: 'https://chromewebstore.google.com/detail/okx-wallet/mcohilncbfahbmgdjkbpemcciiolgcge',
    detectedLabel: 'OKX Wallet detected in your browser',
    mobileHint: 'OKX support for Kaspa dApps is not documented. If you open Covex inside the OKX app browser and it injects a Kaspa provider, it is detected and connectable here; otherwise use KasWare or Kastle on desktop.',
  },
  Kaspire: {
    id: 'Kaspire',
    name: 'Kaspire',
    desktopExtension: true,
    injectedProvider: 'window.kaspire',
    providerDocumented: true, // the wallet's own extension guide documents request({ method, params }) incl. signPskt({ sender, txJsonString, options: { signInputs: [{ index, sighashType }] } })
    canSignCovenants: true,
    covenantSignMethod: 'signPskt',
    // Checked 2026-08-14 against the wallet's own site and repo (the rest of this table is the
    // 2026-07-06 sweep). Its mobile build is ANDROID ONLY: the download block lists Android
    // 11-16 on ARM64/ARMv7 and no iOS build is published anywhere on that site, so an iPhone
    // gets nothing from this row and the copy must not imply otherwise.
    mobileApp: true,
    // FALSE for the reason this field is defined: it means "a working in-app dApp browser that
    // connects to Covex today". Kaspire pairs the OTHER way round, by scanning a dApp's
    // WalletConnect QR from inside the wallet, so there is no in-app browser to open Covex in.
    // Its documented WalletConnect v2 surface is a real remote-signing contract (kaspa_signPskt
    // takes the same params object and the same consensus sighash numbering walletSigner already
    // sends, and it is scoped to kaspa:mainnet), but Covex has NOT observed a covenant signature
    // return over a live pairing, so nothing here advertises one. Documented is not verified.
    mobileDapp: false,
    kaspaUriHandler: false, // no kaspa: scheme handler documented
    paymentsOnly: false,
    rosterTier: 'primary',
    installUrl: 'https://kaspire.kaslab.space',
    detectedLabel: 'Connect Kaspire',
    mobileHint: 'Kaspire documents a WalletConnect v2 session for Kaspa, on Android and mainnet only, whose per-input signing request is the same shape Covex uses. Covex does not offer it yet: no covenant signature has been verified coming back over a live pairing. Use the Kaspire extension in a desktop browser, or the recovery key tool.',
  },
  Kasperia: {
    id: 'Kasperia',
    name: 'Kasperia',
    desktopExtension: true,
    injectedProvider: 'window.kasperia',
    // Kasperia publishes no API reference, but the extension is open source and its injected
    // provider IS the contract: jeanku/kasperia-extension
    // src/content-script/pageProvider/index.ts declares requestAccounts, getAccounts,
    // getPublicKey, getBalance, getNetwork, switchNetwork, signMessage,
    // sendKaspa(toAddress, amount: string, options), submitCommitReveal and
    // disconnect(origin). providerDocumented stays FALSE because "read from source" is not
    // "covered by official docs" - the honest distinction the badge shows.
    providerDocumented: false,
    // NOT a guess: the provider has no signPskt and no signTx, and its own
    // `sendCovenantTransaction = async (unsignTx: object) => {}` is an EMPTY STUB that returns
    // undefined. There is no primitive here that can sign a custom covenant input.
    canSignCovenants: false,
    covenantSignMethod: null,
    mobileApp: false,
    mobileDapp: false,
    kaspaUriHandler: false,
    // Not paymentsOnly: unlike Kaspium it really does connect and send from an injected
    // provider. It simply cannot sign covenants.
    paymentsOnly: false,
    rosterTier: 'secondary',
    installUrl: 'https://chromewebstore.google.com/detail/kasperia/ffalcabgggegkejjlknofllbaledgcob',
    detectedLabel: 'Connect Kasperia',
    mobileHint: 'Kasperia is a desktop browser extension with no mobile app. It can connect and pay, but it exposes no covenant-signing method, so deploys and redeems need KasWare or Kastle (or the recovery key tool).',
  },
  Kaspium: {
    id: 'Kaspium',
    name: 'Kaspium',
    desktopExtension: false,
    injectedProvider: null, // no injected provider, no dApp browser (verified in azbuky/kaspium_wallet)
    providerDocumented: false,
    canSignCovenants: false,
    covenantSignMethod: null,
    mobileApp: true,
    mobileDapp: false,
    // Registers the kaspa: scheme on Android (AndroidManifest intent-filter) and iOS
    // (Info.plist CFBundleURLSchemes), so buildKaspaUri() links and QRs open it natively.
    kaspaUriHandler: true,
    paymentsOnly: true,
    rosterTier: 'payments',
    installUrl: 'https://kaspium.io',
    detectedLabel: null,
    mobileHint: 'Kaspium opens kaspa: payment links and QR codes to fund or pay an address. It has no dApp browser and no injected provider, so it cannot sign covenants.',
  },
});

// ── Connect action resolver ──
// Decide the HONEST action for a wallet on the CURRENT device, for the connect UI to render.
// Accepts a wallet id string or an object with an .id (e.g. an ALL_WALLETS entry). Returns
// exactly one of:
//   { kind: 'provider', walletId, label, canSignCovenants, signMethod }
//       the wallet's own injected provider is detected RIGHT NOW (desktop extension, or a
//       mobile in-app browser that injected it); one-tap connect. For OKX the label is the
//       honest "detected in your browser" phrasing, never "documented"/"full support".
//   { kind: 'kaspaUri', walletId, label, canSignCovenants: false, note }
//       the app registers the kaspa: scheme (Kaspium): render a buildKaspaUri() link + local
//       QR (kaspaUriQrProps) + copy-address fallback. Payments only; it cannot sign covenants
//       and the note says so plainly.
//   { kind: 'hint', walletId, message }
//       no working connect path on this device; show the honest hint, never a fake link.
//   { kind: 'install', walletId, url, label }
//       desktop, extension not installed: a real install page that is not a dead end.
export function mobileConnectAction(wallet) {
  const id = typeof wallet === 'string' ? wallet : (wallet && wallet.id) || null;
  const facts = id ? WALLET_FACTS[id] : null;
  if (!facts) {
    return {
      kind: 'hint',
      walletId: id,
      message: 'This wallet is not in the verified roster. Connect with KasWare or Kastle on desktop, or pay with Kaspium via a kaspa: link on mobile.',
    };
  }
  // A hosted wallet has no injected global to look for; its provider is built in this tab and
  // resolves on every device. Checked BEFORE the injected-provider branch because the condition
  // there (injectedProvider && detected) can never be true for one, and falling past it would
  // send the only phone-capable entry in this table to the 'hint' dead end.
  if (facts.hosted && detectWallet(id)) {
    return {
      kind: 'provider',
      walletId: id,
      label: facts.detectedLabel || `Connect ${facts.name}`,
      canSignCovenants: facts.canSignCovenants,
      signMethod: facts.covenantSignMethod,
    };
  }
  if (facts.injectedProvider && detectWallet(id)) {
    return {
      kind: 'provider',
      walletId: id,
      label: facts.detectedLabel || `Connect ${facts.name}`,
      canSignCovenants: facts.canSignCovenants,
      signMethod: facts.covenantSignMethod,
    };
  }
  if (facts.kaspaUriHandler) {
    return {
      kind: 'kaspaUri',
      walletId: id,
      label: `Pay with ${facts.name}`,
      canSignCovenants: false,
      note: facts.mobileHint,
    };
  }
  if (isMobile()) {
    return { kind: 'hint', walletId: id, message: facts.mobileHint };
  }
  return { kind: 'install', walletId: id, url: facts.installUrl, label: `Install ${facts.name}` };
}

// The row the connect drawer should show. A desktop extension that is not injected
// is an install link on a computer. On a phone the same wallet has no verified app
// link, and a store page is not something this browser can finish, so the row is
// the hint from the fact table. A detected provider still connects.
export function rosterAction(wallet) {
  const action = walletPrimaryAction(wallet);
  if (!wallet || action.kind !== 'install') return action;
  if (!isMobile() || wallet.platform !== 'desktop' || wallet.deepLink) return action;
  const hint = mobileConnectAction(wallet.id);
  if (hint.kind !== 'hint' || !hint.message) return action;
  return { kind: 'hint', label: hint.message };
}
