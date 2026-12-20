import { useEffect, useRef } from 'react';

// Only the in-browser signer needs this approval surface. An extension or
// hosted wallet presents the transaction inside its own trusted window.
export default function LocalLockReview({ quote }) {
  const box = useRef(null);
  useEffect(() => {
    const dialog = box.current;
    if (!quote || !dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, [quote]);
  if (!quote) return null;
  const { rows, answer, title, action } = quote;
  return (
    <dialog ref={box} aria-labelledby="local-lock-title" onCancel={() => answer(false)}
      className="m-auto max-h-[90dvh] w-[min(94vw,28rem)] overflow-y-auto rounded-xl border border-white/15 bg-[#111419] p-5 text-[#f7f8fa] backdrop:bg-black/70">
      <h2 id="local-lock-title" className="text-lg font-semibold">{title}</h2>
      <p className="mt-1 text-sm">Review the exact transaction before signing with this device.</p>
      <dl className="my-4 space-y-3">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-slate-300">{label}</dt>
            <dd className="mt-0.5 break-all font-mono text-sm">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="min-h-11 rounded-xl border border-white/20 px-4" onClick={() => answer(false)}>Cancel</button>
        <button type="button" className="min-h-11 rounded-xl bg-kaspa-green px-4 text-black" onClick={() => answer(true)}>{action}</button>
      </div>
    </dialog>
  );
}
