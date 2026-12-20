import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Upload, Download } from '../lib/routeIcons.js';
import { Link, useNavigate } from 'react-router-dom';
import { recentSources, sourcePath, encodeSource, newSourceDraft, readSourceFile, sourceAccept, sourceDownload } from '../lib/sourceProject.js';


function download(name, text) {
  const blob=new Blob([text],{type:name.endsWith('.json')?'application/json':'text/plain;charset=utf-8'});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');
  a.download=name;
  a.href=url;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url), 30000);
}

export default function SourceFiles({network, language, name, rename, source, page, states, witness, report, blocked}) {
  const file=useRef(null);
  const menu=useRef(null);
  const [history,list]=useState([]);
  useEffect(()=>{
    const close=e=>{
      if(!menu.current?.open)return;
      if(e.type==='keydown'){
        if(e.key!=='Escape')return;
        menu.current.querySelector('summary')?.focus();
      }else if(menu.current.contains(e.target))return;
      menu.current.open=false;
    };
    document.addEventListener('keydown',close);
    document.addEventListener('pointerdown',close);
    document.addEventListener('focusin',close);
    return ()=>{
      document.removeEventListener('keydown',close);
      document.removeEventListener('pointerdown',close);
      document.removeEventListener('focusin',close);
    };
  },[]);
  const navigate=useNavigate();
  const [reading, busy]=useState(false);
  const current=useRef(null);
  useLayoutEffect(()=>{
    current.current={network, language, source, page, states, witness, name, blocked};
    return ()=>{current.current=null;};
  },[network, language, source, page, states, witness, name, blocked]);
  async function open(e) {
    const input=e.target.files[0];
    e.target.value='';
    if(!input||reading||blocked) return;
    const start=current.current;
    busy(true);
    try {
      const file=await readSourceFile(input,network);
      if(!current.current) return;
      if(current.current!==start) throw Error('This project changed. Select the file again.');
      navigate(newSourceDraft(network,file));
    } catch (error) {
      if(current.current) report(error.message);
    } finally { if(current.current) busy(false); }
  }
  function save(bundle) {
    try {
      const {base,suffix,text}=sourceDownload({name,source,language});
      if(bundle) download(base+'.source.json',encodeSource({network,language,name,source,page,states,witness}));
      else download(base+suffix,text);
      report('');
    } catch(error) {report(error.message);}
  }
  if(rename)return <>
    <details className="bd-file" ref={menu} onToggle={e=>{if(e.currentTarget.open)list(recentSources(network));}}>
      <summary>File</summary>
      <div className="bd-menu">
        <label>Project name
          <input value={name} onChange={e=>rename(e.target.value)} aria-label="Source project name"
            maxLength={80} onBlur={()=>{if(!name.trim())rename('Untitled');}}/>
        </label>
        <button type="button" disabled={blocked||reading} onClick={()=>{
          try{navigate(newSourceDraft(network));}catch(e){report(e.message);}
        }}>New source project</button>
        <button type="button" disabled={!source.trim()} onClick={()=>save(false)}>Download active file</button>
        <button type="button" onClick={async()=>{
          try {
            await navigator.clipboard.writeText('Create public UTF-8 SilverScript (.sil), Argent (.arg) or raw Kaspa script (.asm or .hex), at most 100 KB. For a portable project use covex.source.v1 and preserve its network and exact source. Compute the integrity digest using the published encoder. Include no keys, private witnesses or credentials. Provide positive and rejecting simulations. https://github.com/CovexStudio/Covex/blob/main/docs/source-projects.md');
            report('Developer instructions copied.');
          }catch{report('Allow clipboard access to copy developer instructions.');}
          menu.current.open=false;
        }}>Copy developer instructions</button>
        {history.length>0&&<><small>Recent in this tab</small>
          {history.map(r=><Link key={r.id} to={sourcePath(r.id)} onClick={()=>{menu.current.open=false;}}>
            <span>{r.name}</span><small>{r.language}</small></Link>)}</>}
        <small>Export includes the current file{page?' and saved page data':''}. Keep private material out of your source.</small>
      </div>
    </details>
    <button type="button" disabled={blocked||reading} onClick={()=>file.current.click()}>
      <Upload size={15} aria-hidden="true"/>{reading?'Reading…':'Import'}</button>
    <input type="file" ref={file} hidden accept={sourceAccept} aria-label="Open a public source file" onChange={open}/>
    <button type="button" disabled={!source.trim()} onClick={()=>save(true)} title={source.trim()?undefined:"Add source before exporting"}><Download size={15} aria-hidden="true"/>Export</button>
  </>;
  return <>
    <button type="button" disabled={blocked||reading} onClick={()=>{
      try { navigate(newSourceDraft(network)); } catch(error) { report(error.message); }
    }}>New source project</button>
    <button type="button" disabled={blocked||reading} onClick={()=>file.current.click()}>
      {reading?'Reading file…':'Import source'}</button>
    <input type="file" ref={file} hidden accept={sourceAccept} aria-label="Open a public source file" onChange={open}/>
    {source.trim()&&<>
      <button type="button" onClick={()=>save(false)}>Download active file</button>
      <button type="button" onClick={()=>save(true)}>Export source project</button>
    </>}
    {blocked ? <small>Save a copy before opening another project.</small> :
      <small>Public source only. Exports include the current file{page?' and its page designs':''}{witness?.length?' with witness types only':''}. Leave out keys and private inputs.</small>}
  </>;
}
