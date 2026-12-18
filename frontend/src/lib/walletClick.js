import { hostedWalletUsesFullTab } from '../wallet/hosted/hostedProvider.js';
import { mobileCovexBridge } from './signingRequest.js';
// Open Covex Wallet on the same click that spends, and return the payer address
// from connect() so the rest of the handler does not wait for a second render.

export async function payerFromClick({
  address,
  canSignCovenant,
  covenantSignReason,
  prepareWalletWindow,
  signalWalletBusy,
  clearWalletBusy,
  connect,
  action = 'sign',
} = {}) {
  // A phone can suspend this page as soon as the empty wallet tab is
  // opened. Wait until the bridge has a complete request to display.
  const defer = hostedWalletUsesFullTab(globalThis.window);
  if (!defer && typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
    throw new Error('Allow pop-ups for covex.studio, then press the button again.');
  }
  if (!defer && typeof signalWalletBusy === 'function') signalWalletBusy();
  try {
    if (address) {
      if (canSignCovenant === false) {
        throw new Error(covenantSignReason || 'This wallet cannot sign this covenant.');
      }
      return address;
    }
    if (typeof connect !== 'function') {
      throw new Error(`Connect Covex Wallet to ${action}.`);
    }
    const result = await connect(mobileCovexBridge(globalThis.window) ? 'Covex' : 'CovexWeb');
    if (result && result.success === false) {
      throw new Error(result.error || 'Covex Wallet did not open.');
    }
    const next = String(result?.address || '').trim();
    if (!next) {
      throw new Error('Connect Covex Wallet, then press the same button.');
    }
    return next;
  } catch (error) {
    if (typeof clearWalletBusy === 'function') clearWalletBusy();
    throw error;
  }
}
