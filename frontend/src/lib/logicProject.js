import { opcodeReadiness } from './opcodePolicy.js';
// A project contains public conditions. Signers, answers and witness material never enter it.
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { blake2b } from '@noble/hashes/blake2b';
import { hexToBytes as bytes, bytesToHex as hex } from '@noble/hashes/utils';
import { memberInputToXonly } from './multiparty/kaspaAddress.js';
import { scriptNumberLE, lockTimeNumberLE, redeemMultisig } from './composer/redeem.js';
import { kaspaScriptArtifact, normalizeScriptHex, walkOpcodes } from './kaspaScript.js';
import { resolveKaspaScript, decodeKaspaScript, opcodeLabel, opcodeFamily } from './opcodeScript.js';
import { opcodeReference, FAILS_WHEN_RUN } from './opcodeReference.js';
import { previewSignPskt } from '../wallet/ext/signPskt.js';
import atlas from '../generated/covenant-atlas.json';

export const palette = atlas.opcodes.table.map(row => {
  const name = opcodeLabel(row);
  return { ...row, name, family:opcodeFamily(row.byte), ...opcodeReference(name,row.byte,row.class),
    usable:row.engine_executable && opcodeReadiness(row.byte,'author').allowed && !FAILS_WHEN_RUN.has(name) };
});
export const blocks = {
  approve:'One signature', quorum:'Multiple signatures', time:'After a DAA score', delay:'Relative delay',
  secret:'Match a secret hash', pay:'Pay only this participant', amount:'Exact output amount', next:'Successor script',
  minOutput:'Minimum output amount', maxOutput:'Maximum output amount', feeCap:'Limit the fee',
  renew:'Keep the same lock', sha256:'Match a SHA-256 hash'
};
const extended=new Set(['minOutput','maxOutput','feeCap','renew','sha256']);
const maxSompi=2100000000000000000n;
export const samples = {
  savings:'Time-locked savings', vault:'Family vault', escrow:'Conditional escrow',
  restricted:'Restricted payment', successor:'Next contract', guarded:'Renew or release', custom:'Blank project'
};
const names=['Alice','Bob','Casey','Dana'];
const hash = data => hex(blake2b(data,{dkLen:32}));
const demoData = new TextEncoder().encode('Covex public simulation example');
const actors=['a','b','c','d'];
const guard=(ok,message)=>{if(!ok)throw new Error(message);};
const whole=(v,max,label)=>{
  guard(typeof v==='string' && /^(0|[1-9]\d{0,19})$/.test(v) && BigInt(v)>0n && BigInt(v)<=max,
    label+' must be a positive whole number up to '+max+'.');
  return BigInt(v);
};
const even = (s,max=20000) => typeof s==='string' && s.length<=max && /^(?:[a-fA-F0-9]{2})+$/.test(s);
const asText=(s,max=80)=>typeof s==='string' && s.length<=max && ![...s].some(c=>c.charCodeAt(0)<32);
const fields=(obj,allowed)=>{
  guard(obj && typeof obj==='object' && !Array.isArray(obj) && Object.keys(obj).every(k=>allowed.includes(k)) &&
    allowed.every(k=>Object.hasOwn(obj,k)), 'Unrecognized or missing project fields. Keep your original file.');
};
export function rule(type){
  switch(type){
    case 'approve': return {type,who:'a'};
    case 'quorum': return {type,who:['a','b','c'],required:2};
    case 'time': return {type,value:'700000000'};
    case 'delay': return {type,value:'36000'};
    case 'secret': return {type,value:hash(demoData)};
    case 'amount': case 'minOutput': return {type,value:'99000000'};
    case 'maxOutput': return {type,value:'99999000'};
    case 'feeCap': return {type,value:'1000000'};
    case 'renew': return {type};
    case 'sha256': return {type,value:hex(sha256(demoData))};
    case 'pay': return {type,who:'b'};
    case 'next': return {type,value:''};
    default: throw new Error('Choose a supported condition.');
  }
}
export function example(kind,network){
  const A=rule('approve'), D={...A,who:'d'};
  const recovery={label:'Recover',rules:[rule('time'),D]};
  let paths;
  switch(kind){
    case 'savings':paths=[{label:'Withdraw',rules:[rule('time'),A]}];break;
    case 'vault':paths=[{label:'Approve',rules:[rule('quorum')]},recovery];break;
    case 'escrow':paths=[{label:'Claim',rules:[rule('secret'),A]},recovery];break;
    case 'restricted':paths=[{label:'Pay',rules:[rule('pay'),rule('amount'),A]}];break;
    case 'successor':paths=[{label:'Continue',rules:[rule('next'),A]}];break;
    case 'guarded':paths=[
      {label:'Renew',rules:[A,rule('renew'),rule('feeCap')]},
      {label:'Release',rules:[rule('sha256'),rule('pay'),rule('minOutput'),rule('maxOutput'),rule('quorum')]},
      recovery
    ];break;
    case 'custom':paths=[{label:'Spend',rules:[]}];break;
    default:throw new Error('Unknown example.');
  }
  return {schema:1,network,name:samples[kind],actors:actors.map((id,i)=>({id,name:names[i],publicKey:''})),paths,raw:'',witness:[]};
}
export function validateProject(p,network){
  // Older importers reject this extra field. Never silently promote an
  // inspection copy into a spendable project, even after its rules change.
  fields(p,['schema','network','name','actors','paths','raw','witness',...(p?.analysisOnly===true?['analysisOnly']:[])]);
  guard(p.schema===1 && p.network===network && typeof network==='string' && network.length>0,'Choose a version 1 project for the active network.');
  guard(asText(p.name) && Array.isArray(p.actors) && p.actors.length===4,'Check the title and four participant slots.');
  p.actors.forEach((a,i)=>{
    fields(a,['id','name','publicKey']);
    guard(a.id===actors[i] && asText(a.name,36) && asText(a.publicKey,120),'Invalid participant.');
    if(a.publicKey)memberInputToXonly(a.publicKey,network);
  });
  guard(Array.isArray(p.paths) && p.paths.length>0 && p.paths.length<=12,'Use one to twelve spending paths.');
  for(const path of p.paths){
    fields(path,['label','rules']);
    guard(asText(path.label) && Array.isArray(path.rules) && path.rules.length<=32,'Use up to 32 conditions per path.');
    for(const r of path.rules){
      fields(r,Object.keys(rule(r.type)));
      if(r.type==='quorum'){
        guard(Array.isArray(r.who) && r.who.length>=2 && r.who.length<=4 && r.who.every(x=>actors.includes(x)) &&
          new Set(r.who).size===r.who.length && Number.isInteger(r.required) && r.required>=1 && r.required<=r.who.length,
          'Choose distinct signers and a threshold no greater than the group size.');
      }else if('who' in r)guard(actors.includes(r.who),'Choose a participant.');
      else if(r.type==='secret')guard(even(r.value,64) && r.value.length===64,'Supply only a 32-byte BLAKE2b-256 hash.');
      else if(r.type==='sha256')guard(even(r.value,64) && r.value.length===64,'Supply only a 32-byte SHA-256 hash.');
      else if(r.type==='renew')continue;
      else if(r.type==='next')guard(even(r.value,70) && /^aa20[a-f0-9]{64}87$/i.test(r.value),'Provide a complete P2SH output lock for the next contract.');
      else whole(r.value,{time:499999999999n,delay:4294967295n,amount:maxSompi,minOutput:maxSompi,maxOutput:maxSompi,feeCap:maxSompi}[r.type],blocks[r.type]);
    }
  }
  guard(typeof p.raw==='string' && p.raw.length<=40000 && Array.isArray(p.witness) &&
    p.witness.length<=32 && p.witness.every(x=>['bytes','integer','signature','selector','preimage'].includes(x)),'Check the raw script and witness types.');
  return p;
}
export function push(b){
  const n=b.length;
  if(!n)return '00';
  if(n===1 && b[0]>=1 && b[0]<=16)return (80+b[0]).toString(16);
  if(n===1 && b[0]===129)return '4f';
  const size=n<=75?[n]:n<=255?[76,n]:[77,n&255,n>>>8];
  return hex(Uint8Array.from(size))+hex(b);
}
export function kasAmount(n){
  const v=BigInt(n);
  return (v/100000000n)+'.'+(v%100000000n).toString().padStart(8,'0');
}
function compileRule(r,keys) {
  const key=id=>keys[id];
  switch(r.type){
    case 'approve':return {hex:'20'+key(r.who)+'ad',stack:[{type:'signature',who:r.who}]};
    case 'quorum':{
      const pubs=r.who.map(key);
      guard(new Set(pubs).size===pubs.length,'The group includes duplicate public keys.');
      return {hex:hex(redeemMultisig(pubs,r.required)).slice(0,-2)+'af',
        stack:[{type:'threshold',who:r.who,required:r.required}]};
    }
    case 'time':case 'delay':return {hex:push(lockTimeNumberLE(r.value))+(r.type==='time'?'b0':'b1')};
    case 'secret':return {hex:'aa20'+r.value.toLowerCase()+'88',stack:[{type:'preimage',hash:r.value.toLowerCase()}]};
    case 'sha256':return {hex:'a820'+r.value.toLowerCase()+'88',
      stack:[{type:'preimage',algorithm:'sha256',hash:r.value.toLowerCase()}]};
    case 'minOutput':case 'maxOutput':
      // Exactly one output. Compare the sompi amount to an inclusive limit.
      return {hex:'b4519d00c2'+push(scriptNumberLE(r.value))+(r.type==='minOutput'?'a2':'a1')+'69'};
    case 'feeCap':
      // One input and one output. Check 0 <= input[0] - output[0] <= cap.
      return {hex:'b3519db4519d00be00c2947600a269'+push(scriptNumberLE(r.value))+'a169'};
    case 'renew':
      // Compare both the script version and bytes against the current coin.
      return {hex:'b4519db9bf00c388',renew:true};
    case 'pay':case 'next':{
      const dest=r.type==='pay'?'20'+key(r.who)+'ac':r.value.toLowerCase();
      return {hex:'b4519d00c3'+push(bytes('0000'+dest))+'88',dest};
    }
    case 'amount':return {hex:'b4519d00c2'+push(scriptNumberLE(r.value))+'9d',value:r.value};
    default:throw new Error('Unsupported rule.');
  }
}
export function explanation(r,p){
  const name=id=>p.actors.find(x=>x.id===id)?.name||'Unnamed participant';
  switch(r.type){
    case 'approve':return name(r.who)+' must sign.';
    case 'quorum':return r.required+' of '+r.who.map(name).join(', ')+' must sign in listed key order.';
    case 'secret':return 'Supply a matching BLAKE2b-256 preimage. It becomes public when spent.';
    case 'sha256':return 'Supply a matching SHA-256 preimage. It becomes public when spent.';
    case 'minOutput':case 'maxOutput':return /^\d{1,20}$/.test(r.value)?
      'The only output pays at '+(r.type==='minOutput'?'least ':'most ')+kasAmount(r.value)+' KAS.':'Enter a limit in sompi.';
    case 'feeCap':return /^\d{1,20}$/.test(r.value)?
      'Spend one input into one output. The fee cannot exceed '+kasAmount(r.value)+' KAS.':'Enter a fee limit in sompi.';
    case 'renew':return 'The only output must keep this input’s locking script. A separate rule must protect its value.';
    case 'time':return 'The transaction lock time must reach DAA score '+r.value+'.';
    case 'delay':return 'The input needs a relative delay of '+r.value+' DAA units.';
    case 'amount':return /^\d{1,20}$/.test(r.value)?'Exactly one output pays '+kasAmount(r.value)+' KAS.':'Enter an output amount in sompi.';
    case 'pay':return 'Exactly one output must pay '+name(r.who)+'.';
    case 'next':return 'The only output must use the specified successor P2SH lock.';
    default:throw new Error('Unknown condition.');
  }
}
function inspect(redeem){
  const art=kaspaScriptArtifact(redeem);
  guard(art.ok,art.error);
  const stack=[];
  const rows=walkOpcodes(redeem).map(byte=>palette[byte]);
  for(const r of rows){
    if(r.byte===0x63||r.byte===0x64)stack.push(false);
    if(r.byte===0x67){guard(stack.length && !stack.at(-1),'Unexpected or repeated ELSE.');stack[stack.length-1]=true;}
    if(r.byte===0x68){guard(stack.length,'Unexpected ENDIF.');stack.pop();}
    guard(stack.length||!FAILS_WHEN_RUN.has(r.name),'This instruction always fails when reached. Remove '+r.name+'.');
  }
  guard(!stack.length,'Close each IF with ENDIF.');
  return {redeem,lock:art.result.lock_script_hex,rows};
}
export function compileProject(p,network,simKeys={}){
  validateProject(p,network);
  if(p.raw.trim()){
    const a=resolveKaspaScript(p.raw);
    guard(a.ok,a.error);
    return {...inspect(a.hex),opaque:true,paths:[],unbound:[]};
  }
  const unbound=[],keys={};
  const used=new Set(p.paths.flatMap(path=>path.rules.flatMap(r=>r.who||[])));
  for(const a of p.actors){
    if(!used.has(a.id))continue;
    if(!a.publicKey)unbound.push(a.id);
    keys[a.id]=a.publicKey?memberInputToXonly(a.publicKey,network):simKeys[a.id];
    guard(keys[a.id],'Add public keys or use the isolated example.');
  }
  const paths=p.paths.map((path,i)=>{
    guard(path.rules.length,'Add a condition to '+path.label+'.');
    const parts=path.rules.map(r=>compileRule(r,keys));
    const only=k=>{
      const values=new Set(parts.map(x=>x[k]).filter(Boolean));
      guard(values.size<=1,'This path has conflicting output requirements.');
      return [...values][0];
    };
    const max=k=>String(path.rules.filter(x=>x.type===k).reduce((a,r)=>a>BigInt(r.value)?a:BigInt(r.value),0n));
    const min=k=>path.rules.filter(x=>x.type===k).reduce((a,r)=>a===undefined||BigInt(r.value)<BigInt(a)?r.value:a,undefined);
    const minOutput=max('minOutput'), maxOutput=min('maxOutput'), feeCap=min('feeCap');
    const renew=parts.some(part=>part.renew);
    const dest=only('dest'), value=only('value');
    guard(!(renew&&dest),'On path '+(i+1)+', choose the existing lock or a fixed recipient, not both.');
    guard(BigInt(minOutput)<=BigInt(maxOutput??maxSompi) &&
      (!value||(BigInt(value)>=BigInt(minOutput)&&BigInt(value)<=BigInt(maxOutput??maxSompi))),
      'The output amount limits on path '+(i+1)+' conflict. Check the exact amount, minimum and maximum.');
    const stack=parts.slice().reverse().flatMap(x=>x.stack||[]);
    const controls=[...(i<p.paths.length-1?['01']:[]),...Array(i).fill('')];
    const signers=stack.reduce((n,x)=>n+(x.type==='threshold'?x.who.length:x.type==='signature'?1:0),0);
    guard(signers<=64,'Simplify this path to at most 64 public keys.');
    return {label:path.label,stack,controls,parts,signers,lock:max('time'),sequence:max('delay'),dest,value,renew,minOutput,maxOutput,feeCap,
      code:parts.map(x=>x.hex).join('')+'51'};
  });
  const redeem=paths.map((path,i)=>(i?'67':'')+(i<paths.length-1?'63':'')+path.code).join('')+'68'.repeat(paths.length-1);
  const bytes=inspect(redeem);
  for(const path of paths)if(path.renew)path.dest=bytes.lock;
  const analysisOnly=p.analysisOnly===true;
  const extendedRules= p.paths.some(t=>t.rules.some(r=>extended.has(r.type)));
  return {...bytes,paths,opaque:false,unbound,analysisOnly,extendedRules};
}
// Intersect the program's constraints with one chosen synthetic input. A
// trial amount is never an estimate for a real fee or an actual payment.
export function outputRange(path,amount='100000000'){
  const input=BigInt(amount);
  const low=[1n,BigInt(path?.minOutput||0),BigInt(path?.value||0),input-BigInt(path?.feeCap??input)]
    .reduce((a,b)=>a>b?a:b);
  const high=[input,BigInt(path?.maxOutput??input),BigInt(path?.value??input)].reduce((a,b)=>a<b?a:b);
  const usual=input>1000000n?input-1000000n:input;
  const sample=low>high?(path?.value??(low>input?low:high)):usual<low?low:usual>high?high:usual;
  return {low,high,possible:low<=high,sample:String(sample)};
}

export function witnessPlan(path,project){
  const name=id=>project.actors.find(a=>a.id===id)?.name||id.toUpperCase();
  const labels=path.stack.flatMap(item=>{
    if(item.type==='preimage')return [item.algorithm==='sha256'?'SHA-256 preimage':'BLAKE2b-256 preimage'];
    if(item.type==='signature')return [name(item.who)+' signature'];
    const members=item.who.map(name).join(', ');
    return Array.from({length:item.required},(_,i)=>'Signature '+(i+1)+' of '+item.required+' in key order ('+members+')');
  });
  return [...labels,...path.controls.map(x=>x?'True (01)':'False (empty push)'),'Redeem script'];
}

export function simulationKeys(){
  // Non-exportable in the project format. Each browser visit creates a fresh isolated fixture.
  const keyring=Object.fromEntries(actors.map(id=>[id,schnorr.utils.randomPrivateKey()]));
  return {pub:Object.fromEntries(actors.map(id=>[id,hex(schnorr.getPublicKey(keyring[id]))])),
    sign:(id,digest)=>hex(schnorr.sign(digest,keyring[id]))+'01'};
}
export function makeScenario(p,network,fixture,index,change='match',rawItems=[],overrides={}){
  const program=compileProject(p,network,fixture.pub);
  const path=program.paths[index];
  if(!program.opaque)guard(path,'Select a valid path.');
  if(program.opaque)guard(rawItems.length===p.witness.length && rawItems.every(x=>x===''||even(x,4096)),
    'Supply a hex value for each sample witness slot.');
  const lock=path?.lock||'0',seq=path?.sequence||'0';
  const diff=v=>String(BigInt(v)-1n);
  const sample=outputRange(path).sample;
  const request={redeem:program.redeem,lock:change==='early'&&lock!=='0'?diff(lock):lock,
    sequence:change==='early'&&seq!=='0'?diff(seq):seq,
    value:change==='amount'?diff(sample):sample,
    output:change==='destination'?('20'+fixture.pub.d+'ac'===path?.dest?'20'+fixture.pub.a+'ac':'20'+fixture.pub.d+'ac'):path?.dest||program.lock,sigops:Math.max(path?.signers||0,1),items:[]};
  // Apply scenario fields before hashing. Never sign a digest for a different test transaction.
  for(const k of ['lock','sequence','value']){
    const n=overrides[k];
    if(n==null) continue;
    guard(typeof n==='string' && /^(0|[1-9]\d{0,19})$/.test(n) && BigInt(n)<=18446744073709551615n,
      'Use an unsigned 64-bit integer for '+k+'.');
    request[k]=n;
  }
  guard(BigInt(request.value)>0 && BigInt(request.value)<=100000000n,'This simulator uses a one KAS input. Choose an output within that value.');
  if(program.opaque){request.items=change==='missing'?[]:rawItems;return request;}
  const tx={version:0,lockTime:request.lock,inputs:[{transactionId:'00'.repeat(32),index:0,sequence:request.sequence,sigOpCount:request.sigops,
    utxo:{amount:'100000000',scriptPublicKey:'0000'+program.lock}}],outputs:[{value:request.value,scriptPublicKey:'0000'+request.output}]};
  const {digests}=previewSignPskt({txJsonString:JSON.stringify(tx),options:{signInputs:[{index:0,p2sh:true,sighashType:1}]}});
  request.items=sampleWitness(program,path,fixture,digests[0].sighashHex,change,overrides.roles);
  return request;
}

// Only ephemeral test identities can supply these synthetic witness items.
// The caller hashes the complete transaction for this specific input first.
export function sampleWitness(program,path,fixture,digest,change,allowed){
  const items=[];
  const signature=id=>{
    guard(program.unbound.includes(id),'This participant uses a real public key. The simulator only signs for sample participants.');
    return fixture.sign(id,digest);
  };
  // These choices affect only the synthetic witness. The same script,
  // participant keys and contract order are retained for every comparison.
  guard(allowed===undefined || (Array.isArray(allowed)&&allowed.every(id=>program.unbound.includes(id))),
    'Choose temporary participants only.');
  const available=id=>!allowed || allowed.includes(id);
  let corrupt=change==='signature';
  function sample(id){
    if (!id) return ''; // A missing participant contributes an empty slot.
    const signed=signature(id);
    if (!corrupt) return signed;
    corrupt=false;
    // Keep length and hash type intact. Test one incorrect signature.
    return (signed[0]==='0'?'1':'0')+signed.slice(1);
  }
  for(const slot of path.stack){
    if(slot.type==='preimage'){
      guard(slot.hash===(slot.algorithm==='sha256'?hex(sha256(demoData)):hash(demoData)),'Simulation uses the sample commitment only. Keep real preimages offline.');
      items.push(change==='secret'?'ff':hex(demoData));
    }else if(slot.type==='threshold'){
      const chosen=slot.who.filter(available);
      for(let i=0;i<slot.required;i++)items.push(sample(chosen[i]));
    }else items.push(sample(available(slot.who)?slot.who:null));
  }
  guard(!corrupt,'Choose a participant who can sign this path to test an incorrect signature.');
  if(change==='missing')items.shift();
  items.push(...path.controls);
  return items;
}
function canonical(x){
  if(x===null||typeof x!=='object')return JSON.stringify(x);
  if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';
  return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';
}
function portable(p){
  validateProject(p,p.network);
  // Preserve unknown raw bytes, even if execution is unsupported. Never save witness values.
  if(p.raw.trim()){
    const raw=normalizeScriptHex(p.raw);
    const resolved=decodeKaspaScript(p.raw);
    guard(resolved.ok||even(raw),'Use complete raw bytes to keep an opaque script.');
    return {format:'raw',bytes:resolved.ok?resolved.hex:raw};
  }
  if(p.actors.some(a=>!a.publicKey && p.paths.some(t=>t.rules.some(r=>[r.who].flat().includes(a.id)))))return {format:'draft'};
  const c=compileProject(p,p.network);
  return {format:'compiled',bytes:c.redeem,commitment:c.lock,paths:c.paths.map(({stack,controls,lock,sequence})=>({stack,controls,lock,sequence}))};
}
const maxProjectBytes=160000;
const utf8Size=text=>new TextEncoder().encode(text).length;
export function exportProject(p){
  const data={project:p,artifact:portable(p)};
  const document={...data,checksum:hash(new TextEncoder().encode(canonical(data)))};
  const pretty=JSON.stringify(document,null,2);
  if(utf8Size(pretty)<=maxProjectBytes)return pretty;
  // Keep the same checksum and order when whitespace alone exceeds the limit.
  const compact=JSON.stringify(document);
  guard(utf8Size(compact)<=maxProjectBytes,'This project exceeds 160 KB. Keep a copy of the original and reduce its size before exporting.');
  return compact;
}

// JSON.parse checks grammar, but silently keeps the last duplicate property
// and rounds fractional numbers. Inspect the tokens before trusting its result.
// v1 only permits numeric literals for the schema and the 1 to 4 quorum threshold.
function readProjectDocument(source) {
  let obj;
  try { obj=JSON.parse(source); } catch { throw Error('Check the project JSON syntax. Keep your original file.'); }
  const fields=[];
  const tokens=/"(?:\\.|[^"\\])*"\s*:?|[{}[\]]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
  for(const [token] of source.matchAll(tokens)){
    if(token==='{'||token==='['){
      guard(fields.length<12,'Reduce nested structures in the project.');
      fields.push(new Set());
    } else if(token==='}'||token===']')fields.pop();
    else if(token.endsWith(':')){
      const key=JSON.parse(token.slice(0,-1));
      guard(!fields.at(-1).has(key),'Remove duplicate project fields before importing.');
      fields.at(-1).add(key);
    } else if(token[0]!=='"')guard(/^[1-4]$/.test(token),'Check the project version and whole-number thresholds.');
  }
  return obj;
}
export function importProject(source,network){
  guard(typeof source==='string' && source.length<=maxProjectBytes && utf8Size(source)<=maxProjectBytes,'Select a project up to 160 KB.');
  const obj=readProjectDocument(source);
  fields(obj,['project','artifact','checksum']);
  validateProject(obj.project,network);
  const rebuilt=JSON.parse(exportProject(obj.project));
  guard(obj.checksum===rebuilt.checksum && canonical(obj.artifact)===canonical(rebuilt.artifact),
    'The project or its script has changed. Check the original file.');
  return obj.project;
}
