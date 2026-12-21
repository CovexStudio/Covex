/* eslint-disable react-refresh/only-export-components -- this module intentionally co-exports its component(s) with related constants/hooks/helpers (e.g. a Provider plus its useX hook). That only affects dev Fast Refresh granularity, never the production build or tests; splitting these into separate files is not warranted here. */
import { useState, useEffect, useCallback } from 'react';
import { toast } from './ToastContext';
import { useNavigate } from 'react-router-dom';
import { Terminal, Settings, Code2, Gavel, Save, ExternalLink, ToggleLeft, ToggleRight, Radio, Shield, Cpu, AlertTriangle, CheckCircle2, Key, Palette, Upload, Eye, EyeOff, Play, Clipboard, Check, ArrowLeft } from '../lib/routeIcons.js';
import { copyWithFeedback } from '../lib/copy';
// Shared kaspa: payment URI dialect + the ONE standardized tier note (lib/mobileWallet.js):
// the in-terminal tier payment must encode exactly what the Pricing page encodes.
import { buildKaspaUri, tierPaymentMessage } from '../lib/mobileWallet.js';
import { isRealTxId } from '../lib/walletSendAdapters.js';
// The treasury address is NOT written in this file. It comes from the single committed source of
// truth (src/config/mainnet-treasury.address) that the backend payment verifier is gated against:
// a backend watching any other address refuses to boot. See deploy/TREASURY-ADDRESS-MISMATCH.md.
import { MAINNET_TREASURY_ADDRESS } from '../config/treasury.js';
import { CovexMark } from './CovexLogo';
import TierTransparency from './TierTransparency';
import PendingPaymentNotice from './PendingPaymentNotice';

import { useWallet } from './WalletContext';
import Skeleton from './ui/Skeleton';
import { Button } from './ui/Button';

// Covenant Studio Integration
import { useCovenantConfig } from '../lib/covenant-config/useCovenantConfig';
import ResolutionSimulator from '../lib/covenant-config/ResolutionSimulator';
import { ExplorerLink } from './ExplorerLink.jsx';
import { apiUrl } from '../lib/apiBase';
import { signCovenantOwnership } from '../lib/ownership';
import { TOPUPS_CLOSED_REASON, topupsAllowedFor } from '../lib/depositSafety.js';
import { entitledTier, tierStatusUnreachable } from '../lib/paidStatus.js';
import { CREATOR_FRAME_SRC, creatorDocumentKey, sendCreatorDocument } from '../lib/creatorFrame.js';
import CovenantMakers from './CovenantMakers';


const SECTION_BASE = 'bg-[#12161e] border border-white/[0.08] rounded-2xl p-6 space-y-5 light:bg-white light:border-slate-200 light:shadow-sm';
const SECTION_HEADER = 'flex items-center gap-3 text-kaspa-green font-semibold text-sm uppercase tracking-widest';
const LABEL = 'text-xs text-gray-300 uppercase tracking-wider font-mono light:text-slate-600';
const INPUT =
  'w-full px-4 py-3 rounded-xl bg-black/50 border border-white/10 text-white text-sm placeholder:text-gray-200 light:text-slate-700 focus:outline-none focus:border-kaspa-green/50 focus:shadow-[0_0_8px_rgba(73,234,203,0.1)] transition-all light:bg-white light:border-slate-300 light:text-slate-900 light:placeholder:text-slate-500';
const TEXTAREA =
  'w-full px-4 py-3 rounded-xl bg-black/50 border border-white/10 text-white text-sm placeholder:text-gray-200 light:text-slate-700 focus:outline-none focus:border-kaspa-green/50 focus:shadow-[0_0_8px_rgba(73,234,203,0.1)] transition-all resize-none light:bg-white light:border-slate-300 light:text-slate-900 light:placeholder:text-slate-500';


// ── Standalone SilverScript Generator (exported for the premium builder flow) ──
export function generateSilverScriptForConfig(cfg) {
  const {
    feePercent = 2,
    potReturnPercent = 2,
    resolutionMode = 'oracle',
    customOracleKey = '',
    reusable = true,
    allowTopups = false,
  } = cfg || {};

  const feeBasis = Math.round(feePercent * 100);
  const feePlatform = Math.round(feePercent * 10);
  const feeCreator = 10000 - feePlatform;
  // % of the locked total routed back to covenant_reserve on resolution (reusable
  // sustainability); the recipient is paid net of the fee and that return.
  //
  // THE ONE NAME THAT CANNOT CHANGE: the emitted header directive is spelled
  // ";; PotReturn:" because backend/src/compiler.rs parse_dsl regex-matches that
  // exact string and SILENTLY DEFAULTS to 2.0 when it is absent, so a creator who
  // configured 7% would get a covenant compiled at 2%. Every other identifier in
  // the emitted script is free: parse_dsl reads inputs generically, and the only
  // other place the old spelling appears there is a fallback regex that a
  // directive-carrying script never reaches. The JS-side config keys
  // (potReturnPercent, potReturnBasis) keep their spelling too: they are keys in
  // the stored terminal config, not rendered copy.
  const potReturnBasis = Math.round(potReturnPercent * 100);

  // This editor produces an illustrative intent document. The selected RedeemKind and
  // emitted redeem script decide whether release binds a configured signature, committed
  // outcome hashes, or another condition.
  const gameMeta = {
    covenantName: 'OutcomeConfiguredCovenant',
    outcomeEnum: 'Outcome::Selected | Refunded',
    outcomeBranches: `      // Intended payout after an off-chain outcome input is supplied.
      // The deployed RedeemKind, not this sketch, defines the signature or secret condition.
      Outcome::Selected => {
        require(VerifyPayout(treasury, claimant, net_amount), "Selected outcome payout to claimant");
      }
      Outcome::Refunded => {
        require(VerifyPayout(treasury, depositor, net_amount), "Refund path payout to depositor");
      }`,
  };

  let resolveBlock;
  // Resolution is FREE for everyone. Paid tiers buy only priority placement /
  // featured listing on Covex, never build capability, so resolution is never downgraded.
  let effectiveResolution = resolutionMode;
  switch (effectiveResolution) {
    case 'custom_oracle':
      resolveBlock = `\n  ;; ── Resolution: Custom Oracle\n  ;; Metadata: creator-configured provider key\n  ;; Key: ${(customOracleKey || '').slice(0, 16)}...\n  ;; Disclose the provider identity and operator relationship before funding.`;
      break;
    default:
      resolveBlock = `\n  ;; ── Resolution metadata: outcome provider selected at deploy\n  ;; Inspect the emitted redeem script for the condition it actually binds.`;
      break;
  }

  const topupsBlock = allowTopups ? '\n  ;; Allow top-ups after creation (application-level convention, not an on-chain opcode)' : '';
  const reusableBlock = reusable ? '\n  ;; Reusable covenant (application-level convention, not an on-chain opcode)' : '';

  return `;; ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
;; SilverScript: ${gameMeta.covenantName}
;; Fee: ${feePercent}% | Resolution: ${resolutionMode}
;; PotReturn: ${potReturnPercent}
;; Generated by Covex Premium Builder
;; ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Covenant ${gameMeta.covenantName} {
  fee_basis_points: ${feeBasis}
  reserve_return_basis_points: ${potReturnBasis}
  platform_share:   ${feePlatform}
  creator_share:    ${feeCreator}
  min_lock:         1000000

  input player_a: PubKey
  input player_b: PubKey
  input treasury:  PubKey
  input platform:  PubKey
  input covenant_reserve: PubKey

  state locked_amount: u64 = 0${topupsBlock}${reusableBlock}
${resolveBlock}

  fn unlock(outcome: ${gameMeta.outcomeEnum}) {
    let total = locked_amount;
    let fee = (total * fee_basis_points) / 10000;
    let reserve_return = (total * reserve_return_basis_points) / 10000;
    let net_amount = total - fee - reserve_return;

    require(VerifyPayout(treasury, platform, fee), "Platform fee failed");
    require(VerifyPayout(treasury, covenant_reserve, reserve_return), "Reserve return failed");

${gameMeta.outcomeBranches}
  }
}`;
}

function Toggle({ label, desc, enabled, onChange, disabled = false }) {
  return (
    <button
      onClick={() => !disabled && onChange(!enabled)}
      disabled={disabled}
      className={`w-full flex items-center justify-between p-4 rounded-xl border transition-all ${
        disabled
          ? 'opacity-40 cursor-not-allowed border-white/[0.04] bg-black/20'
          : enabled
          ? 'border-kaspa-green/30 bg-kaspa-green/[0.04] hover:bg-kaspa-green/[0.06]'
          : 'border-white/[0.05] bg-black/20 hover:bg-white/[0.03]'
      }`}
    >
      <div className="text-left">
        <p className={`text-sm font-medium ${disabled ? 'text-gray-200 light:text-slate-700' : 'text-white'}`}>{label}</p>
        {desc && <p className="text-[11px] text-gray-200 light:text-slate-700 mt-0.5">{desc}</p>}
      </div>
      {enabled ? (
        <ToggleRight size={22} className="text-kaspa-green shrink-0" />
      ) : (
        <ToggleLeft size={22} className="text-white/80 shrink-0" />
      )}
    </button>
  );
}

function SliderField({ label, value, min, max, step, onChange, suffix = '%' }) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <p className={LABEL}>{label}</p>
        <span className="text-sm font-mono text-kaspa-green font-bold tabular-nums">
          {value}{suffix}
        </span>
      </div>
      <div className="relative">
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => onChange(parseFloat(e.target.value))}
          className="w-full h-2 rounded-full appearance-none cursor-pointer
            bg-white/[0.06] accent-kaspa-green
            [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-5 [&::-webkit-slider-thumb]:h-5
            [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-kaspa-green
            [&::-webkit-slider-thumb]:shadow-[0_0_10px_rgba(73,234,203,0.4)] [&::-webkit-slider-thumb]:cursor-pointer"
        />
        <div
          className="absolute top-1/2 -translate-y-1/2 h-2 rounded-l-full bg-kaspa-green/30 pointer-events-none"
          style={{ width: `${pct}%` }}
        />
      </div>
      <div className="flex justify-between text-[10px] text-white/80">
        <span>{min}{suffix}</span>
        <span>{max}{suffix}</span>
      </div>
    </div>
  );
}

function ResolutionCard({ icon: Icon, title, desc, selected, onClick, accent = 'kaspa-green' }) {
  const colors = {
    'kaspa-green': 'border-kaspa-green/40 bg-kaspa-green/[0.04] ring-1 ring-kaspa-green/20',
    'kaspa-gold': 'border-kaspa-gold/40 bg-kaspa-gold/[0.04] ring-1 ring-kaspa-gold/20',
    'purple': 'border-purple-500/40 bg-purple-500/[0.04] ring-1 ring-purple-500/20',
  };
  return (
    <button
      onClick={onClick}
      className={`w-full flex items-start gap-4 p-4 rounded-xl border text-left transition-all ${
        selected
          ? colors[accent] || colors['kaspa-green']
          : 'border-white/[0.06] bg-black/20 hover:bg-white/[0.03]'
      }`}
    >
      <div
        className={`shrink-0 h-10 w-10 rounded-xl flex items-center justify-center border ${
          selected
            ? `border-${accent === 'kaspa-green' ? 'kaspa-green/40' : accent === 'kaspa-gold' ? 'kaspa-gold/40' : 'purple-500/40'} bg-${accent === 'kaspa-green' ? 'kaspa-green' : accent === 'kaspa-gold' ? 'kaspa-gold' : 'purple-500'}/10`
            : 'border-white/10 bg-white/[0.02]'
        }`}
      >
        <Icon
          size={18}
          className={selected ? `text-${accent === 'kaspa-green' ? 'kaspa-green' : accent === 'kaspa-gold' ? 'kaspa-gold' : 'purple-400'}` : 'text-gray-200 light:text-slate-700'}
        />
      </div>
      <div className="flex-1 min-w-0">
        <p className={`text-sm font-semibold ${selected ? 'text-white' : 'text-gray-200 light:text-slate-700'}`}>{title}</p>
        <p className="text-[11px] text-gray-200 light:text-slate-700 mt-1 leading-relaxed">{desc}</p>
      </div>
      <Radio
        size={16}
        className={`shrink-0 mt-1 ${
          selected ? 'text-kaspa-green' : 'text-white/80'
        }`}
        fill={selected ? 'currentColor' : 'none'}
      />
    </button>
  );
}

export default function CovexTerminal({ covenant }) {
  const navigate = useNavigate();

  // ── Wallet (for signing ownership challenges) ──
  const { address: connectedAddress, signMessage, sendPayment, prepareWalletWindow } = useWallet();

  // Covenant Config + Studio Integration
  // `loadOrCreate` and `updateConfig` are gone from this destructure on purpose: the only
  // caller was the "Open in Covenant Studio" button, which wrote the Terminal state into this
  // local store and navigated away. The Studio reads none of it (it loads from
  // GET /api/covenants/:id), so that write was a no-op that looked like a handoff. The button
  // now saves through the API instead.
  const {
    config: studioConfig,
    loadFromJson
  } = useCovenantConfig(connectedAddress || '');

  // Import an explicitly shared configuration from the URL.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const encodedConfig = params.get('config');

    if (encodedConfig) {
      try {
        const jsonStr = atob(encodedConfig);
        loadFromJson(jsonStr);
        window.history.replaceState({}, '', window.location.pathname);
      } catch {
        // console.warn('Failed to load config from URL'); // cleaned for prod
      }
    }
  }, [loadFromJson]);

  // ── Defaults derived from covenant ──
  const covenantId = covenant?.tx_id || '';
  // H4: every in-browser prover routes through this so the proof commits covenantFieldElement(covenantId)

  // ── Section A: Covenant Configuration ──
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [feePercent, setFeePercent] = useState(2);
  const [potReturnPercent, setPotReturnPercent] = useState(2);
  const [reusable, setReusable] = useState(true);

  // Covex is mainnet-only. Real funds: strong warnings apply to every action.
  const [kaspaNetwork, setKaspaNetwork] = useState(() => (typeof window !== 'undefined' ? (localStorage.getItem('kaspaNetwork') || 'mainnet') : 'mainnet'));

  // Keep localStorage + notify the rest of the app (global nav switcher, Explorer, Deploy pages etc.)
  useEffect(() => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('kaspaNetwork', kaspaNetwork);
      window.dispatchEvent(new CustomEvent('kaspa-network-change', { detail: kaspaNetwork }));
    }
  }, [kaspaNetwork]);

  // React to any app-level kaspa-network-change events (mainnet is pinned app-wide).
  useEffect(() => {
    const handler = (e) => {
      if (e.detail && typeof e.detail === 'string') {
        setKaspaNetwork(e.detail);
      }
    };
    window.addEventListener('kaspa-network-change', handler);
    return () => window.removeEventListener('kaspa-network-change', handler);
  }, []);

  // ── Tier model: ALL build capability is FREE for everyone on every network.
  // The live SilverScript editor, the resolution options, the custom UI designer and
  // any lock amount are available to a FREE-tier wallet with no cap. Paid tiers buy ONLY
  // priority placement / featured listing of the covenant and its website on Covex;
  // they never unlock a build feature.
  // paidStatus is still read from the backend (/api/paid-status) purely to drive that
  // placement priority and the featured-listing badge, not to gate the builder.
  //
  // The WHOLE body is kept, not just highest_tier. The response also carries `status`,
  // `expires_at_iso`, `expires_in_secs`, `lapsed_tier` and `validity_secs`, and those are
  // the only fields that separate a tier that lapsed from a wallet that never paid from a
  // backend that could not answer. Reading highest_tier alone is what made all three look
  // identical here. lib/paidStatus.js owns the reading; TierStatusNotice renders it.
  const [paidStatus, setPaidStatus] = useState(null);
  const [checkingPaid, setCheckingPaid] = useState(false);
  // Tier access is decided ONLY by the backend (paidStatus from /api/paid-status), never by
  // client-side localStorage (trusting localStorage let anyone self-grant a paid tier).
  // entitledTier still fails closed to FREE on every non-active answer, which is the
  // behaviour this line always had; what changed is that failing closed is now only an
  // entitlement decision and no longer decides what the customer is told.
  const currentTier = entitledTier(paidStatus);
  const hasPaidAccess = currentTier !== 'FREE';
  // How long a tier payment carries the two add-ons, read off the same response rather
  // than typed in, so this copy cannot outlive a change to the server rule.

  // For reliable unlock after real tier payment tx
  const [paymentSuccess, setPaymentSuccess] = useState(null);


  // Visual live editor integrated directly here (no separate page)
  const [visualConfig, setVisualConfig] = useState({
    feePercent: 2.0,
    resolutionMode: 'hybrid',
    minStake: 10,
    maxStake: 0, // 0 = no maximum stake (any amount allowed)
    timeoutMinutes: 10,
    refundIfNoMatch: true,
  });
  const [liveSilverScript, setLiveSilverScript] = useState('');

  useEffect(() => {
    if (!connectedAddress) {
      // No address means nothing was asked, so there is no answer to show. Substituting a
      // FREE body here (what this line used to do) manufactured a verdict about a wallet
      // the backend was never asked about.
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync/reset inside this effect (data-fetch loading reset, dependency-change reset, or external-event handler); React Compiler perf advisory, not a render-loop bug; tests cover the behavior
      setPaidStatus(null);
      return;
    }
    setCheckingPaid(true);
    const net = kaspaNetwork;
    fetch(apiUrl(`/paid-status?address=${encodeURIComponent(connectedAddress)}&network=${net}`))
      // A failed read is reported as a failed read. It used to become "FREE", which is why
      // an outage and a lapsed tier were indistinguishable on this screen.
      .then(r => r.ok ? r.json() : tierStatusUnreachable(`the tier status service answered HTTP ${r.status}`))
      .then(data => setPaidStatus(data))
      .catch(() => setPaidStatus(tierStatusUnreachable()))
      .finally(() => setCheckingPaid(false));
  }, [connectedAddress, kaspaNetwork]);

  // ── Pending broadcast banner ─────────────────────────────────────────────────
  // The banner, its stored-payer-address polling and its 75s visible timeout moved
  // to components/PendingPaymentNotice.jsx so the surface a payer actually LANDS on
  // after Pricing.jsx (the Build page, via /premium -> /sandbox?paid=1) can mount it
  // too. It lived only here, inside the creator-only Terminal tab of a covenant
  // detail page, so a real broadcast was acknowledged nowhere the payer could see.
  // Behaviour is unchanged: it says broadcast, never confirmed, and grants nothing.

  // Preload metadata from explicit URL params (?kind=, ?name=, ?desc).
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const kindParam = params.get('kind') || '';
      const nameParam = params.get('name');
      const descParam = params.get('desc');
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync/reset inside this effect (data-fetch loading reset, dependency-change reset, or external-event handler); React Compiler perf advisory, not a render-loop bug; tests cover the behavior
      if (nameParam) setName(nameParam);
      if (descParam) setDescription(descParam);
      if (kindParam === 'oracle') {
        setVisualConfig((prev) => ({ ...prev, resolutionMode: 'oracle' }));
      }
    } catch { /* ignore malformed params */ }
  }, []);


  // Live tier prices, keyed by tier name. `null` until the call answers; a tier missing from
  // this map is simply not offered, because quoting a price we are not sure of is how a customer
  // sends the wrong amount and gets credited nothing.
  const [servedTierPrices, setServedTierPrices] = useState(null);
  useEffect(() => {
    let cancelled = false;
    fetch(apiUrl('/tiers'))
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d) => {
        const byName = {};
        for (const t of d?.tiers || []) {
          if (typeof t.price_kas === 'number' && t.price_kas > 0) byName[t.name] = t.price_kas;
        }
        if (!cancelled) setServedTierPrices(byName);
      })
      .catch(() => { if (!cancelled) setServedTierPrices({}); });
    return () => { cancelled = true; };
  }, []);

  // Tiers buy ONLY priority placement / featured listing on Covex. Every build
  // capability (the resolution options, the editor, the designer) is already free.
  const TIERS = [
    // Prices come from GET /api/tiers (see servedTierPrices below), never from this file: the
    // backend reads them from a file it re-reads on change, so an operator's edit reaches this
    // panel without a frontend build. A tier whose price is not known yet is not offered.
    { id: 'BUILDER', name: 'BUILDER', accent: '#3B82F6', desc: 'Listed placement on Covex' },
    { id: 'PRO', name: 'PRO', accent: '#E8AF34', desc: 'Priority placement + featured' },
    { id: 'MAX', name: 'MAX', accent: '#A855F7', desc: 'Top placement + max visibility' },
  ]
    .map((t) => ({ ...t, price: servedTierPrices?.[t.id] ?? null }))
    .filter((t) => typeof t.price === 'number');

  // Mainnet-only config. Real mainnet seeds ONLY via secure env, never hardcoded.
  const getNetConfig = () => ({
    treasury: MAINNET_TREASURY_ADDRESS,
    seeds: [],
    warning: 'REAL KAS - PRODUCTION'
  });
  const netConfig = getNetConfig(kaspaNetwork);
  const [allowTopups, setAllowTopups] = useState(false);
  // t14u: top-ups only on a kind where no single key can move what other wallets add.
  const topupsOk = topupsAllowedFor(covenant);

  // ── In-terminal payment (tied to current wallet only)
  const [payingTier, setPayingTier] = useState(null);
  const [, setLastPaidCheck] = useState(null);

  const startPaymentForTier = (tier) => {
    const treasury = netConfig.treasury;
    // Shared validated builder (lib/mobileWallet.js buildKaspaUri, which handles the kaspa:
    // prefix clean-then-rebuild itself) + the ONE standardized tier note every payment surface
    // uses (Pricing URI + sendPayment memo). The note is informational: the backend payment
    // verifier grants the tier from the payer address + amount, never from the message.
    const uri = buildKaspaUri({
      address: treasury,
      amountKas: tier.price,
      message: tierPaymentMessage(tier.id),
    });
    setPayingTier({ ...tier, uri, treasury });
  };

  const cancelPayment = () => setPayingTier(null);

  const checkPaymentNow = async () => {
    if (!connectedAddress) return;
    setCheckingPaid(true);
    try {
      const net = kaspaNetwork;
      const r = await fetch(apiUrl(`/paid-status?address=${encodeURIComponent(connectedAddress)}&network=${net}`));
      const data = await r.json();
      setPaidStatus(data);
      setLastPaidCheck(Date.now());
      if (data?.highest_tier && data.highest_tier !== 'FREE') {
        // auto clear pay UI
        setPayingTier(null);
      }
    } catch {
      // ignore
    } finally {
      setCheckingPaid(false);
    }
  };

  // Dev-wallet payment seam: kept wired to sendPayment for the dev/test flow even though no
  // current button invokes it (the live tier flow uses the payment URI above). Retained intentionally
  // rather than deleted so the dev affordance stays one line from being re-attached.
  // eslint-disable-next-line no-unused-vars -- intentional unwired dev-only payment seam
  const payWithDevWallet = async (tier) => {
    if (!sendPayment || !connectedAddress) {
      toast.error('Dev send not available');
      return;
    }
    const treasury = netConfig.treasury;
    const memo = tierPaymentMessage(tier.id);
    let txid = 'dev-tx-' + Date.now();
    try {
      const res = await sendPayment(treasury, tier.price, { memo });
      if (res && res.txid) txid = res.txid;
      if (res && res.success === false) {
        toast.error('Dev payment broadcast failed: ' + (res.error || 'Unknown error from signer. Check balance/UTXOs and that your wallet has funds.'));
        setPayingTier(null);
        return;
      }
      // The tx broadcast succeeded (the backend signer credited the payer's account synchronously
      // via insert_payment + upgrade_account). Show the confirmation card and let the BACKEND be
      // the source of truth for tier access: poll /api/paid-status, which sets paidStatus from the
      // server. We do NOT write covex_paid_tier to localStorage; feature access must never trust
      // client storage (that was a self-grant hole).
      setPayingTier(null);
      setPaymentSuccess({ tier: tier.id, txid });
      sessionStorage.setItem('payment_broadcast_tx', JSON.stringify({
        tier: tier.name || tier.id,
        id: tier.id,
        network: kaspaNetwork,
        address: connectedAddress,
        txid,
        broadcastAt: Date.now()
      }));
      // Poll the backend a few times to reflect the credited tier (signer credits synchronously).
      setTimeout(checkPaymentNow, 300);
      setTimeout(checkPaymentNow, 1500);
      setTimeout(checkPaymentNow, 4000);
    } catch (e) {
      // NEVER self-grant a tier on error. If the tx really did broadcast, the backend credited it
      // and the paid-status poll will activate the priority placement; otherwise the user simply
      // retries. The builder is free regardless, so nothing capability-related is blocked here.
      setPayingTier(null);
      toast.error('Payment failed: ' + (e?.message || e) + '\n\nNo tier was granted. Every build feature stays free. If your transaction did broadcast, priority placement will activate automatically once the backend confirms it.');
      setTimeout(checkPaymentNow, 1500);
      setTimeout(checkPaymentNow, 5000);
    }
  };

  // Visual live SilverScript editor (integrated directly in the terminal - one place only)
  const rebuildLiveScript = useCallback((cfg) => {
    const fee = Number(cfg.feePercent) || 2;
    const creatorCut = 0;
    const totalFee = fee + creatorCut;
    const winnerShare = Math.max(0, 100 - totalFee);
    const hasMaxStake = Number(cfg.maxStake) > 0;
    const script = `;; Visual SilverScript from Terminal Builder
;; Fee: ${fee}% | Winner share: ${winnerShare}%
;; Resolution: ${cfg.resolutionMode}
;; Stake: min ${cfg.minStake} KAS, ${hasMaxStake ? `max ${cfg.maxStake} KAS` : 'no maximum'} | Timeout: ${cfg.timeoutMinutes} min
;; Refund if unmatched: ${cfg.refundIfNoMatch}

contract VisualCovenant {
    state {
        owner: Address,
        treasury: Address,
        minStake: u64,${hasMaxStake ? `
        maxStake: u64,` : ''}
        timeoutSec: u64,
        resolved: bool,
    }

    entrypoint function join(stake: u64) {
        require(stake >= state.minStake${hasMaxStake ? ' && stake <= state.maxStake' : ''});
        // match logic${hasMaxStake ? '' : ' (any amount at or above minStake is accepted, no maximum)'}
    }

    entrypoint function resolve(outcome: String, proof: Bytes) {
        require(!state.resolved);
        // intended payout after an off-chain outcome input is supplied
        // the deployed RedeemKind defines the actual signature or secret condition
        if (outcome == "win_a") {
            let payout = (locked_total * ${winnerShare}) / 100;
            VerifyPayout(treasury, player_a, payout);
        }
        //... the remaining branches follow the same shape
        state.resolved = true;
    }
}`;
    setLiveSilverScript(script);
    return script;
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync/reset inside this effect (data-fetch loading reset, dependency-change reset, or external-event handler); React Compiler perf advisory, not a render-loop bug; tests cover the behavior
    rebuildLiveScript(visualConfig);
  }, [visualConfig, rebuildLiveScript]);

  const updateVisual = (patch) => setVisualConfig(prev => ({ ...prev, ...patch }));

  // ── Section B: Custom UI Integration ──
  const [customUICode, setCustomUICode] = useState('');
  const [showPreview, setShowPreview] = useState(false);

  // ── Section C: Outcome Resolution ──
  const [resolutionMode, setResolutionMode] = useState('oracle');
  const [customOracleKey, setCustomOracleKey] = useState('');

  // ── Section D: Status ──
  const [saveStatus, setSaveStatus] = useState('idle'); // idle | saving | saved | error
  const [configLoaded, setConfigLoaded] = useState(false);
  const [configRevision, setConfigRevision] = useState(0);

  // ── Section E: SilverScript Generation ──
  const [generatedScript, setGeneratedScript] = useState('');
  const [copied, setCopied] = useState(false);

  // The covenant timelock / clock params and buildTimelockConfig went with the proof
  // resolution mode on 2026-09-07: they existed only to fill a block on a proof-settled
  // deploy payload, and the deploy path no longer carries it. The DAA deadlines the
  // surviving primitives use come from the enforced-deploy form instead.

  // ── Mainnet is derived from the toggle (line 451) - no separate detection needed ──

  const generateSilverScript = useCallback(() => {
    const feeBasis = Math.round(feePercent * 100);
    const feePlatform = Math.round(feePercent * 10);
    const feeCreator = 10000 - feePlatform;
    // % of the locked total routed back to covenant_reserve on resolution (reusable
    // sustainability); the recipient is paid net of the fee and that return. The
    // ";; PotReturn:" directive below keeps its spelling for the reason recorded on
    // generateSilverScriptForConfig above: the backend DSL compiler matches it
    // literally and silently defaults to 2.0 when it is missing.
    const potReturnBasis = Math.round(potReturnPercent * 100);

    // One type-neutral intent shape. See generateSilverScriptForConfig above: only
    // the RedeemKind and emitted redeem script establish the enforced condition.
    const gameMeta = {
      covenantName: 'OutcomeConfiguredCovenant',
      outcomeEnum: 'Outcome::Selected | Refunded',
      outcomeBranches: `      // Intended payout after an off-chain outcome input is supplied.
    // The deployed RedeemKind, not this sketch, defines the signature or secret condition.
    Outcome::Selected => {
      require(
        VerifyPayout(treasury, claimant, net_amount),
        "Selected outcome payout to claimant"
      );
    }
    Outcome::Refunded => {
      require(
        VerifyPayout(treasury, depositor, net_amount),
        "Refund path payout to depositor"
      );
    }`,
    };

    let resolveBlock;
    // Resolution is FREE for everyone. Paid tiers buy only priority placement /
    // featured listing on Covex, never build capability, so resolution is never downgraded.
    let effectiveResolution = resolutionMode;
    switch (effectiveResolution) {
      case 'custom':
        resolveBlock = `\n  ;; ── Resolution metadata: creator-configured provider key\n  ;; Provider x-only pubkey: ${customOracleKey || '(not set)'}\n  ;; This records the intended provider. The RedeemKind selected at deploy decides whether the emitted script binds this key, committed hashes, or another condition. Disclose the provider identity and operator relationship before funding.`;
        break;
      default:
        resolveBlock = `\n  ;; ── Resolution metadata: outcome provider selected at deploy\n  ;; Inspect the emitted redeem script for any bound key, hashes, and timeout.`;
        break;
    }

    const topupsBlock = allowTopups
      ? '\n  ;; Allow top-ups after creation (application-level convention, not an on-chain opcode)'
      : '';

    const reusableBlock = reusable
      ? '\n  ;; Reusable, the fee stays in the covenant reserve for the next round (application-level convention, not an on-chain opcode)'
      : '';

    const script = `;; ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
;; SilverScript: ${gameMeta.covenantName}
;; PotReturn: ${potReturnPercent}
;; Generated by Covex Terminal
;; ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Covenant ${gameMeta.covenantName} {
  ;; ── Constants ──
  fee_basis_points: ${feeBasis}   ;; ${feePercent}% platform fee
  reserve_return_basis_points: ${potReturnBasis}   ;; ${potReturnPercent}% returned to covenant_reserve
  platform_share:   ${feePlatform}
  creator_share:    ${feeCreator}
  min_lock:         1000000       ;; 1 KAS minimum

  ;; ── Participant addresses ──
  input player_a: PubKey
  input player_b: PubKey
  input treasury:  PubKey
  input platform:  PubKey
  input covenant_reserve: PubKey

  ;; ── State ──
  state locked_amount: u64 = 0${topupsBlock}${reusableBlock}
${resolveBlock}

  ;; ── Core Logic ──
  fn unlock(outcome: ${gameMeta.outcomeEnum}) {
    let total = locked_amount;
    let fee = (total * fee_basis_points) / 10000;
    let reserve_return = (total * reserve_return_basis_points) / 10000;
    let net_amount = total - fee - reserve_return;

    ;; Platform takes fee
    require(
      VerifyPayout(treasury, platform, fee),
      "Platform fee not routed correctly"
    );

    ;; The return flows back to the covenant reserve (sustains future sessions)
    require(
      VerifyPayout(treasury, covenant_reserve, reserve_return),
      "Reserve return not routed correctly"
    );

${gameMeta.outcomeBranches}
  }
}`;

    setGeneratedScript(script);
  }, [feePercent, potReturnPercent, resolutionMode, customOracleKey, reusable, allowTopups]);


  // ── Load saved config from API on mount ──
  useEffect(() => {
    if (!covenantId) {
      // No specific covenant to edit (e.g. the public /sandbox builder, which mounts
      // the terminal with no covenant). There's nothing to fetch, so render
      // immediately with defaults instead of spinning on "Loading terminal..." forever.
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync/reset inside this effect (data-fetch loading reset, dependency-change reset, or external-event handler); React Compiler perf advisory, not a render-loop bug; tests cover the behavior
      setConfigLoaded(true);
      return;
    }
    fetch(apiUrl(`/terminal-config/${covenantId}`))
      .then((r) => r.json())
      .then((data) => {
        if (Number.isSafeInteger(data.revision) && data.revision >= 0) {
          setConfigRevision(data.revision);
        }
        if (data.success && data.config) {
          const cfg = data.config;
          if (cfg.name) setName(cfg.name);
          if (cfg.description) setDescription(cfg.description);
          if (cfg.fee_percent !== undefined) setFeePercent(cfg.fee_percent);
          if (cfg.pot_return_percent !== undefined) setPotReturnPercent(cfg.pot_return_percent);
          else if (cfg.payoutBackPercent !== undefined) setPotReturnPercent(cfg.payoutBackPercent);
          else if (cfg.payout_back_percent !== undefined) setPotReturnPercent(cfg.payout_back_percent);
          if (cfg.reusable !== undefined) setReusable(cfg.reusable);
          if (cfg.allow_topups !== undefined) setAllowTopups(cfg.allow_topups);
          if (cfg.resolution_mode) setResolutionMode(cfg.resolution_mode);
          if (cfg.custom_oracle_key) setCustomOracleKey(cfg.custom_oracle_key);
          // A saved config may still carry game_type, zk_circuit, zk_verifier_key and the
          // timelock block it wrote before the proof kinds went. Nothing reads them now (the
          // backend strips the two proof keys on save), so they are ignored rather than
          // restored into a UI that no longer has them.
          if (data.ui_html) setCustomUICode(data.ui_html);
        } else {
          // No saved config, seed from covenant data
          if (covenant?.covenant_type) setName(covenant.covenant_type);
          if (covenant?.description) setDescription(covenant.description);
        }
        setConfigLoaded(true);
      })
      .catch(() => {
        // Fallback to covenant defaults
        if (covenant?.covenant_type) setName(covenant.covenant_type);
        if (covenant?.description) setDescription(covenant.description);
        setConfigLoaded(true);
      });
  }, [covenantId, covenant]);

  // ── Open Covenant Studio ──
  // The visual Studio designs the PUBLIC PAGE of a live covenant, so it binds to a
  // deployed covenant id (/covenant/:id/studio). On the sandbox (no covenant yet)
  // there is nothing to open - guide the user to deploy first instead of navigating
  // to a dead route that bounces back to the homepage.
  const handleOpenStudio = useCallback(() => {
    if (!covenantId) {
      toast.info('Deploy this covenant first - the visual Studio designs the public page of a live covenant.');
      return;
    }
    navigate(`/covenant/${covenantId}/studio`);
  }, [covenantId, navigate]);

  // ── Copy SilverScript ──
  const handleCopyScript = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(generatedScript);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }, [generatedScript]);

  // ── Save All Changes ──
  // Returns true only when the server confirmed the save, so a caller that needs to act on
  // the result (the Studio handoff below) can tell a real save from a silent failure.
  const handleSave = useCallback(async () => {
    if (!covenantId) {
      toast.info('Deploy this covenant first - changes save against a live covenant id.');
      return false;
    }
    // SUMMON THE WALLET WINDOW FROM THE CLICK, before the first await. The hosted Covex Wallet
    // approves in a separate window, and a browser only permits window.open/focus while the
    // user's activation is live; every await risks spending it, after which the approval card is
    // created in a window nobody can see and this surface hangs on a spinner. A no-op returning
    // true for extensions and dev mode, so only the hosted wallet is affected.
    // This handler is awaited for a boolean by "Open in Covenant Studio", so a refusal has to
    // answer false rather than fall through as a save that quietly lost its ownership proof.
    if (connectedAddress && typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
      setSaveStatus('error');
      toast.error('Your browser blocked the wallet window. Allow pop-ups for covex.studio, then save again.');
      return false;
    }
    setSaveStatus('saving');

    const addr = connectedAddress || '';
    const payload = {
      name,
      description,
      fee_percent: feePercent,
      pot_return_percent: potReturnPercent,
      reusable,
      allow_topups: allowTopups && topupsOk,
      custom_ui_code: customUICode,
      resolution_mode: resolutionMode,
      custom_oracle_key: resolutionMode === 'custom' ? customOracleKey : null,
    };

    try {
      const proof = await signCovenantOwnership(covenantId, addr, signMessage, {
        payload,
        expectedRevision: configRevision,
      });
      const res = await fetch(apiUrl(`/terminal-config/${covenantId}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, ...proof }),
      });
      const data = await res.json();
      if (data.success) {
        setSaveStatus('saved');
        if (Number.isSafeInteger(data.revision) && data.revision > configRevision) {
          setConfigRevision(data.revision);
        }
        // Also persist locally for fallback
        localStorage.setItem(`covex_terminal_${covenantId}`, JSON.stringify(payload));
        return true;
      }
      setSaveStatus('error');
      toast.error(data.error || (res.status === 409
        ? 'This configuration changed elsewhere. Reload before saving; your local form is unchanged.'
        : 'The server refused this configuration. Nothing was saved.'));
      return false;
    } catch (e) {
      setSaveStatus('error');
      toast.error(`Could not prove ownership: ${e?.message || 'the wallet did not sign the challenge'}. Nothing was saved.`);
      return false;
    }
  }, [
    covenantId, name, description, feePercent, potReturnPercent, reusable, allowTopups,
    customUICode, resolutionMode, customOracleKey,
    connectedAddress, signMessage, prepareWalletWindow, configRevision,
  ]);

  // ── Apply Custom UI (also triggers save) ──
  const handleApplyCustomUI = useCallback(() => {
    handleSave();
  }, [handleSave]);

  if (!configLoaded) {
    return (
      <div
        className="space-y-6 animate-in fade-in duration-300"
        role="status"
        aria-busy="true"
        aria-label="Loading terminal"
      >
        {/* Header skeleton mirrors the real Terminal header row */}
        <div className="flex items-center gap-4 mb-2">
          <Skeleton className="h-11 w-11 rounded-xl border border-white/10" />
          <div className="space-y-2">
            <Skeleton className="h-4 w-44" />
            <Skeleton className="h-2.5 w-56" />
          </div>
        </div>
        {/* Three form-row skeletons matching the section/label/input rhythm */}
        {[0, 1, 2].map((i) => (
          <div key={i} className={SECTION_BASE}>
            <Skeleton className="h-3 w-40" />
            <div className="space-y-2">
              <Skeleton className="h-2.5 w-24" />
              <Skeleton className="h-10 w-full rounded-xl border border-white/10" />
            </div>
            <div className="space-y-2">
              <Skeleton className="h-2.5 w-32" />
              <Skeleton className="h-10 w-full rounded-xl border border-white/10" />
            </div>
          </div>
        ))}
        <span className="sr-only">Loading terminal</span>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      {/* ─── Terminal Header ─── */}
      <div className="flex items-center gap-4 mb-2">
        <div className="p-2.5 rounded-xl bg-kaspa-green/10 border border-kaspa-green/30">
          <Terminal size={22} className="text-kaspa-green" />
        </div>
        <div>
          <h2 className="text-xl font-bold text-white tracking-tight light:text-slate-900">Covex Terminal</h2>
          <p className="text-xs text-gray-300 font-mono light:text-slate-600">ADVANCED COVENANT CONFIGURATION</p>
        </div>
        <div className="ml-auto flex items-center gap-3">
          <button
            onClick={() => navigate(covenantId ? `/covenant/${covenantId}` : '/sandbox')}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/10 hover:bg-white/5 text-gray-300 hover:text-white text-xs font-mono transition-colors light:border-slate-200 light:text-slate-600 light:hover:text-slate-900 light:hover:bg-slate-100">
            <ArrowLeft size={12} />
            {covenantId ? 'Back to covenant' : 'Back to builder'}
          </button>
        </div>
      </div>

      {/* ─── Best Covenant Guide (collapsible) ─── */}
      <details className={`${SECTION_BASE} border-kaspa-green/20 bg-kaspa-green/[0.01] ring-1 ring-kaspa-green/10 [&[open]]:pb-6`}>
        <summary className="cursor-pointer select-none flex items-center gap-3 text-kaspa-green font-semibold text-sm uppercase tracking-widest -my-0.5">
          <span>Best Covenant Guide: How to Build the Best Covenant</span>
          <span className="text-[10px] font-mono text-gray-300 light:text-slate-600 normal-case tracking-normal ml-auto mr-2">Expand for full guide</span>
        </summary>
        <div className="mt-4 ml-2 pl-4 border-l-2 border-kaspa-green/30 space-y-4">
          {/* Why non-1time (reusable) is advisable */}
          <div className="p-4 rounded-xl bg-white/[0.02] border border-white/[0.06]">
            <div className="flex items-center gap-2 mb-3">
              <div className="p-1.5 rounded-lg bg-kaspa-green/15"><Settings size={14} className="text-kaspa-green" /></div>
              <p className="text-sm text-white font-bold">Non-1time (Reusable) Covenants: Why and How</p>
            </div>
            <div className="space-y-2 text-xs text-gray-300 light:text-slate-600 leading-relaxed">
              <p><strong className="text-white">1-time covenants</strong> lock funds once. One player or pair plays, one resolution, funds move, covenant is done. Simple but single-use. To run another session you must redeploy a new covenant on-chain.</p>
              <p><strong className="text-kaspa-green">Reusable covenants are advisable for most use cases.</strong> They support multiple sessions and ongoing value:</p>
              <ul className="border-t border-white/10 text-gray-300 light:text-slate-600">
                <li>Multiple participants or sessions from a single on-chain covenant deploy</li>
                <li>The covenant pool persists and grows across sessions</li>
                <li>The creator share applies to every session without redeploying</li>
                <li>% back to the covenant sustains the pool for future sessions</li>
                <li>Less on-chain spam (one deploy, many sessions)</li>
                <li>Builds community around popular covenants that live forever</li>
              </ul>
              <p><strong className="text-white">How it works:</strong> Enable "Reusable Covenant" below if this lock should accept more than one resolution over time. "Allow Top-ups" stays off on any lock where one key could move KAS that other wallets add. It can be turned on only for a lock that cannot do that. Reuse and top-ups are an application-level convention, not on-chain opcodes: the settings are recorded in your terminal config and tracked by Covex bookkeeping. On each resolution, the payout transaction moves KAS as the redeem script allows, including any creator fee and any amount sent on to a later lock. The Kaspa chain enforces only the per-session redeem script. The multi-session and fee policy is applied by the payout the covenant builder constructs, not by consensus.</p>
              <p><strong className="text-white">Example (two-party escrow):</strong> Two parties send an equal amount of KAS to the lock. A resolution's payout can send the agreed party the locked amount minus the fee that session sets. Any creator fee or later amount is applied by the payout transaction, not baked into an on-chain script. Because the convention is applied off-chain per session, the next pair can reuse the same terminal config without a new deploy.</p>
            </div>
          </div>

          {/* Transparency requirements */}
          <div className="p-4 rounded-xl bg-white/[0.02] border border-white/[0.06]">
            <div className="flex items-center gap-2 mb-3">
              <div className="p-1.5 rounded-lg bg-kaspa-green/15"><Shield size={14} className="text-kaspa-green" /></div>
              <p className="text-sm text-white font-bold">Full Transparency: Required Covenant Information</p>
            </div>
            <div className="space-y-2 text-xs text-gray-300 light:text-slate-600 leading-relaxed">
              <p>A covenant page shows the script Kaspa already holds. Read these before you send KAS:</p>
              <ul className="border-t border-white/10 text-gray-300 light:text-slate-600">
                <li><strong className="text-white">Name</strong>: The name on the indexed covenant</li>
                <li><strong className="text-white">Script</strong>: The redeem script and every witness it requires</li>
                <li><strong className="text-white">Refund</strong>: Whether a timeout path returns the coin to a named key</li>
                <li><strong className="text-white">Wallet</strong>: The wallet signs a hashlock or a single signature</li>
                <li><strong className="text-white">Compile</strong>: A compiled script on Build does not fund</li>
                <li><strong className="text-white">Proof</strong>: Covex does not build a proof</li>
              </ul>
              <p><strong className="text-amber-300">Read the redeem script.</strong> The page does not change the rule Kaspa runs.</p>
            </div>
          </div>

          {/* Best Practices */}
          <div className="p-4 rounded-xl bg-white/[0.02] border border-white/[0.06]">
            <div className="flex items-center gap-2 mb-3">
              <div className="p-1.5 rounded-lg bg-kaspa-green/15"><CheckCircle2 size={14} className="text-kaspa-green" /></div>
              <p className="text-sm text-white font-bold">Best Practices Summary</p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <div className="space-y-1">
                <p className="text-white font-semibold">1. Compile before you fund</p>
                <p className="text-gray-300 light:text-slate-600">Build shows the bytes. A compiled script on that page does not fund.</p>
              </div>
              <div className="space-y-1">
                <p className="text-white font-semibold">2. Write what the script does</p>
                <p className="text-gray-300 light:text-slate-600">The public description names the witnesses and the timeout path.</p>
              </div>
              <div className="space-y-1">
                <p className="text-white font-semibold">3. Keep the refund</p>
                <p className="text-gray-300 light:text-slate-600">A timeout path returns the coin to a named key. Dropping it strands the coin.</p>
              </div>
              <div className="space-y-1">
                <p className="text-white font-semibold">4. Use a route the wallet can sign</p>
                <p className="text-gray-300 light:text-slate-600">The wallet signs a hashlock or a single signature. A general covenant witness stays with the creator.</p>
              </div>
              <div className="space-y-1">
                <p className="text-white font-semibold">5. Read the redeem</p>
                <p className="text-gray-300 light:text-slate-600">Kaspa runs the redeem script, not the sentence on the page.</p>
              </div>
              <div className="space-y-1">
                <p className="text-white font-semibold">6. Write the page in Studio</p>
                <p className="text-gray-300 light:text-slate-600">There is no ready-made page. The code terminal and the block tools edit the page for an indexed covenant.</p>
              </div>
            </div>
          </div>
        </div>
      </details>

      {/* ─── Tier transparency: ALWAYS visible, every tier, all the time. Same component
            and copy as the Pricing page so the message can never drift. Honesty rule:
            building any covenant is free; paid adds only priority placement and the premium
            Explorer placement, never a technical capability. ─── */}
      <TierTransparency paidStatus={paidStatus} />

      {/* ─── Optional priority placement / featured listing (every build feature is already free) ─── */}
      {!hasPaidAccess && connectedAddress && (
        <section className={`${SECTION_BASE} border-amber-500/30 bg-amber-500/[0.03] ring-1 ring-amber-500/20 light:border-amber-300 light:bg-amber-50`}>
          <div className="flex items-center gap-2 text-amber-400 light:text-amber-700 font-semibold text-sm">
            <Shield size={16} /> EXPLORER PLACEMENT (OPTIONAL)
          </div>
          <p className="text-xs text-gray-300 light:text-slate-600 mt-1">Choose a placement tier for this connected wallet. Payment must come from this address.</p>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mt-3">
            {TIERS.map((t) => (
              <button key={t.id} onClick={() => startPaymentForTier(t)} className="p-3 rounded-xl border text-left transition hover:scale-[1.01]" style={{ borderColor: t.accent + '40', background: t.accent + '08' }}>
                <div className="font-bold text-sm" style={{ color: t.accent }}>{t.name}</div>
                <div className="text-[11px] text-gray-300 light:text-slate-600">{t.price} KAS, {t.desc}</div>
              </button>
            ))}
          </div>

          {payingTier && (
            <div className="mt-4 p-4 rounded-xl bg-black/60 border border-amber-500/30 light:bg-white light:border-amber-300">
              <div className="text-sm font-semibold mb-1 light:text-slate-900">Pay exactly {payingTier.price} KAS for {payingTier.name} from {connectedAddress}</div>
              <div className="font-mono text-[10px] break-all text-gray-400 light:text-slate-500 mb-2">{payingTier.treasury}</div>
              <div className="text-xs space-y-1 light:text-slate-700">
                <div>Scan with your Kaspa wallet app on another device, or copy this URI into the connected wallet app. The payment must come from the address above; a different wallet credits that address instead. kaspa: links do not open in normal browsers:</div>
                <div className="font-mono break-all bg-black/40 p-1 rounded text-amber-300 light:bg-slate-50 light:text-amber-700">{payingTier.uri}</div>
                <button onClick={() => copyWithFeedback(payingTier.uri, { label: 'Payment URI copied' })} className="text-[10px] underline light:text-slate-600">Copy URI</button>
              </div>
              <div className="mt-3 flex gap-2">
                <button onClick={checkPaymentNow} disabled={checkingPaid} className="flex-1 py-2 rounded bg-amber-600 text-black text-xs font-bold disabled:opacity-60">
                  {checkingPaid ? 'CHECKING PAYMENT FROM YOUR WALLET...' : 'I SENT THE PAYMENT - REFRESH STATUS'}
                </button>
                <button onClick={cancelPayment} className="px-3 py-2 text-xs border border-white/20 rounded light:border-slate-300 light:text-slate-700">Cancel</button>
              </div>
              <div className="text-[10px] text-gray-400 light:text-slate-500 mt-2">Payment must come from the wallet shown above. It will be auto-detected on-chain. Real KAS on Kaspa.</div>
            </div>
          )}
          {!connectedAddress && <p className="text-xs text-amber-400 light:text-amber-700 mt-2">Connect a wallet to see payment options for this network.</p>}
        </section>
      )}

      {/* Honest pending banner (components/PendingPaymentNotice.jsx): a tier payment
          has been BROADCAST but the tier has not been credited. The component polls
          the STORED payer address on this network, drops itself the instant the tier
          upgrade lands, and switches to a "Payment not credited yet" hint after 75s.
          It is mounted on the Build page too, which is where a payer actually lands. */}
      <PendingPaymentNotice
        network={kaspaNetwork}
        connectedAddress={connectedAddress}
        tierGranted={currentTier !== 'FREE'}
        onTierConfirmed={setPaidStatus}
      />

      {paymentSuccess && (
        <div className="mb-4 p-5 rounded-2xl bg-gradient-to-br from-emerald-500/[0.12] to-[#49EACB]/[0.05] border border-emerald-500/30 shadow-[0_0_34px_-12px_rgba(16,185,129,0.45)] animate-[slide-up_0.4s_cubic-bezier(0.16,1,0.3,1)_both] light:from-emerald-100 light:to-emerald-50 light:border-emerald-300">
          <div className="flex items-start gap-3.5">
            <div className="h-11 w-11 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0 light:bg-emerald-200/60 light:border-emerald-400/60">
              <CheckCircle2 size={22} className="text-emerald-400 light:text-emerald-700" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-base font-bold text-white light:text-slate-900">{paymentSuccess.tier} placement active</span>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-bold tracking-wide light:bg-emerald-200 light:text-emerald-800 light:border-emerald-400/60">PAID</span>
              </div>
              <p className="text-xs text-gray-300 light:text-slate-600 mt-1 leading-relaxed light:text-slate-700">
                Payment broadcast on-chain. Your covenant and its interface now get {paymentSuccess.tier} Explorer placement on Covex. Every build feature (live SilverScript editor, the resolution options and custom UI designer) is and always was free for this wallet on this network.
              </p>
              {/* Only a REAL 64-hex transaction id gets an explorer link. A wallet that
                  broadcast successfully but reported no readable id leaves a synthetic local
                  correlation marker here, and linking that to an explorer is a dead link. */}
              {isRealTxId(paymentSuccess.txid) && (
                <ExplorerLink kind="txid" value={paymentSuccess.txid} network={paymentSuccess.network ?? kaspaNetwork}
                  className="inline-flex items-center gap-1.5 mt-2.5 px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-[11px] font-mono text-emerald-300 hover:text-emerald-200 hover:border-emerald-500/50 transition-colors light:bg-emerald-100 light:text-emerald-800 light:border-emerald-400/60 light:hover:text-emerald-900">
                  <ExternalLink size={12} /> View transaction: {String(paymentSuccess.txid).slice(0, 20)}…
                </ExplorerLink>
              )}
            </div>
          </div>
        </div>
      )}

      <CovenantMakers covenant={covenant} network={kaspaNetwork} />

      {/* Live SilverScript Editor (the visual sandbox with side add-ons) - FREE for everyone. Integrated in the terminal with the other build tools (custom UI for the public look, resolution options) to create the best covenant. Paid tiers buy only priority placement, not this editor. */}
      <section className={`${SECTION_BASE} border-[#49EACB]/20 bg-[#49EACB]/[0.01]`}>
        <div className={SECTION_HEADER}>
          <Code2 size={16} />
          <span>Live SilverScript Editor</span>
          <span className="ml-auto text-[10px] px-2 py-0.5 rounded bg-[#49EACB]/10 text-[#49EACB] border border-[#49EACB]/30">FREE</span>
        </div>
        <p className="text-xs text-gray-300 mb-2 light:text-slate-600">Side add-ons instantly rewrite the live SilverScript so you can sketch your covenant logic. The public appearance designer is in the Custom UI section below. Free for every tier.</p>
        <p className="text-[11px] text-amber-300/90 light:text-amber-700 mb-4 flex items-start gap-1.5">
          <AlertTriangle size={12} className="mt-px shrink-0" aria-hidden="true" />
          <span>Illustrative only. This SilverScript is a readable sketch of your intent; it is not compiled or deployed. Deploys lock funds into one of the fixed on-chain RedeemKinds you select below, and only that selected RedeemKind is enforced on Kaspa.</span>
        </p>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Add-ons (left, organized) */}
          <div className="lg:col-span-5 space-y-4">
            <div className="p-4 rounded-2xl bg-black/40 border border-white/5 light:bg-slate-50 light:border-slate-200">
              <div className="text-[11px] font-semibold text-gray-200 mb-3 flex items-center gap-2 light:text-slate-700">
                 ECONOMICS
              </div>
              <div>
                <div className="flex justify-between text-xs mb-1 text-gray-300 light:text-slate-600"><span>Platform Fee</span><span className="font-mono text-[#49EACB]">{visualConfig.feePercent}%</span></div>
                <input type="range" min="0" max="100" step="0.5" value={visualConfig.feePercent} onChange={e => updateVisual({ feePercent: parseFloat(e.target.value) })} className="w-full" style={{ '--range-pct': `${visualConfig.feePercent}%` }} />
                <div className="text-[10px] text-gray-500 light:text-slate-500 mt-1">Set anything from 0 to 100%. No cap.</div>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-black/40 border border-white/5 light:bg-slate-50 light:border-slate-200">
              <div className="text-[11px] font-semibold text-gray-200 mb-3 flex items-center gap-2 light:text-slate-700">
                 MATCHMAKING
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <div className="text-[10px] text-gray-300 mb-1 light:text-slate-600">Min deposit (KAS)</div>
                  <input type="number" min="0" value={visualConfig.minStake} onChange={e => updateVisual({ minStake: Math.max(0, parseInt(e.target.value) || 0) })} className="w-full bg-black/60 border border-white/10 rounded-xl px-3 py-1.5 text-sm light:bg-white light:border-slate-300 light:text-slate-900" />
                </div>
                <div>
                  <div className="text-[10px] text-gray-300 mb-1 light:text-slate-600">Max deposit (KAS)</div>
                  <input type="number" min="0" value={visualConfig.maxStake || ''} placeholder="no max" onChange={e => updateVisual({ maxStake: e.target.value === '' ? 0 : Math.max(0, parseInt(e.target.value) || 0) })} className="w-full bg-black/60 border border-white/10 rounded-xl px-3 py-1.5 text-sm light:bg-white light:border-slate-300 light:text-slate-900" />
                </div>
                <div>
                  <div className="text-[10px] text-gray-300 mb-1 light:text-slate-600">Timeout (min)</div>
                  <input type="number" value={visualConfig.timeoutMinutes} onChange={e => updateVisual({ timeoutMinutes: parseInt(e.target.value) || 5 })} className="w-full bg-black/60 border border-white/10 rounded-xl px-3 py-1.5 text-sm light:bg-white light:border-slate-300 light:text-slate-900" />
                </div>
              </div>
              <div className="text-[10px] text-gray-500 light:text-slate-500 mt-1.5">Leave Max deposit blank for no maximum. Any amount is allowed.</div>
              <label className="mt-3 flex items-center gap-2 text-xs text-gray-300 cursor-pointer light:text-slate-600">
                <input type="checkbox" checked={visualConfig.refundIfNoMatch} onChange={e => updateVisual({ refundIfNoMatch: e.target.checked })} className="accent-[#49EACB]" /> Auto-refund if no match
              </label>
            </div>
          </div>

          {/* Live Editor (right) */}
          <div className="lg:col-span-7">
            <div className="flex items-center justify-between mb-1.5 px-1">
              <div className="text-[11px] font-semibold text-gray-200 light:text-slate-700">Live SilverScript (updates instantly from add-ons on left)</div>
              <button onClick={() => navigator.clipboard.writeText(liveSilverScript)} className="text-[10px] px-2 py-0.5 rounded bg-white/5 hover:bg-white/10 border border-white/10 light:bg-slate-100 light:hover:bg-slate-200 light:border-slate-300 light:text-slate-700">Copy illustrative spec</button>
            </div>
            <textarea
              value={liveSilverScript}
              onChange={e => setLiveSilverScript(e.target.value)}
              className="w-full h-[280px] font-mono text-[12px] leading-relaxed bg-black/70 border border-white/10 rounded-2xl p-4 focus:border-[#49EACB]/40 outline-none resize-y light:bg-slate-50 light:border-slate-300 light:text-slate-900"
              spellCheck={false}
            />
            <div className="text-[10px] text-gray-500 mt-1.5 px-1 light:text-slate-500">An illustrative sketch of your intent, not the deployed script. The on-chain RedeemKind you pick below is what actually enforces the deploy. Public UI designer for how visitors see it is in the Custom UI section.</div>
          </div>
        </div>
      </section>

      {/* --- Section 0: Outcome Resolution --- */}
      <section className={`${SECTION_BASE} border-kaspa-green/20 bg-kaspa-green/[0.02] ring-1 ring-kaspa-green/10`}>
        <div className={SECTION_HEADER}>
          <div className="p-1.5 rounded-lg bg-kaspa-green/20">
            <Cpu size={16} />
          </div>
          <span className="flex-1">Outcome Resolution</span>
        </div>

        <p className="text-xs text-gray-300 leading-relaxed light:text-slate-600">
          Describe the provider of the off-chain outcome input your covenant uses. <strong className="text-white light:text-slate-900">Visual interfaces for interactive applications should be designed in Covenant Studio and pasted below.</strong> This section records intent and provider metadata. The exact RedeemKind and emitted redeem script determine what the chain enforces.
        </p>

        {/* ── Part B: Oracle / Resolution Options ── */}
        <div className="pt-2 border-t border-white/[0.04] space-y-3">
          <p className={LABEL}>Outcome Provider Options</p>
          <p className="text-[11px] text-gray-200 light:text-slate-700 leading-relaxed">
            Choose how to record the intended outcome provider. Inspect the emitted redeem script to see whether it binds a configured signature, committed secret hashes, or neither.
          </p>

          <div className="space-y-2">
            {[
              {
                id: 'oracle', icon: Shield, title: 'Provider selected during deploy',
                desc: 'Record that this covenant depends on an off-chain outcome input, then select the provider and RedeemKind during deploy. The exact script may bind a configured signature, committed secret hashes, a timeout, or none of those from this metadata. Disclose the provider identity and its relationship to the operator before anyone funds it.',
                tier: 'Off-chain outcome input',
              },
              {
                id: 'custom', icon: Key, title: 'Creator-configured provider key',
                desc: 'Record the x-only public key supplied by the outcome provider. A source directive is metadata; only an emitted redeem script that commits the key makes its signature a spend condition. Publish the provider identity, its relationship to the operator, and a recovery path before funding.',
                tier: 'Key metadata',
              },
            ].map(opt => (
              <button
                key={opt.id}
                onClick={() => setResolutionMode(opt.id)}
                className={`w-full text-left p-4 rounded-xl border transition-all ${
                  resolutionMode === opt.id
                    ? 'border-kaspa-green/50 bg-kaspa-green/[0.06] ring-1 ring-kaspa-green/20'
                    : 'border-white/[0.05] bg-black/20 hover:border-white/[0.10]'
                }`}
              >
                <div className="flex items-start gap-3">
                  <div className={`p-2 rounded-lg shrink-0 ${
                    resolutionMode === opt.id ? 'bg-kaspa-green/15' : 'bg-white/[0.03]'
                  }`}>
                    <opt.icon size={16} className={resolutionMode === opt.id ? 'text-kaspa-green' : 'text-gray-200 light:text-slate-700'} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-0.5">
                      <span className={`text-sm font-bold ${resolutionMode === opt.id ? 'text-kaspa-green' : 'text-white'}`}>
                        {opt.title}
                      </span>
                      <span className="text-[10px] text-gray-200 light:text-slate-700 font-mono">{opt.tier}</span>
                    </div>
                    <p className="text-[11px] text-gray-300 light:text-slate-600 leading-relaxed">{opt.desc}</p>
                  </div>
                  {resolutionMode === opt.id && (
                    <CheckCircle2 size={18} className="text-kaspa-green shrink-0" />
                  )}
                </div>
              </button>
            ))}
          </div>

          {/* Conditional inputs based on resolution mode */}
          {resolutionMode === 'custom' && (
            <div className="ml-4 pl-4 border-l-2 border-amber-500/30 space-y-2">
              <p className="text-[11px] text-amber-300/80">
                Enter the x-only public key supplied by the outcome provider. This records the key in the configuration. After choosing a RedeemKind, inspect the emitted script to confirm whether it actually binds that signature or uses committed hashes instead. Publish the provider&apos;s identity and relationship to the operator, and keep an appropriate timeout recovery path.
              </p>
              <div>
                <p className={LABEL}>Outcome Provider Public Key</p>
                <input
                  type="text"
                  value={customOracleKey}
                  onChange={(e) => setCustomOracleKey(e.target.value)}
                  placeholder="x-only public key (64 hex chars, e.g. a1b2c3...)"
                  className={`${INPUT} font-mono text-xs`}
                />
              </div>
            </div>
          )}
        </div>

        {/* ── Part C: Best Practices ── */}
        <div className="pt-2 border-t border-white/[0.04]">
          <div className="p-5 rounded-xl bg-white/[0.02] border border-white/[0.06] space-y-3">
            <div className="flex items-center gap-2 mb-1">
              <p className="text-xs text-white font-bold uppercase tracking-wider">Best Practices: Outcome Providers &amp; Covenants</p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px] text-gray-300 light:text-slate-600 leading-relaxed">
              <div className="space-y-0.5">
                <p className="text-white font-semibold">What the chain checks, and what it does not</p>
                <p>What the chain checks is the exact RedeemKind and redeem script you deploy: that may include a configured signature, committed hash preimage, payout constraint, or timelock. Provider metadata does not add an on-chain condition. For price feeds, weather, match results, or other off-chain facts, disclose the provider identity, key or committed hashes, and relationship to the operator.</p>
              </div>
              <div className="space-y-0.5">
                <p className="text-white font-semibold">Reusability</p>
                <p>Enable Reusable to accept more than one resolution over time. Allow Top-ups stays off on any lock where one key could move what other wallets add.</p>
              </div>
              <div className="space-y-0.5">
                <p className="text-white font-semibold">Fees</p>
                <p>The platform fee is the percent on the slider. It starts at 2% and can be set from 0 to 100. A payout applies that percent. It is not a Kaspa rule, and it is not capped at 5%.</p>
              </div>
              <div className="space-y-0.5">
                <p className="text-white font-semibold">Common Pitfalls</p>
                <p>Leaving the outcome input ambiguous, recording a provider key that the emitted script does not bind, omitting the provider relationship, or deploying without a usable timeout recovery path. Save the Terminal config and inspect the exact script after deploy.</p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ─── Section A: Covenant Configuration ─── */}
      <section className={SECTION_BASE}>
        <div className="flex items-center gap-3 pb-2 border-b border-white/10 mb-2">
          <CovexMark size={34} />
          <div>
            <div className="text-sm font-extrabold text-white tracking-tight">Covex Terminal</div>
            <div className="text-[11px] text-kaspa-green font-mono">Covenant configuration on the Kaspa BlockDAG</div>
          </div>
        </div>
        <div className={SECTION_HEADER}>
          <Settings size={16} />
          Covenant Configuration
        </div>

        <div className="space-y-4">
          {/* Name */}
          <div className="space-y-1.5">
            <p className={LABEL}>Covenant Name</p>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Milestone Escrow"
              className={INPUT}
            />
          </div>

          {/* Description */}
          <div className="space-y-1.5">
            <p className={LABEL}>Public Description</p>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe what this covenant does, rules, and outcomes..."
              className={TEXTAREA}
            />
          </div>

          {/* Fee Slider - full 0 to 100% range, no cap */}
          <SliderField
            label="Platform Fee"
            value={feePercent}
            min={0}
            max={100}
            step={0.1}
            onChange={setFeePercent}
          />

          {/* Reserve return % slider - full 0 to 100% range, no cap */}
          <SliderField
            label="% Returned to the Covenant Reserve"
            value={potReturnPercent}
            min={0}
            max={100}
            step={0.5}
            onChange={setPotReturnPercent}
          />
          <p className="text-[10px] text-gray-400 light:text-slate-500 -mt-4 ml-1">Percent of the pool a payout can return to the covenant for a later session. 0% leaves the deposit with the winner after the platform fee. The slider starts at 2%.</p>

          {/* Reusable Toggle */}
          <Toggle
            label="Reusable Covenant"
            desc="Allow multiple participants to reuse this covenant. Fee stays in the pool."
            enabled={reusable}
            onChange={setReusable}
          />

          {/* Allow Top-ups */}
          <Toggle
            label="Allow Top-ups"
            desc={topupsOk ? 'Other wallets can add KAS to this covenant after creation.' : TOPUPS_CLOSED_REASON}
            enabled={allowTopups && topupsOk}
            onChange={setAllowTopups}
            disabled={!topupsOk}
          />

          {/* Info Box */}
          <div className="flex items-start gap-3 p-4 rounded-xl bg-kaspa-green/[0.03] border border-kaspa-green/20">
            <div>
              <p className="text-xs text-kaspa-green font-semibold">Fee on this session</p>
              <p className="text-[11px] text-gray-300 light:text-slate-600 leading-relaxed mt-1">
                Platform fee is {feePercent}%. Reserve return is {potReturnPercent}%. A payout applies those percents. They are not a fixed rate, and this sketch does not replace the redeem script Kaspa holds.
              </p>
            </div>
          </div>
        </div>
      </section>


        {/* Visual editor blended into the paid terminal workspace - no separate standalone section. */}
      {/* closing cleaned */}

      {/* ─── Section B: Custom UI Integration ─── */}
      <section className={SECTION_BASE}>
        <div className={SECTION_HEADER}>
          <Code2 size={16} />
          Custom UI Integration
        </div>

        <div className="space-y-4">
          {/* Open Studio Button - prominent */}
          <button
            onClick={handleOpenStudio}
            className="w-full flex items-center justify-between gap-4 py-5 px-6 rounded-xl
              bg-gradient-to-r from-[#49EACB]/10 via-[#49EACB]/[0.06] to-[#49EACB]/[0.02]
              border-2 border-dashed border-kaspa-green/30
              text-kaspa-green font-semibold text-sm
              hover:border-kaspa-green/50 hover:bg-[#49EACB]/[0.10]
              hover:shadow-[0_0_30px_rgba(73,234,203,0.2)]
              active:scale-[0.98] transition-all group"
          >
            <div className="flex items-center gap-4">
              <div className="p-2.5 rounded-xl bg-kaspa-green/20 group-hover:bg-kaspa-green/30 transition-colors">
                <Palette size={22} className="text-kaspa-green" />
              </div>
              <div className="text-left">
                <div className="text-sm font-bold text-white">Design Visual UI in Covenant Studio</div>
                <div className="text-[11px] text-gray-300 light:text-slate-600 mt-0.5">
                  Create game boards, card tables, animations, and rich interfaces. Export and paste below.
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-[10px] text-kaspa-green/60 font-mono px-2 py-0.5 rounded-md bg-kaspa-green/10 border border-kaspa-green/20 group-hover:text-kaspa-green/80">
                {covenantId ? 'Open Studio' : 'Deploy first'}
              </span>
              <ExternalLink size={16} className="text-kaspa-green group-hover:translate-x-0.5 transition-transform" />
            </div>
          </button>

          {/* Paste Area */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <p className={LABEL}>Custom UI Code (HTML / JS / CSS)</p>
              <span className="text-[10px] text-gray-200 light:text-slate-700 font-mono">
                Paste from Covenant Studio
              </span>
            </div>
            <div className="relative">
              <textarea
                rows={8}
                value={customUICode}
                onChange={(e) => setCustomUICode(e.target.value)}
                placeholder={`<!-- Paste your generated UI code here -->\n<div class="covex-custom">\n  <!-- Covenant Studio output -->\n</div>`}
                className={`${TEXTAREA} font-mono text-xs leading-relaxed`}
                spellCheck={false}
              />
              {customUICode && (
                <div className="absolute top-2 right-2 flex items-center gap-1">
                  <span className="text-[10px] text-gray-200 light:text-slate-700 font-mono">
                    {customUICode.split('\n').length} lines
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Preview Toggle + Apply */}
          <div className="flex items-center gap-3">
            <button
              onClick={() => setShowPreview(!showPreview)}
              disabled={!customUICode}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-xl border text-xs font-semibold transition-all ${
                !customUICode
                  ? 'opacity-30 cursor-not-allowed border-white/[0.04] bg-black/20 text-gray-200 light:text-slate-700'
                  : showPreview
                  ? 'border-kaspa-green/30 bg-kaspa-green/[0.04] text-kaspa-green'
                  : 'border-white/10 bg-black/20 text-gray-200 light:text-slate-700 hover:text-white hover:border-white/20'
              }`}
            >
              {showPreview ? <EyeOff size={14} /> : <Eye size={14} />}
              {showPreview ? 'Hide Preview' : 'Preview UI'}
            </button>

            <Button
              onClick={handleApplyCustomUI}
              disabled={!customUICode}
              size="sm"
              className="px-5"
            >
              <Upload size={14} />
              Apply & Save Custom UI
            </Button>
          </div>

          {/* Live Preview */}
          {showPreview && customUICode && (
            <div className="rounded-xl border border-kaspa-green/20 bg-black/50 overflow-hidden">
              <div className="flex items-center gap-2 px-4 py-2 bg-black/40 border-b border-white/5">
                <span className="text-[10px] text-gray-200 light:text-slate-700 font-mono ml-2">Preview</span>
              </div>
              <div className="p-4">
                <iframe
                  key={creatorDocumentKey(customUICode)}
                  src={CREATOR_FRAME_SRC}
                  onLoad={(event) => sendCreatorDocument(event.currentTarget, customUICode)}
                  title="Custom UI Preview"
                  className="w-full min-h-[300px] rounded-lg bg-white/[0.02] border border-white/5"
                  sandbox="allow-scripts"
                />
              </div>
            </div>
          )}
        </div>
      </section>

      {/* ─── Section C: Outcome Resolution ─── */}
      <section className={SECTION_BASE}>
        <div className={SECTION_HEADER}>
          <Gavel size={16} />
          Outcome Resolution
        </div>

        <p className="text-xs text-gray-300 light:text-slate-600 leading-relaxed">
          Choose how the covenant outcome is determined and enforced. This sets the outcome
          part of the SilverScript spec below.
        </p>

        <div className="space-y-3">
          {/* Provider selected during deploy */}
          <ResolutionCard
            icon={Shield}
            title="Provider selected during deploy"
            desc="Record that this covenant depends on an off-chain outcome input. The RedeemKind selected during deploy decides whether the emitted script binds a configured signature, committed secret hashes, a timeout, or none of those from this metadata. Disclose the provider identity and relationship to the operator before funding."
            selected={resolutionMode === 'oracle'}
            onClick={() => setResolutionMode('oracle')}
            accent="kaspa-green"
          />

          {/* Creator-configured provider key */}
          <ResolutionCard
            icon={Cpu}
            title="Creator-configured provider key"
            desc="Record the x-only public key supplied by the outcome provider. Only the exact emitted redeem script establishes whether that key, committed secret hashes, or another condition controls release. Publish the provider identity, relationship to the operator, and recovery path before funding."
            selected={resolutionMode === 'custom'}
            onClick={() => setResolutionMode('custom')}
            accent="kaspa-gold"
          />

          {resolutionMode === 'custom' && (
            <div className="ml-14 space-y-1.5">
              <p className={LABEL}>Outcome Provider Public Key</p>
              <input
                type="text"
                value={customOracleKey}
                onChange={(e) => setCustomOracleKey(e.target.value)}
                placeholder="x-only public key (64 hex chars)"
                className={`${INPUT} font-mono text-xs`}
              />
            </div>
          )}

        </div>
      </section>

      {/* ─── Covenant Studio Integration ─── */}
      <section className={SECTION_BASE}>
        <div className={SECTION_HEADER}>
          <Palette size={16} />
          Design in Covenant Studio
        </div>

        <p className="text-xs text-gray-300 light:text-slate-600 leading-relaxed">
          Send your current resolution, fees, and payout model to <strong>Covenant Studio</strong> to design the public page.
          Changes made in Studio can be sent back here.
        </p>

        {studioConfig && (
          <div className="my-3">
            {/* The party-count prop is deliberately not passed: the simulator clamps an
                absent value to the same 2, so writing it here restated a default. */}
            <ResolutionSimulator
              config={studioConfig}
              feePercent={feePercent}
              potReturnPercent={potReturnPercent}
              minStake={visualConfig.minStake}
              maxStake={visualConfig.maxStake}
            />
          </div>
        )}

        <Button
          onClick={async () => {
            if (!covenantId) {
              toast.info('Deploy this covenant first - the visual Studio opens for a live covenant.');
              return;
            }
            // THE HANDOFF HAS TO GO THROUGH THE SERVER, because that is the only place the
            // Studio reads from. This used to call updateStudioConfig(), writing name,
            // description and the resolution block into a local shared-config store that
            // CovenantStudio has never once read: it loads everything from
            // GET /api/covenants/:id. So the Terminal state a creator had just entered was
            // silently dropped on the way across, and the Studio opened showing the old
            // values. Save first, then navigate, so what the Studio loads is what the
            // Terminal is showing. If the save fails the creator is told and stays put,
            // rather than landing in a Studio that quietly disagrees with the page behind it.
            const ok = await handleSave();
            if (ok === false) {
              toast.error('Could not save the Terminal settings, so the Studio was not opened. Try Save All Changes first.');
              return;
            }
            navigate(`/covenant/${covenantId}/studio`);
          }}
          className="w-full mt-2 h-11"
        >
          <ExternalLink size={16} />
          Open in Covenant Studio
        </Button>

        <p className="text-[10px] text-gray-500 light:text-slate-500 mt-2 text-center">
          The visual Studio designs the public page of a deployed covenant.
        </p>

        <button
          onClick={() => navigate('/advanced')}
          className="mt-3 w-full py-2 text-sm rounded-xl border border-[#A855F7]/40 text-[#A855F7] hover:bg-[#A855F7]/10 transition"
        >
          Open the script step
        </button>

      </section>

      {/* ─── Section D: Generated SilverScript ─── */}
      <section className={SECTION_BASE}>
        <div className={SECTION_HEADER}>
          <Play size={16} />
          SilverScript spec
        </div>

        <p className="text-xs text-gray-300 light:text-slate-600 leading-relaxed">
          Show a complete SilverScript spec
          for your current configuration. This is an illustrative spec (not the deployed script). Deploys lock funds into the fixed on-chain RedeemKind you selected, and only that RedeemKind is enforced on Kaspa.
        </p>

        <Button
          onClick={generateSilverScript}
          className="w-full h-11 uppercase tracking-wider"
        >
          <Play size={16} />
          Show SilverScript
        </Button>

        {generatedScript && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <p className={LABEL}>Output</p>
              <button
                onClick={handleCopyScript}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                  copied
                    ? 'bg-emerald-500/10 border border-emerald-500/30 text-emerald-400'
                    : 'bg-white/[0.04] border border-white/10 text-gray-200 light:text-slate-700 hover:text-white hover:border-white/20'
                }`}
              >
                {copied ? <Check size={13} /> : <Clipboard size={13} />}
                {copied ? 'Copied!' : 'Copy to Clipboard'}
              </button>
            </div>
            <div className="rounded-xl border border-kaspa-green/20 bg-black/50 overflow-hidden">
              <div className="flex items-center gap-2 px-4 py-2 bg-black/40 border-b border-white/5">
                <span className="text-[10px] text-gray-200 light:text-slate-700 font-mono ml-2">
                  {generatedScript.match(/Covenant (\w+)/)?.[1] || 'Covenant'}.silver
                </span>
              </div>
              <pre className="p-5 text-xs font-mono text-gray-300 light:text-slate-600 leading-relaxed overflow-x-auto whitespace-pre">
                <code>{generatedScript}</code>
              </pre>
            </div>
          </div>
        )}
      </section>

      {/* ─── Section E: Action Bar ─── */}
      <section className="sticky bottom-0 z-30 bg-[#0A0A0D]/95 backdrop-blur-xl border border-white/[0.06] rounded-2xl p-4 flex items-center justify-between shadow-[0_-4px_20px_rgba(0,0,0,0.5)]">
        <div className="flex items-center gap-4">
          {/* Status Indicator */}
          {saveStatus === 'saved' && (
            <div className="flex items-center gap-2 text-emerald-400 text-sm">
              <CheckCircle2 size={16} />
              <span className="font-medium">All changes saved</span>
            </div>
          )}
          {saveStatus === 'saving' && (
            <div className="flex items-center gap-2 text-kaspa-green text-sm">
              <div className="w-4 h-4 border-2 border-kaspa-green border-t-transparent rounded-full animate-spin" />
              <span className="font-medium">Saving...</span>
            </div>
          )}
          {saveStatus === 'error' && (
            <div className="flex items-center gap-2 text-red-400 text-sm">
              <AlertTriangle size={16} />
              <span className="font-medium">Error saving. Try again.</span>
            </div>
          )}
          {saveStatus === 'idle' && (
            <div className="flex items-center gap-2 text-gray-200 light:text-slate-700 text-sm">
              
              <span className="font-mono text-xs uppercase tracking-wider">Ready</span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-3">
          <Button
            onClick={handleSave}
            disabled={saveStatus === 'saving'}
            className="px-8 h-11 uppercase tracking-wider"
          >
            <Save size={16} />
            {saveStatus === 'saving' ? 'Saving...' : 'Save All Changes'}
          </Button>
        </div>
      </section>
    </div>
  );
}
