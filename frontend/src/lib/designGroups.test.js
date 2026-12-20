import { describe, it, expect } from 'vitest';
import { combineText, splitText, duplicateSection, insertLayer, pathBindings } from './designEditing.js';
import { calendarMinute, remainingTime, normalizeDesign, saveStudioDesign, studioDesignFor } from './siteDesign.js';
import { example, compileProject, simulationKeys } from './logicProject.js';
import { exportBundle, importBundle, initialPages } from './studioBundle.js';

const parts = [
  { type:'info', on:true, title:'Receive', body:'Check each output.' },
  { type:'info', on:true, title:'Refund', body:'Wait for the minimum score.' },
];
const columns = combineText(parts,0)[0];

describe('reusable text and schedule layers', () => {
  it('only transforms adjacent visible text, with lossless splitting', () => {
    expect(splitText([columns],0)).toEqual(parts);
    for(const next of [{type:'actions'}, {type:'source'}, {...parts[0],on:false}, {...parts[1],body:''}]) {
      const pair=[parts[0],next];
      expect(combineText(pair,0)).toBe(pair);
    }
    const titled=[{...columns,title:'Read me'}];
    expect(splitText(titled,0)).toBe(titled);
    const long=[{...columns,items:[{title:'x'.repeat(81),body:'Details'}]}];
    expect(splitText(long,0)).toBe(long);
    const full=[columns,...Array(11).fill(parts[0])];
    expect(splitText(full,0)).toBe(full);
    expect(insertLayer(full,columns)).toBe(full);
    expect(insertLayer(parts,{type:'actions'})).toBe(parts);
  });
  it('copies content without sharing objects or changing any rule, binding or other state', () => {
    const project=example('vault','mainnet'), pages=initialPages(project);
    const original=JSON.stringify(pages);
    const add=insertLayer(pages.base.design.sections,columns);
    add.at(-1).items[0].title='Deposit';
    const copy=duplicateSection(add,7);
    copy.at(-1).items[0].title='Check';
    expect(columns.items[0].title).toBe('Receive');
    expect(copy[7].items[0].title).toBe('Deposit');
    expect(JSON.stringify(pages)).toBe(original);
    pages.active={...pages.base,design:{...pages.base.design,sections:copy}};
    pages.pending={...pages.base,design:{...pages.base.design,sections:[{...columns,type:'tabs'},
      {type:'schedule',on:true,title:'Meeting',deadline:'2030-01-02T03:04Z'}]}};
    const result=importBundle(exportBundle(project,pages),'mainnet');
    expect(result.project).toEqual(project);
    expect(result.pages.base).toEqual(pages.base);
    expect(result.pages.pending.design.sections[0]).toEqual({items:columns.items,type:'tabs',title:'',on:true});
    expect(result.pages.pending.design.sections[1].deadline).toBe('2030-01-02T03:04Z');
    expect(result.pages.active.design.sections.at(-1).items[0].title).toBe('Check');
    expect(result.pages.active.design.actions).toEqual(pages.base.design.actions);
  });
  it('limits group settings and removes untyped attributes', () => {
    const design=normalizeDesign({style:{measure:999999,weight:'bold',phoneInset:-2,bodySize:22,textAlign:'absolute'},
      sections:[{type:'columns',count:40,compact:100,css:'display:none',align:'hidden',
        items:Array(14).fill({title:'Ok',body:'Text',onClick:true})}]});
    expect(design.style).not.toHaveProperty('measure');
    expect(design.style).not.toHaveProperty('weight');
    expect(design.style).not.toHaveProperty('textAlign');
    expect(design.sections[0]).toEqual({type:'columns',on:true,count:2,title:'',
      items:Array(6).fill({title:'Ok',body:'Text'})});
    expect(design.sections[1].type).toBe('actions');
    const exact={measure:1200,phoneInset:8,weight:400,bodySize:16,textAlign:'center'};
    const valid=normalizeDesign({style:exact,sections:[{...columns,count:4,align:'end',compact:2}]});
    expect(valid.style).toMatchObject(exact);
    expect(normalizeDesign(valid)).toEqual(valid);
  });
  it('keeps schedule text separate from settlement or eligibility', () => {
    const utc='2028-02-29T12:23Z';
    expect(calendarMinute(utc)).toBe(utc);
    const time=Date.parse(utc);
    for (const other of [null, 1000000000,{},'2027-02-29T12:23Z','2028-02-29T24:00Z','2028-02-29T12:23','2028-02-29T12:23+03:00']) {
      expect(calendarMinute(other)).toBe('');
      expect(remainingTime(other,time)).toBe('');
    }
    expect(remainingTime(utc,time-((24+2)*60+15)*60000)).toBe('1 day 2 hours 15 minutes');
    expect(remainingTime(utc,time-60_000)).toBe('1 minute');
    expect(remainingTime(utc,time-1)).toBe('Under a minute');
    expect(remainingTime(utc,time)).toBe('Scheduled time reached');
    expect(remainingTime(utc,time+1)).toBe('Scheduled time reached');
  });
  it('maps every extended condition into public path review, without using the display label as a rule', () => {
    const project=example('guarded','mainnet');
    project.paths[0].label='Free';
    const output=compileProject(project,'mainnet',simulationKeys().pub);
    const rows=pathBindings(project,output);
    expect(rows[0]).toContainEqual(['Destination','Same locking script']);
    expect(rows[0]).toContainEqual(['Maximum fee',project.paths[0].rules[2].value+' sompi']);
    expect(rows[1]).toContainEqual(['Other proof','Preimage for the SHA-256 digest']);
    expect(rows[1]).toContainEqual(['Minimum output',project.paths[1].rules[2].value+' sompi']);
    expect(rows[1]).toContainEqual(['Maximum output',project.paths[1].rules[3].value+' sompi']);
    expect(JSON.stringify(rows)).not.toContain('Free');
  });
  it('saves matching fingerprints and display fields only, while retaining legacy lookup', () => {
    let saved='';
    const storage={getItem:()=>saved,setItem:(_,s)=>{saved=s;}};
    const rec={config:{name:'Example'},source:'  my local example source  ',script_hex:'01FE88',extra:'do not store me'};
    expect(saveStudioDesign(rec, storage)).toBe(true);
    expect(saved).not.toMatch(/local example|01fe88|do not store/i);
    const lookup=()=>studioDesignFor({redeem_hex:'01fe88'},storage);
    expect(lookup().name).toBe('Example');
    expect(studioDesignFor({source:rec.source.trim()},storage).name).toBe('Example');
    expect(studioDesignFor({source:'something else'},storage)).toBe(null);
    saved=JSON.stringify(rec);
    expect(lookup().name).toBe('Example');
  });
});
