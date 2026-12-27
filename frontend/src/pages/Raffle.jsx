import { useEffect, useMemo, useState } from 'react';
import { useWallet } from '../components/WalletContext';
import EventChrome from '../components/EventChrome.jsx';
import { fetchAddressUtxos } from '../lib/kaspaPublicApi';
import { apiUrl } from '../lib/apiBase';
import {
  SEED_SOMPI,
  claimPool,
  claimWitness,
  commitmentMatches,
  drawWitness,
  openPool,
  p2pkScriptHex,
  p2shScriptHex,
  payloadFor,
  poolAddress,
  poolValue,
  signatureScript,
  ticketAt,
  unwindPool,
  unwindWitness,
  drawIndex,
} from '../lib/pool10k';
import { hexToBytes } from '../lib/redeemer/covenantRedeemer.js';
import { compileContinuation, DRAW_SOURCE } from '../lib/continuationCompile.js';
import { planCovenantSpend, planTicketBuy, readCarriedPool, restTransaction, signaturesFromWallet, walletTxJson } from '../lib/poolBuy';
import { broadcastTransaction } from '../wallet/core/broadcast';
import { raffleTicketChoice } from '../lib/raffleTicket.js';
import { servedEventPhoto } from '../lib/eventPhoto.js';

const TICKET_KAS = 10;
const TICKETS = 1000;
const PRIZE_KAS = 9800;
const FEE_KAS = 200;
const DRAW_ADDRESS = poolAddress(openPool());
const DRAW_PAYMENT_CLOSED = 'This draw stays closed until the 2 KAS open-pool seed is locked at this address. This page will not take KAS before that coin is here.';
const DRAW_SPEND_CLOSED = 'The creator share, the prize, and the return stay closed. This page will not move the draw coin.';
const ENGINE_ACCEPTED = 'The consensus engine accepts a ten-ticket purchase, the creator fee, the 9,800 KAS prize, and a return of the newest purchase on this script. Each spend leaves one value on the stack. A purchase spends the covenant coin and exactly one payment coin. This address holds no KAS yet, and no mainnet payment has been accepted. A purchase, the creator fee, and the newest return require the transaction payload to be the next draw state. The prize requires the payload to be the draw state being spent. The merkle root inside that state is the purchase list. The engine rejects a different payload on those spends, including one that appends the purchase list. A purchase has one output, or two when the change pays the ticket owner. The engine rejects a change that pays another key. The creator fee, the prize, and the newest return have two outputs, or three when the fee payer receives change.';
const PREVIOUS_SEED = 'The earlier 2 KAS stays on kaspa:pqryyu38nkqnhg8lv9nc9dm3lcx46hyg9n853hgyevw6qna50w4axd09y5vc2. That coin uses the previous script. This page does not spend it and does not move it.';
const COMPILED = compileContinuation(DRAW_SOURCE);

function scriptOf(row) {
  return String(row?.utxoEntry?.scriptPublicKey?.scriptPublicKey || '').toLowerCase();
}

async function readDraw() {
  const response = await fetch(`https://api.kaspa.org/addresses/${encodeURIComponent(DRAW_ADDRESS)}/utxos`, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error('The draw coin could not be read.');
  const rows = await response.json();
  if (!Array.isArray(rows) || rows.length === 0) return { pool: null, covenant: null };
  for (const row of rows) {
    const txid = String(row?.outpoint?.transactionId || '').toLowerCase();
    const index = Number(row?.outpoint?.index ?? 0);
    const amount = BigInt(String(row?.utxoEntry?.amount ?? '0'));
    const scriptHex = scriptOf(row);
    if (!txid || !scriptHex) continue;
    const txResponse = await fetch(`https://api.kaspa.org/transactions/${txid}`, {
      headers: { Accept: 'application/json' },
    });
    if (!txResponse.ok) continue;
    const tx = await txResponse.json();
    const payload = tx.payload || tx.payload_hex || '';
    if (typeof payload === 'string' && payload.length >= 288) {
      try {
        const pool = readCarriedPool(payload.toLowerCase(), scriptHex);
        return { pool, covenant: { txid, index, amount, scriptHex } };
      } catch {
        /* A carried state that does not match the coin is ignored. */
      }
    }
    const open = openPool();
    if (scriptHex === p2shScriptHex(open) && amount === SEED_SOMPI) {
      return { pool: open, covenant: { txid, index, amount, scriptHex } };
    }
  }
  return { pool: null, covenant: null, unread: true };
}

export default function Raffle() {
  const { address, canSignCovenant, covenantSignReason, prepareWalletWindow, signTransactionInputs } = useWallet();
  const [raw, setRaw] = useState('100');
  const [draw, setDraw] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [status, setStatus] = useState('');
  const [txid, setTxid] = useState('');
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState('');
  const [tip, setTip] = useState(null);
  const filled = draw?.pool ? Number(draw.pool.tickets) : 0;
  const choice = raffleTicketChoice(raw, filled, TICKETS);
  const kas = choice.kas;
  const tickets = choice.tickets;
  const room = choice.room;
  const whole = choice.whole;
  const share = whole ? `${tickets} of ${TICKETS.toLocaleString()}` : 'Enter a multiple of 10';
  const bar = useMemo(() => Math.max(0, Math.min(100, (filled / TICKETS) * 100)), [filled]);

  useEffect(() => {
    let live = true;
    readDraw()
      .then((next) => { if (live) setDraw(next); })
      .catch((error) => { if (live) setLoadError(error.message || 'The draw could not be read.'); });
    return () => { live = false; };
  }, [txid]);

  useEffect(() => {
    let live = true;
    const read = () => {
      fetch(apiUrl('/status'))
        .then((response) => (response.ok ? response.json() : null))
        .then((body) => {
          const score = body && body.node_sync && body.node_sync.mainnet && body.node_sync.mainnet.tip_daa;
          if (live && Number.isFinite(score)) setTip(Math.floor(score));
        })
        .catch(() => {});
    };
    read();
    const id = setInterval(read, 15000);
    return () => { live = false; clearInterval(id); };
  }, []);

  function openWallet() {
    if (typeof prepareWalletWindow !== 'function' || prepareWalletWindow()) return true;
    setStatus('Allow pop-ups for covex.studio, then press the button again.');
    return false;
  }

  async function putIn() {
    setStatus(DRAW_PAYMENT_CLOSED);
    return;
    if (!whole || busy) return;
    if (!draw?.pool || !draw.covenant) {
      setStatus('The draw coin is not ready to take a payment.');
      return;
    }
    if (!address || !canSignCovenant) {
      setStatus(covenantSignReason || 'Connect Covex Wallet to sign this payment.');
      return;
    }
    if (!openWallet()) return;
    setBusy(true);
    setStatus('Reading your coins.');
    setTxid('');
    try {
      const utxos = await fetchAddressUtxos(address, 'mainnet');
      const plan = planTicketBuy(draw.pool, draw.covenant, utxos, address, BigInt(tickets));
      setStatus(`Your wallet is signing ${tickets.toLocaleString()} tickets.`);
      const signed = await signTransactionInputs(walletTxJson(plan), plan.buyerIndexes);
      const signatures = signaturesFromWallet(signed, plan);
      setStatus('Submitting the payment.');
      const id = await broadcastTransaction(restTransaction(plan, signatures), { accountAddress: plan.buyerIndexes?.length ? address : undefined });
      setTxid(id);
      setStatus(`${tickets.toLocaleString()} tickets are in. The payment is ${id}.`);
    } catch (error) {
      setStatus(error?.message || 'The payment was not submitted.');
    } finally {
      setBusy(false);
    }
  }

  async function submitSpend(plan, label) {
    setBusy(true);
    setStatus(label);
    setTxid('');
    try {
      const signed = await signTransactionInputs(walletTxJson(plan), plan.buyerIndexes);
      const signatures = signaturesFromWallet(signed, plan);
      const id = await broadcastTransaction(restTransaction(plan, signatures), { accountAddress: plan.buyerIndexes?.length ? address : undefined });
      setTxid(id);
      setStatus(`Submitted. ${id}`);
    } catch (error) {
      setStatus(error?.message || 'The covenant did not move.');
    } finally {
      setBusy(false);
    }
  }

  function requireWallet() {
    if (!address || !canSignCovenant) {
      setStatus(covenantSignReason || 'Connect Covex Wallet to sign the network fee.');
      return false;
    }
    if (!draw?.pool || !draw.covenant) {
      setStatus('The draw coin is not ready.');
      return false;
    }
    if (draw.covenant.amount !== poolValue(draw.pool)) {
      setStatus('The coin amount does not match the draw state, so this page will not move it.');
      return false;
    }
    return true;
  }

  async function takeShare() {
    setStatus(DRAW_SPEND_CLOSED);
    return;
    if (busy || !requireWallet() || draw.pool.fee <= 0n || !openWallet()) return;
    try {
      const next = claimPool(draw.pool);
      const fee = draw.pool.fee;
      const utxos = await fetchAddressUtxos(address, 'mainnet');
      const plan = planCovenantSpend({
        covenant: draw.covenant,
        utxos,
        payerAddress: address,
        outputs: [
          { valueSompi: draw.covenant.amount - fee, scriptHex: p2shScriptHex(next) },
          { valueSompi: fee, scriptHex: p2pkScriptHex(draw.pool.creator) },
        ],
        payload: payloadFor(next),
        signatureScript: signatureScript(draw.pool, claimWitness()),
      });
      await submitSpend(plan, 'Submitting the creator share.');
    } catch (error) {
      setStatus(error?.message || 'The creator share was not submitted.');
    }
  }

  async function openDraw() {
    setStatus(DRAW_SPEND_CLOSED);
    return;
    if (busy || !requireWallet() || draw.pool.tickets !== 1000n || !openWallet()) return;
    if (draw.pool.roster === false) {
      setStatus('The purchase list is the merkle root in the draw state. This page does not list the ticket keys, so the prize stays closed.');
      return;
    }
    const raw = secret.trim();
    const bytes = /^[0-9a-f]{64}$/i.test(raw) ? hexToBytes(raw) : new TextEncoder().encode(raw);
    if (!commitmentMatches(bytes)) {
      setStatus('That secret does not match the commitment made before the first ticket.');
      return;
    }
    const index = drawIndex(bytes);
    const winner = ticketAt(draw.pool, index);
    if (!winner) {
      setStatus('The secret names a number no ticket holds.');
      return;
    }
    try {
      const utxos = await fetchAddressUtxos(address, 'mainnet');
      const plan = planCovenantSpend({
        covenant: draw.covenant,
        utxos,
        payerAddress: address,
        outputs: [
          { valueSompi: draw.pool.prize, scriptHex: p2pkScriptHex(winner.owner) },
          { valueSompi: draw.pool.seed + draw.pool.fee, scriptHex: p2pkScriptHex(draw.pool.creator) },
        ],
        payload: payloadFor(draw.pool),
        signatureScript: signatureScript(draw.pool, drawWitness(draw.pool, bytes)),
      });
      setSecret('');
      await submitSpend(plan, 'Submitting the draw.');
    } catch (error) {
      setStatus(error?.message || 'The draw was not submitted.');
    }
  }

  async function returnNewest() {
    setStatus(DRAW_SPEND_CLOSED);
    return;
    if (busy || !requireWallet() || !openWallet()) return;
    if (draw.pool.roster === false) {
      setStatus('The purchase list is the merkle root in the draw state. This page does not list the ticket keys, so the return stays closed.');
      return;
    }
    if (draw.pool.entries.length === 0) return;
    if (tip == null || tip < Number(draw.pool.refundAfter)) {
      setStatus('The return waits for DAA score 580,000,000.');
      return;
    }
    try {
      const last = draw.pool.entries[draw.pool.entries.length - 1];
      const refund = last.count * 980000000n;
      const next = unwindPool(draw.pool);
      const utxos = await fetchAddressUtxos(address, 'mainnet');
      const plan = planCovenantSpend({
        covenant: draw.covenant,
        utxos,
        payerAddress: address,
        outputs: [
          { valueSompi: draw.covenant.amount - refund, scriptHex: p2shScriptHex(next) },
          { valueSompi: refund, scriptHex: p2pkScriptHex(last.owner) },
        ],
        payload: payloadFor(next),
        signatureScript: signatureScript(draw.pool, unwindWitness(draw.pool)),
        lockTime: draw.pool.refundAfter,
      });
      await submitSpend(plan, 'Submitting the return of the newest purchase.');
    } catch (error) {
      setStatus(error?.message || 'The return was not submitted.');
    }
  }

  const ready = Boolean(draw?.pool && draw?.covenant);

  const amounts = [10, 20, 50, 100];

  return (
    <div className="bg-[#07080c] text-[#f7f8fa]">
      <EventChrome
        indexedOnly
        emptyCoin
        covenant={{
          name: 'Ticket draw',
          network: 'mainnet',
          description: 'Buying a ticket and paying a winner are not offered. The older 2 KAS draws stay locked on their own addresses until their scripts allow a return.',
        }}
      />
      <section className="relative min-h-[88vh] overflow-hidden">
        <img src={servedEventPhoto('/explore/night-draw.jpg')} alt="" className="absolute inset-0 h-full w-full object-cover" />
        <div className="absolute inset-0 bg-gradient-to-t from-[#07080c] via-[#07080c]/75 to-[#07080c]/25" />
        <div className="relative mx-auto flex min-h-[88vh] max-w-5xl flex-col justify-end px-4 pb-36 pt-32 sm:px-8">
          <p className="text-[12px] font-semibold uppercase tracking-[0.22em] text-[#49eacb]">A 1,000 ticket draw</p>
          <h1 className="mt-3 max-w-3xl text-5xl font-semibold tracking-[-0.045em] sm:text-7xl">
            <span className="block">10,000 KAS.</span>
            <span className="block text-[#49eacb]">One winning ticket is paid 9,800.</span>
          </h1>
          <p className="mt-6 max-w-2xl text-lg leading-relaxed">
            A ticket is 10 KAS. Every ticket is an equal share of the draw. When 1,000 tickets are in, one of them is paid {PRIZE_KAS.toLocaleString()} KAS. No coin is locked at this address yet, so this page will not take KAS.
          </p>
        </div>
      </section>
      <div className="relative z-10 mx-auto -mt-20 max-w-5xl px-4 pb-24 sm:px-8">

        <section className="mt-12 rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-6 sm:p-10">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <label className="block text-[13px] font-semibold text-[#f7f8fa]">
              Ticket size
              <span className="mt-3 flex flex-wrap gap-2">
                {amounts.map((amount) => (
                  <button
                    key={amount}
                    type="button"
                    disabled
                    onClick={() => setRaw(String(amount))}
                    className={`min-h-11 rounded-full px-4 text-sm font-semibold ${String(raw) === String(amount) ? 'bg-[#49eacb] text-black' : 'border border-[#49eacb]/50 text-[#f7f8fa]'} disabled:cursor-not-allowed disabled:opacity-50`}
                  >
                    {amount} KAS
                  </button>
                ))}
              </span>
              <input
                value={raw}
                onChange={(event) => setRaw(event.target.value.replace(/[^0-9.]/g, ''))}
                inputMode="decimal"
                disabled
                className="mt-2 w-full max-w-xs rounded-2xl border border-[#49eacb]/50 bg-black/40 px-4 py-4 text-3xl font-semibold text-[#f7f8fa] outline-none focus:border-[#49eacb] disabled:cursor-not-allowed disabled:opacity-50"
              />
            </label>
            <div className="text-right">
              <p className="text-[12px] uppercase tracking-[0.16em] text-[#49eacb]">Your tickets</p>
              <p className="text-5xl font-semibold text-[#f7f8fa]">{whole ? tickets.toLocaleString() : '0'}</p>
            </div>
          </div>
          <div className="mt-6 h-3 overflow-hidden rounded-full bg-white/10">
            <div className="h-full bg-[#49eacb]" style={{ width: `${bar}%` }} />
          </div>
          <p className="mt-3 text-[15px] leading-relaxed text-[#f7f8fa]">
            {filled.toLocaleString()} of {TICKETS.toLocaleString()} tickets are in.
            {' '}
            {whole
              ? `${kas.toLocaleString()} KAS would be ${tickets.toLocaleString()} tickets, ${share} of the full draw.`
              : room <= 0
                ? 'The draw is full.'
                : `Use a whole multiple of 10 KAS. ${room.toLocaleString()} tickets are still open.`}
          </p>
          <p className="mt-6 text-[15px] leading-relaxed text-[#f7f8fa]" role="status" data-draw-payment="closed">
            {DRAW_PAYMENT_CLOSED}
          </p>
          <p className="mt-3 text-[15px] leading-relaxed text-[#f7f8fa]" data-engine-spend="accepted">
            {ENGINE_ACCEPTED}
          </p>
          <p className="mt-3 break-words text-[15px] leading-relaxed text-[#f7f8fa]" data-previous-seed="unmoved">
            {PREVIOUS_SEED}
          </p>
          <button
            type="button"
            onClick={() => { putIn(); }}
            disabled
            className="mt-6 rounded-2xl bg-[#49eacb] px-6 py-4 text-lg font-semibold text-black disabled:cursor-not-allowed disabled:opacity-50"
          >
            Closed
          </button>
          {status ? <p className="mt-4 text-[15px] leading-relaxed text-[#f7f8fa]">{status}</p> : null}
          {loadError ? <p className="mt-4 text-[15px] leading-relaxed text-[#f7f8fa]">{loadError}</p> : null}
          {draw?.unread ? <p className="mt-4 text-[15px] leading-relaxed text-[#f7f8fa]">The draw coin is there, but its state could not be checked, so this page will not take KAS.</p> : null}
          {draw?.pool?.roster === false ? (
            <p className="mt-4 text-[15px] leading-relaxed text-[#f7f8fa]" data-draw-roster="root">
              The draw state commits the purchase list as its merkle root. This page does not list the ticket keys, so the prize and the return stay closed.
            </p>
          ) : null}
        </section>

        <section className="mt-6 grid gap-4 md:grid-cols-3">
          <article className="rounded-2xl border border-white/10 bg-black/40 p-5">
            <h2 className="text-xl font-semibold text-[#49eacb]">Creator share</h2>
            <p className="mt-2 text-[15px] leading-relaxed text-[#f7f8fa]">
              {ready ? `${Number(draw.pool.fee) / 1e8} KAS is waiting for the creator key.` : 'Reading the covenant.'}
              {' '}The connected wallet pays the network fee. The share goes to the key inside the covenant.
            </p>
            <button
              type="button"
              onClick={takeShare}
              disabled
              data-draw-spend="closed"
              className="mt-4 rounded-2xl border border-[#49eacb] px-4 py-3 text-[15px] font-semibold text-[#49eacb] disabled:cursor-not-allowed disabled:opacity-50"
            >
              Take the creator share
            </button>
          </article>
          <article className="rounded-2xl border border-white/10 bg-black/40 p-5">
            <h2 className="text-xl font-semibold text-[#49eacb]">Open the draw</h2>
            <p className="mt-2 text-[15px] leading-relaxed text-[#f7f8fa]">
              The prize stays closed on this page. This page will not move the draw coin.
            </p>
            <input
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              autoComplete="off"
              spellCheck="false"
              placeholder="secret, as hex"
              disabled
              className="mt-3 w-full rounded-xl border border-[#49eacb]/40 bg-black/40 px-3 py-2 font-mono text-[13px] text-[#f7f8fa] outline-none disabled:cursor-not-allowed disabled:opacity-50"
            />
            <button
              type="button"
              onClick={openDraw}
              disabled
              data-draw-spend="closed"
              className="mt-4 rounded-2xl border border-[#49eacb] px-4 py-3 text-[15px] font-semibold text-[#49eacb] disabled:cursor-not-allowed disabled:opacity-50"
            >
              Open the draw
            </button>
          </article>
          <article className="rounded-2xl border border-white/10 bg-black/40 p-5">
            <h2 className="text-xl font-semibold text-[#49eacb]">Return the newest</h2>
            <p className="mt-2 text-[15px] leading-relaxed text-[#f7f8fa]">
              After DAA score 580,000,000 a return of the newest purchase is specified. The engine accepts that return on this script. No purchase is locked here yet, so there is nothing to return.
              {tip == null ? ' The live score is still loading.' : ` The live score is ${tip.toLocaleString()}.`}
            </p>
            <button
              type="button"
              onClick={returnNewest}
              disabled
              data-draw-spend="closed"
              className="mt-4 rounded-2xl border border-[#49eacb] px-4 py-3 text-[15px] font-semibold text-[#49eacb] disabled:cursor-not-allowed disabled:opacity-50"
            >
              Return the newest purchase
            </button>
          </article>
        </section>

        <div className="mt-8 grid gap-4 md:grid-cols-3">
          {[
            ['10 KAS', 'One ticket. A payment of 100 KAS is ten tickets from the same wallet.'],
            ['Creator share', 'The creator share is the fee recorded in the covenant. The engine accepts that payment on this script. No ticket is locked here yet, so there is no share to take. This page will not take KAS.'],
            ['9,800 KAS', 'At 1,000 tickets the committed secret names one ticket. The engine accepts the 9,800 KAS prize on this script. No ticket is locked here yet, so the prize has not been paid. This page will not take KAS.'],
          ].map(([title, body]) => (
            <article key={title} className="rounded-2xl border border-white/10 bg-[#101114]/90 p-5">
              <h2 className="text-2xl font-semibold text-[#49eacb]">{title}</h2>
              <p className="mt-3 text-[15px] leading-relaxed text-[#f7f8fa]">{body}</p>
            </article>
          ))}
        </div>

        <section className="mt-10 max-w-3xl space-y-4 text-[16px] leading-relaxed text-[#f7f8fa]">
          <h2 className="text-2xl font-semibold">How the draw works</h2>
          <p>The creator committed a secret before the first ticket. The draw opens that secret only when 1,000 tickets are in. The secret names a number from 0 to 999. The ticket that owns that number is the one a draw is specified to pay {PRIZE_KAS.toLocaleString()} KAS. The engine accepts that payment on this script. No ticket is locked here yet.</p>
          <p>Tickets are numbered in the order they are bought. A 10-ticket payment owns ten numbers in a row. A later 10-ticket payment owns the next ten. Holding more numbers is a larger share of the draw. Nobody's share depends on who bought first, only on how many numbers they hold.</p>
          <p>The creator share is not paid to the named ticket and it is not destroyed. It accumulates in the same covenant. A claim is specified to move only that accumulated share to the creator and to leave every ticket and the prize in the covenant. The engine accepts that claim on this script. No share is locked here yet.</p>
          <p>If the draw is still short of 1,000 tickets after DAA score 580,000,000, purchases are specified to unwind from the newest. Each unwind is specified to return that purchase except the creator share. The engine accepts that return on this script. No purchase is locked here yet. Older purchases stay until the ones after them have unwound, or until the draw fills.</p>
          <p className="break-words">The full draw is {TICKETS.toLocaleString()} tickets, {(TICKETS * TICKET_KAS).toLocaleString()} KAS. The prize is {PRIZE_KAS.toLocaleString()} KAS. The creator share across a full draw is {FEE_KAS} KAS. {DRAW_PAYMENT_CLOSED} {ENGINE_ACCEPTED} {PREVIOUS_SEED} A plain transfer to the address does not buy a ticket.</p>
          <p className="break-all text-[13px] text-[#49eacb]">{DRAW_ADDRESS}</p>
          <p>
            Studio compiles this covenant. The redeem script is {COMPILED.bytecode_len.toLocaleString()} bytes
            and the lock is this address. A buy stays closed until the 2 KAS seed is locked at this address. The creator share, the opening, and the return each spend the same script.
          </p>
        </section>
      </div>
    </div>
  );
}
