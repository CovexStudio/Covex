/* eslint-disable react-refresh/only-export-components -- this module intentionally co-exports its component(s) with related constants/hooks/helpers (tierPaymentRequest, the single URI/memo builder). That only affects dev Fast Refresh granularity, never the production build or tests; splitting these into separate files is not warranted here. */
import { useState, useCallback, useEffect, useMemo, useRef, useLayoutEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useWallet } from '../components/WalletContext';
import { requireAcceptance } from '../lib/legalGate';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { toast } from '../components/ToastContext';
import TierTransparency from '../components/TierTransparency';
import TierPaySheet from '../components/TierPaySheet.jsx';
import TierStatusNotice from '../components/TierStatusNotice.jsx';
import RenewalPrompt from '../components/RenewalPrompt.jsx';
import { disablePrompt } from '../lib/renewalPrompt/preference.js';
import { apiUrl } from '../lib/apiBase';
import { reviewedTierNote } from '../lib/pendingTierPayment.js';
import { isMainnet } from '../lib/network.js';
import { pacedFetch } from '../lib/edgeReadPace.js';
import {
  eligiblePaidStatus,
  readTierStatus,
  readRenewal,
  formatValiditySpan,
  tierStatusUnreachable,
  RENEWAL_DUE,
} from '../lib/paidStatus.js';
import { availableTierPrice, tierSaleDeadline, readTierQuote, formatKasPrice, formatEurAmount, pricePeriodLabel, tierPriceWords } from '../lib/tierQuote.js';
import { TIER_PALETTE } from '../lib/tierPalette';
import { storagePlans, storageBytes, storageMb, capacityPlan, formatDecimalBytes, walletCapacity } from '../lib/planCapacity.js';
import './pricing.css';
import {
  buildKaspaUri,
  tierPaymentMessage,
  hasInjectedKaspaProvider,
  isMobile,
} from '../lib/mobileWallet.js';
// The treasury address is NOT written in this file. It comes from the single committed source of
// truth (src/config/mainnet-treasury.address) that the backend payment verifier is gated against:
// a backend watching any other address refuses to boot. See deploy/TREASURY-ADDRESS-MISMATCH.md.
import { MAINNET_TREASURY_ADDRESS } from '../config/treasury.js';
import { getWalletStorage } from '../lib/platform/api.js';

// PRICES ARE NOT IN THIS FILE. They are operational data served by GET /api/tiers, which the
// backend reads from a pricing file it re-reads whenever it changes (backend/src/pricing.rs).
// An operator edits the price on the box and this page shows the new figure on the next load,
// with no frontend build and no deploy - which is the entire point.
//
// What lives here is the product copy that does NOT change when a price does: the name, the
// description, the feature list and the accent. `price` is filled in at render time from the API.
//
// The money-page rule this file follows: NEVER render a price that might be stale. If the tiers
// call fails we show that the price is unavailable and refuse the payment button, because a wrong
// number on this page is a customer sending the wrong amount and being credited nothing.
const API_TIER_NAME = { FREE: 'EXPLORER', BUILDER: 'BUILDER', PRO: 'PRO', MAX: 'MAX' };

// Format a KAS price for display. It lives in lib/tierQuote.js with the rest of the price
// wording, so every surface renders a figure the same way; re-exported here for existing callers.
export { formatKasPrice };

const TIERS = storagePlans.map(plan => ({ ...plan, accent: TIER_PALETTE[plan.id].color }));

function FindMyPlan({ walletStorage, walletConnected = false, tiersById, onSelectTier, onBuild, validitySpan, loading, checking }) {
  const fileInputRef = useRef(null);
  const measureButton = useRef(null);
  const [newMb, setNewMb] = useState('4');
  const [editedMb, setEditedMb] = useState(null);
  const [measuredCount, setMeasuredCount] = useState(0);
  const [measuredBytes, setMeasuredBytes] = useState(null);
  const [dragActive, setDragActive] = useState(false);
  const walletSynced = !!walletStorage;
  const existingMb = editedMb ?? (walletSynced ? storageMb(walletStorage.committed) : walletConnected ? '' : '0');

  const measureFiles = useCallback((fileList) => {
    const arr = Array.from(fileList || []);
    if (!arr.length) return;
    const total = arr.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
    setMeasuredCount(arr.length);
    setMeasuredBytes(total);
    setNewMb(storageMb(total));
  }, []);

  const parsedNew = measuredBytes ?? storageBytes(newMb);
  const parsedExisting = storageBytes(existingMb);
  const totalBytes = parsedNew === null || parsedExisting === null ? null : parsedNew + parsedExisting;
  const recommendation = capacityPlan(totalBytes);
  const { plan, overMaxBytes } = recommendation || {};
  const matchedTier = plan ? tiersById[plan.id] : null;
  const free = plan?.id === 'FREE';
  const paidOffer = matchedTier?.price && validitySpan
    ? `${formatKasPrice(matchedTier.price)} KAS for ${validitySpan}` : null;
  const waitingForStorage = walletConnected && walletStorage === null && editedMb === null;
  const unsafeSum = totalBytes !== null && !Number.isSafeInteger(totalBytes);
  const badSize = parsedNew === null || unsafeSum;
  const badStored = (parsedExisting === null && !waitingForStorage) || unsafeSum;
  const invalid = badSize && badStored ? 'Both sizes are invalid.' : badSize
    ? 'New event size is invalid.' : 'Already stored amount is invalid.';
  const guidance = unsafeSum
    ? 'The combined size is too large to calculate exactly. Enter smaller sizes.'
    : waitingForStorage && !badSize
      ? 'Waiting for wallet storage. You can enter a size manually.'
      : `${invalid} Enter both sizes as numbers without units. Use 0 or a positive value with up to six decimal places.`;
  const excess = overMaxBytes ? `Exceeds the 500 MB MAX wallet limit by ${formatDecimalBytes(overMaxBytes)}` : '';
  const remaining = plan ? formatDecimalBytes(plan.bytes - totalBytes) : '';
  // Invalid entries already explain the problem through aria-describedby.
  const summary = !recommendation ? '' : plan
    ? `${storageMb(totalBytes)} MB estimated. We recommend ${plan.name}. ${remaining} left.`
    : excess;
  // Announce a complete estimate once the visitor pauses typing. A live
  // wrapper around the whole result reads out partial labels and buttons.
  const [announcement, setAnnouncement] = useState('');
  const lastSummary = useRef(summary);
  useEffect(() => {
    if (lastSummary.current === summary) return;
    const timer = setTimeout(() => {
      lastSummary.current = summary;
      setAnnouncement(summary);
    }, 350);
    return () => clearTimeout(timer);
  }, [summary]);

  return (
    <section className="cxu-finder" aria-labelledby="find-plan-title">
      <div className="cxu-finder-head">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-[#49EACB] light:text-teal-700">Storage calculator</p>
          <h2 id="find-plan-title" data-focus-fragment="" tabIndex={-1} className="mt-1 text-[20px] font-bold tracking-[-0.02em] text-white light:text-slate-900">Find my plan</h2>
        </div>
        <p className="text-[13px] text-gray-400 light:text-slate-600">The calculator adds up file sizes for an estimate. Identical files count once when you publish.</p>
      </div>

      <div className="cxu-finder-grid">
        <div
          className={`cxu-dropzone${dragActive ? ' is-drag' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            measureFiles(e.dataTransfer?.files);
          }}
        >
          <input
            ref={fileInputRef}
            type="file"
            aria-label="Select event files"
            tabIndex={-1}
            multiple
            className="sr-only"
            onChange={(e) => { measureFiles(e.target.files); e.target.value = ''; }}
          />
          <p className="text-[14px] font-semibold text-white light:text-slate-900">
            {measuredCount > 0
              ? `Measured ${measuredCount} file${measuredCount === 1 ? '' : 's'} (${formatDecimalBytes(measuredBytes)})`
              : 'Drop event files here or select them from your device'}
          </p>
          <p className="mt-1 text-[12px] text-gray-400 light:text-slate-600">
            1 MB equals 1,000,000 bytes. Files stay on your device.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              ref={measureButton}
              className="cxu-finder-btn"
              onClick={() => fileInputRef.current?.click()}
            >
              Measure event files
            </button>
            {measuredCount > 0 ? (
              <button
                type="button"
                className="cxu-finder-btn cxu-finder-btn-ghost"
                onClick={() => {
                  measureButton.current?.focus();
                  setMeasuredCount(0);
                  setMeasuredBytes(null);
                  setNewMb('4');
                }}
              >
                Reset
              </button>
            ) : null}
          </div>
        </div>

        <div className="cxu-finder-inputs">
          <label className="cxu-finder-field">
            <span>New event size (MB)</span>
            <input
              type="text"
              inputMode="decimal"
              value={newMb}
              onChange={(e) => { setMeasuredBytes(null); setMeasuredCount(0); setNewMb(e.target.value); }}
              aria-invalid={badSize}
              aria-describedby={badSize ? 'storage-guidance' : undefined}
              aria-label="New event size in MB"
            />
          </label>
          <label className="cxu-finder-field">
            <span>Already stored in wallet (MB)</span>
            <input
              type="text"
              inputMode="decimal"
              value={existingMb}
              onChange={(e) => setEditedMb(e.target.value)}
              aria-invalid={badStored}
              aria-describedby={badStored ? 'storage-guidance' : 'wallet-storage-note'}
              aria-label="Already stored in wallet in MB"
            />
          </label>

          <span id="wallet-storage-note" className="cxu-finder-sync" data-sync={walletSynced ? 'wallet' : walletConnected ? 'pending' : 'off'}>
            {editedMb !== null && walletConnected ? 'Manual estimate' : walletSynced
              ? walletStorage.reserved_bytes
                ? `Includes ${formatDecimalBytes(walletStorage.reserved_bytes)} reserved for uploads`
                : 'Synced from connected wallet'
              : walletConnected
                ? walletStorage === null ? 'Reading wallet storage' : 'Storage unavailable. Enter an estimate.'
                : 'Connect wallet to auto-fill'}
          </span>

          <span className="sr-only" role="status" aria-atomic="true">{summary === announcement ? announcement : ''}</span>
          <div className="cxu-finder-result">
            {!recommendation ? (
              <p id="storage-guidance">{guidance}</p>
            ) : plan ? (
              <>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="plan-result-label text-gray-400 light:text-slate-600">Recommended plan</span>
                  <span className="text-[13px] font-semibold text-[#49EACB] light:text-teal-700">
                    {storageMb(totalBytes)} MB estimated
                  </span>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="plan-estimate">
                    <strong className="text-[18px] font-bold text-white light:text-slate-900">{plan.name}</strong>
                    <p>{plan.label} reusable storage ({remaining} left)</p>
                    {!free && <p id="plan-estimate-price">{paidOffer || (loading
                      ? 'Checking prices…' : `Pricing unavailable for ${plan.name}. Check prices above.`)}</p>}
                  </div>
                  {free || paidOffer ? (
                    <button
                      type="button"
                      className="cxu-finder-btn"
                      aria-disabled={!free && checking}
                      aria-describedby={free ? undefined : 'plan-estimate-price'}
                      onClick={() => free ? onBuild() : !checking && onSelectTier(matchedTier)}
                    >
                      {free ? 'Start free' : checking ? 'Checking plan' : `Choose ${plan.name}`}
                    </button>
                  ) : null}
                </div>
              </>
            ) : (
              <div>
                <strong className="text-[15px] font-bold text-amber-300 light:text-amber-700">{excess}</strong>
                <p className="mt-1 text-[13px] text-gray-300 light:text-slate-600">
                  If all files are new, compress media or remove unused assets before publishing.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

const MAINNET_TREASURY = MAINNET_TREASURY_ADDRESS;

const getTreasuryAddress = () => MAINNET_TREASURY;

// ── Standardized tier payment request ──
// ONE builder feeding BOTH payment paths so they can never drift: the kaspa:
// anchor encode `uri` (built via the shared validated lib/mobileWallet.js buildKaspaUri),
// and sendWithNote passes `message` as the sendPayment memo. The note is informational
// only, VERIFIED against the backend: backend/src/payment_verifier.rs grants the tier from
// the payer address + treasury UTXO amount (tier_from_amount + the from_address binding);
// it never reads a memo/message. Exported for the Pricing.mobilePayment test.
export function tierPaymentRequest(tierId, priceKas) {
  const message = tierPaymentMessage(tierId);
  return {
    message,
    uri: buildKaspaUri({ address: MAINNET_TREASURY, amountKas: priceKas, message }),
  };
}

// THE PAY-CLICK WINDOW GATE, as a pure function so it can be graded by running it.
//
// The hosted Covex Wallet approves in its own window, and a browser only permits window.open or
// window.focus while the user's click activation is live. Every await in the handler risks
// spending that activation, so the window has to be summoned FIRST - before the send, before
// the status flip, before anything asynchronous. This decides what that attempt means.
//
// It is a no-op pass for every wallet that is not the hosted one (prepareWalletWindow itself
// returns true for extensions and dev mode), and for a context that does not supply the
// function at all, so extension payers are unaffected. `false` can only come back from a
// browser that refused to open a popup, and that is a hard stop: the send would create an
// approval card in a window nobody can reach.
//
// This repository has no jsdom, so a click through the real component cannot be simulated.
// Pulling the decision out here means the branch that matters is still executed by a test
// rather than asserted against source text.
export function paymentWindowGate(prepareWalletWindow) {
  if (typeof prepareWalletWindow !== 'function') return { ok: true, error: null };
  if (prepareWalletWindow()) return { ok: true, error: null };
  return {
    ok: false,
    error:
      'Your browser blocked the Covex Wallet window. Allow pop-ups and try again, or scan the QR with any Kaspa wallet. The placement still goes to the address you typed.',
  };
}

// ── Payment confirmation overlay ──
// Hoisted to module scope (a component defined inside Pricing would remount on every parent
// render) and exported so the mobile-payment test can SSR-render it directly with controlled
// props. Renders the full "Complete Your Payment" surface for one tier:
// - desktop / provider present: copy-address + the live Send button;
// - mobile with NO injected provider (mobileNoProvider): the Send button is hidden (it could
// only fail) and the tappable kaspa: link + copy-address ARE the payment path;
// - paymentStatus type 'needs-wallet' (sendPayment fell through with needsWallet + uri):
// renders the kaspa:-link alternative instead of a bare "Payment failed".
export function PaymentConfirmationView({
  tier,
  connectedAddress = null,
  covexConnected = false,
  canSendFromWallet = false,
  onConnectCovex,
  onPrepareWindow,
  onSendWithNote,
  onCancel,
  onShowWallet,
  initialIntent = null,
  // How long this payment carries its add-ons, in seconds, straight off /api/paid-status.
  validitySecs = null,
}) {
  // the sheet is components/TierPaySheet.jsx. It asks who the
  // placement is for, issues a payment intent (backend tier_intent.rs) and shows the exact
  // amount, the treasury on one line, a QR and a live status. Any wallet can pay for any address.
  return (
    <TierPaySheet
      tier={tier}
      validitySpan={formatValiditySpan(validitySecs)}
      connectedAddress={connectedAddress}
      covexConnected={covexConnected}
      canSendFromWallet={canSendFromWallet}
      onConnectCovex={onConnectCovex}
      onPrepareWindow={onPrepareWindow}
      onSendWithNote={onSendWithNote}
      onShowWallet={onShowWallet}
      onCancel={onCancel}
      initialIntent={initialIntent}
    />
  );
}

// THE PRICE BLOCK OF A TIER CARD, for every state the API can put a tier in. Exported so each
// state is pinned by a test without rendering the whole page:
//   KAS-priced     the figure and the unit, as before euro pricing
//   EUR-priced     the euro price and a separate list-price line when the file
//                  states one, then the KAS figure at the current rate on its own line
//   EUR, no rate   the euro price is still known and shown; the KAS line says the amount is
//                  unavailable, never a number, and the card's button is disabled
//   free           "Free", whatever the currency
// unknown "--": no pricing file, or the tiers call has not answered or failed
// Every word about money comes from lib/tierQuote.js, the one reader of /api/tiers, so this
// block, the payment sheet, the terminal and the transparency block cannot disagree.
export function TierPriceHero({ tier, validitySpan }) {
  const priceUnknown = tier.price === null;
  const isFree = tier.price === 0;
  const words = tierPriceWords(tier);
  const periodLabel = pricePeriodLabel(validitySpan);
  const euro = words.currency === 'EUR' && typeof tier.priceEur === 'number' && tier.priceEur > 0;
  const cadence = isFree
    ? 'no payment needed'
    : validitySpan
      ? `one payment, ${validitySpan}`
      : 'one payment';
  const amount = euro ? formatEurAmount(tier.priceEur) : priceUnknown ? '--' : isFree ? '0' : formatKasPrice(tier.price);
  const big =
    'text-4xl sm:text-5xl font-black tracking-[-0.03em] leading-none text-white light:text-slate-900 tabular-nums';
  const small = 'text-[12px] text-gray-400 light:text-slate-500';
  if (euro) {
    return (
      <div className="mt-4" data-price-state={priceUnknown ? 'eur-no-rate' : 'eur'}>
        <div className="flex items-baseline gap-1.5 flex-wrap">
          <span className={`text-base font-bold tier-text-${tier.id}`}>EUR</span>{' '}
          <span className={big} data-plan-amount={amount.length > 12 ? 'extra-long' : amount.length > 6 ? 'long' : 'regular'}>{amount}</span>{' '}
          {periodLabel && <span className="plan-term">{periodLabel}</span>}
        </div>
        {words.list && (
          <div className="plan-list-price">List price <s>{words.list}</s></div>
        )}
        {/* The KAS figure a payer sends, or the plain statement that there is none right now.
            Never a number that the backend did not serve. */}
        <div className={`${small} mt-1.5`}>{words.kasLine || words.kasNote}</div>
        {/* The cadence line: the payment happens once, the benefits are a window read off the
            API (validity_secs), never typed in. */}
        <div className={`${small} mt-1`}>{cadence}</div>
      </div>
    );
  }
  return (
    <div className="mt-4" data-price-state={priceUnknown ? 'unknown' : isFree ? 'free' : 'kas'}>
      <div className="flex items-baseline gap-1.5 flex-wrap">
        <span className={big} data-plan-amount={amount.length > 12 ? 'extra-long' : amount.length > 6 ? 'long' : 'regular'}>{amount}</span>
        {!priceUnknown && <span className={`text-base font-bold tier-text-${tier.id}`}>KAS</span>}
      </div>
      <div className={`${small} mt-1.5`}>{priceUnknown ? 'price unavailable right now' : cadence}</div>
    </div>
  );
}

async function currentStatus(address, signal) {
  const query = '?address='+encodeURIComponent(address || '')+'&network=mainnet';
  const res = await pacedFetch(apiUrl('/paid-status'+query), {cache:'no-store',signal}, {timeoutMs:12000});
  if (!res.ok) return tierStatusUnreachable('the tier status service answered HTTP '+res.status);
  const raw = await res.json();
  return eligiblePaidStatus(raw,address) ? raw : tierStatusUnreachable();
}

// Compare the terms on the chosen card and the account that was reviewed.
// The remaining seconds count down between reads. The actual end may not move.
export function samePlanReview(tier, address, quote, status, nextQuote, nextStatus, now) {
  const name = API_TIER_NAME[tier.id];
  if (!tier.price || !eligiblePaidStatus(status,address) || !eligiblePaidStatus(nextStatus,address) ||
      availableTierPrice(quote,name,now) !== tier.price || availableTierPrice(nextQuote,name,now) !== tier.price) return false;
  const row = nextQuote.byName[name];
  return tier.currency === row.currency && tier.priceEur === row.priceEur && tier.listEur === row.listEur &&
    tier.quoteValidUntil === nextQuote.quoteValidUntil && tier.rateEurPerKas === nextQuote.rate.eurPerKas &&
    quote.rate.fetchedAt === nextQuote.rate.fetchedAt && quote.rate.source === nextQuote.rate.source &&
    ['status','validity_secs','highest_tier','lapsed_tier','paid_at','expires_at'].every(k=>status[k] === nextStatus[k]) &&
    ['prompt','prompt_enabled','tier','ends_at'].every(k=>status.renewal?.[k] === nextStatus.renewal?.[k]);
}

const Pricing = () => {
  const navigate = useNavigate();
  const { address, activeWalletId, appNetwork, networkMismatch, connect, sendPayment, prepareWalletWindow, walletMeta, signMessage } = useWallet();
  const TREASURY = getTreasuryAddress();

  // Server-confirmed tier sync only - no localStorage pre-write
  // The auth-session endpoint is the only source of truth for paid access

  const [, setProcessing] = useState(null);
  const [awaitingConfirmation, setAwaitingConfirmation] = useState(null);
  const [, setPaymentStatus] = useState(null);
  const [payingTier, setPayingTier] = useState(null);

  // The storefront reads /api/paid-status for TWO things, and both of them are new.
  //
  //   1. `validity_secs`, the length of the benefit window a payment buys. Every body
  //      this endpoint serves carries it, including the address-less one, so the page
  //      can state the period to a visitor who has no wallet connected at all. That is
  // why the number is never written into this file: it is served, so it is read.
  //   2. `status` for the connected wallet, so a customer whose tier already lapsed is
  //      told so here, on the page that would otherwise just invite them to pay again
  //      with no explanation of what happened to the last payment.
  //
  // Mainnet is the only network this page transacts on (the treasury constant above is
  // the mainnet one), so it is the only network worth asking about.
  // The token changes even on A -> disconnected -> A, or two providers using one key.
  const [refresh, setRefresh] = useState(0);
  const [manualRefresh, setManualRefresh] = useState(false);
  const mainnet = isMainnet(appNetwork) && !networkMismatch;
  const scope = useMemo(() => ({address,activeWalletId,appNetwork,networkMismatch,refresh}),
    [address,activeWalletId,appNetwork,networkMismatch,refresh]);
  const promptSession = useRef(null);
  useLayoutEffect(() => {
    const current = new AbortController();
    promptSession.current = {scope, signal:current.signal};
    return () => current.abort();
  }, [scope]);
  const [statusRead, setStatusRead] = useState(null);
  const tierStatus = mainnet && statusRead?.scope === scope ? statusRead.body : null;
  useEffect(() => {
    if (!mainnet) return;
    const controller = new AbortController();
    currentStatus(address,controller.signal)
      .then(body=>{if (!controller.signal.aborted) setStatusRead({scope,address,body});})
      .catch(()=>{if (!controller.signal.aborted) setStatusRead({scope,address,body:tierStatusUnreachable()});});
    return () => controller.abort();
  }, [address,scope,mainnet]);
  // LIVE PRICES. The backend re-reads its pricing file whenever it changes, so this call is
  // what turns an operator's edit on the box into a new number on this page. Three states are
  // deliberately distinct: `null` = still asking, `{}` map = answered, `'unavailable'` = the
  // call failed. Only the middle one is allowed to render a price or arm a payment button.
  //
  // Since 2026-09-06 the body also carries the currency the tiers are PRICED in (EUR), the
  // exchange rate the KAS figures were made at, and the instant the quote stops being
  // honoured. lib/tierQuote.js reads all of it; nothing about money is parsed anywhere else.
  const [storageRead, setStorageRead] = useState(null);
  const walletStorage = address && storageRead?.scope === scope ? storageRead.value : null;
  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    getWalletStorage(address, 'mainnet')
      .then(d => {
        if (!cancelled) setStorageRead({scope, value: walletCapacity(d, address) || false});
      })
      .catch(() => { if (!cancelled) setStorageRead({scope, value:false}); });
    return () => { cancelled = true; };
  }, [address,scope]);

  const [tierQuote, setTierQuote] = useState(null);
  const [quotedAt, setQuotedAt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    function load() {
      fetch(apiUrl('/tiers'), { cache:'no-store',signal:controller.signal })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error('Price unavailable'))))
        .then((d) => {
          if (controller.signal.aborted) return;
          const quote = readTierQuote(d);
          const now = Math.floor(Date.now()/1000);
          setQuotedAt(now);
          setTierQuote(Object.keys(quote.byName).length ? quote : 'unavailable');
          const saleDeadline = tierSaleDeadline(quote);
          if (Number.isSafeInteger(saleDeadline) && saleDeadline > now) {
            timer = setTimeout(()=>{
              setTierQuote(null);
              load();
            }, Math.min(2147483647, Math.max(1,saleDeadline*1000-Date.now())));
          }
        })
        .catch(() => { if (!controller.signal.aborted) setTierQuote('unavailable'); });
    }
    load();
    return () => { clearTimeout(timer); controller.abort(); };
  }, [refresh]);

  // The tier cards, joined to whatever the backend currently charges. `price` is a number when
  // it is known and `null` when it is not, and every consumer below branches on that rather
  // than assuming a figure. A euro price with no KAS figure (no fresh exchange rate) is a
  // tier that is OFF SALE: its euro price is shown, its KAS amount is not, and its button is
  // disabled, because "some amount" sent to the treasury is a payment credited to nobody.
  const pricesKnown = tierQuote && tierQuote !== 'unavailable';
  const [planInView, setPlanInView] = useState('FREE');
  const planNav = useRef(null);
  const jumpToPlan = useCallback((id, keyboard) => {
    const nav = planNav.current;
    const el = nav?.closest('.pricing-board')?.querySelector(`[data-cx-tier="${id}"]`);
    if (!el) return;
    const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const pin = parseFloat(getComputedStyle(nav).top) + nav.getBoundingClientRect().height;
    const top = el.getBoundingClientRect().top + window.scrollY - pin - 12;
    if (keyboard) el.focus({ preventScroll: true });
    window.scrollTo({ top: Math.max(0, top), behavior: reduce ? 'auto' : 'smooth' });
    setPlanInView(id);
  }, []);
  useEffect(() => {
    const nav = planNav.current;
    const board = nav?.closest('.pricing-board');
    if (!board) return undefined;
    const header = document.querySelector('nav.site-header');
    const cards = [...board.querySelectorAll('[data-cx-tier]')];
    if (!cards.length) return undefined;
    // Keep the active tier at the reading edge. The next card may be
    // partially visible, especially on tall phones or with a short quote.
    let frame = null;
    const sync = () => {
      frame = null;
      if (!nav.offsetHeight) return;
      const line = nav.getBoundingClientRect().bottom + 16;
      let active = cards[0];
      for (const card of cards) {
        if (card.getBoundingClientRect().top > line) break;
        active = card;
      }
      setPlanInView(active.dataset.cxTier);
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(sync);
    };
    const measure = () => {
      if (header) board.style.setProperty('--cx-plan-header', Math.ceil(header.getBoundingClientRect().bottom) + 'px');
      board.style.setProperty('--cx-plan-picker', nav.offsetHeight + 'px');
      schedule();
    };
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    if (header) sizes?.observe(header);
    sizes?.observe(nav);
    sizes?.observe(board);
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', schedule, { passive: true });
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', measure);
      sizes?.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
    // The confirmation view hides this board. Remeasure when it returns.
  }, [awaitingConfirmation]);
  const tiers = useMemo(
    () =>
      TIERS.map((t) => {
        const served = pricesKnown ? tierQuote.byName[API_TIER_NAME[t.id]] : null;
        const price = availableTierPrice(tierQuote,API_TIER_NAME[t.id],quotedAt);
        // Everything the payment sheet says about money rides on this object, so the sheet
        // renders from ONE source: the KAS figure, the euro price, the rate it was made at and
        // the instant the quote stops being honoured.
        return {
          ...t,
          price,
          currency: served ? served.currency : 'KAS',
          priceEur: served ? served.priceEur : null,
          listEur: served ? served.listEur : null,
          rateEurPerKas: pricesKnown ? tierQuote.rate.eurPerKas : null,
          quoteValidUntil: pricesKnown ? tierQuote.quoteValidUntil : null,
          cta:
            price === null
              ? served && typeof served.priceEur === 'number' && served.priceEur > 0
                ? 'KAS amount unavailable'
                : 'Price unavailable'
              : price === 0
                ? 'Start building'
                : `Pay ${formatKasPrice(price)} KAS`,
        };
      }),
    [tierQuote, pricesKnown, quotedAt]
  );

  const tierView = readTierStatus(tierStatus);
  const validitySpan = formatValiditySpan(tierView.validitySecs);
  const pricingPending = tierQuote === null || (mainnet && tierStatus === null);
  const pricingProblem = !mainnet ? 'Switch to mainnet and check your wallet network before choosing a paid plan.'
    : !pricesKnown ? 'Live prices are unavailable. You can still design and test in Build.'
    : !validitySpan ? 'We could not verify the plan status and duration. Payment is paused.'
    : tiers.some(t => t.price === null) ? 'Some prices are unavailable. Check again before choosing a paid plan.'
    : null;
  // THE QUOTE THE RENEWAL PROMPT DISCLOSES. The served tier object for the tier the backend
  // named as due, straight off the same /api/tiers read the cards use, so the prompt and the
  // card can never state two different prices. Null while the read has not landed, has failed,
  // or names no such tier; the prompt then says the price is unavailable and offers no control.
  const renewalQuote = useMemo(() => {
    const r = readRenewal(tierStatus);
    if (r.state !== RENEWAL_DUE || !r.tier || !pricesKnown) return null;
    // byName is keyed by the API tier name and readRenewal upper-cases the backend's tier,
    // so they meet directly; API_TIER_NAME covers the one id that is renamed (FREE -> EXPLORER).
    const key = API_TIER_NAME[r.tier] || r.tier;
    return availableTierPrice(tierQuote,key,quotedAt) ? tierQuote.byName[key] : null;
  }, [tierStatus, tierQuote, pricesKnown, quotedAt]);
  // With no wallet connected there is no wallet to report on, so the live notice is only
  // shown once there is an address whose status the backend actually graded.
  const showTierNotice = !!address && tierView.state !== 'unknown';

  // Changing the wallet, status or quote invalidates pending acceptance, even
  // if the same address reconnects before the modal closes.
  const review = useRef(null);
  const returnToPlan = useRef(null);
  const [checking,setChecking] = useState(false);
  useLayoutEffect(()=>()=>{review.current?.abort();}, [scope,tierStatus,tierQuote]);

  const handlePay = useCallback(async (tier, fromCalculator = false) => {
    if (tier.price === 0) return navigate('/build');
    if (!tier.price || !validitySpan || review.current) return;
    const controller = new AbortController();
    review.current = controller;
    const {signal} = controller;
    const stale = () => signal.aborted || promptSession.current?.scope !== scope;
    const retry = () => {
      if (promptSession.current?.signal.aborted) return;
      toast.error('The plan or wallet could not be confirmed. Review the current details before continuing.');
      if (!stale()) {
        setTierQuote(null);
        setRefresh(n=>n+1);
      }
    };
    try {
      // The payment sheet can be used without a connected wallet. Confirm
      // acceptance first, then re-read both parts of the offer before opening it.
      if (!(await requireAcceptance())) return;
      if (stale()) return retry();
      setChecking(true);
      const [prices,status] = await Promise.all([
        pacedFetch(apiUrl('/tiers'), {cache:'no-store',signal}, {timeoutMs:12000}),
        currentStatus(address,signal),
      ]);
      const quote = prices.ok ? readTierQuote(await prices.json()) : null;
      if (stale() || !samePlanReview(tier,address,tierQuote,tierStatus,quote,status,Math.floor(Date.now()/1000))) {
        return retry();
      }
      const tierData = {
        id:tier.id, name:tier.name, price:tier.price, accent:tier.accent,
        currency:tier.currency, priceEur:tier.priceEur, listEur:tier.listEur,
        rateEurPerKas:tier.rateEurPerKas, quoteValidUntil:tier.quoteValidUntil,
        validitySecs:status.validity_secs,
      };
      setPaymentStatus(null);
      setPayingTier(tierData);
      setAwaitingConfirmation({ ...tierData, needWallet: !address, fromCalculator });
    } catch {
      retry();
    } finally {
      controller.abort();
      review.current = null;
      setChecking(false);
    }
  }, [address, navigate, scope, tierQuote, tierStatus, validitySpan]);

  // ONE TAP TO RENEW. Resolve the tier the prompt named to the card on this page and hand it
  // to the ordinary pay path, so a renewal is a first payment in every respect: same legal
  // gate, same payment sheet, same wallet signature, same verifier. There is no second path.
  const handleRenew = useCallback((tierName) => {
    const wanted = String(tierName || '').toUpperCase();
    const tier = tiers.find((t) => API_TIER_NAME[t.id] === wanted || String(t.id).toUpperCase() === wanted);
    if (!tier) {
      toast.error('That tier is not available right now.');
      return;
    }
    handlePay(tier);
  }, [tiers, handlePay]);

  // DON'T ASK AGAIN. A per-address write, so it is authorised the way every per-address write
  // is: fetch a challenge, sign it in the wallet, send the signature back. Resolves true only on
  // a server-confirmed save; every other outcome is false, never a silent success.
  const handleDisableRenewalPrompt = useCallback(async () => {
    const current = promptSession.current;
    if (!address || typeof signMessage !== 'function' || current?.scope !== scope || current.signal.aborted) return false;
    const windowGate = paymentWindowGate(prepareWalletWindow);
    if (!windowGate.ok) {
      toast.error(windowGate.error);
      return false;
    }
    const json = async (url, options) => {
      const res = await fetch(apiUrl(url), { ...options, signal:current.signal, cache:'no-store' });
      return res.ok ? res.json() : null;
    };
    const saved = await disablePrompt(address, current.signal,
      () => json('/paid-status/renewal-prompt-challenge/' + encodeURIComponent(address)),
      signMessage,
      body => json('/paid-status/renewal-prompt', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
      })).catch(() => false);
    if (saved && !current.signal.aborted) {
      setStatusRead(prev => prev?.scope === scope && prev.body ? {...prev,body:{...prev.body,
        renewal:{...prev.body.renewal,prompt:'not_due',reason:'turned_off',prompt_enabled:false}}} : prev);
      toast.success('Done. This wallet will not be asked to renew.');
      return true;
    }
    return false;
  }, [address, scope, signMessage, prepareWalletWindow]);

  // one tap Covex Wallet payment. The sheet (components/TierPaySheet.jsx) runs the
  // steps in lib/tierPayFlow.js: inside the click it raises the wallet window (connected) or
  // starts the Covex Wallet connect (not connected), then fetches the permanent intent for the
  // Placement for address and sends. These two callbacks are the only wallet calls it makes.
  //
  // prepareCovexWindow: SYNCHRONOUS, called before the flow's first await. The hosted Covex
  // Wallet approves in its own window, and a browser only allows window.open/focus while the
  // click activation is live.
  const prepareCovexWindow = useCallback(() => paymentWindowGate(prepareWalletWindow), [prepareWalletWindow]);

  // sendWithNote: the plain tier price to the treasury with the payment note in the payload,
  // naming the address the sheet holds. The note path never falls back to a payment without the
  // note: a wallet that cannot write it gets the exact amount path instead. Returns { error } or
  // { txid }.
  const sendWithNote = useCallback(async ({ priceKas, note, intent }, payer) => {
    if (!awaitingConfirmation || !payingTier || !intent) return { error: 'Start the payment again.' };
    if (!note || !priceKas || intent.treasury_address !== TREASURY || intent.price_kas !== priceKas ||
        intent.network !== 'mainnet' || intent.tier !== API_TIER_NAME[payingTier.id]) return { error: 'Start the payment again.' };
    const session = promptSession.current;
    const reviewed = reviewedTierNote(payer,session?.scope,payingTier,intent,note);
    if (!reviewed || session.signal.aborted ||
        (scope.activeWalletId === 'CovexWeb' && scope.address && scope !== session.scope)) {
      return {error:'The payment details or wallet changed. Review them before continuing.'};
    }
    try {
      const { message: memo } = tierPaymentRequest(payingTier.id, priceKas);
      const result = await sendPayment(TREASURY, priceKas, { memo, note });
      if (!result || result.outcomeUnknown || result.uncertain ||
          (result.txid && !result.success) || (result.success && result.error)) return { uncertain:true };
      if (result.success === true) {
        // Same session hint as before (components/PendingPaymentNotice.jsx); it never grants a
        // tier by itself. The sheet stays open and its progress follows this transaction.
        const txid = result.txid || null;
        // A missing ID or blocked session storage cannot undo an approval.
        if (!/^[a-f0-9]{64}$/.test(txid)) return { uncertain:true };
        try { sessionStorage.setItem('payment_broadcast_tx', JSON.stringify({
          tier: payingTier.name,
          id: payingTier.id,
          network: 'mainnet',
          address: intent.beneficiary,
          provider: 'CovexWeb',
          reviewed,
          txid,
          broadcastAt: Date.now(),
        })); } catch { /* The in-memory receipt remains usable. */ }
        return { txid };
      }
      if (result.noteUnsupported || result.needsWallet) {
        return { error: 'This needs Covex Wallet connected. From any other wallet, pay the exact amount instead.' };
      }
      if (/cancell?ed/i.test(String(result.error || ''))) return { error: 'Payment cancelled.', cancelled: true };
      return result.error ? { error: 'Payment failed: ' + result.error } : { uncertain:true };
    } catch {
      return { uncertain:true };
    }
  }, [awaitingConfirmation, payingTier, sendPayment, TREASURY, scope]);

  // Connect exactly Covex Wallet (the one wallet that writes the note). Called inside the click.
  const connectCovex = useCallback(() => connect('CovexWeb'), [connect]);

  const cancelPayment = () => {
    returnToPlan.current = awaitingConfirmation;
    setAwaitingConfirmation(null);
    setPayingTier(null);
    setPaymentStatus(null);
    setProcessing(null);
    setRefresh(n=>n+1);
  };

  useLayoutEffect(() => {
    if (awaitingConfirmation) {
      document.querySelector('.tps-back')?.focus();
      return;
    }
    const origin = returnToPlan.current;
    if (!origin) return;
    const fallback = document.querySelector(origin.fromCalculator ? '#find-plan-title' : `[data-cx-tier="${origin.id}"]`);
    // Let visitors keep navigating during the fresh status read.
    if (document.activeElement !== document.body && document.activeElement !== fallback) {
      returnToPlan.current = null;
      return;
    }
    if (pricingPending) {
      fallback?.focus();
      return;
    }
    returnToPlan.current = null;
    const control = origin.fromCalculator
      ? document.querySelector('.cxu-finder-result button')
      : fallback?.querySelector('button:enabled');
    (control || fallback)?.focus();
  }, [awaitingConfirmation, pricingPending]);

  let payment = null;
  if (awaitingConfirmation) {
    const p = awaitingConfirmation;
    // Only the hosted wallet HAS a window this page can raise. An extension approves in a popup
    // no page is allowed to focus, so offering the button there would promise something the
    // browser will not do; null hides the row entirely.
    const showWalletWindow = walletMeta?.hosted ? prepareWalletWindow : null;
    // Honest mobile path: on a phone with NO injected Kaspa provider there is nothing the
    // top-bar connect or a live Send button could do, so the overlay promotes the QR +
    // tappable kaspa: link + copy-address as THE payment path instead.
    // Covex Wallet (hosted) works on a phone too, in its own tab, so the Covex Wallet button is
    // offered everywhere; mobileNoProvider only means no extension is injected here.
    const mobileNoProvider = isMobile() && !hasInjectedKaspaProvider();
    const covexConnected = Boolean(address) && activeWalletId === 'CovexWeb';
    payment = (
      <PaymentConfirmationView
        tier={p}
        connectedAddress={address || null}
        covexConnected={covexConnected}
        canSendFromWallet={!mobileNoProvider || Boolean(walletMeta?.hosted) || !address}
        onConnectCovex={connectCovex}
        onPrepareWindow={prepareCovexWindow}
        onSendWithNote={sendWithNote}
        onCancel={cancelPayment}
        onShowWallet={showWalletWindow}
        validitySecs={p.validitySecs}
      />
    );
  }

  // Keep the address-keyed calculator mounted during review. It remembers
  // sizes and a file count, never the selected files or their names.
  return (<>
    <span role="status" aria-atomic="true" className="sr-only">
      {awaitingConfirmation && `Review ${awaitingConfirmation.name}. One payment of ${formatKasPrice(awaitingConfirmation.price)} KAS for ${formatValiditySpan(awaitingConfirmation.validitySecs)}.`}
    </span>
    {payment}
    <div hidden={!!payment} className="cx-plans relative z-10 max-w-6xl mx-auto px-4 pt-8 pb-16 sm:px-6 sm:pt-12">
      <header className="relative isolate z-10 mb-8">
        <p className="text-[12px] font-bold uppercase tracking-[0.22em] text-kaspa-green mb-4">Pricing</p>
        <h1 className="relative z-10 h-display text-white light:text-slate-900 mb-5">Reusable storage and <span className="text-kaspa-green light:text-teal-700">placement</span>.</h1>
        <p className="relative z-10 lede text-gray-300 light:text-slate-600 max-w-2xl">
          Every plan includes Studio. Your events share one storage allowance per wallet.
          Compare storage and placement in Explore. Network fees are separate from the plan price.
        </p>
        <a className="plan-calculator-link" href="#find-plan-title">Calculate storage</a>
      </header>

      {/* Where a returning customer finds out what happened to their last payment. Active
          shows the end date, lapsed names the tier that ended, and a failed read says so
          instead of quietly showing them a Free page. */}
      {showTierNotice && (
        <div className="relative z-10 max-w-3xl mb-6 space-y-3">
          <TierStatusNotice status={tierStatus} />
          {/* THE QUESTION, when the backend says it is due (and the build has not turned the
              prompt off). The prompt states the amount, the period, the destination address,
              what happens at expiry and how to turn itself off BEFORE it offers a control, and
              offers none while any of those cannot be sourced. The button opens the SAME payment
              sheet a first payment opens; the wallet signs or does not. Turning it off signs a
              challenge, exactly like every other write a wallet makes to its own row. Nothing
              here can charge anyone. */}
          <RenewalPrompt
            status={tierStatus}
            quote={renewalQuote}
            onRenew={handleRenew}
            onDisable={address && signMessage ? handleDisableRenewalPrompt : null}
          />
        </div>
      )}

      {/* Price cards and the policy ledger form one comparison surface. */}
      <section className="pricing-board relative z-10 mb-14" aria-labelledby="tier-options-title">
        <h2 id="tier-options-title" className="sr-only">Choose a tier</h2>
        {(manualRefresh || (!pricingPending && pricingProblem)) && (
          <div className="plan-notice">
            <p role="status" aria-atomic="true">{pricingPending ? 'Checking prices and plan duration…' : pricingProblem || 'Prices refreshed.'}</p>
            <button type="button" aria-disabled={pricingPending} onClick={() => {
              if (pricingPending) return;
              setManualRefresh(true);
              setTierQuote(null);
              setRefresh(n => n + 1);
            }}>Refresh prices</button>
          </div>
        )}
        <div className="plan-compare">
        <nav ref={planNav} className="cxu-plan-switch" aria-label="Jump to a plan" data-testid="pricing-plan-switch">
          {tiers.map((tier) => (
            <button
              key={tier.id}
              type="button"
              className="cxu-plan-switch-btn"
              aria-current={planInView === tier.id ? 'true' : undefined}
              onClick={(event) => jumpToPlan(tier.id, event.detail === 0)}
            >
              {tier.name}
            </button>
          ))}
        </nav>
        <div className="plan-grid">
          {tiers.map(tier => {
            const free = tier.id === 'FREE';
            const missing = tier.price === null;
            const Icon = TIER_PALETTE[tier.id].icon;
            return (
              <Card key={tier.id} className="pricing-tier-card" data-cx-tier={tier.id}
                tabIndex={-1} role="group" aria-labelledby={'title-' + tier.id} style={{ '--cx-tier': tier.accent }}>
                <h3 id={'title-' + tier.id} className="plan-name">
                  {tier.name}<Icon aria-hidden="true" size={24} strokeWidth={1.9} />
                </h3>
                {missing && !tier.priceEur ? (
                  <div className="plan-offline">
                    {free ? 'No subscription' : tierQuote === null ? 'Checking price' : 'Quote unavailable'}
                  </div>
                ) : <TierPriceHero tier={tier} validitySpan={validitySpan} />}
                <div className="pricing-feature">
                  <p><strong>{tier.label}</strong> reusable storage</p>
                  <p>{tier.placement} on Explore</p>
                  <p>{free ? 'No expiry' : 'Manual renewal only'}</p>
                </div>
                <Button
                  onClick={() => free ? navigate('/build') : handlePay(tier)}
                  disabled={!free && (checking || missing || !validitySpan)}
                  variant="kaspa"
                  className="plan-action w-full rounded-xl shadow-none hover:shadow-none focus-visible:shadow-none"
                >
                  {free ? 'Start building' : checking ? 'Checking plan' : !missing && !validitySpan ? 'Duration unavailable' : missing ? 'Payment paused' : tier.cta}
                </Button>
              </Card>
            );
          })}
        </div>
        </div>
        <FindMyPlan
          key={address || 'offline'}
          validitySpan={validitySpan}
          checking={checking}
          loading={pricingPending}
          walletStorage={walletStorage}
          walletConnected={Boolean(address)}
          tiersById={Object.fromEntries(tiers.map((t) => [t.id, t]))}
          onSelectTier={tier => handlePay(tier, true)}
          onBuild={() => navigate('/build')}
        />

        <TierTransparency className="mt-5" validitySecs={tierView.validitySecs} tierQuote={pricesKnown ? tierQuote : null} />
      </section>
    </div>
  </>);
};

export default Pricing;
