import { useState } from 'react';
import { mainnetCreator } from '../../lib/eventDiscovery.js';
import { eventIdentifier, REPORT_REASONS, reportPreview, useEventMutes } from '../../lib/eventProtection.js';
import './eventProtection.css';

export default function EventProtection({project,evidence,save}) {
  const enabled=eventIdentifier(project?.id);
  const {ids,message,setMute}=useEventMutes(enabled);
  const [reason,select]=useState('');
  const [error,warn]=useState('');
  if(!enabled)return null;
  const muted=!!ids?.has(project.id);
  const address=mainnetCreator(project.owner_address);
  const preview=reportPreview(project,evidence,reason);
  function download() {
    if(!preview)return;
    try {
      save('event-'+project.id+'-report.json',preview,'application/json');
      warn('');
    } catch { warn('Download unavailable. You can copy the preview manually.'); }
  }
  return <details className="ev-protection">
    <summary>Creator, mute &amp; report</summary>
    <p>{evidence.proof===true?'Record signer':'Listed creator · unverified'}</p>
    <bdi dir="ltr">{address||'Address unavailable'}</bdi>
    <p>A signature checks the record against a key. Independently check the creator’s identity, media rights and spending rules.</p>
    <button type="button" onClick={()=>setMute(project.id,!muted)}>{muted?'Unmute in Explore':'Mute in Explore'}</button>
    <p>Hides this event from Explore cards and catalog results on this browser only. Saved IDs and direct links stay available.</p>
    <span role="status">{message}</span>
    <label>Prepare a local report
      <select value={reason} onChange={e=>{select(e.target.value);warn('');}}>
        <option value="">Choose a concern</option>
        {Object.entries(REPORT_REASONS).map(([id,label])=><option key={id} value={id}>{label}</option>)}
      </select>
    </label>
    {preview&&<>
      <p>Review the complete file below. Hashes identify published metadata. No file contents or wallet details are included.</p>
      <pre dir="ltr" tabIndex={0} aria-label="Report preview">{preview}</pre>
      <button type="button" onClick={download}>Download report</button>
      {error&&<p role="alert">{error}</p>}
    </>}
    <p>Nothing is sent to Covex. To request review, send the file yourself to the <a href="/terms" target="_blank" rel="noopener noreferrer">contact in Terms</a>. Never include keys or recovery words.</p>
  </details>;
}
