import { describe,it,expect } from 'vitest';
import { example,exportProject,importProject,rule,compileProject,simulationKeys } from './logicProject.js';
import { quickChecks } from './logicChecks.js';

import { compareRules, guardedProject, moveConditions, quorumProblem, ruleIndex } from './logicRevision.js';
import { pathEffects } from './logicXray.js';

import { assessFunding } from './logicFunding.js';

const network='mainnet',fixture=simulationKeys();
describe('Logic document integrity',()=>{
  it('L1 rejects duplicate keys, rounded thresholds and private fragments in errors',()=>{
    const source=exportProject(example('vault',network));
    for (const replacement of ['"required": 1, "required": 2','"requ\\u0069red": 4, "required": 2','"required": 2.00000000000000001']){
      expect(()=>importProject(source.replace('"required": 2',replacement),network)).toThrow();
    }
    let failure;
    try{ importProject('{"example":"private-sentinel" trailing}',network); }
    catch (error) { failure=error; }
    expect(failure.message).not.toContain('private-sentinel');
  });
  it('L1a preserves byte-identical selectors, signer order and lock for a three-path project',()=>{
    const draft=example('guarded',network);
    draft.actors.forEach(a=>a.publicKey=fixture.pub[a.id]);
    draft.paths[1].rules.push(rule('delay'));
    const before=compileProject(draft,network);
    const reloaded=importProject(exportProject(draft),network);
    const after=compileProject(reloaded,network);
    expect(after).toEqual(before);
    expect(after.paths.map(path=>path.controls)).toEqual([['01'],['01',''],['','']]);
  });
  it('L5a exercises the quorum directly below, at and above threshold',()=>{
    const view=compileProject(example('vault',network),network,fixture.pub);
    const rows=quickChecks(view,0,0).filter(row=>row.roles);
    expect(rows.map(r=>[r.roles.length,r.expected])).toEqual([[1,'rejected'],[2,'accepted'],[3,'accepted']]);
  });
});

describe('Logic authoring controls',()=>{
  it('L2b maintains relative order, stable rule identities and new byte ranges across group moves',()=>{
    const draft=example('guarded',network);
    const before=compileProject(draft,network,fixture.pub);
    const references=ruleIndex(draft,before);
    const moved=moveConditions(draft.paths[0].rules,[1,0,1],1);
    expect(moved.selected).toEqual([1,2]);
    draft.paths[0].rules=moved.rules;
    const after=compileProject(draft,network,fixture.pub);
    const updated=ruleIndex(draft,after);
    expect(references[0].nodes[0].id).toBe(updated[0].nodes[1].id);
    expect(references[0].nodes[0].bytes.start).not.toBe(updated[0].nodes[1].bytes.start);
    expect(before.lock).not.toEqual(after.lock);
    expect(moveConditions(moved.rules,moved.selected,1)).toBeNull();
    expect(moveConditions(moved.rules,[0],-1)).toBeNull();
    expect(moveConditions(moved.rules,[null],1)).toBeNull();
  });
  it('L3b compares raw and typed programs without rewriting unknown source',()=>{
    const p={...example('vault',network),raw:'ff',witness:['integer']};
    const comparison=compareRules(p,network,fixture.pub);
    expect(comparison.raw.error).toBeTruthy();
    expect(comparison.typed.redeem).toBeTruthy();
    expect(ruleIndex(p,comparison.raw)).toBeNull();
    expect(p.raw).toBe('ff');
    expect(p.witness).toEqual(['integer']);
    const same=compareRules({...p,raw:comparison.typed.redeem},network,fixture.pub);
    expect(same.raw.lock).toBe(same.typed.lock);
    expect(same.first).toBeNull();
    expect(compareRules({...p,raw:'51'},network,fixture.pub).first).toBe(0);
  });
  it('L4 warns about timing overlap on both branches and identifies a weaker signer path',()=>{
    const p=example('vault',network);
    const view=compileProject(p,network,fixture.pub);
    for(const i of [0,1])expect(pathEffects(p,view,i).cautions.join(' ')).toMatch(/compete/);
    expect(pathEffects(p,view,0).cautions.join(' ')).toMatch(/fewer signer/);
    expect(quorumProblem({...rule('quorum'),required:4})).toMatch(/at most 3/);
    expect(quorumProblem(rule('quorum'))).toBe('');
  });
});

it('L4 keeps copied simulation keys analysis-only after export and refuses a funding plan',()=>{
  const draft=example('vault',network);
  draft.actors.forEach(actor=>actor.publicKey=fixture.pub[actor.id]);
  const guarded=guardedProject(draft,fixture.pub);
  expect(guarded.analysisOnly).toBe(true);
  expect(draft.analysisOnly).toBeUndefined();
  const restored=importProject(exportProject(guarded),network);
  expect(()=>assessFunding(restored,network)).toThrow(/analysis only/);
  expect(guardedProject(restored,{})).toBe(restored);
  expect(guardedProject(draft,{})).toBe(draft);
});
