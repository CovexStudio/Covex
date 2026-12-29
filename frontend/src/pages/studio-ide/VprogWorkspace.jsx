import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Braces, Code2, Download, FileUp, FolderOpen, GitBranch, History, LayoutPanelLeft,
  LifeBuoy, Play, RotateCcw, Save, ScanEye, ShieldCheck, Undo2 } from '../../lib/routeIcons.js';
import IdeEditor from './IdeEditor.jsx';
import VprogProofInspector from '../../components/VprogProofInspector.jsx';
import { guestAdapter, recordIntent, replay, reconcile, readGraph } from '../../lib/vprogModel.js';
import {
  createLocalProject, inspectProject, importProject, exportProject, exportTrace, readLocal, saveLocal,
  previewIntent, fields, scenes, tones, sourceText, LIMIT,
} from '../../lib/vprogProject.js';
import './vprog.css';

const panels = {
  'Visual Builder':GitBranch,'Source Editor':Code2,'State Explorer':Braces, Simulator:Play,
  'Interface Designer':LayoutPanelLeft,'Proof Inspector':ScanEye,Settlement:ShieldCheck,Recovery:LifeBuoy,
};
const reasons = {
  accepted:'Approved locally', pending:'More approvals required', unauthorized:'Reviewer is not eligible',
  changed:'Request changed', expired:'Approval expired', duplicate:'Duplicate reviewer', replay:'Replay blocked',
  insufficient:'Insufficient budget',
};
const fictional = n => n.toLocaleString('en-US');
const histories = steps => steps.map(step => step.record);
const action = (label,handler,Icon,primary=false) =>
  <button type="button" className={'ide-btn'+(primary?' ide-btn-mint':'')} onClick={handler}>
    <Icon aria-hidden size={16}/>{label}</button>;

function file(name,raw) {
  const blob = new Blob([raw], {type:'application/json'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
}

function NumberInput({label,value,onChange}) {
  return <label>{label}<input inputMode="numeric" value={value || ''} maxLength={10} onChange={e=>{
    if (/^\d*$/.test(e.target.value)) onChange(Number(e.target.value));
  }}/></label>;
}

function Graph({model,update,select}) {
  const change = patch => update(sourceText({...model,...patch}));
  const names = model.reviewers;
  return <div className="vp-graph">
    <fieldset><legend>Opening state</legend>
      <div className="vp-grid">
        <NumberInput label="Budget in credits" value={model.total} onChange={total=>change({total})}/>
        <label>First grant ID<input value={model.grantId} maxLength={32} onChange={e=>change({grantId:e.target.value})}/></label>
        <NumberInput label="Credits per grant" value={model.amount} onChange={amount=>change({amount})}/>
      </div>
      <label className="vp-choice"><input type="checkbox" checked={model.processed} onChange={e=>change({processed:e.target.checked})}/>
        Start with the first grant already reserved</label>
    </fieldset>
    <fieldset><legend>Reviewer permissions</legend>
      <div className="vp-grid">{names.map((name,i)=><label key={i}>Reviewer {i+1}
        <span className="vp-field"><input maxLength={32} value={name} onChange={e=>change({reviewers:names.with(i,e.target.value)})}/>
          <button type="button" aria-label={'Remove reviewer '+(i+1)} onClick={()=>change({reviewers:names.filter((_,idx)=>idx!==i)})}>×</button></span>
      </label>)}</div>
      <div className="ide-row">
        {names.length<8&&<button type="button" className="ide-btn" onClick={()=>change({reviewers:[...names,'']})}>Add reviewer</button>}
        <NumberInput label="Required approvals" value={model.required} onChange={required=>change({required})}/>
      </div>
      <p>The local program checks distinct reviewers, the request and its expiry at each step.</p>
    </fieldset>
    <fieldset><legend>Reserve credits</legend>
      <p>The program records each grant ID once. When the rule passes, the same number of credits moves from available to reserved. The total stays fixed.</p>
      <div className="ide-row">{action('Try a request',()=>select('Simulator'),Play,true)}
        {action('Edit source',()=>select('Source Editor'),Code2)}</div>
    </fieldset>
  </div>;
}

function StateReadout({trace, compact=false}) {
  if (!trace) return <p>Complete the rules to calculate the opening balance.</p>;
  const {state,rights} = trace;
  return <>
    <dl className="vp-ledger">
      <dt>Available</dt><dd>{fictional(state.available)}</dd>
      <dt>Reserved</dt><dd>{fictional(state.reserved)}</dd>
      <dt>Total credits</dt><dd>{fictional(state.available+state.reserved)}</dd>
    </dl>
    <p>{state.processed.length ? 'Processed grants '+state.processed.join(', ') : 'No grants reserved.'}</p>
    {!compact&&<>
      <p>Approval requires {rights.required} of {rights.reviewers.length} eligible reviewers. {rights.reviewers.join(', ')}.</p>
      <p>Available and reserved hold whole credits. Processed IDs form a unique set. The simulation cannot pay a grantee.</p>
      <details><summary>History reference</summary><code>{trace.head}</code></details>
    </>}
  </>;
}

function HistoryPanel({trace,compact=false}) {
  if (!trace?.position) return <p>There are no ordered requests in this scenario.</p>;
  const rows = compact ? trace.trace.slice(-1) : trace.trace.toReversed();
  return <div className="vp-history">
    {rows.map(step=><details key={step.reference}>
      <summary>Grant {step.record.grantId} <strong>{reasons[step.verdict]}</strong></summary>
      <p>Position {step.position} in the local lane. {step.record.approvals.map(a=>a.reviewer).join(', ') || 'No votes'}.</p>
      <p>Available changed from {fictional(step.before.available)} to {fictional(step.after.available)}. Reserved changed from {fictional(step.before.reserved)} to {fictional(step.after.reserved)}.</p>
      <p>Read {step.reads.join(', ')}. {step.writes.length ? 'Updated '+step.writes.join(', ')+'.' : 'No fields changed.'}</p>
      <code>{step.reference}</code>
    </details>)}
  </div>;
}

function Simulation({project,change,analysis,notify,attempt,clear}) {
  const {build,trace} = analysis;
  const {votes,grantId} = project.scenario;
  function run(replace=false) {
    const prefix = replace ? project.records.slice(0,-1) : project.records;
    const previous = replace ? replay(build,prefix) : trace;
    const row = recordIntent(build,previous,{grantId,votes});
    const result = reconcile(build,trace,[...prefix,row]);
    if (result.current.stale) throw new Error(result.current.issue);
    const step = result.current.trace.at(-1);
    change({...project,records:histories(result.current.trace)});
    notify(reasons[step.verdict]+'. '+(result.undo.length ? 'The previous branch is stale. ' : '')+
      fictional(step.after.available)+' available and '+fictional(step.after.reserved)+' reserved.');
  }
  return <div className="ide-stack">
    <label>Request ID<input value={grantId} maxLength={32} onChange={e=>change({...project,scenario:{grantId:e.target.value,votes:[]}})}/></label>
    <fieldset><legend>Simulated approvals</legend>
      <p>Reserve {fictional(build.model.amount)} fictional credits with {build.model.required} distinct approvals.</p>
      {build.model.reviewers.map(name=><label key={name} className="vp-choice"><input type="checkbox" checked={votes.includes(name)}
        onChange={e=>change({...project,scenario:{grantId,votes:e.target.checked?[...votes,name]:votes.filter(v=>v!==name)}})}/>{name}</label>)}
      <p>These choices only supply test inputs. Each run creates a new local request bound to the current history.</p>
    </fieldset>
    {trace.position>0&&<p className="vp-outcome">{reasons[trace.trace.at(-1).verdict]} for grant {trace.trace.at(-1).record.grantId}.
      {' '}{fictional(trace.state.available)} available and {fictional(trace.state.reserved)} reserved.</p>}
    <div className="ide-row">
      {action('Run request',()=>attempt(()=>run()),Play,true)}
      {trace.position>0&&<>
        {action('Replace last request',()=>attempt(()=>run(true)),History)}
        {action('Undo last request',()=>attempt(()=>{
          const result = reconcile(build,trace,project.records.slice(0,-1));
          change({...project,records:histories(result.current.trace)});
          notify('The orphaned result is stale. The last trusted balances were restored.');
        }),Undo2)}
        {action('Start over',clear,RotateCcw)}
      </>}
    </div>
    <HistoryPanel trace={trace}/>
  </div>;
}

const sceneCopy = {
  Pending:'Waiting for another approval.', Rejected:'The request did not meet the rule.',
  Disputed:'Two histories disagree. Check the last trusted state.', Settled:'A participant would need a verified settlement record here.',
  Stale:'The previous run belongs to an older program.', Recovery:'Restore the original project and its ordered history.',
};

function Designer({project,change,trace,select,attempt}) {
  const view = project.view;
  const update = patch => change({...project,view:{...view,...patch}});
  function choose(label,key,values) {
    return <label>{label}<select value={view[key]} onChange={e=>update({[key]:e.target.value})}>
      {values.map(value=><option key={value} value={value}>{value}</option>)}
    </select></label>;
  }
  const value = trace.state[view.read];
  return <div className="ide-stack">
    <p>Bind text and one button to the local workspace. Labels are plain text. The interface controls presentation only.</p>
    <div className="vp-grid">
      <label>Heading<input maxLength={80} value={view.heading} onChange={e=>update({heading:e.target.value})}/></label>
      <label>Button label<input maxLength={80} value={view.label} onChange={e=>update({label:e.target.value})}/></label>
      {choose('Read field','read',fields)}
      {choose('Button intent','intent',['review','inspect'])}
      {choose('Accent','tone',tones)}
      {choose('Preview state','scene',scenes)}
    </div>
    <section className="vp-preview" data-tone={view.tone} aria-label="Local interface preview">
      <span>{view.scene} preview only</span><h3>{view.heading}</h3>
      <p>{view.read}</p>
      <strong>{Array.isArray(value)?value.join(', ') || 'No grants':fictional(value)+' fictional credits'}</strong>
      {view.scene === 'Current' ?
        <button className="ide-btn" onClick={()=>attempt(()=>select(previewIntent(project)))}>{view.label.trim() || 'Open '+view.intent}</button> :
        <p>{sceneCopy[view.scene]} This is a layout rehearsal.</p>}
    </section>
  </div>;
}

function Inspect({panel,analysis,project,attempt}) {
  const {build,trace} = analysis;
  if (panel === 'State Explorer') return <div className="ide-stack">
    <StateReadout trace={trace}/>
    <h3>Ordered activity</h3>
    <p>Only recorded inputs enter the local history. Unrun choices are provisional. No independent execution or settlement is available.</p>
    <HistoryPanel trace={trace}/>
  </div>;
  if (panel === 'Proof Inspector') {
    return <div className="ide-stack">
      <p>{guestAdapter.reason}</p>
      <p>Inspect the local inputs and state below. A reference pin alone cannot establish execution.</p>
      <details><summary>Reference revision</summary><code>{guestAdapter.upstream}</code></details>
      {build&&<details><summary>Local build manifest</summary><pre>{sourceText(build.manifest)}</pre></details>}
      <Link to="/roadmap?area=execution#review">Review the protocol requirements</Link>
    </div>;
  }
  if (panel === 'Settlement') return <div className="ide-stack">
    <h3>No payment or settlement</h3>
    <p>Reservations allocate fictional credits. This program has no payout rule, recipient transaction, wallet approval, proof cost or network fee.</p>
    <p>Settlement would require independently verified execution, an approved verifier and a tested exit. A reservation alone cannot transfer funds.</p>
    <Link to="/activity?rehearsal=treasury">Open the separate treasury settlement rehearsal</Link>
  </div>;
  return <div className="ide-stack">
    <h3>Restore the local project</h3>
    <p>Export the project, then import it in Studio on another device. Compare the program and history references before continuing. A missing interval stops replay.</p>
    <p>The file contains the source, visual rules, interface, ordered inputs and test vectors. Keep it private if your custom text is sensitive. Never enter wallet secrets.</p>
    <div className="ide-row">
      {action('Export project',()=>attempt(()=>file('project.vprog.json',exportProject(project))),Download,true)}
      {trace&&!trace.stale&&action('Export trace',()=>attempt(()=>file('history.vprog.json',exportTrace(project))),Download)}
    </div>
    <p>This program has no real deposits or exit rights.</p>
    <Link to="/recover?rehearsal=treasury">Inspect the separate treasury recovery rehearsal</Link>
  </div>;
}

function openSelection(selection) {
  if (selection === 'blank' || selection === 'treasury') return {project:createLocalProject(selection === 'treasury')};
  try { return readLocal(selection); } catch (error) { return {reason:error.message}; }
}

export default function VprogWorkspace({selection}) {
  // Keep one return point only while this workspace is open. Draft contents
  // never travel in the URL or browser history, including on Back and Forward.
  const [origin,park] = useState(null);
  return <Editor key={selection} selection={selection} origin={origin} park={park}/>;
}

function Editor({selection,origin,park}) {
  const navigate = useNavigate();
  const {state,key} = useLocation();
  const resumed = origin?.key === key;
  const fromImport = origin?.target === selection;
  const [doc,load] = useState(()=>resumed && origin.buffer ? origin.buffer.doc : openSelection(selection));
  const [panel,setPanel] = useState(()=>Object.hasOwn(panels,state?.vprogPanel) ? state.vprogPanel : 'Visual Builder');
  const [message,notify] = useState('');
  const [error,warn] = useState('');
  const [busy,working] = useState(false);
  const [previous,remember] = useState(null);
  const [undo,setUndo] = useState(()=>resumed ? origin.buffer?.undo : null);
  const atOrigin = resumed && !previous;
  useEffect(()=>{
    // A clean draft reopens from storage so a newer save in another tab wins.
    if (atOrigin) park(current=>({...current,buffer:doc.dirty || undo ? {doc,undo} : null}));
  },[atOrigin,doc,undo,park]);
  const editors = useRef(new Map());
  const fileInput = useRef(null);
  const title = useRef(null);
  const {project,opaque} = doc;
  const analysis = useMemo(()=>project && inspectProject(project),[project]);
  const {graph,trace,build,issue} = analysis || {};
  function select(name) {
    setPanel(name); warn(''); notify('');
    const trigger = document.activeElement;
    requestAnimationFrame(()=>{
      // Focus the heading after rendering unless the user already moved
      // on. An unmounted trigger leaves focus on the document body.
      const current = document.activeElement;
      if (current !== trigger && (current !== document.body || trigger?.isConnected)) return;
      title.current?.focus();
      title.current?.scrollIntoView({block:'nearest'});
    });
  }
  const attempt = fn => {
    try { warn('');notify('');fn(); } catch (e) { warn(e.message); }
  };
  function change(updated) {
    load({...doc,project:updated,dirty:true});
    notify('');warn('');
  }
  function source(value) {
    let grantId = project.scenario.grantId;
    try { grantId = readGraph(value).grantId; } catch { /* Custom source stays intact. */ }
    if (value !== project.source) change({...project,source:value,scenario:{grantId,votes:[]}});
  }
  function clear() {
    const reset = {votes:[],grantId:graph?.grantId || ''};
    setUndo({records:project.records,scenario:project.scenario,reset});
    change({...project,records:[],scenario:reset});
    notify('Returned to the opening state. Restore history to undo.');
  }
  function restore() {
    // Program edits and any fresh choices replace the reset object. Never
    // restore votes over those edits, even if the source text changed back.
    const untouched = project.scenario === undo.reset && !project.records.length;
    change({...project,records:undo.records,scenario:untouched ? undo.scenario : project.scenario});
    setUndo(null);
  }
  async function save(copy=false) {
    working(true);warn('');notify('');
    try {
      const result = await saveLocal(project,copy?{}:doc);
      load(current=>({...current,...result,dirty:current.project !== project}));
      notify('Saved in this browser.');
      if (result.id !== selection) {
        if (previous) {
          const buffer = previous.doc.dirty || previous.undo ? previous : null;
          park({key,target:result.id,buffer});
        } else if (fromImport) {
          park({...origin,target:result.id});
        }
        navigate('/studio?vprog='+result.id,{replace:!previous,state:{vprogPanel:panel}});
      }
    } catch (e) { warn(e.message); } finally {working(false);}
  }
  async function read(event) {
    const chosen = event.target.files?.[0];
    event.target.value = '';
    if (!chosen) return;
    working(true);
    try {
      if (chosen.size > LIMIT) throw new Error('Choose a project up to 512 KiB.');
      const bytes = await chosen.arrayBuffer();
      const raw = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
      const imported = importProject(raw);
      // TextDecoder consumes a UTF-8 byte order mark. Uninterpreted files
      // must export from the original bytes, including any leading mark.
      if (imported.opaque) imported.opaque = bytes;
      editors.current.clear();
      remember({doc,undo});load({...imported,dirty:true});setUndo(null);select('Visual Builder');
      notify(imported.reason || 'Imported a separate copy. Save to keep it in this browser.');
    } catch (e) { warn(e.message); } finally {working(false);}
  }
  function returnToPrevious() {
    if (!previous) return navigate(-1);
    load(previous.doc);
    setUndo(previous.undo);
    remember(null);
    select('Visual Builder');
  }
  const safe = trace && !trace.stale;
  return <section className="vp-work" data-testid="vprog-workspace">
    <header className="vp-header">
      <Link to="/studio?pick=1"><FolderOpen size={17} aria-hidden/>Studio</Link><h1>Local vProg</h1>
      {project&&<input readOnly={busy} aria-label="Project name" maxLength={80} value={project.title} onChange={e=>change({...project,title:e.target.value})}/>}
      <div className="ide-row">
        {!busy&&project&&action('Save draft',()=>save(),Save)}
        {!busy&&doc.id&&project&&action('Save a copy',()=>save(true),Save)}
        {!busy&&!previous&&!fromImport&&<button type="button" className="ide-btn" onClick={()=>fileInput.current.click()}><FileUp size={16} aria-hidden/>Import</button>}
        <input ref={fileInput} hidden aria-label="Import vProg project" type="file" accept=".json,application/json" onChange={read}/>
        {(project||opaque)&&action('Export',()=>attempt(()=>file('project.vprog.json',opaque ?? exportProject(project))),Download)}
        {(previous||fromImport)&&!busy&&<button type="button" className="ide-btn" onClick={returnToPrevious}><Undo2 size={16} aria-hidden/>Return to previous</button>}
      </div>
    </header>
    <div className="vp-feedback" role="status">{busy?'Working locally…':message || doc.reason ||
      (doc.dirty?'Unsaved changes. Save or export before leaving.':doc.id?'Saved in this browser.':'Local model only. No account is needed.')}</div>
    {error&&<p role="alert" className="vp-error">{error}</p>}
    {project&&<div className="vp-desk" inert={busy}>
      <nav aria-label="vProg workspace" className="vp-panels">
        {Object.entries(panels).map(([name,Icon])=><button key={name} aria-pressed={name===panel} onClick={()=>select(name)}>
          <Icon aria-hidden size={17}/>{name}
        </button>)}
      </nav>
      <label className="vp-switch">View<select value={panel} onChange={e=>select(e.target.value)}>
        {Object.keys(panels).map(name=><option key={name}>{name}</option>)}
      </select></label>
      <div className="vp-edit">
        <h2 tabIndex="-1" ref={title}>{panel}</h2>
        {issue&&<p className="vp-error" role="alert">{!graph?'Source only. ':trace?.stale?'Stale history. ':''}{issue}</p>}
        {trace?.stale&&action('Start a fresh history',clear,RotateCcw)}
        {undo&&<button className="ide-btn" onClick={restore}>Restore history</button>}
        {panel === 'Visual Builder'&&graph&&<Graph model={graph} update={source} select={select}/>}
        {panel === 'Source Editor'&&<>
          <p>grants.json controls the local model. Comments and custom fields remain source only. Any change resets approval choices.</p>
          <div className="vp-source"><IdeEditor path="grants.json" onChange={source} value={project.source} states={editors}/></div>
        </>}
        {panel==='Simulator'&&safe&&<Simulation {...{project,change,analysis,notify,attempt,clear}}/>}
        {panel==='Interface Designer'&&safe&&<Designer {...{project,change,trace,select,attempt}}/>}
        <div hidden={panel!=='Proof Inspector'} className="vp-comparison">
          <VprogProofInspector project={project}/>
        </div>
        {['State Explorer','Proof Inspector','Settlement','Recovery'].includes(panel)&&<Inspect {...{panel,analysis,project,attempt}}/>}
        {((panel==='Visual Builder'&&!graph)||(['Simulator','Interface Designer'].includes(panel)&&!safe))&&
          <button type="button" className="ide-btn" onClick={()=>select('Source Editor')}><Code2 size={16} aria-hidden/>Open Source Editor</button>}
      </div>
      <aside className="vp-side ide-stack" aria-label="Model status">
        <h3>{trace?.stale?'Last trusted state':'Local state'}</h3>
        <StateReadout trace={trace} compact/>
        <p>Reservations allocate fictional credits. They create no proof or payment.</p>
        {safe&&<>
          <h3>Latest result</h3><HistoryPanel trace={trace} compact/>
          {panel!=='Recovery'&&action('Export trace',()=>attempt(()=>file('history.vprog.json',exportTrace(project))),Download)}
        </>}
        {build&&<details><summary>Program reference</summary><code>{build.manifest.program}</code></details>}
        {trace&&<details><summary>Ordered history</summary><code>{trace.head}</code></details>}
        <Link to="/roadmap#treasury">Explore the community treasury</Link>
      </aside>
    </div>}
  </section>;
}
