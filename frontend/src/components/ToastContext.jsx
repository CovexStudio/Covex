// ToastContext.jsx - one premium, app-wide notification system.
//
// Replaces native alert() everywhere. alert() is a blocking, unstyled OS popup;
// this is a non-blocking, branded, auto-dismissing toast stack. It exposes a
// MODULE-LEVEL `toast` singleton (toast.error/success/info/warn) so any code can
// fire one with the same ergonomics alert() had - no hook threading required -
// while a real React provider renders the UI.
//
// The provider UI (ToastProvider + the card stack) lives in ToastProvider.jsx:
// this module deliberately exports NO components, so files importing `toast`
// keep react-refresh working (react-refresh/only-export-components).

import { createContext, useContext } from 'react';

export const ToastContext = createContext(null);

// The live enqueue fn, registered by the mounted provider (ToastProvider.jsx).
// Until a provider mounts we fall back to console (never to alert - that's the
// whole point).
let enqueue = null;
let seq = 0;

const DEFAULT_MS = { error: 6500, warn: 5500, success: 4200, info: 4500 };

// Internal wiring for ToastProvider: registers (or clears, with null) the live
// enqueue used by the `toast` singleton below.
export function _registerToastEnqueue(fn) {
  enqueue = fn;
}

function fire(type, msg, opts = {}) {
  const message = typeof msg === 'string' ? msg : String(msg ?? '');
  if (!enqueue) {
    // Provider not mounted yet (extremely early error). Don't drop it silently.
    if (typeof console !== 'undefined') console[type === 'error' ? 'error' : 'log'](`[covex] ${message}`);
    return;
  }
  enqueue({
    id: ++seq,
    type,
    message,
    title: opts.title,
    duration: opts.duration ?? DEFAULT_MS[type] ?? 4500,
  });
}

// Module-level singleton: import { toast } and call toast.error('...') anywhere.
export const toast = {
  error: (msg, opts) => fire('error', msg, opts),
  success: (msg, opts) => fire('success', msg, opts),
  info: (msg, opts) => fire('info', msg, opts),
  warn: (msg, opts) => fire('warn', msg, opts),
};

// Hook form for components that prefer it.
export function useToast() {
  const ctx = useContext(ToastContext);
  return ctx || toast;
}
