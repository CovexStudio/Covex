import { useState, useEffect } from 'react';
import { useDialog } from '../lib/useDialog';
import { Check, ShieldCheck } from '../lib/icons.js';
import '../styles/walletConnectCalm.css';

export default function LegalModal({ onAccept, onAcceptGesture, onDismiss }) {
  const [visible, setVisible] = useState(true);
  const [fadeOut, setFadeOut] = useState(false);
  const titleId = 'legal-modal-title';

  // Since 2026-08-12 this gate is ACTION-TRIGGERED (see lib/legalGate.js): it
  // appears when the visitor initiates a wallet connect / sign / deploy, not on
  // first page view. Dismissing it (Escape or "Not now") cancels THAT ACTION -
  // fail closed - and browsing continues; it never lets the action proceed
  // unacknowledged. When no onDismiss is supplied the old wall behavior holds
  // (Escape does nothing).
  const dialogRef = useDialog({ open: visible, onClose: onDismiss || (() => {}) });

  useEffect(() => {
    if (visible) {
      const prev = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      return () => { document.body.style.overflow = prev; };
    }
  }, [visible]);

  const handleAccept = () => {
    // Run gesture-bound work (such as opening a hosted wallet tab) directly inside the user's
    // click. Waiting for the exit animation would lose browser activation on mobile Chromium.
    let gestureOk = true;
    try { if (onAcceptGesture?.() === false) gestureOk = false; }
    catch { gestureOk = false; }
    setFadeOut(true);
    // Resolve inside the same click task too. A newly opened mobile tab can suspend timers in
    // the site tab; delaying this promise used to leave the wallet open with no request until
    // the person discovered they had to switch back again.
    onAccept?.(gestureOk);
    setVisible(false);
  };

  if (!visible) return null;

  const strong = 'font-semibold text-white light:text-slate-900';
  const points = [
    <>Funds lock to a <strong className={strong}>Kaspa script</strong>, and Kaspa consensus is the referee.</>,
    <>Once deployed, a covenant is <strong className={strong}>permanently immutable</strong>. No one, including Covex, can change, delete, or reverse it.</>,
    <>Covex <strong className={strong}>does not create, control, or operate</strong> covenants. It indexes public on-chain data and shows optional interfaces.</>,
    <>On-chain data can <strong className={strong}>lag, reorg, or arrive incomplete</strong>. Verify every amount, address, and script before you sign.</>,
    <>On-chain payments in KAS are <strong className={strong}>non-refundable</strong> once confirmed on Kaspa. Your non-waivable statutory rights are unaffected, and where a refund is owed the amount you paid is returned in full to the address it came from.</>,
  ];

  return (
    <div
      className={`fixed inset-0 z-[100001] flex items-center justify-center p-3 sm:p-4 bg-black/80 light:bg-slate-900/40 backdrop-blur-xl transition-opacity duration-300 ${fadeOut ? 'opacity-0' : 'opacity-100'}`}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`cx-gate max-w-lg w-full p-5 sm:p-7 flex flex-col min-h-0 max-h-[min(92dvh,calc(100dvh-16px))] transition-transform duration-300 outline-none light:bg-white ${fadeOut ? 'scale-95' : 'scale-100'}`}
      >
        <div className="relative flex flex-col items-center text-center shrink-0">
          <span className="cx-gate-icon" aria-hidden="true"><ShieldCheck size={22} /></span>
          <h2 id={titleId} className="mt-4 text-[22px] font-semibold tracking-[-0.02em] text-white light:text-slate-900">Before you continue</h2>
          <p className="mt-2 max-w-sm text-[14px] leading-6 text-white/70 light:text-slate-600">
            Your wallet signs. Covex holds no keys and moves no funds. A few things to know first.
          </p>
        </div>

        <div className="relative mt-5 text-sm text-[#f7f8fa] light:text-slate-700 leading-relaxed overflow-y-auto min-h-0 flex-1 -mx-1 px-1">
          <ul className="cx-gate-list">
            {points.map((point, i) => (
              <li key={i}><Check size={16} strokeWidth={2.5} aria-hidden="true" /><span>{point}</span></li>
            ))}
          </ul>

          {/* All three legal documents are reachable from here, each in a new tab, so opening
              one never cancels the action this gate is standing in front of. The footer links
              to the same three pages. */}
          <p className="mt-4 text-[13px] leading-6 text-white/70 light:text-slate-600">
            For the full picture, see the{' '}
            <a href="/terms" target="_blank" rel="noopener noreferrer" className="text-kaspa-green hover:underline">Terms and Conditions</a>,
            the{' '}
            <a href="/privacy" target="_blank" rel="noopener noreferrer" className="text-kaspa-green hover:underline">Privacy Policy</a>,
            and the{' '}
            <a href="/risk" target="_blank" rel="noopener noreferrer" className="text-kaspa-green hover:underline">Risk Disclosure</a>.
          </p>
        </div>

        <div className="relative shrink-0 mt-5 pt-4 border-t border-white/10 light:border-slate-200 space-y-2.5">
          <p className="text-[12px] text-white/55 light:text-slate-500 leading-relaxed text-center">
            By continuing you confirm you control your own keys and that deployed covenants are immutable.
          </p>
          <button
            onClick={handleAccept}
            autoFocus
            className="cx-btn cx-btn-calm w-full"
          >
            Continue to Covex
          </button>
          {onDismiss && (
            <button
              onClick={onDismiss}
              className="w-full min-h-11 px-6 rounded-xl text-[13px] font-medium text-white/60 light:text-slate-500 hover:text-white light:hover:text-slate-900 transition-colors"
            >
              Not now, keep browsing without this action
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
