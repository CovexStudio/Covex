// walletOrigin.js - the SINGLE place the frontend decides where the hosted Covex Wallet lives.
//
// The third sibling of apiBase.js and siteOrigin.js, and it exists for the same reason they do:
// three different questions that must never be answered with one another's value.
//
//   apiBase.js       "where do I send backend calls?"        VITE_API_BASE
//   siteOrigin.js    "what absolute URL am I served from?"   VITE_SITE_ORIGIN
//   walletOrigin.js  "where does the hosted wallet live?"    VITE_WALLET_ORIGIN
//
// This one is load-bearing for security, not just for links. It is the ONLY origin the hosted
// provider will postMessage to and the only origin whose replies it reads, so pointing it at
// the wrong host does not degrade to a broken link - it would mean handing signing requests to
// a stranger. That is why it is a module constant with a safe default rather than something
// assembled at a call site.
//
// The wallet is a SEPARATE ORIGIN on purpose. Browsers isolate storage by origin, so the
// wallet's encrypted vault on wallet.covex.studio is unreadable from covex.studio: a bug or a
// compromise on the explorer or marketing side cannot reach the keys. Serving the wallet from a
// path on the main site would throw that property away.
export const WALLET_ORIGIN = (import.meta.env.VITE_WALLET_ORIGIN || 'https://wallet.covex.studio')
  .replace(/\/+$/, '');

// The page a site opens to connect. It is the wallet's ordinary index: the wallet half renders
// as always and the dapp surface turns itself on only because it was opened by another window
// (wallet/web/connect.js). One URL, no separate build, and a user who lands on it directly just
// gets their wallet.
export const WALLET_CONNECT_URL = `${WALLET_ORIGIN}/`;
