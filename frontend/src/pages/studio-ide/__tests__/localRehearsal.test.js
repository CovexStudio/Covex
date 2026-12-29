import { it, expect, vi, afterEach } from 'vitest';
import { blankDesign, exportDesign, importDesign } from '../../../lib/platform/studioDraftProject.js';
import { checkedFlow, sceneNames } from '../../../lib/platform/studioDraftScenes.js';
import { SCENES } from '../ideLifecycle.js';
import { defaults, rehearsal } from '../localRehearsal.js';
import { freezeReview, resumeReview } from '../localReview.js';
import { inspectProgram } from '../localProgram.js';

const project=blankDesign();
const fixtures={actor:'Visitor',outcome:'Success',amount:'9007199254740993',clock:'1010'};

it('C6a reaches all mock outcomes and retains exact typed public fixtures',()=>{
  expect(sceneNames).toEqual(Object.keys(SCENES));
  let screen='draft';
  for (const next of ['pending','active','settling','claimable','claimed']) {
    const result=rehearsal(project,screen,fixtures);
    expect(result).toMatchObject({next,amount:'9007199254740993',simulated:true});
    screen=result.next;
  }
  expect(rehearsal(project,'active',{...fixtures,outcome:'Timeout'}).next).toBe('expired');
  expect(rehearsal(project,'expired',fixtures).next).toBe('refund');
  expect(rehearsal(project,'refund',fixtures).next).toBe('refunded');
  const copy={...project,flow:defaults.map(row=>({...row,label:'Custom '+row.label}))};
  expect(importDesign(exportDesign(copy))).toEqual(copy);
  expect(rehearsal(copy,'active',fixtures).fingerprint).not.toBe(rehearsal(project,'active',fixtures).fingerprint);
});
it('C6b rejects unbound actions, missing data, invalid integers and unknown instructions',()=>{
  expect(rehearsal({...project,flow:[]},'active',fixtures)).toMatchObject({issue:expect.any(String),fallback:'error'});
  expect(rehearsal(project,'active',{...fixtures,outcome:'Missing data'})).toMatchObject({issue:expect.any(String),fallback:'expired'});
  for(const amount of ['0','1.2','1e9','18446744073709551616']) expect(rehearsal(project,'active',{...fixtures,amount}).issue).toBeTruthy();
  expect(()=>checkedFlow([{...defaults[0],wallet:'live'}])).toThrow();
  expect(()=>checkedFlow([{...defaults[0],to:'bad'}])).toThrow();
  expect(()=>checkedFlow([defaults[0],defaults[0]])).toThrow();
});

afterEach(()=>vi.unstubAllGlobals());
function storage(){
  const data=new Map();
  return {getItem:key=>data.get(key) ?? null,setItem:(key,val)=>data.set(key,val),removeItem:key=>data.delete(key),
    key:i=>Array.from(data.keys())[i],get length(){return data.size;}};
}
it('C7 freezes one design and resumes the same review after interruption without overwriting the original',async()=>{
  const store=storage();
  vi.stubGlobal('localStorage',store);
  const design=blankDesign('First');
  design.program.source='contract Unit() {}';
  const inspect=await inspectProgram(design.program,async()=>({success:true,contract_name:'Unit',script_hex:'51'}),new AbortController().signal);
  const review=freezeReview(design,inspect,1);
  design.program.source='contract Unit(int threshold) {}';
  expect(()=>freezeReview(design,inspect,2)).toThrow(/current/);
  const url=resumeReview(review);
  expect(resumeReview(review)).toBe(url);
  const draft=store.getItem('covex:studio-drafts');
  expect(JSON.parse(draft)).toHaveLength(1);
  expect(JSON.parse(draft)[0].source).toBe('contract Unit() {}');
  store.setItem('covex:studio-funding:'+review.id,'');
  expect(resumeReview(review)).toBe(url);
  expect(store.getItem('covex:studio-drafts')).toBe(draft);
});
