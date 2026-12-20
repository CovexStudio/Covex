import { describe,it,expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { example, compileProject, simulationKeys, rule } from './logicProject.js';
import { reconstructRules } from './logicRecognition.js';
import { scriptTrace } from './logicChecks.js';
import { instructionLocations } from './nativeInspection.js';
import { inspectPaths, pathsSource, resumePaths } from './pathsSource.js';
import { pathEffects, selectedInstruction, structuralArms, typedRanges } from './logicXray.js';
import { PathXray, BranchXray } from '../pages/LogicXray.jsx';

const {pub}=simulationKeys(), network='testnet';
const base=example('vault',network);
const inspect=(text,p=base)=>inspectPaths(text,p,network,pub);
function typed(paths) {
  const project={...base,paths};
  const view=compileProject(project,network,pub);
  return {project,view};
}
const path=(...rules)=>({label:'Exit',rules});

describe('Exact typed source↔byte ranges',()=>{
  it('covers nested selectors, every typed rule, fixed locks and positive DAA encoding',()=>{
    const paths=[
      path(rule('approve'),rule('secret'),rule('sha256'),rule('pay'),rule('amount')),
      path(rule('quorum'),rule('feeCap'),rule('renew'),rule('minOutput'),rule('maxOutput')),
      path({type:'time',value:'129'},rule('delay'),{type:'next',value:'aa20'+'21'.repeat(32)+'87'}),
    ];
    const {view}=typed(paths);
    const text=pathsSource(paths),expected=typedRanges(view),source=inspect(text);
    expect(expected[0][0].start).toBe(1);
    expect(expected[2].at(-1).end).toBe(view.redeem.length/2-3);
    const decoded=reconstructRules(view.redeem,network);
    for(const [i,group] of source.ranges.entries()){
      for(const [j,{from,to,offset,end}] of group.entries()){
        expect(JSON.parse(text.slice(from,to))).toEqual(paths[i].rules[j]);
        expect(view.redeem.slice(offset*2,end*2)).toBe(expected[i][j].hex);
        expect(decoded.ranges[i][j]).toEqual({from:offset,to:end});
      }
    }
    expect(typedRanges({...view,redeem:view.redeem.slice(0,-2)+'51'})).toBeNull();
    expect(typedRanges({...view,redeem:'00'+view.redeem.slice(2)})).toBeNull();
    expect(typedRanges({...view,opaque:true})).toBeNull();
  });
  it('displays the strictest bounds, all signature requirements and actual selectors',()=>{
    const {project,view}=typed([path(rule('approve')),path(rule('quorum'),rule('approve'),rule('time'),
      {type:'time',value:'12'},rule('delay'),rule('minOutput'),rule('maxOutput'),rule('feeCap'),rule('renew')),
      path(rule('approve'))]);
    const {fields,selectors}=pathEffects(project,view,1);
    const result=Object.fromEntries(fields);
    expect(result.Authorization.length).toBe(2);
    expect(result.Amount.join(' ')).toMatch(/0\.99000000.*0\.99999000.*0\.01000000/);
    expect(result.Timing).toEqual(['DAA score ≥ 700000000','Relative delay ≥ 36000 DAA units']);
    expect(selectors).toEqual(['01','empty']);
    expect(pathEffects(project,view,2).selectors).toEqual(['empty','empty']);
  });
  it('distinguishes keeping a lock from preserving its amount or enabling an exit',()=>{
    const {project,view}=typed([path(rule('renew'))]);
    const notes=pathEffects(project,view,0).cautions.join(' ');
    expect(notes).toMatch(/Anyone/);
    expect(notes).toMatch(/does not preserve/);
    expect(notes).toMatch(/No path here releases funds/);
    const html=renderToStaticMarkup(createElement(PathXray,{project,view,index:0}));
    expect(html).toContain('No signature check');
    expect(html).not.toContain(view.redeem);
    const pay=typed([path(rule('approve'),rule('pay'))]);
    expect(pathEffects(pay.project,pay.view,0).cautions.join(' ')).toMatch(/minimum payment/);
  });
});

describe('Unknown logic stays an inspection',()=>{
  it('skips pushed bytes, scopes nested conditions and distinguishes a boolean from verification',()=>{
    const rows=scriptTrace('0463ad67b463ac7564ad67b0686700c2755168');
    const arms=structuralArms(rows,16);
    expect(arms.map(a=>a.offset)).toEqual([0,5,8,10,13]);
    expect(arms[0].checks).toEqual([]);
    expect(arms[1].checks[0].note).toMatch(/produces a result/);
    expect(arms[2].checks[0].note).toMatch(/if reached/);
    expect(arms[3]).toMatchObject({parent:5,depth:2});
    expect(arms[3].checks[0].label).toBe('Timing');
    expect(arms[4].checks[0]).toMatchObject({offset:15,label:'Output read'});
    expect(arms[4].selected).toBe(true);
    const html=renderToStaticMarkup(createElement(BranchXray,{rows,initialOffset:15}));
    expect(html).toMatch(/payout restriction is unproven/);
    expect(html).not.toMatch(/valid transaction signature/);
  });
  it('rejects broken boundaries and never enumerates execution paths',()=>{
    for(const hex of ['6351','6751','5168','63516751675168'])expect(structuralArms(scriptTrace(hex))).toBeNull();
    const many=structuralArms(scriptTrace('6351670068'.repeat(90)));
    expect(many.length).toBe(180);
    const html=renderToStaticMarkup(createElement(BranchXray,{rows:scriptTrace('6351670068'.repeat(90)),initialOffset:445}));
    expect((html.match(/<option/g)||[]).length).toBeLessThanOrEqual(12);
    expect(html).toContain('Earlier branches');
  });
  it('maps one exact token in an assembly statement and excludes comments and stale bytes',()=>{
    const source='  # OpIf\r\n OpIf OpTrue OpElse OpFalse OpEndIf';
    const redeem='6351670068';
    const rows=instructionLocations(redeem,{opaque:true,redeem},source);
    const start=source.indexOf('OpElse');
    expect(selectedInstruction(rows,start,start+6)?.offset).toBe(2);
    expect(selectedInstruction(rows,start+1,start+1)?.offset).toBe(2);
    expect(selectedInstruction(rows,start,start+8)).toBeNull();
    expect(selectedInstruction(rows,4,4)).toBeNull();
    expect(selectedInstruction(instructionLocations(redeem,{opaque:true,redeem},'OpFalse'),0,0)).toBeNull();
  });
});

describe('Applied rules and volatile code drafts',()=>{
  it('locates invalid amounts and cross-rule conflicts without echoing edited data',()=>{
    for(const invalid of [
      [rule('approve'),{type:'amount',value:'private-sentinel'}],
      [rule('approve'),{type:'secret',value:'private-sentinel'}],
      [rule('renew'),rule('pay')],
      [rule('maxOutput'),{type:'minOutput',value:'100000000'}],
      [rule('approve'),{type:'private-sentinel'}],
    ]){
      const text=pathsSource([path(rule('approve')),path(...invalid)]);
      let issue;
      try{inspect(text);}catch(e){issue=e;}
      expect(issue.message).toMatch(/Line.*column.*Path 2 · condition 2/);
      expect(issue.message).not.toContain('private-sentinel');
      expect(text.slice(issue.offset)).toContain(JSON.stringify(invalid[1]).split(':').at(-1));
    }
  });
  it('never restores an incomplete, mismatched, cross-project or stale public edit',()=>{
    const paths=[path(rule('time'))];
    const text=JSON.stringify(paths,null,4);
    const held={project:base,text,anchor:33,head:15};
    const restore=(candidate,project=base,checkpoint=paths)=>resumePaths(candidate,project,{paths:checkpoint},network,pub);
    expect(restore(held)).toEqual({text,anchor:33,head:15});
    expect(restore(held,{...base})).toBeNull();
    expect(restore({...held,text:'['})).toBeNull();
    expect(restore({...held,head:text.length+1})).toBeNull();
    expect(restore(held,base,[path(rule('delay'))])).toBeNull();
    expect(restore(held,base,null)).toBeNull();
    expect(resumePaths(held,base,{paths},'other',pub)).toBeNull();
  });
  it('never interpolates pasted JSON fragments into diagnostics',()=>{
    const placeholder='private-sentinel';
    for(const message of ['[{"'+placeholder+'":','[{"label":"'+placeholder+'","rules":[]}]','[{"label":"'+placeholder+'","rules":{}}]']){
      let failure;
      try{inspect(message);}catch(e){failure=e;}
      expect(failure.message).toContain('Line');
      expect(failure.message).not.toContain(placeholder);
    }
  });
});
