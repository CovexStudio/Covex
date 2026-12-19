import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, Plus, Trash2 } from 'lucide-react';
import { kasAmount } from '../lib/logicProject.js';
import { signerRoles, variants } from '../lib/scenarioLab.js';
import {
  TX_LIMIT, balances, describeTransaction, needsConsent,
  replayTransaction, sampleInput, sampleTransaction
} from '../lib/transactionScenario.js';
import './transactionScenario.css';

const amount=n=>kasAmount(n)+' KAS';
const position=(rows,n,delta)=>rows.map((r,i)=>i===n?{...r,...delta}:r);
const remove=(rows,n)=>rows.filter((_,i)=>i!==n);

function Digits({name,value,onChange,disabled=false}) {
  return <label>{name}
    <input inputMode="numeric" autoComplete="off" disabled={disabled}
      value={value} onChange={e=>onChange(e.target.value)}/>
  </label>;
}

function InputRow({row,n,project,view,parent,result,update,drop}) {
  const branch=row.kind==='project'?view.paths[row.index]:null;
  const roles=signerRoles(branch);
  const selected=row.roles??roles;
  const inputOptions=row.kind==='project'?'p'+row.index:row.kind;
  function changeKind(kind) {
    const next=kind.startsWith('p')?sampleInput(view,'project',Number(kind.slice(1))):sampleInput(view,kind);
    update({...next,roles:undefined,amount:row.amount,daa:row.daa});
  }
  return <fieldset className="ts-row">
    <legend>Input {n+1}</legend>
    <div className="ts-line">
      <strong>Input {n+1}</strong>
      {result&&<span data-result={result}>{result==='accepted'?'Accepted':'Rejected'}</span>}
      {n>0&&<button type="button" aria-label={'Remove input '+(n+1)} onClick={drop}><Trash2 size={15}/></button>}
    </div>
    <div className="ts-fields">
      <label>Spend
        <select value={inputOptions} onChange={e=>changeKind(e.target.value)}>
          {view.opaque?<option value="p0">Project script</option>:
            view.paths.map((p,i)=><option key={i} value={'p'+i}>{p.label||'Path '+(i+1)}</option>)}
          {n>0&&<><option value="sample">Sample signer D</option><option value="custom">Other P2SH script</option></>}
        </select>
      </label>
      <Digits name="Amount in sompi" value={row.amount} disabled={parent} onChange={amount=>update({amount})}/>
      <Digits name="Sequence" value={row.sequence} onChange={sequence=>update({sequence})}/>
      <Digits name="UTXO DAA score" value={row.daa} onChange={daa=>update({daa})}/>
    </div>
    {branch?<div>
      {roles.length>0&&<div className="ts-line ts-roles">
        <span>Sample signers</span>
        {roles.map(id=><label key={id}><input type="checkbox" checked={selected.includes(id)} onChange={e=>{
          update({roles:roles.filter(x=>x===id?e.target.checked:selected.includes(x))});
        }}/>{project.actors.find(a=>a.id===id)?.name||id.toUpperCase()}</label>)}
      </div>}
      <label>Witness
        <select value={row.variant} onChange={e=>update({variant:e.target.value})}>
          {Object.entries(variants(view,row.index,0)).filter(([k])=>k!=='destination').map(([key,title])=>
            <option key={key} value={key}>{title}</option>)}
        </select>
      </label>
      {(branch.lock!=='0'||branch.sequence!=='0')&&
        <small>Minimum lock {branch.lock} · Minimum sequence {branch.sequence}</small>}
    </div>:row.kind==='sample'?<small>Temporary P2SH signature input. No wallet access.</small>:<>
      {row.kind==='custom'&&<label>Redeem script in hex
        <textarea value={row.redeem} spellCheck={false} autoComplete="off" onChange={e=>update({redeem:e.target.value})}/>
      </label>}
      <label>Sample witness items
        <textarea value={row.witness} spellCheck={false} autoComplete="off" rows={2}
          onChange={e=>update({witness:e.target.value})}/>
      </label>
      <small>Enter fresh test bytes here. Use spaces between hex items in push order and a dash for an empty item.</small>
      <Digits name="Signature operations" value={row.sigops} onChange={sigops=>update({sigops})}/>
    </>}
  </fieldset>;
}

function OutputRow({row,n,project,required,allowRemove,update,drop}) {
  return <fieldset className="ts-row">
    <legend>Output {n+1}</legend>
    <div className="ts-line">
      <strong>Output {n+1}</strong>
      {allowRemove&&<button type="button" aria-label={'Remove output '+(n+1)} onClick={drop}><Trash2 size={15}/></button>}
    </div>
    <div className="ts-fields">
      <label>Destination
        <select value={row.target} onChange={e=>update({target:e.target.value})}>
          <option value="project">Same project lock</option>
          {required&&<option value="required">Path destination</option>}
          {project.actors.map(actor=><option key={actor.id} value={actor.id}>{actor.name||actor.id} · sample</option>)}
          <option value="custom">Custom lock</option>
        </select>
      </label>
      <Digits name="Value in sompi" value={row.value} onChange={value=>update({value})}/>
    </div>
    {row.target==='custom'&&<label>Output locking script in hex, without version
      <textarea value={row.output} spellCheck={false} autoComplete="off" rows={2} onChange={e=>update({output:e.target.value})}/>
    </label>}
  </fieldset>;
}

function Report({report,view,parent,follow}) {
  const {result:r,transaction}=report;
  const accepted=r.result==='accepted';
  const retained=transaction.outputs.reduce((sum,o)=>o.output===view.lock?sum+BigInt(o.value):sum,0n);
  const failed=r.inputs.filter(i=>i.result==='rejected').map(i=>i.index+1);
  return <div className="ts-report">
    <div className="ts-line">
      <strong role="status" data-result={r.result}>{accepted?'All inputs accepted in simulation.':'A script rejected the synthetic transaction. Check input '+failed.join(', ')+'.'}</strong>
      {parent&&<span>Parent checked again</span>}
    </div>
    <p>{!accepted?'Nothing moves in this test. All sample inputs stay locked. Review the failing witnesses and transaction conditions.':
      retained>0n?amount(retained)+' would remain under the project lock.':
      'No output returns to this project lock. The engine did not test spending the new outputs.'}</p>
    <dl>{[
      ['Compute mass',r.mass.compute],['Storage mass',r.mass.storage],['Normalized transient',r.mass.normalized_transient],
      ['Estimated size',r.mass.estimated_bytes+' bytes'],['Model fee floor',r.relay_floor_sompi+' sompi']
    ].map(([label,v])=><div key={label}><dt>{label}</dt><dd>{v}</dd></div>)}</dl>
    {BigInt(r.fee_sompi)<BigInt(r.relay_floor_sompi)&&<p className="ls-warn">The proposed fee falls below the model fee floor.</p>}
    {['storage','compute','normalized_transient'].some(k=>BigInt(r.mass[k])>500000n)&&
      <p className="ls-warn">Mass exceeds a modeled limit. A script verdict cannot establish relay acceptance.</p>}
    {accepted&&!parent&&transaction.outputs.map((o,i)=>o.output===view.lock&&
      <button key={i} type="button" onClick={()=>follow(i)}>Spend output {i+1} in a follow-up <ArrowRight size={14}/></button>)}
    <details>
      <summary>Replay details</summary>
      <small>SHA-256 of populated replay bytes, input index 0</small><code>{r.trace}</code>
      <small>Synthetic transaction ID</small><code>{r.reference_id}</code>
      {transaction.outputs.map((o,n)=><div key={n}><small>Output {n+1} · {amount(o.value)}</small><code>{o.output}</code></div>)}
    </details>
  </div>;
}

export default function TransactionScenario(ctx) {
  const {project,view,index,fixture,items}=ctx;
  const [draft,setDraft]=useState(()=>sampleTransaction(view,index));
  const [parent,link]=useState(null);
  const [report,record]=useState(null);
  const [consent,agree]=useState(false);
  const [busy,wait]=useState(false);
  const [error,warn]=useState('');
  const current=useRef(null),lead=useRef(null);
  const {inputs,outputs}=draft;
  const required=view.paths[inputs[0].index]?.dest;
  const needs=needsConsent(view,draft)||!!parent?.privateBytes;
  const sums=balances(draft);
  let issue='';
  try{describeTransaction(ctx,draft,parent);}catch(e){issue=e.message;}
  const [basis,remember]=useState({project,fixture,items});
  if(basis.project!==project||basis.fixture!==fixture||basis.items!==items){
    remember({project,fixture,items});agree(false);record(null);wait(false);warn('');link(null);
  }
  useLayoutEffect(()=>()=>{current.current?.abort();current.current=null;},[project,fixture,items]);
  function cancel(){
    current.current?.abort();current.current=null;wait(false);warn('');record(null);
  }
  function change(delta){
    cancel();agree(false);setDraft({...draft,...delta});
  }
  function changeInput(n,value){
    const changes={inputs:position(inputs,n,value)};
    if(n===0 && Object.hasOwn(value,'index') && !view.paths[value.index]?.dest)
      changes.outputs=outputs.map(o=>o.target==='required'?{...o,target:'project'}:o);
    change(changes);
  }
  function split(){
    const i=outputs.length-1;
    const value=BigInt(outputs[i].value),portion=value/2n;
    change({outputs:[...position(outputs,i,{value:String(value-portion)}),{target:'b',value:String(portion),output:''}]});
  }
  function follow(i){
    const previous={transaction:report.transaction,index:i,reference_id:report.result.reference_id,
      result:report.result.result,draft,report,privateBytes:needs};
    cancel();agree(false);link(previous);
    setDraft(sampleTransaction(view,inputs[0].index,previous.transaction.outputs[i].value));
  }
  async function run(){
    if(current.current||issue||(needs&&!consent))return;
    const ctrl=new AbortController();
    current.current=ctrl;wait(true);warn('');record(null);
    try{
      const data=await replayTransaction(ctx,draft,parent,consent,{signal:ctrl.signal});
      if(current.current===ctrl)record(data);
    }catch(e){if(current.current===ctrl)warn(e.message);}
    finally{if(current.current===ctrl){current.current=null;wait(false);}}
  }

  return <section className="ts-lab" aria-label="Synthetic transaction">
    <div className="ts-line ts-lead" ref={lead} tabIndex={-1}>
      <div>
        <h3>{parent?'Follow-up spend':'Transaction replay'}</h3>
        <small>P2SH v0 · Invented outpoints · No wallet or broadcast</small>
      </div>
      {parent&&<button type="button" onClick={()=>{
        cancel();agree(false);setDraft(parent.draft);record(parent.report);link(null);
      }}>Return to parent</button>}
      {busy?<button type="button" onClick={cancel}>Cancel replay</button>:
        <button type="button" className="ls-primary" disabled={!!issue||(needs&&!consent)} onClick={run}>Run transaction</button>}
    </div>
    {parent&&<small>Replaying parent output {parent.index+1} with its original lock and amount. Only one follow-up is supported.</small>}
    {!parent&&<small>Editing a field clears the result. Add a coin or split the last output to test a different transaction shape.</small>}
    <div className="ts-line ts-balance">
      <Digits name="Transaction lock time" value={draft.lock} onChange={lock=>change({lock})}/>
      <dl>
        <div><dt>Inputs</dt><dd>{sums?amount(sums.inputs):'Unavailable'}</dd></div>
        <div><dt>Outputs</dt><dd>{sums?amount(sums.outputs):'Unavailable'}</dd></div>
        <div><dt>Proposed fee</dt><dd>{sums&&sums.fee>=0n?amount(sums.fee):'Unavailable'}</dd></div>
      </dl>
    </div>
    {needs&&<label className="ts-consent"><input type="checkbox" checked={consent} onChange={e=>{cancel();agree(e.target.checked);}}/>
      Send only public test bytes to the reference engine. I have checked every script and witness for private data.</label>}
    {issue&&<p role="alert">{issue}</p>}
    {busy&&<div role="status">Running the native engine…</div>}
    {error&&<p role="alert">Replay unavailable. {error}</p>}
    {report&&<Report report={report} view={view} parent={parent} follow={follow}/>}
    <div className="ts-columns">
      <div>
        <div className="ts-line"><h3>Inputs · {inputs.length}</h3>
          {!parent&&<button type="button" disabled={inputs.length>=TX_LIMIT}
            onClick={()=>change({inputs:[...inputs,sampleInput(view,'sample')]})}><Plus size={14}/>Add input</button>}
        </div>
        {inputs.map((r,i)=><InputRow key={i} row={r} n={i} project={project} view={view} parent={!!parent}
          result={report?.result.inputs[i].result} update={part=>changeInput(i,part)} drop={()=>change({inputs:remove(inputs,i)})}/>)}
      </div>
      <div>
        <div className="ts-line"><h3>Outputs · {outputs.length}</h3>
          <button type="button" disabled={outputs.length>=TX_LIMIT||!sums||BigInt(outputs.at(-1).value)<2n}
            onClick={split}><Plus size={14}/>Split output</button>
        </div>
        {outputs.map((r,i)=><OutputRow key={i} row={r} n={i} project={project} required={required}
          allowRemove={outputs.length>1} update={part=>change({outputs:position(outputs,i,part)})}
          drop={()=>change({outputs:remove(outputs,i)})}/>)}
        {sums&&sums.fee!==1000000n&&sums.fee+BigInt(outputs.at(-1).value)>1000000n&&
          <button type="button" onClick={()=>change({outputs:position(outputs,outputs.length-1,
            {value:String(sums.fee+BigInt(outputs.at(-1).value)-1000000n)})})}>Adjust last output to leave 0.01 KAS fee</button>}
      </div>
    </div>
    <button className="ts-return" type="button" onClick={()=>{
      lead.current?.focus({preventScroll:true});lead.current?.scrollIntoView({block:'start'});
    }}>Review transaction</button>
    <small>Each input runs against the same transaction. The engine checks scripts only. DAA score and lock time are synthetic. Mass and fees use the backend model. No maturity, relay, oracle, v1 binding or confirmation check.</small>
  </section>;
}
