import { useMemo, useState } from 'react';
import { pathEffects, structuralArms } from '../lib/logicXray.js';
import './logicXray.css';

export function PathXray({project,view,index,expanded=false}) {
  const effects=pathEffects(project,view,index);
  if(!effects)return null;
  const content=<>
    <dl>{effects.fields.map(([label,notes])=><div key={label}>
      <dt>{label}</dt><dd>{notes.map((text,i)=><div key={i}><bdi>{text}</bdi></div>)}</dd>
    </div>)}</dl>
    {effects.selectors.length>0&&<small>Selectors, first push first, {effects.selectors.join(' → ')}</small>}
    {effects.cautions.map((note,i)=><p key={i} className="lx-caution">{note}</p>)}
    <small>Static conditions for path {index+1}. A valid witness, available funds and relay remain unchecked.</small>
  </>;
  return expanded?<div className="lx-panel">{content}</div>:
    <details className="lx-panel">
      <summary>Covenant X-Ray, Path {index+1}</summary>
      {content}
    </details>;
}

const page=12;
export function BranchXray({rows,inspect,initialOffset}) {
  const arms=useMemo(()=>structuralArms(rows,initialOffset),[rows,initialOffset]);
  const [offset,choose]=useState(()=>arms?.find(a=>a.selected)?.offset??arms?.[0]?.offset);
  const [start,skip]=useState(()=>{
    const index=arms?.find(a=>a.selected)?.checks.findIndex(c=>c.offset===initialOffset);
    return index>0?Math.floor(index/page)*page:0;
  });
  if(!arms?.length)return <p>Branch boundaries are incomplete. Check individual instructions below.</p>;
  const index=Math.max(0,arms.findIndex(a=>a.offset===offset));
  const arm=arms[index];
  const base=Math.floor(index/page)*page;
  const high=Math.min(arm.checks.length,start+page);
  function open(i){choose(arms[i].offset);skip(0);}
  return <section className="lx-panel lx-branches" aria-label="Covenant X-Ray">
    <h3>Covenant X-Ray</h3>
    <p>Static groups of instructions. A branch can be skipped. Request recorded steps in Test to inspect one attempt.</p>
    {arms.length>1&&<div className="lx-tools">
      <label>Inspect a branch
        <select value={index} onChange={event=>open(Number(event.target.value))}>
          {arms.slice(base,base+page).map((a,i)=><option key={a.offset} value={base+i}>
            +{a.offset}, {a.name.replace(/ \(first arm\)$/, '')}
          </option>)}
        </select>
      </label>
      {arms.length>page&&<>
        <button type="button" disabled={!base} onClick={()=>open(base-page)}>Earlier branches</button>
        <button type="button" disabled={base+page>=arms.length} onClick={()=>open(base+page)}>Later branches</button>
      </>}
    </div>}
    <div className="lx-tools">
      <button type="button" onClick={()=>inspect({from:arm.offset})}>+{arm.offset}, {arm.name}</button>
      {arm.parent!=null&&<button type="button" onClick={()=>open(arms.findIndex(a=>a.offset===arm.parent))}>
        Parent +{arm.parent}
      </button>}
      <small>{arm.count} direct {arm.count===1?'instruction':'instructions'}, depth {arm.depth}</small>
    </div>
    <div className="lx-checks">
      {arm.checks.slice(start,high).map(c=><button type="button" key={c.offset} onClick={()=>inspect({from:c.offset})}>
        <samp>+{c.offset}</samp><span><b>{c.label}</b> {c.note}</span>
      </button>)}
      {!arm.checks.length&&<p>No recognized check in this group. Other instructions may still prevent spending.</p>}
    </div>
    {arm.checks.length>page&&<div className="lx-tools">
      <button type="button" disabled={!start} onClick={()=>skip(start-page)}>Earlier checks</button>
      <span>{start+1}–{high} of {arm.checks.length}</span>
      <button type="button" disabled={high>=arm.checks.length} onClick={()=>skip(start+page)}>Later checks</button>
    </div>}
    <small>Each group excludes nested branches. An output read or signature result alone cannot establish a required recipient or signer.</small>
  </section>;
}
