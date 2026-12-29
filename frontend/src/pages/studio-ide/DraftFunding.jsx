import { useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { readDraftCovenant } from '../../lib/platform/studioDrafts.js';
import { isRemix } from '../../lib/platform/remixDraft.js';
import { listMine } from '../../lib/platform/myCovenants.js';
import { fundedIdentity, transferPage } from './fundedWorkspace.js';
import { readDraft, localFiles } from './ideApi.js';
import { compileForFunding } from './ideChain.js';
import BuildCustomFund from '../../components/BuildCustomFund.jsx';
import RemixReview from './RemixReview.jsx';
import { writeZip } from './ideZip.js';
import { pathOk } from '../../lib/platform/bundle.js';

function exportDraft(id, draft) {
  const files = localFiles(readDraft(id));
  const data = Object.fromEntries(Object.entries(files).filter(([path]) => pathOk(path))
    .map(([path, file]) => [path, file.text ?? file.bytes]));
  const anchor = document.createElement('a');
  const bytes = writeZip(data);
  anchor.href = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
  anchor.download = (draft.contract || 'saved') + '-page.zip';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(anchor.href), 5000);
}

export default function DraftFunding() {
  const [query] = useSearchParams();
  const id = query.get('draft') || '';
  return <ReviewDraft key={id} id={id} />;
}

function ReviewDraft({ id }) {
  const draft = readDraftCovenant(id);
  const [review, setReview] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!draft) return <main className="studio-restore"><h1>Draft unavailable</h1><p>Open this link in the browser where you saved the draft.</p><Link to="/build">Return to Build</Link></main>;
  const funded = draft.funded_as || fundedIdentity(listMine().find(row => row.draft_id === id));
  if (funded) return <Navigate to={'/studio/w/' + funded} replace />;
  // A refresh after POST must restore the receipt instead of going back to
  // editable remix parameters. Recompilation only identifies the original lock.
  let interrupted = true;
  try { interrupted = localStorage.getItem('covex:studio-funding:' + id)!==null; } catch { /* Cannot rule out an earlier request. */ }
  const remix = isRemix(id) && !interrupted;
  if (remix && !review) return <RemixReview id={id} draft={draft} onReady={setReview} />;
  const compile = async () => {
    setBusy(true); setError('');
    try {
      const language = draft.artifact?.language || 'silverscript';
      const result = await compileForFunding(draft.source, draft.constructor_args, language);
      if (draft.artifact?.script_hex && draft.artifact.script_hex !== result.script_hex) throw new Error('The saved script changed. Open the source in Build and review the new compilation.');
      setReview({ result, source: draft.source });
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  return <main className="studio-restore">
    <Link to="/build">Back to Build</Link>
    <h1>{draft.contract || 'Saved covenant'}</h1>
    {interrupted ? <p role="status">A funding request was recorded. Connect the original account and check the transaction. Do not send it again.</p> :
      <p>Your original design stays saved. You can design a copy before funding. Publishing requires separate approval.</p>}
    {!interrupted && <Link className="ide-btn" to={'/studio/w/'+id}>Design a local copy</Link>}
    {readDraft(id)?.files?.['index.html'] && <button className="ide-btn" type="button" onClick={() => { try { exportDraft(id, draft); } catch { setError('Could not export this design. Check your saved files.'); } }}>Download saved design</button>}
    <details open={!review}><summary>Covenant source</summary><pre tabIndex={0}>{draft.source}</pre></details>
    {error && <p role="alert">{error}</p>}
    {review ? <>
      <button className="ide-btn" type="button" onClick={() => setReview(null)}>Review rules again</button>
      <BuildCustomFund draftId={id} source={review.source} compiled={{result:review.result, stale:false}}
        resumeOnly={interrupted} onFunded={(txid, entry) => { if (txid === entry?.txid) transferPage(id, entry); }} />
    </> : <button className="ide-btn ide-btn-mint" type="button" disabled={busy} onClick={compile}>{busy ? 'Compiling' : interrupted ? 'Recover funding status' : 'Compile for review'}</button>}
  </main>;
}
