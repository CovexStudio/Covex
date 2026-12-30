import { ExplorerLink } from '../components/ExplorerLink.jsx';
import CoinNote from '../components/CoinNote.jsx';
// CovenantSite.jsx - one full site per covenant kind (, 2026-11-25).
//
// /c/:kind is the kind's site: moving cover, live block score, a board or chart, the guided
// Create flow, how it works and pays, every live and finished instance, and a Terminal with
// the contract. /c/:kind/:covenantId is one instance: its chain state, its board or chart with
// the wallet actions, its history read from the chain, and its script. The listing only holds
// coins the node shows unspent with a covenant id; nothing is made up, signed or sent here
// without the player's wallet, and the covenant on Kaspa decides every outcome.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { historyContext, importHistory, HISTORY_BYTES } from './roundHistory.js';
import { Link, Navigate, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { apiUrl } from '../lib/apiBase';
import { useWallet } from '../components/WalletContext';
import { siteGames, useTemplates } from '../components/ExploreCovenantGames.jsx';
import CovexGamePlay from '../components/CovexGamePlay.jsx';
import { CreatorFeePanel, EventDepositPanel, TicPlayPanel } from '../components/GamePlay.jsx';
import { feePercent, kasText, shortId } from '../lib/covenantGames.js';
import SiteHeroArt from './SiteHeroArt.jsx';
import { openWallet } from './SiteCreateFlow.jsx';
import StartBoard, { StartFlow } from '../components/startBoards/StartBoard.jsx';
import { isBoardGame } from '../lib/startBoard.js';
import {
  CountdownRing, MiniBoard, PoolBars, PracticeCheckers, PracticeConnect4, PracticeTic, PriceChart, SideBar, Ticker,
} from './siteBoards.jsx';
import {
  EVENT_KIND_SET, GAME_KIND_SET, SITE_COPY, allRows, contractFeeText, chartPrice, countdown, durationText, feeRangeText,
  eventTitle, findRow, liveDaa, nextDeadline, phaseLabel, poolSizes, rangeLabels, rangeOf, rowStats, siteKindOf,
  sitePath, usdOfE8, joinOffer, ticBelowMinimum, heroCounts, kindLabel, lobbyRow,
  isPlayGame, listSectionLabel, actionSectionLabel, heroPrimaryLabel, heroSecondaryLabel, feeVaultLine, siteTabLabels,
  creatorOf,
} from './siteKinds.js';
import CovenantDetails from '../components/details/CovenantDetails.jsx';
import { tabFromHash, watchTabBar } from '../lib/tabBarScroll.js';
import { formatDaaDeadline, getDaaRate, observeDaa } from '../lib/daa.js';
import { coinActionState, lastCoinAction } from '../lib/coinActions.js';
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

/** The DAA score, moving at the measured rate from the last listing read. */
function useLiveDaa(base) {
  const [at, setAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setAt(Date.now());
    if (base != null) observeDaa(base, Date.now());
  }, [base]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);
  return liveDaa(base, at, now);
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
          hops.push({ tx_id: tx, time: Number(t.block_time) || null, accepted: t.is_accepted !== false, value: Number(outs[0]?.amount || 0), outputs: outs.length, inputs: Array.isArray(t.inputs) ? t.inputs.length : 0 });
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

function CopyText({ text, label = 'Copy' }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="cs-copy" onClick={() => { navigator.clipboard?.writeText(String(text || '')).then(() => { setDone(true); setTimeout(() => setDone(false), 1400); }).catch(() => {}); }}>
      {done ? 'Copied' : label}
    </button>
  );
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

function Hero({ kind, game, row, daa, onLive, counts }) {
  const copy = SITE_COPY[kind];
  const fee = feePercent(row?.fee_bps ?? game?.fee?.default_bps);
  const boardGame = isBoardGame(kind) && !row;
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
        <p className="cs-kicker">{kindLabel(kind)}{row ? `, ${phaseLabel(kind, row)}` : ''}</p>
        <h1 id="cs-title" className="cs-title">{eventTitle(kind, row, game)}</h1>
        <p className="cs-lede">{copy.hero}</p>
        <dl className="cs-hero-facts">
          <div><dt>DAA score</dt><dd className="cs-mono"><Ticker value={daa} /></dd></div>
          {fee ? <div><dt>Creator fee</dt><dd>{fee}</dd></div> : null}
          {row ? <div><dt>In the covenant</dt><dd>{kasText(row.current_coin?.value_sompi) || '0 KAS'}</dd></div> : <><div><dt>Live</dt><dd>{counts.live}</dd></div><div><dt>Finished</dt><dd>{counts.finished}</dd></div></>}
        </dl>
        <div className="cs-hero-cta">
          {/* built-in kinds take no new events, so the hero only opens what exists. */}
          {row ? (
            <button type="button" className="cs-btn cs-btn-solid" onClick={onLive}>{heroPrimaryLabel(kind, row)}</button>
          ) : (
            <button type="button" className="cs-btn cs-btn-solid" onClick={onLive}>{heroSecondaryLabel(kind, null)}</button>
          )}
        </div>
        </div>
        {boardGame ? <div className="cs-hero-board"><StartBoard kind={kind} /></div> : null}
        {boardGame ? <StartFlow joinHint="Or join an open game in the lobby and match that amount." /> : null}
      </div>
    </section>
  );
}

function StatePanel({ kind, row, daa }) {
  const stats = rowStats(kind, row);
  const dl = nextDeadline(kind, row, daa);
  const cd = dl ? countdown(dl[1], daa) : null;
  const due = dl ? formatDaaDeadline(dl[1], daa, Date.now()) : { daa: '', utc: '' };
  return (
    <section className="cs-panel cs-state" aria-label="Live state from the chain">
      <div className="cs-panel-head">
        <p className="cs-label">Live from the chain</p>
        <span className={`cs-badge cs-badge-${row.placement}`}>{phaseLabel(kind, row)}</span>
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
      {open ? <EventHistory key={historyContext(row)} kind={kind} row={row} /> : <EventStats kind={kind} row={row} points={[]} />}
    </>
  );
}

// Imported history lives in this panel only. Closing it clears the data.
function EventHistory({ kind, row }) {
  const current = useRef(null);
  const [history, setHistory] = useState(null);
  const [status, setStatus] = useState('');
  useEffect(() => () => current.current?.abort(), []);
  function clear() {
    current.current?.abort();
    current.current = null;
    setHistory(null);
    setStatus('');
  }
  async function load(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    clear();
    if (file.size > HISTORY_BYTES) {
      setStatus('Choose a JSON file no larger than 2 MiB.');
      return;
    }
    const controller = new AbortController();
    current.current = controller;
    setStatus('Checking signatures on this device…');
    try {
      const data = await importHistory(new Uint8Array(await file.arrayBuffer()), row, controller.signal);
      if (controller.signal.aborted) return;
      setHistory(data);
      setStatus('');
    } catch {
      if (!controller.signal.aborted) setStatus('Could not verify the file. Check the original messages, signatures and event key. Each round and time must be unique.');
    } finally {
      if (current.current === controller) current.current = null;
    }
  }
  function save() {
    const link = document.createElement('a');
    const url = URL.createObjectURL(new Blob([history.file], { type: 'application/json' }));
    link.href = url;
    link.download = 'signed-history.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const last = history?.points.at(-1);
  return (
    <>
      <p className="cs-fine">Select a JSON file with up to 2,048 signed rounds. Verification runs locally. The chart does not select a settlement price.</p>
      <label className="cs-fine">Import price history (2 MiB maximum)
        <input style={{ display: 'block', maxWidth: '100%', minHeight: 44, paddingBlock: 8 }} type="file" accept=".json,application/json" onChange={load} />
      </label>
      {status && <p className="cs-fine" role="status">{status}</p>}
      <EventStats kind={kind} row={row} points={history?.points ?? []} />
      {last && <>
        <p className="cs-fine" role="status">{history.total} verified. Showing {history.points.length}. Newest imported round #{last[2]} at {chartPrice(last[1])} on {new Date(last[0] * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC')}.</p>
        <button type="button" className="cs-btn" onClick={save}>Download signed records</button>
      </>}
      {(history || status) && <button type="button" className="cs-btn" onClick={clear}>{history ? 'Clear history' : 'Dismiss'}</button>}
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
        {row ? <SideBar higher={Number(st.total_h || 0) * 1e6} lower={Number(st.total_b || 0) * 1e6} nHigh={Number(st.n_h || 0)} nLow={Number(st.n_b || 0)} /> : null}
      </>
    );
  }
  const isPips = row?.kind === 'guess_pips' || kind === 'guess_pips';
  const best = Number(st.best_set) === 1 ? (isPips ? Number(st.best_pips) / 10000 : Number(st.best_cents) / 100) : null;
  const fixed = isPips && cv.stake != null ? Number(cv.stake) * 1e6 : 0;
  return (
    <>
      {points.length > 0 && <PriceChart points={points} lines={best ? [best] : []} label={best ? 'KAS-USD, signed price rounds, line = closest guess' : 'KAS-USD, signed price rounds'} />}
      {row ? <div className="cs-guess"><span>Pool</span><strong className="cs-mono">{kasText(Number(st.pool || 0) * 1e6) || '0 KAS'}</strong>{fixed ? <span>{kasText(fixed)} / guess</span> : null}{best != null ? <span>closest guess ${best.toFixed(isPips ? 4 : 2)}</span> : <span>no closest guess yet</span>}</div> : null}
    </>
  );
}


/** The Check in tab before a switch is opened: the connected wallet's own switches with their real
 * deadlines, or how to get there. No browser clock: every number here is read from the chain. */
function SwitchCheckIn({ game, daa }) {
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
            const due = dl ? formatDaaDeadline(dl[1], daa, Date.now()) : null;
            return (
              <li key={r.covenant_id}>
                <span className="cs-sw-mine-main">
                  <b>{kasText(r.current_coin?.value_sompi) || '0 KAS'} locked</b>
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
  const locked = rows.reduce((n, r) => n + Number(r.current_coin?.value_sompi || 0), 0);
  const next = rows.map((r) => nextDeadline('dead_switch', r, daa)).filter(Boolean).sort((x, y) => x[1] - y[1])[0];
  const due = next ? formatDaaDeadline(next[1], daa, Date.now()) : null;
  return (
    <aside className="cs-panel cs-sw-summary" aria-label="Switches at a glance">
      <p className="cs-label">At a glance</p>
      <dl className="cs-stats">
        <div><dt>Armed</dt><dd className="cs-mono">{rows.length}</dd></div>
        <div><dt>Locked</dt><dd className="cs-mono">{kasText(locked) || '0 KAS'}</dd></div>
      </dl>
      <p className="cs-fine">{due ? `The next heir can be paid from ${[due.daa, due.utc].filter(Boolean).join(', ')}, unless its holder checks in first.` : rows.length ? 'Reading when each heir can be paid.' : 'No switch is armed yet.'}</p>

      <p className="cs-fine">Holding a switch? Open it from the list and check in with the wallet that locked it.</p>
    </aside>
  );
}

function SwitchLive({ row, history, daa }) {
  const st = row.state || {};
  const coinTime = history.hops[0]?.time;
  const interval = Number(st.interval);
  const base = Number(row.coin_daa);
  if (base > 0 && interval > 0 && daa != null && Number.isFinite(Number(daa))) {
    const target = base + interval;
    const leftDaa = Math.max(0, target - Number(daa));
    const p = Math.min(1, 1 - leftDaa / interval);
    const due = formatDaaDeadline(target, daa, Date.now());
    const small = leftDaa ? [due.daa, due.utc, 'until anyone can pay the heir'].filter(Boolean).join(', ') : `anyone can pay the heir now, ${due.daa}`;
    return <CountdownRing progress={p} big={leftDaa ? durationText(leftDaa) : 'Due'} small={small} tone={p < 0.66 ? 'ok' : p < 1 ? 'warn' : 'due'} />;
  }
  if (!coinTime || !interval) {
    return <CountdownRing progress={0} big={durationText(interval)} small={history.loading ? 'reading the coin age' : 'interval'} />;
  }
  const ageS = Math.max(0, Date.now() / 1000 - coinTime / 1000);
  const leftDaa = Math.max(0, interval - ageS * getDaaRate());
  const p = Math.min(1, (ageS * getDaaRate()) / interval);
  const targetDaa = daa != null && Number.isFinite(Number(daa)) ? Number(daa) + leftDaa : 0;
  const due = targetDaa ? formatDaaDeadline(targetDaa, daa, Date.now()) : { daa: '', utc: '' };
  const small = leftDaa
    ? [due.daa, due.utc, 'until anyone can pay the heir'].filter(Boolean).join(', ')
    : 'anyone can pay the heir now';
  return <CountdownRing progress={p} big={leftDaa ? durationText(leftDaa) : 'Due'} small={small} tone={p < 0.66 ? 'ok' : p < 1 ? 'warn' : 'due'} />;
}

function JoinOffer({ offer, fee }) {
  return (
    <div className="cs-offer">
      <div className="cs-offer-amt"><span className="cs-label">To join</span><b className="cs-mono">{kasText(offer.total)}</b></div>
      <p>{offer.text}, {offer.fee}. Whoever wins gets both deposits{fee ? `, less the ${fee} fee` : ''}, paid by the script.</p>
    </div>
  );
}

function PlayTab({ kind, game, row, daa, history, onStart }) {
  if (row) {
    return (
      <div className="cs-play-grid">
        <div className="cs-play-main">
          {EVENT_KIND_SET.has(kind) ? (
            <section className="cs-panel" aria-label="Price and pools"><EventVisual kind={kind} row={row} /></section>
          ) : null}
          {kind === 'dead_switch' ? <section className="cs-panel cs-center" aria-label="Countdown"><SwitchLive row={row} history={history} daa={daa} /></section> : null}
          <section className="cs-panel cs-actions-panel" aria-label="Your actions">
            <div className="cs-panel-head"><p className="cs-label">{actionSectionLabel(kind)}</p><WalletPill /></div>
            {row.placement === 'waiting' && joinOffer(kind, row) && !ticBelowMinimum(kind, row) ? <JoinOffer offer={joinOffer(kind, row)} fee={feePercent(row.state?.fee_bps)} /> : null}
            {ticBelowMinimum(kind, row) ? (
              <div className="cs-alert" role="status">
                <b>This match cannot be joined.</b> It was opened with {kasText(Number(row.state.amount) * 1000000)}, below the script minimum of 1 KAS. The script checks that minimum in every step, so join, cancel and refund are all refused for this coin. Open a new match from 1 KAS.
              </div>
            ) : null}
            {GAME_KIND_SET.has(kind) ? <CovexGamePlay game={game} row={row} /> : null}
            {kind === 'tic_match' && !ticBelowMinimum(kind, row) ? <TicPlayPanel row={row} daa={daa} /> : null}
            {EVENT_KIND_SET.has(kind) ? <EventDepositPanel kind={row.kind || kind} title={eventTitle(kind, row, game)} row={row} daa={daa} /> : null}
            <p className="cs-fine">{GAME_KIND_SET.has(kind) ? 'Every action is signed in your wallet and checked against the covenant on Kaspa. Approving it in the wallet sends it.' : 'Every action is signed in your wallet, checked against the covenant on Kaspa, and only sent when you tap Send.'}</p>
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
          {isBoardGame(kind) ? <StartBoard kind={kind} /> : null}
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
  const open = rows.filter((r) => r.placement === 'waiting');
  const live = rows.filter((r) => r.placement === 'active');
  const done = rows.filter((r) => r.placement === 'finished');
  const ev = EVENT_KIND_SET.has(kind);
  const sw = kind === 'dead_switch';
  const line = (r) => {
    const l = lobbyRow(kind, r, daa);
    return (
      <li key={r.covenant_id}>
        <Link to={sitePath(kind, r.covenant_id)} className={`cs-lob-row${r.covenant_id === current ? ' cs-lob-on' : ''}${l.joinable ? ' cs-lob-join' : ''}`} data-placement={r.placement}>
          <span className="cs-lob-art">{kind === 'connect4' || kind === 'tic_match' ? <MiniBoard kind={kind} state={r.state} /> : <span className="cs-lob-glyph" aria-hidden="true">{LOBBY_GLYPH[kind]}</span>}</span>
          <span className="cs-lob-main">
            <span className="cs-lob-top"><b className="cs-lob-stake cs-mono">{l.stake}</b><span className={`cs-lob-status cs-lob-${r.placement}`}>{l.status}</span></span>
            <span className="cs-lob-meta">{l.time ? <span>{l.time}</span> : null}<span className="cs-lob-pair"><span className="cs-lob-k">{sw ? 'Holder' : 'Opened by'}</span>{l.creator ? <ChainId value={l.creator} kind="pubkey" /> : <span className="cs-mono">unknown</span>}</span><span className="cs-lob-pair"><span className="cs-lob-k">Covenant</span><ChainId value={r.covenant_id} kind="id" /></span></span>
          </span>
          <span className={`cs-btn ${l.joinable || (ev && l.action === 'Enter') ? 'cs-btn-solid' : 'cs-btn-ghost'} cs-btn-sm cs-lob-go`}>{l.action}</span>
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
          <h2 className="cs-lob-title">{ev ? 'Live events' : sw ? 'Switches' : 'Open tables'}</h2>
        </div>
        {/* no built-in create button; new events are made in Studio. */}
      </div>
      <p className="cs-fine">{ev ? 'Enter any event that is open for deposits. Each entry is signed in your wallet, checked against the covenant on Kaspa, and then sent.' : sw ? 'Every switch on chain, with the time left before the heir can be paid.' : 'Join any open table with the same deposit as its opener.'}</p>
      {ev ? (
        <>
          {group('Open for entries', [...open, ...live.filter((r) => Number(r.state?.phase) === 0)], 'No event is open here.')}
          {group('Settling', live.filter((r) => Number(r.state?.phase) !== 0), 'Nothing is settling.')}
        </>
      ) : (
        <>
          {group(sw ? 'Armed' : 'Waiting for an opponent', sw ? [...open, ...live] : open.filter((r) => !ticBelowMinimum(kind, r)), sw ? 'No switch yet.' : 'No open table here.')}
          {sw ? null : group('In play', live, 'No match in play right now.')}
          {/* Old tic tac toe coins opened below the 1 KAS script minimum: shown for the record, never as open tables. */}
          {!sw && open.some((r) => ticBelowMinimum(kind, r)) ? group('Below the 1 KAS minimum, cannot be joined', open.filter((r) => ticBelowMinimum(kind, r)), '') : null}
        </>
      )}
      {done.length ? group('Finished, payout open', done, '') : null}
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
          <span className="cs-inst-phase"><span className={`cs-live-dot cs-dot-${r.placement}`} aria-hidden="true" />{phaseLabel(kind, r)}</span>
          <span className="cs-inst-value">{kasText(r.current_coin?.value_sompi) || '0 KAS'}{feePercent(r.fee_bps) ? `, fee ${feePercent(r.fee_bps)}` : ''}</span>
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

function HowTab({ kind, game }) {
  const copy = SITE_COPY[kind];
  return (
    <div className="cs-how">
      <ol className="cs-how-steps">
        {copy.how.map(([t, d], n) => (
          <li key={t} className="cs-how-step" style={{ '--i': n }}>
            <span className="cs-how-n">{n + 1}</span>
            <h3>{t}</h3>
            <p>{d}</p>
          </li>
        ))}
      </ol>
      <section className="cs-panel cs-payout" aria-label="Payout">
        <p className="cs-label">Payout</p>
        <p className="cs-panel-lede">{copy.payout}</p>
        <ul className="cs-facts">
          <li>Fee: {feeRangeText(kind, game?.fee)}, set by the event creator when the event was published. {feeVaultLine(kind)}</li>
          <li>Every step and payout is a Kaspa transaction the covenant checks. Covex does not decide the outcome.</li>
          <li>Keyless steps (claims, timeouts, triggers, settles and payouts) are sent automatically by the payout sender, after the same engine check.</li>
        </ul>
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
                <span>{h.tx_id === row.genesis_tx_id ? 'Created' : n === 0 ? 'Current coin' : 'Move'}, {kasText(h.value) || '0 KAS'}, {h.inputs} in, {h.outputs} out</span>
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

const SOURCE_OF = { price_event: ['price_event.sil', 'price_receipt.sil'], pool_event: ['pool_event.sil', 'pool_receipt.sil'], guess_cent: ['guess_pips.sil', 'guess_cent.sil', 'guess_receipt.sil'], tic_match: ['tic_match.sil'], connect4: ['connect4.sil', 'fee_vault.sil'], checkers: ['checkers.sil', 'fee_vault.sil'], dead_switch: ['dead_switch.sil', 'fee_vault.sil'] };

async function sha256Hex(text) {
  if (!globalThis.crypto?.subtle) return '';
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function SourceView({ kind }) {
  const files = SOURCE_OF[kind] || [];
  const [file, setFile] = useState(files[0]);
  const [src, setSrc] = useState({ text: '', sha: '', error: '' });
  const [pins, setPins] = useState(null);
  useEffect(() => {
    fetch('/covenant-src/manifest.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then(setPins).catch(() => setPins(null));
  }, []);
  useEffect(() => {
    if (!file) return undefined;
    let dead = false;
    setSrc({ text: '', sha: '', error: '' });
    fetch(`/covenant-src/${file}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error('missing'))))
      .then(async (text) => { const sha = await sha256Hex(text); if (!dead) setSrc({ text, sha, error: '' }); })
      .catch(() => { if (!dead) setSrc({ text: '', sha: '', error: 'The source file could not be read.' }); });
    return () => { dead = true; };
  }, [file]);
  const pin = pins?.files?.[file];
  return (
    <div className="cs-src">
      <div className="cs-src-tabs" role="tablist" aria-label="Contract files">
        {files.map((f) => <button key={f} type="button" role="tab" aria-selected={f === file} className={`cs-src-tab${f === file ? ' cs-src-tab-on' : ''}`} onClick={() => setFile(f)}>{f}</button>)}
      </div>
      <p className="cs-fine cs-mono cs-break">
        sha256 {src.sha || '...'}{pin && src.sha ? (pin === src.sha ? '  matches the published source' : '  differs from the published source') : ''}
      </p>
      <pre className="cs-code">{src.error || src.text || 'Loading...'}</pre>
    </div>
  );
}

function TerminalTab({ kind, game, row }) {
  const t = game?.tables?.[0] || {};
  const lines = row ? [
    ['covenant_id', row.covenant_id],
    ['script hash', row.template_hash || t.template_hash || ''],
    ['genesis_tx', row.genesis_tx_id],
    ['coin', `${row.current_coin?.tx_id}:${row.current_coin?.index}`],
    ['address', row.current_coin?.address || ''],
    ['value', kasText(row.current_coin?.value_sompi)],
    ['unspent', String(row.current_coin?.unspent)],
    ['script', `${Math.round(String(row.redeem_hex || '').length / 2)} bytes`],
    ['fee_bps', String(row.fee_bps ?? '')],
  ] : [
    ['contract', t.contract || ''],
    ['code hash', t.template_hash || 'one compile (constants in the code)'],
    ['entries', (t.move_entries || []).join(', ')],
    ['join', t.join_entry || ''],
    ['state', (t.state_fields || []).join(', ')],
    ['ctor', (t.public_ctor || []).join(', ')],
    ['fee.chain', contractFeeText(kind)],
    ['fee.site', `${feeRangeText(kind, game?.fee)}, set by the event creator at publish; paid into the fee vault of the event's original creator`],
    ['listing', 'unspent coins with a covenant id, checked on the node'],
    ['live', `${(game?.waiting || []).length} waiting, ${(game?.active || []).length} ${EVENT_KIND_SET.has(kind) || kind === 'dead_switch' ? 'live' : 'in play'}, ${(game?.finished || []).length} finished`],
  ];
  return (
    <div className="cs-term-wrap">
      <div className="cs-term" role="region" aria-label="Terminal">
        <div className="cs-term-bar" aria-hidden="true"><span /><span /><span /><em>{row ? `covex instance ${shortId(row.covenant_id)}` : `covex event ${kind}`}</em></div>
        <pre className="cs-term-body">{lines.map(([k, v]) => `${k.padEnd(12, ' ')} ${v}`).join('\n')}</pre>
      </div>
      {row ? (
        <section className="cs-panel" aria-label="Script and state">
          <div className="cs-panel-head"><p className="cs-label">Redeem script, hex</p><CopyText text={row.redeem_hex} /></div>
          <pre className="cs-code cs-code-hex">{row.redeem_hex}</pre>
          <p className="cs-label cs-label-gap">State on chain</p>
          <pre className="cs-code">{JSON.stringify(row.state, null, 2)}</pre>
          {row.ctor_values ? <><p className="cs-label cs-label-gap">Constructor values</p><pre className="cs-code">{JSON.stringify(row.ctor_values, null, 2)}</pre></> : null}
        </section>
      ) : null}
      <section className="cs-panel" aria-label="SilverScript source">
        <p className="cs-label">SilverScript source</p>
        <SourceView kind={kind} />
      </section>
    </div>
  );
}


/** A covenant id that is not in the live list: say what this browser knows (cancelled, paid,
 *  just sent) before falling back to the plain message. Re-reads the remembered step every few
 *  seconds so a pending step turns into the live coin or the plain message by itself. */
function GoneCoin({ kind, game, covenantId }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 3000); return () => clearInterval(t); }, []);
  const rec = lastCoinAction(covenantId);
  const st = coinActionState(rec, now);
  const sw = kind === 'dead_switch';
  const what = sw ? 'switch' : isPlayGame(kind) ? 'game' : 'coin';
  const txLink = rec ? <ExplorerLink kind="txid" value={rec.txId} network={rec.network ?? 'mainnet'} className="cs-mono"><ChainId value={rec.txId} kind="txid" copy={false} /></ExplorerLink> : null;
  if (st === 'ended') {
    const cancelled = rec.action === 'cancel';
    const label = cancelled ? 'Cancelled' : rec.action === 'trigger' ? 'Paid to the heir' : 'Finished';
    const exact = (n) => `${(Number(n) / 1e8).toLocaleString('en-US', { maximumFractionDigits: 8 })} KAS`;
    const money = rec.paidSompi ? `${exact(rec.paidSompi)} went ${cancelled ? 'back to the holder' : rec.action === 'trigger' ? 'to the heir' : 'to the receiver'}${rec.feeSompi ? ` and ${exact(rec.feeSompi)} (the event fee) to the event fee vault` : ''}.` : '';
    return (
      <section className="cs-panel cs-panel-wide cs-gone" role="status" data-gone="ended">
        <div className="cs-panel-head"><p className="cs-label">{label}</p><span className="cs-badge cs-badge-finished">{cancelled ? 'Cancelled' : 'Finished'}</span></div>
        <p className="cs-panel-lede">This {what} is {cancelled ? 'cancelled' : 'finished'} and its coin is spent, so it is no longer listed. {money}</p>
        <dl className="cs-ids">
          <div><dt>{cancelled ? 'Cancel' : 'Payout'}</dt><dd>{txLink}</dd></div>
          <div><dt>Covenant</dt><dd><ChainId value={covenantId} kind="id" /></dd></div>
        </dl>
        <Link to={sitePath(kind)} className="cs-btn cs-btn-ghost">All {game.title} instances</Link>
      </section>
    );
  }
  if (st === 'pending') {
    const step = rec.action === 'check_in' ? 'check in' : rec.action.replace(/_/g, ' ');
    return (
      <section className="cs-panel cs-panel-wide cs-gone" role="status" data-gone="pending" aria-busy="true">
        <div className="cs-panel-head"><p className="cs-label">Sent, waiting for the node</p><span className="cs-badge cs-badge-waiting">Pending</span></div>
        <p className="cs-panel-lede">Your {step} was sent. The new coin of this {what} shows here once the node lists it, usually within a minute. Nothing else to sign.</p>
        <dl className="cs-ids">
          <div><dt>Sent</dt><dd>{txLink}</dd></div>
          <div><dt>Covenant</dt><dd><ChainId value={covenantId} kind="id" /></dd></div>
        </dl>
      </section>
    );
  }
  return (
    <section className="cs-panel cs-panel-wide cs-gone" role="status" data-gone="unknown">
      <p className="cs-label">Not in the live list</p>
      <p className="cs-panel-lede">The covenant <ChainId value={covenantId} kind="id" /> is not listed as an unspent {game.title} coin right now. It may be {sw ? 'cancelled, paid to the heir,' : 'spent, finished and paid,'} or not confirmed yet.</p>
      <Link to={sitePath(kind)} className="cs-btn cs-btn-ghost">All {game.title} instances</Link>
    </section>
  );
}

export default function CovenantSite() {
  const params = useParams();
  const kind = siteKindOf(params.kind);
  const covenantId = params.covenantId ? String(params.covenantId).toLowerCase() : '';
  const [search] = useSearchParams();
  const { hash: urlHash } = useLocation();
  const { body, loading, error } = useTemplates();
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
  const daa = useLiveDaa(body?.virtual_daa_score);
  // Details is the fixed control at the top right now, so the bar leaves it out.
  const tabs = siteTabLabels(kind, { instance: !!covenantId }).filter(([id]) => id !== 'terminal').filter(([id]) => id !== 'create');
  const homeTab = covenantId ? 'play' : 'games';
  // ?tab= wins; a #details (or #create, #how, #history) fragment names a tab too.
  const urlTab = search.get('tab') || tabFromHash(urlHash) || null;
  const [tabState, setTabState] = useState(urlTab || homeTab);
  useEffect(() => { if (urlTab) setTabState(urlTab); }, [urlTab]);
  const tab = tabs.some(([id]) => id === tabState) ? tabState : homeTab;
  const history = useChainHistory(row, !!row && (tab === 'history' || kind === 'dead_switch'));
  // The tab lives in the URL for sharing, written with replaceState so the shell's
  // scroll-to-top on every router navigation does not throw the reader back to the hero.
  const go = useCallback((id) => {
    setTabState(id);
    if (typeof window === 'undefined') return;
    const u = new URL(window.location.href);
    if (id === (window.location.pathname.split('/').filter(Boolean).length > 3 ? 'play' : 'games')) u.searchParams.delete('tab'); else u.searchParams.set('tab', id);
    u.hash = '';
    window.history.replaceState(window.history.state, '', `${u.pathname}${u.search}`);
    window.requestAnimationFrame(() => document.getElementById('cs-tabs')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }, []);
  // A shared ?tab=create (or Details) link should open on the form, not the hero.
  useEffect(() => {
    if (!urlTab || !game) return undefined;
    const t = window.requestAnimationFrame(() => {
      document.getElementById('cs-tabs')?.scrollIntoView({ behavior: 'auto', block: 'start' });
    });
    return () => window.cancelAnimationFrame(t);
  }, [urlTab, game, covenantId]);
  // The tab bar scrolls sideways on a phone. Keep the active tab fully inside it on first paint
  // (including a #details or ?tab= link) and on every switch. Only the bar moves, never the page.
  useEffect(() => {
    if (!game) return undefined;
    return watchTabBar(document.querySelector('.cs-tabs-in'));
  }, [tab, game]);
  const rows = allRows(game);
  const counts = heroCounts(kind, rows); // Live leaves out a stuck coin the script refuses
  const accent = siteAccentOf(SITE_COPY[kind]?.accent);

  const [top, setTop] = useState(0);
  const [tabsH, setTabsH] = useState(0);
  useEffect(() => {
    const measure = () => {
      const h = document.querySelector('.site-header');
      const cs = h ? getComputedStyle(h) : null;
      const headerH = h && cs && (cs.position === 'fixed' || cs.position === 'sticky') ? Math.round(h.getBoundingClientRect().height) : 0;
      setTop(headerH);
      const tabsEl = document.getElementById('cs-tabs');
      const nextTabsH = tabsEl ? Math.round(tabsEl.getBoundingClientRect().height) : 0;
      setTabsH(nextTabsH);
      const site = document.querySelector('.cs-site');
      const backH = site ? (parseFloat(getComputedStyle(site).getPropertyValue('--cs-back-h')) || 52) : 52;
      document.documentElement.style.scrollPaddingTop = `${headerH + backH + nextTabsH + 8}px`;
    };
    measure();
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('resize', measure);
      document.documentElement.style.scrollPaddingTop = '';
    };
  }, [game, tab]);
  useEffect(() => {
    if (game) setPageTitleOverride([eventTitle(kind, row, game), row ? shortId(row.covenant_id) : '']);
    return () => clearPageTitleOverride();
  }, [game, row, kind]);

  if (params.kind === 'chess') return <Navigate to="/studio/games/chess" replace />;
  if (!kind) return <Navigate to="/" replace />;
  if (params.kind !== kind) return <Navigate to={`${sitePath(kind, covenantId)}${search.toString() ? `?${search}` : ''}`} replace />;
  // Owner decision t64s336: a kind taken off Explore for a Studio event that replaced it. Its landing
  // page goes to the new event once no coin of the old one is left; until then its coins stay here.
  const moved = !!game && game.listed === false && !!game.movedTo && !covenantId && !eventId;
  if (moved && !loading && rows.length === 0 && (game.legacy || []).length === 0) return <Navigate to={game.movedTo} replace />;

  return (
    <main className="cs-site" data-site-kind={kind} data-theme={siteThemeOf(kind)} data-board-game={isBoardGame(kind) ? '1' : undefined} style={{ '--cs-accent': accent, '--cs-top': `${top}px`, '--cs-tabs-h': `${tabsH}px` }}>
      <SiteBackBar details={game && (row || eventListing) ? <CovenantDetails kind={row?.kind || kind} row={row} title={eventTitle(kind, row, game)} game={game} /> : null} />
      {moved ? <p className="cs-moved" role="note"><Link to={game.movedTo}>This game has a new page.</Link> Games opened here before can still be played, finished and claimed here.</p> : null}
      <CoinNote ids={[covenantId, row?.covenant_id, row?.genesis_tx_id]} />
      {!game ? (
        <div className="cs-loading" role="status">
          <span className="cs-skel" />
          <p>{loading ? 'Reading the listed events' : error || 'This covenant is not open here.'}</p>
        </div>
      ) : (
        <>
          <Hero kind={kind} game={game} row={row} daa={daa} counts={counts} onStart={() => go('create')} onLive={() => go(row ? 'play' : 'games')} />
          <nav id="cs-tabs" className="cs-tabs" aria-label={`${game.title} sections`}>
            <div className="cs-tabs-in" role="tablist">
              {tabs.map(([id, label]) => (
                <button key={id} type="button" role="tab" aria-selected={tab === id} className={`cs-tab${tab === id ? ' cs-tab-on' : ''}`} onClick={() => go(id)}>{label}</button>
              ))}
            </div>
          </nav>
          <div className="cs-body" role="tabpanel">
            {covenantId && !row ? <GoneCoin kind={kind} game={game} covenantId={covenantId} /> : null}
            {tab === 'play' && (!covenantId || row) ? <PlayTab kind={kind} game={game} row={row} daa={daa} history={history} onStart={() => go('create')} /> : null}
            {tab === 'create' ? (
              <section className="cs-panel cs-panel-create" aria-label="New events" data-create-retired="1">
                <p className="cs-label">New events are made in Studio</p>
                <p className="cs-fine">This page is kept so everything opened here before can still be played, finished, refunded and claimed. Nothing new can be opened from it. To make an event, write its covenant and its interface in Studio.</p>
                <p><Link to="/sandbox" className="cs-btn cs-btn-solid">Open Studio</Link></p>
              </section>
            ) : null}
            {tab === 'how' ? <HowTab kind={kind} game={game} /> : null}
            {tab === 'games' || tab === 'play' ? <CreatorFeePanel kind={kind} rows={rows} /> : null}
            {tab === 'games' ? <Lobby kind={kind} game={game} daa={daa} current={row?.covenant_id} onStart={() => go('create')} /> : null}
            {tab === 'history' && row ? <HistoryTab row={row} history={history} /> : null}
          </div>
        </>
      )}
    </main>
  );
}
