import { useState, useCallback } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Search } from '../lib/icons.js';
import { apiUrl } from '../lib/apiBase';

// Branded 404. Guarded ambient aurora behind a centered hero, big glyph, one honest
// line, two btn-shimmer CTAs back into the working app. Lazy-loaded in App.jsx so this
// lives in its own chunk and never bloats the eager Explorer bundle.
export default function NotFound() {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(false);
  const [hits, setHits] = useState(null); // null = idle, [] = zero, [...] = matches
  const [err, setErr] = useState(null);

  // Submit hits the live /api/covenants?q= endpoint (same one Explorer uses). If a
  // single covenant comes back, jump straight to its detail page; multiple = render a
  // tiny suggestion list; zero = nudge to the Explorer.
  const onSubmit = useCallback(async (e) => {
    e.preventDefault();
    const term = q.trim();
    if (!term) return;
    setLoading(true);
    setErr(null);
    setHits(null);
    try {
      const r = await fetch(apiUrl(`/covenants?q=${encodeURIComponent(term)}&limit=10`));
      if (!r.ok) throw new Error('Lookup failed');
      const d = await r.json();
      if (!Array.isArray(d?.covenants)) throw new Error('Invalid response');
      const matches = d.covenants;
      if (matches.length === 1 && matches[0].tx_id) {
        navigate(`/covenant/${encodeURIComponent(matches[0].tx_id)}`);
        return;
      }
      setHits(matches);
    } catch {
      setErr('Search is unavailable. Try again shortly.');
    } finally {
      setLoading(false);
    }
  }, [q, navigate]);

  return (
    <div className="no-reading-column max-w-3xl mx-auto px-4 pt-16 pb-24 sm:pt-24 sm:pb-32 relative">
      <div className="relative z-10 flex flex-col items-center text-center">
        <div className="cx-nf-code" aria-hidden="true">404</div>
        <h1 className="mt-2 h-display text-white light:text-slate-900">
          Page not <span className="text-kaspa-green light:text-teal-700">found</span>
        </h1>
        <p className="lede mx-auto mt-4 max-w-xl">
          This page is not here. The link may be wrong, or the page may have moved.
        </p>

        <div className="cx-glass mt-8 w-full max-w-lg p-4 sm:p-5 text-left">
          <form onSubmit={onSubmit} className="flex gap-2" role="search">
            <label htmlFor="nf-search" className="sr-only">Search covenants</label>
            <div className="relative flex-1 min-w-0">
              <Search size={16} aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-white/45" />
              <input
                id="nf-search"
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Name or txid"
                className="w-full min-h-12 rounded-xl bg-white/[0.04] pl-10 pr-3 text-[15px] text-white placeholder:text-white/40 ring-1 ring-inset ring-white/10 focus:outline-none focus:ring-2 focus:ring-kaspa-green/60"
                autoComplete="off"
              />
            </div>
            <button type="submit" className="cx-btn cx-btn-mint shrink-0" disabled={loading || !q.trim()}>
              {loading ? 'Searching' : 'Search'}
            </button>
          </form>

          {/* Result panels: zero / many. Single-match navigates directly (no panel). */}
          {err && (
            <p role="alert" className="mt-3 text-[13px] text-rose-300">{err}</p>
          )}
          {hits && hits.length === 0 && !err && (
            <p className="mt-3 text-[13px] text-white/60">Nothing matched that search.</p>
          )}
          {hits && hits.length > 1 && (
            <ul className="mt-3 grid gap-1">
              {hits.slice(0, 8).map((c) => (
                <li key={c.tx_id}>
                  <Link
                    to={`/covenant/${encodeURIComponent(c.tx_id)}`}
                    className="flex min-h-11 items-center justify-between gap-3 rounded-xl px-3 text-sm hover:bg-white/[0.06] transition-colors"
                  >
                    <span className="truncate text-white font-medium">
                      {c.name || c.category || 'Covenant'}
                    </span>
                    <span className="shrink-0 text-xs text-white/50 font-mono">
                      {String(c.tx_id).slice(0, 12)}...
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
          <Link to="/" className="cx-btn cx-btn-mint">See live events</Link>
          <Link to="/sandbox" className="cx-btn cx-btn-ghost">Build your own Covenant</Link>
        </div>
      </div>
    </div>
  );
}
