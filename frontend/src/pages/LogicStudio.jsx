import ProjectActions, { ExitRehearsal } from './ProjectActions.jsx';
import { Agreement } from './Agreement.jsx';
import { fundingAgreement } from '../lib/agreementExchange.js';
import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useWallet } from '../components/WalletContext.jsx';
import { blocks, samples, rule, example, explanation, compileProject, simulationKeys,
  importProject, exportProject, kasAmount, outputRange, witnessPlan } from '../lib/logicProject.js';
import { useSearchParams } from 'react-router-dom';
import { ArrowDown, ArrowUp, ArrowUpRight, Braces, Copy, Clipboard, Download, FileUp, FilePlus2, KeyRound, Users, Timer, Clock, LockKeyhole, Send, Coins, GitBranch, Plus, Redo2, Save, Scan, Search, Settings2, Trash2, Undo2, X, History, ListChecks, LayoutPanelLeft, Play, RotateCcw, PanelRight } from '../lib/routeIcons.js';
import ScenarioLab from './ScenarioLab.jsx';
import {openExercise} from '../lib/studioExercises.js';
import {ExerciseGuide} from './StudioExercises.jsx';
import RawEditor from './RawEditor.jsx';
import ScriptBench from './ScriptBench.jsx';
import ProjectViews from '../components/ProjectViews.jsx';
import LogicInspector from './LogicInspector.jsx';
import { PathXray } from './LogicXray.jsx';
import { selectedInstruction, typedRanges } from '../lib/logicXray.js';
import { instructionLocations } from '../lib/nativeInspection.js';
import { logicStore, openLogicSession } from '../lib/logicSession.js';
import { localApplication } from '../lib/studioBundle.js';
import { openPathRecovery } from '../lib/pathRecovery.js';
import { compareRules, guardedProject, moveConditions, quorumProblem, ruleIndex } from '../lib/logicRevision.js';
import { quickChecks } from '../lib/logicChecks.js';
import { runCases } from '../lib/scenarioLab.js';
import './logicStudio.css';
import './studioDesk.css';
import './pathSource.css';
const PathSource=lazy(()=>import('./PathSource.jsx'));

function download(text,name,type='application/json') {
  const url=URL.createObjectURL(new Blob([text],{type}));
  const a=document.createElement('a');
  a.href=url;
  a.download=name;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function inputLabel(type) {
  return ({time:'Minimum DAA score',delay:'Minimum relative DAA units',secret:'BLAKE2b-256 hash (public)',amount:'Output in sompi',next:'Next P2SH locking script',
    minOutput:'Minimum in sompi',maxOutput:'Maximum in sompi',feeCap:'Maximum fee in sompi',sha256:'SHA-256 hash (public)'})[type];
}
function RuleForm({r,people,replace}){
  const help=useId();
  const problem=quorumProblem(r);
  const approvals=useRef(null);
  useLayoutEffect(()=>{
    if(problem) approvals.current?.focus();
  },[problem]);
  if(r.type==='quorum')return <fieldset>
    <legend>Approvals required</legend>
    <select ref={approvals} aria-label="Approvals required" aria-invalid={!!problem} aria-describedby={problem?help:undefined} value={r.required} onChange={e=>replace({...r,required:Number(e.target.value)})}>
      {[1,2,3,4].map(n=><option key={n}>{n}</option>)}
    </select>
    {problem&&<p id={help} role="alert" className="ls-warn">{problem}</p>}
    {people.map(a=><label key={a.id} className="ls-check">
      <input type="checkbox" checked={r.who.includes(a.id)} onChange={e=>replace({...r,who:e.target.checked?[...r.who,a.id]:r.who.filter(id=>id!==a.id)})}/>{a.name}
    </label>)}
  </fieldset>;
  if(r.type==='renew')return <p>Keep this lock on a single output. Add a fee limit or minimum amount to protect its value.</p>;
  if(r.who)return <label>{r.type==='pay'?'Recipient':'Signer'}
    <select value={r.who} onChange={e=>replace({...r,who:e.target.value})}>{people.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select>
  </label>;
  return <label>{inputLabel(r.type)}
    <input autoComplete="off" inputMode={['delay','time','amount','minOutput','maxOutput','feeCap'].includes(r.type)?'numeric':'text'} value={r.value}
      onChange={e=>replace({...r,value:e.target.value.trim()})}/>
    {r.type==='time'&&<small>DAA scores advance with Kaspa blocks. They do not specify an exact calendar date.</small>}
    {['secret','sha256'].includes(r.type)&&<small>Never enter a secret here. The default hash uses a public test value.</small>}
    {r.type==='feeCap'&&<small>One input and one output only. This limit cannot guarantee that a node will relay the transaction.</small>}
    {['minOutput','maxOutput','feeCap'].includes(r.type)&&/^\d{1,19}$/.test(r.value)&&<small>{kasAmount(r.value)} KAS</small>}
    {r.type==='next'&&<small>This checks the destination script only. Save the matching redeem script separately.</small>}
  </label>;
}

function RuleComparison({project,network,pub,close,apply}){
  const dialog=useRef(null);
  const [problem,warn]=useState('');
  const {raw,typed,first}=useMemo(()=>compareRules(project,network,pub),[project,network,pub]);
  useEffect(()=>{
    const node=dialog.current;
    node.showModal();
    return ()=>node.close();
  },[]);
  return <dialog className="ls-comparison" aria-label="Compare code and rules" ref={dialog} onCancel={close}>
    <header className="ls-tools"><h2>Compare code and rules</h2><Tool short icon={X} label="Close comparison" onClick={close}/></header>
    <p>Returning restores the earlier visual rules. Studio keeps a public copy of the raw project in this tab’s saved versions. Temporary witness values are excluded.</p>
    <div>{[[raw,'Raw code'],[typed,'Visual rules']].map(([view,label])=><section key={label}>
      <h3>{label}</h3>
      {label==='Raw code'&&<details><summary>Original source</summary><code>{project.raw}</code></details>}
      {view.error?<p className="ls-warn">{view.error}</p>:<>
        <small>{view.redeem.length/2} script bytes</small><code>{view.redeem}</code>
        <small>P2SH lock</small><code>{view.lock}</code>
        {!!view.unbound?.length&&<p>Uses temporary participants.</p>}
      </>}
    </section>)}</div>
    <p>{first!==null?'The first difference is at byte '+first+'. Review each lock before continuing.':
      raw.error||typed.error?'One representation could not be compiled. The raw source stays independent.':
        'Both versions produce the same script and lock.'}</p>
    <div className="ls-tools">
      <button type="button" onClick={close}>Keep editing code</button>
      <button type="button" onClick={()=>download(project.raw,'raw-source.txt','text/plain')}>Download raw source</button>
      <button type="button" className="ls-primary" onClick={()=>{try{apply();}catch(e){warn(e.message);}}}>Keep a copy and return to rules</button>
    </div>
    {problem&&<p role="alert" className="ls-warn">{problem}</p>}
  </dialog>;
}

const symbols = {approve: KeyRound, quorum: Users, time: Clock, delay: Timer, secret: LockKeyhole, pay: Send, amount: Coins, next: GitBranch, minOutput:Coins, maxOutput:Coins, feeCap:Coins, sha256:LockKeyhole, renew:RotateCcw};
const modes = {Guided: ListChecks, Visual: GitBranch, Advanced: Braces};
function Mark({type}) {
  const Icon=symbols[type]||FilePlus2;
  return <Icon size={17} strokeWidth={1.75} aria-hidden="true"/>;
}
function Tool({icon:Icon,label,short,children,...rest}){
  return <button type="button" className={'ls-tool'+(short?' is-short':'')} aria-label={label} title={label} {...rest}>
    <Icon size={16} aria-hidden="true"/>{!short&&<span>{label}</span>}{children}
  </button>;
}
function initial(kind,network,fixture){
  const next=example(Object.hasOwn(samples,kind)?kind:'savings',network);
  if(kind==='successor')next.paths[0].rules[0].value=compileProject(example('savings',network),network,fixture.pub).lock;
  return next;
}
function useGrab(){
  const grip=useRef(null);
  return {
    onPointerDown(e){
      if(e.pointerType!=='mouse'||e.button!==0||e.target.closest('button,input,textarea,label,summary,select,[draggable=true]'))return;
      const el=e.currentTarget;
      el.setPointerCapture(e.pointerId);
      grip.current={x:e.clientX+el.scrollLeft,y:e.clientY+el.scrollTop};
    },
    onPointerMove(e){
      if(grip.current&&e.currentTarget.hasPointerCapture(e.pointerId)){
        e.currentTarget.scrollTo(grip.current.x-e.clientX,grip.current.y-e.clientY);
      }
    },
    onLostPointerCapture(){grip.current=null;}
  };
}
const blankFile='covex-project.json';
const maxEdits=60;
function sessionSelector(network,query){
  return JSON.stringify([network,query.getAll('workspace'),query.getAll('start'),query.getAll('project')]);
}
export default function LogicStudio({explorer,historyGuard} = {}){
  const {appNetwork}=useWallet();
  const [query,setQuery]=useSearchParams();
  const selector=sessionSelector(appNetwork,query);
  const [session,setSession]=useState({selector,key:0});
  // Only a successful first save binds a new ID to the existing editor.
  // Other selector changes open a fresh session with its own undo history.
  const bindProject=useCallback(next=>{
    setSession(current=>({...current,selector:sessionSelector(appNetwork,next)}));
    setQuery(next,{replace:true,preventScrollReset:true});
  },[appNetwork,setQuery]);
  if(selector!==session.selector){
    setSession({selector,key:session.key+1});
    return null;
  }
  return <Session explorer={explorer} historyGuard={historyGuard} bindProject={bindProject} key={session.key} network={appNetwork} query={query}/>;
}
function Session({query,network,explorer,historyGuard,bindProject}){
  const [source]=useState(()=>openExercise(query,network)||openLogicSession(query,network));
  if(source.error)return <div className="logic-studio" data-testid="logic-studio">
    <h1>Script unavailable</h1><p role="alert">{source.error}</p>
    <div className="ls-tools"><Link to="/sandbox">Return to Build</Link><Link to="/design">New script project</Link></div>
  </div>;
  return <Project explorer={explorer} historyGuard={historyGuard} bindProject={bindProject} network={network} source={source}/>;
}
function Project({network,source,explorer,historyGuard,bindProject}){
  const workspace=source.workspace;
  const store=logicStore(network,workspace);
  const [fixture]=useState(simulationKeys);
  const [query,setQuery]=useSearchParams();
  const [p,setP]=useState(()=>source.project||initial(query.get('start')||(explorer?'vault':'savings'),network,fixture));
  const shareable=useMemo(()=>guardedProject(p,fixture.pub),[p,fixture]);
  const exercise=p===source.project?source.exercise:null;
  const [choice,choose]=useState(0);
  const [pathRequest,requestPath]=useState(0);
  const testing=query.get('view')==='test';
  const [mode,show]=useState(()=>p.raw.trim()||query.get('view')==='code'||(explorer&&!query.has('view')&&!query.has('mode'))?'Advanced':
    query.get('view')==='logic'||explorer||query.get('start')?'Visual':Object.hasOwn(modes,query.get('mode'))?query.get('mode'):'Guided');
  const [buffer,setBuffer]=useState(null);
  const [paused,hold]=useState(null);
  const [applied,rememberApplied]=useState(null);
  const [focus,requestFocus]=useState(null);
  const initialProject=useRef(p);
  const [rawTab,chooseRaw]=useState(()=>!!p.raw.trim()||query.get('mode')==='Advanced');
  const [past,setPast]=useState([]),[future,setFuture]=useState([]);
  const [comparison,setComparison]=useState('');
  const [rawBackup,setRawBackup]=useState(null);
  const moved=useRef(null);
  const [feedback,notify]=useState(source.notice||'');
  const [busy,wait]=useState(false),[results,report]=useState([]);
  const [selected,select]=useState(0);
  const [items,setItems]=useState([]);
  const [filter,search]=useState('');
  const [scale,resize]=useState(100);
  const [room,setRoom]=useState(null);
  const agreement=useMemo(()=>fundingAgreement(room,p,network),[room,p,network]);
  const current=useRef(null), drag=useRef(null), file=useRef(null);
  const view=useMemo(()=>{
    try{return compileProject(shareable,network,fixture.pub);}
    catch(e){return {error:e.message,analysisOnly:shareable.analysisOnly};}
  },[shareable,network,fixture]);
  const index=Math.min(choice,p.paths.length-1);
  const path=p.paths[index];
  const active=view.paths?.[index];
  const advanced=!!p.raw.trim();
  const graph=advanced&&query.get('view')==='logic';
  const personal=p.actors.some(actor=>actor.publicKey);
  function openView(name){
    stop();
    const next=new URLSearchParams(query);
    next.set('view',name);
    setQuery(next,{replace:true,preventScrollReset:true});
  }
  function showCode(){chooseRaw(advanced);show('Advanced');openView('code');}
  function showLogic(){if(explorer&&window.innerWidth>740)toggleFiles(true);show(advanced?'Advanced':'Visual');openView('logic');}
  function showTest(){openView('test');}
  function stop(){
    current.current?.abort();current.current=null;wait(false);
  }
  useEffect(()=>()=>current.current?.abort(),[]);
  function refresh(next){
    stop();report([]);notify('');setP(next);hold(null);rememberApplied(null);requestFocus(null);setBuffer(null);
    if(next.raw!==p.raw||next.witness!==p.witness)setItems([]);
    if(next.raw.trim()){chooseRaw(true);show('Advanced');}
  }
  function edit(next){
    setPast(x=>[...x.slice(1-maxEdits),p]);setFuture([]);refresh(next);
  }
  function history(undo){
    const stack=undo?past:future;
    if(!stack.length)return;
    (undo?setPast:setFuture)(stack.slice(0,-1));
    (undo?setFuture:setPast)(x=>[...x,p]);
    setClip(null);refresh(stack.at(-1));select(0);choose(0);
  }
  function update(part){edit({...p,...part});}
  function changePath(part){update({paths:p.paths.map((x,i)=>i===index?{...x,...part}:x)});}
  function replace(i,r){changePath({rules:path.rules.map((x,j)=>j===i?r:x)});}
  const [wide,setWide]=useState(false);
  const [clip,setClip]=useState(null);
  const [picked,mark]=useState([]);
  const [historyOpen,showHistory]=useState(false);
  const [snapshots,setSnapshots]=useState(()=>{try {
    const saved=JSON.parse(sessionStorage.getItem(store+'.versions')||'[]');
    return Array.isArray(saved)?saved.filter(x=>typeof x?.source==='string'&&typeof x.name==='string').slice(0,8):[];
  }catch{return [];}});
  const board=useRef(null), rail=useRef(null), review=useRef(null), lab=useRef(null), inspector=useRef(null);
  const grip=useGrab();
  const visual=mode==='Visual';
  const code=mode==='Advanced'&&!graph&&!testing;
  const pathsTab=code&&!advanced&&!rawTab;
  // Gate review synchronously, including while the CodeMirror chunk is loading.
  const pathScope=workspace||query.get('project')||query.get('start')||'';
  // Re-read the tab copy on each transition between editing and review.
  const { recovery, editingPaths }=useMemo(()=>({
    recovery:!advanced&&openPathRecovery(p,pathScope), editingPaths:pathsTab,
  }),[advanced,p,pathScope,pathsTab]);
  const dirty=editingPaths&&(buffer?.recovery===recovery?buffer.changed:!!recovery.paths);
  function setDirty(changed){
    if(changed&&!dirty){stop();report([]);}
    if(!changed)hold(null);
    setBuffer({recovery,changed});
  }
  const showExplorer=!!explorer&&!testing&&!graph;
  const [rulePanel,setLibrary]=useState(false);
  const [mobileRules,setMobileRules]=useState(false);
  const [showFiles,toggleFiles]=useState(()=>!code||!explorer||typeof window==='undefined'||window.innerWidth>740);
  const [showReview,toggleReview]=useState(true);
  const [hasSaved,refreshSaved]=useState(0);
  const [more,setMore]=useState(false);
  const position=Math.max(0,Math.min(selected,path.rules.length-1));
  const focusRule=path.rules[position];
  const references=useMemo(()=>ruleIndex(p,view),[p,view]);
  const mapping=useMemo(()=>!advanced&&!view.error?typedRanges(view):null,[view,advanced]);
  const rawSource=advanced?p.raw.replace(/\r\n?/g,'\n'):'';
  const rawMap=useMemo(()=>{
    if(!graph||view.error)return null;
    const rows=instructionLocations(view.redeem,view,rawSource);
    return new Map(rows.filter(r=>Number.isInteger(r.start)).map(r=>[r.offset,r]));
  },[graph,rawSource,view]);
  function inspectSource({start,end}){
    const row=selectedInstruction(instructionLocations(view.redeem,view,rawSource),start,end);
    if(!row){notify('Place the caret inside one instruction or select one complete token.');return;}
    notify('');requestFocus({offset:row.offset});showLogic();
  }
  function revealSource(row){
    if(rawMap?.get(row.offset)!==row)return;
    requestFocus({start:row.start,end:row.end,offset:row.offset});showCode();
  }
  useLayoutEffect(()=>{
    const target=moved.current;
    moved.current=null;
    mark(target?.group || []);
    if (!target) return;
    const element=visual
      ? board.current?.querySelector('[data-path="'+target.path+'"] [data-step="'+target.step+'"] button')
      : inspector.current?.querySelector('[data-step="'+target.step+'"]');
    element?.focus({preventScroll:true});
    element?.scrollIntoView({block:'nearest',inline:'nearest'});
  },[p,index,visual]);
  useEffect(()=>{
    if(!dirty&&p===initialProject.current)return;
    const here=new URL(window.location.href);
    const index=window.history.state?.idx;
    function unsaved(){
      if(dirty)return true;
      try {
        // A named local application saves independently of the last manual draft.
        const saved=query.has('project')?exportProject(localApplication(network,query.get('project')).project)
          :sessionStorage.getItem(store);
        return saved!==exportProject(shareable);
      } catch { return true; }
    }
    const leave=()=>!unsaved()||window.confirm('Leave without saving your changes? Stay here to save a draft first.');
    const sameProject=url=>url.pathname===here.pathname&&
      sessionSelector(network,url.searchParams)===sessionSelector(network,query);
    function follow(event){
      if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
      const link=event.target.closest?.('a[href]');
      if(!link||link.hasAttribute('download')||(link.target&&link.target!=='_self')||link.origin!==here.origin)return;
      if(sameProject(new URL(link.href))||leave())return;
      event.preventDefault();
      event.stopPropagation();
    }
    function unload(event){
      if(!unsaved())return;
      event.preventDefault();
      event.returnValue=true;
    }
    function traverse(event){
      // BrowserRouter numbers same-document entries. On cancel keep React
      // mounted and retrace the traversal without pushing a new history entry.
      const to=event.state?.idx;
      if(!Number.isInteger(index)||!Number.isInteger(to)||to===index)return;
      if(sameProject(new URL(window.location.href))||leave())return;
      event.stopImmediatePropagation();
      window.history.go(index-to);
    }
    // Ask before the document's section opener closes the phone menu.
    window.addEventListener('click',follow,true);
    window.addEventListener('beforeunload',unload);
    if(historyGuard)historyGuard.current=traverse;
    return ()=>{
      window.removeEventListener('click',follow,true);
      window.removeEventListener('beforeunload',unload);
      if(historyGuard)historyGuard.current=null;
    };
  },[dirty,p,query,network,shareable,store,historyGuard]);
  function snapshot(){
    const source=exportProject(shareable);
    const next=[{source,name:p.name,at:Date.now()},...snapshots.filter(x=>x.source!==source)].slice(0,8);
    sessionStorage.setItem(store,source);
    sessionStorage.setItem(store+'.versions',JSON.stringify(next));setSnapshots(next);
    refreshSaved(n=>n+1);notify('Public project saved in this tab. Witness values are excluded.');
  }
  function focusPanel(ref){
    const target=ref.current;
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:'nearest'});
  }
  function jumpTo(i,j=0){
    if(i!==index){stop();report([]);}
    choose(i);select(j);
    requestAnimationFrame(()=>{
      board.current?.querySelector('[data-path="'+i+'"] [data-step="'+j+'"]')?.scrollIntoView({block:'nearest',inline:'nearest'});
    });
  }
  function pickPath(i,j=0){
    jumpTo(i,j);
    if(visual && window.innerWidth<1100)requestAnimationFrame(()=>focusPanel(inspector));
  }
  function addPath(copy){
    if(p.paths.length>=12)return;
    const branch=copy?{...path,label:path.label.slice(0,54)+' copy'}:{label:'Path '+(p.paths.length+1),rules:[]};
    update({paths:[...p.paths,branch]});jumpTo(p.paths.length);
  }
  function copySelection(){
    const rules=picked.length?path.rules.filter((_,i)=>picked.includes(i)):[focusRule];
    setClip(rules);mark([]);notify('Copied '+rules.length+' to this project. Select a path to paste.');
  }
  function pasteSelection(){
    if(!clip||clip.length+path.rules.length>32)return;
    const rules=path.rules.slice();
    rules.splice(position+1,0,...clip);changePath({rules});jumpTo(index,Math.min(position+1,path.rules.length));
  }
  function fit(){
    const el=board.current;
    if(!el)return;
    resize(Math.max(60, Math.min(115,Math.floor(100*(el.clientWidth-38)/(p.paths.length*244)))));
    el.scrollTo(0,0);
  }
  function add(type){
    if(path.rules.length>=32)return;
    changePath({rules:[...path.rules,rule(type)]});jumpTo(index,path.rules.length);
  }
  function move(i,j,branch=index){
    const rules=p.paths[branch].rules.slice();
    if(!Number.isInteger(i)||i<0||i>=rules.length||i===j||j<0||j>=rules.length)return;
    moved.current={path:branch,step:j};
    rules.splice(j,0,...rules.splice(i,1));
    update({paths:p.paths.map((t,k)=>k===branch?{...t,rules}:t)});
    choose(branch);select(j);
  }
  function moveGroup(direction) {
    const next=moveConditions(path.rules,picked,direction);
    if (!next) return;
    moved.current={path:index,step:next.selected[0],group:next.selected};
    changePath({rules:next.rules});select(next.selected[0]);
  }
  function load(next){
    chooseRaw(false);setBuffer(null);setRawBackup(null);
    setClip(null);edit(next);choose(0);select(0);setItems([]);show(next.raw.trim()?'Advanced':'Guided');
  }
  function notice(fn){try{fn();}catch(e){notify(e.message);}}
  const changeMode=(m,confirmed=false)=>{
    if(m!=='Advanced' && advanced){
      if(!confirmed){setComparison(m);return;}
      const source=exportProject(shareable);
      const next=[{source,name:p.name+' · raw code',at:Date.now()},...snapshots.filter(x=>x.source!==source)].slice(0,8);
      sessionStorage.setItem(store+'.versions',JSON.stringify(next));
      setSnapshots(next);setRawBackup(p);setComparison('');
      update({raw:'',witness:[]});
    }
    chooseRaw(m==='Advanced');show(m);toggleFiles(true);setLibrary(false);setMobileRules(false);
    if(query.has('view')) openView(m==='Advanced'?'code':'logic');
  };
  async function simulate(){
    if(current.current)return;
    const ctrl=new AbortController();current.current=ctrl;
    notify('');report([]);wait(true);
    try{
      const checks=quickChecks(view,index,p.witness.length);
      let i=0;
      // The quick button sends only generated fixtures or a public script.
      // User-entered raw witness bytes always require the Test consent control.
      await runCases({project:p,network,fixture,view,items,rawConsent:!p.witness.length},checks,{
        signal:ctrl.signal,
        onResult:({verdict,match})=>{
          if(current.current!==ctrl)return;
          const label=checks[i++].name;
          report(old=>[...old,{label,result:verdict,unexpected:match===false}]);
        }
      });
    }catch(e){if(current.current===ctrl)report(old=>[...old,{label:'Stopped',result:e.message,unexpected:false}]);}
    finally{if(current.current===ctrl){current.current=null;wait(false);}}
  }

  const library=Object.entries(blocks).filter(([id,label])=>(label+' '+id+' '+({approve:'key',quorum:'threshold signers',time:'timelock',pay:'recipient',next:'state',sha256:'secret preimage',renew:'refresh return',minOutput:'floor',maxOutput:'ceiling',feeCap:'maximum'}[id]||'')).toLowerCase().includes(filter.trim().toLowerCase()));
  const libraryPanel=<div className="ls-library">
    <h2>Add a condition</h2>
    <div className="ls-search"><Search size={16}/><input type="search" placeholder="Find a rule" aria-label="Search conditions" value={filter} onChange={e=>search(e.target.value)}/></div>
    {library.map(([type,label])=><button key={type} onClick={()=>add(type)} disabled={path.rules.length>=32}
       draggable={visual} onDragStart={e=>{drag.current={type};e.dataTransfer.setData('text/plain',label);}} onDragEnd={()=>drag.current=null}>
      <Mark type={type}/>{label}<Plus size={14}/></button>)}
    {!library.length&&<p>No matching rule. Try “signature” or “amount”.</p>}
    {path.rules.length>=32&&<small>Each path fits 32 conditions.</small>}
  </div>;
  function drop(e,i,at){
    e.preventDefault();e.stopPropagation();
    const item=drag.current; drag.current=null;
    if(!item)return;
    if(item.type){
      const rules=p.paths[i].rules.slice();if(rules.length>=32)return;
      rules.splice(at,0,rule(item.type));update({paths:p.paths.map((t,k)=>k===i?{...t,rules}:t)});jumpTo(i,at);
    }else if(item.from===i && i===index)move(item.at,Math.min(at,path.rules.length-1));
    else notify('Copy a condition to reuse it on another path. The original path stays intact.');
  }
  function ruleTools(i){
    const r=path.rules[i];
    return <div className="ls-tools ls-item-tools">
      <Tool icon={ArrowUp} short label="Move up" disabled={!i} onClick={()=>move(i,i-1)}/>
      <Tool icon={ArrowDown} short label="Move down" disabled={i===path.rules.length-1} onClick={()=>move(i,i+1)}/>
      <Tool icon={Copy} short label="Duplicate" disabled={path.rules.length>=32} onClick={()=>{
        const rules=path.rules.slice();rules.splice(i+1,0,r);changePath({rules});jumpTo(index,i+1);
      }}/>
      <Tool icon={Trash2} label="Remove" short onClick={()=>{changePath({rules:path.rules.filter((_,k)=>k!==i)});select(Math.max(0,i-1));}}/>
    </div>;
  }
  const people=<details className="ls-people">
    <summary><Users size={16}/> Participants and public keys</summary>
    <p>Blank keys use temporary test participants. Enter only public keys or addresses. The simulator cannot sign for real participants.</p>
    {p.actors.map((a,i)=><div key={a.id} className="ls-person">
      <label>Name {i+1}<input value={a.name} maxLength={36} onChange={e=>update({actors:p.actors.map(x=>x===a?{...x,name:e.target.value}:x)})}/></label>
      <label>Public address or key<input autoComplete="off" placeholder="Sample key" value={a.publicKey} onChange={e=>update({actors:p.actors.map(x=>x===a?{...x,publicKey:e.target.value.trim()}:x)})}/></label>
    </div>)}
  </details>;
  return <div className={'logic-studio'+(wide?' ls-wide':'')} data-code={code||undefined} data-explorer={explorer?'true':undefined} data-files={showFiles} data-review={showReview} data-mode={mode} data-view={testing?'test':graph?'logic':'edit'} data-testid="logic-studio" onKeyDown={e=>{
    if(e.key==='Escape'&&!e.defaultPrevented)setWide(false);
    if(dirty&&e.key.toLowerCase()==='s'&&(e.ctrlKey||e.metaKey)){e.preventDefault();notify('Apply your rules before saving the project.');return;}
    if(e.defaultPrevented||dirty)return;
    if(!(e.ctrlKey||e.metaKey))return;
    if(e.key.toLowerCase()==='s'){e.preventDefault();notice(snapshot);}
    if(e.target.isContentEditable||['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName))return;
    if(e.key.toLowerCase()==='z'){e.preventDefault();history(!e.shiftKey);}
  }}>
    {comparison&&<RuleComparison project={p} network={network} pub={fixture.pub} close={()=>setComparison('')} apply={()=>changeMode(comparison,true)}/>}
    <header inert={dirty} className="ls-heading">
      <div className="ls-title">{showExplorer
          ? <Tool short icon={LayoutPanelLeft} label="Projects" aria-pressed={showFiles} onClick={()=>{toggleFiles(!showFiles);setLibrary(false);setMobileRules(false);}}/>
          : <Link className="ls-projects" to="/studio?pick=1">Projects</Link>}
        <h1>Logic Studio</h1>
        <input aria-label="Project name" value={p.name} onChange={e=>update({name:e.target.value})} maxLength={80} placeholder="Untitled project"/>
      </div>
      <button type="button" className="ls-more" aria-expanded={more} onClick={()=>setMore(!more)}>File</button>
      <div className="ls-tools ls-file-tools" data-expanded={more}>
        <Tool short icon={Undo2} label="Undo" disabled={!past.length} onClick={()=>history(true)}/>
        <Tool short icon={Redo2} label="Redo" disabled={!future.length} onClick={()=>history(false)}/>
        <Tool icon={Save} label="Save draft" onClick={()=>notice(snapshot)}/>
        <Tool short icon={RotateCcw} label="Restore" onClick={()=>notice(()=>{const s=sessionStorage.getItem(store);if(!s)throw new Error('No saved draft in this tab.');load(importProject(s,network));})}/>
        <Tool short icon={History} label="Saved versions" aria-pressed={historyOpen} onClick={()=>showHistory(!historyOpen)}/>
        <Tool icon={FileUp} label="Import" onClick={()=>file.current.click()}/>
        <input ref={file} hidden type="file" accept=".json,application/json" aria-label="Import project" onChange={async e=>{
          const f=e.target.files[0];e.target.value='';if(!f)return;
          try{if(f.size>160000)throw new Error('Select a file up to 160 KB.');const text=new TextDecoder('utf-8',{fatal:true}).decode(await f.arrayBuffer());load(importProject(text,network));}
          catch(error){notify(error.message);}
        }}/>

        <Tool icon={Download} label="Export" onClick={()=>notice(()=>download(exportProject(shareable),blankFile))}/>
        <Tool short icon={wide?X:Scan} label={wide?'Exit focus mode':'Focus mode'} onClick={()=>setWide(!wide)}/>
      </div>
    </header>
    <ProjectViews inert={dirty} pendingCode={!pathsTab&&!!recovery?.paths} saveRequest={hasSaved} bindProject={bindProject} project={shareable} workspace={workspace} network={network} view={view} onLoad={load}
      testing={testing} mode={graph?'Visual':mode} onCode={showCode} onLogic={showLogic} onTest={showTest}
      onTryPath={i=>{if(Number.isInteger(i)&&i>=0&&i<p.paths.length){jumpTo(i);requestPath(t=>t+1);}showTest();}}/>
    {!dirty&&exercise&&<ExerciseGuide exercise={exercise} network={network}/>}
    {!dirty&&historyOpen&&<div className="ls-versions">
      <div className="ls-kicker">Versions saved in this tab</div>
      {snapshots.map((s,i)=><button key={i} onClick={()=>notice(()=>{load(importProject(s.source,network));showHistory(false);})}>{s.name||'Untitled project'} <small>{new Date(s.at).toLocaleString()}</small></button>)}
      {!snapshots.length&&<p>Save a draft to keep up to eight versions in this tab.</p>}
    </div>}
    {!testing&&!graph&&<div inert={dirty} className="ls-modetools">
      {code?<nav className="ls-modes" aria-label="Code files">
        {!advanced&&<button aria-pressed={pathsTab} onClick={()=>chooseRaw(false)}><Braces size={16}/>paths.json</button>}
        <button aria-pressed={!pathsTab} onClick={()=>chooseRaw(true)}>Raw script</button>
        {advanced&&<button onClick={()=>changeMode('Visual')}>Return to rules</button>}
      </nav>:<nav className="ls-modes" aria-label="Editing mode">
        {Object.entries(modes).map(([x,Icon])=><button key={x} aria-pressed={mode===x} onClick={()=>changeMode(x)}><Icon aria-hidden="true" size={16}/>{x}</button>)}
      </nav>}
      <div className="ls-tools ls-links">
        {(!showExplorer||(!code&&rulePanel)||!showFiles)&&<a href="/sandbox" target="_blank" rel="noopener">SilverScript &amp; Argent <ArrowUpRight size={14}/></a>}
        <button aria-pressed={showReview} onClick={()=>{
          if(window.innerWidth>=1100)toggleReview(!showReview);
          else {toggleReview(true);requestAnimationFrame(()=>focusPanel(review));}
        }}><PanelRight size={15}/>Review</button>
        {visual&&<button className="ls-open-rules" aria-expanded={mobileRules} onClick={()=>{toggleFiles(true);setMobileRules(!mobileRules);setLibrary(true);}}><Plus size={14}/>Rules</button>}
      </div>
    </div>}
    {!advanced&&!dirty&&rawBackup&&<div className="ls-tools ls-origin">
      <small>Your raw code is in Saved versions. Undo can reverse a restore.</small>
      <button type="button" onClick={()=>{load(rawBackup);showCode();}}>Restore raw code</button>
    </div>}
    {feedback&&<div className="ls-feedback" role="status">{feedback}<Tool label="Dismiss" icon={X} short onClick={()=>notify('')}/></div>}
    {!dirty&&workspace&&<div className="ls-tools ls-origin">
      <small>Separate script copy, {workspace.slice(0,8)}</small>
      <button disabled={p.raw===source.original.raw} onClick={()=>{load(source.original);notify('Original bytes restored. Undo returns to your edit.');}}>Restore compiled bytes</button>
    </div>}
    {testing&&view.error&&<div className="ls-inspect">
      <h2>Complete the script before testing</h2><p role="alert">{view.error}</p>
      <button onClick={advanced?showCode:showLogic}>{advanced?'Edit code':'Edit rules'}</button>
    </div>}
    {!testing&&(graph?<LogicInspector key={p.raw} project={p} view={view} download={download} onCode={showCode} onTest={showTest}
      mappedSource={rawSource} mapping={rawMap} initialOffset={focus?.offset} reveal={revealSource}/>:<div className="ls-work">
    {(mode!=='Advanced'||showExplorer)&&<div inert={dirty} className="ls-left" data-open={mobileRules} ref={rail} tabIndex={-1}>
      {explorer && !code && <div className="ls-rail-tabs">
        <button aria-pressed={!rulePanel} onClick={()=>setLibrary(false)}>Projects</button>
        <button aria-pressed={rulePanel} onClick={()=>setLibrary(true)}>Rules</button>
      </div>}
      {explorer && (code||!rulePanel) ? <div key={hasSaved}>{explorer}</div> : <>
      {libraryPanel}</>}
    </div>}
    <article className="ls-center">
    {mode!=='Advanced'?<>
      <div className="ls-path-row">
        <div><h2>Spending paths</h2><p>Choose any one path. All its conditions must hold.</p></div>
        <Tool icon={Plus} label="Add path" disabled={p.paths.length>=12} onClick={()=>addPath(false)}/>
      </div>
      <div className="ls-tools ls-paths">{p.paths.map((x,i)=><button key={i} aria-pressed={i===index} onClick={()=>jumpTo(i)}>{x.label||'Path '+(i+1)}</button>)}</div>
      {visual&&<div className="ls-tools ls-zoom">
        <button onClick={()=>resize(Math.max(60,scale-10))} aria-label="Zoom out">−</button>
        <button onClick={()=>resize(100)}>{scale}%</button>
        <button onClick={()=>resize(Math.min(140,scale+10))} aria-label="Zoom in">+</button>
        <button onClick={fit}>Fit</button>
        <Tool short icon={Copy} label="Duplicate path" disabled={p.paths.length>=12} onClick={()=>addPath(true)}/>
        <Tool short icon={Trash2} label="Remove path" disabled={p.paths.length===1} onClick={()=>{update({paths:p.paths.filter((_,i)=>i!==index)});choose(0);select(0);}}/>
      </div>}
      {visual?<div className="ls-graph" ref={board} tabIndex={0} aria-label="Connected spending paths" {...grip}>
        <div className="ls-tree" style={{'--branch':244*scale/100+'px','--nodeSize':Math.max(13,14*scale/100)+'px'}}>
          <div className="ls-root"><LockKeyhole size={15}/>{p.paths.length>1?'Any one path':'Covenant input'}</div>
          <div className="ls-columns">
            {p.paths.map((t,i)=><div key={i} data-path={i} className="ls-lane" aria-current={index===i} onDragOver={e=>e.preventDefault()} onDrop={e=>drop(e,i,t.rules.length)}>
              <button className="ls-lane-name" onClick={()=>jumpTo(i)}><span>Path {i+1}</span> {t.label||'Untitled'}</button>
              {t.rules.map((r,j)=><div className="ls-block" key={references[i].nodes[j].id} data-step={j} data-condition={references[i].nodes[j].id}
                onDragOver={e=>e.preventDefault()} onDrop={e=>drop(e,i,j)}>
                <button aria-pressed={index===i&&position===j} draggable={index===i}
                  aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                  onKeyDown={e=>{
                    if(e.altKey && ['ArrowUp','ArrowDown'].includes(e.key)) {
                      e.preventDefault();move(j,j+(e.key==='ArrowDown'?1:-1),i);
                    }
                  }}
                  onClick={()=>{toggleReview(true);pickPath(i,j);}} data-rule={r.type}
                  onDragStart={e=>{drag.current={from:i,at:j};e.dataTransfer.setData('text/plain',blocks[r.type]);}} onDragEnd={()=>drag.current=null}>
                  <span><Mark type={r.type}/>{blocks[r.type]}</span>
                  <small>{explanation(r,p)}</small>
                </button>
                {index===i&&<input type="checkbox" aria-label={'Select rule '+(j+1)+' to copy'} checked={picked.includes(j)} onChange={()=>mark(picked.includes(j)?picked.filter(x=>x!==j):[...picked,j])}/>}
              </div>)}
              <button className="ls-tail" onClick={()=>{jumpTo(i);setLibrary(true);setMobileRules(true);toggleFiles(true);requestAnimationFrame(()=>focusPanel(rail));}}><Plus size={14}/>Add rule</button>
            </div>)}
          </div>
        </div>
      </div>:null}
      <div className="ls-inspector" tabIndex={-1} ref={inspector}>
        <div className="ls-path-edit"><label>Action name<input value={path.label} maxLength={60} onChange={e=>changePath({label:e.target.value})}/></label>
        {visual&&<div className="ls-tools">
          {picked.length>1&&<>
            <button type="button" disabled={picked.includes(0)} onClick={()=>moveGroup(-1)}>Move selected up</button>
            <button type="button" disabled={picked.includes(path.rules.length-1)} onClick={()=>moveGroup(1)}>Move selected down</button>
          </>}
          <button onClick={copySelection} disabled={!focusRule}>Copy {picked.length||1}</button>
          <Tool icon={Clipboard} label="Paste" onClick={pasteSelection} disabled={!clip||clip.length+path.rules.length>32}/>
        </div>}</div>
        {visual&&focusRule&&<>
          <small>Use Alt + ↑ or ↓ on a condition to move it. Select several to move them together.</small>
          {mapping&&<div className="ls-compiled ls-portable-code"><small>Script bytes, offset {mapping[index][position].start}</small><code>{mapping[index][position].hex}</code></div>}
          <div className="ls-rule-head"><h3><Settings2 size={16}/>{blocks[focusRule.type]}</h3>{ruleTools(position)}</div>
          <RuleForm r={focusRule} people={p.actors} replace={x=>replace(position,x)}/>
        </>}
        {!visual&&<ol className="ls-rules">
          {path.rules.map((r,i)=><li key={i} data-step={i} tabIndex={-1} data-selected={i===position} onFocus={()=>select(i)}>
            <div className="ls-rule-head"><h3><Mark type={r.type}/>{blocks[r.type]}</h3>{ruleTools(i)}</div>
            <RuleForm r={r} people={p.actors} replace={x=>replace(i,x)}/>
          </li>)}
        </ol>}
      </div>
      {people}
      {!visual&&<div className="ls-guided-add"><h2>Add a condition</h2><div className="ls-tools">{Object.entries(blocks).map(([type,label])=>
        <button key={type} onClick={()=>add(type)} disabled={path.rules.length>=32}><Mark type={type}/>{label}</button>)}</div></div>}
      {visual&&<div className="ls-tools ls-jump"><button onClick={()=>focusPanel(rail)}><Plus size={16}/>Rule library</button><button aria-pressed={showReview} onClick={()=>{
          if(window.innerWidth>=1100)toggleReview(!showReview);
          else {toggleReview(true);requestAnimationFrame(()=>focusPanel(review));}
        }}>Review path</button></div>}
    </>:pathsTab?<>
      <Suspense fallback={
        <div className="path-source" aria-busy="true">
          <div className="path-toolbar" role="status">Opening paths.json</div>
          <div className="path-buffer" aria-hidden="true"/>
          <div className="path-footer" aria-hidden="true"/>
        </div>
      }>
        <PathSource key={recovery.key} project={p} network={network} pub={fixture.pub} selected={position} branch={index} dirty={dirty}
          baseSaved={!!query.get('project')||(p===initialProject.current&&query.get('start')!=='successor')}
          recovery={recovery} setDirty={setDirty} notice={notify} download={download}
          paused={paused} applied={applied} onPause={hold} focusRule={focus?.typed}
          apply={(paths,text,target)=>{
            const next={...p,paths};
            edit(next);
            if(text)rememberApplied({project:next,text,anchor:0,head:0});
            jumpTo(target?.i??Math.min(index,paths.length-1),target?.j??0);
            refreshSaved(n=>n+1);
          }}
          toLogic={(i,j)=>{jumpTo(i,j);showLogic();}}/>
      </Suspense>
      <div className="path-actors" aria-label="Participant references">
        {p.actors.map(x=><span key={x.id}><kbd>{x.id}</kbd>{x.name||'Unnamed'}</span>)}
      </div>
    </>:<>
        <h2>Raw script or assembly</h2>
        <p>Only enter public script data. {advanced?'Your visual paths remain separate.':'While this editor is empty, the review and tests use your visual rules.'}</p>
        <RawEditor error={advanced ? view.error : ''} value={p.raw} onChange={raw=>update({raw})}
          spot={focus?.start!=null?focus:null} onInspect={advanced&&!view.error?inspectSource:null}/>
        {advanced&&<><h2>Witness order</h2>
        <p>First entry is pushed first. Values are temporary public test bytes. Never paste a live signature or secret.</p>
        {p.witness.map((type,i)=><div className="ls-person" key={i}><label>Item {i+1}
          <select value={type} onChange={e=>update({witness:p.witness.map((x,j)=>i===j?e.target.value:x)})}>
            {['bytes','integer','signature','selector','preimage'].map(x=><option key={x}>{x}</option>)}
          </select></label><label>Encoded test bytes<input autoComplete="off" value={items[i]||''} onChange={e=>{stop();report([]);setItems(p.witness.map((_,j)=>j===i?e.target.value:items[j]||''));}}/></label></div>)}
        <div className="ls-tools"><button disabled={p.witness.length>=32} onClick={()=>update({witness:[...p.witness,'bytes']})}>Add witness</button>
          {p.witness.length>=32&&<small>The raw editor supports 32 witness items.</small>}
          <button disabled={!p.witness.length} onClick={()=>update({witness:p.witness.slice(0,-1)})}>Remove last item</button></div></>}
        <ScriptBench raw={p.raw} onChange={raw=>update({raw})} view={view} onNotice={notify}/>
      </>}
    </article>
    <aside ref={review} tabIndex={-1} aria-label="Project review">
      {dirty?<p>Apply your changes to refresh the script and tests.</p>:<>
      {pathsTab&&<div className="path-picker" aria-label="Review a path">{p.paths.map((x,i)=><button key={i} aria-pressed={index===i} onClick={()=>jumpTo(i)}>{x.label||'Path '+(i+1)}</button>)}</div>}
      {visual&&mapping&&focusRule&&<section className="ls-selection" aria-label="Condition code">
        <div className="ls-kicker">Selected condition</div>
        <h2><Mark type={focusRule.type}/>{blocks[focusRule.type]}</h2>
        <p>{explanation(focusRule,p)}</p>
        <div className="ls-compiled">
          <small>Script bytes, offset {mapping[index][position].start}</small>
          <code>{mapping[index][position].hex}</code>
        </div>
        <div className="ls-tools">
          <button onClick={()=>focusPanel(inspector)}><Settings2 size={15}/>Edit condition</button>
          <button onClick={()=>{requestFocus({typed:true});showCode();}}>Show in Code</button>
        </div>
      </section>}
      <div className="ls-kicker">Review, {network}</div>
      <h2>{advanced?'Raw script':path.label||'Selected path'}</h2>
      {!advanced&&<>
        {path.rules.map((r,i)=>visual&&mapping&&position===i?null:<div className="ls-review-line" key={i}><Mark type={r.type}/><span>{explanation(r,p)}</span></div>)}
        {mapping&&<PathXray project={p} view={view} index={index}/>}
        {!active?.dest&&!view.error&&<p className="ls-warn">No recipient restriction on this path.</p>}
        {!view.error&&!path.rules.some(r=>r.type==='approve'||r.type==='quorum')&&<p className="ls-warn">No signature required. Anyone satisfying these conditions can spend. Funding is unavailable.</p>}
        {p.paths.length===1&&<p>No alternate exit. Missing a required key or secret can lock funds indefinitely.</p>}
        {p.paths.some(t=>t.rules.some(r=>r.type==='time'||r.type==='delay'))&&p.paths.length>1&&<p className="ls-warn">A delayed path does not close earlier paths. Claim and refund can compete once both sets of conditions hold.</p>}
      </>}
      {shareable!==p?<p role="alert" className="ls-warn">A public key belongs to a temporary participant in this simulator. Replace the sample key to continue. Saved copies with this key are for analysis only.</p>:
        shareable.analysisOnly&&<p className="ls-warn">This copy is for analysis only. Funding and signing are disabled.</p>}
      {view.error?<p role="alert">{view.error}</p>:<>
        {advanced?<p>Raw bytes are preserved. The purpose and safety of this program are unknown.</p>:
          view.unbound.length>0&&<p className="ls-note">Temporary test keys. Export saves your rules as a draft. Do not send funds to this script.</p>}
        <h2>Test this path</h2>
        <dl>{[['Sample input','1 KAS'],['Output',kasAmount(outputRange(active).sample)+' KAS'],['Lock time',active?.lock||'0'],['Sequence',active?.sequence||'0']].map(([label,v])=>
          <div key={label}><dt>{label}</dt><dd>{v}</dd></div>)}</dl>
        <div className="ls-tools">
          {!outputRange(active).possible&&<small>These rules need a different input amount. Open Test → Transaction to choose one.</small>}
          {personal?<small>Only blank participant keys can use the simulation.</small>:advanced&&p.witness.length?
            <button onClick={showTest}>Review sample witnesses in Test</button>:
          <button className="ls-primary" disabled={busy} onClick={simulate}><Play size={16}/>{busy?'Running':'Run scenarios'}</button>}
          {busy&&<button onClick={stop}>Cancel</button>}
        </div>
        <div aria-live="polite">{results.map(r=><p key={r.label} className={r.unexpected?'ls-warn':''}>{r.label}, {r.result}{r.unexpected?' (unexpected result)':''}</p>)}</div>
        <small>Test witnesses go to the server’s Kaspa engine in a simulated version 0 P2SH spend. No broadcast. Only use sample values.</small>
        <details open={mode!=='Guided'}>
          <summary>Script and P2SH lock, {view.redeem.length/2} bytes</summary>
          {(visual||pathsTab)&&mapping&&<div className="ls-mapping">
            <small>Byte offset, select to edit the condition</small>
            {mapping[index].map(({start,hex},n)=><button key={n} aria-pressed={n===position} onClick={()=>pickPath(index,n)}>
              <span>{start.toString(16).padStart(4,'0')}, {blocks[path.rules[n].type]}</span><code>{hex}</code>
            </button>)}
          </div>}
          <small>Complete redeem script</small><code>{view.redeem}</code>
          <button onClick={async()=>{try{await navigator.clipboard.writeText(view.redeem);notify('Redeem script copied.');}catch{notify('Clipboard unavailable. Select the redeem script above.');}}}>Copy script</button>
          <small>Locking script</small><code>{view.lock}</code>
          <small>Instruction order</small><code>{view.rows.map(x=>x.name).join(' ')}</code>
          {active&&<><small>Witness order, bottom to top, first item pushed first</small><code>{witnessPlan(active,p).join(' → ')}</code></>}
        </details>
        <small>Execution checks this input only. It cannot confirm relay fees, spendable coins, finality or recovery.</small>
      </>}
      {!shareable.analysisOnly&&<Agreement project={p} network={network} room={room} setRoom={setRoom} load={load} download={download}/>}
      {!dirty&&!view.error&&!advanced&&!shareable.analysisOnly&&view.unbound.length>0&&<ExitRehearsal project={p} network={network} pub={fixture.pub}/>}
      {!view.error&&!advanced&&!shareable.analysisOnly&&view.unbound.length===0&&<ProjectActions project={p} network={network} branch={index} download={download}
        agreement={agreement}/> }
      <div className="ls-tools"><Link to="/opcodes">Opcode reference</Link><Link to="/recover">Recovery</Link><Link to="/activity">My activity</Link></div>
    </>}
    </aside>
    </div>)}
    {!dirty&&!view.error&&<div className="ls-test-dock" ref={lab} tabIndex={-1}><ScenarioLab exercise={exercise} pathRequest={pathRequest} dedicated={testing} onEdit={i=>{if(advanced)showCode();else{jumpTo(i);showLogic();}}} project={p} network={network} fixture={fixture} index={index} items={items} view={view}/></div>}
  </div>;
}
