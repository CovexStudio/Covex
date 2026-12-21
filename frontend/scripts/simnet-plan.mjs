// Test-only transaction factory. Reads one synthetic simnet outpoint on stdin.
// No provider, wallet storage, network submission or mainnet address handling.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { rawObservation } from '../src/lib/rawObservation.js';
import { authorObservation } from '../src/lib/observerCondition.js';
import { redeemMultisig } from '../src/lib/composer/redeem.js';
import { ARGENT_COUNTER, ARGENT_COUNTER_CTOR, ARGENT_COUNTER_SILVER } from '../src/lib/argentProbe.js';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as sdk from '@onekeyfe/kaspa-wasm/kaspa.js';
import { prepareCosignPlan } from '../src/lib/platform/advancedSpend.js';
import { genesisCovenantId } from '../src/lib/gamePlay.js';
import { p2shSpkHex, p2pkSpkHex } from '../src/lib/platform/codec.js';
import { push, scriptNum } from '../src/lib/platform/covenantKit.js';
import { transactionIdFor } from '../src/wallet/core/broadcast.js';
import { signPsktWithKey } from '../src/wallet/ext/signPskt.js';
import { signingRequestFile, importSignatureReply } from '../src/lib/platform/cosignExchange.js';

const seed=JSON.parse(readFileSync(0,'utf8'));
assert.equal(seed.network,'simnet');
assert.equal(seed.value,'5000000000');
sdk.initSync({module:readFileSync('node_modules/@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin')});
const key=n=>sha256(new TextEncoder().encode('simnet fixture '+n));
const pub=n=>bytesToHex(schnorr.getPublicKey(key(n)));
const script=hex=>p2shSpkHex(hexToBytes(hex));
const address=hex=>sdk.addressFromScriptPublicKey('0000'+hex,'simnet').toString();
const outputs=['484000000','490000000'].map((value_sompi,i)=>{
  const redeem_hex='016eb0'+p2pkSpkHex(pub(i));
  return {value_sompi,redeem_hex,script_public_key_hex:script(redeem_hex)};
});
const locks=outputs.map(({script_public_key_hex:lock,value_sompi},i)=>{
  const n=i?'51':'00';
  return '00cf'+n+'d588'+n+'c3'+bytesToHex(push(hexToBytes('0000'+lock)))+'88'+n+'c2'+bytesToHex(push(scriptNum(value_sompi)))+'9d';
}).join('');
const redeem='0164b000cb529d'+locks+'51';
const id=genesisCovenantId(seed.txid,seed.index,[[0,'977000000',script(redeem)]]);
const binding=i=>({covenant_id:id,authorizing_input:i});
const input=(transaction_id,index,value_sompi,redeem_hex)=>({
  previous_outpoint:{transaction_id,index},value_sompi,redeem_hex,compute_budget:60,sequence:'0',unlocking_args:[],
});
const txs=[];
function add(plan,roles=[]) {
  let result=prepareCosignPlan({plan});
  const replies=roles.map(n=>{
    const {signedJson}=signPsktWithKey({...signingRequestFile(result.read,pub(n)),privateKey:key(n)});
    return {signedJson,id:result.read.id};
  });
  for (const [i,n] of roles.entries()){
    const reopened=prepareCosignPlan({plan:structuredClone(result.partial)});
    const next=importSignatureReply(reopened.read,pub(n),JSON.stringify(replies[i]));
    result=prepareCosignPlan({plan:{...result.partial,sigs:next.sigs}});
  }
  assert.equal(result.body.check_only,true);
  const txid=transactionIdFor(result.body);
  txs.push({txid,tx:result.body.transaction,mass:result.shape.storage,outputs:plan.outputs.map(o=>address(o.script_public_key_hex))});
  return txid;
}
function continuationCases() {
  const genesis=add({inputs:[input(seed.txid,seed.index,seed.value,'51')],outputs:[
    {script_public_key_hex:script(redeem),value_sompi:'977000000',covenant:binding(0)},
    {script_public_key_hex:p2pkSpkHex(pub(2)),value_sompi:'4020000000'}]});
  const split=add({inputs:[{...input(genesis,0,'977000000',redeem),covenant_id:id}],
    outputs:outputs.map(o=>({...o,covenant:binding(0)})),lock_time:'100'});
  const order=seed.interleaved ? [0,2,1] : [0,1,2];
  add({
    inputs:outputs.map((o,i)=>({...input(split,i,o.value_sompi,o.redeem_hex),covenant_id:id,unlocking_args:[{signer:pub(i)}]})),
    fee_inputs:[{previous_outpoint:{transaction_id:genesis,index:1},value_sompi:'4020000000',signer:pub(2),compute_budget:11,sequence:'0'}],
    ...(seed.interleaved ? {input_order:order,payload_hex:'0001aaff'} : {}),
    outputs:[...outputs.map((o,i)=>({...o,covenant:binding(order.indexOf(i))})),{script_public_key_hex:p2pkSpkHex(pub(2)),value_sompi:'4017000000'}],lock_time:'110',
  },[0,2,1]);
  if (seed.interleaved) {
    const tx=txs[2].tx;
    assert.deepEqual(tx.inputs.map(i=>i.previousOutpoint.transactionId),[split,genesis,split]);
    assert.equal(tx.outputs[1].covenant.authorizingInput,2);
    assert.equal(tx.payload,'0001aaff');
  }
  return {id,txs};
}

function publicWitnessCases() {
  // Public synthetic data only. Relative DAA delay 3, then SHA256 equality.
  const phrase='cafebeef';
  const redeem='53b1a820'+bytesToHex(sha256(hexToBytes(phrase)))+'87';
  const funding=add({inputs:[input(seed.txid,seed.index,seed.value,'51')],outputs:[
    {script_public_key_hex:script(redeem),value_sompi:'3000000000'},
    {script_public_key_hex:p2pkSpkHex(pub(2)),value_sompi:'1997000000'},
  ]});
  function spend(sequence) {
    add({
      inputs:[{...input(funding,0,'3000000000',redeem),sequence,unlocking_args:[phrase]}],
      fee_inputs:[{previous_outpoint:{transaction_id:funding,index:1},value_sompi:'1997000000',signer:pub(2)}],
      input_order:[1,0],
      outputs:[{script_public_key_hex:p2pkSpkHex(pub(1)),value_sompi:'4994000000'}],
    },[2]);
    assert.equal(txs.at(-1).tx.inputs[0].previousOutpoint.index,1);
  }
  spend('2');
  const early=txs.pop();
  spend('3');
  return {txs,early};
}

function compiledCases() {
  const work=process.env.COVEX_SIM_WORK;
  const bytes=n=>({kind:'bytes',value:Array.from(hexToBytes(pub(n)))});
  const number=value=>({kind:'int',value});
  const slot=n=>({signer:pub(n)});
  const source=name=>'../conformance/corpus/'+name+'.sil';
  function compile(path,ctor,entry) {
    const args=join(work,'args.json');
    writeFileSync(args,JSON.stringify(ctor));
    const data=execFileSync(process.env.SILVERC_PATH,[path,'--ctor',args,'--stdout']);
    const {compiled,entries}=Object.values(JSON.parse(data).contracts)[0];
    const selector=entries[entry].dispatch_tag;
    assert.match(selector,/^[a-f0-9]{8}$/);
    return {redeem:bytesToHex(Uint8Array.from(compiled.bytecode)),selector};
  }
  const argent=join(work,'Counter.ag');
  const lowered=join(work,'argent');
  writeFileSync(argent,ARGENT_COUNTER);
  execFileSync(process.env.ARGENTC_PATH,['build',argent,'--out',lowered],{stdio:'pipe'});
  const generated=join(lowered,'sil','Counter.sil');
  assert.equal(readFileSync(generated,'utf8'),ARGENT_COUNTER_SILVER);
  const two=[bytes(0),bytes(1)];
  const escrow=entry=>compile(source('c12_refund_after_timeout'),[...two,number(395000000),number(395000000),number(3)],entry);
  // Exercise precisely the source emitted by Add Oracle, including dispatch and witnesses.
  const oracleValues={owner:pub(0), providers:[pub(1),pub(2),pub(3)].join('\n'),required:'2',
    event:'delivery.24',outcome:'released',context:'order-471',fallback:true,recoveryKey:pub(4),recoveryDaa:'100'};
  function observation(overrides={},network='simnet') {
    const result=(seed.raw?rawObservation:authorObservation)({source:'',argent:seed.argent,network,values:{...oracleValues,...overrides}});
    assert(result.ok,result.error);
    return result;
  }
  let observationPath=join(work,'Observed.sil');
  if(seed.argent) {
    const path=join(work,'Guard.ag');
    const lowered=join(work,'guard-output');
    writeFileSync(path,observation().source);
    execFileSync(process.env.ARGENTC_PATH,['build',path,'--out',lowered],{stdio:'pipe'});
    observationPath=join(lowered,'sil','Guard.sil');
  } else if(!seed.raw)writeFileSync(observationPath,observation().source);
  const oracle=entry=>seed.raw ? {redeem:observation().hex,selector:entry==='spend'?'01':''} : compile(observationPath,[],entry);
  const witness=(n,obs=observation())=>bytesToHex(schnorr.sign(hexToBytes(obs.digest),key(n)));
  const signed=oracle('spend');
  const recovered=oracle('recover');
  assert.equal(signed.redeem,recovered.redeem);
  const refusals=[];
  const cases=[
    ['signature',compile(source('c01_single_entry'),[bytes(0)],'release'),[slot(0)],[0]],
    ['joint branch',compile(source('c02_multi_entry'),[...two,bytes(2)],'jointRelease'),[slot(0),slot(1)],[1,0]],
    ['all three',compile(source('c03_multi_party_threshold'),[...two,bytes(2)],'approveAll'),[slot(0),slot(1),slot(2)],[0,2,1]],
    ['joint escrow',escrow('complete'),[slot(0),slot(1)],[1,0]],
    ['timeout recovery',escrow('recover'),[slot(0)],[0]],
    ['Argent hold',compile(generated,ARGENT_COUNTER_CTOR,'hold'),[],[]],
    ['native two of three',{redeem:bytesToHex(redeemMultisig([pub(0),pub(1),pub(2)],2))},[slot(0),slot(2)],[2,0]],
    ['signed outcome',signed,[slot(0),witness(1),witness(3),'02'],[0]],
    ['timed key',recovered,[slot(4)],[4]],
  ];
  // The common funding transaction and each spend reserve 3,000,000 test sompi.
  const values=['997000000','400000000','400000000','800000000','800000000','800000000','400000000','200000000','200000000'];
  assert.equal(values.length,cases.length);
  let negative;
  const funding=add({inputs:[input(seed.txid,seed.index,seed.value,'51')],
    outputs:cases.map(([,c],i)=>({script_public_key_hex:script(c.redeem),value_sompi:values[i]}))});
  for (const [i,[name,{redeem,selector},args,signers]] of cases.entries()) {
    const coin=input(funding,i,values[i],redeem);
    coin.unlocking_args=selector!==undefined?[...args,selector]:args;
    if(name==='all three'){
      // In the pinned compiler a sig parameter must contain 65 bytes, even on a counted branch.
      const counted=compile(source('c03_multi_party_threshold'),[...two,bytes(2)],'approveTwo');
      assert.equal(counted.redeem,redeem);
      const invalid={...coin,unlocking_args:[slot(0),'',slot(2),counted.selector]};
      add({inputs:[invalid],outputs:[{script_public_key_hex:p2pkSpkHex(pub(0)),value_sompi:'397000000'}]},[0,2]);
      negative=txs.pop();
    }
    const refund=name==='timeout recovery';
    if(refund)coin.sequence='3';
    const payout=refund?['395000000','402000000']:[String(BigInt(values[i])-3000000n)];
    const transfer={inputs:[coin],outputs:payout.map((value_sompi,j)=>({script_public_key_hex:p2pkSpkHex(pub(j)),value_sompi}))};
    if(name==='timed key')transfer.lock_time='100';
    function deny(label,unlock,role=0,lock_time=transfer.lock_time,reason='verification failed') {
      add({...transfer,lock_time,inputs:[{...coin,unlocking_args:[slot(role),...unlock,selector]}]},[role]);
      refusals.push({label,reason,row:txs.pop()});
    }
    if(name==='signed outcome'){
      const a=witness(1),b=witness(3);
      deny('wrong provider',[a,witness(2),'02']);
      deny('duplicated signature',[a,a,'02']);
      deny('wrong outcome',[a,witness(3,observation({outcome:'denied'})),'02']);
      deny('wrong event',[a,witness(3,observation({event:'delivery.25'})),'02']);
      deny('different contract reference',[a,witness(3,observation({context:'order-472'})),'02']);
      deny('foreign network',[a,witness(3,observation({},'devnet')),'02']);
      deny('wrong group',[a,b,'03']);
      deny('wrong owner',[a,b,'02'],2,undefined,seed.raw?'false stack entry':'verification failed');
      deny('insufficient signatures',[a,'','02'],0,undefined,seed.raw?'malformed signature':'verification failed');
      deny('missing signature',[a,'02'],0,undefined,seed.raw?'verification failed':'pick at an invalid location');
    }
    if(name==='timed key'){
      deny('before recovery',[],4,'99','Unsatisfied lock time');
      deny('unauthorized recovery',[],0,'100',seed.raw?'false stack entry':'verification failed');
    }
    add(transfer,signers);
    txs.at(-1).label=name;
  }
  return {txs,negative,refusals};
}

console.log(JSON.stringify(seed.compile ? compiledCases() : seed.witness ? publicWitnessCases() : continuationCases()));
