import { describe,it,expect,vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { apiUrl } from './apiBase.js';
import { example,rule,simulationKeys,compileProject,push } from './logicProject.js';
import { p2shLockHex } from './kaspaScript.js';
import { boundaryCases,caseIssue,caseRequest,pathCase,runCases,CASE_LIMIT } from './scenarioLab.js';
import ScenarioLab from '../pages/ScenarioLab.jsx';

const network='testnet', fixture=simulationKeys();
function context(kind='savings',modify=()=>{}) {
  const project=example(kind,network);
  modify(project);
  const view=compileProject(project,network,fixture.pub);
  return {project,network,fixture,view,items:[],index:0};
}
const reply=(result='accepted',extra={})=>({ok:true,status:200,
  json:async()=>({result,context:'p2sh-v0-synthetic',broadcast:false,...extra})});

describe('Comparison cases',()=>{
  it('renders controls without signing or sending samples',()=>{
    const ctx=context('vault'), sign=vi.fn();
    const html=renderToStaticMarkup(createElement(ScenarioLab,{...ctx,fixture:{pub:fixture.pub,sign}}));
    expect(html).toContain('Add boundaries');
    expect(html).toContain('Add all paths');
    expect(html).toContain('Run 1 case');
    expect(sign).not.toHaveBeenCalled();
  });
  it('varies one field per boundary, without mutating the project',()=>{
    const {view}=context('vault',p=>p.paths[0].rules.unshift(rule('time'),rule('delay'),rule('amount'),rule('secret')));
    const [base,...other]=boundaryCases(view,0,0);
    expect(other).toHaveLength(9);
    expect(other.length+1).toBeLessThanOrEqual(CASE_LIMIT);
    for(const c of other) {
      expect(caseIssue(c,view,0)).toBe('');
      expect(['variant','lock','sequence','value'].filter(f=>c[f]!==base[f])).toHaveLength(1);
    }
    expect(view.paths[0].lock).toBe(base.lock);
    expect(view.paths[0].value).toBe(base.value);
  });
  it.each(['1','100000000'])('keeps output cases in the synthetic budget at %s sompi',value=>{
    const {view}=context('restricted',p=>p.paths[0].rules[1].value=value);
    for(const c of boundaryCases(view,0,0)) expect(caseIssue(c,view,0)).toBe('');
  });
  it.each([['lock','1.2'],['sequence','18446744073709551616'],['sequence','-1'],['value','0'],['value','100000001'],['value','1e2'],['variant','secret'],['expected','signed']])('refuses %s %s before invoking the transport',async(k,v)=>{
    const ctx=context(), fetchImpl=vi.fn();
    await expect(runCases(ctx,[{...pathCase(ctx.view,0),[k]:v}],{fetchImpl})).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('preserves exact unsigned values and signs only for the test key set',()=>{
    const ctx=context(), row={...pathCase(ctx.view,0),lock:'18446744073709551615',sequence:'9007199254740993'};
    expect(caseRequest(ctx,row)).toMatchObject({lock:row.lock,sequence:row.sequence});
    const bound=context('savings',p=>p.actors[0].publicKey=fixture.pub.a);
    expect(()=>caseRequest(bound,row)).toThrow(/blank participant/);
    const stale={...ctx,view:{...ctx.view,redeem:'00'}};
    expect(()=>caseRequest(stale,row)).toThrow(/script changed/);
  });
  it('requires explicit raw data consent and preserves empty stack items',()=>{
    const ctx=context('custom',p=>Object.assign(p,{raw:'OpEqual',witness:['bytes','bytes']}));
    const row=pathCase(ctx.view,0);
    expect(()=>caseRequest(ctx,row)).toThrow(/only sample/);
    expect(caseRequest({...ctx,rawConsent:true},row).items).toEqual(['','']);
    expect(()=>caseRequest({...ctx,rawConsent:true,items:['abc','00']},row)).toThrow(/hex/);
  });
});

describe('Sequential synthetic API requests',()=>{
  it('sends only scenario fields and reports unexpected results and observations separately',async()=>{
    const ctx=context('escrow'), [a,b]=ctx.view.paths.map((_,i)=>pathCase(ctx.view,i));
    const fetchImpl=vi.fn().mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply('rejected')).mockResolvedValueOnce(reply());
    const results=await runCases(ctx,[a,b,{...a,expected:'observe'}],{fetchImpl});
    expect(results.map(x=>x.match)).toEqual([true,false,null]);
    for(const [url,opts] of fetchImpl.mock.calls){
      expect(url).toBe(apiUrl('/script/scenario'));
      expect(opts).toMatchObject({credentials:'omit',cache:'no-store',redirect:'error',method:'POST'});
      expect(Object.keys(JSON.parse(opts.body)).sort()).toEqual(['items','lock','output','redeem','sequence','sigops','value']);
    }
  });
  it.each([reply('pending'),reply('accepted',{broadcast:true}),reply('accepted',{context:'unrecognized'}),{ok:false,status:429},{ok:false,status:503}])('stops after the first invalid verdict',async(response)=>{
    const ctx=context(), row=pathCase(ctx.view,0), fetchImpl=vi.fn().mockResolvedValue(response), onResult=vi.fn();
    await expect(runCases(ctx,[row,row],{fetchImpl,onResult})).rejects.toThrow();
    expect(onResult).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it('enforces a finite suite and an already cancelled request',async()=>{
    const ctx=context(), row=pathCase(ctx.view,0), fetchImpl=vi.fn();
    await expect(runCases(ctx,Array(CASE_LIMIT+1).fill(row),{fetchImpl})).rejects.toThrow(/12/);
    await expect(runCases(ctx,[row],{fetchImpl,signal:AbortSignal.abort()})).rejects.toThrow(/cancelled/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('honors cancellation during a pending fetch even when the response arrives late',async()=>{
    const ctx=context(), row=pathCase(ctx.view,0), ctrl=new AbortController(), onResult=vi.fn();
    const late=Promise.withResolvers();
    const fetchImpl=vi.fn(()=>late.promise);
    const job=runCases(ctx,[row,row],{fetchImpl,onResult,signal:ctrl.signal});
    ctrl.abort();
    await expect(job).rejects.toThrow(/cancelled/);
    late.resolve(reply());
    await late.promise;
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(onResult).not.toHaveBeenCalled();
  });
  it('bounds time to verdict including a stalled response parser',async()=>{
    vi.useFakeTimers();
    try{
      const ctx=context(), row=pathCase(ctx.view,0);
      const fetchImpl=vi.fn(async()=>({...reply(),json:()=>new Promise(()=>{})}));
      const done=expect(runCases(ctx,[row,row],{fetchImpl})).rejects.toThrow(/30 seconds/);
      await vi.advanceTimersByTimeAsync(30000);
      await done;
      expect(fetchImpl.mock.calls[0][1].signal.aborted).toBe(true);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {vi.useRealTimers();}
  });
});

// Independent replay wire for the same synthetic context used by backend/src/scenario.rs.
const exe=process.env.COVEX_TOCCATA_EXEC || '../backend/toccata-engine/target/debug/toccata-exec';
function replay(req) {
  const bytes=h=>Buffer.from(h,'hex');
  const u=(v,len)=>{const a=Buffer.alloc(8);a.writeBigUInt64LE(BigInt(v));return a.subarray(0,len);};
  const data=b=>Buffer.concat([u(b.length,4),b]);
  const redeem=bytes(req.redeem);
  const witness=bytes([...req.items,req.redeem].map(x=>push(bytes(x))).join(''));
  const wire=Buffer.concat([u(0,2),u(req.lock,8),u(0,4),u(1,2),Buffer.alloc(36),u(req.sequence,8),u(req.sigops,1),
    data(witness),u(100000000,8),u(0,2),data(bytes(p2shLockHex(redeem))),u(1,8),u(0,1),u(1,2),u(req.value,8),u(0,2),data(bytes(req.output)),u(0,2)]);
  const result=spawnSync(exe,['replay',wire.toString('hex')],{timeout:5000,stdio:'pipe'});
  if (![0,1].includes(result.status)||/^replay /.test(String(result.stderr))) throw new Error('VM could not read this fixture.');
  return result.status===0?'accepted':'rejected';
}
describe.skipIf(!existsSync(exe))('Reference VM comparison',()=>{
  it.each([['savings',0],['vault',0],['vault',1],['restricted',0],['escrow',0]])('replays %s path %s with independent defaults and mutations',(kind,index)=>{
    const ctx=context(kind);
    for(const row of boundaryCases(ctx.view,index,0)){
      const answer=replay(caseRequest(ctx,row));
      expect(answer,row.name).toBe(row.expected==='observe'?'accepted':row.expected);
    }
  });
  it('signs the final lock, sequence and output together and rejects a post-signature change',()=>{
    const ctx=context('savings',p=>p.paths[0].rules.push(rule('delay')));
    const input=caseRequest(ctx,{...pathCase(ctx.view,0),lock:'700000009',sequence:'36001',value:'12345678'});
    expect(replay(input)).toBe('accepted');
    expect(replay({...input,value:'12345679'})).toBe('rejected');
    expect(replay(caseRequest(ctx,{...pathCase(ctx.view,0),sequence:'35999'}))).toBe('rejected');
  });
});
