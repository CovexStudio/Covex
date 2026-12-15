// walletBridge.js (Studio phase 1). Wallet methods a creator site can ask the Covex page for, for
// any wallet Covex can connect (KasWare, Kastle, OKX, Covex Wallet, ...). Nothing here signs or
// holds a key; it only reads which wallet is connected and opens the wallet panel when asked.

export const CONNECT_WAIT_MS = 120000;
const POLL_MS = 400;

/** What a site may know about the connected wallet. */
export function walletInfo(w, xonlyOf = () => '') {
  const address = String(w?.address || '');
  if (!address) return { connected: false, address: '', xonly: '', network: String(w?.network || 'mainnet'), wallet: '', can_sign_covenant: false, reason: 'No wallet is connected.' };
  const can = w?.canSignCovenant !== false;
  return {
    connected: true,
    address,
    xonly: xonlyOf(address) || '',
    network: String(w?.network || 'mainnet'),
    wallet: String(w?.walletMeta?.name || w?.activeWalletId || ''),
    can_sign_covenant: can,
    reason: can ? '' : String(w?.covenantSignReason || 'This wallet cannot sign covenant coins here.').slice(0, 300),
  };
}

/**
 * Handlers for the bridge. getWallet() returns the current wallet context value (a ref read, so it
 * is always fresh). openWallet() opens the Covex wallet panel. sleep and now are injected for tests.
 */
export function walletHandlers({ getWallet, openWallet, xonlyOf, waitMs = CONNECT_WAIT_MS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  return {
    'wallet.info': async () => walletInfo(getWallet(), xonlyOf),
    'wallet.connect': async () => {
      if (getWallet()?.address) return walletInfo(getWallet(), xonlyOf);
      openWallet();
      for (let waited = 0; waited < waitMs; waited += POLL_MS) {
        await sleep(POLL_MS);
        if (getWallet()?.address) return walletInfo(getWallet(), xonlyOf);
      }
      throw new Error('No wallet was connected.');
    },
  };
}

/** Wallet changes to push to the site: returns the event data when the address or network moved. */
export function walletChange(prev, next, xonlyOf = () => '') {
  const a = walletInfo(prev, xonlyOf);
  const b = walletInfo(next, xonlyOf);
  return a.address === b.address && a.network === b.network && a.wallet === b.wallet ? null : b;
}
