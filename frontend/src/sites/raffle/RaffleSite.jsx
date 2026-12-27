import { participantTag } from '../../lib/activityLibrary.js';
// RaffleSite.jsx - the New Years Raffle site (, 2026-11-26).
//
// /studio/c/raffle lists every raffle on chain; /studio/c/raffle/:covenantId is one raffle: the live
// prize, tickets sold, the countdown, buy any number of tickets with your own Covex Wallet, your
// tickets, the draw proof, the winner and the creator fee panel. The covenant on Kaspa sells the
// tickets, draws the winner and pays it. This page only builds, shows and asks your wallet to sign.
import { ExplorerLink } from '../../components/ExplorerLink.jsx';
import { walletSignEntries } from '../../lib/p2shSignInputs.js';
import { useCallback, useEffect, useEffectEvent, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useWallet } from '../../components/WalletContext';
import { useTemplates } from '../../components/ExploreCovenantGames.jsx';
import { CreatorFeePanel, GameRunMessage, useGameRunner } from '../../components/GamePlay.jsx';
import { schnorrXonlyHexFromAddress } from '../../lib/multiparty/kaspaAddress.js';
import { estimateSpendFee, fetchWalletCoins, postJson, spendBroadcastBody, spendRequest } from '../../lib/gamePlay.js';
import { randomHex32 } from '../../lib/commitReveal.js';
import { loadReceipts, saveReceipt } from '../../lib/eventSteps.js';
import { postUntilOnChain, receiptPath, syncSavedReceipts } from '../../lib/receiptSync.js';
import { openWallet } from '../SiteCreateFlow.jsx';
import SiteBackBar from '../SiteBackBar.jsx';
import RaffleArt from './RaffleArt.jsx';
import { BUY_FEE_SOMPI, RECEIPT_SOMPI, PHASE, coinsFor, kas, raffleFacts, raffleName, secondsToClose, short, splitTime, ticketOf } from './raffleMath.js';
import { formatDaaDeadline, formatUtcEstimate } from '../../lib/daa.js';
import { useGameClock } from '../../lib/gameClock.js';
import { setPageTitleOverride, clearPageTitleOverride } from '../../lib/pageTitle.js';
import { ChainId } from '../../components/ChainId.jsx';
import CovenantDetails from '../../components/details/CovenantDetails.jsx';
import './raffle.css';
import '../eventMotion.css';


/** Primary on-chain DAA target, plus a secondary UTC estimate. Never a visitor timezone, never a city. */
function drawDeadline(f, daa, nowMs) {
  if (f?.closeDaa) return formatDaaDeadline(f.closeDaa, daa, nowMs);
  return { daa: '', utc: '', line: '' };
}

const MAX_BUY = 10000;

function useMe() {
  const w = useWallet();
  const xonly = useMemo(() => { try { return w.address ? schnorrXonlyHexFromAddress(w.address) : ''; } catch { return ''; } }, [w.address]);
  return { ...w, xonly };
}

function Status({ runner }) {
  if (runner.stage === 'idle') return null;
  return (
    <div className={`rf-run rf-run-${runner.stage}`} role={runner.stage === 'error' ? 'alert' : 'status'} aria-live="polite">
      <GameRunMessage runner={runner} />
      {runner.cancel ? <button type="button" className="rf-btn rf-btn-wide" onClick={runner.cancel}>Cancel</button> : null}
      {runner.retry ? <button type="button" className="rf-btn rf-btn-gold rf-btn-wide" onClick={runner.retry}>Retry Sign</button> : null}
      {runner.ready ? <button type="button" className="rf-btn rf-btn-gold rf-btn-wide" onClick={runner.send}>Send</button> : null}
    </div>
  );
}

function Countdown({ seconds, phase }) {
  if (phase !== 0) return null;
  if (seconds == null) return <p className="rf-fine" role="status">Clock unavailable. Checking the chain again.</p>;
  const t = splitTime(seconds);
  const cell = (v, l) => (
    <div className="rf-cd-cell"><span className="rf-cd-num">{String(v).padStart(2, '0')}</span><span className="rf-cd-lab">{l}</span></div>
  );
  return (
    <div className="rf-cd" aria-label="Time until the draw">
      {cell(t.d, 'days')}{cell(t.h, 'hours')}{cell(t.m, 'minutes')}{cell(t.s, 'seconds')}
    </div>
  );
}

/** Buy any number of tickets: one receipt coin per buy holds your ticket numbers. */
function BuyPanel({ row, f, me, runner, onBought }) {
  const [count, setCount] = useState(1);
  const n = Math.max(1, Math.min(MAX_BUY, Math.floor(Number(count) || 1)));
  const total = n * f.ticket + RECEIPT_SOMPI + BUY_FEE_SOMPI;
  const buy = () => runner.run(`Buy ${n} ${n === 1 ? 'ticket' : 'tickets'}`, async ({ signing, checking }) => {
    if (!me.address || !me.xonly) throw new Error('Connect Covex Wallet first.');
    const coin = row.current_coin || {};
    const r = await postJson('/events/templates/raffle/prepare-deposit', {
      covenant_id: row.covenant_id, coin_tx_id: coin.tx_id, coin_index: Number(coin.index || 0), coin_value_sompi: Number(coin.value_sompi),
      redeem_hex: row.redeem_hex, choice: f.tickets, amount: n, owner_pk_hex: me.xonly, salt_hex: randomHex32(),
    });
    if (!r.ok || !r.body?.success) throw new Error(r.body?.error || 'The server did not build this buy.');
    const plan = r.body;
    const available = await fetchWalletCoins(me.address, me.xonly);
    let fee = BUY_FEE_SOMPI;
    let coins;
    for (let attempt = 0; attempt <= 6; attempt++) {
      const need = n * f.ticket + RECEIPT_SOMPI + fee;
      if (!Number.isSafeInteger(need)) throw new Error('The ticket amount is outside the exact payment range.');
      coins = coinsFor(available, need);
      if (!coins) throw new Error(`Your wallet needs ${kas(need + 20000000)} or more in up to 6 coins for the tickets, the refundable ticket stub and the network fee.`);
      const required = estimateSpendFee(plan, { extraInputs: coins.length });
      if (required <= fee) break;
      fee = required;
      if (attempt === 6) throw new Error('The fee could not be calculated. Refresh the raffle before signing.');
    }
    const req = spendRequest(plan, { coins, xonly: me.xonly, coinCovenantId: row.covenant_id, game: 'New Years Raffle', networkFee: fee });
    signing();
    const signed = await me.signTransactionInputs(req.txJsonString, walletSignEntries(req.options.signInputs), { covexReview: req.options.covexReview }, signing.signal);
    checking();
    const check = spendBroadcastBody(plan, signed, { txJsonString: req.txJsonString, xonly: me.xonly, address: me.address, checkOnly: true });
    const succ = plan.outputs?.[0];
    return {
      reply: await postJson('/covenant/broadcast', check, undefined, { accountAddress: me.address }),
      send: () => postJson('/covenant/broadcast', { ...check, check_only: undefined }, undefined, { accountAddress: me.address }),
      after: async (txid) => {
        if (!txid) return;
        const rc = plan.outputs?.[1];
        if (rc?.redeem_hex) {
          const rec = { tx_id: txid, index: 1, value_sompi: Number(rc.value_sompi), redeem_hex: rc.redeem_hex };
          saveReceipt({ network: 'mainnet', participant: participantTag(me.xonly), kind: 'raffle', covenant_id: row.covenant_id, ...rec });
          postUntilOnChain(receiptPath('raffle', row.covenant_id), rec).catch(() => {});
        }
        if (succ?.redeem_hex) postUntilOnChain(`/events/templates/raffle/instances/${row.covenant_id}/observe`, { tx_id: txid, index: 0, redeem_hex: succ.redeem_hex, value_sompi: Number(succ.value_sompi) }).catch(() => {});
        onBought?.();
      },
    };
  });
  return (
    <section className="rf-card rf-buy" aria-label="Buy tickets">
      <h2 className="rf-h2">Get your tickets</h2>
      <p className="rf-lede">{kas(f.ticket)} a ticket. Buy as many as you like. Every ticket is one more chance at the whole prize.</p>
      <div className="rf-qty">
        <button type="button" className="rf-btn rf-btn-round" aria-label="One less" onClick={() => setCount(Math.max(1, n - 1))}>−</button>
        <input className="rf-qty-in" inputMode="numeric" aria-label="Number of tickets" value={count} onChange={(e) => setCount(e.target.value.replace(/[^0-9]/g, '').slice(0, 5))} />
        <button type="button" className="rf-btn rf-btn-round" aria-label="One more" onClick={() => setCount(Math.min(MAX_BUY, n + 1))}>+</button>
      </div>
      <div className="rf-chips">
        {[1, 5, 10, 25, 100].map((q) => <button key={q} type="button" className={`rf-chip${n === q ? ' rf-chip-on' : ''}`} onClick={() => setCount(q)}>{q}</button>)}
      </div>
      <dl className="rf-sum">
        <div><dt>Tickets</dt><dd>{n} × {kas(f.ticket)} = {kas(n * f.ticket)}</dd></div>
        <div><dt>Ticket stub</dt><dd>{kas(RECEIPT_SOMPI)}, back to you after the draw</dd></div>
        <div><dt>Network fee</dt><dd>about {kas(BUY_FEE_SOMPI, 3)}</dd></div>
        <div className="rf-sum-total"><dt>You pay</dt><dd>{kas(total, 3)}</dd></div>
      </dl>
      {me.address ? (
        <button type="button" className="rf-btn rf-btn-gold rf-btn-wide" disabled={runner.busy} onClick={buy}>Buy {n} {n === 1 ? 'ticket' : 'tickets'}</button>
      ) : (
        <button type="button" className="rf-btn rf-btn-gold rf-btn-wide" onClick={openWallet}>Connect Covex Wallet</button>
      )}
      <p className="rf-fine">Your wallet shows the transaction, the covenant on Kaspa checks it, and nothing is sent until you tap Send. If purchases overlap, refresh the raffle and check your tickets and transaction history before continuing.</p>
    </section>
  );
}

function MyTickets({ f, row, me }) {
  const local = useMemo(() => me.xonly ? loadReceipts(row.covenant_id).map(ticketOf).filter(Boolean) : [], [me.xonly, row]);
  const mine = useMemo(() => {
    const m = new Map();
    for (const t of [...f.tks, ...local]) if (t.owner === me.xonly) m.set(`${t.receipt.tx_id}:${t.receipt.index}`, t);
    return [...m.values()].sort((a, b) => a.first - b.first);
  }, [f.tks, local, me.xonly]);
  if (!me.xonly) return null;
  const count = mine.reduce((s, t) => s + t.count, 0);
  return (
    <section className="rf-card" aria-label="My tickets">
      <h2 className="rf-h2">My tickets</h2>
      {mine.length ? (
        <>
          <p className="rf-lede">{count} {count === 1 ? 'ticket' : 'tickets'}{f.tickets ? `, a ${((100 * count) / f.tickets).toFixed(count / f.tickets < 0.01 ? 2 : 1)}% chance` : ''}.</p>
          <ul className="rf-stubs">
            {mine.map((t) => {
              const won = f.win != null && t.first <= f.win && f.win < t.first + t.count;
              return (
                <li key={`${t.receipt.tx_id}:${t.receipt.index}`} className={`rf-stub${won ? ' rf-stub-won' : ''}`}>
                  <span className="rf-stub-no">#{t.first + 1}{t.count > 1 ? ` to #${t.first + t.count}` : ''}</span>
                  <span className="rf-stub-meta">{t.count} {t.count === 1 ? 'ticket' : 'tickets'}{won ? ', WINNER' : ''}</span>
                </li>
              );
            })}
          </ul>
        </>
      ) : <p className="rf-lede">No tickets in this raffle yet from this wallet.</p>}
    </section>
  );
}

function Winner({ f, network }) {
  if (f.phase === 6) return (
    <section className="rf-card rf-winner" aria-label="Refund"><h2 className="rf-h2">Refunds open</h2><p className="rf-lede">{f.tickets < 2 ? 'Fewer than two tickets were sold, so there is nothing to draw.' : 'The draw did not complete in time.'} Every ticket goes back in full with its stub. The payout sender returns them one by one; nobody needs to sign.</p></section>
  );
  if (f.win == null) return null;
  return (
    <section className="rf-card rf-winner" aria-label="The winner">
      <p className="rf-kicker">The covenant drew</p>
      <p className="rf-win-no">Ticket #{f.win + 1}</p>
      <p className="rf-lede">{f.winner ? <>held by <ExplorerLink kind="address" value={f.winner.owner} network={network} className="rf-mono">{short(f.winner.owner, 8)}</ExplorerLink></> : 'held by the buyer of that ticket'}. {f.phase === 5 ? `Paid ${kas(f.prize)} to the winner's own key.` : `The payout of ${kas(f.prize)} goes to that key automatically.`}</p>
    </section>
  );
}

function Proof({ f }) {
  const steps = [
    ['Locked secret', `Before the first sale the creator locked in a fingerprint of a secret number: ${short(f.commit, 10)}. It cannot be changed later.`],
    ['Every buyer adds luck', `Each buy mixes the buyer's own random salt into the draw seed. Right now it reads ${short(f.entropy, 10)}.`],
    ['A price nobody knows yet', f.propTs ? `The first signed KAS price round after the draw time, at ${formatUtcEstimate(f.propTs)}, fingerprint ${short(f.roundHash, 10)}. The script checks the price signature itself, and anyone may swap in an earlier round.` : 'After sales close, the first signed KAS price round after the draw time is added. Nobody can know that price while tickets are on sale.'],
    ['The reveal', 'The secret is revealed and the covenant computes the winner: the first 7 bytes of blake2b(secret, buyer salts, price round), divided by the number of tickets. The remainder is the winning ticket.'],
  ];
  return (
    <section className="rf-card rf-proof" aria-label="How the draw is fair">
      <h2 className="rf-h2">How the draw stays fair</h2>
      <ol className="rf-steps">
        {steps.map(([h, p], i) => <li key={h} className={i < 1 || (i === 1 && f.tickets) || (i === 2 && f.propTs) || (i === 3 && f.win != null) ? 'rf-step-done' : ''}><strong>{h}</strong><span>{p}</span></li>)}
      </ol>
      <p className="rf-fine">The creator cannot steer it: the price round comes after the sales close. The oracle cannot steer it: it never sees the secret. If the secret is not revealed in time, or no price round arrives, every ticket is refunded in full. No person decides the winner; the Kaspa script does all of it.</p>
    </section>
  );
}

// the raffle fee is paid to the event's one fee vault (a keyless sweep once
// every ticket stub is back). Only the event creator withdraws from that vault: the shared Event fee
// vault panel (99.9% keeps the event open, 100% closes it only with no live raffle and no locked KAS).
function CreatorPanel({ f, me, rows }) {
  const pct = `${f.feeBps / 100}%`;
  const mineRaffle = me.xonly && me.xonly === f.owner;
  return (
    <>
      {mineRaffle ? (
        <section className="rf-card rf-creator" aria-label="Your raffle fee">
          <p className="rf-kicker">Creator panel</p>
          <h2 className="rf-h2">Your {pct} fee</h2>
          <p className="rf-lede">{f.phase === 5 ? `${kas(f.value)} is on its way to your event fee vault (sent by the keyless payout sender once every ticket stub is back).` : f.phase === 6 ? 'This raffle is refunding. Every ticket goes back in full; only the unused step reserve goes to your event fee vault.' : `${kas(f.fee)} so far (${pct} of ${kas(f.money)} in tickets). After the draw it goes to your event fee vault.`}</p>
          <p className="rf-fine">The covenant pays the fee only to the event fee vault. Only your key can take it from there.</p>
        </section>
      ) : null}
      <div className="rf-vault"><CreatorFeePanel kind="raffle" rows={rows} /></div>
    </>
  );
}

function Lobby({ rows, selected }) {
  if (rows.length < 2 && selected) return null;
  return (
    <section className="rf-card rf-lobby" aria-label="All raffles">
      <h2 className="rf-h2">Raffles on chain</h2>
      {rows.length ? (
        <ul className="rf-lobby-list">
          {rows.map((r) => { const f = raffleFacts(r); return (
            <li key={r.covenant_id} className={r.covenant_id === selected ? 'rf-lobby-on' : ''}>
              <Link to={`/studio/c/raffle/${r.covenant_id}`} className="rf-lobby-row">
                <span className="rf-lobby-name">{raffleName(r)}</span>
                <span className="rf-lobby-meta">{PHASE[f.phase] || 'Finished'}, prize {kas(f.prize)}, {f.tickets} tickets</span>
                <span className="rf-lobby-go">{f.phase === 0 ? 'Buy tickets' : 'Open'}</span>
              </Link>
            </li>
          ); })}
        </ul>
      ) : <p className="rf-lede">No raffle is on chain right now.</p>}
    </section>
  );
}

export default function RaffleSite() {
  const { covenantId } = useParams();
  const { body, loading, error, clock } = useTemplates();
  const me = useMe();
  const runner = useGameRunner();
  const { daa, nowMs } = useGameClock(clock);
  const tpl = (body?.templates || []).find((t) => t?.kind === 'raffle');
  const rows = useMemo(() => [...(tpl?.instances?.active || []), ...(tpl?.instances?.waiting || []), ...(tpl?.instances?.finished || [])], [tpl]);
  const row = rows.find((r) => r.covenant_id === covenantId) || (!covenantId ? rows.find((r) => Number(r?.state?.phase) === 0) || rows[0] : null);
  const f = row ? raffleFacts(row) : null;
  const left = f ? secondsToClose(f, daa) : null;
  const draw = f && f.phase === 0 ? drawDeadline(f, daa, nowMs) : { daa: '', utc: '' };
  const refresh = useCallback(() => {}, []);
  const name = row ? raffleName(row) : 'New Years Raffle';
  // The index can replace a receipt without changing its row count.
  // Trigger reconciliation on a different set, never on a clock tick or
  // an unchanged poll. Read the corresponding current row when it changes.
  const listed = useMemo(() => JSON.stringify((row?.receipts || [])
    .map(r => [r?.tx_id, Number(r?.index ?? 1)]).sort()), [row?.receipts]);
  const syncReceipts = useEffectEvent(() => {
    if (row?.covenant_id) syncSavedReceipts('raffle', row).catch(() => {});
  });
  useEffect(() => { syncReceipts(); }, [row?.covenant_id, listed]);
  useEffect(() => {
    setPageTitleOverride([name]);
    return () => clearPageTitleOverride();
  }, [name]);
  return (
    <div className="rf-site" data-theme="raffle">
      <SiteBackBar details={<CovenantDetails kind="raffle" row={row} title={name} />} />
      <header className="rf-hero">
        <RaffleArt />
        <div className="rf-hero-in">
          <p className="rf-kicker">Kaspa covenant raffle, one ticket wins the whole prize</p>
          <h1 className="rf-title">{name}</h1>
          {f ? (
            <>
              <p className="rf-pot-lab">{f.phase === 5 ? 'Prize paid' : f.phase === 6 ? 'Refunds open' : f.phase >= 1 ? 'Final prize' : daa == null ? 'Last indexed prize' : 'Prize right now'}</p>
              <p className="rf-pot">{kas(f.prize)}</p>
              <p className="rf-sub">{f.tickets} {f.tickets === 1 ? 'ticket' : 'tickets'} sold, {f.buyers} {f.buyers === 1 ? 'buyer' : 'buyers'}, {kas(f.ticket)} a ticket</p>
              <p className="rf-phase">{daa == null && f.phase === 0 ? 'Last indexed during ticket sales' : PHASE[f.phase] || 'Finished'}</p>
              <Countdown seconds={left} phase={f.phase} />
              {draw.daa ? <p className="rf-fine rf-when">The draw: {draw.daa}{draw.utc ? `, ${draw.utc}` : ''}. Sales close at the draw.</p> : null}
            </>
          ) : <p className="rf-sub">{loading ? 'Reading the chain...' : error || 'No raffle is on chain yet.'}</p>}
        </div>
      </header>
      <main className="rf-main">
        {f ? (
          <div className="rf-grid">
            <div className="rf-col">
              {f.phase === 0 ? <BuyPanel row={row} f={f} me={me} runner={runner} onBought={refresh} /> : null}
              <Status runner={runner} />
              <Winner f={f} network={row?.network ?? 'mainnet'} />
              <MyTickets f={f} row={row} me={me} />
              <CreatorPanel f={f} me={me} rows={rows} />
            </div>
            <div className="rf-col">
              <Proof f={f} />
              <section className="rf-card" aria-label="The rules">
                <h2 className="rf-h2">The rules, enforced on Kaspa</h2>
                <ul className="rf-rules">
                  <li>Every ticket costs exactly {kas(f.ticket)}. The script refuses any other amount.</li>
                  <li>Unlimited tickets. Each buy gets a stub coin with its ticket numbers and your key.</li>
                  <li>One ticket wins. The winner gets {100 - f.feeBps / 100}% of all ticket money, sent to their own key by the keyless payout sender.</li>
                  <li>{f.feeBps / 100}% is the event fee, set when the event was published. After the draw the covenant sends it to the event fee vault, and only the event creator can withdraw it.</li>
                  <li>Ticket stubs ({kas(RECEIPT_SOMPI)} each) go back to every buyer after the draw.</li>
                  <li>Fewer than two tickets, no price round, or no reveal: every ticket is refunded in full.</li>
                </ul>
                <p className="rf-fine">Covenant <ChainId value={row.covenant_id} kind="id" /></p>
              </section>
              <Lobby rows={rows} selected={row?.covenant_id} />
            </div>
          </div>
        ) : <Lobby rows={rows} selected={null} />}
      </main>
    </div>
  );
}
