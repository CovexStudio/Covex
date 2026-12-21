// Rusty Kaspa wallet/pskt Bundle is "PSKB" followed by hex(UTF8([PSKTInner])).
// Change the envelope only. Do not deserialize and reconstruct coin data, turn
// role-specific state into an inner object or select one transaction in a sweep.
import { SPEND_PACKAGE_LIMIT } from '../spendJson.js';
import { createBase58check } from '@scure/base';
import { sha256 } from '@noble/hashes/sha256';
import { secp256k1 } from '@noble/curves/secp256k1';

const record=v=>v!=null && typeof v==='object' && !Array.isArray(v);
const hex=s=>typeof s==='string' && s.length%2===0 && /^[0-9a-f]*$/i.test(s);
const hash=s=>hex(s) && s.length===64;
const unsigned=(v,bits)=>typeof v==='number' && Number.isInteger(v) && v>=0 && v<2**bits;

// Public serialization checks only. The signatures have not been verified
// against any transaction. Never publish keys, paths or witnesses in errors.
function publicKeyMap(map,validValue) {
  if(!record(map))return false;
  const seen=new Set();
  for(const [key,value] of Object.entries(map)) {
    if(!validValue(value)||![66,130].includes(key.length))return false;
    try {
      // Rust uses parsed public keys as map keys. Two encodings of the same
      // point would collapse into one entry when a receiver decodes the map.
      const identity=secp256k1.ProjectivePoint.fromHex(key).toHex(true);
      if(seen.has(identity))return false;
      seen.add(identity);
    }catch{return false;}
  }
  return true;
}

function partialSignature(value) {
  if(!record(value)||Object.keys(value).length!==1)return false;
  if(hex(value.schnorr))return value.schnorr.length===128;
  // The externally tagged v2.3.0 enum spells this variant "eCDSA".
  if(!hex(value.eCDSA)||value.eCDSA.length>144)return false;
  try {secp256k1.Signature.fromDER(value.eCDSA);return true;}
  catch{return false;}
}

function keySource(value) {
  if(!record(value)||!hex(value.keyFingerprint)||value.keyFingerprint.length!==8||
     typeof value.derivationPath!=='string')return false;
  const [root,...children]=value.derivationPath.split('/');
  return root==='m'&&children.every(child=>/^\+?\d+'?$/.test(child)&&Number(child.replace(/'$/,''))<2**31);
}

// The native extended-key map uses public attributes and a compressed
// point for identity. Prefix aliases would overwrite an earlier entry.
const base58check=createBase58check(sha256);
function distinctExtendedKeys(map) {
  const identities=new Set();
  for(const key of Object.keys(map)){
    if(key.length>112 || !/^[A-Za-z](pub|tub)/.test(key))return false;
    try {
      const body=base58check.decode(key);
      if(body.length!==78)return false;
      secp256k1.ProjectivePoint.fromHex(body.subarray(45));
      const identity=body.subarray(4).join(',');
      if(identities.has(identity))return false;
      identities.add(identity);
    }catch{return false;}
  }
  return true;
}

// serde_bytes_optional accepts explicit null but does not supply a default
// for omitted fields. Check the original token types before adapting wrappers.
export function nativeMetadataIssue({global,inputs,outputs}) {
  if(inputs.some(i=>i.utxoEntry?.blockDaaScore==null||typeof i.utxoEntry.isCoinbase!=='boolean'))
    return 'A previous output is missing its DAA score or coinbase flag.';
  if(inputs.some(i=>!Object.hasOwn(i,'finalScriptSig'))||[...inputs,...outputs].some(o=>!Object.hasOwn(o,'redeemScript')))
    return 'A redeemScript or finalScriptSig field is missing. The file must include these fields even when null.';
  if(inputs.some(i=>!publicKeyMap(i.partialSigs,partialSignature)))
    return 'A partial signature map is missing, malformed or contains duplicate public keys.';
  if([...inputs,...outputs].some(o=>!publicKeyMap(o.bip32Derivations,v=>v===null||keySource(v))))
    return 'A BIP32 derivation map is missing, malformed or contains duplicate public keys.';
  if(inputs.some(i=>![1,2,4,129,130,132].includes(i.sighashType)))
    return 'An input has a missing or unsupported signature hash type.';
  if(!record(global.xpubs)||!distinctExtendedKeys(global.xpubs))
    return 'The extended public key map is missing, malformed or contains duplicate keys.';
  if(Object.values(global.xpubs).some(v=>!keySource(v)))
    return 'An extended public key has incomplete derivation information.';
}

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
export function singleEnvelope(body,text,bundle,nativeHex=false) {
  const plan=bundle ? body.length===1 && body[0] : body;
  if (!plan?.global || !canWrap(plan)) return null;
  const inner=bundle?text.trim().slice(1,-1):text;
  const bytes=new TextEncoder().encode(inner);
  const blob=content=>new Blob([content],{type:'application/octet-stream'});
  const encode=()=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
  // PSKT::to_hex encodes one inner object. A PSKB wraps the same UTF-8 bytes
  // between the hex encodings of [ and ]. Never serialize parsed numbers.
  const encoded=4+bytes.length*2<=SPEND_PACKAGE_LIMIT?encode():null;
  if(!encoded&&!nativeHex)return null;
  const json=blob(inner);
  return {
    file:bundle?json:encoded&&8+bytes.length*2<=SPEND_PACKAGE_LIMIT?blob('PSKB5b'+encoded+'5d'):null,
    extension:bundle?'pskt':'pskb',
    alternative:nativeHex?json:encoded?blob('PSKT'+encoded):null,
    alternativeLabel:nativeHex?'Extract PSKT JSON':'Save PSKT hex',
  };
}
