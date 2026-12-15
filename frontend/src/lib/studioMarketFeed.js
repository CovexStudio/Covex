// Read-only display quotes for Studio preview and live event pages.
// Signed display quotes when a covenant asks for BTC-USD/KAS-USD. Not settlement.
import { apiUrl } from './apiBase.js';

export const STUDIO_MARKET_SYMBOLS = Object.freeze(['BTC-USD', 'ETH-USD', 'KAS-USD']);
export const SIGNED_FEED_BASE = apiUrl('/attestor/feed/');

export function inferEventFeedSymbol(event) {
  const explicit = resolveMarketSymbol({
    symbol: event?.feed_symbol || event?.symbol,
    strike: event?.strike,
    url: event?.feed_url || event?.url,
  });
  if (explicit) return explicit;
  const text = `${event?.display_name || ''} ${event?.question || ''} ${event?.name || ''}`;
  if (/kaspa|\bkas\b/i.test(text)) return 'KAS-USD';
  if (/bitcoin|\bbtc\b/i.test(text)) return 'BTC-USD';
  if (/ethereum|\beth\b/i.test(text)) return 'ETH-USD';
  return '';
}

export function resolveMarketSymbol({ symbol, strike, url } = {}) {
  const raw = String(symbol || '').trim().toUpperCase().replace(/\s+/g, '');
  if (raw === 'BTC-USD' || raw === 'BTCUSD' || raw === 'BTC' || raw === 'XBT-USD' || raw === 'XBTUSD') return 'BTC-USD';
  if (raw === 'ETH-USD' || raw === 'ETHUSD' || raw === 'ETH') return 'ETH-USD';
  if (raw === 'KAS-USD' || raw === 'KASUSD' || raw === 'KAS') return 'KAS-USD';
  const n = Number(strike);
  if (Number.isFinite(n) && n >= 100) return 'BTC-USD';
  if (Number.isFinite(n) && n > 0 && n < 10) return 'KAS-USD';
  if (/kaspa\.org\/info\/price/i.test(String(url || ''))) return 'KAS-USD';
  return '';
}

function quoteFromSignedFeed(symbol, feed) {
  const rnd = (feed && feed.round) || {};
  let price = Number(rnd.price);
  if (!Number.isFinite(price) && rnd.price_e8 != null) price = Number(rnd.price_e8) / 1e8;
  if (!Number.isFinite(price) || price <= 0) throw new Error('quote has no valid price');
  const age = feed.age_seconds;
  const names = Array.isArray(rnd.used_names) ? rnd.used_names.filter(Boolean) : [];
  return {
    type: 'COVENANT_PRICE',
    symbol,
    price,
    source: 'signed feed',
    fresh: feed.fresh === true,
    age_seconds: typeof age === 'number' && Number.isFinite(age) && age >= 0 ? age : null,
    sources_used: rnd.sources_used,
    sources_available: rnd.sources_available,
    spread_bps: rnd.spread_bps,
    used_names: names,
  };
}

export async function fetchStudioMarketQuote(symbol, signal) {
  const resolved = resolveMarketSymbol({ symbol }) || String(symbol || '').toUpperCase();
  if (!STUDIO_MARKET_SYMBOLS.includes(resolved)) throw new Error('Unsupported Studio market symbol');
  const response = await fetch(SIGNED_FEED_BASE + encodeURIComponent(resolved), { signal });
  if (!response.ok) throw new Error('quote unavailable');
  return quoteFromSignedFeed(resolved, await response.json());
}
