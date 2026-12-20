import { useEffect, useState, useRef, useLayoutEffect } from 'react';
import { staticLook } from './ideLifecycle.js';
import { getProject } from '../../lib/platform/api.js';
import { fingerprint, publicFiles, publishedBytes, creatorProof } from '../../lib/platform/publication.js';

// Acyclic, left-to-right design generated solely from the public ID.
// It does not represent confirmations, transaction flow or live block data.
function ProjectMark({id}) {
  const seed = fingerprint(id);
  const digit = index => parseInt(seed[index % seed.length],16);
  const tones = ['#35dfc6','#68e9d8','#1f908c','#1a777c','#49bea8','#288687'];
  const nodes = [], edges = [];
  let previous = [];
  for (let col=0; col<7; col++) {
    const count = col===0 || col===6 ? 1 : 2 + digit(col)%3;
    const x = 35 + col*75;
    const next = Array.from({length:count}, (_,j) => {
      const k = col*5+j;
      const y = 142 + (j-(count-1)/2)*60 + (digit(7+k)-7)*1.6;
      const size = col===0 || col===6 ? 17 : 10 + digit(25+k)%7;
      const color = tones[digit(35+k)%tones.length];
      nodes.push(<g key={k} transform={`translate(${x} ${y}) scale(${size/16})`}>
        <path d="M-16 -7 0 2 16 -7V10L0 19 -16 10Z" fill="#125058"/>
        <path d="M-16 -7 0 2V19L-16 10Z" fill={color} opacity=".53"/>
        <path d="M-16 -7 0 -16 16 -7 0 2Z" fill={color}/>
      </g>);
      return y;
    });
    const tracks = Math.max(previous.length,next.length);
    for(let i=0;previous.length && i<tracks;i++) {
      const a = previous[Math.floor(i*previous.length/tracks)], b = next[Math.floor(i*next.length/tracks)];
      edges.push(<path key={col*5+i} d={`M${x-75} ${a} C${x-37} ${a} ${x-38} ${b} ${x} ${b}`}/>);
    }
    previous=next;
  }
  return <svg viewBox="0 0 520 284" role="img" aria-label="Project pattern generated from the ID">
    <g fill="none" stroke="#41958e" strokeWidth="1.7">{edges}</g>{nodes}
  </svg>;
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

export default function ProjectPreview({row,owner,draft}) {
  const identity=JSON.stringify([row.id,row.event,row.eventAt,draft?.at,owner]);
  return <Thumbnail key={identity} id={row.id} event={row.event} draft={draft} owner={owner}/>;
}

function Thumbnail({id,event,draft,owner}) {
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
      } else if(draft) {
        if(!draft?.files?.['index.html'] || (draft.meta?.covenant?.owner && draft.meta.covenant.owner!==owner))return;
        const files=Object.fromEntries(Object.entries(draft.files).filter(([k])=>k==='index.html'||k.endsWith('.css')).map(([path,text])=>[path,{text}]));
        const html=staticLook(files);
        if(html && html.length<=512000)show({html,label:'Saved design · static preview'});
      }
    }
    read().catch(()=>{}).finally(()=>clearTimeout(timer));
    return ()=>{clearTimeout(timer);request.abort();};
  },[id,event,draft,owner]);
  return <div ref={surface} className="project-preview">{snapshot ?
    <><iframe sandbox="" inert tabIndex={-1} title={snapshot.label} referrerPolicy="no-referrer" srcDoc={snapshot.html}/><small>{snapshot.label}</small></> :
    <ProjectMark id={id}/>}</div>;
}
