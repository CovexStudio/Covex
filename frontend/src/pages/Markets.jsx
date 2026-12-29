import { explorerTxUrl } from '../lib/explorer.js';
import { prepareFunding, requestDeploySignature, submitPreparedDeploy } from '../lib/deploySubmission.js';
import { localRecordUnsaved, unsavedRecordMessage } from '../lib/ledger/broadcastRecord.js';
import { uint64 } from '../lib/exactUint.js';
import { exactKasFromSompi } from '../lib/deployQuote.js';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
const PuckSurface = lazy(() => import('../lib/PuckSurface'));
import { useWalletReview } from '../components/useWalletReview.js';
import { prepareWalletSpend, reviewWalletSpend, postSubmitSigned, withSignerXonly } from '../lib/p2shSubmit.js';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { useWallet } from '../components/WalletContext';
import { apiUrl } from '../lib/apiBase.js';
import { usePlacementClock } from '../lib/usePlacementClock.js';
import { activePlacementRank } from '../lib/explorerSort.js';
import { pacedFetch } from '../lib/edgeReadPace.js';
import { attachCreatorPlacements, placementFromPaidStatus, readPlacementStatus, sortStudioEventMarkets } from '../lib/eventOrder.js';
import EventCreatorMark from '../components/EventCreatorMark.jsx';
import EventChrome from '../components/EventChrome.jsx';
import GreenWord from '../components/GreenWord.jsx';
import EventPhoto from '../components/EventPhoto.jsx';
import { namedEventArt } from '../components/EventStudioCard.jsx';
import { missingEventPhoto } from '../lib/eventPhoto.js';
import { CREATOR_FRAME_SRC, sendCreatorDocument } from '../lib/creatorFrame.js';
import { trustedCreatorMessage } from '../lib/creatorMessageSource.js';
import { fundingKeyXonly, intendedDeployRedeemHex } from '../lib/redeemer/intendedDeployRedeem';
import {
  canOfferMarketRefund,
  verifiedMarketPools,
  marketDeployOutpointIndex,
  marketCapabilities,
  marketLifecycleLabel,
  marketStakeSompi,
  splitMarketListRows,
  signMarketCreation,
  signMarketFreeze,
  signMarketJoin,
} from '../lib/marketOwnership.js';
import { COVENANT_ACTION_EVENT } from '../lib/studioAction.js';
import { adaptLegacyStudioDocument } from '../lib/studioDocument.js';
import { inferEventFeedSymbol } from '../lib/studioMarketFeed.js';
import {
  eventAllowsBuy,
  eventStatusLabel,
  overlayStatusOnStudioLive,
  readEventProjection,
} from '../lib/eventLifecycle.js';

// Same bytes as deployLocks ROSTER_FUND_CLOSED.parimutuel_bid. This page does not import that module.
const PARIMUTUEL_RECOVERY_ONLY_REASON = 'This kind is recovery-only. New locks, joins and settlement broadcasts are disabled. Locked holders keep the CSV refund path.';
// The API can still report funding as enabled. This page does not offer those actions.
const MARKET_ACTIONS_OFFERED = false;
const ROSTER_FLAG_NOTE = 'This response reports new funding as enabled. New tickets and new markets stay closed on this page.';

function rosterDisclosure(reason) {
  return {
    text: PARIMUTUEL_RECOVERY_ONLY_REASON,
    source: reason === PARIMUTUEL_RECOVERY_ONLY_REASON ? 'server' : 'local',
  };
}

function rosterStatusLabel(market) {
  const projected = eventStatusLabel(readEventProjection(market));
  if (!MARKET_ACTIONS_OFFERED && projected === 'Open for tickets') return 'New tickets stay closed';
  return projected || marketLifecycleLabel(market);
}

function parseMarketPuck(raw) {
  const text = String(raw || '').trim();
  if (text.charAt(0) !== '{') return null;
  try {
    const data = JSON.parse(text);
    if (data && Array.isArray(data.content) && data.content.length > 0) return data;
  } catch { /* not puck */ }
  return null;
}

function kas(sompi) {
  const value = uint64(sompi);
  if (value === null) return 'Unavailable';
  return exactKasFromSompi(value).replace(/0+$/, '').replace(/\.$/, '');
}

function shortId(v, n = 10) {
  const s = String(v || '');
  if (s.length <= n * 2) return s;
  return `${s.slice(0, n)}…${s.slice(-6)}`;
}

async function lockMarketTicket({
  marketId, bid, address, signCovenantDeploy, prepareWalletWindow, openWindow = true,
}) {
  if (!MARKET_ACTIONS_OFFERED) throw new Error(PARIMUTUEL_RECOVERY_ONLY_REASON);
  if (openWindow && typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
    throw new Error('Your browser blocked the wallet window. Allow pop-ups for Covex, then try again.');
  }
  if (typeof signCovenantDeploy !== 'function') {
    throw new Error('This wallet cannot sign a covenant deploy. Connect Covex Wallet.');
  }
  const spec = await fetch(apiUrl(`/markets/${marketId}/bids/${bid.id}/spec`)).then((r) => r.json());
  if (!spec.ok) throw new Error(spec.error || 'Could not build the ticket');
  const redeem = {
    kind: 'parimutuel_bid',
    hash_a_hex: spec.hash_a_hex,
    hash_b_hex: spec.hash_b_hex,
    side: spec.side,
    participants: spec.participants,
    fee_bps: spec.fee_bps,
    fee_sompi: spec.fee_sompi,
    fee_to_pubkey_hex: spec.fee_to_pubkey_hex,
    lock_daa: spec.lock_daa,
    refund_pubkey_hex: spec.refund_pubkey_hex,
    stake_sompi: spec.stake_sompi,
  };
  const intendedRedeemHex = intendedDeployRedeemHex(redeem, fundingKeyXonly(address));
  const prep = await prepareFunding(apiUrl('/covenant/p2sh/prepare-deploy'), {
      network: 'mainnet',
      deployer_addr: address,
      stake_kas: exactKasFromSompi(spec.stake_sompi),
      redeem,
    });
  const intent = {
    signerXonly: fundingKeyXonly(address),
    intendedRedeemHex,
    deployerAddress: address,
    stakeSompi: spec.stake_sompi,
  };
  const signed = await requestDeploySignature(signCovenantDeploy, prep, intent);
  const sub = await submitPreparedDeploy(apiUrl('/covenant/p2sh/submit-deploy'), prep, intent, signed.signatures);
  if (localRecordUnsaved(sub)) throw new Error(unsavedRecordMessage(sub.deploy_tx_id));
  const outpointIndex = marketDeployOutpointIndex(sub);
  const marked = await fetch(apiUrl(`/markets/${marketId}/bids/${bid.id}/locked`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deploy_tx_id: sub.deploy_tx_id,
      p2sh: sub.p2sh_address || spec.p2sh,
      outpoint_index: outpointIndex,
    }),
  }).then((r) => r.json());
  if (!marked.ok) throw new Error(marked.error || 'Could not record the lock');
}

export default function Markets() {
  const { id } = useParams();
  if (id) return <MarketDetail key={id} id={id} />;
  return <MarketList />;
}

function MarketList() {
  const [rows, setRows] = useState([]);
  const [legacyRows, setLegacyRows] = useState([]);
  const [capability, setCapability] = useState(() => ({
    ...marketCapabilities(null),
    reason: 'Loading the Kaspa market safety status.',
  }));
  const [requestId, setRequestId] = useState('');
  const [err, setErr] = useState('');
  const [refreshError, setRefreshError] = useState('');
  const [, setBusy] = useState(false);
  const { address, signMessage, prepareWalletWindow } = useWallet();
  const nav = useNavigate();
  const placementNow = usePlacementClock(rows);
  const { active: activeRows, closed: closedRows } = splitMarketListRows(sortStudioEventMarkets(rows, placementNow));
  const load = useCallback(async (signal) => {
    const response = await pacedFetch(apiUrl('/markets'), { signal }, { timeoutMs: 12000 });
    if (!response.ok) throw new Error(`market catalogue HTTP ${response.status}`);
    const data = await response.json();
    if (data?.ok !== true) throw new Error(data?.error || 'market catalogue unavailable');
    if (signal?.aborted) return;
    const stamped = await attachCreatorPlacements(data.markets || [], async (addr) => {
      const paid = await pacedFetch(
        apiUrl(`/paid-status?address=${encodeURIComponent(addr)}&network=mainnet`),
        { signal },
        { timeoutMs: 12000 },
      );
      return readPlacementStatus(paid, addr);
    });
    if (signal?.aborted) return;
    setRows(stamped);
    setLegacyRows(data.legacy_markets || []);
    setCapability(marketCapabilities(data));
    setRefreshError('');
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    const pull = async () => {
      if (loading || controller.signal.aborted || document.hidden) return;
      loading = true;
      try {
        await load(controller.signal);
      } catch (error) {
        if (error?.name !== 'AbortError') {
          setRefreshError('Market status could not refresh. Showing the last verified list.');
          setCapability({
            ...marketCapabilities(null),
            reason: 'Market status is unavailable. New Kaspa funding is paused until verification recovers.',
          });
        }
      } finally {
        loading = false;
      }
    };
    const onVisibility = () => { if (!document.hidden) pull(); };
    pull();
    const timer = setInterval(pull, 8000);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [load]);
  const create = async () => {
    if (!MARKET_ACTIONS_OFFERED) {
      setErr(PARIMUTUEL_RECOVERY_ONLY_REASON);
      return;
    }
    setErr('');
    if (!capability.fundingEnabled) {
      setErr(capability.reason || 'New Kaspa market funding is paused.');
      return;
    }
    if (!/^[0-9a-f]{64}$/i.test(requestId.trim())) {
      setErr('Enter the 64-character request id from your attestor booking.');
      return;
    }
    // Hosted-wallet approval must be opened from the click before any fetch
    // consumes mobile browser user activation. Extension wallets treat this as
    // a no-op.
    if (typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
      setErr('Your browser blocked the wallet window. Allow pop-ups for Covex, then try again.');
      return;
    }
    setBusy(true);
    try {
      const proof = await signMarketCreation(requestId, address, signMessage);
      const d = await fetch(apiUrl('/markets'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          request_id: proof.request_id,
          signer_address: proof.signer_address,
          signature: proof.signature,
          nonce: proof.nonce,
        }),
      }).then((r) => r.json());
      if (!d.ok) { setErr(d.error || 'Could not open the market'); return; }
      nav(`/markets/${d.id}`);
    } catch (e) {
      setErr(e && e.message ? e.message : 'Could not open the market');
    } finally {
      setBusy(false);
    }
  };
  const disclosure = rosterDisclosure(capability.reason);
  return (
    <div className="max-w-3xl mx-auto px-4 pt-16 pb-16">
      <EventChrome
        indexedOnly
        emptyCoin
        covenant={{
          name: 'Conditional lock',
          network: 'mainnet',
          description: 'This list does not settle a pool or pay a named address. A funded coin moves only when its own script allows the spend.',
        }}
      />
      <p className="mb-4 text-[11px] font-bold uppercase tracking-[0.22em] text-kaspa-green">Markets</p>
      <h1 className="h-display text-white mb-4">Conditional <span className="text-kaspa-green">locks</span></h1>
      <p className="lede mb-6 max-w-2xl">
        A named attestor publishes two hashes and later reveals one secret. One coin can lock to those hashes today.
        Frozen-roster ticket markets stay recovery-only. The script keeps two percent for the founder.
        Eight tickets is the whole roster. This page will not open a new ticket market.
      </p>
      <div className="rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-4 mb-6 space-y-3">
        <h2 className="h-page text-white">Named-attestor <span className="text-kaspa-green">lock</span></h2>
        <p className="text-sm leading-relaxed text-[#f7f8fa]">
          Pay an attestor booking, then lock one coin to its two hashes. Open YES, Open NO, and the silent-attestor refund are the buttons on that covenant.
        </p>
        <Link
          to="/predict"
          className="inline-flex min-h-12 items-center rounded-xl bg-[#49eacb] px-4 text-sm font-semibold text-[#07080c]"
        >
          Open the conditional lock tool
        </Link>
      </div>
      <div className="rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-4 mb-6 space-y-3">
        <h2 className="h-page text-white">Shared <span className="text-kaspa-green">pool</span></h2>
        <p className="text-sm leading-relaxed text-[#f7f8fa]">
          Open an event on any paid booking that has two outcomes. A shared pool holds up to eight positions. A match is two owners and two fixed stakes, and one event can list many of them. The closed roster on this page is a different covenant.
        </p>
        <Link
          to="/pools"
          className="inline-flex min-h-12 items-center rounded-xl border border-white/15 px-4 text-sm font-semibold text-[#f7f8fa]"
        >
          Open a pool
        </Link>
      </div>
      <div
        data-market-funding="closed"
        data-roster-disclosure={disclosure.source}
        data-roster-flags={capability.fundingEnabled ? 'enabled' : 'closed'}
        className="rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-4 mb-8 space-y-3"
      >
        <p className="text-sm leading-relaxed text-[#f7f8fa]">{disclosure.text}</p>
        {capability.fundingEnabled ? (
          <p className="text-xs leading-relaxed text-[#f7f8fa]">{ROSTER_FLAG_NOTE}</p>
        ) : null}
        <label className="block text-xs text-[#f7f8fa]">
          Attestor request id
          <input
            value={requestId}
            onChange={(e) => setRequestId(e.target.value)}
            disabled
            placeholder="Named attestor request id"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className="mt-2 w-full min-h-11 bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-sm text-white font-mono disabled:cursor-not-allowed disabled:opacity-60"
          />
        </label>
        <button
          type="button"
          disabled
          onClick={() => { create(); }}
          className="min-h-12 px-4 py-2 rounded-xl border border-white/15 text-sm font-semibold text-[#f7f8fa] disabled:cursor-not-allowed disabled:opacity-60"
        >
          Closed
        </button>
        {err && <p className="text-sm text-red-400">{err}</p>}
      </div>
      {refreshError && (
        <p role="status" className="mb-4 rounded-xl border border-white/[0.08] bg-[#0c0e14] px-3 py-2 text-xs text-[#f7f8fa]">
          {refreshError}
        </p>
      )}
      {activeRows.length === 0 ? (
        <p className="text-sm text-gray-500">No active markets are indexed.</p>
      ) : (
        <ul className="space-y-2">
          {activeRows.map((m) => (
            <li key={m.id}>
              <Link to={`/markets/${m.id}`} className="flex items-end justify-between gap-4 rounded-xl border border-white/10 px-4 py-3 hover:border-[#49EACB]/40">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <div className="min-w-0 text-white font-medium">{m.display_name || m.question || shortId(m.id, 8)}</div>
                    <EventCreatorMark address={m.creator_address} tier={m.creator_tier} className="shrink-0" />
                  </div>
                  <div className="text-xs text-gray-500 mt-1">{(m.fee_bps || 0) / 100}% fee</div>
                </div>
                <div className="shrink-0 text-right text-[14px] font-semibold leading-none text-[#49eacb]">{rosterStatusLabel(m)}</div>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {closedRows.length > 0 && (
        <details className="mt-8 rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-4">
          <summary className="cursor-pointer min-h-11 text-sm font-semibold text-gray-200">
            Closed market history ({closedRows.length})
          </summary>
          <p className="mt-2 text-xs leading-relaxed text-gray-500">
            Settled events and expired events with funded tickets remain here for verification and buyer recovery.
          </p>
          <ul className="mt-3 space-y-2">
            {closedRows.map((m) => (
              <li key={m.id}>
                <Link to={`/markets/${m.id}`} className="flex items-end justify-between gap-4 rounded-xl border border-white/10 px-4 py-3 hover:border-[#49EACB]/40">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <div className="min-w-0 text-sm font-medium text-white">{m.display_name || m.question || shortId(m.id, 8)}</div>
                      <EventCreatorMark address={m.creator_address} tier={m.creator_tier} className="shrink-0" />
                    </div>
                    <div className="mt-1 text-xs text-gray-500">{(m.fee_bps || 0) / 100}% fee</div>
                  </div>
                  <div className="shrink-0 text-right text-[14px] font-semibold leading-none text-[#49eacb]">{rosterStatusLabel(m)}</div>
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}
      {legacyRows.length > 0 && (
        <section className="mt-10 rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-4">
          <h2 className="h-page text-white">Legacy ticket <span className="text-kaspa-green">recovery</span></h2>
          <p className="mt-1 text-xs leading-relaxed text-gray-400">
            These older markets reused an attestor request before Covex enforced one market per booking. They cannot accept new tickets. They stay accessible so existing buyers can verify settlement or refund their own locked ticket.
          </p>
          <ul className="mt-3 space-y-2">
            {legacyRows.map((m) => (
              <li key={m.id}>
                <Link to={`/markets/${m.id}`} className="block rounded-xl border border-white/10 bg-[#10131a] px-4 py-3 hover:border-[#49eacb]/45">
                  <div className="text-sm font-medium text-white">{m.question || shortId(m.id, 8)}</div>
                  <div className="mt-1 text-xs text-gray-500">Recovery record, {marketLifecycleLabel(m)}, {shortId(m.id, 7)}</div>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function MarketDetail({ id }) {
  const { address, signMessage, signCovenantDeploy, signCovenantSpend, prepareWalletWindow } = useWallet();
  const creatorFrameRef = useRef(null);
  const [m, setM] = useState(null);
  const [err, setErr] = useState('');
  const [detailRefreshError, setDetailRefreshError] = useState('');
  const [side, setSide] = useState(0);
  const [stake, setStake] = useState('1');
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [receipt, setReceipt] = useState('');
  const [reveal, setReveal] = useState(null);
  const [quoteLabel, setQuoteLabel] = useState('');
  const [selectedBidIds, setSelectedBidIds] = useState([]);
  const [rosterTouched, setRosterTouched] = useState(false);
  const [placement, setPlacement] = useState(null);
  const placementNow = usePlacementClock([placement]);
  const creatorTier = placement?.addr === m?.creator_address && activePlacementRank(placement, placementNow)
    ? placement.creator_tier : '';
  const load = useCallback(async (signal) => {
    try {
      const response = await fetch(apiUrl(`/markets/${id}`), { signal });
      if (!response.ok) throw new Error(`market detail HTTP ${response.status}`);
      const data = await response.json();
      if (data?.ok !== true) throw new Error(data?.error || 'market detail unavailable');
      if (signal?.aborted) return;
      setM(data);
      setDetailRefreshError('');
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      setDetailRefreshError('Live event status could not refresh. Actions are paused until verification recovers.');
      setM((current) => (current ? {
        ...current,
        lifecycle: 'unavailable',
        event: {
          event_id: current.event_id || current.id,
          event_lifecycle: 'unavailable',
          publication_section: 'unavailable',
          publication_eligibility: 'unavailable',
          buy_actions_enabled: false,
          funding_state: 'unverified',
          ticket_chain_status: 'unverified',
          attestor_status: 'unavailable',
        },
        new_market_funding_enabled: false,
        settlement_broadcast_enabled: false,
        recovery_only: true,
        ticket_chain_status_verified: false,
        capability_reason: 'Live event status is unavailable. Actions are paused until verification recovers.',
      } : current));
      throw error;
    }
  }, [id]);
  useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    const pull = async () => {
      if (loading || controller.signal.aborted || document.hidden) return;
      loading = true;
      try { await load(controller.signal); } catch { /* load records the fail-closed state */ }
      finally { loading = false; }
    };
    const onVisibility = () => { if (!document.hidden) pull(); };
    pull();
    const timer = setInterval(pull, 8000);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [load]);
  useEffect(() => {
    const addr = String(m?.creator_address || '').trim();
    if (!addr) return undefined;
    const controller = new AbortController();
    pacedFetch(apiUrl(`/paid-status?address=${encodeURIComponent(addr)}&network=mainnet`), { signal: controller.signal }, { timeoutMs: 12000 })
      .then((r) => readPlacementStatus(r, addr))
      .then((body) => {
        if (controller.signal.aborted) return;
        const stamp = placementFromPaidStatus(body, undefined, addr);
        setPlacement(stamp ? { addr, ...stamp } : null);
      })
      .catch((error) => {
        if (!controller.signal.aborted && error?.name !== 'AbortError') setPlacement(null);
      });
    return () => controller.abort();
  }, [m?.creator_address]);
  const feedSymbol = inferEventFeedSymbol(m);
  useEffect(() => {
    const symbol = feedSymbol;
    if (!symbol) return undefined;
    let stop = false;
    const pull = () => {
      fetch(apiUrl(`/attestor/feed/${encodeURIComponent(symbol)}`))
        .then((r) => (r.ok ? r.json() : Promise.reject()))
        .then((feed) => {
          const rnd = (feed && feed.round) || {};
          let price = Number(rnd.price);
          if (!Number.isFinite(price) && rnd.price_e8 != null) price = Number(rnd.price_e8) / 1e8;
          if (!Number.isFinite(price) || price <= 0 || stop) return;
          const digits = String(symbol).indexOf('KAS') >= 0 ? 5 : 2;
          setQuoteLabel(price.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits }));
        })
        .catch(() => {});
    };
    pull();
    const t = setInterval(pull, 15000);
    return () => { stop = true; clearInterval(t); };
  }, [feedSymbol]);
  const attestorRequestId = m?.request_id;
  useEffect(() => {
    const rid = attestorRequestId;
    if (!rid) return undefined;
    let stop = false;
    const tick = () => {
      fetch(apiUrl(`/attestor/attestation?request_id=${encodeURIComponent(rid)}`))
        .then((r) => r.json())
        .then((d) => { if (!stop) setReveal(d); })
        .catch(() => {});
    };
    tick();
    const t = setInterval(tick, 12000);
    return () => { stop = true; clearInterval(t); };
  }, [attestorRequestId]);
  let xonly = '';
  try { if (address) xonly = fundingKeyXonly(address); } catch { xonly = ''; }
  const bids = Array.isArray(m?.bids) ? m.bids : [];
  const intentBidIds = bids.filter((bid) => bid.state === 'intent').map((bid) => bid.id);
  const availableIntentIds = new Set(intentBidIds);
  const effectiveSelectedBidIds = rosterTouched
    ? selectedBidIds.filter((bidId) => availableIntentIds.has(bidId))
    : intentBidIds.slice(0, 8);
  const lockedN = bids.filter((b) => b.state === 'locked' || b.state === 'settled').length;
  const revealed = !!(reveal && (reveal.revealed_secret || (reveal.ok && reveal.attestation)));
  const capability = marketCapabilities(m);
  const fundingEnabled = capability.fundingEnabled;
  const settlementBroadcastEnabled = capability.settlementEnabled;
  const recoveryOnly = capability.recoveryOnly;
  const disclosure = rosterDisclosure(capability.reason);
  const join = useCallback(async (joinSide = side, joinStake = stake) => {
    if (!MARKET_ACTIONS_OFFERED) {
      setErr(PARIMUTUEL_RECOVERY_ONLY_REASON);
      return;
    }
    setErr('');
    if (!eventAllowsBuy(readEventProjection(m))) {
      setErr('Ticket funding is closed for this event.');
      return;
    }
    if (!xonly) { setErr('Connect a Kaspa wallet first. The ticket refund key is the connected address.'); return; }
    let stakeSompi;
    try {
      stakeSompi = marketStakeSompi(joinStake);
    } catch (error) {
      setErr(error && error.message ? error.message : 'Enter a valid ticket amount.');
      return;
    }
    if (typeof signMessage !== 'function') { setErr('This wallet cannot sign ticket ownership.'); return; }
    if (typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
      setErr('Your browser blocked the wallet window. Allow pop-ups for Covex, then try again.');
      return;
    }
    setBusy('join');
    try {
      const proof = await signMarketJoin(id, joinSide, stakeSompi, xonly, address, signMessage);
      const d = await fetch(apiUrl(`/markets/${id}/join`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(proof),
      }).then((r) => r.json());
      if (!d.ok) { setErr(d.error || 'Could not join'); return; }
      setNotice(joinSide === 0
        ? 'Yes is recorded for this wallet. The KAS locks after the roster is sealed.'
        : 'No is recorded for this wallet. The KAS locks after the roster is sealed.');
      load().catch(() => {});
    } catch (error) {
      setErr(error && error.message ? error.message : 'Could not approve this ticket.');
    } finally {
      setBusy('');
    }
  }, [address, id, load, m, prepareWalletWindow, side, signMessage, stake, xonly]);
  const lockBid = useCallback(async (bid, openWindow = true) => {
    if (!MARKET_ACTIONS_OFFERED) {
      setErr(PARIMUTUEL_RECOVERY_ONLY_REASON);
      return;
    }
    setErr('');
    setNotice('');
    setBusy('lock');
    try {
      await lockMarketTicket({
        marketId: id,
        bid,
        address,
        signCovenantDeploy,
        prepareWalletWindow,
        openWindow,
      });
      setNotice(bid.side === 0 ? 'Yes is locked from this wallet.' : 'No is locked from this wallet.');
      await load().catch(() => {});
    } catch (error) {
      setErr(error && error.message ? error.message : 'Could not lock this ticket.');
    } finally {
      setBusy('');
    }
  }, [address, id, load, prepareWalletWindow, signCovenantDeploy]);
  const takeSide = useCallback(async (joinSide, joinStake = stake) => {
    if (!MARKET_ACTIONS_OFFERED) {
      setErr(PARIMUTUEL_RECOVERY_ONLY_REASON);
      return;
    }
    setErr('');
    setNotice('');
    const existing = ((m && m.bids) || []).find((b) => b.side === joinSide && xonly && String(b.xonly_hex || '').toLowerCase() === xonly.toLowerCase());
    if (existing && (existing.state === 'locked' || existing.state === 'settled')) {
      setNotice(joinSide === 0 ? 'This wallet already locked Yes.' : 'This wallet already locked No.');
      return;
    }
    if (existing && existing.state === 'intent' && m?.state !== 'frozen') {
      setNotice(joinSide === 0
        ? 'Yes is recorded for this wallet. The KAS locks after the roster is sealed.'
        : 'No is recorded for this wallet. The KAS locks after the roster is sealed.');
      return;
    }
    if (typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
      setErr('Your browser blocked the wallet window. Allow pop-ups for Covex, then try again.');
      return;
    }
    if (existing && existing.state === 'intent' && m?.state === 'frozen') {
      await lockBid(existing, false);
      return;
    }
    await join(joinSide, joinStake);
  }, [join, lockBid, m, prepareWalletWindow, stake, xonly]);
  const applyStudioAction = useCallback((d) => {
    if (!MARKET_ACTIONS_OFFERED) {
      setErr(PARIMUTUEL_RECOVERY_ONLY_REASON);
      return;
    }
    const action = String(d?.action || '').toLowerCase();
    const outcome = String(d?.outcome || '').toLowerCase();
    const buyNo = action === 'refund' || outcome === 'no' || outcome === '1';
    const buyYes = action === 'claim' || action === 'outcome' || action === 'interact' || outcome === 'yes' || outcome === '0';
    if (!buyYes && !buyNo) return;
    const s = buyNo ? 1 : 0;
    const amt = d.amountKas != null ? String(d.amountKas) : (stake || '1');
    setSide(s);
    setStake(amt);
    if (m?.state === 'frozen') {
      takeSide(s, amt);
      return;
    }
    join(s, amt);
  }, [join, m, stake, takeSide]);
  useEffect(() => {
    const onAction = (event) => {
      if (!parseMarketPuck(m?.ui_html)) return;
      const detail = event.detail;
      if (!detail || detail.type !== 'COVENANT_ACTION') return;
      event.preventDefault();
      applyStudioAction(detail);
    };
    window.addEventListener(COVENANT_ACTION_EVENT, onAction);
    return () => window.removeEventListener(COVENANT_ACTION_EVENT, onAction);
  }, [applyStudioAction, m]);
  useEffect(() => {
    const onMsg = (e) => {
      const puckLive = Boolean(parseMarketPuck(m?.ui_html));
      if (!trustedCreatorMessage(e, {
        frameWindow: creatorFrameRef.current?.contentWindow,
        pageWindow: window,
        pageOrigin: window.location.origin,
        allowPageActions: puckLive,
      })) return;
      const d = e.data;
      if (!d || d.type !== 'COVENANT_ACTION') return;
      applyStudioAction(d);
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [applyStudioAction, m]);
  useEffect(() => {
    const text = err || notice;
    if (!text) return;
    const frame = creatorFrameRef.current?.contentWindow;
    if (frame) frame.postMessage({ type: 'COVENANT_NOTICE', message: text }, '*');
    document.getElementById('website-action-note')?.scrollIntoView({ block: 'nearest' });
  }, [err, notice]);
  const creatorOwnsMarket = !!address
    && String(address).trim().toLowerCase() === String(m?.creator_address || '').trim().toLowerCase();
  const selectedBids = bids.filter((bid) => effectiveSelectedBidIds.includes(bid.id));
  const selectedHasYes = selectedBids.some((bid) => bid.side === 0);
  const selectedHasNo = selectedBids.some((bid) => bid.side === 1);
  const toggleSelectedBid = (bidId) => {
    const current = effectiveSelectedBidIds;
    if (!current.includes(bidId) && current.length >= 8) {
      setErr('A market can freeze at most 8 tickets. Deselect one before adding another.');
      return;
    }
    setErr('');
    setRosterTouched(true);
    setSelectedBidIds(current.includes(bidId)
      ? current.filter((value) => value !== bidId)
      : [...current, bidId]);
  };
  const freezeRoster = async () => {
    if (!MARKET_ACTIONS_OFFERED) {
      setErr(PARIMUTUEL_RECOVERY_ONLY_REASON);
      return;
    }
    setErr('');
    if (!creatorOwnsMarket) { setErr('Connect the wallet that opened this market.'); return; }
    if (!selectedHasYes || !selectedHasNo) { setErr('Select at least one YES ticket and one NO ticket.'); return; }
    if (typeof signMessage !== 'function') { setErr('This wallet cannot sign the selected roster.'); return; }
    if (typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
      setErr('Your browser blocked the wallet window. Allow pop-ups for Covex, then try again.');
      return;
    }
    setBusy('freeze');
    try {
      const proof = await signMarketFreeze(id, effectiveSelectedBidIds, address, signMessage);
      const response = await fetch(apiUrl(`/markets/${id}/freeze`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(proof),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.ok) throw new Error(body.error || 'Could not freeze the selected roster.');
      await load().catch(() => {});
    } catch (error) {
      setErr(error && error.message ? error.message : 'Could not freeze the selected roster.');
    } finally {
      setBusy('');
    }
  };
  const settle = async () => {
    if (!MARKET_ACTIONS_OFFERED) {
      setErr(PARIMUTUEL_RECOVERY_ONLY_REASON);
      return;
    }
    setErr('');
    setBusy('settle');
    try {
      const d = await fetch(apiUrl(`/markets/${id}/settle`), { method: 'POST' }).then((r) => r.json());
      if (!d.ok) setErr(d.error || 'Could not settle yet');
      load().catch(() => {});
    } finally {
      setBusy('');
    }
  };
  if (!m || m.ok === false) return <div className="max-w-3xl mx-auto px-4 py-10 text-gray-400">{m?.error || detailRefreshError || 'Loading'}</div>;
  const pools = verifiedMarketPools(m);
  const { yesN, noN } = pools || {};
  const settleUrl = explorerTxUrl(m.settle_tx_id, m.network ?? 'mainnet');
  const studioPage = parseMarketPuck(m.ui_html);
  // Keep legacy creator documents inside a fixed execution boundary. Their scripts may run,
  // while forms, popups, downloads, top navigation, storage and parent-origin access remain
  // unavailable.
  const legacyStudioDocument = studioPage ? '' : String(m.ui_html || '');
  const studioPreset = (studioPage && studioPage.root && studioPage.root.props && studioPage.root.props.backgroundPreset) || 'kaspa-hero';
  const marketName = m.display_name || m.question || 'Market';
  const eventPhoto = missingEventPhoto(
    studioPage ? 'puck' : (legacyStudioDocument ? 'iframe' : 'plain'),
    namedEventArt(marketName),
    studioPage,
    legacyStudioDocument,
  );
  return (
    <div className="relative min-h-screen">
      <EventChrome
        indexedOnly
        emptyCoin
        covenant={{
          name: 'Conditional lock',
          network: 'mainnet',
          description: 'Settlement is not offered on this page. The coin stays where its script put it. Paying a listed address stays closed.',
        }}
      />
      {studioPage ? (
        <Suspense fallback={null}>
          <PuckSurface mode="background" data={studioPage} backgroundPresetKey={studioPreset} />
        </Suspense>
      ) : null}
      <div className="relative z-10 mx-auto max-w-5xl px-4 py-16 sm:px-6 sm:py-24">
      <EventCreatorMark address={m.creator_address} tier={creatorTier} />
      <EventPhoto src={eventPhoto} />
      {detailRefreshError && (
        <p role="status" className="mt-3 rounded-xl border border-white/[0.08] bg-[#0c0e14] px-3 py-2 text-xs text-[#f7f8fa]">
          {detailRefreshError}
        </p>
      )}
      {m.ticket_chain_status_verified === false && (
        <p role="status" className="mt-3 rounded-xl border border-white/[0.08] bg-[#0c0e14] px-3 py-2 text-xs text-[#f7f8fa]">
          Ticket outpoint status could not be verified from the Kaspa node. Refund actions are paused until verification recovers.
        </p>
      )}
      {studioPage ? null : (
        <h1 className="mt-4 h-display text-white"><GreenWord text={m.display_name || m.question || 'Market'} /></h1>
      )}
      {quoteLabel ? (
        <p className="mt-3 text-3xl font-semibold tracking-tight text-[#f7f8fa]">{quoteLabel} now</p>
      ) : feedSymbol ? (
        <p className="mt-3 text-lg font-semibold text-[#f7f8fa]">Live {feedSymbol} quote updating</p>
      ) : null}
      {studioPage ? (
        <div className="mt-8 overflow-hidden rounded-3xl border border-white/10 bg-[#05050A]">
          <Suspense fallback={<div className="h-64 bg-[#05050A]" aria-hidden="true" />}>
            <PuckSurface
              data={adaptLegacyStudioDocument(studioPage, readEventProjection(m))}
              liveData={overlayStatusOnStudioLive({
                name: m.display_name || m.question,
                network: 'mainnet',
                status: marketLifecycleLabel(m),
                total_locked: pools ? kas(pools.total) + ' KAS' : 'Unavailable',
                amount_kaspa: kas(pools?.total),
                pool_yes: kas(pools?.yes),
                pool_no: kas(pools?.no),
                current_price: quoteLabel,
                enforcement_reality: 'hybrid',
                action_note: err || notice || '',
              }, readEventProjection(m))}
            />
          </Suspense>
        </div>
      ) : m.ui_html ? (
        <div className="mt-4 rounded-2xl overflow-hidden border border-white/10 bg-black">
          <iframe
            ref={creatorFrameRef}
            title={m.display_name || 'Event'}
            sandbox="allow-scripts"
            src={CREATOR_FRAME_SRC}
            onLoad={(event) => sendCreatorDocument(event.currentTarget, legacyStudioDocument)}
            className="w-full min-h-[640px] bg-[#07090d]"
          />
        </div>
      ) : null}
      {err && (
        <p id="market-action-error" role="alert" className="mt-4 rounded-xl border border-red-400/30 bg-red-400/10 px-4 py-3 text-sm text-red-200">
          {err}
        </p>
      )}
      <section aria-labelledby="market-resolution-fees" className="mt-5 rounded-2xl border border-white/10 bg-black/20 p-4 sm:p-5">
        <h2 id="market-resolution-fees" className="text-sm font-semibold text-white">Resolution and payout terms</h2>
        <dl className="mt-3 grid gap-3 text-xs sm:grid-cols-2">
          <div>
            <dt className="uppercase tracking-wider text-gray-500">Attestor</dt>
            <dd className="mt-1 text-gray-200">{m.attestor?.display_name || 'Operator identity not published'}</dd>
          </div>
          <div>
            <dt className="uppercase tracking-wider text-gray-500">Public endpoint</dt>
            <dd className="mt-1 break-all text-gray-200">{m.attestor?.endpoint_origin || 'Not published'}</dd>
          </div>
          <div>
            <dt className="uppercase tracking-wider text-gray-500">Operator relationship</dt>
            <dd className="mt-1 text-gray-200">{m.attestor?.operator_relationship || 'Not published'}</dd>
          </div>
          <div>
            <dt className="uppercase tracking-wider text-gray-500">Resolution mechanism</dt>
            <dd className="mt-1 text-gray-200">Committed-secret reveal. The script binds outcome hashes, not an attestor signing key.</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="uppercase tracking-wider text-gray-500">Committed outcome hashes</dt>
            <dd className="mt-1 space-y-1 font-mono text-[10px] text-gray-300 break-all">
              <div>YES {m.hash_a || 'not published'}</div>
              <div>NO {m.hash_b || 'not published'}</div>
            </dd>
          </div>
          <div>
            <dt className="uppercase tracking-wider text-gray-500">Platform fee</dt>
            <dd className="mt-1 text-gray-200">{(Number(m.fee_bps || 0) / 100).toFixed(2)}% of the entire settlement pool</dd>
          </div>
          <div>
            <dt className="uppercase tracking-wider text-gray-500">Transaction fee</dt>
            <dd className="mt-1 text-gray-200">{uint64(m.tx_fee_sompi) === null ? 'Unavailable' : kas(m.tx_fee_sompi) + ' KAS from the settlement pool'}</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="uppercase tracking-wider text-gray-500">Payout rule</dt>
            <dd className="mt-1 text-gray-200">Settlement is not offered from this page. The covenant does not bind every settlement input to a funded roster ticket. Locked buyers keep the refund path.</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="uppercase tracking-wider text-gray-500">Fee recipient key</dt>
            <dd className="mt-1 font-mono text-[10px] text-gray-300 break-all">{m.fee_xonly || 'Not published'}</dd>
          </div>
        </dl>
        {m.attestor?.warning && <p className="mt-3 rounded-lg border border-white/[0.08] bg-[#0c0e14] px-3 py-2 text-[11px] leading-relaxed text-[#f7f8fa]">{m.attestor.warning}</p>}
      </section>
      <section
        data-market-funding="closed"
        data-roster-disclosure={disclosure.source}
        data-roster-flags={capability.fundingEnabled ? 'enabled' : 'closed'}
        aria-labelledby="market-funding-closed"
        className="mt-6 rounded-2xl border border-white/10 p-4 sm:p-5"
      >
        <h2 id="market-funding-closed" className="text-sm font-semibold text-[#f7f8fa]">New tickets stay closed</h2>
        <p className="mt-2 text-sm leading-relaxed text-[#f7f8fa]">{disclosure.text}</p>
        {capability.fundingEnabled ? (
          <p className="mt-2 text-xs leading-relaxed text-[#f7f8fa]">{ROSTER_FLAG_NOTE}</p>
        ) : null}
        <button type="button" disabled className="mt-4 min-h-12 rounded-xl border border-white/15 px-4 py-3 text-sm font-semibold text-[#f7f8fa] disabled:cursor-not-allowed disabled:opacity-60">
          Closed
        </button>
      </section>
      {MARKET_ACTIONS_OFFERED && ((m.state === 'joining' && fundingEnabled && eventAllowsBuy(readEventProjection(m))) || (m.state === 'frozen' && fundingEnabled)) ? (
        <section aria-labelledby="market-wallet-action" className="mt-10 rounded-3xl border border-[#49EACB]/35 bg-[#07110f] p-6 sm:p-10">
          <h2 id="market-wallet-action" className="text-lg font-semibold text-[#f7f8fa]">Take a side with Covex Wallet</h2>
          <p className="mt-2 text-sm leading-relaxed text-[#f7f8fa]">
            Yes and No open the connected wallet on this click. A ticket is at least 0.5 KAS. The KAS leaves the wallet when that ticket is locked, after both sides are in the sealed roster.
          </p>
          {m.state === 'joining' && eventAllowsBuy(readEventProjection(m)) ? (
            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
              <label className="relative sm:w-40">
                <span className="sr-only">Ticket amount in KAS</span>
                <input value={stake} onChange={(e) => setStake(e.target.value)} inputMode="decimal" className="w-full rounded-xl border border-white/15 bg-black/40 px-3 py-3 pr-12 text-sm text-[#f7f8fa]" />
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-[#f7f8fa]">KAS</span>
              </label>
              <button type="button" disabled={busy === 'join' || busy === 'lock'} onClick={() => takeSide(0, stake)} className="min-h-12 flex-1 rounded-xl bg-[#49EACB] px-4 py-3 text-sm font-bold text-black disabled:opacity-60">
                {busy === 'join' && side === 0 ? 'Waiting for wallet' : 'Take Yes'}
              </button>
              <button type="button" disabled={busy === 'join' || busy === 'lock'} onClick={() => takeSide(1, stake)} className="min-h-12 flex-1 rounded-xl border border-white/20 px-4 py-3 text-sm font-bold text-[#f7f8fa] disabled:opacity-60">
                {busy === 'join' && side === 1 ? 'Waiting for wallet' : 'Take No'}
              </button>
            </div>
          ) : null}
          {m.state === 'frozen' && !bids.some((b) => b.state === 'intent' && xonly && String(b.xonly_hex || '').toLowerCase() === xonly.toLowerCase()) ? (
            <p className="mt-3 text-sm text-[#f7f8fa]">Connect the wallet that took Yes or No. That wallet locks its own KAS.</p>
          ) : null}
          {m.state === 'frozen' && bids.some((b) => b.state === 'intent' && xonly && String(b.xonly_hex || '').toLowerCase() === xonly.toLowerCase()) ? (
            <div className="mt-4 flex flex-col gap-2 sm:flex-row">
              {bids.filter((b) => b.state === 'intent' && xonly && String(b.xonly_hex || '').toLowerCase() === xonly.toLowerCase()).map((b) => (
                <button key={b.id} type="button" disabled={busy === 'lock'} onClick={() => takeSide(b.side, String(b.stake_sompi / 1e8))} className="min-h-12 rounded-xl bg-[#49EACB] px-4 py-3 text-sm font-bold text-black disabled:opacity-60">
                  {busy === 'lock' ? 'Locking' : `Send ${b.side === 0 ? 'Yes' : 'No'} with Covex Wallet`}
                </button>
              ))}
            </div>
          ) : null}
          {notice ? <p role="status" className="mt-3 text-sm text-[#f7f8fa]">{notice}</p> : null}
        </section>
      ) : null}
      <p className="text-sm text-gray-400 mt-1">
        {rosterStatusLabel(m)}
        {m.settle_tx_id ? (
          <>
            {', settled '}
            {settleUrl ? <a className="text-[#49EACB]" href={settleUrl} target="_blank" rel="noopener noreferrer">{shortId(m.settle_tx_id, 8)}</a> : shortId(m.settle_tx_id, 8)}
          </>
        ) : null}
      </p>
      <p className="text-xs text-gray-500 mt-2 font-mono break-all">Request {m.request_id}</p>
      {receipt && <p className="mt-4 break-all text-sm text-gray-200" role="status">{receipt}</p>}
      {recoveryOnly && (
        <div className="mt-4 rounded-xl border border-white/[0.08] bg-[#0c0e14] px-4 py-3">
          <p className="text-sm font-semibold text-white">Recovery-only Kaspa market</p>
          <p className="mt-1 text-xs leading-relaxed text-gray-300">Covex settlement broadcasting is disabled. The ticket&apos;s buyer-signed refund path becomes available after the encoded CSV delay; before then, the on-chain settlement branch remains subject to its attestation conditions.</p>
          {capability.reason && <p className="mt-2 text-[11px] leading-relaxed text-gray-400">{capability.reason}</p>}
        </div>
      )}
      <p className="text-[11px] text-gray-600 mt-1">
        {m.attestor_status === 'quarantined' || reveal?.quarantined
          ? 'The attestor quarantined a published result. Covex did not accept it as the outcome and will not use it to move tickets; locked owners retain the encoded refund path after its delay.'
          : m.attestor_status === 'closed_unusable'
            ? 'The attestor closed this request without a settlement-usable result. Covex will not move the tickets; locked owners can use the encoded refund path after its delay.'
          : m.attestor_status === 'invalid'
            ? 'The attestor response failed validation. Covex paused ticket admission and will keep checking without treating that response as an outcome.'
            : m.attestor_status === 'unavailable'
              ? 'The attestor is temporarily unavailable. Covex pauses every state change until it can verify the request again.'
              : revealed
                ? 'The attestor has published a reveal. Locked buyers keep the refund path.'
                : 'Waiting for the attestor to reveal one secret. Covex does not decide the outcome.'}
      </p>
      {pools ? (
        <dl className="mt-6 grid grid-cols-1 gap-3 min-[400px]:grid-cols-2">
          {[['YES', pools.yes, yesN], ['NO', pools.no, noN]].map(([label, amount, count]) => (
            <div key={label} className="min-w-0 border-t border-white/10 py-3">
              <dt className="text-sm text-gray-300">{label} locked</dt>
              <dd className="break-all text-lg text-white tabular-nums">{kas(amount)} KAS</dd>
              <dd className="mt-1 text-xs text-gray-400">{count} unspent ticket{count === 1 ? '' : 's'}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="mt-6 text-sm text-gray-300" role="status">Locked amounts are unavailable until the ticket outputs can be verified.</p>
      )}
      {!studioPage && !(m.state === 'joining' && fundingEnabled && eventAllowsBuy(readEventProjection(m))) && (
        <div className="mt-6 grid grid-cols-2 gap-3">
          <button type="button" disabled className="rounded-xl border border-white/15 px-3 py-3 text-sm font-semibold text-[#f7f8fa] disabled:cursor-not-allowed disabled:opacity-60">YES</button>
          <button type="button" disabled className="rounded-xl border border-white/15 px-3 py-3 text-sm font-semibold text-[#f7f8fa] disabled:cursor-not-allowed disabled:opacity-60">NO</button>
          <p className="col-span-2 text-sm leading-relaxed text-[#f7f8fa]">{rosterStatusLabel(m)}. New tickets are closed.</p>
        </div>
      )}
      {MARKET_ACTIONS_OFFERED && m.state === 'joining' && fundingEnabled && eventAllowsBuy(readEventProjection(m)) && (
        <div className="mt-6 rounded-2xl border border-white/10 p-4 space-y-3">
          <div className="flex gap-2">
            <button type="button" onClick={() => setSide(0)} className={`px-3 py-2 rounded-xl text-sm ${side === 0 ? 'bg-[#49EACB] text-black' : 'border border-white/15 text-white'}`}>YES</button>
            <button type="button" onClick={() => setSide(1)} className={`px-3 py-2 rounded-xl text-sm ${side === 1 ? 'bg-[#49EACB] text-black' : 'border border-white/15 text-white'}`}>NO</button>
            <div className="flex-1 relative">
              <input value={stake} onChange={(e) => setStake(e.target.value)} inputMode="decimal" min="0.5" step="0.1" className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-sm text-white pr-12" />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-gray-500">KAS</span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy === 'join' || busy === 'lock'} onClick={() => takeSide(side, stake)} className="px-4 py-2 rounded-xl bg-[#49EACB] text-black text-sm font-bold disabled:opacity-60">
              {busy === 'join' ? 'Waiting for wallet' : 'Join'}
            </button>
          </div>
          <p className="text-xs text-gray-500">Joining stays open until the market creator reviews and signs an exact ticket roster. Then each selected wallet locks its own ticket. Settlement runs after every selected ticket is locked and the named attestor reveals. Each wallet can hold one ticket per side, and each ticket must be at least 0.5 KAS.</p>
          {creatorOwnsMarket && intentBidIds.length > 0 && (
            <div className="rounded-xl border border-[#49EACB]/25 bg-[#49EACB]/[0.04] p-3 space-y-3">
              <div>
                <p className="text-sm font-semibold text-white">Freeze the selected roster</p>
                <p className="mt-1 text-xs leading-relaxed text-gray-400">Your signature binds up to 8 exact ticket ids. Unselected unpaid intents are removed, so they cannot block funding or settlement.</p>
              </div>
              <div className="space-y-2">
                {bids.filter((bid) => bid.state === 'intent').map((bid) => (
                  <label key={bid.id} className="flex min-h-11 items-center gap-3 rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-xs text-gray-300">
                    <input
                      type="checkbox"
                      checked={effectiveSelectedBidIds.includes(bid.id)}
                      onChange={() => toggleSelectedBid(bid.id)}
                      className="h-4 w-4 accent-[#49EACB]"
                    />
                    <span className="font-semibold text-white">{bid.side === 0 ? 'YES' : 'NO'}</span>
                    <span>{kas(bid.stake_sompi)} KAS</span>
                    <span className="ml-auto font-mono text-gray-500">{shortId(bid.xonly_hex, 6)}</span>
                  </label>
                ))}
              </div>
              <button
                type="button"
                disabled={busy === 'freeze' || !selectedHasYes || !selectedHasNo}
                onClick={freezeRoster}
                className="min-h-11 px-4 py-2 rounded-xl border border-[#49EACB]/40 bg-[#49EACB] text-black text-sm font-bold disabled:opacity-50"
              >
                {busy === 'freeze' ? 'Waiting for wallet' : `Review and freeze ${effectiveSelectedBidIds.length} ticket${effectiveSelectedBidIds.length === 1 ? '' : 's'}`}
              </button>
            </div>
          )}
        </div>
      )}
      {m.state === 'frozen' && (
        <div className="mt-6 rounded-2xl border border-white/10 p-4 space-y-3">
          <p className="text-sm text-gray-300">
            {fundingEnabled
              ? `${lockedN}/${bids.length} tickets were recorded. New locks stay closed.`
              : `${lockedN}/${bids.length} tickets were recorded as locked before recovery-only mode.`}
          </p>
          <p className="text-xs text-gray-500">
            A locked ticket owner can refund after the CSV window encoded in the redeem (about 12 hours of DAA). Refund uses the connected wallet and pays back to that same address.
          </p>
          {settlementBroadcastEnabled && MARKET_ACTIONS_OFFERED && (
            <button type="button" disabled={busy === 'settle' || lockedN < bids.length} onClick={settle} className="px-4 py-2 rounded-xl bg-[#49EACB] text-black text-sm font-bold disabled:opacity-50">
              {busy === 'settle' ? 'Settling' : 'Pay out now'}
            </button>
          )}
        </div>
      )}
      {m.state === 'expired' && (
        <div className="mt-6 rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-4 space-y-2">
          <p className="text-sm text-[#f7f8fa]">This market is closed and cannot accept or settle new ticket activity.</p>
          <p className="text-xs text-gray-400">Any locked ticket remains controlled by its buyer. After the CSV delay encoded in that ticket, the connected owner wallet can refund it below.</p>
        </div>
      )}
      <ul className="mt-6 space-y-2">
        {bids.map((b) => (
          <li key={b.id} className="text-sm text-gray-300 border border-white/10 rounded-xl px-3 py-2">
            <div className="flex items-center justify-between gap-3">
              <span>{b.side === 0 ? 'YES' : 'NO'}, {kas(b.stake_sompi)} KAS, {b.state}</span>
              {b.deploy_tx_id && explorerTxUrl(b.deploy_tx_id, b.network ?? m.network ?? 'mainnet') ? (
                <a className="text-[11px] text-[#49EACB]" href={explorerTxUrl(b.deploy_tx_id, b.network ?? m.network ?? 'mainnet')} target="_blank" rel="noopener noreferrer">{shortId(b.deploy_tx_id, 6)}</a>
              ) : null}
            </div>
            {MARKET_ACTIONS_OFFERED && fundingEnabled && m.state === 'frozen' && b.state === 'intent' && address && xonly && b.xonly_hex && b.xonly_hex.toLowerCase() === xonly.toLowerCase() && (
              <BidLock marketId={id} bid={b} address={address} signCovenantDeploy={signCovenantDeploy} prepareWalletWindow={prepareWalletWindow} onDone={load} />
            )}
            {canOfferMarketRefund(m, b, address, xonly) && (
              <BidRefund bid={b} address={address} signCovenantSpend={signCovenantSpend} prepareWalletWindow={prepareWalletWindow}
                onDone={(result) => {
                  setReceipt(localRecordUnsaved(result) ? unsavedRecordMessage(result.spend_tx_id)
                    : 'Refund submitted. Waiting for confirmation of ' + result.spend_tx_id + '.');
                  load().catch(() => { /* Keep the receipt and refresh warning visible. */ });
                }} />
            )}
          </li>
        ))}
      </ul>
      <p className="text-xs text-gray-600 mt-8">{address ? `Connected ${address.slice(0, 18)}…` : 'Connect Covex Wallet to refund a locked ticket after the CSV delay.'}</p>
      </div>
    </div>
  );
}

function BidLock({ marketId, bid, address, signCovenantDeploy, prepareWalletWindow, onDone }) {
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = async () => {
    if (!MARKET_ACTIONS_OFFERED) {
      setMsg(PARIMUTUEL_RECOVERY_ONLY_REASON);
      return;
    }
    setMsg('');
    if (typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
      setMsg('Your browser blocked the wallet window. Allow pop-ups for Covex, then try again.');
      return;
    }
    setBusy(true);
    try {
      await lockMarketTicket({
        marketId, bid, address, signCovenantDeploy, prepareWalletWindow, openWindow: false,
      });
      onDone();
    } catch (e) {
      setMsg(e && e.message ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-2">
      <button type="button" disabled={busy} onClick={lock} className="text-xs px-3 py-1.5 rounded-lg bg-[#49EACB] text-black font-bold disabled:opacity-60">
        {busy ? 'Locking' : 'Send this ticket'}
      </button>
      {msg && <p className="text-[11px] text-red-400 mt-1 break-all">{msg}</p>}
    </div>
  );
}

function BidRefund({ bid, address, signCovenantSpend, prepareWalletWindow, onDone }) {
  const review = useWalletReview(bid.id + ':' + bid.deploy_tx_id + ':' + bid.deploy_outpoint_index, address);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const refund = async () => {
    setMsg('');
    if (typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
      setMsg('Your browser blocked the wallet window. Allow pop-ups for Covex, then try again.');
      return;
    }
    setBusy(true);
    let request;
    try {
      request = review.begin();
      if (typeof signCovenantSpend !== 'function') {
        throw new Error('This wallet cannot sign a covenant spend. Connect Covex Wallet.');
      }
      if (!bid.deploy_tx_id) throw new Error('This ticket has no lock transaction yet.');
      const index = bid.deploy_outpoint_index;
      if (!Number.isSafeInteger(index) || index < 0 || !bid.p2sh) throw new Error('The ticket needs a verified address and output number.');
      const prep = await prepareWalletSpend(apiUrl('/covenant/p2sh/prepare-spend'), {
        network: 'mainnet', deploy_tx_id: bid.deploy_tx_id, destination_addr: address,
        redeem_kind: 'parimutuel_bid', branch: 'refund', outpoint_index: index,
      }, request);
      if (!prep.success) throw new Error(prep.error || 'Could not prepare the refund');
      const signerXonly = fundingKeyXonly(address);
      const intent = { transactionId: bid.deploy_tx_id, index, lockAddress: bid.p2sh,
        amountSompi: bid.stake_sompi, signerXonly, intendedDest: address,
        networkId: 'mainnet', kind: 'parimutuel_bid', branch: 'refund' };
      const reviewed = reviewWalletSpend(prep, intent);
      request.requireCurrent();
      const signed = await signCovenantSpend(prep.spend_plan, { intendedDest: address, signerXonly, signal: request.signal });
      const sub = await postSubmitSigned(apiUrl('/covenant/p2sh/submit-signed'), {
        session_id: prep.session_id, signature_hex: signed.signatures[0].signature_hex,
        signatures: withSignerXonly(signed.signatures, signerXonly),
      }, { prep, intent, reviewed, ...request });
      onDone(sub);
    } catch (e) {
      setMsg(e && e.message ? e.message : String(e));
    } finally {
      request?.finish();
      setBusy(false);
    }
  };
  return (
    <div className="mt-2">
      <button type="button" disabled={busy} onClick={refund} className="text-xs px-3 py-1.5 rounded-lg border border-white/20 text-white disabled:opacity-60">
        {busy ? 'Refunding' : 'Return after the delay'}
      </button>
      {busy && <button type="button" className="ml-2 min-h-11 text-sm underline" onClick={review.cancel}>Cancel</button>}
      {msg && <p role="alert" className="mt-2 break-words text-sm text-red-300">{msg}</p>}
    </div>
  );
}
