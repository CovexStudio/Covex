import { addressHint } from '../lib/addressHint.js';
import { useState, useEffect } from 'react';
import { useParams, Link } from 'react-router-dom';
import { ArrowLeft, ExternalLink } from '../lib/routeIcons.js';
import CopyButton from '../components/CopyButton';
import { useWallet } from '../components/WalletContext';
import { checkedAmount, portfolioRows, portfolioWalk, portfolioSubtotal, portfolioHistory, matchPortfolio } from '../lib/portfolio.js';
import './portfolio.css';
import { deadlineMillis, mainnetAddress, onMainnet, walletOnMainnet, timestamp, usePersonalDisplay } from '../lib/personalDisplay.js';
import PersonalDisplay, { Stamp } from './PersonalDisplay.jsx';
import { explorerAddressUrl } from '../lib/explorer';
import { apiUrl } from '../lib/apiBase';
import { pacedFetch } from '../lib/edgeReadPace.js';
import { fundingState } from '../lib/covenantFunding.js';
import ProfileNames from '../components/ProfileNames';
import { readProfileNames, emptyNamesView, NAME_STATE_PRESENT, NAME_STATE_UNKNOWN } from '../lib/profileNames.js';
import {
  readTierStatus,
  formatRemainingSpan,
  tierStatusUnreachable,
  TIER_STATE_ACTIVE,
} from '../lib/paidStatus.js';

/*
 * Only an active paid tier is shown, and only as a short line. An address with no
 * tier, a lapsed tier, or a tier service that did not answer used to each get their
 * own sentence in the header. The owner asked that this page only show a name, a
 *.kas domain or a tier when one actually exists.
 */
function TierLine({ tier, display }) {
  if (!tier || tier.state !== TIER_STATE_ACTIVE || !tier.tier) return null;
  const at=deadlineMillis(tier.expiresAtIso);
  const remaining=tier.expiresInSecs>0&&formatRemainingSpan(tier.expiresInSecs)?.replace(/^\d+/,n=>display.count(Number(n)));

  return (
    <p data-testid="address-tier" data-state={tier.state} className="mt-2 text-[11px] text-kaspa-green">
      {tier.tier}
      {at&&<> until <Stamp display={display} at={at} deadline/></>}
      {remaining&&<> ({remaining} at last check)</>}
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
function AddressHistory({ events, failed, display }) {
  if (failed) {
    return (
      <div data-testid="address-history" data-state="unavailable" className="mt-8">
        <h2 className="text-sm font-semibold text-white light:text-slate-900 mb-2">Activity</h2>
        <p className="text-xs text-gray-400 light:text-slate-500">
          Couldn’t load recent activity.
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
            <Stamp display={display} at={timestamp(e.timestamp)}/>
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

export function PortfolioReading({ rows, display, at, failed, refreshing, onRefresh, changed, lastPage, repeated = 0 }) {
  const reason = {
    total:'The number of indexed covenants changed.',
    overlap:'An output also appears on another page.',
    membership:'The outputs on a page you visited changed.',
    revision:'The index could not confirm the same list and order.',
  }[changed];
  const {sompi,addresses} = rows.length ? portfolioSubtotal(rows) : {sompi:null};
  return <div className="pd-estimate">
    <p role={failed || changed ? 'alert' : 'status'}>
      {(failed || refreshing || changed) && 'Stale balances. '}
      {failed ? 'Refresh failed. ' : refreshing ? 'Refreshing. ' : ''}
      {changed && <>{reason} Showing the last reading for page {display.count(lastPage)}. Restart to avoid repeated or missing outputs. </>}
      Covex index read <Stamp display={display} at={at}/>.
    </p>
    {repeated > 0 && <p>{display.count(repeated)} {repeated === 1 ? 'entry refers' : 'entries refer'} to outputs already shown on earlier pages. Each output counts only on its first page.</p>}
    <p>Estimated subtotal on this page{' '}
      {sompi === null ? 'unavailable' : <>
        <strong><bdi lang={display.lang}>{display.kas(sompi)}</bdi> KAS</strong>
        {' '}across {display.count(addresses)} {addresses === 1 ? 'address' : 'addresses'}
      </>}.
      {' '}A balance does not establish a right to claim funds.
    </p>
    {sompi !== null && <details>
      <summary>How this estimate is calculated</summary>
      <p>Indexed balances total <bdi dir="ltr">{String(sompi)} sompi</bdi>. Each script address counts once, including rows hidden by filters. Checks can occur at different times.</p>
    </details>}
    <button type="button" className="cv-text-action" disabled={refreshing} onClick={onRefresh}>
      {changed ? 'Restart from page 1' : failed ? 'Retry' : 'Refresh portfolio'}
    </button>
  </div>;
}

/** Public page for any Kaspa address: the covenants it created, and their activity. */
export default function AddressPortfolio() {
  const { addr } = useParams();
  const { address, appNetwork, networkMismatch, network } = useWallet();
  if (!onMainnet(appNetwork)||!mainnetAddress(addr)) return <main className="cv-portfolio cv-public">
    <h1>Portfolio</h1>
    <p role="alert">This index requires a valid Kaspa mainnet address and the mainnet network.</p>
    <Link className="cv-text-action" to="/activity">My activity</Link>
  </main>;
  const own=addr===address&&!networkMismatch&&(network==null||walletOnMainnet(network));
  return <AddressView key={appNetwork + '/' + addr} network="mainnet" addr={addr} own={own} />;
}

function AddressView({ network, addr, own }) {
  const display=usePersonalDisplay();
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState('');
  const [state, setState] = useState('');
  const [attempt, retry] = useState(0);
  const [walk] = useState(portfolioWalk);
  const [accepted, setAccepted] = useState(null);
  const [changed, setChanged] = useState(null);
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
  const offset = page * 100;
  // During a normal page change, hide the old rows. If the responses overlap,
  // keep their last accepted timestamp and label the page they came from.
  const data = (changed || accepted?.offset === offset) ? accepted : null;
  const rows = data?.covenants || [];
  const matches = matchPortfolio(rows, search, state);
  const reset = () => { setSearch(''); setState(''); };
  const changePage = index => { setLoading(true); setLoadFailed(false); setPage(index); };
  const retryReads = () => {
    setLoading(true);
    setLoadFailed(false);
    setHistory(null);
    setHistoryFailed(false);
    retry(x => x + 1);
  };
  const restart = () => {
    walk.reset();
    reset();
    setPage(0);
    retryReads();
  };
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    const revision = walk.expected(offset);
    const params = new URLSearchParams({network,offset:String(offset)});
    if (revision) params.set('portfolio_revision',revision);
    fetch(apiUrl(`/address/${encodeURIComponent(addr)}?${params}`), { signal: controller.signal, cache:'no-store' })
      .then(async r => {
        if (revision && r.status === 409 && (await r.json()).code === 'portfolio_changed') {
          if (live) setChanged(walk.refuseRevision());
          return;
        }
        if (!r.ok) throw new Error('Address unavailable');
        const body = portfolioRows(await r.json(), addr, offset, network);
        if (!live) return;
        if (controller.signal.aborted) throw new Error('Address read timed out');
        const reason = walk.remember(body);
        setChanged(reason);
        if (!reason) {
          const covenants = walk.visible(body);
          setAccepted({...body,covenants,repeated:body.covenants.length-covenants.length,received:Date.now()});
        }
      })
      .catch(() => { if (live) setLoadFailed(true); })
      .finally(() => { clearTimeout(timeout); if (live) setLoading(false); });
    return () => { live = false; clearTimeout(timeout); controller.abort(); };
  }, [addr, network, offset, attempt, walk]);

  // The two kinds of name. Its own effect and its own state, because a resolver that cannot be
  // reached must not blank the covenants and a covenant outage must not blank the names.
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    const timeout = setTimeout(()=>controller.abort(),12000);
    fetch(apiUrl(`/profile/${encodeURIComponent(addr)}/names`), { signal:controller.signal })
      .then((r) => {if(!r.ok)throw new Error('Names unavailable');return r.json();})
      // readProfileNames grades every shape, including a refusal body that carries no name
      // keys at all, so nothing here has to guess what an absent key meant.
      .then((body) => { if (live) setNames(readProfileNames(body)); })
      .catch(() => { if (live) setNames(readProfileNames(null)); })
      .finally(() => clearTimeout(timeout));
    return () => { live = false; clearTimeout(timeout); controller.abort(); };
  }, [addr]);

  // Activity for THIS address: the events of the covenants it created. The backend does the
  // join; this page never assembles a history out of parts it happens to have.
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    fetch(apiUrl(`/events?address=${encodeURIComponent(addr)}&network=${network}&limit=20`), { signal: controller.signal })
      .then((r) => {
        if (!r.ok) throw new Error(`status ${r.status}`);
        return r.json();
      })
      .then((body) => { if(live)setHistory(portfolioHistory(body,addr)); })
      .catch(() => { if (live) setHistoryFailed(true); })
      .finally(() => clearTimeout(timeout));
    return () => { live = false; clearTimeout(timeout); controller.abort(); };
  }, [addr, network, attempt]);

  // Tier and expiry, read through the accounts track's single reader so this page cannot
  // invent a fifth reading of that contract. Only an active tier is rendered.
  useEffect(() => {
    let live = true;
    const controller=new AbortController();
    pacedFetch(apiUrl(`/paid-status?address=${encodeURIComponent(addr)}&network=${network}`), { signal: controller.signal }, { timeoutMs: 12000 })
      .then((r) => r.json())
      .then((body) => { if (live) setTier(readTierStatus(body)); })
      .catch(() => { if (live) setTier(tierStatusUnreachable('the tier service could not be reached')); });
    return () => { live = false; controller.abort(); };
  }, [addr, network]);

  return (
    <main className="cv-portfolio cv-public">
      <header className="cv-account-head">
        <Link to="/explore" aria-label="Back to Explorer" title="Back to Explorer" className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-xl border border-white/10 light:border-slate-200 text-gray-400 light:text-slate-500 hover:text-white light:hover:text-slate-900">
          <ArrowLeft size={18} aria-hidden="true" />
        </Link>
        <h1 data-title-plain>{own ? 'My portfolio' : 'Portfolio'}</h1>
      </header>
      <section className="cv-identity" aria-label="Public address">
        <div className="cv-address">
          <div className="cv-address-text">
          {addressHint(addr) !== addr && <span className="cv-address-caption">Shortened address</span>}
          <details>
            <summary title={addr} dir="ltr" aria-label={`Full portfolio address ending in ${addr.slice(-8)}`}>{addressHint(addr)}</summary>
            <code>{addr}</code>
          </details>
          </div>
          <CopyButton value={addr} label="Copy address" size={16} />
        </div>
          <a
            href={explorerAddressUrl(addr, network)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 text-[11px] text-gray-400 light:text-slate-500 hover:text-kaspa-green light:hover:text-kaspa-green transition-colors"
            aria-label="View on explorer"
            title="Open this address on the Kaspa block explorer"
          >
            <span className="hidden min-[440px]:inline">View on explorer</span>
            <span className="hidden min-[360px]:max-[440px]:inline">Explorer</span>
            <ExternalLink size={16} aria-hidden="true" />
          </a>
        <ProfileNames view={presentNamesView(names)} />
        <TierLine tier={tier} display={display} />
      </section>
      <section aria-labelledby="created-title">
        <div className="cv-list-header">
          <h2 data-title-plain id="created-title">Created covenants</h2>
          {data && !loading && !changed && <span>{display.count(data.total_covenants)} indexed</span>}
        </div>
        {data && (rows.length > 1 || search || state) && !loading && <div className="cv-filter">
          <input type="search" value={search} onChange={e => setSearch(e.target.value)}
            autoComplete="off" maxLength={128} aria-label="Search covenants on this page" placeholder={data.total_covenants > 100 ? 'Search this page' : 'Search by name, type or ID'} />
          <select aria-label="Filter by balance" value={state} onChange={e => setState(e.target.value)}>
            <option value="">All balances</option><option value="funded">Funded</option><option value="empty">Empty</option><option value="unverified">Not verified</option>
          </select>
        </div>}
        {(!!rows.length || !!data?.repeated) && <PortfolioReading rows={rows} repeated={data.repeated} display={display} at={data.received}
          failed={loadFailed} refreshing={loading} changed={changed} lastPage={data.offset / 100 + 1}
          onRefresh={changed ? restart : retryReads}/>}
        {!!rows.length && !loading && (search||state) && <div className="cv-account-pager">
          <span role="status">{display.count(matches.length)} of {display.count(rows.length)} on this page</span>
          {matches.length>0&&<button type="button" className="cv-text-action" onClick={reset}>Clear filters</button>}
        </div>}
      {loading ? (
        <div role="status" className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          <span className="sr-only">Reading the public portfolio</span>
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
      ) : !rows.length && data?.repeated ? null : loadFailed && !rows.length ? (
        <div className="cv-empty" data-testid="address-load-failed" role="alert">
          <h3 data-title-plain>Couldn’t load this portfolio</h3><p>Check your connection and try again.</p>
          <button type="button" className="cv-text-action" onClick={retryReads}>Retry</button>
        </div>
      ) : !rows.length ? (
        <div className="cv-empty" data-testid="address-empty">
          <h3 data-title-plain>{offset ? 'No more covenants' : 'No covenants yet.'}</h3>
          <p>Only covenants indexed for this creator address appear here.</p>
          <Link className="cv-primary" to="/sandbox">Build a covenant</Link>
        </div>
      ) : !matches.length ? (
        <div className="cv-empty" role="status"><h3 data-title-plain>No matches</h3>
          <button type="button" className="cv-text-action" onClick={reset}>Clear filters</button>
        </div>
      ) : (
        <ul className="cv-contracts" data-testid="portfolio-list">
          {matches.map(c => {
            const amount = checkedAmount(c, display);
            const summary = c.description || c.full_logic_summary;
            return <li key={c.tx_id}>
              <Link to={`/covenant/${encodeURIComponent(c.tx_id)}`}>
                <div>
                  <h3 data-title-plain>{c.name || c.covenant_type || 'Covenant'}</h3>
                  {c.category && <p>{c.category}</p>}<code className="cv-contract-id" dir="ltr">{c.tx_id}</code>
                  {summary && <span className="cv-short-description">{summary}</span>}
                </div>
                <div className="cv-account-value">
                  {amount === null ? <span>Balance not verified</span> : <>
                    <strong><bdi dir="ltr">{fundingState(c)==='funded'?'≈ ':''}<bdi lang={display.lang}>{amount}</bdi> KAS</bdi></strong>
                    <span>{loadFailed && 'Last check · '}{fundingState(c) === 'empty' ? 'Empty' : 'Funded'}</span>
                  </>}
                  <Stamp display={display} at={timestamp(c.balance_checked_at)}/>
                </div>
              </Link>
            </li>;
          })}
        </ul>
      )}
      {!changed && (page > 0 || data?.total_covenants > 100) &&
        <nav className="cv-account-pager" aria-label="Portfolio pages">
          <button disabled={page === 0 || loading} onClick={() => changePage(page-1)}>Previous</button>
          <span>Page {display.count(page + 1)}</span>
          <button disabled={loading || !(offset + 100 < data?.total_covenants)} onClick={() => changePage(page+1)}>Next</button>
        </nav>}
      </section>
      <AddressHistory display={display} events={history} failed={historyFailed} />
      {historyFailed && !loadFailed && <button className="cv-text-action" onClick={retryReads}>Retry activity</button>}
      {own && <Link className="cv-text-action" to="/studio/my-covenants">My covenants</Link>}
      <PersonalDisplay display={display}/>
    </main>
  );
}
