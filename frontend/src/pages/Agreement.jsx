import { useState, useRef, useLayoutEffect, useMemo } from 'react';
import { useWallet } from '../components/WalletContext.jsx';
import { schnorrXonlyHexFromAddress } from '../lib/multiparty/kaspaAddress.js';
import { normalizeNetworkId } from '../lib/walletProviderCore.js';
import { mergeApprovals } from '../lib/projectAgreement.js';
import { newDraftId } from '../lib/platform/studioDrafts.js';
import { explanation } from '../lib/logicProject.js';
import {
  acceptExchange, agreementChanges, agreementFile, fundingAgreement, importExchange,
  newProposal, relation,
} from '../lib/agreementExchange.js';
import './agreement.css';

// Keep invisible direction overrides in creator-supplied labels from
// changing the apparent order of a key, amount, or spending condition.
const literal=s=>s.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
  ch=>'[U+'+ch.codePointAt(0).toString(16).toUpperCase()+']');

const reasons={
  matching:'Same version. Only missing approvals can be added.',
  counter:'This counter names the active version. Its approvals are separate.',
  older:'Earlier version. A reply to an old proposal cannot replace the active version.',
  parallel:'Competing counterproposals. Both name the same parent. Agree which version to use with the other signers.',
  unrelated:'No link to the active version. Check the version digest with the sender.',
  first:'Opening for review replaces the current rules. Export your work first.',
};

function Version({entry,incoming=false}) {
  const {project,proposal:t,link,proofs}=entry;
  const recipients=new Set(project.paths.flatMap(path=>path.rules.filter(r=>r.type==='pay').map(r=>r.who)));
  return <section className="ls-ag-version" aria-label={incoming?'Incoming version':'Active version'}>
    <small>{incoming?'Incoming version':'Active version'} · {t.network}</small>
    <h3>{t.amount} KAS</h3>
    <p><bdi>{literal(project.name)}</bdi> · {proofs.length} of {t.participants.length} approvals</p>
    <small>Version digest</small><code>{t.digest}</code>
    {link&&<><small>Previous version named by this counter</small><code>{link.parent}</code></>}
    <small>P2SH lock</small><code>{t.address}</code>
    {project.paths.map((path,i)=><p key={i}><strong>{i+1}. <bdi>{literal(path.label)}</bdi></strong> · {path.rules.map(r=>literal(explanation(r,project))).join(' ')}</p>)}
    <ul>{t.participants.map(a=><li key={a.key}>
      <div><bdi>{literal(a.name)||'Unnamed participant'}</bdi>
        <span>{proofs.some(x=>x.key===a.key)?'Approval verified':'Pending'}</span></div>
      <code>{a.key}</code>
    </li>)}</ul>
    {project.actors.filter(a=>recipients.has(a.id)).map(a=><div key={a.id}>
      <small>Fixed recipient · <bdi>{literal(a.name)||a.id}</bdi></small>
      <code>{a.publicKey}</code>
    </div>)}
    <details><summary>Exact approval message</summary><code>{t.message}</code></details>
  </section>;
}

function Incoming({room,entry,apply,dismiss,disabled}) {
  const kind=relation(room,entry);
  const changes=room&&kind!=='matching'?agreementChanges(room,entry):[];
  const known=new Set(room?.proofs.map(p=>p.key));
  const added=entry.proofs.filter(p=>!known.has(p.key)).length;
  return <section className="ls-ag-inbox" aria-label="Review imported agreement">
    <strong>{reasons[kind]}</strong>
    {kind==='first'&&entry.link&&<p>The earlier file is not open here. Check the parent digest separately.</p>}
    {changes.length>0?<details open className="ls-ag-changes">
      <summary>Changes to review · {changes.length}</summary>
      {changes.map(change=><div key={change.name}>
        <strong>{change.name}</strong>
        <div><small>Active</small><code>{literal(change.from)}</code></div>
        <div><small>Incoming</small><code>{literal(change.to)}</code></div>
      </div>)}
    </details>:room&&kind!=='matching'&&<p>Same project and amount, different approval round.</p>}
    <Version entry={entry} incoming/>
    {kind==='matching'&&<p>{added===1?'1 additional approval':added+' additional approvals'}</p>}
    <div className="ls-tools">
      {kind==='matching'?<button disabled={disabled||!added} onClick={apply}>Combine matching approvals</button>:
        kind==='first'||kind==='counter'?<button disabled={disabled} onClick={apply}>{room?'Review this counter instead':'Open proposed version for review'}</button>:
          <p>To open this as a separate review, export the active file, close the negotiation and import again.</p>}
      <button onClick={dismiss}>Dismiss</button>
    </div>
  </section>;
}

export function Agreement({project,network,room,setRoom,load,download}){
  const wallet=useWallet();
  const [initial,change]=useState(''),[msg,note]=useState(''),[task,wait]=useState('');
  const [first,stage]=useState(null);
  const file=useRef(null),job=useRef(null);
  const t=room?.proposal;
  const amount=room?(room.draft??t.amount):initial;
  const incoming=room?room.incoming:first?.entry;
  const key=schnorrXonlyHexFromAddress(wallet.address);
  const current=room?.project===project;
  const edited=!!room&&(!current||amount!==t.amount);
  const busy=!!task;
  const me=t?.participants.find(a=>a.key===key);
  const canSign=!!me&&!wallet.isDevMode&&!wallet.networkMismatch&&normalizeNetworkId(wallet.network)===network&&
    wallet.address?.toLowerCase().startsWith('kaspa:')&&['Covex','CovexWeb'].includes(wallet.activeWalletId);
  const canShare=typeof navigator!=='undefined'&&typeof navigator.share==='function'&&
    typeof navigator.canShare==='function'&&typeof File==='function';

  // Invalidate a file or wallet answer synchronously when the reviewer,
  // version or project changes. Retain the old proposal until explicit review.
  useLayoutEffect(()=>()=>{job.current?.abort();},[
    project,network,room,wallet.address,wallet.networkMismatch,wallet.activeWalletId,wallet.network,wallet.isDevMode,
  ]);
  function begin(action,ms){
    if(job.current)return null;
    const c=new AbortController();
    job.current=c;wait(action);note('');
    const timer=setTimeout(()=>{
      c.abort();
      note(action==='share'?'Share status unknown. Check the receiving app.':'Review expired. Check the file or wallet and retry when ready.');
    },ms);
    c.signal.addEventListener('abort',()=>{
      clearTimeout(timer);
      if(job.current===c){job.current=null;wait('');}
    },{once:true});
    return c;
  }
  function attempt(fn){
    note('');
    try{fn();}catch(e){note(e.message);}
  }
  function replace(){
    return !room?.proofs.length || window.confirm('Replace the active version and its local approvals? Export it first to keep a copy.');
  }
  function newTerms(){
    if(job.current||incoming)return;
    attempt(()=>{
      const next=newProposal(project,network,amount,newDraftId(),room);
      if(!replace())return;
      setRoom(next);stage(null);
    });
  }
  async function approve(){
    if(!current||edited||incoming||!canSign||room.proofs.some(x=>x.key===key))return;
    const c=begin('wallet',135000);
    if(!c)return;
    try{
      // Recompute the v1 message, its link and existing receipts immediately
      // before opening the same explicit personal-message approval.
      agreementFile(room);
      if(wallet.prepareWalletWindow()===false)throw new Error('Wallet window unavailable.');
      const result=await wallet.signMessage(t.message,null,c.signal);
      if(c.signal.aborted)return;
      const signature=typeof result==='string'?result:result?.signature||result?.signatureHex||result?.sig;
      setRoom({...room,proofs:mergeApprovals(t,room.proofs,[{key,signature}])});
      note('Approval verified for the active version. Export it to reply to the other signers.');
    }catch{
      if(!c.signal.aborted)note('Approval was not recorded. Review the wallet, account and terms, then retry.');
    }finally{c.abort();}
  }
  async function read(e){
    const f=e.target.files?.[0];e.target.value='';
    if(!f||incoming)return;
    const c=begin('file',15000);
    if(!c)return;
    try{
      if(f.size>=350000)throw new Error('Agreement too large.');
      const text=await f.text();
      if(c.signal.aborted)return;
      const entry=importExchange(text,network);
      if(room)setRoom({...room,incoming:entry});
      else stage({entry,project});
    }catch{
      if(!c.signal.aborted)note('Could not verify this agreement. Check the version, network, signatures and 350 KB file limit.');
    }finally{c.abort();}
  }
  function accept(){
    if(edited||!incoming||(!room&&project!==first.project))return;
    attempt(()=>{
      const next=acceptExchange(room,incoming,project,network);
      const matching=relation(room,incoming)==='matching';
      if(!matching&&!replace())return;
      if(!matching)load(next.project);
      setRoom(next);stage(null);
      note(matching?'Matching approvals combined.':'Opened for review. No wallet action was requested.');
    });
  }
  async function share(){
    const c=begin('share',120000);
    if(!c)return;
    try{
      const {text,name}=agreementFile(room);
      const files=[new File([text],name,{type:'application/json'})];
      if(!navigator.canShare({files}))throw new Error('Unsupported file.');
      await navigator.share({files});
      if(!c.signal.aborted)note('Check delivery with the recipient. No approval was added.');
    }catch(e){
      if(!c.signal.aborted)note(e.name==='AbortError'?'Sharing cancelled.':'File sharing unavailable. Use Export agreement.');
    }finally{c.abort();}
  }
  const done=useMemo(()=>fundingAgreement(room,project,network)?.ready,[room,project,network]);
  return <details className="ls-agreement">
    <summary>Propose an agreement</summary>
    <p>Exchange a file privately. Compare version digests with each signer. This tab records review only. Funding always needs separate approval.</p>
    <div className="ls-tools">
      <label>Proposed lock in KAS<input disabled={busy||!!incoming} inputMode="decimal" maxLength={24} placeholder="0.00" value={amount}
        onChange={e=>{note('');if(room)setRoom({...room,draft:e.target.value});else change(e.target.value);}}/></label>
      <button disabled={busy||!!incoming} onClick={newTerms}>{room?'Propose new version':'Create proposal'}</button>
      <button disabled={busy||!!incoming} onClick={()=>file.current.click()}>Import agreement</button>
      <input hidden ref={file} aria-label="Agreement file" type="file" accept=".json,application/json" onChange={read}/>
    </div>
    {task==='file'&&<p role="status">Reading agreement…</p>}
    {msg&&<p role="status">{msg}</p>}
    {edited&&<p className="ls-warn">Local edits. Existing approvals cover only the active version. Return to it or propose a new version.</p>}
    {incoming&&<Incoming room={room} entry={incoming} apply={accept}
      dismiss={()=>{if(room)setRoom({...room,incoming:null});else stage(null);note('');}}
      disabled={busy||edited||(!room&&first.project!==project)}/>}
    {!room&&first&&first.project!==project&&<p>The project changed. Dismiss and import the file again.</p>}
    {t&&<>
      <Version entry={room}/>
      <p>{done?'All approvals verified. Check the proposed lock and fee before funding.':'Funding in this review is paused. Resolve any edits and collect every signer’s approval.'}</p>
      {!edited&&!incoming&&(!canSign?<p>Connect a participating Covex Wallet on this network to approve.</p>:
        !room.proofs.some(a=>a.key===key)&&<button disabled={busy} onClick={approve}>{task==='wallet'?'Waiting for wallet approval…':'Review agreement in wallet'}</button>)}
      {task==='wallet'&&<button onClick={()=>{job.current?.abort();note('Review cancelled.');}}>Cancel approval</button>}
      <p>Only send the active version to intended recipients. Files include the public project, participant keys and signatures. Keep secrets out of project text.</p>
      <div className="ls-tools">
        <button disabled={busy} onClick={()=>attempt(()=>{const f=agreementFile(room);download(f.text,f.name);})}>Export agreement</button>
        {canShare&&<button disabled={busy} onClick={share}>Share file</button>}
        {edited&&<button disabled={busy} onClick={()=>{
          if(!current&&!window.confirm('Restore the active proposal in this editor? Use Undo to return to the edited rules.'))return;
          if(!current)load(room.project);setRoom({...room,draft:t.amount});note('');
        }}>Return to proposal</button>}
        <button disabled={busy} onClick={()=>{if(window.confirm('Close this agreement and discard its local approvals? Export it first to resume later.')){setRoom(null);stage(null);change('');note('');}}}>Close negotiation</button>
      </div>
    </>}
  </details>;
}
