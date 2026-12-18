import { useLayoutEffect, useRef, useState } from 'react';
import { assertTicketWallet, reviewTicket } from '../lib/ticketApproval.js';

// Only an unsigned attempt may be cancelled or retried. Once submission
// begins a retry might buy twice, even if a network response is lost.
export function useTicketApproval(wallet) {
  const [dialog, show] = useState(null);
  const current = useRef(null);
  const latest = useRef(wallet);
  useLayoutEffect(() => {
    latest.current=wallet;
    const run=current.current;
    if (run?.walletId && !run.submitting) {
      try { assertTicketWallet(wallet,run.payer,run.walletId); }
      catch (error) { run.abort(error); }
    }
  },[wallet]);
  useLayoutEffect(() => () => {
    const run=current.current;
    current.current=null;
    run?.abort();
  }, []);
  function start(count) {
    if (current.current) return null;
    const connected=latest.current;
    if (connected.address) {
      try { assertTicketWallet(connected, connected.address, connected.activeWalletId); }
      catch (error) { show({count,error:error.message}); return null; }
    }
    const run = new AbortController();
    run.count=count;
    current.current=run;
    show({ count, phase:latest.current.address?'preparing':'connecting' });
    return run;
  }
  function review(run,plan,price) {
    run.walletId ??= latest.current.activeWalletId;
    return reviewTicket({run,plan,price,readWallet:()=>latest.current,show});
  }
  function cancel() {
    const run = current.current;
    if (run?.submitting) return;
    current.current = null;
    run?.abort(new Error('Signature cancelled.'));
    show(null);
    return run ? (run.position || 1)-1 : null;
  }
  function finish(run, next = null) {
    if (current.current !== run) return false;
    current.current = null;
    show(next);
    return true;
  }
  return { dialog, show, start, cancel, finish, review };
}
