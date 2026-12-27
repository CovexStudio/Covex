import {describe,it,expect} from 'vitest';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {hexToBytes} from '@noble/hashes/utils';
import {example,rule,simulationKeys,exportProject} from './logicProject.js';
import {buildProjectFunding,rehearseFunding,verifyRehearsal} from './logicFunding.js';
import {plannedContext,plannedTrace,plannedWire} from './plannedReplay.js';
import {genesisBroadcastBodyFor,kasText} from './claim/genesisPlan.js';
import {transactionIdFor} from '../wallet/core/broadcast.js';
import {projectContext} from './logicSpend.js';
import {encodeKaspaAddress} from './multiparty/kaspaAddress.js';
import {findBatchCoins,planProjectBatch,exportProjectBatch,readBatchProject} from './projectBatch.js';
import {openPartial,signMine} from './platform/cosign.js';
import {cosignBody,inspectCosign} from './platform/cosignReview.js';
import {previewSignPskt} from '../wallet/ext/signPskt.js';
import {sampleObservation} from './partialRecovery.fixture.js';
import {reviewPartial} from './partialRecovery.js';

const network='mainnet'; // local wire format only
const fixture=simulationKeys();
const exe=process.env.COVEX_TOCCATA_REPLAY2||'../backend/toccata-engine/target/debug/toccata-replay2';
const address=id=>encodeKaspaAddress(hexToBytes(fixture.pub[id]));
function project(name){
  const p=example(name,network);
  for(const a of p.actors)a.publicKey=fixture.pub[a.id];
  return p;
}
function setup(first=project('vault'),second=project('savings')){
  const sponsor=address('a'),recipient=address('d'),projects=[first,second],rows=[];
  for(const [i,p] of [...projects,null].entries()){
    const ctx=p&&projectContext(p,network);
    rows.push({address:ctx?.address||sponsor,outpoint:{transactionId:['51','72','93'][i].repeat(32),index:i},
      utxoEntry:{amount:['101000000','102000000','100000000'][i],blockDaaScore:'60000000'+i,
        scriptPublicKey:{version:0,scriptPublicKey:ctx?.program.lock||'20'+fixture.pub.a+'ac'},isCoinbase:false,covenantId:null}});
  }
  const point=i=>rows[i].outpoint.transactionId+':'+i;
  const config={network,sponsor,recipient,projects,feePoint:point(2),
    choices:[{point:point(0),branch:0,groups:[['c','a']]},{point:point(1),branch:0,groups:[['a']]}]};
  const fetchImpl=async(url,o)=>{
    expect(o.cache).toBe('no-store');
    expect(o.method??'GET').toBe('GET');
    const who=decodeURIComponent(String(url).split('/').at(-2));
    return Response.json(rows.filter(x=>x.address===who));
  };
  const lookup=()=>findBatchCoins(config,{fetchImpl});
  const evidence=id=>JSON.stringify({network,spendId:id,observation:sampleObservation(),coins:rows.map(({outpoint,utxoEntry:c})=>({
    unspent:true,blockDaaScore:c.blockDaaScore,
    txid:outpoint.transactionId,index:outpoint.index,amountSompi:c.amount,version:0,
    scriptHex:c.scriptPublicKey.scriptPublicKey,isCoinbase:false,covenantId:null}))});
  return {config,rows,fetchImpl,lookup,evidence};
}
function signedRequest(role,txJsonString,signInputs) {
  const {digests}=previewSignPskt({txJsonString,options:{signInputs}});
  return {signatures:digests.map(({index,sighashHex})=>({index,pubkeyHex:fixture.pub[role],
    signatureHex:fixture.sign(role,sighashHex).slice(0,128),scheme:'schnorr',sighashType:1}))};
}
async function approve(read,role,fetchImpl,allow=true){
  let consent=false;
  return signMine(read,{xonly:fixture.pub[role],fetchImpl,
    ask:async()=>{consent=allow;return consent;},
    wallet:{signTransactionInputs:async(tx,inputs)=>{
      expect(consent).toBe(true);
      for(const i of inputs){
        expect(!!i.p2sh).toBe(i.index<read.u.plan_inputs);
        expect(i.sighashType).toBe(1);
      }
      return signedRequest(role,tx,inputs);
    }}});
}
describe('Studio multi-input Co-sign export',()=>{
  it('pins two contract witnesses, a distinct fee coin, full payment and exact change to a confirmed spend ID',async()=>{
    const s=setup();
    const p=planProjectBatch(s.config,await s.lookup());
    expect(p.inputs).toHaveLength(3);
    expect(p.inputs.map(i=>i.sequence)).toEqual(['0','0','0']);
    expect(p.payment).toBe(203000000n);
    expect(p.fee).toBe(885000n);
    expect(p.change+p.fee).toBe(100000000n);
    expect(p.lock).toBe('700000000');
    expect(p.slots.map(x=>x.signer)).toEqual(['a','c','a','a'].map(id=>fixture.pub[id]));
    expect(p.slots.map(x=>x.offset)).toEqual([1,67,1,null]);
    await expect(exportProjectBatch(s.config,p,'',{fetchImpl:s.fetchImpl})).rejects.toThrow(/Confirm/);
    const copy=await exportProjectBatch(s.config,p,p.id,{fetchImpl:s.fetchImpl});
    const read=await openPartial(copy);
    expect(read.id).toBe(p.id);
    expect(read.complete).toBe(false);
    expect(inspectCosign(read).fee).toBe(p.fee);
    await expect(approve(read,'a',s.fetchImpl,false)).rejects.toThrow(/Declined/);
    const first=await approve(read,'a',s.fetchImpl);
    expect(first.signedNow).toBe(3);
    expect(first.r.stillNeeded).toBe(1);
    expect(()=>cosignBody(first.r,{checkOnly:true})).toThrow();
    const full=await approve(first.r,'c',s.fetchImpl);
    expect(full.r.complete).toBe(true);
    const body=cosignBody(full.r,{checkOnly:true});
    expect(body.check_only).toBe(true);
    expect(body.transaction.outputs.map(o=>o.amount)).toEqual(['203000000',String(p.change)]);
    let offline=reviewPartial(copy,s.evidence(p.id));
    for(const role of ['a','c']){
      const req=offline.request(fixture.pub[role]);
      const signatures=signedRequest(role,req.txJsonString,req.options.signInputs);
      offline=offline.merge(JSON.stringify({id:p.id,...signatures}));
    }
    const tx=offline.checkBody().transaction;
    expect(tx.outputs).toEqual(body.transaction.outputs);
    expect(tx.inputs.map(i=>i.previousOutpoint)).toEqual(body.transaction.inputs.map(i=>i.previousOutpoint));
    expect(tx.inputs.map(i=>i.signatureScript.length)).toEqual(body.transaction.inputs.map(i=>i.signatureScript.length));
  });
  it('preserves sompi above the safe Number range and accepts distinct outputs of one lock',async()=>{
    const s=setup(project('vault'),project('vault'));
    s.config.choices[1].branch=1;
    s.config.choices[1].groups=[['d']];
    s.rows[0].utxoEntry.amount='9007199254740993';
    const records=await s.lookup();
    expect(records.size).toBe(2);
    const p=planProjectBatch(s.config,records);
    expect(p.payment).toBe(9007199254740993n+102000000n);
    expect(p.slots.map(x=>x.signer)).toEqual(['a','c','d','a'].map(id=>fixture.pub[id]));
    expect(p.change+p.fee).toBe(100000000n);
    expect(p.fee).toBeLessThan(2500000n);
    s.config.projects.push(s.config.projects[0],s.config.projects[0],s.config.projects[0]);
    await expect(s.lookup()).rejects.toThrow(/two to four/);
  });
  it('drops stale selections and refuses a changed plan, ambiguous evidence, missing coins or changed branches',async()=>{
    for(const edit of [
      s=>{s.rows[0].utxoEntry.blockDaaScore='3';},s=>{s.rows[1].utxoEntry.amount='42000000';},
      s=>{s.rows[0].utxoEntry.amount=2;},s=>{s.rows[0].utxoEntry.scriptPublicKey.version=1;},
      s=>{s.rows[1].utxoEntry.isCoinbase=true;},s=>{s.rows[1].utxoEntry.covenantId='ab'.repeat(32);},
      s=>{s.rows[0].reorged=true;},s=>{s.rows[2].spent=true;},s=>{s.rows[0].utxoEntry.pending=true;},
      s=>{s.rows[2].utxoEntry.scriptPublicKey.scriptPublicKey='20'+fixture.pub.c+'ac';},
      s=>{s.rows.push(s.rows[1]);},s=>{s.rows.shift();},s=>{s.config.recipient=address('b');},
      s=>{s.config.choices[0].groups=[['a','b']];},s=>{s.config.projects[1].paths[0].rules[0].value='5555';},
    ]){
      const s=setup(),p=planProjectBatch(s.config,await s.lookup(),1);
      edit(s);
      await expect(exportProjectBatch(s.config,p,p.id,{fetchImpl:s.fetchImpl})).rejects.toThrow();
    }
  });
  it('blocks unsupported condition types and underfunded or duplicated coins',async()=>{
    for(const op of ['pay','amount','feeCap','renew','minOutput','maxOutput','secret','sha256']){
      const p=project('vault');p.paths[0].rules.push(rule(op));
      const s=setup(p),records=await s.lookup();
      expect(()=>planProjectBatch(s.config,records)).toThrow(/separate review/);
    }
    const s=setup(project('vault'),project('vault')),records=await s.lookup();
    s.config.choices[1]={...s.config.choices[0]};
    expect(()=>planProjectBatch(s.config,records)).toThrow(/different outpoint/);
    const t=setup();
    t.rows[2].utxoEntry.amount='5100000';
    const low=await t.lookup();
    expect(()=>planProjectBatch(t.config,low)).toThrow(/larger fee coin/);
    const archive=exportProject(project('savings'));
    expect(()=>readBatchProject(archive.replace('Alice','Eve'),network)).toThrow(/unmodified/);
    expect(()=>readBatchProject(archive,'testnet')).toThrow();
    await expect(findBatchCoins(t.config,{signal:AbortSignal.abort(),fetchImpl:t.fetchImpl})).rejects.toThrow();
    await expect(findBatchCoins(t.config,{fetchImpl:()=>Response.json({},{status:429})})).rejects.toThrow(/busy/);
  });
  it('requires explicit quorum members without duplicate or unknown roles',async()=>{
    const s=setup(),records=await s.lookup();
    for(const selection of [[],['a'],['a','a'],['a','c','b'],['x','c']]){
      s.config.choices[0].groups=[selection];
      expect(()=>planProjectBatch(s.config,records)).toThrow(/required participants/);
    }
    const t=project('vault');t.paths[0].rules.push(rule('approve'));
    const repeat=setup(t),coins=await repeat.lookup();
    repeat.config.choices[0].groups=[['a'],['a','c']];
    expect(()=>planProjectBatch(repeat.config,coins)).toThrow(/only once/);
  });
});
function wire(plan,body,index){
  const n=(v,len)=>{const a=Buffer.alloc(8);a.writeBigUInt64LE(BigInt(v));return a.subarray(0,len);};
  const b=h=>Buffer.from(h,'hex');
  const data=h=>Buffer.concat([n(h.length/2,4),b(h)]);
  const tx=body.transaction;
  return Buffer.concat([n(tx.version,2),n(tx.lockTime,8),n(0,4),n(tx.inputs.length,2),...tx.inputs.flatMap((i,k)=>{
    const prev=plan.u.tx.inputs[k].utxo;
    return [b(i.previousOutpoint.transactionId),n(i.previousOutpoint.index,4),n(i.sequence,8),n(i.sigOpCount,1),
      n(1,1),n(i.computeBudget,2),data(i.signatureScript),n(prev.amount,8),n(0,2),data(prev.scriptPublicKey.slice(4)),
      n(prev.blockDaaScore??1,8),n(0,1),n(0,1)];
  }),n(tx.outputs.length,2),...tx.outputs.flatMap(o=>[n(o.amount,8),n(0,2),data(o.scriptPublicKey.scriptPublicKey),n(0,1)]),n(index,2)]);
}
function replay(buffer,ok){
  const run=spawnSync(exe,['replay2',Buffer.from(buffer).toString('hex')],{timeout:5000,stdio:'pipe',env:{}});
  expect(run.status).toBe(ok?0:1);
  if(!ok)expect(String(run.stderr)).toMatch(/^(VerifyError|EvalFalse|EqualVerify|NumEqualVerify|NullFail|CheckSigVerify|CheckMultiSigVerify|InvalidStackOperation|UnsatisfiedLockTime|InvalidSignature)/);
}
it.skipIf(!existsSync(exe))('native v1 execution through Co-sign and offline for both selectors, mixed scripts and the actual fee input',async()=>{
  for(const branch of [0,1]){
    const other=project('custom');
    other.paths[0].rules=[rule('time'),rule('delay'),rule('quorum'),{type:'approve',who:'d'}];
    const s=setup(project('vault'),other);
    s.config.choices[1].groups=[['d'],['b','c']];
    if(branch){s.config.choices[0].branch=1;s.config.choices[0].groups=[['d']];}
    const p=planProjectBatch(s.config,await s.lookup());
    expect(p.inputs[1].sequence).toBe('36000');
    const copy=await exportProjectBatch(s.config,p,p.id,{fetchImpl:s.fetchImpl});
    let read=await openPartial(copy);
    let offline=reviewPartial(copy,s.evidence(p.id));
    for(const id of ['a','b','c','d']){
      if(!offline.signers.includes(fixture.pub[id]))continue;
      const req=offline.request(fixture.pub[id]);
      const signatures=signedRequest(id,req.txJsonString,req.options.signInputs);
      offline=offline.merge(JSON.stringify({id:p.id,...signatures}));
      read=(await approve(read,id,s.fetchImpl)).r;
    }
    for(const body of [offline.checkBody(),cosignBody(read,{checkOnly:true})]){
      expect(body.check_only).toBe(true);
      for(const index of [0,1,2]){
        replay(wire(read,body,index),true);
        const changed=structuredClone(body);
        changed.transaction.outputs[0].amount='100000000';
        replay(wire(read,changed,index),false);
      }
      const wrong=structuredClone(body),leg=wrong.transaction.inputs[1];
      leg.signatureScript=leg.signatureScript.slice(132);
      replay(wire(read,wrong,1),false);
    }
  }
});

function restricted({exact=false,pay='d',low='190000000',high='202999999'}={}){
  const first=project('vault'),other=project('savings');
  first.paths[0].rules.push({type:'pay',who:'d'},{type:'minOutput',value:low});
  other.paths[0].rules.push(rule('delay'),{type:'pay',who:pay},{type:'maxOutput',value:high});
  if(exact)other.paths[0].rules.push({type:'amount',value:'200000000'});
  const s=setup(first,other);
  s.rows.pop();
  s.config.mode='deduct';
  s.config.feePoint='';
  return s;
}
function split(){
  const s=setup();
  s.config.mode='split';
  s.config.recipient='';
  s.config.allocations=[{address:address('d'),amountSompi:'111000000'},{address:address('b'),amountSompi:'92000000'}];
  return s;
}

describe('Multi-project payments',()=>{
  it('honors script-constrained destinations and upper and lower bounds on the one combined output',async()=>{
    const s=restricted();
    const records=await s.lookup();
    expect(records.size).toBe(2);
    expect(records.has(s.config.sponsor)).toBe(false);
    const p=planProjectBatch(s.config,records);
    expect(p.payment+p.fee).toBe(203000000n);
    expect(p.change).toBe(0n);
    expect(p.inputs.map(i=>i.sequence)).toEqual(['0','36000']);
    expect(p.recipients[0].address).toBe(address('d'));
    expect(p.recipients).toHaveLength(1);
    expect(p.inputs).toHaveLength(2);
    expect(p.slots.map(x=>x.signer)).toEqual(['a','c','a'].map(id=>fixture.pub[id]));
    for(const [delta,reason] of [
      [{recipient:address('c')},/differs/],[{sponsor:address('d')},/required signer/],
      [{mode:'wallet'},/one output/],[{feePoint:'anything'},/fee coin/],
      [{allocations:[]},/Remove the split/]
    ])expect(()=>planProjectBatch({...s.config,...delta},records)).toThrow(reason);
    for(const opts of [{low:'203000000'},{high:'190000000'},{pay:'b'}]){
      const conflict=restricted(opts),coins=await conflict.lookup();
      expect(()=>planProjectBatch(conflict.config,coins)).toThrow(/does not permit|different recipients/);
    }
    const bounded=project('vault');
    bounded.paths[0].rules.push(rule('feeCap'));
    const single=setup(bounded);
    single.config.mode='deduct';
    single.config.feePoint='';
    const coins=await single.lookup();
    expect(()=>planProjectBatch(single.config,coins)).toThrow(/separate review/);
  });
  it('only accepts an exact payment when the difference equals the fee',async()=>{
    const s=restricted({exact:true});
    s.rows[0].utxoEntry.amount='98730000';
    const p=planProjectBatch(s.config,await s.lookup());
    expect(p.payment).toBe(200000000n);
    expect(p.fee).toBe(730000n);
    for(const delta of [-1n,1n]){
      s.rows[0].utxoEntry.amount=String(p.total-102000000n+delta);
      const coins=await s.lookup();
      expect(()=>planProjectBatch(s.config,coins)).toThrow(/does not permit/);
    }
  });
  it('can preserve a four-way division with exact sompi beyond Number precision',async()=>{
    const s=split();
    s.rows[0].utxoEntry.amount='9007199254740993';
    s.config.allocations=['a','b','c','d'].map((id,i)=>({
      address:address(id),amountSompi:['9007199254740993','50000000','27000000','25000000'][i]
    }));
    const plan=planProjectBatch(s.config,await s.lookup());
    expect(plan.payment).toBe(9007199254740993n+102000000n);
    const copy=await exportProjectBatch(s.config,plan,plan.id,{fetchImpl:s.fetchImpl});
    const offline=reviewPartial(copy,s.evidence(plan.id));
    expect(offline.outputs.map(o=>o.value)).toEqual([...s.config.allocations.map(o=>o.amountSompi),String(plan.change)]);
    expect(offline.outputs.map(o=>o.address)).toEqual([...s.config.allocations.map(o=>o.address),s.config.sponsor]);
  });
  it('requires an exact allocation with distinct keys, bounded amounts and separately funded change',async()=>{
    const s=split(),records=await s.lookup();
    const p=planProjectBatch(s.config,records);
    expect(p.payment).toBe(203000000n);
    expect(p.change+p.fee).toBe(100000000n);
    expect(p.fee).toBe(930000n);
    expect(p.recipients.map(r=>r.value)).toEqual([111000000n,92000000n]);
    const [a,b]=s.config.allocations;
    for(const invalid of [[a],[a,b,b,b,a],[a,{...b,address:a.address}],[a,{...b,address:'bad'}],
      ...['91999999','92000001','-5','0','0.92',92000000,'1'].map(amountSompi=>[a,{...b,amountSompi}])]){
      expect(()=>planProjectBatch({...s.config,allocations:invalid},records)).toThrow();
    }
    s.config.allocations.reverse();
    await expect(exportProjectBatch(s.config,p,p.id,{fetchImpl:s.fetchImpl})).rejects.toThrow(/changed/);
    s.config.allocations=[{...a,amountSompi:'50000000'},{...b,amountSompi:'51000000'}];
    s.config.projects.pop();s.config.choices.pop();
    const one=planProjectBatch(s.config,await s.lookup());
    expect(one.inputs).toHaveLength(2);
    expect(one.payment).toBe(101000000n);
  });
});

// Give each altered synthetic transaction new, valid fixture signatures.
// This isolates the actual script condition from SIGHASH_ALL rejection.
function signedVariant(read,body,edit){
  const variant=structuredClone(body),tx=structuredClone(read.u.tx);
  expect(read.u.plan_inputs).toBe(tx.inputs.length);
  edit(variant.transaction);
  tx.outputs=variant.transaction.outputs.map(o=>({value:o.amount,scriptPublicKey:'0000'+o.scriptPublicKey.scriptPublicKey}));
  tx.inputs.forEach((i,n)=>{i.sequence=String(variant.transaction.inputs[n].sequence);});
  for(const slot of read.slots){
    const role=Object.keys(fixture.pub).find(id=>fixture.pub[id]===slot.signer);
    const req=signedRequest(role,JSON.stringify(tx),[{index:slot.input,p2sh:true,sighashType:1}]);
    const input=variant.transaction.inputs[slot.input],start=slot.offset*2;
    input.signatureScript=input.signatureScript.slice(0,start)+req.signatures[0].signatureHex+'01'+input.signatureScript.slice(start+130);
  }
  return variant;
}
it.skipIf(!existsSync(exe))('native payout execution distinguishes required conditions from the distribution chosen by signers',async()=>{
  for(const s of [restricted(),restricted({exact:true}),split()]){
    const exact=s.config.projects[1].paths[0].rules.some(r=>r.type==='amount');
    if(exact)s.rows[0].utxoEntry.amount='98730000';
    const p=planProjectBatch(s.config,await s.lookup());
    const copy=await exportProjectBatch(s.config,p,p.id,{fetchImpl:s.fetchImpl});
    let read=await openPartial(copy),offline=reviewPartial(copy,s.evidence(p.id));
    for(const role of ['a','c']){
      const req=offline.request(fixture.pub[role]);
      offline=offline.merge(JSON.stringify({id:p.id,...signedRequest(role,req.txJsonString,req.options.signInputs)}));
      read=(await approve(read,role,s.fetchImpl)).r;
    }
    const final=cosignBody(read,{checkOnly:true});
    for(const body of [offline.checkBody(),final]){
      expect(body.check_only).toBe(true);
      for(const i of body.transaction.inputs.keys())replay(wire(read,body,i),true);
    }
    if(s.config.mode==='split'){
      const changed=structuredClone(final);
      changed.transaction.outputs.reverse();
      for(const i of final.transaction.inputs.keys())replay(wire(read,changed,i),false);
      continue;
    }
    const verify=(edit,pass)=>{
      const changed=signedVariant(read,final,edit);
      pass.forEach((ok,i)=>replay(wire(read,changed,i),ok));
    };
    verify(t=>{t.outputs[0].amount='199999999';},[true,!exact]);
    verify(t=>{t.outputs[0].amount='189999999';},[false,!exact]);
    verify(t=>{t.outputs[0].scriptPublicKey.scriptPublicKey='20'+fixture.pub.b+'ac';},[false,false]);
    verify(t=>{t.inputs[1].sequence=35999;},[true,false]);
    verify(t=>{t.outputs.push({...t.outputs[0],amount:'1'});},[false,false]);
    if(!exact)verify(t=>{t.outputs[0].amount='203000000';},[true,false]);
  }
});

it.skipIf(!existsSync(exe))('funds two spendable typed projects and combines their real synthetic outpoints',async()=>{
  const s=restricted({low:'70000000',high:'204000000'});
  let exits=0;
  for(const [i,p] of s.config.projects.entries()){
    const amount=kasText(s.rows[i].utxoEntry.amount);
    const receipts=await rehearseFunding(p,network,amount,{fetchImpl:async(url,options)=>{
      expect(url).toMatch(/script\/scenario$/);
      const req=JSON.parse(options.body);
      replay(plannedWire(req),true);
      replay(plannedWire(req,true),false);
      exits++;
      return Response.json({broadcast:false,context:plannedContext,result:'accepted',missing:'rejected',
        trace:plannedTrace(req),missing_trace:plannedTrace(req,true)});
    }});
    const coins=[{txid:(i?'ad':'f3').repeat(32),index:i,amount:200000000n,daa:'500000000'}];
    const plan=verifyRehearsal(buildProjectFunding({project:p,amount,coins,xonly:fixture.pub.a,network}),receipts);
    const sigs=signedRequest('a',plan.txJsonString,[{index:0,sighashType:1}]);
    const funded=genesisBroadcastBodyFor(plan,sigs);
    expect(funded.check_only).toBe(true);
    replay(wire({u:plan},funded,0),true);
    const first=funded.transaction.outputs[0];
    expect(first.amount).toBe(s.rows[i].utxoEntry.amount);
    expect(first.scriptPublicKey).toEqual(s.rows[i].utxoEntry.scriptPublicKey);
    const transactionId=transactionIdFor(funded);
    s.rows[i].outpoint={transactionId,index:0};
    s.config.choices[i].point=transactionId+':0';
  }
  expect(exits).toBe(3);
  const review=planProjectBatch(s.config,await s.lookup());
  const copy=await exportProjectBatch(s.config,review,review.id,{fetchImpl:s.fetchImpl});
  let read=await openPartial(copy);
  for(const id of ['a','c'])read=(await approve(read,id,s.fetchImpl)).r;
  const body=cosignBody(read,{checkOnly:true});
  expect(body.check_only).toBe(true);
  expect(body.transaction.outputs).toHaveLength(1);
  expect(body.transaction.inputs.map(i=>i.previousOutpoint)).toEqual(s.rows.map(r=>r.outpoint));
  for(const index of [0,1])replay(wire(read,body,index),true);
});
