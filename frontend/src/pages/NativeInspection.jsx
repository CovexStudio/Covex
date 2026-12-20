import { useMemo, useState } from 'react';
import { instructionLocations, instructionSample, explainVisit, MAX_VISITS } from '../lib/nativeInspection.js';
import './nativeInspection.css';

const unavailable={
  disabled:'This server has no instruction recorder enabled.',
  limit:'The sample exceeds the instruction recorder limits.',
  mismatch:'Recorded data did not match this replay and was discarded.',
  timeout:'The optional recording ran out of time.',
  unavailable:'No compatible recording was returned for this sample.'
};

export function VmProblem({problem,input}) {
  if(!problem)return null;
  return <p className="ni-problem">
    <strong>{input!=null?'Input '+(input+1)+' · ':''}{problem.code}</strong> {problem.detail}
  </p>;
}

function VisitList({ops,inspection,verdict,source,redeem}){
  const count=inspection.rows.length;
  const [step,select]=useState(verdict==='rejected'?count-1:0);
  const position=Math.min(step,count-1);
  const current=ops[position];
  const sample=instructionSample(current,source,redeem);
  const state=explainVisit(inspection.rows,position);
  const labels=new Set();
  const jumps=[];
  for(const [i,row] of inspection.rows.entries()){
    const op=ops[i];
    const condition=op.location.includes(' · condition ');
    if (condition || row.visit==='Control' || [0x69,0x6a,0x88,0x9d,0xad,0xaf,0xb0,0xb1].includes(row.byte)){
      const label=condition?op.location:'Byte '+op.offset+' · '+op.name;
      if(labels.has(label))continue;
      labels.add(label);
      jumps.push({label,i});
    }
  }
  // Fixed pages keep the button under the pointer. The slider can jump to
  // any pre-op record even on a narrow phone.
  const page=position-position%6;
  return <>
    <div className="ni-chips">
      <span>Units charged <b>{inspection.used.toLocaleString('en-US')} / {inspection.limit.toLocaleString('en-US')}</b></span>
      <span>Signature operations charged <b>{inspection.sigops}</b></span>
      <span>Recorded <b>{count} / {inspection.operations}</b> visits</span>
    </div>
    {jumps.length>0&&<label className="ni-jump">Jump to a recorded condition
      <select value="" onChange={event=>{if(event.target.value!=='')select(Number(event.target.value));}}>
        <option value="">Choose a step</option>
        {jumps.map(({label,i})=><option key={i} value={i}>{i+1} · {label} · {inspection.rows[i].visit}</option>)}
      </select>
    </label>}
    <div className="ni-controls">
      <button type="button" disabled={!position} onClick={()=>select(position-1)}>Previous step</button>
      <input type="range" min="1" max={count} value={position+1} disabled={count===1}
        aria-label="Recorded instruction" onChange={e=>select(Number(e.target.value)-1)}/>
      <button type="button" disabled={position===count-1} onClick={()=>select(position+1)}>Next step</button>
    </div>
    <div className="ni-selection" aria-live="polite" aria-atomic="true">
      <b>{position+1} of {count} · {current.name}</b>
      <span>{current.location||'Byte '+current.offset}</span>
      <span>{current.effect}</span>
    </div>
    <div className="ni-meaning">
      <code aria-label={sample.mapped?'Matched source token':'Redeem bytes near this step'}>
        {sample.before}<mark>{sample.token}</mark>{sample.after}
      </code>
      {state.branch&&<b>{state.branch}</b>}
      <span>{current.meaning}</span>
      <small>Main depth {state.main} · Alternate depth {state.alt}{position===count-1?' · No later observation.':''}</small>
    </div>
    <div className="ni-table">
      <div className="ni-row" aria-hidden="true">
        <span>Byte</span><span>Opcode</span><span>Branch</span><span>Main</span><span>Alt</span>
      </div>
      {inspection.rows.slice(page,page+6).map(({offset,main,alt,visit},j)=>{
        const i=page+j;
        return <button type="button" key={offset} className="ni-row" aria-pressed={i===position}
          aria-label={'Step '+(i+1)+', byte '+offset+', '+ops[i].name+', '+visit+', main '+main+', alternate '+alt}
          onClick={()=>select(i)}>
          <span>{offset}</span><span>{ops[i].name}</span><span>{visit}</span><span>{main}</span><span>{alt}</span>
        </button>;
      })}
    </div>
    <small>Stack depths are measured before each instruction. Branch status follows recorded IF and NOTIF inputs.
      Skipped instructions do not apply their stack effect. Charges include the witness and P2SH lock. A refused charge is excluded.</small>
    {verdict==='rejected'&&<small>The last visit can precede a failure or final stack check. The failing line may differ.</small>}
  </>;
}

export default function NativeInspection({view,source,panelRef,redeem,problem,inspection,trace,verdict,input=0,items,sigops}) {
  const ops=useMemo(()=>inspection?instructionLocations(redeem,view,source).slice(0,MAX_VISITS):[],[redeem,view,source,inspection]);
  const recorded=inspection?.state==='recorded'&&inspection.operations===ops.length;
  if(!inspection&&!problem&&!trace)return null;
  return <section className="ni-panel" ref={panelRef} tabIndex={-1} aria-label="Replay diagnostics">
    <VmProblem problem={problem}/>
    {inspection&&<>
      <h3>Input {input+1} · {recorded?'Recorded execution':'No recorded steps'}</h3>
      {recorded?<VisitList key={inspection.digest} source={source} redeem={redeem} ops={ops} inspection={inspection} verdict={verdict}/>:<>
        <p>{unavailable[inspection.state]||unavailable.unavailable} The script verdict comes from the ordinary replay.</p>
        {!!ops.length&&<details>
          <summary>Static instructions · first {ops.length} · execution unknown</summary>
          <div className="ni-list">{ops.map(op=>
            <div key={op.offset}>Byte {op.offset} · {op.name} {op.location&&' · '+op.location}</div>)}</div>
        </details>}
      </>}
    </>}
    {(recorded||trace)&&<details>
      <summary>Replay receipt · {items} witness {items===1?'item':'items'} · {sigops} declared signature {sigops===1?'operation':'operations'}</summary>
      <small>{recorded?'Kaspa txscript '+inspection.vm+' · ':''}Synthetic P2SH v0 · SHA-256 of populated replay bytes for input {input+1}</small>
      <code>{recorded?inspection.digest:trace}</code>
      <small>This identifies one sample replay. It does not prove a network spend or establish relay acceptance.</small>
    </details>}
  </section>;
}
