// ── Wallet adapters: speak other wallets' dialects in KasWare's shape ──
//
// Covex has exactly ONE covenant-signing contract, and it is KasWare's:
//
//     provider.signPskt({ txJsonString, options: { signInputs: [{ index, sighashType }] } })
//
// lib/redeemer/walletSigner.js calls that and then RE-VERIFIES the returned
// signature against a locally rebuilt transaction, so a wallet that signs the
// wrong thing is caught rather than trusted. Everything in this file exists so a
// wallet that can do the same job in a different dialect can be plugged into
// that one contract without weakening the verification behind it.
//
// No React, no DOM, no window access: each adapter is a pure function from a raw
// provider object to a KasWare-shaped facade, which is what makes the dialect
// translation below unit-testable with a fake provider.
//
// WHAT IS NOT HERE, AND WHY: nothing in this file invents a capability. An
// adapter only ever forwards to a method the underlying wallet documents. If a
// wallet cannot sign a covenant input, it gets no adapter and no signPskt, and
// the fail-closed check in walletSigner refuses it with an honest message.

// ── Sighash: the same six modes, two incompatible numberings ──
//
// Kaspa consensus sighash types are BIT FLAGS, and this is the numbering
// KasWare and Kaspire both take (it is also what walletSigner passes today:
// `const SIG_HASH_ALL_TYPE = 1`).
export const KASPA_SIGHASH = Object.freeze({
  All: 1,
  None: 2,
  Single: 4,
  AllAnyOneCanPay: 129,
  NoneAnyOneCanPay: 130,
  SingleAnyOneCanPay: 132,
});

// The KaspaCom web wallet numbers the SAME six modes as a plain 0..5 ORDINAL
// (WalletPsktSighashTypeEnum in @kaspacom/wallet-messages: All=0, None=1,
// Single=2, AllAnyOneCanPay=3, NoneAnyOneCanPay=4, SingleAnyOneCanPay=5).
//
// THIS OVERLAP IS A MONEY BUG WAITING TO HAPPEN, which is why it gets a named
// constant and a test rather than an inline number. Covex asks for SighashType
// All, which is 1. Handing that 1 to KaspaCom unchanged would not request "All":
// 1 is None in its numbering, and a None signature commits to no outputs at all,
// so anyone holding it could redirect the funds anywhere. The two numberings
// collide on every value in the low range and must never be mixed.
export const KASPACOM_SIGHASH = Object.freeze({
  All: 0,
  None: 1,
  Single: 2,
  AllAnyOneCanPay: 3,
  NoneAnyOneCanPay: 4,
  SingleAnyOneCanPay: 5,
});

// Consensus value -> KaspaCom ordinal. Built by NAME from the two tables above
// so the pairing cannot drift: to add a mode you must name it in both.
const KASPA_TO_KASPACOM_SIGHASH = new Map(
  Object.keys(KASPA_SIGHASH).map((name) => [KASPA_SIGHASH[name], KASPACOM_SIGHASH[name]])
);

/**
 * Translate a Kaspa consensus sighash type into KaspaCom's ordinal.
 *
 * FAILS CLOSED. An unrecognised value throws instead of defaulting, because
 * every plausible default is a real loss: falling back to 0 would silently mean
 * "All" for a caller who asked for something narrower, and passing the value
 * through unchanged is the None-for-All confusion described above. A signature
 * request that cannot be stated exactly must not be sent.
 */
export function toKaspaComSighash(consensusValue) {
  const mapped = KASPA_TO_KASPACOM_SIGHASH.get(consensusValue);
  if (mapped === undefined) {
    throw new Error(
      `Unsupported sighash type ${String(consensusValue)}: refusing to translate it for the `
      + 'KaspaCom wallet, because guessing here can produce a signature that does not commit to '
      + 'the outputs it was meant to.'
    );
  }
  return mapped;
}

/** Translate a whole signInputs list, preserving input order and indices. */
export function toKaspaComSignInputs(signInputs) {
  if (!Array.isArray(signInputs)) return undefined;
  return signInputs.map((si) => {
    const out = { index: si.index };
    // An entry with no sighashType is left alone: the wallet applies its own
    // default, and inventing one here would be the same overreach as guessing.
    if (si.sighashType !== undefined && si.sighashType !== null) {
      out.sighashType = toKaspaComSighash(si.sighashType);
    }
    return out;
  });
}

// ── Kaspire ──
//
// Kaspire's browser extension injects `window.kaspire` and exposes ONE entry
// point, an EIP-1193-style envelope:
//
//     kaspire.request({ method, params })
//
// with methods requestAccounts / getAccounts / getNetwork / getPublicKey /
// signMessage / signPskt / sendKaspa / getBalance / getUtxoEntries / pushTx /
// disconnect, and events accountsChanged / networkChanged / disconnect.
//
// Its signPskt params are the SAME SHAPE as KasWare's, including the same
// consensus sighash numbering, just wrapped in the envelope:
//
//     { sender, txJsonString, options: { signInputs: [{ index, sighashType }] } }
//
// So the adapter is a genuine translation and not a reimplementation: it unwraps
// the envelope and changes nothing about the signing request. That is precisely
// why Kaspire needs no change in walletSigner and keeps the same fail-closed
// signature re-verification every other wallet gets.
export function isKaspireProvider(raw) {
  return !!(raw && raw.isKaspire === true && typeof raw.request === 'function');
}

/**
 * Wrap a raw `window.kaspire` in the KasWare-shaped facade the app speaks.
 *
 * `sender` is required by Kaspire's signPskt and is not part of KasWare's call,
 * so the adapter resolves it from the connected account, remembering the last
 * one seen and re-reading it when it has none. It never guesses an address.
 */
export function adaptKaspire(raw) {
  if (!isKaspireProvider(raw)) return null;
  const call = (method, params) => raw.request(params === undefined ? { method } : { method, params });

  let lastAccount = null;
  const remember = (accounts) => {
    const first = Array.isArray(accounts) ? accounts[0] : accounts;
    const addr = first && (first.address || first);
    if (typeof addr === 'string' && addr) lastAccount = addr;
    return accounts;
  };
  const senderAddress = async () => {
    if (lastAccount) return lastAccount;
    remember(await call('getAccounts'));
    if (!lastAccount) {
      throw new Error('Kaspire has no connected account. Connect the wallet and try again.');
    }
    return lastAccount;
  };

  return {
    // Marks the facade for anything that wants to know what it is wrapping,
    // without pretending to BE the raw provider.
    isKaspire: true,
    __covexAdapter: 'Kaspire',
    __raw: raw,

    requestAccounts: async () => remember(await call('requestAccounts')),
    getAccounts: async () => remember(await call('getAccounts')),
    getNetwork: () => call('getNetwork'),
    getPublicKey: () => call('getPublicKey'),
    getBalance: () => call('getBalance'),
    signMessage: (message) => call('signMessage', { message }),

    // THE COVENANT PATH. Same argument object walletSigner builds for KasWare,
    // same sighash numbering, plus the sender Kaspire requires.
    signPskt: async ({ txJsonString, options }) => call('signPskt', {
      sender: await senderAddress(),
      txJsonString,
      options,
    }),

    sendKaspa: async (to, sompi, opts) => call('sendKaspa', {
      sender: await senderAddress(),
      to,
      amount: sompi,
      ...(opts || {}),
    }),
    pushTx: (tx) => call('pushTx', typeof tx === 'string' ? { rawtx: tx } : tx),
    disconnect: (origin) => call('disconnect', origin ? { origin } : undefined),

    // Events stay on the raw provider: subscribeAccountsChanged and friends in
    // walletProviderCore bind through whichever of on/addListener exists, and
    // Kaspire emits the same accountsChanged / networkChanged names.
    on: typeof raw.on === 'function' ? raw.on.bind(raw) : undefined,
    removeListener: typeof raw.removeListener === 'function' ? raw.removeListener.bind(raw) : undefined,
    off: typeof raw.off === 'function' ? raw.off.bind(raw) : undefined,
  };
}

// ── Kaspire over WalletConnect (the phone path) ──────────────────────────────
//
// STATE OF THIS PATH, stated first because the roster entry it backs ships
// DISABLED and the reason has to match the code: everything below is translated
// from Kaspire's PUBLISHED protocol v2 contract (its own developer guide and the
// walletconnect_protocol spec in its repo, read 2026-08-14). Nobody has yet
// watched a real session approve and hand back a real signature, so this file
// carries the translation and NOT a live transport. What is still missing to
// finish it is recorded at KASPIRE_WC_REMAINING below, and lib/walletConnect.js
// turns that same list into the honest disabled reason the picker renders.
//
// The contract itself is the good news: Kaspire's `kaspa_signPskt` takes the
// SAME request object walletSigner already builds for KasWare
//
//     { txJsonString, options: { signInputs: [{ index, sighashType }] } }
//
// so this is a TRANSPORT swap, not a dialect translation. walletSigner needs no
// change and keeps its fail-closed re-verification of whatever comes back.
//
// ONE difference from the injected extension that must not be carried over: the
// desktop provider requires a `sender` field (hence senderAddress() above), and
// the WalletConnect params do NOT include `sender` or `from`. Whether an extra
// key is ignored or rejected there is undocumented, so the adapter sends exactly
// the documented keys and nothing else.

/** CAIP-2 namespace key and chain id. Kaspire exposes MAINNET ONLY over WalletConnect. */
export const KASPIRE_WC_NAMESPACE = 'kaspa';
export const KASPIRE_WC_CHAIN = 'kaspa:mainnet';

/**
 * The methods Covex would request, and only those.
 *
 * Kaspire's guide asks integrators to request the narrow set they really use,
 * because every extra method in `requiredNamespaces` is another way for the
 * session proposal to be refused. Covex reads the account and signs one input;
 * it never sends KAS or tokens through this path.
 */
export const KASPIRE_WC_METHODS = Object.freeze(['kaspa_getAccounts', 'kaspa_signPskt']);
export const KASPIRE_WC_EVENTS = Object.freeze(['accountsChanged']);

/**
 * Kaspire's accepted sighash values over WalletConnect.
 *
 * These are the Kaspa CONSENSUS bit flags, identical to KASPA_SIGHASH above and
 * to what walletSigner already sends. The table is declared separately anyway,
 * by name, for the same reason KASPACOM_SIGHASH is: the day the two stop
 * agreeing, the test that pairs them by name goes red instead of a wrong number
 * reaching a signer. Kaspire's own core rejects a value outside this set, so a
 * mistranslation fails there too, but a request that cannot be stated exactly
 * must not leave this browser in the first place.
 */
export const KASPIRE_WC_SIGHASH = Object.freeze({
  All: 1,
  None: 2,
  Single: 4,
  AllAnyOneCanPay: 129,
  NoneAnyOneCanPay: 130,
  SingleAnyOneCanPay: 132,
});

const KASPA_TO_KASPIRE_WC_SIGHASH = new Map(
  Object.keys(KASPA_SIGHASH).map((name) => [KASPA_SIGHASH[name], KASPIRE_WC_SIGHASH[name]])
);

/**
 * Translate a Kaspa consensus sighash type into the value Kaspire accepts.
 *
 * The mapping is the identity, and it is still a lookup rather than a
 * pass-through, because a pass-through would forward ANY number. The value that
 * matters is 0: that is KaspaCom's ordinal for All, and if it ever reached this
 * path it would be a covenant signed under the wrong numbering. Here it throws.
 *
 * FAILS CLOSED for the same reason toKaspaComSighash does: every plausible
 * default is a real loss.
 */
export function toKaspireWcSighash(consensusValue) {
  const mapped = KASPA_TO_KASPIRE_WC_SIGHASH.get(consensusValue);
  if (mapped === undefined) {
    throw new Error(
      `Unsupported sighash type ${String(consensusValue)}: refusing to translate it for the `
      + 'Kaspire mobile session, because guessing here can produce a signature that does not '
      + 'commit to the outputs it was meant to.'
    );
  }
  return mapped;
}

/** Translate a whole signInputs list, preserving input order and indices. */
export function toKaspireWcSignInputs(signInputs) {
  if (!Array.isArray(signInputs)) return undefined;
  return signInputs.map((si) => {
    const out = { index: si.index };
    // An absent sighashType is left absent: Kaspire's documented default is All
    // (1), which is what Covex asks for anyway, and inventing a value here would
    // be the same overreach as guessing an unknown one.
    if (si.sighashType !== undefined && si.sighashType !== null) {
      out.sighashType = toKaspireWcSighash(si.sighashType);
    }
    return out;
  });
}

/**
 * Recover a normal `kaspa:q...` address from a CAIP-10 account string.
 *
 * THE TRAP: the account is not `chain + ':' + address`. Kaspire drops the
 * redundant `kaspa:` prefix from the payload, so the session reports
 * `kaspa:mainnet:q...` while every JSON-RPC result speaks `kaspa:q...`. Naive
 * concatenation or a `split(':').pop()` both produce something that is not an
 * address, and an address is what the whole redeem path is keyed on.
 *
 * FAILS CLOSED on a malformed value and on any chain that is not mainnet:
 * Kaspire serves mainnet only here, so a session claiming anything else is a
 * session Covex must not sign against.
 */
export function kaspaAddressFromCaip10(account) {
  if (typeof account !== 'string' || account === '') {
    throw new Error('Kaspire returned no account for this session.');
  }
  const parts = account.split(':');
  if (parts.length < 3 || parts[0] !== KASPIRE_WC_NAMESPACE) {
    throw new Error(`Unrecognised account "${account}" from the Kaspire session.`);
  }
  const chain = `${parts[0]}:${parts[1]}`;
  if (chain !== KASPIRE_WC_CHAIN) {
    throw new Error(
      `The Kaspire session is on "${chain}", but Covex signs on ${KASPIRE_WC_CHAIN} only.`
    );
  }
  const payload = parts.slice(2).join(':');
  if (!payload) throw new Error(`Account "${account}" carries no address payload.`);
  // The payload already omits the prefix; re-adding it is what turns it back
  // into the address the rest of the app uses. Tolerate a session that included
  // the prefix anyway rather than emitting 'kaspa:kaspa:...'.
  return payload.startsWith(`${KASPIRE_WC_NAMESPACE}:`) ? payload : `${KASPIRE_WC_NAMESPACE}:${payload}`;
}

/**
 * Wrap a live WalletConnect session in the SAME KasWare-shaped facade every
 * other wallet gets, so walletSigner drives it unchanged.
 *
 * @param {object} session
 * @param {(args: {method: string, params: object}) => Promise<any>} session.request
 *        the transport. Deliberately injected rather than imported: this module
 *        stays pure (no client library, no DOM), which is what lets the fake in
 *        walletAdapters.test.js prove the request shape without a relay.
 * @param {string} session.account  the CAIP-10 account the user approved.
 * @param {string} [session.chainId] defaults to KASPIRE_WC_CHAIN.
 */
export function adaptKaspireWalletConnect(session) {
  const request = session && session.request;
  if (typeof request !== 'function') return null;
  const chainId = (session && session.chainId) || KASPIRE_WC_CHAIN;
  if (chainId !== KASPIRE_WC_CHAIN) {
    throw new Error(
      `Refusing a Kaspire session on "${chainId}": Covex signs on ${KASPIRE_WC_CHAIN} only.`
    );
  }
  // Resolved eagerly so a malformed or wrong-chain account is refused at connect
  // time, not at the moment somebody presses sign.
  const address = kaspaAddressFromCaip10(session && session.account);
  const call = (method, params) => request({ method, params: params || {} });

  return {
    __covexAdapter: 'KaspireWalletConnect',
    isKaspire: true,
    address,

    getAccounts: () => call('kaspa_getAccounts'),
    requestAccounts: async () => [address],

    // THE COVENANT PATH. Byte-identical to the object walletSigner builds for
    // KasWare, with the signInputs run through the fail-closed table above and
    // NO sender/from key (see the note at the top of this block).
    //
    // `async` so an untranslatable sighash REJECTS rather than throwing
    // synchronously. Callers hold this like any other promise-returning provider
    // method, and a sync throw out of one of those escapes a bare .catch().
    signPskt: async ({ txJsonString, options }) => call('kaspa_signPskt', {
      txJsonString,
      options: {
        ...(options || {}),
        ...(options && options.signInputs
          ? { signInputs: toKaspireWcSignInputs(options.signInputs) }
          : {}),
      },
    }),
  };
}

/**
 * What is still missing before the Kaspire mobile entry can stop being disabled.
 *
 * Read by lib/walletConnect.js so the picker's reason and this file's TODO can
 * never drift into disagreeing about why the row is off.
 */
export const KASPIRE_WC_REMAINING = Object.freeze([
  'a WalletConnect sign-client dependency and the pairing transport that drives it',
  'a WalletConnect project id in this build (VITE_WALLETCONNECT_PROJECT_ID)',
  'one covenant signature observed end to end on a real phone',
]);
