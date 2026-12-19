import RecoveryDownload from '../components/RecoveryDownload.jsx';
import {useEffect,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import {useWallet} from '../components/WalletContext.jsx';
import {kasText,genesisSignRequest,genesisBroadcastBodyFor} from '../lib/claim/genesisPlan.js';
import {fetchWalletCoins} from '../lib/gamePlay.js';
import {fetchAddressUtxos} from '../lib/kaspaPublicApi.js';
import {submitCovenantSpend} from '../lib/submitCovenantSpend.js';
import {schnorrXonlyHexFromAddress} from '../lib/multiparty/kaspaAddress.js';
import {explanation,exportProject} from '../lib/logicProject.js';
import {projectContext,buildProjectSpend,assembleSpend,checkSignature} from '../lib/logicSpend.js';
import {assessFunding,buildProjectFunding,rehearseFunding} from '../lib/logicFunding.js';
import {transactionIdFor} from '../wallet/core/broadcast.js';
import {pendingChain} from '../wallet/core/pendingChain.js';

export default function ProjectActions(props){
  const wallet=useWallet();
  return <Actions key={JSON.stringify([props.project,props.branch,props.agreement,wallet.activeWalletId,wallet.address,wallet.network,wallet.networkMismatch])}
    {...props} wallet={wallet}/>;
}

function Actions({project,network,branch,wallet,download,agreement}){
  const {address,networkMismatch,activeWalletId}=wallet;
  const key=schnorrXonlyHexFromAddress(address);
  const [amount,change]=useState(agreement?.amount||''),[recipient,pay]=useState('');
  const [coins,list]=useState(null),[plan,review]=useState(null);
  const [sigs,signatures]=useState({}),[checked,accept]=useState(null);
  const [saved,save]=useState(false),[busy,wait]=useState(''),[error,warn]=useState('');
  const [receipt,finish]=useState('');
  const job=useRef(null);
  useEffect(()=>()=>{const active=job.current;job.current=null;active?.abort();},[]);
  const path=project.paths[branch];
  const secret=path.rules.some(r=>r.type==='secret');
  let context,why;
  try{context=projectContext(project,network);assessFunding(project,network);}
  catch(e){why=e.message;}
  if(!context)return <p>{why}</p>;
  const target=context.program.paths[branch].dest;
  const canSign=key&&!networkMismatch&&['CovexWeb','Covex'].includes(activeWalletId)&&!wallet.isDevMode;
  const mine=plan?.signers?.find(s=>s.key===key);
  const funding=!!plan?.exits;
  const reset=()=>{review(null);signatures({});accept(null);warn('');list(null);save(false);};
  async function run(label,task,limit=30000){
    if(job.current||receipt)return;
    const c=new AbortController();job.current=c;
    const timer=setTimeout(()=>c.abort(),limit);
    const valid=()=>{if(job.current!==c||c.signal.aborted)throw new Error('Review expired.');};
    wait(label);warn('');
    try{await task(c.signal,valid);}
    catch(e){
      if(job.current!==c)return;
      if(e.outcomeUnknown||label==='Sending'&&c.signal.aborted){
        const id=/^[a-f0-9]{64}$/i.test(e.txid)?e.txid:checked?transactionIdFor(checked):'';
        finish('Submission uncertain. Check the transaction ID before taking another action. '+id);
      }else warn(c.signal.aborted?'Request stopped or expired. Review the details before trying again.':e.message||'Request failed. Please try again.');
    }finally{
      clearTimeout(timer);
      if(job.current===c){job.current=null;wait('');}
    }
  }
  function prepare(){
    if(agreement&&(!agreement.ready||agreement.amount!==amount))return;
    run('Testing paths and finding wallet coins',async(signal,valid)=>{
      await rehearseFunding(project,network,{signal});
      valid();
      const found=await fetchWalletCoins(address,key,(url,opts)=>fetch(url,{...opts,signal:opts.signal&&globalThis.AbortSignal?.any?globalThis.AbortSignal.any([signal,opts.signal]):signal}));
      valid();
      review(buildProjectFunding({project,network,coins:found,xonly:key,amount}));
    },45000);
  }
  function search(){
    run('Looking up project outputs',async(signal,valid)=>{
      const rows=await fetchAddressUtxos(context.address,network,signal);
      valid();
      list(rows.filter(c=>c.scriptHex===context.program.lock&&!c.isCoinbase&&!c.reorged&&!c.covenantId&&c.amountSompi));
    },16000);
  }
  function select(coin){
    run('Preparing',async()=>review(buildProjectSpend({project,network,branch,recipient,coin})));
  }
  function approve(){
    run('Waiting for your approval',async(signal,valid)=>{
      const req=funding?genesisSignRequest(plan):{txJsonString:plan.txJsonString,inputIndexes:plan.signInputs,options:{
        covexReview:{game:'Studio project',entry:'spend'}}};
      pendingChain.assertAvailable(plan.tx.inputs.map(i=>({previousOutpoint:{transactionId:i.transactionId,index:i.index}})));
      if(wallet.prepareWalletWindow()===false)throw new Error('Allow the wallet window and try again.');
      const answer=await wallet.signTransactionInputs(req.txJsonString,req.inputIndexes,req.options,signal);
      valid();
      if(funding){
        const body=genesisBroadcastBodyFor(plan,answer,{address,checkOnly:true});
        await submitCovenantSpend(body,{signal});
        valid();accept(body);
      }else{
        const wire=answer.signedJson?JSON.parse(answer.signedJson):answer;
        const row=answer.signatures?.[0];
        const raw=row?.signatureHex??row?.signature_hex??row?.signature??Object.values((wire.transaction||wire.tx||wire).inputs?.[0]?.partialSigs||{})[0];
        signatures({...sigs,[mine.id]:checkSignature(plan,mine.id,raw)});
      }
    },120000);
  }
  function verify(){
    run('Checking the signed spend',async(signal,valid)=>{
      const body=assembleSpend(plan,sigs);
      await submitCovenantSpend(body,{signal});
      valid();accept(body);
    });
  }
  function send(){
    run('Sending',async(signal,valid)=>{
      const result=await submitCovenantSpend({...checked,check_only:false},{signal});
      valid();
      finish('Accepted by the node. Confirmation pending. '+result.txid);
    });
  }
  return <details>
    <summary>Fund or spend this project</summary>
    <p>Kaspa {network} · Plain P2SH output</p>
    <code>{context.address}</code>
    {!canSign&&<p><Link to="/connect">Connect Covex Wallet</Link> with a matching network for wallet approval. You can also prepare an unsigned spend.</p>}
    <RecoveryDownload />
    {!plan?<fieldset disabled={!!busy}>
      <legend>Fund the project</legend>
      {agreement&&!agreement.ready?<p>Review and collect approvals for this proposal before funding.</p>:why?<p>{why}</p>:<>
        <p>Save the public project and check all participant keys. The wallet pays the fee in addition to the locked amount. Losing the required keys can make this money inaccessible.</p>
        <div className="ls-tools">
          <button onClick={()=>download(exportProject(project),'covex-project.json')}>Save project</button>
          <label className="ls-check"><input type="checkbox" checked={saved} onChange={e=>save(e.target.checked)}/>I saved the project and verified the keys and recovery requirements.</label>
        </div>
        <label>Amount to lock in KAS<input readOnly={!!agreement} maxLength={24} inputMode="decimal" value={amount} onChange={e=>change(e.target.value)}/></label>
        <button disabled={!canSign||!saved||!amount} onClick={prepare}>Check paths and preview funding</button>
      </>}
      <h2>Spend · {path.label}</h2>
      {secret?<p>Use the offline tool for this path. Enter preimages offline only. Spending publishes them.</p>:<>
        {!target&&<label>Receive at Kaspa address<input value={recipient} onChange={e=>pay(e.target.value.trim())} autoComplete="off"/></label>}
        <button onClick={search}>Find matching outputs</button>
        {coins?.length===0&&<p>No matching unbound output found. Check the project and wait for confirmation.</p>}
        {coins?.map(c=><p key={c.txid+':'+c.index}>
          <code>{c.txid}:{c.index}</code>
          <button onClick={()=>select(c)}>Review {kasText(c.amountSompi)} KAS spend</button>
        </p>)}
      </>}
    </fieldset>:<>
      <h2>{funding?'Lock funds':path.label} · {network}</h2>
      <p>Connected account</p><code>{address||'None'}</code>
      <dl>
        <div><dt>Input total</dt><dd>{kasText(plan.tx.inputs.reduce((v,i)=>v+BigInt(i.utxo.amount),0n))} KAS</dd></div>
        <div><dt>{funding?'Amount locked':'Recipient receives'}</dt><dd>{kasText(plan.tx.outputs[0].value)} KAS</dd></div>
        {funding&&<div><dt>Change to wallet</dt><dd>{kasText(plan.changeSompi)} KAS</dd></div>}
        <div><dt>Network fee</dt><dd>{kasText(funding?plan.feeSompi:plan.fee)} KAS</dd></div>
      </dl>
      {funding?<><p>All paths passed positive and missing-witness checks with temporary keys and a synthetic input. Real signatures, maturity and future fees still matter.</p>
        {plan.exits.map(exit=><div key={exit.branch}>
          <strong>{project.paths[exit.branch].label}</strong>
          <p>{project.paths[exit.branch].rules.map(r=>explanation(r,project)).join(' ')}</p>
          <code>{exit.recipient||'No fixed recipient'}</code>
          <p>Estimated exit fee {kasText(exit.fee)} KAS</p>
        </div>)}</>:<>
        <p>Destination{target?.startsWith('aa20')?' is another lock. Verify its redeem script separately.':''}</p>
        <code>{plan.recipient}</code>
        <p>Lock time {plan.tx.lockTime} · Sequence {plan.tx.inputs[0].sequence} · Compute mass {plan.compute} · Storage mass {plan.storage}</p>
        <p>Verify the network, previous output and recipient before signing. A signature can authorize the same transaction through another matching path.</p>
        <small>Schnorr · SIGHASH_ALL</small><code>{plan.digest}</code>
        {!receipt&&!checked&&<>
          <button disabled={!!busy} onClick={()=>download(plan.txJsonString,'unsigned-project.json')}>Export unsigned transaction</button>
          {plan.signers.map(s=><label key={s.id}>Signature from {s.name}
            <small>{s.key}</small>
            <input autoComplete="off" disabled={!!busy} spellCheck="false" maxLength={130} value={sigs[s.id]||''}
              onChange={e=>{const next={...sigs};if(e.target.value)next[s.id]=e.target.value.trim();else delete next[s.id];signatures(next);}}/>
          </label>)}
          <small>Only enter signatures for this exact transaction. A signature can be used to spend funds. Share only with intended participants.</small>
        </>}
      </>}
      <details><summary>Inputs and outputs</summary><code>{plan.txJsonString}</code></details>
      {!receipt&&<div className="ls-tools">
        {!checked&&canSign&&(funding||mine)&&<button disabled={!!busy} onClick={approve}>Review in Covex Wallet</button>}
        {!funding&&!checked&&<button disabled={!!busy} onClick={verify}>Check signed spend</button>}
        {checked&&<><p>Engine check passed. Anyone with the completed witness may submit it. Sending is irreversible.</p>
          <code>{transactionIdFor(checked)}</code>
          <button className="ls-primary" disabled={!!busy} onClick={send}>Send transaction</button></>}
        <button disabled={!!busy} onClick={reset}>Discard review</button>
      </div>}
    </>}
    {busy&&busy!=='Sending'&&<button onClick={()=>job.current?.abort()}>Cancel request</button>}
    <p role="status">{receipt||busy}</p>
    {error&&<p role="alert">{error}</p>}
  </details>;
}
