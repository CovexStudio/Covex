// Rusty Kaspa wallet/pskt Bundle is "PSKB" followed by hex(UTF8([PSKTInner])).
// Change the envelope only. Do not deserialize and reconstruct coin data, turn
// role-specific state into an inner object or select one transaction in a sweep.
import { SPEND_PACKAGE_LIMIT } from '../spendJson.js';

const record=v=>v!=null && typeof v==='object' && !Array.isArray(v);
const hex=s=>typeof s==='string' && /^(?:[0-9a-f]{2})*$/i.test(s);
const hash=s=>hex(s) && s.length===64;
const unsigned=(v,bits)=>typeof v==='number' && Number.isInteger(v) && v>=0 && v<2**bits;

function canWrap({global:g,inputs,outputs,state}) {
  if (state!==undefined || g.version!==2 || g.txVersion!==1 ||
      !inputs.length || !outputs.length || g.inputCount!==inputs.length || g.outputCount!==outputs.length ||
      typeof g.inputsModifiable!=='boolean'||typeof g.outputsModifiable!=='boolean'||
      !record(g.proprietaries)||!record(g.xpubs)||!hex(g.payload)||g.fallbackLockTime==null) return false;
  const seen=new Set();
  for(const i of inputs){
    const ref=i.previousOutpoint;
    const id=ref?.transactionId;
    if(!hash(id)||!unsigned(ref.index,32)||i.sequence==null||!unsigned(i.computeBudget,16)||
       !record(i.partialSigs)||!unsigned(i.sighashType,8)||!record(i.proprietaries)||
       i.utxoEntry?.amount==null || !hex(i.utxoEntry.scriptPublicKey) || i.utxoEntry.scriptPublicKey.length<4||
       (i.utxoEntry.covenantId!=null&&!hash(i.utxoEntry.covenantId))) return false;
    const outpoint=id.toLowerCase()+':'+ref.index;
    if(seen.has(outpoint)) return false;
    seen.add(outpoint);
  }
  return outputs.every(o=>o.amount!=null && record(o.proprietaries) && hex(o.scriptPublicKey) && o.scriptPublicKey.length>=4 &&
    (o.covenant==null || (hash(o.covenant.covenantId) && unsigned(o.covenant.authorizingInput,32) &&
      o.covenant.authorizingInput<inputs.length)));
}

// Only called after duplicate keys, counts and exact integer tokens were checked.
// Whitespace, unknown values and signatures inside the object are carried verbatim.
export function singleEnvelope(body,text,bundle) {
  const plan=bundle ? body.length===1 && body[0] : body;
  if (!plan?.global || !canWrap(plan)) return null;
  let content;
  if(bundle) content=text.trim().slice(1,-1);
  else {
    const bytes=new TextEncoder().encode('['+text+']');
    if(4+bytes.length*2>SPEND_PACKAGE_LIMIT)return null;
    content='PSKB'+Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
  }
  return {file:new Blob([content],{type:'application/octet-stream'}),extension:bundle?'pskt':'pskb'};
}
