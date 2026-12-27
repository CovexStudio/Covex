import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import './walletMenuPortal.css';
import { explorerAddressUrl } from '../lib/explorer';
import { registerDrawerOpener, walletBalanceText, narrowBalanceText, mobileEventUrl } from '../lib/walletButtonHelpers.js';
import { Link } from 'react-router-dom';
import { useWallet, NETWORK_LABELS, walletCovenantBadge, walletsForDevice, IN_BROWSER_KEY_EVIDENCE } from './WalletContext';
import { isAccepted } from '../lib/legalGate';
import { Wallet, QrCode, AlertTriangle, ExternalLink, RefreshCw, X, Loader2, KeyRound, ShieldCheck, ChevronDown, Copy, Check, LayoutDashboard, Coins, LogOut, Repeat } from '../lib/icons.js';
import { useDialog } from '../lib/useDialog.js';
import HeaderTierMark from './HeaderTierMark';
import { CovexMark } from './CovexLogo';
import { hostedWalletUsesFullTab } from '../wallet/hosted/hostedProvider.js';
import '../styles/walletConnectCalm.css';
import '../styles/walletClose.css';

// Wrong-network warning for the account panel: shown when the connected wallet reports a
// network that differs from the app's active network (sendPayment blocks the send until they
// match). Exported so the honest copy is unit-testable without a DOM.
export function NetworkMismatchNotice({ mismatch }) {
  if (!mismatch) return null;
  const label = (n) => NETWORK_LABELS[n] || n;
  return (
    <div role="alert" className="mx-3 mt-3 p-2.5 rounded-xl bg-amber-500/[0.08] light:bg-amber-50 border border-amber-500/30 light:border-amber-300 flex items-start gap-2">
      <AlertTriangle size={13} className="text-amber-400 shrink-0 mt-0.5" />
      <p className="text-[11px] text-amber-300 light:text-amber-700 leading-snug">
        Wrong network: your wallet is on <strong>{label(mismatch.wallet)}</strong> but Covex is on{' '}
        <strong>{label(mismatch.app)}</strong>. Sending is blocked until they match - switch the
        network in your wallet or in the Covex nav.
      </p>
    </div>
  );
}

// ── The in-browser key, as a first-class row in the mobile wallet list ───────
// A phone visitor used to be shown one wallet (payments only, badged "cannot sign covenants")
// and a paragraph pointing at a laptop. The in-browser key signer works on a phone, so the
// honest list has to contain it, badged for what it really does, ranked ABOVE the wallets
// that cannot sign here. Anything less made the list say "nothing on this device signs",
// which was false.
//
// Its chip reads "Signs covenants here", and it is the ONE covenant-signing claim in this drawer
// that needs no hedge: Covex owns both sides of it. It signs with BIP340 Schnorr in this tab and
// verifies the result itself, so there is no third-party build whose behaviour has to be taken on
// documentation. Every extension chip is qualified for exactly that reason (see the evidence
// table in WalletContext); this one is not. What differs from an extension is CUSTODY, not
// capability, so the custody difference is what the row and the panel behind it lead with.
// The sentences come from IN_BROWSER_KEY_EVIDENCE, the same table the section below reads.
// The panel it opens is lazy (LazyInBrowserKeyPanel above). Exported, like
// NetworkMismatchNotice and CovenantSignerExplainer, so the claim it puts on screen is
// unit-testable without a DOM: this row is the one place the app tells a phone visitor that
// something here can sign, and that sentence has to be pinned.
export function InBrowserKeyRow({ expanded, onToggle }) {
  return (
    <button
      onClick={onToggle}
      aria-expanded={expanded}
      className="wallet-choice wallet-choice--local"
    >
      <span className="wallet-choice-icon">
        <KeyRound size={17} className="text-[#49EACB]" />
      </span>
      <span className="flex-1 min-w-0">
        <span className="wallet-choice-title">In-browser key</span>
        <span
          title={`Signs locally with BIP340 Schnorr using a key you generate or import. Works in this browser without an extension. Availability depends on browser storage and pop-up policies. ${IN_BROWSER_KEY_EVIDENCE.cannot}`}
          className="wallet-choice-meta"
        >
          Temporary key, erased on reload or close. Signs covenants here without an extension.
        </span>
      </span>
      <ChevronDown size={17} className={`wallet-choice-chevron ${expanded ? 'is-open' : ''}`} aria-hidden="true" />
    </button>
  );
}

// ── "What each wallet can do" ────────────────────────────────────────────────────────────────
//
// WHY THIS SECTION IS A SPECIFICATION AND NOT A RECOMMENDATION. It used to be headed "Best
// wallets for signing covenants" and it listed only the wallets that could sign, with one of two
// canned sentences under each. So the drawer answered "which is best" while the question a user
// actually arrives with, and the one the owner asked after a KasWare deploy failed, is "what will
// this one do, and what will it not". A list that silently omits the wallets that cannot sign
// also puts the burden of noticing an absence on the reader.
//
// Now EVERY wallet on the device gets a row, each with what it CAN do and what it CANNOT, and
// both sentences come from the evidence table in WalletContext - the same call that produces the
// chip beside the wallet's name. There is deliberately no second list of wallet names in this
// file: a hand-maintained copy is exactly what drifts out of agreement with the badge above it,
// and a drifted claim on this surface reads as a promise.
//
// The tier ordering below is by what is PROVEN, not by preference: what Covex signs itself, then
// wallets that publish the method it drives, then wallets where it can only look and see.
// Hoisted to module scope so it never remounts on parent re-render, and exported (like
// NetworkMismatchNotice) so the claims it makes are unit-testable without a DOM.
const CAPABILITY_TIER_ORDER = { 'in-browser': 0, documented: 1, probed: 2, network: 3, none: 4, unavailable: 5 };

export function CovenantSignerExplainer({ wallets, network }) {
  const rows = (wallets || [])
    .map((w) => ({ id: w.id, name: w.name, wallet: w, badge: walletCovenantBadge(w.id, network) }))
    .sort((a, b) => (CAPABILITY_TIER_ORDER[a.badge.tier] ?? 9) - (CAPABILITY_TIER_ORDER[b.badge.tier] ?? 9));
  if (rows.length === 0) return null;
  const anySigner = rows.some((r) => r.badge.canSign);

  return (
    <div className="mt-5 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] p-4">
      <div className="flex items-center gap-2 mb-2">
        <ShieldCheck size={14} className="text-emerald-300 shrink-0" />
        <span className="text-xs font-bold uppercase tracking-wider text-emerald-300">What each wallet can do</span>
      </div>
      <p className="text-[12px] text-gray-300 light:text-slate-600 leading-relaxed">
        Any Kaspa wallet can hold and send KAS. A covenant needs more: the wallet has to sign one
        chosen input, with the exact digest the covenant script demands. Here is what each one on
        this device does on {NETWORK_LABELS[network] || 'Kaspa'}, and what it does not.
      </p>
      <ul className="mt-3 space-y-2.5">
        {/* The in-browser key first, because on a phone it is the only entry here that signs. */}
        <li className="flex items-start gap-2">
          <ShieldCheck size={12} className="text-emerald-300 shrink-0 mt-[3px]" />
          <div className="min-w-0">
            <span className="block text-[12px] font-semibold text-white light:text-slate-900">
              {IN_BROWSER_KEY_EVIDENCE.name}{' '}
              <span className="font-normal text-[10px] uppercase tracking-wider text-emerald-300">Signs covenants here</span>
            </span>
            <span className="block text-[11px] text-gray-300 light:text-slate-600 leading-snug">{IN_BROWSER_KEY_EVIDENCE.can}</span>
            <span className="block text-[11px] text-gray-500 light:text-slate-500 leading-snug mt-0.5">
              <span className="text-gray-400 light:text-slate-600 font-semibold">Cannot: </span>
              {IN_BROWSER_KEY_EVIDENCE.cannot}
            </span>
          </div>
        </li>
        {rows.map(({ id, name, badge }) => (
          <li key={id} className="flex items-start gap-2">
            <ShieldCheck size={12} className={`${badge.canSign ? 'text-emerald-300' : 'text-gray-600'} shrink-0 mt-[3px]`} />
            <div className="min-w-0">
              <span className="block text-[12px] font-semibold text-white light:text-slate-900">
                {name}{' '}
                <span className={`font-normal text-[10px] uppercase tracking-wider ${badge.canSign ? 'text-emerald-300' : 'text-gray-500'}`}>{badge.label}</span>
              </span>
              <span className="block text-[11px] text-gray-300 light:text-slate-600 leading-snug">{badge.can}</span>
              <span className="block text-[11px] text-gray-500 light:text-slate-500 leading-snug mt-0.5">
                <span className="text-gray-400 light:text-slate-600 font-semibold">Cannot: </span>
                {badge.cannot}
              </span>
            </div>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-[10px] text-gray-500 leading-relaxed">
        {anySigner
          ? 'Covex rebuilds every covenant transaction in your own browser and refuses to submit a signature that does not verify against it, so a wallet that signs the wrong thing is stopped rather than trusted. That is why an extension chip above says what is documented rather than what is guaranteed.'
          : 'No wallet on this device signs covenants. That is a limit of the wallets, not of this page: the in-browser key above signs both deploy and redeem right here.'}
      </p>
    </div>
  );
}


// on a phone, say plainly what works and give the event link for a
// computer, instead of a dead end. Covex Wallet opens as a tab and closes itself after you approve,
// which brings you back to this event.
function EventLinkHelp() {
  const [done, setDone] = useState('');
  const url = typeof window !== 'undefined' ? mobileEventUrl(window.location) : '';
  const copy = async () => { try { await navigator.clipboard.writeText(url); setDone('Link copied'); } catch { setDone('Copy failed. Try sharing again.'); } };
  const share = async () => { try { await navigator.share({ url, title: document.title }); } catch { /* cancelled */ } };
  return (
    <div className="wallet-connect-notice" style={{ marginBottom: 12 }}>
      <p className="text-xs text-gray-300 light:text-slate-600">Covex Wallet opens in a new tab. After you approve, that tab closes and you are back here. Browser extension wallets cannot connect from a phone yet. To use one, open Covex on a computer.</p>
      {url && <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" onClick={copy} className="inline-flex min-h-11 items-center rounded-xl border border-white/15 px-3 text-xs text-white light:text-slate-900">{done || 'Copy event link'}</button>
        {typeof navigator !== 'undefined' && typeof navigator.share === 'function' ? <button type="button" onClick={share} className="inline-flex min-h-11 items-center rounded-xl border border-white/15 px-3 text-xs text-white light:text-slate-900">Share event link</button> : null}
      </div>}
    </div>
  );
}

// Keep the amount and account identity visible without handing a receive
// address to a remote QR encoder. This component remounts on wallet changes.
function ReceiveAddress({ address }) {
  const [expanded, setExpanded] = useState(false);
  const [Code, setCode] = useState(null);
  const [failed, setFailed] = useState(false);
  const toggle = () => {
    setExpanded(!expanded);
    if (!expanded && !Code) {
      setFailed(false);
      import('qrcode.react')
        .then(({ QRCodeSVG }) => setCode(() => QRCodeSVG))
        .catch(() => setFailed(true));
    }
  };
  return <>
    <button type="button" className="wallet-receive" onClick={toggle}
      aria-label="Receive KAS" aria-expanded={expanded} aria-controls="wallet-receive-code">
      <QrCode size={16} aria-hidden="true" />
      {expanded ? 'Hide QR' : 'Receive'}
    </button>
    <div id="wallet-receive-code" hidden={!expanded}>
      {expanded && (failed
        ? <p role="status">QR unavailable. Copy the full address below.</p>
        : <>
          {Code ? <Code value={address} size={168} marginSize={4} level="M"
            role="img" aria-label="Receive KAS on mainnet" />
            : <span className="wallet-qr-loading" role="status">Preparing QR</span>}
          <p>Kaspa mainnet</p>
        </>)}
    </div>
  </>;
}

function AccountAddress({ address }) {
  const [result, setResult] = useState('');
  const input = useRef(null);
  useLayoutEffect(() => {
    const field=input.current;
    const size=()=>{
      field.style.height='auto';
      field.style.height=field.scrollHeight+'px';
    };
    size();
    const observer=new ResizeObserver(size);
    observer.observe(field.parentElement.parentElement);
    return ()=>observer.disconnect();
  },[address]);
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(''), 3500);
    return () => clearTimeout(timer);
  }, [result]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setResult('Address copied');
    } catch {
      input.current?.focus();
      input.current?.select();
      setResult('Copy the selected address manually.');
    }
  }
  const copied = result === 'Address copied';
  return <>
    <div className="wallet-menu-address">
      <textarea className="wallet-full-address" ref={input} aria-label="Full wallet address"
        readOnly dir="ltr" rows={1} value={address} spellCheck={false}
        onClick={e=>{if(e.currentTarget.selectionStart===e.currentTarget.selectionEnd)e.currentTarget.select();}} />
      <button type="button" className="wallet-copy" aria-label="Copy address" title="Copy address" onClick={copy}>
        {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
      </button>
      <span role="status" className={copied || !result ? 'sr-only' : undefined}>{result}</span>
    </div>
  </>;
}

export default function WalletButton({ fullLabel = false, prominent = false } = {}) {
  const { address, balance, balanceDetails, balanceLoading, activeWalletId, walletMeta, connecting, error, clearError, wallets, connect, disconnect, refreshBalance, appNetwork, networkMismatch, prepareWalletWindow } = useWallet();
  // Recompute the roster on this component's late-injection detection ticks. The context's
  // wallet array does not change merely because an extension injects window.covex/kasware.
  const currentWallets = walletsForDevice();
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [panel, setPanel] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [reconnectId, setReconnectId] = useState(null);
  const [pendingId, setPendingId] = useState(null);
  const [disconnecting, setDisconnecting] = useState(false);

  // ── ?connect=<walletId>: land with the connect drawer already open ────────────────────────
  // The deep link wallet.covex.studio sends people through. Someone who unlocked their wallet
  // THERE reasonably expects the site to know about it - but the two are separate origins by
  // design (the site can never reach the wallet's keys), so a connection must start here. The
  // wallet page explains that and links to this URL; opening the drawer is the most this side
  // may do, because the popup itself needs a real user gesture - auto-clicking the row would be
  // popup-blocked, so the one remaining click is the user's, and it is also the browser's
  // permission to open the wallet window. The param is consumed and removed so a refresh or a
  // shared link does not re-open the drawer forever.
  useEffect(() => {
    if (typeof window === 'undefined' || !new URLSearchParams(window.location.search).get('connect')) return;
    // A landing link may open the picker once, never initiate a connection.
    // Recheck the URL at dispatch to ignore unmounted or duplicate headers.
    const landing = window.location.href;
    const timer = setTimeout(() => {
      if (window.location.href !== landing) return;
      const params = new URLSearchParams(window.location.search);
      params.delete('connect');
      const qs = params.toString();
      window.history.replaceState(window.history.state, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash);
      clearError();
      setLeaving(false);
      setOpen(true);
    }, 0);
    return () => clearTimeout(timer);
  }, [clearError]);
  const [, bumpDetect] = useState(0); // forces re-detect re-render for late-injecting extensions
  const panelRef = useRef(null);
  // The account menu renders in a portal on <body>, placed from the address button. Inside a
  // header with a backdrop filter, position fixed is measured from that header, and a page
  // layer such as the Studio shell (z-index 46) can paint over it. On <body> it is always on top.
  const popRef = useRef(null);
  const [popBox, setPopBox] = useState(null);
  useLayoutEffect(() => {
    if (!panel) return undefined;
    const place = (event) => {
      if (event?.target === popRef.current) return;
      const btn = accountBtnRef.current;
      if (!btn || typeof window === 'undefined') return;
      // A breakpoint can replace the desktop trigger with the mobile one.
      if (!btn.getClientRects().length) { setPanel(false); return; }
      const r = btn.getBoundingClientRect();
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft || 0;
      const top = viewport?.offsetTop || 0;
      const width = viewport?.width || document.documentElement.clientWidth;
      const height = viewport?.height || window.innerHeight;
      if (r.bottom < top || r.top > top + height) { setPanel(false); return; }
      // The portal is fixed to the layout viewport. Clamp the card to the visible
      // rectangle when a user zooms, rotates or reveals the on-screen keyboard.
      const y = Math.max(top, r.bottom) + 6;
      setPopBox({
        top: y,
        '--wallet-anchor': r.right + 'px',
        '--wallet-left': left + 'px',
        '--wallet-width': width + 'px',
        '--wallet-space': Math.max(0, top + height - y) + 'px',
      });
    };
    place();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    if (accountBtnRef.current) observer?.observe(accountBtnRef.current);
    const viewport = window.visualViewport;
    viewport?.addEventListener('resize', place);
    viewport?.addEventListener('scroll', place);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      observer?.disconnect();
      viewport?.removeEventListener('resize', place);
      viewport?.removeEventListener('scroll', place);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [panel]);
  // Track the trigger that opened the account panel / drawer so we can restore focus on close
  // (a11y: a closing dialog should never drop focus to <body>). The connect button is a stable
  // node so we keep one ref for it; the address pill uses the same pattern.
  const connectBtnRef = useRef(null);
  const accountBtnRef = useRef(null);
  const quickConnectRef = useRef(null);


  // Cross-component open signal: DevWalletModal (and others) dispatch
  // 'covex:open-wallet-drawer' to ask the connect drawer to open. WalletButton
  // owns the drawer state, so it listens here and opens it.
  // Only ONE mounted WalletButton answers: the header renders a
  // desktop and a mobile button and some pages add their own, and two open drawers each made the
  // other inert, so neither could be clicked. The visible button wins, else the newest one.
  useEffect(() => {
    const entry = {
      open: () => { if (quickConnectRef.current) quickConnectRef.current(); else { setLeaving(false); setOpen(true); } },
      visible: () => {
        const el = connectBtnRef.current || accountBtnRef.current;
        return !!(el && el.isConnected && el.getClientRects().length > 0);
      },
    };
    return registerDrawerOpener(entry);
  }, []);

  // Drawer dismiss: play the slide-out, then unmount on animationend. prefers-reduced-motion
  // skips the keyframes (covex-drawer-out becomes a no-op) so we still need the safety timeout.
  // Stable identity so effects can list it honestly; setting `leaving` to true when it
  // already is true is a same-value no-op (React bails out), so the old early-return
  // guard is preserved implicitly.
  const closeDrawer = useCallback(() => {
    setLeaving(true);
  }, [setLeaving]);
  const closeDrawerFromDialog = useCallback(() => {
    const activeDialog = typeof document !== 'undefined' && document.activeElement instanceof Element
      ? document.activeElement.closest('[role="dialog"]')
      : null;
    if (activeDialog && activeDialog.id !== 'wallet-connect-dialog') return;
    closeDrawer();
  }, [closeDrawer]);
  const drawerRef = useDialog({ open, onClose: closeDrawerFromDialog });
  useEffect(() => {
    if (!leaving) return undefined;
    const prefersReduced = typeof window !== 'undefined' && window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Belt-and-suspenders timeout in case animationend is missed (tab backgrounded, etc).
    // Under reduced motion the slide-out keyframes are a no-op, so close on the next tick.
    const t = setTimeout(() => { setOpen(false); setLeaving(false); }, prefersReduced ? 0 : 260);
    return () => clearTimeout(t);
  }, [leaving]);

  // The account card is a non-modal disclosure. Enter it immediately, leave
  // outside clicks alone and return to the opener on Escape or a keyboard exit.
  const positioned = !!panel && !!popBox;
  useLayoutEffect(() => {
    if (!positioned) return;
    const root = popRef.current;
    const trigger = accountBtnRef.current;
    if (!root || !trigger) return;
    const outside = e => {
      if (!root.contains(e.target) && !panelRef.current?.contains(e.target)) setPanel(false);
    };
    const close = e => {
      if (e.key === 'Tab') {
        const items = root.querySelectorAll('button:not(:disabled), a[href], input');
        const edge = e.shiftKey ? items[0] : items[items.length - 1];
        if (document.activeElement !== edge) return;
      } else if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setPanel(false);
      trigger.focus({ preventScroll: true });
    };
    root.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', close, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', close, true);
    };
  }, [positioned]);
  // Never reuse a previous account's open controls after a provider change.
  if (panel && (panel.address !== address || panel.id !== activeWalletId)) setPanel(false);

  // Close the connect drawer the moment a wallet actually connects (covers the deep-link return
  // case: the in-app browser injects a provider, auto-connect fires, address appears). Applied
  // as a render-time adjustment: setting `leaving` true makes this condition false, so it
  // settles in one extra render pass and the slide-out starts on the same paint.
  if (address && open && !leaving) setLeaving(true);

  // A modal drawer owns focus and prevents the document behind it from scrolling or receiving
  // pointer and assistive-technology focus. useDialog handles focus entry, Escape, Tab cycling,
  // and focus restoration; this effect owns the page-level inert and scroll state.
  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;
    const body = document.body;
    const root = document.documentElement;
    const previousOverflow = body.style.overflow;
    const previousRootOverflow = root.style.overflow;
    const portalRoot = drawerRef.current?.parentElement;
    const siblings = [...body.children]
      .filter((element) => element !== portalRoot && !element.classList?.contains('wallet-connect-root'))
      .map((element) => ({
        element,
        inert: element.inert,
        ariaHidden: element.getAttribute('aria-hidden'),
      }));
    body.style.overflow = 'hidden';
    root.style.overflow = 'hidden';
    for (const state of siblings) {
      state.element.inert = true;
      state.element.setAttribute('aria-hidden', 'true');
    }
    return () => {
      body.style.overflow = previousOverflow;
      root.style.overflow = previousRootOverflow;
      for (const state of siblings) {
        state.element.inert = state.inert;
        if (state.ariaHidden === null) state.element.removeAttribute('aria-hidden');
        else state.element.setAttribute('aria-hidden', state.ariaHidden);
      }
    };
  }, [open, drawerRef]);
  const drawerWasOpen = useRef(false);
  useEffect(() => {
    if (open) {
      drawerWasOpen.current = true;
      return;
    }
    if (drawerWasOpen.current) {
      setReconnectId(null);
      connectBtnRef.current?.focus();
    }
    drawerWasOpen.current = false;
  }, [open]);

  // Some wallet extensions inject their provider a beat after page load. Re-check while
  // the drawer is open so a Covex extension that arrives late can still be restored by id.
  useEffect(() => {
    if (!open) return undefined;
    let n = 0;
    const id = setInterval(() => { bumpDetect((t) => t + 1); if (++n >= 16) clearInterval(id); }, 400);
    return () => clearInterval(id);
  }, [open]);

  // Single source of truth: hand EVERY tap to the unified connect(). It decides one-click
  // connect (provider present) vs mobile open-app deep-link vs install, and never bounces
  // straight to download. connect() resolves a result object and never throws; a decline /
  // deep-link / install path keeps the drawer open so the surfaced `error` message is visible
  // and the user can retry - only a REAL connection closes it.
  const handleWalletClick = async (wallet) => {
    clearError();
    setPendingId(wallet.id);
    // The action-triggered legal gate lives in the app root. Keeping this modal drawer open
    // would leave that root inert, making the visible gate unreachable to pointer, keyboard,
    // and accessibility APIs. Remove the drawer before the gate renders. If connection fails,
    // restore the drawer with retry controls. Dismissing the gate ends the interaction.
    const awaitingLegalGate = !isAccepted();
    if (awaitingLegalGate) {
      setLeaving(false);
      setOpen(false);
    }
    try {
      const res = await connect(wallet.id);
      // Close only if we actually connected (provider path). Deep-link / install / decline paths
      // keep the drawer open so the surfaced message is visible and the user can retry after
      // returning - connect() resolves a result object and never throws (no-throw contract).
      if (res?.success) closeDrawer();
      else if (awaitingLegalGate && !res?.cancelled) setOpen(true);
      return res;
    } finally {
      setPendingId(null);
    }
  };

  const handleDisconnect = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (disconnecting) return;
    // disconnect never waits on the wallet. On a
    // desktop pointer the hosted wallet window is still opened from this click so its
    // revoke can run (opening it after an await is popup-blocked); on a phone it is not,
    // because that tab is what kept the menu stuck. The site session ends either way.
    const desktopPointer = typeof window !== 'undefined' && !!window.matchMedia?.('(hover: hover) and (pointer: fine)').matches;
    if (desktopPointer && typeof prepareWalletWindow === 'function') {
      try { prepareWalletWindow(); } catch { /* the revoke is best effort */ }
    }
    setDisconnecting(true);
    Promise.resolve(disconnect())
      .then(result => {
        if (!result?.success || !switching) return;
        // A delayed popup loses the original gesture. Keep the chosen
        // transport and ask for an explicit new connection in the drawer.
        setReconnectId(activeWalletId);
        setLeaving(false);
        setOpen(true);
      })
      .catch(() => null)
      .finally(() => {
        setDisconnecting(false);
        setPanel(false);
      });
  };

  const accountExplorer = !networkMismatch && explorerAddressUrl(address, appNetwork);
  const report = networkMismatch ? null : balanceDetails;
  const sompi = networkMismatch ? null : report?.sompi ?? balance;
  const amounts = walletBalanceText(sompi);
  const label = report?.estimated ? 'Estimated ' + report.label.toLowerCase() : report?.label || 'Balance';
  const status = networkMismatch ? 'Wrong network' : balanceLoading ? 'Checking' : 'Unavailable';
  const description = amounts ? label + ' ' + amounts.exact + ' KAS' : status;
  const compact = amounts && amounts.compact.length > 7 ? narrowBalanceText(sompi) : amounts?.compact;
  const longEstimate = report?.estimated && compact?.length > 4;
  const meta = wallets?.find((w) => w.id === activeWalletId) || walletMeta;

  // ── Disconnected: connect button + wallet drawer ──
  // Covex Wallet is the only offered connect path. Other Kaspa wallets hold and send
  // KAS; a key from them spends on Recover. They are not listed here because none of
  // them has a proved full covenant path (fund and spend) on Covex.
  const offered = currentWallets.filter((w) => w.hosted);
  const reconnect = open && reconnectId === 'Covex'
    ? currentWallets.find(w => w.id === reconnectId) : null;

  // fewest taps. Covex Wallet is the only offered connect path, so
  // a Connect tap opens it straight away (same click, so the browser allows the window) instead
  // of a drawer with one button. The drawer still opens when there is a choice to make, when
  // already connected, or to show why a connect did not finish.
  const quickConnect = () => {
    clearError();
    const only = !address && offered.length === 1 ? offered[0] : null;
    if (!only || connecting || pendingId) { setLeaving(false); setOpen(true); return; }
    void handleWalletClick(only).then((res) => { if (!res?.success && !res?.cancelled) { setLeaving(false); setOpen(true); } });
  };
  useLayoutEffect(() => {
    quickConnectRef.current = address ? null : quickConnect;
    return () => { quickConnectRef.current = null; };
  });

  // ── Connected: address pill opens the account panel ──
  if (address) {
    return (
      <div className="header-wallet-anchor relative" ref={panelRef}>
        <button
          ref={accountBtnRef}
          type="button"
          onClick={() => { setSwitching(false); setPanel(panel ? false : { address, id: activeWalletId }); }}
          aria-controls="wallet-account-popover"
          aria-expanded={!!panel}
          className="header-wallet-btn wallet-account-trigger covex-look-5 btn-transition flex min-h-11 items-center justify-center gap-2 rounded-2xl border border-white/10 bg-white/[0.04] px-3 py-2 text-sm font-medium whitespace-nowrap text-white hover:border-white/20 sm:justify-start sm:px-4"
          aria-description={`Account ${address}, ${description}`}
          title={`${address}\n${description}`}
        >
          {activeWalletId === 'CovexWeb' || meta?.hosted
            ? <CovexMark size={16} decorative />
            : meta?.logo
              ? <img src={meta.logo} alt="" className="w-4 h-4 rounded shrink-0" />
              : null}
          <span className="wallet-account-data">
            <span className="wallet-account-id" dir="ltr" aria-hidden="true">
              {address.length>22?<><span>{address.slice(0,address.indexOf(':')+6)}</span>{' '}<span>{address.slice(-8)}</span></>:address}
            </span>
            <span className="wallet-account-value">
              {longEstimate && <span className="wallet-account-short">Estimated</span>}
              {amounts ? <span className={longEstimate ? 'wallet-account-full' : undefined}>
                {report?.estimated ? 'Est. ' : null}
                {compact === amounts.compact ? compact : <>
                  <span className="wallet-account-full">{amounts.compact}</span>
                  <span className="wallet-account-short">{compact}</span>
                </>}
                {' '}<span className="wallet-account-unit">KAS</span>
              </span> : status}
            </span>
          </span>
        </button>

        {panel && popBox && typeof document !== 'undefined' && createPortal(
          <div
            ref={popRef}
            id="wallet-account-popover"
            role="region"
            aria-label="Account"
            className="wallet-menu-pop wallet-menu-portal fixed overflow-y-auto"
            style={popBox}
          >
            <div className="wallet-menu">
              <div className="wallet-menu-head">
                {activeWalletId === 'CovexWeb' || meta?.hosted
                  ? <CovexMark size={18} decorative />
                  : meta?.logo
                    ? <img src={meta.logo} alt="" className="h-[18px] w-[18px] rounded" />
                    : null}
                <span className="wallet-menu-name">{meta?.name || 'Wallet'}</span>
                <button
                  type="button"
                  onClick={() => refreshBalance({ fresh: true })}
                  className="wallet-menu-refresh"
                  disabled={!refreshBalance || !!networkMismatch || balanceLoading}
                  title="Refresh balance"
                  aria-label="Refresh balance"
                >
                  {balanceLoading ? <Loader2 className="animate-spin" size={16} aria-hidden="true" />
                    : <RefreshCw size={16} aria-hidden="true" />}
                </button>
                <button type="button" className="wallet-menu-close" aria-label="Close account menu"
                  onClick={() => { setPanel(false); accountBtnRef.current?.focus({ preventScroll: true }); }}>
                  <X size={18} aria-hidden="true" />
                </button>
              </div>

              <NetworkMismatchNotice mismatch={networkMismatch} />
              <div className="wallet-report">
                <div className="wallet-menu-balance" role="status" aria-busy={balanceLoading} aria-label={description} title={description}>
                  {amounts ? <>
                    <img src="/kaspa-icon-green.svg" alt="" className="wallet-menu-kas" width="18" height="18" />
                    <span className="wallet-menu-amount" data-long={amounts.exact.length > 12}>{amounts.exact}</span>
                    <span className="wallet-menu-unit">KAS</span>
                  </> : <span>{status}</span>}
                </div>
                {accountExplorer && appNetwork === 'mainnet' && (
                  <ReceiveAddress key={activeWalletId + address} address={address} />
                )}
                {amounts && <p className={report?.estimated || report?.details?.length ? 'wallet-report-label' : 'sr-only'}>
                  {label}
                </p>}
                {report?.details?.length > 0 && <dl className="wallet-report-details">
                  {report.details.map(row => <div key={row.label}>
                    <dt>{row.label}</dt>
                    <dd>{row.amount === null ? 'Unavailable' : row.amount + ' KAS'}</dd>
                  </div>)}
                </dl>}
              </div>
              <AccountAddress key={address} address={address} />
              <HeaderTierMark variant="panel" />

              <div className="wallet-menu-controls">
                <nav className="wallet-menu-links" aria-label="Account">
                  <Link to={`/address/${encodeURIComponent(address)}`} onClick={() => setPanel(false)}>
                    <LayoutDashboard size={17} aria-hidden="true" />Portfolio &amp; covenants
                  </Link>
                  <Link to="/treasury" onClick={() => setPanel(false)}>
                    <Coins size={17} aria-hidden="true" />Placement payments
                  </Link>
                  {accountExplorer && <a href={accountExplorer} target="_blank" rel="noopener noreferrer" onClick={() => setPanel(false)}>
                    <ExternalLink size={17} aria-hidden="true" />View on explorer
                  </a>}
                </nav>
                <button
                  type="button"
                  onClick={() => setSwitching(!switching)}
                  aria-expanded={switching}
                  disabled={disconnecting}
                  className="wallet-menu-switch"
                  data-testid="wallet-use-another"
                >
                  <Repeat size={17} aria-hidden="true" />{switching ? 'Cancel switch' : 'Switch account'}
                </button>
                {switching && <p className="wallet-switch-instructions" role="status">
                  Disconnect here, then select another account in Covex Wallet and reconnect.
                </p>}
                <button
                  type="button"
                  onClick={handleDisconnect}
                  disabled={disconnecting}
                  className="wallet-menu-disconnect"
                >
                  <LogOut size={17} aria-hidden="true" />
                  {disconnecting ? 'Disconnecting' : switching ? 'Disconnect to switch' : 'Disconnect'}
                </button>
              </div>
            </div>
          </div>
        , document.body)}
      </div>
    );
  }

  // Render the drawer through a portal to <body>. The nav that hosts this button has a
  // backdrop-filter (.glass-panel), which establishes a containing block for fixed-position
  // descendants - without the portal the "fixed inset-0" drawer was trapped inside the 58px
  // navbar instead of covering the viewport on mobile.
  const drawer = open ? (
        <div className="wallet-connect-root fixed inset-0 z-[99999]">
          <div
            className={`wallet-connect-scrim ${leaving ? 'covex-scrim-out' : 'covex-scrim-in'}`}
            onClick={closeDrawer}
            aria-hidden="true"
          />
          <div
            id="wallet-connect-dialog"
            ref={drawerRef}
            role="dialog"
            aria-modal="true"
            aria-label="Connect Wallet"
            className={`wallet-connect-drawer ${leaving ? 'covex-drawer-out' : 'covex-drawer-in'}`}
            onClick={(e) => e.stopPropagation()}
            onAnimationEnd={(e) => {
              if (leaving && e.animationName === 'covex-drawer-out') {
                setOpen(false);
                setLeaving(false);
              }
            }}
          >
            <header className="wallet-connect-header">
              <button
                type="button"
                onClick={closeDrawer}
                className="wallet-connect-back cx-icon-back wallet-connect-close"
                aria-label="Close"
                title="Close"
                data-testid="wallet-connect-close"
              >
                <X size={20} aria-hidden="true" />
              </button>
            </header>

            <div className="wallet-connect-body">
              <div className="wallet-connect-intro">
                <span className="wallet-choice-orb" aria-hidden="true">
                  <CovexMark size={40} decorative />
                </span>
                <h2 className="wallet-connect-title">Covex Wallet</h2>
                <p className="wallet-connect-lede">Your key stays on this device.</p>
              </div>

              {error && (
                <div className="wallet-connect-notice wallet-connect-notice--error" role="alert">
                  <AlertTriangle size={16} className="wallet-connect-notice-icon" aria-hidden="true" />
                  <div>
                    <p className="wallet-connect-notice-text">{error}</p>
                    <button onClick={clearError} className="wallet-connect-notice-dismiss">Dismiss</button>
                  </div>
                </div>
              )}

              {connecting && (
                <div className="wallet-connect-notice wallet-connect-notice--pending">
                  <p className="wallet-connect-notice-text wallet-connect-notice-wait" role="status">
                    <Loader2 size={14} className="animate-spin shrink-0" aria-hidden="true" />
                    <span>Approve in Covex Wallet</span>
                  </p>
                </div>
              )}

              {hostedWalletUsesFullTab(typeof window !== 'undefined' ? window : null) ? <EventLinkHelp /> : null}
              <section className="wallet-connect-section" aria-label="Covex Wallet">
                <div className="wallet-choice-list">
                  {(reconnect ? [reconnect] : offered).map((wallet) => {
                    const isPending = pendingId === wallet.id;
                    return (
                      <button
                        key={wallet.id}
                        onClick={() => handleWalletClick(wallet)}
                        disabled={connecting}
                        aria-busy={isPending}
                        data-wallet-id={wallet.id}
                        data-wallet-action="connect"
                        aria-label="Covex Wallet"
                        className="wallet-choice wallet-choice--offered"
                      >
                        <span className="wallet-choice-go">
                          {isPending
                            ? <Loader2 size={16} className="animate-spin shrink-0" aria-hidden="true" />
                            : null}
                          <span>{isPending ? 'Opening' : 'Open Covex Wallet'}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
                <p className="wallet-connect-hint">{reconnectId
                  ? 'Select your new account in Covex Wallet before approving the connection.'
                  : 'Opens in a new window. Approve there.'}</p>
              </section>
            </div>

          </div>
        </div>
  ) : null;

  return (
    <>
      <button
        ref={connectBtnRef}
        type="button"
        onClick={() => {
          // with Covex Wallet as the only offered path this opens
          // it on the same tap; the drawer appears when there is a choice or an error to show.
          quickConnect();
        }}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Connect wallet"
        disabled={connecting || !!pendingId}
        className={prominent
          ? 'wallet-connect-cta btn-transition flex w-full min-h-12 items-center justify-center gap-2 px-5 py-3 text-[15px] whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-70'
          : 'header-wallet-btn covex-look-5 btn-transition flex min-h-11 items-center justify-center gap-1.5 rounded-2xl border border-white/15 bg-[#12161e] px-3 py-2.5 text-sm font-medium whitespace-nowrap text-white hover:border-[rgba(73,234,203,0.55)] disabled:opacity-70 sm:gap-2 sm:px-5 light:border-slate-300 light:bg-white light:text-slate-900'}
      >
        <Wallet size={16} className="text-[#49EACB] shrink-0" />
        {/* Phones show Connect so the control is a named tap target next to the
            hamburger. sm+ restores Connect wallet. fullLabel callers (the action
            rail) and prominent (Studio gate) always show the full sentence. */}
        <span className={fullLabel || prominent ? 'inline' : 'text-[13px] font-semibold sm:text-sm'}>
          {fullLabel || prominent ? 'Connect Covex Wallet' : (
            <>
              <span className="sm:hidden">Connect</span>
              <span className="hidden sm:inline">Connect wallet</span>
            </>
          )}
        </span>
      </button>
      {typeof document !== 'undefined' && drawer ? createPortal(drawer, document.body) : null}
    </>
  );
}
