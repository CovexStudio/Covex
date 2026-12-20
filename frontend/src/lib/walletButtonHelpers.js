import { formatHoldingKas, holdingKas } from './explorerResponse.js';

// Keep tiny nonzero holdings visible on the compact trigger. The open panel
// always shows the exact amount, including the last sompi.
export function walletBalanceText(sompi) {
  if (!Number.isSafeInteger(sompi) || sompi < 0) return null;
  const exact = holdingKas(sompi);
  const compact = sompi > 0 && sompi < 1000000 ? '<0.01'
    : (sompi % 1000000 ? '≈' : '') + formatHoldingKas(sompi);
  return { compact, exact };
}

// One drawer per open request. Exported for the unit test.
const drawerOpeners = [];
export function dispatchDrawerOpen() {
  if (!drawerOpeners.length) return false;
  const pick = drawerOpeners.find((entry) => {
    try { return entry.visible(); } catch { return false; }
  }) || drawerOpeners[drawerOpeners.length - 1];
  pick.open();
  return true;
}
export function registerDrawerOpener(entry) {
  drawerOpeners.push(entry);
  if (drawerOpeners.length === 1 && typeof window !== 'undefined') window.addEventListener('covex:open-wallet-drawer', dispatchDrawerOpen);
  return () => {
    const i = drawerOpeners.indexOf(entry);
    if (i >= 0) drawerOpeners.splice(i, 1);
    if (!drawerOpeners.length && typeof window !== 'undefined') window.removeEventListener('covex:open-wallet-drawer', dispatchDrawerOpen);
  };
}
