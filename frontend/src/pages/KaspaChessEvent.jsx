import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Chessboard } from 'react-chessboard';
import { useWallet } from '../components/WalletContext';
import WalletButton from '../components/WalletButton';
import { toast } from '../components/ToastContext';
import { apiUrl } from '../lib/apiBase';
import { chessComPieceAlt } from '../lib/chessComPieces.js';
import { fundingKeyXonly } from '../lib/redeemer/intendedDeployRedeem';
import {
  applyUci,
  cloneFen,
  isDrawPosition,
  legalMoves,
  newGame,
  outcomeOf,
  pieceAt,
  START_FEN,
  turnOf,
  WINNER_DRAW,
  WINNER_WHITE,
} from '../lib/chessEvent/engine.js';
import { appendPly, emptyLog, lastHash } from '../lib/chessEvent/log.js';
import { replay } from '../lib/chessEvent/guest.js';
import { bytesToHex, inspectRedeem, redeemZkChessEvent } from '../lib/chessEvent/script.js';
import { buildWinnerClaim, ClaimRefused, claimPanel } from '../lib/chessEvent/claim.js';
import { fetchMatch, publishMatch, saveLocal } from '../lib/chessEvent/store.js';

const LIGHT = '#eeeed2';
const DARK = '#769656';
const LAST = 'rgba(255, 255, 51, 0.55)';
const PIECE_KEYS = ['wP', 'wN', 'wB', 'wR', 'wQ', 'wK', 'bP', 'bN', 'bB', 'bR', 'bQ', 'bK'];
const CHESS_PIECES = Object.fromEntries(PIECE_KEYS.map((key) => [
  key,
  (props) => (
    <img
      src={`/pieces/${key}.png`}
      alt={chessComPieceAlt(key)}
      draggable={false}
      style={{ width: '86%', height: '86%', objectFit: 'contain', display: 'block', pointerEvents: 'none', ...(props && props.svgStyle) }}
    />
  ),
]));

const BASE_MS = 10 * 60 * 1000;
const INC_MS = 5 * 1000;
const CSV_DAA = 432000; // ~12h at 10 DAA/s
const MIN_STAKE = 1;

function norm(a) { return String(a || '').trim().toLowerCase(); }
function same(a, b) { return !!a && !!b && norm(a) === norm(b); }
function randomId() {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}
function assignColors(a, b, salt) {
  const s = `${[norm(a), norm(b)].sort().join('|')}|${salt}`;
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) % 2 === 0
    ? { white: norm(a), black: norm(b) }
    : { white: norm(b), black: norm(a) };
}
function fmtClock(ms) {
  const n = Math.max(0, Math.floor(Number(ms) || 0));
  const m = Math.floor(n / 60000);
  const s = Math.floor((n % 60000) / 1000);
  return `${m}:${String(s).padStart(2, '0')}`;
}
function fmtKas(sompi) {
  return (Number(sompi) / 1e8).toLocaleString(undefined, { maximumFractionDigits: 4 });
}

// Wall-clock reads happen only in timers and user actions. Keeping that external
// clock boundary outside the component makes render itself deterministic.
function currentTimeMs() {
  return Date.now();
}

export default function KaspaChessEvent() {
  const { address, network, networkMismatch, signMessage, signCovenantDeploy, sendKaspa, canSignCovenant, covenantSignReason } = useWallet();
  const me = norm(address);
  const [params, setParams] = useSearchParams();
  const potId = (params.get('m') || '').toLowerCase();
  const [stake, setStake] = useState('1');
  const [busy, setBusy] = useState(false);
  const [loadedMatch, setLoadedMatch] = useState(null);
  const match = loadedMatch?.potId === potId ? loadedMatch : null;
  const [selected, setSelected] = useState(null);
  const [promo, setPromo] = useState(null);
  const [clock, setClock] = useState({ now: 0, origin: 0 });
  const [claimMsg, setClaimMsg] = useState('');

  useEffect(() => {
    const t = setInterval(() => {
      const next = currentTimeMs();
      setClock((previous) => ({ now: next, origin: previous.origin || next }));
    }, 250);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!potId) return undefined;
    let stop = false;
    const pull = async () => {
      const row = await fetchMatch(potId);
      if (!stop && row) setLoadedMatch(row);
    };
    pull();
    const id = setInterval(pull, 2500);
    return () => { stop = true; clearInterval(id); };
  }, [potId]);

  const game = useMemo(() => {
    try { return newGame(match?.fen || START_FEN); } catch { return newGame(); }
  }, [match?.fen]);

  const myColor = match && me && same(match.white, me) ? 'w' : match && me && same(match.black, me) ? 'b' : null;
  const orientation = myColor === 'b' ? 'black' : 'white';
  const live = match?.status === 'live';
  const canMove = live && !!myColor && !outcomeOf(game).terminal && turnOf(game) === myColor;

  const last = match?.log?.plies?.length ? match.log.plies[match.log.plies.length - 1] : null;
  const legalTargets = useMemo(() => {
    if (!selected) return [];
    return legalMoves(game, selected).map((m) => m.to);
  }, [game, selected]);
  const squareStyles = useMemo(() => {
    const styles = {};
    if (last?.uci && last.uci.length >= 4 && !['resign', 'flag', 'draw'].includes(last.uci)) {
      styles[last.uci.slice(0, 2)] = { backgroundColor: LAST };
      styles[last.uci.slice(2, 4)] = { backgroundColor: LAST };
    }
    if (selected) styles[selected] = { backgroundColor: 'rgba(255,255,51,0.65)' };
    legalTargets.forEach((sq) => {
      styles[sq] = { background: 'radial-gradient(circle, rgba(0,0,0,.22) 22%, transparent 23%)' };
    });
    return styles;
  }, [last, selected, legalTargets]);

  const clocks = useMemo(() => {
    const w = match?.whiteMs ?? match?.initialClockMs ?? BASE_MS;
    const b = match?.blackMs ?? match?.initialClockMs ?? BASE_MS;
    if (!live) return { w, b };
    const turn = turnOf(game);
    const startedAt = match.turnStartedAt || clock.origin;
    const elapsed = startedAt && clock.now ? Math.max(0, clock.now - startedAt) : 0;
    return {
      w: turn === 'w' ? Math.max(0, w - elapsed) : w,
      b: turn === 'b' ? Math.max(0, b - elapsed) : b,
    };
  }, [match, live, clock, game]);

  const judged = useMemo(() => {
    if (!match?.log?.plies?.length) return null;
    try {
      return replay({
        log: match.log,
        whiteAddr: match.white,
        blackAddr: match.black,
        initialClockMs: match.initialClockMs,
        incrementMs: match.incrementMs,
        p1: match.p1,
        p2: match.p2,
        stakeSompi: match.stakeSompi,
        potId: match.potId,
      });
    } catch {
      return null;
    }
  }, [match]);

  const terminal = judged || outcomeOf(game);
  const claim = match ? claimPanel(match, judged, me) : { visible: false };

  const persist = async (row) => {
    saveLocal(row);
    setLoadedMatch(row);
    await publishMatch(row);
  };

  const requireMainnet = () => {
    if (networkMismatch) throw new Error('Wrong network. Kaspa only.');
    const n = String(network || '').toLowerCase();
    if (n && n !== 'mainnet' && !n.startsWith('mainnet')) throw new Error('Kaspa only.');
  };

  const create = async () => {
    if (!me) { toast.error('Connect Covex Wallet.'); return; }
    try {
      requireMainnet();
      const kas = Number(stake);
      if (!Number.isFinite(kas) || kas < MIN_STAKE) throw new Error('Amount at least 1 KAS.');
      const id = randomId();
      const row = {
        potId: id,
        status: 'seeking',
        kind: 'kaspa-chess-event',
        host: me,
        hostKey: fundingKeyXonly(address),
        joiner: '',
        white: '',
        black: '',
        p1: '',
        p2: '',
        stakeKas: kas,
        stakeSompi: Math.round(kas * 1e8),
        feeSompi: 0,
        initialClockMs: BASE_MS,
        incrementMs: INC_MS,
        whiteMs: BASE_MS,
        blackMs: BASE_MS,
        fen: START_FEN,
        log: emptyLog(id),
        ready: {},
        network: 'mainnet',
        createdAt: currentTimeMs(),
      };
      await persist(row);
      setParams({ m: id }, { replace: true });
      toast.success('Table open. Share the link. Colors are assigned when the opponent sits, before Ready.');
    } catch (e) {
      toast.error(e.message || String(e));
    }
  };

  const join = async () => {
    if (!match || !me) return;
    if (same(match.host, me)) return;
    setBusy(true);
    try {
      requireMainnet();
      const hostKey = match.hostKey || fundingKeyXonly(match.host);
      const joinKey = fundingKeyXonly(address);
      const colors = assignColors(match.host, me, match.potId);
      const whiteKey = colors.white === norm(match.host) ? hostKey : joinKey;
      const blackKey = colors.black === norm(match.host) ? hostKey : joinKey;
      const row = {
        ...match,
        joiner: me,
        white: colors.white,
        black: colors.black,
        whiteKey,
        blackKey,
        p1: whiteKey,
        p2: blackKey,
        hostKey,
        joinerKey: joinKey,
        status: 'seated',
      };
      await persist(row);
      toast.success(`You play ${same(colors.white, me) ? 'White' : 'Black'}. Shown before Ready.`);
    } catch (e) {
      toast.error(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const lockOnChain = async () => {
    if (!match || !myColor) return;
    const isHost = same(match.host, me);
    setBusy(true);
    try {
      requireMainnet();
      const redeemBytes = redeemZkChessEvent({
        matchId: match.potId,
        p1: match.p1,
        p2: match.p2,
        stakeSompi: match.stakeSompi,
        minSequence: CSV_DAA,
        feeSompi: 0,
      });
      const redeemHex = bytesToHex(redeemBytes);
      const info = inspectRedeem(redeemBytes);
      if (!info.winnerUnsatisfiable || info.winnerHasCheckSig) {
        throw new Error('Win branch is not fail-closed. Refusing to lock.');
      }

      let p2sh = match.p2sh;
      let deployTx = match.deployTx;
      let joinTx = match.joinTx;

      if (p2sh && !isHost) {
        if (typeof sendKaspa !== 'function') throw new Error('This wallet cannot send the matching amount.');
        const sent = await sendKaspa(p2sh, match.stakeSompi);
        joinTx = (sent && (sent.txId || sent.txid || sent.transactionId)) || joinTx;
      } else {
        if (!canSignCovenant) throw new Error(covenantSignReason || 'This wallet cannot sign a mainnet lock.');
        const spec = {
          kind: 'zk_chess_event',
          p1_pubkey_hex: match.p1,
          p2_pubkey_hex: match.p2,
          match_id_hex: match.potId,
          lock_daa: CSV_DAA,
          fee_sompi: 0,
          stake_sompi: match.stakeSompi,
        };
        const prep = await fetch(apiUrl('/covenant/p2sh/prepare-deploy'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            network: 'mainnet',
            deployer_addr: address,
            stake_kas: match.stakeKas,
            redeem: spec,
            intended_redeem_hex: redeemHex,
          }),
        }).then((r) => r.json());
        if (!prep.success) throw new Error(prep.error || 'prepare-deploy refused this lock.');
        if (String(prep.deploy_plan?.redeem_hex || '').toLowerCase() !== redeemHex) {
          throw new Error('Server redeem does not match the baked script. Send refused.');
        }
        const signed = await signCovenantDeploy(prep.deploy_plan, { intendedDest: prep.p2sh_address, deployerAddress: address });
        const sub = await fetch(apiUrl('/covenant/p2sh/submit-deploy'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ session_id: prep.session_id, signatures: signed.signatures }),
        }).then((r) => r.json());
        if (!sub.success) throw new Error(sub.error || 'broadcast refused');
        p2sh = prep.p2sh_address || sub.p2sh_address;
        const txid = sub.deploy_tx_id || sub.txid;
        if (isHost) deployTx = txid;
        else joinTx = txid;
      }

      const row = {
        ...match,
        redeemHex,
        p2sh,
        deployTx,
        joinTx,
        hostLocked: isHost ? true : match.hostLocked,
        joinerLocked: isHost ? match.joinerLocked : true,
        status: 'seated',
      };
      await persist(row);
      toast.success(isHost
        ? 'Covenant is on chain. Opponent sends the same amount to this address.'
        : 'Matching amount sent. Both UTXOs spend together.');
    } catch (e) {
      toast.error(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const markReady = async () => {
    if (!match || !myColor) return;
    if (!match.white || !match.black) { toast.error('Colors are assigned when both sit, before Ready.'); return; }
    if (!match.hostLocked || !match.joinerLocked) {
      toast.error('Both amounts must be locked before Ready.');
      return;
    }
    const ready = { ...(match.ready || {}), [me]: true };
    const both = ready[norm(match.white)] && ready[norm(match.black)];
    const row = {
      ...match,
      ready,
      status: both ? 'live' : match.status,
      turnStartedAt: both ? currentTimeMs() : match.turnStartedAt,
    };
    await persist(row);
  };

  const publishPly = async (uci) => {
    const g = cloneFen(match.fen || START_FEN);
    const side = turnOf(g);
    if (uci !== 'flag' && side !== myColor) throw new Error('Not your move.');
    if (uci === 'flag' && side === myColor) throw new Error('The waiting player claims the flag.');
    const moveAt = currentTimeMs();
    const elapsed = Math.max(0, moveAt - (match.turnStartedAt || moveAt));
    const clock = side === 'w' ? (match.whiteMs ?? BASE_MS) : (match.blackMs ?? BASE_MS);
    if (elapsed > clock) {
      uci = 'flag';
    }
    const remaining = uci === 'flag' ? 0 : clock - elapsed + INC_MS;
    if (uci !== 'flag' && uci !== 'resign' && uci !== 'draw') {
      applyUci(g, uci);
    } else if (uci === 'resign' || uci === 'draw' || uci === 'flag') {
      applyUci(g, uci);
    }
    const message = [
      'kaspa-chess-event:v1',
      `pot=${match.potId}`,
      `ply=${match.log.plies.length}`,
      `prev=${lastHash(match.log)}`,
      `uci=${uci}`,
      `clock=${remaining}`,
    ].join('\n');
    const signature = await signMessage(message);
    const log = appendPly(match.log, {
      uci,
      remainingClockMs: remaining,
      elapsedMs: elapsed,
      signature: typeof signature === 'string' ? signature : JSON.stringify(signature),
      signerAddress: me,
    });
    let fen = match.fen;
    try {
      const g2 = cloneFen(match.fen || START_FEN);
      if (uci !== 'flag') applyUci(g2, uci);
      fen = g2.fen();
    } catch { /* flag does not change the board */ }
    const whiteMs = side === 'w' ? remaining : match.whiteMs;
    const blackMs = side === 'b' ? remaining : match.blackMs;
    let status;
    try {
      replay({
        log, whiteAddr: match.white, blackAddr: match.black,
        initialClockMs: match.initialClockMs, incrementMs: match.incrementMs,
        p1: match.p1, p2: match.p2, stakeSompi: match.stakeSompi, potId: match.potId,
      });
      status = 'claimable';
    } catch {
      status = 'live';
    }
    const row = {
      ...match,
      log,
      fen,
      whiteMs,
      blackMs,
      status,
      turnStartedAt: currentTimeMs(),
    };
    await persist(row);
  };

  const tryMove = (from, to, promotion) => {
    if (!canMove) return false;
    const g = cloneFen(match.fen || START_FEN);
    const moves = legalMoves(g, from);
    const hit = moves.find((m) => m.to === to);
    if (!hit) return false;
    if (hit.promotion && !promotion) { setPromo({ from, to }); return false; }
    const uci = `${from}${to}${promotion || hit.promotion || ''}`;
    setSelected(null);
    setPromo(null);
    setBusy(true);
    publishPly(uci).catch((e) => toast.error(e.message || String(e))).finally(() => setBusy(false));
    return true;
  };

  const onClaim = async () => {
    setClaimMsg('');
    try {
      requireMainnet();
      buildWinnerClaim({ match, log: match.log, proof: null, callerAddr: me });
    } catch (e) {
      const msg = e instanceof ClaimRefused ? e.message : (e.message || String(e));
      setClaimMsg(msg);
      toast.error(msg);
    }
  };

  const onFlag = async () => {
    if (!live || !myColor) return;
    const side = turnOf(game);
    if (side === myColor) return;
    const their = side === 'w' ? clocks.w : clocks.b;
    if (their > 0) { toast.error('The mover still has time.'); return; }
    setBusy(true);
    try {
      await publishPly('flag');
    } catch (e) {
      toast.error(e.message || String(e));
    } finally { setBusy(false); }
  };

  const onResign = async () => {
    if (!live || !myColor || turnOf(game) !== myColor) return;
    setBusy(true);
    try { await publishPly('resign'); } catch (e) { toast.error(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const onDraw = async () => {
    if (!live || !myColor) return;
    const g = cloneFen(match.fen || START_FEN);
    if (!isDrawPosition(g)) {
      toast.error('The engine does not say this position is a draw.');
      return;
    }
    setBusy(true);
    try { await publishPly('draw'); } catch (e) { toast.error(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const copyLink = async () => {
    const url = `${window.location.origin}/kaspa-chess-event?m=${match.potId}`;
    try { await navigator.clipboard.writeText(url); toast.success('Share link copied.'); } catch { toast.info(url); }
  };

  const onPieceDrop = ({ sourceSquare, targetSquare }) => {
    if (!targetSquare) return false;
    return tryMove(sourceSquare, targetSquare);
  };
  const onSquareClick = ({ square }) => {
    if (!canMove) return;
    if (selected && legalTargets.includes(square)) { tryMove(selected, square); return; }
    const piece = pieceAt(game, square);
    if (piece && piece.color === myColor) setSelected(square);
    else setSelected(null);
  };
  const canDragPiece = ({ piece }) => canMove && piece?.pieceType?.[0] === myColor;

  const turnLabel = terminal?.terminal
    ? (terminal.winner === WINNER_DRAW ? `Draw, ${terminal.reason}`
      : terminal.winner === WINNER_WHITE ? `White wins, ${terminal.reason}`
        : `Black wins, ${terminal.reason}`)
    : `${turnOf(game) === 'w' ? 'White' : 'Black'} to move`;

  return (
    <div className="kce">
      <style>{CSS}</style>
      <header className="kce-top">
        <div>
          <p className="kce-kicker">Kaspa</p>
          <h1><span className="text-kaspa-green light:text-teal-700">Kaspa</span> Chess Event</h1>
          <p className="kce-sub">FIDE rules. Winner claims. Loser does nothing.</p>
        </div>
        <WalletButton />
      </header>

      <div className="kce-badge" role="status">
        Not trustless. Both must sign is disabled. Winner Groth16 claim is not live. Timeout refunds 50/50.
      </div>

      <div className="kce-grid">
        <section className="kce-board">
          {myColor && <p className="kce-you">You play {myColor === 'w' ? 'White' : 'Black'}, pieces on your side</p>}
          <div className="kce-clocks">
            <span className={turnOf(game) === (orientation === 'white' ? 'b' : 'w') ? 'on' : ''}>
              {orientation === 'white' ? 'Black' : 'White'} {fmtClock(orientation === 'white' ? clocks.b : clocks.w)}
            </span>
            <span className={turnOf(game) === (orientation === 'white' ? 'w' : 'b') ? 'on' : ''}>
              {orientation === 'white' ? 'White' : 'Black'} {fmtClock(orientation === 'white' ? clocks.w : clocks.b)}
            </span>
          </div>
          <div className="chess-board-frame">
          <Chessboard
            options={{
              id: `kce-${orientation}`,
              position: game.fen(),
              boardOrientation: orientation,
              allowDragging: canMove,
              canDragPiece,
              showNotation: true,
              animationDurationInMs: 160,
              pieces: CHESS_PIECES,
              lightSquareStyle: { backgroundColor: LIGHT },
              darkSquareStyle: { backgroundColor: DARK },
              squareStyles,
              boardStyle: { borderRadius: 6, overflow: 'hidden', width: '100%', height: '100%' },
              onPieceDrop,
              onSquareClick,
            }}
          />
          </div>
          <p className="kce-turn">{match ? turnLabel : 'Starting position'}</p>
        </section>

        <aside className="kce-side">
          {!potId && (
            <div className="kce-card">
              <p className="kce-label">Lock stake</p>
              <input value={stake} onChange={(e) => setStake(e.target.value)} inputMode="decimal" />
              <p className="kce-hint">≥ 1 KAS. Equal stakes. Fee 0. Opponent sits, colors are shown, then both lock into one covenant.</p>
              <button type="button" className="kce-btn" disabled={busy} onClick={create}>Open table, {stake || '1'} KAS</button>
            </div>
          )}

          {match && (
            <div className="kce-card">
              <p className="kce-label">Match</p>
              <dl className="kce-dl">
                <div><dt>Pot</dt><dd>{fmtKas((match.hostLocked && match.joinerLocked ? 2 : 1) * match.stakeSompi)} KAS</dd></div>
                <div><dt>Each stake</dt><dd>{match.stakeKas} KAS</dd></div>
                <div><dt>Fee</dt><dd>0</dd></div>
                <div><dt>Turn</dt><dd>{turnLabel}</dd></div>
                <div><dt>Clocks</dt><dd>10+5, {fmtClock(clocks.w)} / {fmtClock(clocks.b)}</dd></div>
                <div><dt>FEN</dt><dd className="mono">{game.fen()}</dd></div>
                <div><dt>Pot address</dt><dd className="mono">{match.p2sh || 'not locked'}</dd></div>
                <div><dt>White key</dt><dd className="mono">{match.p1 || '-'}</dd></div>
                <div><dt>Black key</dt><dd className="mono">{match.p2 || '-'}</dd></div>
                <div><dt>Settle branch</dt><dd>{terminal?.terminal ? (terminal.winner === WINNER_DRAW ? 'timeout' : 'winner') : 'live / timeout'}</dd></div>
              </dl>
              <ol className="kce-plies">
                {(match.log?.plies || []).map((p) => (
                  <li key={p.plyIndex}>{p.plyIndex + 1}. {p.uci}</li>
                ))}
              </ol>
              {match.status === 'seeking' && me && !same(match.host, me) && (
                <button type="button" className="kce-btn" disabled={busy} onClick={join}>Sit at {match.stakeKas} KAS</button>
              )}
              <button type="button" className="kce-btn ghost" onClick={copyLink}>Copy share link</button>
              {match.status === 'seated' && myColor && (
                <>
                  <p className="kce-hint">You play {myColor === 'w' ? 'White' : 'Black'}. Host locks the covenant; joiner sends the same stake to that address. Then both Ready.</p>
                  <button
                    type="button"
                    className="kce-btn"
                    disabled={busy || (same(match.host, me) ? match.hostLocked : match.joinerLocked) || (!same(match.host, me) && !match.p2sh)}
                    onClick={lockOnChain}
                  >
                    {same(match.host, me)
                      ? (match.hostLocked ? 'Host amount locked' : `Send ${match.stakeKas} KAS into this covenant`)
                      : (match.joinerLocked ? 'Matching amount sent' : (match.p2sh ? `Send ${match.stakeKas} KAS to this address` : 'Waiting for host lock'))}
                  </button>
                  <button
                    type="button"
                    className="kce-btn"
                    disabled={busy || !match.hostLocked || !match.joinerLocked || !!(match.ready && match.ready[me])}
                    onClick={markReady}
                  >
                    {match.ready && match.ready[me] ? 'Waiting for the other Ready' : 'Ready'}
                  </button>
                </>
              )}
              {live && myColor && turnOf(game) === myColor && (
                <button type="button" className="kce-btn ghost" disabled={busy} onClick={onResign}>Resign</button>
              )}
              {live && myColor && isDrawPosition(game) && (
                <button type="button" className="kce-btn ghost" disabled={busy} onClick={onDraw}>Claim draw</button>
              )}
              {live && myColor && turnOf(game) !== myColor && clocks[turnOf(game)] <= 0 && (
                <button type="button" className="kce-btn" disabled={busy} onClick={onFlag}>Claim on time</button>
              )}
              {claim.visible && (
                <div className="kce-claim">
                  <p className="kce-label">Claim</p>
                  <p>Who is paid: {claim.paid}</p>
                  <p>Amount: {fmtKas(claim.amountSompi)} KAS</p>
                  <p>Fee output: 0</p>
                  <p>Loser signature: not required.</p>
                  <button type="button" className="kce-btn" onClick={onClaim} disabled={busy || claim.isDraw}>
                    {claim.isDraw ? 'Draw: refund via timeout' : 'Claim'}
                  </button>
                  {claimMsg && <p className="kce-err">{claimMsg}</p>}
                </div>
              )}
              <button type="button" className="kce-btn ghost" onClick={() => setParams({}, { replace: true })}>New match</button>
            </div>
          )}

          <div className="kce-card honesty">
            <p className="kce-label">Honesty</p>
            <p>Residual trust is the rules guest (the same FIDE engine as this board), not an operator. No referee secret. No server co-sign. No 2-of-2 on the win path.</p>
            <p>Toccata Groth16 (tag 0x20) is specified: public inputs bind pot id, both keys, stake, and winner. This session has no verifying key that constrains those inputs, so Claim stays unsigned. Timeout is a CSV 50/50 to the baked seats.</p>
            <p>The chain, not this page, is the escrow, once a real proof verifies.</p>
          </div>
        </aside>
      </div>

      {promo && (
        <div className="kce-modal">
          <div className="kce-card">
            <p className="kce-label">Promote</p>
            <div className="kce-promo">
              {['q', 'r', 'b', 'n'].map((t) => (
                <button key={t} type="button" onClick={() => tryMove(promo.from, promo.to, t)}>
                  {{ q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' }[t]}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const CSS = `
.kce{min-height:100vh;background:#0b0d10;color:#eef2f4;padding:24px 18px 80px;font-family:ui-sans-serif,system-ui,sans-serif}
.kce-top{display:flex;justify-content:space-between;gap:16px;align-items:flex-start;max-width:1180px;margin:0 auto 18px}
.kce h1{font-size:clamp(28px,4vw,44px);letter-spacing:-.04em;margin:4px 0;font-weight:900}
.kce-kicker{font-size:10px;letter-spacing:.18em;text-transform:uppercase;color:#49EACB;font-weight:800}
.kce-sub{color:#e8eef3;margin:0}
.kce-badge{max-width:1180px;margin:0 auto 22px;border:1px solid rgba(251,191,36,.35);background:rgba(251,191,36,.08);color:#fbbf24;border-radius:14px;padding:10px 14px;font-size:13px;font-weight:700}
.kce-grid{max-width:1180px;margin:0 auto;display:grid;gap:22px;grid-template-columns:minmax(280px,560px) minmax(0,1fr);align-items:start}
.kce-board{background:#262421;border:1px solid rgba(255,255,255,.08);border-radius:22px;padding:14px}
.kce-you,.kce-turn{text-align:center;font-weight:800}
.kce-clocks{display:flex;justify-content:space-between;color:#f4f6f5;font-variant-numeric:tabular-nums;padding:4px 2px 10px;font-size:14px}
.kce-clocks .on{color:#49EACB;font-weight:800}
.kce-side{display:flex;flex-direction:column;gap:14px}
.kce-card{background:#101218;border:1px solid rgba(255,255,255,.08);border-radius:18px;padding:16px}
.kce-label{font-size:10px;letter-spacing:.16em;text-transform:uppercase;color:#49EACB;font-weight:800;margin:0 0 8px}
.kce-card input{width:100%;border-radius:12px;background:#0008;border:1px solid rgba(255,255,255,.1);color:#fff;padding:10px 12px}
.kce-hint{color:#e8eef3;font-size:12px;line-height:1.45}
.kce-btn{width:100%;min-height:48px;border:0;border-radius:14px;background:#49EACB;color:#04140f;font-weight:800;margin-top:8px;cursor:pointer}
.kce-btn:disabled{opacity:.45;cursor:not-allowed}
.kce-btn.ghost{background:transparent;border:1px solid rgba(255,255,255,.16);color:#eef2f4}
.kce-dl{display:grid;gap:6px;margin:0;font-size:12px}
.kce-dl div{display:grid;grid-template-columns:92px 1fr;gap:8px}
.kce-dl dt{color:#e8eef3}
.kce-dl dd{margin:0;word-break:break-all}
.mono{font-family:ui-monospace,monospace;font-size:11px}
.kce-plies{max-height:140px;overflow:auto;font-family:ui-monospace,monospace;font-size:12px;color:#f4f6f5}
.kce-claim{margin-top:12px;padding-top:12px;border-top:1px solid rgba(255,255,255,.08);font-size:13px}
.kce-err{color:#fb7185}
.honesty p{color:#f3f6f8;font-size:12.5px;line-height:1.5}
.kce-modal{position:fixed;inset:0;background:#0009;display:flex;align-items:center;justify-content:center;padding:16px}
.kce-promo{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.kce-promo button{min-height:48px;border-radius:12px;border:0;background:#eeeed2;color:#111;font-weight:800}
@media (max-width:900px){.kce-grid{grid-template-columns:1fr}.kce-top{flex-direction:column}}
`;
