import { useLayoutEffect, useRef, useState } from 'react';
import { normalizeNetworkId } from './walletProviderCore.js';
import { boundedApproval } from './signingRequest.js';

const empty = { busy: '', message: '', error: '', retry: '', txid: '' };

// Keep one active operation for the form. A stale completion cannot clear a
// newer attempt. Posting a transaction is irreversible even if the UI closes.
export function useSpendApproval(identity, wallet) {
  const active = useRef(null);
  const scope = useRef(null);
  const [owner, setOwner] = useState({ identity });
  const [state, set] = useState(empty);
  // Only public transaction IDs and the submission status survive a temporary
  // account switch. Requests, signed bytes and reviews never enter the ledger.
  // The persistent, cross-tab guard remains the submitter's outpoint reservation.
  const [receipts, setReceipts] = useState(() => new Map());
  const receipt = receipts.get(identity);
  // Reset the visible state before rendering a different account. Each return
  // to an account gets its own token so A → B → A cannot revive old callbacks.
  if (owner.identity !== identity) {
    setOwner({ identity });
    set(empty);
  }
  useLayoutEffect(() => {
    scope.current = owner;
    return () => {
      scope.current = null;
      const current = active.current;
      active.current = null;
      current?.controller.abort(new Error('Account or spend changed.'));
    };
  }, [owner]);

  function cancel() {
    const current = active.current;
    if (scope.current !== owner || !current || current.posting) return;
    current.controller.abort(new Error('Cancelled. Nothing was submitted.'));
  }
  async function run(kind, task) {
    if (scope.current !== owner || active.current || receipt || state.txid) return;
    const controller = new AbortController();
    const { signal } = controller;
    const current = { controller, posting: false };
    active.current = current;
    function progress(message, fields = {}) {
      signal.throwIfAborted();
      set({ ...empty, busy: kind, message, posting: current.posting, ...fields });
    }
    function wait(message, fn, ms = 20000) {
      progress(message);
      return boundedApproval(fn, ms, message + ' timed out. Check your connection and try again.', signal);
    }
    async function review(summary, action, account, purpose) {
      if (wallet?.networkMismatch || (wallet?.appNetwork && normalizeNetworkId(wallet.appNetwork) !== 'mainnet')) {
        throw new Error('Switch Covex and your wallet to Kaspa mainnet before reviewing this spend.');
      }
      return boundedApproval(() => new Promise(resolve => {
        progress('Review the spend', { review: { summary, action, account, purpose, resolve } });
      }), 120000, 'Review expired. Check the amounts again to continue.', signal);
    }
    function commit(message) {
      // Only after this point can the request have side effects on the server.
      current.posting = true;
      progress(message);
      // Lock the form on a rapid switch away and back, even while the first
      // request is still settling and no transaction ID is available yet.
      const pending = { ...empty, busy: kind, message, posting: true };
      setReceipts(previous => new Map(previous).set(identity, pending));
    }
    const fetchImpl = (url, init) => {
      signal.throwIfAborted();
      return fetch(url, { ...init, signal });
    };
    function settle(result) {
      const completed = { ...empty, ...result };
      if (current.posting) {
        const { txid, message, error } = completed;
        setReceipts(previous => {
          const next = new Map(previous);
          if (txid) next.set(identity, { ...empty, txid, message, error });
          else next.delete(identity);
          return next;
        });
      }
      if (active.current === current) set(completed);
    }
    try {
      progress('Preparing request');
      const result = await task({ signal, progress, wait, review, commit, fetchImpl });
      if (!current.posting) signal.throwIfAborted();
      settle(result);
    } catch (e) {
      controller.abort(e);
      const txid = e?.outcomeUnknown && e.txid;
      settle({ retry: current.posting ? '' : kind,
        error: txid ? 'Submission is uncertain. Check the transaction before doing anything else. Do not send it again.'
          : e?.message || 'Could not complete the request. Check your connection.',
        txid: txid || '' });
    } finally {
      if (active.current === current) active.current = null;
    }
  }
  function reset() {
    if (scope.current === owner && !active.current && !receipt && !state.txid) set(empty);
  }
  return { ...(receipt && !state.busy ? receipt : state), cancel, run, reset };
}
