import { useEffect } from 'react';
import { X } from '../lib/icons.js';

export function useEscape(onClose) {
  useEffect(() => {
    if (typeof document === 'undefined' || typeof onClose !== 'function') return undefined;
    const onKey = (e) => { if (e.key === 'Escape' || e.key === 'Esc') { e.preventDefault(); onClose(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
}

export default function SheetClose({ onClose, label = 'Close' }) {
  useEscape(onClose);
  return (
    <button type="button" className="ps-sheet-x" onClick={onClose} aria-label={label} title="Close" data-covex="sheet-close">
      <X size={20} aria-hidden="true" />
    </button>
  );
}
