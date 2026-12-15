// Covenant steps are Covex Wallet only (owner t61u), claim proofs included: a claim is signed by
// the wallet that proves it owns the covenant. Other wallets may pay a placement or a tier.
export const COVENANT_WALLET_IDS = new Set(['Covex', 'CovexWeb']);
export const COVENANT_WALLET_ONLY = 'Covenant steps are signed in Covex Wallet. Tap Connect to open it.';

/** True when this connected wallet may take a covenant step (deploy, spend, call, claim proof). */
export function isCovenantWallet(walletId) {
  return COVENANT_WALLET_IDS.has(walletId);
}
