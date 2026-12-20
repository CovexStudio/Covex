import { sigopsUpperBound } from './claim/claimCall.js';
import { hexToBytes } from '@noble/hashes/utils';
import { plannedContext,plannedTrace } from './plannedReplay.js';
import { projectContext,buildProjectSpend,assembleSpend,exactExitTarget } from './logicSpend.js';
import { buildGenesisPlan,kasToSompi,kasText,MIN_GENESIS_SOMPI } from './claim/genesisPlan.js';
import { assertStorageMass } from './storageMass.js';
import { simulationKeys } from './logicProject.js';
import { requestJson } from './submitCovenantSpend.js';

export function assessFunding(project,network){
  const {program,keys,address}=projectContext(project,network);
  for(const [i,path] of program.paths.entries()){
    if(!path.signers)throw new Error('Path '+(i+1)+' has no signature requirement. Funding is unavailable.');
    const obstacle=path.stack.some(slot=>slot.type==='preimage')?'a preimage verified only offline':
      path.dest?.startsWith('aa20')&&(!path.renew||path.dest!==program.lock)?'an external successor lock':
      path.value&&!/^20[0-9a-f]{64}ac$/.test(path.dest)?'a fixed participant for an exact payment':'';
    if(obstacle)throw new Error('Path '+(i+1)+' requires '+obstacle+'. Funding is unavailable for this project.');
  }
  if(program.paths.every(path=>path.renew))throw new Error('Add an independent signed withdrawal. Funding is unavailable for a renewal-only lock.');
  const ops=sigopsUpperBound(hexToBytes(program.redeem));
  if(!ops||ops>15n)throw new Error('Funding is unavailable above the Studio limit of 15 possible signature checks per script.');
  if(new Set(Object.values(keys)).size!==Object.keys(keys).length)throw new Error('Each participant must have a distinct key.');
  return {program,keys,address,exact:quoteExact(project,network,program,keys)};
}

// An exact payment consumes every sompi left after the one required output.
// Never quote an amount by subtracting an assumed fee from a round deposit.
// Find the smallest input covering all exact paths in this particular script,
// then run each exit through the real planner. Different witnesses may need
// different fees. A conflict must stop the entire proposal.
function quoteExact(project,network,program,keys) {
  const fixed=program.paths.flatMap((path,i)=>path.value?[i]:[]);
  if(!fixed.length)return null;
  const fixedSigners=new Set(fixed.flatMap(i=>program.paths[i].stack.flatMap(slot=>[slot.who].flat())));
  const fallback=program.paths.findIndex(path=>!path.dest&&!path.value&&!path.renew&&
    path.minOutput==='0'&&!path.maxOutput&&!path.feeCap&&path.stack.every(slot=>
      [slot.who].flat().filter(id=>!fixedSigners.has(id)).length>=(slot.required||1)));
  if(fallback<0)throw new Error('Funding is unavailable for exact payments without a separate signed withdrawal. Add a path that can choose its destination and amount using signers independent of all exact paths.');
  const input=fixed.reduce((max,i)=>{
    const target=exactExitTarget(program.paths[i],program.redeem);
    return target>max?target:max;
  },0n);
  fundingAmount(kasText(input));
  const coin={txid:'00'.repeat(32),index:0,amountSompi:String(input),scriptHex:program.lock};
  for(const [branch,path] of program.paths.entries()){
    try{
      buildProjectSpend({project,network,branch,coin,recipient:path.dest?'':Object.values(keys)[0]});
    }catch(error){
      throw new Error('Path '+(branch+1)+' cannot use the exact deposit of '+kasText(input)+' KAS. '+error.message,{cause:error});
    }
  }
  return {input:String(input),fixed,fallback,exclude:[...fixedSigners]};
}
export function checkExactDeposit(exact,sompi){
  if(exact&&String(sompi)!==exact.input)
    throw new Error('This project requires exactly '+kasText(exact.input)+' KAS including its modeled withdrawal fee. Review all payment paths.');
}

export function buildProjectFunding({project,network,coins,xonly,amount}){
  const {program,keys,exact}=assessFunding(project,network);
  const amountSompi=fundingAmount(amount);
  checkExactDeposit(exact,amountSompi);
  if(!program.paths.some(path=>path.stack.some(slot=>[slot.who].flat().some(id=>keys[id]===xonly))))
    throw new Error('The funding account must be a signer on at least one path.');
  const seen=new Set();
  for(const c of coins){
    const id=c.txid+':'+c.index;
    if(seen.has(id)||!/^[0-9a-f]{64}$/.test(c.txid)||!Number.isInteger(c.index)||c.index<0||c.index>0xffffffff||
      typeof c.amount!=='bigint'||c.amount<=0n||c.amount>2100000000000000000n)throw new Error('Invalid or duplicate funding coin.');
    seen.add(id);
  }
  const plan=buildGenesisPlan({compile:{script_hex:program.redeem,p2sh_script_hex:program.lock,contract_name:'Studio project'},
    amountSompi,coins,xonly,bind:'plain'});
  assertStorageMass(plan.tx);
  if(plan.feeSompi*10n>amountSompi||plan.feeSompi>5000000n)throw new Error('The estimated funding fee is too high for this amount.');
  // Check that every branch can be constructed at this amount. Never request a real signature here.
  const coin={txid:'00'.repeat(32),index:0,scriptHex:program.lock,amountSompi:String(amountSompi)};
  const exits=program.paths.map((path,branch)=>{
    const preview=buildProjectSpend({project,network,branch,coin,recipient:path.dest?'':xonly});
    return {...exitSummary(preview),recipient:path.dest?preview.recipient:null};
  });
  return {...plan,exits};
}
function fundingAmount(amount){
  const n=typeof amount==='string'&&amount.length<=24?kasToSompi(amount):null;
  if(!n||n>2100000000000000000n)throw new Error('Enter a positive KAS amount with at most eight decimal places.');
  if(n<MIN_GENESIS_SOMPI)throw new Error('Lock at least 0.2 KAS.');
  return n;
}
function exitSummary(plan){
  return {branch:plan.branch,fee:plan.fee,value:plan.tx.outputs[0].value,budget:plan.tx.inputs[0].computeBudget,
    renewalExit:plan.renewalExit};
}
// The displayed funding amounts must agree with the exact serialized
// wallet request. This is separate from verifying each withdrawal quote.
function sameFundingReview(funding){
  const {tx,txJsonString,amountSompi,feeSompi,changeSompi,p2shHex,coins}=funding;
  if(!tx?.outputs?.length||!tx.inputs?.length||!Array.isArray(coins))return false;
  const [first,change]=tx.outputs;
  const owner=tx.inputs[0].utxo?.scriptPublicKey;
  return /^000020[0-9a-f]{64}ac$/.test(owner)&&JSON.stringify(tx)===txJsonString&&tx.version===1&&tx.payload===''&&
    first?.value===String(amountSompi)&&first.scriptPublicKey==='0000'+p2shHex&&
    tx.outputs.length===(changeSompi===0n?1:2)&&tx.outputs.every(o=>!o.covenant)&&
    (!change||(change.value===String(changeSompi)&&change.scriptPublicKey===owner))&&
    tx.inputs.length===coins.length&&tx.inputs.every((i,n)=>i.transactionId===coins[n].txid&&
      i.index===coins[n].index&&i.utxo.scriptPublicKey===owner&&i.utxo.amount===String(coins[n].amount))&&
    feeSompi>0n&&feeSompi<=5000000n&&feeSompi*10n<=amountSompi&&
    coins.reduce((sum,c)=>sum+c.amount,0n)===amountSompi+feeSompi+changeSompi;
}
export function verifyRehearsal(funding,receipts){
  const summaries=funding.exits.map(({branch,fee,value,budget,renewalExit})=>({branch,fee,value,budget,renewalExit}));
  if(!summaries.length||!sameFundingReview(funding)||receipts?.lock!==funding.p2shHex||receipts?.input!==String(funding.amountSompi)||
    JSON.stringify(summaries)!==JSON.stringify(receipts?.exits))
    throw new Error('The review differs from the tested exits. Funding stopped. Check all paths again.');
  return funding;
}
// A disposable key per participant, in the same slots. No real outpoints,
// addresses, secrets, wallet signatures or user-provided transaction blobs.
export async function rehearseFunding(project,network,amount,opts={}){
  const {program,exact}=assessFunding(project,network);
  const input=String(fundingAmount(amount));
  checkExactDeposit(exact,input);
  const fixture=simulationKeys();
  const sample={...project,actors:project.actors.map(a=>({...a,publicKey:fixture.pub[a.id]}))};
  const trial=projectContext(sample,network).program;
  const receipts=[],checked=new Map();
  async function check(branch,amountSompi){
    const id=branch+':'+amountSompi;
    if(checked.has(id))return checked.get(id);
    opts.signal?.throwIfAborted();
    const coin={txid:'00'.repeat(32),index:0,amountSompi,scriptHex:trial.lock};
    const plan=buildProjectSpend({project:sample,network,branch,coin,recipient:trial.paths[branch].dest?'':fixture.pub.a});
    // Exercise the alternate withdrawal without any exact-branch key.
    const available=branch===exact?.fallback?plan.signers.filter(s=>!exact.exclude.includes(s.id)):plan.signers;
    const sigs=Object.fromEntries(available.map(s=>[s.id,fixture.sign(s.id,plan.digest)]));
    const witness=assembleSpend(plan,sigs).transaction.inputs[0].signatureScript;
    const prev=plan.tx.inputs[0],next=plan.tx.outputs[0];
    const request={context:plannedContext,amount:prev.utxo.amount,sequence:prev.sequence,lock:plan.tx.lockTime,
      value:next.value,output:next.scriptPublicKey.slice(4),budget:prev.computeBudget,redeem:plan.redeem,witness};
    const {ok,body:data,status}=await requestJson('/script/scenario',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(request),cache:'no-store',credentials:'omit'},opts);
    if(!ok||data?.broadcast!==false||data.context!==plannedContext||data.result!=='accepted'||data.missing!=='rejected'||
      data.trace!==plannedTrace(request)||data.missing_trace!==plannedTrace(request,true)){
      const message=status===429||data?.reason==='busy'?'The engine is busy. Wait before retrying.':
        data?.reason==='timeout'?'The engine timed out. Try again.':
        'The version 1 engine did not confirm both the complete spend and its missing-signature check.';
      throw new Error(message);
    }
    const result=exitSummary(plan);
    checked.set(id,result);
    if(plan.renewalExit)await check(plan.renewalExit.branch,next.value);
    return result;
  }
  for(const branch of program.paths.keys()){
    try{receipts.push(await check(branch,input));}
    catch(e){
      if(opts.signal?.aborted)throw e;
      throw new Error('Funding stopped on path '+(branch+1)+'. '+e.message,{cause:e});
    }
  }
  return {lock:program.lock,input,exits:receipts};
}
