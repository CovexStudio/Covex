import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { MAX_KIT, RECORD, openKit, readKit, replayKit, saveStep, termsFor } from '../lib/treasurySettlement.js';
import { vprogDenials } from '../lib/vprogPolicy.js';
import offlineChecker from '../lib/treasuryExit.py?raw';
import './activityCenter.css';
import './treasuryRehearsal.css';

const local = '/activity?rehearsal=treasury';
const recovery = '/recover?rehearsal=treasury';
const paths = {
  retain:'The treasury keeps all 1,000 credits. No allocation has been recorded.',
  return:'The treasury can reclaim the 250 reserved credits. A return would restore all 1,000 credits to its available balance.',
  received:'River Workshop holds 250 fictional credits in this local result. A second claim is blocked.',
  wait:'The receipt is missing. Keep the reservation and restore the exact ordered record before attempting an exit.',
};
const events = {
  review:'Reviewed', submit:'Submitted locally', receipt:'Ordered and applied locally',
  cancel:'Review cancelled', reprice:'Quote replaced', invalidate:'History invalidated',
};

function load(savedOnly=false) {
  try {
    const kit = readKit(window.localStorage,{savedOnly});
    return {kit,error:kit ? '' : 'No saved grant history was found. Open a public kit to check an exit.'};
  }
  catch { return {kit:null,error:'This browser could not read the saved rehearsal. Preserve local storage and open a backup kit to inspect it.'}; }
}

function Download({file, content, children}) {
  const [failed,setFailed] = useState(false);
  function download() {
    try {
      const url = URL.createObjectURL(new Blob([content],{type:file.endsWith('.json')?'application/json':'text/plain'}));
      const link = document.createElement('a');
      link.download = file;
      link.href = url;
      link.click();
      setTimeout(()=>URL.revokeObjectURL(url), 30000);
      setFailed(false);
    } catch { setFailed(true); }
  }
  return <>
    <button type="button" onClick={download}>{children}</button>
    {failed && <p role="alert">This browser blocked the download. Allow local downloads and try again.</p>}
  </>;
}

function Record({kit}) {
  const state = replayKit(kit);
  const last = state.receipts.at(-1) || kit.plan.history;
  return <>
    {state.pending && <div className="tr-notice" role="status">
      <strong>Submission uncertain</strong>
      <p>Intent <code>{state.pending.intent}</code> is missing its receipt. Do not repeat it. The original maximum of {state.pending.fee+state.pending.proofCost} sponsor credits remains reserved, including {state.pending.fee} in fees and {state.pending.proofCost} for proof work.</p>
    </div>}
    <h2>Checked local balances</h2>
    <dl className="tr-balances">
      <div><dt>Available</dt><dd>{state.available.toLocaleString('en-US')}</dd></div>
      <div><dt>Reserved</dt><dd>{state.reserved}</dd></div>
      <div><dt>River Workshop</dt><dd>{state.recipient}</dd></div>
    </dl>
    <p>The last checked record is <code>{last}</code>. The sponsor has spent {state.fees} on fees and {state.proofCosts} on proof work from a separate fictional budget.</p>
    {state.invalidated && <p role="status" className="tr-notice">The last ordered record was removed. Its effects and later reviews are invalid. Previous attempts still appear in the cost history.</p>}
  </>;
}

function History({kit}) {
  return <details>
    <summary>Review the saved activity</summary>
    <p>Mira and Leo approved grant 042. The model accepts two distinct votes. Only an ordered local receipt changes the balances.</p>
    {kit.events.length > 0 && <table><caption>Public rehearsal history</caption>
      <thead><tr><th>Order</th><th>Event</th><th>Reference</th></tr></thead>
      <tbody>{kit.events.map(row=><tr key={row.seq}>
        <td>{row.seq}</td>
        <td>{events[row.action]}<small>{new Date(row.at).toLocaleString()}</small></td>
        <td><code>{row.receipt || row.removed || row.intent || row.terms?.intent || 'Quote 2'}</code>
          {row.terms && <small>Fee {row.terms.fee}, proof {row.terms.proofCost}</small>}
        </td>
      </tr>)}</tbody>
    </table>}
    <p>Local execution follows the recorded order. No native guest ran, no proof was created or independently verified, and nothing settled on Kaspa. {vprogDenials['vProg.deposit'].observed}</p>
    <p>Model <code>{kit.plan.program}</code>, lane <code>{kit.plan.lane}</code>. History checksum <code>{kit.checksum}</code></p>
  </details>;
}

function Participant({kit,onChange,blocked}) {
  const state = replayKit(kit);
  const terms = termsFor(state);
  const [now,setNow] = useState(Date.now);
  const deadline = state.review?.expires;
  useEffect(()=>{
    if (!deadline) return;
    const timer=setTimeout(()=>setNow(Date.now()), Math.max(0,deadline-Date.now()));
    return ()=>clearTimeout(timer);
  },[deadline]);
  const expired = deadline && now >= deadline;
  const label = state.step === 0 ? 'Reserve 250 credits' : 'Deliver 250 credits';
  const action = (id,text,primary=false) => <button type="button" className={primary?'tr-action':''}
    disabled={blocked} onClick={()=>onChange(id)}>{text}</button>;
  return <section aria-label="Settlement rehearsal">
    <Record kit={kit}/>
    {terms ? <>
      <h2>{state.pending ? 'Check the missing receipt' : label}</h2>
      <p>{state.step === 0 ? 'Mira and Leo approved this request. A reservation sets credits aside without paying the recipient.' :
        'Delivery is a separate decision. It consumes the recorded reservation and assigns the credits to River Workshop.'}</p>
      <p>{state.pending && terms.revision !== state.pending.revision ? 'Replacement quote is for comparison only.' : 'This quote covers one step.'} The sponsor limit is <strong>{terms.fee + terms.proofCost} fictional credits</strong>, including {terms.fee} in fees and {terms.proofCost} for proof work.</p>
      {state.review && <p role="status">{expired ? 'Review expired. Check the current quote again.' :
        'This review covers one step for two minutes. Cancel any time before you simulate submission.'}</p>}
      {state.pending && <p>The restore action supplies the matching record from the example. It cannot verify a network transaction.</p>}
      <div className="tr-actions">
        {state.pending ? action('receipt','Restore simulated receipt',true) :
          state.review && !expired ? <>{action('submit','Simulate submission',true)}{action('cancel','Cancel review')}</> :
            action('review',state.step ? 'Review delivery' : 'Review reservation',true)}
        {state.revision === 1 && action('reprice','Simulate a cost change')}
      </div>
    </> : <p role="status">Both local steps have receipts. The fictional delivery is complete. No payment or proof was produced.</p>}
    <History kit={kit}/>
    {state.step > 0 && !state.pending && <details>
      <summary>Test a history change</summary>
      <p>Remove the latest synthetic receipt to replay from its predecessor. This invalidates dependent reviews and keeps the full history.</p>
      {action('invalidate','Remove latest receipt')}
    </details>}
  </section>;
}

export default function TreasuryRehearsal({recover=false}) {
  const [record,setRecord] = useState(()=>load(recover));
  const [busy,setBusy] = useState(false);
  const [uploaded,setUploaded] = useState(null);
  const [problem,setProblem] = useState('');
  const running = useRef(false);
  const upload = useRef(0);
  const kit = uploaded || (record.error ? null : record.kit);
  useEffect(()=>{
    const update = event => {
      if (event.key === RECORD || event.key === null) {
        upload.current++;
        setUploaded(null);
        setProblem('');
        setRecord(old=>({...old,error:'The saved rehearsal changed in another tab. Verify the latest receipt before continuing.'}));
      }
    };
    window.addEventListener('storage',update);
    return ()=>window.removeEventListener('storage',update);
  },[]);
  async function advance(action) {
    if (running.current || record.error || !record.kit || recover) return;
    running.current = true;
    setBusy(true);
    try {
      const next = await saveStep(record.kit,action,{storage:window.localStorage,locks:navigator.locks});
      setRecord({kit:next,error:''});
    } catch (error) {
      setRecord(old=>({...old,error:error.message || 'Unable to confirm this local step. Reload before continuing.'}));
    } finally { running.current=false; setBusy(false); }
  }
  async function inspect(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    const request = ++upload.current;
    setUploaded(null);
    setProblem('Reading the public kit on this device…');
    try {
      if (file.size > MAX_KIT) throw new Error('Choose a public kit under 128 KB.');
      // Do not silently replace an unresolved reservation with a valid
      // earlier export from the same public example.
      const incoming = openKit(await file.text(),{previous:record.kit});
      if (request === upload.current) { setUploaded(incoming); setProblem(''); }
    } catch (error) {
      if (request === upload.current) {
        event.target.value = '';
        setProblem(error.message || 'Unable to read the selected kit.');
      }
    }
  }
  return <div className="activity-center treasury-rehearsal">
    <header>
      <h1>{recover ? 'Check a treasury exit' : 'Rehearse a treasury grant'}</h1>
      <Link to="/studio?vprog=treasury">Open in Studio</Link>
    </header>
    <p className="tr-intro">Grant 042 requests 250 fictional credits for River Workshop. No wallet or funds are involved.</p>
    {recover && <section>
      <h2>Inspect a public kit</h2>
      <p>Select the rehearsal JSON file. It stays on this device and does not replace your saved history. Never use a private key or recovery phrase here.</p>
      <label className="tr-file">Public kit file
        <input type="file" accept=".json,application/json" onChange={inspect}/>
      </label>
      {problem && <p role="alert" className="tr-notice">{problem}</p>}
    </section>}
    {!uploaded && record.error && <section>
      <p className="tr-notice" role="alert">{record.error}</p>
      <button type="button" onClick={()=>setRecord(load(true))}>Check saved history</button>
    </section>}
    {!problem && kit && <>
      {recover ? <section>
        <p role="status">{uploaded?'Inspecting the selected file.':'Showing this browser’s local rehearsal.'}</p>
        <Record kit={kit}/>
        <h2>Permitted exit in the model</h2>
        <p>{paths[replayKit(kit).exit]}</p>
        <History kit={kit}/>
      </section> : <Participant kit={kit} onChange={advance} blocked={busy || !!record.error}/>}
    </>}
    <section>
      <h2>Check without Covex</h2>
      <p>Save both files together. With Python 3 installed, run the checker offline in that folder.</p>
      <code className="tr-command">python3 -I -S treasuryExit.py treasury-042.json</code>
      <p>The checker reconstructs fictional balances and exits. An older file can still be valid. Save the history checksum separately and add <code>--expect-history</code> followed by that checksum to check for changes. This cannot certify a payment.</p>
      <div className="tr-actions">
        {kit && !problem && (uploaded || !record.error) && <Download file="treasury-042.json" content={JSON.stringify(kit,null,2)}>Save public kit</Download>}
        <Download file="treasuryExit.py" content={offlineChecker}>Save offline checker</Download>
      </div>
      <Link to={recover?local:recovery}>{recover?'Return to the saved rehearsal':'Inspect the recovery path'}</Link>
    </section>
  </div>;
}
