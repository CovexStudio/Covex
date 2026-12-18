import { useId, useLayoutEffect, useRef } from 'react';
import { kasText } from '../lib/platform/kindView.js';
import { createPortal } from 'react-dom';
import { X } from '../lib/icons.js';

function TicketReview({summary}) {
  const {ticket,fee,back,locked,debit,payer,nextAddress}=summary;
  return <>
    <dl className="my-3 grid gap-2 text-sm text-white/85 tabular-nums">
      {[['Ticket',ticket],['Network fee',fee],['Change returned',back],['Total wallet cost',debit]].map(([label,amount])=>
        <div key={label} className="flex flex-wrap justify-between gap-1 last:border-t last:border-white/15 last:pt-2 last:font-semibold last:text-[#a8f3e4]">
          <dt>{label}</dt><dd className="m-0">{kasText(amount)}</dd>
        </div>)}
    </dl>
    <p>The draw contract will hold {kasText(locked)}. Covex submits this ticket after you approve in your wallet.</p>
    <details className="mt-2 text-sm text-white/85">
      <summary className="min-h-11 cursor-pointer py-3">Signing account and draw address</summary>
      <span>Signing account</span><code className="block break-all pb-2">{payer}</code>
      <span>New contract output</span><code className="block break-all">{nextAddress}</code>
    </details>
  </>;
}

// The app can ask for a signature. Only the connected wallet can authorize it.
export default function HostedConfirmSheet({ dialog, onConfirm, onDecline }) {
  const root=useRef(null);
  const titleRef=useRef(null);
  const open=Boolean(dialog);
  const {phase,error,summary,position,count,hosted,requestSignature}=dialog||{};
  const waiting=['connecting','preparing','signing'].includes(phase);
  const heading=useId();
  useLayoutEffect(()=>{
    if (!open) return;
    const before=document.activeElement;
    return ()=>{if (before?.isConnected) before.focus?.({preventScroll:true});};
  },[open]);
  useLayoutEffect(()=>{
    if (open) titleRef.current?.focus({preventScroll:true});
  },[open,phase,error]);
  function keyDown(e) {
    if (e.key==='Escape') { e.preventDefault();onDecline();return; }
    if (e.key!=='Tab') return;
    const choices=root.current.querySelectorAll('button:not(:disabled),summary');
    const first=choices[0],last=choices[choices.length-1];
    if (e.shiftKey && (e.target===first || e.target===titleRef.current)) {e.preventDefault();last.focus();}
    else if (!e.shiftKey && e.target===last) {e.preventDefault();first.focus();}
  }
  if (!open || typeof document === 'undefined' || !document.body) return null;
  const title=error?'Ticket paused':({
    connecting:'Connecting to Covex Wallet',
    preparing:'Preparing your ticket',
    review:count>1?'Review ticket '+position+' of '+count:'Review your ticket',
    signing:'Approve in Covex Wallet',
  })[phase]||'Connect to buy '+count+(count===1?' ticket':' tickets');
  const help=error?'Rebuild the ticket to check the latest fee before signing.':({
    connecting:'Approve account access in your wallet to prepare the ticket.',
    preparing:'Checking the available coins and calculating the network fee.',
    review:'Kaspa mainnet · '+(count>1?'Each ticket has its own approval and fee.':'One ticket'),
    signing:hosted?'Review the transaction in the wallet window. Return here after approving or declining.':'Review the request in your connected wallet. You can cancel here before submission.',
  })[phase]||'You can check the ticket and exact network fee here before requesting any signature.';
  return createPortal(
    <div
      data-covex="ticket-approval-popup"
      role="dialog"
      aria-modal="true"
      aria-labelledby={heading} ref={root} onKeyDown={keyDown}
      className="fixed inset-0 z-[80] flex items-end justify-center bg-[rgba(4,7,10,0.56)] p-2 backdrop-blur-[5px] sm:items-center sm:p-5"
    >
      <div className="relative max-h-[calc(100dvh-2rem)] w-full max-w-[380px] overflow-y-auto overscroll-contain rounded-[20px] border border-white/[0.09] bg-[rgba(13,16,22,0.96)] p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-[0_24px_70px_-20px_rgba(0,0,0,0.8)]">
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
        <h2 id={heading} ref={titleRef} tabIndex={-1} className="m-0 pr-11 text-[17px] font-semibold leading-tight tracking-[-0.01em] text-[#f5f7fa]">
          {title}
        </h2>
        <p role="status" className="mt-1.5 mb-0 text-[14px] leading-[1.45] text-white/60">
          {help}
        </p>
        {summary && <TicketReview summary={summary}/>}
        {error && <p role="alert" className="mt-2 text-sm text-red-300">{error}</p>}
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            className="min-h-11 flex-1 rounded-xl bg-white/[0.04] text-[14px] font-semibold text-white/70 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.12)] transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[rgba(73,234,203,0.7)] disabled:opacity-40"
            onClick={onDecline}
          >
            Cancel
          </button>
          {!waiting&&<button
            type="button"
            className="min-h-11 flex-[1.5] rounded-xl bg-[rgba(73,234,203,0.09)] px-3 text-[14.5px] font-semibold text-[#a8f3e4] shadow-[inset_0_0_0_1px_rgba(73,234,203,0.34)] transition-colors hover:bg-[rgba(73,234,203,0.15)] hover:text-[#c4fbef] hover:shadow-[inset_0_0_0_1px_rgba(73,234,203,0.5)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[rgba(73,234,203,0.7)]"
            onClick={requestSignature || onConfirm}
          >
            {summary ? 'Request signature' : error ? 'Retry Sign' : 'Connect wallet'}
          </button>}
        </div>
      </div>
    </div>,
    document.body,
  );
}
