import { describe, expect, it } from 'vitest';
import { pagePalette, siteConfigOf, saveStudioDesign } from '../siteDesign.js';
import { exportProject, example, compileProject, simulationKeys } from '../logicProject.js';
import { inspectWorkspace, readLogicWorkspace } from '../logicWorkspace.js';
import { applicationKey, openProjectFile, recentApplications, exportBundle, importBundle, initialPages, designModel } from '../studioBundle.js';
import { checkedAmount, portfolioRows, matchPortfolio } from '../portfolio.js';

const network = 'testnet-10';
const p = example('vault',network);
const pages = initialPages(p);
pages.active = siteConfigOf({...pages.base, name:'Active vault'});
const text = exportBundle(p,pages);
describe('Covex application files',()=>{
  it('round-trips variant pages and leaves actors unbound',()=>{
    expect(importBundle(text,network)).toEqual({project:p,pages});
    expect(JSON.parse(text).covenant.artifact).toEqual({format:'draft'});
    expect(exportBundle(p,{active:pages.active,base:pages.base})).toContain(JSON.parse(text).sha256);
  });
  it('rejects unknown pages, altered rules, changed designs, malformed input, wrong network and extra fields',()=>{
    expect(()=>exportBundle(p,{...pages,missing:pages.base})).toThrow();
    for(const input of [text.replace('Active vault','Active'),text.replace('700000000','600000000'),'null','no JSON',
      JSON.stringify({...JSON.parse(text),unexpected:true})])expect(()=>importBundle(input,network)).toThrow();
    expect(()=>importBundle(text,'mainnet')).toThrow();
    expect(()=>exportBundle({...p,witnessValues:['00']},pages)).toThrow();
  });
  it('binds action presentation to the exact path and participants',()=>{
    const a=designModel(p,compileProject(p,network,simulationKeys().pub)).model.actions;
    expect(a.map(x=>x.label)).toEqual(['Approve','Recover']);
    const changed=example('vault',network);
    changed.paths.reverse();
    expect(designModel(changed,{}).model.actions[0].name).not.toEqual(a[0].name);
    expect(designModel({...p,raw:'51'},{}).model.actions).toEqual([]);
    expect(designModel(p,{error:'unknown'}).model.actions).toEqual([]);
    expect(saveStudioDesign({},null)).toBe(false);
  });
  it('copies script bytes only and refuses network drift or a substituted value',()=>{
    const map=new Map(),storage={getItem:k=>map.get(k),setItem:(k,v)=>map.set(k,v)};
    const path=inspectWorkspace('01AC51',network,storage);
    const id=path.split('=').at(-1);
    expect([...map.values()]).toEqual(['01ac51']);
    expect(readLogicWorkspace(id,network,storage).raw).toEqual('01ac51');
    expect(readLogicWorkspace(id,'mainnet',storage)).toBeNull();
    map.set([...map.keys()][0],'51');
    expect(readLogicWorkspace(id,network,storage)).toBeNull();
    expect(()=>inspectWorkspace('abc',network,storage)).toThrow();
  });
});
describe('address summaries',()=>{
  const row={tx_id:'aa',name:'Escrow',funding_state:'funded',current_balance_kas:1.005};
  it('separates unavailable, empty and verified balances at sompi precision',()=>{
    expect(checkedAmount(row)).toBe((1.005).toLocaleString(undefined,{maximumFractionDigits:8}));
    expect(checkedAmount({...row,current_balance_kas:1e-8})).toMatch(/00000001$/);
    expect(checkedAmount({...row,current_balance_kas:null})).toBeNull();
    expect(checkedAmount({...row,funding_state:'unverified'})).toBeNull();
    expect(checkedAmount({...row,funding_state:'empty'})).toBe('0');
    expect(matchPortfolio([row],'esc','funded')).toEqual([row]);
    expect(matchPortfolio([row],'esc','unverified')).toEqual([]);
  });
  it('rejects an error body or another account or page',()=>{
    const base={covenants:[row],address:'x',offset:100};
    expect(portfolioRows(base,'x',100)).toEqual(base);
    for(const invalid of [{...base,error:'offline'},{...base,address:'y'},{...base,offset:0},{...base,covenants:[null]}])
      expect(()=>portfolioRows(invalid,'x',100)).toThrow();
  });
});

describe('Project browser and designer',()=>{
  it('accepts an independent rules file with a new default design',()=>{
    expect(openProjectFile(exportProject(p),network)).toEqual({project:p,pages:initialPages(p)});
    expect(()=>openProjectFile(exportProject(p),'mainnet')).toThrow();
  });
  it('lists only intact drafts with matching networks and deduplicates the latest',()=>{
    const id='a'.repeat(32);
    const entries=new Map([[applicationKey(network,id),text],
      [applicationKey(network,'b'.repeat(32)),'{}'],
      [applicationKey('mainnet','c'.repeat(32)),text],
      ['covex.latest.application.'+network,id]]);
    const storage={getItem:k=>entries.get(k),key:i=>[...entries.keys()][i],length:entries.size};
    expect(recentApplications(network,storage)).toEqual([{id,name:p.name}]);
    expect(recentApplications(network,{ getItem(){throw Error();} })).toEqual([]);
  });
  it('keeps the custom page readable when accent and background coincide',()=>{
    for(const [bg,ink] of [['#F0F0FA','#000000'],['#030708','#ffffff']]){
      const chosen=pagePalette({background:bg,accent:bg});
      expect(chosen.text).toBe(ink);
      expect(chosen.accent).toBe(ink);
    }
  });
  it('preserves bounded layout overrides on the intended states only',()=>{
    const style={titleSize:60,phoneSize:29,gap:16,background:'#FAFBFC',inset:26,corners:0,motion:'rise',align:'end'};
    const config=siteConfigOf({name:'Settled',design:{style}});
    const file=exportBundle(p,{...pages,resolved:config,refunded:config});
    const result=importBundle(file,network);
    expect(result.pages.refunded.design.style).toMatchObject(style);
    expect(result.pages.resolved.design.style).toMatchObject(style);
    expect(result.pages.base.design.style).not.toHaveProperty('gap');
    const invalid=siteConfigOf({design:{style:{gap:-1,phoneSize:1000,align:'unknown',motion:'flash'}}});
    expect(invalid.design.style).toEqual(pages.base.design.style);
  });
});
