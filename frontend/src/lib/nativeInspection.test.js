import { describe,it,expect,vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync,readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { example,compileProject,simulationKeys } from './logicProject.js';
import { diagnostic,readInspection,instructionLocations } from './nativeInspection.js';
import { resolveKaspaScript } from './opcodeScript.js';
import { pathCase,caseIssue,caseRequest,runCases,transactionFromCase,variants } from './scenarioLab.js';
import { sampleInput,sampleTransaction,replayTransaction,traceHash,replayBytes,prepareTransaction } from './transactionScenario.js';
import NativeInspection from '../pages/NativeInspection.jsx';

const network='testnet',fixture=simulationKeys();
function context(raw='OpIf OpTrue OpElse OpFalse OpEndIf'){
  const project={...example('vault',network),raw,witness:raw?['bytes']:[]};
  const view=compileProject(project,network,fixture.pub);
  return {project,view,fixture,network,rawConsent:true,items:['01']};
}

describe('Reversible positions, without lowering pushed data into instructions',()=>{
  it('associates only exact source tokens, with CRLF, UTF-16, separators and comments',()=>{
    const source='  # hello\r\n"✦🧪//", OpDrop // 63\r\n<63 68> OpDrop 1';
    const redeem=resolveKaspaScript(source).hex;
    const view={redeem,opaque:true};
    const locations=instructionLocations(redeem,view,source);
    expect(locations.map(row=>source.slice(row.start,row.end))).toEqual(['"✦🧪//"','OpDrop','<63 68>','OpDrop','1']);
    expect(locations[2]).toMatchObject({line:3,column:1,length:3});
    expect(locations[1].column).toBe('"✦🧪//", '.length+1);
    expect(instructionLocations(redeem,view,source+' OpTrue').every(row=>row.start===undefined)).toBe(true);
    expect(instructionLocations('4c',view,source)).toEqual([]);
  });
  it('selects full hex instructions and whitespace only between their digits',()=>{
    const source='  0x02 63\r\n68 75 51  ';
    const redeem='0263687551';
    const rows=instructionLocations(redeem,{opaque:true,redeem},source);
    expect(rows.map(r=>source.slice(r.start,r.end))).toEqual(['02 63\r\n68','75','51']);
    expect(rows.map(r=>r.offset)).toEqual([0,3,4]);
    expect(rows[1]).toMatchObject({line:2,column:4});
    const many='61'.repeat(300);
    expect(instructionLocations(many,{opaque:true,redeem:many},many)[299]).toMatchObject({start:598,end:600});
  });
  it('associates generated rules only when their concatenation matches',()=>{
    const {view}=context('');
    const rows=instructionLocations(view.redeem,view);
    expect(rows[0].location).toBe('Path 1 · selector');
    expect(rows.some(r=>r.location==='Path 2 · condition 1')).toBe(true);
    expect(rows.at(-1).location).toBe('Close branch');
    expect(instructionLocations(view.redeem,{...view,paths:[{}]}).every(r=>!r.location)).toBe(true);
    const changed={...view,paths:view.paths.slice(1)};
    expect(instructionLocations(view.redeem,changed).every(r=>!r.location)).toBe(true);
  });
});

const digest='ab'.repeat(32);
const recorded={state:'recorded',vm:'2.0.1',index:0,digest,operations:5,
  used_units:8,allowed_units:109999,used_sigops:0,rows:[
    [0,99,1,0,true],[1,81,0,0,true],[2,103,1,0,true],[3,0,1,0,false],[4,104,1,0,false]
  ]};
const args={index:0,items:1,sigops:1,digest,redeem:'6351670068',verdict:'accepted'};
describe('Trace association and display',()=>{
  it('distinguishes a skipped instruction from control flow and active steps',()=>{
    const detail=readInspection(recorded,args);
    expect(detail.rows.map(r=>r.visit)).toEqual(['Control','Active','Control','Skipped','Control']);
    const {view,project}=context();
    const html=renderToStaticMarkup(createElement(NativeInspection,{...args,view,source:project.raw,
      inspection:detail,items:1,sigops:1,trace:digest}));
    expect(html).toContain('Recorded execution');
    expect(html).toContain('Skipped');
    expect(html).toContain('Line 1 · column 1');
    expect(html).toContain('Kaspa txscript 2.0.1');
    expect(html).toContain('Previous step');
  });
  it('discards stale replay evidence, malformed stack counts and partial success records',()=>{
    for(const delta of [{vm:'2.1.0'},{digest:'ef'.repeat(32)},{index:1},{operations:4},{rows:[]},
      {used_sigops:65},{used_units:110000},{allowed_units:-1},{rows:recorded.rows.slice(1)},
      {rows:recorded.rows.slice(0,4)},...[[0,99,1000,1,true],[0,99,0,0,'true'],[1,99,1,0,true],
        [0,99,1,0,true,'discard'],[0,0,1,0,true]].map(r=>({rows:[r,...recorded.rows.slice(1)]}))]){
      expect(readInspection({...recorded,...delta},args)).toEqual({state:'mismatch'});
    }
    const drift=structuredClone(recorded);
    drift.rows[3][4]=true;
    expect(readInspection(drift,args)).toEqual({state:'mismatch'});
    expect(readInspection(recorded,{...args,items:0})).toEqual({state:'mismatch'});
    expect(readInspection(recorded,{...args,sigops:0})).toEqual({state:'mismatch'});
    const partial={...recorded,rows:recorded.rows.slice(0,2)};
    expect(readInspection(partial,{...args,verdict:'rejected'}).rows.length).toBe(2);
    expect(readInspection(undefined,args)).toEqual({state:'unavailable'});
    expect(readInspection({state:'disabled'},args)).toEqual({state:'disabled'});
  });
  it('rejects offsets inside pushed data and displays only known error names',()=>{
    const row={...recorded,operations:2,rows:[[0,1,0,0,true],[1,0,1,0,true]]};
    expect(readInspection(row,{...args,redeem:'010087'})).toEqual({state:'mismatch'});
    expect(diagnostic('InvalidStackOperation').detail).toContain('missing');
    for(const code of [null,'constructor','InvalidStackOperation(content)','Unexpected','__proto__'])expect(diagnostic(code)).toBeNull();
    const html=renderToStaticMarkup(createElement(NativeInspection,{...args,view:context().view,
      inspection:{state:'timeout'},problem:diagnostic('VerifyError')}));
    expect(html).toContain('No recorded steps');
    expect(html).toContain('execution unknown');
    expect(html).not.toContain('Recorded instruction');
  });
});

function hash(body) {
  return traceHash({lock:body.lock,inputs:[{amount:'100000000',sequence:body.sequence,daa:'1',
    redeem:body.redeem,items:body.items,sigops:body.sigops}],outputs:[{value:body.value,output:body.output}]});
}

describe('Temporary per-case inputs',()=>{
  it('measures literal zero and empty pushes exactly at the 12,000 byte witness boundary',()=>{
    const ctx=context(),row=pathCase(ctx.view,0);
    const witness=[...Array(5).fill('11'.repeat(2048)),'11'.repeat(1740),'00'].join(' ');
    const exact={...row,witness};
    expect(caseIssue(exact,ctx.view,1)).toBe('');
    expect(caseRequest(ctx,exact).items.length).toBe(7);
    expect(transactionFromCase(ctx,exact).inputs[0].witness).toBe(witness);
    expect(caseIssue({...exact,witness:witness+' -'},ctx.view,1)).toMatch(/12,000/);
  });
  it('distinguishes a busy or expired engine from rejection without reflecting server error text',async()=>{
    const ctx=context(),row=pathCase(ctx.view,0);
    for(const [reason,expected] of [['busy',/queue is full/],['timeout',/timed out/],['error',/unavailable/]]){
      const fetchImpl=async()=>({ok:false,status:503,json:async()=>({reason,error:'internal response'})});
      await expect(runCases(ctx,[row],{fetchImpl})).rejects.toThrow(expected);
      await expect(replayTransaction(ctx,sampleTransaction(ctx.view),null,true,{fetchImpl})).rejects.toThrow(expected);
    }
  });
  it('compares bytes, zero-length pushes, no pushes and skips without mutating public state',()=>{
    const ctx=context(),base=pathCase(ctx.view,0),before=JSON.stringify(ctx.project);
    const cases=['00','-','','- 01 00'];
    const requests=cases.map(witness=>caseRequest(ctx,{...base,witness,sigops:'0'}));
    expect(requests.map(r=>r.items)).toEqual([['00'],[''],[],['','01','00']]);
    expect(requests.every(r=>r.sigops===0&&r.redeem===ctx.view.redeem)).toBe(true);
    expect(new Set(requests.map(hash)).size).toBe(4);
    expect(JSON.stringify(ctx.project)).toBe(before);
    expect(caseRequest(ctx,base).items).toEqual(['01']);
    expect(caseRequest(ctx,{...base,witness:'00',variant:'missing'}).items).toEqual([]);
    expect(()=>caseRequest({...ctx,rawConsent:false},{...base,witness:'00'})).toThrow(/Confirm/);
    for(const delta of [{witness:'0'},{witness:'zz'},{witness:'00 '.repeat(33)},{witness:'00'.repeat(2049)},
      {sigops:'65'},{sigops:'-1'},{witness:'',variant:'missing'}]){
      expect(caseIssue({...base,...delta},ctx.view,1)).not.toBe('');
    }
    const typed=context('');
    expect(()=>caseRequest(typed,{...pathCase(typed.view,0),witness:'01'})).toThrow(/raw scripts/);
  });
  it('collects only the requested case and validates a returned digest even without a recording',async()=>{
    const ctx=context(),base=pathCase(ctx.view,0);
    const fetchImpl=vi.fn(async(_,options)=>{
      const body=JSON.parse(options.body),trace=hash(body);
      return {ok:true,json:async()=>({context:'p2sh-v0-synthetic',broadcast:false,trace,
        result:body.items[0]==='01'?'accepted':'rejected',vm_error:body.items[0]==='01'?null:'EvalFalse',
        inspection:{...recorded,digest:trace}})};
    });
    const output=await runCases(ctx,[{...base,witness:'-'},base],{inspect:1,fetchImpl});
    expect(fetchImpl.mock.calls.map(r=>JSON.parse(r[1].body).inspect)).toEqual([undefined,0]);
    expect(output[0].inspection).toBeUndefined();
    expect(output[0].diagnostic.code).toBe('EvalFalse');
    expect(output[1].inspection.state).toBe('recorded');
    const stale=async()=>({ok:true,json:async()=>({context:'p2sh-v0-synthetic',result:'accepted',broadcast:false,trace:digest})});
    await expect(runCases(ctx,[base],{fetchImpl:stale})).rejects.toThrow(/match/);
    await expect(runCases(ctx,[base],{inspect:1,fetchImpl})).rejects.toThrow(/case/);
  });
  it('binds a selected multi-input record to that index, preserving the main result if inspection differs',async()=>{
    const ctx=context(),draft=sampleTransaction(ctx.view);
    draft.inputs[0].witness='01';
    draft.inputs.push({...sampleInput(ctx.view,'custom'),redeem:ctx.view.redeem,witness:'01'});
    let mismatch=false;
    const fetchImpl=vi.fn(async(_,options)=>{
      const {transaction:tx,inspect,context}=JSON.parse(options.body);
      const trace=traceHash(tx),selected=traceHash(tx,null,1);
      expect(inspect).toBe(1);
      expect(selected).not.toBe(trace);
      return {ok:true,json:async()=>({context,broadcast:false,parent_checked:false,trace,
        reference_id:'ab'.repeat(32),result:'accepted',inputs:[0,1].map(index=>({index,result:'accepted'})),
        input_sompi:'200000000',output_sompi:tx.outputs[0].value,fee_sompi:String(200000000n-BigInt(tx.outputs[0].value)),
        relay_floor_sompi:'1',mass:{compute:'1',storage:'1',normalized_transient:'1',estimated_bytes:'1'},
        inspection:{...recorded,index:1,digest:mismatch?trace:selected}})};
    });
    const run=inspect=>replayTransaction(ctx,draft,null,true,{fetchImpl,inspect});
    expect((await run(1)).inspection.state).toBe('recorded');
    mismatch=true;
    const result=await run(1);
    expect(result.inspection.state).toBe('mismatch');
    expect(result.result.result).toBe('accepted');
    await expect(run(2)).rejects.toThrow(/input/);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe('Move a case into a new transaction without sending it',()=>{
  it('carries exact raw items, amounts, lock and sequence, preserving omission and requiring fresh consent',()=>{
    const ctx=context(),before=JSON.stringify(ctx.project);
    for(const variant of ['match','missing','destination']){
      const row={...pathCase(ctx.view,0),witness:'- 00 Ff 01',sigops:'0',variant,
        lock:'9007199254740993',sequence:'18446744073709551615',value:'1'};
      const draft=transactionFromCase(ctx,row);
      expect(()=>prepareTransaction(ctx,draft)).toThrow(/Confirm/);
      const tx=prepareTransaction(ctx,draft,null,true).transaction;
      const single=caseRequest(ctx,row);
      expect(traceHash(tx)).toBe(hash(single));
      expect(tx.inputs[0].items).toEqual(variant==='missing'?[]:['','00','Ff','01']);
    }
    expect(JSON.stringify(ctx.project)).toBe(before);
  });
  it('preserves typed path selection and signer subset, deriving signatures only on a fresh replay',()=>{
    const sign=vi.fn(fixture.sign);
    for(const kind of ['vault','escrow','guarded','restricted']){
      const project=example(kind,network),view=compileProject(project,network,fixture.pub);
      const ctx={project,view,fixture:{pub:fixture.pub,sign},network,items:[]};
      for(const path of view.paths)for(const variant of Object.keys(variants(view,view.paths.indexOf(path),0))){
        const row={...pathCase(view,view.paths.indexOf(path)),variant};
        if(kind==='vault'&&row.index===0)row.roles=['a','c'];
        sign.mockClear();
        const draft=transactionFromCase(ctx,row);
        expect(sign).not.toHaveBeenCalled();
        const single=caseRequest(ctx,row);
        const first=sign.mock.calls;
        sign.mockClear();
        const tx=prepareTransaction(ctx,draft).transaction;
        expect(sign.mock.calls).toEqual(first);
        expect(tx.inputs[0].items.map(h=>h.length)).toEqual(single.items.map(h=>h.length));
        expect(tx.outputs).toEqual([{value:single.value,output:single.output}]);
        expect(tx.inputs[0]).toMatchObject({sequence:single.sequence,redeem:single.redeem,sigops:single.sigops});
        expect(tx.lock).toBe(single.lock);
      }
    }
  });
  it('rejects invalid raw slot boundaries, stale project bytes and unrepresentable values',()=>{
    const ctx=context(),row=pathCase(ctx.view,0);
    for(const item of ['-','01 02','gg','0']){
      expect(()=>transactionFromCase({...ctx,items:[item]},row)).toThrow();
    }
    expect(()=>transactionFromCase(ctx,{...row,value:'100000001'})).toThrow();
    expect(()=>transactionFromCase(ctx,{...row,lock:'18446744073709551616'})).toThrow();
    expect(()=>transactionFromCase({...ctx,project:{...ctx.project,raw:'51'}},row)).toThrow(/changed/);
  });
});

// Opt in with the ordinary replay and the separate inspection example.
// No network or wallet initialization. Identities live only in this suite.
const primary=process.env.COVEX_TOCCATA_EXEC;
const recorder=process.env.COVEX_TOCCATA_INSPECT;
const configured=primary&&recorder&&existsSync('/usr/bin/prlimit');
describe.skipIf(!configured)('Pinned native parity across complete browser-generated replays',()=>{
  function exercise(tx,index,verdict){
    const wire=Buffer.from(replayBytes(tx,null,index));
    const replay=spawnSync(primary,['replay',wire.toString('hex')],{timeout:5000,env:{},stdio:'pipe'});
    expect(replay.status).toBe(verdict==='accepted'?0:1);
    const vmError=replay.status===0?null:replay.stderr.toString().trim().split(/[ (]/)[0];
    if(vmError)expect(diagnostic(vmError)?.code).toBe(vmError);
    const capture=spawnSync('/usr/bin/prlimit',['--as=268435456','--cpu=1','--core=0','--fsize=0','--nofile=32','--',recorder],
      {input:wire,timeout:750,maxBuffer:16384,env:{},stdio:'pipe'});
    expect(capture.status).toBe(0);
    expect(capture.stderr.length).toBe(0);
    const report=JSON.parse(capture.stdout);
    expect(report.error).toBe(vmError);
    const digest=traceHash(tx,null,index),input=tx.inputs[index];
    const record=readInspection({...report,state:'recorded',digest},
      {index,digest,redeem:input.redeem,verdict,items:input.items.length,sigops:input.sigops});
    expect(record.state).toBe('recorded');
    return record;
  }
  it('replays the public arithmetic example and the false equality',()=>{
    const file=JSON.parse(readFileSync(new URL('../../public/examples/arithmetic.source.json',import.meta.url),'utf8'));
    expect(file.source.trim()).toBe('OP_2 OP_3 OP_ADD OP_5 OP_EQUAL');
    for(const [raw,expected,verdict] of [[file.source,'5253935587','accepted'],
      [file.source.replace('OP_5','OP_4'),'5253935487','rejected']]){
      const ctx=context(raw),draft=sampleTransaction(ctx.view);
      expect(ctx.view.redeem).toBe(expected);
      const detail=exercise(prepareTransaction(ctx,draft,null,true).transaction,0,verdict);
      expect(detail.rows.map(r=>r.main)).toEqual([0,1,2,1,2]);
      expect(detail.rows.every(r=>r.visit==='Active')).toBe(true);
    }
  });
  it.each([['01','accepted'],['00','rejected'],['-','rejected'],['80','rejected']])('matches conditional witness %s', (witness,verdict)=>{
    const ctx=context(),draft=sampleTransaction(ctx.view);
    draft.inputs[0].witness=witness;
    const {transaction}=prepareTransaction(ctx,draft,null,true);
    const detail=exercise(transaction,0,verdict);
    expect(detail.rows[1].visit).toBe(verdict==='accepted'?'Active':'Skipped');
    expect(detail.rows[3].visit).toBe(verdict==='accepted'?'Skipped':'Active');
  });
  it('distinguishes empty, zero and absent stack items under the very same lock',()=>{
    for(const [redeem,expected] of [['010087','00'],['0087','-']]){
      const ctx=context(redeem),draft=sampleTransaction(ctx.view);
      for(const witness of ['00','-','']){
        draft.inputs[0].witness=witness;
        exercise(prepareTransaction(ctx,draft,null,true).transaction,0,witness===expected?'accepted':'rejected');
      }
    }
  });
  it('matches both observed inputs after sample signing, omission and changed signatures',()=>{
    const ctx=context(''),draft=sampleTransaction(ctx.view);
    draft.inputs.push(sampleInput(ctx.view,'sample'));
    for(const variation of ['match','signature','missing']){
      draft.inputs[0].variant=variation;
      const {transaction}=prepareTransaction(ctx,draft);
      const group=exercise(transaction,0,variation==='match'?'accepted':'rejected');
      if(variation==='match')expect(group.sigops).toBeGreaterThan(0);
      expect(exercise(transaction,1,'accepted').sigops).toBe(1);
    }
  });
});
