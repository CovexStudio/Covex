import { useState, useMemo, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { reserveDesignReview, createLocalDesign } from '../../lib/platform/studioDraftProject.js';
import { inspectionQueue, inputValues, localSignature, programFingerprint } from './localProgram.js';
import { freezeReview, resumeReview } from './localReview.js';
import { compileForFunding } from './ideChain.js';

export default function LocalProgram({id,design,update,state,saves,review,setReview,network}) {
  const navigate=useNavigate();
  const program=design.program;
  const signature=useMemo(()=>localSignature(program),[program]);
  const inputs=signature?inputValues(program,signature):[];
  const fingerprint=useMemo(()=>programFingerprint(program),[program]);
  const [report,setReport]=useState(null);
  const [error,warn]=useState('');
  const [queue]=useState(()=>inspectionQueue(compileForFunding,setReport));
  const [preparing,setPreparing]=useState(false);
  useEffect(()=>()=>queue.cancel(),[queue,fingerprint]);
  const current=report?.fingerprint===fingerprint ? report : null;
  if (report?.busy && !current) setReport(null);
  const silver=program.language==='silverscript';
  async function handoff() {
    setPreparing(true);
    warn('');
    try {
      let frozen=review;
      if (!frozen) {
        if (saves.unsaved()) throw Error('Finish saving before preparing a review.');
        const revision=saves.revision();
        const snapshot=freezeReview(design,current,revision);
        frozen=await reserveDesignReview(id,revision,snapshot);
        setReview(frozen);
        if (frozen.id!==snapshot.id || saves.unsaved() || saves.revision()!==revision) {
          throw Error('A saved copy already exists. Review the saved version separately.');
        }
      }
      navigate(resumeReview(frozen));
    } catch (reason) { warn(reason.message); }
    finally { setPreparing(false); }
  }
  return <details className="local-message local-inspect">
    <summary>{program.language==='script'?'Assemble and inspect':'Inputs and review'}{report && !current?' · source changed':''}</summary>
    {inputs.map((field,i)=><label key={field.name}>{field.name} · {field.type}
      {field.type==='int'? <input inputMode="text" maxLength={21} value={field.value} onChange={event=>{
        const value=event.target.value;
        if (/^-?\d{0,20}$/.test(value)) update({program:{...program,inputs:inputs.map((p,n)=>i===n?{...p,value}:p)}});
      }}/> : <select value={field.value} onChange={event=>{
        update({program:{...program,inputs:inputs.map((p,n)=>i===n?{...p,value:event.target.value}:p)}});
      }}><option value="">Choose</option><option>true</option><option>false</option></select>}
    </label>)}
    {program.language==='script' ? <p>Assemble locally to inspect script bytes and the P2SH lock. No network request.</p> :
      !signature ? <p>Write a SilverScript contract with public integer or boolean inputs. Use Build for complex types or other languages.</p> :
        <p>Compile sends the exact SilverScript source and public constructor values to the Covex compiler. Keep secrets out of these fields. Your design files stay here.</p>}
    {(signature || program.language==='script') && <button className="ide-btn" disabled={current?.busy} type="button" onClick={()=>queue.run(program)}>
      {current?.busy?'Checking…':silver?'Send to compiler':'Assemble locally'}</button>}
    {report && !current && <p role="status">Source or inputs changed. Check the new version before review.</p>}
    {current?.error && <p role="alert">Source · {current.error}</p>}
    {current?.script && <>
      <p role="status">{current.compiler} · {current.script.length/2} bytes · execution unchecked</p>
      <p>Script <code>{current.script}</code></p>
      <p>Lock <code>{current.lock}</code></p>
      {!!current.entries.length && <p>Entries · {current.entries.join(', ')}</p>}
      {silver && !review && <p>Save a separate copy of the current source, inputs and design for review in Build. Funding and publication require separate approvals.</p>}
    </>}
    {review && <p>Build has a frozen copy of revision {review.revision}. Further edits stay here. To review a different rule, start an independent project with your edits.</p>}
    {(review || (current?.script && silver)) && <>
      {network==='mainnet' && state==='saved'? <button type="button" className="ide-btn" disabled={preparing} onClick={handoff}>
        {review?'Return to saved review':'Save copy for review in Build'}</button>:<p>Save changes and use the mainnet application to open the review.</p>}
      {review && state==='saved' && <button className="ide-btn" type="button" onClick={async()=>{
        try { const link=await createLocalDesign(design); if (!saves.unsaved()) navigate(link); }
        catch (reason) { warn(reason.message); }
      }}>Copy to new project</button>}
    </>}
    {error && <p role="alert">{error}</p>}
  </details>;
}
