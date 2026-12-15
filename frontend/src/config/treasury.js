// THE ONE PLACE the storefront learns which address a paying customer is told to send KAS to.
//
// WHY THIS FILE EXISTS
// The address used to be a hardcoded string literal pasted into three separate display surfaces
// (the pricing page, the terminal's tier payment QR, and the treasury page) while the backend
// payment verifier read its own, unrelated value from the service environment. Nothing compared
// the two. On 2026-08-05 they were found to be DIFFERENT addresses: the site was showing one
// address to paying customers and the verifier was watching another, so payments landed somewhere
// nobody was looking and no tier was ever credited. That failure was completely silent - the site
// was up, the service was healthy, and the log printed the address it watched with nothing to
// compare it against.
//
// So: no display surface may carry an address literal any more. Every one of them imports
// MAINNET_TREASURY_ADDRESS from here, and this module does not carry a literal either - it embeds
// ./mainnet-treasury.address, a one-line committed text file, at BUILD time. The backend embeds a
// byte-identical file at COMPILE time (backend/src/mainnet_treasury.address, see
// backend/src/dev_wallets.rs), and scripts/check-treasury-address-agreement.sh fails CI if the two
// files ever disagree. The backend additionally refuses to boot when the address it is about to
// monitor is not the address this file publishes.
//
// CHANGING THE ADDRESS IS NOT A CODE EDIT. It decides where customer money goes and which wallet
// can spend it. Read deploy/TREASURY-ADDRESS-MISMATCH.md first; both files change together or the
// gate goes red, which is the entire point.
import raw from './mainnet-treasury.address?raw';
import rawP2pk from './mainnet-treasury-p2pk.address?raw';

const MAINNET_ADDR = /^kaspa:[qp][0-9a-z]{50,}$/;

/** KIP-22 P2SH receive. This is the address customers pay. */
export const MAINNET_TREASURY_ADDRESS = raw.trim();

/** Same mnemonic, BIP44 P2PK. Chess/covenant fee outputs still pay this key. */
export const MAINNET_TREASURY_P2PK_ADDRESS = rawP2pk.trim();

if (!MAINNET_ADDR.test(MAINNET_TREASURY_ADDRESS)) {
  throw new Error(
    `frontend/src/config/mainnet-treasury.address does not hold one mainnet kaspa: address ` +
      `(read ${JSON.stringify(MAINNET_TREASURY_ADDRESS)}). Refusing to display a payment address ` +
      `that cannot be read.`
  );
}
if (!/^kaspa:q[0-9a-z]{50,}$/.test(MAINNET_TREASURY_P2PK_ADDRESS)) {
  throw new Error(
    `frontend/src/config/mainnet-treasury-p2pk.address does not hold one mainnet P2PK kaspa:q address ` +
      `(read ${JSON.stringify(MAINNET_TREASURY_P2PK_ADDRESS)}).`
  );
}
