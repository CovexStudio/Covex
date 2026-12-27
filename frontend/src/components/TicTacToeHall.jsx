import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { TttHallContext, useTttHall } from './tttHallContext.js';
import { useWallet } from '../components/WalletContext';
import { toast } from '../components/ToastContext';
import { Button } from '../components/ui/Button';
import { apiUrl } from '../lib/apiBase';
import { fundingKeyXonly } from '../lib/redeemer/intendedDeployRedeem';
import { siteUrl } from '../lib/siteOrigin.js';
import EventChrome from '../components/EventChrome.jsx';
import { payerFromClick } from '../lib/walletClick.js';
import { fetchAddressTransactions, fetchAddressUtxos } from '../lib/kaspaPublicApi.js';
import { broadcastTransaction } from '../wallet/core/broadcast.js';
import { hexToBytes, bytesToHex } from '../lib/redeemer/covenantRedeemer.js';
import { fetchTttOrigin, walkTttMatch } from '../lib/tttLiveWalk.js';
import {
  CLOCK_DAA, DAA_PER_SEC, FEE_BPS, MIN_STAKE_KAS, CELL,
  decodeState, feeSompi, winnerSompi, legalCells, positionOutcome, clocksAfterMove,
} from '../lib/tttPacked.js';
import {
  planFundSeeking, planJoin, planSeatHouse, planMove, planClaim, verifiedGridCoin,
  walletTxJson, signaturesFromWallet, restTransaction,
} from '../lib/tttPageSpend.js';
import { TTT_FENCE_NOTE, UNSAFE_TTT_FENCED } from '../lib/tttFence.js';

const LS_KEY = 'cvx-ttt-matches-v1';
const STATS_KEY = 'cvx-ttt-stats-v1';

function loadMatches() {
  try { return JSON.parse(localStorage.getItem(LS_KEY) || '[]'); } catch { return []; }
}
function saveMatches(list) {
  localStorage.setItem(LS_KEY, JSON.stringify(list));
}
function loadStats() {
  try { return JSON.parse(localStorage.getItem(STATS_KEY) || '{"played":0,"claimedKas":0}'); } catch { return { played: 0, claimedKas: 0 }; }
}
function saveStats(row) {
  localStorage.setItem(STATS_KEY, JSON.stringify(row));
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
function readGridState(hex) {
  try { return hex ? decodeState(hexToBytes(hex)) : null; } catch { return null; }
}
function clockLabel(leftDaa) {
  const sec = Math.max(0, Math.floor(Number(leftDaa || 0) / DAA_PER_SEC));
  const m = Math.floor(sec / 60);
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

export function TttHallProvider({ children, tableId = '' }) {
  const {
    address, connect, prepareWalletWindow, signTransactionInputs,
    canSignCovenant, covenantSignReason, signalWalletBusy, clearWalletBusy,
  } = useWallet();
  const me = normAddr(address);
  const [params, setParams] = useSearchParams();
  const [daa, setDaa] = useState(null);
  const [stake, setStake] = useState('1');
  const [busy, setBusy] = useState(false);
  const [matches, setMatches] = useState(loadMatches);
  const [stats, setStats] = useState(loadStats);
  const pinned = !!tableId;
  const hostTx = pinned ? String(tableId).split(':')[0].toLowerCase() : (params.get('m') || '');
  const match = hostTx ? (matches.find((m) => m.hostTx === hostTx) || null) : null;

  const stateHex = match?.stateHex;
  const deployTx = match?.deployTx;
  const state = readGridState(stateHex);

  // A read or wallet prompt can outlive the account, table or board that opened it.
  const currentView = useRef(null);
  useLayoutEffect(() => {
    currentView.current = { me, hostTx, deployTx, stateHex };
    return () => { currentView.current = null; };
  }, [me, hostTx, deployTx, stateHex]);

  const myMark = me && match?.x && sameAddr(match.x, me)
    ? 'x'
    : me && match?.o && sameAddr(match.o, me)
      ? 'o'
      : null;
  const isHost = !!(match && me && (sameAddr(match.host, me) || sameAddr(match.x, me)));
  const outcome = state ? positionOutcome(state) : { kind: 'play' };
  const ticking = state && daa != null ? clocksAfterMove(state, daa) : null;
  const xLeft = ticking ? ticking.xLeft : (state ? state.xLeft : CLOCK_DAA);
  const oLeft = ticking ? ticking.oLeft : (state ? state.oLeft : CLOCK_DAA);
  const canMark = !!match && match.status === 'live' && !!myMark && outcome.kind === 'play' && state?.turn === myMark;
  const cells = legalCells(state || { phase: 0, board: [] });
  const canClaim = !!match && match.status === 'live' && state && (
    outcome.kind === 'win' || (daa != null && (state.turn === 'x' ? xLeft <= 0 : oLeft <= 0))
  );

  const [lobby, setLobby] = useState([]);

  useEffect(() => {
    let stop = false;
    let issued = 0;
    let applied = 0;
    const tick = async () => {
      const request = ++issued;
      try {
        const response = await fetch(apiUrl('/status'), { cache: 'no-store' });
        if (!response.ok) return;
        const d = await response.json();
        const n = Number(d?.node_sync?.mainnet?.tip_daa);
        if (!stop && request > applied && Number.isSafeInteger(n) && n > 0) {
          applied = request;
          setDaa(n);
        }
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

  useEffect(() => {
    if (hostTx) return undefined;
    const pull = () => setLobby(loadMatches().filter((row) => row.status === 'seeking' && row.hostTx));
    pull();
    const id = setInterval(pull, 8000);
    return () => clearInterval(id);
  }, [hostTx]);

  useEffect(() => {
    if (!pinned || !hostTx || busy) return undefined;
    let stop = false;
    let issued = 0;
    let applied = 0;
    const pull = async () => {
      const request = ++issued;
      try {
        const origin = await fetchTttOrigin(hostTx);
        if (stop || request <= applied || !origin) return;
        const row = await walkTttMatch({
          ...origin,
          fetchUtxos: (addr) => fetchAddressUtxos(addr, 'mainnet'),
          fetchTxs: (addr) => fetchAddressTransactions(addr, 'mainnet'),
        });
        if (stop || request <= applied || row?.hostTx !== hostTx) return;
        applied = request;
        upsert({
          ...row,
          marks: (loadMatches().find((m) => m.hostTx === row.hostTx) || {}).marks || row.marks,
        });
      } catch { /* retry */ }
    };
    pull();
    const id = setInterval(pull, 8000);
    return () => { stop = true; clearInterval(id); };
  }, [pinned, hostTx, busy]);

  async function submitPlan(plan, payerAddr) {
    function assertCurrent() {
      const view = currentView.current;
      if (!view || view.hostTx !== hostTx || view.deployTx !== deployTx || view.stateHex !== stateHex
        || ((me || view.me) && !sameAddr(view.me, payerAddr))) {
        throw new Error('The table or account changed. Review the current grid before retrying.');
      }
    }
    const indexes = [...new Set([
      ...(plan.buyerIndexes || []),
      ...(plan.p2shCheckSigIndex == null ? [] : [plan.p2shCheckSigIndex]),
    ])];
    assertCurrent();
    const signed = await signTransactionInputs(walletTxJson(plan), indexes);
    assertCurrent();
    const signatures = signaturesFromWallet(signed, plan);
    return broadcastTransaction(restTransaction(plan, signatures), { accountAddress: indexes.length ? payerAddr : undefined });
  }

  async function payer(action) {
    return payerFromClick({
      address,
      canSignCovenant,
      covenantSignReason,
      prepareWalletWindow,
      signalWalletBusy,
      clearWalletBusy,
      connect,
      action,
    });
  }

  const create = async () => {
    if (busy) return;
    // no new deposit into the unfinished grid script (lib/tttFence.js).
    if (UNSAFE_TTT_FENCED) { toast.error(TTT_FENCE_NOTE); return; }
    const house = match?.status === 'house' ? match : null;
    const n = house ? Number(house.stakeKas) : Number(stake);
    if (!Number.isFinite(n) || n < MIN_STAKE_KAS) { toast.error(`Amount at least ${MIN_STAKE_KAS} KAS.`); return; }
    setBusy(true);
    try {
      const payerAddr = await payer('open a grid table');
      const utxos = await fetchAddressUtxos(payerAddr, 'mainnet');
      const now = daa || 0;
      const xKey = hexToBytes(fundingKeyXonly(payerAddr));
      let plan;
      if (house) {
        plan = planSeatHouse({
          utxos,
          fromAddress: payerAddr,
          covenant: {
            txid: house.houseTx || house.deployTx,
            index: 0,
            amount: BigInt(house.houseSompi || Math.round(Number(house.rakeKas || 0) * 1e8)),
            scriptHex: house.scriptHex,
          },
          redeemHex: house.redeemHex,
          xKey,
          nowDaa: now,
        });
      } else {
        plan = planFundSeeking({
          utxos,
          fromAddress: payerAddr,
          xKey,
          stakeSompi: BigInt(Math.round(n * 1e8)),
          nowDaa: now,
        });
      }
      toast.info('Approve the open-table spend in your wallet.');
      const id = await submitPlan(plan, payerAddr);
      const row = {
        hostTx: id,
        hostP2sh: plan.address,
        redeemHex: bytesToHex(plan.redeem),
        scriptHex: plan.scriptHex,
        redeemKind: 'tictactoe_grid',
        stakeKas: n,
        host: normAddr(payerAddr),
        x: normAddr(payerAddr),
        o: null,
        status: 'seeking',
        feeBps: FEE_BPS,
        deployTx: id,
        stateHex: bytesToHex(plan.state),
        marks: [],
        rakeKas: Number(decodeState(plan.state).rakeSompi) / 1e8,
      };
      upsert(row);
      setParams({ m: id, stake: String(n) }, { replace: true });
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
    if (UNSAFE_TTT_FENCED) { toast.error(TTT_FENCE_NOTE); return; }
    setBusy(true);
    try {
      const payerAddr = await payer('sit at this grid');
      if (!payerAddr) return;
      if (sameAddr(payerAddr, match.host) || sameAddr(payerAddr, match.x)) {
        toast.info('This table is already waiting on your side. Share the invite.');
        await copyTable();
        return;
      }
      const utxos = await fetchAddressUtxos(payerAddr, 'mainnet');
      const amount = BigInt(Math.round((Number(match.stakeKas) + Number(match.rakeKas || 0)) * 1e8));
      const plan = planJoin({
        utxos,
        fromAddress: payerAddr,
        covenant: {
          txid: match.deployTx,
          index: 0,
          amount,
          scriptHex: match.scriptHex,
        },
        redeemHex: match.redeemHex,
        oKey: hexToBytes(fundingKeyXonly(payerAddr)),
        nowDaa: daa || 0,
      });
      toast.info('Approve the join spend in your wallet.');
      const id = await submitPlan(plan, payerAddr);
      upsert({
        ...match,
        hostTx: pinned ? match.hostTx : id,
        deployTx: id,
        hostP2sh: plan.address,
        redeemHex: bytesToHex(plan.redeem),
        scriptHex: plan.scriptHex,
        stateHex: bytesToHex(plan.state),
        o: normAddr(payerAddr),
        status: 'live',
      });
      if (!pinned) setParams({ m: id, stake: String(match.stakeKas) }, { replace: true });
      toast.success('Both sides are locked. X marks first.');
    } catch (e) {
      if (typeof clearWalletBusy === 'function') clearWalletBusy();
      toast.error(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const mark = async (cell) => {
    if (!match || busy || !canMark) return;
    setBusy(true);
    try {
      const payerAddr = await payer('mark a square');
      if (!payerAddr) return;
      const covenant = await verifiedGridCoin(match, fetchAddressUtxos);
      const plan = planMove({
        fromAddress: payerAddr,
        covenant,
        redeemHex: match.redeemHex,
        cell,
        nowDaa: daa || 0,
      });
      toast.info('Approve the hop in your wallet.');
      const id = await submitPlan(plan, payerAddr);
      const applied = plan.applied;
      upsert({
        ...match,
        hostTx: pinned ? match.hostTx : id,
        deployTx: id,
        hostP2sh: plan.address,
        redeemHex: bytesToHex(plan.redeem),
        scriptHex: plan.scriptHex,
        stateHex: bytesToHex(plan.state),
        status: 'live',
        marks: [...(match.marks || []), { cell, mark: applied.mark }],
      });
      if (!pinned) setParams({ m: id, stake: String(match.stakeKas) }, { replace: true });
    } catch (e) {
      if (typeof clearWalletBusy === 'function') clearWalletBusy();
      toast.error(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const claim = async () => {
    if (!match || busy) return;
    setBusy(true);
    try {
      const payerAddr = await payer('claim the grid');
      if (!payerAddr) return;
      const covenant = await verifiedGridCoin(match, fetchAddressUtxos);
      const utxos = await fetchAddressUtxos(payerAddr, 'mainnet');
      const plan = planClaim({
        utxos,
        fromAddress: payerAddr,
        covenant,
        redeemHex: match.redeemHex,
        nowDaa: daa || 0,
      });
      toast.info('Approve the claim in your wallet.');
      const id = await submitPlan(plan, payerAddr);
      const rakeKas = Number(plan.houseSompi) / 1e8;
      const next = {
        ...match,
        hostTx: pinned ? match.hostTx : id,
        deployTx: id,
        houseTx: id,
        hostP2sh: plan.address,
        redeemHex: bytesToHex(plan.redeem),
        scriptHex: plan.scriptHex,
        stateHex: bytesToHex(plan.state),
        status: 'house',
        rakeKas,
        houseSompi: String(plan.houseSompi),
      };
      upsert(next);
      const played = { played: Number(stats.played || 0) + 1, claimedKas: Number(stats.claimedKas || 0) + Number(plan.winSompi) / 1e8 };
      setStats(played);
      saveStats(played);
      if (!pinned) setParams({ m: id }, { replace: true });
      toast.success(`Winner paid. House now holds ${kas(rakeKas)}. Open the next game on this coin.`);
    } catch (e) {
      if (typeof clearWalletBusy === 'function') clearWalletBusy();
      toast.error(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const copyTable = async () => {
    const url = pinned
      ? siteUrl(`/covenant/${encodeURIComponent(hostTx)}`)
      : `${siteUrl()}/tictactoe?m=${encodeURIComponent(hostTx)}`;
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Invite copied.');
    } catch {
      toast.info(url);
    }
  };

  const seatKas = Number(match?.stakeKas || stake || MIN_STAKE_KAS) || MIN_STAKE_KAS;
  const feeKas = Number(feeSompi(BigInt(Math.round(seatKas * 1e8)))) / 1e8;
  const winKas = Number(winnerSompi(BigInt(Math.round(seatKas * 1e8)))) / 1e8;
  const lockedTotal = match?.status === 'live'
    ? seatKas * 2 + Number(match.rakeKas || 0)
    : (match ? seatKas + Number(match.rakeKas || 0) : 0);
  const tvlKas = matches.reduce((sum, row) => {
    if (row.status === 'live') return sum + Number(row.stakeKas || 0) * 2 + Number(row.rakeKas || 0);
    if (row.status === 'seeking') return sum + Number(row.stakeKas || 0) + Number(row.rakeKas || 0);
    if (row.status === 'house') return sum + Number(row.rakeKas || 0);
    return sum;
  }, 0);

  const value = {
    MIN_STAKE_KAS, CLOCK_DAA, FEE_BPS, CELL,
    me, hostTx, match, state, myMark, isHost, canMark, canClaim, cells, outcome,
    xLeft, oLeft, daa, stake, setStake, busy, lobby, stats, tvlKas,
    lockedTotal, seatKas, feeKas, winKas, pinned,
    create, join, mark, claim, copyTable, setParams, clockLabel, kas,
  };

  return (
    <TttHallContext.Provider value={value}>
      {children}
    </TttHallContext.Provider>
  );
}

export function TttHallChrome() {
  const hall = useTttHall();
  const match = hall?.match;
  const lockedTotal = hall?.lockedTotal;
  const covenant = useMemo(() => ({
    name: 'Tic-tac-toe',
    network: 'mainnet',
    tx_id: match?.deployTx || '',
    address: match?.hostP2sh || '',
    redeem_kind: 'tictactoe_grid',
    redeem_script_hex: match?.redeemHex || '',
    current_balance_kas: lockedTotal,
    description: 'Two equal sides. Three in a row. The script pays the side that wins under the rules. 2% fee, paid to the event’s fee vault.',
  }), [match, lockedTotal]);
  if (!hall) return null;
  return <EventChrome covenant={covenant} />;
}

export function TttHallBoard() {
  const hall = useTttHall();
  if (!hall) return null;
  const { match, state, myMark, canMark, mark, busy, xLeft, oLeft, clockLabel, outcome } = hall;
  const board = state?.board || [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const last = match?.marks?.length ? match.marks[match.marks.length - 1] : null;
  return (
    <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-[#0b0d12] p-3 sm:p-5" data-ttt-board="live">
      <div className="mb-3 flex items-center justify-between text-[12px] sm:text-[13px] text-[#f4f6f5]">
        <span>X, {clockLabel(xLeft)}</span>
        <span className="font-semibold text-[#49eacb]">
          {outcome.kind === 'win' ? `${outcome.winner === 'x' ? 'X' : 'O'} wins` : (outcome.kind === 'draw' ? 'Draw' : (state?.turn === 'o' ? 'O to mark' : 'X to mark'))}
        </span>
        <span>O, {clockLabel(oLeft)}</span>
      </div>
      {myMark ? (
        <p className="pb-2 text-center text-sm font-semibold text-[#f7f8fa]">You sit {myMark === 'x' ? 'X' : 'O'}</p>
      ) : null}
      <div className="mx-auto grid max-w-[min(100%,22rem)] grid-cols-3 gap-2">
        {board.map((v, i) => {
          const open = canMark && v === 0;
          const glyph = v === CELL.X ? 'X' : (v === CELL.O ? 'O' : '');
          return (
            <button
              key={i}
              type="button"
              disabled={!open || busy}
              onClick={() => mark(i)}
              data-ttt-cell={i}
              className={`aspect-square rounded-xl border text-4xl font-black sm:text-5xl ${
                last?.cell === i ? 'border-[#49eacb] bg-[#49eacb]/15 text-[#f7f8fa]' : 'border-white/10 bg-[#141820] text-[#f7f8fa]'
              } ${open ? 'hover:border-[#49eacb]/70 hover:bg-[#1a2230]' : ''} disabled:opacity-100`}
            >
              {glyph}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function TttHallLobby() {
  const hall = useTttHall();
  if (!hall) return null;
  const {
    daa, hostTx, match, isHost, busy, stake, setStake, lobby, stats, tvlKas,
    create, join, copyTable, setParams, kas, MIN_STAKE_KAS, feeKas, lockedTotal, CLOCK_DAA, pinned,
  } = hall;
  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-white/10 bg-[#0c0e14] p-4 sm:p-5">
        <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#86868b]">Live on this device</p>
        <p className="mt-1 font-mono text-2xl font-semibold text-[#f7f8fa]">{Number(stats.played || 0)} games</p>
        <p className="mt-1 text-sm text-[#c8c8cc]">{kas(tvlKas)} locked in open tables, DAA {daa != null ? daa.toLocaleString() : '…'}</p>
        <p className="mt-2 text-sm text-[#c8c8cc]">{CLOCK_DAA.toLocaleString()} DAA a side, 2% house fee</p>
      </div>

      {!hostTx ? (
        <div className="space-y-3 rounded-2xl border border-white/10 bg-[#0c0e14] p-4 sm:p-5">
          <p className="text-sm font-semibold text-[#f7f8fa]">Open a table</p>
          <label className="block text-[11px] uppercase tracking-widest text-[#86868b]">Deposit in KAS</label>
          <input
            value={stake}
            onChange={(e) => setStake(e.target.value)}
            className="h-11 w-full rounded-xl border border-white/10 bg-[#10131a] px-3 text-sm text-[#f7f8fa] outline-none focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-[#f7f8fa]"
          />
          <p className="text-sm leading-relaxed text-[#c8c8cc]">
            You lock {kas(stake || '1')}. The second side matches it. The script pays the waiting side. {feeKas} KAS stays in the house for the next game.
          </p>
          <Button onClick={create} disabled={busy} data-ttt-tables="open" className="h-12 w-full font-semibold">
            {busy ? 'Approve in your wallet' : `Send ${stake || '1'} KAS and open`}
          </Button>
          {lobby.length ? (
            <div className="space-y-2 border-t border-white/10 pt-4" data-ttt-lobby="waiting">
              <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#49eacb]">Someone is waiting</p>
              {lobby.slice(0, 8).map((row) => (
                <button
                  key={row.hostTx}
                  type="button"
                  onClick={() => setParams({ m: row.hostTx }, { replace: true })}
                  className="flex min-h-11 w-full items-center justify-between rounded-xl border border-white/10 bg-[#10131a] px-3 text-left text-sm text-[#f7f8fa]"
                >
                  <span>Send {kas(row.stakeKas || MIN_STAKE_KAS)}</span>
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
            {kas(match.stakeKas)} each, locked {kas(lockedTotal)}, house {kas(match.rakeKas || 0)}
          </p>
          {match.status === 'seeking' && !isHost && (
            <Button onClick={join} disabled={busy} data-ttt-seat="open" className="h-12 w-full font-semibold">
              {busy ? 'Approve in your wallet' : `Send ${kas(match.stakeKas)}`}
            </Button>
          )}
          {match.status === 'seeking' && isHost && (
            <Button onClick={copyTable} className="h-12 w-full font-semibold">Copy invite link</Button>
          )}
          {match.status === 'house' && (
            <Button onClick={create} disabled={busy} className="h-12 w-full font-semibold">
              {busy ? 'Approve in your wallet' : `Open next game, send ${kas(match.stakeKas)}`}
            </Button>
          )}
          {pinned ? null : (
          <button
            type="button"
            data-ttt-tables="open"
            onClick={() => { setParams({}, { replace: true }); }}
            className="min-h-11 w-full rounded-xl border border-white/15 text-sm font-semibold text-[#f7f8fa]"
          >
            New table
          </button>
          )}
          {match.hostP2sh ? (
            <Link to={`/covenant/${encodeURIComponent(match.deployTx || '')}`} className="flex min-h-11 w-full items-center justify-center text-center text-xs text-[#49eacb] hover:underline">
              Covenant page
            </Link>
          ) : null}
        </div>
      )}
    </div>
  );
}

export function TttHallClaim() {
  const hall = useTttHall();
  if (!hall) return null;
  const { match, canClaim, busy, winKas, claim, outcome } = hall;
  if (!match || (match.status !== 'live' && match.status !== 'house')) return null;
  if (match.status === 'house') {
    return (
      <p className="rounded-2xl border border-[#49eacb]/30 bg-[#49eacb]/10 p-4 text-sm text-[#f7f8fa]">
        This coin is the house. Open the next game on it. The 2% from finished games stays here.
      </p>
    );
  }
  if (!canClaim && outcome.kind === 'play') return null;
  return (
    <div className="space-y-3" data-ttt-claim="panel">
      <Button onClick={claim} disabled={busy} data-ttt-claim="win" className="h-14 w-full text-base font-semibold">
        {busy ? 'Approve in your wallet' : `Claim ${winKas} KAS`}
      </Button>
      <p className="text-sm leading-relaxed text-[#c8c8cc]">
        The script pays the waiting side. Three in a row zeros the loser clock so this spend is open now. A stalled clock is the same spend. The other side cannot block it.
      </p>
    </div>
  );
}

export function TttHallMoves() {
  const hall = useTttHall();
  if (!hall?.match?.marks?.length) return null;
  return (
    <ol className="rounded-2xl border border-white/10 bg-[#0c0e14] p-5 font-mono text-sm text-[#c8c8cc]">
      {hall.match.marks.map((row, i) => (
        <li key={`${row.cell}-${i}`}>{i + 1}. {row.mark === 1 ? 'X' : 'O'} on {row.cell + 1}</li>
      ))}
    </ol>
  );
}
