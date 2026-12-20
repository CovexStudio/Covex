import PageLockUpdate from '../components/PageLockUpdate.jsx';
import { pageLockChange } from '../lib/covenantReuse.js';
import { TicketRecovery, TicketProtection } from './TicketRecovery.jsx';
import { useTicketActions } from './useTicketActions.js';
import { priorSettlement } from '../lib/ticketBoard.js';
import { useDrawCoin } from './useDrawCoin.js';
import { extendsBoard, openingBoard, publicBoard } from '../lib/ticketRecovery.js';
import { mobileCovexBridge } from '../lib/signingRequest.js';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useWallet } from './WalletContext';
import EventChrome from './EventChrome.jsx';
import { fetchAddressTransactions, fetchAddressUtxos as confirmedUtxos } from '../lib/kaspaPublicApi';
const fetchAddressUtxos = (address, network, signal, options) =>
  confirmedUtxos(address, network, signal, { ...options, includePending: true });
import { apiUrl } from '../lib/apiBase';
import useNowDaa from '../components/composer/useNowDaa.js';
import { isNowDaaUsable } from '../lib/composer/nowDaa.js';
import { absoluteProgress } from '../lib/liveTrackers.js';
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

const codec = { kitAddress, publicKit, tickets:TICKETS };
const rules = {
  family: KIT_KEY, codec, payerFor:connect => payerFromClick({ connect,action:'review this draw' }), xonlyOf, waitForWalletUtxos, fetchAddressUtxos,
  blake2b256, termsFrom, emptyBoard, drawIndex, filledCount, nextRoundKit,
  planSeedSend, planTicket10Buy, planTicket10Draw, planTicket10Refund,
  signaturesFromWallet, walletTxJson, restTransaction, broadcastTransaction,
  TICKETS, TICKET_SOMPI, SEED_SOMPI, publicKit, kitAddress,
};

export default function LuckyHall(props) {
  const { pageId='', initialKit, redeemHex }=props;
  const published=kitTextFromProps(initialKit,redeemHex);
  // A route change must withdraw outstanding reviews before the next page
  // can read their result, even if the hall component itself is reused.
  const source=publicBoard(published,codec);
  return <DrawSession key={JSON.stringify([pageId, source])} {...props} published={source} />;
}

function DrawSession({ chrome=false, compact=false, visitor=false, published, pageId='', creatorAddr='' }) {
  const wallet = useWallet();
  const { address, prepareWalletWindow, connect } = wallet;
  const [kitText, setKitText] = useState(()=>openingBoard({family:KIT_KEY,page:pageId,published,visitor,codec,preferNewerKit}));
  const [pageUpdate,setPageUpdate]=useState(null);
  const [status,setStatus]=useState('');
  const tipReading = useNowDaa(true, 'mainnet');

  const [quantity, setQty] = useState(1);
  const canonical = useMemo(()=>publicBoard(kitText,codec),[kitText]);
  const kit = useMemo(()=>canonical ? JSON.parse(canonical) : null,[canonical]);
  const parsed = useMemo(()=>kit ? kitAddress(kit) : null,[kit]);
  const [publicTicket, setPublicTicket] = useState(null);
  const [receipt,setReceipt]=useState(()=>priorSettlement(KIT_KEY,pageId,parsed?.scriptHex));
  const filled = parsed ? filledCount(parsed.board) : 0;
  const qty = Math.max(1,Math.min(TICKETS-filled,quantity));
  const expected = receipt?.kit && !receipt.unknown ? receipt.id : '';
  const reading = useDrawCoin(parsed,expected,fetchAddressUtxos);
  const coin = reading.coin;
  const live = Boolean(coin && !coin.pending);
  const lockedKas = live ? Number(coin.amount) / 1e8 : 0;
  const tipNow = tipReading.state === 'live' && isNowDaaUsable(tipReading) ? tipReading.nowDaa : 0;
  const refundReady = Boolean(live && tipNow > 0 && parsed && BigInt(tipNow) >= parsed.terms.refundAfter);
  const liveProgress = parsed
    ? absoluteProgress({ tipDaa: tipNow || null, lockDaa: Number(parsed.terms.refundAfter) })
    : null;
  const slots = parsed?.board.slots || emptyBoard().slots;
  const canNextRound = receipt?.confirmed && !receipt.nextId && ['draw','refund'].includes(receipt.kind) && nextRoundReady({
    live: !!coin, filled, tickets: TICKETS, refunded:receipt.kind==='refund', tipNow, pending:reading.status!=='absent',
  });

  function offerBoard(kit, liveKit, txId, signer, kind) {
    const lock=liveLockRecord({
      txId, address:liveKit.address, redeemHex:bytesToHex(liveKit.redeem),
      redeemKind:'raffle_lucky', kit,
    });
    if (kind === 'ticket') {
      setPublicTicket({ id: txId, failed: false });
      void recordLiveRaffleCoin({liveLock:lock}).catch(() => {
        setPublicTicket(latest => latest?.id === txId ? { id: txId, failed: true } : latest);
      });
    }
    if (signer && (!creatorAddr || signer.toLowerCase()===creatorAddr.toLowerCase()))
      setPageUpdate(pageLockChange(pageId,signer,lock));
  }

  const {
    approval, busy, blocksSpend, cancelable, spinning, secret, ticketSecret, setSecret, setTicketSecret,
    cancel, clearReceipt, checkReceipt, buyTicket, startDraw, startNextRound, refundDraw, runDraw,
  }=useTicketActions({
    rules,wallet,parsed,coin,pageId,visitor,creatorAddr,tipReading,tipNow,setKitText,setStatus,offerBoard,
    canRestart:canNextRound,receipt,setReceipt,
  });
  const buyConfirm=approval.dialog;
  const txid=receipt?.id;
  const winnerSeat=receipt?.confirmed ? receipt.winner : null;
  const canBuy=!!coin && !blocksSpend && filled<TICKETS;
  const pending=!receipt?.confirmed && (coin?.pending || (receipt && !live));
  const primary=!!(pageId && published);
  const lockKit=busy || !!buyConfirm || !!receipt?.unknown;

  // A continuation must extend the same terms and sold-seat prefix. Results
  // from an earlier route, a manual edit or a concurrent review cannot apply.
  useEffect(() => {
    if (reading.status!=='absent' || !parsed || !pageId || lockKit || receipt) return;
    const controller=new AbortController();
    const { signal }=controller;
    followLiveP2sh({
      originTxId: pageId,
      originAddress:parsed.address,
      fetchUtxos:addr=>fetchAddressUtxos(addr,'mainnet',signal),
      fetchTxs:addr=>fetchAddressTransactions(addr,'mainnet',signal),
    }).then(async hop=>{
      if (signal.aborted || !hop || hop.hop<1) return;
      const body=await fetch(apiUrl(`/covenants/${encodeURIComponent(hop.txId)}`),{signal}).then(r=>r.ok?r.json():null);
      if (signal.aborted) return;
      const candidate=kitFromRedeem(body?.covenant?.redeem_script_hex || '');
      if (!candidate || !extendsBoard(kit,candidate) || kitAddress(candidate).address!==hop.address) return;
      setKitText(previous => previous===kitText ? preferNewerKit(previous,JSON.stringify(candidate,null,2)) : previous);
    }).catch(()=>{});
    return ()=>controller.abort();
  },[reading.status,parsed,pageId,lockKit,receipt,kit,kitText]);

  const disclosure = useMemo(() => ({
    purpose: 'Fifty tickets of 1 KAS. The script pays 49 KAS to the winning key and 1 KAS of fee. The 2 KAS seed returns to the creator.',
    who_is_behind: 'This page is listed on Covex. You fund the 2 KAS seed from your own wallet. Covex does not hold the coin or keep the creator secret.',
    visitor_action: 'Connect Covex Wallet. Send 2 KAS to open a draw, or paste a public kit and buy a 1 KAS ticket. Share ticket secrets at draw time in sale order.',
    script_disclosure: parsed
      ? 'This kit compiles the fifty-seat ticket redeem. Type script to dump the bytes. Buy, draw, and refund are the buttons on this page.'
      : 'Each draw compiles a unique P2SH from the creator key, fee key, secret commitment, refund DAA, and the fifty-seat board. Open a draw or paste a kit to load that redeem here.',
    fees: 'The script pays 1 KAS to the fee key when a winner is drawn. The 2 KAS seed returns, then the creator can approve a separate next round. A refund after DAA returns every sold ticket at 1 KAS and returns the seed. Network fees come from a separate wallet coin.',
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

  async function connectNow() {
    if (!openWallet()) return;
    try {
      await connect(mobileCovexBridge(globalThis.window) ? 'Covex' : 'CovexWeb');
    } catch (error) {
      setStatus(error?.message || 'The wallet did not open.');
    }
  }

  async function copyKit() {
    if (!canonical) {
      setStatus('Enter a valid public draw kit first.');
      return;
    }
    try {
      await navigator.clipboard.writeText(canonical);
      setStatus('Kit copied. Share it without the secrets.');
    } catch {
      setStatus('Clipboard unavailable. Check your browser permissions.');
    }
  }

  const buyWhy = !coin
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
    ? 'Wait for the live DAA tip.'
    : `Your wallet locks ${SEED_KAS} KAS as the seed. Keep the creator secret.`;

  return (
    <div className="raffle-king lucky-kaspian">
      {chrome ? (
        <EventChrome
          covenant={eventCovenant}
          emptyCoin={reading.status==='absent' && !pending}
          lockedKas={live ? lockedKas : null}
        />
      ) : null}

      <PageLockUpdate pageId={pageId} proposal={pageUpdate} publish={publishLiveLock} />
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
                <button type="button" className="rk-btn rk-btn-gold" disabled={!canBuy} onClick={() => buyTicket(qty)}>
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
            <p>Locked on chain</p>
            <strong>{live ? `${lockedKas.toFixed(2)} KAS` : pending ? 'Pending' : reading.status==='absent' ? 'None' : 'Not verified'}</strong>
          </div>
          <div className="raffle-king-meter" data-live-daa="1">
            <p>DAA tip</p>
            <strong>{tipNow > 0 ? tipNow.toLocaleString() : '...'}</strong>
          </div>
        </div>
        {pending && <p className="rk-status" role="status">Submission pending. The board may change before confirmation.</p>}
        {receipt?.confirmed && coin?.pending && <p className="rk-status">Transaction confirmed. Waiting for the coin index.</p>}
        {reading.status==='unavailable' && <p className="rk-status" role="alert">Cannot verify this board’s coin. Checking again shortly.</p>}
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
              const hot = winnerSeat === i;
              return (
                <button
                  type="button"
                  key={i}
                  className={`rk-seat lucky-seat${sold ? ' is-sold' : ' is-open'}${hot ? ' is-hot' : ''}`}
                  disabled={sold || !canBuy}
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
                {coin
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
                  onChange={(e) => setQty(Math.max(1, Math.min(TICKETS - filled, Math.trunc(Number(e.target.value)) || 1)))}
                  style={{ width: 72 }}
                />
                {!address ? (
                  <button type="button" className="rk-btn rk-btn-gold" onClick={connectNow}>
                    Connect Covex Wallet
                  </button>
                ) : (
                  <button type="button" className="rk-btn rk-btn-gold" disabled={!canBuy} onClick={() => buyTicket(qty)}>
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
              type="password" disabled={busy} aria-label="Creator secret"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder="Creator secret"
              autoComplete="off" spellCheck={false}
            />
            <div className="rk-actions">
              <button type="button" className="rk-btn rk-btn-gold" disabled={blocksSpend || visitor || !!coin || !!receipt || tipNow <= 0} onClick={startDraw}>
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
              type="password" disabled={busy} aria-label="Ticket secret"
              value={ticketSecret}
              onChange={(e) => setTicketSecret(e.target.value)}
              placeholder="Ticket secret"
              autoComplete="off" spellCheck={false}
            />
            <div className="rk-actions">
              <button type="button" className="rk-btn rk-btn-gold" disabled={!canBuy} onClick={() => buyTicket(1)}>
                <Ticket size={16} style={{ display: 'inline', marginRight: 8, verticalAlign: '-2px' }} />
                Buy one ticket
              </button>
            </div>
          </div>

          <div className="rk-booth">
            <h2>Pay the winner</h2>
            <p className="lede">{drawWhy}</p>
            <div className="rk-actions">
              <button type="button" className="rk-btn rk-btn-gold" disabled={blocksSpend || !live || filled !== TICKETS} onClick={runDraw}>
                <Trophy size={16} style={{ display: 'inline', marginRight: 8, verticalAlign: '-2px' }} />
                {spinning ? 'Naming a seat' : 'Draw'}
              </button>
            </div>
          </div>

          <div className="rk-booth">
            <h2>Return tickets</h2>
            <p className="lede">{refundWhy}</p>
            <div className="rk-actions">
              <button type="button" className="rk-btn rk-btn-ghost" disabled={blocksSpend || !refundReady} onClick={refundDraw}>
                Return the draw
              </button>
            </div>
          </div>

          <div className="rk-booth">
            <h2>Next round</h2>
            <p className="lede">After a payout or refund, check confirmation and wait for the previous coin to clear. Starting another round needs a separate 2 KAS approval.</p>
            <div className="rk-actions">
              <button type="button" className="rk-btn rk-btn-gold" disabled={busy || !canNextRound} onClick={startNextRound}>
                Send 2 KAS for the next round
              </button>
            </div>
          </div>
        </div>

        <TicketRecovery family={KIT_KEY} kit={kit} codec={codec} restore={primary || kitText.trim() ? null : setKitText} records={approval.records} disabled={lockKit} importLocal={approval.remember} />
        <section className="rk-booth" style={{ marginTop: '1rem' }}>
          <h2>Draw kit</h2>
          <p className="lede">{primary ? 'This public board follows the event you opened.' : 'Paste a public kit to join a draw. Never paste private backups here.'} Copy kit includes only public fields.</p>
          <textarea
            value={kitText}
            aria-label="Public draw kit" disabled={lockKit} readOnly={primary}
            onChange={(e) => {
              const text=e.target.value;
              if (text.includes('covex.draw-backup.v1')) return setStatus('Private backup detected. Use Import private backups instead.');
              setKitText(text);
              setSecret('');
              setTicketSecret('');
              setPageUpdate(null);
              clearReceipt();
              setStatus('');
            }}
            rows={7}
            spellCheck={false}
          />
          {parsed ? <p className="rk-addr">{parsed.address}</p> : null}
          <div className="rk-actions">
            <button type="button" className="rk-btn rk-btn-line" onClick={copyKit}>
              <Copy size={16} style={{ display: 'inline', marginRight: 8, verticalAlign: '-2px' }} />
              Copy kit
            </button>
            {txid && receipt?.kit && !receipt.unknown ? (
              <Link className="rk-btn rk-btn-gold" to={`/covenant/${txid}/studio`}>
                Open Studio
              </Link>
            ) : null}
          </div>
          {status ? <p className="rk-status" role="status">{status}</p> : null}
          {cancelable && !approval.prompt && !buyConfirm && <button type="button" className="rk-btn rk-btn-line" onClick={cancel}>Cancel request</button>}
          {txid && <>
            {publicTicket?.id === txid && publicTicket.failed && (
              <p className="rk-status" role="status">Public listing unconfirmed. Keep your ticket file and transaction ID. Check confirmation before continuing. Do not buy the same ticket again.</p>
            )}
            {receipt.restored && !receipt.confirmed && <p className="rk-status">Saved submission. Check confirmation before continuing.</p>}
            {receipt.nextId && <p className="rk-addr">A later seed was already submitted. Check it before continuing. {receipt.nextId}</p>}
            <p className="rk-addr">{txid}</p>
            <button type="button" className="rk-btn rk-btn-line" disabled={busy} onClick={checkReceipt}>Check confirmation</button>
          </>}
        </section>
      </div>
      {approval.prompt && <TicketProtection prompt={approval.prompt} />}
      <HostedConfirmSheet
        dialog={buyConfirm}
        onConfirm={() => buyTicket(buyConfirm.count, { approved: true })}
        onDecline={cancel}
      />
    </div>
  );
}
