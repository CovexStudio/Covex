// Tiny network-id helpers used by the eager wallet shell.
// Keep these out of walletSigner.js so the homepage never loads the covenant
// redeem/spend graph just to map "mainnet-1" to "mainnet".

export const COVEX_TO_KASWARE_NETWORK = Object.freeze({
  mainnet: 'kaspa_mainnet',
  'mainnet-1': 'kaspa_mainnet',
});

export const COVEX_TO_KASTLE_NETWORK = Object.freeze({
  mainnet: 'mainnet',
  'mainnet-1': 'mainnet',
});

export function normalizeNetworkId(net) {
  return net === 'mainnet-1' ? 'mainnet' : net;
}
