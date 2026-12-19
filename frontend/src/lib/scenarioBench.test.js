import { describe,it,expect,vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { example,simulationKeys,compileProject,rule } from './logicProject.js';
import { compareOutcome,signerCases,sampleFlow } from './scenarioBench.js';
import { caseRequest,caseIssue,CASE_LIMIT } from './scenarioLab.js';
import ScenarioLab from '../pages/ScenarioLab.jsx';

const network='testnet',fixture=simulationKeys();
function context(kind='vault',modify=()=>{}) {
  const project=example(kind,network);
  modify(project);
  const view=compileProject(project,network,fixture.pub);
  return {project,network,fixture,view,items:[],index:0};
}

describe('Scenario comparison',()=>{
  it('shows editable inputs and independent expected and observed columns before any replay',()=>{
    const ctx=context(),sign=vi.fn();
    const html=renderToStaticMarkup(createElement(ScenarioLab,{...ctx,dedicated:true,fixture:{pub:fixture.pub,sign}}));
    for (const label of ['Test spending conditions','Add signer sets','Expected','Observed','Not run','Lock time','Input sequence','Output in sompi']) expect(html).toContain(label);
    expect(sign).not.toHaveBeenCalled();
  });
  it('covers both sides of quorum and preserves the original signing order',()=>{
    const ctx=context(),cases=signerCases(ctx.view,0);
    expect(cases.filter(c=>c.expected==='accepted').map(c=>c.roles)).toEqual([['a','b'],['a','c'],['b','c']]);
    expect(cases.filter(c=>c.expected==='rejected').map(c=>c.roles)).toEqual([['a'],['b'],['c']]);
    for(const c of cases){
      const req=caseRequest(ctx,c);
      expect(req.items.slice(0,2).filter(Boolean).length).toBe(c.roles.length);
    }
    expect(signerCases(ctx.view,1).map(c=>c.expected)).toEqual(['rejected','accepted']);
  });
  it('checks overlapping single and group approvals together',()=>{
    const ctx=context('vault',p=>p.paths[0].rules.push(rule('approve')));
    const cases=signerCases(ctx.view,0);
    expect(cases.filter(c=>c.expected==='accepted').map(c=>c.roles)).toEqual([['a','b'],['a','c']]);
    expect(cases.filter(c=>c.expected==='rejected').map(c=>c.roles)).toEqual([['a'],['b','c']]);
  });
  it.each([1,2,3,4])('bounds generated cases for %i of 4 signers',required=>{
    const {view}=context('vault',p=>Object.assign(p.paths[0].rules[0],{required,who:['a','b','c','d']}));
    const cases=signerCases(view,0);
    expect(cases.length+1).toBeLessThanOrEqual(CASE_LIMIT);
    for(const c of cases) expect(caseIssue(c,view,0)).toEqual('');
  });
  it('never infers signers from opaque scripts or paths without signatures',()=>{
    expect(signerCases(context('custom',p=>p.raw='51').view,0)).toEqual([]);
    expect(signerCases(context('savings',p=>p.paths[0].rules.pop()).view,0)).toEqual([]);
  });
  it('balances a one KAS sample across relock, payment and rejection',()=>{
    const row={index:0,variant:'match',value:'99000000'};
    const vault=context(),pay=context('restricted');
    expect(sampleFlow(vault.view,vault.project,row,null)).toMatchObject({retained:'99000000',fee:'1000000'});
    const blocked=sampleFlow(vault.view,vault.project,row,{verdict:'rejected'});
    expect(blocked).toMatchObject({retained:'100000000',fee:'0',value:'0'});
    const paid=sampleFlow(pay.view,pay.project,row,{verdict:'accepted'});
    expect(paid).toMatchObject({destination:'Bob',fee:'1000000',retained:'0',value:'99000000'});
    const alternate=sampleFlow(pay.view,pay.project,{...row,variant:'destination'},null);
    expect(alternate.destination).toBe('Alternate test key');
  });
  it('recomputes comparison without manufacturing a verdict',()=>{
    expect(compareOutcome(undefined,'accepted')).toBeNull();
    const result={verdict:'rejected',match:true};
    expect(compareOutcome(result,'observe').match).toBeNull();
    expect(compareOutcome(result,'accepted')).toEqual({verdict:'rejected',match:false});
    expect(result.match).toBe(true);
  });
});
