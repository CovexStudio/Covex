import { walletReviewRequest } from './walletReviewRequest.js';
// ── Pure wallet-provider helpers (no React, no DOM) ──
// Extracted from WalletContext.jsx so the extension-connect contract is unit-testable with
// mocked providers (see src/lib/__tests__/walletProviderCore.test.js). WalletContext stays the
// only stateful orchestrator; everything here is a plain function of its inputs.

import { boundedApproval } from './signingRequest.js';
import { adaptKaspire } from './walletAdapters.js';
import { createHostedWalletConnection, HOSTED_CONNECT_TIMEOUT_MS } from '../wallet/hosted/hostedProvider.js';
import { WALLET_ORIGIN, WALLET_CONNECT_URL } from './walletOrigin.js';
import { saveReturnPath } from './returnPath.js';
import { APPROVAL_CONNECT_SITE_TIMEOUT_MS } from '../wallet/ext/approvalContract.js';

// Other extension popups recover after 30s. Covex uses the shared extension approval
// contract so the worker, page relay, popup, and site cannot drift apart.
export const EXTENSION_CONNECT_TIMEOUT_MS = 30000;
export const COVEX_EXTENSION_CONNECT_TIMEOUT_MS = APPROVAL_CONNECT_SITE_TIMEOUT_MS;

export function connectTimeoutForProvider(provider) {
  if (provider?.isCovexHosted) return HOSTED_CONNECT_TIMEOUT_MS;
  if (provider?.isCovex) return COVEX_EXTENSION_CONNECT_TIMEOUT_MS;
  return EXTENSION_CONNECT_TIMEOUT_MS;
}

// Race a promise against a hard timeout. Rejects with a user-readable Error(message) if the
// promise does not settle in time. Promise.race subscribes to the raced promise immediately,
// so a late settlement after the timeout can never surface as an unhandled rejection.
export function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

// Wallet extensions phrase a user's decline many ways; this is the one classifier every
// surface shares (same pattern the old inline connect error handling used).
//
// The 4001 code is not a guess: KasWare's page provider wraps every rejection with
// eth-rpc-errors `serializeError` (kasware-wallet/extension src/content-script/pageProvider/
// index.ts `_request` catch block), and Kasperia's provider throws `{ code, message }` records
// the same way (jeanku/kasperia-extension src/content-script/pageProvider/index.ts). 4001 is the
// EIP-1193 "user rejected request" code both inherit, so a decline is recognised even when the
// wallet's message text does not contain a word our regex knows.
export function isUserCancelError(err) {
  if (!err) return false;
  const code = err.code ?? err.error?.code;
  if (code === 4001) return true;
  const msg = err.message || err.error?.message || (typeof err === 'string' ? err : '');
  return /reject|denied|declin|cancel/i.test(msg);
}

// Keep discovery and an explicit account approval on separate budgets.
const DISCOVERY_MS = 2500;

function affirmativeFields(value) {
  return ['ok', 'success'].every(key => !Object.hasOwn(value, key) || value[key] === true) &&
    value.error == null;
}

// Keep connection, silent reads and account-change events on one rule.
// Providers may use an opaque account label or a Kaspa address. An explicit
// foreign address prefix or a conflicting network must clear the old session.
export function currentProviderAccounts(accounts) {
  if (!Array.isArray(accounts)) return [];
  const account = accounts[0];
  let address = account;
  if (account && typeof account === 'object') {
    if (Array.isArray(account) || !affirmativeFields(account)) return [];
    for (const key of ['network', 'networkId', 'network_id']) {
      if (Object.hasOwn(account, key) && normalizeNetworkId(account[key]) !== 'mainnet') return [];
    }
    address = account.address;
  }
  if (typeof address !== 'string' || !address || address !== address.trim()) return [];
  if (address.includes(':') && !/^kaspa:[^:]+$/i.test(address)) return [];
  return [address];
}

export async function peekProviderAccounts(provider, { timeoutMs = DISCOVERY_MS, signal, onDecline } = {}) {
  if (!provider) return null;
  try {
    let accounts;
    if (typeof provider.getAccounts === 'function') {
      accounts = await boundedApproval(() => provider.getAccounts(), timeoutMs, 'peek', signal);
    } else if (typeof provider.getAccount === 'function') {
      const acct = await boundedApproval(() => provider.getAccount(), timeoutMs, 'peek', signal);
      accounts = acct ? [acct] : [];
    } else {
      return null;
    }
    return currentProviderAccounts(accounts)[0] ?? null;
  } catch (error) {
    // Lack of permission is normal on first use. A provider explicitly
    // reporting a user refusal must not cause another prompt.
    if ((error?.code ?? error?.error?.code) === 4001) onDecline?.();
    return null;
  }
}

export async function requestProviderAccounts(provider, signal) {
  let accounts;
  if (typeof provider.requestAccounts === 'function') {
    accounts = await walletReviewRequest(signal, () => provider.requestAccounts());
  } else if (typeof provider.connect === 'function') {
    await provider.connect();
    signal?.throwIfAborted();
    if (typeof provider.getAccounts === 'function') accounts = await provider.getAccounts();
    else if (typeof provider.getAccount === 'function') {
      const acct = await provider.getAccount();
      accounts = acct ? [acct] : [];
    }
  } else if (typeof provider.getAccounts === 'function') {
    accounts = await provider.getAccounts();
  } else if (typeof provider.getAccount === 'function') {
    const acct = await provider.getAccount();
    accounts = acct ? [acct] : [];
  } else if (typeof provider.getAddresses === 'function') {
    const addrs = await provider.getAddresses();
    accounts = addrs && addrs.length > 0 ? addrs : [];
  } else {
    throw new Error('This wallet does not expose a connect method.');
  }

  const [address] = currentProviderAccounts(accounts);
  if (!address) {
    throw new Error('No account returned. Unlock the wallet and approve the connection.');
  }
  return address;
}

// ONE connect-result contract. NEVER rejects: a user decline, a hung popup (timeout), or a
// broken provider all resolve to { success: false, cancelled, error } with copy a UI can show
// verbatim. Success resolves { success: true, address }. This replaces the old set-error-AND-
// rethrow behavior that could crash callers without a try/catch.
export async function attemptProviderConnect(provider, walletName, { timeoutMs = EXTENSION_CONNECT_TIMEOUT_MS, signal } = {}) {
  const name = walletName || 'Wallet';
  const review = new AbortController();
  const withdraw = () => review.abort();
  signal?.addEventListener('abort', withdraw, { once: true });
  try {
    const seconds = Math.max(1, Math.round(timeoutMs / 1000));
    const address = await boundedApproval(
      () => requestProviderAccounts(provider, review.signal),
      timeoutMs,
      `${name} did not respond within ${seconds}s. Close any pending wallet popups, unlock the wallet, and try again.`,
      signal,
    );
    return { success: true, address };
  } catch (err) {
    if (signal?.aborted) return connectionCancelled();
    const cancelled = isUserCancelError(err);
    const msg = err && err.message ? err.message : 'Connection failed';
    return {
      success: false,
      cancelled,
      error: cancelled ? `${name}: connection declined. Tap again to retry.` : `${name}: ${msg}`,
    };
  } finally {
    // Also withdraw a pending extension popup when our own deadline wins.
    signal?.removeEventListener('abort', withdraw);
    withdraw();
  }
}

function connectionCancelled() {
  return { success: false, stale: true, cancelled: true, error: 'Wallet connection cancelled.' };
}

// The hosted window already opened from the consent gesture. A silent
// probe here could re-open it after the user deliberately closed it.
export async function connectProviderForUser(provider, walletName, { signal } = {}) {
  const timeoutMs = connectTimeoutForProvider(provider);
  if (!provider?.isCovexHosted) {
    // A suspended or abandoned silent read must never trigger a late popup.
    // Leave room for an ordinary 2.5s probe timeout on a responsive tab.
    const deadline = Date.now() + timeoutMs;
    let declined = false;
    const already = await peekProviderAccounts(provider, { signal, onDecline: () => { declined = true; } });
    if (signal?.aborted) return connectionCancelled();
    if (declined) return { success: false, cancelled: true, error: 'Connection declined. Tap again to retry.' };
    if (Date.now() >= deadline) {
      return { success: false, error: 'Wallet discovery expired. Return to this tab and connect again.' };
    }
    if (already) return { success: true, address: already, silent: true };
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return { success: false, error: 'Return to this tab and connect again to open the wallet.' };
    }
  }
  return attemptProviderConnect(provider, walletName, { timeoutMs, signal });
}

// Account-switch events. VERIFIED event names:
// - KasWare documents 'accountsChanged' with.on/.removeListener and an Array<string> payload
// (docs.kasware.xyz.../kaspa/kaspa-events).
//   - Kastle emits 'accountsChanged' (explicitly "KasWare-compatible") AND the KIP-style
// 'kas:account_changed' with a `string | null` payload (docs.kastle.cc integration guide;
//     forbole/kastle api/browser.ts KastleEventMap).
// 'accountChanged' (singular, no prefix) is kept as a defensive spelling for undocumented
// providers. A wallet that emits none simply never fires the handler.
const ACCOUNT_EVENTS = ['accountsChanged', 'accountChanged', 'kas:account_changed'];

// Network-switch events. Both KasWare ('networkChanged', payload: the network string) and
// Kastle ('networkChanged' KasWare-compatible, plus KIP-style 'kas:network_changed') emit one.
// Without this subscription the wrong-network gate went stale the moment a user switched
// networks INSIDE the wallet: the banner kept showing the network read at connect time, and
// sendPayment either blocked a now-correct wallet or allowed a now-wrong one.
const NETWORK_EVENTS = ['networkChanged', 'kas:network_changed'];

function subscribeProviderEvents(provider, events, handler) {
  if (!provider) return () => {};
  const bound = [];
  for (const ev of events) {
    try {
      if (typeof provider.on === 'function') { provider.on(ev, handler); bound.push(ev); }
      else if (typeof provider.addListener === 'function') { provider.addListener(ev, handler); bound.push(ev); }
      else if (typeof provider.addEventListener === 'function') { provider.addEventListener(ev, handler); bound.push(ev); }
    } catch { /* provider without event support */ }
  }
  return () => {
    for (const ev of bound) {
      try {
        if (typeof provider.removeListener === 'function') provider.removeListener(ev, handler);
        else if (typeof provider.off === 'function') provider.off(ev, handler);
        else if (typeof provider.removeEventListener === 'function') provider.removeEventListener(ev, handler);
      } catch { /* already torn down */ }
    }
  };
}

// Returns an unsubscribe function; always safe to call (no-op for event-less providers).
export function subscribeAccountsChanged(provider, handler) {
  return subscribeProviderEvents(provider, ACCOUNT_EVENTS, handler);
}

export function subscribeNetworkChanged(provider, handler) {
  return subscribeProviderEvents(provider, NETWORK_EVENTS, handler);
}

// Tear down the dApp's session with a provider, in THAT wallet's own dialect.
// KasWare and Kasperia both declare `disconnect(origin: string)` and forward the origin to the
// background so it knows WHICH site to forget (kasware-wallet/extension and
// jeanku/kasperia-extension, src/content-script/pageProvider/index.ts). Calling disconnect()
// with no argument sent `{ origin: undefined }` and did not reliably revoke the site. Kastle's
// `disconnect()` is an empty no-op (forbole/kastle api/browser.ts) and ignores the argument, so
// passing the origin is safe everywhere. Third-party teardown remains best-effort because those
// providers do not expose a reliable acknowledgement. Both Covex transports do: local state
// must stay visible until durable per-origin revocation returns { revoked: true }.
export async function disconnectProvider(provider, origin) {
  if (!provider) return;
  const site = origin || (typeof window !== 'undefined' && window.location ? window.location.origin : undefined);
  if (provider.isCovex === true || provider.isCovexHosted === true) {
    if (typeof provider.disconnect !== 'function') {
      throw new Error('Covex Wallet cannot confirm disconnect because its revoke method is unavailable.');
    }
    const result = await provider.disconnect(site);
    if (!result || result.revoked !== true) {
      throw new Error('Covex Wallet did not confirm that Covex was disconnected. Try again.');
    }
    return result;
  }
  try {
    if (typeof provider.disconnect === 'function') return await provider.disconnect(site);
    if (typeof provider.close === 'function') return await provider.close();
  } catch { /* non-fatal: provider teardown failed - the local session is cleared regardless */ }
}

// The selected transport owns the approval. Provider properties can change
// on a resumed page without changing the object reference or emitting an event.
export function requireProviderIdentity(walletId, provider) {
  if (walletId !== 'Covex' && walletId !== 'CovexWeb') return;
  if (provider?.isCovex !== true || typeof provider.getAccounts !== 'function' ||
      (walletId === 'CovexWeb' ? provider.isCovexHosted !== true : !!provider.isCovexHosted)) {
    throw Object.assign(new Error('Wallet connection changed. Reconnect and review again.'), { name: 'AbortError' });
  }
}

/** Decide which already-authorized payment transport may run. A selected wallet owns the
 * attempt: if its provider disappeared, no connector or newly detected wallet may substitute. */
export function paymentTransportFor({ activeWalletId, provider, connectorConnected }) {
  if (activeWalletId) return provider ? 'provider' : 'missing-provider';
  if (provider) return 'provider';
  if (connectorConnected) return 'connector';
  return 'connect';
}

// Normalize the many wallet/app network spellings ('kaspa_mainnet', 'mainnet-1',
// 'kaspa_testnet_10', 'testnet-12', 'kaspatest',...) to one comparable id. Returns null for
// anything unreadable so callers never guess.
export function normalizeNetworkId(net) {
  if (net && typeof net === 'object') {
    if (Array.isArray(net) || !affirmativeFields(net)) return null;
    const keys = ['network', 'networkId', 'network_id', 'id'].filter(key => Object.hasOwn(net, key));
    if (!keys.length || keys.some(key => typeof net[key] !== 'string')) return null;
    const first = normalizeNetworkId(net[keys[0]]);
    return first && keys.every(key => normalizeNetworkId(net[key]) === first) ? first : null;
  }
  if (typeof net !== 'string') return null;
  const s = net.toLowerCase().trim();
  if (!s) return null;
  // A substring such as "main" in an unknown network must never authorize a spend.
  if (/^(?:kaspa[-_ ]?)?main(?:net)?(?:[-_ ]1)?$/.test(s)) return 'mainnet';
  const numbered = s.match(/(?:testnet[-_ ]?|tn)(\d+)/);
  if (numbered) return `testnet-${numbered[1]}`;
  if (s.includes('test')) return 'testnet';
  if (s.includes('devnet')) return 'devnet';
  return null;
}

// An expired outer race cannot stop a suspended async function resuming.
// Check again immediately before opening a network-switch prompt. This
// selection is advisory. Signing still requires its own live network check.
export async function selectProviderNetwork(provider, target, signal, deadline) {
  let current = null;
  try {
    current = await provider.getNetwork?.();
  } catch (error) {
    if (isUserCancelError(error)) return;
  }
  if (signal?.aborted || Date.now() >= deadline) return;
  const expected = normalizeNetworkId(target);
  if (current === target || (expected && normalizeNetworkId(current) === expected)) return;
  await provider.switchNetwork(target);
}

// Compare the wallet's self-reported network to the app's active network. Returns null when
// they match or when the wallet network is unreadable (no false alarms), and
// { wallet, app } on a POSITIVE mismatch. An un-numbered 'testnet' against a numbered
// testnet-N is ambiguous and stays quiet; against mainnet it is a real mismatch.
export function classifyNetworkMismatch(walletNet, appNet) {
  const wallet = normalizeNetworkId(walletNet);
  const app = normalizeNetworkId(appNet);
  if (!wallet || !app) return null;
  if (wallet === app) return null;
  if ((wallet === 'testnet' || app === 'testnet') && wallet !== 'mainnet' && app !== 'mainnet') {
    return null;
  }
  return { wallet, app };
}

// Honest, actionable copy for a positive mismatch. Shown in the account panel and returned
// by sendPayment instead of letting a wrong-network transaction leave the wallet.
export function networkMismatchMessage(mismatch) {
  if (!mismatch) return null;
  return `Wrong network: your wallet is on ${mismatch.wallet} but Covex is set to ${mismatch.app}. `
    + `Switch your wallet to ${mismatch.app} (or change the Covex network) and reconnect - `
    + `sending is blocked to prevent a wrong-network transaction.`;
}

// Why the dev wallet vanished after a network switch (fix for the silent dev-mode clear).
// Takes the already-resolved human network label (e.g. NETWORK_LABELS[net] || net).
export function describeDevModeCleared(networkLabel) {
  return `Dev wallet disconnected: there is no saved dev wallet for ${networkLabel}. `
    + `Open the dev wallet modal to generate or import one for this network.`;
}

// Map a loadKaspaWasm() result to an honest readiness state. loadKaspaWasm RESOLVES null on
// failure (it does not reject), so callers must not treat "settled" as "ready".
export function wasmLoadOutcome(wasm) {
  if (wasm) return { ready: true, error: null };
  return {
    ready: false,
    error: 'The kaspa-wasm cryptography module failed to load, so keys cannot be derived. '
      + 'Check your connection, then retry.',
  };
}

// ── Provider resolution + device helpers (moved from WalletContext.jsx so that
// component file only exports components; react-refresh/only-export-components).
// All of these are plain functions of window/navigator state - no React, no
// wallet-context state.

// Does an object look like a Kaspa wallet provider (an accounts method AND a send/sign method)?
// Used ONLY to validate a specific wallet's own resolved global before connecting to it. There
// is deliberately no generic "find any provider" scan: that connected whatever wallet happened
// to be installed (e.g. KasWare) when you clicked a different one.
export function looksLikeKaspaProvider(obj) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return false;
  const hasAccounts = typeof obj.requestAccounts === 'function'
    || typeof obj.getAccounts === 'function'
    || typeof obj.getAccount === 'function'
    || typeof obj.connect === 'function'
    || typeof obj.getAddresses === 'function';
  const hasTx = typeof obj.sendKaspa === 'function'
    || typeof obj.signTransaction === 'function'
    || typeof obj.sendTransaction === 'function'
    || typeof obj.signMessage === 'function'
    || typeof obj.request === 'function';
  return hasAccounts && hasTx;
}

// P2 narrowing for the generic mobile probe: looksLikeKaspaProvider only checks GENERIC method
// shapes (an accounts method + a send/sign method), which many non-Kaspa in-app wallet objects
// also satisfy (e.g. an EVM provider under a window key containing 'wallet' with connect() +
// request()). Before the generic window-key scan accepts an object as a Kaspa provider, require
// a Kaspa-SPECIFIC marker: a Kaspa-only method (sendKaspa / the KasWare-family signPskt / a
// KRC20 method) or a synchronously readable self-reported network string containing
// kaspa/mainnet/testnet. No marker means fail closed to not-detected: connecting an unknown
// non-Kaspa wallet as "Your Kaspa wallet" is worse than showing no wallet at all.
export function hasKaspaMarker(obj) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return false;
  if (typeof obj.sendKaspa === 'function') return true;
  if (typeof obj.signPskt === 'function') return true;
  if (typeof obj.signKRC20Transaction === 'function' || typeof obj.getKRC20Balance === 'function') return true;
  let net;
  try { net = obj.network ?? obj.networkId; } catch { return false; }
  return typeof net === 'string' && /kaspa|mainnet|testnet/i.test(net);
}

// ── Provider resolution: resolve a SPECIFIC wallet from its own known global(s) only. Returns
// the live provider handle (or null). No cross-wallet fallback. Pure lookup so detection can
// re-run on demand (injection can be late). Only the VERIFIED roster resolves here (KasWare,
// Kastle, Kasperia, OKX); wallets without a real injected provider (Kaspium is payments-only,
// Tangem/KSPR were removed from the roster) have no case and stay not-detected.
// Kasperia's global is `window.kasperia`, defined via safeDefineGlobal('kasperia',...) in
// jeanku/kasperia-extension src/content-script/pageProvider/index.ts. It exposes
// requestAccounts / getAccounts / getNetwork / sendKaspa / signMessage but NO signPskt and NO
// signTx (its sendCovenantTransaction is an empty stub), so it connects and pays but can never
// sign a covenant input - the roster and the badge say exactly that.
//
// Kaspire is the one entry that does NOT return its raw global: `window.kaspire` speaks a single
// request({ method, params }) envelope, so lib/walletAdapters.js unwraps it into the KasWare-shaped
// facade the whole app (walletSigner, walletSendAdapters, the balance poll) already speaks.
// Everything downstream therefore needs no Kaspire branch at all.

// ONE facade per raw provider. adaptKaspire() builds a fresh object on every call, and getProvider
// runs on every balance poll, send and sign, so re-wrapping would hand the app a new provider
// identity each time AND discard the adapter's connected-account memo, making every signature
// re-ask the wallet for its own address. Weakly keyed so a replaced window.kaspire is not pinned.
const kaspireFacades = new WeakMap();
function resolveKaspire(raw) {
  if (!raw || (typeof raw !== 'object' && typeof raw !== 'function')) return null;
  const cached = kaspireFacades.get(raw);
  if (cached) return cached;
  const facade = adaptKaspire(raw);
  if (facade) kaspireFacades.set(raw, facade);
  return facade;
}

// ── The hosted wallet (wallet.covex.studio), ours, and the only entry here that needs no
// extension. ONE connection per tab: getProvider runs on every balance poll, send and sign, so
// building a fresh one each time would hand the app a new provider identity constantly AND
// throw away the window it already has open. Built lazily - constructing it attaches a message
// listener but opens NOTHING, so a visitor who never clicks Connect never sees a popup.
let hostedConnection = null;
export function getHostedWalletConnection() {
  if (typeof window === 'undefined') return null;
  if (!hostedConnection) {
    hostedConnection = createHostedWalletConnection({
      walletOrigin: WALLET_ORIGIN,
      walletUrl: WALLET_CONNECT_URL,
    });
  }
  return hostedConnection;
}

/**
 * Open the hosted wallet's window from a click handler, before the connect path's first await.
 * Returns false when the browser blocked it. A no-op (true) for every other wallet, so the UI
 * can call it unconditionally on any row it is about to connect.
 *
 * See hostedProvider.openNow for why this cannot wait until the provider call.
 */
export function prepareHostedWallet(wallet, opts) {
  if (!wallet || !wallet.hosted) return true;
  saveReturnPath(); //  connect always comes back to this event
  const c = getHostedWalletConnection();
  return c ? c.openNow(opts) : false;
}

/** The address the hosted wallet remembers from a previous connect, or null. Used to restore
 * the connected display after a page reload WITHOUT opening a window: a mount carries no user
 *  gesture, so a window opened there is blocked and surfaces an error nobody asked for. */
export function rememberedHostedAddress() {
  if (typeof window === 'undefined') return null;
  const c = getHostedWalletConnection();
  return c ? c.rememberedAddress() : null;
}

/** Close a hosted wallet window opened for an abandoned connect. Durable permission and the
 *  remembered public account remain unchanged; only provider.disconnect may clear them. */
export function closeHostedWallet() {
  if (typeof window === 'undefined') return;
  if (hostedConnection) hostedConnection.close();
}

/** Re-handshake the hosted wallet (public Kaspa network). No-op if it is not in use. */
export async function reconnectHostedWallet() {
  if (typeof window === 'undefined') return false;
  const c = getHostedWalletConnection();
  if (!c || typeof c.reconnect !== 'function') return false;
  await c.reconnect();
  return true;
}

export function getProvider(name) {
  if (typeof window === 'undefined') return null;
  const w = window;
  let p;
  switch (name) {
    case 'KasWare':  p = w.kasware || w.kasWare; break;
    case 'Kastle':   p = w.kastle; break;
    // Our own extension: window.covex, KasWare-shaped by construction (the provider is
    // built by wallet/ext/providerShape.js and its contract is pinned by that module's
    // tests, which drive THIS file's functions against it).
    case 'Covex':    p = w.covex; break;
    // CovexWeb: the hosted wallet. Unlike every other entry there is no global to look for -
    // the provider is built HERE and talks to a window on the wallet's own origin. It is
    // therefore always resolvable, which is exactly the point: nothing has to be installed,
    // so nothing can be missing, on desktop or on a phone.
    case 'CovexWeb': { const c = getHostedWalletConnection(); p = c ? c.provider : null; break; }
    case 'Kasperia': p = w.kasperia; break;
    // adaptKaspire returns null for anything that is not really Kaspire (it demands
    // isKaspire === true AND a callable request), so a squatted window.kaspire fails closed
    // to not-detected instead of being handed to the signer.
    case 'Kaspire':  p = resolveKaspire(w.kaspire); break;
    // OKX: nothing in OKX's official provider docs covers Kaspa, so the KasWare-compatible
    // okxwallet.kaspa shape is trusted ONLY when it is really injected right here (this lookup
    // is exactly that runtime detection); the sign path stays fail-closed regardless.
    case 'OKX':      p = (w.okxwallet && w.okxwallet.kaspa) || null; break;
    default:         p = null;
  }
  if (p && looksLikeKaspaProvider(p)) return p;
  // An explicitly resolved named global is a valid provider even if the loose shape probe
  // is conservative; return it when present.
  if (p) return p;
  return null;
}

// ── Detection: a wallet is "installed/available" only if ITS OWN provider resolves. Strict
// per-wallet (no cross-wallet probe), so clicking one wallet never reports a different installed
// wallet as this one. Re-runnable on demand since extensions can inject late.
export function detectWallet(name) {
  if (typeof window === 'undefined') return false;
  return !!getProvider(name);
}

export function isMobile() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Mobi|Android|iPhone|iPad|iPod/i.test(ua)) return true;
  // iPadOS 13+ Safari masquerades as 'Macintosh' (no iPad token) but is a real touch device with
  // no Chrome-extension support. Treat a Mac UA with a real touchscreen as mobile. Otherwise iPads
  // get dead desktop-extension install links instead of the honest in-app-browser / key-based flow.
  return /Macintosh/i.test(ua) && typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 1;
}

// Decide the HONEST primary action label/kind for a wallet on the current device. The UI uses
// this so every row reads accurately: a detected wallet says "Connect", a payments-only wallet
// says so (it can never connect), an installed-app path says "Open in <wallet>", and an
// uninstalled extension says "Install".
// kind: 'connect' (provider present, one click) | 'payments' (kaspa: payment links/QR only,
//       never a connect) | 'open' (mobile deep-link to the app) | 'install' (store page)
export function walletPrimaryAction(wallet) {
  if (!wallet) return { kind: 'install', label: 'Install' };
  // A roster entry this build cannot finish (see DISABLED_WALLET_REASON in
  // WalletContext) gets no action at all. It is checked FIRST, ahead of even the
  // detection probe, because every other branch here ends in something the user
  // can tap, and the whole point of the disabled state is that there is nothing
  // to tap yet.
  if (wallet.disabled) return { kind: 'disabled', label: 'Not available yet' };
  let installed;
  try { installed = wallet.detect ? wallet.detect() : false; } catch { installed = false; }
  if (installed) return { kind: 'connect', label: 'Connect' };
  // Payments-only wallets (Kaspium) never connect or sign covenants: the honest label says
  // "Payments only" instead of implying an install would unlock a connect here.
  if (wallet.paymentsOnly) return { kind: 'payments', label: 'Payments only' };
  if (isMobile() && wallet.deepLink) {
    return { kind: 'open', label: `Open in ${wallet.name.replace(/ Wallet$/, '')}` };
  }
  return { kind: 'install', label: `Install ${wallet.name.replace(/ Wallet$/, '')}` };
}

/* * 2026-11-23 v4: ask a wallet to revoke this site without ever
 *  holding the UI. Resolves within `ms` no matter what the provider does (answers, throws,
 *  or never replies, as the hosted wallet tab on a phone can). `ok` is true only when a
 * Covex transport confirmed { revoked: true }, or a third-party provider did not throw. */
export function revokeWithin(provider, ms = 4000, { needsAck = false, origin } = {}) {
  if (!provider) return Promise.resolve({ ok: !needsAck, missing: true });
  let timer;
  const attempt = Promise.resolve()
    .then(() => disconnectProvider(provider, origin))
    .then((r) => ({ ok: !needsAck || r?.revoked === true }), () => ({ ok: false }));
  const limit = new Promise((resolve) => { timer = setTimeout(() => resolve({ ok: false, timedOut: true }), ms); });
  return Promise.race([attempt, limit]).finally(() => clearTimeout(timer));
}
