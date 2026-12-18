import ProjectActions from './ProjectActions.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useWallet } from '../components/WalletContext.jsx';
import { blocks, samples, palette, rule, example, explanation, compileProject, simulationKeys,
  makeScenario, importProject, exportProject, kasAmount } from '../lib/logicProject.js';
import { fragmentHex } from '../lib/opcodeScript.js';
import { apiUrl } from '../lib/apiBase.js';
import './logicStudio.css';

function download(text,name) {
  const url=URL.createObjectURL(new Blob([text],{type:'application/json'}));
  const a=document.createElement('a');
  a.href=url;
  a.download=name;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function inputLabel(type) {
  return ({time:'Minimum DAA score',delay:'Minimum relative DAA units',secret:'BLAKE2b-256 hash (public)',amount:'Output in sompi',next:'Next P2SH locking script'})[type];
}
function RuleForm({r,people,replace}){
  if(r.type==='quorum')return <fieldset>
    <legend>Approvals required</legend>
    <select aria-label="Approvals required" value={r.required} onChange={e=>replace({...r,required:Number(e.target.value)})}>
      {[1,2,3,4].map(n=><option key={n}>{n}</option>)}
    </select>
    {people.map(a=><label key={a.id} className="ls-check">
      <input type="checkbox" checked={r.who.includes(a.id)} onChange={e=>replace({...r,who:e.target.checked?[...r.who,a.id]:r.who.filter(id=>id!==a.id)})}/>{a.name}
    </label>)}
  </fieldset>;
  if(r.who)return <label>{r.type==='pay'?'Recipient':'Signer'}
    <select value={r.who} onChange={e=>replace({...r,who:e.target.value})}>{people.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select>
  </label>;
  return <label>{inputLabel(r.type)}
    <input autoComplete="off" inputMode={['delay','time','amount'].includes(r.type)?'numeric':'text'} value={r.value}
      onChange={e=>replace({...r,value:e.target.value.trim()})}/>
    {r.type==='time'&&<small>DAA scores advance with Kaspa blocks. They do not specify an exact calendar date.</small>}
    {r.type==='secret'&&<small>Never enter a secret here. The default hash uses a public test value.</small>}
    {r.type==='next'&&<small>This checks the destination script only. Save the matching redeem script separately.</small>}
  </label>;
}
function OpcodeBrowser({append}){
  const [q,setQ]=useState('');
  const [category,setCategory]=useState('');
  const rows=palette.filter(r=>(!category||category===r.family) &&
    [r.name,r.name.replace(/^Op/,'OP_'),'0x'+r.byte.toString(16).padStart(2,'0'),r.family,r.text,r.stack].join(' ').toLowerCase().includes(q.trim().toLowerCase()));
  return <section>
    <h2>Opcode library</h2>
    <div className="ls-tools">
      <input type="search" aria-label="Find opcode" placeholder="Name, byte or effect" value={q} onChange={e=>setQ(e.target.value)}/>
      <select aria-label="Opcode category" value={category} onChange={e=>setCategory(e.target.value)}>
        <option value="">All groups</option>{[...new Set(palette.map(r=>r.family))].map(x=><option key={x}>{x}</option>)}
      </select>
    </div>
    <div className="ls-ops" tabIndex={0} aria-label="Opcode results">
      {rows.map(r=><details key={r.byte}><summary><code>{r.byte.toString(16).padStart(2,'0')}</code> {r.name} {!r.usable&&' · reference only'}</summary>
        <p>{r.text}</p><code>{r.stack}</code>
        {r.usable?<button onClick={()=>append(fragmentHex(r))}>Add {r.name}</button>:<p>This byte is unavailable or fails on execution.</p>}
        {r.byte>0&&r.byte<=78&&<small>Inserts a zero-filled example. Edit the data bytes before use.</small>}
      </details>)}
      {!rows.length&&<p>No match. Try a byte such as 0xac.</p>}
    </div>
  </section>;
}
const blankFile='covex-project.json';
const maxEdits=60;
export default function LogicStudio(){
  const {appNetwork}=useWallet();
  return <Project key={appNetwork} network={appNetwork}/>;
}
function Project({network}){
  const store='covex.logic.v1.'+network;
  const [fixture]=useState(simulationKeys);
  const [p,setP]=useState(()=>example('savings',network));
  const [choice,choose]=useState(0);
  const [mode,show]=useState('Guided');
  const [past,setPast]=useState([]),[future,setFuture]=useState([]);
  const [feedback,notify]=useState('');
  const [busy,wait]=useState(false),[results,report]=useState([]);
  const [selected,select]=useState(0);
  const [items,setItems]=useState([]);
  const [filter,search]=useState('');
  const [scale,resize]=useState(100);
  const current=useRef(null), drag=useRef(null), file=useRef(null);
  const view=useMemo(()=>{
    try{return compileProject(p,network,fixture.pub);}
    catch(e){return {error:e.message};}
  },[p,network,fixture]);
  const index=Math.min(choice,p.paths.length-1);
  const path=p.paths[index];
  const active=view.paths?.[index];
  const advanced=!!p.raw.trim();
  function stop(){
    current.current?.abort();current.current=null;wait(false);
  }
  useEffect(()=>()=>current.current?.abort(),[]);
  function refresh(next){
    stop();report([]);notify('');setP(next);
    if(next.raw!==p.raw||next.witness!==p.witness)setItems([]);
    if(next.raw.trim())show('Advanced');
  }
  function edit(next){
    setPast(x=>[...x.slice(1-maxEdits),p]);setFuture([]);refresh(next);
  }
  function history(undo){
    const stack=undo?past:future;
    if(!stack.length)return;
    (undo?setPast:setFuture)(stack.slice(0,-1));
    (undo?setFuture:setPast)(x=>[...x,p]);
    refresh(stack.at(-1));select(0);choose(0);
  }
  function update(part){edit({...p,...part});}
  function changePath(part){update({paths:p.paths.map((x,i)=>i===index?{...x,...part}:x)});}
  function replace(i,r){changePath({rules:path.rules.map((x,j)=>j===i?r:x)});}
  function add(type){
    if(path.rules.length>=32)return;
    changePath({rules:[...path.rules,rule(type)]});select(path.rules.length);
  }
  function move(i,j){
    if(i===null||i===j||j<0||j>=path.rules.length)return;
    const rules=path.rules.slice();
    rules.splice(j,0,...rules.splice(i,1));changePath({rules});select(j);
  }
  function load(next){
    edit(next);choose(0);select(0);setItems([]);show(next.raw.trim()?'Advanced':'Guided');
  }
  function notice(fn){try{fn();}catch(e){notify(e.message);}}
  const changeMode=m=>{
    if(m!=='Advanced' && advanced){
      if(!window.confirm('Return to the rule project? Export your separate raw version first. Undo can restore it in this tab.'))return;
      update({raw:'',witness:[]});
    }
    show(m);
  };
  async function simulate(){
    if(current.current)return;
    const ctrl=new AbortController();current.current=ctrl;
    const timer=setTimeout(()=>ctrl.abort(),30000);
    notify('');report([]);wait(true);
    try{
      const tests=advanced?['match',...(items.length?['missing']:[])]:['match',
        ...(active.stack.length?['missing']:[]),...(active.lock!=='0'||active.sequence!=='0'?['early']:[]),
        ...(active.dest?['destination']:[]),...(active.value?['amount']:[]),
        ...(active.stack.some(x=>x.type==='preimage')?['secret']:[])];
      const labels={match:'Selected path',missing:'Missing witness',early:'Too early',destination:'Different destination',amount:'One sompi less',secret:'Incorrect secret'};
      for(const test of tests){
        const body=makeScenario(p,network,fixture,index,test,items);
        const response=await fetch(apiUrl('/script/scenario'),{method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',
          body:JSON.stringify(body),signal:ctrl.signal});
        const data=await response.json().catch(()=>({}));
        if(current.current!==ctrl)return; if(ctrl.signal.aborted)throw new Error("Timeout");
        if(!response.ok||data.broadcast!==false||data.context!=='p2sh-v0-synthetic'||!['accepted','rejected'].includes(data.result)){
          throw new Error(data.error||'No reference result. Check the service and try again.');
        }
        report(old=>[...old,{label:labels[test],result:data.result,unexpected:!advanced&&((test==='match')!==(data.result==='accepted'))}]);
      }
    }catch(e){if(current.current===ctrl)report(old=>[...old,{label:"Stopped",result:ctrl.signal.aborted?"Simulation timed out. Try again.":e.message,unexpected:false}]);}
    finally{clearTimeout(timer);if(current.current===ctrl){current.current=null;wait(false);}}
  }
  return <div className="logic-studio" data-testid="logic-studio" onKeyDown={e=>{
    if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='z'&&!['INPUT','TEXTAREA'].includes(e.target.tagName)){
      e.preventDefault();history(!e.shiftKey);
    }
  }}>
    <header>
      <h1>Logic Studio</h1>
      <div className="ls-tools">
        <button disabled={!past.length} onClick={()=>history(true)}>Undo</button>
        <button disabled={!future.length} onClick={()=>history(false)}>Redo</button>
        <button onClick={()=>notice(()=>{sessionStorage.setItem(store,exportProject(p));notify('Public project saved in this tab. Witness values are excluded.');})}>Save draft</button>
        <button onClick={()=>notice(()=>{const s=sessionStorage.getItem(store);if(!s)throw new Error('No saved draft in this tab.');load(importProject(s,network));})}>Restore</button>
        <button onClick={()=>file.current.click()}>Import</button>
        <input ref={file} hidden type="file" accept=".json,application/json" aria-label="Import project" onChange={async e=>{
          const f=e.target.files[0];e.target.value='';if(!f)return;
          try{if(f.size>160000)throw new Error('Select a file under 160 KB.');const text=await f.text();load(importProject(text,network));}
          catch(error){notify(error.message);}
        }}/>
        <button onClick={()=>notice(()=>download(exportProject(p),blankFile))}>Export</button>
      </div>
    </header>
    <p>Design and test spending rules without a wallet. Add public keys to review funding and spending separately.</p>
    <div className="ls-tools ls-modes">
      {['Guided','Visual','Advanced'].map(x=><button key={x} aria-pressed={mode===x} onClick={()=>changeMode(x)}>{x}</button>)}
      <Link to="/sandbox">SilverScript editor</Link>
    </div>
    <p role="status">{feedback}</p>
    <div className="ls-work">
    <article>
      <label>Project name<input value={p.name} onChange={e=>update({name:e.target.value})} maxLength={80}/></label>
      {mode==='Guided'&&<>
        <h2>What should happen to the funds?</h2>
        <div className="ls-tools">{Object.entries(samples).map(([id,title])=><button key={id}
          onClick={()=>{const preset=example(id,network);
            if(id==='successor')preset.paths[0].rules[0].value=compileProject(example('savings',network),network,fixture.pub).lock;
            load(preset);
          }}>{title}</button>)}</div>
        <p>Choose an example or start blank. Undo returns to your last project.</p>
      </>}
      {!advanced&&<details>
        <summary>Participants and public keys</summary>
        <p>Blank keys use temporary test participants. Enter only public keys or addresses. The simulator cannot sign for real participants.</p>
        {p.actors.map((a,i)=><div key={a.id} className="ls-person">
          <label>Name {i+1}<input value={a.name} maxLength={36} onChange={e=>update({actors:p.actors.map(x=>x===a?{...x,name:e.target.value}:x)})}/></label>
          <label>Public address or key<input autoComplete="off" placeholder="Sample key" value={a.publicKey} onChange={e=>update({actors:p.actors.map(x=>x===a?{...x,publicKey:e.target.value.trim()}:x)})}/></label>
        </div>)}
      </details>}
      {mode!=='Advanced'?<>
        <h2>Spending paths</h2>
        <p>Any one path can spend. All conditions on the chosen path must hold.</p>
        <div className="ls-tools">{p.paths.map((x,i)=><button key={i} aria-pressed={i===index} onClick={()=>{stop();report([]);choose(i);select(0);}}>{x.label||'Path '+(i+1)}</button>)}
          <button disabled={p.paths.length>=12} onClick={()=>{update({paths:[...p.paths,{label:'Path '+(p.paths.length+1),rules:[]}]});choose(p.paths.length);select(0);}}>Add path</button>
        </div>
        <label>Action name<input value={path.label} maxLength={60} onChange={e=>changePath({label:e.target.value})}/></label>
        {mode==='Visual'&&<div className="ls-tools">
          <button onClick={()=>resize(Math.max(80,scale-10))} aria-label="Zoom out">−</button>
          <button onClick={()=>resize(100)}>{scale}%</button>
          <button onClick={()=>resize(Math.min(140,scale+10))} aria-label="Zoom in">+</button>
          <button disabled={p.paths.length>=12} onClick={()=>{update({paths:[...p.paths,{...path,label:path.label+' copy'}]});choose(p.paths.length);}}>Duplicate path</button>
          <button disabled={p.paths.length===1} onClick={()=>{update({paths:p.paths.filter((_,i)=>i!==index)});choose(0);}}>Remove path</button>
        </div>}
        <ol className="ls-rules" style={{fontSize:(mode==='Visual'?scale:100)+'%'}}>
          {path.rules.map((r,i)=><li key={i} data-selected={i===selected} onFocus={()=>select(i)}
            draggable={mode==='Visual'} onDragStart={()=>drag.current=i} onDragEnd={()=>drag.current=null}
            onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();move(drag.current,i);drag.current=null;}}>
            <button className="ls-rule" onClick={()=>select(i)}>{i+1}. {blocks[r.type]}</button>
            <RuleForm r={r} people={p.actors} replace={x=>replace(i,x)}/>
            <div className="ls-tools">{mode==='Visual'&&<>
              <button disabled={!i} onClick={()=>move(i,i-1)}>Move up</button>
              <button disabled={i===path.rules.length-1} onClick={()=>move(i,i+1)}>Move down</button>
              <button disabled={path.rules.length===32} onClick={()=>changePath({rules:[...path.rules,r]})}>Duplicate</button>
            </>}
            <button onClick={()=>changePath({rules:path.rules.filter((_,j)=>i!==j)})}>Remove</button></div>
          </li>)}
        </ol>
        <h2>Add a condition</h2>
        {mode==='Visual'&&<input type="search" placeholder="Search conditions" aria-label="Search conditions" value={filter} onChange={e=>search(e.target.value)}/>}
        <div className="ls-tools">{Object.entries(blocks).filter(([,label])=>mode!=='Visual'||label.toLowerCase().includes(filter.toLowerCase())).map(([type,label])=>
          <button key={type} onClick={()=>add(type)} disabled={path.rules.length>=32}>{label}</button>)}</div>
      </>:<>
        <h2>Raw script or assembly</h2>
        <p>Enter a separate script to inspect. Your visual paths remain in the project. Only enter public script data.</p>
        <textarea rows={5} value={p.raw} placeholder="Op2 Op3 OpAdd Op5 OpEqual" aria-label="Redeem hex or assembly" spellCheck={false}
          onChange={e=>update({raw:e.target.value})}/>
        {advanced&&<><h2>Witness order</h2>
        <p>First entry is pushed first. Values are temporary public test bytes. Never paste a live signature or secret.</p>
        {p.witness.map((type,i)=><div className="ls-person" key={i}><label>Item {i+1}
          <select value={type} onChange={e=>update({witness:p.witness.map((x,j)=>i===j?e.target.value:x)})}>
            {['bytes','integer','signature','selector','preimage'].map(x=><option key={x}>{x}</option>)}
          </select></label><label>Encoded test bytes<input autoComplete="off" value={items[i]||''} onChange={e=>{stop();report([]);setItems(p.witness.map((_,j)=>j===i?e.target.value:items[j]||''));}}/></label></div>)}
        <div className="ls-tools"><button onClick={()=>update({witness:[...p.witness,'bytes']})}>Add witness</button>
          <button disabled={!p.witness.length} onClick={()=>update({witness:p.witness.slice(0,-1)})}>Remove last item</button></div></>}
        <OpcodeBrowser append={code=>notice(()=>{
          const text=p.raw.trim();
          if(!text)return update({raw:code});
          if(!/^[a-f0-9\s]+$/i.test(text))throw new Error('Copy the assembled redeem bytes into this field to append a byte.');
          update({raw:text+code});
        })}/>
      </>}
    </article>
    <aside aria-label="Project review">
      <h2>{advanced?'Script review':path.label||'Selected path'}</h2>
      {!advanced&&<>
        {path.rules.map((r,i)=><p key={i}>{explanation(r,p)}</p>)}
        {!active?.dest&&<p className="ls-warn">No recipient restriction on this path.</p>}
        {p.paths.length===1&&<p>No alternate exit. Missing a required key or secret can lock funds indefinitely.</p>}
        {p.paths.some(t=>t.rules.some(r=>r.type==='time'))&&p.paths.length>1&&<p>A delayed path does not close earlier paths.</p>}
      </>}
      {view.error?<p role="alert">{view.error}</p>:<>
        {advanced?<p>Raw bytes are preserved. The purpose and safety of this program are unknown.</p>:
          view.unbound.length>0&&<p className="ls-warn">Temporary sample keys. Export saves your rules as a draft. Do not send funds to this script.</p>}
        <details open={mode!=='Guided'}>
          <summary>Script and P2SH lock · {view.redeem.length/2} bytes</summary>
          <code>{view.redeem}</code>
          {mode==='Visual'&&active?.parts[selected]&&<><small>Selected condition</small><code>{active.parts[selected].hex}</code></>}
          <small>Locking script</small><code>{view.lock}</code>
          <small>Instruction order</small><code>{view.rows.map(x=>x.name).join(' ')}</code>
          {active&&<><small>Witness order, bottom to top</small><code>{[...active.stack.map(x=>x.type),...active.controls.map(x=>x?'true':'false')].join(' · ')||'No stack arguments'}</code></>}
        </details>
        <h2>Test this path</h2>
        <dl>{[['Sample input','1 KAS'],['Output',kasAmount(active?.value||'99000000')+' KAS'],['Lock time',active?.lock||'0'],['Sequence',active?.sequence||'0']].map(([label,v])=>
          <div key={label}><dt>{label}</dt><dd>{v}</dd></div>)}</dl>
        <p>Run a synthetic version 0 P2SH spend on the server’s Kaspa engine. Only use sample witnesses. No transaction is sent to Kaspa.</p>
        <div className="ls-tools"><button className="ls-primary" disabled={busy} onClick={simulate}>{busy?'Running…':'Run scenarios'}</button>
        {busy&&<button onClick={stop}>Cancel</button>}</div>
        <div aria-live="polite">{results.map(r=><p key={r.label} className={r.unexpected?'ls-warn':''}>{r.label} · {r.result}{r.unexpected?' · unexpected result':''}</p>)}</div>
        <p>Execution checks the supplied input only. It cannot confirm relay fees, spendable coins, finality or recovery.</p>
      </>}
      {!view.error&&!advanced&&view.unbound.length===0&&<ProjectActions project={p} network={network} branch={index} download={download}/> }
      <Link to="/opcodes">Opcode reference</Link> · <Link to="/recover">Recovery</Link>
    </aside>
    </div>
  </div>;
}
