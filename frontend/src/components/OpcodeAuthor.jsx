import { useEffect, useMemo, useRef, useState } from 'react';
import { authorCondition, authorScopes, choicesFor } from '../lib/opcodeAuthoring.js';
import { conditionTime, units } from '../lib/conditionTime.js';
import { fetchNowDaa, isNowDaaUsable, NOW_DAA_MAX_AGE_MS } from '../lib/composer/nowDaa.js';
import { rawObservation } from '../lib/rawObservation.js';
import { authorObservation } from '../lib/observerCondition.js';
import ConditionInputs from './ConditionInputs.jsx';
import { bindingOptions } from '../lib/conditionBindings.js';
import ObservationFields from './ObservationFields.jsx';
import './opcodeAuthor.css';

const labels = {
  deadline:'Absolute DAA score', timestamp:'Chain timestamp', age:'Relative input age',
  'output-at':'Minimum at output', 'fee-left':'Input less deduction', 'slice':'Require a byte range',
};
const descriptions = {
  OpCheckSig:'Set who can sign. Only enter public keys here. Signatures are supplied when spending.',
  OpCheckLockTimeVerify:'Require a matching transaction lock time and a non-final input sequence.',
  OpCheckSequenceVerify:'Require this input to age by a DAA interval from funding.',
  OpEqual:'Compare the supplied bytes with a fixed value. The value in the script is public.',
  OpSubstr:'Require a slice of the supplied bytes to have the specified length.',
};

function useReading(network, enabled) {
  const [reading,setReading]=useState(null);
  const [generation,refresh]=useState(0);
  useEffect(()=>{
    if (!enabled) return;
    let timer;
    const controller=new AbortController();
    fetchNowDaa(network,{requireIdentity:true,signal:controller.signal}).then(result=>{
      if (controller.signal.aborted) return;
      setReading(result);
      if (result.state==='live') {
        const expires=result.expiresAt??result.fetchedAtMs+NOW_DAA_MAX_AGE_MS;
        timer=setTimeout(()=>setReading({state:'expired'}), Math.max(0,expires-Date.now()));
      }
    });
    return ()=>{clearTimeout(timer);controller.abort();};
  },[network,enabled,generation]);
  return [reading,()=>{setReading(null);refresh(n=>n+1);}];
}

function Timing({id,time,set,reading,refresh,conversion}) {
  const relative=id==='age', timestamp=id==='timestamp';
  const live=reading?.state==='live';
  const update=patch=>set({...time,...patch});
  return <>
    <label>{relative?'Age from funding':'Set by'}
      <select value={time.mode} onChange={e=>update({mode:e.target.value,value:''})}>
        <option value="manual">{relative?'DAA interval':timestamp?'Unix milliseconds':'DAA score'}</option>
        {!relative && <option value="utc">Date and time (UTC)</option>}
        {!timestamp && <option value="duration">{relative?'Duration from funding':'Duration from now'}</option>}
      </select>
    </label>
    {time.mode==='utc' ? <label>UTC date and time
      <input type="datetime-local" step="1" value={time.value} onChange={e=>update({value:e.target.value})}/>
    </label> : <div className="oa-duration">
      <label>{time.mode==='duration'?'Duration':relative?'Age in DAA':timestamp?'Timestamp (ms)':'DAA score'}
        <input inputMode="numeric" autoComplete="off" maxLength="17" value={time.value} onChange={e=>update({value:e.target.value})}/>
      </label>
      {time.mode==='duration' && <label>Unit
        <select value={time.unit} onChange={e=>update({unit:e.target.value})}>
          {Object.keys(units).map(unit=><option key={unit}>{unit}</option>)}
        </select>
      </label>}
    </div>}
    {id==='deadline' && <div className="oa-reading">
      <span>{live?'Node '+reading.nowDaa+' DAA':!reading?'Checking tip':reading.state==='expired'?'Reading expired':'Tip unavailable'}</span>
      {reading && <button type="button" onClick={refresh}>{live?'Recalculate':'Refresh'}</button>}
    </div>}
    {conversion.text && <output>{conversion.text}</output>}
    <details><summary>Time and finality</summary>
      {relative?'The sequence lock uses the low 32 bits of the input sequence with relative locks enabled. Duration is an estimate.':
        timestamp?'The script compares Unix milliseconds. Finality uses the chain’s past median time, not the browser clock.':
        'A duration starts at the displayed node reading. The date is estimated. Only the score is enforced. Recalculate to use a newer reading.'}
    </details>
  </>;
}

export default function OpcodeAuthor({session,author,previous,complete,cancel,children,metadata}) {
  const {row,source,network,cursor,argent,raw}=session;
  const language=raw?'Raw script':argent?'Argent':'SilverScript';
  const observing=row.name==='OpCheckSigFromStack';
  const choices=observing?[{id:'observation'}]:choicesFor(row.name);
  const [id,choose]=useState(choices[0].id);
  const [replace,reopen]=useState(false);
  const [values,change]=useState({});
  const [time,set]=useState({mode:'manual',value:'',unit:'hours'});
  const [entry,select]=useState('');
  const [issue,warn]=useState('');
  const close=useRef(null);
  const preview=useRef(null);
  const prior=previous?.after===source && previous.network===network && previous.row===row.name ? previous : null;
  const base=replace && prior?prior.before:source;
  const position=replace && prior?prior.cursor:cursor;
  const scope=useMemo(()=>!raw&&base.trim()?authorScopes(base,argent):null,[base,argent,raw]);
  const scopes=scope?.entries;
  const available=bindingOptions(scope,entry,position);
  const [reading,refresh]=useReading(network,id==='deadline');
  const rule=choices.find(f=>f.id===id);
  const timed=['age','deadline','timestamp'].includes(id);
  const conversion=timed?conditionTime(id,time,reading,reading?.fetchedAtMs):null;
  const input=conversion?.input||(rule.ctor?.length?{keySource:'inline',...values}:values);
  const stale=(replace && !prior) || source!==author.source || network!==author.network || session.project!==author.project;
  const result=stale?{error:'Source or project changed. Close and reopen this instruction.'}:
    raw?rawObservation({source:base,network,values}):conversion?.error?conversion:observing ? authorObservation({
      source:base, network, values, argent,
      entry:entry||scopes?.find(e=>position>e.open && position<=e.close)?.name,
    }) : authorCondition({source:base,id,input,entry,cursor:position,argent});
  useEffect(()=>{
    close.current?.focus({preventScroll:true});
    const drawer=close.current?.closest('dialog');
    const vp=window.visualViewport;
    if (!drawer || !vp) return;
    const size=()=>{
      drawer.style.setProperty('--oa-height',vp.height+'px');
      drawer.style.setProperty('--oa-bottom',Math.max(0,window.innerHeight-vp.offsetTop-vp.height)+'px');
      if (drawer.contains(document.activeElement)) document.activeElement.scrollIntoView({block:'nearest'});
    };
    size();
    vp.addEventListener('resize',size);
    vp.addEventListener('scroll',size);
    return ()=>{
      vp.removeEventListener('resize',size);
      vp.removeEventListener('scroll',size);
      drawer.style.removeProperty('--oa-height');
      drawer.style.removeProperty('--oa-bottom');
    };
  },[]);
  const submit=()=>{
    if (!result.ok || stale) return;
    if (id==='deadline' && time.mode!=='manual' && !isNowDaaUsable(reading,Date.now())) {
      warn('Reading expired. Refresh and review the new score.');
      return;
    }
    complete({after:result.source,before:base,cursor:position,network,row:row.name,id,input,entry:result.entry});
  };
  return <section className="op-author" aria-label={'Configure '+language} onKeyDown={e=>{
    if (e.key==='Escape' && !e.isComposing && !e.defaultPrevented) {e.preventDefault();e.stopPropagation();cancel();}
  }}>
    <header>
      <h3>{observing?'Signed outcome':row.name} <code>0x{row.hex}</code></h3>
      {result.ok && <button type="button" className="oa-preview" onClick={()=>{
        const el=preview.current;
        el.focus({preventScroll:true});
        const list=el.closest('.oa-fields');
        list.scrollTop+=el.getBoundingClientRect().top-list.getBoundingClientRect().top-32;
      }}>Preview</button>}
      <button ref={close} type="button" onClick={()=>{close.current?.closest('dialog')?.close();cancel();}} aria-label="Close configuration">Close</button>
    </header>
    <div className="oa-fields">
      <p>{observing?'Verify a signed outcome on '+network+'.':descriptions[row.name]||row.text}</p>
      {prior && !replace && <button type="button" onClick={()=>{
        choose(prior.id);change(prior.input);select(prior.entry||'');reopen(true);
        set({mode:'manual',value:prior.input.score??prior.input.ms??prior.input.age??'',unit:'hours'});
      }}>Edit last insertion</button>}
      {choices.length>1 && <label>Condition
        <select aria-label="Condition" value={id} onChange={e=>{choose(e.target.value);change({});set({mode:'manual',value:'',unit:'hours'});warn('');}}>
          {choices.map(f=><option key={f.id} value={f.id}>{labels[f.id]||f.label}</option>)}
        </select>
      </label>}
      {scopes?.length>1 && <label>Entry
        <select aria-label="Entry" value={entry||scopes.find(e=>position>e.open && position<=e.close)?.name||''} onChange={e=>{
          select(e.target.value);
          change(Object.fromEntries(Object.entries(values).filter(([k])=>!k.startsWith('reuse_')&&!k.startsWith('use_')&&k!=='keySource')));
        }}>
          <option value="" disabled>Choose an entry</option>
          {scopes.map(e=><option key={e.name}>{e.name}</option>)}
        </select>
      </label>}
      {observing&&!base.trim() && <label>Spending public key
        <input value={values.owner??''} onChange={e=>change({...values,owner:e.target.value})}
          placeholder="64 hex characters" autoComplete="off" autoCapitalize="none" spellCheck={false}/>
      </label>}
      {observing?<ObservationFields creating={!base.trim()} value={values} change={change}/>:timed?<Timing id={id} time={time} set={value=>{set(value);warn('');}} reading={reading} refresh={()=>{warn('');refresh();}} conversion={conversion}/>:
        rule.fields?.map(f=><label key={f.id}>{f.id==='index'?f.label+' (from 0)':f.id==='fee'?'Deduction (KAS)':f.label}
          <input value={values[f.id]??f.default} onChange={e=>change({...values,[f.id]:e.target.value})}
            inputMode={f.kind==='kas'?'decimal':f.kind==='int'?'numeric':'text'} placeholder={f.kind==='hex32'?'64 hex characters':undefined}
            autoCapitalize="none" spellCheck={false} autoComplete="off"/>
        </label>)}
      {!timed&&!observing && <ConditionInputs argent={argent} scope={scope} rule={rule} values={values} available={available}
        setValue={(key,value)=>change({...values,[key]:value})}/>}
      {id==='binding-count' && argent && <p>An entry that emits none cannot authorize a successor. Only other inputs can authorize outputs here.</p>}
      {['even','pay-rest'].includes(id) && <p>The outputs consume this input’s full value. Check recipients separately and allow for fees from another input.</p>}
      {id==='locktime' && <p>This checks the transaction field only. Use a time lock to enforce a deadline.</p>}
      {result.groups?.length>1 && <details><summary>Provider groups</summary>
        {result.groups.map((g,i)=><p key={i}>Group {i+1} requires {g.map(k=>'provider '+(k+1)).join(' and ')}.</p>)}
      </details>}
      {result.digest && <details><summary>Signed message and SHA-256</summary><code>{result.message}</code><pre>{result.digest}</pre></details>}
      {result.ok?<><strong>{language} preview</strong>
        {raw && <p>Push {base.trim()?'the existing arguments':'the spending signature'}, then the provider signatures in group order{result.grouped?', then the group number':''}{values.fallback?', then true. For timed recovery push the recovery signature and false':''}.</p>}
        {argent && <p>This entry emits no successor. The compiler requires zero authorized outputs for this input. Check the lowered SilverScript before funding.</p>}
        <pre ref={preview} tabIndex={0} aria-label="Resulting source">{result.source}</pre>
        {result.entry && <p>{observing?'At start of ':result.placement==='cursor'?'At cursor in ':'At end of '}{result.entry}. Only this entry gains the condition.</p>}
        {result.placement==='new' && !rule.ctor?.length && !rule.params?.some(p=>p.type==='sig') && <p>This condition alone does not restrict who can spend.</p>}
      </>:<p role="status">{result.error}</p>}
      {issue && <p role="alert">{issue}</p>}
      {observing&&!stale&&metadata}
      <details><summary>Instruction details</summary>{children}</details>
    </div>
    <footer>
      <button type="button" onClick={cancel}>Cancel</button>
      <button type="button" className="oa-insert" disabled={!result.ok || !!issue || result.source===source} onClick={submit}>
        {replace?'Update in editor':'Insert into terminal'}</button>
    </footer>
  </section>;
}
