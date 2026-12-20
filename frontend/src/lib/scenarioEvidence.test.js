import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { example, compileProject, simulationKeys } from './logicProject.js';
import { instructionSample, instructionLocations, explainVisit } from './nativeInspection.js';
import { comparePayments, rolePairs, witnessOrder } from './scenarioBench.js';
import { effectiveInputs, followUpAmounts, matchingChecks, singleCaseCost, witnessCases } from './scenarioEvidence.js';
import { pathCase, caseRequest, runCases } from './scenarioLab.js';
import { sampleTransaction, describeTransaction, replayBytes } from './transactionScenario.js';
import data from './opcodeLessonsData.js';

const network='testnet',fixture=simulationKeys();
function context(raw='') {
  const project={...example('vault',network),raw,witness:[]};
  const view=compileProject(project,network,fixture.pub);
  return {project,view,fixture,network,rawConsent:true,items:[]};
}

describe('Trial inputs and observations',()=>{
  it('tests only the selector read by the leading conditional',()=>{
    for(const code of ['OpIf','OpNotIf']){
      const ctx=context(code+' OpTrue OpElse OpFalse OpEndIf');
      const row={...pathCase(ctx.view,0),lock:'3',sequence:'2',sigops:'0'};
      const cases=witnessCases(ctx.view,row,'- aB 04');
      expect(cases.map(r=>r.witness)).toEqual(['- aB 01','- aB -']);
      for(const trial of cases)expect(trial).toMatchObject({lock:'3',sequence:'2',sigops:'0',variant:'match',expected:'observe'});
    }
    const ctx=context('01637551'),row=pathCase(ctx.view,0);
    expect(witnessCases(ctx.view,row,'').map(r=>r.witness)).toEqual(['-','00','01']);
    expect(()=>witnessCases(ctx.view,row,'x')).toThrow();
    expect(witnessCases(context().view,row,'')).toEqual([]);
  });

  it('deduplicates equivalent raw stacks without confusing zero with empty or mutating drafts',()=>{
    const row={variant:'match'};
    expect(effectiveInputs(row,['AB',''])).toEqual(effectiveInputs({...row,witness:' ab -  ',sigops:'1'},[]));
    expect(effectiveInputs(row,['00'])).not.toEqual(effectiveInputs(row,['']));
    expect(effectiveInputs(row,['aa bb'])).toEqual(row);
    expect(row).toEqual({variant:'match'});
  });

  it('requires an exact known unbound script and respects the explicit consent check',()=>{
    const checked=data.examples.find(e=>!e.binding);
    expect(matchingChecks(context().view,data.examples)).toEqual([]);
    expect(matchingChecks(context(checked.redeem+'61').view,data.examples)).toEqual([]);
    const pair=matchingChecks(context(checked.redeem).view,data.examples);
    expect(pair.map(r=>r.expected)).toEqual(['accepted','rejected']);
    expect(()=>caseRequest({...context(checked.redeem),rawConsent:false},pair[0])).toThrow(/Confirm/);
    const bound=data.examples.find(e=>e.binding);
    expect(matchingChecks({opaque:true,redeem:bound.redeem},data.examples)).toEqual([]);
  });

  it('retains the input fields and offers contrasting signer groups',()=>{
    const {view}=context(),row={...pathCase(view,0),value:'1234'};
    const [only,without]=rolePairs(view,row,'a');
    expect(only).toMatchObject({roles:['a'],expected:'rejected',value:'1234'});
    expect(without).toMatchObject({roles:['b','c'],expected:'observe',value:'1234'});
    expect(rolePairs(view,row,'z')).toEqual([]);
    expect(row.roles).toBeUndefined();
    expect(witnessOrder(view.paths[0],only)).toEqual(['signature','empty','true']);
    expect(witnessOrder(view.paths[0],{...only,variant:'missing'})).toEqual(['empty','true']);
    expect(witnessOrder(view.paths[0],{...without,variant:'signature'})).toEqual(['incorrect signature','signature','true']);
    expect(rolePairs(view,{...row,variant:'destination'},'a')[1].variant).toBe('destination');
  });

  it('counts completed cases only and separates rejection, payment, successor and retention',()=>{
    const {project,view}=context();
    const row=pathCase(view,0);
    const simulated={...view,paths:[view.paths[0],{dest:'aa20'+'00'.repeat(32)+'87'}]};
    const ok={verdict:'accepted'},bad={verdict:'rejected'},short={...ok,cost:{belowFloor:true}};
    const rows=[row,row,row,{...row,variant:'destination'},{...row,index:1}];
    expect(comparePayments(simulated,project,rows,[ok,null,bad,short,ok])).toEqual({
      blocked:1,payments:1,successors:1,retained:1,belowFloor:1,paths:2,tested:4,
    });
  });
});

describe('Replay evidence and local mass model',()=>{
  it('reconstructs actual v0 push sizes and warns on both fee and storage limits',async()=>{
    const ctx=context('51'),row={...pathCase(ctx.view,0),value:'99000000'};
    const body=caseRequest(ctx,row);
    const cost=singleCaseCost(body);
    expect(cost).toEqual({size:'201',compute:'1571',transient:'402',storage:101,scriptBytes:2,
      floor:'157100',belowFloor:false,storageLimit:false});
    expect(singleCaseCost({...body,items:['','00','01','81']})).toMatchObject({scriptBytes:7,size:'206'});
    expect(singleCaseCost({...body,value:'1'}).storageLimit).toBe(true);
    expect(singleCaseCost({...body,value:'100000000'}).belowFloor).toBe(true);
    const [receipt]=await runCases(ctx,[row],{fetchImpl:async()=>Response.json({
      context:'p2sh-v0-synthetic',broadcast:false,result:'accepted'
    })});
    expect(receipt.cost).toEqual(cost);
    expect(receipt.cost).not.toHaveProperty('items');
  });

  it('accounts for same-lock siblings and never charges a rejected follow-up',()=>{
    const ctx=context('51'),lock=ctx.view.lock;
    const draft=sampleTransaction(ctx.view);
    draft.outputs=[{target:'custom',output:lock.toUpperCase(),value:'60000000'},{target:'project',value:'39000000'}];
    const transaction=describeTransaction(ctx,draft);
    expect(transaction.outputs[0].output).toBe(lock);
    const parent={transaction,index:0,result:'accepted',reference_id:'1'.repeat(64),report:{result:{fee_sompi:'1000000'}}};
    const next=sampleTransaction(ctx.view,0,'60000000');
    next.outputs=[{target:'b',value:'59000000',output:''}];
    const child={transaction:describeTransaction(ctx,next,parent),result:{result:'accepted',fee_sompi:'1000000'}};
    expect(followUpAmounts(parent,child,lock)).toEqual({before:'99000000',after:'39000000',fees:'2000000'});
    child.result.result='rejected';
    expect(followUpAmounts(parent,child,lock)).toEqual({before:'99000000',after:'99000000',fees:'1000000'});
  });

  it('derives branch state only from successive active flags and never invents terminal state',()=>{
    const first={byte:0x64,main:1,alt:0,active:true,visit:'Control'};
    const next={byte:0x51,main:0,alt:0,active:false,visit:'Skipped'};
    const rows=[first,next];
    expect(explainVisit(rows,0)).toEqual({branch:'Selector was true. Skipped the first arm.',main:'1 → 0',alt:'0 → 0'});
    expect(explainVisit(rows,1)).toMatchObject({branch:'Skipped in an inactive branch.',main:'0 before'});
    expect(explainVisit([first],0).branch).toBe('');
    expect(explainVisit([{...first,active:false},next],0).branch).toMatch(/No selector/);
  });

  it('matches only source tokens from the current program and bounds long data',()=>{
    const source=' # ignored\r\n OpIf OpTrue OpElse OpFalse OpEndIf';
    const {view}=context(source),ops=instructionLocations(view.redeem,view,source);
    expect(instructionSample(ops[2],source,view.redeem)).toMatchObject({mapped:true,token:'OpElse'});
    const stale=instructionLocations(view.redeem,view,'OpFalse');
    expect(instructionSample(stale[2],'OpFalse',view.redeem)).toMatchObject({mapped:false,token:'67'});
    const data='4c80'+'ab'.repeat(128);
    expect(instructionSample(instructionLocations(data)[0],'',data).token.length).toBeLessThan(72);
  });
});

// Optional pin. Exercise exactly the requests assembled in Compare cases.
// No HTTP, persistent storage, user identities or transaction submission.
const vm=process.env.COVEX_TOCCATA_EXEC;
describe.skipIf(!vm)('Native synthetic P2SH v0',()=>{
  function exercise(ctx,row,expected){
    const body=caseRequest(ctx,row);
    const tx={lock:body.lock,inputs:[{amount:'100000000',sequence:body.sequence,daa:'1',
      redeem:body.redeem,sigops:body.sigops,items:body.items}],outputs:[{output:body.output,value:body.value}]};
    const wire=Buffer.from(replayBytes(tx)).toString('hex');
    const result=spawnSync(vm,['replay',wire],{env:{},timeout:5000,stdio:'pipe'});
    expect(result.status,row.name).toBe(expected==='accepted'?0:1);
    return result.stderr.toString().trim().split(/[ (]/)[0];
  }
  it('replays the positive and negative pair for every checked unbound example',()=>{
    const seen=new Set();
    for(const sample of data.examples.filter(e=>!e.binding)){
      const ctx=context(sample.redeem);
      const pair=matchingChecks(ctx.view,[sample]);
      expect(pair.length).toBe(2);
      expect(exercise(ctx,pair[0],'accepted')).toBe('');
      expect(exercise(ctx,pair[1],'rejected')).toBe(sample.error);
      seen.add(sample.redeem);
    }
    expect(seen.size).toBeGreaterThan(150);
  },30000);
  it('checks paired selectors and threshold membership with the actual VM',()=>{
    for(const [op,accepted] of [['OpIf',0],['OpNotIf',1]]){
      const ctx=context(op+' OpTrue OpElse OpFalse OpEndIf');
      const rows=witnessCases(ctx.view,pathCase(ctx.view,0),'');
      rows.forEach((row,i)=>exercise(ctx,row,i===accepted?'accepted':'rejected'));
    }
    const ctx=context();
    const rows=rolePairs(ctx.view,pathCase(ctx.view,0),'a');
    exercise(ctx,rows[0],'rejected');
    exercise(ctx,rows[1],'accepted');
  });
});
