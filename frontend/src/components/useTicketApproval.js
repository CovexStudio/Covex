import { useLayoutEffect, useRef, useState } from 'react';
import { assertTicketWallet, reviewTicket } from '../lib/ticketApproval.js';
import { boundedApproval } from '../lib/signingRequest.js';
import { downloadDrawFile, privateFile, saveDrawRecord } from '../lib/ticketRecovery.js';
import { hostedWalletUsesFullTab } from '../wallet/hosted/hostedProvider.js';

// The private backup step, exact spend review and wallet signature are separate
// decisions. No dialog holds the plaintext reveal in a field or displays it.
export function useTicketApproval(wallet) {
  const [dialog, show] = useState(null);
  const [prompt, setPrompt] = useState(null);
  const [records, setRecords] = useState([]);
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
    if (connected.address && count) {
      try { assertTicketWallet(connected, connected.address, connected.activeWalletId); }
      catch (error) { show({count,error:error.message}); return null; }
    }
    const run = new AbortController();
    run.count=count;
    current.current=run;
    if (count) show({ count, phase:latest.current.address?'preparing':'connecting' });
    return run;
  }
  function check(run) {
    run.signal.throwIfAborted();
    if (current.current !== run) throw new Error('Review cancelled.');
    run.walletId ??= latest.current.activeWalletId;
    assertTicketWallet(latest.current,run.payer,run.walletId);
    return latest.current;
  }
  function remember(items) {
    setRecords(previous => [...previous, ...items]);
  }
  async function protect(run, record, heading, explanation) {
    check(run);
    show(null);
    const valid = () => current.current === run && !run.signal.aborted;
    try {
      await boundedApproval(()=>new Promise((resolve,reject) => {
        setPrompt({
          heading, explanation,
          cancel: () => reject(new Error('Review cancelled. Nothing submitted for this step.')),
          proceed: () => { if (valid()) resolve(); },
          persist: record ? () => {
            if (!valid() || !saveDrawRecord(record)) return false;
            resolve();
            return true;
          } : null,
          exportOne: () => {
            if (!valid()) return false;
            try { downloadDrawFile(privateFile([record])); return true; }
            catch { return false; }
          },
        });
      }),120000,'Review expired. Check your backup before starting again.',run.signal);
      check(run);
      if (record) remember([record]);
    } finally {
      if (current.current === run) setPrompt(null);
    }
  }
  function review(run,plan,price) {
    check(run);
    return reviewTicket({run,plan,price,readWallet:()=>latest.current,show});
  }
  async function signAction(run,wire,indexes) {
    const signer=check(run);
    if (run.walletId==='CovexWeb' && !hostedWalletUsesFullTab(globalThis.window) && !signer.prepareWalletWindow())
      throw new Error('Allow the wallet window and review this action again.');
    const reply=await boundedApproval(()=>signer.signTransactionInputs(wire,indexes,null,run.signal),
      181000,'Wallet approval expired. Nothing was submitted.',run.signal);
    check(run);
    return reply;
  }
  function cancel() {
    const run = current.current;
    if (run?.submitting) return;
    current.current = null;
    run?.abort(new Error('Signature cancelled.'));
    show(null);
    setPrompt(null);
    return run ? (run.position || 1)-1 : null;
  }
  function finish(run, next = null) {
    if (current.current !== run) return false;
    current.current = null;
    run.abort();
    show(next);
    setPrompt(null);
    return true;
  }
  return { dialog, show, start, cancel, finish, review, check, prompt, records, remember, protect, signAction };
}
