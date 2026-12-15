// ToastProvider.jsx - the mounted UI half of the app-wide toast system.
//
// The module-level `toast` singleton, the ToastContext, and useToast live in
// ToastContext.jsx (a non-component module, so react-refresh stays happy);
// this file renders the stack and registers the live enqueue with the
// singleton on mount. Split from ToastContext.jsx purely for
// react-refresh/only-export-components - same behavior, same visuals.

import { useState, useCallback, useRef, useEffect } from 'react';
import { CheckCircle2, XCircle, Info, AlertTriangle, X } from '../lib/icons.js';
import { ToastContext, toast, _registerToastEnqueue } from './ToastContext';

const ICONS = {
  success: CheckCircle2,
  error: XCircle,
  warn: AlertTriangle,
  info: Info,
};

// Per-type colour lives in the ring, the icon and the progress bar. The per-type coloured
// halo the card used to cast was removed by owner decision (2026-09-06): every toast now
// carries the same neutral ambient shadow.
const ACCENT = {
  success: { ring: 'border-emerald-400/40', icon: 'text-emerald-400', bar: 'bg-emerald-400' },
  error: { ring: 'border-red-400/40', icon: 'text-red-400', bar: 'bg-red-400' },
  warn: { ring: 'border-amber-400/40', icon: 'text-amber-400', bar: 'bg-amber-400' },
  info: { ring: 'border-sky-400/40', icon: 'text-sky-400', bar: 'bg-sky-400' },
};

function ToastCard({ t, onClose }) {
  const a = ACCENT[t.type] || ACCENT.info;
  const Icon = ICONS[t.type] || Info;
  const [leaving, setLeaving] = useState(false);
  const timer = useRef(null);

  const close = useCallback(() => {
    setLeaving(true);
    setTimeout(() => onClose(t.id), 220);
  }, [t.id, onClose]);

  useEffect(() => {
    if (!t.duration) return;
    timer.current = setTimeout(close, t.duration);
    return () => clearTimeout(timer.current);
  }, [t.duration, close]);

  return (
    <div
      role="status"
      aria-live={t.type === 'error' ? 'assertive' : 'polite'}
      onClick={close}
      className={`covex-toast pointer-events-auto cursor-pointer relative overflow-hidden w-[min(92vw,380px)]
        rounded-2xl border ${a.ring} bg-[#12161e]
        light:bg-white light:border-slate-200
        ${leaving ? 'covex-toast-out' : 'covex-toast-in'}`}
      style={{ boxShadow: 'var(--shadow-ambient), 0 0 0 1px rgba(255,255,255,0.02)' }}
    >
      <div className="flex items-start gap-3 px-4 py-3">
        <Icon className={`w-5 h-5 mt-0.5 shrink-0 ${a.icon}`} />
        <div className="min-w-0 flex-1">
          {t.title && <div className="text-[13px] font-bold text-white light:text-slate-900 leading-snug">{t.title}</div>}
          <div className="text-[12.5px] text-gray-200 light:text-slate-700 leading-snug whitespace-pre-line break-words">{t.message}</div>
        </div>
        <button
          onClick={(e) => { e.stopPropagation(); close(); }}
          className="shrink-0 -mr-1 -mt-0.5 p-1 rounded-xl text-gray-500 hover:text-white hover:bg-white/5 light:hover:bg-slate-100 transition-colors"
          aria-label="Dismiss"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      {t.duration ? (
        <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-white/5">
          <div className={`h-full ${a.bar} covex-toast-bar`} style={{ animationDuration: `${t.duration}ms` }} />
        </div>
      ) : null}
    </div>
  );
}

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);

  const remove = useCallback((id) => setToasts((list) => list.filter((x) => x.id !== id)), []);

  useEffect(() => {
    // Register the live enqueue so the module-level `toast` singleton works.
    _registerToastEnqueue((t) => setToasts((list) => [t, ...list].slice(0, 4)));
    return () => { _registerToastEnqueue(null); };
  }, []);

  return (
    <ToastContext.Provider value={toast}>
      {children}
      <div className="fixed top-16 right-3 z-[200] flex flex-col gap-2 items-end pointer-events-none">
        {toasts.map((t) => (
          <ToastCard key={t.id} t={t} onClose={remove} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export default ToastProvider;
