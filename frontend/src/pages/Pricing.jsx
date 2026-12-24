/* eslint-disable react-refresh/only-export-components -- this module intentionally co-exports its component(s) with related constants/hooks/helpers (tierPaymentRequest, the single URI/memo builder). That only affects dev Fast Refresh granularity, never the production build or tests; splitting these into separate files is not warranted here. */
import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useWallet } from '../components/WalletContext';
import { requireAcceptance } from '../lib/legalGate';
import { Card, CardHeader, CardTitle } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { toast } from '../components/ToastContext';
import TierTransparency from '../components/TierTransparency';
import TierPaySheet from '../components/TierPaySheet.jsx';
import TierStatusNotice from '../components/TierStatusNotice.jsx';
import RenewalPrompt from '../components/RenewalPrompt.jsx';
import { apiUrl } from '../lib/apiBase';
import { pacedFetch } from '../lib/edgeReadPace.js';
import {
  readTierStatus,
  readRenewal,
  formatValiditySpan,
  tierStatusUnreachable,
  RENEWAL_DUE,
} from '../lib/paidStatus.js';
import { readTierQuote, formatKasPrice, formatEurAmount, tierPriceWords } from '../lib/tierQuote.js';
import { TIER_COLOR as TIER_PALETTE_COLOR } from '../lib/tierPalette';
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
import { formatDecimalBytes } from '../components/WalletStorageMeter.jsx';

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

const STORAGE_PLANS = [
  { id: 'FREE', name: 'Free', bytes: 5_000_000, label: '5 MB' },
  { id: 'BUILDER', name: 'Builder', bytes: 25_000_000, label: '25 MB' },
  { id: 'PRO', name: 'PRO', bytes: 125_000_000, label: '125 MB' },
  { id: 'MAX', name: 'MAX', bytes: 500_000_000, label: '500 MB' },
];

const TIERS = [
  {
    id: 'FREE',
    name: 'Free',
    storageBytes: 5_000_000,
    storageLabel: '5 MB reusable storage per wallet',
    termLabel: 'No expiry',
    desc: 'Build, test, and publish any supported event type with a permanent 5 MB wallet pool.',
    features: [
      '5 MB reusable storage per wallet',
      'Unlimited live events',
      'Standard Explore placement',
      'Every Studio tool included on every tier',
    ],
    missing: [],
    ctaAction: 'pay',
    accent: TIER_PALETTE_COLOR.FREE,
    variant: 'outline',
  },
  {
    id: 'BUILDER',
    name: 'Builder',
    storageBytes: 25_000_000,
    storageLabel: '25 MB reusable storage per wallet',
    termLabel: '30 days, manual renewal',
    desc: '25 MB reusable storage and Explore placement above Free.',
    features: [
      '25 MB reusable storage per wallet',
      'Unlimited live events',
      'Lists above Free on Explore',
      'Every Studio tool included on every tier',
    ],
    missing: [],
    ctaAction: 'pay',
    accent: TIER_PALETTE_COLOR.BUILDER,
    variant: 'builder',
  },
  {
    id: 'PRO',
    name: 'PRO',
    storageBytes: 125_000_000,
    storageLabel: '125 MB reusable storage per wallet',
    termLabel: '30 days, manual renewal',
    desc: '125 MB reusable storage and Explore placement above Builder and Free.',
    features: [
      '125 MB reusable storage per wallet',
      'Unlimited live events',
      'Lists above Builder and Free on Explore',
      'Every Studio tool included on every tier',
    ],
    missing: [],
    ctaAction: 'pay',
    accent: TIER_PALETTE_COLOR.PRO,
    variant: 'pro',
  },
  {
    id: 'MAX',
    name: 'MAX',
    storageBytes: 500_000_000,
    storageLabel: '500 MB reusable storage per wallet',
    termLabel: '30 days, manual renewal',
    desc: '500 MB reusable storage and the highest Explore placement band.',
    features: [
      '500 MB reusable storage per wallet',
      'Unlimited live events',
      'Highest Explore placement above PRO, Builder and Free',
      'Every Studio tool included on every tier',
    ],
    missing: [],
    ctaAction: 'pay',
    accent: TIER_PALETTE_COLOR.MAX,
    variant: 'max',
  },
];

const TAGLINES = {
  FREE: 'Permanent 5 MB wallet pool. No expiry.',
  BUILDER: 'Above Free on Explore. 30 days, manual renewal.',
  PRO: 'Above Builder on Explore. 30 days, manual renewal.',
  MAX: 'Above PRO on Explore. 30 days, manual renewal.',
};

function recommendStoragePlan(totalBytes) {
  for (const p of STORAGE_PLANS) {
    if (totalBytes <= p.bytes) return { plan: p, overMaxBytes: 0 };
  }
  return { plan: null, overMaxBytes: totalBytes - 500_000_000 };
}

function FindMyPlan({ walletStorage, walletConnected = false, tiersById, onSelectTier }) {
  const fileInputRef = useRef(null);
  const [newMb, setNewMb] = useState('4');
  const [existingMb, setExistingMb] = useState('0');
  const [measuredCount, setMeasuredCount] = useState(0);
  const [measuredBytes, setMeasuredBytes] = useState(null);
  const [dragActive, setDragActive] = useState(false);
  const walletSynced = Boolean(walletStorage && typeof walletStorage.used_bytes === 'number');

  useEffect(() => {
    if (walletStorage && typeof walletStorage.used_bytes === 'number') {
      const mb = walletStorage.used_bytes / 1_000_000;
      setExistingMb(mb === 0 ? '0' : Number(mb.toFixed(3)).toString());
    }
  }, [walletStorage]);

  const measureFiles = useCallback((fileList) => {
    const arr = Array.from(fileList || []);
    if (!arr.length) return;
    const total = arr.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
    setMeasuredCount(arr.length);
    setMeasuredBytes(total);
    setNewMb(Number((total / 1_000_000).toFixed(4)).toString());
  }, []);

  const parsedNew = measuredBytes !== null ? measuredBytes : Math.max(0, Math.round((parseFloat(newMb) || 0) * 1_000_000));
  const parsedExisting = Math.max(0, Math.round((parseFloat(existingMb) || 0) * 1_000_000));
  const totalBytes = parsedNew + parsedExisting;
  const { plan, overMaxBytes } = recommendStoragePlan(totalBytes);
  const matchedTier = plan ? tiersById[plan.id] : null;

  return (
    <section className="cxu-finder" aria-labelledby="find-plan-title">
      <div className="cxu-finder-head">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-[#49EACB] light:text-teal-700">Storage calculator</p>
          <h2 id="find-plan-title" className="mt-1 text-[20px] font-bold tracking-[-0.02em] text-white light:text-slate-900">Find my plan</h2>
        </div>
        <p className="text-[13px] text-gray-400 light:text-slate-600">Measure unpacked event files locally in your browser. Nothing is uploaded.</p>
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
            multiple
            className="sr-only"
            onChange={(e) => measureFiles(e.target.files)}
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
              className="cxu-finder-btn"
              onClick={() => fileInputRef.current?.click()}
            >
              Measure event files
            </button>
            {measuredCount > 0 ? (
              <button
                type="button"
                className="cxu-finder-btn cxu-finder-btn-ghost"
                onClick={() => { setMeasuredCount(0); setMeasuredBytes(null); setNewMb('4'); }}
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
              aria-label="New event size in MB"
            />
          </label>
          <label className="cxu-finder-field">
            <span className="cxu-finder-label-row">
              <span>Already stored in wallet (MB)</span>
              <span className="cxu-finder-sync" data-sync={walletSynced ? 'wallet' : walletConnected ? 'pending' : 'off'}>
                {walletSynced
                  ? `Synced from connected wallet: ${Number((walletStorage.used_bytes / 1_000_000).toFixed(3))} MB live`
                  : walletConnected
                    ? 'Reading your wallet storage'
                    : 'Connect wallet to auto-fill'}
              </span>
            </span>
            <input
              type="text"
              inputMode="decimal"
              value={existingMb}
              onChange={(e) => setExistingMb(e.target.value)}
              aria-label="Already stored in wallet in MB"
            />
          </label>

          <div className="cxu-finder-result" aria-live="polite">
            {plan ? (
              <>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-[12px] uppercase tracking-[0.14em] text-gray-400 light:text-slate-600">Recommended plan</span>
                  <span className="text-[13px] font-semibold text-[#49EACB] light:text-teal-700">
                    {formatDecimalBytes(totalBytes)} total
                  </span>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <strong className="text-[18px] font-bold text-white light:text-slate-900">{plan.name}</strong>
                    <span className="ml-2 text-[13px] text-gray-300 light:text-slate-600">
                      {plan.label} reusable storage ({formatDecimalBytes(plan.bytes - totalBytes)} left)
                    </span>
                  </div>
                  {matchedTier && matchedTier.price !== null ? (
                    <button
                      type="button"
                      className="cxu-finder-btn"
                      onClick={() => onSelectTier(matchedTier)}
                    >
                      {matchedTier.price === 0 ? 'Start free' : `Choose ${plan.name}`}
                    </button>
                  ) : null}
                </div>
              </>
            ) : (
              <div>
                <strong className="text-[15px] font-bold text-amber-300 light:text-amber-700">Exceeds the 500 MB MAX wallet limit</strong>
                <p className="mt-1 text-[13px] text-gray-300 light:text-slate-600">
                  Trim at least {formatDecimalBytes(overMaxBytes)} ({overMaxBytes.toLocaleString()} bytes) by compressing media or removing unused assets before publishing.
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
//   EUR-priced     the euro price per month, the struck list price beside it when the file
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
  const euro = words.currency === 'EUR' && typeof tier.priceEur === 'number' && tier.priceEur > 0;
  const cadence = isFree
    ? 'no payment needed'
    : validitySpan
      ? `one payment, ${validitySpan}`
      : 'one payment';
  const big =
    'text-4xl sm:text-5xl font-black tracking-[-0.03em] leading-none text-white light:text-slate-900 tabular-nums';
  const small = 'text-[12px] text-gray-400 light:text-slate-500';
  if (euro) {
    return (
      <div className="mt-4" data-price-state={priceUnknown ? 'eur-no-rate' : 'eur'}>
        <div className="flex items-baseline gap-1.5 flex-wrap">
          <span className={`text-base font-bold tier-text-${tier.id}`}>EUR</span>{' '}
          <span className={big}>{formatEurAmount(tier.priceEur)}</span>{' '}
          <span className="text-sm text-gray-400 light:text-slate-500">per month</span>
          {words.list && (
            <>
              <span className="sr-only">list price </span>
              <s className="text-sm text-gray-500 light:text-slate-500 tabular-nums ml-1">{words.list}</s>
            </>
          )}
        </div>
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
        <span className={big}>{priceUnknown ? '--' : isFree ? '0' : formatKasPrice(tier.price)}</span>
        {!priceUnknown && <span className={`text-base font-bold tier-text-${tier.id}`}>KAS</span>}
      </div>
      <div className={`${small} mt-1.5`}>{priceUnknown ? 'price unavailable right now' : cadence}</div>
    </div>
  );
}

const Pricing = () => {
  const navigate = useNavigate();
  const { address, activeWalletId, connect, sendPayment, prepareWalletWindow, walletMeta, signMessage } = useWallet();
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
  const [tierStatus, setTierStatus] = useState(null);
  useEffect(() => {
    let cancelled = false;
    const query = `?address=${encodeURIComponent(address || '')}&network=mainnet`;
    pacedFetch(apiUrl(`/paid-status${query}`), {}, { timeoutMs: 12000 })
      .then((r) => (r.ok ? r.json() : tierStatusUnreachable(`the tier status service answered HTTP ${r.status}`)))
      .then((d) => { if (!cancelled) setTierStatus(d); })
      .catch(() => { if (!cancelled) setTierStatus(tierStatusUnreachable()); });
    return () => { cancelled = true; };
  }, [address]);
  // LIVE PRICES. The backend re-reads its pricing file whenever it changes, so this call is
  // what turns an operator's edit on the box into a new number on this page. Three states are
  // deliberately distinct: `null` = still asking, `{}` map = answered, `'unavailable'` = the
  // call failed. Only the middle one is allowed to render a price or arm a payment button.
  //
  // Since 2026-09-06 the body also carries the currency the tiers are PRICED in (EUR), the
  // exchange rate the KAS figures were made at, and the instant the quote stops being
  // honoured. lib/tierQuote.js reads all of it; nothing about money is parsed anywhere else.
  const [walletStorage, setWalletStorage] = useState(null);
  useEffect(() => {
    if (!address) { setWalletStorage(null); return; }
    let cancelled = false;
    getWalletStorage(address, 'mainnet')
      .then((d) => { if (!cancelled && d && d.ok) setWalletStorage(d); })
      .catch(() => { if (!cancelled) setWalletStorage(null); });
    return () => { cancelled = true; };
  }, [address]);

  const [tierQuote, setTierQuote] = useState(null);
  useEffect(() => {
    let cancelled = false;
    fetch(apiUrl('/tiers'))
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d) => {
        const quote = readTierQuote(d);
        if (!cancelled) setTierQuote(Object.keys(quote.byName).length ? quote : 'unavailable');
      })
      .catch(() => { if (!cancelled) setTierQuote('unavailable'); });
    return () => { cancelled = true; };
  }, []);

  // The tier cards, joined to whatever the backend currently charges. `price` is a number when
  // it is known and `null` when it is not, and every consumer below branches on that rather
  // than assuming a figure. A euro price with no KAS figure (no fresh exchange rate) is a
  // tier that is OFF SALE: its euro price is shown, its KAS amount is not, and its button is
  // disabled, because "some amount" sent to the treasury is a payment credited to nobody.
  const pricesKnown = tierQuote && tierQuote !== 'unavailable';
  const [planInView, setPlanInView] = useState('FREE');
  const jumpToPlan = useCallback((id) => {
    const el = document.querySelector(`[data-cx-tier="${id}"]`);
    if (!el) return;
    const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const top = el.getBoundingClientRect().top + window.scrollY - 124;
    window.scrollTo({ top: Math.max(0, top), behavior: reduce ? 'auto' : 'smooth' });
    setPlanInView(id);
  }, []);
  useEffect(() => {
    if (typeof IntersectionObserver !== 'function') return undefined;
    const cards = [...document.querySelectorAll('[data-cx-tier]')];
    if (!cards.length) return undefined;
    const io = new IntersectionObserver((entries) => {
      const hit = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (hit) setPlanInView(hit.target.getAttribute('data-cx-tier'));
    }, { rootMargin: '-130px 0px -55% 0px', threshold: 0 });
    cards.forEach((c) => io.observe(c));
    return () => io.disconnect();
  }, []);
  const tiers = useMemo(
    () =>
      TIERS.map((t) => {
        const served = pricesKnown ? tierQuote.byName[API_TIER_NAME[t.id]] : null;
        const price = served ? served.priceKas : null;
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
    [tierQuote, pricesKnown]
  );

  const tierView = readTierStatus(tierStatus);
  const validitySpan = formatValiditySpan(tierView.validitySecs);
  // THE QUOTE THE RENEWAL PROMPT DISCLOSES. The served tier object for the tier the backend
  // named as due, straight off the same /api/tiers read the cards use, so the prompt and the
  // card can never state two different prices. Null while the read has not landed, has failed,
  // or names no such tier; the prompt then says the price is unavailable and offers no control.
  const renewalQuote = useMemo(() => {
    const r = readRenewal(tierStatus);
    if (r.state !== RENEWAL_DUE || !r.tier || !pricesKnown) return null;
    // byName is keyed by the API tier name and readRenewal upper-cases the backend's tier,
    // so they meet directly; API_TIER_NAME covers the one id that is renamed (FREE -> EXPLORER).
    return tierQuote.byName[r.tier] || tierQuote.byName[API_TIER_NAME[r.tier]] || null;
  }, [tierStatus, tierQuote, pricesKnown]);
  // With no wallet connected there is no wallet to report on, so the live notice is only
  // shown once there is an address whose status the backend actually graded.
  const showTierNotice = !!address && tierView.state !== 'unknown';

  const handlePay = useCallback(async (tier) => {
    // Refuse to open a payment sheet we cannot put a price on. Sending "some amount" to the
    // treasury is how a customer pays and gets credited nothing.
    if (tier.price === null) return;
    // A zero-price tier has nothing to pay, so its button is a navigation. Keyed on the PRICE,
    // not the tier id: whether a tier is free is now an operator's decision, so the page reads
    // it from the price rather than assuming which card it is.
    if (tier.price === 0) {
      navigate('/sandbox');
      return;
    }
    // Action-triggered legal gate (lib/legalGate.js): the payment sheet is a
    // complete pay path even with NO wallet connected (kaspa: URI +
    // treasury address), so the acknowledgment is forced HERE, not only on the
    // wallet lane. Fail closed: declined = no payment sheet.
    if (!(await requireAcceptance())) return;
    setPaymentStatus(null);
    // Everything the payment sheet says about money rides on this object (lib/tierQuote.js
    // tierPriceWords): the KAS figure, and for a euro-priced tier the euro price, the rate the
    // figure was made at and the instant the quote stops being honoured.
    const tierData = {
      id: tier.id,
      name: tier.name,
      price: tier.price,
      accent: tier.accent,
      currency: tier.currency,
      priceEur: tier.priceEur,
      listEur: tier.listEur,
      rateEurPerKas: tier.rateEurPerKas,
      quoteValidUntil: tier.quoteValidUntil,
    };
    setPayingTier(tierData);
    setAwaitingConfirmation({ ...tierData, needWallet: !address });
  }, [address, navigate]);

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
    if (!address || typeof signMessage !== 'function') return false;
    const windowGate = paymentWindowGate(prepareWalletWindow);
    if (!windowGate.ok) {
      toast.error(windowGate.error);
      return false;
    }
    const chal = await fetch(apiUrl(`/paid-status/renewal-prompt-challenge/${encodeURIComponent(address)}`))
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    if (!chal?.message || !chal?.nonce) return false;
    const signature = await signMessage(chal.message);
    if (!signature) return false;
    const res = await fetch(apiUrl('/paid-status/renewal-prompt'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address, enabled: false, signature, nonce: chal.nonce }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    if (res?.ok) {
      // Re-read the status so the prompt disappears for the reason the server now reports.
      setTierStatus((prev) => (prev ? { ...prev, renewal: { ...(prev.renewal || {}), prompt: 'not_due', reason: 'turned_off', prompt_enabled: false } } : prev));
      toast.success('Done. This wallet will not be asked to renew.');
      return true;
    }
    if (res?.error) toast.error(res.error);
    return false;
  }, [address, signMessage, prepareWalletWindow]);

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
  const sendWithNote = useCallback(async ({ priceKas, note, intent }) => {
    if (!awaitingConfirmation || !payingTier || !intent) return { error: 'Start the payment again.' };
    if (!note || !priceKas) return { error: 'Start the payment again.' };
    try {
      const { message: memo } = tierPaymentRequest(payingTier.id, priceKas);
      const result = await sendPayment(TREASURY, priceKas, { memo, note });
      if (result.success) {
        // Same session hint as before (components/PendingPaymentNotice.jsx); it never grants a
        // tier by itself. The sheet stays open and its progress follows this transaction.
        const txid = result.txid || null;
        sessionStorage.setItem('payment_broadcast_tx', JSON.stringify({
          tier: payingTier.name,
          id: payingTier.id,
          network: 'mainnet',
          address: intent.beneficiary,
          txid: txid || 'pricing-dev-' + Date.now(),
          broadcastAt: Date.now(),
        }));
        return txid ? { txid } : {};
      }
      if (result.noteUnsupported || result.needsWallet) {
        return { error: 'This needs Covex Wallet connected. From any other wallet, pay the exact amount instead.' };
      }
      if (/cancell?ed/i.test(String(result.error || ''))) return { error: 'Payment cancelled.', cancelled: true };
      return { error: 'Payment failed: ' + (result.error || 'Unknown error') };
    } catch (err) {
      if (err?.cancelled || /cancell?ed/i.test(String(err?.message || ''))) return { error: 'Payment cancelled.', cancelled: true };
      return { error: 'Payment failed: ' + (err.message || 'Network error') };
    }
  }, [awaitingConfirmation, payingTier, sendPayment, TREASURY]);

  // Connect exactly Covex Wallet (the one wallet that writes the note). Called inside the click.
  const connectCovex = useCallback(() => connect('CovexWeb'), [connect]);

  const cancelPayment = () => {
    setAwaitingConfirmation(null);
    setPayingTier(null);
    setPaymentStatus(null);
    setProcessing(null);
  };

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
    return (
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
        validitySecs={tierView.validitySecs}
      />
    );
  }

  return (
    <div className="relative z-10 max-w-6xl mx-auto px-4 pt-16 pb-16 sm:px-6">
      <header className="relative isolate z-10 mb-12 max-w-3xl">
        <p className="text-[12px] font-bold uppercase tracking-[0.22em] text-kaspa-green mb-4">Pricing</p>
        <h1 className="relative z-10 h-display text-white light:text-slate-900 mb-5">Reusable storage and <span className="text-kaspa-green light:text-teal-700">placement</span>.</h1>
        <p className="relative z-10 lede text-gray-300 light:text-slate-600 max-w-2xl">
          Create any event type on any plan with every Studio tool included. Keep up to 5 MB live permanently on Free, or upgrade for up to 500 MB of reusable wallet storage and higher Explore placement
          {validitySpan ? ` for ${validitySpan}.` : '.'}
        </p>
      </header>

      {/* Where a returning customer finds out what happened to their last payment. Active
          shows the end date, lapsed names the tier that ended, and a failed read says so
          instead of quietly showing them a Free page. */}
      {showTierNotice && (
        <div className="relative z-10 max-w-3xl mb-12 space-y-3">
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
        {/* P6 (2026-12-24): phones get a sticky plan switcher above the stacked plan cards. */}
        <nav className="cxu-plan-switch" aria-label="Jump to a plan" data-testid="pricing-plan-switch">
          {tiers.map((tier) => (
            <button
              key={tier.id}
              type="button"
              className="cxu-plan-switch-btn"
              aria-current={planInView === tier.id ? 'true' : undefined}
              onClick={() => jumpToPlan(tier.id)}
            >
              {tier.name}
            </button>
          ))}
        </nav>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4 xl:gap-5">
          {tiers.map((tier) => {
          // Price-driven, not id-driven: a tier that costs something must show its price and a
          // pay button, whatever it is called. Under flat test pricing that is all four.
          // Three states, never conflated: price unknown (the API has not answered, or
          // failed), free, or priced. Only the last one may show a number.
          const priceUnknown = tier.price === null;
          const isFree = tier.price === 0;
          // All four tier buttons share the same filled green style, with no glow.
          const shownFeatures = isFree ? tier.features.slice(0, 4) : tier.features;
          return (
            <Card
              key={tier.id}
              className="relative flex h-full flex-col pricing-tier-card"
              data-cx-tier={tier.id}
              style={{ '--cx-tier': tier.accent || 'rgba(245, 247, 250, 0.5)' }}
            >
              <CardHeader className="p-6 pb-4 sm:p-7 sm:pb-4">
                <div className="flex items-center justify-between gap-2.5">
                  <CardTitle className="text-[22px]">{tier.name}</CardTitle>
                  <span className="cxu-tier-pill" data-tier={tier.id}>{tier.name}</span>
                </div>
                <TierPriceHero tier={tier} validitySpan={validitySpan} />
                <p className="cxu-storage-highlight mt-3">{tier.storageLabel}</p>
                <p className="mt-2 min-h-[2.5rem] text-[13px] leading-relaxed text-gray-300 light:text-slate-600">{TAGLINES[tier.id]}</p>
              </CardHeader>
              <div className="px-6 sm:px-7 pb-5 space-y-2.5 flex-1">
                {tier.inherits && (
                  <p className="pb-1 text-[12px] font-semibold uppercase tracking-[0.14em] text-gray-400 light:text-slate-500">
                    {tier.inherits}
                  </p>
                )}
                {shownFeatures.map((f) => (
                  <p key={f} className="pricing-feature pt-1 text-[15px] leading-snug text-gray-200 light:text-slate-600">{f}</p>
                ))}
              </div>
              <div className="mt-auto p-6 pt-0 sm:p-7 sm:pt-0">
                <Button
                  onClick={() => handlePay(tier)}
                  disabled={priceUnknown}
                  variant="kaspa"
                  className="h-12 w-full rounded-xl shadow-none hover:shadow-none focus-visible:shadow-none"
                >
                  {tier.cta}
                </Button>
              </div>
            </Card>
          );
          })}
        </div>

        <FindMyPlan
          walletStorage={walletStorage}
          walletConnected={Boolean(address)}
          tiersById={Object.fromEntries(tiers.map((t) => [t.id, t]))}
          onSelectTier={handlePay}
        />

        <div className="cxu-placement-preview" aria-label="Explore placement order">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-white light:text-slate-900">Explore placement order</h2>
            <p className="text-[13px] text-gray-400 light:text-slate-600">Listings rank from MAX to Free, then by locked KAS within each tier.</p>
          </div>
          <div className="cxu-placement-grid">
            {[
              { id: 'MAX', rank: 'Priority 1', note: 'Highest Explore band' },
              { id: 'PRO', rank: 'Priority 2', note: 'Above Builder and Free' },
              { id: 'BUILDER', rank: 'Priority 3', note: 'Above Free listings' },
              { id: 'FREE', rank: 'Priority 4', note: 'Standard listing order' },
            ].map((item) => (
              <div key={item.id} className="cxu-placement-row" data-tier={item.id}>
                <div className="flex items-center justify-between gap-2">
                  <span className="cxu-tier-pill" data-tier={item.id}>{item.id}</span>
                  <span className="text-[12px] font-medium text-gray-400 light:text-slate-600">{item.rank}</span>
                </div>
                <p className="text-[13px] text-gray-300 light:text-slate-700">{item.note}</p>
              </div>
            ))}
          </div>
        </div>

        <TierTransparency className="mt-5" validitySecs={tierView.validitySecs} tierQuote={pricesKnown ? tierQuote : null} />
      </section>
    </div>
  );
};

export default Pricing;
