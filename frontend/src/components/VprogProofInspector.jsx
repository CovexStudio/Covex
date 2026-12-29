import { useMemo, useRef, useState } from 'react';
import { exportComparison, inspectReceipt, proofReadiness, RECEIPT_LIMIT } from '../lib/vprogVerification.js';

export default function VprogProofInspector({project}) {
  const request = useRef(0);
  const [record,setRecord] = useState(null);
  const [message,setMessage] = useState('');
  const comparison = useMemo(() => {
    try { return exportComparison(project); } catch { return null; }
  }, [project]);
  const result = useMemo(() => record ? inspectReceipt(record.raw,project) : null, [record,project]);
  const readiness = proofReadiness();

  async function load(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    const generation = ++request.current;
    event.target.value = '';
    setRecord(null);
    if (!file.size || file.size > RECEIPT_LIMIT) {
      setMessage('Select a nonempty record up to 256 KiB. Keep the original file.');
      return;
    }
    setMessage('Reading the record on this device.');
    try {
      const raw = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer());
      if (request.current !== generation) return;
      setRecord({raw});
      setMessage('');
    } catch {
      if (request.current === generation) setMessage('Cannot read this UTF-8 record. Keep the original file.');
    }
  }

  return (
    <div className="space-y-4 text-sm leading-relaxed" data-testid="vprog-proof">
      <p>{readiness.reason} {readiness.nextCheck}</p>
      <p>Compare a local record with the open project. Files stay on this device. Choose a public record without keys or private data.</p>
      {comparison ? (
        <a className="cx-btn cx-btn-ghost" download="local-comparison.json"
          href={'data:application/json;charset=utf-8,' + encodeURIComponent(comparison)}>Save local comparison</a>
      ) : <p>Resolve the project or history errors before exporting a comparison.</p>}
      <label className="block">
        Inspect a record
        <input className="mt-2 block min-h-11 w-full min-w-0 max-w-full" type="file" accept=".json,application/json" onChange={load} />
      </label>
      <div role="status" aria-atomic="true">
        {message && <p>{message}</p>}
        {result && <>
          <p>{result.matched ? 'Local history matches.' : result.reason}</p>
          <p>Provider claim is {result.providerClaim}. Independent verification is unavailable. No settlement.</p>
        </>}
      </div>
      {record && <button className="cx-btn cx-btn-ghost" type="button" onClick={()=>setRecord(null)}>Clear imported record</button>}
    </div>
  );
}
