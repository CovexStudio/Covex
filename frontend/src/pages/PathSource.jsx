import { useLayoutEffect, useEffect, useRef, useMemo, useState } from 'react';
import { StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { openSearchPanel } from '@codemirror/search';
import { undoDepth, redoDepth } from '@codemirror/commands';
import { Search, Copy, GitBranch, Download, Undo2, Redo2 } from '../lib/routeIcons.js';
import IdeEditor from './studio-ide/IdeEditor.jsx';
import { pathsSource, inspectPaths, resumePaths } from '../lib/pathsSource.js';
import { blocks } from '../lib/logicProject.js';

const names=Object.entries(blocks).map(([label,detail])=>({label,detail,type:'keyword'}));

// The Code buffer is separate from the applied project. A recovered draft
// must pass fresh inspection and explicit Apply before it can affect review.
export default function PathSource({project,network,pub,selected,branch,dirty,setDirty,apply,toLogic,notice,recovery,download,baseSaved,paused,onPause,focusRule,applied}) {
  const file=useMemo(()=>resumePaths(applied,project,{paths:project.paths},network,pub)?.text??
    pathsSource(project.paths),[applied,project,network,pub]);
  const [resume]=useState(()=>resumePaths(paused,project,recovery,network,pub));
  const [text,change]=useState(()=>resume?.text??(recovery.paths?pathsSource(recovery.paths):file));
  const [checkpoint,setCheckpoint]=useState(()=>recovery.paths?'recovered':'');
  const touched=useRef(false);
  const [backedUp,markSaved]=useState(!!recovery.paths);
  const [depth,setDepth]=useState([0,0]);
  const api=useRef(null),states=useRef(new Map());
  useEffect(()=>{
    const view=api.current?.view;
    if(view&&!view.lineWrapping)view.dispatch({effects:StateEffect.appendConfig.of(EditorView.lineWrapping)});
  },[]);
  const [caret,locate]=useState({line:1,col:1});
  const result=useMemo(()=>{
    try{return inspectPaths(text,project,network,pub);}
    catch(e){return {error:e.message,offset:e.offset};}
  },[text,project,network,pub]);
  useLayoutEffect(()=>{
    if(!touched.current)return;
    const state=api.current?.view.state;
    if(state)setDepth([undoDepth(state),redoDepth(state)]);
    if(!dirty){setCheckpoint('');return;}
    const saved=result.error?'invalid':recovery.save(result.paths);
    if(saved==='saved')markSaved(true);
    setCheckpoint(saved);
  },[text,result,recovery,dirty]);
  const safe=!result.error&&(checkpoint==='saved'||checkpoint==='recovered');
  const canExport=safe||(!result.error&&checkpoint==='unavailable');
  const action=result.error?'Fix issues':'Apply rules';
  function selectOffset(from,to=from,focus=true){
    const view=api.current?.view;
    if(!view||from==null||from>view.state.doc.length||to>view.state.doc.length)return;
    view.dispatch({selection:{anchor:from,head:to},scrollIntoView:true});
    if(focus)view.focus();
  }
  useEffect(()=>{
    if(!dirty&&!result.error&&selected!=null){
      const range=result.ranges[branch]?.[selected];
      if(range)selectOffset(range.from,range.to,!!focusRule);
    }
  },[branch,selected,result,dirty,focusRule]);
  useEffect(()=>{
    if(resume)selectOffset(resume.anchor,resume.head);
  },[resume]);
  useEffect(()=>{
    if(!dirty||(safe&&baseSaved))return;
    const warn=e=>{e.preventDefault();e.returnValue=true;};
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[dirty,safe,baseSaved]);
  const offset=text.split('\n',caret.line-1).reduce((n,line)=>n+line.length+1,0)+caret.col-1;
  let target;
  result.ranges?.forEach((path,i)=>path.forEach(({from,to},j)=>{
    if(offset>=from&&offset<=to)target={i,j,range:path[j]};
  }));
  function clear(){
    if(backedUp&&!recovery.clear()){
      notice('Could not clear the tab copy. Check it again before leaving.');
      return;
    }
    markSaved(false);
  }
  function edit(value){
    touched.current=true;
    change(value);
    if(value===file)clear();
    if((value!==file)!==dirty)setDirty(value!==file);
  }
  function discard(){
    const view=api.current.view;
    if(view.state.doc.toString()!==file)view.dispatch({changes:{from:0,to:view.state.doc.length,insert:file}});
    else edit(file);
  }
  function restoreHistory(undo){
    if(undo)api.current.undo();else api.current.redo();
    api.current.focus();
  }
  function current(){
    return api.current?.view?.state.doc.toString()===text;
  }
  function commit(){
    if(result.error){selectOffset(result.offset);return;}
    if(!dirty||!current())return;
    const publicText=safe?text:null;
    try {
      // The applied project is synchronous. Keep the editor and its last
      // public checkpoint intact if the recipient rejects this revision.
      if(apply(result.paths,publicText,target)===false)throw Error();
    } catch {
      notice('Could not apply these changes. Your edits are still open.');
      return;
    }
    clear();
    setDirty(false);
    change(publicText??pathsSource(result.paths));
  }
  function pause(){
    if(!safe||!current())return;
    const {anchor,head}=api.current.view.state.selection.main;
    onPause?.({project,text,anchor,head});
    toLogic(branch,selected??0);
  }
  function format(){
    if(result.error||!current())return;
    const view=api.current?.view;
    if(view)view.dispatch({changes:{from:0,to:view.state.doc.length,insert:pathsSource(result.paths)}});
  }
  return <section className="path-source" aria-label="Spending path source" onKeyDownCapture={e=>{
    if(!e.nativeEvent.isComposing&&e.target.closest('.cm-content')&&(e.metaKey||e.ctrlKey)&&e.key==='Enter'){e.preventDefault();e.stopPropagation();commit();}
  }}>
    <div className="path-toolbar">
      <button onClick={()=>openSearchPanel(api.current.view)} title="Find and replace" aria-label="Find and replace in paths"><Search size={16}/></button>
      <button onClick={async()=>{try{await navigator.clipboard.writeText(text);notice('Spending paths copied.');}catch{notice('Clipboard unavailable. Select and copy the code.');}}} title="Copy paths" aria-label="Copy paths"><Copy size={15}/></button>
      <button onClick={format} disabled={!!result.error}>Format</button>
      {(dirty||depth[1]>0)&&<>
        <button aria-label="Undo code edit" title="Undo code edit" disabled={!depth[0]} onClick={()=>restoreHistory(true)}><Undo2 size={16}/></button>
        <button aria-label="Redo code edit" title="Redo code edit" disabled={!depth[1]} onClick={()=>restoreHistory(false)}><Redo2 size={16}/></button>
      </>}
      {dirty?<div className="path-decisions">
        <button onClick={discard}>Discard edits</button>
        <button className="ls-primary" disabled={!!result.error} onClick={commit}>{action}</button>
      </div>:
        <button onClick={()=>toLogic(target?.i??branch,target?.j??selected??0)}><GitBranch size={15}/>View in Logic</button>}
    </div>
    {dirty&&<div className="path-checkpoint">
      <span role="status">{safe&&!baseSaved?'Recovery needs this exact project. Export paths before reloading.':
        checkpoint==='recovered'?'Recovered public rules. Review before applying.':
        safe?'Draft kept in this tab. The project is unchanged.':
        (checkpoint==='unavailable'?'Tab storage unavailable. ':checkpoint==='private'?'Custom names or opaque values stay private. ':'Incomplete rules. ')+
        (backedUp?'Only the last eligible draft can reopen.':'These edits are in memory only.')}</span>
      {canExport&&<div>
        <button onClick={()=>download(pathsSource(result.paths),'paths.json')}><Download size={14}/>Export paths</button>
        {safe&&<button onClick={pause}>Pause edits</button>}
      </div>}
    </div>}
    {!dirty&&recovery.unavailable&&<p role="status">No readable tab copy. Check storage before editing.</p>}
    <div className="path-buffer" dir="ltr">
      <IdeEditor path="paths.json" completions={names} value={text} onChange={edit} states={states} apiRef={api} fontSize={14} onCursor={locate}/>
    </div>
    <div className="path-footer">
      <span>Ln {caret.line}, Col {caret.col}</span>
      {target&&<span title={'Path '+(target.i+1)+', condition '+(target.j+1)}>
        {blocks[result.paths[target.i].rules[target.j].type]}
        {target.range.offset!=null&&', +'+target.range.offset}
      </span>}
      {!result.error&&<span>{dirty?'Preview':'Compiled'}, {result.bytes} bytes</span>}
    </div>
    {result.error&&<p role="alert">{result.offset!=null?<button onClick={()=>selectOffset(result.offset)}>{result.error}</button>:result.error}</p>}

  </section>;
}
