import { useState, useEffect } from 'react';
import { useParams, Link } from 'react-router-dom';
import { ArrowLeft, ExternalLink } from '../lib/routeIcons.js';
import CopyButton from '../components/CopyButton';
import { Button } from '../components/ui/Button';
import { explorerAddressUrl } from '../lib/explorer';
import { apiUrl } from '../lib/apiBase';
import { pacedFetch } from '../lib/edgeReadPace.js';
import { displayBalanceKas, formatBalanceKas, fundingState, UNVERIFIED } from '../lib/covenantFunding.js';
import { truncateMiddle } from '../lib/format.js';
import ProfileNames from '../components/ProfileNames';
import { readProfileNames, emptyNamesView, NAME_STATE_PRESENT, NAME_STATE_UNKNOWN } from '../lib/profileNames.js';
import {
  readTierStatus,
  formatUtcInstant,
  formatRemainingSpan,
  tierStatusUnreachable,
  TIER_STATE_ACTIVE,
} from '../lib/paidStatus.js';

/*
 * Only an active paid tier is shown, and only as a short line. An address with no
 * tier, a lapsed tier, or a tier service that did not answer used to each get their
 * own sentence in the header. The owner asked that this page only show a name, a
 * .kas domain or a tier when one actually exists.
 */
function TierLine({ tier }) {
  if (!tier || tier.state !== TIER_STATE_ACTIVE) return null;

  return (
    <p data-testid="address-tier" data-state={tier.state} className="mt-2 text-[11px] text-kaspa-green">
      {tier.tier}
      {tier.expiresAtIso ? ` until ${formatUtcInstant(tier.expiresAtIso)}` : ''}
      {Number.isFinite(tier.expiresInSecs) ? ` (${formatRemainingSpan(tier.expiresInSecs)} left)` : ''}
    </p>
  );
}

/*
 * Names are shown only when one is actually present. Passing unknown for every other
 * slot lets ProfileNames keep its own present-name markup (and the two kinds stay
 * visually distinct) without rendering "has not chosen a name" or a resolver excuse.
 */
function presentNamesView(view) {
  if (!view) return emptyNamesView();
  const onlyPresent = (slot) =>
    slot && slot.state === NAME_STATE_PRESENT
      ? slot
      : { ...(slot || {}), state: NAME_STATE_UNKNOWN };
  return {
    ...view,
    selfChosen: onlyPresent(view.selfChosen),
    attested: onlyPresent(view.attested),
  };
}

/*
 * Activity for this address: the events of the covenants it created, newest first.
 *
 * A read that could not be answered says so. An empty answer renders nothing, so an
 * address with no activity is not given a second empty card under the covenant list.
 * Every field shown comes from the row. `detail` is a free-text column classified
 * user-supplied in the field inventory, so it is rendered as plain text and never as
 * markup, never in a link.
 */
function AddressHistory({ events, failed }) {
  if (failed) {
    return (
      <div data-testid="address-history" data-state="unavailable" className="mt-8">
        <h2 className="text-sm font-semibold text-white light:text-slate-900 mb-2">Activity</h2>
        <p className="text-xs text-gray-400 light:text-slate-500">
          This service could not read the activity for this address just now, so none is shown.
        </p>
      </div>
    );
  }
  if (!Array.isArray(events) || events.length === 0) return null;

  return (
    <div data-testid="address-history" data-state="present" className="mt-8">
      <h2 className="text-sm font-semibold text-white light:text-slate-900 mb-3">Activity</h2>
      <ul className="flex flex-col gap-2">
        {events.map((e) => (
          <li
            key={e.id}
            data-testid="address-history-row"
            className="rounded-xl border border-white/10 light:border-slate-200 px-3 py-2"
          >
            <div className="text-xs font-mono uppercase tracking-wider text-kaspa-green">
              {e.event_type}
            </div>
            {e.covenant_id && (
              <Link
                to={`/covenant/${encodeURIComponent(e.covenant_id)}`}
                className="mt-0.5 block min-w-0 break-all text-xs font-mono text-gray-400 light:text-slate-500 hover:text-white light:hover:text-slate-900"
              >
                {e.covenant_id}
              </Link>
            )}
            {e.detail && (
              <p className="mt-0.5 text-xs text-gray-400 light:text-slate-500 break-words">
                {e.detail}
              </p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Public page for any Kaspa address: the covenants it created, and their activity. */
export default function AddressPortfolio() {
  const { addr } = useParams();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  // A FAILED load and an address with nothing on it are different facts. Before this the page
  // had no error state at all, so `.catch(() => setData(null))` sent both down the same branch
  // and an outage rendered as an empty address, which is a claim about the address that
  // nothing had checked.
  const [loadFailed, setLoadFailed] = useState(false);
  const [names, setNames] = useState(() => emptyNamesView());
  const [tier, setTier] = useState(null);
  // History is its own read with its own three outcomes: not asked, answered (possibly with
  // nothing), and could not answer. `null` is not-asked; an array is an answer, empty or not.
  const [history, setHistory] = useState(null);
  const [historyFailed, setHistoryFailed] = useState(false);
  const network = localStorage.getItem('kaspaNetwork') || 'mainnet';

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync/reset inside this effect (data-fetch loading reset, dependency-change reset, or external-event handler); React Compiler perf advisory, not a render-loop bug; tests cover the behavior
    setLoading(true);
    setLoadFailed(false);
    fetch(apiUrl(`/address/${encodeURIComponent(addr)}?network=${network}`))
      .then((r) => {
        if (!r.ok) throw new Error(`status ${r.status}`);
        return r.json();
      })
      .then((body) => {
        setData(body);
        setLoadFailed(false);
      })
      .catch(() => {
        setData(null);
        setLoadFailed(true);
      })
      .finally(() => setLoading(false));
  }, [addr, network]);

  // The two kinds of name. Its own effect and its own state, because a resolver that cannot be
  // reached must not blank the covenants and a covenant outage must not blank the names.
  useEffect(() => {
    let live = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- resetting to "nothing asked yet" when the address changes; the unknown state renders nothing, which is the point
    setNames(emptyNamesView());
    fetch(apiUrl(`/profile/${encodeURIComponent(addr)}/names`))
      .then((r) => r.json())
      // readProfileNames grades every shape, including a refusal body that carries no name
      // keys at all, so nothing here has to guess what an absent key meant.
      .then((body) => { if (live) setNames(readProfileNames(body)); })
      .catch(() => { if (live) setNames(readProfileNames(null)); })
      .finally(() => {});
    return () => { live = false; };
  }, [addr]);

  // Activity for THIS address: the events of the covenants it created. The backend does the
  // join; this page never assembles a history out of parts it happens to have.
  useEffect(() => {
    let live = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset to "nothing asked yet" on address change
    setHistory(null);
    setHistoryFailed(false);
    fetch(apiUrl(`/events?address=${encodeURIComponent(addr)}&network=${network}&limit=20`))
      .then((r) => {
        if (!r.ok) throw new Error(`status ${r.status}`);
        return r.json();
      })
      .then((body) => {
        if (!live) return;
        // An error body carries an `error` key and an empty list. Reading that as "no
        // activity" would be a claim about the address that nothing checked.
        if (!body || typeof body !== 'object' || body.error || !Array.isArray(body.events)) {
          setHistoryFailed(true);
          return;
        }
        setHistory(body.events);
      })
      .catch(() => { if (live) setHistoryFailed(true); })
      .finally(() => {});
    return () => { live = false; };
  }, [addr, network]);

  // Tier and expiry, read through the accounts track's single reader so this page cannot
  // invent a fifth reading of that contract. Only an active tier is rendered.
  useEffect(() => {
    let live = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- same reset-on-address-change as above
    setTier(null);
    pacedFetch(apiUrl(`/paid-status?address=${encodeURIComponent(addr)}&network=${network}`), {}, { timeoutMs: 12000 })
      .then((r) => r.json())
      .then((body) => { if (live) setTier(readTierStatus(body)); })
      .catch(() => { if (live) setTier(tierStatusUnreachable('the tier service could not be reached')); })
      .finally(() => {});
    return () => { live = false; };
  }, [addr, network]);

  return (
    <div className="relative max-w-5xl mx-auto px-4 sm:px-6 py-10">
      <div className="relative z-10">
      <Link to="/" aria-label="Back to Explorer" title="Back to Explorer" className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-xl border border-white/10 light:border-slate-200 text-gray-400 light:text-slate-500 hover:text-white light:hover:text-slate-900 mb-6">
        <ArrowLeft size={18} aria-hidden="true" />
      </Link>

      <div className="rounded-2xl border border-white/10 light:border-slate-200 p-5 sm:p-6 mb-8">
        <h1 className="text-lg sm:text-xl font-semibold text-white light:text-slate-900 mb-3 font-mono break-all" title={addr}>
          {truncateMiddle(addr, 12, 6)}
        </h1>
        <div className="flex min-w-0 items-center gap-1.5 text-xs font-mono text-gray-400 light:text-slate-500">
          <span className="min-w-0 truncate whitespace-nowrap" title={addr}>{addr}</span>
          <CopyButton value={addr} label="Copy address" size={12} className="mt-0.5" />
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <a
            href={explorerAddressUrl(addr, network)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-1 text-[11px] text-gray-400 light:text-slate-500 hover:text-kaspa-green light:hover:text-kaspa-green transition-colors"
            title="Open this address on the Kaspa block explorer"
          >
            View on explorer <ExternalLink size={11} aria-hidden="true" />
          </a>
        </div>

        {/* Names and an active tier sit inside the header and outside the three-way branch
            below, so they render whether or not this address has any covenants and whether
            or not the covenant load succeeded. The address above them is always the
            canonical one: a name is a label beside an address, never instead of one. */}
        <ProfileNames view={presentNamesView(names)} />
        <TierLine tier={tier} />
      </div>

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[0, 1, 2].map((i) => (
            <div key={i} className="rounded-2xl border border-white/10 light:border-slate-200 p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="skeleton h-4 w-32" />
                <div className="skeleton h-4 w-16 shrink-0" />
              </div>
              <div className="skeleton h-3 w-full" />
              <div className="skeleton h-3 w-2/3" />
            </div>
          ))}
        </div>
      ) : loadFailed ? (
        <div data-testid="address-load-failed">
          <p className="text-sm text-gray-400 light:text-slate-600 break-words">
            This service could not read this address just now.
          </p>
        </div>
      ) : !data || (data.covenants || []).length === 0 ? (
        <div data-testid="address-empty">
          <p className="text-sm text-gray-400 light:text-slate-600 mb-4">No covenants yet.</p>
          <Button asChild>
            <Link to="/sandbox">
              Build a covenant
            </Link>
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {data.covenants.map((c) => (
            <Link
              key={c.tx_id}
              to={`/covenant/${encodeURIComponent(c.tx_id)}`}
              className="rounded-2xl border border-white/10 light:border-slate-200 p-5 hover:border-kaspa-green/30"
            >
              <div className="flex items-center justify-between gap-2 mb-2">
                <span className="font-semibold text-white light:text-slate-900 truncate min-w-0">{c.name || c.covenant_type || 'Covenant'}</span>
                {/* The card figure is the VERIFIED balance. An unchecked covenant says so
                    instead of printing its deploy-time amount as though it were holdings. */}
                {fundingState(c) === UNVERIFIED ? (
                  <span className="text-xs font-mono text-gray-500 light:text-slate-500 shrink-0" title="Nobody has checked this covenant's balance against the chain yet.">
                    not verified
                  </span>
                ) : (
                  <span className={`text-xs font-mono shrink-0 ${displayBalanceKas(c) > 0 ? 'text-kaspa-green' : 'text-gray-500 light:text-slate-500'}`}>
                    {formatBalanceKas(displayBalanceKas(c))} KAS
                  </span>
                )}
              </div>
              <p className="text-xs text-gray-400 light:text-slate-500 line-clamp-2 break-words mb-3">{c.description || c.full_logic_summary || 'On-chain Kaspa covenant.'}</p>
              <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-gray-500">
                <span className="truncate min-w-0">{c.category}</span>
                <span className={`shrink-0 ${c.verified_tier !== 'FREE' ? 'text-amber-300 light:text-amber-600' : ''}`}>{c.verified_tier}</span>
              </div>
            </Link>
          ))}
        </div>
      )}

      <AddressHistory events={history} failed={historyFailed} />
      </div>
    </div>
  );
}
