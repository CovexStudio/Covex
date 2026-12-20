import { useEffect, useState, useRef, useLayoutEffect } from 'react';
import { readDraft } from './ideApi.js';
import { staticLook } from './ideLifecycle.js';
import { getProject } from '../../lib/platform/api.js';
import { fingerprint, publicFiles, publishedBytes, creatorProof } from '../../lib/platform/publication.js';

// A mark generated from the public ID, never a depiction of the interface.
function ProjectMark({id}) {
  const tones=['#47ebcc','#90f4df','#31cbb3','#159c92','#1a746f','#235552'];
  const seed=fingerprint(id);
  const n=i=>parseInt(seed[i%seed.length],16);
  const cells=[];
  for(let i=0;i<7;i++)for(let j=0;j<7;j++){
    const k=i*7+j, r=Math.abs(i-3)+Math.abs(j-3);
    const x=260+(i-j)*32, y=55+(i+j)*17;
    if((r>=4 && n(k)<9) || (r>1 && n(k+5)===0))continue;
    const h=7+(n(k+2)%4)*5;
    cells.push(<g key={k} transform={`translate(${x} ${y-h})`}>
      <path fill="#0b6662" d={`M-30 0L0 16v${h}l-30 -16Z`}/>
      <path fill="#104641" d={`M30 0L0 16v${h}l30 -16Z`}/>
      <path fill={tones[(n(k)+r)%6]} d="M-30 0L0 -16L30 0L0 16Z"/>
      <path fill="#fff" opacity=".12" d="M-30 0L0 -16V16Z"/>
    </g>);
  }
  return <svg viewBox="0 0 520 300" role="img" aria-label="Geometric mark generated from the project ID">{cells}</svg>;
}

async function publicationPreview(row,owner,signal) {
  const p=await getProject(row.event,{signal});
  if (p?.owner_address!==owner || p.id!==row.event || creatorProof(p)!==true ||
      !p.record.roots?.some(root=>root.covenant_id===row.id)) return '';
  const manifest=publicFiles(p);
  const entry=p.record.ui.entry;
  const subset=manifest.filter(f=>f.path===entry || f.path.endsWith('.css'));
  if (!entry.endsWith('.html') || subset.length>6 || subset.reduce((n,f)=>n+f.size,0)>512000) return '';
  const files=Object.create(null);
  for (const {path} of subset) {
    const bytes=await publishedBytes(p,path,signal);
    files[path===entry?'index.html':path]={text:new TextDecoder().decode(bytes)};
  }
  return staticLook(files);
}

export default function ProjectPreview({row,owner}) {
  const identity=JSON.stringify([row.id,row.event,owner]);
  return <Thumbnail key={identity} id={row.id} event={row.event} local={row.local} owner={owner}/>;
}

function Thumbnail({id,event,local,owner}) {
  const [snapshot,show]=useState(null);
  const surface=useRef(null);
  useLayoutEffect(()=>{
    const box=surface.current;
    if (!snapshot || !box || typeof ResizeObserver==='undefined') return;
    const observer=new ResizeObserver(([entry])=>box.style.setProperty('--thumb',entry.contentRect.width/1024));
    observer.observe(box);
    return ()=>observer.disconnect();
  },[snapshot]);
  useEffect(()=>{
    const request=new AbortController();
    const timer=setTimeout(()=>request.abort(),12000);
    async function read(){
      if(event) {
        const html=await publicationPreview({event,id},owner,request.signal);
        if(html && !request.signal.aborted) show({html,label:'Published · static preview'});
      } else if(local) {
        const draft=readDraft(id);
        if(!draft?.files?.['index.html'] || (draft.meta?.covenant?.owner && draft.meta.covenant.owner!==owner))return;
        const files=Object.fromEntries(Object.entries(draft.files).filter(([k])=>k==='index.html'||k.endsWith('.css')).map(([path,text])=>[path,{text}]));
        const html=staticLook(files);
        if(html && html.length<=512000)show({html,label:'Saved design · static preview'});
      }
    }
    read().catch(()=>{}).finally(()=>clearTimeout(timer));
    return ()=>{clearTimeout(timer);request.abort();};
  },[id,event,local,owner]);
  return <div ref={surface} className="project-preview">{snapshot ?
    <><iframe sandbox="" inert tabIndex={-1} title={snapshot.label} referrerPolicy="no-referrer" srcDoc={snapshot.html}/><small>{snapshot.label}</small></> :
    <ProjectMark id={id}/>}</div>;
}
