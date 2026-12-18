import { useLayoutEffect, useRef, useState } from 'react';
import { kasAmount } from '../lib/logicProject.js';
import { CASE_LIMIT, pathCase, variants, boundaryCases, expectations, caseIssue, runCases } from '../lib/scenarioLab.js';
import './scenarioLab.css';

const sameInput = (a,b) => ['index','lock','sequence','value','variant'].every(key=>a[key]===b[key]);

function Result({result,active}) {
  if (!result) return active ? <span>Testing…</span> : null;
  const verdict=result.verdict==='accepted'?'Accepted':'Rejected';
  return <span className={result.match===false?'ls-warn':'sl-verdict'}>
    {verdict}{result.match===false?' · unexpected':result.match?' · as expected':''}
  </span>;
}

export default function ScenarioLab(props) {
  // A different program needs its own fresh set of spending assumptions.
  return <Bench key={props.network+'-'+props.view.lock+'-'+props.project.witness.length} {...props}/>;
}

function Bench({project,network,fixture,index,items,view}) {
  const [cases,setCases]=useState(()=>[pathCase(view,index)]);
  const [selected,select]=useState(0);
  const [results,setResults]=useState([]);
  const [busy,setBusy]=useState(false);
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
  const disabled=busy||personal||firstIssue!==-1||(view.opaque&&!rawConsent);

  function stop(){
    current.current?.abort();
    current.current=null;
    setBusy(false);
    setResults([]);
    setError('');
    setMessage('');
  }
  // Discard verdicts before rendering a new input. Keep custom cases when only
  // sample bytes or labels change, and abort the old request on commit.
  const [inputs,remember]=useState({project,fixture,index,items});
  if (inputs.project!==project || inputs.fixture!==fixture || inputs.index!==index || inputs.items!==items) {
    remember({project,fixture,index,items});
    setBusy(false);
    setResults([]);
    setError('');
    setMessage('');
    confirmSamples(false);
    if (inputs.index!==index && !view.opaque) {
      const match=cases.findIndex(c=>c.index===index);
      if (match!==-1) select(match);
      else if (!limit) {setCases([...cases,pathCase(view,index)]);select(cases.length);}
    }
  }
  useLayoutEffect(()=>()=>{current.current?.abort();current.current=null;},[project,fixture,index,items]);

  function update(part) {
    stop();
    const next={...row,...part};
    if (!sameInput(row,next) && !Object.hasOwn(part,'expected')) next.expected='observe';
    setCases(cases.map((x,i)=>i===selected?next:x));
  }
  function append(additions,allowCopy=false) {
    const fresh=allowCopy?additions:additions.filter(x=>!cases.some(c=>sameInput(x,c)));
    if (!fresh.length) {setMessage('All of these inputs are already listed.');return;}
    if (cases.length+fresh.length>CASE_LIMIT) {
      setMessage('Remove '+(cases.length+fresh.length-CASE_LIMIT)+(cases.length+fresh.length-CASE_LIMIT===1?' case':' cases')+' to fit this group. The limit is '+CASE_LIMIT+'.');
      return;
    }
    stop();
    select(cases.length);
    setCases([...cases,...fresh]);
    setMessage(fresh.length===1?'Added one case.':'Added '+fresh.length+' cases.');
  }
  function remove() {
    stop();
    setCases(cases.filter((_,i)=>i!==selected));
    select(Math.max(0,selected-1));
  }
  async function run() {
    if (disabled || current.current) return;
    stop();
    const ctrl=new AbortController();
    current.current=ctrl;
    setBusy(true);
    let completed=0;
    try {
      const all=await runCases({project,network,fixture,items,view,rawConsent},cases,{
        signal:ctrl.signal,
        onResult:result=>{
          if (current.current!==ctrl) return;
          completed++;
          setResults(old=>[...old,result]);
        }
      });
      if (current.current!==ctrl) return;
      const surprises=all.filter(x=>x.match===false).length;
      setMessage(all.length+' tested · '+surprises+' unexpected · '+all.filter(x=>x.match===null).length+' observed without a prediction');
    } catch (e) {
      if (current.current===ctrl) setError('Case '+(completed+1)+' stopped. '+e.message);
    } finally {
      if (current.current===ctrl) {current.current=null;setBusy(false);}
    }
  }

  return <section className="sl-lab" aria-label="Custom scenarios">
    <div className="sl-heading">
      <h2>Compare scenarios</h2>
      <span>1 KAS sample input · P2SH v0</span>
    </div>
    <p>Try different transaction values against the same script. Each case runs separately on the reference engine. Editing the script starts a fresh comparison.</p>
    <div className="sl-work">
      <div className="sl-list">
        <div className="sl-heading"><h3>Test cases</h3><span>{cases.length} of {CASE_LIMIT}</span></div>
        <ol ref={list}>
          {cases.map((c,i)=><li key={i}>
            <button type="button" aria-pressed={i===selected} onClick={()=>select(i)}>
              <strong>{i+1} · {c.name || 'Untitled case'}</strong>
              <span>{view.opaque?'Raw script':'Path '+(c.index+1)} · {c.expected==='observe'?'Observe only':c.expected==='accepted'?'Acceptance expected':'Rejection expected'}</span>
              {issues[i]?<span className="ls-warn">Check inputs</span>:<Result result={results[i]} active={busy&&i===results.length}/>}
            </button>
          </li>)}
        </ol>
        <div className="ls-tools">
          <button type="button" disabled={limit} onClick={()=>append(boundaryCases(view,row.index,slots))}>Add boundaries</button>
          {view.paths.length>1&&<button type="button" disabled={limit} onClick={()=>append(view.paths.map((_,i)=>pathCase(view,i)))}>Add all paths</button>}
        </div>
        <small>{limit?'Remove a case to make room.':'Boundaries test one change at a time around the path defaults.'}</small>
      </div>
      <div className="sl-edit">
        <div className="sl-heading">
          <h3>Case {selected+1}</h3>
          <div className="ls-tools">
            <button type="button" disabled={limit} onClick={()=>append([{...row,name:(row.name.slice(0,54)+' copy')}],true)}>Duplicate</button>
            <button type="button" disabled={cases.length===1} onClick={remove}>Remove</button>
          </div>
        </div>
        <label>Case name<input value={row.name} maxLength={80} onChange={e=>update({name:e.target.value})}/></label>
        {!view.opaque&&view.paths.length>1&&<label>Spending path
          <select value={row.index} onChange={e=>update(pathCase(view,Number(e.target.value)))}>
            {view.paths.map((p,i)=><option key={i} value={i}>{i+1} · {p.label || 'Untitled path'}</option>)}
          </select>
          <small>Changing paths restores that path’s sample inputs.</small>
        </label>}
        <div className="sl-fields">
          {[['lock','Lock time'],['sequence','Input sequence'],['value','Output in sompi']].map(([key,title])=>
            <label key={key}>{title}
              <input inputMode="numeric" autoComplete="off" maxLength={20} value={row[key]} onChange={e=>update({[key]:e.target.value})}/>
              {key==='value'&&!issues[selected]&&<small>{kasAmount(row.value)} KAS</small>}
            </label>)}
          <label>Test inputs<select value={row.variant} onChange={e=>update({variant:e.target.value})}>
            {Object.entries(variants(view,row.index,slots)).map(([k,label])=><option key={k} value={k}>{label}</option>)}
          </select></label>
          <label>Expected result<select value={row.expected} onChange={e=>update({expected:e.target.value})}>
            {Object.entries(expectations).map(([k,label])=><option key={k} value={k}>{label}</option>)}
          </select></label>
          <button type="button" onClick={()=>update(pathCase(view,row.index))}>Reset case</button>
        </div>
        <small>Changing an input resets the prediction. Set your expectation before running the comparison.</small>
        {issues[selected]&&<p role="alert">{issues[selected]}</p>}
      </div>
    </div>
    {personal?<p className="ls-warn">Use a sample project with blank participant keys. The comparison only uses temporary test identities.</p>:
      view.opaque?<label className="ls-check"><input type="checkbox" checked={rawConsent} onChange={e=>{stop();confirmSamples(e.target.checked);}}/>
        My script and encoded witnesses contain only sample data. Send these test bytes to the reference engine.</label>:
        <small>The reference engine receives the script and synthetic inputs. A VM verdict covers only this input. No wallet access or network broadcast occurs.</small>}
    {firstIssue!==-1&&firstIssue!==selected&&<p className="ls-warn">Check the inputs in case {firstIssue+1} to run this comparison.</p>}
    <div className="sl-actions">
      <button type="button" className="ls-primary" disabled={disabled} onClick={run}>
        {busy?'Testing '+(results.length+1)+' of '+cases.length:'Run '+cases.length+(cases.length===1?' case':' cases')}
      </button>
      {busy&&<button type="button" onClick={()=>{stop();setMessage('Comparison cancelled.');}}>Cancel comparison</button>}
      {!busy&&results.length>0&&<button type="button" onClick={()=>list.current?.querySelector('button')?.focus()}>Review results</button>}
      <span role="status">{message}</span>
    </div>
    {error&&<p role="alert">{error}</p>}
  </section>;
}
