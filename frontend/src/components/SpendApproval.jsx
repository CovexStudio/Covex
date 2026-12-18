import { useId, useLayoutEffect, useRef, useState } from 'react';
import { boundedApproval } from '../lib/signingRequest.js';
import { readTx } from '../lib/platform/api.js';
import { kas } from '../lib/platform/txSign.js';
import { addressFromScriptHex } from '../wallet/core/txReview.js';
import { ChainId } from './ChainId.jsx';
import './spendApproval.css';

const empty = { busy: '', message: '', error: '', retry: '', txid: '' };

// Keep one active operation for the form. A stale completion cannot clear a
// newer attempt. Posting a transaction is irreversible even if the UI closes.
export function useSpendApproval(identity) {
  const active = useRef(null);
  const [state, set] = useState(empty);
  useLayoutEffect(() => {
    set(empty);
    return () => {
      const current = active.current;
      active.current = null;
      current?.controller.abort(new Error('Account or spend changed.'));
    };
  }, [identity]);

  function cancel() {
    const current = active.current;
    if (!current || current.posting) return;
    current.controller.abort(new Error('Cancelled. Nothing was submitted.'));
  }
  async function run(kind, task) {
    if (active.current || state.txid) return;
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
      return boundedApproval(() => new Promise(resolve => {
        progress('Review the spend', { review: { summary, action, account, purpose, resolve } });
      }), 120000, 'Review expired. Check the amounts again to continue.', signal);
    }
    function commit(message) {
      // Only after this point can the request have side effects on the server.
      current.posting = true;
      progress(message);
    }
    const fetchImpl = (url, init) => {
      signal.throwIfAborted();
      return fetch(url, { ...init, signal });
    };
    try {
      progress('Preparing request');
      const result = await task({ signal, progress, wait, review, commit, fetchImpl });
      if (active.current === current) set({ ...empty, ...result });
    } catch (e) {
      controller.abort(e);
      if (active.current !== current) return;
      const txid = e?.outcomeUnknown && e.txid;
      set({ ...empty, retry: current.posting ? '' : kind,
        error: txid ? 'Submission is uncertain. Check the transaction before doing anything else. Do not send it again.'
          : e?.message || 'Could not complete the request. Check your connection.',
        txid: txid || '' });
    } finally {
      if (active.current === current) active.current = null;
    }
  }
  return { ...state, cancel, run, reset: () => { if (!active.current && !state.txid) set(empty); } };
}

function Review({ data, cancel }) {
  const dialog = useRef(null);
  const heading = useId();
  useLayoutEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => { el.close(); };
  }, []);
  const { summary, action, account, purpose, resolve } = data;
  const delta = summary.toWallet - summary.walletInputs;
  return (
    <dialog ref={dialog} className="cv-spend-review" aria-labelledby={heading}
      onCancel={e => { e.preventDefault(); cancel(); }}>
      <div className="cv-spend-scroll">
        <div className="cv-spend-heading"><p className="cv-spend-network">Kaspa mainnet</p><button type="button" aria-label="Close spend review" onClick={cancel}>×</button></div>
        <h2 id={heading} tabIndex={-1} autoFocus>Review this spend</h2>
        <p>{purpose}</p>
        <dl>
          <div><dt>Network fee</dt><dd>{kas(summary.networkFee)}</dd></div>
          {account && <>
          <div><dt>Wallet inputs</dt><dd>{kas(summary.walletInputs)}</dd></div>
          <div><dt>To your wallet</dt><dd>{kas(summary.toWallet)}</dd></div>
          <div className="cv-spend-net"><dt>Wallet balance change</dt><dd>{delta < 0n ? '−' : '+'}{kas(delta < 0n ? -delta : delta)}</dd></div>
          </>}
        </dl>
        {account && <details><summary>Signing account</summary><code>{account}</code></details>}
        {summary.rows.map(row => (
          <details key={row.n}>
            <summary>{kas(row.sompi)} to {row.to}</summary>
            <code>{addressFromScriptHex(row.spk) || row.spk}</code>
          </details>
        ))}
        {summary.rows.some(row => row.to.includes('script') || row.to.includes('covenant')) &&
          <p>Script outputs can lock funds. Verify the contract conditions before approval.</p>}
      </div>
      <div className="cv-spend-actions">
        <button type="button" className="cs-btn cs-btn-ghost" onClick={cancel}>Cancel</button>
        <button type="button" className="cs-btn cs-btn-solid" onClick={() => resolve(true)}>{action}</button>
      </div>
    </dialog>
  );
}

function TransactionStatus({ txid }) {
  const [status, set] = useState('');
  const [reading, setReading] = useState(false);
  async function refresh() {
    if (reading) return;
    setReading(true);
    try {
      const tx = await boundedApproval(() => readTx(txid), 12000, 'Lookup timed out.');
      set(tx.accepted ? 'The Kaspa index reports this transaction accepted on chain.' : 'Not confirmed on chain. Check again later.');
    } catch {
      set('Confirmation unavailable. The public index may be delayed. Do not send it again.');
    } finally { setReading(false); }
  }
  return <div className="cv-spend-status">
    <ChainId value={txid} />
    <button className="cs-btn cs-btn-ghost" type="button" disabled={reading} onClick={refresh}>{reading ? 'Checking…' : 'Check confirmation'}</button>
    <p role="status">{status}</p>
  </div>;
}

export function SpendFeedback({ flow, retry, reconnect }) {
  return (
    <div className="cv-spend-feedback">
      {flow.review && <Review data={flow.review} cancel={flow.cancel} />}
      {flow.message && <p role="status">{flow.message}</p>}
      {flow.error && <p role="alert">{flow.error}</p>}
      {flow.txid && <TransactionStatus key={flow.txid} txid={flow.txid} />}
      {flow.busy && !flow.review && !flow.posting && <button type="button" className="cs-btn cs-btn-ghost" onClick={flow.cancel}>Cancel</button>}
      {flow.error && !flow.txid && <div className="cv-spend-actions">
        {flow.retry && retry && <button type="button" className="cs-btn cs-btn-solid" onClick={() => retry(flow.retry)}>Retry Sign</button>}
        {reconnect && <button type="button" className="cs-btn cs-btn-ghost" onClick={reconnect}>Reconnect Wallet</button>}
        <button type="button" className="cs-btn cs-btn-ghost" onClick={flow.reset}>Reset</button>
      </div>}
    </div>
  );
}
