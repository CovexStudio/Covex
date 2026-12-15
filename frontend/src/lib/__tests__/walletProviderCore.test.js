import { describe, it, expect, vi, afterEach } from 'vitest';

// W1 wallet-reliability batch: pure provider-connect helpers extracted from
// WalletContext.jsx so the connect contract is unit-testable with mocked
// providers (no extension, no DOM, no React). Covers:
//   - fix 1: attemptProviderConnect resolves ONE result contract and NEVER
//     rejects (a user decline previously re-threw out of connectWallet and
//     could crash an unguarded caller, e.g. SeatButton's bare connect?.()).
//   - fix 2: subscribeAccountsChanged defensive account-event subscription
//     (KasWare documents 'accountsChanged'; other wallets are unverified, so
//     we also bind the common 'accountChanged' spelling).
//   - fix 3: classifyNetworkMismatch / networkMismatchMessage honest
//     wallet-vs-app network surfacing.
//   - fix 4: withTimeout hard cap so a hung extension popup cannot leave the
//     UI spinning forever.
//   - fix 6: wasmLoadOutcome honest kaspa-wasm load-failure surfacing.
//   - fix 8: describeDevModeCleared network-switch disconnect explanation.
import {
  EXTENSION_CONNECT_TIMEOUT_MS,
  COVEX_EXTENSION_CONNECT_TIMEOUT_MS,
  connectTimeoutForProvider,
  connectProviderForUser,
  withTimeout,
  isUserCancelError,
  requestProviderAccounts,
  attemptProviderConnect,
  subscribeAccountsChanged,
  paymentTransportFor,
  normalizeNetworkId,
  classifyNetworkMismatch,
  networkMismatchMessage,
  describeDevModeCleared,
  wasmLoadOutcome,
  hasKaspaMarker,
  walletPrimaryAction,
  subscribeNetworkChanged,
  disconnectProvider,
  getProvider,
  detectWallet,
} from '../walletProviderCore.js';

describe('payment transport selection', () => {
  it('fails closed when selected Covex is missing even if the connector is still connected', () => {
    expect(paymentTransportFor({
      activeWalletId: 'CovexWeb',
      provider: null,
      connectorConnected: true,
    })).toBe('missing-provider');
  });

  it('uses the connector only when no direct wallet is selected', () => {
    expect(paymentTransportFor({
      activeWalletId: null,
      provider: null,
      connectorConnected: true,
    })).toBe('connector');
  });
});
import { HOSTED_CONNECT_TIMEOUT_MS } from '../../wallet/hosted/hostedProvider.js';

const ADDR = 'kaspa:qq0example0address0for0tests0only';

describe('connect timeout follows the actual wallet transport', () => {
  it('allows first-time hosted vault onboarding without extending extension popups', () => {
    expect(connectTimeoutForProvider({ isCovexHosted: true })).toBe(HOSTED_CONNECT_TIMEOUT_MS);
    expect(HOSTED_CONNECT_TIMEOUT_MS).toBeGreaterThan(10 * 60_000);
    expect(connectTimeoutForProvider({})).toBe(EXTENSION_CONNECT_TIMEOUT_MS);
    expect(connectTimeoutForProvider({ isCovex: true })).toBe(COVEX_EXTENSION_CONNECT_TIMEOUT_MS);
    expect(COVEX_EXTENSION_CONNECT_TIMEOUT_MS).toBeGreaterThan(130_000);
  });
});

describe('explicit hosted connect cancellation', () => {
  it('does not run a delayed silent peek that could reopen the iframe after Close', async () => {
    let cancel;
    const provider = {
      isCovexHosted: true,
      getAccounts: vi.fn(() => new Promise(() => {})),
      requestAccounts: vi.fn(() => new Promise((_, reject) => { cancel = reject; })),
    };
    const pending = connectProviderForUser(provider, 'Covex Wallet');
    expect(provider.getAccounts).not.toHaveBeenCalled();
    expect(provider.requestAccounts).toHaveBeenCalledTimes(1);

    cancel(new Error('The Covex Wallet request was cancelled.'));
    await expect(pending).resolves.toMatchObject({ success: false, cancelled: true });
    expect(provider.requestAccounts).toHaveBeenCalledTimes(1);
  });

  it('keeps the already-connected silent fast path for an extension', async () => {
    const provider = {
      getAccounts: vi.fn(async () => [ADDR]),
      requestAccounts: vi.fn(async () => [ADDR]),
    };
    await expect(connectProviderForUser(provider, 'KasWare Wallet'))
      .resolves.toMatchObject({ success: true, address: ADDR, silent: true });
    expect(provider.requestAccounts).not.toHaveBeenCalled();
  });
});

describe('withTimeout (fix 4: extension connect timeout)', () => {
  it('passes through a resolution that beats the timeout', async () => {
    await expect(withTimeout(Promise.resolve('ok'), 1000, 'too slow')).resolves.toBe('ok');
  });

  it('passes through a rejection that beats the timeout', async () => {
    await expect(withTimeout(Promise.reject(new Error('boom')), 1000, 'too slow')).rejects.toThrow('boom');
  });

  it('rejects with the given user-readable message when the promise hangs', async () => {
    const hang = new Promise(() => {});
    await expect(withTimeout(hang, 20, 'Wallet did not respond')).rejects.toThrow('Wallet did not respond');
  });

  it('ships a 30s default for extension connects', () => {
    expect(EXTENSION_CONNECT_TIMEOUT_MS).toBe(30000);
  });
});

describe('isUserCancelError', () => {
  it.each([
    'User rejected the request',
    'Request denied by user',
    'The user declined the connection',
    'user canceled',
    'Cancelled by user',
  ])('classifies "%s" as a user cancel', (msg) => {
    expect(isUserCancelError(new Error(msg))).toBe(true);
  });

  it('does not classify unrelated errors or empty errors as cancels', () => {
    expect(isUserCancelError(new Error('network down'))).toBe(false);
    expect(isUserCancelError(null)).toBe(false);
    expect(isUserCancelError({})).toBe(false);
  });

  // KasWare wraps every rejection with eth-rpc-errors serializeError, and Kasperia throws
  // { code, message } records; both inherit EIP-1193's 4001 "user rejected request". A decline
  // must be recognised from the CODE even when the wallet's wording is unfamiliar - otherwise a
  // decline is reported to the user as a wallet failure.
  it('classifies an EIP-1193 4001 code as a user cancel regardless of wording', () => {
    expect(isUserCancelError({ code: 4001, message: 'Request terminated by the account holder' })).toBe(true);
    expect(isUserCancelError({ code: 4001 })).toBe(true);
    expect(isUserCancelError({ error: { code: 4001, message: 'nope' } })).toBe(true);
    expect(isUserCancelError({ code: -32603, message: 'internal error' })).toBe(false);
  });

  it('reads a message nested under .error (the serializeError shape)', () => {
    expect(isUserCancelError({ error: { message: 'User rejected the request.' } })).toBe(true);
  });
});

// Both KasWare and Kastle document a 'networkChanged' event; Kastle also emits the KIP-style
// 'kas:network_changed'. Without this subscription the wrong-network gate froze at whatever the
// wallet reported once, at connect time.
describe('subscribeNetworkChanged (live wrong-network gate)', () => {
  it('binds both documented network-event spellings and unbinds them all', () => {
    const bound = [];
    const p = { on: (ev, fn) => bound.push([ev, fn]), removeListener: vi.fn() };
    const unsubscribe = subscribeNetworkChanged(p, () => {});
    expect(bound.map(([ev]) => ev)).toEqual(['networkChanged', 'kas:network_changed']);
    unsubscribe();
    expect(p.removeListener).toHaveBeenCalledTimes(2);
  });

  it('delivers the new network to the handler', () => {
    let seen = null;
    const handlers = {};
    const p = { on: (ev, fn) => { handlers[ev] = fn; }, removeListener: () => {} };
    subscribeNetworkChanged(p, (n) => { seen = n; });
    handlers.networkChanged('kaspa_mainnet');
    expect(seen).toBe('kaspa_mainnet');
  });

  it('is a safe no-op for providers without an event API (and for null)', () => {
    expect(() => subscribeNetworkChanged({}, () => {})()).not.toThrow();
    expect(() => subscribeNetworkChanged(null, () => {})()).not.toThrow();
  });
});

// KasWare and Kasperia both declare disconnect(origin: string) and forward the origin to the
// background so it knows WHICH site to forget; calling disconnect() bare sent origin: undefined.
describe('disconnectProvider (per-wallet teardown dialect)', () => {
  it('passes the site origin to a provider that takes one', async () => {
    const p = { disconnect: vi.fn(async () => {}) };
    await disconnectProvider(p, 'https://covex.studio');
    expect(p.disconnect).toHaveBeenCalledWith('https://covex.studio');
  });

  it('falls back to close() for providers without disconnect', async () => {
    const p = { close: vi.fn(async () => {}) };
    await disconnectProvider(p, 'https://covex.studio');
    expect(p.close).toHaveBeenCalled();
  });

  it('never throws when the provider teardown fails or is absent', async () => {
    const p = { disconnect: async () => { throw new Error('extension gone'); } };
    await expect(disconnectProvider(p, 'https://covex.studio')).resolves.toBeUndefined();
    await expect(disconnectProvider(null, 'https://covex.studio')).resolves.toBeUndefined();
    await expect(disconnectProvider({}, 'https://covex.studio')).resolves.toBeUndefined();
  });

  it('requires a positive durable revoke acknowledgement from both Covex transports', async () => {
    const hostedFailure = {
      isCovex: true,
      isCovexHosted: true,
      disconnect: vi.fn(async () => { throw new Error('wallet storage unavailable'); }),
    };
    await expect(disconnectProvider(hostedFailure, 'https://covex.studio'))
      .rejects.toThrow(/storage unavailable/);

    const extensionMissingAck = {
      isCovex: true,
      disconnect: vi.fn(async () => ({ revoked: false })),
    };
    await expect(disconnectProvider(extensionMissingAck, 'https://covex.studio'))
      .rejects.toThrow(/did not confirm/);

    const extensionOk = {
      isCovex: true,
      disconnect: vi.fn(async () => ({ revoked: true })),
    };
    await expect(disconnectProvider(extensionOk, 'https://covex.studio'))
      .resolves.toEqual({ revoked: true });
  });
});

describe('requestProviderAccounts (every provider account shape)', () => {
  it('uses requestAccounts and returns the first address string', async () => {
    const p = { requestAccounts: vi.fn(async () => [ADDR, 'kaspa:other']) };
    await expect(requestProviderAccounts(p)).resolves.toBe(ADDR);
  });

  it('unwraps { address } account objects', async () => {
    const p = { requestAccounts: async () => [{ address: ADDR }] };
    await expect(requestProviderAccounts(p)).resolves.toBe(ADDR);
  });

  it('falls back to connect() + getAccounts()', async () => {
    const calls = [];
    const p = {
      connect: async () => { calls.push('connect'); },
      getAccounts: async () => { calls.push('getAccounts'); return [ADDR]; },
    };
    await expect(requestProviderAccounts(p)).resolves.toBe(ADDR);
    expect(calls).toEqual(['connect', 'getAccounts']);
  });

  it('falls back to getAccount() single-account shape', async () => {
    const p = { getAccount: async () => ({ address: ADDR }), sendKaspa: () => {} };
    await expect(requestProviderAccounts(p)).resolves.toBe(ADDR);
  });

  it('falls back to getAddresses()', async () => {
    const p = { getAddresses: async () => [ADDR] };
    await expect(requestProviderAccounts(p)).resolves.toBe(ADDR);
  });

  it('throws a readable error when the provider exposes no connect method', async () => {
    await expect(requestProviderAccounts({})).rejects.toThrow(/does not expose a connect method/);
  });

  it('throws a readable error when the provider returns no accounts', async () => {
    const p = { requestAccounts: async () => [] };
    await expect(requestProviderAccounts(p)).rejects.toThrow(/No account returned/);
  });
});

describe('attemptProviderConnect (fix 1: one result contract, never rejects)', () => {
  it('resolves { success: true, address } on a normal connect', async () => {
    const p = { requestAccounts: async () => [ADDR] };
    await expect(attemptProviderConnect(p, 'KasWare Wallet')).resolves.toEqual({
      success: true,
      address: ADDR,
    });
  });

  it('RESOLVES (never rejects) when the user declines, with cancelled: true and retry copy', async () => {
    const p = { requestAccounts: async () => { throw new Error('User rejected the request.'); } };
    const result = await attemptProviderConnect(p, 'KasWare Wallet');
    expect(result.success).toBe(false);
    expect(result.cancelled).toBe(true);
    expect(result.error).toContain('KasWare Wallet');
    expect(result.error).toMatch(/declined/);
    expect(result.error).toMatch(/retry/i);
  });

  it('RESOLVES (never rejects) on a generic provider failure, naming the wallet', async () => {
    const p = { requestAccounts: async () => { throw new Error('extension context invalidated'); } };
    const result = await attemptProviderConnect(p, 'Kastle');
    expect(result.success).toBe(false);
    expect(result.cancelled).toBe(false);
    expect(result.error).toBe('Kastle: extension context invalidated');
  });

  it('RESOLVES with a readable timeout error when the popup hangs (fix 4)', async () => {
    const p = { requestAccounts: () => new Promise(() => {}) };
    const result = await attemptProviderConnect(p, 'KasWare Wallet', { timeoutMs: 25 });
    expect(result.success).toBe(false);
    expect(result.cancelled).toBe(false);
    expect(result.error).toMatch(/did not respond/);
    // The timeout message must never be misread as a user decline.
    expect(result.error).not.toMatch(/reject|denied|declin|cancel/i);
  });

  it('never rejects even with a completely broken provider', async () => {
    await expect(attemptProviderConnect({}, 'Broken')).resolves.toMatchObject({ success: false });
  });
});

// A minimal EventEmitter-shaped mock provider (the shape KasWare exposes and
// the kasflow adapter itself subscribes with: .on / .removeListener).
function makeEmitterProvider() {
  const listeners = {};
  return {
    on: vi.fn((ev, fn) => { (listeners[ev] || (listeners[ev] = [])).push(fn); }),
    removeListener: vi.fn((ev, fn) => { listeners[ev] = (listeners[ev] || []).filter((f) => f !== fn); }),
    emit: (ev, ...args) => (listeners[ev] || []).forEach((f) => f(...args)),
    listeners,
  };
}

describe('subscribeAccountsChanged (fix 2: account-switch tracking)', () => {
  it('subscribes the handler to BOTH common event spellings', () => {
    const p = makeEmitterProvider();
    const handler = vi.fn();
    subscribeAccountsChanged(p, handler);
    const events = p.on.mock.calls.map(([ev]) => ev);
    expect(events).toContain('accountsChanged');
    expect(events).toContain('accountChanged');
  });

  it('delivers the accounts payload to the handler', () => {
    const p = makeEmitterProvider();
    const handler = vi.fn();
    subscribeAccountsChanged(p, handler);
    p.emit('accountsChanged', [ADDR]);
    expect(handler).toHaveBeenCalledWith([ADDR]);
  });

  it('returns an unsubscribe that removes every binding', () => {
    const p = makeEmitterProvider();
    const handler = vi.fn();
    const unsubscribe = subscribeAccountsChanged(p, handler);
    unsubscribe();
    expect((p.listeners.accountsChanged || []).length).toBe(0);
    expect((p.listeners.accountChanged || []).length).toBe(0);
    p.emit('accountsChanged', []);
    expect(handler).not.toHaveBeenCalled();
  });

  it('supports addEventListener/removeEventListener providers', () => {
    const bound = [];
    const p = {
      addEventListener: (ev, fn) => bound.push([ev, fn]),
      removeEventListener: vi.fn(),
    };
    const handler = () => {};
    const unsubscribe = subscribeAccountsChanged(p, handler);
    // 'accountsChanged' is KasWare's documented name (and Kastle's KasWare-compatible one);
    // 'kas:account_changed' is Kastle's KIP-style name (forbole/kastle api/browser.ts
    // KastleEventMap); 'accountChanged' stays as a defensive spelling for undocumented providers.
    expect(bound.map(([ev]) => ev)).toEqual(['accountsChanged', 'accountChanged', 'kas:account_changed']);
    unsubscribe();
    expect(p.removeEventListener).toHaveBeenCalledTimes(3);
  });

  it('is a safe no-op for providers without an event API (and for null)', () => {
    expect(() => subscribeAccountsChanged({}, () => {})()).not.toThrow();
    expect(() => subscribeAccountsChanged(null, () => {})()).not.toThrow();
  });
});

describe('normalizeNetworkId / classifyNetworkMismatch (fix 3)', () => {
  it('normalizes the documented KasWare network strings', () => {
    expect(normalizeNetworkId('kaspa_mainnet')).toBe('mainnet');
    expect(normalizeNetworkId('kaspa_testnet_10')).toBe('testnet-10');
    expect(normalizeNetworkId('kaspa_testnet_11')).toBe('testnet-11');
    expect(normalizeNetworkId('Mainnet')).toBe('mainnet');
    expect(normalizeNetworkId('testnet-12')).toBe('testnet-12');
  });

  it('treats unreadable values as unknown instead of guessing', () => {
    expect(normalizeNetworkId(null)).toBe(null);
    expect(normalizeNetworkId('')).toBe(null);
    expect(normalizeNetworkId('banana')).toBe(null);
  });

  it('flags a positive wallet-vs-app mismatch (mainnet wallet on a testnet app)', () => {
    expect(classifyNetworkMismatch('kaspa_mainnet', 'testnet-12')).toEqual({
      wallet: 'mainnet',
      app: 'testnet-12',
    });
  });

  it('flags a testnet-number mismatch (TN10 wallet on TN12 app)', () => {
    expect(classifyNetworkMismatch('kaspa_testnet_10', 'testnet-12')).toEqual({
      wallet: 'testnet-10',
      app: 'testnet-12',
    });
  });

  it('stays quiet on a match, including mainnet-1 aliasing', () => {
    expect(classifyNetworkMismatch('kaspa_mainnet', 'mainnet')).toBe(null);
    expect(classifyNetworkMismatch('kaspa_mainnet', 'mainnet-1')).toBe(null);
    expect(classifyNetworkMismatch('testnet-12', 'testnet-12')).toBe(null);
    expect(classifyNetworkMismatch('kaspa_testnet_10', 'testnet-10')).toBe(null);
  });

  it('stays quiet when the wallet network is unreadable (no false alarms)', () => {
    expect(classifyNetworkMismatch(null, 'testnet-12')).toBe(null);
    expect(classifyNetworkMismatch(undefined, 'mainnet')).toBe(null);
    expect(classifyNetworkMismatch('', 'mainnet')).toBe(null);
  });

  it('does not cry wolf on an un-numbered "testnet" vs a numbered testnet', () => {
    expect(classifyNetworkMismatch('kaspatest', 'testnet-12')).toBe(null);
  });

  it('still flags an un-numbered testnet wallet against a mainnet app', () => {
    expect(classifyNetworkMismatch('kaspatest', 'mainnet')).toEqual({
      wallet: 'testnet',
      app: 'mainnet',
    });
  });

  it('produces an honest, actionable message naming both networks', () => {
    const msg = networkMismatchMessage({ wallet: 'mainnet', app: 'testnet-12' });
    expect(msg).toContain('mainnet');
    expect(msg).toContain('testnet-12');
    expect(msg).toMatch(/switch/i);
    expect(msg).toMatch(/blocked/i);
    expect(networkMismatchMessage(null)).toBe(null);
  });
});

describe('describeDevModeCleared (fix 8: network-switch dev disconnect notice)', () => {
  it('explains WHY the dev wallet disconnected and names the network', () => {
    const msg = describeDevModeCleared('TN10');
    expect(msg).toContain('TN10');
    expect(msg).toMatch(/dev wallet/i);
    expect(msg).toMatch(/disconnected/i);
    expect(msg).toMatch(/no .*dev wallet/i);
  });
});

describe('wasmLoadOutcome (fix 6: honest WASM load surfacing)', () => {
  it('reports ready with no error when the module loaded', () => {
    expect(wasmLoadOutcome({ Mnemonic: class {} })).toEqual({ ready: true, error: null });
  });

  it('reports an honest, retryable error when the module is null (load failed)', () => {
    const outcome = wasmLoadOutcome(null);
    expect(outcome.ready).toBe(false);
    expect(outcome.error).toMatch(/kaspa-wasm/);
    expect(outcome.error).toMatch(/failed to load/i);
    expect(outcome.error).toMatch(/retry/i);
  });
});

// P2 narrowing: the generic mobile window-key scan must not accept a NON-Kaspa in-app wallet
// object (whose generic method shapes pass looksLikeKaspaProvider) as "Your Kaspa wallet".
// hasKaspaMarker is the fail-closed gate: a Kaspa-only method or a self-reported Kaspa-ish
// network string is required, anything else is not-detected.
describe('hasKaspaMarker (P2: Kaspa-specific marker for the generic probe)', () => {
  it('accepts a provider exposing the Kaspa-only sendKaspa method', () => {
    expect(hasKaspaMarker({ requestAccounts: () => {}, sendKaspa: () => {} })).toBe(true);
  });

  it('accepts a provider exposing the KasWare-family signPskt method', () => {
    expect(hasKaspaMarker({ connect: () => {}, request: () => {}, signPskt: () => {} })).toBe(true);
  });

  it('accepts a provider exposing a KRC20 method', () => {
    expect(hasKaspaMarker({ getKRC20Balance: () => {} })).toBe(true);
    expect(hasKaspaMarker({ signKRC20Transaction: () => {} })).toBe(true);
  });

  it('accepts a provider self-reporting a Kaspa-ish network string', () => {
    expect(hasKaspaMarker({ connect: () => {}, request: () => {}, network: 'kaspa_mainnet' })).toBe(true);
    expect(hasKaspaMarker({ connect: () => {}, request: () => {}, networkId: 'testnet-10' })).toBe(true);
    expect(hasKaspaMarker({ connect: () => {}, request: () => {}, network: 'mainnet' })).toBe(true);
  });

  it('FAILS CLOSED on an EVM-shaped look-alike (generic connect/request, hex chainId)', () => {
    // This shape passes looksLikeKaspaProvider (accounts method + request), but carries no
    // Kaspa marker: it must NOT be presented as a Kaspa wallet.
    expect(hasKaspaMarker({ connect: () => {}, request: () => {}, chainId: '0x1' })).toBe(false);
  });

  it('FAILS CLOSED on providers with no marker at all, and on junk inputs', () => {
    expect(hasKaspaMarker({ requestAccounts: () => {}, sendTransaction: () => {} })).toBe(false);
    expect(hasKaspaMarker(null)).toBe(false);
    expect(hasKaspaMarker(undefined)).toBe(false);
    expect(hasKaspaMarker('kaspa')).toBe(false);
    expect(hasKaspaMarker({ network: 42 })).toBe(false);
  });

  it('FAILS CLOSED when reading the network property throws', () => {
    const trap = { connect: () => {}, request: () => {} };
    Object.defineProperty(trap, 'network', { get() { throw new Error('blocked'); } });
    expect(hasKaspaMarker(trap)).toBe(false);
  });
});

// ── Kaspire: the one roster wallet resolved THROUGH an adapter ──
// window.kaspire exposes a single request({ method, params }) envelope, so getProvider must hand
// back the KasWare-shaped facade from lib/walletAdapters.js, never the raw global: walletSigner,
// walletSendAdapters and the balance poll are all written against that shape and carry no Kaspire
// branch. These pin the wiring (a regression to `p = w.kaspire` would return an object with no
// signPskt, and the covenant badge would then be promising a capability the provider cannot serve).
describe('getProvider("Kaspire") (envelope wallet resolved through its adapter)', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  const fakeKaspire = () => ({
    isKaspire: true,
    request: vi.fn(async ({ method }) => (method === 'getAccounts' ? ['kaspa:qtest'] : null)),
  });

  it('returns a facade with a CALLABLE signPskt when window.kaspire.isKaspire is true', () => {
    vi.stubGlobal('window', { kaspire: fakeKaspire() });
    const p = getProvider('Kaspire');
    expect(p).toBeTruthy();
    // signPskt being a function is the exact property the fail-closed sign path checks.
    expect(typeof p.signPskt).toBe('function');
    expect(typeof p.requestAccounts).toBe('function');
    expect(detectWallet('Kaspire')).toBe(true);
  });

  it('forwards the signing request through the envelope with the sighash UNCHANGED', async () => {
    const raw = fakeKaspire();
    vi.stubGlobal('window', { kaspire: raw });
    await getProvider('Kaspire').signPskt({
      txJsonString: '{"tx":1}',
      options: { signInputs: [{ index: 0, sighashType: 1 }] },
    });
    const sign = raw.request.mock.calls.map(([arg]) => arg).find((arg) => arg.method === 'signPskt');
    expect(sign).toBeTruthy();
    // Kaspire takes the SAME shape and the SAME consensus numbering (All = 1) KasWare takes, so
    // the adapter unwraps the envelope and translates nothing. A translation here would be a bug.
    expect(sign.params.txJsonString).toBe('{"tx":1}');
    expect(sign.params.options).toEqual({ signInputs: [{ index: 0, sighashType: 1 }] });
  });

  it('returns null when Kaspire is absent, and reports not-detected', () => {
    vi.stubGlobal('window', {});
    expect(getProvider('Kaspire')).toBe(null);
    expect(detectWallet('Kaspire')).toBe(false);
  });

  it('FAILS CLOSED on a window.kaspire that is not really Kaspire', () => {
    // The adapter demands isKaspire === true AND a callable request. Anything else resolves to
    // not-detected rather than being offered to the user as a covenant signer.
    vi.stubGlobal('window', { kaspire: { request: () => {} } });
    expect(getProvider('Kaspire')).toBe(null);
    vi.stubGlobal('window', { kaspire: { isKaspire: true } });
    expect(getProvider('Kaspire')).toBe(null);
    vi.stubGlobal('window', { kaspire: { isKaspire: 'yes', request: () => {} } });
    expect(getProvider('Kaspire')).toBe(null);
  });

  it('returns the SAME facade for the same raw provider (stable provider identity)', () => {
    vi.stubGlobal('window', { kaspire: fakeKaspire() });
    // getProvider runs on every balance poll, send and sign; a fresh wrapper each time would
    // also throw away the adapter's connected-account memo.
    expect(getProvider('Kaspire')).toBe(getProvider('Kaspire'));
  });
});

// Roster curation 2026-07-06: payments-only wallets (Kaspium) never "connect". The primary
// action must say so instead of implying an install would unlock a connect here.
describe('walletPrimaryAction (payments-only honesty)', () => {
  it("returns kind 'payments' with the honest label for a payments-only wallet", () => {
    const kaspium = { id: 'Kaspium', name: 'Kaspium', paymentsOnly: true, detect: () => false };
    expect(walletPrimaryAction(kaspium)).toEqual({ kind: 'payments', label: 'Payments only' });
  });

  it('a really detected provider still wins (connect beats every other kind)', () => {
    const w = { id: 'X', name: 'X', paymentsOnly: true, detect: () => true };
    expect(walletPrimaryAction(w).kind).toBe('connect');
  });

  it('an undetected extension still resolves to an install action', () => {
    const w = { id: 'KasWare', name: 'KasWare Wallet', detect: () => false };
    const action = walletPrimaryAction(w);
    expect(action.kind).toBe('install');
    expect(action.label).toBe('Install KasWare');
  });
});
