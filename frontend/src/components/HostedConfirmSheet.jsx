import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X } from '../lib/icons.js';

// Site side confirmation before Covex Wallet opens. Covex Wallet still creates the signature
// in its own window; this sheet is what the visitor sees on Buy so the click is not silent.
// Calm look: a quiet surface, one tinted primary with a hairline edge, a plain Decline.
export default function HostedConfirmSheet({
  open,
  title,
  body,
  confirmLabel = 'Approve in Covex Wallet',
  waiting = false,
  error,
  onConfirm,
  onOpenWallet,
  onDecline,
}) {
  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;
    const onKey = (e) => { if (e.key === 'Escape' && onDecline) { e.preventDefault(); onDecline(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onDecline]);
  if (!open || typeof document === 'undefined' || !document.body) return null;
  return createPortal(
    <div
      data-covex="ticket-approval-popup"
      role="dialog"
      aria-modal="true"
      aria-labelledby="covex-approval-title"
      className="fixed inset-0 z-[80] flex items-end justify-center bg-[rgba(4,7,10,0.56)] p-2 backdrop-blur-[5px] sm:items-center sm:p-5"
    >
      <div className="relative w-full max-w-[380px] rounded-[20px] border border-white/[0.09] bg-[rgba(13,16,22,0.96)] p-4 shadow-[0_24px_70px_-20px_rgba(0,0,0,0.8)]">
        <button
          type="button"
          onClick={onDecline}
          aria-label="Close and cancel"
          title="Close"
          data-covex="ticket-approval-close"
          className="absolute top-1.5 right-1.5 grid h-11 w-11 place-items-center rounded-xl text-white/70 transition-colors hover:bg-white/[0.08] hover:text-white active:bg-white/[0.12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[rgba(73,234,203,0.7)]"
        >
          <X size={18} aria-hidden="true" />
        </button>
        <h2 id="covex-approval-title" className="m-0 pr-11 text-[17px] font-semibold leading-tight tracking-[-0.01em] text-[#f5f7fa]">
          {waiting ? 'Review your signature' : title}
        </h2>
        <p className="mt-1.5 mb-0 text-[14px] leading-[1.45] text-white/60">
          {waiting ? 'Review the outputs and fee in Covex Wallet, then approve.' : body}
        </p>
        {error && <p role="alert" className="mt-2 text-sm text-red-300">{error}</p>}
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            className="min-h-11 flex-1 rounded-xl bg-white/[0.04] text-[14px] font-semibold text-white/70 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.12)] transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[rgba(73,234,203,0.7)] disabled:opacity-40"
            onClick={onDecline}
          >
            {waiting ? 'Cancel' : 'Decline'}
          </button>
          <button
            type="button"
            className="min-h-11 flex-[1.5] rounded-xl bg-[rgba(73,234,203,0.09)] px-3 text-[14.5px] font-semibold text-[#a8f3e4] shadow-[inset_0_0_0_1px_rgba(73,234,203,0.34)] transition-colors hover:bg-[rgba(73,234,203,0.15)] hover:text-[#c4fbef] hover:shadow-[inset_0_0_0_1px_rgba(73,234,203,0.5)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[rgba(73,234,203,0.7)]"
            onClick={waiting ? onOpenWallet : onConfirm}
          >
            {waiting ? 'Open Covex Wallet' : error ? 'Retry Sign' : confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
