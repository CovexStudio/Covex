import {describe,it,expect} from 'vitest';
import {availableStyles,previewWidth,duplicateSection,canMoveAction,pathBindings} from './designEditing.js';
import {example,compileProject,simulationKeys,rule} from './logicProject.js';
import {initialPages,exportBundle,importBundle} from './studioBundle.js';

describe('design tools',()=>{
  it('reuses only allowlisted style properties from another state',()=>{
    const pages={base:{},active:{name:'Example',design:{actions:{private:{}},style:{accent:'#abcdef',inset:23,unexpected:'ignored'}}}};
    const sources=availableStyles(pages,{base:'Default',active:'Active'},'base');
    expect(sources).toHaveLength(1);
    expect(sources[0].style).toMatchObject({accent:'#ABCDEF',inset:23});
    expect(JSON.stringify(sources)).not.toMatch(/Example|ignored|private/);
    sources[0].style.inset=10;
    expect(pages.active.design.style.inset).toBe(23);
  });
  it('accepts whole viewport widths in range',()=>{
    for(const n of [280,320,390,520,521,768,899,900,1440,1920])expect(previewWidth(String(n))).toBe(n);
    for(const n of ['279','1e3','1.2','1921','1024px',''])expect(previewWidth(n)).toBeNull();
  });
  it('duplicates inert nested content only and round-trips independently of the default state',()=>{
    const project=example('vault','mainnet'), pages=initialPages(project);
    const original=[...pages.base.design.sections,{type:'faq',on:true,title:'Why?',items:[{title:'When?',body:'Read the contract.'}]}];
    const next=duplicateSection(original,7);
    next[8].items[0].body='Check the rules.';
    expect(original[7].items[0].body).toBe('Read the contract.');
    expect(duplicateSection(next,2)).toBe(next);
    const full=Array(12).fill(next[8]);
    expect(duplicateSection(full,8)).toBe(full);
    pages.active={...pages.base,design:{...pages.base.design,sections:next}};
    const copy=importBundle(exportBundle(project,pages),'mainnet');
    expect(copy.project).toEqual(project);
    expect(copy.pages.active.design.sections.at(-1).items[0].body).toBe('Check the rules.');
    expect(copy.pages.base.design.sections).toHaveLength(7);
  });
  it('keeps main actions pinned and disables unreachable moves',()=>{
    const list=[{d:{primary:true}},{d:null},{d:null}];
    expect(canMoveAction(list,0,1)).toBe(false);
    expect(canMoveAction(list,1,-1)).toBe(false);
    expect(canMoveAction(list,1,1)).toBe(true);
    expect(canMoveAction(list,2,1)).toBe(false);
  });
  it('reads compiled minimums and public participants without inferring live results',()=>{
    const project=example('vault','mainnet');
    project.paths[1].rules.push({...rule('time'),value:'711111111'},rule('delay'),rule('amount'));
    const output=compileProject(project,'mainnet',simulationKeys().pub);
    const bindings=pathBindings(project,output);
    expect(bindings[0]).toEqual([['Signers','2 of Alice, Bob, Casey']]);
    expect(bindings[1]).toEqual([['Signer','Dana'],['Minimum DAA','711111111'],['Relative delay','36000 DAA units'],['Output','99000000 sompi']]);
    expect(pathBindings(project,{error:'Uncompiled'})).toEqual([]);
    expect(pathBindings(project,{...output,opaque:true})).toEqual([]);
    expect(pathBindings({...project,raw:'51'},output)).toEqual([]);
  });
});
