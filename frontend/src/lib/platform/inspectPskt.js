import { singleEnvelope } from './psktEnvelope.js';
// Inspection has no route to transaction construction or authorization.
// Return a projection of structural fields only. Never reconstruct the file.
import { readSpendJson, SPEND_PACKAGE_LIMIT } from '../spendJson.js';

const record=value=>value!==null && typeof value==='object' && !Array.isArray(value);
const requireShape=ok=>{if(!ok)throw Error('Unsupported or ambiguous PSKT. Keep the original file and request a full Co-sign file.');};
const whole=(value,bits=64)=>{
  if(value==null)return 'absent';
  requireShape(['number','string'].includes(typeof value) && /^(0|[1-9][0-9]{0,19})$/.test(String(value)) && BigInt(value)<(1n<<BigInt(bits)));
  return String(value);
};

function inspectPlan(plan) {
  requireShape(record(plan) && record(plan.global) && Array.isArray(plan.inputs) && Array.isArray(plan.outputs));
  const {global,inputs,outputs}=plan;
  for(const [count,list] of [[global.inputCount,inputs],[global.outputCount,outputs]]) {
    requireShape(count==null || whole(count,32)===String(list.length));
    requireShape(list.every(record));
  }
  requireShape(global.version!=null && global.txVersion!=null);
  return {
    version:whole(global.version,32),transactionVersion:whole(global.txVersion,16),
    fallbackLockTime:whole(global.fallbackLockTime),
    inputs:inputs.map(i=>({
      sompi:whole(i.utxoEntry?.amount),sequence:whole(i.sequence),computeBudget:whole(i.computeBudget,32),
      sighash:whole(i.sighashType,8),covenantIdPresent:i.utxoEntry?.covenantId!=null,
      partialSignatureEntries:record(i.partialSigs)?Object.keys(i.partialSigs).length:undefined,
      finalScriptPresent:!!i.finalScriptSig,
    })),
    outputs:outputs.map(o=>({sompi:whole(o.amount),authorizingInput:whole(o.covenant?.authorizingInput,32)})),
  };
}

export async function inspectPskt(file) {
  if(file.size>SPEND_PACKAGE_LIMIT)throw Error('Choose a file up to 512 KiB.');
  const bytes=new Uint8Array(await file.arrayBuffer());
  const bundle=/\.pskb$/i.test(file.name);
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let text=decoder.decode(bytes).trim();
  if(bundle) {
    requireShape(text.startsWith('PSKB') && text.length>4 && text.length%2===0 && /^[0-9a-f]+$/i.test(text.slice(4)));
    text=decoder.decode(Uint8Array.from(text.slice(4).match(/../g),h=>parseInt(h,16)));
  }
  // Accept native integer literals without ever using a rounded JS value.
  // Validate JSON first so quoting digits cannot repair a malformed token.
  try { JSON.parse(text); } catch { requireShape(false); }
  const exact=text.replace(/"(?:[^"\\]|\\.)*"|-?[\d.eE+-]+/g, token=>
    /^[0-9]{16,20}$/.test(token) ? '"'+token+'"' : token);
  const body=readSpendJson(exact,SPEND_PACKAGE_LIMIT*2);
  const plans=bundle?body:[typeof body?.state==='string' && !body.global ? body.payload : body];
  requireShape(Array.isArray(plans) && plans.length>0);
  const summary=plans.map(inspectPlan);
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  return {summary,envelope:singleEnvelope(body,text,bundle),sha256:Array.from(digest,x=>x.toString(16).padStart(2,'0')).join(''),
    original:new Blob([bytes],{type:'application/octet-stream'}),extension:bundle?'pskb':'pskt'};
}
