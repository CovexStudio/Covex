const BASE = {
  mainnet: 'https://explorer.kaspa.org',
  'mainnet-1': 'https://explorer.kaspa.org',
};

function resolveNet(network) {
  let n = network;
  if (!n && typeof localStorage !== 'undefined') n = localStorage.getItem('kaspaNetwork');
  return BASE[n] ? n : 'mainnet';
}

export function explorerBase(network) {
  return BASE[resolveNet(network)];
}

export function explorerTxUrl(txId, network) {
  const tx = String(txId || '').split(':')[0];
  return `${explorerBase(network)}/txs/${encodeURIComponent(tx)}`;
}

export function explorerAddressUrl(address, network) {
  return `${explorerBase(network)}/addresses/${encodeURIComponent(address || '')}`;
}
