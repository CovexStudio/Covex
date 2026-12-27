import RecoveryDownload from '../components/RecoveryDownload.jsx';
import {lazy,Suspense,useEffect,useMemo,useRef,useState} from 'react';
import {Link,useNavigate} from 'react-router-dom';
import {useWallet} from '../components/WalletContext.jsx';
import {txStorageMass} from '../lib/storageMass.js';
import {kasText,kasToSompi} from '../lib/claim/genesisPlan.js';
import {assertFundingOpen,checkGenesis,fundGenesis,fundingReceipt} from '../lib/buildFunding.js';
import {acceptWorkspace,acceptedWorkspace,fundingWorkspace} from '../lib/genesisWorkspace.js';
import {inRequestWindow} from '../lib/approvalWindow.js';
import {fetchWalletCoins} from '../lib/gamePlay.js';
import {fetchAddressUtxos} from '../lib/kaspaPublicApi.js';
import {submitCovenantSpend} from '../lib/submitCovenantSpend.js';
import {schnorrXonlyHexFromAddress} from '../lib/multiparty/kaspaAddress.js';
import {explanation,exportProject} from '../lib/logicProject.js';
import {projectContext,buildProjectSpend,assembleSpend,checkSignature} from '../lib/logicSpend.js';
import {assessFunding,buildProjectFunding,rehearseFunding,verifyRehearsal} from '../lib/logicFunding.js';
import {transactionIdFor} from '../wallet/core/broadcast.js';
import {pendingChain} from '../wallet/core/pendingChain.js';

const ProjectBatch=lazy(()=>import('./ProjectBatch.jsx').catch(()=>({
  default:()=> <p role="alert">Combined withdrawals could not load. Save the project before reloading.</p>
})));

export default function ProjectActions(props){
  const wallet=useWallet();
  return <Actions key={JSON.stringify([props.project,props.network,props.branch,props.agreement,wallet.activeWalletId,wallet.address,wallet.appNetwork,wallet.network,wallet.networkMismatch])}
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
  const [batch,openBatch]=useState(false);
  const [trial,remember]=useState(null),[confirmed,confirm]=useState(false);
  const job=useRef(null);
  const navigate=useNavigate();
  const [sendAsk,askSend]=useState(null);
  useEffect(()=>()=>{const active=job.current;job.current=null;active?.abort();},[]);
  const path=project.paths[branch];
  const secret=path.rules.some(r=>r.type==='secret'||r.type==='sha256');
  const {context,why,exact}=useMemo(()=>{
    let context;
    try{
      context=projectContext(project,network);
      return {context,exact:assessFunding(project,network).exact};
    }catch(e){return {context,why:e.message};}
  },[project,network]);
  if(!context)return <p>{why}</p>;
  const target=context.program.paths[branch].dest;
  const canSign=key&&!networkMismatch&&wallet.appNetwork===network&&['CovexWeb','Covex'].includes(activeWalletId)&&!wallet.isDevMode;
  const mine=plan?.signers?.find(s=>s.key===key);
  const funding=!!plan?.exits;
  const matches=!exact||String(kasToSompi(amount))===exact.input;
  const eligible=canSign&&saved&&amount&&!why&&matches&&(!exact||confirmed)&&
    (!agreement||(agreement.ready&&agreement.amount===amount));
  const reset=()=>{review(null);signatures({});accept(null);warn('');list(null);save(false);confirm(false);remember(null);};
  function editAmount(value){change(value);confirm(false);remember(null);warn('');}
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
        finish(id ? 'Submission uncertain. Check the transaction ID before taking another action. '+id :
          'This output may already have been spent. Check the original wallet before taking another action.');
      }else warn(c.signal.aborted?'Request stopped or expired. Review the details before trying again.':e.message||'Request failed. Please try again.');
    }finally{
      clearTimeout(timer);
      if(job.current===c){job.current=null;wait('');}
    }
  }
  function testExits(){
    if(why||!matches||!amount)return;
    remember(null);
    run('Testing exits with temporary keys',async(signal,valid)=>{
      const result=await rehearseFunding(project,network,amount,{signal});
      valid();remember(result);
    },45000);
  }
  function prepare(){
    if(!eligible)return;
    remember(null);
    run('Testing paths and finding wallet coins',async(signal,valid)=>{
      const hash=context.program.lock.slice(4,68);
      const prior=fundingReceipt(address,hash);
      if(prior){
        let workspace=acceptedWorkspace(prior,address,hash);
        if(!workspace){
          await inRequestWindow(request=>checkGenesis(prior,context.program.lock,{
            fetchImpl:(url,opts)=>fetch(url,{...opts,signal:request}),
          }),15000,'Check the previous transaction in your wallet before continuing.',signal);
          valid();
          workspace=acceptWorkspace({receipt:prior,owner:address,hash,confirmed:true});
        }
        valid();
        navigate(workspace.path,{replace:true});
        return;
      }
      const receipts=await rehearseFunding(project,network,amount,{signal});
      valid();
      const found=await fetchWalletCoins(address,key,(url,opts)=>fetch(url,{...opts,signal:opts.signal&&globalThis.AbortSignal?.any?globalThis.AbortSignal.any([signal,opts.signal]):signal}));
      valid();
      review(verifyRehearsal(buildProjectFunding({project,network,coins:found,xonly:key,amount}),receipts));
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
    if(funding){
      run('Waiting for your approval',async(signal,valid)=>{
        assertFundingOpen(plan,address);
        if(!canSign||!eligible||plan.redeemHex!==context.program.redeem)throw new Error('Review this project and account again.');
        const workspace=fundingWorkspace({result:{success:true,script_hex:plan.redeemHex,
          contract_name:project.name,language:'script'},source:plan.redeemHex,logicProject:exportProject(project)});
        if(wallet.prepareWalletWindow?.()===false)throw new Error('Allow the wallet window and try again.');
        try {
          const result=await fundGenesis({plan,workspace,address,name:project.name,signal,current:valid,
            sign:wallet.signTransactionInputs,
            onStage:stage=>wait(({signing:'Waiting for your approval',checking:'Checking the signed transaction',sending:'Sending'})[stage]),
            approveSend:txid=>new Promise(resolve=>askSend({txid,resolve})),
          });
          valid();
          if(result.opened){navigate(result.opened.path,{replace:true});return;}
          review(null);
          warn((result.stage==='submitted'?'The node accepted the funding transaction.':'Submission uncertain.')+
            ' Check this transaction before continuing. '+result.receipt.txid);
        }finally{askSend(null);}
      },365000);
      return;
    }
    run('Waiting for your approval',async(signal,valid)=>{
      const req={txJsonString:plan.txJsonString,inputIndexes:plan.signInputs,options:{
        covexReview:{game:'Studio project',entry:'spend'}}};
      pendingChain.assertAvailable(plan.tx.inputs.map(i=>({previousOutpoint:{transactionId:i.transactionId,index:i.index}})),{accountAddress:address});
      if(wallet.prepareWalletWindow()===false)throw new Error('Allow the wallet window and try again.');
      const answer=await wallet.signTransactionInputs(req.txJsonString,req.inputIndexes,req.options,signal);
      valid();
      const wire=answer.signedJson?JSON.parse(answer.signedJson):answer;
      const row=answer.signatures?.[0];
      const raw=row?.signatureHex??row?.signature_hex??row?.signature??Object.values((wire.transaction||wire.tx||wire).inputs?.[0]?.partialSigs||{})[0];
      signatures({...sigs,[mine.id]:checkSignature(plan,mine.id,raw)});
    },120000);
  }
  function verify(){
    run('Checking the signed spend',async(signal,valid)=>{
      const body=assembleSpend(plan,sigs);
      await submitCovenantSpend(body,{signal,accountAddress:address});
      valid();accept(body);
    });
  }
  function send(){
    run('Sending',async(signal,valid)=>{
      const result=await submitCovenantSpend({...checked,check_only:false},{signal,accountAddress:address});
      valid();
      finish('Accepted by the node. Confirmation pending. '+result.txid);
    });
  }
  return <details>
    <summary>Fund or spend this project</summary>
    <p>Kaspa {network}, plain P2SH output</p>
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
        <TrialPanel project={project} program={context.program} exact={exact} amount={amount}
          editAmount={editAmount} matches={matches} readOnly={!!agreement} testExits={testExits} trial={trial}/>
        {exact&&<label className="ls-check"><input type="checkbox" checked={confirmed} disabled={!matches} onChange={e=>confirm(e.target.checked)}/>I checked the modeled fees, alternative destinations and who can withdraw.</label>}
        <button disabled={!eligible} onClick={prepare}>Check paths and preview funding</button>
      </>}
      <h2>Spend {path.label}</h2>
      {secret?<p>Use the offline tool for this path. Enter preimages offline only. Spending publishes them.</p>:<>
        {!target&&<label>Receive at Kaspa address<input value={recipient} onChange={e=>pay(e.target.value.trim())} autoComplete="off"/></label>}
        <button onClick={search}>Find matching outputs</button>
        {coins?.length===0&&<p>No matching unbound output found. Check the project and wait for confirmation.</p>}
        {coins?.map(c=><p key={c.txid+':'+c.index}>
          <code>{c.txid}:{c.index}</code>
          <button onClick={()=>select(c)}>Review {kasText(c.amountSompi)} KAS spend</button>
        </p>)}
      </>}
      {canSign&&!agreement&&!receipt&&<details onToggle={e=>openBatch(e.currentTarget.open)}>
        <summary>Combine project outputs</summary>
        {batch&&!busy&&<Suspense fallback={<small role="status">Opening combined withdrawals</small>}>
          <ProjectBatch project={project} branch={branch} network={network} sponsor={address} download={download}/>
        </Suspense>}
      </details>}
    </fieldset>:<>
      <h2>{funding?'Lock funds':path.label}, {network}</h2>
      <p>Connected account</p><code>{address||'None'}</code>
      <dl>
        <div><dt>Input total</dt><dd>{kasText(plan.tx.inputs.reduce((v,i)=>v+BigInt(i.utxo.amount),0n))} KAS</dd></div>
        <div><dt>{funding?'Amount locked':plan.renewalExit?'Locked again':'Recipient receives'}</dt><dd>{kasText(plan.tx.outputs[0].value)} KAS</dd></div>
        {funding&&<div><dt>Estimated storage mass</dt><dd>{txStorageMass(plan.tx).toLocaleString('en-US')}</dd></div>}
        {funding&&<div><dt>Total from wallet</dt><dd>{kasText(plan.amountSompi+plan.feeSompi)} KAS</dd></div>}
        {funding&&<div><dt>Change to wallet</dt><dd>{kasText(plan.changeSompi)} KAS</dd></div>}
        <div><dt>Network fee</dt><dd>{kasText(funding?plan.feeSompi:plan.fee)} KAS</dd></div>
      </dl>
      {funding?<>{exact&&<p>Fixed amounts apply only on their own paths. Path {exact.fallback+1} allows a different address and a flexible output amount. Check the withdrawal conditions before approving.</p>}
        <p>All paths passed version 1 checks at this amount with temporary keys. Each failed without a required signature. Real signatures, maturity and future fees still matter.</p>
        {plan.exits.map(exit=><div key={exit.branch}>
          <strong>{project.paths[exit.branch].label}</strong>
          <p>{project.paths[exit.branch].rules.map(r=>explanation(r,project)).join(' ')}</p>
          <code>{exit.recipient||'No fixed recipient'}</code>
          <p>{exit.renewalExit?'Locked again':'Output'} {kasText(exit.value)} KAS, estimated fee {kasText(exit.fee)} KAS</p>
          {exit.renewalExit&&<p>After renewal, path {exit.renewalExit.branch+1} was also tested at the remaining amount. Its own conditions still apply.</p>}
        </div>)}</>:<>
        <p>Destination{plan.renewalExit?' is the same lock. Funds remain locked and any relative delay restarts.':
          target?.startsWith('aa20')?' is another lock. Verify its redeem script separately.':''}</p>
        {plan.renewalExit&&<p>Path {plan.renewalExit.branch+1} fits the remaining amount at current fee estimates. Its signature and timing requirements still apply.</p>}
        <code>{plan.recipient}</code>
        <p>Lock time {plan.tx.lockTime}, sequence {plan.tx.inputs[0].sequence}, compute mass {plan.compute}, storage mass {plan.storage}</p>
        <p>Verify the network, previous output and recipient before signing. A signature can authorize the same transaction through another matching path.</p>
        <small>Schnorr, SIGHASH_ALL</small><code>{plan.digest}</code>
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
      {sendAsk&&<div className="ls-tools">
        <p>Engine check passed. Sending is irreversible. Studio opens after the node accepts the transaction.</p>
        <code>{sendAsk.txid}</code>
        <button className="ls-primary" onClick={()=>{askSend(null);sendAsk.resolve(true);}}>Send transaction</button>
        <button onClick={()=>{askSend(null);sendAsk.resolve(false);}}>Discard review</button>
      </div>}
      {!receipt&&!sendAsk&&<div className="ls-tools">
        {!checked&&canSign&&(funding||mine)&&<button disabled={!!busy} onClick={approve}>Review in Covex Wallet</button>}
        {!funding&&!checked&&<button disabled={!!busy} onClick={verify}>Check signed spend</button>}
        {checked&&<><p>Engine check passed. Anyone with the completed witness may submit it. Sending is irreversible.</p>
          <code>{transactionIdFor(checked)}</code>
          <button className="ls-primary" disabled={!!busy} onClick={send}>Send transaction</button></>}
        <button disabled={!!busy} onClick={reset}>Discard review</button>
      </div>}
    </>}
    {busy&&!sendAsk&&busy!=='Sending'&&<button onClick={()=>job.current?.abort()}>Cancel request</button>}
    <p role="status">{receipt||(!sendAsk&&busy)}</p>
    {error&&<p role="alert">{error}</p>}
  </details>;
}


function TrialPanel({project,program,exact,amount,editAmount,matches,readOnly,testExits,trial}){
  return <>
    {exact&&<section aria-label="Exact deposit">
      <strong>Required deposit {kasText(exact.input)} KAS</strong>
      {exact.fixed.map(i=><p key={i}>Path {i+1}, {project.paths[i].label}<br/>
        {kasText(program.paths[i].value)} KAS, estimated fee {kasText(BigInt(exact.input)-BigInt(program.paths[i].value))} KAS<br/>
        {project.paths[i].rules.filter(r=>r.type!=='amount').map(r=>explanation(r,project)).join(' ')}</p>)}
      <p>Path {exact.fallback+1}, {project.paths[exact.fallback].label} allows a different destination.
        {' '}{project.paths[exact.fallback].rules.map(r=>explanation(r,project)).join(' ')}</p>
      <p>A fee increase could block the fixed payment. The alternate path has its own withdrawal conditions.</p>
      {!readOnly&&<button type="button" disabled={matches} onClick={()=>editAmount(kasText(exact.input))}>Use exact deposit</button>}
    </section>}
    <label>Amount to lock in KAS<input readOnly={readOnly} maxLength={24} inputMode="decimal" value={amount} onChange={e=>editAmount(e.target.value)}/></label>
    {amount&&!matches&&<p role="alert">This project needs exactly {kasText(exact.input)} KAS. {readOnly?'Review the proposal again.':'Use the calculated deposit or revise the rules.'}</p>}
    <small>Test all paths with temporary participants. Only sample transactions go to the engine. No wallet access or broadcast.</small>
    <div className="ls-tools">
      <button type="button" disabled={!amount||!matches} onClick={testExits}>Test all exits</button>
    </div>
    {trial&&<section aria-label="Exit test results">
      <p role="status">Version 1 simulation passed at {kasText(trial.input)} KAS. Every path failed without a required signature. Live fees and maturity remain unchecked.</p>
      {trial.exits.map(exit=><p key={exit.branch}>
        Path {exit.branch+1}, {project.paths[exit.branch].label}, {exit.renewalExit?'Locked again':'Output'} {kasText(exit.value)} KAS, fee {kasText(exit.fee)} KAS
        {exit.renewalExit&&<>, then path {exit.renewalExit.branch+1} also passed</>}
      </p>)}
    </section>}
  </>;
}

// Blank-key authoring uses a separate simulation-only component. It does
// not mount wallet controls, prepare real outpoints or save this project.
export function ExitRehearsal({project,network,pub}){
  const [shown,open]=useState(false);
  if(project.actors.some(a=>a.publicKey)||project.raw.trim()||project.analysisOnly)return null;
  return <details onToggle={e=>open(e.currentTarget.open)}>
    <summary>Test version 1 withdrawals</summary>
    {shown&&<BlankTrial key={JSON.stringify([network,project,pub])} project={project} network={network} pub={pub}/>}
  </details>;
}
function BlankTrial({project,network,pub}){
  const [amount,change]=useState(''),[trial,remember]=useState(null);
  const [error,warn]=useState(''),[busy,wait]=useState(false);
  const job=useRef(null);
  useEffect(()=>()=>{const active=job.current;job.current=null;active?.abort();},[]);
  const {sample,why,program,exact}=useMemo(()=>{
    try{
      const sample={...project,actors:project.actors.map(a=>({...a,publicKey:pub[a.id]}))};
      return {sample,...assessFunding(sample,network)};
    }catch(e){return {why:e.message};}
  },[project,network,pub]);
  if(why)return <p>{why} Use Test → Transaction to inspect the version 0 sample separately.</p>;
  const matches=!exact||String(kasToSompi(amount))===exact.input;
  function editAmount(value){change(value);remember(null);warn('');}
  async function testExits(){
    if(job.current||!amount||!matches)return;
    const c=new AbortController();job.current=c;
    wait(true);warn('');remember(null);
    const timer=setTimeout(()=>c.abort(),45000);
    try{
      const result=await rehearseFunding(sample,network,amount,{signal:c.signal});
      if(job.current===c&&!c.signal.aborted)remember(result);
    }catch(e){
      if(job.current===c)warn(c.signal.aborted?'Test stopped or expired. Try again.':e.message);
    }finally{
      clearTimeout(timer);
      if(job.current===c){job.current=null;wait(false);}
    }
  }
  return <>
    <fieldset className="min-w-0 border-0 p-0" disabled={busy}>
      <legend>Sample deposit, plain P2SH</legend>
      <TrialPanel project={project} program={program} exact={exact} amount={amount}
        editAmount={editAmount} matches={matches} readOnly={false} testExits={testExits} trial={trial}/>
    </fieldset>
    {busy&&<><p role="status">Testing withdrawals</p>
      <button type="button" onClick={()=>job.current?.abort()}>Cancel test</button></>}
    {error&&<p role="alert">{error}</p>}
  </>;
}
