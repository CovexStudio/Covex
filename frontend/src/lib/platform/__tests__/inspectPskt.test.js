import { sha256 } from '@noble/hashes/sha256';
import { createBase58check } from '@scure/base';
import { expect, it } from 'vitest';
import { inspectPskt } from '../inspectPskt.js';
import { readSpendPlan } from '../spendImport.js';
import { blake2b } from '@noble/hashes/blake2b';

const plan='{"global":{"version":2,"txVersion":1,"inputCount":1},"inputs":[{"sequence":18446744073709551615,"partialSigs":{"A":"opaque"}}],"outputs":[{"amount":17,"covenant":{"authorizingInput":0}}],"proprietaries":{"custom":"retained"}}';
const pack=s=>'PSKB'+Buffer.from(s).toString('hex');
it.each([['pskt','  '+plan+'\n',1],['pskt','{"state":"Signer","payload":'+plan+'}',1],['pskb',pack('['+plan+','+plan+']'),2]])('preserves %s without importing a spend',async(ext,text,n)=>{
  const result=await inspectPskt(new File([text],'test.'+ext));
  expect(await result.original.text()).toBe(text);
  expect(result.summary).toHaveLength(n);
  expect(result.summary[0].inputs[0]).toMatchObject({sequence:'18446744073709551615',computeBudget:'absent',partialSignatureEntries:1});
  expect(result.summary[0].outputs[0]).toEqual({sompi:'17',authorizingInput:'0'});
  expect(JSON.stringify(result.summary)).not.toContain('opaque');
  expect(()=>readSpendPlan(text)).toThrow(ext==='pskb'?/PSKT/:/exact integer/);
  expect(()=>readSpendPlan(text.replace('18446744073709551615','1'))).toThrow(/PSKT/);
});
it.each([['pskb','PSKB0'],['pskb',pack('[]')],['pskt',plan.replace('15,','16,')],['pskt',plan.replace('17','17.1')],['pskt',plan.replace('17','17,"amount":3')],['pskt',plan.replace('Count":1','Count":2')]])('rejects invalid %s',async(ext,text)=>{
  await expect(inspectPskt(new File([text],'test.'+ext))).rejects.toThrow();
});
const inner=JSON.stringify({
  global:{version:2,txVersion:1,fallbackLockTime:110,inputsModifiable:false,outputsModifiable:false,inputCount:1,
    outputCount:1,xpubs:{},proprietaries:{},payload:'0001ff'},
  inputs:[{previousOutpoint:{transactionId:'cc'.repeat(32),index:1},sequence:12,computeBudget:60,partialSigs:{},
    utxoEntry:{amount:50,scriptPublicKey:'000051',blockDaaScore:0,isCoinbase:false},sighashType:1,proprietaries:{},
    bip32Derivations:{},redeemScript:null,finalScriptSig:null}],
  outputs:[{amount:45,scriptPublicKey:'000051',proprietaries:{},covenant:{authorizingInput:0,covenantId:'ab'.repeat(32)},
    bip32Derivations:{},redeemScript:null}],
  unknowns:{opaque:'[ } ]\\n',note:'行'}
},null,2).replace('"sequence": 12','"sequence": 18446744073709551615');
const read=(text,ext='pskt')=>inspectPskt(new File([text],'external.'+ext));
// Public serialization fixtures only. No transaction signatures were created.
const point='0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const schnorr='ab'.repeat(64);
const der='3006020101020101';
const source={keyFingerprint:'00000000',derivationPath:"m/44'/111/0"};
const editable=()=>JSON.parse(inner.replace('18446744073709551615','12'));
it('preserves every inner JSON token in the single PSKT v2 bundle envelope',async()=>{
  const source=await read(inner);
  const file=await source.envelope.file.text();
  expect(file).toBe(pack('['+inner+']'));
  const opened=await read(file,'pskb');
  expect(await opened.envelope.file.text()).toBe(inner);
  expect(opened.summary).toEqual(source.summary);
});
it('keeps roles, multiple transactions, missing budgets and oversized exports inspection only',async()=>{
  for(const result of [
    await read('{"state":"Signer","payload":'+inner+'}'),
    await read(pack('['+inner+','+inner+']'),'pskb'),
    await read(inner.replace('computeBudget','other')),
    await read(inner.replace('行','x'.repeat(270000))),
  ])expect(result.envelope).toBeNull();
});

const native=text=>'PSKT'+Buffer.from(text).toString('hex');
it('reads native PSKT hex and preserves exact JSON bytes through both wrappers',async()=>{
  const text=' \n'+inner+'\n';
  const original=await read(native(text));
  expect(original.format).toBe('PSKT hex');
  expect(await original.original.text()).toBe(native(text));
  expect(await original.envelope.alternative.text()).toBe(text);
  expect(await original.envelope.file.text()).toBe(pack('['+text+']'));
  const opened=await read(await original.envelope.file.text(),'pskb');
  expect(await opened.envelope.alternative.text()).toBe(native(text));
  expect(await opened.envelope.file.text()).toBe(text);
  expect(opened.summary).toEqual(original.summary);
});
it('shows ordered public locks, outpoints, exact amounts and binding targets without leaking witnesses',async()=>{
  const tx=editable();
  Object.assign(tx.inputs[0].utxoEntry,{blockDaaScore:247,isCoinbase:false,covenantId:'ab'.repeat(32)});
  Object.assign(tx.inputs[0],{minTime:45,redeemScript:'aa55',finalScriptSig:'aabbcc',partialSigs:{[point]:{schnorr}},
    proprietaries:{test:'never display'}});
  tx.inputs.push({...tx.inputs[0],previousOutpoint:{transactionId:'cc'.repeat(32),index:0},
    utxoEntry:{amount:4,scriptPublicKey:'000052',blockDaaScore:0,isCoinbase:false}});
  tx.global.inputCount=2;
  const text=JSON.stringify(tx).replaceAll('"sequence":12','"sequence":18446744073709551615')
    .replace('"amount":50','"amount":9007199254740993').replace('"amount":45','"amount":9007199254740995');
  const result=await read(text);
  const [s]=result.summary;
  expect(s.issues).toEqual([]);
  expect(s.totals).toEqual({inputsSompi:'9007199254740997',outputsSompi:'9007199254740995',differenceSompi:'2'});
  expect(s.inputs[0]).toMatchObject({previousOutpoint:{transactionId:'cc'.repeat(32),index:'1'},scriptPublicKey:'000051',
    covenantId:'ab'.repeat(32),blockDaaScore:'247',isCoinbase:false,sequence:'18446744073709551615',
    computeBudget:'60',minTime:'45',finalScript:{bytes:3},redeemScript:{bytes:2},partialSignatureEntries:1});
  expect(s.inputs[1].previousOutpoint.index).toBe('0');
  expect(s.outputs[0]).toMatchObject({scriptPublicKey:'000051',authorizingInput:'0',covenantId:'ab'.repeat(32)});
  expect(s.payload).toEqual({bytes:3,sha256:Buffer.from(await crypto.subtle.digest('SHA-256',Buffer.from('0001ff','hex'))).toString('hex')});
  expect(JSON.stringify(s)).not.toMatch(/never display|"(?:aabbcc|aa55|0001ff)"/);
  expect(JSON.stringify(s)).not.toContain(schnorr);
  expect(JSON.stringify(s)).not.toContain(point);
  expect(await result.envelope.alternative.text()).toBe(native(text));
});
it('checks supplied redeem bytes against both versioned P2SH locks without claiming chain verification',async()=>{
  const lock='0000aa20'+Buffer.from(blake2b(Buffer.from('51','hex'),{dkLen:32})).toString('hex')+'87';
  const text=inner.replaceAll('000051',lock)
    .replace('"redeemScript": null','"redeemScript": "51"')
    .replace('"redeemScript": null','"redeemScript": "52"');
  const result=await read(text);
  expect(result.summary[0].inputs[0].redeemMatchesLock).toBe(true);
  expect(result.summary[0].outputs[0].redeemMatchesLock).toBe(false);
  expect(result.envelope).toBeNull();
  const matched=await read(text.replace('"52"','"51"'));
  expect(matched.summary[0].outputs[0].redeemMatchesLock).toBe(true);
  expect(matched.envelope).toBeTruthy();
});
it('keeps individual transaction totals separate in a multi-item bundle',async()=>{
  const r=await read(pack('['+inner+','+inner.replace('"amount": 45','"amount": 44')+']'),'pskb');
  expect(r.summary.map(tx=>tx.totals.differenceSompi)).toEqual(['5','6']);
  expect(r.envelope).toBeNull();
});
it.each([{schnorr},{eCDSA:der}])('preserves structurally valid signature and derivation metadata %#',async signature=>{
  const tx=editable();
  tx.inputs[0].partialSigs={[point]:signature};
  tx.inputs[0].bip32Derivations={[point]:null};
  tx.outputs[0].bip32Derivations={[point]:source};
  const text=JSON.stringify(tx);
  const r=await read(text);
  expect(r.summary[0].issues).toEqual([]);
  expect(await r.envelope.file.text()).toBe(pack('['+text+']'));
  expect(JSON.stringify(r.summary)).not.toContain(point);
  expect(JSON.stringify(r.summary)).not.toContain(source.derivationPath);
});
it.each([
  ['DAA score',i=>delete i.utxoEntry.blockDaaScore],
  ['null DAA score',i=>i.utxoEntry.blockDaaScore=null],
  ['coinbase flag',i=>delete i.utxoEntry.isCoinbase],
  ['null coinbase flag',i=>i.utxoEntry.isCoinbase=null],
  ['input redeem field',i=>delete i.redeemScript],
  ['final script field',i=>delete i.finalScriptSig],
  ['output redeem field',(_,o)=>delete o.redeemScript],
  ['input derivations',i=>delete i.bip32Derivations],
  ['output derivations',(_,o)=>delete o.bip32Derivations],
  ['null derivations',i=>i.bip32Derivations=null],
  ['derivation path',(_,o)=>o.bip32Derivations={[point]:{...source,derivationPath:'m/2147483648'}}],
  ['fingerprint',i=>i.bip32Derivations={[point]:{...source,keyFingerprint:'ff'}}],
  ['missing signature map',i=>delete i.partialSigs],
  ['null signature map',i=>i.partialSigs=null],
  ['opaque signature',i=>i.partialSigs={unverified:'opaque'}],
  ['invalid point',i=>i.partialSigs={['02'+'ff'.repeat(32)]:{schnorr}}],
  ['repeated point',i=>i.partialSigs={[point]:{schnorr},[point.toUpperCase()]:{eCDSA:der}}],
  ['untagged signature',i=>i.partialSigs={[point]:schnorr}],
  ['two variants',i=>i.partialSigs={[point]:{eCDSA:der,schnorr}}],
  ['incorrect variant',i=>i.partialSigs={[point]:{ecdsa:der}}],
  ['wrong Schnorr length',i=>i.partialSigs={[point]:{schnorr:der}}],
  ['malformed DER',i=>i.partialSigs={[point]:{eCDSA:schnorr}}],
  ['numeric DER',i=>i.partialSigs={[point]:{eCDSA:Number(der)}}],
])('keeps incomplete or ambiguous %s metadata inspection-only',async(_,change)=>{
  const tx=editable();
  change(tx.inputs[0],tx.outputs[0]);
  const text=JSON.stringify(tx);
  for(const [data,ext] of [[text,'pskt'],[pack('['+text+']'),'pskb']]){
    const r=await read(data,ext);
    expect(r.envelope).toBeNull();
    expect(r.summary[0].issues.length).toBeGreaterThan(0);
    expect(await r.original.text()).toBe(data);
    expect(JSON.stringify(r.summary)).not.toContain(point);
  }
});
it.each([
  ['"amount": 50','"amount": "50"',/Quoted/],
  ['18446744073709551615','"18446744073709551615"',/Quoted/],
  ['"amount": 45','"amount": 52',/exceed/],
  ['"amount": 45','"amount": null',/amounts/],
  ['"authorizingInput": 0','"authorizingInput": 1',/binding/],
  ['"computeBudget": 60','"sigOpCount": 1',/budget/],
  ['"computeBudget": 60','"computeBudget": 60, "sigOpCount": 1',/nonzero/],
])('keeps questionable values inspection-only for %s to %s',async (from,to,reason)=>{
  const raw=inner.replace(from,to);
  const result=await read(raw);
  expect(result.envelope).toBeNull();
  expect(result.summary[0].issues.join(' ')).toMatch(reason);
  expect(await result.original.text()).toBe(raw);
});
it('does not count the same outpoint twice or infer a fee from missing inputs',async()=>{
  const tx=JSON.parse(inner.replace('18446744073709551615','1'));
  tx.global.inputCount=2;
  tx.inputs.push({...tx.inputs[0],previousOutpoint:{transactionId:'CC'.repeat(32),index:1}});
  for(const duplicate of [true,false]){
    if(!duplicate)delete tx.inputs[1].previousOutpoint;
    const r=await read(JSON.stringify(tx));
    expect(r.summary[0].totals).toBeUndefined();
    expect(r.summary[0].issues.join(' ')).toMatch(/outpoint/);
    expect(r.envelope).toBeNull();
  }
});
it.each([
  inner.replace('"index": 1','"index": -0'),
  inner.replace('"computeBudget": 60','"computeBudget": 65536'),
  inner.replace('"computeBudget": 60','"computeBudget": 60, "compute_budget": 10'),
  inner.replace('"sequence":','"seque\\u006ece": 2, "sequence":'),
  inner.replace('"scriptPublicKey":','"script_public_key":'),
  inner.replace('"previousOutpoint":','"previous_outpoint":'),
  inner.replace('"payload": "0001ff"','"payload": "012"'),
  inner.replace('"payload": "0001ff"','"payload": 1234567890123456'),
  inner.replace('"scriptPublicKey": "000051"','"scriptPublicKey": 1234567890123456'),
  inner.replace('"redeemScript": null','"redeemScript": 1234567890123456'),
  inner.replace('"finalScriptSig": null','"finalScriptSig": 1234567890123456'),
  inner.replace('"bip32Derivations": {}','"bip32Derivations": {}, "bip32_derivations": {}'),
  inner.replace('"authorizingInput": 0','"authorizingInput": 0, "authorizing_input": 1'),
  inner.replace('"amount": 45','"amount": 4.5e1'),
  inner.replace('"amount": 45','"amount": 18446744073709551616'),
  '{"state":"Signer","payload":'+inner+',"global":{}}',
  'PSKT0','PSKTff',native('['+inner+']'),native('{"state":"Signer","payload":'+inner+'}'),
])('refuses malformed, ambiguous or noncanonical transaction fields %#',async text=>{
  await expect(read(text)).rejects.toThrow();
});

// Public attributes and the SEC1 generator. No signing material is needed.
const base58check=createBase58check(sha256);
const extended=(version='0488b21e',key=point)=>base58check.encode(Buffer.from(
  version+'00'.repeat(9)+'c3'.repeat(32)+key,'hex'
));
it.each(['0488b21e','038f332e','043587cf','0390a241'])('preserves public extended key version %s without disclosure',async version=>{
  const tx=editable();
  const pub=extended(version);
  tx.global.xpubs={[pub]:source};
  const text=JSON.stringify(tx);
  const r=await read(text);
  expect(await r.envelope.file.text()).toBe(pack('['+text+']'));
  expect(JSON.stringify(r.summary)).not.toContain(pub);
});
it.each([
  ['checksum', [extended().slice(0,-1)+'A']],
  ['point', [extended('0488b21e','02'+'ff'.repeat(32))]],
  ['length', [extended('0488b21e',point.slice(2))]],
  ['label', ['invalid']],
  ['aliases', [extended(),extended('038f332e')]],
])('keeps unsafe extended public key %s inspection-only',async(_,keys)=>{
  const tx=editable();
  tx.global.xpubs=Object.fromEntries(keys.map(key=>[key,source]));
  const text=JSON.stringify(tx);
  for(const [bytes,ext] of [[text,'pskt'],[native(text),'pskt'],[pack('['+text+']'),'pskb']]){
    const r=await read(bytes,ext);
    expect(await r.original.text()).toBe(bytes);
    expect(r.envelope).toBeNull();
    expect(r.summary[0].issues.join(' ')).toMatch(/extended public key/i);
    for(const k of keys)expect(JSON.stringify(r.summary)).not.toContain(k);
  }
});
it('allows exactly the six native signing flags for byte-preserving exchange without authorizing any',async()=>{
  for(let flag=0;flag<256;flag++){
    const tx=editable();
    tx.inputs[0].sighashType=flag;
    const r=await read(JSON.stringify(tx));
    expect(!!r.envelope).toBe([1,2,4,129,130,132].includes(flag));
    expect(r.summary[0].inputs[0].sighash).toBe(String(flag));
  }
});
it('distinguishes a reported fallback from missing minimum times without changing it',async()=>{
  const tx=editable();
  const check=async expected=>{
    const text=JSON.stringify(tx);
    const r=await read(text);
    expect(r.summary[0].fallbackAtRisk).toBe(expected);
    expect(await r.envelope.file.text()).toBe(pack('['+text+']'));
  };
  await check(true);
  tx.inputs[0].minTime=null;
  await check(true);
  tx.inputs[0].minTime=0;
  await check(false);
  tx.inputs[0].minTime=null;
  tx.global.fallbackLockTime=0;
  await check(false);
});
