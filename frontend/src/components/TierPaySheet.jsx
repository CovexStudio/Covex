// The tier pay sheet. One opaque card:
// First screen: a simple "<Tier> placement" title, one compact summary line (tier, price,
//   duration), Placement for (prefilled with the connected wallet, editable, because anyone can
//   pay for any address) and ONE main button. With Covex Wallet connected it reads "Pay <price>
//   KAS" and opens the wallet approval at once, with the note naming the address and the plain
//   price. Without it, "Connect Covex Wallet to pay" connects and goes straight on to the same
//   approval. A quiet "Pay from another wallet" link below reveals the permanent exact amount,
//   the treasury on one line, a QR and Open in wallet.
// After approval: a live progress block (sent, N of 6 confirmations, placement active for the
//   address). The ordering of the wallet steps lives in lib/tierPayFlow.js.
// Everything the backend says comes through lib/tierIntent.js.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, Copy, Loader2, ChevronDown } from '../lib/routeIcons.js';
import LazyQRCode from './LazyQRCode.jsx';
import { ChainId } from './ChainId.jsx';
import {
  checkPlacementAddress,
  apiTierName,
  createTierIntent,
  validTierAmounts,
  readTierIntent,
  readTierPayment,
  readPlacement,
  intentPaymentUri,
  intentStatusWords,
} from '../lib/tierIntent.js';
import { payBeneficiary, payWithCovexWallet } from '../lib/tierPayFlow.js';
import { installedExtWallets, payFromExtension, extensionAddress } from '../lib/extPay.js';
import { tierPriceWords, formatKasPrice } from '../lib/tierQuote.js';
import '../styles/tierPaySheet.css';

function CopyValue({ text, label }) {
  const [done, setDone] = useState(false);
  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 1400);
    } catch {
      setDone(false);
    }
  };
  return (
    <button type="button" className="tps-copy" onClick={onCopy} aria-label={label}>
      {done ? <Check size={14} /> : <Copy size={14} />}
      <span>{done ? 'Copied' : 'Copy'}</span>
    </button>
  );
}

// Display name for the title and the summary line. Stored ids stay as they are (PRO, MAX).
function placementName(name) {
  const n = String(name || '').trim();
  if (!n) return '';
  return n.charAt(0).toUpperCase() + n.slice(1).toLowerCase();
}

function payButtonLabel({ covexConnected, priceKas }) {
  if (!covexConnected) return 'Connect Covex Wallet to pay';
  return priceKas ? `Pay ${priceKas} KAS` : 'Pay with Covex Wallet';
}

export function TierPaySummary({ tier, validitySpan }) {
  const price = formatKasPrice(tier.price) !== null ? `${formatKasPrice(tier.price)} KAS` : 'Price unavailable';
  // A euro priced tier also states the euro price, the rate and how long the quote holds.
  const words = tier.currency === 'EUR' ? tierPriceWords(tier) : null;
  const name = placementName(tier.name) || 'Tier';
  const period = validitySpan || 'fixed period';
  return (
    <div className="tps-summary-wrap">
      <p className="tps-summary" role="group" aria-label="Order summary">
        {name}, {price}, {period}
      </p>
      {words?.amount ? <p className="tps-note">{words.amount}</p> : null}
    </div>
  );
}

export function HowItWorks({ validitySpan, confirmations }) {
  return (
    <details className="tps-how">
      <summary>
        How it works <ChevronDown size={14} aria-hidden="true" />
      </summary>
      <div className="tps-how-body">
        <p>
          Pay with Covex Wallet and the payment carries a note naming the address. Covex credits that address after {confirmations ? `${confirmations} confirmations` : 'the required confirmations'}. It can be your own address or anyone else's.
        </p>
        <p>
          From any other Kaspa wallet, send the exact amount shown. Its last digits identify the address you typed.
        </p>
        <p>
          Each payment buys one period of {validitySpan || 'placement'}. Nothing renews by itself, and when it ends your covenant stays where it is.
        </p>
      </div>
    </details>
  );
}


// Live progress once Covex Wallet sent the payment: sent, N of 6 confirmations, placement active.
// `payment` is /api/tier-payments/<txid> (waiting, seen or confirmed).
export function PaymentProgress({ txid, payment, beneficiary, tierName }) {
  const need = Number(payment?.required_confirmations) || 6;
  const confirmed = payment?.status === 'confirmed';
  const n = confirmed ? need : Math.min(Number(payment?.confirmations) || 0, need);
  const rows = [
    {
      key: 'sent',
      done: true,
      text: 'Sent',
      sub: txid ? `Transaction ${txid}` : 'No transaction id yet.',
    },
    {
      key: 'conf',
      done: confirmed,
      busy: !confirmed,
      text: `${n} of ${need} confirmations`,
      sub: payment?.status === 'seen' || confirmed ? 'In a block on Kaspa.' : 'Waiting for the first block.',
    },
    {
      key: 'active',
      done: confirmed,
      text: confirmed ? `Payment confirmed for ${tierName} placement` : `${tierName} placement for`,
      address: beneficiary,
    },
  ];
  return (
    <div className="tps-progress" role="status" aria-live="polite" data-testid="tier-payment-progress">
      {rows.map((r) => (
        <div key={r.key} className={`tps-step${r.done ? ' tps-step-done' : ''}`} data-step={r.key}>
          <span className="tps-step-icon" aria-hidden="true">
            {r.done ? <Check size={14} /> : r.busy ? <Loader2 size={14} className="animate-spin" /> : null}
          </span>
          <div className="tps-step-body">
            <span className="tps-step-text">{r.text}</span>
            {r.address ? <ChainId value={r.address} kind="address" label="Placement address" /> : null}
            {r.sub ? <span className="tps-note tps-step-sub break-all">{r.sub}</span> : null}
          </div>
        </div>
      ))}
    </div>
  );
}

function WalletWait({ priceKas, stage, onShowWallet }) {
  const words = stage === 'connecting'
    ? 'Connect in the wallet window. The payment approval follows.'
    : `Approve the ${priceKas} KAS payment in Covex Wallet. Nothing leaves your wallet until you approve it.`;
  return (
    <div className="tps-wait">
      <p>{words}</p>
      {onShowWallet && (
        <button type="button" className="tps-link" onClick={onShowWallet} data-covex="show-wallet-window">Show the wallet window</button>
      )}
    </div>
  );
}

function busyWords(stage) {
  if (stage === 'connecting') return 'Connecting Covex Wallet';
  if (stage === 'preparing') return 'Preparing the payment';
  return 'Waiting for your approval';
}

// Installed browser wallets for this payment only. Covenant steps never use these.
export function ExtWalletRow({ wallets, busyId, disabled, onPay, label = 'Or pay with' }) {
  if (!wallets || wallets.length === 0) return null;
  return (
    <div className="tps-ext" data-testid="tps-ext-wallets">
      <p className="tps-ext-k">{label}</p>
      <div className="tps-ext-row">
        {wallets.map((w) => (
          <button key={w.id} type="button" className="tps-ext-b" onClick={() => onPay(w.id)} disabled={disabled || !!busyId} data-covex={`pay-with-${w.id.toLowerCase()}`} aria-label={`Pay with ${w.name}`}>
            <img src={w.icon} alt="" width="20" height="20" />
            <span>{busyId === w.id ? `Approve in ${w.name}` : w.name}</span>
            {busyId === w.id ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : null}
          </button>
        ))}
      </div>
    </div>
  );
}

// The other wallet path, exported so a test can render it with a fixed intent: the permanent exact
// amount, the treasury on one line, a QR, Open in wallet, and a live status line.
export function TierPayInstructions({ tier, intent, onChangeAddress, onSendFromWallet, canSend, sending, sendError, cancelled = false, onShowWallet, payLabel, stage, extWallets = [], extBusy = null, onPayExt, extError = null, stale = false, quoteEnded = false }) {
  const uri = intentPaymentUri(intent);
  const status = intentStatusWords(intent, tier.name);
  const done = intent.status !== 'waiting' || stale;
  const plain = intent.price_kas || (formatKasPrice(tier.price) ?? '');
  return (
    <div className="tps-pay">
      <div className="tps-for">
        <span className="tps-label">Placement for</span>
        <div className="tps-for-row">
          <ChainId value={intent.beneficiary} kind="address" label="Placement address" />
          {!done && !sending && !extBusy && (
            <button type="button" className="tps-link" onClick={onChangeAddress}>Change</button>
          )}
        </div>
      </div>

      {!done && (
        <div className="tps-other">
          <div className="tps-amount">
            <span className="tps-label">Send exactly</span>
            <div className="tps-amount-row">
              <span className="tps-amount-v" data-testid="tier-intent-amount">{intent.amount_kas} KAS</span>
              <CopyValue text={intent.amount_kas} label="Copy amount" />
            </div>
            <p className="tps-note">Keep every digit exact.</p>
          </div>

          <div className="tps-qr-wrap">
            <div className="tps-qr" data-qr-value={uri} aria-label="QR code to pay the treasury">
              <LazyQRCode value={uri} size={184} level="M" marginSize={0} bgColor="#ffffff" fgColor="#06110e" />
            </div>
            <div className="tps-qr-side">
              <span className="tps-label">Send to</span>
              <ChainId value={intent.treasury_address} kind="address" label="Treasury address" />
              <p className="tps-note">Scan with any Kaspa wallet or copy the amount and address.</p>
              <a className="tps-btn tps-btn-ghost" href={uri} data-covex="kaspa-pay-link">Open in wallet</a>
            </div>
          </div>

          {canSend && !quoteEnded && (
            <div className="tps-main tps-main-alt">
              <p className="tps-label tps-center tps-other-k">Or with Covex Wallet</p>
              <button
                type="button"
                className="tps-btn tps-btn-ghost"
                onClick={onSendFromWallet}
                disabled={sending || !!extBusy}
                data-covex="pay-with-covex-wallet"
              >
                {sending ? (<><Loader2 size={18} className="animate-spin" /> {busyWords(stage)}</>) : (payLabel || `Pay ${plain} KAS`)}
              </button>
              {sending && <WalletWait priceKas={plain} stage={stage} onShowWallet={onShowWallet} />}
              {sendError && <p className="tps-error" role="alert">{sendError}</p>}
              {cancelled ? <p className="tps-calm" role="status" data-testid="tps-cancelled">Payment cancelled.</p> : null}
            </div>
          )}
        </div>
      )}

      {intent.tx_id && (
        <div className="tps-note">
          <p>Payment of {intent.amount_kas} KAS</p>
          <p style={{overflowWrap:'anywhere'}}>Transaction {intent.tx_id}</p>
          <span>Payer</span>
          <ChainId value={intent.payer} kind="address" label="Payer address" />
        </div>
      )}
      {!done && onPayExt ? <ExtWalletRow wallets={extWallets} busyId={extBusy} disabled={sending} onPay={onPayExt} label="Or send it from" /> : null}
      {!done && extError ? <p className="tps-error" role="alert">{extError}</p> : null}

      <div className={`tps-status tps-status-${status.tone}`} role="status" aria-live="polite" data-testid="tier-intent-status">
        {status.tone === 'busy' && <Loader2 size={15} className="animate-spin" aria-hidden="true" />}
        {status.tone === 'done' && <Check size={15} aria-hidden="true" />}
        <span>{stale ? 'Payment status unavailable. Checking again. Check your wallet before paying again.' : status.text}</span>
      </div>
    </div>
  );
}

export default function TierPaySheet({
  tier,
  validitySpan,
  connectedAddress,
  covexConnected = false,
  canSendFromWallet = true,
  onConnectCovex,
  onPrepareWindow,
  onSendWithNote,
  onShowWallet,
  onCancel,
  initialIntent = null,
  initialView = null,
  fetchImpl,
}) {
  const [addr, setAddr] = useState(connectedAddress || '');
  // True only once the person TYPED in the field. Focusing or leaving it does not count, so a
  // wallet connected after the sheet opened still fills an untouched field (t192u).
  const [edited, setEdited] = useState(false);
  const [intent, setIntent] = useState(initialIntent);
  const [view, setView] = useState(initialView || (initialIntent ? 'other' : 'form'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [cancelled, setCancelled] = useState(false);
  const [stage, setStage] = useState(null);
  const [sendError, setSendError] = useState(null);
  const [walletTx, setWalletTx] = useState(null);
  const [payment, setPayment] = useState(null);
  const [paidFor, setPaidFor] = useState(null);
  const [reviewed, setReviewed] = useState(null);
  const [stale, setStale] = useState(false);
  const [quoteEnded, setQuoteEnded] = useState(false);
  const [placement, setPlacement] = useState(null);
  const mounted = useRef(false);
  const canStillPay = useRef(true);
  const quoteOpen = useCallback(() => tier.currency !== 'EUR' ||
    (Number.isSafeInteger(tier.quoteValidUntil) && Date.now() < tier.quoteValidUntil * 1000),
  [tier.currency, tier.quoteValidUntil]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (tier.currency !== 'EUR') return undefined;
    let timer;
    function checkQuote() {
      if (!quoteOpen()) { setQuoteEnded(true); return; }
      timer = setTimeout(checkQuote, Math.min(2147483647, tier.quoteValidUntil * 1000 - Date.now()));
    }
    checkQuote();
    return () => clearTimeout(timer);
  }, [tier.currency, tier.quoteValidUntil, quoteOpen]);
  const [extWallets, setExtWallets] = useState([]);
  const [extBusy, setExtBusy] = useState(null);
  const [extError, setExtError] = useState(null);

  // Extensions inject their provider a moment after load, so look twice.
  useEffect(() => {
    const look = () => { try { setExtWallets(installedExtWallets()); } catch { setExtWallets([]); } };
    look();
    const t = setTimeout(look, 900);
    return () => clearTimeout(t);
  }, []);

  // Synchronize untouched suggestions before rendering the form. Never
  // leave the previous account selected after a disconnect or replace an
  // explicitly typed placement address when a different wallet connects.
  if (!busy && !extBusy && !stage && view === 'form' && addr !== (connectedAddress || '')) {
    if (!edited && connectedAddress) setAddr(connectedAddress);
    else if (!edited) setAddr('');
  }

  const check = checkPlacementAddress(addr);
  const showFieldError = edited && addr.trim() !== '' && !check.ok;
  const plainPrice = formatKasPrice(tier.price) ?? '';
  const canCovex = Boolean(canSendFromWallet && onSendWithNote);
  const sending = stage === 'connecting' || stage === 'preparing' || stage === 'approving';
  const locked = sending || busy || !!extBusy;

  // The permanent intent for an address; reuses the one already held when it matches.
  const ensureIntent = useCallback(async (beneficiary) => {
    if (!mounted.current || !canStillPay.current || !quoteOpen()) {
      throw new Error('Review the current price before continuing.');
    }
    const tierName = apiTierName(tier.id);
    if (intent && intent.beneficiary === beneficiary && intent.tier === tierName &&
        validTierAmounts(intent, tier.price)) return intent;
    if (!tierName) throw new Error('This tier is not available here.');
    const it = await createTierIntent({ beneficiary, tier: tierName, quotedKas: tier.price }, fetchImpl);
    if (!mounted.current || !quoteOpen()) throw new Error('Review the current price before continuing.');
    setIntent(it);
    if (it.status !== 'waiting') {
      canStillPay.current = false;
      setView('other');
      throw new Error('A payment is already recorded.');
    }
    return it;
  }, [intent, tier.id, tier.price, fetchImpl, quoteOpen]);

  // The one tap. Must be called straight from the click (see lib/tierPayFlow.js).
  const payWithWallet = (typedValue) => {
    if (!canCovex || locked || !canStillPay.current || !quoteOpen()) return;
    setError(null);
    setSendError(null);
    setCancelled(false);
    const run = payWithCovexWallet({
      typed: typedValue,
      covexAddress: covexConnected ? (connectedAddress || null) : null,
      connect: onConnectCovex,
      prepareWindow: onPrepareWindow,
      ensureIntent,
      send: (request,payer) => mounted.current && canStillPay.current && quoteOpen()
        ? onSendWithNote(request,payer)
        : {error:'Review the current payment before continuing.'},
      onStage: setStage,
    });
    run.then((r) => {
      if (!mounted.current) return;
      setStage(null);
      if (r.uncertain || r.outcomeUnknown || (r.stage === 'sent' && !/^[a-f0-9]{64}$/.test(r.txid))) {
        setView('uncertain');
        return;
      }
      if (r.connectedAs && !edited && !String(typedValue || '').trim()) setAddr(r.connectedAs);
      if (r.cancelled || (r.error && /cancell?ed|declined/i.test(String(r.error)))) { setCancelled(true); return; }
      if (r.error) {
        if (view === 'other') setSendError(r.error); else setError(r.error);
        return;
      }
      const it = r.intent;
      setReviewed({intent:it, via:'note', payer:r.connectedAs});
      setPaidFor(it?.beneficiary || null);
      setWalletTx(r.txid || null);
      setPayment({ status: 'waiting', confirmations: 0, required_confirmations: it?.required_confirmations || 6 });
      setView('sent');
    });
  };

  const showOther = async () => {
    if (locked || !quoteOpen()) return;
    setError(null);
    const who = payBeneficiary(addr, connectedAddress);
    if (!who.ok) { setEdited(true); setError(who.error); return; }
    setBusy(true);
    try {
      await ensureIntent(who.value);
      setView('other');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  // Pay the exact amount of this address's intent from an installed browser wallet. The amount
  // tag identifies the address, so the watcher credits it like any other exact amount payment.
  const payWithExt = async (walletId) => {
    if (locked || !canStillPay.current) return;
    setError(null); setSendError(null); setExtError(null); setCancelled(false);
    setExtBusy(walletId);
    try {
      let typedValue = view === 'other' ? intent?.beneficiary : addr;
      if (!String(typedValue || '').trim() && !connectedAddress) {
        const got = await extensionAddress(walletId);
        if (got.cancelled) { setCancelled(true); return; }
        if (!got.address) { setExtError(got.error); return; }
        typedValue = got.address;
        if (!edited) setAddr(got.address);
      }
      const who = payBeneficiary(typedValue, connectedAddress);
      if (!who.ok) { setEdited(true); setError(who.error); return; }
      // The tagged amount differs from the base price. Show that exact
      // amount before asking an extension to approve it.
      if (view === 'form') {
        try {
          await ensureIntent(who.value);
          setView('other');
        } catch (e) { setExtError(e.message); }
        return;
      }
      const it = intent;
      if (!it || it.status !== 'waiting' || it.beneficiary !== who.value || !validTierAmounts(it,tier.price)) return;
      const r = await payFromExtension({
        walletId, to: it.treasury_address, amountKas: it.amount_kas,
        canApprove: () => mounted.current && canStillPay.current,
      });
      if (!mounted.current) return;
      if (r.cancelled) { setCancelled(true); return; }
      if (r.stage === 'send' || (r.sent && !/^[a-f0-9]{64}$/.test(r.txid))) {
        setView('uncertain');
        return;
      }
      if (r.error) { setExtError(r.error); return; }
      setReviewed({intent:it, via:'tag', payer:r.from});
      setPaidFor(it.beneficiary);
      setWalletTx(r.txid);
      setPayment({ status: 'waiting', confirmations: 0, required_confirmations: it.required_confirmations });
      setView('sent');
    } finally {
      setExtBusy(null);
    }
  };

  // Live status. The other wallet path follows the amount tag from the moment this sheet got it
  // (as_of); a Covex Wallet payment is followed by its transaction id.
  const finished = view === 'sent' ? payment?.status === 'confirmed' : intent?.status === 'confirmed';
  useEffect(() => {
    if (finished || (view === 'sent' ? !walletTx : (view !== 'other' || !intent))) return undefined;
    let stop = false;
    let timer;
    const since = intent?.as_of || null;
    const tick = async () => {
      try {
        if (view === 'sent') {
          const p = await readTierPayment(walletTx, fetchImpl, reviewed);
          if (!stop) setPayment(p);
        } else {
          const next = await readTierIntent(intent.intent_id, fetchImpl, since, intent);
          if (!stop) {
            canStillPay.current = next.status === 'waiting';
            setIntent({ ...next, as_of: since });
          }
        }
        if (!stop) setStale(false);
      } catch {
        if (!stop) {
          canStillPay.current = false;
          setStale(true);
        }
      }
      if (!stop) timer = setTimeout(tick, 4000);
    };
    timer = setTimeout(tick, 4000);
    return () => { stop = true; clearTimeout(timer); };
  }, [view, intent, finished, walletTx, reviewed, fetchImpl]);

  const beneficiary = view === 'sent' ? paidFor : intent?.beneficiary;
  useEffect(() => {
    if (!finished || !beneficiary) return undefined;
    let stop = false;
    let timer;
    const load = async () => {
      setPlacement(null);
      try {
        const current = await readPlacement(beneficiary, fetchImpl);
        if (stop) return;
        setPlacement(current);
        if (current.state === 'active') {
          timer = setTimeout(load, Math.max(1, Math.min(2147483647, current.until * 1000 - Date.now())));
        }
      } catch {
        if (!stop) {
          setPlacement({ state:'unavailable' });
          timer = setTimeout(load, 15000);
        }
      }
    };
    load();
    return () => { stop = true; clearTimeout(timer); };
  }, [finished, beneficiary, fetchImpl]);

  const done = finished;
  const mainLabel = payButtonLabel({ covexConnected, priceKas: plainPrice });
  const formTitle = done ? 'Payment confirmed' : view === 'uncertain' ? 'Check wallet history' : view === 'sent' ? 'Payment sent' : (placementName(tier.name) ? `${placementName(tier.name)} placement` : 'Placement');
  const typedBad = addr.trim() !== '' && !check.ok;
  return (
    <div className="tps-page">
      <div className="tps-card">
        <div className="tps-head">
          <button type="button" className="tps-back" onClick={onCancel} disabled={locked}>
            <ArrowLeft size={16} /> {done || view === 'sent' || view === 'uncertain' || intent?.status === 'seen' ? 'Back to pricing' : 'Cancel'}
          </button>
          <h2 className="tps-title">{formTitle}</h2>
                  </div>

        <TierPaySummary tier={tier} validitySpan={validitySpan} />

        {view === 'uncertain' && (
          <p className="tps-error" role="alert">The wallet did not return a reliable receipt. Check its history before paying again.</p>
        )}
        {quoteEnded && view === 'form' && (
          <p className="tps-error" role="alert">This quote has ended. Return to pricing to review the latest amount.</p>
        )}
        {view === 'form' && !quoteEnded && (
          <form
            className="tps-form"
            onSubmit={(e) => { e.preventDefault(); if (canCovex) payWithWallet(addr); else showOther(); }}
            noValidate
          >
            <label className="tps-label" htmlFor="tps-beneficiary">Placement for</label>
            <input
              id="tps-beneficiary"
              type="text"
              inputMode="text"
              className={`tps-input${showFieldError ? ' tps-input-bad' : ''}`}
              value={addr}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="off"
              placeholder="kaspa:"
              aria-describedby="tps-beneficiary-hint"
              aria-invalid={showFieldError ? 'true' : 'false'}
              disabled={locked}
              onChange={(e) => { setAddr(e.target.value.replace(/\s+/g, '')); setEdited(true); setError(null); }}
            />
            <div className="tps-field-foot">
              <p id="tps-beneficiary-hint" className="tps-note">
                {showFieldError
                  ? <span className="tps-bad">{check.error}</span>
                  : connectedAddress && addr.trim().toLowerCase() === connectedAddress.toLowerCase()
                    ? 'Pays the connected wallet. You can type another address.'
                    : !connectedAddress && addr.trim() === ''
                      ? 'Leave empty to use the wallet you connect.'
                      : 'Pays this address.'}
              </p>
              {connectedAddress && addr.trim().toLowerCase() !== connectedAddress.toLowerCase() && (
                <button type="button" className="tps-link" onClick={() => { setAddr(connectedAddress); setEdited(false); setError(null); }}>Use my wallet</button>
              )}
            </div>

            {canCovex && (
              <div className="tps-main">
                <button
                  type="submit"
                  className="tps-btn tps-btn-primary"
                  disabled={locked || typedBad}
                  data-covex={covexConnected ? 'pay-with-covex-wallet' : 'connect-covex-wallet-to-pay'}
                >
                  {sending ? (<><Loader2 size={18} className="animate-spin" /> {busyWords(stage)}</>) : mainLabel}
                </button>
                {sending && <WalletWait priceKas={plainPrice} stage={stage} onShowWallet={onShowWallet} />}
              </div>
            )}
            {error && <p className="tps-error" role="alert">{error}</p>}
            {cancelled && view !== 'other' ? <p className="tps-calm" role="status" data-testid="tps-cancelled">Payment cancelled.</p> : null}
            <ExtWalletRow wallets={extWallets} busyId={extBusy} disabled={locked || typedBad} onPay={payWithExt} />
            {extError ? <p className="tps-error" role="alert">{extError}</p> : null}

            <button
              type={canCovex ? 'button' : 'submit'}
              className={canCovex ? 'tps-link tps-quiet' : 'tps-btn tps-btn-primary'}
              onClick={canCovex ? showOther : undefined}
              disabled={locked}
              data-covex="pay-from-another-wallet"
            >
              {busy ? 'Preparing' : 'Pay from another wallet'}
            </button>
          </form>
        )}

        {view === 'other' && intent && (
          <TierPayInstructions
            tier={tier}
            intent={intent}
            canSend={canCovex}
            sending={sending}
            stage={stage}
            sendError={sendError}
            cancelled={cancelled}
            payLabel={payButtonLabel({ covexConnected, priceKas: intent.price_kas || plainPrice })}
            onSendFromWallet={() => payWithWallet(intent.beneficiary)}
            onShowWallet={onShowWallet}
            onChangeAddress={() => { setView('form'); setSendError(null); }}
            extWallets={extWallets}
            extBusy={extBusy}
            onPayExt={payWithExt}
            stale={stale}
            quoteEnded={quoteEnded}
            extError={extError}
          />
        )}

        {view === 'sent' && (
          <PaymentProgress txid={walletTx} payment={payment} beneficiary={paidFor} tierName={tier.name} />
        )}

        {view === 'sent' && reviewed && (
          <div className="tps-note">
            <p>{reviewed.via === 'tag' ? reviewed.intent.amount_kas : reviewed.intent.price_kas} KAS to the treasury</p>
            <ChainId value={reviewed.intent.treasury_address} kind="address" label="Treasury address" />
            <span>Payer</span>
            <ChainId value={reviewed.payer} kind="address" label="Payer address" />
          </div>
        )}
        {view === 'sent' && stale && (
          <p className="tps-error" role="alert">Payment status unavailable. Checking again. Check your wallet before paying again.</p>
        )}
        {done && (
          <p className="tps-note" role="status" data-testid="placement-status">
            {!placement ? 'Checking current placement.' : placement.state === 'unavailable'
              ? 'Current placement unavailable. Checking again.'
              : `${placementName(placement.tier)} placement ${placement.state === 'active' ? 'active until' : 'ended'} ${new Date(placement.until * 1000).toISOString()}.`}
          </p>
        )}
        <HowItWorks validitySpan={validitySpan} confirmations={intent?.required_confirmations} />
      </div>
    </div>
  );
}
