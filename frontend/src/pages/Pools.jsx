import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { addLockToPage, savePoolEventPage } from '../lib/covenantPage.js';
import { listClaimSites, loadClaimSite } from '../lib/claimSite.js';
import { bytesToHex } from '../lib/redeemer/covenantRedeemer.js';
import EventChrome from '../components/EventChrome.jsx';
import { useWallet } from '../components/WalletContext.jsx';
import { fetchAddressUtxos } from '../lib/kaspaPublicApi.js';
import { restTransaction, signaturesFromWallet, walletTxJson } from '../lib/poolBuy.js';
import { payerFromClick } from '../lib/walletClick.js';
import { broadcastTransaction } from '../wallet/core/broadcast.js';
import { previewEventRedeem } from '../lib/pool/eventPreview.js';
import { outcomeForSecret } from '../lib/pool/terms.js';
import {
  compilePublicPool, lockedAmounts, planFund, planRefund, planSettle, sompiToKasText,
} from '../lib/pool/spend.js';
import { POOL_ENGINE_FUNDED } from '../lib/pool/script.js';
import { PRESS_LINES, positionPressLines } from '../lib/pool/ownerActions.js';
import { apiUrl } from '../lib/apiBase.js';

const field = 'mt-2 w-full min-h-11 rounded-xl border border-white/10 bg-[#10131a] px-4 py-3 text-[16px] text-[#f7f8fa] outline-none focus:border-[#49eacb]';
const mint = 'min-h-11 rounded-xl bg-[#49eacb] px-4 text-sm font-semibold text-[#07080c] disabled:cursor-not-allowed disabled:opacity-45';
const line = 'min-h-11 rounded-xl border border-white/15 px-4 text-sm font-semibold text-[#f7f8fa] disabled:cursor-not-allowed disabled:opacity-45';

function tokenKey(id) {
  return `covex-pool-token:${id}`;
}

function eventKey(id) {
  return `covex-event-token:${id}`;
}

async function registry(path, payload) {
  const res = await fetch(apiUrl(path), payload ? {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  } : undefined);
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.ok) throw new Error(body?.error || 'The pool registry did not accept that.');
  return body;
}

function num(raw) {
  const n = Number(String(raw).trim());
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function roleLabel(row) {
  if (row.role === 'operator') return 'Operator';
  if (row.role === 'treasury') return 'Treasury';
  if (row.role === 'fee') return 'Fee address';
  return `Position ${Number(row.position) + 1}`;
}

export default function Pools() {
  const {
    address, connect, prepareWalletWindow, signalWalletBusy, clearWalletBusy,
    canSignCovenant, covenantSignReason, signTransactionInputs,
  } = useWallet();
  const [pools, setPools] = useState([]);
  const [events, setEvents] = useState([]);
  const [eventId, setEventId] = useState('');
  const [eventTitle, setEventTitle] = useState('');
  const [eventDetail, setEventDetail] = useState('');
  const [shape, setShape] = useState('shared');
  const [counterStake, setCounterStake] = useState('1');
  const [refundPool, setRefundPool] = useState(true);
  const [balanced, setBalanced] = useState(false);
  const [selected, setSelected] = useState('');
  const [requestId, setRequestId] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(POOL_ENGINE_FUNDED);
  const [feeAddress, setFeeAddress] = useState('');
  const [operatorAddress, setOperatorAddress] = useState('');
  const [treasuryAddress, setTreasuryAddress] = useState('');
  const [side, setSide] = useState(1);
  const [stake, setStake] = useState('1');
  const [extra, setExtra] = useState('0');
  const [owner, setOwner] = useState('');
  const [secret, setSecret] = useState('');
  const [chain, setChain] = useState([]);
  const [eventPageId, setEventPageId] = useState('');
  const [lockPick, setLockPick] = useState('');

  const eventPage = eventPageId ? loadClaimSite(eventPageId) : null;
  const deviceLocks = listClaimSites().filter((row) => row.tx && row.tx !== eventPageId);
  const event = events.find((row) => row.id === eventId) || null;
  const visible = event ? pools.filter((row) => event.pool_ids?.includes(row.id)) : pools;
  const pool = visible.find((row) => row.id === selected) || visible[0] || null;
  const plans = pool?.quotes || [];
  let built = null;
  let buildError = '';
  if (ready && pool?.frozen) {
    try {
      built = compilePublicPool(pool);
    } catch (error) {
      buildError = error?.message || 'The shared script did not compile.';
    }
  }
  const locked = built ? new Set(lockedAmounts(chain, built.scriptHex).map((amount) => amount.toString())) : new Set();
  const missing = built ? built.coins.filter((coin) => !locked.has(coin.amount.toString())) : [];
  let preview = null;
  if (built && secret.trim()) {
    try {
      const chosen = outcomeForSecret(secret.trim(), pool.hashes);
      preview = { side: chosen, outputs: built.outputs[chosen] };
    } catch (error) {
      preview = { error: error.message };
    }
  }

  useEffect(() => {
    let live = true;
    registry('/pools').then((body) => {
      if (!live) return;
      setPools(body.pools || []);
      setEvents(body.events || []);
      setReady(body.shared_redeem_compiled === true || POOL_ENGINE_FUNDED);
      setSelected((current) => current || body.pools?.[0]?.id || '');
    }).catch((error) => {
      if (live) setNote(error.message);
    });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!selected) return undefined;
    let live = true;
    registry(`/pools/${selected}`).then((body) => {
      if (!live || !body.pool) return;
      if (body.shared_redeem_compiled === true || POOL_ENGINE_FUNDED) setReady(true);
      setPools((rows) => rows.map((row) => (row.id === body.pool.id ? { ...row, ...body.pool } : row)));
      if (body.pool.revealed_secret) setSecret(body.pool.revealed_secret);
    }).catch(() => {});
    return () => { live = false; };
  }, [selected, pool?.frozen]);

  useEffect(() => {
    if (!built?.address) return undefined;
    let live = true;
    fetchAddressUtxos(built.address, 'mainnet').then((rows) => {
      if (live) setChain(rows || []);
    }).catch((error) => {
      if (live) setNote(error.message);
    });
    return () => { live = false; };
  }, [built?.address, built?.redeemHex]);

  function remember(opened) {
    if (opened.write_token) sessionStorage.setItem(tokenKey(opened.id), opened.write_token);
    setPools((rows) => [opened, ...rows.filter((row) => row.id !== opened.id)]);
    setSelected(opened.id);
    if (opened.event_id) {
      setEvents((rows) => rows.map((row) => (
        row.id === opened.event_id && !(row.pool_ids || []).includes(opened.id)
          ? { ...row, pool_ids: [...(row.pool_ids || []), opened.id] }
          : row
      )));
    }
  }

  function replace(updated) {
    setPools((rows) => rows.map((row) => (row.id === updated.id ? updated : row)));
  }

  async function createEvent() {
    setBusy(true);
    setNote('');
    try {
      const opened = await registry('/pools/events', {
        title: eventTitle.trim(),
        detail: eventDetail.trim(),
      });
      if (opened.event?.write_token) sessionStorage.setItem(eventKey(opened.event.id), opened.event.write_token);
      setEvents((rows) => [{ ...opened.event, pool_ids: opened.event.pool_ids || [] }, ...rows.filter((row) => row.id !== opened.event.id)]);
      setEventId(opened.event.id);
      setNote('Event opened. Add a shared pool or a match. Opening an event does not spend KAS.');
    } catch (error) {
      setNote(error?.message || 'The event could not be opened.');
    } finally {
      setBusy(false);
    }
  }

  function poolPayload() {
    const payload = {
      request_id: requestId.trim(),
      fee_address: feeAddress.trim(),
      operator_address: operatorAddress.trim(),
      treasury_address: treasuryAddress.trim(),
      shape,
      balanced,
    };
    if (refundPool) payload.refund = true;
    if (eventId) payload.event_token = sessionStorage.getItem(eventKey(eventId)) || '';
    if (shape === 'match') {
      payload.maker_side = side;
      payload.maker_stake = String(num(stake));
      payload.counter_stake = String(num(balanced ? stake : counterStake));
    }
    return payload;
  }

  async function loadBooking() {
    setBusy(true);
    setNote('');
    try {
      const path = eventId ? `/pools/events/${eventId}/pools` : '/pools';
      const opened = await registry(path, poolPayload());
      remember(opened.pool);
      const kind = opened.pool?.shape === 'match' ? 'Match' : 'Shared pool';
      setNote(`${kind} opened. Add a position on each open side, freeze the list, then lock. Opening does not spend KAS.`);
    } catch (error) {
      setNote(error?.message || 'The booking could not be opened.');
    } finally {
      setBusy(false);
    }
  }

  async function onFile(file) {
    setNote('');
    if (!file) return;
    try {
      const receipt = JSON.parse(await file.text());
      const path = eventId ? `/pools/events/${eventId}/pools` : '/pools';
      const opened = await registry(path, {
        request_id: receipt.request_id,
        fee_address: feeAddress.trim(),
        operator_address: operatorAddress.trim(),
        treasury_address: treasuryAddress.trim(),
        shape: 'shared',
        balanced,
        ...(refundPool ? { refund: true } : {}),
        event_token: eventId ? (sessionStorage.getItem(eventKey(eventId)) || '') : '',
      });
      remember(opened.pool);
      setNote('Pool opened from the receipt. Opening does not spend KAS.');
    } catch (error) {
      setNote(error?.message || 'The receipt could not be read.');
    }
  }

  async function join() {
    if (!pool) return;
    try {
      const fixed = pool.shape === 'match' && pool.terms ? pool.terms[String(side)] : '';
      const updated = await registry(`/pools/${pool.id}/positions`, {
        write_token: sessionStorage.getItem(tokenKey(pool.id)) || '',
        side,
        stake: fixed || String(num(stake)),
        extra: String(num(extra)),
        owner,
      });
      replace(updated.pool);
      setNote(pool.frozen ? 'This list is frozen.' : 'Position added. Freeze the list before locking.');
    } catch (error) {
      setNote(error?.message || 'The position could not be added.');
    }
  }

  async function walletAddress(action) {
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

  async function freeze() {
    if (!pool) return;
    setBusy(true);
    setNote('');
    try {
      const updated = await registry(`/pools/${pool.id}/freeze`, {
        write_token: sessionStorage.getItem(tokenKey(pool.id)) || '',
      });
      replace(updated.pool);
      setNote('The list is frozen. Every position now shares one script. A later position is a new pool.');
    } catch (error) {
      setNote(error?.message || 'The list could not be frozen.');
    } finally {
      setBusy(false);
    }
  }

  async function lockCoins() {
    if (!pool || !ready) return;
    setBusy(true);
    setNote('');
    try {
      let current = pool;
      if (!current.frozen) {
        const updated = await registry(`/pools/${pool.id}/freeze`, {
          write_token: sessionStorage.getItem(tokenKey(pool.id)) || '',
        });
        current = updated.pool;
        replace(current);
      }
      const payer = await walletAddress('lock this pool');
      const [poolUtxos, walletUtxos] = await Promise.all([
        fetchAddressUtxos(compilePublicPool(current).address, 'mainnet'),
        fetchAddressUtxos(payer, 'mainnet'),
      ]);
      const plan = planFund({ pool: current, poolUtxos, walletUtxos, fromAddress: payer });
      setNote('Approve the lock in Covex Wallet. The named owner is paid, not the wallet that locks the coin.');
      const signed = await signTransactionInputs(walletTxJson(plan), plan.buyerIndexes);
      const id = await broadcastTransaction(restTransaction(plan, signaturesFromWallet(signed, plan)), { accountAddress: payer });
      setChain(await fetchAddressUtxos(plan.built.address, 'mainnet'));
      setNote(`Locked. Transaction ${id}.`);
    } catch (error) {
      setNote(error?.message || 'The lock was not broadcast.');
    } finally {
      if (typeof clearWalletBusy === 'function') clearWalletBusy();
      setBusy(false);
    }
  }

  async function settlePool() {
    if (!pool || !built) return;
    setBusy(true);
    setNote('');
    try {
      await walletAddress('settle this pool');
      const poolUtxos = await fetchAddressUtxos(built.address, 'mainnet');
      const plan = planSettle({ pool, utxos: poolUtxos, secretHex: secret.trim() });
      setNote('Covex Wallet is open. This browser submits the settlement. The script checks the secret and needs no signature.');
      const id = await broadcastTransaction(restTransaction(plan, []));
      setChain(await fetchAddressUtxos(built.address, 'mainnet'));
      setNote(`Settlement submitted. Transaction ${id}. Covex does not run a settler.`);
    } catch (error) {
      setNote(error?.message || 'The settlement was not broadcast.');
    } finally {
      if (typeof clearWalletBusy === 'function') clearWalletBusy();
      setBusy(false);
    }
  }

  async function refundPosition(index) {
    if (!pool || !built) return;
    setBusy(true);
    setNote('');
    try {
      const payer = await walletAddress('refund this position');
      const poolUtxos = await fetchAddressUtxos(built.address, 'mainnet');
      const plan = planRefund({ pool, utxos: poolUtxos, position: index, fromAddress: payer });
      setNote('Approve the refund in Covex Wallet. The script pays this coin back after the deadline.');
      const signed = await signTransactionInputs(walletTxJson(plan), [plan.p2shCheckSigIndex]);
      const id = await broadcastTransaction(restTransaction(plan, signaturesFromWallet(signed, plan)), { accountAddress: payer });
      setChain(await fetchAddressUtxos(built.address, 'mainnet'));
      setNote(`Return submitted. Transaction ${id}.`);
    } catch (error) {
      setNote(error?.message || 'The refund was not broadcast.');
    } finally {
      if (typeof clearWalletBusy === 'function') clearWalletBusy();
      setBusy(false);
    }
  }

  return (
    <div className="max-w-3xl mx-auto px-4 pt-16 pb-16">
      <EventChrome
        indexedOnly
        emptyCoin
        covenant={{
          name: 'Pools',
          network: 'mainnet',
          description: 'Freeze a two-outcome list, then lock each position to one shared script.',
        }}
      />
      <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-kaspa-green">Pools</p>
      <h1 className="mt-4 h-display text-white">Open many <span className="text-kaspa-green">pools</span> on one event.</h1>
      <div className="lede mt-5 max-w-2xl space-y-5">
        <div>
          <p className="mb-2 text-[13px] font-semibold uppercase tracking-[0.14em] text-[#8b919a]">What a pool is</p>
          <p>
            An event lists every lock on one interface. A shared pool holds up to eight positions. Each position is its own coin in that one script. A separate lock keeps its own script. Add that lock on Build. This page does not spend one separate lock to pay another. Settlement spends the coins in this script, and the script checks every output.
          </p>
        </div>
        <div>
          <p className="mb-2 text-[13px] font-semibold uppercase tracking-[0.14em] text-[#8b919a]">How a payout splits</p>
          <p>
            A shared pool splits what remains of the losing side deposits across the resolving side. A match is two owners and two deposits, fixed when the match is opened. Several matches on one booking stay separate, and a second booking can sit beside them.
            The fee comes out of the losing side deposits first. What remains of the fee comes off the resolving side. A refund pool is counted with the deposits when that side resolves, so a larger amount takes a larger share of the other side. When that side does not resolve, the refund pool comes back to its owner. A balanced pool freezes only when both sides have the same deposit total. That paired lock does not issue a token.
            If two positions would lock the same amount, the later coin is one sompi larger so the script can tell them apart. That sompi returns to the same owner.
          </p>
        </div>
        <div>
          <p className="mb-2 text-[13px] font-semibold uppercase tracking-[0.14em] text-[#8b919a]">What stays closed</p>
          <p>
            Freeze each list before anyone locks KAS. A later position is a new pool.
            Every pool on this page locks KAS. KRC-20 balances are counted by an indexer outside the script. KCC-20 is a separate token covenant. This script does not issue a token and does not lock one. Naming a token does not move it.
            Locking opens Covex Wallet and spends the missing coins into that script. The owner named on the position is paid.
            Pay out with the published secret opens Covex Wallet, then this browser submits. The payout needs no signature. Anyone who can read the secret can submit it. Covex does not run a payer.
            After the deadline, the owner of a coin that is still locked takes that coin back, minus the network fee. That refund is signed in Covex Wallet.
          </p>
        </div>
      </div>

      <section className="mt-8 rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-4 sm:p-5 space-y-3" data-pool-press="1" aria-label="Who presses which button">
        <h2 className="h-page text-white">Who presses which <span className="text-kaspa-green">button</span></h2>
        <ul className="space-y-2">
          {PRESS_LINES.map((line) => (
            <li key={line.slice(0, 24)} className="text-sm leading-relaxed text-[#f7f8fa]">{line}</li>
          ))}
        </ul>
        {pool?.positions?.length ? (
          <ul className="space-y-2 border-t border-white/10 pt-3" data-pool-owners="1">
            {positionPressLines({
              positions: pool.positions.map((row, index) => ({
                ...row,
                amount: built?.coins?.[index]?.amount?.toString?.() || '',
              })),
              outcomes: pool.outcomes,
              outputs: built?.outputs,
              locked,
              viewer: address,
              refund: pool.refund !== false,
            }).map((line) => (
              <li key={line.slice(0, 40)} className="text-sm leading-relaxed text-[#f7f8fa]">{line}</li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-[#f7f8fa]">The registry has no positions yet. Each owner line appears after a list is frozen.</p>
        )}
      </section>

      <section className="mt-8 rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-4 sm:p-5 space-y-4">
        <h2 className="h-page text-white"><span className="text-kaspa-green">Event</span></h2>
        <p className="text-sm leading-relaxed text-[#f7f8fa]">
          Open an event first when the occasion has more than one lock. A slate of questions, a book of matches, and a ladder of separate lines are all lists of pools.
        </p>
        {events.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            <button type="button" className={eventId ? line : mint} onClick={() => { setEventId(''); setChain([]); }}>All pools</button>
            {events.map((row) => (
              <button key={row.id} type="button" className={row.id === eventId ? mint : line} onClick={() => { setEventId(row.id); setChain([]); }}>
                {row.title}
              </button>
            ))}
          </div>
        ) : null}
        <label className="block text-xs text-[#f7f8fa]">Title<input value={eventTitle} onChange={(event) => setEventTitle(event.target.value)} className={field} /></label>
        <label className="block text-xs text-[#f7f8fa]">Detail<input value={eventDetail} onChange={(event) => setEventDetail(event.target.value)} className={field} /></label>
        <button type="button" className={line} disabled={busy} onClick={() => { void createEvent(); }}>Register this event</button>
        {event ? <p className="text-sm text-[#f7f8fa]">{event.detail} {event.pool_ids?.length || 0} pools in this list.</p> : null}
      </section>

      <section className="mt-6 rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-4 sm:p-5 space-y-4">
        <h2 className="h-page text-white">{event ? <>Add to <span className="text-kaspa-green">{event.title}</span></> : <>New <span className="text-kaspa-green">pool</span></>}</h2>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={shape === 'shared' ? mint : line} onClick={() => setShape('shared')}>Shared pool</button>
          <button type="button" className={shape === 'match' ? mint : line} onClick={() => setShape('match')}>Match</button>
          <button type="button" className={refundPool ? mint : line} onClick={() => setRefundPool((on) => !on)}>Return pool</button>
          <button type="button" className={balanced ? mint : line} onClick={() => setBalanced((on) => !on)}>Balanced</button>
        </div>
        <p className="text-sm leading-relaxed text-[#f7f8fa]">
          {shape === 'match'
            ? 'A match fixes one amount on each side. The other owner locks the counter amount. Another size is another match.'
            : 'A shared pool stays open until you freeze it. Up to eight positions, then a later position is a new pool.'}
        </p>
        <label className="block text-xs text-[#f7f8fa]">
          Attestor request id
          <input id="pool-request" value={requestId} onChange={(event) => setRequestId(event.target.value)} placeholder="64 hex characters" className={field} spellCheck={false} autoCapitalize="none" />
        </label>
        <label className="block text-xs text-[#f7f8fa]">
          Receipt file
          <input type="file" accept="application/json,.json" className="mt-2 block min-h-11 w-full text-sm" onChange={(event) => { void onFile(event.target.files?.[0]); event.target.value = ''; }} />
        </label>
        <label className="block text-xs text-[#f7f8fa]">Fee address<input value={feeAddress} onChange={(event) => setFeeAddress(event.target.value)} className={field} spellCheck={false} /></label>
        <label className="block text-xs text-[#f7f8fa]">Operator address<input value={operatorAddress} onChange={(event) => setOperatorAddress(event.target.value)} className={field} spellCheck={false} /></label>
        <label className="block text-xs text-[#f7f8fa]">Treasury address<input value={treasuryAddress} onChange={(event) => setTreasuryAddress(event.target.value)} className={field} spellCheck={false} /></label>
        {shape === 'match' ? (
          <>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={side === 0 ? mint : line} onClick={() => setSide(0)}>Your side first</button>
              <button type="button" className={side === 1 ? mint : line} onClick={() => setSide(1)}>Your side second</button>
            </div>
            <label className="block text-xs text-[#f7f8fa]">Your deposit<input value={stake} onChange={(event) => setStake(event.target.value)} inputMode="decimal" className={field} /></label>
            <label className="block text-xs text-[#f7f8fa]">Counter deposit<input value={counterStake} onChange={(event) => setCounterStake(event.target.value)} inputMode="decimal" className={field} /></label>
          </>
        ) : null}
        <button type="button" className={mint} disabled={busy} onClick={() => { void loadBooking(); }}>{busy ? 'Loading' : (shape === 'match' ? 'Register this match' : 'Register this pool')}</button>
      </section>

      <section className="mt-6 rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-4 sm:p-5" data-pool-event-open="1">
        <div className="space-y-3 rounded-2xl border border-white/10 p-4" data-pool-event-page={eventPageId || ''}>
          <p className="text-sm text-[#f7f8fa]">
            Each position is a coin in the shared script. A lock you build keeps its own script.
          </p>
          {deviceLocks.length ? (
            <label className="flex flex-wrap items-center gap-2 text-sm text-[#f7f8fa]">
              <span>Add the lock you just built</span>
              <select
                aria-label="Covenant on this device"
                value={lockPick || deviceLocks[0].tx}
                onChange={(change) => setLockPick(change.target.value)}
                className="min-h-11 rounded-xl border border-white/15 bg-[#10131a] px-2 text-sm text-[#f7f8fa]"
              >
                {deviceLocks.map((row) => (
                  <option key={row.tx} value={row.tx}>{row.name || row.tx.slice(0, 8)}</option>
                ))}
              </select>
              <button
                type="button"
                className="font-semibold text-[#49eacb]"
                onClick={() => {
                  const redeem = built?.redeem || previewEventRedeem();
                  const saved = eventPageId
                    ? { ok: true, id: eventPageId }
                    : savePoolEventPage({ redeemHex: bytesToHex(redeem) });
                  if (!saved.ok) {
                    setNote(saved.reason);
                    return;
                  }
                  setEventPageId(saved.id);
                  const added = addLockToPage(saved.id, lockPick || deviceLocks[0].tx);
                  if (!added.ok) {
                    setNote(added.reason);
                    return;
                  }
                  setNote('That lock is on this event. Each lock keeps its own script.');
                }}
              >
                Add to this event
              </button>
            </label>
          ) : (
            <p className="text-sm text-[#f7f8fa]">Build a lock, then add it to this event.</p>
          )}
          {eventPage ? (
            <div className="space-y-1" data-pool-locks="event">
              <p className="text-sm text-[#f7f8fa] break-all">Shared script {eventPage.address}.</p>
              {(eventPage.locks || []).map((row) => (
                <p key={row.id} className="text-sm text-[#f7f8fa] break-all">{row.name || 'Script'}. {row.address}. Its own script.</p>
              ))}
            </div>
          ) : null}
        </div>
      </section>

      {visible.length > 0 ? (
        <section
          className="mt-6 rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-4 sm:p-5 space-y-4"
          data-pool-frozen={pool?.frozen ? 'true' : 'false'}
          data-pool-address={built?.address || ''}
        >
          <h2 className="h-page text-white">Pools on this <span className="text-kaspa-green">registry</span></h2>
          <div className="flex flex-wrap gap-2">
            {visible.map((row) => (
              <button key={row.id} type="button" className={row.id === pool?.id ? mint : line} onClick={() => { setSelected(row.id); setChain([]); }}>
                {row.shape === 'match' ? 'Match' : 'Shared'} {(row.outcomes || []).join(' / ') || row.request_id?.slice(0, 8)}
              </button>
            ))}
          </div>
          {pool ? (
            <>
              <p className="text-sm text-[#f7f8fa] break-all">{pool.question || pool.request_id}</p>
              <p className="text-[12px] text-[#f7f8fa]/80">
                {pool.shape === 'match' ? 'Match' : 'Shared pool'}. Asset KAS. {pool.balanced ? 'Balanced. ' : ''}{pool.refund ? 'A return pool pays the extra back to the owner. ' : `Extra-amount split ${pool.cushion_bps / 100} / ${pool.operator_bps / 100} / ${pool.treasury_bps / 100}. `}Deadline DAA {pool.deadline_daa}. Fee {pool.fee_bps / 100} percent. {pool.frozen ? 'The list is frozen.' : 'The list is still open.'}
                {pool.shape === 'match' && pool.terms ? ` Side 0 locks ${pool.terms['0']} KAS. Side 1 locks ${pool.terms['1']} KAS.` : ''}
              </p>
              {pool.coin_lock?.path ? <p className="text-sm text-[#f7f8fa]"><Link className="text-[#49eacb] font-semibold" to={pool.coin_lock.path}>Open this coin</Link>. {pool.coin_lock.note}</p> : null}
              <div className="flex flex-wrap gap-2">
                {(pool.outcomes || ['Side A', 'Side B']).map((label, index) => (
                  <button key={label} type="button" className={side === index ? mint : line} onClick={() => setSide(index)}>{label}</button>
                ))}
              </div>
              <label className="block text-xs text-[#f7f8fa]">Deposit<input value={pool.shape === 'match' && pool.terms ? (pool.terms[String(side)] || '') : stake} onChange={(event) => setStake(event.target.value)} inputMode="decimal" readOnly={pool.shape === 'match'} className={field} /></label>
              <label className="block text-xs text-[#f7f8fa]">
                {pool.refund ? 'Return pool' : 'Extra amount'}
                <input value={extra} onChange={(event) => setExtra(event.target.value)} inputMode="decimal" className={field} />
              </label>
              <p className="text-sm text-[#f7f8fa]">
                {pool.refund
                  ? 'This amount is counted with the locked amount if the side resolves. A larger amount takes a larger share of the other side. If the side does not resolve, this amount comes back to the owner. The locked amount does not.'
                  : 'If the side does not resolve, this amount pays the split frozen with the list.'}
              </p>
              <label className="block text-xs text-[#f7f8fa]">Owner address<input value={owner} onChange={(event) => setOwner(event.target.value)} className={field} spellCheck={false} /></label>
              <button type="button" className={line} disabled={pool.frozen || busy} onClick={() => { void join(); }}>Add position</button>
              <p className="text-sm text-[#f7f8fa]"><Link className="font-semibold text-[#49eacb]" to="/sandbox">Add a separate lock on Build</Link>.</p>
              <div className="space-y-2">
                {(pool.positions || []).map((row, index) => (
                  <p key={`${row.owner}-${index}`} className="text-sm text-[#f7f8fa] break-all">
                    Position {index + 1}: {pool.outcomes?.[row.side] || `side ${row.side}`}, amount {row.stake} KAS, extra {row.extra} KAS, owner {row.owner}.
                    {built?.coins?.[index] ? ` Locks ${sompiToKasText(built.coins[index].amount)} KAS${built.coins[index].marker ? ` (${built.coins[index].marker} sompi marker)` : ''}. ${locked.has(built.coins[index].amount.toString()) ? 'Locked.' : 'Not locked yet.'}` : ''}
                    {' '}This position is a coin in the shared script. <Link className="font-semibold text-[#49eacb]" to="/sandbox">Add position {index + 1} as its own lock on Build</Link>.
                  </p>
                ))}
                {plans.map((plan, index) => (
                  <p key={pool.outcomes?.[index] || index} className="text-sm text-[#f7f8fa]">
                    If {pool.outcomes?.[index] || `side ${index}`} resolves: total {plan.total} KAS, fee {plan.fee} KAS, {plan.lines.length} positions, {plan.conserved ? 'coins balance' : 'coins do not balance'}.
                  </p>
                ))}
              </div>
              {built ? (
                <div className="text-sm text-[#f7f8fa] space-y-1 break-all">
                  <p>Shared script {built.address}.</p>
                  <p>Settlement network fee {sompiToKasText(built.settleFee)} KAS, taken from the fee output. Return network fee {sompiToKasText(built.refundFee)} KAS, taken from the coin.</p>
                </div>
              ) : null}
              {buildError ? <p className="text-sm text-[#f7f8fa]">{buildError}</p> : null}
              <label className="block text-xs text-[#f7f8fa]">
                Revealed secret
                <textarea value={secret} onChange={(event) => setSecret(event.target.value)} className={`${field} min-h-24 font-mono`} spellCheck={false} />
              </label>
              {built?.outputs ? (
                <div className="text-sm text-[#f7f8fa] space-y-2" data-pool-outputs="required">
                  <p>The script checks these amounts. A changed amount fails the script.</p>
                  {built.outputs.map((rows, sideIndex) => (
                    <div key={pool.outcomes?.[sideIndex] || sideIndex} className="space-y-1">
                      <p>If {pool.outcomes?.[sideIndex] || `side ${sideIndex}`} resolves{preview?.side === sideIndex ? '. The published secret selects this side' : ''}:</p>
                      {rows.map((row, index) => (
                        <p key={`${sideIndex}-${row.role}-${index}`}>{roleLabel(row)} receives {sompiToKasText(row.amount)} KAS.</p>
                      ))}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-[#f7f8fa]">Freeze the list to compile the script. The outputs then shown are the amounts that script checks.</p>
              )}
              {preview?.error ? <p className="text-sm text-[#f7f8fa]">{preview.error}</p> : null}
              <div className="flex flex-wrap gap-2">
                <button type="button" className={line} disabled={busy || pool.frozen || !ready} onClick={() => { void freeze(); }}>Freeze the list</button>
                <button type="button" className={mint} disabled={busy || !ready || (pool.frozen && missing.length === 0)} onClick={() => { void lockCoins(); }}>
                  {pool.frozen && missing.length === 0 ? 'Every position is locked' : 'Send the missing coins'}
                </button>
                <button type="button" className={line} disabled={busy || !built || missing.length > 0 || !preview?.outputs} onClick={() => { void settlePool(); }}>Pay out with the published secret</button>
              </div>
              {built ? (
                <div className="flex flex-wrap gap-2">
                  {built.coins.map((coin, index) => (
                    <button key={coin.amount.toString()} type="button" className={line} disabled={busy || !locked.has(coin.amount.toString())} onClick={() => { void refundPosition(index); }}>
                      Return position {index + 1}
                    </button>
                  ))}
                </div>
              ) : null}
              {!ready ? <p className="text-sm text-[#f7f8fa]">The script is not funded.</p> : null}
            </>
          ) : null}
        </section>
      ) : null}
      {note ? <p className="mt-4 text-sm text-[#f7f8fa]" role="status">{note}</p> : null}
    </div>
  );
}
