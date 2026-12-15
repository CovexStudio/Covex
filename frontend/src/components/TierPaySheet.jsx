// The tier pay sheet (owner t176u, t182u, t184u, t192u, t56u). One opaque card:
//   First screen: a simple "<Tier> placement" title, one compact summary line (tier, price,
//   duration), Placement for (prefilled with the connected wallet, editable, because anyone can
//   pay for any address) and ONE main button. With Covex Wallet connected it reads "Pay <price>
//   KAS" and opens the wallet approval at once, with the note naming the address and the plain
//   price. Without it, "Connect Covex Wallet to pay" connects and goes straight on to the same
//   approval. A quiet "Pay from another wallet" link below reveals the permanent exact amount,
//   the treasury on one line, a QR and Open in wallet.
//   After approval: a live progress block (sent, N of 6 confirmations, placement active for the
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
  readTierIntent,
  readTierPayment,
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
  const price = typeof tier.price === 'number' ? `${formatKasPrice(tier.price)} KAS` : 'Price unavailable';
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

export function HowItWorks({ validitySpan }) {
  return (
    <details className="tps-how">
      <summary>
        How it works <ChevronDown size={14} aria-hidden="true" />
      </summary>
      <div className="tps-how-body">
        <p>
          Pay with Covex Wallet and the payment carries a note naming the address. Covex credits that address after 6 confirmations. It can be your own address or anyone else's.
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

function shortTx(txid) {
  const t = String(txid || '');
  return t.length > 20 ? `${t.slice(0, 10)}…${t.slice(-8)}` : t;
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
      sub: txid ? `Transaction ${shortTx(txid)}` : 'No transaction id yet.',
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
      text: confirmed ? `${tierName} placement active for` : `${tierName} placement for`,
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
            {r.sub ? <span className="tps-note tps-step-sub">{r.sub}</span> : null}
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
export function TierPayInstructions({ tier, intent, onChangeAddress, onSendFromWallet, canSend, sending, sendError, cancelled = false, onShowWallet, payLabel, stage, extWallets = [], extBusy = null, onPayExt, extError = null }) {
  const uri = intentPaymentUri(intent);
  const status = intentStatusWords(intent, tier.name);
  const done = intent.status === 'confirmed';
  const plain = intent.price_kas || (typeof tier.price === 'number' ? formatKasPrice(tier.price) : '');
  return (
    <div className="tps-pay">
      <div className="tps-for">
        <span className="tps-label">Placement for</span>
        <div className="tps-for-row">
          <ChainId value={intent.beneficiary} kind="address" label="Placement address" />
          {!done && !sending && (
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

          {canSend && (
            <div className="tps-main tps-main-alt">
              <p className="tps-label tps-center tps-other-k">Or with Covex Wallet</p>
              <button
                type="button"
                className="tps-btn tps-btn-ghost"
                onClick={onSendFromWallet}
                disabled={sending}
                data-covex="pay-with-covex-wallet"
              >
                {sending ? (<><Loader2 size={18} className="animate-spin" /> {busyWords(stage)}</>) : (payLabel || `Pay ${plain} KAS`)}
              </button>
              {sending && <WalletWait priceKas={plain} stage={stage} onShowWallet={onShowWallet} />}
              {sendError && <p className="tps-error" role="alert">{sendError}</p>}
              {cancelled ? <p className="tps-calm" role="status" data-testid="tps-cancelled">Payment cancelled. Nothing was sent.</p> : null}
            </div>
          )}
        </div>
      )}

      {!done && onPayExt ? <ExtWalletRow wallets={extWallets} busyId={extBusy} disabled={sending} onPay={onPayExt} label="Or send it from" /> : null}
      {!done && extError ? <p className="tps-error" role="alert">{extError}</p> : null}

      <div className={`tps-status tps-status-${status.tone}`} role="status" aria-live="polite" data-testid="tier-intent-status">
        {status.tone === 'busy' && <Loader2 size={15} className="animate-spin" aria-hidden="true" />}
        {status.tone === 'done' && <Check size={15} aria-hidden="true" />}
        <span>{status.text}</span>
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
  const pollRef = useRef(null);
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

  useEffect(() => {
    if (!edited && connectedAddress) setAddr(connectedAddress);
  }, [connectedAddress, edited]);

  const check = checkPlacementAddress(addr);
  const showFieldError = edited && addr.trim() !== '' && !check.ok;
  const plainPrice = typeof tier.price === 'number' ? formatKasPrice(tier.price) : '';
  const canCovex = Boolean(canSendFromWallet && onSendWithNote);
  const sending = stage === 'connecting' || stage === 'preparing' || stage === 'approving';

  // The permanent intent for an address; reuses the one already held when it matches.
  const ensureIntent = useCallback(async (beneficiary) => {
    if (intent && intent.beneficiary === beneficiary) return intent;
    const tierName = apiTierName(tier.id);
    if (!tierName) throw new Error('This tier is not available here.');
    const it = await createTierIntent({ beneficiary, tier: tierName }, fetchImpl);
    setIntent(it);
    return it;
  }, [intent, tier.id, fetchImpl]);

  // The one tap. Must be called straight from the click (see lib/tierPayFlow.js).
  const payWithWallet = (typedValue) => {
    if (!canCovex || sending) return;
    setError(null);
    setSendError(null);
    setCancelled(false);
    const run = payWithCovexWallet({
      typed: typedValue,
      covexAddress: covexConnected ? (connectedAddress || null) : null,
      connect: onConnectCovex,
      prepareWindow: onPrepareWindow,
      ensureIntent,
      send: onSendWithNote,
      onStage: setStage,
    });
    run.then((r) => {
      setStage(null);
      if (r.connectedAs && !edited && !String(typedValue || '').trim()) setAddr(r.connectedAs);
      if (r.cancelled || (r.error && /cancell?ed|declined/i.test(String(r.error)))) { setCancelled(true); return; }
      if (r.error) {
        if (view === 'other') setSendError(r.error); else setError(r.error);
        return;
      }
      const it = r.intent;
      setPaidFor(it?.beneficiary || null);
      setWalletTx(r.txid || null);
      setPayment({ status: 'waiting', confirmations: 0, required_confirmations: it?.required_confirmations || 6 });
      setView('sent');
    });
  };

  const showOther = async () => {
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
    if (extBusy || sending) return;
    setError(null); setSendError(null); setExtError(null); setCancelled(false);
    setExtBusy(walletId);
    try {
      let typedValue = addr;
      if (!String(typedValue || '').trim() && !connectedAddress) {
        const got = await extensionAddress(walletId);
        if (got.cancelled) { setCancelled(true); return; }
        if (!got.address) { setExtError(got.error); return; }
        typedValue = got.address;
        if (!edited) setAddr(got.address);
      }
      const who = payBeneficiary(typedValue, connectedAddress);
      if (!who.ok) { setEdited(true); setError(who.error); return; }
      let it;
      try { it = await ensureIntent(who.value); } catch (e) { setExtError(e.message); return; }
      const r = await payFromExtension({ walletId, to: it.treasury_address, amountKas: it.amount_kas });
      if (r.cancelled) { setCancelled(true); return; }
      if (r.error) { setExtError(r.error); return; }
      setPaidFor(it.beneficiary || who.value);
      setWalletTx(r.txid || null);
      setPayment({ status: 'waiting', confirmations: 0, required_confirmations: it.required_confirmations || 6 });
      if (!r.txid) setView('other'); else setView('sent');
    } finally {
      setExtBusy(null);
    }
  };

  // Live status. The other wallet path follows the amount tag from the moment this sheet got it
  // (as_of); a Covex Wallet payment is followed by its transaction id.
  const finished = view === 'sent' ? payment?.status === 'confirmed' : intent?.status === 'confirmed';
  useEffect(() => {
    if (finished) return undefined;
    if (view === 'sent' && !walletTx) return undefined;
    if (view !== 'sent' && (view !== 'other' || !intent)) return undefined;
    let stop = false;
    const since = intent?.as_of || null;
    const tick = async () => {
      if (view === 'sent') {
        try {
          const p = await readTierPayment(walletTx, fetchImpl);
          if (!stop) setPayment(p);
        } catch {
          // A failed read keeps the last known state; the next tick tries again.
        }
        return;
      }
      try {
        const next = await readTierIntent(intent.intent_id, fetchImpl, since);
        if (!stop) setIntent((prev) => (prev && prev.intent_id === next.intent_id ? { ...next, as_of: prev.as_of } : prev));
      } catch {
        // Same: keep the last known state.
      }
    };
    pollRef.current = setInterval(tick, 4000);
    return () => { stop = true; clearInterval(pollRef.current); };
  }, [view, intent?.intent_id, finished, walletTx, fetchImpl]);

  const done = finished;
  const mainLabel = payButtonLabel({ covexConnected, priceKas: plainPrice });
  const formTitle = done ? 'Placement is active' : view === 'sent' ? 'Payment sent' : (placementName(tier.name) ? `${placementName(tier.name)} placement` : 'Placement');
  const typedBad = addr.trim() !== '' && !check.ok;
  return (
    <div className="tps-page">
      <div className="tps-card">
        <div className="tps-head">
          <button type="button" className="tps-back" onClick={onCancel} disabled={sending}>
            <ArrowLeft size={16} /> {done ? 'Back to pricing' : 'Cancel'}
          </button>
          <h2 className="tps-title">{formTitle}</h2>
                  </div>

        <TierPaySummary tier={tier} validitySpan={validitySpan} />

        {view === 'form' && (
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
              disabled={sending}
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
                  disabled={sending || busy || typedBad}
                  data-covex={covexConnected ? 'pay-with-covex-wallet' : 'connect-covex-wallet-to-pay'}
                >
                  {sending ? (<><Loader2 size={18} className="animate-spin" /> {busyWords(stage)}</>) : mainLabel}
                </button>
                {sending && <WalletWait priceKas={plainPrice} stage={stage} onShowWallet={onShowWallet} />}
              </div>
            )}
            {error && <p className="tps-error" role="alert">{error}</p>}
            {cancelled && view !== 'other' ? <p className="tps-calm" role="status" data-testid="tps-cancelled">Payment cancelled. Nothing was sent.</p> : null}
            <ExtWalletRow wallets={extWallets} busyId={extBusy} disabled={sending || busy || typedBad} onPay={payWithExt} />
            {extError ? <p className="tps-error" role="alert">{extError}</p> : null}

            <button
              type={canCovex ? 'button' : 'submit'}
              className={canCovex ? 'tps-link tps-quiet' : 'tps-btn tps-btn-primary'}
              onClick={canCovex ? showOther : undefined}
              disabled={sending || busy}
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
            extError={extError}
          />
        )}

        {view === 'sent' && (
          <PaymentProgress txid={walletTx} payment={payment} beneficiary={paidFor} tierName={tier.name} />
        )}

        <HowItWorks validitySpan={validitySpan} />
      </div>
    </div>
  );
}
