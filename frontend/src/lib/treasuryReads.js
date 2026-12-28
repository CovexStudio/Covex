import { balancePayload, sompiValue } from './savedCovenants.js';
import { legacyKasDecimal, lockedSompiFromKas } from './deployQuote.js';
import { isNodeBusy, pacedFetch } from './edgeReadPace.js';

function valid(data) {
  return data !== null && typeof data === 'object' && !Array.isArray(data) &&
    !data.error && (!('network' in data) || data.network === 'mainnet') &&
    (!('stale' in data) || data.stale === false) &&
    ['ok', 'success'].every(key => !(key in data) || data[key] === true);
}

export async function treasuryBalance(response, address) {
  if (!response.ok) return null;
  const data = await balancePayload(response);
  return valid(data) && data.network === 'mainnet' && data.address === address
    ? sompiValue(data.balance) : null;
}

// During a rolling upgrade the old server only supplies KAS. Preserve its
// decimal token where supported. Never round a ninth place down to eight.
async function paymentData(response) {
  if (!response.ok) return null;
  const body = await response.text();
  if (body.length > 2_000_000) return null;
  const data = JSON.parse(body, (key, value, context) => {
    if ((key === 'amount_kaspa' || key === 'treasury_inflow_kas') && typeof value === 'number') {
      if (!context?.source) return legacyKasDecimal(value);
      const tiny = /^(\d)(?:\.(\d+))?e-([78])$/i.exec(context.source);
      if (tiny) return '0.' + '0'.repeat(Number(tiny[3]) - 1) + tiny[1] + (tiny[2] || '');
      return context.source;
    }
    return value;
  });
  return valid(data) ? data : null;
}

export async function treasuryInflow(response) {
  const data = await paymentData(response);
  const summary = data?.summary;
  if (!valid(summary)) return null;
  if (!('treasury_inflow_sompi' in summary)) return lockedSompiFromKas(summary.treasury_inflow_kas);
  // A lifetime sum can exceed a single coin's u64. PostgreSQL SUM(bigint)
  // is numeric, with at most bigint row count times bigint amount.
  const text = summary.treasury_inflow_sompi;
  return typeof text === 'string' && /^(0|[1-9]\d{0,37})$/.test(text) ? BigInt(text) : null;
}

export async function treasuryHistory(response) {
  const data = await paymentData(response);
  if (!Array.isArray(data?.events)) return false;
  const rows = [];
  const seen = new Set();
  for (const event of data.events) {
    if (!valid(event) || typeof event.event_type !== 'string') return false;
    if (event.event_type !== 'tier_upgraded') continue;
    const tx = event.covenant_id;
    if (typeof tx !== 'string' || !/^[0-9a-f]{64}$/.test(tx) || seen.has(tx) ||
        typeof event.detail !== 'string' || !event.detail.trim()) return false;
    seen.add(tx);
    const sompi = 'amount_sompi' in event ? sompiValue(event.amount_sompi)
      : lockedSompiFromKas(event.amount_kaspa);
    rows.push({ ...event, sompi });
  }
  return rows;
}

// Tie a deadline to body consumption too. Headers may arrive before a
// stalled body, and a response for an unmounted page must never win.
export function readTreasury(url, decode, receive, unavailable) {
  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(() => {
    controller.abort();
    receive(unavailable(false));
  }, 30000);
  pacedFetch(url, { signal }, { timeoutMs: 12000 })
    .then(async response => {
      const value = response.ok ? await decode(response) : null;
      if (!signal.aborted) receive(value ?? unavailable(isNodeBusy(response.status)));
    })
    .catch(() => { if (!signal.aborted) receive(unavailable(false)); })
    .finally(() => clearTimeout(timer));
  return () => {
    clearTimeout(timer);
    controller.abort();
  };
}
