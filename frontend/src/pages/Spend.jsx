import { inspectPskt } from '../lib/platform/inspectPskt.js';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useWallet } from '../components/WalletContext';
import { SpendFeedback } from '../components/SpendApproval.jsx';
import { useSpendApproval } from '../lib/useSpendApproval.js';
import { lookupSpend, guidedPlan } from '../lib/spendLookup.js';
import { listOpcodes, listingText } from '../lib/opcodeListing.js';
import { listMine } from '../lib/platform/myCovenants.js';
import { kas } from '../lib/platform/txSign.js';
import { xonlyOfAddress } from '../lib/claim/claimModel.js';
import { prepareCosignPlan } from '../lib/platform/advancedSpend.js';
import { verifyCosignCoins } from '../lib/platform/cosignReview.js';
import { fileText } from '../lib/platform/partialSpend.js';
import { submitCovenantSpend } from '../lib/submitCovenantSpend.js';
import { serializeSpendPackage } from '../lib/spendPackage.js';
import { compileSpendSource, readSpendFile, readSpendPlan as textPlan } from '../lib/platform/spendImport.js';
import { sourceAccept } from '../lib/sourceProject.js';
import { transferSpend, spendScope } from '../lib/spendTransfer.js';
import './spend.css';

const json=data=>JSON.stringify(data,null,2);
const point=c=>c.txid+':'+c.index;
const defaults={args:[],to:'',amount:'',budget:'60',sequence:'0',lockTime:'0'};
function displayBytes(hex) {
  const listing=listOpcodes(hex);
  if (!listing) return 'Cannot decode these bytes.';
  return listingText(listing)+(listing.cut?'\nIncomplete push. Inspect the original bytes.':'');
}
function download(text, name='covex.spend.v1.json') {
  const link=document.createElement('a');
  link.href=URL.createObjectURL(text instanceof Blob ? text : new Blob([text],{type:'application/json'}));
  link.download=name;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),10000);
}
function Digits({name,value,update}) {
  return <label>{name}<input autoComplete="off" inputMode="numeric" value={value} onChange={e=>update(e.target.value)}/></label>;
}
function Composer({coin,form,set}) {
  const edit=(key,value)=>set({...form,[key]:value});
  const args=form.args;
  const change=(n,next)=>edit('args',args.map((item,i)=>i===n?next:item));
  return <>
    <h2>Destination</h2>
    <label>Mainnet address<input placeholder="Enter a Kaspa address" autoComplete="off" value={form.to} onChange={e=>edit('to',e.target.value)}/></label>
    <Digits name="Output in sompi" value={form.amount} update={v=>edit('amount',v)}/>
    {/^[1-9]\d{0,18}$/.test(form.amount) && BigInt(form.amount)<BigInt(coin.sompi) ?
      <p>Fee including all remaining value <strong>{kas(BigInt(coin.sompi)-BigInt(form.amount))}</strong></p> :
      <p>One output. All remaining value goes to fees. Use an ordered plan for change or continuation outputs.</p>}
    <h2>Unlocking arguments</h2>
    <p>Enter public items in push order. Covex appends the redeem script.</p>
    {args.some(item=>item.type==='signature')&&<p id="sp-signature-help">Use the signer’s 32-byte public key in hex. Never enter a private key.</p>}
    {args.map((item,i)=><div className="sp-arg" key={i}>
      <select aria-label={'Type '+(i+1)} value={item.type} onChange={e=>change(i,{type:e.target.value,value:e.target.value==='boolean'?'false':''})}>
        <option value="bytes">Hex bytes</option><option value="signature">Signature</option><option value="integer">Integer</option><option value="boolean">Boolean</option>
      </select>
      {item.type==='boolean'? <select aria-label={'Boolean '+(i+1)} value={item.value} onChange={e=>change(i,{...item,value:e.target.value})}><option>false</option><option>true</option></select> :
        <input aria-label={'Argument '+(i+1)} aria-describedby={item.type==='signature'?'sp-signature-help':undefined} autoComplete="off" spellCheck={false} placeholder={item.type==='signature'?'Public key':item.type==='bytes'?'Hex or empty':'Number'}
          value={item.value} onChange={e=>change(i,{...item,value:e.target.value})}/>}
      <button aria-label={'Remove argument '+(i+1)} onClick={()=>edit('args',args.filter((_,n)=>n!==i))}>×</button>
    </div>)}
    <button onClick={()=>edit('args',[...args,{type:'bytes',value:''}])}>Add argument</button>
    <details><summary>Timing and compute</summary>
      {[['sequence','Input sequence'],['lockTime','Lock time'],['budget','Compute budget']].map(([key,title])=>
        <Digits key={key} name={title} value={form[key]} update={v=>edit(key,v)}/>)}
    </details>
  </>;
}

function Review({prepared,wallet,edit}) {
  const {read,shape,body,summary}=prepared;
  const navigate=useNavigate();
  const [checked,mark]=useState(false);
  const scope=spendScope(wallet);
  const flow=useSpendApproval(scope+read.id,wallet);
  const disabled=flow.busy||!!flow.txid;
  function proceed(action) {
    flow.run(action,async ({signal,review,wait,commit})=>{
      const send=action==='send';
      if(send){
        if(!checked || prepared.kind!=='keyless' || !body?.check_only)throw new Error('Check the completed spend first.');
        await review({...summary,walletInputs:0n,toWallet:0n},'Send to Kaspa',null,
          'Spend the listed script outputs on mainnet using the supplied witness. No wallet signature will be requested.');
      }
      await wait('Checking input locks, values and bindings',()=>verifyCosignCoins(read,{signal}));
      signal.throwIfAborted();
      if(action==='sign'){
        const spendTransfer=transferSpend(fileText(read),scope);
        navigate('/cosign',{state:{spendTransfer}});
        return {};
      }
      if(!body?.check_only) throw new Error('Complete the required signatures first.');
      if(send)commit('Submitting to Kaspa. Keep this page open.');
      const out=await submitCovenantSpend({...body,check_only:!send},{signal,accountAddress:wallet.address});
      if(send)return {txid:out.txid,message:'Node accepted. Confirmation pending.'};
      mark(true);
      return {message:'The engine accepted this transaction. It has not been submitted.'};
    });
  }
  return <section className="sp-panel sp-review">
    <h2>Review spend</h2>
    <p>Mainnet v1<br/>Estimated relay mass {shape.mass}<br/>Storage mass {String(shape.storage)}</p>
    <h3>Inputs in signing order</h3>
    {shape.inputs.map((c,i)=><div key={c.point}><strong>{i+1}. {c.contract?'Contract':'Wallet'} {kas(c.value)}</strong>
      <code>{c.point}</code><code>{c.address}</code>
      <p>Sequence {read.u.tx.inputs[i].sequence}<br/>Budget {c.compute_budget}</p>
      {c.covenant && <code>Covenant {c.covenant}</code>}</div>)}
    <h3>Outputs in order</h3>
    {shape.outputs.map((c,i)=><div key={i}><strong>{kas(c.value)} to {summary.rows[i].to}</strong><code>{c.address}</code>
      {c.covenant && <code>Authorized by input {c.covenant.authorizingInput+1}<br/>{c.covenant.covenantId}</code>}</div>)}
    <p>Fee <strong>{kas(shape.fee)}</strong><br/>No automatic change</p>
    <p>Lock time {read.u.tx.lockTime}<br/>Payload {read.u.tx.payload.length / 2} bytes</p>
    {summary.fromWallet>0n&&<p>Inputs from your wallet <strong>{kas(summary.fromWallet)}</strong>. Check which outputs return to you.</p>}
    {summary.coverage.map(line=><p key={line}>{line}</p>)}
    <details><summary>Exact fields and signature slots</summary><pre>{json({transaction:body?.transaction||read.u.tx,slots:read.slots})}</pre></details>
    <p>{read.complete?'Witness supplied. An engine check sends all transaction bytes to Covex. Use only public data.':'Signatures required. Co-sign checks each input again before wallet approval.'}</p>
    <div className="sp-line">
      <button disabled={disabled} onClick={edit}>Back to inputs</button>
      <button disabled={disabled} onClick={()=>prepared.partial ?
        download(fileText(read),'covex-cosign.json') : download(json(body),'covex-check-only.json')}>
        {prepared.partial?'Save Co-sign file':'Save check-only body'}</button>
      {prepared.kind==='cosign' ? <button className="sp-primary" disabled={disabled} onClick={()=>proceed('sign')}>Continue to Co-sign</button> :
        <button className="sp-primary" disabled={disabled} onClick={()=>proceed(checked?'send':'check')}>{checked?'Review submission':'Check with engine'}</button>}
    </div>
    <SpendFeedback flow={flow}/>
  </section>;
}

export default function Spend() {
  const wallet=useWallet();
  const {address,appNetwork,networkMismatch}=wallet;
  const [inspection,inspect]=useState(null);
  const [reference,ref]=useState(''),[redeem,script]=useState(''),[record,save]=useState(null);
  const [coins,list]=useState([]),[coin,select]=useState(null),[form,set]=useState(defaults);
  const [advanced,mode]=useState(false),[raw,write]=useState(''),[prepared,review]=useState(null);
  const [source,showSource]=useState(null), [args,setArgs]=useState('[]'), [actor,setActor]=useState('');
  const [error,warn]=useState(''),[busy,wait]=useState(false);
  const active=useRef(null);
  const owned=address&&!networkMismatch?listMine().filter(c=>c.owner===address&&(!c.network||c.network===appNetwork)&&c.txid):[];
  useEffect(()=>()=>active.current?.abort(),[]);
  const reset=()=>{
    active.current?.abort();wait(false);warn('');select(null);list([]);save(null);set(defaults);
    showSource(null);setArgs('[]');setActor('');
  };
  function choose(c) {
    select(c);
    // Only the exact canonical x-only single-signature program has this rule.
    const key=/^20([0-9a-f]{64})ac$/.exec(c.redeem)?.[1];
    set({...defaults,args:key?[{type:'signature',value:key}]:[]});
  }
  async function find(){
    warn('');list([]);select(null);wait(true);
    active.current?.abort();
    const controller=new AbortController();
    active.current=controller;
    const timeout=setTimeout(()=>controller.abort(),20000);
    try {
      const result=await lookupSpend({reference,redeem,record,signal:controller.signal});
      controller.signal.throwIfAborted();
      list(result);
      if(result.length===1)choose(result[0]);
    } catch(e) {if(active.current===controller)warn(controller.signal.aborted?'Lookup timed out. Retry when connected.':e.message);}
    finally{clearTimeout(timeout);if(active.current===controller)wait(false);}
  }
  function applyRecord(value){
    reset();save(value);ref(value.txid?point(value):'');script(value.redeem_hex);mode(false);
  }
  async function open(file) {
    if(!file)return;
    active.current?.abort();
    const controller=new AbortController();
    active.current=controller;
    warn('');wait(true);
    try{
      if (/\.psk[tb]$/i.test(file.name)) {
        const viewed=await inspectPskt(file);
        if (!controller.signal.aborted) inspect(viewed);
        return;
      }
      const imported=await readSpendFile(file);
      if(controller.signal.aborted)return;
      if(imported.text){reset();write(imported.text);mode(true);}
      else if(imported.source){reset();showSource(imported.source);mode(false);}
      else applyRecord(imported.record);
    }catch(e){if(!controller.signal.aborted)warn(e.message);}
    finally{if(active.current===controller)wait(false);}
  }
  async function compile(){
    const controller=new AbortController();
    active.current?.abort();active.current=controller;
    wait(true);warn('');
    try {
      const item=await compileSpendSource(source,args,actor,{signal:controller.signal});
      if(!controller.signal.aborted)applyRecord(item);
    }catch(e){if(!controller.signal.aborted)warn(e.message);}
    finally{if(active.current===controller)wait(false);}
  }
  function action(fn){warn('');try{fn();}catch(e){warn(e.message);}}
  function prepare(plan){
    const xonly=xonlyOfAddress(address);
    review(prepareCosignPlan({plan,xonly,address:xonly?address:''}));
    document.querySelector('.ide-picker-stage')?.scrollTo(0,0);
  }
  function exportPublic(){
    const {txid,index,sompi,covenant_id}=coin;
    download(serializeSpendPackage({...record,network:'mainnet',redeem_hex:coin.redeem,txid,index,sompi,covenant_id}));
  }
  const offline=appNetwork!=='mainnet'||networkMismatch;
  return <main className="sp-work">
    <div className="sp-line"><h1>Spend a <strong>covenant</strong></h1>
      {!prepared&&<Link to="/build">Back to Build</Link>}</div>
    {offline?<p role="alert">Switch Covex and your wallet to mainnet to use Spend.</p>:prepared?
      <Review prepared={prepared} wallet={wallet} edit={()=>review(null)}/>:
      inspection?<section className="sp-panel" aria-label="External file inspection">
        <h2>{inspection.format} inspection</h2>
        <p>These fields come from the file. No network, previous outputs or signatures have been verified. A signer may drop sequences, compute budgets or covenant bindings during conversion.</p>
        <div className="sp-line">
          <button onClick={()=>inspect(null)}>Return to Spend</button>
          <button onClick={()=>download(inspection.original,'original.'+inspection.extension)}>Save original file</button>
        </div>
        {inspection.summary.length===1&&inspection.summary[0].totals&&<p>
          Reported input total <strong>{inspection.summary[0].totals.inputsSompi} sompi</strong>.
          {' '}Output total <strong>{inspection.summary[0].totals.outputsSompi} sompi</strong>.
          {' '}The difference of {inspection.summary[0].totals.differenceSompi} sompi is unverified.
        </p>}
        {inspection.summary.some(plan=>plan.fallbackAtRisk)&&<p role="note">
          This file declares a fallback lock time without input minimum times. The Kaspa 2.3.0 PSKT builder can use zero instead. Verify the final lock time before signing elsewhere.
        </p>}
        {inspection.envelope ? <details>
          <summary>Change file wrapper</summary>
          <p>Copies the inner JSON without rebuilding the transaction. Check lock time, input budgets and covenant bindings in the receiving tool. All original fields, including any witnesses, travel with the file.</p>
          <div className="sp-line">
            {inspection.envelope.file&&<button onClick={()=>download(inspection.envelope.file,'transaction.'+inspection.envelope.extension)}>
              {inspection.extension==='pskt'?'Wrap in PSKB':'Extract PSKT JSON'}
            </button>}
            {inspection.envelope.alternative&&<button onClick={()=>download(inspection.envelope.alternative,'transaction.pskt')}>
              {inspection.envelope.alternativeLabel}
            </button>}
          </div>
        </details>:<p role="status">{inspection.summary.length>1?
          `This bundle contains ${inspection.summary.length} transactions. Keep the bundle together.`:
          (inspection.summary[0].issues[0]||'Only a single complete PSKT v2 record for a version 1 transaction can change wrappers within the file size limit.')}
          {' '}Keep the original file or ask for a complete Co-sign file.
        </p>}
        <span>File SHA-256</span><code>{inspection.sha256}</code>
        <p>Inputs and outputs follow file order. Input numbering starts at zero. Payloads, redeem scripts and final scripts are shown by byte count and SHA-256 only.</p>
        <pre tabIndex={0} aria-label="Reported transaction fields">{json(inspection.summary)}</pre>
      </section>:
      <>
        <div className="sp-line sp-choices">
          <button disabled={busy} aria-pressed={!advanced} onClick={()=>{mode(false);warn('');}}>Find an output</button>
          <button disabled={busy} aria-pressed={advanced} onClick={()=>{mode(true);warn('');}}>Ordered plan</button>
          <label className="sp-file">Import file<input type="file" accept={sourceAccept+',.pskt,.pskb,application/json'} onChange={e=>{open(e.target.files?.[0]);e.target.value='';}}/></label>
        </div>
        {advanced?<section className="sp-panel">
          <label>Native v1 transaction plan or Co-sign file<textarea spellCheck={false} autoComplete="off" rows={14} placeholder="Paste an ordered JSON plan" value={raw} onChange={e=>write(e.target.value)}/></label>
          <p>Include every output and any change. Enter only public witness data. Keep private keys, recovery phrases and private preimages offline.</p>
          <p>Use input_order to place fee inputs among contracts. Reference the final input positions in output bindings.</p>
          <div className="sp-line"><a href="https://github.com/CovexStudio/Covex/blob/main/docs/spend.md" target="_blank" rel="noreferrer">Plan format</a>
            <button disabled={!raw.trim()||busy} onClick={()=>action(()=>{textPlan(raw);download(raw,'covex-plan.json');})}>Save original JSON</button>
            <button disabled={busy} className="sp-primary" onClick={()=>action(()=>prepare(textPlan(raw)))}>Review transaction</button></div>
        </section>:source?<section className="sp-panel">
          <h2>{source.language==='argent'?'Argent':'SilverScript'} source</h2>
          <pre>{source.source}</pre>
          {source.language==='argent'&&<label>Actor<input autoComplete="off" disabled={busy} value={actor} onChange={e=>setActor(e.target.value)}/></label>}
          <label>Public constructor arguments in JSON<textarea disabled={busy} autoComplete="off" rows={3} value={args} onChange={e=>setArgs(e.target.value)} /></label>
          <p>Compiling sends this source and its public arguments to Covex. Check the resulting redeem against the original output before spending.</p>
          <div className="sp-line"><button onClick={reset}>Cancel</button>
            <button disabled={busy} className="sp-primary" onClick={compile}>{busy?'Compiling':'Compile public source'}</button></div>
        </section>:
        <div className="sp-layout">
          <section className="sp-panel">
            {owned.length>0&&<label>Wallet projects<select value="" onChange={e=>{
              const c=owned[+e.target.value];if(!c||!e.target.value)return;
              reset();ref(point(c));script(c.artifact?.script_hex||'');
            }}><option value="">Choose a funded output</option>{owned.map((c,i)=><option value={i} key={point(c)}>{c.project_name||c.contract||point(c)}</option>)}</select></label>}
            <label>Public reference<input autoComplete="off" value={reference} aria-describedby="sp-reference-help" placeholder="txid:index" onChange={e=>{reset();ref(e.target.value);}}/></label>
            <label>Redeem script in hex<textarea autoComplete="off" spellCheck={false} value={redeem} rows={3} onChange={e=>{reset();script(e.target.value);}}/></label>
            <p id="sp-reference-help">Use a covenant ID, txid:index, script address or redeem script. An outpoint alone may need a public index lookup. Import a public source, assembly, hex, binary or recovery file to inspect it here.</p>
            <button disabled={busy} className="sp-primary" onClick={find}>{busy?'Checking node':'Find unspent outputs'}</button>
            {redeem&&<details><summary>Inspect script locally</summary><pre>{displayBytes(redeem.trim())}</pre></details>}
            {record&&<details><summary>Imported public metadata (unverified)</summary><pre>{json(record)}</pre></details>}
            {coins.length>1&&<label>Matching outputs<select value={coin?point(coin):''} onChange={e=>{const c=coins.find(c=>point(c)===e.target.value);if(c)choose(c);else select(null);}}>
              <option value="">Choose output</option>{coins.map(c=><option key={point(c)} value={point(c)}>{kas(c.sompi)} from {point(c)}</option>)}</select></label>}
            {coin&&<>
              <h2>{kas(coin.sompi)}</h2><p>Mainnet<br/>Unspent at lookup, DAA {coin.daa}</p>
              <code>{point(coin)}</code><code>{coin.address}</code>
              <p>{coin.covenant_id?'Covenant ID':'No covenant binding'}</p>{coin.covenant_id&&<code>{coin.covenant_id}</code>}
              <details><summary>Script hash and instructions</summary><code>{coin.script.slice(4,-2)}</code>
                {coin.redeem&&<><code>{coin.redeem}</code><pre>{displayBytes(coin.redeem)}</pre></>}</details>
              {coin.redeem&&<button onClick={()=>action(exportPublic)}>Save public record</button>}
            </>}
          </section>
          <section className="sp-panel">
            {coin?.redeem&&!coin.coinbase ? <>
              <Composer coin={coin} form={form} set={set}/>
              <div className="sp-line">
                <button onClick={()=>action(()=>{write(json(guidedPlan(coin,form)));mode(true);})}>Edit as plan</button>
                <button className="sp-primary" onClick={()=>action(()=>prepare(guidedPlan(coin,form)))}>Review transaction</button>
              </div></>:<>
              <h2>{coin?'Spending requirements':'Transaction'}</h2>
              <p>{coin?.coinbase?'This builder needs a non-coinbase input.':coin?'Supply the original redeem script. A script hash cannot reveal the branch, required keys or witness.':'Select a verified output to set the destination, fee and unlocking arguments.'}</p>
              <Link to="/cosign">Resume a signed or partial spend</Link>
            </>}
          </section>
        </div>}
        {error&&<p role="alert">{error}</p>}
      </>}
  </main>;
}
