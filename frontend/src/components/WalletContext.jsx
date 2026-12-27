import { walletBalanceReport } from '../lib/walletButtonHelpers.js';
import { balancePayload } from '../lib/savedCovenants.js';
import { walletReviewRequest } from '../lib/walletReviewRequest.js';
import { connectOnce } from '../lib/walletConnectAttempt.js';
import { boundedApproval, boundedPayment, mobileCovexBridge, paymentSompi, planInputGuard, requestPlanSignature, reviewedSigner, withWalletApproval } from '../lib/signingRequest.js';
/* eslint-disable react-refresh/only-export-components -- this module intentionally co-exports its component(s) with related constants/hooks/helpers (e.g. a Provider plus its useX hook). That only affects dev Fast Refresh granularity, never the production build or tests; splitting these into separate files is not warranted here. */
import { createContext, useContext, useCallback, useMemo, useState, useEffect, useRef, lazy, Suspense } from 'react';
import { toast } from './ToastContext';
import {
  connectProviderForUser,
  peekProviderAccounts,
  currentProviderAccounts,
  requireProviderIdentity,
  selectProviderNetwork,
  subscribeAccountsChanged,
  subscribeNetworkChanged,
  revokeWithin,
  paymentTransportFor,
  classifyNetworkMismatch,
  networkMismatchMessage,
  describeDevModeCleared,
  looksLikeKaspaProvider,
  hasKaspaMarker,
  getProvider,
  detectWallet,
  isMobile,
  prepareHostedWallet,
  getHostedWalletConnection,
  rememberedHostedAddress,
  normalizeNetworkId as canonicalNetworkId,
} from '../lib/walletProviderCore';
import { mobileConnectAction, buildKaspaUri } from '../lib/mobileWallet.js';
import { kaspireMobileAvailability } from '../lib/walletConnect.js';
import { sendWithProvider, prepareSendAmount, extractTxId, paymentReceipt } from '../lib/walletSendAdapters.js';
import {
  COVEX_TO_KASWARE_NETWORK,
  COVEX_TO_KASTLE_NETWORK,
  normalizeNetworkId,
} from '../lib/kaspaNetworkIds.js';
import { apiUrl } from '../lib/apiBase';
import { pacedFetch, READ_CACHE_MS } from '../lib/edgeReadPace.js';
import { SITE_ORIGIN } from '../lib/siteOrigin.js';
import { WALLET_ORIGIN } from '../lib/walletOrigin.js';
import { loadKaspaWasm } from '../lib/kasSigner';
import { isCovenantWallet, COVENANT_WALLET_IDS, COVENANT_WALLET_ONLY } from '../lib/covenantWalletOnly.js';
import { requireAcceptance } from '../lib/legalGate';
// NOTE: kaspa-wasm (the ~15.6MB @onekeyfe/kaspa-wasm module + its ~11.5MB binary) is loaded
// LAZILY inside lib/kasSigner.js's loadKaspaWasm() (the "KAS signer" bootstrap), never at
// module-eval time. WalletProvider wraps the whole app (App.jsx), so any STATIC import of the
// wasm here (the module OR its `?url` binary) would pull the multi-MB vendor-kaspa-wasm chunk
// into the entry bundle and modulepreload it on every visit. Keeping BOTH imports dynamic
// (inside kasSigner) means the wasm is fetched only on first wallet/signing use, and the binary
// is emitted once (no eager preload, no double-ship). kasSigner itself is tiny and wasm-free
// until called, so importing IT statically is safe.
//
// @kasflow/wallet-connector/react is also loaded LAZILY (see LazyKasFlowBridge below). Its
// dependency @kasflow/passkey-wallet STATICALLY imports @onekeyfe/kaspa-wasm, so a static import
// of the connector here would drag the whole vendor-kaspa-wasm chunk back into the entry bundle
// (and re-trigger the eager modulepreload) even though our own code never touches the wasm at
// boot. Deferring the connector import keeps WalletProvider mountable with zero wasm in the entry.

export const WalletContext = createContext(null);

// ── Lazy KasFlow mirror ──
// '@kasflow/wallet-connector/react' statically pulls @kasflow/passkey-wallet ->
// bare '@onekeyfe/kaspa-wasm' (~15.5MB / ~5.8MB gzip, the vendor-kaspa-wasm
// chunk). Importing it at this module's top level made the ENTRY chunk
// statically reference vendor-kaspa-wasm, so every first-paint visitor
// downloaded the whole wasm glue before interacting. The static import now
// lives only in KasFlowBridge.jsx, loaded via React.lazy the first time a flow
// actually wants the kasflow mirror (a KasWare connect). Until then WalletBridge
// talks to KF_STUB, which behaves exactly like a not-yet-connected kasflow
// (every call site is best-effort try/catch or gated on kf.connected).
// Pinned by WalletContext.lazyKaspaWasm.test.js.
const LazyKasFlowBridge = lazy(() => import('./KasFlowBridge.jsx'));

const KF_STUB = {
  connected: false,
  address: null,
  connect: async () => {},
  disconnect: () => {},
  sendTransaction: async () => { throw new Error('kasflow mirror not loaded'); },
};

// ── Network-aware helpers ──
// Covenants are live on Kaspa, so the app reads a single network. The network string is still
// written to localStorage('kaspaNetwork') and broadcast via 'kaspa-network-change' so every
// consumer (Explorer, ticker, stats, Pricing, wallet) stays in sync; the underlying string
// machinery is unchanged. The other network ids remain understood by the plumbing below.
//
// DEFAULT_NETWORK is the network every visitor lands on: Kaspa.
export const DEFAULT_NETWORK = 'mainnet';

export function getCurrentNetwork() {
  if (typeof window === 'undefined') return DEFAULT_NETWORK;
  let stored;
  try { stored = localStorage.getItem('kaspaNetwork'); } catch { return DEFAULT_NETWORK; }
  if (stored) return stored;
  // Seed the default on first read so every consumer (Explorer, ticker, stats, Pricing, wallet)
  // agrees on the same network for the rest of the session. Tolerate private-mode write failures.
  try { localStorage.setItem('kaspaNetwork', DEFAULT_NETWORK); } catch { /* private mode */ }
  return DEFAULT_NETWORK;
}

export function onNetworkChange(fn) {
  const handler = (e) => {
    const net = e?.detail || getCurrentNetwork();
    fn(net);
  };
  window.addEventListener('kaspa-network-change', handler);
  // Also listen to regular storage changes (for other tabs)
  const storageHandler = () => {
    const net = getCurrentNetwork();
    fn(net);
  };
  window.addEventListener('storage', storageHandler);
  return () => {
    window.removeEventListener('kaspa-network-change', handler);
    window.removeEventListener('storage', storageHandler);
  };
}

// MAINNET ONLY: the app network is always mainnet, so the
// testnet label entries are gone. An unknown id falls through to its raw string, which can
// only happen if something upstream regresses - showing the raw value is the honest tell.
const NETWORK_LABELS = {
  'mainnet': 'Kaspa',
  'mainnet-1': 'Kaspa',
};

function getLegacyDevStorageKey(net) {
  const safe = String(net || 'mainnet').replace(/[^a-z0-9_-]/gi, '_');
  return `covex_dev_wallet_${safe}`;
}

// ── Wallet logos, bundled LOCALLY under public/wallets/ ──
// These are the official brand marks, downloaded from the Chrome Web Store and served same-origin
// so they ALWAYS render: no external CDN dependency that can be slow, referrer-blocked, or
// unreachable on a phone (which is exactly when the logos went missing before). 128x128 PNGs.
const WALLET_LOGOS = {
  KasWare:  '/wallets/kasware.png',
  // Kastle ships an official SVG mark (crisper than the store PNG at every size).
  Kastle:   '/wallets/kastle.svg',
  Kasperia: '/wallets/kasperia.png',
  OKX:      '/wallets/okx.png',
  // Official 512px mark from the Kaspium repo (azbuky/kaspium_wallet).
  Kaspium:  '/wallets/kaspium.png',
  // Kaspire's own published mark (kaspire-logo.png from the wallet's site, the same file
  // its own pages preload as their icon), downscaled to the 128px this row renders at.
  // Served same-origin like every other mark so it cannot go missing on a phone.
  Kaspire:  '/wallets/kaspire.png',
  // Site mark from the brand book. The square file is public/covex-mark.png;
  // it is the same glyph as the header and does not sit in a second tile.
  Covex:    '/covex-mark.png',
};

const WALLET_INSTALL_URLS = {
  KasWare:  'https://chromewebstore.google.com/detail/kasware-wallet/hklhheigdmpoolooomdihmhlpjjdbklf',
  Kastle:   'https://chromewebstore.google.com/detail/kastle/oambclflhjfppdmkghokjmpppmaebego',
  Kasperia: 'https://chromewebstore.google.com/detail/kasperia/ffalcabgggegkejjlknofllbaledgcob',
  OKX:      'https://chromewebstore.google.com/detail/okx-wallet/mcohilncbfahbmgdjkbpemcciiolgcge',
  Kaspium:  'https://kaspium.io',
  // Kaspire points at the wallet's OWN SITE, not a store id. Every other entry above carries a
  // store id that predates this file and is checkable against it; nothing in this repo records
  // one for Kaspire, and a store id is the one field where a wrong guess installs the WRONG
  // EXTENSION and hands a stranger the covenant-signing popup. The wallet's own page is the
  // link it publishes its extension from, so it reaches the real listing without this file
  // asserting an id it cannot show its work for. Replace it with the store URL once one is
  // verifiable here.
  Kaspire:  'https://kaspire.kaslab.space',
  // Covex Wallet has NO store listing yet (the extension ships at phase 6 of its plan),
  // which is why its roster entry below is detectedOnly: the picker never advertises an
  // uninstallable wallet. Until launch the install link is our own site, through
  // SITE_ORIGIN like every other absolute self-URL (the siteOrigin sweep bans the
  // literal); replace with the store URL at launch.
  Covex:    SITE_ORIGIN,
};

// NO mobile deep links are advertised for any listed wallet: none has a VERIFIED one.
// KasWare has no mobile app; Kastle's in-app dApp browser is officially "coming soon"
// (docs.kastle.cc FAQ); OKX's dApp deep link into a Kaspa-capable in-app browser is not
// documented anywhere official; Kaspium registers only the kaspa: payment scheme (payment
// surfaces build those links via lib/mobileWallet.js buildKaspaUri, not a fake connect).
// Rendering an unverified universal link as a "connect" path was a dead end, so the old
// per-wallet deep-link table (Kasanova / Kaspium / OKX / Tangem / KSPR) was removed.
// Kasanova checked live 2026-07-06: kasanova.app exists, but neither an in-app dApp browser
// nor its /dapp?url= deep link is documented, so it is not listed. Tangem (no provider, no
// kaspa: handler) and KSPR (custodial Telegram bot; kspr.bot unreachable) were removed.

// looksLikeKaspaProvider / hasKaspaMarker / getProvider / detectWallet / isMobile /
// walletPrimaryAction moved to lib/walletProviderCore.js (pure functions of
// window/navigator state) so this file only exports components
// (react-refresh/only-export-components). Imported above; behavior unchanged.

// MOBILE ONLY: inside a wallet app's in-app dApp browser there is exactly ONE injected provider
// (the wallet you are browsing in), so a scan is workable here and lets a Kaspa mobile wallet
// connect. This is NEVER used on desktop, where multiple installed extensions would make
// a generic scan ambiguous (that ambiguity was the bug that connected KasWare for everything).
// NARROWED (P2): the generic window-key pass previously accepted ANY object whose method shapes
// passed looksLikeKaspaProvider, so a non-Kaspa in-app wallet (e.g. an EVM provider under a
// 'wallet'-ish key with connect() + request()) could be presented as "Your Kaspa wallet". The
// Kaspa-NAMED globals (window.kaspa / kasware / kastle) are accepted as before (the name is the
// marker); everything found by the generic key scan must ALSO carry a Kaspa-specific marker
// (hasKaspaMarker: a Kaspa-only method like sendKaspa/signPskt, or a self-reported network
// string containing kaspa/mainnet/testnet), else it fails closed to not-detected.
function mobileProviderProbe() {
  if (typeof window === 'undefined') return null;
  const w = window;
  for (const c of [w.kaspa, w.kasware, w.kastle]) {
    if (looksLikeKaspaProvider(c)) return c;
    if (c && typeof c === 'object' && looksLikeKaspaProvider(c.kaspa)) return c.kaspa;
  }
  try {
    for (const key of Object.keys(w)) {
      if (!/kas|wallet/i.test(key)) continue;
      let v; try { v = w[key]; } catch { continue; }
      if (looksLikeKaspaProvider(v) && hasKaspaMarker(v)) return v;
    }
  } catch { /* non-fatal: window key enumeration blocked - treat as no injected provider */ }
  return null;
}

// ── Wallet covenant-signing capability map ──
// Which connected wallets can sign a covenant deploy/redeem (the BIP340-Schnorr-over-each-
// input-sighash primitive) via a popup, and which signer family they belong to.
//   'kasware' => signPskt path (KasWare documents it; OKX is KasWare-SHAPED but undocumented,
//                so its capability is only ever PROBED at runtime on the injected provider)
//   'kastle'  => signTx(networkId, txJson, scripts) path
// The mobile in-app provider ('InApp') is resolved through the same probe; we treat it as the
// kasware family because an in-app wallet that injects a signing provider exposes signPskt.
// A wallet whose live provider lacks the family's signing method still fails closed at
// sign time (signWithKasware/signWithKastle throw an honest error), which is exactly why
// keeping OKX in the kasware family is safe: a detected okxwallet.kaspa without signPskt
// produces an honest sign-time error, never a blind submit.
// Kaspire is in the 'kasware' family for a mechanical reason, not a branding one: its signPskt
// takes the SAME { txJsonString, options: { signInputs: [{ index, sighashType }] } } shape AND the
// same consensus sighash numbering (All = 1), so lib/walletAdapters.js only has to unwrap its
// request() envelope - it translates nothing. signWithKasware therefore drives it unchanged, and
// the same fail-closed re-verification of the returned signature applies.
// ── The remembered-connection session ──────────────────────────────────────────
// How long Covex keeps auto-reconnecting to the wallet the user last picked.
// THIRTY DAYS, refreshed whenever the tab is used, so anyone who returns to the
// site inside a month is still attached to the wallet they chose. The user can
// end it instantly with Disconnect, which clears both keys.
//
// WHY SO LONG, AND WHY THAT IS NOT A SECURITY DECISION. This expiry governs a
// REMEMBERED CHOICE, not custody and not authorization. Covex never holds a key:
// the extension keeps its own lock, and it prompts for every single signature
// regardless of what this value says. Nothing here can move funds, so a short
// window bought no safety - it only logged people out of a preference. The
// twelve hours this used to be added a second, invisible timer on top of the
// wallet's own, which is the one that actually protects anything.
//
// WHAT THIS DOES NOT CONTROL, so a report of "it logged me out" is diagnosed at
// the right layer: the wallet extension's OWN auto-lock. When the extension
// asks for its password again, that is its setting and its timer, and no value
// here can extend it. Covex's job is simply to add no shorter timer of its own.
export const WALLET_SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const WALLET_SESSION_TOUCH_MS = 5 * 60 * 1000;
const WALLET_SESSION_TS_KEY = 'covex_connected_wallet_at';

/** Stamp the session as used now. Safe where localStorage is unavailable. */
export function touchWalletSession() {
  try { localStorage.setItem(WALLET_SESSION_TS_KEY, String(Date.now())); } catch { /* private mode */ }
}

/** Forget the remembered wallet AND its timestamp, so neither can outlive the other. */
export function clearWalletSession() {
  try {
    localStorage.removeItem('covex_connected_wallet');
    localStorage.removeItem(WALLET_SESSION_TS_KEY);
  } catch { /* private mode */ }
}

/**
 * Is the remembered choice still inside its window?
 *
 * FAIL CLOSED in both odd directions: a missing or unparseable stamp is NOT fresh
 * (an id written before this existed must not be treated as immortal), and a stamp
 * in the FUTURE is not fresh either, because a clock that jumped would otherwise
 * pin the session open indefinitely.
 */
export function isWalletSessionFresh(now = Date.now()) {
  let raw;
  try { raw = localStorage.getItem(WALLET_SESSION_TS_KEY); } catch { return false; }
  if (raw == null || raw === '') return false;
  const at = Number(raw);
  if (!Number.isFinite(at) || at <= 0) return false;
  const age = now - at;
  if (age < 0) return false;
  return age < WALLET_SESSION_MAX_AGE_MS;
}

export { COVENANT_WALLET_IDS, COVENANT_WALLET_ONLY } from '../lib/covenantWalletOnly.js';

const COVENANT_SIGNER_FAMILY = Object.freeze({
  KasWare: 'kasware',
  OKX: 'kasware',
  Kastle: 'kastle',
  Kaspire: 'kasware',
  InApp: 'kasware',
  // The hosted Covex Wallet speaks signPskt in the KasWare request shape by construction
  // (wallet/ext/providerShape.js), so it dispatches down the same path with no translation.
  CovexWeb: 'kasware',
  // The injected extension uses the same request shape and now confirms the
  // queued transaction in its own approval page before signing it.
  Covex: 'kasware',
});

// ── Roster entries that are visible but not usable in THIS build ──
// A wallet lands here when Covex knows the path exists and knows it cannot
// finish it yet. Showing the row and saying why beats two worse options: hiding
// a real path so nobody learns it is coming, and rendering a live-looking button
// that dead-ends. The reason is computed, not written twice, so it always names
// whatever is actually missing right now (lib/walletConnect.js).
//
// 'KaspireMobile' is the mobile (WalletConnect) sibling of the desktop 'Kaspire'
// extension entry. They are separate ids on purpose: the desktop one connects
// today through an injected provider, and conflating them would let one of them
// borrow the other's badge.
const DISABLED_WALLET_REASON = Object.freeze({
  KaspireMobile: kaspireMobileAvailability().enabled ? null : kaspireMobileAvailability().reason,
});

/** Is this roster entry visible-but-unusable in this build, and why? */
export function walletDisabledReason(walletId) {
  return DISABLED_WALLET_REASON[walletId] || null;
}

// ── WHAT EACH WALLET CAN AND CANNOT DO, from evidence ────────────────────────────────────────
//
// THE OWNER'S REPORT THAT PRODUCED THIS TABLE: "kasware was not able to create a covenant" while
// the drawer badged it, flatly, SIGNS COVENANTS. Two different things were wrong. The immediate
// cause was a bug on our side (the deploy verifier called a wasm export that does not exist, so
// every wallet deploy refused). But the badge was also making a claim nobody could back: it was
// computed from COVENANT_SIGNER_FAMILY alone, i.e. from "which code path do we dispatch to",
// which says nothing about whether the wallet at the other end can actually produce the
// signature. Fixing only the bug would have left the same unbacked promise on screen.
//
// So capability is stated at the level the evidence supports, and one tier says so out loud:
//
// 'in-browser' Covex owns BOTH sides: it signs with BIP340 Schnorr in this tab and verifies
//                 the result itself. The only tier that needs no hedge.
//   'documented'  the wallet PUBLISHES the signing method Covex drives, and Covex drives exactly
// that method. What is not claimed: that any covenant signature from it has been
//                 watched reaching the chain. Covex rebuilds the transaction on this device and
//                 refuses anything that does not verify against it, so the residual is a refusal,
//                 never a bad broadcast.
//   'probed'      no published contract at all. Covex looks for the method on the injected
//                 provider at sign time and fails closed when it is absent. The chip must say
//                 "probed", never "documented", and never a bare "signs covenants".
//   'none'        the provider exposes no covenant-signing method, or there is no provider.
//
// `can` and `cannot` are the sentences the drawer renders verbatim, so the badge and the
// explanation cannot drift: there is no second list of wallet names anywhere in the UI.
const COVENANT_SIGNING_EVIDENCE = Object.freeze({
  KasWare: Object.freeze({
    tier: 'documented',
    can: 'Deploy and redeem, through its documented signPskt call: it takes the per-input signInputs and sighashType a covenant needs, which is exactly the call Covex sends.',
    cannot: 'Covex cannot inspect the signing build inside the extension, and no covenant signature from it has been watched reaching the chain yet. If what comes back does not match the transaction rebuilt in your browser, the deploy or redeem is refused rather than broadcast.',
  }),
  Kaspire: Object.freeze({
    tier: 'documented',
    can: 'Deploy and redeem, through its documented signPskt method: the same request shape and the same consensus sighash numbering as KasWare, so Covex drives it down the same code path without translating anything.',
    cannot: 'Same residual as any extension: its internal signing is not something Covex can inspect, and a signature that does not match the transaction rebuilt in your browser is refused rather than broadcast. Its phone app is a separate entry and is not enabled here.',
  }),
  Kastle: Object.freeze({
    tier: 'documented',
    can: 'Deploy and redeem, through its documented signTx(networkId, txJson, scripts): Covex passes the covenant redeem script for the one input a redeem has to satisfy.',
    cannot: 'Kaspa only in this build. Its internal signing is not something Covex can inspect, and a signature that does not match the transaction rebuilt in your browser is refused rather than broadcast.',
  }),
  OKX: Object.freeze({
    tier: 'probed',
    can: 'Hold, send and receive KAS. It may also sign covenants: the provider it injects is shaped like the documented one, and Covex tries that call.',
    cannot: 'Its Kaspa provider appears in no published documentation, so there is nothing to promise from. Covex probes the injected provider for the signing method when you sign, and refuses with a plain reason if it is absent.',
  }),
  InApp: Object.freeze({
    tier: 'probed',
    can: 'Hold, send and receive KAS from inside this wallet app browser, and possibly sign covenants.',
    cannot: 'Covex cannot tell which wallet this is: it is whatever Kaspa provider this in-app browser injected. Whether it exposes covenant signing is only discovered when you sign, and the attempt refuses with a plain reason if it does not.',
  }),
  // Ours, and the only entry where BOTH sides of the signature are code in this repository.
  // The claim is still written at the level the evidence supports: 'documented' with the same
  // residual every off-tab signer carries, plus the one thing this entry can say that no
  // third-party wallet can - the digest agreement is not assumed, it is a committed test
  // (wallet/ext/__tests__/signPskt.test.js) that signs with the wallet and verifies with the
  // site's own recomputed sighash.
  CovexWeb: Object.freeze({
    tier: 'documented',
    can: 'Deploy and redeem, with no extension to install, on desktop and on a phone. It signs through the same signPskt request Covex sends to any wallet, and a committed test signs with this wallet and verifies the result against the sighash Covex recomputes for itself, so the two provably agree on what is being signed.',
    cannot: 'Sign without you: every request opens the wallet window on its own origin and waits for your approval there. A signature that does not match the transaction rebuilt in your browser is refused rather than broadcast.',
  }),
  Covex: Object.freeze({
    tier: 'documented',
    can: 'Deploy and redeem through a reviewed signPskt request in the Covex extension. Its approval page shows every output script and the fee before signing, and Covex verifies the returned signature.',
    cannot: 'This extension build has not yet completed a physical Android or mainnet covenant signing run. A mismatch or unsupported transaction is refused before broadcast.',
  }),
  Kasperia: Object.freeze({
    tier: 'none',
    can: 'Connect, and hold, send and receive KAS.',
    cannot: 'Sign a covenant. Its provider exposes neither signPskt nor signTx, so there is no covenant-signing method for Covex to call. Use the in-browser key, or a wallet listed above.',
  }),
  Kaspium: Object.freeze({
    tier: 'none',
    can: 'Hold, send and receive KAS, and open payment links: it registers the kaspa: scheme on both phone platforms, so payment screens here reach it by link or QR code.',
    cannot: 'Connect to Covex or sign anything here. It injects no provider and has no in-app browser. Use the in-browser key to sign covenants on a phone.',
  }),
});

// The in-browser key is not in the roster (it is not a wallet), but the drawer renders it as a
// row with the same chip, and its capability claim is the one the app leans on hardest: on a
// phone it is the ONLY signer. It lives in the same table so the row and the section cannot
// state different things.
export const IN_BROWSER_KEY_EVIDENCE = Object.freeze({
  tier: 'in-browser',
  name: 'In-browser key',
  // "the only signer that works on a phone" was true until the hosted Covex Wallet shipped, and
  // leaving it would have been the drawer telling a phone user their only option is the one that
  // keeps its key in this tab. It is now the FALLBACK on a phone, which is still worth saying: it
  // needs no second window and no approval round trip.
  can: 'Deploy and redeem covenants, signed right here in this tab with BIP340 Schnorr over a key you generate or import. The key stays only in this page memory. No extension, popup, or second window. Works in this browser without an extension; deployment and redemption still need network access.',
  cannot: 'Keep the key after a reload or tab close. Before funding, save your recovery phrase or private key and the covenant recovery data. Without those backups, Covex cannot recover the funds. Covex Wallet keeps an encrypted vault on its separate origin, which is why it is offered first.',
});

// The chip text per tier. Short by necessity (it sits inline beside the wallet name), which is
// why the sentences above exist: the chip is the signal, the section is the specification.
const COVENANT_BADGE_LABEL = Object.freeze({
  'in-browser': 'Signs covenants here',
  documented: 'Signs covenants',
  probed: 'Signing probed at runtime',
  none: 'Cannot sign covenants',
});

// Per-wallet, NETWORK-AWARE covenant-signing capability for the picker badge. The connected-wallet
// gate lives in covenantSignCapability() (inside the provider); this is the BY-ID equivalent the
// drawer uses to render an HONEST badge BEFORE connecting. A wallet can be offered as a covenant
// signer iff it is in a known signer family AND that family supports `appNetwork`:
// - kasware family (KasWare / Kaspire / OKX / InApp): all selectable networks.
// - kastle family: mainnet (COVEX_TO_KASTLE_NETWORK is mainnet-only, like the app). The
// networkLimited flag survives as defense in depth: if the app network ever regressed off
//     mainnet, the badge degrades to a muted "Unsupported network" chip instead of overclaiming.
// What it returns, and what each field is FOR:
//   canSign        this wallet is offered as a covenant signer here (green chip)
//   networkLimited it signs covenants, but not on this network (muted chip)
//   probed         the capability is NOT in any published contract and is only looked for on the
//                  injected provider at sign time; the chip must say so
//   cannotSign     no covenant-signing method exists on it at all
//   unavailable    Covex cannot reach the path in this build
//   tier/label     the evidence tier and its chip text
//   can/cannot     the exact sentences the drawer renders, so no second list can drift
export function walletCovenantBadge(walletId, appNetwork) {
  // A disabled entry gets NEITHER chip. The green one would promise a capability
  // this build cannot reach, and the muted "Cannot sign covenants" one would be
  // false in the other direction: Kaspire's mobile signPskt is documented and
  // takes Covex's exact request object, so the honest statement is not "it
  // cannot sign" but "Covex cannot ask it to yet". The row renders that reason
  // as its own chip instead (see walletDisabledReason).
  if (DISABLED_WALLET_REASON[walletId]) {
    return {
      canSign: false, networkLimited: false, probed: false, cannotSign: false, unavailable: true,
      note: 'Not enabled in this build', tier: 'unavailable', label: 'Not enabled in this build',
      can: 'Nothing here yet.',
      cannot: DISABLED_WALLET_REASON[walletId],
    };
  }
  const evidence = COVENANT_SIGNING_EVIDENCE[walletId] || null;
  const family = COVENANT_SIGNER_FAMILY[walletId];
  // No signer family = this wallet has no covenant-signing primitive at all (Kaspium has no
  // provider; Kasperia has a provider but no signPskt/signTx). `cannotSign` lets the picker
  // render ONE honest "Cannot sign covenants" chip from this single source of truth, instead of
  // the old rule that only payments-only entries earned the chip - which left Kasperia looking
  // like a full wallet in the list.
  if (!family) {
    return {
      canSign: false, networkLimited: false, probed: false, cannotSign: true,
      note: 'Cannot sign covenants', tier: 'none', label: COVENANT_BADGE_LABEL.none,
      can: evidence ? evidence.can : 'Hold, send and receive KAS.',
      cannot: evidence ? evidence.cannot : 'Sign a covenant: it exposes no covenant-signing method here.',
    };
  }
  if (family === 'kastle' && !COVEX_TO_KASTLE_NETWORK[appNetwork]) {
    return {
      canSign: false, networkLimited: true, probed: false, cannotSign: false,
      note: 'Unsupported network', tier: 'network', label: 'Unsupported network',
      can: evidence ? evidence.can : 'Sign covenants, but not on this network.',
      cannot: 'Sign anything on this network. Switch the app to a network it supports.',
    };
  }
  // 'probed' is a real claim about the EVIDENCE, not about the code path. OKX's Kaspa provider is
  // in no published documentation, and the mobile in-app entry is whichever provider that browser
  // injected, which Covex cannot identify at all. Both dispatch down the kasware path and both
  // fail closed at sign time if the method is missing, but neither may wear a flat promise.
  const tier = evidence ? evidence.tier : 'probed';
  const probed = tier === 'probed';
  return {
    canSign: true, networkLimited: false, probed, cannotSign: false,
    note: probed ? 'Probed at runtime' : null,
    tier,
    label: COVENANT_BADGE_LABEL[tier] || COVENANT_BADGE_LABEL.probed,
    can: evidence ? evidence.can : 'Sign covenant deploys and redeems.',
    cannot: evidence ? evidence.cannot : 'Nothing Covex can state from published evidence.',
  };
}

// isMobile moved to lib/walletProviderCore.js (imported above), including the
// iPadOS-13+-Safari touch detection.

// Humanize a wallet-extension rejection into a one-line, user-facing string. Extensions
// throw a grab-bag of shapes (Error, { code, message }, plain string, EIP-1193-style 4001
// user-rejection). We surface the REAL reason (e.g. "insufficient funds", "you rejected the
// request") instead of the generic "no wallet connected" fallback, which is actively
// misleading when a wallet IS connected and simply declined or failed the send.
function humanizeExtensionError(err) {
  const code = err && (err.code ?? err?.error?.code);
  // 4001 (EIP-1193) and assorted "user rejected/denied/cancelled" messages all mean the same thing.
  const raw = (
    (err && (err.message || err.error?.message)) ||
    (typeof err === 'string' ? err : '') ||
    ''
  ).trim();
  const low = raw.toLowerCase();
  if (code === 4001 || /reject|denied|declin|cancel|user (?:closed|dismiss)/.test(low)) {
    return 'You declined the transaction in your wallet.';
  }
  if (/insufficient|not enough|balance/.test(low)) {
    return 'Your wallet reported insufficient funds for this payment.';
  }
  if (/locked|unlock/.test(low)) {
    return 'Your wallet is locked. Unlock it and try again.';
  }
  if (raw) return `Your wallet could not complete the payment: ${raw}`;
  return 'Your wallet could not complete the payment. Open the wallet and try again.';
}

// ── All wallets unified (the VERIFIED roster, checked 2026-07-06) ──
// The single fact table behind this roster lives in lib/mobileWallet.js (WALLET_FACTS); every
// field below matches it. Roster policy, sourced from official docs / the wallets' own repos:
// - KasWare (PRIMARY): extension injecting window.kasware; covenant signing is
//     DOCUMENTED (signPskt with per-input signInputs + sighashType). On a phone it is offered
//     only when a compatible browser has actually injected its provider.
// - Kastle (PRIMARY): desktop extension injecting window.kastle; covenant signing is
//     DOCUMENTED (signTx(networkId, txJson, scripts)). Its mobile app EXISTS but the in-app
//     dApp browser is officially "coming soon" (docs.kastle.cc FAQ). An injected extension
//     can still be connected in an extension-capable phone browser; an absent one is hidden.
// - OKX (SECONDARY, detection-gated): Kaspa is supported at WALLET level (store/send/swap),
//     but OKX's official provider docs cover 17 chains and none is Kaspa; the KasWare-shaped
//     window.okxwallet.kaspa is undocumented. detectedOnly => the picker lists OKX only while
//     that provider is REALLY injected in this browser, labeled "Detected in your browser".
//     No mobile deep link (the in-app dApp-browser claim is unverified); the sign path stays
//     fail-closed in walletSigner if the provider lacks signPskt.
// - Kaspire (PRIMARY): desktop extension injecting window.kaspire (marked isKaspire === true,
//     announced by a 'kaspire#initialized' event for late injection). It exposes ONE entry point,
// kaspire.request({ method, params }), over a bounded method registry: requestAccounts /
//     getAccounts / getNetwork / getPublicKey / signMessage / signPskt / sendKaspa / getBalance /
//     getUtxoEntries / pushTx / disconnect, plus accountsChanged / networkChanged / disconnect
// events. Covenant signing is DOCUMENTED: signPskt takes
// { sender, txJsonString, options: { signInputs: [{ index, sighashType }] } } - the same shape
//     AND the same consensus sighash numbering KasWare uses (All = 1), which is why it joins the
//     'kasware' signer family above and needs no translation, only the envelope unwrap in
//     lib/walletAdapters.js. NOT detection-gated (its provider is documented, unlike OKX's), and
//     no mobile deep link. Its install URL is the wallet's own site, for the reason recorded at
//     WALLET_INSTALL_URLS. Its logo asset is public/wallets/kaspire.png (this note used to say
// there was none and that logo: '' was deliberate; the file exists and the entry points at it).
// - Kaspium (PAYMENTS ONLY): the official Kaspa mobile wallet (azbuky/kaspium_wallet). NO
//     injected provider and NO dApp browser, so it can never connect or sign covenants; it DOES
// register the kaspa: URI scheme on Android + iOS, so payment surfaces reach it with
//     buildKaspaUri() links + QR codes. paymentsOnly => the picker says so plainly.
// - REMOVED: Tangem (no provider, no kaspa: handler), KSPR (custodial Telegram bot, site
//     down), Kasanova (kasanova.app is live but documents neither a dApp browser nor its old
//     /dapp?url= deep link), Kasperia (no confirmed dApp provider).
// `canSignCovenants` is a CAPABILITY ADVERTISEMENT, not a proof: the actual sign path is
// fail-closed (walletSigner verifies the returned signature). The PICKER BADGE does not read
// this static flag directly, because covenant-signing can be network-limited (and for OKX it
// is only ever runtime-probed): the badge is computed per active network via
// walletCovenantBadge(id, network). This flag is kept as wallet metadata.
const ALL_WALLETS = [
  { id: 'KasWare', name: 'KasWare Wallet', url: WALLET_INSTALL_URLS.KasWare, logo: WALLET_LOGOS.KasWare, sub: 'Chrome, Firefox', platform: 'desktop', detect: () => detectWallet('KasWare'), provider: () => getProvider('KasWare'), recommended: true, canSignCovenants: true, pausedFromPicker: true },
  { id: 'Kastle', name: 'Kastle', url: WALLET_INSTALL_URLS.Kastle, logo: WALLET_LOGOS.Kastle, sub: 'Chrome extension', platform: 'desktop', detect: () => detectWallet('Kastle'), provider: () => getProvider('Kastle'), canSignCovenants: true, pausedFromPicker: true },
  // Covex Wallet, HOSTED (wallet.covex.studio). The one entry in this roster that needs
  // nothing installed: the provider is built in this tab and talks to a window on the wallet's
  // own origin, so it resolves on every device including the phones where a browser extension
  // cannot exist at all. platform 'both' for exactly that reason, and no detectedOnly gate,
  // because there is nothing to detect - it is either reachable or the whole site is.
  { id: 'CovexWeb', name: 'Covex Wallet', url: WALLET_ORIGIN, logo: WALLET_LOGOS.Covex, sub: 'Opens a wallet tab', platform: 'both', hosted: true, detect: () => detectWallet('CovexWeb'), provider: () => getProvider('CovexWeb'), recommended: true, canSignCovenants: true },
  // Detected-only until a store listing exists. On Android, a compatible browser
  // may inject this same provider; walletsForDevice exposes it only when detected.
  { id: 'Covex', name: 'Covex Wallet', url: WALLET_INSTALL_URLS.Covex, logo: WALLET_LOGOS.Covex, sub: 'Detected in your browser', platform: 'desktop', detectedOnly: true, detect: () => detectWallet('Covex'), provider: () => getProvider('Covex'), canSignCovenants: true },
  // The asset landed since: public/wallets/kaspire.png exists and rosterCuration.test.js asserts
  // this entry points at a real file. The note that used to sit here still said logo: '' was
  // deliberate because no such file existed, which was a comment arguing against the line under
  // it. WalletLogo's letter tile remains the fallback for entries that genuinely have no asset.
  { id: 'Kaspire', name: 'Kaspire', url: WALLET_INSTALL_URLS.Kaspire, logo: WALLET_LOGOS.Kaspire, sub: 'Chrome extension', platform: 'desktop', detect: () => detectWallet('Kaspire'), provider: () => getProvider('Kaspire'), recommended: true, canSignCovenants: true, pausedFromPicker: true },
  // detectedOnly: walletsForDevice() lists OKX only while window.okxwallet.kaspa is really
  // injected. platform 'both' because the injection can happen on desktop (extension) or inside
  // the OKX app's browser on a phone; either way it appears only once it is real.
  { id: 'OKX', name: 'OKX Wallet', url: WALLET_INSTALL_URLS.OKX, logo: WALLET_LOGOS.OKX, sub: 'Detected in your browser', platform: 'both', detectedOnly: true, detect: () => detectWallet('OKX'), provider: () => getProvider('OKX'), canSignCovenants: true, pausedFromPicker: true },
  // Kasperia: CONNECT + PAY only. Its injected window.kasperia really exists and really sends
  // (jeanku/kasperia-extension), which is why getProvider() and hasInjectedKaspaProvider() have
  // always resolved it - but it was never in this roster, so a browser with ONLY Kasperia
  // installed reported "a Kaspa provider is present" (suppressing the QR/kaspa: payment
  // fallback) while offering no wallet the user could actually click. It is listed here, and
  // deliberately NOT in COVENANT_SIGNER_FAMILY: the provider exposes no signPskt and no signTx,
  // and its own sendCovenantTransaction is an empty stub, so it cannot sign a covenant input.
  { id: 'Kasperia', name: 'Kasperia', url: WALLET_INSTALL_URLS.Kasperia, logo: WALLET_LOGOS.Kasperia, sub: 'Detected in your browser, pays, cannot sign covenants', platform: 'desktop', detectedOnly: true, detect: () => detectWallet('Kasperia'), provider: () => getProvider('Kasperia'), canSignCovenants: false, pausedFromPicker: true },
  // Payments only: selecting Kaspium surfaces the honest explainer (mobileConnectAction resolves
  // its 'kaspaUri' kind), never a fake connect and never the old kaspium.io universal link
  // pretending to be one. It cannot sign covenants.
  { id: 'Kaspium', name: 'Kaspium', url: WALLET_INSTALL_URLS.Kaspium, logo: WALLET_LOGOS.Kaspium, sub: 'Payments only, iOS, Android', platform: 'mobile', paymentsOnly: true, detect: () => false, provider: () => null },
  // Kaspire on a phone, over WalletConnect. Listed so the path is discoverable and
  // DISABLED so it cannot dead-end: Kaspire publishes a third-party dApp contract whose
  // kaspa_signPskt takes Covex's exact request object and the same consensus sighash
  // numbering (the translation lives in lib/walletAdapters.js and is unit-tested), but this
  // build ships no pairing transport, has no project id, and nobody has yet watched a
  // covenant signature make the round trip. Two further limits are already known and are why
  // this will stay narrower than the desktop entry even once it works: the app is Android
  // only, and its WalletConnect surface serves mainnet only.
  // Separate id from the desktop 'Kaspire' entry on purpose - same wallet, different
  // transport, and only one of them connects today.
  { id: 'KaspireMobile', name: 'Kaspire', url: WALLET_INSTALL_URLS.Kaspire, logo: WALLET_LOGOS.Kaspire, sub: 'Phone app, Android', platform: 'mobile', disabled: true, detect: () => false, provider: () => null, pausedFromPicker: true },
];

// Order every wallet by platform fit for the CURRENT device, with detection-gated entries
// (OKX) included only while their own provider is really injected.
function walletsForDevice() {
  const mobile = isMobile();
  // A mobile browser may support extensions. Keep an extension's real wallet id and adapter
  // when its own provider is injected. KasWare, Kastle, and Kaspire also stay listed when
  // they are absent: the drawer shows the phone hint, not an install link and not an app
  // deep link. Other desktop wallets stay hidden until their own provider is injected.
  const detectedHere = (w) => {
    try { return !!w.detect?.(); } catch { return false; }
  };
  const namedOnPhone = (w) => w.id === 'KasWare' || w.id === 'Kastle' || w.id === 'Kaspire';
  const fit = (w) => w.platform === 'both'
    || w.platform === (mobile ? 'mobile' : 'desktop')
    || (mobile && w.platform === 'desktop' && (detectedHere(w) || namedOnPhone(w)));
  // detectedOnly wallets (OKX) are listed ONLY while their own provider is really injected:
  // OKX's Kaspa provider is undocumented, so showing it undetected would advertise an
  // unverifiable path. Detection failures fail closed to not-listed.
  const shown = (w) => {
    if (w.pausedFromPicker) return false;
    if (w.paymentsOnly) return false;
    if (!w.detectedOnly) return true;
    return detectedHere(w);
  };
  const list = ALL_WALLETS.filter((w) => fit(w) && shown(w)).sort((a, b) => {
    // Hosted Covex Wallet is the offered connect path on every device. Named injected
    // extensions stay in this list only when they are not paused, so a proved signer
    // can still surface by its own id instead of a generic alias.
    if (mobile) {
      const rank = (w) => w.id === 'Covex' && mobileCovexBridge(window) ? -1 : w.hosted ? 0 : (detectedHere(w) && !w.paymentsOnly && !w.disabled ? 1 : 2);
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
    }
    return (b.recommended ? 1 : 0) - (a.recommended ? 1 : 0);
  });
  // Do not invent a "Your Kaspa wallet" row from window.kaspa. An unknown in-app
  // provider is not a proved covenant signer on Covex, and presenting it as a
  // connect option is the extra mobile wallet visitors were seeing.
  return list;
}

// The kaspa-wasm bootstrap MOVED to lib/kasSigner.js (the "KAS signer") on 2026-08-12, so
// EVERY wasm consumer - the dev-wallet derivation below, walletSigner's wallet-extension
// deploy/spend rebuilds, covenantRedeemer's spend builder, and the recovery page - shares the
// ONE initialization (fetch + compile + initSync; see kasSigner for why default() cannot work
// in this bundle). Before the move only THIS file initialized the wasm, so any signing path
// reached without the dev-wallet modal crashed on an uninitialized module
// ("__wbindgen_add_to_stack_pointer"). Re-exported unchanged (null on failure, retry on next
// call) because DevWalletModal and friends import it from here.
export { loadKaspaWasm };

export async function deriveFromMnemonic(phrase, networkId = 'mainnet') {
  const wasm = await loadKaspaWasm();
  if (!wasm) throw new Error('kaspa-wasm module failed to load');

  const { Mnemonic, XPrv } = wasm;

  const mnemonic = new Mnemonic(phrase);
  const seed = mnemonic.toSeed('');
  const xprv = new XPrv(seed);
  const derived = xprv.derivePath("m/44'/111111'/0'/0/0");
  const privateKeyHex = derived.toPrivateKey().toString();
  // MAINNET ONLY, and loudly: the old fallthrough handed 'testnet' to the wasm for any odd
  // networkId; a constant here would instead mint a REAL-funds mainnet address under a
  // non-mainnet label if the app network ever regressed. Every sibling refuses non-mainnet -
  // so does this.
  if (!(networkId && (String(networkId).includes('main') || String(networkId) === 'kaspa'))) {
    throw new Error(`this app is mainnet-only; cannot derive an address for network "${networkId}"`);
  }
  // NETWORK TYPE, not address prefix. This line said 'kaspa' and the comment above it asserted
  // the wasm expects that string. It does not: kaspa-wasm 1.0.2's toAddress throws
  // "Invalid network type: kaspa" (observed in a browser 2026-08-14), which took out EVERY
  // in-browser key path - generate and import, desktop and phone alike - at the last step,
  // after the mnemonic and the private key had already been produced. The failure surfaced as
  // a bare "Generation failed" because the wasm rejection is not an Error and carries no
  //.message. 'mainnet' is the accepted network TYPE and the address it returns still starts
  // with the kaspa: prefix, which is what the 'kaspa' string was reaching for.
  const addrNetwork = 'mainnet';
  let address = derived.toPrivateKey().toAddress(addrNetwork);
  const addressStr = address.toString();
  mnemonic.free();
  xprv.free();
  derived.free();
  return { privateKeyHex, address: addressStr };
}

export async function deriveFromPrivateKey(hexKey, networkId = 'mainnet') {
  const wasm = await loadKaspaWasm();
  if (!wasm) throw new Error('kaspa-wasm module failed to load');

  const { PrivateKey } = wasm;
  const cleanHex = String(hexKey || '').trim().toLowerCase().replace(/[\s:_-]/g, '').replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(cleanHex)) {
    throw new Error('Invalid private key hex. Must be 64 hex characters (32 bytes).');
  }
  const pk = new PrivateKey(cleanHex);
  // MAINNET ONLY, and loudly: the old fallthrough handed 'testnet' to the wasm for any odd
  // networkId; a constant here would instead mint a REAL-funds mainnet address under a
  // non-mainnet label if the app network ever regressed. Every sibling refuses non-mainnet -
  // so does this.
  if (!(networkId && (String(networkId).includes('main') || String(networkId) === 'kaspa'))) {
    throw new Error(`this app is mainnet-only; cannot derive an address for network "${networkId}"`);
  }
  // NETWORK TYPE, not address prefix. This line said 'kaspa' and the comment above it asserted
  // the wasm expects that string. It does not: kaspa-wasm 1.0.2's toAddress throws
  // "Invalid network type: kaspa" (observed in a browser 2026-08-14), which took out EVERY
  // in-browser key path - generate and import, desktop and phone alike - at the last step,
  // after the mnemonic and the private key had already been produced. The failure surfaced as
  // a bare "Generation failed" because the wasm rejection is not an Error and carries no
  //.message. 'mainnet' is the accepted network TYPE and the address it returns still starts
  // with the kaspa: prefix, which is what the 'kaspa' string was reaching for.
  const addrNetwork = 'mainnet';
  let address = pk.toAddress(addrNetwork);
  const addressStr = address.toString();
  pk.free();
  return { privateKeyHex: cleanHex, address: addressStr };
}

// Sign a message with a dev wallet's private key using the wasm TOP-LEVEL
// signMessage. PrivateKey has NO signMessage instance method, so any path that
// reached pk.toString() would return the RAW PRIVATE KEY hex. The key must never
// leave the browser, so there is deliberately no toString() fallback here:
// missing wasm support throws, and the PrivateKey is always freed.
export function signMessageWithWasm(wasm, privateKeyHex, message) {
  if (!wasm) throw new Error('kaspa-wasm module failed to load');
  const { PrivateKey, signMessage: wasmSignMessage } = wasm;
  if (typeof wasmSignMessage !== 'function') throw new Error('kaspa-wasm signMessage unavailable');
  const pk = new PrivateKey(privateKeyHex);
  try {
    return wasmSignMessage({ message, privateKey: pk });
  } finally {
    pk.free();
  }
}

// ── Dev Connect Panel (internal, takes onConnect prop + network) ──
function DevConnectPanelBase({ onConnect, compact = false, network }) {
  const [mode, setMode] = useState('mnemonic');
  const [phrase, setPhrase] = useState('');
  const [hexKey, setHexKey] = useState('');
  const [deriving, setDeriving] = useState(false);
  const [error, setError] = useState(null);

  const netLabel = NETWORK_LABELS[network] || network;

  const handleDerive = useCallback(async () => {
    setDeriving(true);
    setError(null);
    try {
      let result;
      if (mode === 'hex') {
        const cleanHex = hexKey.trim().toLowerCase().replace(/[\s:_-]/g, '').replace(/^0x/, '');
        if (!cleanHex) throw new Error('Enter a 64-character hex private key');
        result = await deriveFromPrivateKey(cleanHex, network);
        onConnect({ type: 'hex', privateKeyHex: result.privateKeyHex, address: result.address });
      } else {
        const trimmed = phrase.trim();
        if (!trimmed) throw new Error('Enter a recovery phrase');
        result = await deriveFromMnemonic(trimmed, network);
        onConnect({ type: 'mnemonic', phrase: trimmed, privateKeyHex: result.privateKeyHex, address: result.address });
      }
    } catch (err) {
      // console.error('Dev derivation error (panel):', err); // cleaned for prod
      setError(err.message || 'Derivation failed');
    } finally {
      setDeriving(false);
    }
  }, [mode, phrase, hexKey, onConnect, network]);

  const isMainnet = network === 'mainnet' || network === 'mainnet-1';
  // Static literal class strings (Tailwind v4 PURGES interpolated `${x}-600/30` classes,
  // so the panel + Connect CTA rendered unstyled). Only two accents exist.
  const A = isMainnet
    ? { wrap: 'border-red-600/30 bg-red-600/[0.04] light:border-red-200 light:bg-red-50', dot: 'bg-red-500', label: 'text-red-400', tabOn: 'bg-red-600/20 text-red-400', btn: 'bg-red-600/80 hover:bg-red-600' }
    : { wrap: 'border-yellow-600/30 bg-yellow-600/[0.04] light:border-yellow-200 light:bg-yellow-50', dot: 'bg-yellow-500', label: 'text-yellow-400', tabOn: 'bg-yellow-600/20 text-yellow-400', btn: 'bg-yellow-600/80 hover:bg-yellow-600' };
  if (isMainnet) {
    return (
      <div className={`rounded-xl border border-kaspa-green/20 bg-kaspa-green/[0.04] light:border-kaspa-green/40 light:bg-kaspa-green/[0.06] ${compact ? 'p-4' : 'p-5'}`} data-covex="dev-connect-panel">
        <div className="flex items-center gap-2 mb-2">
          <span className="text-xs font-semibold text-white light:text-slate-900">Connect your wallet to continue</span>
        </div>
        <p className="text-xs text-gray-300 light:text-slate-600 leading-relaxed">
          Tap <span className="text-kaspa-green font-semibold">Connect</span> in the top bar to open Covex Wallet. It signs every covenant step. New here? Creating one takes about a minute, and your keys stay in your browser. Everything on Kaspa uses your own real KAS.
        </p>
      </div>
    );
  }

  return (
    <div className={`rounded-xl border ${A.wrap} ${compact ? 'p-4' : 'p-5'}`} data-covex="dev-connect-panel">
      <div className="flex items-center gap-2 mb-3">
        
        <span className={`text-xs font-mono ${A.label} uppercase tracking-wider`}>{netLabel} Dev Connect</span>
      </div>
      <p className="text-xs text-gray-300 light:text-slate-600 mb-3 leading-relaxed">
        Connect via mnemonic or hex private key. The key stays only in this page memory and is
        discarded on reload or close. Save your backup before funding. It is never sent to Covex.
      </p>
      <>
        <div className="flex rounded-xl bg-black/40 border border-white/[0.06] light:bg-slate-100 light:border-slate-200 mb-3 overflow-hidden">
          <button
            onClick={() => { setMode('mnemonic'); setError(null); }}
            className={`flex-1 py-2 text-xs font-semibold transition-colors ${
              mode === 'mnemonic' ? A.tabOn : 'text-gray-300 light:text-slate-500 hover:text-white light:hover:text-slate-800'
            }`}
          >Mnemonic</button>
          <button
            onClick={() => { setMode('hex'); setError(null); }}
            className={`flex-1 py-2 text-xs font-semibold transition-colors ${
              mode === 'hex' ? A.tabOn : 'text-gray-300 light:text-slate-500 hover:text-white light:hover:text-slate-800'
            }`}
          >Hex Key</button>
        </div>

        {mode === 'mnemonic' ? (
          <textarea
            value={phrase}
            onChange={(e) => { setPhrase(e.target.value); setError(null); }}
            rows={3}
            placeholder="witch collapse practice feed shame open despair creek road again ice least"
            className="w-full px-3 py-2 text-xs font-mono bg-black/50 border border-gray-700 rounded-xl text-gray-200 placeholder:text-gray-300 light:bg-white light:border-slate-300 light:text-slate-900 light:placeholder:text-slate-500 focus:outline-none focus:border-[#49EACB] transition-all"
            spellCheck={false} autoCapitalize="none" autoCorrect="off"
          />
        ) : (
          <input
            type="password"
            value={hexKey}
            onChange={(e) => { setHexKey(e.target.value); setError(null); }}
            placeholder="64 hex characters (32 bytes)"
            className="w-full px-3 py-2 text-xs font-mono bg-black/50 border border-gray-700 rounded-xl text-gray-200 placeholder:text-gray-300 light:bg-white light:border-slate-300 light:text-slate-900 light:placeholder:text-slate-500 focus:outline-none focus:border-[#49EACB] transition-all"
            spellCheck={false}
          />
        )}

        {error && <p className="text-xs text-red-400 mt-2">{error}</p>}

        <button
          onClick={handleDerive}
          disabled={deriving}
          className={`mt-3 w-full px-4 py-2.5 ${A.btn} text-white text-sm font-bold rounded-xl transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2`}
        >
          {deriving ? (
            <span className="inline-block w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
          ) : null}
          {deriving ? 'Deriving Keys...' : 'Connect Dev Wallet'}
        </button>
      </>
    </div>
  );
}

function WalletBridge({ children }) {
  // Live kasflow context value once LazyKasFlowBridge has loaded and mounted;
  // until then the inert KF_STUB (identical to a not-connected kasflow: every
  // call site is best-effort try/catch or gated on kf.connected).
  const [kf, setKf] = useState(KF_STUB);
  // Flips true the first time a flow wants the kasflow mirror (KasWare
  // connect); mounting LazyKasFlowBridge is what triggers the 15.5MB
  // vendor-kaspa-wasm chunk download, so it must stay unmounted until then.
  const [kasflowWanted, setKasflowWanted] = useState(false);

  const [injections, setInjections] = useState({ KasWare: false, OKX: false });
  const [pollingActive, setPollingActive] = useState(true);

  useEffect(() => {
    let attempts = 0;
    const MAX_ATTEMPTS = 25;
    const interval = setInterval(() => {
      attempts++;
      const kaswareDetected = detectWallet('KasWare');
      const okxDetected = detectWallet('OKX');
      setInjections(prev => {
        if (prev.KasWare === kaswareDetected && prev.OKX === okxDetected) return prev;
        return { KasWare: kaswareDetected, OKX: okxDetected };
      });
      if (attempts >= MAX_ATTEMPTS) {
        setPollingActive(false);
        clearInterval(interval);
      }
    }, 200);
    return () => clearInterval(interval);
  }, []);

  const [activeWalletId, setActiveWalletId] = useState(null);
  const [activeAddress, setActiveAddress] = useState(null);
  const balanceKickRef = useRef(() => {});
  const [activeBalance, setActiveBalance] = useState(null);
  const [balanceLoading, setBalanceLoading] = useState(false);
  const [activeWalletNetwork, setActiveWalletNetwork] = useState(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState(null);
  // Positive wallet-vs-app network mismatch ({ wallet, app } from classifyNetworkMismatch),
  // or null. Surfaced in WalletButton's account panel and blocks sendPayment.
  const [networkMismatch, setNetworkMismatch] = useState(null);
  const balanceTimerRef = useRef(null);
  const balanceRequest = useRef(0);
  const skipBalanceCacheUntil = useRef(0);
  // Unsubscribe handle for the active provider's account-change events.
  const accountsUnsubRef = useRef(null);
  // Unsubscribe handle for the active provider's network-change events.
  const networkUnsubRef = useRef(null);
  // Live handle to the CURRENT disconnectWallet so the provider event handler (bound once at
  // connect time) never calls a stale closure.
  const disconnectRef = useRef(() => {});
  // connect() updates React state, but the same click then signs. Closures from that render
  // still see the previous address. Keep the live session here so sign paths can use it.
  const connectedSessionRef = useRef({ walletId: null, address: null });
  const approvalRef = useRef(null);
  const connectionRef = useRef(null);
  const subscriptionRef = useRef(null);
  useEffect(() => () => {
    connectionRef.current?.abort();
    connectionRef.current = null;
    balanceRequest.current++;
    subscriptionRef.current = null;
    approvalRef.current?.abort(new Error('Wallet closed.'));
  }, []);
  function rememberSession(walletId, address) {
    const old = connectedSessionRef.current;
    if (walletId !== old.walletId || address !== old.address) {
      balanceRequest.current++;
      setBalanceLoading(false);
      setActiveBalance(null);
      approvalRef.current?.abort(new Error('Wallet account changed. Reconnect and review the transaction again.'));
    }
    connectedSessionRef.current = {
      walletId: walletId || null,
      address: address || null,
    };
  }

  // ── Dev mode state (must be before useEffects that reference it) ──
  const [devMode, setDevMode] = useState(null);
  const [appNetwork, setAppNetwork] = useState(() => getCurrentNetwork());
  const selectedNetwork = useRef(appNetwork);

  // Raw in-browser keys used to be written to localStorage. Delete that legacy record on every
  // load and network transition. New keys live only in this React tree's memory.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      localStorage.removeItem(getLegacyDevStorageKey(appNetwork));
      if (localStorage.getItem('covex_connected_wallet') === '__dev_mode__') clearWalletSession();
    } catch { /* private mode */ }
  }, [appNetwork]);

  // Invalidate immediately, even when two network events are batched into a
  // single React render and the final network equals the original network.
  useEffect(() => onNetworkChange(next => {
    if (selectedNetwork.current === next) return;
    selectedNetwork.current = next;
    balanceRequest.current++;
    connectionRef.current?.abort();
    approvalRef.current?.abort(new Error('Wallet network changed. Reconnect on the correct network.'));
    const { walletId } = connectedSessionRef.current;
    if (walletId === '__dev_mode__') {
      setDevMode(null);
      rememberSession(null, null);
      setActiveWalletId(null);
      setActiveAddress(null);
      setActiveWalletNetwork(null);
      toast.info(describeDevModeCleared(NETWORK_LABELS[next] || next));
    } else if (walletId) {
      disconnectRef.current();
    }
    setAppNetwork(next);
  }), []);

  const walletMeta = useMemo(() => (activeWalletId
    ? (ALL_WALLETS.find(w => w.id === activeWalletId) || (activeWalletId === 'InApp' ? { id: 'InApp', name: 'Your Kaspa wallet', logo: '' } : null))
    : null), [activeWalletId]);

  const getActiveProvider = useCallback(() => {
    if (devMode) return null;
    const walletId = connectedSessionRef.current.walletId || activeWalletId;
    const sessionAddress = connectedSessionRef.current.address || activeAddress;
    if (!walletId) return null;
    const covexTransport = walletId === 'Covex' || walletId === 'CovexWeb';
    // A locked Covex wallet intentionally reports no account, but its transport must remain
    // reachable so a later unlock can restore the view and an explicit Disconnect can revoke.
    if (!sessionAddress && !covexTransport) return null;
    // The mobile in-app wallet has no named global; resolve it through the mobile probe.
    if (walletId === 'InApp') return mobileProviderProbe();
    return getProvider(walletId);
  }, [activeAddress, activeWalletId, devMode]);

  // Resolve the provider for a SPECIFIC wallet from its own known global only. No generic
  // "any installed Kaspa wallet" fallback: that wrongly connected KasWare when you clicked a
  // different wallet. If null, the caller offers install / open-app for THAT wallet, never
  // a different one.
  const resolveProvider = useCallback((wallet) => {
    return wallet.provider ? wallet.provider() : getProvider(wallet.id);
  }, []);

  // Returns true if a balance was actually obtained from the provider, so callers can fall back
  // to the backend endpoint when an extension wallet has no getBalance() support.
  const refreshBalanceForProvider = useCallback(async (provider, current) => {
    if (!provider) return false;
    try {
      const bal = await boundedApproval(() => typeof provider.getBalance === 'function'
        ? provider.getBalance() : provider.request?.({ method: 'getBalance' }),
      8000, 'Balance lookup timed out.');
      if (!current() || (provider.isCovex && provider !== getActiveProvider())) return false;
      const report = walletBalanceReport(bal);
      if (report) { setActiveBalance(report); return true; }
    } catch { /* non-fatal: provider getBalance failed - caller falls back to the backend balance */ }
    return false;
  }, [getActiveProvider]);

  // Read an address's on-chain balance from the backend (sums UTXOs at the node). This is the
  // balance source for dev-mode (mnemonic/hex) wallets (which have no extension provider) and a
  // fallback for extension wallets whose provider does not expose getBalance(). Works for ANY
  // address. Returns sompi (integer); WalletButton divides by 1e8 for KAS display.
  const fetchBackendBalance = useCallback(async (addr, current, fresh) => {
    if (!addr) return;
    try {
      const net = appNetwork || 'mainnet';
      // A manual refresh bypasses the shared response cache. Do not let a
      // following poll replace that result with a pre-refresh snapshot.
      if (fresh) skipBalanceCacheUntil.current = Date.now() + READ_CACHE_MS;
      const init = Date.now() < skipBalanceCacheUntil.current ? { cache: 'no-store' } : {};
      const r = await pacedFetch(apiUrl(`/balance/${encodeURIComponent(addr)}?network=${encodeURIComponent(net)}`), init, { timeoutMs: 12000 });
      const data = r.ok ? await balancePayload(r) : null;
      if (!current()) return;
      const sameAccount = data?.address === addr && data?.network === net;
      setActiveBalance(sameAccount ? walletBalanceReport(data, true) : null);
    } catch {
      if (current()) setActiveBalance(null);
    }
  }, [appNetwork]);

  // Unified balance refresh: extension provider first, backend fallback, dev-mode straight to backend.
  const refreshAnyBalance = useCallback(async (fresh = false) => {
    const matches = () => activeAddress && connectedSessionRef.current.address === activeAddress &&
      connectedSessionRef.current.walletId === activeWalletId && selectedNetwork.current === appNetwork &&
      !subscriptionRef.current?.wrongNetwork;
    if (!matches()) return;
    // Out-of-order provider and backend replies must not overwrite a newer
    // refresh, even if a lock or network switch returns to the same address.
    const request = ++balanceRequest.current;
    const current = () => request === balanceRequest.current && matches();
    setBalanceLoading(true);
    try {
      // Hosted Covex Wallet balance is a public Kaspa read. Asking the wallet
      // window on a timer opens a blank popup and closes it again.
      if (devMode || activeWalletId === 'CovexWeb') {
        await fetchBackendBalance(activeAddress, current, fresh);
      } else {
        const provider = getActiveProvider();
        const sameProvider = activeWalletId !== 'Covex' || provider === subscriptionRef.current?.provider;
        const got = provider && sameProvider ? await refreshBalanceForProvider(provider, current) : false;
        if (!got && current()) await fetchBackendBalance(activeAddress, current, fresh);
      }
    } finally {
      if (current()) setBalanceLoading(false);
    }
  }, [activeAddress, activeWalletId, appNetwork, devMode, fetchBackendBalance, getActiveProvider, refreshBalanceForProvider]);

  // Keep one subscription path for both a fresh connection and the public-address restore that
  // runs after a site reload. The hosted provider is already alive at restore time (constructing
  // it opens no window), so skipping these listeners left a reloaded Covex tab showing an old
  // address after the wallet locked, disconnected, or was replaced in another tab.
  const installProviderSubscriptions = useCallback((provider) => {
    // An event queued by an old subscription can arrive even after unsubscribe.
    const subscription = { provider, networkChanged: false, accountChanged: false };
    subscriptionRef.current = subscription;
    if (accountsUnsubRef.current) accountsUnsubRef.current();
    accountsUnsubRef.current = subscribeAccountsChanged(provider, (accounts) => {
      if (subscriptionRef.current !== subscription) return;
      const list = currentProviderAccounts(Array.isArray(accounts) ? accounts : [accounts]);
      if (list.length === 0) {
        subscription.accountChanged = true;
        if (provider?.isCovex === true || provider?.isCovexHosted === true) {
          setActiveBalance(null);
          rememberSession(connectedSessionRef.current.walletId, null);
          setActiveAddress(null);
          return;
        }
        disconnectRef.current();
        return;
      }
      const next = list[0];
      // The wallet repeats the same account after a reconnect or an unlock. Clearing the
      // balance then left the header blank until the next 15 second poll, because the
      // address did not change and so the poll effect did not run again.
      const same = connectedSessionRef.current.address === next;
      if (!same) {
        subscription.accountChanged = true;
        setActiveBalance(null);
      }
      rememberSession(connectedSessionRef.current.walletId, next);
      setActiveAddress(next); // balance poll effect refreshes immediately on address change
      // This is a no-op until the matching account is rendered. It also
      // covers A → B → A within a single batched render.
      balanceKickRef.current();
    });

    if (networkUnsubRef.current) networkUnsubRef.current();
    networkUnsubRef.current = subscribeNetworkChanged(provider, (nextNet) => {
      if (subscriptionRef.current !== subscription) return;
      subscription.networkChanged = true;
      const value = canonicalNetworkId(nextNet);
      const network = selectedNetwork.current;
      subscription.wrongNetwork = !value || value !== canonicalNetworkId(network);
      balanceRequest.current++;
      setBalanceLoading(false);
      setActiveBalance(null);
      if (subscription.wrongNetwork) {
        approvalRef.current?.abort(new Error('Wallet network changed. Reconnect on the correct network.'));
      }
      setActiveWalletNetwork(value || null);
      setNetworkMismatch(classifyNetworkMismatch(value, network));
      if (!subscription.wrongNetwork) balanceKickRef.current();
    });
    return subscription;
  }, []);

  // Drive a provider through every account-request shape so the extension popup auto-opens and
  // returns the connected address in ONE click. Resolves the shared connect-result contract
  // ({ success, address } | { success: false, cancelled, error }) and NEVER throws: a decline,
  // a hung wallet (provider-specific bounded timeout), or an empty account list all
  // become a readable result the caller surfaces (no silent dead-end, no crashed caller).
  const connectViaProvider = useCallback(async (walletId, walletName, provider, signal) => {
    const result = await connectProviderForUser(provider, walletName, { signal });
    const stale = { success: false, cancelled: true, stale: true, error: 'Wallet session changed.' };
    if (signal.aborted) return stale;
    if (!result.success) return { ...result, provider, walletId };
    const replaced = () => (walletId === 'Covex' || walletId === 'CovexWeb') && provider !== getProvider(walletId);
    const changed = { success: false, error: 'Wallet connection changed. Select your wallet again.' };
    if (replaced()) return changed;

    setDevMode(null);
    if (connectedSessionRef.current.address !== result.address) setActiveBalance(null);
    rememberSession(walletId, result.address);
    setActiveWalletId(walletId);
    setActiveAddress(result.address);
    // PERSIST THE CHOICE NOW, not on the effect that watches activeWalletId. That effect runs
    // after the render commits, so connecting and then navigating immediately (Connect, then
    // straight into a covenant's Studio - the actual first-run path) could leave the page
    // BEFORE the write landed. The next page then found no remembered wallet, restored nothing,
    // and told a creator who had just connected to connect again. Writing it here makes the
    // choice survive a navigation in the same tick. The effect below still runs and is
    // idempotent, so this is belt and braces rather than a second source of truth.
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem('covex_connected_wallet', walletId);
      touchWalletSession();
    } catch { /* private mode: the session simply does not survive a reload */ }

    // Subscribe immediately. A lock or account switch can happen while an
    // extension is still answering its network query.
    const subscription = installProviderSubscriptions(provider);

    // Read the wallet's own network. An UNREADABLE network stays tolerated (not every provider
    // exposes one), but a readable network that differs from the app network is surfaced as a
    // visible mismatch warning (and blocks sendPayment) instead of being silently swallowed.
    let net = null;
    try {
      net = provider.isCovexHosted ? provider.network : await boundedApproval(() =>
        typeof provider.getNetwork === 'function' ? provider.getNetwork() : provider.request?.({ method: 'getNetwork' }),
      8000, 'Wallet network check timed out.', signal);
    } catch { /* provider network unreadable; mismatch check stays quiet */ }
    if (signal.aborted || subscriptionRef.current !== subscription || subscription.accountChanged ||
        connectedSessionRef.current.address !== result.address || connectedSessionRef.current.walletId !== walletId) {
      return stale;
    }
    if (replaced()) return changed;
    // A provider event supersedes an earlier network read.
    if (!subscription.networkChanged) {
      setActiveWalletNetwork(net || null);
      const mismatch = classifyNetworkMismatch(net, appNetwork);
      subscription.wrongNetwork = !!mismatch;
      if (mismatch) {
        balanceRequest.current++;
        setBalanceLoading(false);
        setActiveBalance(null);
      }
      setNetworkMismatch(mismatch);
    }

    // The address effect refreshes balances. Never open a second hosted tab
    // or hold a successful connection open for an optional balance read.
    if (walletId === 'KasWare') {
      // Wake the lazily-loaded kasflow machinery. The mirror-connect effect
      // below performs the best-effort kf.connect('kasware') once the module
      // is live - immediately on later connects, or as soon as the chunk
      // arrives on the first one.
      setKasflowWanted(true);
    }
    return { ...result, provider, walletId };
  }, [appNetwork, installProviderSubscriptions]);

  // ── ONE unified connect entry ──
  // (a) this wallet's own provider detected -> requestAccounts, one-click connect;
  // (b) payments-only wallet (Kaspium) -> the honest payments explainer, never a fake connect
  // and never a store bounce (its kaspa: links live on the payment surfaces);
  // (c) not detected + mobile -> the honest per-wallet hint from the verified fact table
  //     (lib/mobileWallet.js). No wallet in the roster has a VERIFIED mobile deep link, so no
  //     deep link is ever rendered or navigated;
  // (d) not detected + desktop -> install link for THIS wallet.
  // Strictly per-wallet: clicking a wallet never connects a different installed one, and
  // never bounces straight to download on first tap.
  // CONTRACT: resolves { success, address? | error?, cancelled?, paymentsOnly? } and NEVER
  // rejects. Every failure also sets the shared `error` state, so callers may branch on the
  // result or just let the drawer/modal render the message - no try/catch required anywhere.
  const connectWallet = useCallback((walletId) => connectOnce(connectionRef, async ({ signal, acknowledge }) => {
    if (approvalRef.current) {
      return { success: false, busy: true, cancelled: true, error: 'Complete or cancel the current wallet review first.' };
    }
    const hostedTarget = ALL_WALLETS.find((w) => w.id === walletId);
    let hostedOpenAttempted = false;
    let hostedOpened = !hostedTarget?.hosted;
    // Action-triggered legal gate (lib/legalGate.js): connecting a wallet is the
    // first transactional act, so the one-time acknowledgment is required here. The hosted
    // wallet is opened by the accepting click itself on first use, preserving browser activation
    // instead of sending a phone user to an empty wallet tab before consent appears behind it.
    const accepted = await acknowledge(async live => await requireAcceptance({
      onAcceptGesture: () => {
        if (!live() || !hostedTarget?.hosted) return true;
        hostedOpenAttempted = true;
        hostedOpened = prepareHostedWallet(hostedTarget, { purpose: 'connect' });
        return hostedOpened;
      },
    }));
    if (signal.aborted) return { success: false, cancelled: true, stale: true };
    if (!accepted) {
      if (hostedOpenAttempted && !hostedOpened) {
        const blocked = 'Your browser blocked the Covex Wallet window. Allow pop-ups for covex.studio, then click Connect again.';
        setError(blocked);
        return { success: false, error: blocked };
      }
      // Closing the acknowledgement is intentional. Keep the page available for browsing.
      setError(null);
      return { success: false, cancelled: true, error: 'Acknowledgment declined' };
    }
    // InApp is never offered. Keep the ALL_WALLETS fallback for named roster ids only.
    const wallet = walletsForDevice().find(w => w.id === walletId) || ALL_WALLETS.find(w => w.id === walletId);
    if (!wallet) {
      setError('Unknown wallet');
      return { success: false, error: 'Unknown wallet' };
    }
    if (wallet.pausedFromPicker) {
      const paused = 'Covenant steps on Covex are signed in Covex Wallet. Tap Connect to open it. You can still pay a plain KAS amount from any Kaspa wallet.';
      setError(paused);
      return { success: false, error: paused };
    }

    setError(null);

    // (0) Visible-but-unusable entry: refuse with the SAME reason the row shows.
    // The picker already renders these rows non-interactive, so reaching here
    // means something bypassed the UI; failing closed with the honest reason
    // beats falling through to the install/deep-link branches, which would send
    // a phone visitor to a page that cannot help them.
    const disabledReason = walletDisabledReason(walletId);
    if (disabledReason) {
      setError(disabledReason);
      return { success: false, disabled: true, error: disabledReason };
    }

    // (a) This wallet's own provider present -> one-click connect.
    const provider = resolveProvider(wallet);
    if (provider) {
      const result = await connectViaProvider(walletId, wallet.name, provider, signal);
      if (!signal.aborted && !result.success && !result.stale) {
        if (!result.cancelled) setError(result.error);
        subscriptionRef.current = null;
        accountsUnsubRef.current?.();
        networkUnsubRef.current?.();
        accountsUnsubRef.current = networkUnsubRef.current = null;
        rememberSession(null, null);
        clearWalletSession();
        setActiveWalletId(null);
        setActiveAddress(null);
        setActiveBalance(null);
        setActiveWalletNetwork(null);
        setNetworkMismatch(null);
      }
      return result;
    }

    // (b) Payments-only wallet (Kaspium): there is nothing to connect, by design. Surface the
    // honest explainer (its verified capability is opening kaspa: payment links + QR codes on
    // the payment surfaces) instead of a fake connect or a dead universal link.
    if (wallet.paymentsOnly) {
      const action = mobileConnectAction(wallet.id);
      const msg = (action.kind === 'kaspaUri' && action.note)
        ? action.note
        : `${wallet.name} is payments-only: it can fund or pay an address via kaspa: links and QR codes, but it cannot connect or sign covenants.`;
      setError(msg);
      return { success: false, paymentsOnly: true, error: msg };
    }

    // No provider injected.
    if (isMobile()) {
      // (c) Mobile: no roster wallet has a VERIFIED deep link (KasWare has no mobile app,
      // Kastle's in-app browser is "coming soon", OKX's dApp deep link is undocumented), so
      // the honest action is the per-wallet hint from the verified fact table, never a
      // fabricated link and never a desktop-store bounce that dead-ends on a phone.
      const action = mobileConnectAction(wallet.id);
      const msg = (action.kind === 'hint' && action.message)
        ? action.message
        : `${wallet.name} is not available here. Covenant steps are signed in Covex Wallet. Tap Connect to open it.`;
      setError(msg);
      return { success: false, error: msg };
    }

    // (d) Desktop, this wallet's own provider not found -> install link.
    const msg = `${wallet.name} is not installed. Opening its install page - then return and tap Connect.`;
    setError(msg);
    window.open(wallet.url, '_blank');
    return { success: false, error: msg };
  }, { pending: setConnecting, report: setError }), [resolveProvider, connectViaProvider]);

  // Auto-restore runs once on mount. Keep it pointed at the latest connect routine without
  // making network-driven callback changes re-run the mount-only restoration effect.
  const connectWalletRef = useRef(connectWallet);
  useEffect(() => {
    connectWalletRef.current = connectWallet;
  }, [connectWallet]);

  // ── In-browser key connect. The raw key remains memory-only for this page lifetime. ──
  // RETURNS true only when a key is really live. Both refusals below already set an honest
  // error, but a caller that awaited this had no way to tell them from success, so a UI that
  // closes itself on "done" would report a connection that did not happen. The boolean is what
  // lets a caller close only on the true case (InBrowserKeyPanel, GenerateWalletSection).
  const connectDevMode = useCallback((devState) => connectOnce(connectionRef, async ({ signal, acknowledge }) => {
    // Same action-triggered legal gate as connectWallet: the in-browser raw-key
    // wallet is a custody decision. Callers that ignore the returned promise
    // still get fail-closed behavior (nothing connects on decline).
    if (!(await acknowledge(async () => await requireAcceptance()))) {
      setError('Using the in-browser wallet needs the one-time acknowledgment of how Covex works.');
      return false;
    }
    if (signal.aborted) return false;
    const isMain = appNetwork === 'mainnet' || appNetwork === 'mainnet-1';
    // Hardcoded dev wallets (which carry neither their own phrase nor hex) stay blocked on
    // mainnet. A wallet the user GENERATED or imported here carries its own phrase/hexKey and
    // is their own real wallet, allowed on mainnet. Its private key is held only in this page's
    // memory and is never transmitted (sendPayment refuses every custodial path, all networks).
    if (isMain && !devState?.phrase && !devState?.hexKey) {
      setError('Hardcoded dev wallets are disabled on Kaspa. Use Covex Wallet.');
      return false;
    }
    subscriptionRef.current = null;
    accountsUnsubRef.current?.();
    networkUnsubRef.current?.();
    accountsUnsubRef.current = networkUnsubRef.current = null;
    setDevMode(devState);
    rememberSession('__dev_mode__', devState.address);
    setActiveWalletId('__dev_mode__');
    setActiveAddress(devState.address);
    setActiveWalletNetwork(appNetwork);
    setActiveBalance(null);
    setError(null);
    try {
      localStorage.removeItem(getLegacyDevStorageKey(appNetwork));
      if (localStorage.getItem('covex_connected_wallet') === '__dev_mode__') clearWalletSession();
    } catch { /* private mode */ }
    return true;
  }, { pending: setConnecting, report: setError }).then(result => result === true), [appNetwork]);

  const connectFast = useCallback(async () => {
    const detected = walletsForDevice().filter((w) => w.detect && w.detect() && !w.paymentsOnly);
    let savedId = null;
    try { savedId = localStorage.getItem('covex_connected_wallet'); } catch { /* private browsing */ }
    const saved = detected.find((w) => w.id === savedId);
    const inPage = typeof window !== 'undefined' && mobileCovexBridge(window) ? detected.find(w => w.id === 'Covex') : null;
    const pick = saved || inPage || (detected.length === 1 ? detected[0] : null);
    if (!pick) {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer'));
      }
      return { success: false, error: 'Pick a Kaspa wallet to connect.' };
    }
    return connectWallet(pick.id);
  }, [connectWallet]);

  const disconnectWallet = useCallback(async () => {
    connectionRef.current?.abort();
    subscriptionRef.current = null;
    const activeProvider = getActiveProvider();
    const needsCovexRevokeAck = !devMode
      && (activeWalletId === 'Covex' || activeWalletId === 'CovexWeb');
    if (devMode) {
      setDevMode(null);
      try { localStorage.removeItem(getLegacyDevStorageKey(appNetwork)); } catch { /* private mode */ }
    }
    clearWalletSession();
    // 2026-11-23 v4: disconnect always completes here, at once.
    // On a phone the hosted wallet opens in another tab and its revoke reply often never
    // comes back, which left the menu on "Disconnecting..." forever. This site now forgets
    // the account immediately and asks the wallet to revoke in the background, with a
    // time limit. Revoke is still requested from every wallet; only the UI no longer waits.
    const revokeOutcome = revokeWithin(activeProvider, 4000, { needsAck: needsCovexRevokeAck });
    revokeOutcome.then((outcome) => {
      if (!outcome.ok && needsCovexRevokeAck) {
        toast.info('Disconnected from Covex. Covex Wallet did not answer in time, so it may still list Covex until you open it again.', { title: 'Disconnected' });
      }
    });

    // Tear down subscriptions and the site session now, whatever the wallet answers.
    if (accountsUnsubRef.current) {
      accountsUnsubRef.current();
      accountsUnsubRef.current = null;
    }
    if (networkUnsubRef.current) {
      networkUnsubRef.current();
      networkUnsubRef.current = null;
    }
    try { kf.disconnect(); } catch { /* non-fatal: kf session already closed */ }

    rememberSession(null, null);
    setActiveWalletId(null);
    setActiveAddress(null);
    setActiveBalance(null);
    setActiveWalletNetwork(null);
    setNetworkMismatch(null);
    setError(null);
    return { success: true };
  }, [activeWalletId, appNetwork, devMode, getActiveProvider, kf]);

  // Keep the ref used by the accountsChanged handler pointing at the CURRENT disconnect.
  useEffect(() => { disconnectRef.current = disconnectWallet; }, [disconnectWallet]);

  // Unsubscribe from provider account + network events on unmount.
  useEffect(() => () => {
    if (accountsUnsubRef.current) accountsUnsubRef.current();
    if (networkUnsubRef.current) networkUnsubRef.current();
  }, []);

  // Live balance polling. Extension wallets report via their provider (backend fallback if the
  // provider has no getBalance); dev-mode wallets read straight from the backend. Refreshes
  // immediately on connect, then every 15s.
  useEffect(() => { balanceKickRef.current = () => { refreshAnyBalance(); }; }, [refreshAnyBalance]);
  useEffect(() => {
    if (balanceTimerRef.current) clearInterval(balanceTimerRef.current);
    if (!activeAddress) return;
    let initialRequest;
    const first = setTimeout(() => {
      refreshAnyBalance();
      initialRequest = balanceRequest.current;
    }, 0);
    // Retry a busy connection once. Never supersede a newer explicit read.
    const retry = setTimeout(() => {
      if (balanceRequest.current === initialRequest) refreshAnyBalance();
    }, 4000);
    balanceTimerRef.current = setInterval(() => { refreshAnyBalance(); }, 15000);
    return () => {
      clearTimeout(first);
      clearTimeout(retry);
      if (balanceTimerRef.current) clearInterval(balanceTimerRef.current);
    };
  }, [activeAddress, refreshAnyBalance]);

  // Auto-connect extensions or restore the public hosted-wallet address. An in-browser raw key
  // never restores after reload; remove records left by older builds before reading a choice.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const initialNet = getCurrentNetwork();
    try {
      localStorage.removeItem(getLegacyDevStorageKey(initialNet));
      if (localStorage.getItem('covex_connected_wallet') === '__dev_mode__') clearWalletSession();
    } catch { /* private mode */ }
    // Only auto-restore a wallet the user CONNECTED before (covex_connected_wallet). The old
    // "find ANY detected wallet" fallback would silently connect whatever extension happened to be
    // installed - which can be on a different network than the app and whose getNetwork we have not
    // yet reconciled, an unexpected-wallet / fund-misdirection footgun. With no stored choice we now
    // leave the app disconnected until the user picks a wallet explicitly.
    let saved = null;
    try { saved = typeof localStorage !== 'undefined' ? localStorage.getItem('covex_connected_wallet') : null; } catch { saved = null; }
    // The remembered choice EXPIRES (owner directive: stay connected for a long
    // stretch, and let the user end it themselves). A stored id with no clock
    // reconnected forever on a shared or borrowed machine; a short one made people
    // re-approve a popup all day. The remembered choice uses the shared
    // WALLET_SESSION_MAX_AGE_MS limit and is refreshed during active use.
    // Only the REMEMBERED CHOICE expires. Nothing here can move funds: the wallet
    // extension holds its own lock and every spend still needs its approval, so
    // this is about not silently re-attaching, not about custody.
    if (saved && !isWalletSessionFresh() ) {
      clearWalletSession();
    } else if (saved) {
      if (saved === 'InApp') {
        clearWalletSession();
        return;
      }
      const entry = ALL_WALLETS.find((w) => w.id === saved);
      if (entry && entry.hosted) {
        // A HOSTED wallet is restored, never reconnected. connectWallet() opens the wallet
        // window, and this runs on mount, where there is no user gesture - so the browser would
        // block that window and the user would be met by a pop-up error on a page they only
        // reloaded. The address it remembers is public and is enough to show who is connected
        // and to read a balance; the window is opened again by the next thing that needs it,
        // from a real click.
        const remembered = rememberedHostedAddress();
        if (remembered) {
          const provider = getProvider(saved);
          if (!provider) {
            clearWalletSession();
            return;
          }
          const subscription = installProviderSubscriptions(provider);
          rememberSession(saved, remembered);
          // A lock, disconnect, or newer restore wins over the remembered address.
          queueMicrotask(() => {
            if (subscriptionRef.current !== subscription || connectedSessionRef.current.walletId !== saved) return;
            setActiveWalletId(saved);
            if (!subscription.accountChanged) setActiveAddress(remembered);
          });
        }
      } else if (entry && entry.pausedFromPicker) {
        clearWalletSession();
      } else if (entry && entry.detect()) {
        connectWalletRef.current(saved).catch(() => {});
      }
    }
    // A network change disconnects the session and requires an explicit new choice.
  }, [installProviderSubscriptions]);

  useEffect(() => {
    if (activeWalletId === '__dev_mode__') {
      try {
        localStorage.removeItem(getLegacyDevStorageKey(appNetwork));
        if (localStorage.getItem('covex_connected_wallet') === '__dev_mode__') clearWalletSession();
      } catch { /* private mode */ }
    } else if (activeWalletId) {
      try {
        localStorage.setItem('covex_connected_wallet', activeWalletId);
        touchWalletSession();
      } catch { /* private mode: keep the connection in this tab only */ }
    } else if (!connectionRef.current && !connectedSessionRef.current.walletId) {
      clearWalletSession();
    }
  }, [activeWalletId, appNetwork]);

  // Keep the session alive while the tab is genuinely in use, so a full working
  // day never expires mid-task, while an abandoned tab still ages out.
  useEffect(() => {
    if (!activeWalletId || activeWalletId === '__dev_mode__') return undefined;
    const touch = () => touchWalletSession();
    const id = setInterval(touch, WALLET_SESSION_TOUCH_MS);
    window.addEventListener('focus', touch);
    return () => { clearInterval(id); window.removeEventListener('focus', touch); };
  }, [activeWalletId]);

  // Best-effort kasflow mirror connect, decoupled from connectViaProvider so it
  // works in BOTH orders: on the first-ever KasWare connect the 15.5MB chunk is
  // still downloading (kf is the stub), and this fires when the live kf lands;
  // on later connects kf is already live and this fires on the wallet change.
  // Mirrors the old inline `try { await kf.connect('kasware') } catch {}`.
  useEffect(() => {
    if (kf === KF_STUB || kf.connected) return;
    if (activeWalletId !== 'KasWare' || devMode) return;
    (async () => {
      try { await kf.connect('kasware'); } catch { /* kasflow mirror is best-effort */ }
    })();
  }, [kf, activeWalletId, devMode]);

  const buildUri = useCallback((recipient, amountKas, meta = {}) => {
    // Single kaspa: URI builder for the whole app: delegate to lib/mobileWallet.js
    // buildKaspaUri (the validated mainnet dialect Kaspium parses) instead of keeping a second
    // hand-rolled string here. MAINNET ONLY: the legacy
    // kaspatest: branch for non-mainnet app networks is gone - the app network is always
    // mainnet and a payment URI for any other network is a promise this app cannot keep.
    const message = meta.memo || meta.message;
    let uri;
    try {
      uri = buildKaspaUri({ address: recipient, amountKas, message });
    } catch {
      try {
        // A zero/blank/unparseable amount (e.g. a covenant deposit URI built before the user
        // typed an amount) is not fatal: rebuild without it so the wallet asks for the amount.
        uri = buildKaspaUri({ address: recipient, message });
      } catch {
        // Unbuildable address: no URI is more honest than a misleading kaspa: link.
        return null;
      }
    }
    // Covex-specific extension param (covenant deposit URIs carry the script hash for
    // context). Appended after the validated core so buildKaspaUri stays the single dialect.
    if (meta.scriptHash) {
      uri += `${uri.includes('?') ? '&' : '?'}scriptHash=${encodeURIComponent(meta.scriptHash)}`;
    }
    return uri;
  }, []);

  const devSignMessage = useCallback(async (message) => {
    if (!devMode) throw new Error('Dev mode not active');
    const wasm = await loadKaspaWasm();
    return signMessageWithWasm(wasm, devMode.privateKeyHex, message);
  }, [devMode]);

  // FAIL-CLOSED network guard, run at SIGN TIME. ensureWalletNetwork above only ATTEMPTS a switch
  // (and silently no-ops on a wallet without switchNetwork, e.g. Kastle, or if the user declines).
  // canSignCovenant / covenantSignCapability gate on appNetwork ALONE and never re-read the wallet's
  // live network, so a wallet still pointed at the wrong chain would otherwise sign and MISDIRECT
  // funds. Here we re-read the wallet's getNetwork() and compare it to the network the app is on; on
  // any mismatch we throw a clear error BEFORE the wallet is asked to sign. If the wallet does not
  // expose getNetwork at all we cannot verify, so (matching the prior best-effort posture) we let the
  // signer's own validation be the guard rather than blocking a sign we cannot prove is wrong.
  const assertWalletOnAppNetwork = useCallback(async (provider, family, signal) => {
    const expected =
      family === 'kasware' ? COVEX_TO_KASWARE_NETWORK[appNetwork]
      : family === 'kastle' ? COVEX_TO_KASTLE_NETWORK[appNetwork]
      : null;
    if (!expected) throw new Error('Unsupported signing network. Reconnect on the active Kaspa network.');
    let live = null;
    try {
      if (typeof provider.getNetwork === 'function') live = await provider.getNetwork();
      else if (typeof provider.request === 'function') live = await provider.request({ method: 'getNetwork' });
    } catch { /* cannot read; fall through to "unverifiable" below */ }
    if (live == null && (provider.isCovex || provider.isCovexHosted)) throw new Error('Could not verify the Covex Wallet network. Reconnect and retry.');
    if (live == null) return; // wallet does not report its network: leave it to the signer.
    // COMPARE CANONICAL IDS, NOT SPELLINGS. Wallets write the same network many ways
    // ('kaspa_mainnet', 'mainnet', 'mainnet-1'), and this guard used a strict !== against the
    // one spelling COVEX_TO_KASWARE_NETWORK happens to send. That made the check a test of
    // vocabulary rather than of network: a wallet correctly on mainnet that simply calls it
    // 'mainnet' was refused with a message telling the user to switch to the network they were
    // already on. Covex Wallet is exactly such a wallet, so every covenant signature through it
    // was refused. canonicalNetworkId is the same normalizer the connect-time mismatch banner
    // uses, so both surfaces now agree on what counts as a mismatch.
    //
    // This does NOT weaken the guard: a real testnet-vs-mainnet difference still normalizes to
    // two different ids and still throws. Only spelling stopped mattering. An id the normalizer
    // cannot read at all normalizes to null, which is a genuine mismatch against a known
    // expectation and is still refused, so an unreadable answer fails closed, not open.
    const liveId = canonicalNetworkId(live);
    const expectedId = canonicalNetworkId(expected);
    if (liveId !== expectedId) {
      const appLabel = NETWORK_LABELS[appNetwork] || appNetwork;
      throw new Error(
        `Your wallet is on "${live}" but Covex is on ${appLabel} (${expected}). ` +
        `Switch your wallet to ${appLabel} before signing so funds are not sent to the wrong network.`
      );
    }
    // A resumed extension can silently lose its grant, or change accounts
    // while the page is frozen. A silent read must never request permission.
    // The hosted wallet performs its own account check on the consent card.
    if (provider.isCovex && !provider.isCovexHosted && typeof provider.getAccounts === 'function') {
      signal?.throwIfAborted();
      const account = await peekProviderAccounts(provider, { signal });
      if (!account || account !== connectedSessionRef.current.address) {
        throw new Error('Wallet account changed or locked. Reconnect and review again.');
      }
    }
  }, [appNetwork]);

  // A browser provider can be replaced without an accountsChanged event.
  // Never send the review to a different object, even under the same name.
  const requireSession = useCallback(provider => {
    const { address, walletId } = connectedSessionRef.current;
    const subscription = subscriptionRef.current;
    if (!address || !walletId || (activeAddress && address !== activeAddress) ||
        (activeWalletId && activeWalletId !== walletId)) {
      throw new Error('Wallet account changed. Reconnect and review the transaction again.');
    }
    requireProviderIdentity(walletId, provider);
    if (connectionRef.current || subscription?.provider !== provider || getActiveProvider() !== provider) {
      throw Object.assign(new Error('Wallet connection changed. Reconnect and review again.'), { name: 'AbortError' });
    }
    if (subscription.wrongNetwork) throw new Error('Wallet network changed. Reconnect on the correct network.');
  }, [getActiveProvider, activeWalletId, activeAddress]);

  const pay = useCallback((provider, submit) => boundedPayment(approvalRef, signal => {
    if (provider?.isCovex || provider?.isCovexHosted) return assertWalletOnAppNetwork(provider, 'kasware', signal);
  }, submit, 180000, provider ? () => requireSession(provider) : undefined), [assertWalletOnAppNetwork, requireSession]);

  const sendPayment = useCallback(async (recipient, amountKas, meta = {}) => {
    if (devMode && activeAddress) {
      // TRUSTLESS GUARANTEE: a generated/imported wallet's private key NEVER leaves this browser.
      // Covex never transmits it. Covenant deploy/spend uses the non-custodial prepare/submit
      // flow (the key signs locally in the browser); for tier payments, connect a wallet extension.
      return { success: false, error: 'This wallet never sends its key off your device. Deploy covenants non-custodially (your key signs locally) or use a wallet extension for tier payments.' };
    }
    // HONESTY GATE: when the wallet's own reported network differs from the app network,
    // refuse to send instead of letting a wrong-network transaction leave the wallet.
    if (networkMismatch) {
      return { success: false, error: networkMismatchMessage(networkMismatch), networkMismatch: true };
    }
    let provider = getActiveProvider();
    let providerWalletId = connectedSessionRef.current.walletId || activeWalletId;
    const initialPaymentTransport = paymentTransportFor({
      activeWalletId,
      provider,
      connectorConnected: !!kf.connected,
    });
    if (initialPaymentTransport === 'missing-provider') {
      return {
        success: false,
        error: 'The selected wallet provider is unavailable. Reconnect that wallet before sending.',
        method: 'extension',
      };
    }
    if (initialPaymentTransport === 'connect') {
      const joined = await connectFast();
      if (joined?.success) {
        provider = joined.provider || (joined.walletId ? getProvider(joined.walletId) : null) || getActiveProvider();
        providerWalletId = joined.walletId || null;
      }
    }
    // Once a direct provider receives a send request, any rejection is final for this attempt.
    // Falling through to the connector could submit the same payment twice, especially when
    // the first provider reports UNKNOWN after signing or broadcast began.
    if (provider) {
      try {
        // The amount is converted into THIS wallet's own sendKaspa dialect and the result is
        // normalized back into a real transaction id (lib/walletSendAdapters.js, every rule
        // cited to the wallet's own source). Two money bugs this replaces:
        //   - a BigInt was handed to sendKaspa. KasWare JSON.stringify()s every request (BigInt
        //     throws) and Kastle zod-parses sompi as a number (BigInt throws), so EVERY
        //     connected-wallet payment failed before the popup ever opened.
        //   - KasWare returns a serialized transaction, not a txid, so the "txid" we surfaced
        //     was a JSON blob and the explorer link built from it could never resolve.
        const amountSompi = paymentSompi(amountKas);
        const { txid } = await pay(provider, signal => sendWithProvider(
          provider, providerWalletId, recipient, amountSompi,
          { note: meta.note, signal, payer: connectedSessionRef.current.address },
        ));
        // Covex Wallet requires a receipt. A separate wallet may resolve
        // without one. Never fall through to a second payment transport.
        refreshAnyBalance(); // immediate refresh; don't leave the balance stale for the 15s poll
        return {
          success: true,
          method: 'extension',
          txid: txid || null,
          // Honest flag for the UI: the payment went through but this wallet did not report an
          // id we can turn into an explorer link.
          txidUnavailable: !txid,
        };
      } catch (e) {
        const recoveryTxid = extractTxId(e?.txid) || null;
        return {
          success: false,
          error: humanizeExtensionError(e),
          method: 'extension',
          ...(e?.outcomeUnknown === true ? { outcomeUnknown: true } : {}),
          ...(e?.signatureOutcomeUnknown === true ? { signatureOutcomeUnknown: true } : {}),
          ...(e?.acceptedReceipt === true ? { acceptedReceipt: true } : {}),
          ...(e?.noteUnsupported === true ? { noteUnsupported: true } : {}),
          ...(recoveryTxid ? { txid: recoveryTxid } : {}),
        };
      }
    }
    if (meta.note) {
      // A payment note needs Covex Wallet. Never fall back to a send without it.
      return {
        success: false,
        error: 'Connect Covex Wallet to pay with a note, or pay the exact amount shown below from any wallet.',
        noteUnsupported: true,
        method: 'extension',
      };
    }
    if (initialPaymentTransport === 'connector' && kf.address) {
      try {
        const amountSompi = paymentSompi(amountKas);
        const result = await pay(null, () => kf.sendTransaction({ to: recipient, amount: amountSompi }));
        refreshAnyBalance(); // immediate refresh; don't leave the balance stale for the 15s poll
        const kfTxid = extractTxId(result && (result.txId ?? result)) || null;
        return { success: true, method: 'kasflow', txid: kfTxid, txidUnavailable: !kfTxid };
      } catch (e) {
        return { success: false, error: humanizeExtensionError(e), method: 'kasflow', outcomeUnknown: !!e?.outcomeUnknown };
      }
    }
    // No wallet available to sign (no dev mode, no extension, no kasflow connection). Do NOT
    // open a dead protocol tab: a kaspa: URI has no handler in normal browsers, so window.open
    // just renders a blank page. Return the payable URI (null if unbuildable) PLUS the raw
    // address + amount, so the caller can render a scannable QR / kaspa: link / copy-address
    // fallback instead of a broken redirect or a bare "failed".
    const uri = buildUri(recipient, amountKas, meta);
    return {
      success: false,
      error: 'No wallet connected to sign this transaction.',
      uri,
      address: recipient,
      amountKas,
      needsWallet: true,
      method: 'uri',
    };
  }, [activeAddress, activeWalletId, devMode, kf, buildUri, networkMismatch, connectFast, getActiveProvider, refreshAnyBalance, pay]);

  const approve = useCallback((provider, task, signal, checkInputs) => {
    const cancel = () => {
      if (provider.isCovexHosted) getHostedWalletConnection()?.cancelSigning?.();
    };
    return withWalletApproval(approvalRef, (current, requireCurrent) =>
      task(current, connectedSessionRef.current.address, requireCurrent),
    {
      signal, cancel,
      validate: () => {
        requireSession(provider);
        checkInputs?.(connectedSessionRef.current.address);
      },
    });
  }, [requireSession]);

  const signMessage = useCallback(async (message, options = null, signal) => {
    // Wallet stream G10: options { hash, scheme, encoding } sign a message a covenant checks on
    // chain (checkMsgSig). Only Covex Wallet knows them; every other wallet signs the plain way.
    const special = options && typeof options === 'object' && ((options.hash && options.hash !== 'personal') || (options.scheme && options.scheme !== 'schnorr') || (options.encoding && options.encoding !== 'text'));
    if (devMode && activeAddress && !special) {
      return await devSignMessage(message);
    }
    const provider = getActiveProvider();
    if (!provider || !connectedSessionRef.current.address) throw new Error('No wallet connected');
    const review = special ? { ...options } : null;
    return approve(provider, async (current, _address, requireCurrent) => {
      if (provider.isCovex || provider.isCovexHosted) {
        await boundedApproval(() => assertWalletOnAppNetwork(provider, 'kasware', current),
          12000, 'Wallet network check timed out. Reconnect and retry.', current);
        requireCurrent();
      }
      if (special) {
        if (!provider.isCovex || typeof provider.signMessage !== 'function') throw new Error('This kind of message signature needs Covex Wallet.');
        return walletReviewRequest(current, () => provider.signMessage(message, review));
      }
      if (typeof provider.signMessage === 'function') {
        return walletReviewRequest(current, () => provider.signMessage(message));
      }
      if (typeof provider.request === 'function') return provider.request({ method: 'signMessage', params: { message } });
      throw new Error('signMessage not available on this wallet');
    }, signal);
  }, [activeAddress, devMode, devSignMessage, getActiveProvider, approve, assertWalletOnAppNetwork]);

  // Claim proofs and other covenant ownership proofs: Covex Wallet only.
  const signClaimMessage = useCallback(async (message, options = null, signal) => {
    const walletId = connectedSessionRef.current.walletId || activeWalletId;
    if (!devMode && !isCovenantWallet(walletId)) throw new Error(COVENANT_WALLET_ONLY);
    return signMessage(message, options, signal);
  }, [activeWalletId, devMode, signMessage]);

  /**
   * Show the hosted wallet from the user's action before requesting a signature.
   *
   * Production uses a named top-level window or mobile tab. Showing it before the Studio
   * fetches its ownership challenge preserves the click activation needed to open it and
   * keeps the independent approval surface available throughout the asynchronous save path.
   *
   * A no-op returning true for every non-hosted wallet, so callers need no special-casing.
   *
   * @returns {boolean} false only when the hosted wallet could not be shown
   */
  const prepareWalletWindow = useCallback(() => {
    if (devMode) return true;
    const w = ALL_WALLETS.find((x) => x.id === (connectedSessionRef.current.walletId || activeWalletId));
    if (!w || !w.hosted) return true;
    return prepareHostedWallet(w);
  }, [activeWalletId, devMode]);

  const signalWalletBusy = useCallback(() => {
    if (devMode || (connectedSessionRef.current.walletId || activeWalletId) !== 'CovexWeb') return;
    const connection = getHostedWalletConnection();
    if (connection && typeof connection.signalBusy === 'function') connection.signalBusy();
  }, [devMode, activeWalletId]);

  const clearWalletBusy = useCallback(() => {
    const connection = getHostedWalletConnection();
    if (connection && typeof connection.clearBusy === 'function') connection.clearBusy();
  }, []);

  // True when the connected wallet is the hosted Covex Wallet and its approval
  // window is not already open. A click inside the covenant frame does not count
  // as a click on this page, so the browser will block the wallet until a button
  // here opens it.
  const hostedWalletNeedsClick = useCallback(() => {
    if (devMode) return false;
    const w = ALL_WALLETS.find((x) => x.id === (connectedSessionRef.current.walletId || activeWalletId));
    if (!w || !w.hosted) return false;
    const connection = getHostedWalletConnection();
    if (connection && typeof connection.isOpen === 'function' && connection.isOpen()) return false;
    return true;
  }, [activeWalletId, devMode]);

  // ── Covenant-signing capability + reason ──
  // Resolve, for the CURRENTLY connected wallet, whether it can sign a covenant deploy/redeem
  // with wallet approval, and (if not) an honest reason. Dev mode is NOT covered here: the dev-key path
  // signs covenants via the in-browser @noble schnorr / verifyAndSignSpend route (EnforcedDeploy
  // keeps that as its own strategy), so canSignCovenant is specifically about a connected wallet
  // provider. Returns { ok, family, reason }.
  const covenantSignCapability = useCallback((walletId = activeWalletId, sessionAddress = activeAddress) => {
    if (devMode) return { ok: false, family: null, reason: 'A generated/imported dev wallet signs covenants with its in-browser key, not a popup.' };
    if (!walletId || !sessionAddress) return { ok: false, family: null, reason: 'No wallet connected.' };
    // Covenant steps are Covex Wallet only. Other wallets may pay a placement or a
    // tier, never sign a covenant deploy, spend or call.
    if (!COVENANT_WALLET_IDS.has(walletId)) return { ok: false, family: null, reason: 'Covenant steps are signed in Covex Wallet. Tap Connect to open it.' };
    const family = COVENANT_SIGNER_FAMILY[walletId];
    if (!family) return { ok: false, family: null, reason: `${walletMeta?.name || activeWalletId} cannot sign covenant steps here. Covenant steps are signed in Covex Wallet. Tap Connect to open it.` };
    // Kastle network support is mainnet-only here, like the app. If Kastle cannot serve it,
    // report it honestly so the gate stays false rather than letting a doomed sign attempt run.
    if (family === 'kastle' && !COVEX_TO_KASTLE_NETWORK[appNetwork]) {
      return { ok: false, family, reason: 'Kastle is paused on Covex. Covenant steps are signed in Covex Wallet.' };
    }
    return { ok: true, family, reason: null };
  }, [devMode, activeWalletId, activeAddress, appNetwork, walletMeta]);

  // Render the state React committed. An action in the same click as a
  // successful connect must instead see the session just established.
  const liveSignCapability = useCallback(() => covenantSignCapability(
    connectedSessionRef.current.walletId || activeWalletId,
    connectedSessionRef.current.address || activeAddress,
  ), [activeAddress, activeWalletId, covenantSignCapability]);
  const canSignCovenant = covenantSignCapability().ok;

  // Best-effort: ask the wallet to switch to the app's network before signing. KasWare exposes
  // switchNetwork(kaspa_*); Kastle switches via its own UI (no programmatic switch here). Never
  // throws on a wallet without switchNetwork; the subsequent getNetwork mismatch (if any) is the
  // real guard. Returns the wallet network string we targeted (or null).
  const ensureWalletNetwork = useCallback(async (provider, family, signal, deadline) => {
    try {
      if (family === 'kasware') {
        const target = COVEX_TO_KASWARE_NETWORK[appNetwork];
        if (target && typeof provider.switchNetwork === 'function') {
          await selectProviderNetwork(provider, target, signal, deadline);
        }
        return target || null;
      }
      if (family === 'kastle') {
        const target = COVEX_TO_KASTLE_NETWORK[appNetwork];
        if (target && typeof provider.switchNetwork === 'function') {
          try { await provider.switchNetwork(target); } catch { /* best-effort; failure is non-fatal here */ }
        }
        return target || null;
      }
    } catch { /* switch is best-effort; the sign step re-validates */ }
    return null;
  }, [appNetwork]);

  // The legacy deploy and spend adapters also await lazy modules and network
  // reads. A suspended page must never open a new prompt after that wait expires.
  const prepareSigner = useCallback(async (provider, family, signal) => {
    const timeoutMs = 12000;
    const deadline = Date.now() + timeoutMs;
    const walletNetworkId = await boundedApproval(() => ensureWalletNetwork(provider, family, signal, deadline),
      timeoutMs, 'Wallet network selection timed out. Reconnect and retry.', signal);
    await boundedApproval(() => assertWalletOnAppNetwork(provider, family, signal),
      12000, 'Wallet network check timed out. Reconnect and retry.', signal);
    const signer = await boundedApproval(() => import('../lib/redeemer/walletSigner.js'),
      18000, 'Could not load the transaction signer. Check your connection.', signal);
    signal.throwIfAborted();
    return { walletNetworkId, signer };
  }, [ensureWalletNetwork, assertWalletOnAppNetwork]);

  // Sign a covenant SPEND (redeem) with the connected wallet. Dispatches by family, rebuilds the
  // exact tx, and FAIL-CLOSED verifies the wallet's signature before returning it. Returns the
  // exact { signatures:[{index, signature_hex}] } shape /submit-signed expects (single-input
  // spend -> index 0). Throws an honest error (steering to the recovery key tool) if the wallet
  // cannot sign this covenant input; the caller never blind-submits.
  //
  // @param {object} plan - the spend_plan from prepare-spend
  // @param {object} opts - { intendedDest, signerXonly }  (networkId derived from appNetwork)
  const signCovenantSpend = useCallback(async (plan, opts = {}) => {
    const cap = liveSignCapability();
    if (!cap.ok) throw new Error(cap.reason || 'This wallet cannot sign covenants.');
    const provider = getActiveProvider();
    if (!provider) throw new Error('Wallet provider unavailable. Reconnect your wallet.');
    return approve(provider, async (signal, _address, requireCurrent) => {
      const { walletNetworkId, signer } = await prepareSigner(provider, cap.family, signal);
      requireCurrent();
      const reviewed = reviewedSigner(provider, requireCurrent, signal);
      const signOpts = { ...opts, networkId: normalizeNetworkId(appNetwork), signerXonly: opts.signerXonly };
      if (cap.family === 'kastle') {
        return signer.signWithKastle(reviewed, plan, { ...signOpts, walletNetworkId: walletNetworkId || COVEX_TO_KASTLE_NETWORK[appNetwork] });
      }
      return signer.signWithKasware(reviewed, plan, signOpts);
    }, opts.signal);
  }, [liveSignCapability, appNetwork, getActiveProvider, approve, prepareSigner]);

  // Sign only the named inputs of a transaction the page built in full. The covenant
  // input is omitted from signInputs, so the wallet signs the buyer's coins and leaves
  // the continuation witness untouched. The page checks each signature before broadcast.
  const signTransactionInputs = useCallback(async (txJsonString, inputIndexes, extraOptions = null, signal) => {
    const cap = liveSignCapability();
    if (!cap.ok) throw new Error(cap.reason || 'Connect a wallet that can sign this payment.');
    const provider = getActiveProvider();
    if (!provider || typeof provider.signPskt !== 'function') {
      throw new Error('This wallet cannot sign the payment. Use Covex Wallet.');
    }
    if (!Array.isArray(inputIndexes) || inputIndexes.length === 0) {
      throw new Error('This payment has no coins to sign.');
    }
    // Wallet stream G10: an entry is an input index (SIGHASH_ALL, Schnorr) or
    // { index, sighashType, scheme } for the other Kaspa signature types and ECDSA. Those need
    // Covex Wallet, which says in its review what each type leaves open.
    const signInputs = inputIndexes.map((input) => {
      const entry = input?.covenant === true ? { ...input, p2sh: true } : input;
      if (entry && typeof entry === 'object') {
        const { sighashType: t = 1, scheme = 'schnorr' } = entry;
        if (!Number.isSafeInteger(t) || (scheme !== 'schnorr' && scheme !== 'ecdsa')) {
          throw new Error('Invalid signature type. Use a numeric Kaspa sighash and Schnorr or ECDSA.');
        }
        if ((t !== 1 || scheme !== 'schnorr') && !provider.isCovex) throw new Error('This signature type needs Covex Wallet.');
        // Audit W-05: a script hash (covenant) coin is marked so Covex Wallet checks its lock.
        // Other wallets do not know the flag, so it goes to Covex Wallet only.
        const p2sh = entry.p2sh === true && provider.isCovex === true;
        return { index: entry.index, sighashType: t, ...(scheme !== 'schnorr' ? { scheme } : {}), ...(p2sh ? { p2sh: true } : {}) };
      }
      return { index: entry, sighashType: 1 };
    });
    return approve(provider, async (current, address, requireCurrent) => {
      const answer = await requestPlanSignature(provider, txJsonString, signInputs, extraOptions,
        () => assertWalletOnAppNetwork(provider, cap.family, current), current, requireCurrent);
      const { verifyPlanSignatures } = await import('../lib/verifyPlanSignatures.js');
      current.throwIfAborted();
      verifyPlanSignatures({ txJsonString, signInputs, address, answer });
      return answer;
    }, signal, planInputGuard(txJsonString, signInputs));
  }, [liveSignCapability, assertWalletOnAppNetwork, getActiveProvider, approve]);

  // Sign a covenant DEPLOY (funding tx) with the connected wallet. prepare-deploy now returns a
  // wallet-signable funding tx (prep.deploy_plan), so this rebuilds it, hands it to the wallet, and
  // returns the { signatures:[{index, signature_hex}] } shape /submit-deploy expects. Fails closed
  // (honest error, steering to the in-browser key path) if deploy_plan is absent or the wallet
  // cannot sign the covenant funding inputs.
  //
  // `opts` MUST carry the caller's own intent - intendedRedeemHex (the covenant lock compiled in
  // the browser), deployerAddress and stakeSompi - and it is spread through verbatim.
  // signDeployWithWallet refuses without them: they are what let it check that the funding
  // transaction locks the amount the user typed, into the covenant the user built, from the
  // address the user connected. Before they were threaded, none of those three checks ran on any
  // real wallet deploy, which made the popup path weaker than the in-browser key path.
  const signCovenantDeploy = useCallback(async (prep, opts = {}) => {
    const cap = liveSignCapability();
    if (!cap.ok) throw new Error(cap.reason || 'This wallet cannot sign covenants.');
    const provider = getActiveProvider();
    if (!provider) throw new Error('Wallet provider unavailable. Reconnect your wallet.');
    return approve(provider, async (signal, _address, requireCurrent) => {
      const { walletNetworkId, signer } = await prepareSigner(provider, cap.family, signal);
      requireCurrent();
      const reviewed = reviewedSigner(provider, requireCurrent, signal);
      return signer.signDeployWithWallet(reviewed, prep, {
        ...opts,
        networkId: normalizeNetworkId(appNetwork),
        walletNetworkId: walletNetworkId || COVEX_TO_KASTLE_NETWORK[appNetwork],
      });
    }, opts.signal);
  }, [liveSignCapability, appNetwork, getActiveProvider, approve, prepareSigner]);

  // Honest reason string for the UI when canSignCovenant is false (null when it is true).
  const covenantSignReason = canSignCovenant ? null : covenantSignCapability().reason;

  // A named extension injected in a phone browser stays available with its own adapter.
  const activeWallets = walletsForDevice();

  // Prevent EventEmitter / ObjectMultiplex memory leaks from wallet providers (MetaMask, KasWare, etc.)
  // These warnings appear in contentscript when too many 'end'/'close' listeners are added on streams.
  // We aggressively set unlimited listeners on any provider/stream we can reach, and attempt cleanup on disconnect.
  const suppressWalletStreamLeaks = () => {
    if (typeof window === 'undefined') return;
    try {
      const candidates = [
        window.ethereum,
        window.kasware,
        window.kaspa,
        window.ethereum?.provider,
        window.ethereum?._events,
        // Also try to reach the internal stream if the adapter exposes it
        window.__COVEX_WALLET_MUX,
      ].filter(Boolean);

      candidates.forEach((prov) => {
        if (prov && typeof prov.setMaxListeners === 'function') {
          prov.setMaxListeners(0); // 0 = unlimited - stops the MaxListeners warning
        }
        const mux = prov?._events || prov?.provider?._events || prov?._mux || prov;
        if (mux && typeof mux.setMaxListeners === 'function') {
          mux.setMaxListeners(0);
        }
      });
    } catch { /* non-fatal: provider internals unreachable - leak suppression is best-effort */ }
  };

  // A safe disconnect the rest of the app should prefer: tears down the active wallet,
  // then re-suppresses any lingering provider streams once the extension settles.
  const disconnectWalletWithCleanup = async () => {
    const result = await disconnectWallet();
    if (result?.success) setTimeout(suppressWalletStreamLeaks, 80);
    return result;
  };

  const value = {
    activeWalletId,
    address: activeAddress,
    // Keep the existing safe integer interface for transaction forms.
    // Header amounts can also represent exact u64 balances and named states.
    balance: activeBalance?.numeric ?? null,
    balanceDetails: activeBalance,
    balanceLoading,
    connecting,
    error,
    network: activeWalletNetwork || 'mainnet',
    appNetwork,
    networkMismatch,

    walletMeta,
    wallets: activeWallets,
    allWallets: ALL_WALLETS,

    isDevMode: !!devMode,
    devMode,
    connectDevMode,
    mnemonicPanel: (props) => <DevConnectPanelBase {...props} onConnect={connectDevMode} network={appNetwork} />,
    DevConnectPanel: (props) => <DevConnectPanelBase {...props} onConnect={connectDevMode} network={appNetwork} />,
    injections,
    pollingActive,

    connect: connectWallet,
    connectFast,
    disconnect: disconnectWalletWithCleanup,
    sendPayment,
    signMessage,
    signClaimMessage,
    prepareWalletWindow,
    signalWalletBusy,
    clearWalletBusy,
    hostedWalletNeedsClick,
    // Covenant deploy/redeem signing via the connected wallet popup (the PRIMARY money path).
    // canSignCovenant is true for a connected KasWare / OKX / Kastle (Kastle only on a network it
    // supports); covenantSignReason gives the honest "why not" when false. signCovenantSpend /
    // signCovenantDeploy return { signatures:[{index, signature_hex}] } and FAIL CLOSED.
    canSignCovenant,
    covenantSignReason,
    signCovenantSpend,
    signCovenantDeploy,
    signTransactionInputs,
    sendKaspa: async (recipient, amountSompi) => {
      // A generated/imported dev wallet's private key NEVER leaves this browser, so
      // there is no dev-mode send path here: the removed dev branch built an empty-UTXO
      // transaction that always failed and fell back to signing PAYMENT:... with the
      // raw key. Deploy covenants non-custodially or use a wallet extension instead.
      if (devMode) {
        throw new Error('This wallet never sends its key off your device. Deploy covenants non-custodially (your key signs locally) or use a wallet extension to send.');
      }
      const provider = getActiveProvider();
      if (!provider || !activeAddress) throw new Error('No wallet connected');
      if (typeof provider.sendKaspa !== 'function') throw new Error('sendKaspa not supported');
      // Same dialect conversion as sendPayment: a raw BigInt here would be rejected by the
      // wallet before its popup opened (see lib/walletSendAdapters.js).
      if (networkMismatch) throw new Error(networkMismatchMessage(networkMismatch));
      if (typeof amountSompi === 'number' && !Number.isSafeInteger(amountSompi)) {
        throw new Error('The payment amount must be an exact number of sompi.');
      }
      const amount = prepareSendAmount(activeWalletId, BigInt(amountSompi));
      const expected = { walletId: activeWalletId, recipient, amountSompi, payer: activeAddress,
        requireId: provider.isCovex === true || provider.isCovexHosted === true };
      return pay(provider, async signal => {
        const reply = await walletReviewRequest(signal, () => provider.sendKaspa(recipient, amount));
        paymentReceipt(provider, reply, expected);
        return reply;
      });
    },
    buildUri,
    refreshBalance: async ({ fresh } = {}) => { await refreshAnyBalance(fresh === true); },
    refreshConnection: async () => {
      setError(null);
      await refreshAnyBalance();
    },
    clearError: () => setError(null),
  };

  // Run on initial mount and after any wallet connect
  useEffect(() => {
    suppressWalletStreamLeaks();
  }, [activeAddress]); // re-run when a new wallet appears

  return (
    <WalletContext.Provider value={value}>
      {children}
      {/* Null-rendering sibling subtree: mounting it never remounts children,
          so the app keeps all its state while the kasflow machinery (and the
          vendor-kaspa-wasm chunk behind it) streams in on demand. */}
      {kasflowWanted && (
        <Suspense fallback={null}>
          <LazyKasFlowBridge network={appNetwork} onKasflow={setKf} />
        </Suspense>
      )}
    </WalletContext.Provider>
  );
}

export function useWallet() {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error('useWallet must be used within WalletProvider');
  return ctx;
}

// The lazily-loaded kasflow boundary lives in KasFlowBridge.jsx (LazyKasFlowBridge above,
// mounted inside WalletBridge only once kasflowWanted flips): that keeps the connector's
// static @onekeyfe/kaspa-wasm dependency (via @kasflow/passkey-wallet) out of the initial
// bundle AND defers the multi-MB chunk download until the first flow that wants the mirror.

export function WalletProvider({ children }) {
  // The KasFlowProvider wrapper moved into the lazily-loaded KasFlowBridge
  // (mounted inside WalletBridge on demand): its static import chain
  // (@kasflow/wallet-connector/react -> @kasflow/passkey-wallet ->
  // '@onekeyfe/kaspa-wasm') is what used to drag the 15.5MB vendor-kaspa-wasm
  // chunk into the eager entry graph.
  return <WalletBridge>{children}</WalletBridge>;
}

// detectWallet / getProvider / walletPrimaryAction / isMobile now live in
// lib/walletProviderCore.js - import them from there. humanizeExtensionError is
// exported for the extension-error pin tests (GAP C(2)).
export { ALL_WALLETS, DevConnectPanelBase, NETWORK_LABELS, humanizeExtensionError, walletsForDevice };
