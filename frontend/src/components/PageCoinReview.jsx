import { useEffect, useRef } from 'react';
import { exactKasFromSompi } from '../lib/deployQuote.js';
import { samePoint } from '../lib/pageOutpoint.js';

export default function PageCoinReview({ dialog }) {
  const ref = useRef(null);
  useEffect(() => {
    const element = ref.current;
    if (!element || !dialog) return;
    if (typeof element.showModal !== 'function') { dialog.answer(null); return; }
    element.showModal();
    return () => element.close();
  }, [dialog]);
  if (!dialog) return null;
  const { coins, source, review, extra, answer } = dialog;
  return (
    <dialog ref={ref} aria-labelledby="outpoint-review-title" onCancel={() => answer(null)}
      className="m-auto max-h-[88dvh] w-[min(94vw,30rem)] overflow-y-auto rounded-2xl border border-white/15 bg-[#111419] p-5 text-[#f7f8fa] backdrop:bg-black/70">
      <h2 id="outpoint-review-title" className="text-lg font-semibold">{coins ? 'Choose a payment' : 'Review this spend'}</h2>
      <p className="mt-2 text-sm text-slate-300">Kaspa mainnet · {source.kind}</p>
      <p className="mt-1 break-all font-mono text-sm">{source.address}</p>
      {coins ? <>
        <p className="my-4 text-sm">Each payment is separate. Match the transaction and output number to your records. Choosing one only opens a review.</p>
        <div className="grid gap-3">
          {coins.map(coin => (
            <button type="button" className="rounded-xl border border-white/20 p-3 text-left hover:border-[#49eacb]" key={coin.txid + ':' + coin.index} onClick={() => answer(coin)}>
              <span className="block text-xs text-slate-300">{samePoint(coin, source) ? 'Recorded output' : 'Other payment to this lock'}</span>
              <strong className="mt-1 block">{exactKasFromSompi(coin.amountSompi)} KAS</strong>
              <span className="mt-1 block break-all font-mono text-sm">{coin.txid}:{coin.index}</span>
            </button>
          ))}
        </div>
      </> : <>
        {extra && <p className="mt-4 whitespace-pre-wrap [overflow-wrap:anywhere] text-sm text-amber-200">{extra}</p>}
        <p className="mt-4 whitespace-pre-wrap [overflow-wrap:anywhere] text-sm leading-6">{review}</p>
      </>}
      <div className="mt-5 flex flex-wrap gap-2">
        <button type="button" className="min-h-11 rounded-xl border border-white/20 px-4" onClick={() => answer(null)}>Cancel</button>
        {!coins && <button type="button" className="min-h-11 rounded-xl bg-[#49eacb] px-4 font-semibold text-black" onClick={() => answer(true)}>Continue to wallet</button>}
      </div>
    </dialog>
  );
}
