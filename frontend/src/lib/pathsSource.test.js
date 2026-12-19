import { describe,it,expect } from 'vitest';
import { example, simulationKeys, compileProject } from './logicProject.js';
import { inspectPaths, pathsSource } from './pathsSource.js';
const {pub}=simulationKeys(), network='mainnet';
const base=example('vault',network);
const inspect=(text,p=base)=>inspectPaths(text,p,network,pub);
describe('paths.json live code',()=>{
  it.each(['vault','restricted','savings','escrow'])('maps %s source to unchanged script and exact rule ranges',kind=>{
    const project=example(kind,network);
    project.paths[0].label='Sample "🚀" ] }';
    const text=pathsSource(project.paths);
    const {paths,ranges,bytes}=inspect(text,project);
    expect(paths).toEqual(project.paths);
    const script=compileProject(project,network,pub).redeem;
    expect(compileProject({...project,paths},network,pub).redeem).toBe(script);
    expect(bytes).toBe(script.length/2);
    ranges.forEach((path,i)=>path.forEach(({from,to},j)=>expect(JSON.parse(text.slice(from,to))).toEqual(paths[i].rules[j])));
  });
  it('updates both conditions and exact bytes on an original combination',()=>{
    const paths=[...base.paths, {label:'Separate path',rules:[{type:'amount',value:'130000000'},{type:'delay',value:'91'},{type:'approve',who:'c'}]}];
    const applied=inspect(pathsSource(paths)).paths;
    expect(compileProject({...base,paths:applied},network,pub).paths[2].sequence).toBe('91');
    expect(compileProject({...base,paths:applied},network,pub).redeem).not.toBe(compileProject(base,network,pub).redeem);
  });
  it('rejects duplicate keys including escaped variants and rounded thresholds',()=>{
    const src=pathsSource(base.paths);
    for(const input of ['"required":3,"required":2','"\\u0072equired":4,"required":2','"required":2.00000000000000001','"required":0'])
      expect(()=>inspect(src.replace('"required":2',input))).toThrow(/Line/);
  });
  it('never applies over raw, invalid or inactive source',()=>{
    const src=pathsSource(base.paths);
    expect(()=>inspect(src,{...base,raw:'51'})).toThrow(/raw script/);
    expect(()=>inspect(src.slice(0,-1))).toThrow();
    expect(()=>inspect(src.replace('"quorum"','"other"'))).toThrow();
    expect(()=>inspect(src.replace('"time"','"time","ignored":true'))).toThrow();
    expect(()=>inspect(src.replace('"700000000"','700000000'))).toThrow();
    expect(()=>inspect('[]')).toThrow();
  });
});
