import { sourceVisible } from '../lib/studioAssociation.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Upload, Download, FileCode, FileDown, BookOpen, ChevronRight, Plus } from '../lib/routeIcons.js';
import { Link, useNavigate } from 'react-router-dom';
import { recentSources, sourceLabel, sourcePath, encodeSource, newSourceDraft, readSourceFile, sourceAccept, sourceDownload } from '../lib/sourceProject.js';


// Calculate against the trigger, including when the virtual keyboard or
// zoom changes the visual viewport. Keep the menu in its scroll container.
function placeMenu(root) {
  const panel = root.querySelector('.bd-menu');
  const box = root.getBoundingClientRect();
  const view = window.visualViewport;
  const left = (view?.offsetLeft || 0) + 10;
  const right = left + (view?.width || window.innerWidth) - 20;
  const bottom = (view?.offsetTop || 0) + (view?.height || window.innerHeight);
  panel.style.maxWidth = Math.max(0, right - left) + 'px';
  const width = panel.offsetWidth;
  const x = box.left > window.innerWidth / 2 ? box.right - width : box.left;
  panel.style.left = (Math.max(left, Math.min(x, right - width)) - box.left) + 'px';
  panel.style.maxHeight = Math.max(104, bottom - box.bottom - 16) + 'px';
}

function download(name, text) {
  const blob=new Blob([text],{type:name.endsWith('.json')?'application/json':'text/plain;charset=utf-8'});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');
  a.download=name;
  a.href=url;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url), 30000);
}

export default function SourceFiles({owner,network, language, name, rename, source, page, states, witness, report, blocked}) {
  const file=useRef(null);
  const menu=useRef(null);
  const [draft,setDraft]=useState(null);
  const [invalid,setInvalid]=useState('');
  const [opened,setOpened]=useState(false);
  const mac=typeof navigator!=='undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  const modifier=mac?'⌘':'Ctrl+';
  function dismiss() {
    menu.current.open=false;
    menu.current.querySelector('summary').focus({preventScroll:true});
  }
  function finishRename() {
    if(draft===null)return true;
    try {
      const next=sourceLabel(draft);
      if(!next)throw Error('Enter a project name.');
      rename(next);
      setDraft(null);
      setInvalid('');
      return true;
    } catch (error) {
      setInvalid(error.message);
    }
  }
  function keys(event) {
    if(event.nativeEvent.isComposing)return;
    const root=menu.current;
    if(event.key==='Escape' && root.open){
      event.preventDefault();
      event.stopPropagation();
      setDraft(null);
      setInvalid('');
      // Blurring a text field normally commits its value.
      if(event.target.tagName==='INPUT')event.target.dataset.cancel='true';
      dismiss();
      return;
    }
    const direction=event.key==='ArrowDown'?1:event.key==='ArrowUp'?-1:0;
    if(!direction || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)return;
    event.preventDefault();
    root.open=true;
    const items=[...root.querySelectorAll('input,button:enabled,a[href]')];
    const index=items.indexOf(event.target);
    items[index<0?(direction>0?0:items.length-1):(index+direction+items.length)%items.length].focus();
  }
  useLayoutEffect(()=>{
    if(!opened)return;
    const root=menu.current;
    const place=()=>placeMenu(root);
    const viewport=window.visualViewport;
    place();
    window.addEventListener('resize',place);
    viewport?.addEventListener('resize',place);
    viewport?.addEventListener('scroll',place);
    return ()=>{
      window.removeEventListener('resize',place);
      viewport?.removeEventListener('resize',place);
      viewport?.removeEventListener('scroll',place);
    };
  },[opened]);
  const [history,list]=useState([]);
  const [recent,setRecent]=useState(null);
  const [examples,show]=useState(null);
  const [pending,loading]=useState(false);
  const applications=recent && recent.network===network ? recent.files : [];
  function refresh() {
    list(recentSources(network).filter(row=>sourceVisible(owner,network,row.id)));
    import('../lib/studioBundle.js').then(({recentApplications})=>{
      if(current.current?.network===network) setRecent({network,files:recentApplications(network)});
    }).catch(()=>{if(current.current?.network===network) report('Unable to list saved Logic projects. Reopen File to retry.');});
  }
  async function browse() {
    loading(true);
    try {
      const [{default:Panel},{exampleFile}]=await Promise.all([import('./SourceExamples.jsx'),import('../lib/sourceExamples.js')]);
      if(current.current?.network===network && menu.current?.open) {
        menu.current.open=false;
        show({Panel,exampleFile,network});
      }
    } catch { if(current.current) report('Examples could not be opened. Try again.'); }
    finally { if(current.current)loading(false); }
  }
  function closeExamples() {
    show(null);
    menu.current?.querySelector('summary')?.focus();
  }
  useEffect(()=>{
    const close=e=>{
      if(!menu.current?.open)return;
      if(menu.current.contains(e.target))return;
      menu.current.open=false;
    };

    document.addEventListener('pointerdown',close);
    document.addEventListener('focusin',close);
    return ()=>{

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
  // Scope file commands to this workspace. Dialogs own their keystrokes.
  useEffect(()=>{
    if(!rename)return;
    const desk=menu.current.closest('#build-desk');
    const command=e=>{
      if(e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey ||
        !(mac ? e.metaKey : e.ctrlKey) || e.target.closest('dialog,[role="dialog"]'))return;
      const key=e.key.toLowerCase();
      if(key!=='o' && key!=='s')return;
      e.preventDefault();
      if(e.repeat)return;
      if(key==='s') {
        if(source.trim())save(false);
        else report('Add source before downloading a file.');
      } else if(!blocked && !reading) file.current.click();
      if(menu.current.open)dismiss();
    };
    desk?.addEventListener('keydown',command);
    return ()=>desk?.removeEventListener('keydown',command);
  });
  const unavailable=blocked?'Download a copy before opening another project.':reading?'Wait for the file to open.':'';
  if(rename)return <>
    <details className="bd-file" ref={menu} onKeyDown={keys} onToggle={e=>{
      const active=e.currentTarget.open;
      setOpened(active);
      if(active){placeMenu(e.currentTarget);refresh();}
      else {setDraft(null);setInvalid('');}
    }}>
      <summary>File</summary>
      <div className="bd-menu" role="region" aria-label="Project files">
        <label>Project name
          <input value={draft??name} aria-invalid={Boolean(invalid)} onChange={e=>{setDraft(e.target.value);setInvalid('');}}
            onKeyDown={e=>{
              if(e.key==='Enter'&&!e.nativeEvent.isComposing){
                e.preventDefault();
                if(finishRename())dismiss();
              }
            }}
            aria-label="Source project name" maxLength={80} onBlur={e=>{
              if(e.target.dataset.cancel)delete e.target.dataset.cancel;
              else finishRename();
            }}/>
        </label>
        {invalid&&<small role="alert">{invalid}</small>}
        <button type="button" disabled={blocked||reading} title={unavailable} onClick={()=>{
          try{navigate(newSourceDraft(network));dismiss();}catch(e){report(e.message);}
        }}><Plus/>New source project</button>
        <button type="button" disabled={blocked||reading} title={unavailable} onClick={()=>{dismiss();file.current.click();}}>
          <Upload/>Open file<kbd aria-hidden="true">{modifier}O</kbd></button>
        <button type="button" disabled={!source.trim()} title={source.trim()?undefined:'Add source to download a file'} onClick={()=>{save(false);dismiss();}}>
          <FileDown/>Download active file<kbd aria-hidden="true">{modifier}S</kbd></button>
        <button type="button" disabled={pending||blocked||reading} title={unavailable} onClick={browse}>
          <BookOpen/>{pending?'Opening…':'Examples'}<ChevronRight/></button>
        {unavailable&&<small role="status">{unavailable}</small>}
        {!source.trim()&&<small>Add source to download a file.</small>}
        {(history.length>0 || applications.length>0)&&<><small className="bd-recent">Recent in this tab</small>
          {applications.map(r=><Link key={'logic-'+r.id} to={'/design?view=logic&project='+r.id} onClick={()=>{menu.current.open=false;}}>
            <FileCode/><span title={r.name}>{r.name}</span><small>Logic</small></Link>)}
          {history.map(r=><Link key={r.id} to={sourcePath(r.id)} onClick={()=>{menu.current.open=false;}}>
            <FileCode/><span title={r.name}>{r.name}</span><small>{r.language}</small></Link>)}</>}
      </div>
    </details>
    {examples?.network===network && examples && <examples.Panel network={network} close={closeExamples}
      blocked={blocked||reading} download={download} open={item=>{
        try {navigate(newSourceDraft(network,examples.exampleFile(item,network)));}
        catch(error) {closeExamples();report(error.message);}
      }}/>}
    <button type="button" disabled={blocked||reading} onClick={()=>file.current.click()}>
      <Upload size={15} aria-hidden="true"/>{reading?'Reading…':'Import'}</button>
    <input type="file" ref={file} hidden accept={sourceAccept} aria-label="Open a public source file" onChange={open}/>
    <button type="button" disabled={!source.trim()} onClick={()=>save(true)} title={source.trim()?"Export the active file and any saved page data. Exclude private information.":"Add source before exporting"}><Download size={15} aria-hidden="true"/>Export</button>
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
