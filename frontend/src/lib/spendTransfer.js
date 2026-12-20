// A tab-local, one-use transfer. Only a random reference enters route state.
// Reload requires the original file. Never persist a witness in a URL or draft.
let pending;
export function transferSpend(file, scope) {
  const token=crypto.randomUUID();
  clearTimeout(pending?.timer);
  pending={file,scope,token,timer:setTimeout(()=>{pending=undefined;},30000)};
  return token;
}
export function receiveSpend(token, scope) {
  if (!token || token!==pending?.token) return '';
  const row=pending;
  clearTimeout(row.timer);
  pending=undefined;
  return row.scope===scope ? row.file : '';
}
export const spendScope=w=>JSON.stringify([w?.appNetwork,w?.network,w?.activeWalletId,w?.address]);
