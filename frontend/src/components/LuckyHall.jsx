import { useTicketApproval } from './useTicketApproval.js';
import { boundedApproval, mobileCovexBridge } from '../lib/signingRequest.js';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useWallet } from './WalletContext';
import EventChrome from './EventChrome.jsx';
import { fetchAddressTransactions, fetchAddressUtxos as confirmedUtxos } from '../lib/kaspaPublicApi';
const fetchAddressUtxos = (address, network, signal, options) =>
  confirmedUtxos(address, network, signal, { ...options, includePending: true });
import { apiUrl } from '../lib/apiBase';
import { fetchNowDaa } from '../lib/composer/nowDaa.js';
import { projectedTipDaa, absoluteProgress } from '../lib/liveTrackers.js';
import LiveTrackersBar from './LiveTrackersBar.jsx';
import { bytesToHex } from '../lib/redeemer/covenantRedeemer.js';
import { decodeKaspaAddress, ADDRESS_VERSION } from '../lib/multiparty/kaspaAddress.js';
import { Copy, Crown, Loader2, Ticket, Trophy, Wallet } from '../lib/routeIcons.js';
import {
  blake2b256, decodeRaffleRedeem, drawIndex, emptyBoard, filledCount, termsFrom,
  TICKETS, TICKET_SOMPI, SEED_SOMPI, WINNER_SOMPI,
} from '../lib/luckyKaspian.js';
import {
  kitAddress, planSeedSend, planTicket10Buy, planTicket10Draw, planTicket10Refund,
  publicKit, restTransaction, signaturesFromWallet, walletTxJson, nextRoundKit,
} from '../lib/luckyPlan.js';
import { broadcastTransaction } from '../wallet/core/broadcast';
import {
  kitTextFromPublished, liveLockRecord, nextRoundReady, preferNewerKit,
  publishLiveLock, recordLiveRaffleCoin, waitForWalletUtxos,
} from '../lib/covenantReuse.js';
import { followLiveP2sh } from '../lib/liveP2shFollow.js';
import { payerFromClick } from '../lib/walletClick.js';
import HostedConfirmSheet from './HostedConfirmSheet.jsx';

const KIT_KEY = 'covex.lucky-kaspian.kit.v1';
const TICKET_KAS = Number(TICKET_SOMPI) / 1e8;
const SEED_KAS = Number(SEED_SOMPI) / 1e8;
const PRIZE_KAS = Number(WINNER_SOMPI) / 1e8;
const MARQUEE = 'Fifty seats, 1 KAS a ticket, 49 KAS to the winning key, 1 KAS fee, the seed returns, the script holds the board, ';

function xonlyOf(address) {
  const { version, payload } = decodeKaspaAddress(address);
  if (version !== ADDRESS_VERSION.PUBKEY) throw new Error('Connect a schnorr Kaspa address.');
  return payload;
}

function shortKey(bytes) {
  const hex = bytesToHex(bytes);
  return `${hex.slice(0, 6)}...${hex.slice(-4)}`;
}

function kitFromRedeem(hex) {
  try {
    const decoded = decodeRaffleRedeem(hex);
    return publicKit(decoded.terms, decoded.board);
  } catch {
    return null;
  }
}

function kitTextFromProps(initialKit, redeemHex) {
  const published = kitTextFromPublished(initialKit);
  if (published) return published;
  const fromRedeem = redeemHex ? kitFromRedeem(redeemHex) : null;
  return fromRedeem ? JSON.stringify(fromRedeem, null, 2) : '';
}

function Dust() {
  return (
    <div className="raffle-king-dust" aria-hidden="true">
      {Array.from({ length: 14 }, (_, i) => (
        <span
          key={i}
          style={{
            left: `${(i * 7 + 8) % 100}%`,
            animationDelay: `${(i * 0.7) % 8}s`,
            animationDuration: `${7 + (i % 5)}s`,
          }}
        />
      ))}
    </div>
  );
}

export default function RaffleHall({
  chrome = false,
  compact = false,
  visitor = false,
  initialKit = null,
  redeemHex = '',
  pageId = '',
  creatorAddr = '',
}) {
  const {
    address, canSignCovenant, covenantSignReason, prepareWalletWindow,
    signTransactionInputs, connect, signMessage,
  } = useWallet();
  const [kitText, setKitText] = useState(() => {
    const published = kitTextFromProps(initialKit, redeemHex);
    try {
      const stored = localStorage.getItem(KIT_KEY) || '';
      return preferNewerKit(published, stored) || published || (!visitor ? stored : '');
    } catch {
      return published;
    }
  });
  const [secret, setSecret] = useState(() => localStorage.getItem(`${KIT_KEY}.secret`) || '');
  const [ticketSecret, setTicketSecret] = useState('');
  const [status, setStatus] = useState('');
  const [txid, setTxid] = useState('');
  const [busy, setBusy] = useState(false);
  const [tipReading, setTipReading] = useState(null);
  const [clockMs, setClockMs] = useState(() => Date.now());
  const [coin, setCoin] = useState(null);
  const [spinning, setSpinning] = useState(false);
  const [hotSeat, setHotSeat] = useState(null);
  const [winnerSeat, setWinnerSeat] = useState(null);
  const [qty, setQty] = useState(1);
  const [refunded, setRefunded] = useState(false);
  const [pendingRound, setPendingRound] = useState(false);
  const approval = useTicketApproval();
  const { dialog: buyConfirm, show: setBuyConfirm } = approval;

  const parsed = useMemo(() => {
    try {
      const kit = JSON.parse(kitText);
      return kitAddress(kit);
    } catch {
      return null;
    }
  }, [kitText]);

  useEffect(() => {
    const next = kitTextFromProps(initialKit, redeemHex);
    if (next) setKitText((prev) => preferNewerKit(prev, next));
  }, [initialKit, redeemHex]);

  useEffect(() => {
    let liveFlag = true;
    const pull = async () => {
      const reading = await fetchNowDaa('mainnet');
      if (liveFlag && reading.state === 'live') setTipReading(reading);
    };
    pull();
    const iv = setInterval(pull, 2000);
    const clock = setInterval(() => setClockMs(Date.now()), 250);
    const onVis = () => { if (document.visibilityState === 'visible') pull(); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      liveFlag = false;
      clearInterval(iv);
      clearInterval(clock);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  useEffect(() => {
    if (!parsed?.address) {
      setCoin(null);
      return undefined;
    }
    let liveFlag = true;
    const pull = () => {
      fetchAddressUtxos(parsed.address, 'mainnet')
        .then((rows) => {
          if (!liveFlag) return;
          if (!Array.isArray(rows) || !rows.length) {
            setCoin(null);
            return;
          }
          const row = rows[0];
          const raw = row.amountSompi;
          let amount = 0n;
          try {
            if (typeof raw === 'bigint') amount = raw;
            else if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0) amount = BigInt(raw);
            else if (typeof raw === 'string' && /^[0-9]+$/.test(raw.trim())) amount = BigInt(raw.trim());
          } catch {
            amount = 0n;
          }
          if (amount <= 0n) {
            setCoin(null);
            return;
          }
          setCoin({
            txid: String(row.txid || '').toLowerCase(),
            index: Number(row.index ?? 0),
            amount,
            scriptHex: String(row.scriptHex || parsed.scriptHex || '').toLowerCase().replace(/^0x/, ''),
          });
        })
        .catch(() => { if (liveFlag) setCoin(null); });
    };
    pull();
    const id = setInterval(pull, 4000);
    return () => { liveFlag = false; clearInterval(id); };
  }, [parsed?.address, parsed?.scriptHex, txid]);

  const filled = parsed ? filledCount(parsed.board) : 0;
  const live = Boolean(parsed && coin && coin.amount === parsed.value);
  const lockedKas = live ? Number(coin.amount) / 1e8 : 0;
  const tip = projectedTipDaa(tipReading?.nowDaa, tipReading?.fetchedAtMs, clockMs)
    ?? (Number.isFinite(tipReading?.nowDaa) ? tipReading.nowDaa : null);
  const tipNow = Number.isFinite(Number(tip)) ? Math.floor(Number(tip)) : 0;
  const refundReady = Boolean(live && tipNow > 0 && parsed && BigInt(tipNow) >= parsed.terms.refundAfter);
  const liveProgress = parsed
    ? absoluteProgress({ tipDaa: tipNow || null, lockDaa: Number(parsed.terms.refundAfter) })
    : null;
  const slots = parsed?.board.slots || emptyBoard().slots;
  const canNextRound = nextRoundReady({
    live, filled, tickets: TICKETS, refunded, tipNow, pending: pendingRound,
  });

  useEffect(() => {
    if (live) setPendingRound(false);
  }, [live]);

  useEffect(() => {
    if (live || !parsed?.address || !pageId) return undefined;
    let stop = false;
    followLiveP2sh({
      originTxId: pageId,
      originAddress: parsed.address,
      fetchUtxos: (addr) => fetchAddressUtxos(addr, 'mainnet'),
      fetchTxs: (addr) => fetchAddressTransactions(addr, 'mainnet'),
    }).then(async (hop) => {
      if (stop || !hop || hop.hop !== 1) return;
      const body = await fetch(apiUrl(`/covenants/${encodeURIComponent(hop.txId)}`)).then((r) => (r.ok ? r.json() : null));
      const hex = body?.covenant?.redeem_script_hex || '';
      if (!hex) return;
      const kit = kitFromRedeem(hex);
      if (!kit) return;
      const text = JSON.stringify(kit, null, 2);
      setKitText((prev) => preferNewerKit(prev, text));
    }).catch(() => {});
    return () => { stop = true; };
  }, [live, parsed?.address, pageId]);

  useEffect(() => {
    if (!live || !coin?.txid || !parsed || filled <= 0) return undefined;
    void recordLiveRaffleCoin({
      pageId,
      liveLock: liveLockRecord({
        txId: coin.txid,
        address: parsed.address,
        redeemHex: bytesToHex(parsed.redeem),
        redeemKind: 'raffle_lucky',
        kit: publicKit(parsed.terms, parsed.board),
      }),
      payer: address,
      creatorAddr,
      signMessage,
      prepareWalletWindow,
    });
    return undefined;
  }, [live, coin?.txid]);

  const disclosure = useMemo(() => ({
    purpose: 'Fifty tickets of 1 KAS. The script pays 49 KAS to the winning key and 1 KAS of fee. The 2 KAS seed returns to the creator.',
    who_is_behind: 'This page is listed on Covex. You fund the 2 KAS seed from your own wallet. Covex does not hold the coin or keep the creator secret.',
    visitor_action: 'Connect Covex Wallet. Send 2 KAS to open a draw, or paste a public kit and buy a 1 KAS ticket. Share ticket secrets at draw time in sale order.',
    script_disclosure: parsed
      ? 'This kit compiles the fifty-seat ticket redeem. Type script to dump the bytes. Buy, draw, and refund are the buttons on this page.'
      : 'Each draw compiles a unique P2SH from the creator key, fee key, secret commitment, refund DAA, and the fifty-seat board. Open a draw or paste a kit to load that redeem here.',
    fees: 'The script pays 1 KAS to the fee key when a winner is drawn. The 2 KAS seed returns, then this hall locks it again for the next round. A refund after DAA returns every sold ticket at 1 KAS and returns the seed. Network fees come from a separate wallet coin.',
    dispute: 'The script names the winner from the creator secret and every ticket secret. Kaspa does not pick a random seat. If secrets are missing, wait for the refund DAA.',
  }), [parsed]);
  const eventCovenant = useMemo(() => ({
    name: 'Lucky Kaspian',
    network: 'mainnet',
    description: 'Fifty tickets of 1 KAS. The script pays 49 KAS to the winning key and 1 KAS of fee. The 2 KAS seed returns to the creator. A refund after the DAA score pays every sold ticket back.',
    address: parsed?.address || '',
    p2sh_address: parsed?.address || '',
    redeem_kind: 'raffle_lucky',
    redeem_script_hex: parsed ? bytesToHex(parsed.redeem) : '',
    script_hex: parsed?.scriptHex || '',
    tx_id: coin?.txid || '',
    current_balance_kas: live ? Number(coin.amount) / 1e8 : undefined,
    custom_ui_config: { disclosure },
  }), [parsed, coin, live, disclosure]);

  function openWallet() {
    if (typeof prepareWalletWindow !== 'function' || prepareWalletWindow()) return true;
    setStatus('Allow pop-ups for covex.studio, then press the button again.');
    return false;
  }

  async function payerFor(action) {
    try {
      return await payerFromClick({
        address,
        canSignCovenant,
        covenantSignReason,
        prepareWalletWindow,
        connect,
        action,
      });
    } catch (error) {
      setStatus(error?.message || 'The wallet did not open.');
      return '';
    }
  }

  async function connectNow() {
    if (!openWallet()) return;
    try {
      await connect(mobileCovexBridge(globalThis.window) ? 'Covex' : 'CovexWeb');
    } catch (error) {
      setStatus(error?.message || 'The wallet did not open.');
    }
  }

  async function submitPlan(plan, label, run) {
    setBusy(true);
    setStatus(label);
    setTxid('');
    try {
      const signed = await signTransactionInputs(walletTxJson(plan), plan.buyerIndexes, null, run?.signal);
      run?.signal.throwIfAborted();
      const signatures = signaturesFromWallet(signed, plan);
      const transaction = restTransaction(plan, signatures);
      if (run) {
        run.submitting = true;
        setBuyConfirm(null);
        setStatus('Submitting the signed transaction. Check its status before trying again.');
      }
      const id = await broadcastTransaction(transaction);
      setTxid(id);
      setStatus(`Submitted. ${id}`);
      return id;
    } catch (error) {
      if (run) throw error;
      setStatus(error?.message || 'The covenant did not move.');
      return '';
    } finally {
      setBusy(false);
    }
  }

  async function startDraw() {
    if (busy) return;
    if (visitor) {
      setStatus(live
        ? 'This draw is already live. Buy a ticket on this board.'
        : 'This page is a published draw. Wait for the seed coin, then buy a ticket.');
      return;
    }
    if (tipNow <= 0) {
      setStatus('Wait for the live DAA tip, then lock the seed.');
      return;
    }
    const payer = await payerFor('open a draw');
    if (!payer) return;
    try {
      const creator = xonlyOf(payer);
      const raw = secret.trim() || `rk-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const creatorSecret = new TextEncoder().encode(raw);
      const refundAfter = BigInt(tipNow) + 100000n;
      const terms = termsFrom(creator, creator, blake2b256(creatorSecret), refundAfter, SEED_SOMPI);
      const board = emptyBoard();
      const kit = publicKit(terms, board);
      const liveKit = kitAddress(kit);
      const text = JSON.stringify(kit, null, 2);
      setKitText(text);
      localStorage.setItem(KIT_KEY, text);
      localStorage.setItem(`${KIT_KEY}.secret`, raw);
      setSecret(raw);
      const utxos = await fetchAddressUtxos(payer, 'mainnet');
      const funded = planSeedSend({
        utxos,
        fromAddress: payer,
        toScriptHex: liveKit.scriptHex,
      });
      const id = await submitPlan(funded, 'Locking the 2 KAS seed.');
      if (id) {
        setStatus(`Seed locked. Open Studio to publish this draw as an Explore event.`);
      }
    } catch (error) {
      setStatus(error?.message || 'The seed was not locked.');
    }
  }

  async function shareBoard(kit, liveKit, seedTx, signer = address) {
    if (!pageId || typeof signMessage !== 'function' || !signer) return false;
    await publishLiveLock({
      covenantId: pageId,
      address: signer,
      signMessage,
      prepareWalletWindow,
      liveLock: liveLockRecord({
        txId: seedTx,
        address: liveKit.address,
        redeemHex: bytesToHex(liveKit.redeem),
        redeemKind: 'raffle_lucky',
        kit,
      }),
    });
    return true;
  }

  async function startNextRound() {
    if (!parsed) {
      setStatus('Load a kit first.');
      return;
    }
    if (tipNow <= 0) {
      setStatus('Wait for the live DAA tip, then lock the next seed.');
      return;
    }
    const payer = await payerFor('lock the next round');
    if (!payer) return;
    if (visitor && creatorAddr && payer !== creatorAddr) {
      setStatus('The wallet that opened this draw locks the next seed on this page.');
      return;
    }
    setPendingRound(true);
    try {
      const raw = `lk-round-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const kit = nextRoundKit(parsed.terms, tipNow, raw);
      const liveKit = kitAddress(kit);
      const text = JSON.stringify(kit, null, 2);
      setKitText(text);
      localStorage.setItem(KIT_KEY, text);
      localStorage.setItem(`${KIT_KEY}.secret`, raw);
      localStorage.removeItem(`${KIT_KEY}.tickets`);
      setSecret(raw);
      setWinnerSeat(null);
      setRefunded(false);
      setStatus('Waiting for the returned seed, then locking the next board.');
      const utxos = await waitForWalletUtxos(payer, SEED_SOMPI + 50_000n, {
        fetchUtxos: fetchAddressUtxos,
      });
      const funded = planSeedSend({
        utxos,
        fromAddress: payer,
        toScriptHex: liveKit.scriptHex,
      });
      const id = await submitPlan(funded, 'Locking the 2 KAS seed for the next round.');
      if (id) {
        try {
          const shared = await shareBoard(kit, liveKit, id, payer);
          setStatus(shared
            ? 'Next round is live. Same hall. Buy tickets on the new board.'
            : 'Next round is live on this hall. Approve the page update so visitors see the new board.');
        } catch (error) {
          setStatus(`Next round is live on this hall. Approve the page update so visitors see the new board. ${error?.message || ''}`);
        }
      } else {
        setPendingRound(false);
      }
    } catch (error) {
      setPendingRound(false);
      setStatus(error?.message || 'The next round was not locked.');
    }
  }

  async function buyTicket(count = 1, { approved = false } = {}) {
    if (busy) return;
    if (!parsed || !coin) {
      setStatus('Open a draw, or paste a kit that already has a live seed.');
      return;
    }
    if (!live) {
      setStatus('The kit address has no matching coin yet. Wait for the seed lock, or paste a live kit.');
      return;
    }
    const remaining = TICKETS - filled;
    const n = Math.max(1, Math.min(Number(count) || 1, remaining));
    if (!approved) {
      setBuyConfirm({ count: n });
      return;
    }
    const run = approval.start(n);
    if (!run) return;
    let completed = 0;
    let board = parsed.board;
    let liveCoin = coin;
    try {
      const payer = await boundedApproval(() => payerFor('buy a ticket'), 155000,
        'Wallet connection timed out. Reconnect and retry.', run.signal);
      if (!payer) { approval.finish(run); return; }
      for (let i = 0; i < n; i += 1) {
        const raw = (i === 0 && ticketSecret.trim()) || `seat-${Date.now()}-${i}-${Math.random().toString(16).slice(2)}`;
        const hash = blake2b256(new TextEncoder().encode(raw));
        run.submitting = false;
        run.signal.throwIfAborted();
        setBuyConfirm({ count: n - i, waiting: true });
        const utxos = await boundedApproval(() => fetchAddressUtxos(payer, 'mainnet', run.signal),
          15000, 'Coin lookup timed out. Check your connection and retry.', run.signal);
        const plan = planTicket10Buy({
          board,
          terms: parsed.terms,
          covenant: liveCoin,
          utxos,
          buyerAddress: payer,
          secretHash: hash,
        });
        const nextKit = publicKit(parsed.terms, plan.next);
        const text = JSON.stringify(nextKit, null, 2);
        const id = await submitPlan(plan, n === 1 ? 'Buying one 1 KAS ticket.' : `Buying ticket ${i + 1} of ${n}.`, run);
        if (!id) throw new Error('No transaction ID returned. Check wallet history.');
        completed++;
        setKitText(text);
        localStorage.setItem(KIT_KEY, text);
        const secrets = JSON.parse(localStorage.getItem(`${KIT_KEY}.tickets`) || '[]');
        secrets.push(raw);
        localStorage.setItem(`${KIT_KEY}.tickets`, JSON.stringify(secrets));
        board = plan.next;
        liveCoin = {
          txid: id,
          index: 0,
          amount: liveCoin.amount + TICKET_SOMPI,
          scriptHex: plan.outputs[0].scriptHex,
        };
        const live = kitAddress(nextKit);
        void recordLiveRaffleCoin({
          pageId,
          liveLock: liveLockRecord({
            txId: id,
            address: live.address,
            redeemHex: bytesToHex(live.redeem),
            redeemKind: 'raffle_lucky',
            kit: nextKit,
          }),
          payer,
          creatorAddr: i + 1 === n ? creatorAddr : null,
          signMessage,
          prepareWalletWindow,
        }).catch(() => setStatus('Ticket submitted. The public board update failed. Refresh to check the latest coin.'));
      }
      setTicketSecret('');
      approval.finish(run);
      setStatus(n === 1 ? 'Ticket bought. The seat is on this board.' : `${n} tickets bought. Your seats are on this board.`);
    } catch (error) {
      if (run.signal.aborted) return;
      const message = error?.message || 'The ticket could not be signed.';
      const safe = !run.submitting && completed === 0 && !error?.outcomeUnknown;
      approval.finish(run, safe ? { count: n, error: message } : null);
      setStatus(completed ? `${completed} submitted. ${message}` : message);
    }
  }

  async function refundDraw() {
    if (busy) return;
    if (!parsed || !coin || !live) {
      setStatus('A live draw coin is needed before a refund.');
      return;
    }
    if (!refundReady) {
      setStatus('The refund DAA has not been reached.');
      return;
    }
    const payer = await payerFor('return tickets');
    if (!payer) return;
    try {
      const utxos = await fetchAddressUtxos(payer, 'mainnet');
      const plan = planTicket10Refund({
        board: parsed.board,
        terms: parsed.terms,
        covenant: coin,
        utxos,
        payerAddress: payer,
      });
      const paid = await submitPlan(plan, 'Returning sold tickets and the seed.');
      if (paid) {
        setRefunded(true);
        setStatus('Seed returned. Approve the next 2 KAS seed so this hall continues.');
        await startNextRound();
      }
    } catch (error) {
      setStatus(error?.message || 'The refund did not move.');
    }
  }

  async function runDraw() {
    if (busy || spinning) return;
    if (!parsed || !coin || !live) {
      setStatus('Fill the board on a live coin before the draw.');
      return;
    }
    if (filled !== TICKETS) {
      setStatus(`The draw waits until every seat is sold. ${filled} of ${TICKETS} are filled.`);
      return;
    }
    const payer = await payerFor('pay the winner');
    if (!payer) return;
    try {
      const creatorSecret = new TextEncoder().encode(secret.trim() || localStorage.getItem(`${KIT_KEY}.secret`) || '');
      const stored = JSON.parse(localStorage.getItem(`${KIT_KEY}.tickets`) || '[]');
      const ticketSecrets = stored.map((row) => new TextEncoder().encode(row));
      if (ticketSecrets.length !== TICKETS) {
        setStatus('The draw needs every ticket secret, in sale order.');
        return;
      }
      const index = drawIndex(parsed.board, creatorSecret, ticketSecrets);
      const winner = parsed.board.slots[index]?.owner;
      if (!winner) {
        setStatus('The draw did not name a sold seat.');
        return;
      }
      setSpinning(true);
      setWinnerSeat(null);
      const started = Date.now();
      await new Promise((resolve) => {
        const tick = () => {
          const elapsed = Date.now() - started;
          setHotSeat(Math.floor(elapsed / 90) % TICKETS);
          if (elapsed < 1700) requestAnimationFrame(tick);
          else resolve();
        };
        tick();
      });
      setHotSeat(index);
      setWinnerSeat(index);
      setSpinning(false);
      const utxos = await fetchAddressUtxos(payer, 'mainnet');
      const plan = planTicket10Draw({
        board: parsed.board,
        terms: parsed.terms,
        covenant: coin,
        utxos,
        payerAddress: payer,
        creatorSecret,
        ticketSecrets,
        winner,
      });
      const paid = await submitPlan(plan, `Paying seat ${index + 1} 49 KAS.`);
      if (paid) {
        setStatus(`Paid seat ${index + 1}. Approve the next 2 KAS seed so this hall continues.`);
        await startNextRound();
      }
    } catch (error) {
      setSpinning(false);
      setStatus(error?.message || 'The draw did not move.');
    }
  }

  async function copyKit() {
    if (!kitText.trim()) {
      setStatus('Open a draw first. The kit is created with the seed.');
      return;
    }
    try {
      await navigator.clipboard.writeText(kitText);
      setStatus('Kit copied. Share it without the secrets.');
    } catch {
      setStatus('Copy the kit from the box below.');
    }
  }

  const buyWhy = !live
    ? 'Buy waits for a live 2 KAS seed on this kit.'
    : filled >= TICKETS
      ? 'The board is full.'
      : '1 KAS. Your ticket secret is hashed onto the next open seat.';
  const drawWhy = filled !== TICKETS
    ? `Draw waits until ${TICKETS - filled} more ticket${TICKETS - filled === 1 ? '' : 's'} sell.`
    : 'Needs the creator secret and all fifty ticket secrets, in sale order.';
  const refundWhy = !parsed
    ? 'A recovery kit is needed to return these coins.'
    : refundReady
      ? 'Each sold ticket returns 1 KAS. The seed returns to the creator.'
      : `The return opens after DAA ${String(parsed.terms.refundAfter)}. Tip is ${tipNow || '...'}.`;
  const lockWhy = tipNow <= 0
    ? 'Waiting for the live DAA tip.'
    : `Your wallet locks ${SEED_KAS} KAS as the seed. Keep the creator secret.`;

  return (
    <div className="raffle-king lucky-kaspian">
      {chrome ? (
        <EventChrome
          covenant={eventCovenant}
          emptyCoin={!live}
          lockedKas={live ? lockedKas : null}
        />
      ) : null}

      {!compact ? (
        <section className="raffle-king-hero">
          <img src="/event-photos/lucky-kaspian-hero.jpg" alt="" />
          <div className="raffle-king-hero-veil" />
          <Dust />
          <div className="raffle-king-copy">
            <p className="raffle-king-kicker" data-live={live ? 'yes' : 'no'}>
              {live ? 'Live draw' : 'Lucky Kaspian'}
            </p>
            <h1>Fifty <span className="text-kaspa-green light:text-teal-700">cyan</span> tickets. One key takes 49 KAS.</h1>
            <p className="raffle-king-lede">
              A ticket is 1 KAS. Fifty sold seats fill the cage. The creator secret and every ticket secret open together. The script pays 49 KAS to the winning key and 1 KAS of fee. After the refund DAA, every sold ticket can return.
            </p>
            <div className="rk-actions" style={{ marginTop: '1.25rem' }}>
              {!address ? (
                <button type="button" className="rk-btn rk-btn-gold" onClick={connectNow}>
                  <Wallet size={16} style={{ display: 'inline', marginRight: 8, verticalAlign: '-2px' }} />
                  Connect Covex Wallet
                </button>
              ) : visitor ? (
                <button type="button" className="rk-btn rk-btn-gold" disabled={busy || !live || filled >= TICKETS} onClick={() => buyTicket(qty)}>
                  <Ticket size={16} style={{ display: 'inline', marginRight: 8, verticalAlign: '-2px' }} />
                  {filled >= TICKETS ? 'Board full' : `Buy ${qty} ticket${qty === 1 ? '' : 's'}`}
                </button>
              ) : (
                <button type="button" className="rk-btn rk-btn-gold" disabled={busy || tipNow <= 0} onClick={startDraw}>
                  Send 2 KAS seed
                </button>
              )}
              <a className="rk-btn rk-btn-line" href="#rk-board" style={{ display: 'inline-flex', alignItems: 'center' }}>
                Open the board
              </a>
            </div>
          </div>
        </section>
      ) : null}

      {!compact ? (
        <div className="raffle-king-marquee" aria-hidden="true">
          <div className="raffle-king-marquee-track">
            <span>{MARQUEE}{MARQUEE}</span>
            <span>{MARQUEE}{MARQUEE}</span>
          </div>
        </div>
      ) : null}

      <div className="raffle-king-stage" id="rk-board">
        <img className="raffle-king-stage-photo" src="/event-photos/lucky-kaspian-hero.jpg" alt="" />
        <div className="raffle-king-meters">
          <div className="raffle-king-meter">
            <p>Seats</p>
            <strong>{filled} / {TICKETS}</strong>
          </div>
          <div className="raffle-king-meter">
            <p>Prize</p>
            <strong>{PRIZE_KAS} KAS</strong>
          </div>
          <div className="raffle-king-meter">
            <p>Locked now</p>
            <strong>{live ? `${lockedKas.toFixed(2)} KAS` : 'none'}</strong>
          </div>
          <div className="raffle-king-meter" data-live-daa="1">
            <p>DAA tip</p>
            <strong>{tipNow > 0 ? tipNow.toLocaleString() : '...'}</strong>
          </div>
        </div>
        <LiveTrackersBar
          lockedKas={live ? lockedKas : null}
          lockedVerified={live}
          tipDaa={tipNow || null}
          progress={liveProgress}
        />

        <div className="raffle-king-board">
          <div className={`raffle-king-drum${spinning ? ' is-spinning' : ''}`}>
            <img src="/event-photos/lucky-kaspian-hero.jpg" alt="" />
            <div className="raffle-king-drum-prize">
              <p>{winnerSeat != null ? `Seat ${winnerSeat + 1} named` : spinning ? 'Naming a seat' : live ? 'Cage is live' : 'Cage waits for a seed'}</p>
              <strong>{PRIZE_KAS} KAS</strong>
              <div className="raffle-king-fill" aria-hidden="true">
                <span style={{ width: `${(filled / TICKETS) * 100}%` }} />
              </div>
            </div>
          </div>

          <div className="raffle-king-seats">
            {slots.map((slot, i) => {
              const sold = Boolean(slot);
              const hot = hotSeat === i || winnerSeat === i;
              return (
                <button
                  type="button"
                  key={i}
                  className={`rk-seat lucky-seat${sold ? ' is-sold' : ' is-open'}${hot ? ' is-hot' : ''}`}
                  disabled={busy || sold || !live}
                  onClick={() => { if (!sold) buyTicket(1); }}
                >
                  <p className="rk-seat-num">Seat {String(i + 1).padStart(2, '0')}</p>
                  <p className="rk-seat-name">{sold ? shortKey(slot.owner) : 'Buy'}</p>
                  <p className="rk-seat-share">{sold ? `1 of ${TICKETS}` : `${TICKET_KAS} KAS`}</p>
                </button>
              );
            })}
          </div>
        </div>

        <div className="raffle-king-booths">
          {visitor ? (
            <div className="rk-booth">
              <h2>Buy tickets</h2>
              <p className="lede">
                {live
                  ? `${TICKET_KAS} KAS each. ${TICKETS - filled} of ${TICKETS} seats open. Connect Covex Wallet and buy. The script holds the coin.`
                  : 'Waiting for the live seed coin on this board.'}
              </p>
              <div className="rk-actions" style={{ alignItems: 'center' }}>
                <label className="rk-hint" htmlFor="rk-qty">Tickets</label>
                <input
                  id="rk-qty"
                  type="number"
                  min={1}
                  max={Math.max(1, TICKETS - filled)}
                  value={qty}
                  onChange={(e) => setQty(Math.max(1, Math.min(TICKETS - filled, Number(e.target.value) || 1)))}
                  style={{ width: 72 }}
                />
                {!address ? (
                  <button type="button" className="rk-btn rk-btn-gold" onClick={connectNow}>
                    Connect Covex Wallet
                  </button>
                ) : (
                  <button type="button" className="rk-btn rk-btn-gold" disabled={busy || !live || filled >= TICKETS} onClick={() => buyTicket(qty)}>
                    <Ticket size={16} style={{ display: 'inline', marginRight: 8, verticalAlign: '-2px' }} />
                    Buy {qty} ticket{qty === 1 ? '' : 's'}
                  </button>
                )}
              </div>
              {status ? <p className="rk-status" role="status">{status}</p> : null}
            </div>
          ) : null}
          <div className="rk-booth">
            <h2>Open a draw</h2>
            <p className="lede">{lockWhy}</p>
            <input
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder="Creator secret"
              autoComplete="off"
            />
            <div className="rk-actions">
              <button type="button" className="rk-btn rk-btn-gold" disabled={busy || visitor || tipNow <= 0} onClick={startDraw}>
                {busy ? <Loader2 size={16} className="animate-spin" /> : <Crown size={16} style={{ display: 'inline', marginRight: 8, verticalAlign: '-2px' }} />}
                Send 2 KAS seed
              </button>
              {!address ? (
                <button type="button" className="rk-btn rk-btn-line" onClick={connectNow}>Connect</button>
              ) : null}
            </div>
            <p className="rk-hint">A new seed starts an empty board. Paste a kit below to join one that is already open. After the seed locks, publish the draw in Studio so it can appear on Explore.</p>
          </div>

          <div className="rk-booth">
            <h2>Buy a ticket</h2>
            <p className="lede">{buyWhy}</p>
            <input
              value={ticketSecret}
              onChange={(e) => setTicketSecret(e.target.value)}
              placeholder="Ticket secret"
              autoComplete="off"
            />
            <div className="rk-actions">
              <button type="button" className="rk-btn rk-btn-gold" disabled={busy || !live || filled >= TICKETS} onClick={() => buyTicket(1)}>
                <Ticket size={16} style={{ display: 'inline', marginRight: 8, verticalAlign: '-2px' }} />
                Buy one ticket
              </button>
            </div>
          </div>

          <div className="rk-booth">
            <h2>Pay the winner</h2>
            <p className="lede">{drawWhy}</p>
            <div className="rk-actions">
              <button type="button" className="rk-btn rk-btn-gold" disabled={busy || spinning || filled !== TICKETS} onClick={runDraw}>
                <Trophy size={16} style={{ display: 'inline', marginRight: 8, verticalAlign: '-2px' }} />
                {spinning ? 'Naming a seat' : 'Draw'}
              </button>
            </div>
          </div>

          <div className="rk-booth">
            <h2>Return tickets</h2>
            <p className="lede">{refundWhy}</p>
            <div className="rk-actions">
              <button type="button" className="rk-btn rk-btn-ghost" disabled={busy || !refundReady} onClick={refundDraw}>
                Return the draw
              </button>
            </div>
          </div>

          <div className="rk-booth">
            <h2>Next round</h2>
            <p className="lede">After a payout the script returns the 2 KAS seed. This hall locks it again on a new empty board. The same page stays the interface. Visitors see the new seats once the page update is signed.</p>
            <div className="rk-actions">
              <button type="button" className="rk-btn rk-btn-gold" disabled={busy || !canNextRound} onClick={startNextRound}>
                Send 2 KAS for the next round
              </button>
            </div>
          </div>
        </div>

        <section className="rk-booth" style={{ marginTop: '1rem' }}>
          <h2>Draw kit</h2>
          <p className="lede">Paste this to join a draw someone else opened. It does not include secrets. Studio publishes the event after this covenant is compiled.</p>
          <textarea
            value={kitText}
            onChange={(e) => { setKitText(e.target.value); localStorage.setItem(KIT_KEY, e.target.value); }}
            rows={7}
            spellCheck={false}
          />
          {parsed ? <p className="rk-addr">{parsed.address}</p> : null}
          <div className="rk-actions">
            <button type="button" className="rk-btn rk-btn-line" onClick={copyKit}>
              <Copy size={16} style={{ display: 'inline', marginRight: 8, verticalAlign: '-2px' }} />
              Copy kit
            </button>
            {txid ? (
              <Link className="rk-btn rk-btn-gold" to={`/covenant/${txid}/studio`}>
                Open Studio
              </Link>
            ) : null}
          </div>
          {status ? <p className="rk-status" role="status">{status}</p> : null}
          {txid ? <p className="rk-addr">{txid}</p> : null}
        </section>
      </div>
      <HostedConfirmSheet
        open={Boolean(buyConfirm)}
        title={buyConfirm?.count === 1 ? 'Buy 1 ticket' : `Buy ${buyConfirm?.count || 1} tickets`}
        body={`This ticket is ${(buyConfirm?.count || 1) * TICKET_KAS} KAS plus the network fee. Your wallet will ask you to Approve before anything moves.`}
        confirmLabel={buyConfirm?.count === 1 ? 'Approve 1 ticket' : `Approve ${buyConfirm?.count || 1} tickets`}
        waiting={Boolean(buyConfirm?.waiting)}
        onConfirm={() => buyTicket(buyConfirm.count, { approved: true })}
        onOpenWallet={() => openWallet()}
        error={buyConfirm?.error}
        onDecline={approval.cancel}
      />
    </div>
  );
}
