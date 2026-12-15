import { useEffect, useState } from 'react';
import { apiUrl } from '../lib/apiBase.js';

export default function SignedPriceView({ symbol, strike, caption }) {
  const [quote, setQuote] = useState(null);
  useEffect(() => {
    let stop = false;
    const pull = () => {
      fetch(apiUrl(`/attestor/feed/${encodeURIComponent(symbol)}`))
        .then((r) => (r.ok ? r.json() : Promise.reject()))
        .then((feed) => {
          if (stop) return;
          const rnd = (feed && feed.round) || {};
          let price = Number(rnd.price);
          if (!Number.isFinite(price) && rnd.price_e8 != null) price = Number(rnd.price_e8) / 1e8;
          if (!Number.isFinite(price) || price <= 0) return;
          setQuote({ price, fresh: feed.fresh === true, age: feed.age_seconds });
        })
        .catch(() => {});
    };
    pull();
    const t = setInterval(pull, 15000);
    return () => { stop = true; clearInterval(t); };
  }, [symbol]);
  const digits = String(symbol).indexOf('KAS') >= 0 ? 5 : 2;
  const n = quote && quote.price;
  const strikeN = Number(strike);
  return (
    <div className="cvx-panel rounded-2xl p-5 text-center">
      <p className="text-[10px] uppercase tracking-widest font-bold cvx-faint">{symbol}</p>
      <p className="text-3xl font-black text-white light:text-slate-900 mt-1 tabular-nums">
        {Number.isFinite(n) ? n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits }) : 'Unavailable'}
      </p>
      {Number.isFinite(n) && Number.isFinite(strikeN) && strikeN > 0 ? (
        <p className="text-xs cvx-muted mt-2">{n >= strikeN ? 'Above' : 'Below'} {strikeN.toLocaleString('en-US')}, {quote.fresh ? 'fresh' : 'stale'}</p>
      ) : (
        <p className="text-xs cvx-muted mt-2">{quote ? (quote.fresh ? 'Fresh signed quote' : 'Stale quote') : 'Waiting for a signed quote'}</p>
      )}
      {caption ? <p className="text-[11px] cvx-faint mt-3">{caption}</p> : null}
    </div>
  );
}
