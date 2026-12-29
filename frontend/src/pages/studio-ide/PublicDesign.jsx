import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { listProjects, getProject } from '../../lib/platform/api.js';
import { creatorProof, collectFiles, remixIssue } from '../../lib/platform/publication.js';
import { blankDesign, createLocalDesign, exportDesign } from '../../lib/platform/studioDraftProject.js';

function matches(project,id) {
  return project.id===id || project.record?.roots?.some(row=>row.covenant_id===id || row.txid===id);
}

// The only input here is the public URL ID. Never read or copy files from
// another owner's local storage, cloud workspace, session or wallet.
export default function PublicDesign({id}) {
  const navigate=useNavigate();
  const controller=useRef(null);
  const [project,setProject]=useState(null);
  const [status,report]=useState('');
  const [busy,setBusy]=useState(false);
  useEffect(()=>()=>controller.current?.abort(),[]);
  async function inspect(copy) {
    setBusy(true);
    report('');
    const request=new AbortController();
    controller.current=request;
    const signal=request.signal;
    const timer=setTimeout(()=>request.abort(),30000);
    try {
      if (!copy) {
        const list=await listProjects({},{signal});
        const found=list.find(row=>matches(row,id));
        if (!found) throw Error('This link has no listed public interface. Only the owner can open private files.');
        const publication=await getProject(found.id,{signal});
        if (!publication || publication.id!==found.id || !matches(publication,id) || creatorProof(publication)!==true) {
          throw Error('The publication could not be verified.');
        }
        signal.throwIfAborted();
        const issue=remixIssue(publication);
        if (issue) throw Error(issue);
        setProject(publication);
      } else {
        const bytes=await collectFiles(project,signal,()=>{});
        signal.throwIfAborted();
        const design=blankDesign('Copy of '+project.record.name);
        design.program.source=project.record.contracts[0].source;
        const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
        design.files=Object.fromEntries(Object.entries(bytes)
          .filter(([path])=>path.toLowerCase()!=='covex-data.json')
          .map(([path,data])=>[path,{text:decoder.decode(data)}]));
        exportDesign(design);
        const path=await createLocalDesign(design);
        if (!signal.aborted) navigate(path);
      }
    } catch (reason) { report(signal.aborted?'The public read timed out. Try again.':reason.message); }
    finally { clearTimeout(timer); setBusy(false); }
  }
  return <section>
    {project?<><h2>{project.record.name}</h2><p>Only published page files and source are copied. Connections, data providers, deployment and funding stay separate.</p>
      <details><summary>Published source</summary><pre>{project.record.contracts[0].source}</pre></details>
      <button className="ide-btn" disabled={busy} type="button" onClick={()=>inspect(true)}>Copy public design</button></>:
      <button className="ide-btn" disabled={busy} type="button" onClick={()=>inspect(false)}>Inspect published design</button>}
    {status && <p role="status">{status}</p>}
  </section>;
}
