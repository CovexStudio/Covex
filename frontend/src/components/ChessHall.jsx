import { hostedWalletUsesFullTab } from '../wallet/hosted/hostedProvider.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChessHallContext, useChessHall } from './chessHallContext.js';
export { useChessHall };
import { Link, useSearchParams } from 'react-router-dom';
import { Chess as ChessJs } from 'chess.js';
import { Chessboard } from 'react-chessboard';
import { useWallet } from '../components/WalletContext';
import { toast } from '../components/ToastContext';
import { Button } from '../components/ui/Button';
import { apiUrl } from '../lib/apiBase';
import { fundingKeyXonly } from '../lib/redeemer/intendedDeployRedeem';
import { fetchChessLobby, fetchChessTable, postChessTable } from '../lib/chessEvent/tableSync';
import { siteUrl } from '../lib/siteOrigin.js';
import EventChrome from '../components/EventChrome.jsx';
import { payerFromClick } from '../lib/walletClick.js';
import { fetchAddressTransactions, fetchAddressUtxos as confirmedUtxos } from '../lib/kaspaPublicApi.js';
const fetchAddressUtxos = (address, network, signal, options) =>
  confirmedUtxos(address, network, signal, { ...options, includePending: true });
import { fetchChessOrigin, walkChessMatch } from '../lib/chessLiveWalk.js';
import { broadcastTransaction } from '../wallet/core/broadcast.js';
import { hexToBytes, bytesToHex } from '../lib/redeemer/covenantRedeemer.js';
import { CHESS_FEE_KEY } from '../lib/chessMachine.js';
import { CHESS_FENCE_NOTE, UNSAFE_CHESS_FENCED } from '../lib/chessFence.js';
import {
  START_FEN, CLOCK_DAA, DAA_PER_SEC, FEE_BPS,
  decodeState, pgnFromMoves, feeSompi, winnerSompi,
  clocksAfterMove, waitingKey, positionOutcome, colorCommit,
} from '../lib/chessPacked.js';
import { chessComPieceAlt, chessComPiecePath } from '../lib/chessComPieces.js';
import {
  planFundSeeking, planJoin, planReveal, planMove, planResignHop, planPayout,
  walletTxJson, signaturesFromWallet, restTransaction,
  decodeChessRedeem, rowAfterSignedPly,
} from '../lib/chessPageSpend.js';
import { OPENING_E4_LINE, OPENING_E4_NEXT_LOCK } from '../lib/chessOpeningHop.js';
import {
  MACHINE_TIMEOUT_ACCEPTED, MACHINE_RESIGN_ACCEPTED, MACHINE_DRAW_ACCEPTED,
} from '../lib/chessWitness.js';

function exactStake(text, multiplier = 1n) {
  const match = /^(\d{1,11})(?:\.(\d{1,8}))?$/.exec(String(text));
  if (!match) throw new Error('The table amount is invalid.');
  return (BigInt(match[1]) * 100000000n + BigInt((match[2] || '').padEnd(8, '0'))) * multiplier;
}

const MIN_STAKE = 1;
const CLOCK_MIN_DAA = 600;
const CLOCK_MAX_DAA = 8_640_000;
const STAKE_CHIPS = ['1', '2', '5', '10'];
const MINUTE_CHIPS = ['5', '10', '30', '60'];
const DAA_CHIPS = ['3000', '6000', '18000', '36000'];
const SECRET_KEY = (tx) => `cvx-chess-color:${tx}`;

function minutesToDaa(min) {
  const n = Number(min);
  if (!Number.isFinite(n) || n <= 0) return CLOCK_DAA;
  return Math.max(CLOCK_MIN_DAA, Math.min(CLOCK_MAX_DAA, Math.round(n * 60 * DAA_PER_SEC)));
}
function daaToMinutes(daa) {
  const n = Number(daa);
  if (!Number.isFinite(n) || n <= 0) return 30;
  return Math.max(1, Math.round(n / (60 * DAA_PER_SEC)));
}
function clampClockDaa(daa) {
  const n = Math.floor(Number(daa));
  if (!Number.isFinite(n) || n < CLOCK_MIN_DAA) return CLOCK_DAA;
  return Math.min(n, CLOCK_MAX_DAA);
}

function random32() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytes;
}

function colorSeats(host, joiner, bit) {
  return Number(bit) === 0
    ? { white: normAddr(host), black: normAddr(joiner) }
    : { white: normAddr(joiner), black: normAddr(host) };
}
const LIGHT = '#ebecd0';
const DARK = '#739552';
const LAST = 'rgba(255, 255, 51, 0.55)';
const BOARD_STYLE = {
  borderRadius: 4,
  overflow: 'hidden',
  width: '100%',
  height: '100%',
  display: 'grid',
  gridTemplateColumns: 'repeat(8, minmax(0, 1fr))',
  gridTemplateRows: 'repeat(8, minmax(0, 1fr))',
  aspectRatio: '1 / 1',
};
const LS_KEY = 'cvx-chess-matches-v2';
const PIECE_KEYS = ['wP', 'wN', 'wB', 'wR', 'wQ', 'wK', 'bP', 'bN', 'bB', 'bR', 'bQ', 'bK'];
if (typeof Image !== 'undefined') {
  PIECE_KEYS.forEach((key) => {
    const img = new Image();
    img.src = chessComPiecePath(key);
  });
}
const CHESS_PIECES = Object.fromEntries(PIECE_KEYS.map((key) => [
  key,
  (props) => (
    <img
      src={chessComPiecePath(key)}
      alt={chessComPieceAlt(key)}
      draggable={false}
      style={{ width: '94%', height: '94%', objectFit: 'contain', display: 'block', pointerEvents: 'none', ...(props && props.svgStyle) }}
    />
  ),
]));

function loadMatches() {
  try { return JSON.parse(localStorage.getItem(LS_KEY) || '[]'); } catch { return []; }
}
function saveMatches(list) {
  localStorage.setItem(LS_KEY, JSON.stringify(list));
}
function kas(n) {
  return `${Number(n || 0)} KAS`;
}
function normAddr(a) {
  return String(a || '').trim().toLowerCase();
}
function sameAddr(a, b) {
  return !!a && !!b && normAddr(a) === normAddr(b);
}
function seatColors(host, joiner) {
  return { white: normAddr(host), black: normAddr(joiner) };
}
function clockLabel(leftDaa) {
  const sec = Math.max(0, Math.floor(Number(leftDaa || 0) / DAA_PER_SEC));
  const m = Math.floor(sec / 60);
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

export function ChessHallProvider({ children, tableId = '' }) {
  const {
    address, connect, prepareWalletWindow, signTransactionInputs,
    canSignCovenant, covenantSignReason, signalWalletBusy, clearWalletBusy,
  } = useWallet();
  const me = normAddr(address);
  const [params, setParams] = useSearchParams();
  const [daa, setDaa] = useState(null);
  const [stake, setStake] = useState(() => {
    const q = new URLSearchParams(window.location.search).get('stake');
    return q && Number(q) > 0 ? String(q) : '1';
  });
  const [clockMin, setClockMin] = useState(() => {
    const q = new URLSearchParams(window.location.search).get('clock');
    return q && Number(q) > 0 ? String(q) : '30';
  });
  const [clockMode, setClockMode] = useState(() => (
    new URLSearchParams(window.location.search).get('daa') ? 'daa' : 'min'
  ));
  const [clockDaaRaw, setClockDaaRaw] = useState(() => {
    const q = new URLSearchParams(window.location.search).get('daa');
    return q && Number(q) > 0 ? String(q) : String(CLOCK_DAA);
  });
  const clockDaa = clockMode === 'daa' ? clampClockDaa(clockDaaRaw) : minutesToDaa(clockMin);
  const clockMinutes = daaToMinutes(clockDaa);
  const [busy, setBusy] = useState(false);
  const [nextLock, setNextLock] = useState('');
  const [matches, setMatches] = useState(loadMatches);
  const [selected, setSelected] = useState(null);
  const [promo, setPromo] = useState(null);
  const pinned = !!tableId;
  const hostTx = pinned ? String(tableId).split(':')[0].toLowerCase() : (params.get('m') || '');
  const match = hostTx ? (matches.find((m) => m.hostTx === hostTx) || null) : null;

  const game = useMemo(() => {
    try { return new ChessJs(match?.fen || START_FEN); } catch { return new ChessJs(); }
  }, [match?.fen]);

  const myColor = me && match?.white && sameAddr(match.white, me)
    ? 'w'
    : me && match?.black && sameAddr(match.black, me)
      ? 'b'
      : null;
  const orientation = myColor === 'b' ? 'black' : 'white';
  const isHost = !!(match && me && (sameAddr(match.owner, me) || sameAddr(match.host, me)));
  const canMove = !!match && match.status === 'live' && !!myColor && !game.isGameOver() && game.turn() === myColor;

  const last = match?.moves?.length ? match.moves[match.moves.length - 1] : null;
  const legalMoves = useMemo(() => {
    if (!selected) return [];
    return game.moves({ square: selected, verbose: true });
  }, [game, selected]);
  const legalTargets = useMemo(() => legalMoves.map((m) => m.to), [legalMoves]);
  const squareStyles = useMemo(() => {
    const styles = {};
    if (last?.from) styles[last.from] = { backgroundColor: LAST };
    if (last?.to) styles[last.to] = { backgroundColor: LAST };
    if (selected) styles[selected] = { backgroundColor: 'rgba(255,255,51,0.65)' };
    legalMoves.forEach((mv) => {
      if (mv.captured) {
        styles[mv.to] = {
          background: 'radial-gradient(circle, transparent 62%, rgba(0,0,0,0.22) 63%)',
          boxShadow: 'inset 0 0 0 3px rgba(0,0,0,0.18)',
        };
      } else {
        styles[mv.to] = { background: 'radial-gradient(circle at center, rgba(0,0,0,0.22) 19%, transparent 20%)' };
      }
    });
    return styles;
  }, [last, selected, legalMoves]);
  const [lobby, setLobby] = useState([]);

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const d = await fetch(apiUrl('/status')).then((r) => r.json());
        const n = Number(d?.node_sync?.mainnet?.tip_daa);
        if (!stop && Number.isFinite(n) && n > 0) setDaa(n);
      } catch { /* keep */ }
    };
    tick();
    const id = setInterval(tick, 4000);
    return () => { stop = true; clearInterval(id); };
  }, []);

  const upsert = (row) => {
    if (!row?.hostTx) return;
    setMatches((prev) => {
      const next = [row, ...prev.filter((m) => m.hostTx !== row.hostTx)];
      saveMatches(next);
      return next;
    });
  };

  const publishTable = async (row) => {
    try {
      const saved = await postChessTable(row);
      if (saved) upsert(saved);
      return true;
    } catch (e) {
      toast.error(e.message || 'Could not sync the table.');
      return false;
    }
  };

  useEffect(() => {
    if (!hostTx) return undefined;
    let stop = false;
    const pull = async () => {
      try {
        let remote = null;
        try { remote = await fetchChessTable(hostTx); } catch { remote = null; }
        const keepSignedPly = (row) => {
          setMatches((prev) => {
            const current = prev.find((item) => item.hostTx === row.hostTx);
            if (current?.localPly) return prev;
            const next = [row, ...prev.filter((item) => item.hostTx !== row.hostTx)];
            saveMatches(next);
            return next;
          });
        };
        if (pinned) {
          const origin = await fetchChessOrigin(hostTx);
          if (stop) return;
          if (origin?.originRedeemHex) {
            const walked = await walkChessMatch({
              ...origin,
              fetchUtxos: (addr) => fetchAddressUtxos(addr, 'mainnet'),
              fetchTxs: (addr) => fetchAddressTransactions(addr, 'mainnet'),
            });
            if (stop) return;
            if (walked?.hostTx) {
              keepSignedPly({
                ...walked,
                host: walked.host || remote?.host || walked.owner,
                owner: walked.owner || remote?.owner || walked.host,
                hostXonly: walked.hostXonly || remote?.hostXonly,
                joiner: walked.joiner || remote?.joiner || null,
                joinerXonly: walked.joinerXonly || remote?.joinerXonly || null,
                clockDaa: remote?.clockDaa || walked.clockDaa,
                moves: Array.isArray(remote?.moves) && remote.moves.length ? remote.moves : walked.moves,
              });
              return;
            }
          }
        }
        if (stop || !remote) return;
        keepSignedPly(remote);
      } catch { /* retry */ }
    };
    pull();
    const id = setInterval(pull, 4000);
    return () => { stop = true; clearInterval(id); };
  }, [hostTx, pinned]);

  useEffect(() => {
    if (hostTx) return undefined;
    let stop = false;
    const pull = async () => {
      try {
        const remote = await fetchChessLobby();
        if (stop) return;
        const local = loadMatches().filter((row) => row.status === 'seeking' && row.hostTx);
        const seen = new Set();
        const merged = [];
        for (const row of [...remote, ...local]) {
          const id = String(row.hostTx || '').toLowerCase();
          if (!id || seen.has(id)) continue;
          seen.add(id);
          merged.push(row);
        }
        setLobby(merged);
      } catch {
        if (!stop) setLobby(loadMatches().filter((row) => row.status === 'seeking' && row.hostTx));
      }
    };
    pull();
    const id = setInterval(pull, 15000);
    return () => { stop = true; clearInterval(id); };
  }, [hostTx]);

  async function submitPlan(plan, payerAddr) {
    const indexes = [...new Set([
      ...(plan.buyerIndexes || []),
      ...(plan.p2shCheckSigIndex == null ? [] : [plan.p2shCheckSigIndex]),
    ])];
    const signed = await signTransactionInputs(walletTxJson(plan), indexes);
    const signatures = signaturesFromWallet(signed, plan);
    return broadcastTransaction(restTransaction(plan, signatures), { accountAddress: indexes.length ? payerAddr : undefined });
  }

  async function payer(action) {
    if (!hostedWalletUsesFullTab(globalThis.window) && typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
      toast.error('Allow pop-ups for covex.studio, then press the button again.');
      return;
    }
    return payerFromClick({
      address,
      canSignCovenant,
      covenantSignReason,
      signalWalletBusy,
      clearWalletBusy,
      connect,
      action,
    });
  }

  const create = async () => {
    if (busy) return;
    // no new deposit into the ply machine (lib/chessFence.js).
    if (UNSAFE_CHESS_FENCED) { toast.error(CHESS_FENCE_NOTE); return; }
    let stakeSompi;
    try { stakeSompi = exactStake(stake); if (exactStake(Number(stake)) !== stakeSompi) throw new Error('Enter an exact amount.'); }
    catch (e) { toast.error(e.message); return; }
    const n = Number(stake);
    if (stakeSompi > 2870000000000000000n) {
      toast.error('Choose an amount the table can represent exactly.'); return;
    }
    if (!Number.isFinite(n) || n < MIN_STAKE) { toast.error(`Amount at least ${MIN_STAKE} KAS.`); return; }
    setBusy(true);
    try {
      const payerAddr = await payer('open a table');
      const utxos = await fetchAddressUtxos(payerAddr, 'mainnet');
      const now = daa || 0;
      const whiteKey = hexToBytes(fundingKeyXonly(payerAddr));
      const secret = random32();
      const plan = planFundSeeking({
        utxos,
        fromAddress: payerAddr,
        whiteKey,
        feeKey: CHESS_FEE_KEY,
        stakeSompi,
        nowDaa: now,
        colorCommit: colorCommit(secret),
        clockDaa,
      });
      toast.info('Approve the open-table spend in your wallet.');
      const id = await submitPlan(plan, payerAddr);
      try { localStorage.setItem(SECRET_KEY(id), bytesToHex(secret)); } catch { /* persist locally */ }
      const row = {
        hostTx: id,
        hostP2sh: plan.address,
        redeemHex: bytesToHex(plan.redeem),
        scriptHex: plan.scriptHex,
        redeemKind: 'chess_clock',
        stakeKas: n,
        clockDaa,
        host: normAddr(payerAddr),
        owner: normAddr(payerAddr),
        hostXonly: fundingKeyXonly(payerAddr),
        white: null,
        black: null,
        joiner: null,
        fen: START_FEN,
        turn: 'w',
        moves: [],
        status: 'seeking',
        feeBps: FEE_BPS,
        deployTx: id,
        stateHex: bytesToHex(plan.state),
      };
      upsert(row);
      setParams(
        clockMode === 'daa'
          ? { m: id, stake: String(n), daa: String(clockDaa) }
          : { m: id, stake: String(n), clock: String(clockMinutes) },
        { replace: true },
      );
      await publishTable(row);
      toast.success(`Table locked ${kas(n)}. Share the link.`);
    } catch (e) {
      if (typeof clearWalletBusy === 'function') clearWalletBusy();
      toast.error(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const join = async () => {
    if (!match || busy) return;
    if (UNSAFE_CHESS_FENCED) { toast.error(CHESS_FENCE_NOTE); return; }
    setBusy(true);
    try {
      const payerAddr = await payer('sit at this table');
      if (!payerAddr) return;
      if (sameAddr(payerAddr, match.host) || sameAddr(payerAddr, match.owner)) {
        toast.info('This table is already waiting on your side. Share the invite.');
        await copyTable();
        return;
      }
      const utxos = await fetchAddressUtxos(payerAddr, 'mainnet');
      const coin = {
        txid: match.deployTx,
        index: 0,
        amount: exactStake(match.stakeKas),
        scriptHex: match.scriptHex,
      };
      const blackKey = hexToBytes(fundingKeyXonly(payerAddr));
      const nonce = random32();
      const plan = planJoin({
        utxos,
        fromAddress: payerAddr,
        covenant: coin,
        redeemHex: match.redeemHex,
        blackKey,
        nonce,
        nowDaa: daa || 0,
      });
      toast.info('Approve the matching lock in your wallet.');
      const id = await submitPlan(plan, payerAddr);
      const row = {
        ...match,
        white: null,
        black: null,
        joiner: normAddr(payerAddr),
        joinerXonly: fundingKeyXonly(payerAddr),
        joinerFunded: true,
        redeemHex: bytesToHex(plan.redeem),
        scriptHex: plan.scriptHex,
        hostP2sh: plan.address,
        deployTx: id,
        status: 'color',
        stateHex: bytesToHex(plan.state),
        deadlineDaa: (daa || 0) + CLOCK_DAA,
      };
      upsert(row);
      await publishTable(row);
      toast.success('Seat locked. The host reveals who sits White.');
    } catch (e) {
      if (typeof clearWalletBusy === 'function') clearWalletBusy();
      toast.error(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const reveal = async () => {
    if (!match || busy) return;
    const secretHex = (() => { try { return localStorage.getItem(SECRET_KEY(match.hostTx)); } catch { return ''; } })();
    if (!secretHex) { toast.error('This device does not hold the color secret.'); return; }
    setBusy(true);
    try {
      const payerAddr = await payer('reveal colors');
      const utxos = await fetchAddressUtxos(payerAddr, 'mainnet');
      const coin = {
        txid: match.deployTx,
        index: 0,
        amount: exactStake(match.stakeKas, 2n),
        scriptHex: match.scriptHex,
      };
      const plan = planReveal({
        utxos,
        fromAddress: payerAddr,
        covenant: coin,
        redeemHex: match.redeemHex,
        secret: secretHex,
        nowDaa: daa || 0,
      });
      toast.info('Approve the color reveal in your wallet.');
      const id = await submitPlan(plan, payerAddr);
      const seats = colorSeats(match.host || match.owner, match.joiner, plan.bit);
      const row = {
        ...match,
        ...seats,
        redeemHex: bytesToHex(plan.redeem),
        scriptHex: plan.scriptHex,
        hostP2sh: plan.address,
        deployTx: id,
        status: 'live',
        stateHex: bytesToHex(plan.state),
        colorBit: plan.bit,
      };
      upsert(row);
      await publishTable(row);
      toast.success(`You play ${seats.white === normAddr(payerAddr) ? 'White' : 'Black'}.`);
    } catch (e) {
      if (typeof clearWalletBusy === 'function') clearWalletBusy();
      toast.error(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const sendMove = async (from, to, promotion) => {
    if (!canMove || !match || busy) return false;
    try {
      const preview = new ChessJs(match.fen || START_FEN);
      if (!preview.move({ from, to, promotion: promotion || 'q' })) return false;
    } catch { return false; }
    setSelected(null);
    setPromo(null);
    setBusy(true);
    try {
      const payerAddr = await payer('sign this ply');
      const utxos = await fetchAddressUtxos(payerAddr, 'mainnet');
      const coin = {
        txid: match.deployTx,
        index: 0,
        amount: exactStake(match.stakeKas, 2n),
        scriptHex: match.scriptHex,
      };
      const plan = planMove({
        utxos,
        fromAddress: payerAddr,
        covenant: coin,
        redeemHex: match.redeemHex,
        uci: `${from}${to}${promotion || ''}`,
        nowDaa: daa || 0,
      });
      setNextLock(plan.address);
      toast.info('Approve the signature in your wallet.');
      const indexes = [...new Set([
        ...(plan.buyerIndexes || []),
        ...(plan.p2shCheckSigIndex == null ? [] : [plan.p2shCheckSigIndex]),
      ])];
      const signed = await signTransactionInputs(walletTxJson(plan), indexes);
      const signatures = signaturesFromWallet(signed, plan);
      if (!signatures.length) throw new Error('The wallet did not return a signature.');
      const row = rowAfterSignedPly(match, plan, { from, to, promotion: promotion || '' });
      upsert(row);
      setNextLock(row.nextLock);
      toast.success(`Next lock ${plan.address}. The hop is not on Kaspa.`);
      return true;
    } catch (e) {
      if (typeof clearWalletBusy === 'function') clearWalletBusy();
      toast.error(e.message || String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const tryMove = (from, to, promotion) => {
    if (!canMove || busy || !game.moves({ square: from, verbose: true }).some(move => move.to === to)) return false;
    const piece = game.get(from);
    if (!piece || piece.color !== myColor) return false;
    if (piece.type === 'p' && ((to[1] === '8' && piece.color === 'w') || (to[1] === '1' && piece.color === 'b')) && !promotion) {
      setPromo({ from, to });
      return false;
    }
    void sendMove(from, to, promotion || '');
    return true;
  };

  const resignSeat = async () => {
    toast.info('Resign stays off. The compiled resign entry is a different script from this table.');
  };

  const payout = async (kind) => {
    if (!match || busy) return;
    setBusy(true);
    try {
      const payerAddr = await payer(kind);
      const utxos = await fetchAddressUtxos(payerAddr, 'mainnet');
      const state = match.stateHex ? decodeState(hexToBytes(match.stateHex)) : decodeChessRedeem(hexToBytes(match.redeemHex)).state;
      const winnerKey = kind === 'resign'
        ? (myColor === 'w' ? state.blackKey : state.whiteKey)
        : waitingKey(state);
      const coin = {
        txid: match.deployTx,
        index: 0,
        amount: exactStake(match.stakeKas, match.status === 'seeking' ? 1n : 2n),
        scriptHex: match.scriptHex,
      };
      const plan = planPayout({
        utxos,
        fromAddress: payerAddr,
        covenant: coin,
        redeemHex: match.redeemHex,
        kind,
        nowDaa: daa || 0,
        winnerKey,
      });
      toast.info('Approve the release in your wallet.');
      const id = await submitPlan(plan, payerAddr);
      const row = {
        ...match,
        settled: true,
        lastPayoutTx: id,
        status: kind === 'draw' ? 'draw' : (kind === 'refund' ? 'seeking' : (keyIsWhite(winnerKey, state) ? 'white_win' : 'black_win')),
      };
      upsert(row);
      await publishTable(row);
      try {
        const cur = JSON.parse(localStorage.getItem('cvx-chess-stats-v1') || '{}');
        localStorage.setItem('cvx-chess-stats-v1', JSON.stringify({ played: Number(cur.played || 0) + 1 }));
      } catch { /* device-local hall stats */ }
      toast.success('Release submitted. Check the transaction for confirmation.');
    } catch (e) {
      if (typeof clearWalletBusy === 'function') clearWalletBusy();
      toast.error(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  function keyIsWhite(key, state) {
    return bytesToHex(key) === bytesToHex(state.whiteKey);
  }

  const copyTable = async () => {
    const url = pinned
      ? siteUrl(`/covenant/${encodeURIComponent(match.hostTx)}`)
      : siteUrl(`/chess?m=${match.hostTx}`);
    try { await navigator.clipboard.writeText(url); toast.success('Table link copied.'); } catch { toast.info(url); }
  };

  const exportPgn = async () => {
    const pgn = pgnFromMoves(match?.moves || []);
    try { await navigator.clipboard.writeText(pgn || START_FEN); toast.success('PGN copied.'); } catch { toast.info(pgn); }
  };

  const onPieceDrop = ({ sourceSquare, targetSquare }) => {
    if (!targetSquare) return false;
    return tryMove(sourceSquare, targetSquare);
  };
  const onSquareClick = ({ square }) => {
    if (!canMove) return;
    if (selected && legalTargets.includes(square)) { tryMove(selected, square); return; }
    const piece = game.get(square);
    if (piece && piece.color === myColor) setSelected(square);
    else setSelected(null);
  };
  const canDragPiece = ({ piece }) => canMove && piece?.pieceType?.[0] === myColor;

  const lockedTotal = match && match.joinerFunded ? match.stakeKas * 2 : (match ? match.stakeKas : 0);
  const seatKas = Number(match?.stakeKas || stake || MIN_STAKE) || MIN_STAKE;
  let seatSompi = 0n;
  try { seatSompi = exactStake(match?.stakeKas || stake || MIN_STAKE); } catch { /* incomplete amount */ }
  const feeKas = Number(feeSompi(seatSompi)) / 1e8;
  const winKas = Number(winnerSompi(seatSompi)) / 1e8;
  const state = match?.stateHex ? decodeState(hexToBytes(match.stateHex)) : null;
  const ticking = state && daa != null ? clocksAfterMove(state, daa) : null;
  const whiteLeft = ticking ? ticking.whiteLeft : (state ? state.whiteLeft : CLOCK_DAA);
  const blackLeft = ticking ? ticking.blackLeft : (state ? state.blackLeft : CLOCK_DAA);
  const canTimeout = match?.status === 'live' && daa != null && state
    && (state.turn === 'w' ? daa >= Number(state.lastDaa) + state.whiteLeft : daa >= Number(state.lastDaa) + state.blackLeft);
  const outcome = state ? positionOutcome(state) : { kind: 'play' };
  const canClaimWin = match?.status === 'live' && (game.isCheckmate() || outcome.kind === 'mate');
  const canClaimDraw = match?.status === 'live' && myColor && (game.isDraw() || outcome.kind === 'draw');

  const value = {
    MIN_STAKE, CLOCK_DAA, LIGHT, DARK, CHESS_PIECES,
    me, hostTx, match, game, myColor, orientation, isHost, canMove,
    selected, setSelected, promo, setPromo, lobby, stake, setStake, clockMin, setClockMin, clockMode, setClockMode, clockDaaRaw, setClockDaaRaw, clockDaa, clockMinutes, busy, daa,
    legalMoves, legalTargets, squareStyles, last,
    lockedTotal, seatKas, feeKas, winKas, whiteLeft, blackLeft,
    canTimeout, canClaimWin, canClaimDraw, outcome, nextLock,
    create, join, reveal, sendMove, tryMove, resignSeat, payout, copyTable, exportPgn,
    onPieceDrop, onSquareClick, canDragPiece, setParams, clockLabel, kas, pinned,
  };

  return (
    <ChessHallContext.Provider value={value}>
      {children}
      <ChessHallPromo />
    </ChessHallContext.Provider>
  );
}

export function ChessHallChrome() {
  const hall = useChessHall();
  const covenant = useMemo(() => {
    if (!hall) return null;
    return {
      name: 'Kaspa Chess',
      network: 'mainnet',
      tx_id: hall.match?.deployTx || '',
      address: hall.match?.hostP2sh || '',
      redeem_kind: 'chess_clock',
      redeem_script_hex: hall.match?.redeemHex || '',
      current_balance_kas: hall.lockedTotal,
      description: 'Two equal sides. You pick the amount and the clock in minutes or DAA. The script pays the side that wins under the rules. 2% fee. Play again on a new lock.',
    };
  }, [hall?.match?.deployTx, hall?.match?.hostP2sh, hall?.match?.redeemHex, hall?.lockedTotal]);
  if (!covenant) return null;
  return <EventChrome covenant={covenant} />;
}

function ChessClock({ name, you, time, active, low }) {
  return (
    <div className={`cvx-chess-clock ${active ? 'is-active' : ''} ${low ? 'is-low' : ''}`}>
      <span className="cvx-chess-seat">
        <span className="cvx-chess-seat-dot" aria-hidden="true" />
        <span>{name}{you ? ', you' : ''}</span>
      </span>
      <span className="cvx-chess-time">{time}</span>
    </div>
  );
}

export function ChessHallBoard() {
  const hall = useChessHall();
  const hallRef = useRef(hall);
  hallRef.current = hall;
  const onPieceDrop = useCallback(({ sourceSquare, targetSquare }) => {
    if (!targetSquare) return false;
    return hallRef.current.tryMove(sourceSquare, targetSquare);
  }, []);
  const onSquareClick = useCallback(({ square }) => {
    const h = hallRef.current;
    if (!h?.canMove) return;
    if (h.selected && h.legalTargets.includes(square)) {
      h.tryMove(h.selected, square);
      return;
    }
    const piece = h.game.get(square);
    if (piece && piece.color === h.myColor) h.setSelected(square);
    else h.setSelected(null);
  }, []);
  const canDragPiece = useCallback(({ piece }) => {
    const h = hallRef.current;
    return !!h?.canMove && piece?.pieceType?.[0] === h.myColor;
  }, []);
  const fen = hall?.game?.fen() || START_FEN;
  const options = useMemo(() => ({
    id: `kaspa-chess-${hall?.orientation || 'white'}`,
    position: fen,
    boardOrientation: hall?.orientation || 'white',
    allowDragging: !!(hall?.canMove && !hall?.busy),
    canDragPiece,
    showNotation: true,
    animationDurationInMs: 180,
    pieces: CHESS_PIECES,
    lightSquareStyle: { backgroundColor: LIGHT },
    darkSquareStyle: { backgroundColor: DARK },
    squareStyle: { aspectRatio: '1 / 1', minWidth: 0, minHeight: 0, overflow: 'hidden' },
    squareStyles: hall?.squareStyles || {},
    boardStyle: BOARD_STYLE,
    onPieceDrop,
    onSquareClick,
    squareRenderer: ({ square, children }) => (
      <div style={{ width: '100%', height: '100%' }} aria-label={`Square ${square}`}>
        {children}
      </div>
    ),
  }), [fen, hall?.orientation, hall?.canMove, hall?.busy, hall?.squareStyles, canDragPiece, onPieceDrop, onSquareClick]);
  if (!hall) return null;
  const {
    myColor, orientation, match, game, whiteLeft, blackLeft, clockLabel, kas,
    join, isHost, busy, clockDaa,
  } = hall;
  const topIsWhite = orientation !== 'white';
  const idleClock = Number(match?.clockDaa || clockDaa || CLOCK_DAA);
  const clockOrFull = (left) => (match?.status === 'live' ? left : idleClock);
  const topLeft = clockOrFull(topIsWhite ? whiteLeft : blackLeft);
  const botLeft = clockOrFull(topIsWhite ? blackLeft : whiteLeft);
  const turn = match?.status === 'live' ? game.turn() : '';
  const topActive = turn === (topIsWhite ? 'w' : 'b');
  const botActive = turn === (topIsWhite ? 'b' : 'w');
  const status = match?.status === 'seeking'
    ? 'Waiting for the second side'
    : match?.status === 'color'
      ? 'Colors pending reveal'
      : match?.status === 'live'
        ? (game.isCheckmate()
          ? `Checkmate, ${game.turn() === 'w' ? 'Black' : 'White'} wins`
          : game.isDraw()
            ? 'Draw'
            : `${game.turn() === 'w' ? 'White' : 'Black'} to move`)
        : 'Starting position';
  return (
    <div id="chess-board" className="cvx-chess-table" data-chess-board="live">
      <ChessClock
        name={topIsWhite ? 'White' : 'Black'}
        you={myColor === (topIsWhite ? 'w' : 'b')}
        time={clockLabel(topLeft)}
        active={topActive}
        low={Number(topLeft) > 0 && Number(topLeft) < 600}
      />
      <div className="cvx-chess-stage">
        <div className="chess-board-frame">
          <Chessboard options={options} />
        </div>
        {match?.status === 'seeking' ? (
          <div className="cvx-chess-veil">
            <p className="cvx-chess-veil-kicker">Open table</p>
            <p className="cvx-chess-veil-title">{isHost ? 'Waiting for the second lock' : 'Send the matching KAS'}</p>
            <p className="cvx-chess-veil-lead">{kas(match.stakeKas)} locked. The second side matches it.</p>
            {!isHost ? (
              <Button
                onClick={join}
                disabled={busy}
                data-chess-seat="open"
                variant="kaspa"
                className="mt-4 h-12 w-full max-w-xs font-semibold"
              >
                {busy ? 'Approve in your wallet' : `Send ${kas(match.stakeKas)}`}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      <ChessClock
        name={topIsWhite ? 'Black' : 'White'}
        you={myColor === (topIsWhite ? 'b' : 'w')}
        time={clockLabel(botLeft)}
        active={botActive}
        low={Number(botLeft) > 0 && Number(botLeft) < 600}
      />
      <p className="cvx-chess-status">{status}</p>
      <p className="text-sm leading-relaxed text-[#c8c8cc] break-all" data-chess-opening={OPENING_E4_NEXT_LOCK}>
        {OPENING_E4_LINE}
      </p>
      <p className="text-sm leading-relaxed text-[#c8c8cc] break-all" data-chess-next-address={hall.nextLock || hall.match?.nextLock || ''}>
        Next lock {hall.nextLock || hall.match?.nextLock || 'appears after a legal ply is signed'}.
      </p>
    </div>
  );
}

export function ChessHallLobby() {
  const hall = useChessHall();
  if (!hall) return null;
  const {
    daa, CLOCK_DAA, hostTx, match, me, isHost, busy, stake, setStake, clockMin, setClockMin,
    clockMode, setClockMode, clockDaaRaw, setClockDaaRaw, clockDaa, clockMinutes, lobby,
    create, join, reveal, payout, copyTable, kas, MIN_STAKE, winKas, feeKas,
    lockedTotal, setParams, pinned,
  } = hall;
  const pickMinutes = (m) => {
    setClockMode('min');
    setClockMin(m);
    setClockDaaRaw(String(minutesToDaa(m)));
  };
  const pickDaa = (n) => {
    setClockMode('daa');
    setClockDaaRaw(n);
    setClockMin(String(daaToMinutes(n)));
  };
  return (
        <div id="chess-tables" className="cvx-chess-side space-y-5">
          {!hostTx ? (
            <div className="space-y-3">
              <p className="text-lg font-semibold text-[#f7f8fa]">Open a table</p>
              <label className="block text-[11px] uppercase tracking-widest text-[#86868b]">Amount in KAS</label>
              <div className="flex flex-wrap gap-2">
                {STAKE_CHIPS.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setStake(n)}
                    className={`min-h-11 rounded-xl px-3 text-sm font-semibold ${String(stake) === n ? 'bg-[#49eacb] text-[#04120e]' : 'border border-white/10 text-[#f7f8fa]'}`}
                  >
                    {n} KAS
                  </button>
                ))}
              </div>
              <input
                value={stake}
                onChange={(e) => setStake(e.target.value)}
                inputMode="decimal"
                aria-label="Amount in KAS"
                className="h-11 w-full rounded-xl border border-white/10 bg-[#10131a] px-3 text-sm text-[#f7f8fa] outline-none focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-[#f7f8fa]"
              />
              <label className="block text-[11px] uppercase tracking-widest text-[#86868b]">Clock each side</label>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => { setClockMode('min'); setClockDaaRaw(String(minutesToDaa(clockMin))); }}
                  className={`min-h-11 rounded-xl px-3 text-sm font-semibold ${clockMode === 'min' ? 'bg-[#49eacb] text-[#04120e]' : 'border border-white/10 text-[#f7f8fa]'}`}
                >
                  Minutes
                </button>
                <button
                  type="button"
                  onClick={() => { setClockMode('daa'); setClockMin(String(daaToMinutes(clockDaaRaw))); }}
                  className={`min-h-11 rounded-xl px-3 text-sm font-semibold ${clockMode === 'daa' ? 'bg-[#49eacb] text-[#04120e]' : 'border border-white/10 text-[#f7f8fa]'}`}
                >
                  DAA
                </button>
              </div>
              {clockMode === 'daa' ? (
                <>
                  <div className="flex flex-wrap gap-2">
                    {DAA_CHIPS.map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => pickDaa(n)}
                        className={`min-h-11 rounded-xl px-3 text-sm font-semibold ${String(clockDaa) === n ? 'bg-[#49eacb] text-[#04120e]' : 'border border-white/10 text-[#f7f8fa]'}`}
                      >
                        {Number(n).toLocaleString()} DAA
                      </button>
                    ))}
                  </div>
                  <input
                    value={clockDaaRaw}
                    onChange={(e) => setClockDaaRaw(e.target.value)}
                    inputMode="numeric"
                    aria-label="Clock DAA"
                    className="h-11 w-full rounded-xl border border-white/10 bg-[#10131a] px-3 text-sm text-[#f7f8fa]"
                  />
                </>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {MINUTE_CHIPS.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => pickMinutes(m)}
                      className={`min-h-11 rounded-xl px-3 text-sm font-semibold ${clockMin === m ? 'bg-[#49eacb] text-[#04120e]' : 'border border-white/10 text-[#f7f8fa]'}`}
                    >
                      {m} min
                    </button>
                  ))}
                  <input
                    value={clockMin}
                    onChange={(e) => setClockMin(e.target.value)}
                    inputMode="numeric"
                    aria-label="Clock minutes"
                    className="h-11 w-20 rounded-xl border border-white/10 bg-[#10131a] px-2 text-sm text-[#f7f8fa]"
                  />
                </div>
              )}
              <p className="text-sm leading-relaxed text-[#c8c8cc]">
                You lock {kas(stake || '1')}. The second side matches it. {clockMinutes} minutes a side ({clockDaa.toLocaleString()} DAA). The script pays the waiting side. Script fee {feeKas} KAS.
              </p>
              {Number.isFinite(daa) && daa > 0 ? (
                <p className="text-[12px] text-[#86868b]">Live DAA tip {daa.toLocaleString()}</p>
              ) : null}
              <Button onClick={create} disabled={busy} data-chess-tables="open" variant="kaspa" className="h-14 w-full text-base font-semibold">
                {busy ? 'Approve in your wallet' : `Send ${stake || '1'} KAS and open`}
              </Button>
              {lobby.length ? (
                <div className="space-y-2 border-t border-white/10 pt-4" data-chess-lobby="waiting">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#49eacb]">Someone is waiting</p>
                  {lobby.slice(0, 8).map((row) => (
                    <button
                      key={row.hostTx}
                      type="button"
                      onClick={() => setParams({ m: row.hostTx }, { replace: true })}
                      className="flex min-h-11 w-full items-center justify-between rounded-xl border border-white/10 bg-[#10131a] px-3 text-left text-sm text-[#f7f8fa]"
                    >
                      <span>Send {kas(row.stakeKas || MIN_STAKE)}, {daaToMinutes(row.clockDaa || CLOCK_DAA)} min</span>
                      <span className="text-[#49eacb]">Open table</span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-[#86868b]">No open tables yet. Lock one and wait here.</p>
              )}
            </div>
          ) : !match ? (
            <div className="rounded-2xl border border-white/10 bg-[#0c0e14] p-4 sm:p-5">
              <p className="text-sm text-[#c8c8cc]">Loading table</p>
            </div>
          ) : (
            <div className="space-y-3 rounded-2xl border border-white/10 bg-[#0c0e14] p-4 sm:p-5">
              <p className="text-sm font-semibold text-[#f7f8fa]">
                {kas(match.stakeKas)} each, locked {kas(lockedTotal)}, {daaToMinutes(match.clockDaa || CLOCK_DAA)} min ({Number(match.clockDaa || CLOCK_DAA).toLocaleString()} DAA), fee {feeKas} KAS
              </p>
              {match.status === 'seeking' && !isHost && (
                <Button onClick={join} disabled={busy} data-chess-seat="open" variant="kaspa" className="h-12 w-full font-semibold">
                  {busy ? 'Approve in your wallet' : `Send ${kas(match.stakeKas)}`}
                </Button>
              )}
              {match.status === 'seeking' && isHost && (
                <Button onClick={copyTable} className="h-12 w-full font-semibold">Copy invite link</Button>
              )}
              {match.status === 'seeking' && isHost && (
                <Button disabled className="h-12 w-full font-semibold">
                  Return my lock
                </Button>
              )}
              {match.status === 'color' && isHost && (
                <Button onClick={reveal} disabled={busy} className="h-12 w-full font-semibold">
                  {busy ? 'Approve in your wallet' : 'Reveal who sits White'}
                </Button>
              )}
              {match.status === 'color' && !isHost && (
                <p className="text-sm text-[#c8c8cc]">Waiting for the host to reveal colors. The board will face your side.</p>
              )}
              {pinned ? null : (
              <button
                type="button"
                data-chess-tables="open"
                onClick={() => { setParams({}, { replace: true }); }}
                className="min-h-11 w-full rounded-xl border border-white/15 text-sm font-semibold text-[#f7f8fa]"
              >
                Open a new table
              </button>
              )}
              {pinned ? null : match.hostP2sh ? (
                <Link to={`/covenant/${encodeURIComponent(match.deployTx || '')}`} className="flex min-h-11 w-full items-center justify-center text-center text-xs text-[#49eacb] hover:underline">
                  Covenant page
                </Link>
              ) : null}
            </div>
          )}
        </div>
  );
}

export function ChessHallClaim() {
  const hall = useChessHall();
  if (!hall) return <div id="chess-claim" />;
  const {
    match, busy, exportPgn, create, pinned, setStake, setClockMin, setClockMode, setClockDaaRaw,
    canTimeout, payout,
  } = hall;
  const settled = !!(match?.settled || ['white_win', 'black_win', 'draw'].includes(match?.status));
  return (
    <div id="chess-claim" className="space-y-3" data-chess-claim="panel">
      <Button
        disabled={busy || !MACHINE_TIMEOUT_ACCEPTED || !canTimeout}
        data-chess-timeout="open"
        data-chess-claim="win"
        onClick={() => { if (MACHINE_TIMEOUT_ACCEPTED && canTimeout) payout('timeout'); }}
        className="h-14 w-full text-base font-semibold"
      >
        Claim flag
      </Button>
      <p className="text-sm leading-relaxed text-[#c8c8cc]">
        {MACHINE_TIMEOUT_ACCEPTED
          ? 'Claim flag sends KAS once the clock has run out. The script pays 98 percent to the waiting side and 2 percent to the fee key.'
          : 'whiteTimeout and blackTimeout are the compiled clock entries. Each one checks one DAA score and one signature. The script pays 98 percent to the waiting side and 2 percent to the fee key. This button has no tested witness on this table.'}
      </p>
      {MACHINE_RESIGN_ACCEPTED ? (<>
      <Button
        disabled={busy || !MACHINE_RESIGN_ACCEPTED}
        onClick={() => { if (MACHINE_RESIGN_ACCEPTED) payout('resign'); }}
        className="h-12 w-full font-semibold"
      >
        Resign
      </Button>
      <p className="text-sm leading-relaxed text-[#c8c8cc]">
        {MACHINE_RESIGN_ACCEPTED
          ? 'Resign sends KAS. The script pays 98 percent to the other side and 2 percent to the fee key.'
          : 'Resign stays off. The compiled resign entry is a different script from this table.'}
      </p>
      </>) : null}
      {MACHINE_DRAW_ACCEPTED ? (<>
      <Button
        disabled={busy || !MACHINE_DRAW_ACCEPTED}
        onClick={() => { if (MACHINE_DRAW_ACCEPTED) payout('draw'); }}
        className="h-12 w-full font-semibold"
      >
        Draw
      </Button>
      <p className="text-sm leading-relaxed text-[#c8c8cc]">
        {MACHINE_DRAW_ACCEPTED
          ? 'Draw sends KAS. The script pays each side half of what remains and 2 percent to the fee key.'
          : 'Draw stays off. The compiled draw entry is a different script from this table.'}
      </p>
      </>) : null}
      <Button onClick={exportPgn} className="h-12 w-full font-semibold">Copy PGN</Button>
      {settled ? (
        <Button
          onClick={() => {
            if (match?.stakeKas) setStake(String(match.stakeKas));
            if (match?.clockDaa) {
              setClockMode('daa');
              setClockDaaRaw(String(match.clockDaa));
              setClockMin(String(daaToMinutes(match.clockDaa)));
            }
            create();
          }}
          disabled={busy || pinned}
          variant="kaspa"
          data-chess-again="open"
          className="h-12 w-full font-semibold"
        >
          {busy ? 'Approve in your wallet' : 'Play again'}
        </Button>
      ) : null}
    </div>
  );
}

export function ChessHallMoves() {
  const hall = useChessHall();
  if (!hall?.match?.moves?.length) return null;
  return (
        <ol className="rounded-2xl border border-white/10 bg-[#0c0e14] p-5 font-mono text-sm text-[#c8c8cc]">
          {hall.match.moves.map((row, i) => (
            <li key={`${row.san}-${i}`}>{Math.floor(i / 2) + 1}{i % 2 === 0 ? '.' : '...'} {row.san}</li>
          ))}
        </ol>
  );
}

export function ChessHallPromo() {
  const hall = useChessHall();
  if (!hall?.promo) return null;
  const { promo, tryMove, myColor } = hall;
  return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#262421] p-5">
            <p className="mb-3 font-semibold text-[#f7f8fa]">Promote pawn</p>
            <div className="grid grid-cols-4 gap-2">
              {['q', 'r', 'b', 'n'].map((t) => (
                <button key={t} type="button" onClick={() => tryMove(promo.from, promo.to, t)} className="flex aspect-square items-center justify-center rounded-xl bg-[#ebecd0] p-2">
                  <img src={chessComPiecePath(`${myColor === 'b' ? 'b' : 'w'}${t.toUpperCase()}`)} alt={t} className="h-full w-full object-contain" />
                </button>
              ))}
            </div>
          </div>
        </div>
  );
}
