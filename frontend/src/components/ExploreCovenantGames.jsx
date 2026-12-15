// ExploreCovenantGames.jsx - the "Covenant games" section of Explore (grokbot3, owner t18u/t20u).
//
// Four moving covers: higher or lower, nearest cent, chess, tic tac toe. Each card lists
// the waiting and in play coins that GET /events/templates found on chain (unspent, with a
// covenant id). A card with no coin says so; no row is ever made up. The detail sheet has
// the games, a create form that asks the server for the unsigned covenant, and a terminal
// view with the contract facts and the listed fee. Nothing here signs or sends KAS.
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { COIN_SENT_EVENT } from '../lib/coinActions.js';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import { CoverArt } from '../lib/studioCover.jsx';
import { apiUrl } from '../lib/apiBase';
import { isNodeBusy, nodeCatchingUpMessage, pacedFetch } from '../lib/edgeReadPace.js';
import { ChainId } from './ChainId.jsx';
import { observeDaa } from '../lib/daa.js';
import { useWallet } from './WalletContext';
import { schnorrXonlyHexFromAddress } from '../lib/multiparty/kaspaAddress.js';
import {
  DAY_DAA, createBody, feePercent, feeSentence, groupTemplates, instanceText, kasText, shortId,
} from '../lib/covenantGames.js';
import { newCommitPair, saveCommitSecret } from '../lib/commitReveal.js';
import { CreateSign, TicPlayPanel, EventDepositPanel, FeeVaultClaim } from './GamePlay.jsx';
import CovexGamePlay, { CovexCoverArt } from './CovexGamePlay.jsx';
// Chess create lives with the board page and loads on demand, so chess.js stays out of the eager Explore bundle.
// v9 (owner pt126u): kinds whose house listing is an EventListing v9; Kaspa checks the creator fee at every start.
const FEE_ENFORCED = new Set(['tic_match', 'connect4', 'checkers', 'dead_switch']);
const ChessOpenPanel = lazy(() => import('./ChessGamePage.jsx').then((m) => ({ default: m.ChessOpenPanel })));

// NG worker kinds (Connect 4, checkers, dead man's switch) play through their own panel.
export const NG_KINDS = new Set(['connect4', 'checkers', 'dead_switch']);
export function Art({ game, compact }) {
  return NG_KINDS.has(game.key) || game.art === 'ranges' || game.art === 'chessboard' ? <CovexCoverArt art={game.art} /> : <CoverArt art={game.art} compact={compact} />;
}
import './ExploreCovenantGames.css';
import '../sites/exploreUniform.css';
import SiteExploreCard from '../sites/SiteExploreCard.jsx';
import RaffleExploreCard from '../sites/raffle/RaffleExploreCard.jsx'; // RAFFLE t70u

export const TOKENS = {
  '--tok-bg': '#05050A',
  '--tok-text': '#F3F5F8',
  '--tok-muted': '#9AA4B2',
  '--tok-accent': '#49EACB',
};

/** O-08: a table the server marks listed:false stays off Explore (chess until owner sign off). */
export function listedGames(body) {
  if (!body) return [];
  const templates = (Array.isArray(body.templates) ? body.templates : []).filter((t) => t && t.listed !== false);
  return groupTemplates({ ...body, templates }).filter((g) => g.installed);
}

/** Owner t36u: Explore shows only events that are on now. A built in kind with no waiting or
 *  active coin has nothing to join, so its card stays off (its page and any finished coin's
 *  payout stay reachable at the kind's own address). */
export const hasLiveCoin = (g) => (g?.waiting?.length || 0) + (g?.active?.length || 0) > 0;

/** RAFFLE t70u: Explore also lists the raffle event, with its own site and card. */
export function exploreGames(body) {
  const games = listedGames(body).filter(hasLiveCoin);
  const t = (Array.isArray(body?.templates) ? body.templates : []).find((x) => x && x.kind === 'raffle' && x.listed !== false);
  if (!t) return games;
  const a = (k) => (Array.isArray(t.instances?.[k]) ? t.instances[k] : []).map((r) => ({ ...r, kind: 'raffle' }));
  const raffle = { key: 'raffle', title: 'New Years Raffle', installed: true, tables: [t], waiting: a('waiting'), active: a('active'), finished: a('finished'), fee: t.fee || null, body };
  return hasLiveCoin(raffle) ? [...games, raffle] : games;
}

const SAME_SITE_PATH = /^\/(?!\/)[A-Za-z0-9/_\-.?=&]{1,199}$/;

/** Owner decision t64s336: a kind's own page reads every kind, listed or not, so the coins of a
 *  kind taken off Explore stay playable and claimable. listed is false when the registry took the
 *  kind off Explore; movedTo is the page that replaced it (same site paths only). The chess
 *  tables keep their own rule (an unlisted table stays off). */
export function siteGames(body) {
  if (!body) return [];
  const templates = (Array.isArray(body.templates) ? body.templates : []).filter((t) => t && !(t.kind === 'chess' && t.listed === false));
  return groupTemplates({ ...body, templates }).filter((g) => g.installed).map((g) => {
    const own = Array.isArray(g.tables) ? g.tables : [];
    const moved = own.map((t) => t.moved_to).find((m) => typeof m === 'string' && SAME_SITE_PATH.test(m) && !m.includes('..'));
    return { ...g, listed: own.some((t) => t.listed !== false), movedTo: moved || '' };
  });
}

export function useTemplates() {
  const [state, setState] = useState({ loading: true, body: null, error: '' });
  const load = useCallback(async (signal) => {
    try {
      const res = await pacedFetch(apiUrl('/events/templates'), { signal, headers: { accept: 'application/json' } }, { priority: 0, timeoutMs: 12000 });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.success) {
        setState((s) => ({
          loading: false,
          body: s.body,
          error: isNodeBusy(res.status)
            ? nodeCatchingUpMessage(!!s.body)
            : (s.body ? 'The game index did not answer. Showing the last reading.' : 'The game index did not answer.'),
        }));
        return;
      }
      if (body?.virtual_daa_score != null) observeDaa(body.virtual_daa_score, Date.now());
      setState({ loading: false, body, error: '' });
    } catch (err) {
      if (err?.name === 'AbortError' && signal?.aborted) return;
      setState((s) => ({ loading: false, body: s.body, error: nodeCatchingUpMessage(!!s.body) }));
    }
  }, []);
  useEffect(() => {
    const ctrl = new AbortController();
    load(ctrl.signal);
    const t = setInterval(() => load(ctrl.signal), 30000);
    // A step was just sent from this browser: read the listing again soon, not in 30 seconds.
    const soon = [];
    const onSent = () => { for (const ms of [2500, 6000, 12000, 20000]) soon.push(setTimeout(() => load(ctrl.signal), ms)); };
    if (typeof window !== 'undefined') window.addEventListener(COIN_SENT_EVENT, onSent);
    return () => {
      ctrl.abort(); clearInterval(t); soon.forEach(clearTimeout);
      if (typeof window !== 'undefined') window.removeEventListener(COIN_SENT_EVENT, onSent);
    };
  }, [load]);
  return state;
}

function GameRows({ title, rows, empty }) {
  return (
    <div className="cg-rows" data-rows={title.toLowerCase()}>
      <p className="cg-label">{title}</p>
      {rows.length === 0 ? <p className="cg-empty">{empty}</p> : (
        <ul className="cg-list">
          {rows.map((row) => (
            <li key={row.covenant_id || row.genesis_tx_id} className="cg-row">
              <span className="cg-row-dot" aria-hidden="true" />
              <span className="cg-row-main">
                <span className="cg-row-text">{instanceText(row) || 'Live coin'}</span>
                <span className="cg-row-id"><ChainId value={row.covenant_id} kind="id" /></span>
              </span>
              {row.current_coin?.tx_id ? (
                <a
                  className="cg-row-link"
                  href={`https://explorer.kaspa.org/txs/${row.current_coin.tx_id}`}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`Open the coin ${shortId(row.covenant_id)} on the explorer`}
                >
                  Coin
                </a>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function GameCard({ game, loading, onOpen }) {
  const waitingPreview = game.waiting.slice(0, 2);
  const nothing = !loading && game.waiting.length === 0 && game.active.length === 0;
  const fee = feePercent(game.fee?.default_bps);
  return (
    <article className="cg-card" data-game={game.key} style={TOKENS}>
      <button type="button" className="cg-card-cover" onClick={() => onOpen(game.key, 'games')} aria-label={`${game.title}: open the games`}>
        <div className="cvx-cover-poster" data-cover-art={game.art}>
          <CoverArt art={game.art} compact />
        </div>
        <span className="cg-card-shade" aria-hidden="true" />
        {fee ? <span className="cg-chip cg-chip-fee">Fee {fee}</span> : null}
      </button>
      <div className="cg-card-body">
        <h3 className="cg-card-title">{game.title}</h3>
        <p className="cg-card-lede">{game.lede}</p>
        <div className="cg-card-status" aria-live="polite">
          {loading ? <span className="cg-skel" aria-label="Reading the game index" /> : null}
          {nothing ? <p className="cg-empty">No open games yet.</p> : null}
          {!loading && waitingPreview.map((row) => (
            <p key={row.covenant_id} className="cg-mini"><span className="cg-row-dot" aria-hidden="true" />Waiting, {instanceText(row)}</p>
          ))}
          {!loading && game.active.length > 0 ? (
            <p className="cg-mini"><span className="cg-row-dot cg-row-dot-live" aria-hidden="true" />In play now</p>
          ) : null}
        </div>
        <div className="cg-card-actions">
          <button type="button" className="cg-btn cg-btn-ghost" onClick={() => onOpen(game.key, 'games')}>Games</button>
          <button type="button" className="cg-btn cg-btn-solid" onClick={() => onOpen(game.key, 'create')}>{game.key === 'chess' ? 'Start a game' : 'Create'}</button>
        </div>
      </div>
    </article>
  );
}

function Field({ id, label, hint, children }) {
  return (
    <label className="cg-field" htmlFor={id}>
      <span className="cg-field-label">{label}</span>
      {children}
      {hint ? <span className="cg-field-hint">{hint}</span> : null}
    </label>
  );
}

// A price event opens with a small coin that pays the network fee of its keeper steps
// (close, propose, finalize); deposits then add to it. The script allows the coin above the totals.
export const EVENT_SEED_SOMPI = 20000000;

/** CC-54 (owner t253u): built-in kinds open nothing new. Their pages stay for coins opened
 *  before (play, finish, refund, claim); every new event is creator code made in Studio. */
export const BUILTIN_CREATE_RETIRED = true;

function RetiredCreate() {
  return (
    <div className="cg-create" data-create-retired="1">
      <p className="cg-fine">New events are made in Studio. This page is kept so games and entries opened here before can still be finished, refunded and claimed.</p>
      <Link className="cg-btn cg-btn-solid inline-flex items-center justify-center no-underline" style={{ color: '#05050A' }} to="/sandbox">Open Studio</Link>
    </div>
  );
}

export function CreatePanel(props) {
  if (BUILTIN_CREATE_RETIRED) return <RetiredCreate />;
  return <LegacyCreatePanel {...props} />;
}

function LegacyCreatePanel({ game, daa }) {
  const uid = useId();
  const { address } = useWallet();
  const creator = useMemo(() => (address ? schnorrXonlyHexFromAddress(address) : ''), [address]);
  const tic = game.tables.find((t) => t.kind === 'tic_match');
  const pipsTpl = game.key === 'guess_cent' ? game.tables.find((t) => t.kind === 'guess_pips' && t.create?.open !== false) : null;
  const createKind = pipsTpl ? 'guess_pips' : game.key;
  const ng = NG_KINDS.has(game.key);
  const [form, setForm] = useState({ feePercent: game.key === 'tic_match' && !tic?.fee_owner_pk ? '0' : '2', lineUsd: '0.03', p1Usd: '0.02', p2Usd: '0.03', p3Usd: '0.05', amountKas: game.key === 'dead_switch' ? '25' : ng ? '10' : '1', stakeKas: '5', initPoolKas: '0.2', closeInDaa: String(ng && game.key !== 'dead_switch' ? 36000 : DAY_DAA), heirPk: '' });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  if (game.key === 'chess') return <Suspense fallback={<p className="cg-fine">Loading the chess table…</p>}><ChessOpenPanel game={game} daa={daa} /></Suspense>;
  if (game.key === 'chess-old') {
    return (
      <div className="cg-create">
        {game.create.map((c) => (
          <div key={c.template || c.title} className="cg-note">
            <p className="cg-note-title">{c.title}</p>
            <p>{c.open ? 'Open a game from this table.' : (c.reason || 'This table is not open yet.')}</p>
          </div>
        ))}
        <p className="cg-fine">{feeSentence(game.fee)} The fee is capped at 0.05 KAS per game.</p>
      </div>
    );
  }
  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setResult(null);
    let heir = String(form.heirPk || '').trim();
    if (heir.startsWith('kaspa:')) {
      try { heir = schnorrXonlyHexFromAddress(heir); } catch { setError('The heir address is not a schnorr Kaspa address.'); return; }
    }
    const tpl = game.tables.find((t) => t.kind === createKind) || game.tables[0];
    const needsCommit = Array.isArray(tpl?.state_fields) && tpl.state_fields.includes('commit');
    const pair = needsCommit ? newCommitPair() : null;
    const feeRange = tpl?.fee?.min_bps != null && tpl?.fee?.max_bps != null ? [tpl.fee.min_bps, tpl.fee.max_bps] : null;
    const built = createBody(createKind, { ...form, heirPk: heir.toLowerCase() }, { daa, creator, feeOwner: tic?.fee_owner_pk || '', commitHex: pair?.commitHex || '', feeRange });
    if (built.error) { setError(built.error); return; }
    if (pair) saveCommitSecret({ commitHex: pair.commitHex, secretHex: pair.secretHex, kind: createKind });
    setBusy(true);
    try {
      const res = await fetch(apiUrl(built.path || `/events/templates/${createKind}/prepare-create`), {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(built.gamesBody || built.body),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.success) throw new Error(body?.error || 'The server did not build this covenant.');
      setResult({ ...body, createKind, commitHex: pair?.commitHex || '', requestBody: built.gamesBody || built.body, requestPath: built.path || '', stakeSompi: body.genesis_value_sompi || built.stakeSompi || (createKind === 'price_event' || createKind === 'pool_event' || createKind === 'guess_cent' ? EVENT_SEED_SOMPI : 0) });
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="cg-create" onSubmit={submit} noValidate>
      {game.key === 'price_event' ? (
        <Field id={`${uid}-line`} label="Price line (USD)" hint="Higher or lower than this KAS price when the round settles.">
          <input id={`${uid}-line`} className="cg-input" inputMode="decimal" value={form.lineUsd} onChange={set('lineUsd')} />
        </Field>
      ) : null}
      {game.key === 'pool_event' ? (
        <Field id={`${uid}-ranges`} label="Range prices (USD), lowest first" hint="Four pools: below the first, between first and second, between second and third, at the third or higher.">
          <div className="cg-seg">
            <input aria-label="First price" className="cg-input" inputMode="decimal" value={form.p1Usd} onChange={set('p1Usd')} />
            <input aria-label="Second price" className="cg-input" inputMode="decimal" value={form.p2Usd} onChange={set('p2Usd')} />
            <input aria-label="Third price" className="cg-input" inputMode="decimal" value={form.p3Usd} onChange={set('p3Usd')} />
          </div>
        </Field>
      ) : null}
      {createKind === 'guess_pips' ? (
        <>
          <Field id={`${uid}-gstake`} label="Fixed deposit per guess (KAS)" hint="1 to 100,000 KAS in steps of 0.01. Every guess enters with this exact deposit. With the starting pool it must come to at least 5 KAS, so the payout fee coin is big enough for the network.">
            <input id={`${uid}-gstake`} className="cg-input" inputMode="decimal" value={form.stakeKas} onChange={set('stakeKas')} />
          </Field>
          <Field id={`${uid}-gseed`} label="Starting seed pool (KAS)" hint="0.01 to 100,000 KAS, plus 0.2 KAS step reserve. Returned if nobody guesses.">
            <input id={`${uid}-gseed`} className="cg-input" inputMode="decimal" value={form.initPoolKas} onChange={set('initPoolKas')} />
          </Field>
        </>
      ) : null}
      {game.key === 'tic_match' || ng ? (
        <Field id={`${uid}-amt`} label={game.key === 'dead_switch' ? 'Amount to lock (KAS)' : 'Amount (KAS)'} hint={game.key === 'dead_switch' ? '20.1 to 1,000,000 KAS (20 KAS stays in the switch and 0.1 KAS pays check-in fees).' : game.key === 'tic_match' ? '1 to 100,000 KAS in steps of 0.01. The second player joins with the same amount.' : '10 to 1,000,000 KAS per player. The second player joins with the same deposit.'}>
          <input id={`${uid}-amt`} className="cg-input" inputMode="decimal" value={form.amountKas} onChange={set('amountKas')} />
        </Field>
      ) : null}
      {game.key === 'dead_switch' ? (
        <Field id={`${uid}-heir`} label="Heir (Kaspa address or x only key)" hint="The only key the coin can go to if you stop checking in.">
          <input id={`${uid}-heir`} className="cg-input" autoComplete="off" spellCheck={false} value={form.heirPk} onChange={set('heirPk')} placeholder="kaspa:q..." />
        </Field>
      ) : null}
      <Field id={`${uid}-close`} label={game.key === 'tic_match' ? 'Join window (DAA)' : game.key === 'dead_switch' ? 'Check in interval (DAA)' : ng ? 'Move window (DAA)' : 'Closes after (DAA)'} hint={game.key === 'dead_switch' ? '600 to 3153600000 DAA. 864000 DAA is about one day at 10 blocks a second.' : ng ? '600 to 8640000 DAA. 36000 DAA is about one hour at 10 blocks a second.' : '864000 DAA is about one day at 10 blocks a second.'}>
        <input id={`${uid}-close`} className="cg-input" inputMode="numeric" value={form.closeInDaa} onChange={set('closeInDaa')} />
      </Field>
      <Field id={`${uid}-fee`} label="Listed fee (%)" hint={game.key === 'tic_match' && !tic?.fee_owner_pk ? 'The fee key is not set yet, so a match opens at 0%.' : ng ? '1 to 2. 2 is the default.' : '0 to 50. 2 is the default.'}>
        <input id={`${uid}-fee`} className="cg-input" inputMode="decimal" value={form.feePercent} onChange={set('feePercent')} />
      </Field>
      <p className="cg-fine">{creator ? <>Creator key <ChainId value={creator} kind="pubkey" /> from your connected address.</> : 'Connect your wallet to use your key as the creator.'}</p>
      {error ? <p className="cg-error" role="alert">{error}</p> : null}
      <button type="submit" className="cg-btn cg-btn-solid cg-btn-wide" disabled={busy}>{busy ? 'Building the covenant' : 'Build the covenant'}</button>
      {result ? (
        <div className="cg-result" role="status">
          <p className="cg-note-title">Covenant built. Nothing was signed or sent.</p>
          <dl className="cg-dl">
            <div><dt>Address</dt><dd className="cg-mono">{result.address}</dd></div>
            <div><dt>Listed fee</dt><dd>{feePercent(result.fee_bps) || 'none'}</dd></div>
            <div><dt>Script size</dt><dd>{Math.round(String(result.redeem_hex || '').length / 2).toLocaleString('en-US')} bytes</dd></div>
            {result.template_hash ? <div><dt>Event</dt><dd><ChainId value={result.template_hash} kind="script" /></dd></div> : null}
          </dl>
          {result.stakeSompi ? (
            <CreateSign kind={result.createKind || game.key} path={result.requestPath} gameTitle={game.title} body={result.requestBody} stakeSompi={result.stakeSompi} commitHex={result.commitHex || ''} />
          ) : (
            <p className="cg-fine">This event opens with its funding from Studio. It appears here once its coin is on chain.</p>
          )}
        </div>
      ) : null}
    </form>
  );
}

export function TerminalPanel({ game }) {
  const lines = [];
  for (const t of game.tables) {
    lines.push(['event', t.title]);
    if (t.template_hash) lines.push(['  id', t.template_hash]);
    else lines.push(['  id', 'one compile per event (constants in code)']);
    if (t.contract) lines.push(['  contract', t.contract]);
    if (t.clock_initial_daa) lines.push(['  clock', `${t.clock_initial_daa} DAA per side`]);
    lines.push(['  join', t.join_entry || 'join']);
    if (Array.isArray(t.move_entries) && t.move_entries.length) lines.push(['  moves', t.move_entries.join(', ')]);
  }
  lines.push(['fee.default', feePercent(game.fee?.default_bps) || 'none']);
  const feeMin = game.fee?.min_bps != null ? feePercent(game.fee.min_bps) : '0%';
  const feeMax = game.fee?.max_bps != null ? feePercent(game.fee.max_bps) : '50%';
  lines.push(['fee', game.fee?.fixed_bps != null ? `${feePercent(game.fee.fixed_bps)}, set by the event creator at publish` : `${feeMin} to ${feeMax}, set by the event creator at publish`]);
  if (game.fee?.cap_sompi) lines.push(['fee.cap', kasText(game.fee.cap_sompi)]);
  if (FEE_ENFORCED.has(game.key)) lines.push(['fee.check', 'Kaspa enforces the original creator fee: the event listing coin checks every game start']);
  lines.push(['fee.rule', 'every game pays the fee into the fee vault of the event\'s original creator, whoever starts or joins it (each player pays half on a draw); the event creator may withdraw up to 99.9% while the event is open, or 100% after closing the event on Kaspa (no new games after that)']);
  lines.push(['listing', 'unspent coins with a covenant id, checked on the node']);
  lines.push(['waiting', String(game.waiting.length)]);
  lines.push(['in play', String(game.active.length)]);
  return (
    <div className="cg-term" role="region" aria-label={`${game.title} terminal`}>
      <div className="cg-term-bar" aria-hidden="true"><span /><span /><span /></div>
      <pre className="cg-term-body">
        {lines.map(([k, v]) => `${k.padEnd(12, ' ')} ${v}`).join('\n')}
      </pre>
    </div>
  );
}

function GameSheet({ game, tab, setTab, onClose, daa, row }) {
  const ref = useRef(null);
  const closeRef = useRef(null);
  const titleId = useId();
  useEffect(() => {
    const prev = document.activeElement;
    closeRef.current?.focus();
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Tab' && ref.current) {
        const f = ref.current.querySelectorAll('button, a[href], input, [tabindex]:not([tabindex="-1"])');
        if (!f.length) return;
        const first = f[0];
        const last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      if (prev && typeof prev.focus === 'function') prev.focus();
    };
  }, [onClose]);
  const tabs = [['games', 'Games'], ['create', 'Create'], ['terminal', 'Terminal']];
  return (
    <div className="cg-sheet-wrap" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} className="cg-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} style={TOKENS} data-game={game.key}>
        <div className="cg-sheet-cover">
          <div className="cvx-cover-poster" data-cover-art={game.art}><Art game={game} /></div>
          <span className="cg-card-shade" aria-hidden="true" />
          <div className="cg-sheet-head">
            <p className="cg-card-kicker cg-static">{game.kicker}</p>
            <h2 id={titleId} className="cg-sheet-title">{game.title}</h2>
            <p className="cg-sheet-lede">{game.lede}</p>
          </div>
          <button ref={closeRef} type="button" className="cg-close" onClick={onClose} aria-label="Close">
            <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
          </button>
        </div>
        <div className="cg-tabs" role="tablist" aria-label={`${game.title} views`}>
          {tabs.map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} className="cg-tab" onClick={() => setTab(id)}>{label}</button>
          ))}
        </div>
        <div className="cg-sheet-body" role="tabpanel">
          {tab === 'games' ? (
            <>
              {row && game.key === 'tic_match' ? <TicPlayPanel row={row} daa={daa} /> : null}
              {row && NG_KINDS.has(game.key) ? <CovexGamePlay game={game} row={row} /> : null}
              {row && (game.key === 'price_event' || game.key === 'pool_event' || game.key === 'guess_cent') ? <EventDepositPanel kind={game.key} title={game.title} row={row} daa={daa} /> : null}
              {NG_KINDS.has(game.key) ? <FeeVaultClaim /> : null}
              <p className="cg-fee-line">{feeSentence(game.fee)}</p>
              <GameRows title="Waiting for a player" rows={game.waiting} empty="No open games yet. Create one and it shows here once its coin is on chain." />
              <GameRows title="In play" rows={game.active} empty="Nothing in play right now." />
              {(game.finished || []).length ? <GameRows title="Finished, payout open" rows={game.finished} empty="" /> : null}
              {(game.legacy || []).length ? <GameRows title="Legacy (closed to new games)" rows={game.legacy} empty="" /> : null}
              <ul className="cg-rules">{game.rules.map((r) => <li key={r}>{r}</li>)}</ul>
            </>
          ) : null}
          {tab === 'create' ? <CreatePanel game={game} daa={daa} /> : null}
          {tab === 'terminal' ? <TerminalPanel game={game} /> : null}
        </div>
      </div>
    </div>
  );
}


/** One registered, non-hidden template card in the main Explore grid, matching EventStudioCard's CoverFace. */
export function GameTemplateCard({ game }) {
  if (game.key === 'raffle') return <RaffleExploreCard body={game.body} tier={game.creator_tier} />;
  if (COVENANT_SITE_KINDS.has(game.key)) return <SiteExploreCard game={game} />;
  const open = (game.waiting || []).length;
  const live = (game.active || []).length;
  const counts = open + live ? `${open} open ${open === 1 ? 'table' : 'tables'}, ${live} in play` : '';
  const status = counts ? `Two players, timed moves, ${counts}` : 'Two players, timed moves';
  const to = game.key === 'chess' ? '/studio/games/chess' : `/studio/games/${game.key}`;
  return (
    <article
      className="cs-site cs-xcard"
      data-theme={game.key}
      data-game={game.key}
      data-template-card="1"
      style={{ '--cs-accent': '#49EACB' }}
    >
      <Link className="cs-xcard-cover" to={to} aria-label={`${game.title}: Play now`} tabIndex={-1}>
        <span className="cs-hero-bg" aria-hidden="true" />
        <span className="cs-hero-grid" aria-hidden="true" />
        <div className="cs-art"><Art game={game} compact /></div>
        <span className="cs-xcard-shade" aria-hidden="true" />
      </Link>
      <div className="cs-xcard-body">
        <h3 className="cs-xcard-title">{game.title}</h3>
        <p className="cs-xcard-status">{status}</p>
        <Link to={to} className="cs-btn cs-btn-solid cs-btn-wide cs-xcard-cta">
          Play now
        </Link>
      </div>
    </article>
  );
}

/** Kinds with a full site at /c/:kind (grokbot3 CC-SITES); chess keeps its own pages. */
export const COVENANT_SITE_KINDS = new Set(['price_event', 'pool_event', 'guess_cent', 'tic_match', 'connect4', 'checkers', 'dead_switch']);

/** One live covenant game coin as an Explore card, same grid as every other event. */
export function GameInstanceCard({ game, row, onOpen }) {
  if (COVENANT_SITE_KINDS.has(game.key)) return null; // owner t62u: one card per covenant type
  const fee = feePercent(row.fee_bps ?? game.fee?.default_bps);
  const live = row.placement === 'active';
  const done = row.placement === 'finished';
  return (
    <article className="cg-card cg-card-instance" data-game={game.key} data-covenant-id={row.covenant_id} style={TOKENS}>
      <button type="button" className="cg-card-cover" onClick={() => onOpen(game.key, 'games', row)} aria-label={`${game.title}: open this game`}>
        <div className="cvx-cover-poster" data-cover-art={game.art}>
          <Art game={game} compact />
        </div>
        <span className="cg-card-shade" aria-hidden="true" />
        {fee ? <span className="cg-chip cg-chip-fee">Fee {fee}</span> : null}
      </button>
      <div className="cg-card-body">
        <h3 className="cg-card-title">{game.title}</h3>
        <p className="cg-mini"><span className={`cg-row-dot${live ? ' cg-row-dot-live' : ''}`} aria-hidden="true" />{done ? 'Finished, payout open' : live ? 'In play' : 'Waiting for a player'}</p>
        <p className="cg-card-lede">{instanceText(row)}</p>
        <p className="cg-row-id"><ChainId value={row.covenant_id} kind="id" /></p>
        <div className="cg-card-actions">
          {game.key === 'chess' && row.template_hash ? (
            <Link className="cg-btn cg-btn-solid inline-flex items-center justify-center no-underline" style={{ color: '#05050A' }} to={`/studio/games/chess/${row.template_hash}/${row.genesis_tx_id}`}>{done ? 'Payout' : live ? 'Play' : 'Join'}</Link>
          ) : (
            <button type="button" className="cg-btn cg-btn-solid" onClick={() => onOpen(game.key, 'games', row)}>{done ? 'Payout' : ['price_event', 'pool_event', 'guess_cent'].includes(game.key) ? 'Take part' : game.key === 'dead_switch' ? 'Open' : live ? 'Play' : 'Join'}</button>
          )}
          <button type="button" className="cg-btn cg-btn-ghost" onClick={() => onOpen(game.key, 'terminal', row)}>Terminal</button>
        </div>
      </div>
    </article>
  );
}

/** Flat list of live game coins (waiting first, then in play), from chain rows only. */
export function gameInstanceItems(games) {
  const out = [];
  for (const g of games) {
    for (const row of g.waiting) out.push({ game: g, row: { ...row, placement: 'waiting' } });
  }
  for (const g of games) {
    for (const row of g.active) out.push({ game: g, row: { ...row, placement: 'active' } });
  }
  for (const g of games) {
    for (const row of g.finished || []) out.push({ game: g, row: { ...row, placement: 'finished' } });
  }
  return out;
}

/**
 * Owner t37u: covenant games are ordinary Explore events. This renders their cards as
 * children of the existing Explore grid (no section of its own) plus the detail sheet.
 * With no live coin it renders nothing.
 */
export default function ExploreCovenantGames({ spent = false, only = null, exclude = null }) {
  const { body } = useTemplates();
  const games = useMemo(() => listedGames(body).filter((g) => (!only || g.key === only) && (!exclude || g.key !== exclude)), [body, only, exclude]);
  const [open, setOpen] = useState(null);
  const [tab, setTab] = useState('games');
  const [openRow, setOpenRow] = useState(null);
  const navigate = useNavigate();
  const onOpen = useCallback((key, t, r = null) => {
    if (COVENANT_SITE_KINDS.has(key)) {
      const q = t === 'terminal' ? '?tab=terminal' : t === 'create' ? '?tab=create' : '';
      navigate(r?.covenant_id ? `/studio/c/${key}/${r.covenant_id}${q}` : `/studio/c/${key}${q}`);
      return;
    }
    setOpen(key); setTab(t); setOpenRow(r);
  }, [navigate]);
  const onClose = useCallback(() => setOpen(null), []);
  const game = games.find((g) => g.key === open) || null;
  if (spent) return null;
  const items = gameInstanceItems(games);
  return (
    <>
      {items.map(({ game: g, row }) => <GameInstanceCard key={row.covenant_id || row.genesis_tx_id} game={g} row={row} onOpen={onOpen} />)}
      {games.map((g) => <GameTemplateCard key={`template-${g.key}`} game={g} />)}
      {game && typeof document !== 'undefined' ? createPortal(<GameSheet game={game} tab={tab} setTab={setTab} onClose={onClose} daa={body?.virtual_daa_score} row={openRow} />, document.body) : null}
    </>
  );
}
