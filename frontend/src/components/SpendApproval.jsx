import { useId, useLayoutEffect, useRef, useState } from 'react';
import { boundedApproval } from '../lib/signingRequest.js';
import { readTx } from '../lib/platform/api.js';
import { kas } from '../lib/platform/txSign.js';
import { addressFromScriptHex } from '../wallet/core/txReview.js';
import { ChainId } from './ChainId.jsx';
import './spendApproval.css';

function Review({ data, cancel }) {
  const dialog = useRef(null);
  const heading = useId();
  useLayoutEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => { el.close(); };
  }, []);
  const { summary, action, account, purpose, resolve } = data;
  const changeNote = summary.amountChanges?.length ? heading + '-changes' : undefined;
  const delta = summary.toWallet - summary.walletInputs;
  const scriptOutput = summary.rows.some(row => row.to.includes('script') || row.to.includes('covenant'));
  return (
    <dialog ref={dialog} className="cv-spend-review" aria-labelledby={heading} aria-describedby={changeNote}
      onCancel={e => { e.preventDefault(); cancel(); }}>
      <div className="cv-spend-scroll">
        <div className="cv-spend-heading"><p className="cv-spend-network">Kaspa mainnet</p><button type="button" aria-label="Close spend review" onClick={cancel}>×</button></div>
        <h2 id={heading} tabIndex={-1} autoFocus>Review this spend</h2>
        <p>{purpose}</p>
        {changeNote && <div id={changeNote} className="cv-spend-warning" role="note">
          {summary.amountChanges.map(({ n, before, after }) => (
            <div key={n}>Output {n} changed from {kas(before)} to {kas(after)}.</div>
          ))}
        </div>}
        {(summary.reviewNote || scriptOutput) && <div className="cv-spend-warning" role="note">
          {summary.reviewNote && <div>{summary.reviewNote}</div>}
          {scriptOutput && <div>Script outputs can lock funds. Verify the contract conditions before approval.</div>}
        </div>}
        <dl>
          <div><dt>Network fee</dt><dd>{kas(summary.networkFee)}</dd></div>
          {account && <>
          <div><dt>Wallet inputs</dt><dd>{kas(summary.walletInputs)}</dd></div>
          <div><dt>To your wallet</dt><dd>{kas(summary.toWallet)}</dd></div>
          <div className="cv-spend-net"><dt>Wallet balance change</dt><dd>{delta < 0n ? '−' : '+'}{kas(delta < 0n ? -delta : delta)}</dd></div>
          </>}
        </dl>
        {account && <div>Signing account<code className="cv-spend-account" dir="ltr">{account}</code></div>}
        {summary.rows.map(row => (
          <details key={row.n}>
            <summary>{kas(row.sompi)} to {row.to}</summary>
            <code>{addressFromScriptHex(row.spk) || row.spk}</code>
          </details>
        ))}
      </div>
      <div className="cv-spend-actions">
        <button type="button" className="cs-btn cs-btn-ghost" onClick={cancel}>Cancel</button>
        <button type="button" className="cs-btn cs-btn-solid" onClick={() => resolve(true)}>{action}</button>
      </div>
    </dialog>
  );
}

function TransactionStatus({ txid, message, error }) {
  const [status, set] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [reading, setReading] = useState(false);
  async function refresh() {
    if (reading) return;
    setReading(true);
    try {
      const tx = await boundedApproval(() => readTx(txid), 12000, 'Lookup timed out.');
      setConfirmed(!!tx.accepted);
      set(tx.accepted ? 'The Kaspa index reports this transaction accepted on chain.' : 'Not confirmed on chain. Check again later.');
    } catch {
      set('Confirmation unavailable. The public index may be delayed. Do not send it again.');
    } finally { setReading(false); }
  }
  // Once the index reports acceptance, replace the earlier uncertainty or
  // pending text. The original txid still locks resubmission in the form.
  return <div className="cv-spend-status">
    {!confirmed && error && <p role="alert" className="cv-spend-warning">{error}</p>}
    {!confirmed && message && <p role="status">{message}</p>}
    <ChainId value={txid} />
    <button className="cs-btn cs-btn-ghost" type="button" disabled={reading} onClick={refresh}>{reading ? 'Checking' : 'Check confirmation'}</button>
    <p role="status">{status}</p>
  </div>;
}

export function SpendFeedback({ flow, retry, reconnect }) {
  return (
    <div className="cv-spend-feedback">
      {flow.review && <Review data={flow.review} cancel={flow.cancel} />}
      {flow.message && !flow.txid && <p role="status">{flow.message}</p>}
      {flow.error && !flow.txid && <p role="alert">{flow.error}</p>}
      {flow.txid && <TransactionStatus key={flow.txid} txid={flow.txid} message={flow.message} error={flow.error} />}
      {flow.busy && !flow.review && !flow.posting && <button type="button" className="cs-btn cs-btn-ghost" onClick={flow.cancel}>Cancel</button>}
      {flow.error && !flow.txid && <div className="cv-spend-actions">
        {flow.retry && retry && <button type="button" className="cs-btn cs-btn-solid" onClick={() => retry(flow.retry)}>Retry Sign</button>}
        {reconnect && <button type="button" className="cs-btn cs-btn-ghost" onClick={reconnect}>Reconnect Wallet</button>}
        <button type="button" className="cs-btn cs-btn-ghost" onClick={flow.reset}>Reset</button>
      </div>}
    </div>
  );
}
