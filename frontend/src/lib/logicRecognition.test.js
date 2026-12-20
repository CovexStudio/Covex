import {describe,it,expect} from 'vitest';
import {spawnSync} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
import {compileProject,example,rule,simulationKeys,exportProject,importProject,witnessPlan,push,outputRange} from './logicProject.js';
import {exportRuleCopy,reconstructRules} from './logicRecognition.js';
import {projectContext} from './logicSpend.js';
import {assessFunding} from './logicFunding.js';
import {openPathRecovery} from './pathRecovery.js';
import {sampleTransaction,sampleInput,prepareTransaction} from './transactionScenario.js';
import {pathCase,caseRequest,boundaryCases} from './scenarioLab.js';
import {quickChecks} from './logicChecks.js';
import {p2shLockHex} from './kaspaScript.js';
import {inspectPaths,pathsSource} from './pathsSource.js';

const network='mainnet';
const fixture=simulationKeys();
const exe=process.env.COVEX_TOCCATA_EXEC||'../backend/toccata-engine/target/debug/toccata-exec';
function setup(project=example('guarded',network)){
  return {project,network,fixture,view:compileProject(project,network,fixture.pub)};
}
function single(...rules){
  const p=example('custom',network);
  p.paths[0].rules=rules;
  return p;
}
function raw(redeem){
  return {...example('custom',network),raw:redeem,witness:['bytes']};
}

describe('Exact public conditions and analysis-only reconstruction',()=>{
  it('rejects contradicting value or lock conditions, ambiguous inputs and excess keys',()=>{
    for(const bad of [
      [rule('renew'),rule('pay')],
      [rule('renew'),{type:'next',value:'aa20'+'02'.repeat(32)+'87'}],
      [{type:'minOutput',value:'99999001'},rule('maxOutput')],
      [rule('amount'),{type:'maxOutput',value:'98999999'}],
      [{type:'minOutput',value:'00'}],[{type:'feeCap',value:'1.2'}],
      [{type:'sha256',value:'0'.repeat(63)}],[{type:'renew',value:1}]
    ])expect(()=>setup(single(...bad))).toThrow();
    const extra=simulationKeys();
    const five=[...Object.values(fixture.pub),extra.pub.a].map(k=>'20'+k+'ad').join('')+'51';
    expect(()=>reconstructRules(five,network)).toThrow();
  });
  it('intersects limits with exact integer arithmetic and isolates a different input size',()=>{
    const ctx=setup(single(rule('minOutput'),{type:'feeCap',value:'100000'},{type:'maxOutput',value:'99900000'}));
    expect(outputRange(ctx.view.paths[0])).toMatchObject({sample:'99900000',possible:true,low:99900000n,high:99900000n});
    expect(sampleTransaction(ctx.view,0,'99995000').outputs[0].value).toBe('99895000');
    const impossible=setup(single({type:'feeCap',value:'100000'},{type:'maxOutput',value:'99000000'}));
    expect(pathCase(impossible.view,0).expected).toBe('rejected');
    expect(outputRange(impossible.view.paths[0],'99100000').possible).toBe(true);
    const large=setup(single({type:'minOutput',value:'2100000000000000000'}));
    expect(outputRange(large.view.paths[0]).sample).toBe('2100000000000000000');
  });
  it('retains the original v1 encodings for historical drafts and raw archives',()=>{
    for(const id of ['01-savings','02-vault','03-escrow','04-restricted','05-successor','05b-next-state','06-fallback','07-combination','08-raw','09-offline']){
      const file=readFileSync(new URL('../../../docs/studio-examples/'+id+'.json',import.meta.url),'utf8').trim();
      expect(exportProject(importProject(file,network))===file).toBe(true);
    }
  });
  it.each(['guarded','escrow','vault','savings','restricted'])('reads only exact %s encodings and retains all embedded public keys',kind=>{
    const {view}=setup(example(kind,network));
    const input=raw(view.redeem),before=exportProject(input);
    const copy=exportRuleCopy(input,setup(input).view);
    const project=importProject(copy,network);
    expect(exportProject(input)===before).toBe(true);
    expect(project.analysisOnly).toBe(true);
    expect(project.raw).toBe('');
    expect(project.witness).toEqual([]);
    const exact=compileProject(project,network);
    expect(exact.redeem===view.redeem&&exact.lock===view.lock).toBe(true);
    expect(exact.unbound).toEqual([]);
    expect(()=>assessFunding(project,network)).toThrow(/Funding and signing/);
    expect(()=>projectContext({...project,paths:example('savings',network).paths},network)).toThrow(/Funding and signing/);
    expect(()=>exportRuleCopy({...input,raw:'51'},view)).toThrow();
    expect(()=>exportProject({...project,analysisOnly:false})).toThrow();
    expect(()=>importProject(copy.replace('"analysisOnly": true','"analysisOnly": false'),network)).toThrow();
  });
  it('allows supported bound limits and blocks restricted funding',()=>{
    for(const type of ['minOutput','maxOutput','feeCap','renew','sha256']){
      const p=single(rule('approve'),rule(type));
      p.actors.forEach(a=>a.publicKey=fixture.pub[a.id]);
      expect(projectContext(p,network).program.analysisOnly).toBe(false);
      if(type==='sha256'||type==='renew')expect(()=>assessFunding(p,network)).toThrow(/Funding is unavailable/);
      else expect(assessFunding(p,network).program.extendedRules).toBe(true);
    }
  });
  it('maps all twelve branches to exact instruction boundaries including sign padding and structured pushes',()=>{
    const p=example('guarded',network);
    p.paths.push({label:'Next',rules:[{type:'next',value:'aa20'+'6367'.repeat(16)+'87'},rule('amount')]});
    for(const n of ['1','16','127','128','129','255','32768','4294967295']){
      p.paths.push({label:'Other',rules:[{type:'delay',value:n},{type:'maxOutput',value:n}]});
    }
    const {view}=setup(p);
    const copy=reconstructRules(view.redeem,network);
    expect(copy.ranges).toHaveLength(12);
    for(const [i,path] of copy.ranges.entries())for(const [j,{from,to}] of path.entries())
      expect(view.redeem.slice(from*2,to*2)===view.paths[i].parts[j].hex).toBe(true);
    const text=pathsSource(copy.project.paths);
    expect(inspectPaths(text,copy.project,network).bytes).toBe(view.redeem.length/2);
  });
  it('cannot convert checks hidden in pushed data, extra operations, additional branches or nonminimal encodings',()=>{
    for(const hex of ['51','5151','51b05175','4c0101b051','0351b05151','6351b051675168',
      '51b05168','00b051','20'+'ff'.repeat(32)+'ad51','516363','51b05161']){
      expect(()=>reconstructRules(hex,network)).toThrow();
      const p=raw(hex);
      expect(importProject(exportProject(p),network).raw).toBe(hex);
    }
  });
  it('keeps unpublished SHA-256 changes out of paths checkpoints',()=>{
    const p=example('guarded',network);
    let text='';
    const storage={getItem:()=>text,setItem:(_,s)=>{text=s;}};
    const tab=openPathRecovery(p,'scratch',storage);
    expect(tab.save(p.paths)).toBe('saved');
    expect(text.includes(rule('sha256').value)).toBe(false);
    const edited=structuredClone(p.paths);
    edited[1].rules[0].value='11'.repeat(32);
    expect(tab.save(edited)).toBe('private');
    expect(text.includes('11'.repeat(32))).toBe(false);
  });
  it('expands quorum members and selectors in actual push order',()=>{
    const ctx=setup();
    expect(witnessPlan(ctx.view.paths[1],ctx.project)).toEqual([
      'Signature 1 of 2 in key order (Alice, Bob, Casey)',
      'Signature 2 of 2 in key order (Alice, Bob, Casey)',
      'SHA-256 preimage','True (01)','False (empty push)','Redeem script'
    ]);
  });
});

// Independently encode the populated replay format, including extra coins.
// The synthetic input at index zero is the only one exercised here.
function replay({lock,inputs,outputs}){
  const u=(n,size)=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b.subarray(0,size);};
  const b=h=>Buffer.from(h,'hex');
  const data=h=>Buffer.concat([u(h.length/2,4),b(h)]);
  const wire=Buffer.concat([u(0,2),u(lock,8),u(0,4),u(inputs.length,2),...inputs.flatMap((i,n)=>[
    Buffer.alloc(32),u(n,4),u(i.sequence,8),u(i.sigops,1),data([...i.items,i.redeem].map(h=>push(b(h))).join('')),
    u(i.amount,8),u(0,2),data(p2shLockHex(b(i.redeem))),u(i.daa,8),u(0,1)
  ]),u(outputs.length,2),...outputs.flatMap(o=>[u(o.value,8),u(0,2),data(o.output)]),u(0,2)]);
  const result=spawnSync(exe,['replay',wire.toString('hex')],{timeout:5000,env:{},encoding:'utf8'});
  if(result.status===0)return 'accepted';
  if(result.status===1&&/^(EvalFalse|UnsatisfiedLockTime|VerifyError|InvalidStackOperation|NullFail|CheckSigVerify|CheckMultiSigVerify|NumEqualVerify|EqualVerify|InvalidSignature)/.test(result.stderr))
    return 'rejected';
  throw Error('Unexpected native engine response');
}
function verdict(req){
  return replay({lock:req.lock,inputs:[{...req,amount:'100000000',daa:'1'}],outputs:[req]});
}

describe.skipIf(!existsSync(exe))('Native v0 replay of extended spending conditions',()=>{
  it.each([0,1,2])('checks all boundary and failure predictions on branch %d',i=>{
    const ctx=setup();
    for(const row of [...quickChecks(ctx.view,i,0),...boundaryCases(ctx.view,i,0)]){
      const got=verdict(caseRequest(ctx,row));
      expect(got,row.name).toBe(row.expected==='observe'?'accepted':row.expected);
    }
  });
  it('checks one fewer sompi, altered selectors and signature order independently',()=>{
    const ctx=setup();
    const row=pathCase(ctx.view,1);
    const req=caseRequest(ctx,row);
    const [a,b,preimage,yes,no]=req.items;
    expect(verdict(req)).toBe('accepted');
    for(const items of [[b,a,preimage,yes,no],[a,b,preimage,no,no],[a,b,preimage,no,yes]])
      expect(verdict({...req,items})).toBe('rejected');
    expect(verdict(caseRequest(ctx,{...row,value:'98999999'}))).toBe('rejected');
    expect(verdict(caseRequest(ctx,{...row,value:'99999001'}))).toBe('rejected');
  });
  it('enforces input count, output count, fee and lock separately in the native VM',()=>{
    const ctx=setup();
    const run=draft=>replay(prepareTransaction(ctx,draft).transaction);
    const draft=sampleTransaction(ctx.view);
    expect(run(draft)).toBe('accepted');
    draft.outputs[0].target='c';
    expect(run(draft)).toBe('rejected');
    draft.outputs[0].target='project';
    draft.outputs[0].value='98999999';
    expect(run(draft)).toBe('rejected');
    draft.outputs[0].value='99000000';
    draft.outputs.push({...draft.outputs[0],value:'100000'});
    expect(run(draft)).toBe('rejected');
    draft.outputs.pop();
    draft.inputs.push({...sampleInput(ctx.view,'sample'),amount:'10000'});
    draft.outputs[0].value='99010000';
    expect(run(draft)).toBe('rejected');
  });
});
