import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import LegalModal from './LegalModal';
import { registerGateHost, markAccepted } from '../lib/legalGate';

// LegalGateHost - renders nothing until a transactional entry point calls
// requireAcceptance(); then shows the LegalModal and settles that caller's
// promise with the visitor's decision. Accept persists (markAccepted) so the
// gate never re-asks; dismiss refuses that one action and the next attempt
// asks again. Concurrent callers while the modal is open share one promise,
// so a double-click cannot strand an unresolved caller.
export default function LegalGateHost() {
  const [open, setOpen] = useState(false);
  const pendingRef = useRef(null); // { promise, resolve, acceptGestures } while the modal is up

  const settle = useCallback((ok) => {
    const pending = pendingRef.current;
    pendingRef.current = null;
    setOpen(false);
    if (pending) pending.resolve(ok);
  }, []);

  useEffect(() => registerGateHost(({ onAcceptGesture } = {}) => {
    if (!pendingRef.current) {
      let resolve;
      const promise = new Promise((r) => { resolve = r; });
      pendingRef.current = { promise, resolve, acceptGestures: [] };
      setOpen(true);
    }
    if (typeof onAcceptGesture === 'function') {
      pendingRef.current.acceptGestures.push(onAcceptGesture);
    }
    return pendingRef.current.promise;
  }), []);

  if (!open) return null;
  const modal = (
    <LegalModal
      onAcceptGesture={() => {
        const callbacks = pendingRef.current?.acceptGestures || [];
        let ok = true;
        for (const callback of callbacks) {
          try { if (callback() === false) ok = false; }
          catch { ok = false; }
        }
        return ok;
      }}
      onAccept={(gestureOk) => { markAccepted(); settle(gestureOk !== false); }}
      onDismiss={() => settle(false)}
    />
  );
  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
}
