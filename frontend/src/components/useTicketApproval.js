import { useEffect, useRef, useState } from 'react';

// Only an unsigned attempt may be cancelled or retried. Once submission
// begins a retry might buy twice, even if a network response is lost.
export function useTicketApproval() {
  const [dialog, show] = useState(null);
  const current = useRef(null);
  useEffect(() => () => { current.current?.abort(); }, []);
  function start(count) {
    if (current.current) return null;
    const run = new AbortController();
    current.current = run;
    show({ count, waiting: true });
    return run;
  }
  function cancel() {
    const run = current.current;
    if (run?.submitting) return;
    current.current = null;
    run?.abort(new Error('Signature cancelled.'));
    show(null);
  }
  function finish(run, next = null) {
    if (current.current !== run) return;
    current.current = null;
    show(next);
  }
  return { dialog, show, start, cancel, finish };
}
