import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { readIndexedTx } from '../../lib/platform/api.js';
import { historyStep } from '../../lib/covenantSpec/instanceProof.js';
import { hash, outputIndex, pointKey } from '../../lib/covenantSpec/indexedValues.js';
import { compareStep, priorPublication } from '../../lib/covenantSpec/eventReplay.js';
import { kasOfSompi } from '../../lib/covenantSpec/extract.js';
import { RecordedBoard } from './ChessReplay.jsx';
import './eventReplay.css';

const money = value => value == null ? 'Unknown' : kasOfSompi(value);
const amount = value => value == null ? 'Amount unavailable' : value + ' sompi';
const short = step => hash(step?.txid) ? step.txid.slice(0, 8) + '…:' + (step.index ?? '?') : 'Unknown output';

function Evidence({ step, steps, select, revisions }) {
  const view = compareStep(step, steps);
  if (!view) return <p>Cannot identify this exact indexed output.</p>;
  const { selected, totals, prev, current, changed, delta, stateChanged, successor } = view;
  const { record, index } = step;
  const { inputs, outputs, time } = record;
  const publication = priorPublication(revisions, time);
  return <>
    <p className="ev-status">{short(step)} · Accepted by index{time ? <> · <time dateTime={new Date(time).toISOString()}>
      {new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC' })} UTC
    </time></> : ''}</p>
    <dl className="ev-amounts">
      {prev && <div><dt>{prev.bound ? 'Previous event value' : 'Linked input value'}</dt><dd>{money(prev.value)}</dd></div>}
      <div><dt>Output #{index}</dt><dd>{money(selected.value)}</dd></div>
      {prev && <div><dt>{prev.bound ? 'Value change' : 'Output minus input'}</dt><dd>{delta != null && BigInt(delta) > 0n ? '+' : ''}{money(delta)}</dd></div>}
      <div><dt>Transaction fee</dt><dd>{money(totals.fee)}</dd></div>
    </dl>
    {totals.reason && <p>Fee unavailable. {totals.reason}</p>}
    {prev && <p>{prev.bound ? 'The indexed covenant links these outputs.' : 'The input reference alone cannot establish event continuity.'} Other outputs can affect the difference.</p>}
    {(prev?.script || current) && <div className="ev-transition">
      {prev?.script && <strong>{prev.script === selected.script ? 'Output lock unchanged' : 'Output lock changed'}</strong>}
      {(prev?.code || current) && <div>{prev?.code && prev.code.name !== current?.name && <span>{prev.code.name} → </span>}{current?.name || 'Unknown program'}</div>}
      {stateChanged != null && <div>{stateChanged ? 'State bytes changed' : 'State bytes unchanged'}{changed.length ? ' · ' + changed.join(', ') : ''}</div>}
    </div>}
    {current?.board && <details key={'board-' + pointKey(step)}>
      <summary>Review recorded board</summary>
      <RecordedBoard board={current.board} previous={prev?.code?.board}/>
    </details>}
    {prev?.code?.branch
      ? <p>Entry <strong>{prev.code.branch}</strong> matches the spending witness tag, previous lock and registered program. This view does not execute the script.</p>
      : !step.isOrigin && <p>Spending branch unavailable without a matching previous lock, witness and registered entry.</p>}
    {publication && <details>
      <summary>Publication log at block time</summary>
      <p>Latest earlier records in the available log. These dates cannot prove which interface anyone used.</p>
      {publication.deployment && <p>Project revision {publication.deployment.number} · {new Date(publication.deployment.time).toISOString()}</p>}
      {publication.upload && <p>Interface upload {publication.upload.number} · {new Date(publication.upload.time).toISOString()}</p>}
    </details>}
    <details key={pointKey(step)}>
      <summary>Transaction details · {record.truncated ? 'Partial list' : inputs.length + ' in, ' + outputs.length + ' out'}</summary>
      <dl className="ev-details">
        <div><dt>Transaction ID</dt><dd><code>{record.txid}</code></dd></div>
        <div><dt>Output lock #{index}</dt><dd><code>{selected.script}</code></dd></div>
        {selected.cid && <div><dt>Covenant ID</dt><dd><code>{selected.cid}</code></dd></div>}
        {prev?.code?.template && <div><dt>Previous script type</dt><dd><code>{prev.code.template}</code></dd></div>}
        {current?.template && <div><dt>Output script type</dt><dd><code>{current.template}</code></dd></div>}
        {totals.fee != null && <div><dt>All inputs − all outputs</dt><dd><code>{totals.totalIn} − {totals.totalOut} = {amount(totals.fee)}</code></dd></div>}
      </dl>
      {record.truncated && <p>Showing at most 256 inputs and 256 outputs. Totals unavailable.</p>}
      {inputs.map((input, i) => <div className="psrc-step" key={i}>
        <strong>Input #{input.position ?? '?'}{prev?.input === input && (prev.bound ? ' · Previous event output' : ' · Linked input')}</strong> · {amount(prev?.input === input ? prev.value : input.value)}
        <code>{input.txid && input.index != null ? pointKey(input) : 'Outpoint unavailable'}</code>
        {prev?.input === input && prev.index != null && <button type="button" onClick={() => select(prev.index)}>View previous output</button>}
      </div>)}
      {outputs.map((out, i) => <div className="psrc-step" key={i}>
        <strong>Output #{out.position ?? '?'}{out === selected ? ' · Selected' : ''}</strong> · {amount(out.value)}
        <code>{out.script || 'Lock unavailable'}</code>
      </div>)}
      {successor != null && <div className="psrc-step">
        <strong>Linked successor</strong>
        <code>{pointKey(steps[successor])}</code>
        <button type="button" onClick={() => select(successor)}>View linked successor</button>
      </div>}
    </details>
  </>;
}

// Studio records name outpoints, but do not include the full transactions.
// Keep one current read, scoped to this mounted selection. Never re-use a
// response after changing project, selection, or retrying a failed lookup.
function StudioOutput({ step, revisions }) {
  const [attempt, retry] = useState(0);
  const [state, set] = useState(null);
  const { txid, index, covenantId, label } = step;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => {
      controller.abort();
      set({ error: 'Transaction lookup timed out.' });
    }, 12000);
    set(null);
    const read = async () => {
      const tx = await readIndexedTx(txid, {
        fetchImpl: (url, opts) => fetch(url, { ...opts, signal, credentials: 'omit', redirect: 'error' }),
      });
      if (signal.aborted) return;
      if (tx.is_accepted !== true) return set({ error: 'Acceptance is unverified.' });
      const point = { txid, index };
      const hop = historyStep(tx, point, label === 'Funding' ? point : null, covenantId);
      set({ ...hop, txid });
    };
    read().catch(() => {
      if (!signal.aborted) set({ error: 'Could not verify the selected output.' });
    }).finally(() => clearTimeout(timer));
    return () => { controller.abort(); clearTimeout(timer); };
  }, [attempt, txid, index, covenantId, label]);
  if (!state) return <p role="status">Reading the selected transaction…</p>;
  if (state.error) return <div role="status"><p>{state.error}</p>
    <button type="button" onClick={() => retry(n => n + 1)}>Retry lookup</button></div>;
  return <Evidence step={state} steps={[state]} revisions={revisions} />;
}

export default function EventReplay({ steps, indexed, revisions }) {
  const [key, choose] = useState(null);
  const found = key == null ? -1 : steps.findIndex(s => pointKey(s) === key);
  const at = found >= 0 ? found : indexed ? steps.length - 1 : 0;
  const step = steps[at];
  const select = i => { if (steps[i]) choose(pointKey(steps[i])); };
  if (!step) return null;
  const valid = hash(step.txid) && outputIndex(step.index) != null;
  return <section className="ev-replay" aria-label="Recorded outputs">
    <div className="ev-heading">
      <strong>{indexed ? 'Output history' : 'Recorded outputs'}</strong>
      <span aria-live="polite">{at + 1} of {steps.length}</span>
    </div>
    <div className="ev-nav">
      <button type="button" aria-label="Previous record" disabled={at === 0} onClick={() => select(at - 1)}><ArrowLeft/></button>
      <select aria-label="Recorded output" value={at} onChange={e => select(Number(e.target.value))}>
        {steps.map((s, i) => <option value={i} key={i}>{i + 1}. {s.label}</option>)}
      </select>
      <button type="button" aria-label="Next record" disabled={at === steps.length - 1} onClick={() => select(at + 1)}><ArrowRight/></button>
    </div>
    {!valid ? <p>The transaction ID or output index is missing.</p>
      : indexed ? <Evidence step={step} steps={steps} select={select}/>
        : <StudioOutput key={[pointKey(step), step.covenantId, step.label].join('/')} step={step} revisions={revisions}/>}
    <p className="ev-note">Historical records can have gaps. {indexed ? '' : 'Funding and tracked outputs can belong to different paths. '}This view cannot establish current spendability, player identity or the interface used at the time.</p>
  </section>;
}
