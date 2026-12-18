import { describe,it,expect,vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { example,rule,simulationKeys,compileProject,push,exportProject } from './logicProject.js';
import { p2shLockHex } from './kaspaScript.js';
import { caseIssue,caseRequest,pathCase } from './scenarioLab.js';
import { quickChecks,scenarioFacts,scriptTrace } from './logicChecks.js';
import { openLogicSession,logicStore } from './logicSession.js';
import { inspectWorkspace } from './logicWorkspace.js';
import ScenarioLab from '../pages/ScenarioLab.jsx';
import LogicInspector from '../pages/LogicInspector.jsx';

const network='testnet',fixture=simulationKeys();
function context(kind='vault',modify=()=>{}) {
  const project=example(kind,network);
  modify(project);
  const view=compileProject(project,network,fixture.pub);
  return {project,network,fixture,view,items:[],index:0};
}

describe('Logic inspection and test setup',()=>{
  it('distinguishes pushed check bytes from executable checks in conditional branches',()=>{
    const raw='02acb063ad675168';
    const rows=scriptTrace(raw);
    expect(rows.filter(r=>r.category==='Checks').map(r=>r.offset)).toEqual([4]);
    expect(rows[0]).toMatchObject({label:'Push 2 bytes',category:'Data',offset:0});
    expect(rows[2].depth).toBe(1);
    expect(rows[1].category).toBe('Branches');
    const html=renderToStaticMarkup(createElement(LogicInspector,{project:{raw},view:{redeem:raw}}));
    expect(html).toContain('Read-only');
    expect(html).not.toContain('Absolute lock');
    expect(()=>scriptTrace('03ac')).toThrow();
  });
  it('explains roles, outcome and value without running or signing',()=>{
    const ctx=context(),sign=vi.fn();
    const html=renderToStaticMarkup(createElement(ScenarioLab,{...ctx,dedicated:true,fixture:{pub:fixture.pub,sign}}));
    for (const label of ['Test spending conditions','Add failure cases','Sample signers','Synthetic transaction','2 of 3']) expect(html).toContain(label);
    expect(sign).not.toHaveBeenCalled();
    const facts=scenarioFacts(ctx.view,{...pathCase(ctx.view,0),roles:['a']},0);
    expect(facts.checks[0]).toMatchObject({required:2,signed:['a']});
    expect(facts.reasons[0]).toContain('empty');
    expect(facts.remainder).toEqual('1000000');
  });
  it('does not silently accept unrelated, repeated or absent roles',()=>{
    const {view}=context();
    for(const roles of [['d'],['a','a'],[]]) expect(caseIssue({...pathCase(view,0),roles,variant:'signature'},view,0)).toBeTruthy();
    expect(scenarioFacts(view,{...pathCase(view,1),lock:'1.2'},0).issue).toBeTruthy();
  });
  it('binds original bytes to the network, validates drafts and refuses invalid explicit links',()=>{
    const tab=new Map(),storage={getItem:k=>tab.get(k),setItem:(k,v)=>tab.set(k,v)};
    const query=new URL(inspectWorkspace('aC',network,storage),'https://local.invalid').searchParams;
    const id=query.get('workspace'),key=logicStore(network,id);
    expect(openLogicSession(query,'mainnet',storage).error).toBeTruthy();
    expect(openLogicSession(new URLSearchParams(),network,storage)).toEqual({workspace:''});
    expect(openLogicSession(new URLSearchParams('workspace='),network,storage).error).toBeTruthy();
    const base=openLogicSession(query,network,storage).project;
    expect(base.raw).toBe('ac');
    tab.set(logicStore(network),exportProject(base));
    expect(openLogicSession(new URLSearchParams(),network,storage).project.raw).toBe('ac');
    expect(openLogicSession(new URLSearchParams('start=vault'),network,storage).project).toBeUndefined();
    const edited=exportProject({...base,raw:'51'});
    tab.set(key,edited);
    expect(openLogicSession(query,network,storage)).toMatchObject({original:{raw:'ac'},project:{raw:'51'}});
    tab.set(key,edited.replace('51','52'));
    expect(openLogicSession(query,network,storage)).toMatchObject({project:{raw:'ac'},notice:expect.stringMatching(/verified/)});
    tab.set('covex.logic.source.'+id,'51');
    expect(openLogicSession(query,network,storage).error).toBeTruthy();
    query.append('workspace',id);
    expect(openLogicSession(query,network,storage).error).toBeTruthy();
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
describe.skipIf(!existsSync(exe))('Reference VM checks for Test',()=>{
  it.each([['a','c'],['b','c'],['c','a'],['a'],[]])('honors signer eligibility in contract order (%s, %s)',(...roles)=>{
    const ctx=context();
    expect(replay(caseRequest(ctx,{...pathCase(ctx.view,0),roles}))).toBe(roles.length>=2?'accepted':'rejected');
  });
  it.each([['savings',0],['vault',0],['vault',1],['restricted',0],['escrow',0]])('replays all standard failures for %s path %s',(kind,index)=>{
    const ctx=context(kind);
    const checks=quickChecks(ctx.view,index,0);
    expect(checks.some(r=>r.variant==='signature')).toBe(true);
    for(const row of checks) expect(replay(caseRequest(ctx,row)),row.name).toBe(row.expected);
  });
  it('tests both clocks and keeps amount changes above zero',()=>{
    const ctx=context('restricted',p=>{
      p.paths[0].rules[1].value='1';
      p.paths[0].rules.unshift(rule('time'),rule('delay'));
    });
    const cases=quickChecks(ctx.view,0,0);
    expect(cases.some(r=>r.value==='2')).toBe(true);
    for(const row of cases) expect(replay(caseRequest(ctx,row)),row.name).toBe(row.expected);
  });
});
