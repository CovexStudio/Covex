import { useState, useRef, useEffect } from 'react';
import { useWallet } from '../components/WalletContext.jsx';
import { schnorrXonlyHexFromAddress } from '../lib/multiparty/kaspaAddress.js';
import { terms, readAgreement, mergeApprovals, encodeAgreement } from '../lib/projectAgreement.js';
import { newDraftId } from '../lib/platform/studioDrafts.js';
import { explanation } from '../lib/logicProject.js';

export function Agreement({project,network,room,setRoom,load,download}){
  const wallet=useWallet();
  const [amount,change]=useState(''),[msg,note]=useState(''),[busy,wait]=useState(false);
  const [incoming,stage]=useState(null);
  const file=useRef(null),job=useRef(null);
  const t=room?.proposal;
  const key=schnorrXonlyHexFromAddress(wallet.address);
  const current=room?.project===project;
  const me=t?.participants.find(a=>a.key===key);
  const canSign=!!me&&!wallet.isDevMode&&!wallet.networkMismatch&&['Covex','CovexWeb'].includes(wallet.activeWalletId);
  useEffect(()=>{
    note('');
    return ()=>{job.current?.abort();job.current=null;};
  },[project,room,wallet.address,wallet.networkMismatch,wallet.activeWalletId]);
  useEffect(()=>{if(!job.current)wait(false);},[project,room,wallet.address,wallet.networkMismatch,wallet.activeWalletId]);
  function attempt(fn){
    note('');
    try{fn();}catch(e){note(e.message);}
  }
  function newTerms(){
    attempt(()=>{
      const proposal=terms(project,network,amount,newDraftId());
      setRoom({project,proposal,proofs:[]});stage(null);change(proposal.amount);
    });
  }
  async function approve(){
    if(job.current||!current||!canSign)return;
    const c=new AbortController();job.current=c;wait(true);note('');
    const stop=reason=>{if(job.current===c){job.current=null;c.abort();wait(false);note(reason);}};
    const timer=setTimeout(()=>stop('Review expired. Check the wallet and retry when ready.'),135000);
    try{
      if(wallet.prepareWalletWindow()===false)throw new Error('Allow the wallet window and retry.');
      const result=await wallet.signMessage(t.message,null,c.signal);
      if(job.current!==c||c.signal.aborted)return;
      const signature=typeof result==='string'?result:result?.signature||result?.signatureHex||result?.sig;
      setRoom({...room,proofs:mergeApprovals(t,room.proofs,[{key,signature}])});
    }catch(e){if(job.current===c)note('Approval was not recorded. Review the wallet, account and terms, then retry.');}
    finally{clearTimeout(timer);if(job.current===c){job.current=null;wait(false);}}
  }
  const done=!!t&&current&&room.proofs.length===t.participants.length;
  return <details className="ls-agreement">
    <summary>Propose an agreement</summary>
    <p>Exchange a file privately with the other signers. Each person approves the same rules, network and amount. A counterproposal starts a new round.</p>
    <p>This review applies in this tab only. It cannot change who can spend on Kaspa. A payment always needs separate wallet approval.</p>
    <div className="ls-tools">
      <label>Proposed lock in KAS<input disabled={busy} inputMode="decimal" maxLength={24} placeholder="0.00" value={amount} onChange={e=>change(e.target.value)}/></label>
      <button disabled={busy} onClick={newTerms}>{room?'Propose new version':'Create proposal'}</button>
      <button disabled={busy} onClick={()=>file.current.click()}>Import agreement</button>
      <input hidden ref={file} aria-label="Agreement file" type="file" accept=".json,application/json" onChange={async e=>{
        const f=e.target.files?.[0];e.target.value='';if(!f)return;
        try{
          if(f.size>350000)throw new Error('Agreement too large.');
          const next=readAgreement(await f.text(),network);
          stage(next);note('');
        }catch(error){note(error.message);stage(null);}
      }}/>
    </div>
    {incoming&&<div className="ls-note">
      <h3>Incoming version · {incoming.proposal.amount} KAS</h3>
      <p>{incoming.project.name} · {incoming.proofs.length} approvals</p>
      {incoming.project.paths.map((path,i)=><p key={i}>{path.label} · {path.rules.map(r=>explanation(r,incoming.project)).join(' ')}</p>)}
      <code>{incoming.proposal.digest}</code>
      {current&&t.digest===incoming.proposal.digest?
        <button disabled={busy} onClick={()=>attempt(()=>{setRoom({...room,proofs:mergeApprovals(t,room.proofs,incoming.proofs)});stage(null);})}>Combine matching approvals</button>:
        <button disabled={busy} onClick={()=>{load(incoming.project);setRoom(incoming);change(incoming.proposal.amount);stage(null);}}>Open proposed version for review</button>}
      <button onClick={()=>stage(null)}>Dismiss</button>
    </div>}
    {t&&<>
      <h3>Proposed version · {t.amount} KAS</h3>
      <code>{t.digest}</code>
      {!current?<p className="ls-warn">Edited project. No past approval applies to these changes. Propose a new version or return to the agreed rules.</p>:<>
        {project.paths.map((path,i)=><p key={i}>{path.label} · {path.rules.map(r=>explanation(r,project)).join(' ')}</p>)}
        {t.participants.map(a=><div key={a.key}><strong>{a.name} · {room.proofs.some(x=>x.key===a.key)?'Approval verified':'Pending'}</strong><code>{a.key}</code></div>)}
        <details><summary>Exact approval message</summary><code style={{whiteSpace:'pre-wrap'}}>{t.message}</code></details>
        {!me||!canSign?<p>Connect a participating Covex Wallet on this network to approve.</p>:
          !room.proofs.some(a=>a.key===key)&&<button disabled={busy} onClick={approve}>{busy?'Waiting for wallet approval…':'Review agreement in wallet'}</button>}
        {busy&&<button onClick={()=>{job.current?.abort();job.current=null;wait(false);note('Review cancelled.');}}>Cancel approval</button>}
        <button disabled={busy} onClick={()=>attempt(()=>download(encodeAgreement(t,room.proofs),'covex-agreement.json'))}>Export agreement</button>
        <p>{done?'All approvals verified. Check the proposed lock and fee before funding.':'Funding in this review is paused until every participating signer approves.'}</p>
      </>}
      <button disabled={busy} onClick={()=>{load(room.project);change(t.amount);}}>Return to proposal</button>
      <button disabled={busy} onClick={()=>{if(window.confirm('Close this agreement and discard its local approvals? Export it first to resume later.')){setRoom(null);stage(null);}}}>Close negotiation</button>
    </>}
    {msg&&<p role="status">{msg}</p>}
  </details>;
}
