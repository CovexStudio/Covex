import {useLayoutEffect,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import {projectContext} from '../lib/logicSpend.js';
import {explanation} from '../lib/logicProject.js';
import {kasText,kasToSompi} from '../lib/claim/genesisPlan.js';
import {MAX_PROJECTS,MAX_RECIPIENTS,requiredBatchRecipient,batchBranches,batchPoint,readBatchProject,findBatchCoins,planProjectBatch,exportProjectBatch} from '../lib/projectBatch.js';
import './projectBatch.css';

const short=s=>s.slice(0,8)+'…'+s.slice(-6);
const groups=path=>path.stack.map(slot=>slot.type==='signature'?[slot.who]:[]);
function start(project,branch,network){
  const {program,address}=projectContext(project,network);
  return {project,program,address,branch,point:'',groups:groups(program.paths[branch])};
}

function Coin({label,rows,point,onPick}){
  const [filter,search]=useState('');
  if(!rows)return null;
  if(!rows.length)return <p>No eligible coins found. Check the address and wait for confirmation.</p>;
  const filtered=rows.length>100?rows.filter(c=>batchPoint(c).includes(filter.trim().toLowerCase())):rows;
  return <>
    {rows.length>100&&<label>Filter {label} by transaction ID
      <input value={filter} maxLength={70} onChange={e=>{search(e.target.value);onPick('');}} autoComplete="off"/>
      <small>Showing {Math.min(filtered.length,100)} of {filtered.length} matches</small>
    </label>}
    <label>{label}
      <select value={point} onChange={e=>onPick(e.target.value)}>
        <option value="">Select a coin</option>
        {filtered.slice(0,100).map(c=><option key={batchPoint(c)} value={batchPoint(c)}>
          #{c.index} · {kasText(c.amountSompi)} KAS · {c.txid.slice(0,5)}…
        </option>)}
      </select>
    </label>
    {point&&<code>{point}</code>}
  </>;
}

function Leg({row,n,mode,coins,update,remove,replace,restore}){
  const picker=useRef(null);
  const {project,program,branch}=row;
  const path=program.paths[branch],reason=batchBranches(project,mode)[branch];
  return <section>
    <strong>Input {n+1} · {project.name}</strong>
    {n>0&&<>
      <button type="button" onClick={()=>picker.current?.click()}>Load project for input {n+1}</button>
      {restore&&<button type="button" onClick={restore}>Use current project</button>}
      <input hidden ref={picker} aria-label={'Public project file for input '+(n+1)} type="file" accept=".json,application/json" onChange={e=>{
        const file=e.target.files[0];e.target.value='';if(file)replace(file);
      }}/>
    </>}
    <code>{row.address}</code>
    <label>Path for input {n+1}
      <select value={branch} onChange={e=>{
        const branch=Number(e.target.value);
        update({branch,groups:groups(program.paths[branch])});
      }}>
        {project.paths.map((p,i)=><option key={i} value={i}>{i+1} · {p.label}</option>)}
      </select>
    </label>
    {reason?<p role="alert">{reason}</p>:<>
      <p>{project.paths[branch].rules.map(r=>explanation(r,project)).join(' ')}</p>
      {path.stack.map((slot,i)=>slot.type==='threshold'&&<fieldset key={i}>
        <legend>Input {n+1} · choose {slot.required} signers</legend>
        {slot.who.map(id=>{
          const actor=project.actors.find(a=>a.id===id);
          const chosen=row.groups[i];
          return <label className="ls-check" key={id}>
            <input type="checkbox" checked={chosen.includes(id)} onChange={e=>{
              const next=e.target.checked?[...chosen,id]:chosen.filter(k=>k!==id);
              update({groups:row.groups.map((g,j)=>i===j?next:g)});
            }}/>
            {actor.name} · {short(actor.publicKey)}
          </label>;
        })}
      </fieldset>)}
      <Coin label={'Coin for input '+(n+1)} rows={coins} point={row.point} onPick={point=>update({point})}/>
    </>}
    {remove&&<button type="button" onClick={remove}>Remove input {n+1}</button>}
  </section>;
}

const blank=()=>({address:'',amount:''});
function Split({payments,set,total}){
  const entered=payments.map(o=>kasToSompi(o.amount));
  const balance=total-entered.reduce((n,v)=>n+(v??0n),0n);
  function update(i,delta){
    set(payments.map((entry,j)=>i===j?{...entry,...delta}:entry));
  }
  return <section>
    <strong>Split between recipients</strong>
    <p>Every signer approves the amounts and order. The selected scripts do not set the split. Minimum 0.05 KAS per address.</p>
    {payments.map(({address,amount},i)=>{
      const remainder=balance+(entered[i]??0n);
      const ready=total>0n&&remainder>0n&&remainder!==entered[i]&&entered.every((v,j)=>j===i||v>0n);
      return <fieldset key={i}>
        <legend>Recipient {i+1}</legend>
        <label>Address {i+1}
          <input value={address} onChange={e=>update(i,{address:e.target.value.trim()})} spellCheck={false}
            autoComplete="off" autoCapitalize="off" maxLength={120} placeholder="kaspa:…"/>
        </label>
        <label>Payment {i+1} in KAS
          <input value={amount} onChange={e=>update(i,{amount:e.target.value})} autoComplete="off"
            inputMode="decimal" maxLength={22} placeholder="0.00"/>
        </label>
        {amount&&(entered[i]===null||entered[i]===0n)&&<small>Enter a positive amount with up to eight decimal places.</small>}
        {ready&&<button type="button" onClick={()=>update(i,{amount:kasText(remainder)})}>
          Use {kasText(remainder)} KAS for recipient {i+1}
        </button>}
        {payments.length>2&&<button type="button" onClick={()=>set(payments.filter((_,j)=>i!==j))}>Remove recipient {i+1}</button>}
      </fieldset>;
    })}
    {payments.length<MAX_RECIPIENTS&&<button type="button" onClick={()=>set([...payments,blank()])}>Add recipient</button>}
    {total>0n&&<p role="status">{entered.some(v=>v===null)?'Enter each payment amount.':
      balance===0n?'Full amount allocated.':balance>0n?kasText(balance)+' KAS left to allocate.':
      kasText(-balance)+' KAS over the available amount.'}</p>}
  </section>;
}

function Review({rows,review}){
  const deduct=review.mode==='deduct';
  return <>
    <h3>Unsigned spend · mainnet</h3>
    <p>{deduct?'One payment after deducting the network fee. No wallet coins or change.':
      'All project funds go to the recipients below. The last input pays the fee and receives change.'}</p>
    <strong>Project inputs · {kasText(review.total)} KAS</strong>
    {review.recipients.map(({address,value},i)=><div key={address}>
      <strong>Payment {i+1} · {kasText(value)} KAS</strong>
      <code>{address}</code>
    </div>)}
    {!deduct&&<>
      <strong>Change · {kasText(review.change)} KAS</strong>
      <code>{review.sponsor}</code>
    </>}
    <dl>{[
      ['Network fee',kasText(review.fee)+' KAS'],['Relay mass',review.mass],['Storage mass',review.storage],['Lock time',review.lock]
    ].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {review.inputs.map((input,i)=>{
      const row=rows[i];
      return <section key={input.point}>
        <strong>Input {i+1} · {kasText(input.value)} KAS</strong>
        <p>{row?row.project.name+' · '+row.project.paths[row.branch].label:'Fee payer'}</p>
        <code>{input.point}</code>
        {row&&<p>{row.project.paths[row.branch].rules.map(r=>explanation(r,row.project)).join(' ')}</p>}
        <small>Sequence {input.sequence} · budget {input.compute_budget} · DAA {input.daa}</small>
        <p>Required keys · Schnorr SIGHASH_ALL</p>
        {review.slots.filter(s=>s.input===i).map(s=><code key={s.n}>{s.signer}</code>)}
        <details>
          <summary>{row?'Lock and redeem script':'Fee coin lock'}</summary>
          <code>{input.scriptHex}</code>
          {row&&<code>{row.program.redeem}</code>}
        </details>
      </section>;
    })}
    <small>Co-sign spend ID</small><code>{review.id}</code>
    <p>Check every signer and destination against the original projects. The node must still check the final signed transaction, timing and fees. No coins are reserved by this file.</p>
  </>;
}

export default function ProjectBatch({project,branch,network,sponsor,download}){
  const fresh=()=>start(project,branch,network);
  const [rows,setRows]=useState(()=>[fresh(),fresh()]);
  const [mode,pickMode]=useState('wallet'),[payments,edit]=useState(()=>[blank(),blank()]);
  const [records,list]=useState(null),[feePoint,choose]=useState(''),[recipient,pay]=useState('');
  const [review,preview]=useState(null),[consent,agree]=useState(''),[error,warn]=useState('');
  const [busy,wait]=useState(''),[saved,save]=useState(false);
  const job=useRef(null),heading=useRef(null);
  const deduct=mode==='deduct',split=mode==='split';
  const unsupported=rows.some(r=>batchBranches(r.project,mode)[r.branch]);
  let required='',conflict='';
  if(deduct&&!unsupported){
    try{required=requiredBatchRecipient(rows.map(r=>r.program.paths[r.branch]));}
    catch(e){conflict=e.message;}
  }
  const allocations=split?payments.map(o=>({address:o.address,amountSompi:String(kasToSompi(o.amount)??'')})):undefined;
  const config={network,sponsor,mode,recipient:split?'':required||recipient,allocations,feePoint,projects:rows.map(r=>r.project),
    choices:rows.map(({point,branch,groups})=>({point,branch,groups}))};
  const selected=rows.map(r=>records?.get(r.address)?.find(c=>batchPoint(c)===r.point));
  const ready=selected.every(Boolean)&&new Set(rows.map(r=>r.point)).size===rows.length;
  const total=ready?selected.reduce((sum,c)=>sum+BigInt(c.amountSompi),0n):0n;
  useLayoutEffect(()=>()=>{const prior=job.current;job.current=null;prior?.abort();},[]);
  useLayoutEffect(()=>{if(review)heading.current?.focus();},[review]);
  function reset(){
    warn('');preview(null);agree('');save(false);
  }
  function refresh(next){
    reset();list(null);choose('');setRows(next.map(row=>({...row,point:''})));
  }
  async function run(label,task){
    if(job.current)return;
    const c=new AbortController();job.current=c;
    wait(label);warn('');
    const timeout=setTimeout(()=>c.abort(),20000);
    try{
      const apply=await task(c.signal);
      if(job.current===c){c.signal.throwIfAborted();apply();}
    }catch(e){
      if(job.current===c){agree('');warn(c.signal.aborted?'Check stopped or expired. Try again.':e.message);}
    }finally{
      clearTimeout(timeout);
      if(job.current===c){job.current=null;wait('');}
    }
  }
  function load(n,file){
    refresh(rows);
    run('Reading project locally',async()=>{
      if(file.size>=160000)throw new Error('Choose a public Studio project under 160 KB.');
      const {project}=readBatchProject(await file.text(),network);
      const next=start(project,0,network);
      return ()=>refresh(rows.map((r,i)=>i===n?next:r));
    });
  }
  function search(){
    refresh(rows);
    run('Looking up project and wallet coins',async signal=>{
      const records=await findBatchCoins(config,{signal});
      return ()=>list(records);
    });
  }
  function prepare(){
    try{reset();preview(planProjectBatch(config,records));}
    catch(e){warn(e.message);}
  }
  function downloadFile(){
    save(false);
    run('Checking the selected coins again',async signal=>{
      const text=await exportProjectBatch(config,review,consent,{signal});
      return ()=>{download(text,'covex-cosign-'+review.id.slice(0,12)+'.json');save(true);agree('');};
    });
  }
  return <div className="ls-batch">
    <div tabIndex={-1} ref={heading}>
      {review?<Review rows={rows} review={review}/>:<>
        <p>Choose a payout and select the signers on each path. Use this project or load another public Studio file. No secret or signature is needed to prepare the file.</p>
      </>}
    </div>
    {!review?<fieldset disabled={!!busy}>
      <legend>Project inputs</legend>
      <label>Payout
        <select value={mode} onChange={e=>{
          const next=e.target.value;
          pickMode(next);pay('');edit([blank(),blank()]);
          refresh(next!=='split'&&rows.length===1?[...rows,fresh()]:rows);
        }}>
          <option value="wallet">One recipient · wallet fee</option>
          <option value="split">Split · wallet fee</option>
          <option value="deduct">Deduct from projects</option>
        </select>
      </label>
      <small>{deduct?'Choose two to four outputs. Only the network fee is deducted. All paths must permit the same final payment.':
        split?'Allocate one to four outputs across two to four addresses.':'Combine two to four outputs into one payment.'}</small>
      {rows.map((row,n)=><Leg key={n+'-'+row.program.lock} row={row} n={n} mode={mode} coins={records?.get(row.address)}
        update={delta=>{reset();setRows(rows.map((r,i)=>i===n?{...row,...delta}:r));}}
        restore={row.project!==project?()=>refresh(rows.map((r,i)=>i===n?fresh():r)):null}
        replace={file=>load(n,file)} remove={rows.length>(split?1:2)&&n>0?()=>refresh(rows.filter((_,i)=>i!==n)):null}/>)}
      {rows.length<MAX_PROJECTS&&<button type="button" onClick={()=>refresh([...rows,fresh()])}>Add input</button>}
      <section>
        <strong>{deduct?'Required participant':'Fee payer'} · connected wallet</strong>
        <code>{sponsor}</code>
        <p>{deduct?'This account must be a selected signer. Only project addresses are checked with the node.':
          'The lookup checks all project and wallet addresses with the node. Choose one ordinary wallet coin to cover the fee and receive its change.'}</p>
        {conflict&&<p role="alert">{conflict}</p>}
        <button type="button" onClick={search} disabled={unsupported||!!conflict}>{records?'Refresh coins':'Find confirmed coins'}</button>
        {!deduct&&<Coin label="Wallet fee coin" rows={records?.get(sponsor)} point={feePoint} onPick={value=>{reset();choose(value);}}/>}
      </section>
      {ready&&<p><strong>Selected project value · {kasText(total)} KAS</strong></p>}
      {split?<Split payments={payments} total={total} set={next=>{reset();edit(next);}}/>:
        required?<><strong>Required recipient</strong><code>{required}</code></>:
        <label>{deduct?'Recipient after the network fee':'Recipient for the full project value'}
          <input value={recipient} onChange={e=>{reset();pay(e.target.value.trim());}} spellCheck={false}
            autoComplete="off" autoCapitalize="off" maxLength={120} placeholder="kaspa:…"/>
        </label>}
      <button type="button" disabled={!records||unsupported||!!conflict} onClick={prepare}>Review combined spend</button>
    </fieldset>:<>
      <label className="ls-check"><input type="checkbox" disabled={!!busy} checked={consent===review.id}
        onChange={e=>agree(e.target.checked?review.id:'')}/>I verified the inputs, signers, recipients, payments, fee and any change.</label>
      <button type="button" disabled={!!busy||consent!==review.id} onClick={downloadFile}>Save unsigned Co-sign file</button>
      <button type="button" disabled={!!busy} onClick={reset}>Edit selection</button>
      {saved&&<p role="status">Download requested. Open the file in <Link to="/cosign">Co-sign</Link> for separate approvals and a final check. Share it privately. Nothing was signed or sent.</p>}
    </>}
    {busy&&<><p role="status">{busy}…</p><button type="button" onClick={()=>job.current?.abort()}>Cancel check</button></>}
    {error&&<p role="alert">{error}</p>}
  </div>;
}
