import { useState } from 'react';
import { defaults, rehearsal } from './localRehearsal.js';
import { checkedFlow } from '../../lib/platform/studioDraftScenes.js';
import { SCENES } from './ideLifecycle.js';

const screens=Object.entries(SCENES).map(([id,[label]])=><option key={id} value={id}>{label}</option>);
export default function LocalRehearsal({design,update,scene,setScene,findings}) {
  const from=scene || 'draft';
  const [results,log]=useState([]);
  const [fixtures,setFixtures]=useState({actor:'Participant',amount:'100000000',clock:'1000000',outcome:'Success'});
  const [warning,warn]=useState('');
  const flow=design.flow || defaults;
  const action=flow.find(row=>row.from===from) || {from,label:'',to:'draft',fallback:'error'};
  function configure(change) {
    try {
      const flowCopy=checkedFlow([...flow.filter(row=>row.from!==from),{...action,...change}]);
      update({flow:flowCopy});
      warn('');
    } catch (reason) { warn(reason.message); }
  }
  const attempt=rehearsal(design,from,fixtures);
  function run() {
    if (attempt.issue) return;
    log(current=>[attempt,...current].slice(0,20));
    setScene(attempt.next);
  }
  return <details className="local-message local-inspect">
    <summary>Rehearse interactions{findings.length?' · '+findings.length+' page checks':''}</summary>
    <p>Simulated only. Step through the page using mock responses. No script runs, wallet request or transaction is created.</p>
    {!!findings.length && <ul>{findings.map(issue=><li key={issue}>{issue}</li>)}</ul>}
    <strong>{SCENES[from][0]} screen</strong><br/>
    <label>Action name<input value={action.label} maxLength={48} onChange={e=>configure({label:e.target.value})}/></label>
    <label>On success<select value={action.to} onChange={e=>configure({to:e.target.value})}>{screens}</select></label>
    <label>Fallback screen<select value={action.fallback} onChange={e=>configure({fallback:e.target.value})}>{screens}</select></label>
    <br/>
    <label>Mock account<select value={fixtures.actor} onChange={e=>setFixtures({...fixtures,actor:e.target.value})}>
      <option>Participant</option><option>Creator</option><option>Visitor</option></select></label>
    <label>Mock response<select value={fixtures.outcome} onChange={e=>setFixtures({...fixtures,outcome:e.target.value})}>
      <option>Success</option><option>Refusal</option><option>Timeout</option><option>Missing data</option></select></label>
    <label>Amount in sompi<input value={fixtures.amount} maxLength={20} inputMode="numeric" onChange={e=>setFixtures({...fixtures,amount:e.target.value})}/></label>
    <label>DAA score<input value={fixtures.clock} maxLength={20} inputMode="numeric" onChange={e=>setFixtures({...fixtures,clock:e.target.value})}/></label>
    {warning && <p role="alert">{warning}</p>}
    {attempt.issue && <p role="status">{attempt.issue}</p>}
    <div><button type="button" className="ide-btn ide-btn-mint" disabled={!!attempt.issue} onClick={run}>Simulate {action.label.trim() || 'action'}</button>
      {attempt.issue && <button className="ide-btn" type="button" onClick={()=>setScene(attempt.fallback)}>Go to fallback</button>}
      <button className="ide-btn" type="button" onClick={()=>{setScene('draft');log([]);}}>Restart</button></div>
    {!!results.length && <ol aria-label="Mock run log">{results.map((r,i)=><li key={i}>
      {r.actor} · {r.label} · {r.outcome} → {SCENES[r.next][0]} · {r.amount} sompi · DAA {r.clock}
    </li>)}</ol>}
  </details>;
}
