import { describe,it,expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { example,rule,simulationKeys,importProject,exportProject } from './logicProject.js';
import { assembleSpend,buildProjectSpend,exactExitTarget } from './logicSpend.js';
import { assessFunding,buildProjectFunding,rehearseFunding,verifyRehearsal } from './logicFunding.js';
import { plannedContext,plannedTrace,plannedWire } from './plannedReplay.js';
import { terms,readAgreement,encodeAgreement } from './projectAgreement.js';
import { genesisBroadcastBodyFor,kasText } from './claim/genesisPlan.js';
import { previewSignPskt } from '../wallet/ext/signPskt.js';
import { transactionIdFor } from '../wallet/core/broadcast.js';

// Serialized network label only. Every coin, signer and receipt is synthetic.
const network='mainnet',keys=simulationKeys();
const exe=process.env.COVEX_TOCCATA_REPLAY2||'../backend/toccata-engine/target/debug/toccata-replay2';
const native=it.skipIf(!existsSync(exe));
const coins=[{txid:'43'.repeat(32),index:1,amount:60000000n},{txid:'ab'.repeat(32),index:3,amount:60000000n}];
const options={network,coins,xonly:keys.pub.a};
const bind=project=>{
  for(const a of project.actors)a.publicKey=keys.pub[a.id];
  return project;
};
function projectWithExit(){
  const p=bind(example('vault',network));
  p.paths[0]={label:'Pay Bob',rules:[rule('pay'),rule('amount'),rule('feeCap'),rule('quorum')]};
  return p;
}
function multiplePayments(){
  const p=projectWithExit();
  p.paths[0].rules[3]=rule('approve');
  const alt=structuredClone(p.paths[0]);alt.rules[0].who='c';
  p.paths.splice(1,0,alt);
  p.paths[2].rules=[rule('delay'),rule('quorum')];
  return p;
}
function fixedDeposit(p){return kasText(assessFunding(p,network).exact.input);}
function receipt(req){
  return {broadcast:false,context:plannedContext,result:'accepted',missing:'rejected',
    trace:plannedTrace(req),missing_trace:plannedTrace(req,true)};
}
const fake=async(url,o)=>Response.json(receipt(JSON.parse(o.body)));

describe('Exact deposits across all withdrawal paths',()=>{
  it('pins the payment and locked amount to the quote in the proposal, review and rehearsal',async()=>{
    const project=projectWithExit(),amount=fixedDeposit(project);
    const {exact,program}=assessFunding(project,network);
    expect(exact.fixed).toEqual([0]);
    expect(exact.fallback).toBe(1);
    expect(BigInt(exact.input)).toBe(exactExitTarget(program.paths[0],program.redeem));
    const args={...options,project,amount};
    const plan=buildProjectFunding(args);
    expect(plan.tx.inputs).toHaveLength(2);
    expect(plan.tx.outputs[0].value).toBe(exact.input);
    expect(plan.exits[0].value).toBe('99000000');
    expect(BigInt(plan.exits[0].fee)+99000000n).toBe(plan.amountSompi);
    expect(plan.feeSompi+plan.amountSompi+plan.changeSompi).toBe(120000000n);
    const round='01'.repeat(32);
    const proposal=terms(project,network,amount,round);
    expect(readAgreement(encodeAgreement(proposal,[]),network).proposal.digest).toBe(proposal.digest);
    let calls=0;
    for(const delta of [-1n,1n]){
      const other=kasText(plan.amountSompi+delta);
      expect(()=>terms(project,network,other,round)).toThrow(/requires exactly/);
      expect(()=>buildProjectFunding({...args,amount:other})).toThrow(/requires exactly/);
      await expect(rehearseFunding(project,network,other,{fetchImpl:()=>{calls++;}})).rejects.toThrow(/requires exactly/);
    }
    expect(calls).toBe(0);
    const checked=await rehearseFunding(project,network,amount,{fetchImpl:fake});
    expect(verifyRehearsal(plan,checked)).toBe(plan);
    for(const change of [
      p=>{p.tx.outputs[0].value='99000000';p.txJsonString=JSON.stringify(p.tx);},
      p=>{p.tx.outputs[0].scriptPublicKey='000051';p.txJsonString=JSON.stringify(p.tx);},
      p=>{p.tx.outputs[1].scriptPublicKey='000051';p.txJsonString=JSON.stringify(p.tx);},
      p=>{p.feeSompi++;},p=>{p.changeSompi--;},p=>{p.tx.inputs.pop();p.txJsonString=JSON.stringify(p.tx);},
      p=>{p.txJsonString='{}';},p=>{p.exits.pop();},p=>{p.exits[1].fee='1';}
    ]){
      const mutated=structuredClone(plan);
      change(mutated);
      expect(()=>verifyRehearsal(mutated,checked)).toThrow(/review differs/);
    }
  });
  it('rejects unknown recipients, dependent withdrawals, preimages, capped fallback and incompatible amounts',()=>{
    for(const mutate of [
      p=>{p.paths.pop();},p=>{p.paths[0].rules.shift();},
      p=>{p.paths[1].rules=[rule('approve')];},p=>{p.paths[1].rules.push(rule('feeCap'));},
      p=>{p.paths[1].rules.push(rule('sha256'));},p=>{p.paths[1].rules.push(rule('secret'));},
      p=>{p.paths[1].rules.push(rule('pay'));},p=>{p.paths[0].rules[2].value='1';},
      p=>{p.paths[0].rules[1].value='100000';},
      p=>{const alt=structuredClone(p.paths[0]);alt.rules[1].value='60000000';p.paths.push(alt);},
      p=>{p.paths.push({label:'Extra',rules:[{...rule('minOutput'),value:'101000000'},rule('approve')]});},
    ]){
      const p=projectWithExit();mutate(p);
      expect(()=>assessFunding(p,network)).toThrow();
    }
    expect(()=>assessFunding(bind(example('restricted',network)),network)).toThrow(/separate signed withdrawal/);
  });
  it('retains exact integer precision above Number.MAX_SAFE_INTEGER across plan, review and proposal',()=>{
    const project=projectWithExit();
    project.paths[0].rules[1].value='9007199254740993';
    const amount=fixedDeposit(project);
    const funding=buildProjectFunding({...options,project,amount,coins:[{...coins[0],amount:9007199454740993n}]});
    expect(funding.exits[0].value).toBe('9007199254740993');
    expect(BigInt(funding.exits[0].fee)+9007199254740993n).toBe(funding.amountSompi);
    expect(terms(project,network,amount,'02'.repeat(32)).amount).toBe(amount);
  });
  it('can fit two distinct exact recipients while testing an independent threshold alternative',async()=>{
    const p=multiplePayments();
    const {exact}=assessFunding(p,network);
    expect(exact.fixed).toEqual([0,1]);
    expect(exact.fallback).toBe(2);
    expect(exact.exclude).toEqual(['a']);
    const plan=buildProjectFunding({...options,amount:fixedDeposit(p),project:p});
    expect(plan.exits[0].recipient).not.toBe(plan.exits[1].recipient);
    const receipt=await rehearseFunding(p,network,fixedDeposit(p),{fetchImpl:fake});
    expect(verifyRehearsal(plan,receipt)).toBe(plan);
    p.paths[2].rules[1].required=3;
    expect(()=>assessFunding(p,network)).toThrow(/separate signed withdrawal/);
  });
});

// Independent v1 layout, including all fee inputs, the selected index and
// the exact outpoint of the synthetic funding transaction's output.
function wire(plan,body,index){
  const n=(v,len)=>{const a=Buffer.alloc(8);a.writeBigUInt64LE(BigInt(v));return a.subarray(0,len);};
  const b=h=>Buffer.from(h,'hex');
  const data=h=>Buffer.concat([n(h.length/2,4),b(h)]);
  const tx=body.transaction;
  return Buffer.concat([n(tx.version,2),n(tx.lockTime,8),n(0,4),n(tx.inputs.length,2),...tx.inputs.flatMap((i,k)=>{
    const prev=plan.tx.inputs[k].utxo;
    return [b(i.previousOutpoint.transactionId),n(i.previousOutpoint.index,4),n(i.sequence,8),n(i.sigOpCount,1),
      n(1,1),n(i.computeBudget,2),data(i.signatureScript),n(prev.amount,8),n(0,2),data(prev.scriptPublicKey.slice(4)),
      n(1,8),n(0,1),n(0,1)];
  }),n(tx.outputs.length,2),...tx.outputs.flatMap(o=>[n(o.amount,8),n(0,2),data(o.scriptPublicKey.scriptPublicKey),n(0,1)]),n(index,2)]);
}
function replay(buffer,ok){
  const run=spawnSync(exe,['replay2',Buffer.from(buffer).toString('hex')],{timeout:5000,stdio:'pipe',env:{}});
  expect(run.status).toBe(ok?0:1);
  if(!ok)expect(String(run.stderr)).toMatch(/^(VerifyError|EvalFalse|EqualVerify|NumEqualVerify|NullFail|CheckSigVerify|CheckMultiSigVerify|InvalidStackOperation|UnsatisfiedLockTime|InvalidSignature)/);
}
native('checks every native rehearsal and signed path from the actual two-input synthetic funding projection',async()=>{
  const project=projectWithExit(),amount=fixedDeposit(project);
  let count=0;
  const checks=await rehearseFunding(project,network,amount,{fetchImpl:async(url,o)=>{
    count++;
    expect(url).toMatch(/script\/scenario$/);
    for(const key of Object.values(keys.pub))expect(o.body.includes(key)).toBe(false);
    const req=JSON.parse(o.body);
    replay(plannedWire(req),true);
    replay(plannedWire(req,true),false);
    return Response.json(receipt(req));
  }});
  expect(count).toBe(2);
  const plan=verifyRehearsal(buildProjectFunding({...options,project,amount}),checks);
  const signInputs=plan.tx.inputs.map((_,index)=>({index,sighashType:1}));
  const {digests}=previewSignPskt({txJsonString:plan.txJsonString,options:{signInputs}});
  const signatures=digests.map(({index,sighashHex})=>({index,signatureHex:keys.sign('a',sighashHex).slice(0,128)}));
  const funded=genesisBroadcastBodyFor(plan,{signatures});
  expect(funded.check_only).toBe(true);
  for(const index of [0,1]){
    replay(wire(plan,funded,index),true);
    const changed=structuredClone(funded);
    changed.transaction.outputs[0].amount='99000000';
    replay(wire(plan,changed,index),false);
  }
  const coin={txid:transactionIdFor(funded),index:0,amountSompi:String(plan.amountSompi),scriptHex:plan.p2shHex};
  const restored=importProject(exportProject(project),network);
  for(const branch of [0,1]){
    const recipient=branch?keys.pub.d:'';
    const spend=buildProjectSpend({project:restored,network,branch,coin,recipient});
    const sigs=Object.fromEntries((branch?['d']:['c','a']).map(id=>[id,keys.sign(id,spend.digest)]));
    const body=assembleSpend(spend,sigs);
    expect(body.check_only).toBe(true);
    expect(body.transaction.outputs[0].amount).toBe(plan.exits[branch].value);
    replay(wire(spend,body,0),true);
    const missing=structuredClone(body);
    const input=missing.transaction.inputs[0];
    input.signatureScript=input.signatureScript.slice(132);
    replay(wire(spend,missing,0),false);
    if(branch)body.transaction.lockTime--;
    else body.transaction.outputs[0].amount='98999999';
    replay(wire(spend,body,0),false);
  }
});
native('checks both fixed destinations and the separate threshold with no exact-path key',async()=>{
  const project=multiplePayments(),amount=fixedDeposit(project);
  const receipts=await rehearseFunding(project,network,amount,{fetchImpl:async(url,o)=>{
    const req=JSON.parse(o.body);
    replay(plannedWire(req),true);
    replay(plannedWire(req,true),false);
    return Response.json(receipt(req));
  }});
  const plan=verifyRehearsal(buildProjectFunding({...options,project,amount}),receipts);
  const coin={txid:'e3'.repeat(32),index:1,amountSompi:String(plan.amountSompi),scriptHex:plan.p2shHex};
  for(const branch of [0,1,2]){
    const spend=buildProjectSpend({project,network,branch,coin,recipient:branch===2?keys.pub.d:''});
    const sigs=Object.fromEntries((branch===2?['b','c']:['a']).map(id=>[id,keys.sign(id,spend.digest)]));
    const body=assembleSpend(spend,sigs);
    replay(wire(spend,body,0),true);
    if(branch===2)body.transaction.inputs[0].sequence--;
    else body.transaction.outputs[0].scriptPublicKey.scriptPublicKey='20'+keys.pub[branch===0?'c':'b']+'ac';
    replay(wire(spend,body,0),false);
  }
});
