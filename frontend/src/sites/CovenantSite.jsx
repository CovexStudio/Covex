import { ExplorerLink } from '../components/ExplorerLink.jsx';
import CoinNote from '../components/CoinNote.jsx';
// CovenantSite.jsx - one full site per covenant kind (, 2026-11-25).
//
// Existing instances remain available for play, recovery and settlement.
// New events start in Studio. The fixed Details sheet displays script evidence.
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { apiUrl } from '../lib/apiBase';
import { useWallet } from '../components/WalletContext';
import { siteGames, useTemplates } from '../components/ExploreCovenantGames.jsx';
import CovexGamePlay from '../components/CovexGamePlay.jsx';
import { CreatorFeePanel, EventDepositPanel, TicPlayPanel } from '../components/GamePlay.jsx';
import { coinTotal, guessQuote, unitAmount } from '../lib/eventAmountDisplay.js';
import { safeUint } from '../lib/exactUint.js';
import { feePercent, kasText, shortId } from '../lib/covenantGames.js';
import SiteHeroArt from './SiteHeroArt.jsx';
import { openWallet } from './SiteCreateFlow.jsx';
import StartBoard, { StartFlow } from '../components/startBoards/StartBoard.jsx';
import { isBoardGame } from '../lib/startBoard.js';
import {
  CountdownRing, MiniBoard, PoolBars, PracticeCheckers, PracticeConnect4, PracticeTic, PriceChart, SideBar, Ticker,
} from './siteBoards.jsx';
import {
  EVENT_KIND_SET, GAME_KIND_SET, SITE_COPY, allRows, boardGuide, chartPrice, countdown, durationText, legacyBoard,
  eventTitle, findRow, koraclePoints, nextDeadline, siteEntry, sitePhaseLabel, poolSizes, rangeLabels, rangeOf, rowStats, siteKindOf,
  sitePath, usdOfE8, joinOffer, ticBelowMinimum, heroCounts, kindLabel, lobbyRow,
  templateBalance, templateSettlement, listSectionLabel, actionSectionLabel, heroPrimaryLabel, heroSecondaryLabel, siteTabLabels,
  creatorOf,
} from './siteKinds.js';
import CovenantDetails from '../components/details/CovenantDetails.jsx';
import { tabFromHash, watchTabBar } from '../lib/tabBarScroll.js';
import { formatDaaDeadline, getDaaRate } from '../lib/daa.js';
import { useGameClock } from '../lib/gameClock.js';
import { TemplateRead } from '../lib/removedPages.js';
import { lastCoinAction } from '../lib/coinActions.js';
import { setPageTitleOverride, clearPageTitleOverride } from '../lib/pageTitle.js';
import { ChainId } from '../components/ChainId.jsx';
import SiteBackBar from './SiteBackBar.jsx';
import { siteAccentOf, siteThemeOf } from './siteTheme.js';
import { xonlyOfAddress } from '../lib/claim/claimModel.js';
import './covenantSite.css';
import './siteThemes.css';
import './eventMotion.css';
import './eventPremium.css';
import './eventPass4.css';
import './eventLayout.css';


// All panels share the same estimate timestamp, including the expanded price history.
const ReadingTime = createContext(null);

function useJson(path, { every = 0, enabled = true } = {}) {
  const [state, setState] = useState({ body: null, error: '', at: 0 });
  useEffect(() => {
    if (!enabled || !path) return undefined;
    const ctrl = new AbortController();
    const load = async () => {
      try {
        const res = await fetch(path.startsWith('http') ? path : apiUrl(path), { signal: ctrl.signal, headers: { accept: 'application/json' }, cache: 'no-store' });
        const body = await res.json().catch(() => null);
        if (!res.ok || !body) throw new Error('no answer');
        if (ctrl.signal.aborted) return;
        setState({ body, error: '', at: Date.now() });
      } catch (e) {
        if (!ctrl.signal.aborted && e?.name !== 'AbortError') setState((s) => ({ ...s, error: 'did not answer' }));
      }
    };
    load();
    const t = every ? setInterval(load, every) : null;
    return () => { ctrl.abort(); if (t) clearInterval(t); };
  }, [path, every, enabled]);
  return state;
}

/** Switches: the block DAA score of each armed coin, read from the node, so every list can say
 *  from which DAA score (and about when) the heir can be paid. Read once per coin set. */
function useCoinDaa(rows, enabled) {
  const key = enabled ? rows.map((r) => `${r.covenant_id}:${r.current_coin?.tx_id}`).join('|') : '';
  const [map, setMap] = useState({});
  useEffect(() => {
    if (!key) return undefined;
    let dead = false;
    (async () => {
      const out = {};
      for (const r of rows.slice(0, 24)) {
        const c = r.current_coin;
        if (!c?.address || !c?.tx_id) continue;
        try {
          const res = await fetch(apiUrl(`/address/${encodeURIComponent(c.address)}/utxos`), { headers: { accept: 'application/json' } });
          const list = res.ok ? await res.json() : [];
          const hit = (Array.isArray(list) ? list : []).find((u) => u?.outpoint?.transactionId === c.tx_id && Number(u?.outpoint?.index) === Number(c.index || 0));
          const d = Number(hit?.utxoEntry?.blockDaaScore);
          if (d > 0) out[r.covenant_id] = d;
        } catch { /* left out: that row shows no deadline yet */ }
      }
      if (!dead) setMap(out);
    })();
    return () => { dead = true; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return map;
}

/** Walk the instance back from its current coin to its genesis on the public Kaspa API. */
function useChainHistory(row, enabled) {
  const [state, setState] = useState({ loading: false, hops: [], error: '' });
  const start = row?.current_coin?.tx_id;
  const genesis = row?.genesis_tx_id;
  useEffect(() => {
    if (!enabled || !start) return undefined;
    let dead = false;
    (async () => {
      setState({ loading: true, hops: [], error: '' });
      const hops = [];
      let tx = start;
      try {
        for (let n = 0; n < 40 && tx; n += 1) {
          const res = await fetch(`https://api.kaspa.org/transactions/${encodeURIComponent(tx)}?inputs=true&outputs=true&resolve_previous_outpoints=no`, { headers: { accept: 'application/json' } });
          if (!res.ok) throw new Error('The Kaspa API did not return this transaction yet.');
          const t = await res.json();
          const outs = Array.isArray(t.outputs) ? t.outputs : [];
          hops.push({ tx_id: tx, time: Number(t.block_time) || null, accepted: t.is_accepted !== false, value: outs[0]?.amount, outputs: outs.length, inputs: Array.isArray(t.inputs) ? t.inputs.length : 0 });
          if (dead) return;
          setState({ loading: true, hops: hops.slice(), error: '' });
          if (tx === genesis) break;
          const prev = Array.isArray(t.inputs) && t.inputs[0] ? t.inputs[0].previous_outpoint_hash : null;
          tx = prev && prev !== tx ? prev : null;
        }
        if (!dead) setState({ loading: false, hops, error: '' });
      } catch (e) {
        if (!dead) setState({ loading: false, hops, error: String(e?.message || e) });
      }
    })();
    return () => { dead = true; };
  }, [start, genesis, enabled]);
  return state;
}

function WalletPill({ quiet = false }) {
  const { address } = useWallet();
  // quiet: next to a solid primary button, so connecting reads as the second step, not a rival one.
  if (!address) return <button type="button" className={`cs-btn ${quiet ? 'cs-btn-glass' : 'cs-btn-solid'} cs-btn-sm`} onClick={openWallet}>Connect Covex Wallet</button>;
  return (
    <div className="cs-wallet">
      <button type="button" className="cs-wallet-open" onClick={openWallet} aria-label="Open wallet" title={address}>
        <span className="cs-live-dot" aria-hidden="true" />
      </button>
      <ChainId value={address} kind="address" />
    </div>
  );
}

function Hero({ kind, game, row, daa, observation, onLive, counts }) {
  const copy = SITE_COPY[kind];
  const bps = row ? row.fee_bps ?? row.state?.fee_bps ?? row.ctor_values?.fee_bps : game?.fee?.default_bps;
  const fee = safeUint(bps) !== null ? feePercent(bps) : '';
  const boardGame = isBoardGame(kind) && !row;
  const guide = boardGame && boardGuide(kind);
  return (
    <section className={`cs-hero${boardGame ? ' cs-hero-boarded' : ''}`} aria-labelledby="cs-title">
      <div className="cs-hero-bg" aria-hidden="true">
        <span className="cs-orb cs-orb-1" /><span className="cs-orb cs-orb-2" />
        <span className="cs-hero-grid" />
        {boardGame ? null : <SiteHeroArt kind={kind} />}
        <span className="cs-hero-shade" />
      </div>
      <div className="cs-hero-in">
        <div className="cs-hero-copy">
        <p className="cs-kicker">{kindLabel(kind)}{row ? `, ${daa == null ? 'last indexed as ' : ''}${sitePhaseLabel(kind, row, daa != null)}` : ''}</p>
        <h1 id="cs-title" className="cs-title">{eventTitle(kind, row, game)}</h1>
        <p className="cs-lede">{legacyBoard(kind, row) ? 'Pre-v5 match. Check the original board and the actions available for this coin.' : copy.hero}</p>
        <dl className="cs-hero-facts">
          <div><dt>DAA score</dt><dd className="cs-mono">{daa == null ? 'Unavailable' : <Ticker key={observation} value={daa} />}</dd></div>
          {fee ? <div><dt>Creator fee</dt><dd>{fee}</dd></div> : null}
          {row ? <div><dt>In the covenant</dt><dd>{templateBalance(kind, row, daa != null)}</dd></div> : <><div><dt>{daa == null ? 'Last indexed' : 'Live'}</dt><dd>{counts.live}</dd></div><div><dt>Finished</dt><dd>{counts.finished}</dd></div></>}
        </dl>
        <div className="cs-hero-cta">
          {/* built-in kinds take no new events, so the hero only opens what exists. */}
          {row ? (
            <button type="button" className="cs-btn cs-btn-solid" onClick={onLive}>{siteEntry(kind, row, daa != null)?.action ?? heroPrimaryLabel(kind, row)}</button>
          ) : (
            <button type="button" className="cs-btn cs-btn-solid" onClick={onLive}>{heroSecondaryLabel(kind, null)}</button>
          )}
        </div>
        </div>
        {boardGame ? <div className="cs-hero-board"><StartBoard kind={kind} caption={kind === 'tic_match' ? 'Empty grid for reference. Open an existing match to see its moves.' : undefined} /></div> : null}
        {boardGame ? <StartFlow joinHint={guide.joinHint} steps={guide.steps} /> : null}
      </div>
    </section>
  );
}

function StatePanel({ kind, row, daa }) {
  const nowMs = useContext(ReadingTime);
  const stats = rowStats(kind, row, daa != null);
  const dl = nextDeadline(kind, row, daa);
  const cd = dl ? countdown(dl[1], daa) : null;
  const due = dl ? formatDaaDeadline(dl[1], daa, nowMs) : { daa: '', utc: '' };
  return (
    <section className="cs-panel cs-state" aria-label={daa == null ? 'Last indexed state' : 'Live state from the chain'}>
      <div className="cs-panel-head">
        <p className="cs-label">{daa == null ? 'Last indexed state' : 'Live from the chain'}</p>
        <span className={`cs-badge cs-badge-${row.placement}`}>{sitePhaseLabel(kind, row, daa != null)}</span>
      </div>
      <dl className="cs-stats">
        {stats.map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="cs-mono">{v}</dd></div>)}
      </dl>
      {dl ? (
        <div className="cs-deadline" aria-live="off">
          <span>{dl[0]}</span>
          {cd.text && <strong className="cs-mono">{cd.text}</strong>}
          <span className="cs-fine cs-mono">{due.daa}</span>
          {due.utc ? <span className="cs-fine">{due.utc}</span> : null}
        </div>
      ) : null}
      {/* One labelled line per id, each middle-truncated with copy, instead of two ids wrapping in a sentence. */}
      <dl className="cs-ids">
        {creatorOf(kind, row) ? <div><dt>{kind === 'dead_switch' ? 'Holder' : EVENT_KIND_SET.has(kind) ? 'Created by' : 'Opened by'}</dt><dd><ChainId value={creatorOf(kind, row)} kind="pubkey" /></dd></div> : null}
        <div><dt>Coin</dt><dd><ExplorerLink kind="txid" value={row.current_coin?.tx_id} network={row.current_coin?.network ?? row.network ?? 'mainnet'} className="cs-mono"><ChainId value={row.current_coin?.tx_id} kind="txid" copy={false} /></ExplorerLink></dd></div>
        <div><dt>Covenant</dt><dd><ChainId value={row.covenant_id} kind="id" /></dd></div>
      </dl>
    </section>
  );
}

function EventVisual({ kind, row }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="cs-btn" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        {open ? 'Hide price history' : 'Show price history'}
      </button>
      {open ? <EventHistory kind={kind} row={row} /> : <EventStats kind={kind} row={row} points={[]} />}
    </>
  );
}

// Unmount on close so reopening cannot show an earlier response during refresh.
function EventHistory({ kind, row }) {
  const archive = useJson('/koracle/kas-usd/rounds', { every: 60000 });
  const points = useMemo(() => archive.error ? [] : koraclePoints(archive.body), [archive.error, archive.body]);
  return (
    <>
      <EventStats kind={kind} row={row} points={points} />
      {archive.error || !archive.at
        ? <p className="cs-fine" role="status">{archive.error ? 'Price history unavailable.' : 'Loading price history'}</p>
        : <KoracleNote points={points} />}
    </>
  );
}

function EventStats({ kind, row, points }) {
  const cv = row?.ctor_values || {};
  const st = row?.state || {};
  const last = points[points.length - 1];
  if (kind === 'pool_event') {
    const lines = [cv.t1_e8, cv.t2_e8, cv.t3_e8].map(usdOfE8).filter((v) => v > 0);
    const hit = lines.length === 3 && last ? rangeOf(last[1], lines) : null;
    return (
      <>
        {points.length > 0 && <PriceChart points={points} lines={lines.length === 3 ? lines : []} hitIndex={hit} />}
        {row ? <PoolBars sizes={poolSizes(row)} labels={lines.length === 3 ? rangeLabels(lines) : ['Pool 1', 'Pool 2', 'Pool 3', 'Pool 4']} hitIndex={Number(st.phase) >= 2 ? Number(st.prop_side) : hit} /> : null}
      </>
    );
  }
  if (kind === 'price_event') {
    const line = usdOfE8(cv.threshold_e8);
    return (
      <>
        {points.length > 0 && <PriceChart points={points} lines={line > 0 ? [line] : []} />}
        {row ? <SideBar higher={unitAmount(st.total_h)} lower={unitAmount(st.total_b)} nHigh={safeUint(st.n_h)} nLow={safeUint(st.n_b)} /> : null}
      </>
    );
  }
  const isPips = row?.kind === 'guess_pips' || kind === 'guess_pips';
  const bestSet = safeUint(st.best_set);
  const best = bestSet === 1 ? guessQuote(isPips ? st.best_pips : st.best_cents, isPips) : null;
  const fixed = isPips ? unitAmount(cv.stake) : null;
  return (
    <>
      {points.length > 0 && <PriceChart points={points} lines={best ? [Number(best)] : []} label={best ? 'KAS-USD, signed price rounds, line = closest guess' : 'KAS-USD, signed price rounds'} />}
      {row ? <div className="cs-guess"><span>Pool</span><strong className="cs-mono">{kasText(unitAmount(st.pool)) || 'Unavailable'}</strong>{isPips ? <span>{fixed ? kasText(fixed) : 'Unavailable'} / guess</span> : null}{best != null ? <span>closest guess ${best}</span> : <span>{bestSet === 0 ? 'no closest guess yet' : 'closest guess unavailable'}</span>}</div> : null}
    </>
  );
}

function KoracleNote({ points }) {
  const nowMs = useContext(ReadingTime);
  const last = points[points.length - 1];
  if (!last) return <p className="cs-fine">No signed price round is archived yet.</p>;
  const age = Math.max(0, Math.round(nowMs / 1000 - last[0]));
  return <p className="cs-fine">Latest signed round #{last[2]} at {chartPrice(last[1])}, {durationText(age * 10)} ago. The script checks the signed price at settlement.</p>;
}

/** The Check in tab before a switch is opened: the connected wallet's own switches with their real
 * deadlines, or how to get there. No browser clock: every number here is read from the chain. */
function SwitchCheckIn({ game, daa }) {
  const nowMs = useContext(ReadingTime);
  const { address } = useWallet();
  const mine = address ? xonlyOfAddress(address) : '';
  const rows = [...(game?.waiting || []), ...(game?.active || [])];
  const own = mine ? rows.filter((r) => String(r.state?.holder_pk || '').toLowerCase() === mine.toLowerCase()) : [];
  return (
    <div className="cs-sw-checkin">
      <p className="cs-label">Your switches</p>
      {!address ? (
        <>
          <p className="cs-panel-lede">Connect Covex Wallet to see the switches you hold. A check in is one signature from the wallet that locked the switch, and it resets the clock.</p>
          <button type="button" className="cs-btn cs-btn-solid" onClick={openWallet}>Connect Covex Wallet</button>
        </>
      ) : own.length ? (
        <ul className="cs-sw-mine">
          {own.map((r) => {
            const dl = nextDeadline('dead_switch', r, daa);
            const due = dl ? formatDaaDeadline(dl[1], daa, nowMs) : null;
            return (
              <li key={r.covenant_id}>
                <span className="cs-sw-mine-main">
                  <b>{kasText(r.current_coin?.value_sompi) || 'Unavailable'} locked</b>
                  <span className="cs-fine">{due ? `Heir can be paid from ${[due.daa, due.utc].filter(Boolean).join(', ')}` : 'Reading when the heir can be paid'}</span>
                </span>
                <Link to={sitePath('dead_switch', r.covenant_id)} className="cs-btn cs-btn-solid cs-btn-sm">Check in</Link>
              </li>
            );
          })}
        </ul>
      ) : (
        <>
          <p className="cs-panel-lede">This wallet holds no armed switch here.</p>
        </>
      )}
    </div>
  );
}

/** The Switches tab side panel: what is armed and the next moment an heir can be paid. */
function SwitchSummary({ rows, daa }) {
  const nowMs = useContext(ReadingTime);
  const locked = coinTotal(rows);
  const next = rows.map((r) => nextDeadline('dead_switch', r, daa)).filter(Boolean).sort((x, y) => x[1] - y[1])[0];
  const due = next ? formatDaaDeadline(next[1], daa, nowMs) : null;
  return (
    <aside className="cs-panel cs-sw-summary" aria-label="Switches at a glance">
      <p className="cs-label">At a glance</p>
      <dl className="cs-stats">
        <div><dt>Armed</dt><dd className="cs-mono">{rows.length}</dd></div>
        <div><dt>Locked</dt><dd className="cs-mono">{kasText(locked) || 'Unavailable'}</dd></div>
      </dl>
      <p className="cs-fine">{due ? `The next heir can be paid from ${[due.daa, due.utc].filter(Boolean).join(', ')}, unless its holder checks in first.` : rows.length ? 'Reading when each heir can be paid.' : 'No switch is armed yet.'}</p>

      <p className="cs-fine">Holding a switch? Open it from the list and check in with the wallet that locked it.</p>
    </aside>
  );
}

function SwitchLive({ row, history, daa }) {
  const nowMs = useContext(ReadingTime);
  const st = row.state || {};
  const coinTime = history.hops[0]?.time;
  const interval = Number(st.interval);
  const base = Number(row.coin_daa);
  if (daa == null) return <CountdownRing progress={0} big="Unknown" small="Waiting for a fresh chain reading" />;
  if (base > 0 && interval > 0 && Number.isFinite(Number(daa))) {
    const target = base + interval;
    const leftDaa = Math.max(0, target - Number(daa));
    const p = Math.min(1, 1 - leftDaa / interval);
    const due = formatDaaDeadline(target, daa, nowMs);
    const small = leftDaa ? [due.daa, due.utc, 'until anyone can pay the heir'].filter(Boolean).join(', ') : `anyone can pay the heir now, ${due.daa}`;
    return <CountdownRing progress={p} big={leftDaa ? durationText(leftDaa) : 'Due'} small={small} tone={p < 0.66 ? 'ok' : p < 1 ? 'warn' : 'due'} />;
  }
  if (!coinTime || !interval) {
    return <CountdownRing progress={0} big={durationText(interval)} small={history.loading ? 'reading the coin age' : 'interval'} />;
  }
  const ageS = Math.max(0, nowMs / 1000 - coinTime / 1000);
  const leftDaa = Math.max(0, interval - ageS * getDaaRate());
  const p = Math.min(1, (ageS * getDaaRate()) / interval);
  const targetDaa = daa != null && Number.isFinite(Number(daa)) ? Number(daa) + leftDaa : 0;
  const due = targetDaa ? formatDaaDeadline(targetDaa, daa, nowMs) : { daa: '', utc: '' };
  const small = leftDaa
    ? [due.daa, due.utc, 'until anyone can pay the heir'].filter(Boolean).join(', ')
    : 'anyone can pay the heir now';
  return <CountdownRing progress={p} big={leftDaa ? durationText(leftDaa) : 'Due'} small={small} tone={p < 0.66 ? 'ok' : p < 1 ? 'warn' : 'due'} />;
}

function JoinOffer({ offer, fee }) {
  return (
    <div className="cs-offer">
      <div className="cs-offer-amt"><span className="cs-label">To join</span><b className="cs-mono">{kasText(offer.total)}</b></div>
      <p>{offer.text}, {offer.fee}. The payout uses the remaining balance after {fee ? `the ${fee} event fee` : 'the event fee'} and network fees.</p>
    </div>
  );
}

function PlayTab({ kind, game, row, daa, observedDaa, history, onStart, refresh }) {
  if (row) {
    const settlement = templateSettlement(kind, row, daa != null);
    const spent = settlement?.state === 'spent';
    const unavailable = settlement?.state === 'unavailable';
    const belowMinimum = ticBelowMinimum(kind, row);
    return (
      <div className="cs-play-grid">
        <div className="cs-play-main">
          {EVENT_KIND_SET.has(kind) ? (
            <section className="cs-panel" aria-label="Price and pools"><EventVisual kind={kind} row={row} /></section>
          ) : null}
          {kind === 'dead_switch' ? <section className="cs-panel cs-center" aria-label="Countdown"><SwitchLive row={row} history={history} daa={daa} /></section> : null}
          <section className="cs-panel cs-actions-panel" aria-label="Your actions">
            <div className="cs-panel-head"><p className="cs-label">{actionSectionLabel(kind)}</p><WalletPill /></div>
            {!spent && !unavailable && kind !== 'tic_match' && row.placement === 'waiting' && joinOffer(kind, row) ? <JoinOffer offer={joinOffer(kind, row)} fee={feePercent(row.state?.fee_bps)} /> : null}
            {belowMinimum && !spent ? (
              <div className="cs-alert" role="status">
                <b>This match cannot be joined.</b> It was opened with {kasText(unitAmount(row.state.amount)) || 'an unknown amount'}, below the script minimum of 1 KAS. The script checks that minimum in every step, so join, cancel and refund are all refused for this coin. New matches are closed here.
              </div>
            ) : null}
            {GAME_KIND_SET.has(kind) && !spent && !unavailable ? <CovexGamePlay game={game} row={row} /> : null}
            {spent ? (
              <div role="status" data-settlement="spent">
                <p className="cs-panel-lede">Output spent</p>
                <p className="cs-fine">The indexed coin can no longer be used. Open Transactions to trace its history, then check the spending transaction for any successor.</p>
              </div>
            ) : unavailable ? (
              <div role="status" data-settlement="unavailable">
                <p className="cs-panel-lede">Balance unavailable</p>
                <p className="cs-fine">We could not verify the current output and its state. Check the transaction and refresh before taking action.</p>
                <button type="button" className="cs-btn cs-btn-ghost" onClick={refresh}>Refresh balance</button>
              </div>
            ) : null}
            {settlement?.state === 'refund' ? (
              <p className="cs-panel-lede" data-settlement="refund">
                {settlement.outstanding == null ? 'Refund phase' : `${settlement.outstanding} outstanding receipt${settlement.outstanding === 1 ? '' : 's'}`}. Check the recipient before reviewing a refund.
              </p>
            ) : null}
            {settlement?.state === 'remaining' && <p className="cs-panel-lede">No outstanding receipts. The covenant still holds a balance.</p>}
            {kind === 'tic_match' && !belowMinimum && !spent && !unavailable ? <TicPlayPanel entryClosed row={row} daa={observedDaa} /> : null}
            {EVENT_KIND_SET.has(kind) && !spent && !unavailable ? <EventDepositPanel entryClosed kind={row.kind || kind} title={eventTitle(kind, row, game)} row={row} daa={observedDaa} /> : null}
            {!belowMinimum && !spent && !unavailable && <p className="cs-fine">{GAME_KIND_SET.has(kind) ? 'A wallet approval submits a signed move. Actions that need no signature can be sent immediately. Check confirmation before acting again.' : 'Check the recipient and network fee. If a signature is required, review it in your wallet. Select Send to submit.'}</p>}
          </section>
        </div>
        <aside className="cs-play-side"><StatePanel kind={row.kind || kind} row={row} daa={daa} /></aside>
      </div>
    );
  }
  return (
    <div className="cs-play-grid">
      <div className="cs-play-main">
        <section className="cs-panel" aria-label={EVENT_KIND_SET.has(kind) ? 'KAS price' : kind === 'dead_switch' ? 'Check in' : isBoardGame(kind) ? 'Starting position' : 'Practice board'}>
          {EVENT_KIND_SET.has(kind) ? <EventVisual kind={kind} row={null} /> : null}
          {isBoardGame(kind) ? <StartBoard kind={kind} caption={kind === 'tic_match' ? 'Empty grid for reference. Open an existing match to see its moves.' : undefined} /> : null}
          {kind === 'dead_switch' ? <SwitchCheckIn game={game} daa={daa} onStart={onStart} /> : null}
          {isBoardGame(kind) ? (
            <details className="cs-practice-more">
              <summary>Try a move in this browser only</summary>
              {kind === 'connect4' ? <PracticeConnect4 /> : null}
              {kind === 'checkers' ? <PracticeCheckers /> : null}
              {kind === 'tic_match' ? <PracticeTic /> : null}
            </details>
          ) : null}
        </section>
      </div>
      <aside className="cs-play-side">
        <section className="cs-panel" aria-label="On this page">
          <p className="cs-label">On this page</p>
          <p className="cs-panel-lede">Only what was opened here before. New events are made in Studio.</p>
          <dl className="cs-stats">
            <div><dt>Fee</dt><dd>{feePercent(game?.fee?.default_bps) || '2%'}</dd></div>
            <div><dt>Waiting</dt><dd className="cs-mono">{(game?.waiting || []).filter((r) => !ticBelowMinimum(kind, r)).length}</dd></div>
            <div><dt>{EVENT_KIND_SET.has(kind) ? 'Running' : kind === 'dead_switch' ? 'Armed' : 'In play'}</dt><dd className="cs-mono">{(game?.active || []).length}</dd></div>
          </dl>
          {/* no built-in create button; new events are made in Studio. */}
          <div className="cs-side-wallet"><WalletPill quiet /></div>
        </section>
        <InstanceList kind={kind} game={game} compact />
      </aside>
    </div>
  );
}


/** The lobby: every coin of this kind found on chain, newest state each 30 seconds. */
const LOBBY_GLYPH = { price_event: '▲▼', pool_event: '▮▯▮', guess_cent: '¢', checkers: '⛀', dead_switch: '⏻' };

function Lobby({ kind, game, daa, current, onStart }) {
  const rows = allRows(game);
  const review = rows.filter(r => GAME_KIND_SET.has(kind) && (
    templateSettlement(kind, r, daa != null)?.state !== 'available' ||
    (legacyBoard(kind, r) && r.placement !== 'finished')));
  const held = new Set(review);
  const available = rows.filter(r => !held.has(r));
  const open = available.filter((r) => r.placement === 'waiting');
  const live = available.filter((r) => r.placement === 'active');
  const done = available.filter((r) => r.placement === 'finished');
  const ev = EVENT_KIND_SET.has(kind);
  const sw = kind === 'dead_switch';
  const tic = kind === 'tic_match';
  const line = (r) => {
    const info = lobbyRow(kind, r, daa);
    const entry = siteEntry(kind, r, daa != null);
    const l = entry ? { ...info, ...entry, joinable:false } : info;
    if (templateSettlement(kind, r, daa != null)?.state === 'unavailable') {
      const previous = kasText(r.current_coin?.value_sompi);
      l.stake = previous ? `Last indexed ${previous}` : 'Balance unavailable';
    }
    return (
      <li key={r.covenant_id}>
        <Link to={sitePath(kind, r.covenant_id)} className={`cs-lob-row${r.covenant_id === current ? ' cs-lob-on' : ''}${l.joinable ? ' cs-lob-join' : ''}`} data-placement={r.placement}>
          <span className="cs-lob-art">{kind === 'connect4' || kind === 'tic_match' ? <MiniBoard kind={kind} state={r.state} /> : <span className="cs-lob-glyph" aria-hidden="true">{LOBBY_GLYPH[kind]}</span>}</span>
          <span className="cs-lob-main">
            <span className="cs-lob-top"><b className="cs-lob-stake cs-mono">{l.stake}</b><span className={`cs-lob-status cs-lob-${r.placement}`}>{l.status}</span></span>
            <span className="cs-lob-meta">{l.time ? <span>{l.time}</span> : null}<span className="cs-lob-pair"><span className="cs-lob-k">{sw ? 'Holder' : 'Opened by'}</span>{l.creator ? <ChainId value={l.creator} kind="pubkey" /> : <span className="cs-mono">unknown</span>}</span><span className="cs-lob-pair"><span className="cs-lob-k">Covenant</span><ChainId value={r.covenant_id} kind="id" /></span></span>
          </span>
          <span className={`cs-btn ${l.joinable ? 'cs-btn-solid' : 'cs-btn-ghost'} cs-btn-sm cs-lob-go`}>{l.action}</span>
        </Link>
      </li>
    );
  };
  const group = (label, list, empty) => (
    <div className="cs-lob-group">
      <p className="cs-label">{label} <span className="cs-lob-count cs-mono">{list.length}</span></p>
      {list.length ? <ul className="cs-lob-list">{list.map(line)}</ul> : <p className="cs-empty">{empty}</p>}
    </div>
  );
  const lobby = (
    <section className="cs-panel cs-panel-wide cs-lobby" aria-label={listSectionLabel(kind)}>
      <div className="cs-lob-head">
        <div>
          <p className="cs-label">{listSectionLabel(kind)}, read from the chain</p>
          <h2 className="cs-lob-title">{ev ? 'Events' : sw ? 'Switches' : tic ? 'Matches' : 'Open tables'}</h2>
        </div>
        {/* no built-in create button; new events are made in Studio. */}
      </div>
      <p className="cs-fine">{ev ? 'New deposits are closed. Choose an event to review its history and available actions.' : sw ? 'Check each listed switch and when the heir can be paid.' : tic ? 'New matches and joins are closed. Open an existing match to check its status.' : 'Check the deposit, move reserve and network fee before joining an eligible table.'}</p>
      {ev ? (
        <>
          {group('Deposits closed', [...open, ...live.filter((r) => Number(r.state?.phase) === 0)], 'No events in this stage.')}
          {group('Settling', live.filter((r) => Number(r.state?.phase) !== 0), 'Nothing is settling.')}
        </>
      ) : (
        <>
          {group(sw ? 'Armed' : tic ? 'Unmatched' : 'Waiting for an opponent', sw ? [...open, ...live] : open.filter((r) => !ticBelowMinimum(kind, r)), sw ? 'No switch yet.' : tic ? 'No unmatched games.' : 'No open table here.')}
          {sw ? null : group('In play', live, 'No match in play right now.')}
          {/* Old tic tac toe coins opened below the 1 KAS script minimum: shown for the record, never as open tables. */}
          {!sw && open.some((r) => ticBelowMinimum(kind, r)) ? group('Below the 1 KAS minimum, cannot be joined', open.filter((r) => ticBelowMinimum(kind, r)), '') : null}
        </>
      )}
      {review.length ? group('Check status', review, '') : null}
      {done.length ? group(ev ? 'Closed events' : tic ? 'Finished matches' : 'Finished, payout open', done, '') : null}
    </section>
  );
  return sw ? <div className="cs-sw-grid">{lobby}<SwitchSummary rows={[...open, ...live]} daa={daa} onStart={onStart} /></div> : lobby;
}

function InstanceList({ kind, game, compact = false, current }) {
  const rows = allRows(game);
  const live = rows.filter((r) => r.placement !== 'finished');
  const done = rows.filter((r) => r.placement === 'finished');
  const card = (r) => (
    <li key={r.covenant_id}>
      <Link to={sitePath(kind, r.covenant_id)} className={`cs-inst${r.covenant_id === current ? ' cs-inst-on' : ''}`} data-placement={r.placement}>
        <MiniBoard kind={kind} state={r.state} />
        <span className="cs-inst-main">
          <span className="cs-inst-phase"><span className={`cs-live-dot cs-dot-${r.placement}`} aria-hidden="true" />{sitePhaseLabel(kind, r)}</span>
          <span className="cs-inst-value">{kasText(r.current_coin?.value_sompi) || 'Unavailable'}{feePercent(r.fee_bps) ? `, fee ${feePercent(r.fee_bps)}` : ''}</span>
          <span className="cs-inst-id"><ChainId value={r.covenant_id} kind="id" /></span>
        </span>
        <span className="cs-inst-go" aria-hidden="true">→</span>
      </Link>
    </li>
  );
  return (
    <section className={`cs-panel${compact ? '' : ' cs-panel-wide'}`} aria-label="Instances">
      <p className="cs-label">Live now</p>
      {live.length ? <ul className="cs-insts">{live.map(card)}</ul> : <p className="cs-empty">Nothing live yet. Anything started appears here as soon as its coin is on chain.</p>}
      {!compact || done.length ? <p className="cs-label cs-label-gap">Finished, payout open</p> : null}
      {done.length ? <ul className="cs-insts">{done.map(card)}</ul> : !compact ? <p className="cs-empty">No finished instance with an unspent coin.</p> : null}
    </section>
  );
}

function HowTab({ kind, row }) {
  const bps = row?.fee_bps ?? row?.state?.fee_bps ?? row?.ctor_values?.fee_bps;
  const rate = safeUint(bps) !== null ? feePercent(bps) : '';
  const copy = SITE_COPY[kind];
  const steps = legacyBoard(kind, row) ? [
    ['Original match', 'Check the indexed coin on the board and follow its history under Transactions.'],
    ['Waiting', 'This version cannot take a second player. The opener can cancel an unmatched game.'],
    ['In play', 'The original move fee limit is too low for the current network. Covex cannot prepare new moves on this version.'],
    ['Finished', 'If the match already has a result, check the remaining coin before requesting the payout.'],
  ] : copy.how;
  return (
    <div className="cs-how">
      <ol className="cs-how-steps">
        {steps.map(([t, d], n) => (
          <li key={t} className="cs-how-step">
            <span aria-hidden="true" className="cs-how-n">{n + 1}</span>
            <h3>{t}</h3>
            <p>{d}</p>
          </li>
        ))}
      </ol>
      <section className="cs-payout" aria-label="Payout">
        <h3>Payout</h3>
        <p>{copy.payout}</p>
        <p>{rate ? `The listed event fee is ${rate}.` : 'Check the event fee on the original contract.'} Network fees are separate.</p>
        <p>Some steps need no signature. A deadline alone never confirms a payout. Verify the transaction on Kaspa.</p>
      </section>
    </div>
  );
}

function HistoryTab({ row, history }) {
  return (
    <section className="cs-panel cs-panel-wide" aria-label="Transactions from the chain">
      <p className="cs-label">Transactions from the chain, newest first</p>
      {history.hops.length ? (
        <ol className="cs-history">
          {history.hops.map((h, n) => (
            <li key={h.tx_id}>
              <span className="cs-history-n cs-mono">{history.hops.length - n}</span>
              <span className="cs-history-main">
                <ExplorerLink kind="txid" value={h.tx_id} network={h.network ?? row?.network ?? 'mainnet'}><ChainId value={h.tx_id} kind="txid" copy={false} /></ExplorerLink>
                <span>{h.tx_id === row.genesis_tx_id ? 'Created' : n === 0 ? 'Last indexed coin' : 'Move'}, {kasText(h.value) || 'Unavailable'}, {h.inputs} in, {h.outputs} out</span>
              </span>
              <span className="cs-history-time">{h.time ? new Date(h.time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : ''}</span>
            </li>
          ))}
        </ol>
      ) : null}
      {history.loading ? <p className="cs-fine">Reading the chain...</p> : null}
      {history.error ? <p className="cs-fine">{history.error} Showing what was read.</p> : null}
      {!history.loading && !history.hops.length && !history.error ? <p className="cs-empty">No transaction read yet.</p> : null}
    </section>
  );
}

// A browser record can locate a transaction. Only a fresh complete node
// lookup can show that the last indexed output was spent. Neither proves
// that a particular recipient was paid or rules out a successor output.
function GoneCoin({ kind, game, covenantId, spent = false, refresh }) {
  const refreshStatus = useContext(TemplateRead);
  const rec = lastCoinAction(covenantId);
  const tx = typeof rec?.txId === 'string' && /^[a-f0-9]{64}$/i.test(rec.txId) &&
    (!rec.network || rec.network === 'mainnet') ? rec.txId : null;
  return (
    <section className="cs-panel cs-panel-wide cs-gone" role="status" data-gone={spent ? 'spent' : 'unknown'}>
      <h2 className="cs-label">{spent ? 'Last indexed output spent' : 'Balance unavailable'}</h2>
      <p className="cs-panel-lede">{spent
        ? 'The last indexed coin has been consumed. Check the transaction for a new output and the amounts each recipient received.'
        : 'No current coin could be verified for this covenant. Check your transaction before trying again.'}</p>
      {tx && <p className="cs-fine">This browser saved a transaction ID. Confirmation and payment still need to be checked.</p>}
      <dl className="cs-ids">
        {tx && <div><dt>Saved ID</dt><dd><ExplorerLink kind="txid" value={tx} network="mainnet" className="cs-mono"><ChainId value={tx} kind="txid" copy={false} /></ExplorerLink></dd></div>}
        <div><dt>Covenant</dt><dd><ChainId value={covenantId} kind="id" /></dd></div>
      </dl>
      <div className="flex flex-wrap gap-3">
        {!spent && <button type="button" className="cs-btn cs-btn-ghost" onClick={() => { refreshStatus?.(); refresh?.(); }}>Refresh balance</button>}
        <Link to="/tool" className="cs-btn cs-btn-ghost">Offline recovery tool</Link>
        {game ? <Link to={sitePath(kind)} className="cs-btn cs-btn-ghost">All {game.title} instances</Link> : <Link to="/" className="cs-btn cs-btn-ghost">Back to Explore</Link>}
      </div>
    </section>
  );
}

export function RemovedTemplateStatus({ kind, covenantId, spent, refresh }) {
  return (
    <main className="cs-site" style={{ '--cs-accent':'#49EACB' }}>
      <div className="mx-auto max-w-3xl px-4 py-24">
        <h1 className="mb-6 text-2xl font-semibold">Covenant status</h1>
        <GoneCoin kind={kind} covenantId={covenantId} spent={spent} refresh={refresh} />
      </div>
    </main>
  );
}

export default function CovenantSite() {
  const params = useParams();
  const kind = siteKindOf(params.kind);
  const covenantId = params.covenantId ? String(params.covenantId).toLowerCase() : '';
  const [search] = useSearchParams();
  const { hash: urlHash, key: locationKey } = useLocation();
  const { body, loading, error, clock, refresh } = useTemplates();
  const games = useMemo(() => siteGames(body), [body]);
  const gameAll = games.find((g) => g.key === kind) || null;
  // v8: ?event=<listing id> shows one creator's event: its lobby lists only games paying its vault.
  const eventId = /^[0-9a-f]{64}$/.test(String(search.get('event') || '').toLowerCase()) ? String(search.get('event')).toLowerCase() : '';
  const listingsJ = useJson('/events/listings', { enabled: !!eventId });
  const eventListing = eventId ? (listingsJ.body?.listings || []).find((l) => l.listing_id_hex === eventId) || null : null;
  const gameBase = useMemo(() => {
    if (!gameAll || !eventListing) return gameAll;
    const v = String(eventListing.vault_hash_hex).toLowerCase();
    const pays = (r) => [r?.state?.fee_vault, r?.state?.owner_pk, r?.state?.fields?.fee_vault, r?.ctor_values?.init_fee_vault].some((x) => String(x || '').toLowerCase() === v);
    return { ...gameAll, waiting: (gameAll.waiting || []).filter(pays), active: (gameAll.active || []).filter(pays), finished: (gameAll.finished || []).filter(pays), legacy: [] };
  }, [gameAll, eventListing]);
  const swRows = useMemo(() => (kind === 'dead_switch' && gameBase ? [...(gameBase.waiting || []), ...(gameBase.active || [])] : []), [kind, gameBase]);
  const coinDaa = useCoinDaa(swRows, kind === 'dead_switch');
  const game = useMemo(() => {
    if (!gameBase || kind !== 'dead_switch') return gameBase;
    const add = (r) => (coinDaa[r.covenant_id] ? { ...r, coin_daa: coinDaa[r.covenant_id] } : r);
    return { ...gameBase, waiting: (gameBase.waiting || []).map(add), active: (gameBase.active || []).map(add) };
  }, [gameBase, coinDaa, kind]);
  const row = useMemo(() => (game ? findRow(game, covenantId) : null), [game, covenantId]);
  const { daa:estimate, nowMs } = useGameClock(clock, 250);
  const degraded = body?.registry_error || body?.degraded || body?.complete === false ||
    body?.node_read === false || (body?.network !== undefined && body.network !== 'mainnet') ||
    game?.tables?.some(t => t.instances_error);
  const daa = degraded ? null : estimate;
  // Details is the fixed control at the top right now, so the bar leaves it out.
  const tabs = siteTabLabels(kind, { instance: !!covenantId }).filter(([id]) => id !== 'terminal').filter(([id]) => id !== 'create');
  const homeTab = covenantId ? 'play' : 'games';
  // ?tab= wins; a #details (or #create, #how, #history) fragment names a tab too.
  const urlTab = search.get('tab') || tabFromHash(urlHash) || null;
  const [choice, setChoice] = useState(null);
  const tabState = choice?.key === locationKey ? choice.tab : urlTab || homeTab;
  const tab = tabs.some(([id]) => id === tabState) ? tabState : homeTab;
  const history = useChainHistory(row, !!row && (tab === 'history' || kind === 'dead_switch'));
  // The tab lives in the URL for sharing, written with replaceState so the shell's
  // scroll-to-top on every router navigation does not throw the reader back to the hero.
  const go = useCallback((id) => {
    setChoice({ key: locationKey, tab: id });
    if (typeof window === 'undefined') return;
    const u = new URL(window.location.href);
    if (id === homeTab) u.searchParams.delete('tab'); else u.searchParams.set('tab', id);
    u.hash = '';
    window.history.replaceState(window.history.state, '', `${u.pathname}${u.search}`);
    // A sticky tab can already be in view while the new panel starts
    // above it. Target the panel and respect the measured scroll padding.
    window.requestAnimationFrame(() => document.getElementById('cs-tab-panel')?.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      block: 'start',
    }));
  }, [homeTab, locationKey]);
  // Visit a shared tab once. A new copy of the indexed row arrives on
  // every poll, even when the user has since scrolled back to the hero.
  const hasGame = !!game;
  useEffect(() => {
    if (!urlTab || !hasGame) return undefined;
    const t = window.requestAnimationFrame(() => {
      document.getElementById('cs-tab-panel')?.scrollIntoView({ behavior: 'instant', block: 'start' });
    });
    return () => window.cancelAnimationFrame(t);
  }, [urlTab, hasGame, locationKey]);
  // The tab bar scrolls sideways on a phone. Keep the active tab fully inside it on first paint
  // (including a #details or ?tab= link) and on every switch. Only the bar moves, never the page.
  useEffect(() => {
    if (!game) return undefined;
    return watchTabBar(document.querySelector('.cs-tabs-in'));
  }, [tab, game]);
  const rows = allRows(game);
  const counts = heroCounts(kind, GAME_KIND_SET.has(kind)
    ? rows.filter(r => templateSettlement(kind, r, true)?.state === 'available' && (!legacyBoard(kind, r) || r.placement === 'finished'))
    : rows); // Live leaves out a stuck coin the script refuses
  const accent = siteAccentOf(SITE_COPY[kind]?.accent);

  const [top, setTop] = useState(0);
  const [tabsH, setTabsH] = useState(0);
  useEffect(() => {
    const footer = document.querySelector('footer.site-footer');
    const measure = () => {
      const h = document.querySelector('.site-header');
      const cs = h ? getComputedStyle(h) : null;
      const headerH = h && cs && (cs.position === 'fixed' || cs.position === 'sticky') ? Math.round(h.getBoundingClientRect().height) : 0;
      setTop(headerH);
      const tabsEl = document.getElementById('cs-tabs');
      const nextTabsH = tabsEl ? Math.round(tabsEl.getBoundingClientRect().height) : 0;
      setTabsH(nextTabsH);
      const site = document.querySelector('.cs-site');
      // A short guide still needs enough scroll range to move its hero
      // clear of the sticky controls. Count any visible footer only once.
      site?.style.setProperty('--cs-footer-h', `${Math.floor(footer?.getBoundingClientRect().height || 0)}px`);
      const measured = site && parseFloat(getComputedStyle(site).getPropertyValue('--cs-back-h'));
      const backH = Number.isFinite(measured) ? measured : 52;
      document.documentElement.style.scrollPaddingTop = `${headerH + backH + nextTabsH + 8}px`;
    };
    measure();
    // The responsive header can finish changing after the resize event.
    // Reconcile both rows before computing the space for a focused action.
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    const header = document.querySelector('.site-header');
    const tabsEl = document.getElementById('cs-tabs');
    if (header) observer?.observe(header);
    if (tabsEl) observer?.observe(tabsEl);
    if (footer) observer?.observe(footer);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      document.documentElement.style.scrollPaddingTop = '';
    };
  }, [game, tab]);
  useEffect(() => {
    if (game) setPageTitleOverride([eventTitle(kind, row, game), row ? shortId(row.covenant_id) : '']);
    return () => clearPageTitleOverride();
  }, [game, row, kind]);

  if (covenantId && !loading && !game && (EVENT_KIND_SET.has(kind) || kind === 'tic_match')) {
    return <RemovedTemplateStatus kind={kind} covenantId={covenantId} refresh={refresh} />;
  }
  if (params.kind === 'chess') return <Navigate to="/studio/games/chess" replace />;
  if (!kind) return <Navigate to="/" replace />;
  if (params.kind !== kind) return <Navigate to={`${sitePath(kind, covenantId)}${search.toString() ? `?${search}` : ''}`} replace />;
  // Owner decision t64s336: a kind taken off Explore for a Studio event that replaced it. Its landing
  // page goes to the new event once no coin of the old one is left; until then its coins stay here.
  const moved = !!game && game.listed === false && !!game.movedTo && !covenantId && !eventId;
  if (moved && !loading && rows.length === 0 && (game.legacy || []).length === 0) return <Navigate to={game.movedTo} replace />;

  return (
    <main className="cs-site" data-site-kind={kind} data-theme={siteThemeOf(kind)} data-template="1" data-board-game={isBoardGame(kind) ? '1' : undefined} style={{ '--cs-accent': accent, '--cs-top': `${top}px`, '--cs-tabs-h': `${tabsH}px` }}>
      <SiteBackBar details={game ? <CovenantDetails kind={row?.kind || kind} row={row} title={eventTitle(kind, row, game)} game={game} /> : (
        <article className="cxd-reference" role="status">
          <h3>{loading ? 'Reading the event listing' : error ? 'The listing could not be read' : 'Listing not found'}</h3>
          <p>{loading ? 'Spending conditions and settlement information will appear here when the listing is available.'
            : 'No balance or settlement can be confirmed here. Check the original transaction and your recovery record.'}</p>
          {!loading && <button className="cd-btn" type="button" onClick={refresh}>Check again</button>}
        </article>
      )} />
      {moved ? <p className="cs-moved" role="note"><Link to={game.movedTo}>This game has a new page.</Link> Open the original match to check its status and any remaining actions.</p> : null}
      <CoinNote ids={[covenantId, row?.covenant_id, row?.genesis_tx_id]} />
      {!game ? (
        <div className="cs-loading" role="status">
          <span className="cs-skel" />
          <p>{loading ? 'Reading the listed events' : error || 'This covenant is not open here.'}</p>
        </div>
      ) : (
        <ReadingTime.Provider value={nowMs}>
          {daa == null && <p className="cs-fine" role="status">Clock unavailable. Showing the last indexed state while we check the chain again.</p>}
          <Hero kind={kind} game={game} row={row} daa={daa} observation={clock?.nowDaa} counts={counts} onStart={() => go('create')} onLive={() => go(row ? 'play' : 'games')} />
          <nav id="cs-tabs" className="cs-tabs" aria-label={`${game.title} sections`}>
            <div className="cs-tabs-in" role="tablist">
              {tabs.map(([id, label]) => (
                <button key={id} type="button" role="tab" aria-selected={tab === id} className={`cs-tab${tab === id ? ' cs-tab-on' : ''}`} onClick={() => go(id)}>{label}</button>
              ))}
            </div>
          </nav>
          <div className="cs-body" role="tabpanel" id="cs-tab-panel">
            {covenantId && !row ? <GoneCoin kind={kind} game={game} covenantId={covenantId} refresh={refresh} /> : null}
            {tab === 'play' && (!covenantId || row) ? <PlayTab kind={kind} game={game} row={row} daa={daa} observedDaa={daa == null ? null : clock.nowDaa} refresh={refresh} history={history} onStart={() => go('create')} /> : null}
            {tab === 'create' ? (
              <section className="cs-panel cs-panel-create" aria-label="New events" data-create-retired="1">
                <p className="cs-label">New events are made in Studio</p>
                <p className="cs-fine">Open an existing event to check its history and remaining actions. To make a new event, write its covenant and interface in Studio.</p>
                <p><Link to="/sandbox" className="cs-btn cs-btn-solid">Open Studio</Link></p>
              </section>
            ) : null}
            {tab === 'how' ? <HowTab kind={kind} row={row} /> : null}
            {tab === 'games' || tab === 'play' ? <CreatorFeePanel kind={kind} rows={rows} /> : null}
            {tab === 'games' ? <Lobby kind={kind} game={game} daa={daa} current={row?.covenant_id} onStart={() => go('create')} /> : null}
            {tab === 'history' && row ? <HistoryTab row={row} history={history} /> : null}
          </div>
        </ReadingTime.Provider>
      )}
    </main>
  );
}
