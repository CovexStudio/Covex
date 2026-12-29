// CovexGamePlay.jsx - play panel for one listed Connect 4, checkers or dead man's switch coin
//. Mounted by the Explore games sheet under a listed row.
// The board offers only moves the covenant accepts; the covenant on Kaspa decides. Signed
// moves go through the connected wallet; claim, timeout, trigger and challenge need no key.
import { useCallback, useMemo, useState } from 'react';
import { apiUrl } from '../lib/apiBase';
import { useWallet } from './WalletContext';
import { schnorrXonlyHexFromAddress } from '../lib/multiparty/kaspaAddress.js';
import {
  C4_COLS, C4_ROWS, boardBytes, c4DropRow, c4FindLine, checkersChallenge, checkersMoves, owner,
  daaText, loadUtxosFromKaspaApi, mySide, runCovexAction, statusText,
} from '../lib/covexGames.js';
import { loadCommitSecret, randomHex32 } from '../lib/commitReveal.js';
import { CommitSecretBackup } from './GamePlay.jsx';
import DrawReveal, { useDrawReveal } from './startBoards/DrawReveal.jsx';
import { drawResult } from '../lib/startBoard.js';
import { SpendFeedback } from './SpendApproval.jsx';
import { feePercent } from '../lib/covenantGames.js';
import { sentText } from '../sites/gameReceipt.js';
import { safeUint } from '../lib/exactUint.js';
import { rememberCoinAction } from '../lib/coinActions.js';
export { CovexCoverArt } from './ExploreGameCards.jsx';

function useRunner(kind, row) {
  const wallet = useWallet();
  const me = useMemo(() => {
    try { return wallet.address ? schnorrXonlyHexFromAddress(wallet.address) : ''; }
    catch { return ''; }
  }, [wallet.address]);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState({ kind: '', text: '' });
  const run = useCallback(async (action, params = {}, label = action) => {
    setBusy(label);
    setMsg({ kind: '', text: '' });
    try {
      const { txId, plan } = await runCovexAction(kind, row, action, params, {
        apiUrl,
        signTransactionInputs: wallet.signTransactionInputs,
        walletXonly: me,
        address: wallet.address,
        loadUtxos: (a) => loadUtxosFromKaspaApi(a),
      });
      if (!/^[a-f0-9]{64}$/i.test(txId)) throw new Error('No transaction ID was returned. Check the original coin before acting again.');
      rememberCoinAction(row?.covenant_id, { action, txId, plan, kind });
      setMsg({ kind: 'pending', txid: txId, text: sentText(kind, action, txId, plan) });
      return true;
    } catch (err) {
      if (err?.outcomeUnknown && /^[a-f0-9]{64}$/i.test(err.txid)) {
        setMsg({ kind: 'pending', txid: err.txid, text: 'Submission uncertain. Check confirmation before acting again.' });
        return false;
      }
      const raw = String(err?.message || err);
      // The node refuses an early heir payment with a sequence lock error. Say it in plain words.
      const early = action === 'trigger' && err?.nodeVerdict === true && /sequence lock/i.test(raw);
      setMsg({ kind: 'err', text: early ? 'Too early: the heir can be paid only after the switch has gone a full interval without a check-in. Kaspa refused it and nothing was spent.' : raw });
      return false;
    } finally {
      setBusy('');
    }
  }, [kind, row, wallet.signTransactionInputs, wallet.address, me]);
  return { me, busy, msg, run };
}

function Btn({ children, onClick, busy, solid, disabled }) {
  return (
    <button type="button" className={`cgp-btn${solid ? ' cgp-btn-solid' : ''}`} onClick={onClick} disabled={disabled || !!busy}>
      {children}
    </button>
  );
}

function Status({ msg }) {
  if (!msg.text) return null;
  if (msg.txid) return <SpendFeedback flow={{ txid: msg.txid, message: msg.text }} />;
  return <p className={msg.kind === 'err' ? 'cgp-err' : 'cgp-ok'} role={msg.kind === 'err' ? 'alert' : 'status'}>{msg.text}</p>;
}

function MatchActions({ row, st, side, me, busy, run, extra }) {
  const phase = Number(st.phase);
  const savedSecret = useMemo(() => loadCommitSecret({ commitHex: st.commit, txId: row?.genesis_tx_id }), [st.commit, row?.genesis_tx_id]);
  const [manualSecret, setManualSecret] = useState('');
  const secretHex = String(manualSecret || savedSecret || '').trim().toLowerCase();
  const moves = Number(st.plies ?? st.moves ?? 0);
  const opening = !row.legacy && phase === 1 && moves === 0 && !!side;
  const draw = opening ? drawResult({ kind: row?.kind, myFirst: side === Number(st.turn), you: true }) : null;
  const reveal = useDrawReveal({ id: row?.genesis_tx_id, ready: !!draw, result: draw, ply: moves });
  // The backend only accepts cancellation and final claims on pre-v5 boards.
  if (row.legacy) return (
    <div className="cgp-actions">
      {phase === 0 && side === 1 && <Btn busy={busy} onClick={() => run('cancel')}>Cancel and take it back</Btn>}
      {phase === 2 && <Btn solid busy={busy} onClick={() => run('claim')}>Send the payout</Btn>}
    </div>
  );
  return (
    <div className="cgp-actions">
      {phase === 3 || reveal.stage !== 'idle' ? (
        <DrawReveal stage={reveal.stage} result={draw} pending={phase === 3} onDone={reveal.finish} />
      ) : phase === 0 ? (
        <p className="cgp-fine">The starting position is on the board now. Who moves first is drawn on Kaspa after a second player joins, by a commit and reveal.</p>
      ) : null}
      {phase === 0 && side === 0 && (me
        ? <Btn solid busy={busy} onClick={() => run('join', { joiner_pk: me, ...(st.commit != null ? { salt_hex: randomHex32() } : {}) })}>Join with the same deposit</Btn>
        : <Btn solid busy={busy} onClick={() => window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer'))}>Open wallet to join</Btn>)}
      {phase === 0 && side === 1 && savedSecret ? <div style={{ width: '100%' }}><CommitSecretBackup commitHex={st.commit} txId={row?.genesis_tx_id} /></div> : null}
      {phase === 0 && side === 1 ? <Btn busy={busy} onClick={() => run('cancel')}>Cancel and take it back</Btn> : null}
      {phase === 3 ? (
        <div className="cgp-reveal" style={{ width: '100%', display: 'grid', gap: '8px' }}>
          <p className="cgp-fine">Reveal the opener secret to draw who moves first. After the move window without a reveal, anyone can submit a forfeit for Player 2. Check the result before sending the separate payout.</p>
          {savedSecret ? <CommitSecretBackup commitHex={st.commit} txId={row?.genesis_tx_id} /> : (
            <label className="cgp-field">
              <span>Opener reveal secret (64 hex chars)</span>
              <input className="cgp-input" autoComplete="off" spellCheck={false} placeholder="Paste secret hex if opened on another browser" value={manualSecret} onChange={(e) => setManualSecret(e.target.value)} />
            </label>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            <Btn solid busy={busy} disabled={!secretHex} onClick={() => run('reveal', { secret_hex: secretHex }, 'reveal')}>Reveal first mover</Btn>
            <Btn busy={busy} onClick={() => run('forfeit', {}, 'forfeit')}>Forfeit after the move window</Btn>
          </div>
        </div>
      ) : null}
      {extra}
      {phase === 1 && side ? <Btn busy={busy} onClick={() => run('resign', { who: side })}>Resign</Btn> : null}
      {phase === 1 ? <Btn busy={busy} onClick={() => run('timeout')}>Claim on timeout</Btn> : null}
      {phase === 2 ? <Btn solid busy={busy} onClick={() => run('claim')}>Send the payout</Btn> : null}
    </div>
  );
}

function matchStatus(kind, row, me) {
  const phase = safeUint(row.state?.phase);
  if (!row.legacy) return statusText(kind, row.state, me);
  if (phase === 0) return 'Pre-v5 match. The opener can cancel. New joins are closed.';
  if (phase === 2) return 'Pre-v5 match. ' + statusText(kind, row.state, me);
  return 'Pre-v5 match. This board can be inspected, but the original coin cannot support new moves here.';
}

export function Connect4Play({ row }) {
  const st = row.state || {};
  const { me, busy, msg, run } = useRunner('connect4', row);
  const board = useMemo(() => boardBytes(st.board, 42), [st.board]);
  const [drop, setDrop] = useState(null);
  const side = mySide(st, me);
  const myTurn = !row.legacy && Number(st.phase) === 1 && side === Number(st.turn);
  const line = useMemo(() => (Number(st.phase) === 2 ? c4FindLine(board) || [] : []), [board, st.phase]);
  const play = async (col) => {
    const r = c4DropRow(board, col);
    if (r < 0 || !myTurn) return;
    setDrop({ col, row: r, who: side });
    const ok = await run('move', { col }, `col ${col}`);
    if (!ok) setDrop(null);
  };
  return (
    <div className="cgp">
      <p className="cgp-status" aria-live="polite">{matchStatus('connect4', row, me)}</p>
      <div className="cgp-c4-rails">
      <div className="cgp-c4" role="grid" aria-label="Connect 4 board">
        {Array.from({ length: C4_COLS }, (_, col) => {
          const r = c4DropRow(board, col);
          return (
            <button
              key={col}
              type="button"
              className="cgp-c4-col"
              disabled={!myTurn || r < 0 || !!busy}
              onClick={() => play(col)}
              aria-label={r < 0 ? `Column ${col + 1} is full` : `Drop in column ${col + 1}`}
            >
              {Array.from({ length: C4_ROWS }, (_, k) => {
                const rr = C4_ROWS - 1 - k;
                const i = rr * C4_COLS + col;
                const pending = drop && drop.col === col && drop.row === rr;
                const v = board[i] || (pending ? drop.who : 0);
                return (
                  <span key={rr} className={`cgp-c4-cell${line.includes(i) ? ' cgp-win' : ''}`}>
                    {v ? <span className={`cgp-disc cgp-p${v}${pending ? ' cgp-dropping' : ''}`} style={pending ? { '--cgp-fall': `${(C4_ROWS - rr) * -100}%` } : undefined} /> : null}
                  </span>
                );
              })}
            </button>
          );
        })}
      </div>
      <div className="cgp-c4-files" aria-hidden="true">{Array.from({ length: C4_COLS }, (_, col) => <span key={col}>{col + 1}</span>)}</div>
      </div>
      <MatchActions row={row} st={st} side={side} me={me} busy={busy} run={run} />
      <Status msg={msg} />
    </div>
  );
}

export function CheckersPlay({ row }) {
  const st = useMemo(() => row.state || {}, [row.state]);
  const { me, busy, msg, run } = useRunner('checkers', row);
  const board = useMemo(() => boardBytes(st.board, 64), [st.board]);
  const side = mySide(st, me);
  const myTurn = !row.legacy && Number(st.phase) === 1 && side === Number(st.turn);
  const moves = useMemo(() => (myTurn ? checkersMoves(board, side, Number(st.chain_sq ?? 64)) : []), [board, side, myTurn, st.chain_sq]);
  const [sel, setSel] = useState(null);
  const [offer, setOffer] = useState(false);
  const [pending, setPending] = useState(null);
  const targets = moves.filter((m) => m.from === sel);
  const challenge = useMemo(() => checkersChallenge(st), [st]);
  const flip = side === 2;
  const tap = async (sq) => {
    const m = targets.find((t) => t.to === sq);
    if (m) {
      setPending(m);
      setSel(null);
      const ok = await run(m.kind, { from: m.from, to: m.to, offer: offer ? 1 : 0 }, 'move');
      if (!ok) setPending(null);
      return;
    }
    setSel(moves.some((t) => t.from === sq) ? sq : null);
  };
  const cells = [];
  for (let k = 0; k < 64; k += 1) {
    const r = flip ? Math.floor(k / 8) : 7 - Math.floor(k / 8);
    const c = flip ? 7 - (k % 8) : k % 8;
    const sq = r * 8 + c;
    const dark = (r + c) % 2 === 1;
    let p = board[sq];
    if (pending && sq === pending.from) p = 0;
    if (pending && sq === pending.to) p = board[pending.from];
    if (pending && pending.over === sq) p = 0;
    const can = moves.some((t) => t.from === sq);
    const target = targets.some((t) => t.to === sq);
    cells.push(
      <button
        key={sq}
        type="button"
        className={`cgp-sq${dark ? ' cgp-dark' : ''}${sel === sq ? ' cgp-sel' : ''}${target ? ' cgp-target' : ''}${can ? ' cgp-can' : ''}`}
        disabled={!dark || !!busy || (!can && !target)}
        onClick={() => tap(sq)}
        aria-label={`Square ${String.fromCharCode(97 + c)}${r + 1}${p ? `, ${owner(p) === 1 ? 'light' : 'dark'} ${p === 2 || p === 4 ? 'king' : 'piece'}` : ''}${target ? ', move here' : ''}`}
      >
        {p ? <span className={`cgp-piece cgp-p${owner(p)}${p === 2 || p === 4 ? ' cgp-king' : ''}${pending && sq === pending.to ? ' cgp-landing' : ''}`} /> : null}
      </button>,
    );
  }
  const opp = side ? 3 - side : 0;
  const offered = myTurn && opp && Number(st.draw_offer) === opp;
  const fileLetters = flip ? 'hgfedcba' : 'abcdefgh';
  const ranks = flip ? [1, 2, 3, 4, 5, 6, 7, 8] : [8, 7, 6, 5, 4, 3, 2, 1];
  return (
    <div className="cgp">
      <p className="cgp-status" aria-live="polite">{matchStatus('checkers', row, me)} Pieces: {Number(st.left1 ?? 12)} and {Number(st.left2 ?? 12)}.</p>
      <div className="cgp-rails">
        <div className="cgp-rails-ranks" aria-hidden="true">{ranks.map((n) => <span key={n}>{n}</span>)}</div>
        <div className="cgp-ck" role="grid" aria-label="Checkers board">{cells}</div>
        <div className="cgp-rails-files" aria-hidden="true">{[...fileLetters].map((f) => <span key={f}>{f}</span>)}</div>
      </div>
      {myTurn ? (
        <label className="cgp-check">
          <input type="checkbox" checked={offer} onChange={(e) => setOffer(e.target.checked)} />
          <span>Offer a draw with this move</span>
        </label>
      ) : null}
      <MatchActions
        row={row}
        st={st}
        side={side}
        me={me}
        busy={busy}
        run={run}
        extra={(
          <>
            {offered ? <Btn solid busy={busy} onClick={() => run('accept_draw')}>Accept the draw</Btn> : null}
            {challenge ? <Btn busy={busy} onClick={() => run('challenge', challenge)}>Prove a skipped capture</Btn> : null}
          </>
        )}
      />
      <Status msg={msg} />
    </div>
  );
}

const feeText = bps => (safeUint(bps) !== null && feePercent(bps)) || 'rate unavailable';

export function DeadSwitchPlay({ row }) {
  const st = row.state || {};
  const { me, busy, msg, run } = useRunner('dead_switch', row);
  const holder = me && st.holder_pk === me;
  const heir = me && st.heir_pk === me;
  const [days, setDays] = useState('');
  const [newHeir, setNewHeir] = useState('');
  const checkIn = () => {
    const p = {};
    if (days.trim()) {
      const d = Number(days);
      if (!Number.isFinite(d) || d <= 0) return;
      p.interval_daa = Math.round(d * 864000);
    }
    if (newHeir.trim()) {
      let h = newHeir.trim();
      if (h.startsWith('kaspa:')) {
        try { h = schnorrXonlyHexFromAddress(h); } catch { return; }
      }
      p.heir_pk = h.toLowerCase();
    }
    run('check_in', p, 'check in');
  };
  return (
    <div className="cgp">
      <div className="cgp-pulse" aria-hidden="true"><span /></div>
      <p className="cgp-status" aria-live="polite">{statusText('dead_switch', st, me)}</p>
      <dl className="cgp-dl">
        <div><dt>Holder</dt><dd className="cgp-mono">{String(st.holder_pk || '').slice(0, 12)}...{holder ? ' (you)' : ''}</dd></div>
        <div><dt>Heir</dt><dd className="cgp-mono">{String(st.heir_pk || '').slice(0, 12)}...{heir ? ' (you)' : ''}</dd></div>
        <div><dt>Interval</dt><dd>{Number(st.interval).toLocaleString('en-US')} DAA, {daaText(st.interval)}</dd></div>
      </dl>
      {holder ? (
        <div className="cgp-form">
          <label className="cgp-field"><span>New interval in days (optional)</span><input className="cgp-input" inputMode="decimal" value={days} onChange={(e) => setDays(e.target.value)} /></label>
          <label className="cgp-field"><span>New heir key (optional)</span><input className="cgp-input" value={newHeir} onChange={(e) => setNewHeir(e.target.value)} /></label>
        </div>
      ) : null}
      <div className="cgp-actions">
        {holder ? <Btn solid busy={busy} onClick={checkIn}>Check in</Btn> : null}
        {holder ? <Btn busy={busy} onClick={() => run('cancel')}>Cancel and take it back</Btn> : null}
        <Btn busy={busy} onClick={() => run('trigger')}>Pay the heir (after the deadline)</Btn>
      </div>
      <p className="cgp-fine">A check-in costs the network fee. Cancellation and payment to the heir both deduct the event fee ({feeText(st.fee_bps)}) and network fee from the balance.</p>
      <p className="cgp-fine">Paying the heir needs no key. The node accepts it only once the coin is older than the interval, so an early try is refused and costs nothing.</p>
      <Status msg={msg} />
    </div>
  );
}

export default function CovexGamePlay({ game, row }) {
  if (!row || !row.state || !row.current_coin) return null;
  if (row.current_coin.unspent !== true || (row.kind && game?.key && row.kind !== game.key) ||
      [row.network, row.current_coin.network].some(n => n !== undefined && n !== 'mainnet')) {
    return <p role="status">Check the current mainnet coin before taking action.</p>;
  }
  if (game?.key === 'connect4' || row.kind === 'connect4') return <Connect4Play row={row} />;
  if (game?.key === 'checkers' || row.kind === 'checkers') return <CheckersPlay row={row} />;
  if (game?.key === 'dead_switch' || row.kind === 'dead_switch') return <DeadSwitchPlay row={row} />;
  return null;
}
