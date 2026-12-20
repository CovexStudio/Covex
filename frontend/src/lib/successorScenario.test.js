import { describe,it,expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { hexToBytes } from '@noble/hashes/utils';
import { example, compileProject, simulationKeys, exportProject, importProject, push } from './logicProject.js';
import { pathsSource } from './pathsSource.js';
import { sampleTransaction, sampleInput, prepareTransaction, traceHash, replayBytes } from './transactionScenario.js';
import { differentP2sh, followUpAmounts, originalRetained } from './scenarioEvidence.js';
import { knownSuccessor, readSuccessor, syntheticParentId, successorSpend } from './successorScenario.js';
import { p2shLockHex } from './kaspaScript.js';
import { assessFunding } from './logicFunding.js';

const network='testnet',fixture=simulationKeys(),pub=fixture.pub;
const vm=process.env.COVEX_TOCCATA_EXEC;
const source=id=>readFileSync(new URL('../../../docs/studio-examples/'+id+'.json',import.meta.url),'utf8');

function exampleParent() {
  const project=example('successor',network);
  const target=compileProject(example('savings',network),network,pub);
  project.paths[0].rules[0].value=target.lock;
  const view=compileProject(project,network,pub);
  return {network,fixture,project,view};
}

// A receipt fixture is only used to check client-side linking. The optional
// native tests below execute each populated parent and child independently.
function receipt(tx) {
  const total=(rows,key)=>rows.reduce((n,r)=>n+BigInt(r[key]),0n);
  const input=total(tx.inputs,'amount'),output=total(tx.outputs,'value');
  return {transaction:tx,result:{context:'p2sh-v0-transaction',trace:traceHash(tx),broadcast:false,
    parent_checked:false,reference_id:syntheticParentId(tx),result:'accepted',input_sompi:String(input),
    output_sompi:String(output),fee_sompi:String(input-output),relay_floor_sompi:'1',
    mass:{compute:'1',storage:'1',normalized_transient:'1',estimated_bytes:'1'},
    inputs:tx.inputs.map((_,index)=>({index,result:'accepted'}))}};
}
function parentLink(report,index,extra={}) {
  return {report,index,result:report.result.result,transaction:report.transaction,
    reference_id:report.result.reference_id,...extra};
}
function savings() {
  const ctx=exampleParent(),draft=sampleTransaction(ctx.view);
  const report=receipt(prepareTransaction(ctx,draft).transaction);
  return {ctx,report,next:knownSuccessor(report.transaction.outputs[0].output,network,pub)};
}
function custom() {
  const project=example('vault',network),view=compileProject(project,network,pub);
  const ctx={project,view,fixture,network},draft=sampleTransaction(view);
  const paths=[
    {label:'Joint release',rules:[{type:'pay',who:'b'},{type:'quorum',who:['a','b','c'],required:2}]},
    {label:'Return',rules:[{type:'delay',value:'37'},{type:'approve',who:'c'}]},
  ];
  const next=readSuccessor('paths',pathsSource(paths),network,pub);
  draft.inputs.push(sampleInput(view,'sample'));
  draft.outputs=[{target:'project',value:'100000000'},{target:'custom',value:'99000000',output:next.view.lock,attached:next}];
  const body=prepareTransaction(ctx,draft,null,true);
  return {ctx,report:receipt(body.transaction),next};
}
function open({report,next,ctx},output=0,path=0,privateBytes=false) {
  const chosen=successorSpend(report,output,next,path,ctx.network,pub);
  return {child:{...ctx,...chosen.next},draft:chosen.draft,
    parent:parentLink(report,output,{privateBytes,originalLock:ctx.view.lock})};
}

describe('Bounded P2SH successor preparation',()=>{
  it('finds the session-specific Savings lock only with matching keys',()=>{
    const s=savings(),lock=s.report.transaction.outputs[0].output;
    expect(differentP2sh(lock,s.ctx.view.lock)).toBe(true);
    expect(differentP2sh(lock,lock)).toBe(false);
    expect(differentP2sh('20'+pub.a+'ac',lock)).toBe(false);
    expect(knownSuccessor(lock,network,simulationKeys().pub)).toBeNull();
    expect(s.next.project.name).toBe(example('savings',network).name);
    const {draft}=open(s);
    expect(draft.inputs[0].amount).toBe('99000000');
    expect(draft.lock).toBe('700000000');
    expect(draft.outputs[0].value).toBe('98000000');
    expect(()=>open(s,0,1)).toThrow(/path/);
  });
  it('accepts public projects and strict typed arrays, never a fixed identity or detached inputs',()=>{
    const p=example('vault',network);
    const loaded=readSuccessor('file',exportProject(p),network,pub);
    expect(loaded.view.lock).toBe(readSuccessor('paths',pathsSource(p.paths),network,pub).view.lock);
    expect(()=>readSuccessor('file',exportProject(p),'other',pub)).toThrow(/network/);
    expect(()=>readSuccessor('file','{"private-sentinel":',network,pub)).toThrow(/^Use an unmodified/);
    expect(()=>readSuccessor('paths','[{"label":"A","label":"B","rules":[]}]',network,pub)).toThrow(/duplicate/);
    expect(()=>readSuccessor('raw','',network,pub)).toThrow(/redeem/);
    p.actors[0].publicKey=pub.a;
    expect(()=>readSuccessor('file',exportProject(p),network,pub)).toThrow(/blank/);
    const archive=source('05-successor'),archived=JSON.parse(archive).project.network;
    const project=importProject(archive,archived);
    project.actors.forEach(a=>{a.publicKey=pub[a.id];});
    expect(()=>assessFunding(project,archived)).toThrow(/external successor/);
  });
  it('rejects stale verdicts, a replaced ID, altered amounts, mismatched source and wrong indices',()=>{
    const s=savings();
    const corrupt=fn=>{const report=structuredClone(s.report);fn(report);return ()=>open({...s,report});};
    expect(corrupt(r=>{r.result.broadcast=true;})).toThrow(/matching/);
    expect(corrupt(r=>{r.result.result='rejected';})).toThrow(/accepted/);
    expect(corrupt(r=>{r.result.reference_id='ff'.repeat(32);})).toThrow(/ID changed/);
    expect(corrupt(r=>{r.transaction.inputs[0].items[0]='';})).toThrow(/matching/);
    expect(corrupt(r=>{r.transaction.outputs[0].value='80000000';})).toThrow(/matching/);
    expect(()=>open(s,1)).toThrow(/output/);
    expect(()=>open({...s,next:readSuccessor('raw','OpTrue',network,pub)})).toThrow(/does not match/);
    const copy=structuredClone(s.next);
    copy.project.paths[0].rules[0].value='7';
    expect(()=>open({...s,next:copy})).toThrow(/does not match/);
  });
  it('preserves the sibling and requires fresh consent for a custom parent even with typed children',()=>{
    const s=custom(),{parent,child,draft}=open(s,1,0,true);
    expect(()=>prepareTransaction(child,draft,parent)).toThrow(/Confirm/);
    const body=prepareTransaction(child,draft,parent,true);
    expect(body.parent.index).toBe(1);
    expect(JSON.stringify(body)).not.toContain('attached');
    const report=receipt(body.transaction);
    expect(followUpAmounts(parent,report,s.next.view.lock)).toEqual({before:'99000000',after:'0',fees:'2000000'});
    expect(originalRetained(parent,report)).toBe('100000000');
    report.result.result='rejected';
    expect(followUpAmounts(parent,report,s.next.view.lock)).toEqual({before:'99000000',after:'99000000',fees:'1000000'});
    draft.inputs[0].amount='99999999';
    expect(()=>prepareTransaction(child,draft,parent,true)).toThrow(/exact amount/);
  });
  it('derives the exact parent ID independently using kaspa-wasm even with multiple inputs and outputs',async()=>{
    const sdk=await import('@onekeyfe/kaspa-wasm/kaspa.js');
    sdk.initSync({module:new Uint8Array(readFileSync(new URL('../../node_modules/@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin',import.meta.url)))});
    const spk=hex=>new sdk.ScriptPublicKey(0,hexToBytes(hex));
    for(const s of [savings(),custom()]){
      const tx=s.report.transaction;
      const model=new sdk.Transaction({version:0,lockTime:BigInt(tx.lock),gas:0n,payload:new Uint8Array(),subnetworkId:new Uint8Array(20),
        inputs:tx.inputs.map((i,index)=>{
          const outpoint={transactionId:'00'.repeat(32),index};
          return {previousOutpoint:outpoint,sequence:BigInt(i.sequence),sigOpCount:i.sigops,
            signatureScript:hexToBytes([...i.items,i.redeem].map(h=>push(hexToBytes(h))).join('')),
            utxo:{outpoint,amount:BigInt(i.amount),scriptPublicKey:spk(p2shLockHex(hexToBytes(i.redeem))),blockDaaScore:1n,isCoinbase:false}};
        }),outputs:tx.outputs.map(o=>({value:BigInt(o.value),scriptPublicKey:spk(o.output)}))});
      try{model.finalize().free();expect(model.id===syntheticParentId(tx)).toBe(true);}
      finally{model.free();}
    }
  });
});

describe.skipIf(!vm)('Native isolated v0 parent and successor execution',()=>{
  function exercise(tx,parent=null,accepted=true) {
    for(let i=0;i<tx.inputs.length;i++){
      const wire=Buffer.from(replayBytes(tx,parent,i)).toString('hex');
      const run=spawnSync(vm,['replay',wire],{stdio:'pipe',timeout:4000,env:{}});
      expect(run.status).toBe(accepted?0:1);
      if(!accepted)expect(run.stderr.toString().split(/[ (]/)[0]).toMatch(/^(UnsatisfiedLockTime|NullFail|NumEqualVerify|EqualVerify|InvalidStackOperation|CheckSigVerify|CheckMultiSigVerify|InvalidSignature|VerifyError|EvalFalse)/);
    }
  }
  it('links the built-in successor to the exact Savings output, rejecting early and incorrectly signed children',()=>{
    const s=savings();
    exercise(s.report.transaction);
    const {child,draft,parent}=open(s);
    exercise(prepareTransaction(child,draft,parent).transaction,parent);
    draft.lock='699999999';
    exercise(prepareTransaction(child,draft,parent).transaction,parent,false);
    draft.lock='700000000';draft.inputs[0].variant='signature';
    exercise(prepareTransaction(child,draft,parent).transaction,parent,false);
    const redirect=sampleTransaction(s.ctx.view);
    redirect.outputs[0].target='a';
    exercise(prepareTransaction(s.ctx,redirect).transaction,null,false);
  });
  it('exercises a second output, quorum and relative-delay paths and independent rejection',()=>{
    const s=custom();exercise(s.report.transaction);
    for(const branch of [0,1]){
      const {child,draft,parent}=open(s,1,branch,true);
      exercise(prepareTransaction(child,draft,parent,true).transaction,parent);
      if(branch)draft.inputs[0].sequence='36';
      else draft.inputs[0].roles=['a'];
      exercise(prepareTransaction(child,draft,parent,true).transaction,parent,false);
    }
  });
  it('executes both public 05 archives with a temporary signer and rejects a one-sompi mutation',()=>{
    // Preserve the archived network identifier for local schema verification.
    // No wallet, RPC, live transaction or public data service participates.
    const file=source('05-successor'),archived=JSON.parse(file).project.network;
    const project=importProject(file,archived);
    const view=compileProject(project,archived,pub);
    const ctx={network:archived,fixture,project,view};
    const report=receipt(prepareTransaction(ctx,sampleTransaction(view)).transaction);
    exercise(report.transaction);
    const next=readSuccessor('file',source('05b-next-state'),archived,pub);
    const {child,draft,parent}=open({ctx,report,next});
    expect(()=>prepareTransaction(child,draft,parent)).toThrow(/Confirm/);
    exercise(prepareTransaction(child,draft,parent,true).transaction,parent);
    draft.outputs[0].value='97999999';
    exercise(prepareTransaction(child,draft,parent,true).transaction,parent,false);
  });
});
