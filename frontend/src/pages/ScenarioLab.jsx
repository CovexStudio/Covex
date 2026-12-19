import { useLayoutEffect, useRef, useState } from 'react';
import { Check, CircleAlert, Copy, Play, RotateCcw, Trash2 } from 'lucide-react';
import { explanation, kasAmount } from '../lib/logicProject.js';
import { CASE_LIMIT, pathCase, variants, boundaryCases, expectations, caseIssue, runCases, signerRoles } from '../lib/scenarioLab.js';
import { quickChecks, scenarioFacts } from '../lib/logicChecks.js';
import { compareOutcome, signerCases, sampleFlow } from '../lib/scenarioBench.js';
import TransactionScenario from './TransactionScenario.jsx';
import './scenarioBench.css';

const sameInput = (a,b) => ['index','lock','sequence','value','variant'].every(key=>a[key]===b[key])
  && JSON.stringify(a.roles)===JSON.stringify(b.roles);

function RoleChoices({row,path,project,update}) {
  const available=signerRoles(path);
  if (!available.length) return null;
  const enabled=row.roles??available;
  return <fieldset className="sb-roles">
    <legend>Sample signers</legend>
    <div className="ls-tools">
      {available.map(id=><label key={id} className="ls-check">
        <input type="checkbox" checked={enabled.includes(id)} onChange={e=>{
          const checked=e.target.checked;
          update({roles:available.filter(k=>k===id?checked:enabled.includes(k))});
        }}/>
        {project.actors.find(a=>a.id===id)?.name||'Participant '+id.toUpperCase()}
      </label>)}
    </div>
    <small>Groups use the first available signers in contract order.</small>
  </fieldset>;
}

function CaseContext({view,row,project,result,onEdit}) {
  const facts=scenarioFacts(view,row,project.witness.length);
  const name=id=>project.actors.find(a=>a.id===id)?.name||'Participant '+id.toUpperCase();
  const path=view.paths[row.index];
  const flow=!facts.issue&&sampleFlow(view,project,row,result);
  return <div className="sb-context">
    <div className="sb-heading"><h3>{path?.label|| (view.opaque?'Raw script':'Selected path')}</h3>
      {onEdit&&<button type="button" onClick={()=>onEdit(row.index)}>{view.opaque?'Edit code':'Edit rules'}</button>}</div>
    {view.opaque ? <p>This script has no editable rule map. Inspect the instruction flow in Logic.</p> :
      <ol>{project.paths[row.index].rules.map((r,i)=><li key={i}>{explanation(r,project)}</li>)}</ol>}
    {facts.issue?<small>Correct this case to preview it.</small>:<>
      <div className="sb-heading"><h3>Synthetic transaction</h3><span>{result?<Result result={result}/>:'If accepted'}</span></div>
      <div className="sb-transfer" data-blocked={flow.blocked}>
        <span>Contract<b>1 KAS</b></span>
        <span aria-hidden="true">{flow.blocked?'×':'→'}</span>
        <span>{flow.destination}<b>{kasAmount(flow.value)} KAS</b></span>
      </div>
      <dl>
        <div><dt>Still locked here</dt><dd>{kasAmount(flow.retained)} KAS</dd></div>
        <div><dt>Sample fee</dt><dd>{kasAmount(flow.fee)} KAS</dd></div>
        {facts.checks.map((c,i)=><div key={i}><dt>{c.type==='quorum'?c.required+' of '+c.ids.length:'Signer'}</dt>
          <dd>{c.signed.map(name).join(', ')||'None selected'}</dd></div>)}
        <div><dt>Redeem size</dt><dd>{view.redeem.length/2} bytes</dd></div>
      </dl>
      {flow.blocked&&<small>The input stays locked for this attempt. Another path or different inputs may succeed.</small>}
      <small>The sample fee is input minus output on a successful spend. Relay fees, mass and coin availability are unchecked.</small>
      {facts.reasons.length>0&&<div className="sb-reasons">
        <small>Changes to the sample inputs</small>
        <ul>{facts.reasons.map((item,i)=><li key={i}>{item}</li>)}</ul>
      </div>}
      <details>
        <summary>Script and witness order</summary>
        <small>Committed P2SH lock</small><code>{view.lock}</code>
        <small>Witness types, first push first</small>
        <code>{row.variant==='missing'&&view.opaque?'Empty':(view.opaque?project.witness:
          [...path.stack.flatMap(s=>s.type==='threshold'?Array(s.required).fill('signature'):[s.type]).slice(row.variant==='missing'?1:0),
            ...path.controls.map(x=>x?'true':'false')]).join(' · ')||'Empty'}</code>
        <small>Redeem script</small><code>{view.redeem}</code>
      </details>
    </>}
  </div>;
}

function Result({result,active}) {
  if (!result) return <span className="sb-pending">{active?'Testing…':'Not run'}</span>;
  const verdict=result.verdict==='accepted'?'Accepted':'Rejected';
  return <span className={result.match===false?'ls-warn':'sl-verdict'}>
    {verdict}{result.match===false?' · unexpected':result.match?' · as expected':''}
  </span>;
}

export default function ScenarioLab(props) {
  // A different program needs its own fresh set of spending assumptions.
  return <Bench key={props.network+'-'+props.view.lock+'-'+props.project.witness.length} {...props}/>;
}

function Bench({project,network,fixture,index,items,view,dedicated,pathRequest,onEdit}) {
  const [full,expand]=useState(false);
  const [cases,setCases]=useState(()=>[pathCase(view,index)]);
  const [selected,select]=useState(0);
  const [results,setResults]=useState([]);
  const [running,setRunning]=useState(null);
  const busy=running!==null;
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [rawConsent,confirmSamples]=useState(false);
  const current=useRef(null);
  const list=useRef(null);
  const row=cases[selected], slots=project.witness.length;
  const limit=cases.length>=CASE_LIMIT;
  const issues=cases.map(x=>caseIssue(x,view,slots));
  const firstIssue=issues.findIndex(Boolean);
  const personal=project.actors.some(actor=>actor.publicKey);
  const blocked=busy||personal||(view.opaque&&!rawConsent);
  const completed=results.filter(Boolean);
  const unexpected=completed.filter(x=>x.match===false).length;
  const observed=completed.filter(x=>x.match===null).length;
  const summary=completed.length+' tested · '+unexpected+' unexpected · '+observed+' observed without a prediction';
  const signers=personal?[]:signerCases(view,row.index);
  const name=id=>project.actors.find(a=>a.id===id)?.name||id.toUpperCase();
  const here=variants(view,row.index,slots);

  function stop(preserved=[]){
    current.current?.abort();
    current.current=null;
    setRunning(null);
    setResults(preserved);
    setError('');
    setMessage('');
  }
  // Discard verdicts before rendering a new input. Keep custom cases when only
  // sample bytes or labels change, and abort the old request on commit.
  const [inputs,remember]=useState({project,fixture,index,items,pathRequest});
  if (inputs.project!==project || inputs.fixture!==fixture || inputs.index!==index || inputs.items!==items || inputs.pathRequest!==pathRequest) {
    remember({project,fixture,index,items,pathRequest});
    setRunning(null);
    setResults([]);
    setError('');
    setMessage('');
    confirmSamples(false);
    if ((inputs.index!==index || inputs.pathRequest!==pathRequest) && !view.opaque) {
      const match=cases.findIndex(c=>c.index===index);
      if (match!==-1) select(match);
      else if (!limit) {setCases([...cases,pathCase(view,index)]);select(cases.length);}
      else setMessage('Remove a case to make room for the selected path.');
    }
  }
  useLayoutEffect(()=>()=>{current.current?.abort();current.current=null;},[project,fixture,index,items,pathRequest]);

  function update(part) {
    const next=Object.hasOwn(part,'index')?part:{...row,...part};
    const changed=!sameInput(row,next);
    if (changed && !Object.hasOwn(part,'expected')) next.expected='observe';
    stop(results.map((result,i)=>i!==selected?result:changed?null:compareOutcome(result,next.expected)));
    setCases(cases.map((x,i)=>i===selected?next:x));
  }
  function append(additions,allowCopy=false) {
    const fresh=allowCopy?additions:additions.filter(x=>!cases.some(c=>sameInput(x,c)));
    if (!fresh.length) {setMessage('All of these inputs are already listed.');return;}
    if (cases.length+fresh.length>CASE_LIMIT) {
      setMessage('Remove '+(cases.length+fresh.length-CASE_LIMIT)+(cases.length+fresh.length-CASE_LIMIT===1?' case':' cases')+' to fit this group. The limit is '+CASE_LIMIT+'.');
      return;
    }
    stop(results);
    select(cases.length);
    setCases([...cases,...fresh]);
    setMessage(fresh.length===1?'Added one case.':'Added '+fresh.length+' cases.');
  }
  function remove() {
    stop(results.filter((_,i)=>i!==selected));
    setCases(cases.filter((_,i)=>i!==selected));
    select(Math.max(0,selected-1));
  }
  async function run(single) {
    if (blocked || current.current || (single?issues[selected]:firstIssue!==-1)) return;
    const indexes=single?[selected]:cases.map((_,i)=>i);
    const retained=cases.map((_,i)=>indexes.includes(i)?null:results[i]);
    stop(retained);
    const ctrl=new AbortController();
    current.current=ctrl;
    setRunning(indexes[0]);
    let at=0;
    try {
      await runCases({project,network,fixture,items,view,rawConsent},indexes.map(i=>cases[i]),{
        signal:ctrl.signal,
        onResult:result=>{
          if (current.current!==ctrl) return;
          const i=indexes[at++];
          setResults(old=>old.map((existing,j)=>j===i?result:existing));
          if (at<indexes.length) setRunning(indexes[at]);
        }
      });
    } catch (e) {
      if (current.current===ctrl) setError('Case '+(indexes[at]+1)+' stopped. '+e.message);
    } finally {
      if (current.current===ctrl) {current.current=null;setRunning(null);}
    }
  }
  function review() {
    const mismatch=results.findIndex(r=>r?.match===false);
    const i=mismatch<0?results.findIndex(Boolean):mismatch;
    if (i<0) return;
    select(i);
    list.current?.querySelectorAll('button')[i]?.focus();
  }

  const chooser=dedicated&&<div className="ts-switch" aria-label="Select a simulation">
    <button type="button" aria-pressed={!full} onClick={()=>expand(false)}>Compare cases</button>
    <button type="button" aria-pressed={full} onClick={()=>{stop(results);expand(true);}}>Transaction</button>
  </div>;
  if(dedicated&&full)return <>{chooser}<TransactionScenario key={index+'-'+pathRequest}
    project={project} network={network} fixture={fixture} index={index} view={view} items={items}/></>;
  return <>{chooser}<section className="sb-bench" aria-label="Custom scenarios">
    <div className="sb-heading sb-top">
      <div>
        <h2>{dedicated?"Test spending conditions":"Compare scenarios"}</h2>
        <small>P2SH v0 · 1 KAS sample input · Reference engine · No wallet or broadcast</small>
      </div>
      <div className="sb-tools">
        {busy?<button type="button" onClick={()=>{stop(results);setMessage('Comparison cancelled.');}}>Cancel comparison</button>:
          completed.length>0&&<button type="button" onClick={review}>Review results</button>}
        <button type="button" className="ls-primary" disabled={blocked||firstIssue!==-1} onClick={()=>run(false)}>
          <Play size={15} aria-hidden="true"/>{busy?'Testing case '+(running+1):'Run '+cases.length+(cases.length===1?' case':' cases')}
        </button>
      </div>
    </div>
    {personal?<p className="ls-warn">Use a sample project with blank participant keys. The comparison only uses temporary test identities.</p>:
      view.opaque?<label className="ls-check"><input type="checkbox" checked={rawConsent} onChange={e=>{stop();confirmSamples(e.target.checked);}}/>
        My script and encoded witnesses contain only sample data. Send these test bytes to the reference engine.</label>:null}
    <div className="sb-heading sb-add">
      <h3>Test cases <span>{cases.length} of {CASE_LIMIT}</span></h3>
      <div className="sb-tools">
        {dedicated&&!view.opaque&&<button type="button" disabled={limit} onClick={()=>append(quickChecks(view,row.index,slots))}>Add failure cases</button>}
        <button type="button" disabled={limit} onClick={()=>append(boundaryCases(view,row.index,slots))}>Add boundaries</button>
        {signers.length>0&&<button type="button" disabled={limit} onClick={()=>append(signers)}>Add signer sets</button>}
        {view.paths.length>1&&<button type="button" disabled={limit} onClick={()=>append(view.paths.map((_,i)=>pathCase(view,i)))}>Add all paths</button>}
      </div>
    </div>
    <div role="status" className="sb-status">
      {message&&<div>{message}</div>}
      {busy?<div>Testing case {running+1}…</div>:completed.length>0&&<div data-alert={unexpected>0}>{summary}</div>}
      {limit&&<div>Remove a case to make room.</div>}
      {firstIssue!==-1&&firstIssue!==selected&&<div className="ls-warn">Check the inputs in case {firstIssue+1} to run this comparison.</div>}
    </div>
    {error&&<p role="alert">{error}</p>}
    <div className="sb-table" ref={list}>
      <div className="sb-row sb-labels" aria-hidden="true">
        <span>Case</span><span className="sb-extra">Available signers</span><span className="sb-extra">Lock time</span>
        <span className="sb-extra">Input sequence</span><span className="sb-extra">Output in sompi</span>
        <span>Expected</span><span>Observed</span>
      </div>
      {cases.map((c,i)=>{
        const enabled=c.roles??signerRoles(view.paths[c.index]);
        const target=results[i];
        return <button key={i} type="button" className="sb-row" aria-pressed={i===selected} onClick={()=>select(i)}>
          <span className="sb-name"><b>{i+1} · {c.name || 'Untitled case'}</b>
            <span>{view.opaque?'Raw script':'Path '+(c.index+1)}{c.variant!=='match'?' · '+variants(view,c.index,slots)[c.variant]:''}</span>
          </span>
          <span className="sb-extra"><span className="sb-a11y">Available signers </span>{enabled.map(name).join(', ')||'None'}</span>
          <span className="sb-extra"><span className="sb-a11y">Transaction lock time </span>{c.lock||'-'}</span>
          <span className="sb-extra"><span className="sb-a11y">Input sequence </span>{c.sequence||'-'}</span>
          <span className="sb-extra"><span className="sb-a11y">Output in sompi </span>{c.value||'-'}</span>
          <span><span className="sb-a11y">Expected </span>{c.expected==='observe'?'Observe':expectations[c.expected]}</span>
          <span className="sb-result" data-match={String(target?.match)}>
            <span className="sb-a11y">Observed </span>
            {issues[i]?<span className="ls-warn">Check inputs</span>:!target?<Result active={running===i}/>:
              <>{target.match===false?<CircleAlert size={15} aria-hidden="true"/>:target.match&&<Check size={15} aria-hidden="true"/>}
              {target.verdict==='accepted'?'Accepted':'Rejected'}
              {target.match!==null&&<span className="sb-a11y">{target.match?'as expected':'unexpected'}</span>}</>}
          </span>
        </button>;
      })}
    </div>
    <div className="sb-work" data-preview={!!dedicated}>
      <div className="sb-edit">
        <div className="sb-heading">
          <h3>Case {selected+1}</h3>
          <div className="sb-tools">
            <button type="button" onClick={()=>update(pathCase(view,row.index))}><RotateCcw size={14} aria-hidden="true"/>Reset case</button>
            <button type="button" disabled={limit} onClick={()=>append([{...row,name:(row.name.slice(0,54)+' copy')}],true)}><Copy size={14} aria-hidden="true"/>Duplicate</button>
            <button type="button" disabled={cases.length===1} onClick={remove}><Trash2 size={14} aria-hidden="true"/>Remove</button>
          </div>
        </div>
        <div className="sb-fields">
          <label>Case name<input value={row.name} maxLength={80} onChange={e=>update({name:e.target.value})}/></label>
          {!view.opaque&&view.paths.length>1&&<label>Spending path
            <select value={row.index} onChange={e=>update(pathCase(view,Number(e.target.value)))}>
              {view.paths.map((p,i)=><option key={i} value={i}>{i+1} · {p.label || 'Untitled path'}</option>)}
            </select>
          </label>}
        </div>
        {!personal&&<RoleChoices row={row} path={view.paths[row.index]} project={project} update={update}/>}
        <div className="sb-fields sb-amounts">
          {[['lock','Lock time'],['sequence','Input sequence'],['value','Output in sompi']].map(([key,title])=>
            <label key={key}>{title}
              <input inputMode="numeric" autoComplete="off" maxLength={20} value={row[key]} onChange={e=>update({[key]:e.target.value})}/>
            </label>)}
        </div>
        <div className="sb-fields">
          <label>Test inputs<select value={row.variant} onChange={e=>update({variant:e.target.value})}>
            {Object.entries(here).map(([k,label])=><option key={k} value={k}>{label}</option>)}
          </select></label>
          <label>Expected result<select value={row.expected} onChange={e=>update({expected:e.target.value})}>
            {Object.entries(expectations).map(([k,label])=><option key={k} value={k}>{label}</option>)}
          </select></label>
        </div>
        {issues[selected]&&<p role="alert">{issues[selected]}</p>}
        <div className="sb-heading sb-run-one">
          <small>Changing an input resets its prediction. Changing paths restores sample inputs.</small>
          {cases.length>1&&<button type="button" disabled={blocked||!!issues[selected]} onClick={()=>run(true)}><Play size={14} aria-hidden="true"/>Run case {selected+1}</button>}
        </div>
      </div>
      {dedicated&&<CaseContext row={row} project={project} view={view} result={results[selected]} onEdit={onEdit}/>}
    </div>
    <details className="sb-help">
      <summary>What does this test cover?</summary>
      <p>The reference engine receives the script and synthetic inputs. Each verdict covers one input. Editing the script resets the comparison.</p>
      <p>Lock time and input sequence are transaction fields. The engine does not simulate wall time, external oracle responses or subsequent spends.</p>
      <p>Boundaries vary one value at a time. Signer sets test the smallest groups meeting all approvals and the largest groups still missing an approval.</p>
      <p>An unexpected result means the engine disagreed with the prediction. Select the row to review its inputs and script.</p>
    </details>
  </section></>;
}
