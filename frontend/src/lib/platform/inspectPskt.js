// Inspection has no route to transaction construction or authorization.
// Return public fields only. Never reconstruct the transaction from the report.
import { readSpendJson, SPEND_PACKAGE_LIMIT } from '../spendJson.js';
import { hexToBytes, p2shSpkHex, sha256Hex } from './codec.js';
import { nativeMetadataIssue, singleEnvelope } from './psktEnvelope.js';

const record=value=>value!==null && typeof value==='object' && !Array.isArray(value);
const requireShape=ok=>{if(!ok)throw Error('Unsupported or ambiguous PSKT. Keep the original file and request a full Co-sign file.');};
const whole=(value,bits=64)=>{
  if(value==null)return 'absent';
  requireShape(['number','string'].includes(typeof value) && /^(0|[1-9][0-9]{0,19})$/.test(String(value)) && BigInt(value)<(1n<<BigInt(bits)));
  return String(value);
};
const hex=(value,length)=>{
  if(value==null)return undefined;
  requireShape(typeof value==='string' && value.length%2===0 && /^[a-f0-9]*$/i.test(value) && (!length||value.length===length));
  return value;
};
const flag=value=>{
  requireShape(value==null||typeof value==='boolean');
  return value??undefined;
};
// Payloads and scripts can contain private preimages. Identify the exact bytes
// without printing them or copying arbitrary extension fields into the report.
const fingerprint=value=>value==null?undefined:{bytes:hex(value).length/2,sha256:sha256Hex(hexToBytes(value))};
function publicLock(lock,redeem,issues) {
  const scriptPublicKey=hex(lock);
  const redeemScript=fingerprint(redeem);
  // The standard string includes the two-byte version. Only compare the
  // canonical version-zero P2SH shape, never infer what another script does.
  let redeemMatchesLock;
  if(redeemScript&&/^0000aa20[0-9a-f]{64}87$/i.test(scriptPublicKey)){
    redeemMatchesLock=scriptPublicKey.toLowerCase()==='0000'+p2shSpkHex(hexToBytes(redeem));
    if(!redeemMatchesLock)issues.add('A redeem script does not match the reported P2SH lock.');
  }
  return {scriptPublicKey,redeemScript,redeemMatchesLock};
}

const normalize=key=>key.replace(/[_-]/g,'').toLowerCase();
function checkNames(obj,fields) {
  const known=new Set(fields.map(normalize));
  requireShape(record(obj) && Object.keys(obj).every(k=>fields.includes(k)||!known.has(normalize(k))));
}

function inspectPlan(plan,types) {
  checkNames(plan,['global','inputs','outputs','state','payload']);
  requireShape(!('state' in plan)&&!('payload' in plan)&&Array.isArray(plan.inputs)&&Array.isArray(plan.outputs));
  const {global,inputs,outputs}=plan;
  checkNames(global,['inputCount','outputCount','version','txVersion','fallbackLockTime','id','payload','inputsModifiable','outputsModifiable','xpubs']);
  for(const [count,list] of [[global.inputCount,inputs],[global.outputCount,outputs]]) {
    requireShape(count==null || whole(count,32)===String(list.length));
    requireShape(list.every(record));
  }
  requireShape(global.version!=null && global.txVersion!=null);
  const issues=new Set();
  const seen=new Set();
  // Only test token types on the unmodified parse. Its numeric values may
  // have been rounded. All calculations use the exact decimal text instead.
  const numbers=(obj,fields)=>{
    if(fields.some(k=>typeof obj?.[k]==='string'))issues.add('Quoted transaction integers are not native PSKT number tokens.');
  };
  numbers(types.global,['version','txVersion','inputCount','outputCount','fallbackLockTime']);
  const incoming=inputs.map((i,n)=>{
    checkNames(i,['utxoEntry','previousOutpoint','sequence','minTime','computeBudget','sigOpCount','partialSigs','sighashType','redeemScript','finalScriptSig','bip32Derivations']);
    const ref=i.previousOutpoint, u=i.utxoEntry;
    if(ref!=null)checkNames(ref,['transactionId','index']);
    if(u!=null)checkNames(u,['scriptPublicKey','amount','blockDaaScore','isCoinbase','covenantId']);
    requireShape(i.partialSigs==null||record(i.partialSigs));
    const native=types.inputs[n];
    numbers(native,['sequence','computeBudget','sigOpCount','minTime','sighashType']);
    numbers(native.previousOutpoint,['index']);
    numbers(native.utxoEntry,['amount','blockDaaScore']);
    const id=hex(ref?.transactionId,64);
    const index=whole(ref?.index,32);
    if(!id||ref.index==null)issues.add('An input is missing its previous outpoint.');
    else {
      const key=id.toLowerCase()+':'+index;
      if(seen.has(key))issues.add('Two inputs spend the same outpoint.');
      seen.add(key);
    }
    if(i.sequence==null)issues.add('An input sequence is missing.');
    if(String(global.txVersion)==='1'){
      if(i.computeBudget==null)issues.add('A version 1 input is missing its compute budget.');
      if(i.sigOpCount!=null&&whole(i.sigOpCount,8)!=='0')issues.add('A version 1 input also declares a nonzero signature operation count.');
    }
    if(!u?.scriptPublicKey||u.scriptPublicKey.length<4)issues.add('A previous output is missing its versioned lock.');
    return {
      previousOutpoint:id?{transactionId:id,index}:undefined,
      sompi:whole(u?.amount),sequence:whole(i.sequence),minTime:whole(i.minTime),computeBudget:whole(i.computeBudget,16),
      sigOpCount:whole(i.sigOpCount,8),sighash:whole(i.sighashType,8),
      ...publicLock(native.utxoEntry?.scriptPublicKey,native.redeemScript,issues),
      blockDaaScore:whole(u?.blockDaaScore),isCoinbase:flag(u?.isCoinbase),
      covenantIdPresent:u?.covenantId!=null,covenantId:hex(u?.covenantId,64),
      partialSignatureEntries:record(i.partialSigs)?Object.keys(i.partialSigs).length:undefined,
      finalScriptPresent:i.finalScriptSig!=null,finalScript:fingerprint(native.finalScriptSig),
    };
  });
  const outgoing=outputs.map((o,n)=>{
    checkNames(o,['amount','scriptPublicKey','covenant','redeemScript','bip32Derivations']);
    if(o.covenant!=null)checkNames(o.covenant,['authorizingInput','covenantId']);
    numbers(types.outputs[n],['amount']);
    numbers(types.outputs[n].covenant,['authorizingInput']);
    const authorizingInput=whole(o.covenant?.authorizingInput,32);
    const covenantId=hex(o.covenant?.covenantId,64);
    if(o.covenant!=null&&(!covenantId||authorizingInput==='absent'||Number(authorizingInput)>=inputs.length))
      issues.add('An output covenant binding is incomplete or references a missing input.');
    if(!o.scriptPublicKey||o.scriptPublicKey.length<4)issues.add('An output is missing its versioned lock.');
    const native=types.outputs[n];
    return {sompi:whole(o.amount),authorizingInput,covenantId,...publicLock(native.scriptPublicKey,native.redeemScript,issues)};
  });
  const sum=rows=>rows.reduce((total,row)=>total+BigInt(row.sompi),0n);
  let totals;
  if(!inputs.length||!outputs.length||[...incoming,...outgoing].some(r=>r.sompi==='absent')){
    issues.add('The file is missing inputs, outputs or amounts.');
  }else if(seen.size===inputs.length){
    const from=sum(incoming),to=sum(outgoing);
    if(from>=1n<<64n||to>=1n<<64n)issues.add('A total exceeds the 64-bit amount range.');
    else if(to>from)issues.add('Reported outputs exceed reported inputs.');
    else totals={inputsSompi:String(from),outputsSompi:String(to),differenceSompi:String(from-to)};
  }
  if(global.version===2&&global.txVersion===1){
    const issue=nativeMetadataIssue(types);
    if(issue)issues.add(issue);
  }
  return {
    version:whole(global.version,32),transactionVersion:whole(global.txVersion,16),
    // The v2.3.0 PSKT builder selects zero for a nonempty collection of
    // absent input times. Report the risk without constructing a transaction.
    fallbackAtRisk:global.version===2 && inputs.length>0 && inputs.every(i=>i.minTime==null)
      && global.fallbackLockTime!=null && BigInt(whole(global.fallbackLockTime))>0n,
    fallbackLockTime:whole(global.fallbackLockTime),reportedId:hex(global.id,64),
    inputsModifiable:flag(global.inputsModifiable),outputsModifiable:flag(global.outputsModifiable),
    payload:fingerprint(types.global.payload),issues:[...issues],totals,inputs:incoming,outputs:outgoing,
  };
}

export async function inspectPskt(file) {
  if(file.size>SPEND_PACKAGE_LIMIT)throw Error('Choose a file up to 512 KiB.');
  const bytes=new Uint8Array(await file.arrayBuffer());
  const bundle=/\.pskb$/i.test(file.name);
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let text=decoder.decode(bytes).trim();
  // Native PSKT::to_hex carries one inner record. Bundle::serialize carries
  // an array. A wrapper/file mismatch must never silently select a record.
  const nativeHex=!bundle&&text.startsWith('PSKT');
  if(bundle||nativeHex) {
    requireShape(text.startsWith(bundle?'PSKB':'PSKT')&&text.length>4);
    text=decoder.decode(hexToBytes(hex(text.slice(4))));
  }
  let types;
  try { types=JSON.parse(text); } catch { requireShape(false); }
  const exact=text.replace(/"(?:[^"\\]|\\.)*"|-?[\d.eE+-]+/g, token=>{
    requireShape(token!=='-0');
    return /^[0-9]{16,20}$/.test(token) ? '"'+token+'"' : token;
  });
  const body=readSpendJson(exact,SPEND_PACKAGE_LIMIT*2);
  const role=!bundle&&record(body)&&'state' in body;
  if(role){
    checkNames(body,['state','payload','global','inputs','outputs']);
    requireShape(!nativeHex&&typeof body.state==='string'&&record(body.payload)&&
      !('global' in body)&&!('inputs' in body)&&!('outputs' in body));
  }
  const plans=bundle?body:[role?body.payload:body];
  requireShape(Array.isArray(plans)&&plans.length>0);
  const summary=plans.map((p,n)=>inspectPlan(p,bundle?types[n]:role?types.payload:types));
  const envelope=plans.length===1&&!role&&!summary[0].issues.length?singleEnvelope(body,text,bundle,nativeHex):null;
  return {summary,envelope,sha256:sha256Hex(bytes),
    original:new Blob([bytes],{type:'application/octet-stream'}),extension:bundle?'pskb':'pskt',
    format:bundle?'PSKB bundle':nativeHex?'PSKT hex':role?'PSKT role record':'PSKT JSON'};
}
