// ChessGamePage.jsx - play a Covex chess table game on Kaspa (owner O-08 card t44s2).
//
// /studio/games/chess/:hash/:gtx. The board, both DAA clocks and the result come from the game coin
// the server indexed (GET /chess/table/:hash/games). A move uses a sequence of covenant transactions:
// prepare-route (signed by the side to move, clock charged from the chain) and prepare-apply (keyless,
// the piece worker checks the move). For each one the wallet signs, the server engine replays it
// (check only) and the page sends it right after that check (the wallet approval is the one tap,
// as on the other Covex sites). Draw offer and accept, resign,
// timeout and payout use the same path. The script decides every outcome. This page only shows it.
import { walletSignEntries } from '../lib/p2shSignInputs.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useWallet } from './WalletContext';
import { schnorrXonlyHexFromAddress } from '../lib/multiparty/kaspaAddress.js';
import { transactionIdFor } from '../wallet/core/broadcast.js';
import { reviewSeatTimeout } from '../lib/chessSeatTimeout.js';
import { useChessTimeoutReview } from '../lib/useChessTimeoutReview.js';
import ChessTimeoutReview from './ChessTimeoutReview.jsx';
import ChessMoveReview from './ChessMoveReview.jsx';
import { PAYOUT_FEE, chessPayout } from '../lib/chessPayout.js';
import { moveFees } from '../lib/chessMoveFees.js';
import { requestJson } from '../lib/submitCovenantSpend.js';
import { chessCoinProof, checkedClock, checkMovePlan, createMoveJournal } from '../lib/chessContinuation.js';
import { isNodeBusy, NODE_CATCHING_UP, pacedFetch } from '../lib/edgeReadPace.js';
import { mergeCoinsOrThrow } from '../lib/coinMerge.js';
import { formatUtcEstimate, getDaaRate, observeDaa } from '../lib/daa.js';
import { safeUint } from '../lib/exactUint.js';
import { gameClockSample, useGameClock } from '../lib/gameClock.js';
import { setPageTitleOverride, clearPageTitleOverride } from '../lib/pageTitle.js';
import {
  fetchWalletCoins, pickCoin, spendRequest, spendBroadcastBody, postJson, estimateSpendFee, NETWORK_FEE_SOMPI, FEE_COIN_MIN_SOMPI, SPLIT_MIN_CHANGE_SOMPI,
  genesisRequest, genesisBroadcastBody, createFeeSompi,
} from '../lib/gamePlay.js';
import { kasText, shortId, feePercent } from '../lib/covenantGames.js';
import { loadCommitSecret, newCommitPair, saveCommitSecret, tagCommitSecretTx } from '../lib/commitReveal.js';
import {
  gameOf, targetsFrom, positionNote, clocksNow, clockText, RESULT_TEXT, drawOffer, coinBody, routeBody,
  nextMoveLog, moveRows, boardCodes, pieceKey, squareName, PROMO_CODE, loadChess,
} from '../lib/chessTable.js';
import { CommitSecretBackup, GameRunMessage, useGameRunner } from './GamePlay.jsx';
import DrawReveal, { useDrawReveal } from './startBoards/DrawReveal.jsx';
import StartBoard, { StartFlow } from './startBoards/StartBoard.jsx';
import { START_BOARD_HEX, drawResult } from '../lib/startBoard.js';
import './ExploreCovenantGames.css';
import './ChessGamePage.css';
import '../sites/eventMotion.css';
import CovenantDetails from './details/CovenantDetails.jsx';
import ChessReplay from './details/ChessReplay.jsx';
import { readMoveLog } from '../lib/covenantSpec/chessHistory.js';
import { ChainId } from './ChainId.jsx';
import { fetchAddressTransactions } from '../lib/kaspaPublicApi.js';
import { ExplorerLink } from './ExplorerLink.jsx';
import SiteBackBar from '../sites/SiteBackBar.jsx';

// a wallet action button is never dead when no wallet is connected; it opens the Covex Wallet drawer.
const openWalletDrawer = () => { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer')); };

const TOKENS = { '--tok-bg': '#05050A', '--tok-text': '#F3F5F8', '--tok-muted': '#9AA4B2', '--tok-accent': '#49EACB' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 0.7 KAS, computed from KIP-9 storage mass (lib/storageMass.js, the node's formula with UTXO
// plurality) over every step of a game at the worst network fees the scripts allow:
// the payout is the heaviest step, because its 2% event fee is its own small coin
// (game coin 2 x deposit less up to 0.05 reveal and 0.04 timeout fees). At 0.7 KAS a draw payout
// weighs 383,565 and a win 359,250, both below the 400,000 safety target within the 500,000 node limit; the
// smallest deposit that passes 400,000 is 0.674 KAS. The create weighs about 227,000 (0.1 KAS
// was 595,981 in wallet run 02, and its payout would have weighed about 4.9 million, so a 0.1 KAS
// game could never have been paid out).
export const CHESS_MIN_SOMPI = 70000000;
export const CHESS_MIN_TEXT = '0.7';
const CHESS_MAX_SOMPI = 100000000000000; // 1,000,000 KAS
const isSeatTable = (t) => !!(t?.seat || /drawn on chain/i.test(String(t?.listed_note || '')));

function useMe() {
  const w = useWallet();
  const xonly = useMemo(() => {
    try { return w.address ? schnorrXonlyHexFromAddress(w.address) : ''; } catch { return ''; }
  }, [w.address]);
  return { ...w, xonly };
}


// A missing coin is not proof of payout. A history match identifies a
// spending transaction only, without confirming the distribution or finality.
export function findSpendingTx(txs, coin) {
  const id = String(coin?.tx_id || '').toLowerCase();
  const idx = coin?.index;
  if (!id || !Number.isInteger(idx) || idx < 0 || idx > 0xffffffff) return '';
  const matches = (Array.isArray(txs) ? txs : []).filter(t => Array.isArray(t?.inputs) && t.inputs.some(i =>
    String(i?.previous_outpoint_hash || '').toLowerCase() === id &&
    (i?.previous_outpoint_index === idx || i?.previous_outpoint_index === String(idx))));
  return matches.length === 1 ? String(matches[0].transaction_id || '') : '';
}

function useSpendingTx(coin) {
  const [match, setMatch] = useState(null);
  const address = coin?.address, tx_id = coin?.tx_id, index = coin?.index;
  useEffect(() => {
    if (!address) return;
    const ctrl = new AbortController();
    fetchAddressTransactions(address, 'mainnet', ctrl.signal, { limit: 20 })
      .then(txs => {
        if (!ctrl.signal.aborted) setMatch({ address, tx_id, index, tx: findSpendingTx(txs, { tx_id, index }) });
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [address, tx_id, index]);
  return match && match.address === address && match.tx_id === tx_id && match.index === index &&
    /^[a-f0-9]{64}$/i.test(match.tx) ? match.tx : '';
}

/**
 * After an open is sent: wait until the node shows the new game coin, then register the game.
 * A 409 "coin is not unspent" only means the node has not seen the coin yet, so it is retried;
 * a 409 "already" means it is registered. Returns true once registered.
 */
export async function registerOpenedGame({ post, get, hash, txid, redeemHex, coinAddress = '', pause = sleep, seenTries = 20, tries = 20 }) {
  const id = String(txid || '').toLowerCase();
  if (coinAddress) {
    for (let i = 0; i < seenTries; i += 1) {
      const rows = await get(`/address/${encodeURIComponent(coinAddress)}/utxos`).catch(() => []);
      if ((rows || []).some((r) => String(r?.outpoint?.transactionId || '').toLowerCase() === id)) break;
      await pause(1500);
    }
  }
  for (let i = 0; i < tries; i += 1) {
    const reg = await post(`/chess/table/${hash}/games`, { genesis_tx_id: txid, outpoint_index: 0, redeem_hex: redeemHex });
    const err = String(reg?.body?.error || '');
    if (reg?.ok || (reg?.status === 409 && /already/i.test(err))) return true;
    const retry = !reg || reg.status === 409 || reg.status === 404 || reg.status === 429 || reg.status >= 500;
    if (!retry) return false;
    await pause(2500);
  }
  return false;
}

async function getJson(path, signal) {
  const { ok, body, status } = await requestJson(path, { cache: 'no-store', headers: { accept: 'application/json' } },
    { signal, timeoutMs: 12000, fetchImpl: pacedFetch });
  if (!ok) throw new Error(body?.error || (isNodeBusy(status) ? NODE_CATCHING_UP : 'The index did not answer.'));
  return body;
}

// The backend caps a page at 50. Scan the index without an RPC per game,
// then ask for the exact current coin using the row's exclusive cursor.
export async function chessGameRow(hash, gtx, get = getJson, knownCursor = null) {
  const base = `/chess/table/${hash}/games`;
  const live = async cursor => {
    const page = await get(`${base}?limit=1&cursor=${cursor + 1}`);
    const first = page?.games?.[0];
    return first?.genesis_tx_id === gtx ? first : null;
  };
  if (Number.isSafeInteger(knownCursor)) {
    const existing = await live(knownCursor);
    if (existing) return existing;
  }
  let cursor = null;
  for (let page = 0; page < 50; page++) {
    const result = await get(`${base}?limit=50&live_check=false${cursor ? '&cursor=' + cursor : ''}`);
    if (!Array.isArray(result?.games)) throw new Error('The game index did not return a list of games.');
    const row = result.games.find(g => g.genesis_tx_id === gtx);
    if (row && Number.isSafeInteger(row.cursor)) return live(row.cursor);
    if (!result.next_cursor) return null;
    if (!Number.isSafeInteger(result.next_cursor) || (cursor && result.next_cursor >= cursor)) break;
    cursor = result.next_cursor;
  }
  throw new Error('This game is outside the current index window. Refresh the table to check its state.');
}

const INITIAL_GAME = { row: null, daa: null, clock: null, error: '', loading: true, table: null };
export function useChessGame(hash, gtx) {
  const [state, setState] = useState(INITIAL_GAME);
  const scope = hash + '/' + gtx;
  const poll = useRef(null);
  const load = useCallback(async (force = false) => {
    const run = poll.current;
    if (!run || run.scope !== scope || (run.controller && !force)) return;
    // A post-observation reload must not be dropped behind an older poll.
    // Keep passive polling single-flight and supersede it on explicit refresh.
    run.controller?.abort();
    const controller = new AbortController();
    run.controller = controller;
    const timer = setTimeout(() => controller.abort(new Error('Board refresh timed out. Refresh to try again.')), 20000);
    const startedAt = Date.now();
    const get = path => getJson(path, controller.signal);
    try {
      const [row, tpl] = await Promise.all([chessGameRow(hash, gtx, get, run.cursor), get('/events/templates/chess').catch(() => null)]);
      if (run !== poll.current || controller !== run.controller) return;
      controller.signal.throwIfAborted();
      run.cursor = row?.cursor;
      const clock = gameClockSample(tpl, startedAt, run.clock);
      if (clock && clock !== run.clock) {
        run.clock = clock;
        observeDaa(clock.nowDaa, startedAt);
      }
      const table = (tpl?.templates || []).find((t) => t.template_hash === hash) || null;
      setState((s) => ({ scope, row, clock, daa: clock?.nowDaa ?? null, error: row ? '' : 'This game is not in the table index yet.', loading: false, table: table || s.table }));
    } catch (e) {
      if (run === poll.current && controller === run.controller) setState((s) => ({ ...s, scope, daa: null, clock: null, loading: false, error: String(e?.message || e) }));
    } finally {
      clearTimeout(timer);
      controller.abort();
      if (controller === run.controller) run.controller = null;
    }
  }, [scope, hash, gtx]);
  useEffect(() => {
    const run = { scope };
    poll.current = run;
    setState(INITIAL_GAME);
    load();
    const invalidate = () => {
      run.controller?.abort();
      run.controller = null;
      setState(s => ({ ...s, daa: null, clock: null }));
    };
    let disconnected = false;
    const refresh = () => { if (!document.hidden && !disconnected) load(); };
    const offline = () => { disconnected = true; invalidate(); };
    const online = () => { disconnected = false; refresh(); };
    const visibility = () => document.hidden ? invalidate() : refresh();
    const t = setInterval(refresh, 5000);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    for (const event of ['pageshow','focus']) window.addEventListener(event, refresh);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
      for (const event of ['pageshow','focus']) window.removeEventListener(event, refresh);
      poll.current = null;
      run.controller?.abort();
    };
  }, [scope, load]);
  const reload = useCallback(() => load(true), [load]);
  return { ...(state.scope === scope ? state : INITIAL_GAME), reload };
}

/** Record the next coin of a game once the node shows it (a few retries while it confirms). */
export async function observeCoin(hash, gtx, { tx_id, index = 0, redeem_hex, outpoint_index = 0 },
  { tries = 7, waitMs = 2000, signal, fetchImpl } = {}) {
  const deadline = Date.now() + 22000;
  for (let i = 0; i < tries && Date.now() < deadline; i += 1) {
    const reply = await requestJson(`/chess/table/${hash}/games/${gtx}/observe`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tx_id, index, redeem_hex, outpoint_index }),
    }, { signal, fetchImpl, timeoutMs: Math.max(1, Math.min(5000, deadline - Date.now())) });
    if (reply.ok && reply.body?.success === true && reply.body.recorded === true) return reply;
    if (reply.status < 500 && ![404, 409, 429].includes(reply.status)) break;
    if (i + 1 < tries && Date.now() + waitMs < deadline) await sleep(waitMs);
    else break;
  }
  throw new Error('The chess index could not record the next coin. Check the transaction before trying again.');
}

async function prepareMove(hash, step, body, signal) {
  const res = await requestJson(`/chess/table/${hash}/prepare-${step}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }, { signal, timeoutMs: 12000 });
  if (!res.ok || res.body?.success !== true) throw new Error(res.body?.error || 'The board refused this move.');
  return res.body;
}
const coinRows = (address, signal) => getJson('/address/' + encodeURIComponent(address) + '/utxos', signal);

/** A wallet coin that pays the fee of a chess step, leaving change worth keeping. */
function feeCoinFor(coins, plan, skip = []) {
  const fee = BigInt(estimateSpendFee(plan, { extraInputs: 1 }));
  return pickCoin(coins, fee + BigInt(SPLIT_MIN_CHANGE_SOMPI), { skip }) || pickCoin(coins, BigInt(FEE_COIN_MIN_SOMPI), { skip });
}

/** Sign a chess plan with one fee coin (and the route slot when the plan has one), then engine check. */
async function signAndCheck(me, plan, cid, { signing, checking }, coins = null, proof = null, priceMove = null) {
  if (!me.address || !me.xonly) throw new Error('Connect Covex Wallet first.');
  const mine = coins || [feeCoinFor(await fetchWalletCoins(me.address, me.xonly), plan)].filter(Boolean);
  if (!mine.length) throw new Error(`Your wallet needs a coin of at least ${kasText(estimateSpendFee(plan, { extraInputs: 1 }) + SPLIT_MIN_CHANGE_SOMPI)} for the network fee of this step.`);
  const req = spendRequest(plan, { coins: mine, xonly: me.xonly, coinCovenantId: cid, coinDaaScore: proof?.score, game: 'Chess' });
  const quote = priceMove ? await priceMove(req) : null;
  if (proof) await proof.recheck();
  if (quote) {
    const available = await fetchWalletCoins(me.address, me.xonly, undefined, signing.signal);
    if (!available.some(c => c.txid === mine[0].txid && c.index === mine[0].index && c.amount === mine[0].amount && c.daa === mine[0].daa)) {
      throw new Error('The selected network fee coin changed. Review the move again.');
    }
  }
  signing();
  const signed = await me.signTransactionInputs(req.txJsonString, walletSignEntries(req.options.signInputs), { covexReview: req.options.covexReview }, signing.signal);
  checking();
  if (proof) {
    await proof.recheck();
    checking(); // an account change or cancellation may have occurred during the read
  }
  const check = spendBroadcastBody(plan, signed, { txJsonString: req.txJsonString, xonly: me.xonly, address: me.address, checkOnly: true });
  if (quote && quote.id !== transactionIdFor(check)) throw new Error('The signed move changed. Review the board again.');
  return { check, reply: await postJson('/covenant/broadcast', check, undefined, { accountAddress: me.address }) };
}

function shortPk(pk) {
  const s = String(pk || '');
  return s.length > 12 ? `${s.slice(0, 6)}...${s.slice(-4)}` : s;
}

// Live play fills the screen (owner 13:29): when a game is in play, bring the board column,
// with both clocks, into view once. Nothing scrolls if the whole column already shows.
function PlayFocus() {
  useEffect(() => {
    const col = document.querySelector('.chg-wrap.is-play .chg-board-col');
    if (!col) return;
    const r = col.getBoundingClientRect();
    if (r.top >= 0 && r.bottom <= window.innerHeight) return;
    col.scrollIntoView({ block: 'start', behavior: 'auto' });
  }, []);
  return null;
}

function Clock({ side, daa, running, mine, low, id, stale }) {
  const utc = !stale && running && Number(daa) > 0 ? formatUtcEstimate(Date.now() + (Number(daa) / getDaaRate()) * 1000) : '';
  const who = `${side === 'white' ? 'White' : 'Black'}${mine ? ', you' : ''}`;
  return (
    <div className={`chg-clock${!stale && running ? ' is-running' : ''}${!stale && low ? ' is-low' : ''}${mine ? ' is-mine' : ''}`} data-clock={side} aria-label={`${who} clock ${stale ? 'unavailable' : clockText(daa)}`}>
      <span className="chg-clock-side"><span className={`chg-swatch chg-swatch-${side}`} aria-hidden="true" />{who}{id ? <span className="chg-clock-id">{shortPk(id)}</span> : null}</span>
      <span className="chg-clock-time">{stale ? '--' : clockText(daa)}</span>
      {!stale && <span className="chg-clock-daa">{Math.max(0, Math.round(daa)).toLocaleString('en-US')} DAA</span>}
      {utc ? <span className="chg-clock-utc">{utc}</span> : null}
    </div>
  );
}

function Board({ fields, flip, selected, targets, last, onSquare, disabled }) {
  const codes = boardCodes(fields?.board) || [];
  const tmap = new Map(targets.map((t) => [t.to, t]));
  const ys = flip ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];
  const xs = flip ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
  return (
    <div className="chg-rails">
      <div className="chg-rails-ranks" aria-hidden="true">{ys.map((y) => <span key={y}>{y + 1}</span>)}</div>
      <div className="chg-board" role="grid" aria-label="Chess board" data-disabled={disabled ? '1' : '0'}>
        {ys.map((y) => xs.map((x) => {
          const sq = squareName(x, y);
          const key = pieceKey(codes[y * 8 + x]);
          const t = tmap.get(sq);
          const dark = (x + y) % 2 === 0;
          return (
            <button
              type="button"
              key={sq}
              data-square={sq}
              disabled={disabled}
              aria-pressed={selected === sq}
              className={`chg-sq ${dark ? 'is-dark' : 'is-light'}${selected === sq ? ' is-selected' : ''}${t ? (t.capture ? ' is-capture' : ' is-target') : ''}${last?.includes(sq) ? ' is-last' : ''}`}
              onClick={() => onSquare(sq)}
              aria-label={`${sq}${key ? ` ${key}` : ''}${t ? ', legal move' : ''}`}
            >
              {key ? <img className="chg-piece" src={`/pieces/${key}.png`} alt="" draggable="false" /> : null}
              {t && !t.capture ? <span className="chg-hint" aria-hidden="true" /> : null}
            </button>
          );
        }))}
      </div>
      <div className="chg-rails-files" aria-hidden="true">{xs.map((x) => <span key={x}>{'abcdefgh'[x]}</span>)}</div>
    </div>
  );
}

function Promotion({ color, onPick, onCancel }) {
  return (
    <div className="chg-promo" role="dialog" aria-label="Promote the pawn" onKeyDown={(e) => { if (e.key === 'Escape') onCancel(); }}>
      <p className="chg-promo-title">Promote to</p>
      <div className="chg-promo-row">
        {['q', 'r', 'b', 'n'].map((p) => (
          <button key={p} type="button" className="chg-promo-btn" autoFocus={p === 'q'} onClick={() => onPick(p)} aria-label={{ q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' }[p]}>
            <img src={`/pieces/${color}${p.toUpperCase()}.png`} alt="" />
          </button>
        ))}
      </div>
      <button type="button" className="cg-btn cg-btn-ghost" onClick={onCancel}>Cancel</button>
    </div>
  );
}

function RunnerBox({ runner }) {
  if (runner.stage === 'idle') return null;
  return (
    <div className={`cg-run cg-run-${runner.stage} chg-run`} role={runner.stage === 'error' ? 'alert' : 'status'} aria-live="polite">
      <GameRunMessage runner={runner} />
      {runner.cancel ? <button type="button" className="cg-btn cg-btn-ghost" onClick={runner.cancel}>Cancel</button> : null}
      {runner.retry ? <button type="button" className="cg-btn cg-btn-solid" onClick={runner.retry}>Retry Sign</button> : null}
      {runner.ready ? <button type="button" className="cg-btn cg-btn-solid cg-btn-wide" onClick={runner.send} data-action="send">Send</button> : null}
    </div>
  );
}

export function ChessGameView({ hash, gtx, data }) {
  const me = useMe();
  const runner = useGameRunner({ autoSend: true });
  const timeoutReview = useChessTimeoutReview(me, data);
  const { row, table } = data;
  const fields = row?.state?.fields || null;
  const member = row?.state?.member || row?.member || 'opening';
  const seated = row?.status === 'seated' || member === 'seat';
  const savedSecret = useMemo(() => loadCommitSecret({ commitHex: fields?.commit, txId: gtx }), [fields?.commit, gtx]);
  const [manualSecret, setManualSecret] = useState('');
  const secretToUse = String(manualSecret || savedSecret || '').trim().toLowerCase();
  const status = Number(fields?.status ?? -1);
  // 2026-11-30: hooks stay above every early return.
  const unavailable = status >= 1 && status <= 3 && (data.error || row?.current_coin?.unspent !== true);
  const spendingTx = useSpendingTx(!data.error && unavailable && row?.current_coin?.unspent === false ? row.current_coin : null);
  const white = row?.white_pk || fields?.white_player || '';
  const black = row?.black_pk || fields?.black_player || '';
  const myColor = me.xonly && me.xonly === white ? 'white' : me.xonly && me.xonly === black ? 'black' : null;
  const turn = Number(fields?.turn) === 1 ? 'black' : 'white';
  const journal = useMemo(() => createMoveJournal(hash, gtx), [hash, gtx]);
  const [record, setRecord] = useState(() => journal.read());
  const [indexing, setIndexing] = useState(false);
  const [indexError, setIndexError] = useState('');
  const observer = useRef(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; observer.current?.abort(); };
  }, []);
  const progress = data.error ? 'waiting' : journal.progress(row, record);
  const advanced = progress === 'indexed';
  const receipt = advanced ? null : record;
  const waitForBoard = !!receipt || indexing || !!data.error || row?.current_coin?.unspent !== true;
  useEffect(() => {
    if (!record) return;
    // A suspended tab may resume after the receipt expires. Re-read the
    // journal before clearing anything so a newer receipt can never be lost.
    function reconcile() {
      if (!advanced && record.until > Date.now()) return;
      journal.forget(record.id);
      const next = journal.read();
      setRecord(prev => prev === record ? next : prev);
      setIndexError('');
    }
    const timer=setTimeout(reconcile,advanced ? 0 : Math.max(0,record.until-Date.now()));
    window.addEventListener('pageshow',reconcile);
    document.addEventListener('visibilitychange',reconcile);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pageshow',reconcile);
      document.removeEventListener('visibilitychange',reconcile);
    };
  }, [record, advanced, journal]);
  const myTurn = !!myColor && myColor === turn && status === 0 && member === 'router';
  const [chessReady, setChessReady] = useState(false);
  const [chessError, setChessError] = useState(false);
  useEffect(() => { let on = true; loadChess().then(() => { if (on) setChessReady(true); }).catch(() => { if (on) setChessError(true); }); return () => { on = false; }; }, []);
  const game = useMemo(() => (chessReady && fields?.board ? gameOf(fields) : null), [chessReady, fields?.board, fields?.turn, fields?.castle_rights, fields?.en_passant_idx]); // eslint-disable-line react-hooks/exhaustive-deps
  const [selected, setSelected] = useState(null);
  const [promo, setPromo] = useState(null);
  const [offerDraw, setOfferDraw] = useState(false);
  useEffect(() => { setSelected(null); setPromo(null); setOfferDraw(false); }, [row?.current_coin?.tx_id, me.xonly]);
  // A static fixture can supply its fixed score. The live route always supplies
  // a stamped clock or an explicit null, including after a partial refresh.
  const estimate = useGameClock(data.clock);
  const now = data.clock === undefined ? data.daa : estimate;
  const daa = now == null ? null : data.daa;
  const lastMove = safeUint(fields?.last_move_daa);
  const clockStopped = status === 0 && !!fields?.board && (
    daa == null || lastMove == null || daa < lastMove ||
    safeUint(fields.white_left) == null || safeUint(fields.black_left) == null
  );
  const [log, setLog] = useState(() => { try { return readMoveLog(localStorage.getItem(`covex-chess-log:${gtx}`)); } catch { return []; } });
  const prevRef = useRef(null);

  useEffect(() => {
    setPageTitleOverride(['Chess']);
    return () => clearPageTitleOverride();
  }, []);

  // Move list: one entry per new ply, found from the board change.
  useEffect(() => {
    if (!fields || member !== 'router') return;
    const prev = prevRef.current;
    prevRef.current = fields;
    if (!prev || prev.board === fields.board && prev.ply === fields.ply) return;
    setLog((l) => {
      const n = nextMoveLog(l, prev, fields);
      try { localStorage.setItem(`covex-chess-log:${gtx}`, JSON.stringify(n)); } catch { /* storage full */ }
      return n;
    });
  }, [fields, member, gtx]);

  const clocks = fields?.board ? clocksNow(fields, now) : { white: Number(table?.clock_initial_daa || 6000), black: Number(table?.clock_initial_daa || 6000), running: null };
  // Anyone may tap a piece of the side to move to see its legal squares; only that player can move it.
  const targets = useMemo(() => (status === 0 && selected && game ? targetsFrom(game, selected) : []), [status, selected, game]);
  const note = positionNote(game);
  const offer = drawOffer(fields);

  // The only side effect available to a restored receipt is indexing.
  // Never replay a wallet request or broadcast from a stored transaction ID.
  const indexMove = async (accepted = null) => {
    if (!mounted.current || observer.current) return;
    const controller = new AbortController();
    const signal = controller.signal;
    observer.current = controller;
    setIndexing(true);
    setIndexError('');
    const observe = coin => observeCoin(hash, gtx, { ...coin, outpoint_index: row.outpoint_index ?? 0 },
      { signal, tries: accepted ? 7 : 1 });
    try {
      if (accepted) {
        await observe({ tx_id: accepted.id, redeem_hex: accepted.plan.outputs[0].redeem_hex });
      } else {
        await journal.recover(row, {
          prepare: (step, body) => prepareMove(hash, step, body, signal),
          utxos: address => coinRows(address, signal),
          readTable: () => getJson(`/chess/table/${hash}`, signal),
          observe, retainUntilIndexed: true,
        });
        if (!signal.aborted) runner.say('sent', 'The chess index recorded the move. Check the refreshed board.');
      }
    } catch (error) {
      if (accepted) throw error;
      if (!signal.aborted) setIndexError(error.message || 'Check the connection and try again.');
    } finally {
      try {
        if (!signal.aborted) await data.reload();
      } finally {
        if (!signal.aborted) {
          setRecord(journal.read());
          setIndexing(false);
        }
        observer.current = null;
      }
    }
  };

  const checkBoard = async () => {
    if (progress === 'parent') return indexMove();
    if (progress === 'different') {
      // The game can advance several times while this tab is suspended.
      // Switching to that position makes no claim about the previous move.
      journal.forget(receipt.id);
      setRecord(journal.read());
      setIndexError('');
    }
    await data.reload();
  };

  const reviewProof = signal => {
    if (waitForBoard || journal.read()) throw new Error('Refresh the game coin before continuing.');
    return chessCoinProof(row, address => coinRows(address, signal));
  };

  // Both phases have independent wallet approvals. Persist only an observer
  // hint, even if the page closes before the node replies.
  const submitMove = async (check, plan, body, accountAddress, seatInfo) => {
    const payload = { ...check, check_only: undefined };
    try {
      return await journal.submit(row, plan, body, transactionIdFor(payload),
        () => postJson('/covenant/broadcast', payload, undefined, { accountAddress }), seatInfo);
    } finally {
      if (mounted.current) setRecord(journal.read());
    }
  };

  // A worker fee always needs a separate review, even immediately after a route.
  const moveStep = (label, route) => runner.run(label, async stages => {
    const signal = stages.signing.signal;
    const proof = await reviewProof(signal);
    const step = route ? 'route' : 'apply';
    const body = route ? routeBody(row, {
      ...route, coinDaa: proof.score,
      nowDaa: checkedClock((await getJson('/events/templates/chess', signal))?.virtual_daa_score, proof.score),
    }) : coinBody(row);
    const plan = await prepareMove(hash, step, body, signal);
    checkMovePlan(row, plan, step, body);
    if (route && plan.inputs[0].sig_slots[0]?.signer !== me.xonly) {
      throw new Error('The board expects a different player. Check the connected wallet and refresh the board.');
    }
    const priceMove = async req => {
      const quote = await moveFees(plan, req, data => prepareMove(hash, 'apply', data, signal));
      if (!await timeoutReview.ask({row, label, quote, address:me.address}, signal)) throw new Error('Move cancelled or board changed. Nothing sent.');
      return quote;
    };
    const { check, reply } = await signAndCheck(me, plan, row.covenant_id, stages, null, proof, priceMove);
    return {
      reply,
      label: route?.from ? `${label} (clock charged ${plan.clock?.elapsed_daa} DAA)` : label,
      send: async active => {
        await proof.recheck();
        active();
        if (timeoutReview.wallet().address !== me.address || timeoutReview.wallet().activeWalletId !== me.activeWalletId || timeoutReview.wallet().networkMismatch) {
          throw new Error('The wallet changed. Review the move again.');
        }
        return submitMove(check, plan, body, me.address);
      },
      after: id => indexMove({ plan, id }),
      next: plan.successor?.member !== 'router' ? () => runner.say('sent', 'The worker coin was observed. Choose Finish the move to review the next network fee.') : null,
    };
  });
  const routeStep = (label, { from, to, promoCode = 0, action = 0 }) => moveStep(label, { from, to, promo: promoCode, action });
  const applyStep = () => moveStep('Finish the move', null);

  const timeoutStep = () => runner.run('Review timeout', async (stages) => {
    const signal = stages.signing.signal;
    const proof = await reviewProof(signal);
    const plan = await prepareMove(hash, 'timeout', coinBody(row), signal);
    if (plan.funding_input_needed === false) {
      // A seat router consumes part of the game coin. Never feed that
      // difference to a wallet change calculator or a signature fallback.
      const get = path => getJson(path, signal);
      const info = await get(`/chess/table/${hash}`);
      const reviewed = await reviewSeatTimeout({
        row, plan, info, proof, signal, wallet:timeoutReview.wallet, consent:timeoutReview.ask,
        read: async () => {
          const [current, tip] = await Promise.all([
            chessGameRow(hash, gtx, get, row.cursor), get('/events/templates/chess'),
          ]);
          return {row:current, daa:tip?.virtual_daa_score};
        },
      });
      return {
        label: 'Game timeout', reply:reviewed.reply,
        send: () => {
          reviewed.active();
          return submitMove(reviewed.check, plan, {}, undefined, info);
        },
        after: id => indexMove({ plan, id }),
      };
    }
    checkMovePlan(row, plan, 'timeout');
    const { check, reply } = await signAndCheck(me, plan, row.covenant_id, stages, null, proof);
    return {
      reply,
      label: `Timeout: ${plan.timeout?.result === 'draw' ? 'a draw' : `${plan.timeout?.result} wins`}`,
      send: () => submitMove(check, plan, {}, me.address),
      after: id => indexMove({ plan, id }),
    };
  });

  const seatStep = useCallback((entry, label) => runner.run(label, async (stages) => {
    const startDaa = Number(daa);
    if (!Number.isFinite(startDaa) || startDaa <= 0) throw new Error('The network DAA score could not be read yet.');
    const body = {
      ...coinBody(row),
      entry,
      coin_value_sompi: Number(row.current_coin?.value_sompi || Number(row.deposit_sompi) * 2),
      start_daa: startDaa,
      ...(entry === 'reveal' ? { secret_hex: secretToUse } : {}),
    };
    const r = await postJson(`/chess/table/${hash}/prepare-move`, body);
    if (!r.ok || !r.body?.success) throw new Error(r.body?.error || 'The server did not build this step.');
    const plan = r.body;
    const { plainBroadcastBody } = await import('../lib/gamePlay.js');
    const check = plainBroadcastBody(plan, { checkOnly: true });
    stages.checking();
    return {
      reply: await postJson('/covenant/broadcast', check),
      label,
      send: () => postJson('/covenant/broadcast', { ...check, check_only: undefined }),
      after: async (txid) => { if (txid && plan.outputs?.[0]?.redeem_hex) await observeCoin(hash, gtx, { tx_id: txid, index: 0, redeem_hex: plan.outputs[0].redeem_hex }); data.reload(); },
    };
  }), [row, hash, gtx, daa, secretToUse, runner, data]);

  const ownerClaimStep = useCallback(() => runner.run('Owner fee claim', async (stages) => {
    if (!me.address || !me.xonly) throw new Error('Connect the owner wallet first.');
    const r = await postJson(`/chess/table/${hash}/prepare-owner-claim`, { ...coinBody(row), owner_pk: me.xonly });
    if (!r.ok || !r.body?.success) throw new Error(r.body?.error || 'The server did not build the owner claim.');
    const plan = r.body;
    const req = spendRequest(plan, { coins: [], xonly: me.xonly, coinCovenantId: row.covenant_id, game: 'Chess fee' });
    stages.signing();
    const signed = await me.signTransactionInputs(req.txJsonString, walletSignEntries(req.options.signInputs), { covexReview: req.options.covexReview }, stages.signing.signal);
    stages.checking();
    const check = spendBroadcastBody(plan, signed, { txJsonString: req.txJsonString, xonly: me.xonly, address: me.address, checkOnly: true });
    return {
      reply: await postJson('/covenant/broadcast', check, undefined, { accountAddress: me.address }),
      label: 'Creator fee withdraw from an older table (1% stays in its covenant)',
      send: () => postJson('/covenant/broadcast', { ...check, check_only: undefined }, undefined, { accountAddress: me.address }),
      after: async (txid) => { if (txid && plan.outputs?.[0]?.redeem_hex) await observeCoin(hash, gtx, { tx_id: txid, index: 0, redeem_hex: plan.outputs[0].redeem_hex }); data.reload(); },
    };
  }), [row, hash, gtx, me, runner, data]);

  const payoutStep = () => runner.run('Review payout', async stages => {
    const signal = stages.signing.signal;
    const proof = await reviewProof(signal);
    const info = await getJson(`/chess/table/${hash}`, signal);
    const p = await postJson(`/chess/table/${hash}/prepare-payout`, { ...coinBody(row), network_fee_sompi: PAYOUT_FEE });
    if (!p.ok || !p.body?.success) throw new Error(p.body?.error || 'The payout is not open.');
    const plan = p.body;
    const quote = chessPayout(row, plan, info);
    const label = quote.result === 'draw' ? 'Review draw payments' : 'Review the winner’s payout';
    if (!await timeoutReview.ask({row, label, quote, payout:true, address:me.address}, signal)) throw new Error('Payout cancelled or board changed. Nothing sent.');
    await proof.recheck();
    let check, reply;
    if (quote.wallet) {
      ({ check, reply } = await signAndCheck(me, plan, row.covenant_id, stages, null, proof));
    } else {
      stages.checking();
      const { plainBroadcastBody } = await import('../lib/gamePlay.js');
      check = plainBroadcastBody(plan, { checkOnly:true });
      reply = await postJson('/covenant/broadcast', check);
    }
    return {
      reply,
      label: quote.awards.map(x => `${x.to} receives ${kasText(x.sompi)}`).join(', '),
      send: async active => {
        await proof.recheck();
        active();
        return postJson('/covenant/broadcast', { ...check, check_only:undefined }, undefined,
          {accountAddress:quote.wallet ? me.address : undefined});
      },
      after: async txid => {
        try {
          if (plan.successor) await observeCoin(hash, gtx, {tx_id:txid, index:0, redeem_hex:plan.outputs[0].redeem_hex});
        } finally { data.reload(); }
      },
    };
  });

  const onSquare = (sq) => {
    if (runner.busy || waitForBoard || status !== 0 || member !== 'router') return;
    const t = targets.find((x) => x.to === sq);
    if (!myTurn) {
      const c = boardCodes(fields?.board) || [];
      const k = pieceKey(c[(Number(sq[1]) - 1) * 8 + 'abcdefgh'.indexOf(sq[0])]);
      setSelected(!t && k && k[0] === turn[0] && sq !== selected ? sq : null);
      return;
    }
    if (selected && t) {
      if (t.promotion) { setPromo({ from: selected, to: sq }); return; }
      const from = selected;
      setSelected(null);
      routeStep(t.castle ? 'Castle' : `Move ${from}-${sq}`, { from, to: sq, action: offerDraw ? 1 : 0 });
      setOfferDraw(false);
      return;
    }
    const codes = boardCodes(fields?.board) || [];
    const [x, y] = ['abcdefgh'.indexOf(sq[0]), Number(sq[1]) - 1];
    const key = pieceKey(codes[y * 8 + x]);
    setSelected(key && key[0] === myColor[0] ? sq : null);
  };

  const lastSquares = useMemo(() => {
    const l = log[log.length - 1];
    return l?.from && l?.to ? [l.from, l.to] : [];
  }, [log]);

  const wantFlip = myColor === 'black';
  const colorsReady = member === 'router' && !!fields?.board && !!(white && black);
  const draw = drawResult({ kind: 'chess', myColor, you: !!myColor });
  const reveal = useDrawReveal({ id: gtx, ready: colorsReady, result: draw, ply: Number(fields?.ply || 0) });
  const [flipOn, setFlipOn] = useState(false);
  const [turning, setTurning] = useState(false);
  const onDrawDone = reveal.finish;
  useEffect(() => {
    if (reveal.stage !== 'shown' || !wantFlip) {
      setFlipOn(false); setTurning(false);
      return undefined;
    }
    if (Number(fields?.ply) > 0) { setFlipOn(true); setTurning(false); return undefined; }
    setTurning(true);
    const mid = setTimeout(() => setFlipOn(true), 350);
    const end = setTimeout(() => setTurning(false), 700);
    return () => { clearTimeout(mid); clearTimeout(end); };
  }, [reveal.stage, wantFlip, fields?.ply]);

  if (!row) return <p className="cg-fine" role="status">{data.loading ? 'Reading the game' : data.error}</p>;

  const waiting = row.status === 'waiting';
  const ended = status >= 1;
  // An estimate reaching zero cannot establish a timeout. Wait for the
  // actual indexed observation to reach the mover's deadline.
  const flagged = status === 0 && !!fields?.board && !clockStopped && clocksNow(fields, daa)[turn] <= 0;
  const flip = flipOn;
  const fee = feePercent(fields?.fee_bps ?? table?.fee?.default_bps);
  const rows = moveRows(log);
  const livePlay = !waiting && !seated && status === 0 && !!fields?.board;

  return (
    <div className={`chg-wrap${livePlay ? ' is-play' : ''}`} data-chess-game={gtx} data-member={member} data-status={status} data-play={livePlay ? '1' : undefined}>
      <header className="chg-head">
        <p className="cg-card-kicker cg-static">{table?.title || 'Chess'}</p>
        <h1 className="chg-title" data-title-plain="1">{waiting ? 'Waiting for a player' : seated ? 'Colours drawn on reveal' : ended ? RESULT_TEXT[status] : waitForBoard ? 'Checking the game coin' : member !== 'router' ? 'Piece check required' : (myTurn ? 'Your move' : `${turn === 'white' ? 'White' : 'Black'} to move`)}{note && !ended && !seated ? <span className="chg-note">, {note}</span> : null}</h1>
        <div className="chg-meta cg-fine"><span>{waiting ? `Opening deposit ${kasText(Number(row.deposit_sompi))}, no new joins` : `Both deposits ${kasText(Number(row.deposit_sompi) * 2)}`}{fee ? `, fee ${fee}` : ''}</span><ChainId value={row.covenant_id} kind="id" />{fields?.ply != null ? <span>ply {fields.ply}</span> : null}</div>
      </header>

      {clockStopped && <p className="cg-fine" role="status">Clock unavailable. The board remains visible while we check the chain again.</p>}
      {data.error ? <p className="cg-fine" role="alert">The board may be out of date. {data.error}</p> : null}
      {chessError ? <p className="cg-fine" role="alert">Move hints could not load. Reconnect and reload the page.</p> : null}
      {livePlay ? <PlayFocus /> : null}
      <div className="chg-grid">
        <section className="chg-board-col" aria-label="Board">
          <Clock stale={clockStopped} side={flip ? 'white' : 'black'} daa={flip ? clocks.white : clocks.black} running={clocks.running === (flip ? 'white' : 'black')} mine={myColor === (flip ? 'white' : 'black')} low={(flip ? clocks.white : clocks.black) < 600} id={flip ? white : black} />
          <div className={`chg-board-frame${turning ? ' is-turning' : ''}`}>
            <Board
              fields={fields?.board ? fields : { board: START_BOARD_HEX }}
              flip={flip}
              selected={fields?.board ? selected : null}
              targets={fields?.board ? targets : []}
              last={fields?.board ? lastSquares : []}
              onSquare={onSquare}
              disabled={status !== 0 || member !== 'router' || runner.busy || waitForBoard || !fields?.board}
            />
            {promo ? (
              <Promotion color={myColor === 'black' ? 'b' : 'w'} onCancel={() => setPromo(null)} onPick={(p) => { const m = promo; setPromo(null); setSelected(null); routeStep(`Promote ${m.from}-${m.to}=${p.toUpperCase()}`, { from: m.from, to: m.to, promoCode: PROMO_CODE[p], action: offerDraw ? 1 : 0 }); setOfferDraw(false); }} />
            ) : null}
          </div>
          <Clock stale={clockStopped} side={flip ? 'black' : 'white'} daa={flip ? clocks.black : clocks.white} running={clocks.running === (flip ? 'black' : 'white')} mine={myColor === (flip ? 'black' : 'white')} low={(flip ? clocks.black : clocks.white) < 600} id={flip ? black : white} />
        </section>

        <aside className="chg-side" aria-label="Game controls">
          <RunnerBox runner={runner} />
          {timeoutReview.request?.quote ? <ChessMoveReview request={timeoutReview.request}/> :
            timeoutReview.request && <ChessTimeoutReview request={timeoutReview.request}/>}
          {seated || reveal.stage !== 'idle' ? (
            <DrawReveal stage={reveal.stage} result={draw} pending={seated} onDone={onDrawDone} />
          ) : waiting ? (
            <p className="cg-fine">The opening deposit is still locked in this table.</p>
          ) : null}
          {waiting ? (
            <div className="chg-panel">
              <p className="chg-panel-title">New joins are closed</p>
              <p className="cg-fine">This older table no longer accepts a second deposit. The opener can review cancellation in <Link to="/studio/manage">Manage events</Link>.</p>
              {savedSecret ? <CommitSecretBackup commitHex={fields?.commit} txId={gtx} /> : null}
            </div>
          ) : null}

          {seated ? (
            <div className="chg-panel">
              <p className="chg-panel-title">Reveal to draw colours</p>
              <p className="cg-fine">Both deposits are locked. Reveal the opener secret to draw White and Black and start the clocks (keyless). With no reveal within {Number(row.forfeit_after_daa || table?.clock_initial_daa || 6000).toLocaleString('en-US')} DAA, the automatic payout sender forfeits the game to the joiner.</p>
              {savedSecret ? <CommitSecretBackup commitHex={fields?.commit} txId={gtx} /> : (
                <label className="cg-field">
                  <span className="cg-field-label">Opener reveal secret (64 hex chars)</span>
                  <input className="cg-input cg-mono" autoComplete="off" spellCheck={false} placeholder="Paste secret hex if opened on another browser" value={manualSecret} onChange={(e) => setManualSecret(e.target.value)} />
                </label>
              )}
              <button type="button" className="cg-btn cg-btn-solid cg-btn-wide" disabled={runner.busy || !secretToUse} onClick={() => seatStep('reveal', 'Reveal colours and start')} data-action="reveal">
                Reveal colours and start
              </button>
              <button type="button" className="cg-btn cg-btn-ghost cg-btn-wide" disabled={runner.busy} onClick={() => seatStep('forfeit', 'Forfeit (no reveal)')} data-action="forfeit">
                Forfeit now (automatic after clock)
              </button>
            </div>
          ) : null}

          {note && !ended ? <p className="cg-fine">{note} is a local chess hint. This table settles by king capture, resignation, timeout or an agreed draw.</p> : null}
          {receipt || (!waiting && !seated && status === 0 && waitForBoard) ? (
            <div className="chg-panel" aria-live="polite">
              <p className="chg-panel-title">{indexing ? 'Checking the next coin' : progress === 'different' ? 'The board changed' : receipt ? 'Check a previous move' : 'Game coin unavailable'}</p>
              <p className="cg-fine">{progress === 'different'
                ? 'The board shows a different transaction. The game may have advanced or changed branches. Inspect the earlier ID before using this position.'
                : 'The next move needs an indexed coin, covenant ID and block score (DAA). A pending transaction alone cannot unlock it.'}</p>
              {receipt ? <p className="cg-fine">Checking never signs or resends a move.</p> : null}
              {receipt ? <ChainId value={receipt.id} kind="txid" /> : null}
              {indexError ? <p className="cg-fine" role="alert">{indexError}</p> : null}
              <button type="button" className="cg-btn cg-btn-solid cg-btn-wide" disabled={runner.busy || indexing}
                onClick={checkBoard} data-action="check-move">
                {indexing ? 'Checking the index' : progress === 'different' ? 'Use current board' : progress === 'parent' ? 'Check move' : 'Refresh board'}
              </button>
            </div>
          ) : !waiting && !seated && status === 0 ? (
            <div className="chg-panel">
              <p className="chg-panel-title">{member !== 'router' ? 'Move in progress' : myColor ? (myTurn ? 'Your move' : 'Opponent to move') : 'Watching'}</p>
              {myTurn ? <p className="cg-fine">Tap a piece, then a highlighted square. Each move needs a signed route and at least one piece check. Review each network fee in your wallet. After the next coin appears, tap Finish the move.</p> : status === 0 && member === 'router' ? <p className="cg-fine">Tap a piece of the side to move to see where it can go.</p> : null}
              {member !== 'router' ? (
                <>
                  <p className="cg-fine">Anyone can submit the next piece check. Review its network fee in your wallet. Castling can require another check.</p>
                  <button type="button" className="cg-btn cg-btn-solid cg-btn-wide" disabled={runner.busy} onClick={me.address ? () => applyStep() : openWalletDrawer} data-action="apply">{me.address ? 'Finish the move' : 'Connect wallet to finish'}</button>
                </>
              ) : null}
              {myTurn ? (
                <label className="chg-check"><input type="checkbox" checked={offerDraw} onChange={(e) => setOfferDraw(e.target.checked)} /> Offer a draw with my next move</label>
              ) : null}
              {myTurn && offer && offer !== myColor ? (
                <button type="button" className="cg-btn cg-btn-solid cg-btn-wide" disabled={runner.busy} onClick={() => routeStep('Accept the draw', { action: 4 })} data-action="accept-draw">Accept the draw offer</button>
              ) : null}
              {offer ? <p className="cg-fine">{offer === myColor ? 'Your draw offer is on the table.' : `${offer === 'white' ? 'White' : 'Black'} offers a draw.`}</p> : null}
              {myTurn ? (
                <button type="button" className="cg-btn cg-btn-ghost cg-btn-wide chg-resign" disabled={runner.busy} onClick={() => { if (window.confirm('Resign this game? The other player wins the game value minus the listed fee.')) routeStep('Resign', { action: 3 }); }} data-action="resign">Resign</button>
              ) : myColor ? <p className="cg-fine">You can resign or accept a draw on your turn.</p> : null}
              {flagged ? (
                <button type="button" className="cg-btn cg-btn-solid cg-btn-wide" disabled={runner.busy} onClick={me.address ? timeoutStep : openWalletDrawer} data-action="timeout">
                  {me.address ? 'Review timeout' : 'Connect wallet to review timeout'}
                </button>
              ) : !clockStopped && clocks[turn] <= 0 ? (
                <p className="cg-fine">Estimated time is up. Waiting for the chain to confirm the deadline.</p>
              ) : <p className="cg-fine">If the clock of the side to move runs out, anyone can close the game on time.</p>}
            </div>
          ) : null}

          {ended ? (
            <div className="chg-panel">
              <p className="chg-panel-title">{RESULT_TEXT[status]}</p>
              {unavailable ? (
                <div>
                  <p className="chg-paid">Payout unverified</p>
                  <p className="cg-fine">The final game coin is unavailable. Check the transaction history before taking another action.</p>
                  {spendingTx ? (
                    <p className="cg-fine">Spending transaction <ExplorerLink kind="txid" value={spendingTx} network="mainnet" className="cs-mono"><ChainId value={spendingTx} kind="txid" copy={false} /></ExplorerLink></p>
                  ) : null}
                  <button type="button" className="cg-btn cg-btn-ghost cg-btn-wide" onClick={data.reload}>Refresh board</button>
                </div>
              ) : status <= 3 ? (
                <>
                  <p className="cg-fine">The payout goes to the {status === 3 ? 'two participants' : 'winner'}. {fields?.fee_bps === 0 ? 'The full game value goes to the recipients. Your wallet pays the network fee separately.' : 'The game pays the event fee and network fee.'} Review the recipients before sending.</p>
                  <button type="button" className="cg-btn cg-btn-solid cg-btn-wide" disabled={runner.busy || waitForBoard} onClick={me.address || fields?.fee_bps > 0 ? payoutStep : openWalletDrawer} data-action="payout">{!me.address && fields?.fee_bps === 0 ? 'Connect wallet for fee' : 'Review payout'}</button>
                </>
              ) : (
                <>
                  <p className="cg-fine">Paid out. The listed fee remains in this game coin.</p>
                  {me.xonly && fields?.owner_pk && String(fields.owner_pk).toLowerCase() === me.xonly ? (
                    <button type="button" className="cg-btn cg-btn-ghost cg-btn-wide" disabled={runner.busy || waitForBoard} onClick={ownerClaimStep} data-action="owner-claim">
                      Withdraw game fee (1% stays locked)
                    </button>
                  ) : null}
                </>
              )}
            </div>
          ) : null}

          <div className="chg-panel">
            <p className="chg-panel-title">Moves</p>
            {rows.length === 0 ? <p className="cg-fine">No moves yet{log.length === 0 && Number(fields?.ply || 0) > 0 ? ' seen on this device' : ''}.</p> : (
              <ol className="chg-moves">
                {rows.map((r) => <li key={r.n}><span className="chg-move-n">{r.n}.</span><span>{r.white}</span><span>{r.black}</span></li>)}
              </ol>
            )}
            {rows.length > 0 && <p className="cg-fine">Moves inferred from boards seen on this device. Gaps can hide turns.</p>}
            <ChessReplay key={[hash,gtx,me.network,me.address].join('/')} origin={gtx} row={data.error ? null : row} flip={flip}/>
          </div>
          <p className="cg-fine">Clocks count down in DAA (10 a second). The covenant charges each move's time from the chain, so a slow transaction costs the mover.</p>
        </aside>
      </div>
    </div>
  );
}

export default function ChessGamePage() {
  const { hash, gtx } = useParams();
  const data = useChessGame(hash, gtx);
  return (
    <main className="sg-page chg-page chg-hall" style={TOKENS} data-studio-games="chess-play">
      <SiteBackBar details={data.row ? <CovenantDetails kind="chess" row={{ ...data.row, redeem_hex: data.row.redeem_hex || data.row.current_coin?.redeem_hex, template_hash: data.row.template_hash || hash }} title="Kaspa Chess game" /> : <CovenantDetails kind="chess" title="Kaspa Chess game" />} />
      <ChessGameView key={hash + gtx} hash={hash} gtx={gtx} data={data} />
    </main>
  );
}

/** The event table coin every open spends and returns unchanged (the listing proof), 0.2 KAS. */
export const TABLE_COIN_SOMPI = 20000000;

/**
 * What Covex Wallet shows for an open: the deposit and the table coin as two lines, and no
 * covenant fee line (the listed fee is taken at the payout, not here).
 */
export function openReview(depositSompi, tableCoinSompi, networkFeeSompi, feeBps) {
  const t = Number(tableCoinSompi) || TABLE_COIN_SOMPI;
  return {
    feeBps: null,
    args: [
      { name: 'Your deposit', value: `${kasText(depositSompi)}, a new game coin` },
      { name: 'Table coin', value: `${kasText(t)}, the event table coin, spent and returned unchanged in this transaction. Not part of your deposit.` },
      { name: 'Leaves this wallet', value: `${kasText(Number(depositSompi) + Number(networkFeeSompi))} (deposit plus network fee)` },
      ...(feeBps != null ? [{ name: 'Listed fee', value: `${feePercent(feeBps) || `${Number(feeBps) / 100}%`} of both deposits, kept at the payout, not now` }] : []),
    ],
  };
}

/**
 * Studio Create for chess: open a game at a 10 or 30 minute table, and join a waiting one with
 * exactly its deposit. The server builds the opening covenant, the wallet funds it, the engine
 * checks the signed transaction, and the game shows on Explore once its coin is on chain.
 */
export function ChessOpenPanel({ game }) {
  const me = useMe();
  const runner = useGameRunner({ autoSend: true });
  const tables = (game?.tables || []).filter((t) => t.create?.open && isSeatTable(t));
  const [selectedHash, setHash] = useState('');
  const hash = selectedHash || tables[0]?.template_hash || '';
  const [kas, setKas] = useState('5');
  const [opened, setOpened] = useState(null);
  const [pendingCommit, setPendingCommit] = useState('');
  const table = tables.find((t) => t.template_hash === hash) || null;
  const waiting = (game?.waiting || []).map((r) => ({ ...r, template_hash: r.template_hash || game.tables.find((t) => t.title === r.table)?.template_hash }));
  const active = game?.active || [];

  const open = () => runner.run('Open a game', async ({ signing, checking }) => {
    if (!me.address || !me.xonly) throw new Error('Connect Covex Wallet first.');
    if (!table) throw new Error('No chess table is open here yet.');
    const t = String(kas).trim();
    if (!/^\d{1,7}(\.\d{1,8})?$/.test(t)) throw new Error(`The deposit is ${CHESS_MIN_TEXT} to 1,000,000 KAS.`);
    const [w, f = ''] = t.split('.');
    const dep = Number(BigInt(w) * 100000000n + BigInt((f + '00000000').slice(0, 8)));
    if (dep < CHESS_MIN_SOMPI || dep > CHESS_MAX_SOMPI) throw new Error(`The deposit is ${CHESS_MIN_TEXT} to 1,000,000 KAS. Below ${CHESS_MIN_TEXT} KAS the Kaspa network would refuse the payout of the game.`);
    if (!isSeatTable(table)) throw new Error('This table does not draw colours on Kaspa.');
    const pair = newCommitPair();
    saveCommitSecret({ commitHex: pair.commitHex, secretHex: pair.secretHex, kind: 'chess' });
    setPendingCommit(pair.commitHex);
    let fee = NETWORK_FEE_SOMPI;
    const coins = await fetchWalletCoins(me.address, me.xonly);
    let prep;
    let coin;
    for (let attempt = 0; attempt < 2; attempt++) {
      coin = pickCoin(coins, BigInt(dep + fee), { exact: true }) || pickCoin(coins, BigInt(dep + fee + SPLIT_MIN_CHANGE_SOMPI));
      if (!coin) await mergeCoinsOrThrow(me, coins, BigInt(dep + fee + SPLIT_MIN_CHANGE_SOMPI), { what: 'Opening this table' });
      if (coin.amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('This coin is too large for exact game funding. Choose a smaller coin.');
      const change = Number(coin.amount - BigInt(dep + fee));
      const r = await postJson(`/chess/table/${table.template_hash}/prepare-open`, {
        opener_pk_hex: me.xonly,
        commit_hex: pair.commitHex,
        deposit_sompi: dep,
        outpoint_hex: coin.txid, outpoint_index: coin.index, input_amount: Number(coin.amount), change_sompi: change, spender_script_hex: `20${me.xonly}ac`,
      });
      if (!r.ok || !r.body?.success) throw new Error(r.body?.error || 'The server did not build the opening.');
      prep = { openingAddress: r.body.game?.opening_address, plan: r.body.plan, funding: { stake_sompi: dep, change_sompi: change }, redeem_hex: r.body.game.redeem_hex, kind: 'chess', fee_bps: r.body.game.fee_bps, listing_spawn: r.body.listing_spawn || null };
      const required = createFeeSompi(prep);
      if (required <= fee) break;
      if (attempt) throw new Error('Opening costs changed. Rebuild the game before signing.');
      fee = required;
    }
    const tableCoin = Number(prep.listing_spawn?.value_sompi || 0);
    const req = genesisRequest(prep, coin, me.xonly, { game: table.title, review: openReview(dep, tableCoin, fee, prep.fee_bps), massHint: `Open with at least ${CHESS_MIN_TEXT} KAS.` });
    signing();
    const signed = await me.signTransactionInputs(req.txJsonString, [0], { covexReview: req.options.covexReview }, signing.signal);
    checking();
    const check = genesisBroadcastBody(req.txJsonString, signed, { checkOnly: true, address: me.address, listingScript: req.listingScript });
    return {
      reply: await postJson('/covenant/broadcast', check, undefined, { accountAddress: me.address }),
      label: `Open ${table.title}, colours drawn on reveal, deposit ${kasText(dep)}`,
      send: () => postJson('/covenant/broadcast', { ...check, check_only: undefined }, undefined, { accountAddress: me.address }),
      after: async (txid) => {
        if (!txid) return;
        if (pair) tagCommitSecretTx(pair.commitHex, txid);
        await registerOpenedGame({
          post: postJson, get: getJson, hash: table.template_hash, txid, redeemHex: prep.redeem_hex,
          coinAddress: prep.openingAddress || prep.plan?.outputs?.[0]?.address || '',
        });
        setOpened({ hash: table.template_hash, gtx: txid });
      },
    };
  });

  return (
    <div className="cg-create chg-open-form chg-hall chg-open-with-board" data-chess-create="1">
      <div className="chg-start-stage">
        <StartBoard kind="chess" />
        <StartFlow startLabel="Start a game" joinHint="Put in a deposit below, or join an open game in the list and match that amount." />
      </div>
      <div className="chg-open-form-body">
      {tables.length === 0 ? <p className="cg-fine">No chess table is open here yet.</p> : (
        <>
          <div>
            <p className="cg-field-label">Table</p>
            <div className="chg-seg" role="group" aria-label="Table">
              {tables.map((t) => <button key={t.template_hash} type="button" aria-pressed={t.template_hash === hash} onClick={() => setHash(t.template_hash)}>{t.title.replace('Chess ', '')}</button>)}
            </div>
          </div>
          <p className="cg-fine">Colour and side are drawn on Kaspa after a second player joins, by a commit and reveal. Nobody picks a colour.</p>
          <label className="cg-field" htmlFor="chg-deposit">
            <span className="cg-field-label">Deposit (KAS, {CHESS_MIN_TEXT} to 1,000,000)</span>
            <input id="chg-deposit" className="cg-input" inputMode="decimal" value={kas} onChange={(e) => setKas(e.target.value)} />
            <span className="cg-field-hint">Your opponent joins with exactly this amount. Whoever wins gets both deposits minus the {feePercent(table?.fee?.default_bps) || '2%'} listed fee; a draw splits it.</span>
            <span className="cg-field-hint" data-open-coins="1">Leaves your wallet: the deposit plus about {kasText(NETWORK_FEE_SOMPI)} network fee. The same transaction also spends the event's table coin ({kasText(TABLE_COIN_SOMPI)}) and puts it back unchanged, so Covex Wallet lists it next to your deposit. It is not yours and not part of the game. Approve once in the wallet and the page sends it.</span>
          </label>
          <button type="button" className="cg-btn cg-btn-solid cg-btn-wide" disabled={runner.busy} onClick={me.address ? open : openWalletDrawer} data-action="open">
            {me.address ? 'Sign with your wallet' : 'Connect Covex Wallet to sign'}
          </button>
          {opened ? <Link className="cg-btn cg-btn-solid cg-btn-wide" to={`/studio/games/chess/${opened.hash}/${opened.gtx}`}>Go to the board</Link> : null}
        </>
      )}
      <RunnerBox runner={runner} />
      <div>
        <p className="chg-panel-title">Waiting for a player</p>
        {waiting.length === 0 ? <p className="cg-fine">No open games right now. Open one above.</p> : (
          <ul className="chg-waiting">
            {waiting.map((r) => (
              <li key={r.genesis_tx_id} data-waiting={r.genesis_tx_id}>
                <span className="cg-fine">{r.table}, {r.opener_color === 'drawn' || Number(r.opener_color) === 2 ? 'colours drawn on reveal' : `opener plays ${r.opener_color}`}, {kasText(r.deposit_sompi)}</span>
                <span className="chg-waiting-act">
                  <Link className="cg-btn cg-btn-ghost" to={`/studio/games/chess/${r.template_hash}/${r.genesis_tx_id}`}>View board</Link>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {active.length ? (
        <div>
          <p className="chg-panel-title">In play</p>
          <ul className="chg-waiting">
            {active.map((r) => (
              <li key={r.genesis_tx_id}><span className="cg-fine">{r.table}, ply {r.ply ?? 0}</span><Link className="cg-btn cg-btn-ghost" to={`/studio/games/chess/${r.template_hash || ''}/${r.genesis_tx_id}`}>Watch</Link></li>
            ))}
          </ul>
        </div>
      ) : null}
      </div>
    </div>
  );
}
