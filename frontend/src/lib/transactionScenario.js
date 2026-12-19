import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';
import { apiUrl } from './apiBase.js';
import { compileProject, push, sampleWitness } from './logicProject.js';
import { p2shLockHex } from './kaspaScript.js';
import { previewSignPskt } from '../wallet/ext/signPskt.js';

export const TX_CONTEXT='p2sh-v0-transaction';
export const TX_LIMIT=8;
const ZERO='00'.repeat(32);
const BUDGET=100000000000n;
const UINT=18446744073709551615n;
const guard=(ok,message)=>{if(!ok)throw new Error(message);};
const digits=n=>typeof n==='string' && /^(0|[1-9]\d{0,19})$/.test(n) && BigInt(n)<=UINT;
const positive=n=>digits(n)&&BigInt(n)>0n&&BigInt(n)<=BUDGET;
const hex=(text,limit)=>typeof text==='string'&&text.length<=limit*2&&/^(?:[0-9a-f]{2})+$/i.test(text);
const keyScript=(fixture,id)=>'20'+fixture.pub[id]+'ac';
const hashLock=redeem=>p2shLockHex(hexToBytes(redeem));
const total=(list,field)=>list.reduce((sum,r)=>sum+BigInt(r[field]),0n);
const receiptId=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);

export function sampleInput(view,kind,index=0) {
  const path=kind==='project'?view.paths[index]:null;
  return {kind,index,amount:'100000000',sequence:path?.sequence||'0',daa:'1',
    variant:'match',sigops:'1',redeem:'',witness:''};
}

export function sampleTransaction(view,index=0,amount='100000000') {
  const input={...sampleInput(view,'project',index),amount};
  const path=view.paths[index];
  const value=path?.value || (BigInt(amount)>1000000n ? String(BigInt(amount)-1000000n):amount);
  return {lock:path?.lock||'0',inputs:[input],outputs:[{target:path?.dest?'required':'project',value,output:''}]};
}

export function balances(draft) {
  if(!draft.inputs.every(i=>positive(i.amount))||!draft.outputs.every(o=>positive(o.value)))return null;
  const inputs=total(draft.inputs,'amount'), outputs=total(draft.outputs,'value');
  return {inputs,outputs,fee:inputs-outputs};
}

function parseItems(source) {
  if(!source.trim())return [];
  const items=source.trim().split(/\s+/).map(item=>item==='-'?'':item);
  guard(items.length<=64&&items.every(item=>item===''||hex(item,2048)),
    'Use up to 64 hex witness items of at most 2,048 bytes each. A dash means empty.');
  return items;
}

export function needsConsent(view,draft) {
  return view.opaque || draft.inputs.some(i=>i.kind==='custom') || draft.outputs.some(o=>o.target==='custom');
}

// Describe only a local, invented transaction. No outpoints, wallet keys,
// or prebuilt signing requests can enter through editable form fields.
export function describeTransaction(ctx,draft,parent) {
  const {project,network,fixture,view}=ctx;
  guard(!project.actors.some(actor=>actor.publicKey),'Clear participant keys in a sample copy to run an isolated simulation.');
  guard(compileProject(project,network,fixture.pub).redeem===view.redeem,'The project changed. Reopen Test.');
  guard(digits(draft.lock),'Lock time must be an unsigned 64-bit integer.');
  guard([draft.inputs,draft.outputs].every(list=>list.length>=1&&list.length<=TX_LIMIT),
    'Use one to eight inputs and one to eight outputs.');
  const amounts=balances(draft);
  guard(amounts&&amounts.inputs<=BUDGET,'Use positive, whole sompi. Total inputs cannot exceed 1,000 KAS.');
  guard(amounts.fee>=0n,'Outputs exceed the sample inputs. Reduce an output or increase the input amount.');
  guard(draft.inputs[0].kind==='project','The first input must use the active project.');
  const inputs=draft.inputs.map((i,n)=>{
    guard(digits(i.sequence)&&digits(i.daa),'Input '+(n+1)+' needs a whole sequence and DAA score.');
    guard(['project','sample','custom'].includes(i.kind),'Choose an input type.');
    const path=i.kind==='project'?view.paths[i.index]:null;
    guard(i.kind!=='project'||view.opaque||path,'Select a valid project path.');
    const sample=i.kind==='sample';
    const redeem=i.kind==='project'?view.redeem:sample?keyScript(fixture,'d'):i.redeem.trim();
    guard(hex(redeem,10000),'Enter a complete redeem script in hex on input '+(n+1)+'.');
    const sigops=path?Math.max(1,path.signers):sample?1:digits(i.sigops)?Number(i.sigops):-1;
    guard(sigops>=0&&sigops<=64,'Use a signature operation count from 0 to 64.');
    const items=path||sample?[]:parseItems(i.witness);
    return {amount:i.amount,sequence:i.sequence,daa:i.daa,redeem,sigops,items};
  });
  const required=view.paths[draft.inputs[0].index]?.dest;
  const outputs=draft.outputs.map((o,n)=>{
    const output=o.target==='project'?view.lock:o.target==='required'?required:
      o.target==='custom'?o.output.trim():Object.hasOwn(fixture.pub,o.target)?keyScript(fixture,o.target):'';
    guard(hex(output,1000),'Choose an available destination or valid hex script for output '+(n+1)+'.');
    return {value:o.value,output};
  });
  if(parent) {
    const coin=parent.transaction.outputs[parent.index];
    guard(inputs.length===1&&parent.result==='accepted'&&receiptId(parent.reference_id)&&
      coin?.value===inputs[0].amount&&coin.output===hashLock(inputs[0].redeem),
      'Use the exact amount and project lock from the accepted parent output.');
  }
  return {lock:draft.lock,inputs,outputs};
}

export function prepareTransaction(ctx,draft,parent,consent=false) {
  guard(!needsConsent(ctx.view,draft)||consent,'Confirm that all custom scripts and witnesses contain sample data only.');
  const tx=describeTransaction(ctx,draft,parent);
  const {view,fixture}=ctx;
  const transaction={
    version:0,lockTime:tx.lock,
    inputs:tx.inputs.map((i,index)=>({
      transactionId:parent?.reference_id??ZERO,index:parent?.index??index,sequence:i.sequence,sigOpCount:i.sigops,
      utxo:{amount:i.amount,scriptPublicKey:'0000'+hashLock(i.redeem)}
    })),
    outputs:tx.outputs.map(o=>({value:o.value,scriptPublicKey:'0000'+o.output}))
  };
  const signInputs=[];
  draft.inputs.forEach((i,index)=>{
    if(i.kind==='sample'||(i.kind==='project'&&!view.opaque)) signInputs.push({index,p2sh:true,sighashType:1});
  });
  if(signInputs.length) {
    const {digests}=previewSignPskt({txJsonString:JSON.stringify(transaction),options:{signInputs}});
    for(const {index,sighashHex} of digests) {
      const row=draft.inputs[index];
      tx.inputs[index].items=row.kind==='sample'?[fixture.sign('d',sighashHex)]:
        sampleWitness(view,view.paths[row.index],fixture,sighashHex,row.variant,row.roles);
    }
  }
  const body={context:TX_CONTEXT,transaction:tx};
  if(parent)body.parent={index:parent.index,transaction:parent.transaction};
  guard(JSON.stringify(body).length<=65536,'This replay exceeds 64 KiB. Reduce the script or witness sizes.');
  return body;
}

// Reconstruct the exact input-zero replay wire locally. The returned trace
// binds the verdict to this populated transaction, including all witnesses.
export function traceHash(tx,parent) {
  const bytes=[];
  const uint=(n,size)=>{let x=BigInt(n);for(let i=0;i<size;i++){bytes.push(Number(x&255n));x>>=8n;}};
  const data=hex=>{uint(hex.length/2,4);bytes.push(...hexToBytes(hex));};
  uint(0,2);uint(tx.lock,8);uint(0,4);uint(tx.inputs.length,2);
  tx.inputs.forEach((i,n)=>{
    bytes.push(...hexToBytes(parent?.reference_id??ZERO));uint(parent?.index??n,4);
    uint(i.sequence,8);uint(i.sigops,1);
    data([...i.items,i.redeem].map(h=>push(hexToBytes(h))).join(''));
    uint(i.amount,8);uint(0,2);data(hashLock(i.redeem));uint(i.daa,8);uint(0,1);
  });
  uint(tx.outputs.length,2);
  tx.outputs.forEach(o=>{uint(o.value,8);uint(0,2);data(o.output);});
  uint(0,2);
  return bytesToHex(sha256(Uint8Array.from(bytes)));
}

export function verifyTransaction(body,parent,reply) {
  const tx=body.transaction;
  const error='The reference engine did not return a matching synthetic transaction. No result is available.';
  const verdict=s=>s==='accepted'||s==='rejected';
  const input=total(tx.inputs,'amount'),output=total(tx.outputs,'value');
  guard(reply?.context===TX_CONTEXT&&reply.broadcast===false&&reply.parent_checked===!!parent&&
    receiptId(reply.reference_id)&&reply.trace===traceHash(tx,parent)&&
    verdict(reply.result)&&Array.isArray(reply.inputs)&&reply.inputs.length===tx.inputs.length&&
    reply.inputs.every((v,n)=>v?.index===n&&verdict(v.result))&&
    (reply.result==='accepted')===reply.inputs.every(v=>v.result==='accepted')&&
    reply.input_sompi===String(input)&&reply.output_sompi===String(output)&&reply.fee_sompi===String(input-output)&&
    digits(reply.relay_floor_sompi)&&['compute','normalized_transient','storage','estimated_bytes'].every(k=>digits(reply.mass?.[k])),error);
  return reply;
}

export async function replayTransaction(ctx,draft,parent,consent,{signal,fetchImpl=fetch}={}) {
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  let expired=false;
  const timer=setTimeout(()=>{expired=true;cancel();},15000);
  const stopped=new Promise((_,reject)=>controller.signal.addEventListener('abort',()=>{
    reject(new Error(expired?'The reference engine timed out. Retry the simulation.':'Simulation cancelled.'));
  },{once:true}));
  async function send() {
    if(signal?.aborted)throw new Error('Simulation cancelled.');
    const body=prepareTransaction(ctx,draft,parent,consent);
    const response=await fetchImpl(apiUrl('/script/scenario'),{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
      signal:controller.signal,cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'
    }).catch(()=>{throw new Error('The reference engine could not be reached. Retry the simulation.');});
    if(response.status===429)throw new Error('Too many simulations. Wait a moment before retrying.');
    if(response.status===400)throw new Error('The engine could not prepare these inputs. Check the witness sizes, scripts and parent output. Proof programs are unavailable.');
    if(!response.ok)throw new Error('The reference engine is unavailable. No script verdict was returned.');
    const result=verifyTransaction(body,parent,await response.json().catch(()=>null));
    return {result,transaction:body.transaction};
  }
  signal?.addEventListener('abort',cancel,{once:true});
  try {return await Promise.race([send(),stopped]);}
  finally {clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
}
