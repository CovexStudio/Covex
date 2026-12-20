import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { explanation, kasAmount, witnessPlan } from '../lib/logicProject.js';
import { knownSuccessor, readSuccessor, successorOptions, successorSpend } from '../lib/successorScenario.js';

function SamplePicker({network,pub,index,onPick}) {
  const [kind,choose]=useState('savings');
  const [text,change]=useState('');
  const [error,warn]=useState('');
  const [reading,wait]=useState(false);
  const request=useRef(0);
  useLayoutEffect(()=>()=>{request.current++;},[network,pub]);
  function update(value){
    request.current++;
    wait(false);warn('');change(value);onPick(null);
  }
  function compile(value){
    try {
      onPick(readSuccessor(kind,value,network,pub));
      warn('');
    } catch(e){onPick(null);warn(e.message);}
  }
  async function file(e){
    const selected=e.target.files[0];
    if(!selected)return;
    update('');
    if(selected.size>=160000){warn('Select a public sample under 160 KB.');return;}
    const task=++request.current;
    wait(true);
    try {
      const value=await selected.text();
      if(task===request.current)compile(value);
    } catch {if(task===request.current)warn('Cannot read this file. Select another public sample.');}
    finally {if(task===request.current)wait(false);}
  }
  return <>
    <div className="ts-program-picker">
      <label>Program for output {index+1}
        <select value={kind} onChange={e=>{choose(e.target.value);update('');}}>
          {successorOptions.map(([id,label])=><option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      {kind==='file'?<label>Public project file
        <input type="file" accept=".json,application/json" onChange={file}/>
      </label>:<>
        {['paths','raw'].includes(kind)&&<label>{kind==='paths'?'Successor paths.json':'Successor redeem program'}
          <textarea value={text} onChange={e=>update(e.target.value)} rows={4} maxLength={kind==='raw'?40000:159999}
            spellCheck={false} autoCorrect="off" autoCapitalize="off" autoComplete="off"/>
        </label>}
        <button type="button" onClick={()=>compile(text)}>Check program locally</button>
      </>}
    </div>
    {reading&&<small role="status">Reading locally…</small>}
    {error&&<small role="alert">{error}</small>}
  </>;
}

export default function SuccessorTest({network,pub,index,view,report,attached,onLock,onFollow}) {
  const coin=report?.transaction.outputs[index];
  const [manual,setManual]=useState(false);
  const [custom,pick]=useState(null);
  const [branch,choose]=useState(0);
  const [error,warn]=useState('');
  const matched=useMemo(()=>{
    if(!coin)return null;
    if(attached?.view.lock===coin.output)return attached;
    return knownSuccessor(coin.output,network,pub);
  },[coin,network,pub,attached]);
  const next=manual||!matched?custom:matched;
  const path=next?.view.paths[branch];
  const duplicate=next&&next.view.lock===view.lock;
  const mismatch=coin&&next&&next.view.lock!==coin.output;
  function select(candidate){pick(candidate);choose(0);warn('');}
  function follow(){
    try {onFollow(successorSpend(report,index,next,branch,network,pub));}
    catch(e){warn(e.message);}
  }
  return <details className="ts-program">
    <summary>{coin?'Test successor of output '+(index+1):'Build a sample P2SH lock'}</summary>
    {coin&&<p>Output {index+1} carries {kasAmount(coin.value)} KAS to a different P2SH lock. A lock hash alone cannot recover the program.</p>}
    <small>Use public samples only. No private keys, live signatures or secret preimages. Temporary participants belong to this session.</small>
    {matched&&!manual?<button type="button" onClick={()=>{setManual(true);select(null);}}>Choose another program</button>:
      <SamplePicker network={network} pub={pub} index={index} onPick={select}/>}
    {next&&<>
      <strong>{next.view.opaque?'Raw script':next.project.name||'Typed program'} · {next.view.redeem.length/2} bytes</strong>
      <code>{next.view.lock}</code>
      {onLock&&!duplicate&&<small>Use lock sets the destination for this simulation only.</small>}
      {duplicate?<small>For this program, select Same project lock instead.</small>:
        mismatch?<p role="alert">Different lock. Check the original successor and the temporary participants. This cannot spend the selected output.</p>:<>
          {coin&&<small role="status">Exact P2SH match. Execution has not been tested.</small>}
          {coin&&next.view.paths.length>1&&<label>Successor path
            <select value={branch} onChange={e=>{warn('');choose(Number(e.target.value));}}>
              {next.view.paths.map((p,i)=><option key={i} value={i}>{i+1} · {p.label||'Unnamed path'}</option>)}
            </select>
          </label>}
          {path&&coin&&<>
            <p>{next.project.paths[branch].rules.map(r=>explanation(r,next.project)).join(' ')}</p>
            <small>First push to last · {witnessPlan(path,next.project).join(' → ')}</small>
          </>}
          {next.view.opaque&&<small>Instructions are preserved. No spending conditions were inferred. Add your own trial witness after opening the follow-up.</small>}
          {onLock?<button type="button" onClick={()=>onLock(next)}>Use lock for output {index+1}</button>:
            <button type="button" onClick={follow}>Prepare successor spend</button>}
        </>}
    </>}
    {error&&<p role="alert">{error}</p>}
  </details>;
}
