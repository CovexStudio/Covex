// Single unbound P2SH project output, Kaspa transaction v1. All amounts in sompi.
// Pure computation. Keep arguments to assembleSpend out of saved projects and logs.
import { schnorr } from '@noble/curves/secp256k1';
import { hexToBytes as bytes, bytesToHex as hex } from '@noble/hashes/utils';
import { blake2b } from '@noble/hashes/blake2b';
import { compileProject, push } from './logicProject.js';
import { memberInputToXonly, encodeKaspaAddress } from './multiparty/kaspaAddress.js';
import { p2shAddressOf } from './claim/claimModel.js';
import { callFeeMass, tightCallFee, computeBudgetP2sh } from './claim/claimCall.js';
import { previewSignPskt } from '../wallet/ext/signPskt.js';
import { storageMass, MAX_STORAGE_MASS } from './storageMass.js';

const requireThat=(ok,message)=>{if(!ok)throw new Error(message);};
const is32=s=>typeof s==='string' && /^[a-f0-9]{64}$/i.test(s);
const positive=s=>typeof s==='string' && /^[1-9][0-9]{0,18}$/.test(s) && BigInt(s)<=2100000000000000000n;
const amountMaxFee=5000000n;
const zero='00'.repeat(20);
const asKey=(key,net)=>memberInputToXonly(key,net);
const signerIds=slot=>slot.type==='signature'?[slot.who]:slot.type==='threshold'?slot.who:[];
const p2pk=key=>'20'+key+'ac';
const addressOf=dest=>dest.startsWith('aa20')?p2shAddressOf(dest.slice(4,68)):encodeKaspaAddress(bytes(dest.slice(2,66)));
const freeze=x=>{
  if(x && typeof x==='object'){for(const v of Object.values(x))freeze(v);Object.freeze(x);}
  return x;
};
export function projectContext(project,network){
  requireThat(network==='mainnet','Select the supported Kaspa network before continuing.');
  const program=compileProject(project,network);
  requireThat(!program.opaque,'Raw script inspection cannot infer a safe signing policy.');
  const keys=Object.fromEntries(project.actors.filter(a=>a.publicKey).map(a=>[a.id,asKey(a.publicKey,network)]));
  return {program,keys,address:p2shAddressOf(program.lock.slice(4,68))};
}
function preimageItem(value,hash){
  requireThat(typeof value==='string' && /^(?:[0-9a-f]{2}){0,520}$/i.test(value),'Provide the matching preimage offline as up to 520 bytes of hex.');
  const data=bytes(value);
  requireThat(hex(blake2b(data,{dkLen:32}))===hash,'Preimage does not match the selected commitment.');
  return push(data);
}
function witness(path,redeem,preimages,getSignatures){
  return path.stack.map(slot=>slot.type==='preimage'?preimageItem(preimages[slot.hash],slot.hash):getSignatures(slot))
    .join('')+path.controls.map(x=>push(bytes(x))).join('')+push(bytes(redeem));
}
export function buildProjectSpend({project,network,branch,coin,recipient,preimages={}}){
  const {program,keys,address}=projectContext(project,network);
  requireThat(Number.isInteger(branch)&&program.paths[branch],'Choose an existing spending path.');
  const path=program.paths[branch];
  requireThat(!coin?.reorged&&!coin?.covenantId&&!coin?.covenant_id&&!coin?.isCoinbase&&(coin?.version??0)===0 &&
    (coin?.scriptHex===program.lock||coin?.scriptHex==='0000'+program.lock),'The previous output must be an unbound version 0 lock matching this project.');
  requireThat(is32(coin.txid) && Number.isInteger(coin.index) && coin.index>=0 && coin.index<=0xffffffff && positive(coin.amountSompi),
    'Check the previous transaction ID, output index and exact amount in sompi.');
  const participants=[...new Set(path.stack.flatMap(signerIds))];
  const signers=participants.map(id=>({id,key:keys[id],name:project.actors.find(x=>x.id===id).name}));
  const dest=path.dest||p2pk(asKey(recipient,network));
  requireThat(!path.dest||!recipient||recipient===addressOf(dest),'The selected path fixes the recipient. Remove the override.');
  const sample=witness(path,program.redeem,preimages,slot=>('41'+'00'.repeat(64)+'01').repeat(slot.required||1));
  requireThat(sample.length<=3300,'This witness exceeds the studio limit of 1,650 bytes. Use independent review.');
  const computeBudget=computeBudgetP2sh(bytes(sample));
  const shape={inputs:[{signature_script_hex:sample,compute_budget:computeBudget}],outputs:[{script_public_key_hex:dest}],payload_hex:''};
  const mass=callFeeMass(shape);
  const target=tightCallFee(shape);
  const input=BigInt(coin.amountSompi), value=path.value?BigInt(path.value):input-target;
  const fee=input-value;
  requireThat(value>0n && fee>=target,'The input cannot cover the output and estimated fee of '+target+' sompi.');
  requireThat(fee<=amountMaxFee && fee<=target+1000n && fee*10n<=input,
    'Refusing a disproportionate fee. Check the exact output amount and available funds.');
  const storage=storageMass([{value:input,scriptHex:program.lock}],[{value,scriptHex:dest}]);
  requireThat(storage<=MAX_STORAGE_MASS && mass.mass<=100000n,'The transaction exceeds the studio mass limit.');
  const tx={version:1,inputs:[{transactionId:coin.txid.toLowerCase(),index:coin.index,sequence:path.sequence,
    sigOpCount:0,computeBudget,signatureScript:'',utxo:{amount:String(input),scriptPublicKey:'0000'+program.lock,
      isCoinbase:false,covenantId:null,address}}],outputs:[{value:String(value),scriptPublicKey:'0000'+dest}],
    lockTime:path.lock,gas:'0',subnetworkId:zero,payload:''};
  const signInputs=[{index:0,p2sh:true,sighashType:1}];
  const txJsonString=JSON.stringify(tx);
  const {digests}=previewSignPskt({txJsonString,options:{signInputs}});
  return freeze({network,branch,address,recipient:addressOf(dest),redeem:program.redeem,path,signers,
    tx,txJsonString,signInputs,digest:digests[0].sighashHex,fee:String(fee),size:String(mass.size),
    compute:String(mass.compute),storage,witnessBytes:sample.length/2});
}
export function checkSignature(plan,id,sig){
  const signer=plan.signers.find(s=>s.id===id);
  requireThat(signer && typeof sig==='string' && /^[0-9a-f]{128}(01)?$/i.test(sig) &&
    schnorr.verify(sig.slice(0,128),plan.digest,signer.key),'Invalid signature for this transaction and participant.');
  return sig.slice(0,128).toLowerCase()+'01';
}
export function assembleSpend(plan,signatures={},preimages={}){
  const {path,redeem,tx}=plan;
  const valid=new Map(Object.entries(signatures).map(([id,sig])=>[id,checkSignature(plan,id,sig)]));
  const script=witness(path,redeem,preimages,slot=>{
    const ids=signerIds(slot).filter(id=>valid.has(id)).slice(0,slot.required||1);
    requireThat(ids.length===(slot.required||1),'Collect the required approvals for this path.');
    return ids.map(id=>push(bytes(valid.get(id)))).join('');
  });
  const input=tx.inputs[0],output=tx.outputs[0];
  requireThat(script.length===plan.witnessBytes*2 && computeBudgetP2sh(bytes(script))===input.computeBudget,
    'The final witness changed the fee or compute budget. Prepare a new request.');
  return {network:plan.network,check_only:true,source_addresses:[plan.address],transaction:{
    version:1,inputs:[{previousOutpoint:{transactionId:input.transactionId,index:input.index},signatureScript:script,
      sequence:Number(input.sequence),sigOpCount:0,computeBudget:input.computeBudget}],
    outputs:[{amount:output.value,scriptPublicKey:{version:0,scriptPublicKey:output.scriptPublicKey.slice(4)}}],
    lockTime:Number(tx.lockTime),subnetworkId:zero,payload:''}};
}
