// Build unsigned Co-sign files only. The existing Co-sign verifier, wallet
// review and final node check retain sole responsibility for each approval.
import {hexToBytes} from '@noble/hashes/utils';
import {projectContext} from './logicSpend.js';
import {importProject,exportProject,push} from './logicProject.js';
import {sigopsUpperBound,computeBudgetP2sh,tightCallFee} from './claim/claimCall.js';
import {encodeKaspaAddress,schnorrXonlyHexFromAddress} from './multiparty/kaspaAddress.js';
import {cleanPlan,walletRequest,MIN_CHANGE_SOMPI} from './platform/txSign.js';
import {buildPartial,readPartial} from './platform/partialSpend.js';
import {inspectCosign} from './platform/cosignReview.js';
import {inspectPartialStructure} from './partialRecovery.js';
import {invalidatedCoin,pendingCoin} from './redeemer/coinStatus.js';
import {requestJson} from './submitCovenantSpend.js';
import {FUNDING_INPUT_COMPUTE_BUDGET} from './gamePlay.js';

export const MAX_PROJECTS=4;
export const MAX_RECIPIENTS=4;
const maximum=2100000000000000000n;
const check=(ok,message)=>{if(!ok)throw new Error(message);};
const id=h=>typeof h==='string'&&/^[0-9a-f]{64}$/.test(h);
const positive=s=>typeof s==='string'&&/^[1-9]\d{0,18}$/.test(s)&&BigInt(s)<=maximum;
export const batchPoint=c=>c.txid+':'+c.index;
const p2pk=key=>'20'+key+'ac';
const distinct=keys=>new Set(keys).size===keys.length;

function account(address,role){
  const key=schnorrXonlyHexFromAddress(address);
  check(key&&/^kaspa:[0-9a-z]+$/.test(address),'Choose a valid Kaspa public-key address for the '+role+'.');
  return key;
}

export function readBatchProject(text,network){
  check(typeof text==='string'&&text.length<160000,'Select a public Studio project under 160 KB.');
  let project;
  try {project=importProject(text,network);}
  catch {throw new Error('Choose an unmodified public Studio project on the active network.');}
  const {program,address,keys}=projectContext(project,network);
  check(!project.witness.length&&distinct(Object.values(keys)),
    'Use a typed project with distinct public keys and no raw witness fields.');
  const ops=sigopsUpperBound(hexToBytes(program.redeem));
  check(ops&&ops<=15n,'Each project needs one to fifteen possible signature checks.');
  return {project,program,address,keys};
}

const signedRules=['approve','quorum','time','delay'];
const oneOutputRules=['pay','amount','minOutput','maxOutput'];
export function batchBranches(project,mode='wallet'){
  return project.paths.map(path=>{
    if(!path.rules.some(r=>r.type==='approve'||r.type==='quorum'))return 'A signer is required.';
    if(path.rules.some(r=>![...signedRules,...oneOutputRules].includes(r.type)))
      return 'Fee caps, secrets and successor locks need separate review.';
    if(mode!=='deduct'&&path.rules.some(r=>oneOutputRules.includes(r.type)))
      return 'This path requires exactly one output. Choose “Deduct from projects” for separate review without wallet change.';
    return '';
  });
}

// pay checks the serialized P2PK script at output zero. Do not derive a
// destination from an actor label, hidden text input or previous selection.
export function requiredBatchRecipient(paths){
  const locks=new Set(paths.map(p=>p.dest).filter(Boolean));
  if(!locks.size)return '';
  check(locks.size===1,'The selected paths require different recipients. Spend these outputs separately.');
  const [lock]=locks;
  check(/^20[0-9a-f]{64}ac$/.test(lock),'Only a public-key payment is supported here.');
  return encodeKaspaAddress(hexToBytes(lock.slice(2,-2)));
}

function setup({network,projects,sponsor,mode='wallet'}){
  check(['wallet','split','deduct'].includes(mode),'Choose how to pay the recipients and cover the fee.');
  check(network==='mainnet'&&Array.isArray(projects)&&projects.length>=(mode==='split'?1:2)&&projects.length<=MAX_PROJECTS,
    'Select two to four Studio inputs on the supported network. A split can use one input.');
  const feeKey=account(sponsor,mode==='deduct'?'connected participant':'fee payer');
  const resolved=projects.map(p=>readBatchProject(exportProject(p),network));
  const targets=new Map(resolved.map(({address,program})=>[address,program.lock]));
  if(mode!=='deduct')targets.set(sponsor,p2pk(feeKey));
  return {resolved,targets,feeKey};
}

// Never substitute a rounded amount, missing score, ambiguous duplicate or
// pending outpoint. Re-read all selected coins when exporting the file.
function confirmed(rows,address,script){
  check(Array.isArray(rows),'The node could not verify the selected coins.');
  const seen=new Set(),coins=[];
  for(const row of rows){
    const c=row?.utxoEntry,o=row?.outpoint;
    if(!id(o?.transactionId)||!Number.isInteger(o.index)||o.index<0||o.index>65535)continue;
    const point=o.transactionId+':'+o.index;
    check(!seen.has(point),'Duplicate outpoint in the node response. Refresh before continuing.');
    seen.add(point);
    if(row.address!==address||!c||[row,c].some(x=>invalidatedCoin(x)||pendingCoin(x))||
      c.scriptPublicKey?.version!==0||c.scriptPublicKey.scriptPublicKey!==script||
      c.covenantId!=null||c.covenant_id!=null||c.isCoinbase!==false||
      !positive(c.amount)||!positive(c.blockDaaScore)||BigInt(c.blockDaaScore)>BigInt(Number.MAX_SAFE_INTEGER))continue;
    coins.push({txid:o.transactionId,index:o.index,amountSompi:c.amount,daa:c.blockDaaScore,
      version:0,scriptHex:script,isCoinbase:false,covenantId:null});
  }
  return coins;
}

export async function findBatchCoins(config,{signal,fetchImpl}={}){
  const {targets}=setup(config);
  const rows=new Map();
  const deadline=Date.now()+18000;
  for(const [address,script] of targets){
    signal?.throwIfAborted();
    const remaining=deadline-Date.now();
    check(remaining>0,'Checking the coins timed out. Try again.');
    const reply=await requestJson('/address/'+encodeURIComponent(address)+'/utxos',
      {headers:{accept:'application/json'},cache:'no-store',credentials:'omit'},
      {signal,fetchImpl,timeoutMs:remaining});
    check(reply.ok,reply.status===429?'The node is busy. Wait before refreshing.':'The node could not verify the selected coins.');
    rows.set(address,confirmed(reply.body,address,script));
  }
  signal?.throwIfAborted();
  check(Date.now()<deadline,'Checking the coins timed out. Try again.');
  return rows;
}

function selected(records,address,point,script,seen){
  const coin=records.get(address)?.find(c=>batchPoint(c)===point);
  check(coin&&coin.scriptHex===script&&coin.version===0&&coin.isCoinbase===false&&coin.covenantId===null&&
    positive(coin.amountSompi)&&positive(coin.daa)&&id(coin.txid)&&Number.isInteger(coin.index)&&coin.index>=0&&coin.index<=65535,
    'A selected coin is missing or changed. Refresh and select again.');
  check(!seen.has(point),'Choose a different outpoint for each input.');
  seen.add(point);
  return coin;
}

function contractLeg(ctx,choice,records,seen,mode){
  const {project,program,keys,address}=ctx;
  const branch=choice.branch;
  const path=program.paths[branch];
  check(Number.isInteger(branch)&&path,'Select a path for every project input.');
  const unsupported=batchBranches(project,mode)[branch];
  check(!unsupported,unsupported);
  const coin=selected(records,address,choice.point,program.lock,seen);
  check(Array.isArray(choice.groups)&&choice.groups.length===path.stack.length,'Review each signature group.');
  const slots=[];
  let script='';
  // The compiler stores stack entries in push order. An m-of-n CHECKMULTISIG
  // consumes exactly m signatures, in the order of the embedded public keys.
  // Empty pseudo-signatures for unselected keys would change the stack.
  for(const [i,slot] of path.stack.entries()){
    const candidates=[slot.who].flat(),chosen=choice.groups[i];
    check(Array.isArray(chosen)&&distinct(chosen)&&chosen.length===(slot.required||1)&&
      chosen.every(k=>candidates.includes(k)),'Choose exactly the required participants for every signature group.');
    for(const who of candidates.filter(k=>chosen.includes(k))){
      slots.push({signer:keys[who],param:'path '+(branch+1)+' · '+who,witness_offset:script.length/2+1});
      script+='41'+'00'.repeat(65);
    }
  }
  check(slots.length&&distinct(slots.map(s=>s.signer)),'Each participant can sign only once on a given input. Select different keys or spend separately.');
  // The portable Co-sign verifier uses data pushes for selector arguments.
  // Stack data remains [01] or empty. Preserve the redeem bytes verbatim.
  for(const selector of path.controls){
    check(selector===''||selector==='01','Unsupported branch selector.');
    script+=selector?'0101':'00';
  }
  script+=push(hexToBytes(program.redeem));
  check(script.length<=3300,'This script exceeds the 1,650-byte witness limit. Spend separately.');
  const input={previous_outpoint:{transaction_id:coin.txid,index:coin.index},redeem_hex:program.redeem,
    sequence:path.sequence,value_sompi:coin.amountSompi,daa_score:coin.daa,signature_script_hex:script,
    compute_budget:computeBudgetP2sh(hexToBytes(script)),sig_slots:slots};
  return {coin,input,path,lock:path.lock};
}

function distribute({mode,recipient,allocations},legs,total){
  if(mode==='split'){
    check(!recipient&&Array.isArray(allocations)&&allocations.length>=2&&allocations.length<=MAX_RECIPIENTS,
      'Enter two to four distinct recipients and their exact amounts.');
    const outputs=allocations.map(({address,amountSompi},i)=>{
      const key=account(address,'recipient '+(i+1));
      check(positive(amountSompi)&&BigInt(amountSompi)>=MIN_CHANGE_SOMPI,
        'Enter at least 0.05 KAS per recipient with at most eight decimal places.');
      return {address,key,value:BigInt(amountSompi)};
    });
    check(distinct(outputs.map(o=>o.key)),'Combine payments to the same recipient before reviewing.');
    check(outputs.reduce((n,o)=>n+o.value,0n)===total,'The split must allocate the full project value exactly.');
    return outputs;
  }
  check(allocations==null,'Remove the split amounts before preparing a single payment.');
  const required=requiredBatchRecipient(legs.map(l=>l.path));
  check(!required||required===recipient,'The recipient differs from a required project payment.');
  return [{address:recipient,key:account(recipient,'recipient'),value:total}];
}

// Restricted scripts inspect the one actual output. They cannot accept
// sponsor change. Only deduct the modeled fee, never sweep a remainder or
// silently reduce a payment to fit a ceiling.
function deductFee(legs,total,target,feeKey){
  check(legs.some(l=>l.input.sig_slots.some(s=>s.signer===feeKey)),
    'Select the connected participant as a required signer on at least one path.');
  const value=total-target;
  check(value>0n,'The selected projects cannot cover the fee.');
  for(const [i,{path}] of legs.entries()){
    check((!path.value||value===BigInt(path.value))&&value>=BigInt(path.minOutput)&&
      (!path.maxOutput||value<=BigInt(path.maxOutput)),
      'Input '+(i+1)+' does not permit the combined payment of '+value+' sompi after the '+target+' sompi fee. Review the amount rules or spend separately.');
  }
  return value;
}

export function planProjectBatch(config,records,now=Date.now()){
  const {sponsor,recipient,choices,feePoint,mode='wallet'}=config;
  const {resolved,feeKey}=setup(config);
  check(Array.isArray(choices)&&choices.length===resolved.length,'Select every project input.');
  const seen=new Set();
  const legs=resolved.map((ctx,i)=>contractLeg(ctx,choices[i],records,seen,mode));
  const deduct=mode==='deduct';
  check(!deduct||!feePoint,'Remove the wallet fee coin to deduct the fee from the projects.');
  const feeCoin=deduct?null:selected(records,sponsor,feePoint,p2pk(feeKey),seen);
  const total=legs.reduce((n,leg)=>n+BigInt(leg.coin.amountSompi),0n);
  const available=feeCoin?BigInt(feeCoin.amountSompi):0n;
  check(total+available<=maximum,'The combined input value exceeds the supported limit.');
  const lock=legs.reduce((n,leg)=>BigInt(leg.lock)>n?BigInt(leg.lock):n,0n);
  const recipients=distribute(config,legs,total);
  const makePlan=()=>cleanPlan({entry:'Studio withdrawals',inputs:legs.map(l=>l.input),lock_time:String(lock),
    outputs:recipients.map(o=>({script_public_key_hex:p2pk(o.key),value_sompi:String(o.value)}))},feeKey,{cosign:true});
  // Output values are fixed-width. Remeasure the final shape after deduction.
  const feeShape=deduct?{}:{walletInputs:1,changeOutputs:1,walletBudget:FUNDING_INPUT_COMPUTE_BUDGET};
  const fee=tightCallFee(makePlan(),feeShape);
  if(deduct)recipients[0].value=deductFee(legs,total,fee,feeKey);
  const plan=makePlan();
  const payment=deduct?total-fee:total;
  const change=deduct?0n:available-fee;
  check(fee===tightCallFee(plan,feeShape)&&fee>0n&&fee<=5000000n&&fee*10n<=payment,
    'The fee exceeds 0.05 KAS or 10% of the payment. Use fewer inputs or larger outputs.');
  if(feeCoin)check(change>=MIN_CHANGE_SOMPI&&fee*10n<=available,'Choose a larger fee coin. It must leave at least 0.05 KAS change and cover the fee ten times.');
  const funding={coins:feeCoin?[{txid:feeCoin.txid,index:feeCoin.index,amount:available,daa:feeCoin.daa,address:sponsor}]:[],
    fee,change,fromWallet:feeCoin?fee:0n};
  const request=walletRequest(plan,funding,feeKey);
  const description=deduct?'One payment after the fee. No wallet coins or change.':
    mode==='split'?recipients.length+' payments. Fee payer change last.':'Contract value to output 1. Fee payer change to output 2.';
  const file=buildPartial({plan,request,funding,madeBy:feeKey,walletAddress:sponsor,now,
    note:'Studio paths '+choices.map(c=>c.branch+1).join(', ')+'. '+description});
  const read=readPartial(file);
  const checked=inspectCosign(read);
  // Cross-check the offline file format too. This is a local consistency
  // check using the node rows, never evidence of a separate confirmation.
  const coins=legs.map(l=>l.coin).concat(feeCoin?[feeCoin]:[]).map(({txid,index,amountSompi,version,scriptHex,isCoinbase,covenantId})=>
    ({txid,index,amountSompi,version,scriptHex,isCoinbase,covenantId}));
  const offline=inspectPartialStructure(JSON.stringify(file),JSON.stringify({network:config.network,spendId:file.id,coins}));
  const expected=legs.flatMap(({input},index)=>input.sig_slots.map(slot=>({
    signer:slot.signer,input:index,offset:slot.witness_offset
  })));
  if(feeCoin)expected.push({signer:feeKey,input:legs.length,offset:null});
  const inputs=checked.inputs.map((input,i)=>({...input,sequence:read.u.tx.inputs[i].sequence}));
  check(read.u.tx.lockTime===String(lock)&&inputs.length===coins.length&&
    inputs.every((input,i)=>input.point===batchPoint(coins[i])&&input.sequence===(legs[i]?.input.sequence??'0'))&&
    expected.length===read.slots.length&&expected.every(({input,offset,signer},i)=>{
      const s=read.slots[i];
      return input===s.input&&offset===s.offset&&signer===s.signer;
    }),'The input order, signing slots or lock times changed during preparation.');
  const outputs=recipients.concat(feeCoin?[{address:sponsor,value:change}]:[]);
  check(checked.fee===fee&&checked.estimate>=fee&&BigInt(offline.fee)===fee&&
    checked.outputs.length===outputs.length&&offline.outputs.length===outputs.length&&
    outputs.every(({address,value},i)=>checked.outputs[i].address===address&&checked.outputs[i].value===value&&
      offline.outputs[i].address===address&&BigInt(offline.outputs[i].value)===value)&&
    BigInt(offline.inputValue)===payment+change+fee&&read.stillNeeded===read.slots.length,
    'The Co-sign payment, fee or authorization no longer matches the review.');
  return {id:file.id,now,file,inputs,slots:read.slots,fee,change,payment,recipient,sponsor,
    mode,recipients,total,
    mass:checked.mass,storage:checked.storage,lock:String(lock)};
}

export async function exportProjectBatch(config,review,consent,opts={}){
  check(id(review?.id)&&consent===review.id,'Confirm the selected inputs, destination and fee first.');
  const current=await findBatchCoins(config,opts);
  const verified=planProjectBatch(config,current,review.now);
  check(verified.id===review.id,'The proposed spend changed. Refresh the coins and review the new file.');
  return JSON.stringify(verified.file,null,2);
}
