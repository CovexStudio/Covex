import { holdingKas } from './explorerResponse.js';
import { uint64, safeUint } from './exactUint.js';

// Only the header shortens amounts. Drop excess digits in integer sompi, so
// the displayed number never exceeds the reported balance by even one sompi.
export function walletBalanceText(sompi) {
  const amount = uint64(sompi);
  if (amount === null) return null;
  const exact = holdingKas(amount);
  const compact = amount > 0n && amount < 1000000n ? '<0.01'
    : holdingKas(amount - amount % 1000000n);
  return { compact, exact };
}

export function narrowBalanceText(sompi) {
  const amount = uint64(sompi);
  if (amount === null) return null;
  for (const [scale, suffix] of [[1000000000n,'B'],[1000000n,'M'],[1000n,'K']]) {
    if (amount >= scale * 100000000n) return walletBalanceText(amount / scale).compact + suffix;
  }
  return walletBalanceText(amount).compact;
}

// Providers may report separate categories. They can overlap, so never add
// pending receipts or subtract reservations from a provider's available value.
// The node reports an address total, not a wallet's spendable balance.
export function walletBalanceReport(data, node = false) {
  if (!data || data.error || data.network_unsupported || data.stale || data.unavailable) return null;
  const source = node ? 'balance' : data.available != null ? 'available' : 'confirmed';
  const amount = uint64(node ? data.balance ?? data.balance_sompi : data[source]);
  const estimated = data.estimated === true || data.is_estimate === true;
  const label = { balance:'On-chain balance', available:'Available', confirmed:'Confirmed' }[source];
  const details = [];
  if (!node) {
    // Providers can report a larger total than the spendable amount. Keep
    // both exact readings without implying that the difference is pending.
    for (const [key, name] of [['confirmed','Confirmed'],['total','Total']]) {
      const other = uint64(data[key]);
      if (amount !== null && other !== null && other !== amount) {
        details.push({ label:name, amount:holdingKas(other) });
      }
    }
    for (const [key, name] of [['pending','Pending'],['reserved','Reserved'],['unconfirmed','Unconfirmed']]) {
      if (!Object.hasOwn(data, key)) continue;
      const value = uint64(data[key]);
      if (value === 0n) continue;
      details.push({ label:name, amount:value === null ? null : holdingKas(value) });
    }
  }
  if (amount === null && !details.length) return null;
  return { label, estimated, details, sompi:amount?.toString() ?? null,
    numeric:estimated ? null : safeUint(amount) };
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

// Help on mobile may open on a recovery, source or co-signing route. Only
// public event paths belong on the clipboard, never a query or a fragment.
export function mobileEventUrl(location) {
  const path = location?.pathname;
  if (typeof path !== 'string' || !location.origin) return '';
  const covenant = /^\/covenant\/[a-f0-9]{64}\/?$/i;
  const event = /^\/(?:covenant\/e|(?:studio\/)?c)\/[a-f0-9]{64}(?:\/[a-f0-9]{64})?\/?$/i;
  const game = /^\/(?:studio\/)?c\/(?:raffle\/[a-f0-9]{64}|chess\/[a-f0-9]{64}\/[a-f0-9]{64})\/?$/i;
  if (![covenant,event,game].some(rule=>rule.test(path))) return '';
  try {
    const origin = new URL(location.origin);
    return origin.origin === location.origin && /^https?:$/.test(origin.protocol) ? origin.origin + path : '';
  } catch { return ''; }
}
