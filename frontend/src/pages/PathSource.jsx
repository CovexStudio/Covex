import { useEffect, useRef, useMemo, useState } from 'react';
import { openSearchPanel } from '@codemirror/search';
import { Search, Copy, GitBranch } from 'lucide-react';
import IdeEditor from './studio-ide/IdeEditor.jsx';
import { pathsSource, inspectPaths } from '../lib/pathsSource.js';
import { blocks } from '../lib/logicProject.js';

const names=Object.entries(blocks).map(([label,detail])=>({label,detail,type:'keyword'}));

// Keep unfinished JSON in memory only. An edit never replaces an applied
// project, including its spend and simulation inputs, without a successful compile.
export default function PathSource({project,network,pub,selected,branch,dirty,setDirty,apply,toLogic,notice}) {
  const file=useMemo(()=>pathsSource(project.paths),[project.paths]);
  const [text,change]=useState(file);
  const api=useRef(null),states=useRef(new Map());
  const [caret,locate]=useState({line:1,col:1});
  const result=useMemo(()=>{
    try{return inspectPaths(text,project,network,pub);}
    catch(e){return {error:e.message,offset:e.offset};}
  },[text,project,network,pub]);
  const action=result.error?'Fix issues':'Apply rules';
  function selectOffset(from,to=from,focus=true){
    const view=api.current?.view;
    if(!view||from==null||to>view.state.doc.length)return;
    view.dispatch({selection:{anchor:from,head:to},scrollIntoView:true});
    if(focus)view.focus();
  }
  useEffect(()=>{
    if(!dirty&&!result.error&&selected!=null){
      const range=result.ranges[branch]?.[selected];
      if(range)selectOffset(range.from,range.to,false);
    }
  },[branch,selected,result,dirty]);
  useEffect(()=>{
    if(!dirty)return;
    const warn=e=>{e.preventDefault();e.returnValue=true;};
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[dirty]);
  const offset=text.split('\n',caret.line-1).reduce((n,line)=>n+line.length+1,0)+caret.col-1;
  let target;
  result.ranges?.forEach((path,i)=>path.forEach(({from,to},j)=>{
    if(offset>=from&&offset<=to)target={i,j};
  }));
  function edit(value){change(value);setDirty(value!==file);}
  function commit(){
    if(result.error){selectOffset(result.offset);return;}
    if(!dirty)return;
    setDirty(false);
    apply(result.paths);
  }
  function format(){
    if(result.error)return;
    const view=api.current?.view;
    if(view)view.dispatch({changes:{from:0,to:view.state.doc.length,insert:pathsSource(result.paths)}});
  }
  return <section className="path-source" aria-label="Spending path source" onKeyDown={e=>{
    if((e.metaKey||e.ctrlKey)&&e.key==='Enter'){e.preventDefault();e.stopPropagation();commit();}
  }}>
    <div className="path-toolbar">
      <button onClick={()=>openSearchPanel(api.current.view)} title="Find and replace" aria-label="Find and replace in paths"><Search size={16}/></button>
      <button onClick={async()=>{try{await navigator.clipboard.writeText(text);notice('Spending paths copied.');}catch{notice('Clipboard unavailable. Select and copy the code.');}}} title="Copy paths" aria-label="Copy paths"><Copy size={15}/></button>
      <button onClick={format} disabled={!!result.error}>Format</button>
      {dirty?<><button onClick={()=>edit(file)}>Discard edits</button><button className="ls-primary" disabled={!!result.error} onClick={commit}>{action}</button></>:
        <button onClick={()=>toLogic(target?.i??branch,target?.j??selected??0)}><GitBranch size={15}/>View in Logic</button>}
    </div>
    <div className="path-buffer" dir="ltr">
      <IdeEditor path="paths.json" completions={names} value={text} onChange={edit} states={states} apiRef={api} fontSize={14} onCursor={locate}/>
    </div>
    <div className="path-footer">
      <span>Ln {caret.line}, Col {caret.col}</span>
      {target&&<span>{blocks[result.paths[target.i].rules[target.j].type]}</span>}
      {!result.error&&<span>{dirty?'Preview':'Compiled'} · {result.bytes} bytes</span>}
    </div>
    {result.error&&<p role="alert">{result.offset!=null?<button onClick={()=>selectOffset(result.offset)}>{result.error}</button>:result.error}</p>}
    {dirty&&<p role="status">Apply or discard edits before continuing. Unapplied source stays in this editor only.</p>}
    <div className="path-actors" aria-label="Participant references">
      {project.actors.map(x=><span key={x.id}><kbd>{x.id}</kbd>{x.name||'Unnamed'}</span>)}
    </div>
  </section>;
}
