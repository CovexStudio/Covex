import { describe,it,expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { example,rule,simulationKeys,exportProject,importProject } from './logicProject.js';
import { buildProjectSpend,projectContext,assembleSpend } from './logicSpend.js';
const exe=process.env.COVEX_TOCCATA_REPLAY2||'../backend/toccata-engine/target/debug/toccata-replay2';
const network='mainnet';
const keys=simulationKeys();
function bound(kind){
  const p=example(kind,network);
  if(kind==='successor')p.paths[0].rules[0].value=projectContext(bound('savings'),network).program.lock;
  for(const a of p.actors)a.publicKey=keys.pub[a.id];
  return p;
}
function context(project,branch=0){
  const {program}=projectContext(project,network);
  const coin={txid:'f3'.repeat(32),index:5,scriptHex:program.lock,amountSompi:'100000000'};
  return {project,network,branch,coin,recipient:program.paths[branch].dest?'':keys.pub.b};
}
function signed(plan,ids){
  return Object.fromEntries(ids.map(id=>[id,keys.sign(id,plan.digest)]));
}
function replay(plan,body){
  const n=(v,len)=>{const a=Buffer.alloc(len);let x=BigInt(v);for(let i=0;i<len;i++){a[i]=Number(x&255n);x>>=8n;}return a;};
  const b=h=>Buffer.from(h,'hex');
  const data=h=>Buffer.concat([n(h.length/2,4),b(h)]);
  const tx=body.transaction,i=tx.inputs[0],prev=plan.tx.inputs[0].utxo;
  const wire=Buffer.concat([n(tx.version,2),n(tx.lockTime,8),n(0,4),n(1,2),b(i.previousOutpoint.transactionId),
    n(i.previousOutpoint.index,4),n(i.sequence,8),n(i.sigOpCount,1),n(1,1),n(i.computeBudget,2),data(i.signatureScript),
    n(prev.amount,8),n(0,2),data(prev.scriptPublicKey.slice(4)),n(1,8),n(0,1),n(0,1),n(tx.outputs.length,2),...tx.outputs.flatMap(o=>[n(o.amount,8),n(0,2),
    data(o.scriptPublicKey.scriptPublicKey),n(0,1)]),n(0,2)]);
  try{execFileSync(exe,['replay2',wire.toString('hex')],{timeout:5000,stdio:'pipe'});return true;}
  catch(e){if(e.status!==1||/^replay |^hex length/.test(String(e.stderr)))throw e;return String(e.stderr).slice(0,160);}
}
const native=it.skipIf(!existsSync(exe));
describe('Project spend and independent recovery',()=>{
  for(const [kind,branch,signers] of [['vault',0,['c','a']],['vault',1,['d']],['savings',0,['a']],['escrow',1,['d']],['custom',0,['d','a','c']]]){
    native(kind+' branch '+branch+' with changed amount rejection',()=>{
      const p=bound(kind);
      if(kind==='custom')p.paths[0].rules=[rule('delay'),rule('quorum'),rule('pay'),{...rule('approve'),who:'d'}];
      const plan=buildProjectSpend(context(importProject(exportProject(p),network),branch));
      const body=assembleSpend(plan,signed(plan,signers));
      expect(body.check_only).toBe(true);
      expect(replay(plan,body)).toBe(true);
      body.transaction.outputs[0].amount='1';
      expect(replay(plan,body)).not.toBe(true);
    });
  }
  native('secret supplied only at assembly, wrong value rejected',()=>{
    const args=context(bound('escrow'));
    const hash=args.project.paths[0].rules[0].value;
    const value=Buffer.from('Covex public simulation example').toString('hex');
    const preimages={[hash]:value};
    const plan=buildProjectSpend({...args,preimages});
    expect(JSON.stringify(plan)).not.toContain(value);
    const sigs=signed(plan,['a']);
    expect(()=>assembleSpend(plan,sigs,{[hash]:'ff'})).toThrow(/match/);
    expect(replay(plan,assembleSpend(plan,sigs,preimages))).toBe(true);
  });
  it('refuses alien outpoints, script versions, bindings, unknown branches and rounded amounts',()=>{
    const ctx=context(bound('vault'));
    for(const partial of [{version:1},{covenantId:'ab'.repeat(32)},{scriptHex:'00'},{txid:'f'},{amountSompi:1e8},{index:2.2}]){
      expect(()=>buildProjectSpend({...ctx,coin:{...ctx.coin,...partial}})).toThrow();
    }
    expect(()=>buildProjectSpend({...ctx,branch:2})).toThrow();
    expect(()=>buildProjectSpend({...ctx,network:'testnet'})).toThrow();
    expect(()=>buildProjectSpend({...ctx,project:example('savings',network)})).toThrow();
  });
  it('checks signatures for the exact participant and unsigned transaction',()=>{
    const ctx=context(bound('vault')),plan=buildProjectSpend(ctx);
    const sigs=signed(plan,['a','b']);
    expect(()=>assembleSpend(plan,{a:sigs.b,b:sigs.a})).toThrow(/signature/);
    expect(()=>assembleSpend(plan,{a:sigs.a})).toThrow(/approval/);
    expect(()=>assembleSpend(plan,{...sigs,d:sigs.a})).toThrow(/signature/);
    expect(()=>assembleSpend(buildProjectSpend({...ctx,recipient:keys.pub.c}),sigs)).toThrow(/signature/);
    expect(()=>{plan.tx.outputs[0].value='0';}).toThrow();
  });
  it('refuses forced overpayment, insufficient fees and overridden destinations',()=>{
    const ctx=context(bound('restricted'));
    expect(()=>buildProjectSpend(ctx)).toThrow(/disproportionate/);
    ctx.coin.amountSompi='99000001';
    expect(()=>buildProjectSpend(ctx)).toThrow(/estimated fee/);
    expect(()=>buildProjectSpend({...ctx,recipient:keys.pub.c})).toThrow(/override/);
  });
});

import { buildProjectFunding,rehearseFunding } from './logicFunding.js';
import { genesisBroadcastBodyFor } from './claim/genesisPlan.js';
import {transactionIdFor} from '../wallet/core/broadcast.js';
import { previewSignPskt } from '../wallet/ext/signPskt.js';

describe('Project funding gates',()=>{
  const coins=[{txid:'43'.repeat(32),index:1,amount:200000000n}];
  const options={network,coins,amount:'1',xonly:keys.pub.a};
  it('only accepts complete projects with signed, supported exit paths',()=>{
    for(const kind of ['successor','escrow','restricted']){
      expect(()=>buildProjectFunding({...options,project:bound(kind)})).toThrow(/Funding is unavailable/);
    }
    const p=bound('vault');
    p.paths[1].rules=[rule('time')];
    expect(()=>buildProjectFunding({...options,project:p})).toThrow(/no signature/);
    expect(()=>buildProjectFunding({...options,project:bound('savings'),coins:[...coins,...coins]})).toThrow(/duplicate/);
    expect(()=>buildProjectFunding({...options,project:bound('savings'),xonly:keys.pub.b})).toThrow(/funding account/);
  });
  it('rehearses both success and failure for every path without sharing the real keys',async()=>{
    let calls=0;
    const fetchImpl=async(url,o)=>{
      expect(url).toMatch(/script\/scenario$/);
      for(const k of Object.values(keys.pub))expect(o.body).not.toContain(k);
      return Response.json({context:'p2sh-v0-synthetic',broadcast:false,result:calls++%2?'rejected':'accepted'});
    };
    await rehearseFunding(bound('vault'),network,{fetchImpl});
    expect(calls).toBe(4);
    await expect(rehearseFunding(bound('vault'),network,{fetchImpl:()=>Response.json({result:'accepted'})})).rejects.toThrow(/Funding stopped/);
  });
  native('executes a version 1 wallet funding input and recovers its project lock',()=>{
    const project=bound('savings');
    const plan=buildProjectFunding({...options,project});
    expect(plan.exits).toHaveLength(1);
    const digest=previewSignPskt({txJsonString:plan.txJsonString,options:{signInputs:[{index:0,sighashType:1}]}}).digests[0].sighashHex;
    const body=genesisBroadcastBodyFor(plan,{signatures:[{index:0,signatureHex:keys.sign('a',digest).slice(0,128)}]});
    expect(body.check_only).toBe(true);
    expect(replay(plan,body)).toBe(true);
    const ctx=context(project);
    ctx.coin.txid=transactionIdFor(body);ctx.coin.index=0;
    const payout=buildProjectSpend(ctx);
    expect(payout.tx.inputs[0].utxo.scriptPublicKey).toBe(plan.tx.outputs[0].scriptPublicKey);
    expect(payout.tx.inputs[0].utxo.amount).toBe(plan.tx.outputs[0].value);
    expect(replay(payout,assembleSpend(payout,signed(payout,['a'])))).toBe(true);
  });
});
