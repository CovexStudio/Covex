// One-way latch for this document. Never attempt to cancel a request already
// handed to a provider. Reloading is the user's choice after checking status.
const listeners = new Set();
let stale = false;
export const siteNeedsReload = () => stale;
export function watchSiteUpdates(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function flagSiteUpdate() {
  if (stale) return;
  stale = true;
  for (const listener of listeners) listener();
}
export const updateReason = 'Reload Covex before a new wallet request. Check any pending transfer in your wallet first.';
export function requireCurrentSite() {
  if (stale) throw Object.assign(new Error(updateReason), { beforeDispatch:true });
}
