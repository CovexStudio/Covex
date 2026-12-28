// Historical built-in raffles can settle. New purchases are permanently retired.
import { ExplorerLink } from '../../components/ExplorerLink.jsx';
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useWallet } from '../../components/WalletContext';
import { useTemplates } from '../../components/ExploreCovenantGames.jsx';
import { CreatorFeePanel } from '../../components/GamePlay.jsx';
import { schnorrXonlyHexFromAddress } from '../../lib/multiparty/kaspaAddress.js';
import { loadReceipts } from '../../lib/eventSteps.js';
import SiteBackBar from '../SiteBackBar.jsx';
import RaffleArt from './RaffleArt.jsx';
import { receiptBody, receiptPath } from '../../lib/receiptSync.js';
import { postJson } from '../../lib/gamePlay.js';
import { RECEIPT_SOMPI, PHASE, kas, raffleFacts, raffleName, secondsToClose, short, splitTime, receiptTickets, ticketBalance, hasTicketTerms, stubRecord, stubReturn } from './raffleMath.js';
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


function useMe() {
  const w = useWallet();
  const xonly = useMemo(() => { try { return w.address ? schnorrXonlyHexFromAddress(w.address) : ''; } catch { return ''; } }, [w.address]);
  return { ...w, xonly };
}

function Countdown({ seconds, phase }) {
  if (phase !== 0) return null;
  if (seconds == null) return <p className="rf-fine" role="status">Clock unavailable. Checking the chain again.</p>;
  const t = splitTime(seconds);
  const cell = (v, l) => (
    <div className="rf-cd-cell"><span className="rf-cd-num">{String(v).padStart(2, '0')}</span><span className="rf-cd-lab">{l}</span></div>
  );
  return (
    <div className="rf-cd" aria-label="Time until the earliest seal">
      {cell(t.d, 'days')}{cell(t.h, 'hours')}{cell(t.m, 'minutes')}{cell(t.s, 'seconds')}
    </div>
  );
}

function Records({ f, row, daa, refresh }) {
  const status = f ? ticketBalance(row, f, daa) : 'unavailable';
  const receipts = f?.receipts;
  return (
    <section className="rf-card" aria-label="Ticket records">
      <h2 className="rf-h2">Ticket records</h2>
      <p className="rf-lede">This older raffle accepts no new purchases. Keep your receipt until you’ve checked the return in your transaction history.</p>
      {status === 'current' ? (
        <dl className="rf-sum">
          <div><dt>Event balance</dt><dd>{kas(f.value)}</dd></div>
          {f.phase !== 6 && <div><dt>Event fee</dt><dd>{kas(f.fee)} ({f.feeBps / 100}%)</dd></div>}
          <div><dt>Receipts</dt><dd>{receipts == null ? 'Count unavailable' : receipts === 0 ? 'No outstanding stubs' : `${receipts} outstanding ${receipts === 1 ? 'stub' : 'stubs'}`}</dd></div>
          <div><dt>Last transaction</dt><dd><ExplorerLink kind="txid" value={row.current_coin.tx_id} network="mainnet" className="rf-mono">{short(row.current_coin.tx_id)}</ExplorerLink></dd></div>
        </dl>
      ) : status === 'spent' ? (
        <p role="status">Output spent. Check the spending transaction for a return or a successor.</p>
      ) : (
        <div><p role="status">Balance unavailable. Keep the receipt and check again.</p>
          <button type="button" className="rf-btn rf-btn-ghost" onClick={refresh}>Refresh balance</button>
        </div>
      )}
      <p className="rf-fine">A stub holds {kas(RECEIPT_SOMPI)}. Network fees may reduce the return. If records disagree, refresh the raffle and check your tickets and transaction history.</p>
      <p className="rf-fine">A return spends the event output and the matching stub together. The general recovery tool cannot release a raffle stub on its own.</p>
      <Link to="/recover" className="rf-recovery">Other recovery tools</Link>
    </section>
  );
}

function RegisterStub({receipt, covenantId, refresh}) {
  const [status, setStatus] = useState('idle');
  async function register() {
    setStatus('checking');
    try {
      const result = await postJson(receiptPath('raffle', covenantId), receiptBody(receipt));
      if (!result.ok || result.body?.success !== true || result.body.covenant_id !== covenantId ||
          result.body.tx_id !== receipt.tx_id || result.body.index !== receipt.index) throw new Error();
      setStatus('accepted');
      refresh();
    } catch { setStatus('unavailable'); }
  }
  return (
    <div>
      <p className="rf-fine">Send the public output and its script to the Covex index for a coin check. This cannot spend the stub.</p>
      {status === 'accepted' ? <p role="status">Check accepted. Look for an indexed stub and verify the transaction separately.</p> : (
        <button type="button" className="rf-btn rf-btn-ghost" onClick={register} disabled={status === 'checking'}>{status === 'checking' ? 'Checking receipt…' : 'Register saved receipt'}</button>
      )}
      {status === 'unavailable' && <p role="status">The receipt could not be confirmed. Keep your copy and check the transaction.</p>}
    </div>
  );
}

function StubDetails({ row, receipt, outcome }) {
  const record = stubRecord(row, receipt);
  if (!record) return null;
  return (
    <div>
      {outcome && <p className="rf-fine">The contract allows {kas(outcome.minimum)} to {kas(outcome.gross)} after fees. Verify the actual return in your history.</p>}
      <a className="rf-recovery" href={'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(record))}
         download={`raffle-${receipt.tx_id}-${receipt.index}.json`}>Save both output records</a>
      <p className="rf-fine">This copy contains public scripts and output IDs. Recheck both outputs before relying on it.</p>
    </div>
  );
}

function MyTickets({ f, row, covenantId, me, refresh, current }) {
  const indexed = f?.tks;
  const receipts = row?.receipts;
  const outpoints = useMemo(() => JSON.stringify((Array.isArray(receipts) ? receipts : [])
    .map(r => [r?.tx_id, r?.index]).sort()), [receipts]);
  const saved = useMemo(() => {
    const listed = new Set(JSON.parse(outpoints).map(([id,index]) => String(id).toLowerCase() + ':' + index));
    return receiptTickets(loadReceipts(covenantId), covenantId, me.xonly, f?.template)
      .map(t => ({...t, listed: listed.has(t.receipt.tx_id + ':' + t.receipt.index)}));
  }, [covenantId, outpoints, me.xonly, f?.template]);
  const mine = useMemo(() => {
    if (!me.xonly) return [];
    const m = new Map();
    for (const t of saved) m.set(`${t.receipt.tx_id}:${t.receipt.index}`, { ...t, localOnly:true });
    for (const t of indexed || []) {
      const key = t.receipt.tx_id + ':' + t.receipt.index;
      const local = m.get(key);
      if (local && local.receipt.redeem_hex !== t.receipt.redeem_hex) {
        m.set(key, {...local, conflict:true});
      } else m.set(key, t);
    }
    return [...m.values()].filter(t=>t.owner===me.xonly).sort((a, b) => a.first - b.first);
  }, [saved, indexed, me.xonly]);
  if (!me.xonly) return null;
  return (
    <section className="rf-card" aria-label="My tickets">
      <h2 className="rf-h2">My tickets</h2>
      <p className="rf-lede">Only matching stubs appear here. The index can be incomplete and a local receipt alone cannot confirm a purchase or return.</p>
      {mine.length ? (
        <ul className="rf-stubs">
          {mine.map(({first,count,receipt,localOnly,matches,conflict,listed}) => (
            <li key={receipt.tx_id + ':' + receipt.index} className="rf-stub">
              <span className="rf-stub-no">#{first + 1}{count > 1 ? ` to #${first + count}` : ''}</span>
              <span className="rf-stub-meta">{conflict || (localOnly && listed) ? 'Conflicting receipt. Check the transaction.' : !matches ? 'Saved locally, script unverified' : localOnly ? 'Saved locally' : 'Indexed stub'}</span>
              <ExplorerLink kind="txid" value={receipt.tx_id} network="mainnet" className="rf-mono">{short(receipt.tx_id)} · output {receipt.index}</ExplorerLink>
              {current && matches && !conflict && (!localOnly || !listed) && <StubDetails row={row} receipt={receipt} outcome={localOnly ? null : stubReturn(f,{first,count})} />}
              {localOnly && !listed && current && f.receipts > 0 && count <= f.tickets && matches && !conflict && !receipt.submitted_tx_id && <RegisterStub receipt={receipt} covenantId={covenantId} refresh={refresh} />}
            </li>
          ))}
        </ul>
      ) : <p className="rf-lede">No matching stubs found here. Check your wallet history for any spent or missing receipts.</p>}
    </section>
  );
}

function Winner({ f }) {
  if (f.phase === 6 && f.receipts === 0) return null;
  if (f.phase === 6) return (
    <section className="rf-card rf-winner" aria-label="Refund"><h2 className="rf-h2">Refunds open</h2><p className="rf-lede">The ticket count falls as returns settle. Check the return for each ticket stub. A refund phase alone does not confirm that your return arrived.</p></section>
  );
  if (f.win == null) return null;
  return (
    <section className="rf-card rf-winner" aria-label="The winner">
      <p className="rf-kicker">The covenant drew</p>
      <p className="rf-win-no">Ticket #{f.win + 1}</p>
      <p className="rf-lede">{f.winner ? <>held by the key <ChainId kind="id" value={f.winner.owner} /></> : 'held by the buyer of that ticket'}. {f.phase === 5 ? `The draw has settled. The amount before the ticket stub and network fee was ${kas(f.prize)}.` : `The payout is pending. The share before the ticket stub and network fee is ${kas(f.prize)}.`}</p>
    </section>
  );
}

function Proof({ f }) {
  const steps = [
    ['Locked secret', `Before the first sale the creator locked in a fingerprint of a secret number: ${short(f.commit, 10)}. It cannot be changed later.`],
    ['Ticket purchases', `Each buy mixes the buyer's own random salt into the draw seed. Right now it reads ${short(f.entropy, 10)}.`],
    ['Price round', f.propTs ? `A signed KAS price round proposed at ${formatUtcEstimate(f.propTs)}, fingerprint ${short(f.roundHash, 10)}. The script checks the price signature itself, and an earlier valid round can replace it before finalization.` : 'After sealing, a signed price round is proposed. An earlier eligible round can replace it until finalization.'],
    ['The reveal', 'The secret is revealed and the covenant computes the winner: the first 7 bytes of blake2b(secret, buyer salts, price round), divided by the number of tickets. The remainder is the winning ticket.'],
  ];
  return (
    <section className="rf-card rf-proof" aria-label="Draw rules">
      <h2 className="rf-h2">How the draw works</h2>
      <ol className="rf-steps">
        {steps.map(([h, p], i) => <li key={h} className={i < 1 || (i === 1 && f.tickets) || (i === 2 && f.propTs) || (i === 3 && f.win != null) ? 'rf-step-done' : ''}><strong>{h}</strong><span>{p}</span></li>)}
      </ol>
      <p className="rf-fine">The draw needs both a signed price round and the creator’s secret. If either is missing at the deadline, the raffle can enter refunds. Keep your receipt until you verify the return. The network fee can reduce the amount received.</p>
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
          <p className="rf-lede">{f.phase === 5 ? `The last recorded balance was ${kas(f.value)}. Check the vault separately after the remaining ticket stubs are returned.` : f.phase === 6 ? 'Refunds are open. Only the unused reserve can go to your fee vault after all stubs are returned.' : `${kas(f.fee)} so far (${pct} of ${kas(f.money)} in tickets). After the draw it goes to your event fee vault.`}</p>
          <p className="rf-fine">The covenant pays the fee only to the event fee vault. Only your key can take it from there.</p>
        </section>
      ) : null}
      <div className="rf-vault"><CreatorFeePanel kind="raffle" rows={rows} /></div>
    </>
  );
}

function Lobby({ rows, selected, daa }) {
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
                <span className="rf-lobby-meta">{!hasTicketTerms(f) ? 'Ticket terms unavailable' : ticketBalance(r,f,daa) !== 'current' ? 'Last indexed · ' + PHASE[f.phase] : f.phase === 6 ? (f.receipts === 0 ? 'No outstanding stubs' : 'Refunds open') : PHASE[f.phase] + ', ' + kas(f.prize) + ' before network fees'}</span>
                <span className="rf-lobby-go">Open</span>
              </Link>
            </li>
          ); })}
        </ul>
      ) : <p className="rf-lede">No raffles are listed in this reading.</p>}
    </section>
  );
}

export default function RaffleSite() {
  const { covenantId } = useParams();
  const { body, loading, error, clock, refresh } = useTemplates();
  const me = useMe();
  const { daa, nowMs } = useGameClock(clock);
  const tpl = (Array.isArray(body?.templates) ? body.templates : []).find((t) => t?.kind === 'raffle');
  const rows = useMemo(() => ['active','waiting','finished']
    .flatMap(bucket => Array.isArray(tpl?.instances?.[bucket]) ? tpl.instances[bucket] : [])
    .filter(r => typeof r?.covenant_id === 'string' && /^[a-f0-9]{64}$/.test(r.covenant_id)), [tpl]);
  const row = rows.find(r => r.covenant_id === covenantId);
  const facts = useMemo(() => row ? raffleFacts(row) : null, [row]);
  const f = hasTicketTerms(facts) ? facts : null;
  const current = !!f && ticketBalance(row, f, daa) === 'current';
  const left = f ? secondsToClose(f, daa) : null;
  const draw = f && f.phase === 0 ? drawDeadline(f, daa, nowMs) : { daa: '', utc: '' };
  const name = row ? raffleName(row) : 'Raffle';
  useEffect(() => {
    setPageTitleOverride([name]);
    return () => clearPageTitleOverride();
  }, [name]);
  return (
    <div className="rf-site" data-theme="raffle">
      <SiteBackBar details={row ? <CovenantDetails kind="raffle" row={row} title={name} /> : null} />
      <header className="rf-hero">
        <RaffleArt />
        <div className="rf-hero-in">
          <p className="rf-kicker">Kaspa covenant raffle, one ticket wins the whole prize</p>
          <h1 className="rf-title">{name}</h1>
          {f ? (
            <>
              <p className="rf-value-label">{!current ? 'Last indexed amount' : f.phase === 6 ? 'Ticket value awaiting return' : f.phase === 5 ? 'Winning share before network fees' : f.phase >= 1 ? 'Final draw amount' : 'Current draw amount'}</p>
              <p className="rf-value">{kas(f.phase === 6 ? f.money : f.prize)}</p>
              <p className="rf-sub">{f.tickets} {f.tickets === 1 ? 'ticket' : 'tickets'} {f.phase === 6 ? 'remaining' : 'sold'}, {f.buyers} {f.buyers === 1 ? 'indexed buyer' : 'indexed buyers'}, {kas(f.ticket)} a ticket</p>
              <p className="rf-phase">{!current ? 'Last indexed · ' + PHASE[f.phase] : f.phase === 6 && f.receipts === 0 ? 'No outstanding stubs' : PHASE[f.phase]}</p>
              <Countdown seconds={left} phase={f.phase} />
              {draw.daa ? <p className="rf-fine rf-when">Earliest seal at {draw.daa}{draw.utc ? `, ${draw.utc}` : ''}. The draw follows separate price and reveal steps.</p> : null}
            </>
          ) : <p className="rf-sub">{loading ? 'Reading the chain...' : error || (facts?.payoutOverflow ? 'The payout exceeds the script’s number limit. Keep your receipt and check the transaction history.' : row ? 'Ticket terms unavailable. Refresh to check the event again.' : 'This event could not be found.')}</p>}
        </div>
      </header>
      <main className="rf-main">
        {f ? (
          <div className="rf-grid">
            <div className="rf-col">
              <Records f={f} row={row} daa={daa} refresh={refresh} />
              {current && <Winner f={f} />}
              <MyTickets key={me.xonly + covenantId} f={facts} row={row} current={current} covenantId={covenantId} me={me} refresh={refresh} />
              {current && <CreatorPanel f={f} me={me} rows={rows} />}
            </div>
            <div className="rf-col">
              <Proof f={f} />
              <section className="rf-card" aria-label="The rules">
                <h2 className="rf-h2">The rules, enforced on Kaspa</h2>
                <ul className="rf-rules">
                  <li>Every ticket costs exactly {kas(f.ticket)}. The script refuses any other amount.</li>
                  <li>Up to 100,000,000 tickets can be issued. Each purchase creates a stub coin with its ticket numbers and your key.</li>
                  <li>The winning share is the ticket total less the event fee. The payout includes the winning stub and deducts the network fee.</li>
                  <li>{f.feeBps / 100}% is the event fee, set when the event was published. After the draw the covenant sends it to the event fee vault, and only the event creator can withdraw it.</li>
                  <li>Each purchase locks {kas(RECEIPT_SOMPI)} in a stub. A network fee can reduce its return.</li>
                  <li>A sale with fewer than two tickets, a missing price round or a missed reveal can enter refunds.</li>
                </ul>
                <p className="rf-fine">Covenant <ChainId value={row.covenant_id} kind="id" /></p>
              </section>
              <Lobby daa={daa} rows={rows} selected={row?.covenant_id} />
            </div>
          </div>
        ) : !loading && <div className="rf-grid">
          <div className="rf-col">
            <Records f={null} row={row} daa={daa} refresh={refresh} />
            <MyTickets key={me.xonly + covenantId} f={facts} row={row} current={current} covenantId={covenantId} me={me} refresh={refresh} />
          </div>
          <Lobby daa={daa} rows={rows} selected={null} />
        </div>}
      </main>
    </div>
  );
}
