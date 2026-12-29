import { useLayoutEffect, useRef } from 'react';

// Shared accessible-dialog focus management. Mirrors the contract already used by
// RecoveryKitModal / WalletButton: while open, Tab cycles inside the dialog subtree, focus moves
// into the dialog on open, Escape closes, and focus is restored to the previously-focused element
// on close. Returns a ref to attach to the dialog container; spread the standard ARIA attributes
// (role="dialog" aria-modal="true" aria-labelledby/aria-label) at the call site.
//
//   const dialogRef = useDialog({ open, onClose, labelId });
// <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={labelId}...>
//
// Reduced-motion safe (no animation), light/dark agnostic (no styling). Body scroll lock is left
// to the caller so existing per-modal overflow handling is untouched.
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function useDialog({ open, onClose, focusContainer = false }) {
  const dialogRef = useRef(null);
  const previouslyFocusedRef = useRef(null);
  const onCloseRef = useRef(onClose);
  useLayoutEffect(() => { onCloseRef.current = onClose; }, [onClose]);

  useLayoutEffect(() => {
    if (!open) return undefined;
    previouslyFocusedRef.current = typeof document !== 'undefined' ? document.activeElement : null;
    const root = dialogRef.current;
    // A trusted event review can open from inside the shadow dialog. Transfer
    // focus before the observer isolates new background nodes. The creator
    // iframe cannot register a dialog in the host document.
    const details = root?.matches('body > .ps-sheet-back[role="dialog"]') &&
      document.querySelector('body > [data-covex-details-host][aria-modal="true"]:not([inert])');
    if (details) {
      previouslyFocusedRef.current = details.shadowRoot?.activeElement;
      details.inert = true;
    }
    const focusables = () => (root
      ? Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
          (el) => el.offsetParent !== null || el === document.activeElement,
        )
      : []);
    // Focus once, on open. A later parent render must not pull focus out of an input.
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (!root || !root.contains(active)) {
      // Long review dialogs must start at their heading, even when the first
      // interactive control is well below the fold.
      const first = focusContainer ? null : focusables()[0];
      if (first && typeof first.focus === 'function') {
        first.focus();
      } else if (root) {
        if (root.tabIndex < 0) root.setAttribute('tabindex', '-1');
        root.focus();
      }
    }
    const onKey = (e) => {
      if (e.key === 'Escape') {
        const tag = String(e.target?.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return;
        e.stopPropagation();
        onCloseRef.current?.();
        return;
      }
      if (e.key !== 'Tab' || !root) return;
      const items = focusables();
      if (items.length === 0) { e.preventDefault(); return; }
      const firstEl = items[0];
      const lastEl = items[items.length - 1];
      const activeEl = document.activeElement;
      if (e.shiftKey) {
        if (activeEl === firstEl || !root.contains(activeEl)) { e.preventDefault(); lastEl.focus(); }
      } else if (activeEl === lastEl) {
        e.preventDefault();
        firstEl.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (details) details.inert = false;
      const prev = previouslyFocusedRef.current;
      if (prev && typeof prev.focus === 'function') {
        try { prev.focus(); } catch { /* element gone */ }
      }
      if (details?.isConnected && !details.shadowRoot?.activeElement) {
        details.shadowRoot?.querySelector('[data-covex-details-sheet]')?.focus({preventScroll:true});
      }
    };
  }, [open, focusContainer]);

  return dialogRef;
}
