import { useState, useEffect } from 'react';
import { useDialog } from '../lib/useDialog';
import '../styles/dialogs.css';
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
    <>A <strong className={strong}>Kaspa script</strong> decides when funds can move.</>,
    <><strong className={strong}>Deployed rules are permanent.</strong> Covex cannot change or reverse them.</>,
    <>Covex displays public chain data. <strong className={strong}>You control your keys.</strong> Covex cannot sign for you.</>,
    <>Chain data may be delayed or change during a reorganization. <strong className={strong}>Check each amount, address and script</strong> before signing.</>,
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
        className={`cx-gate cv-gate max-w-lg w-full p-5 sm:p-7 flex flex-col min-h-0 max-h-[min(92dvh,calc(100dvh-16px))] transition-transform duration-300 outline-none light:bg-white ${fadeOut ? 'scale-95' : 'scale-100'}`}
      >
        <header className="cv-gate-title">
          <h2 id={titleId}>Before you continue</h2>
          {onDismiss && <button type="button" aria-label="Close" onClick={onDismiss}>×</button>}
        </header>

        <div className="relative mt-5 text-sm text-[#f7f8fa] light:text-slate-700 leading-relaxed overflow-y-auto min-h-0 flex-1 -mx-1 px-1">
          <ul className="cx-gate-list">
            {points.map((point, i) => (
              <li key={i}><span>{point}</span></li>
            ))}
          </ul>

          {/* All three legal documents are reachable from here, each in a new tab, so opening
              one never cancels the action this gate is standing in front of. The footer links
              to the same three pages. */}
          <p className="mt-4 text-[13px] leading-6 text-white/70 light:text-slate-600">
            Read the{' '}
            <a href="/terms" target="_blank" rel="noopener noreferrer" className="text-kaspa-green hover:underline">Terms and Conditions</a>,
            the{' '}
            <a href="/privacy" target="_blank" rel="noopener noreferrer" className="text-kaspa-green hover:underline">Privacy Policy</a>,
            and the{' '}
            <a href="/risk" target="_blank" rel="noopener noreferrer" className="text-kaspa-green hover:underline">Risk Disclosure</a>.
          </p>
        </div>

        <div className="relative shrink-0 mt-5 pt-4 border-t border-white/10 light:border-slate-200 space-y-2.5">
          <p className="text-[12px] text-white/55 light:text-slate-500 leading-relaxed text-center">
            By continuing, you confirm that you control your keys and understand that deployed rules are permanent.
          </p>
          <button
            onClick={handleAccept}
            className="cx-btn cx-btn-calm w-full"
          >
            Continue to Covex
          </button>
          {onDismiss && (
            <button
              onClick={onDismiss}
              className="w-full min-h-11 px-6 rounded-xl text-[13px] font-medium text-white/60 light:text-slate-500 hover:text-white light:hover:text-slate-900 transition-colors"
            >
              Not now
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
