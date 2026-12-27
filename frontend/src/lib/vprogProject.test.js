import { describe, expect, it } from 'vitest';
import { buildModel, recordIntent, replay, treasury, verifyTrace } from './vprogModel.js';
import {
  createLocalProject, inspectProject, importProject, exportProject, exportTrace, readLocal, saveLocal,
  previewIntent, listLocal, sourceText, LIMIT,
} from './vprogProject.js';

function edited(sample) {
  const project = createLocalProject(sample);
  project.source = sourceText({...treasury,total:3000,required:1});
  project.scenario = {grantId:'edited',votes:['Mira']};
  const {build,trace} = inspectProject(project);
  project.records = [recordIntent(build,trace,project.scenario)];
  project.view.heading = 'My review';
  project.view.read = 'reserved';
  return project;
}
function storage() {
  const values = new Map([['covex:studio-draft:other','earlier draft']]);
  return {
    values,get length(){return values.size;},key:i=>[...values.keys()][i],removeItem:key=>values.delete(key),
    getItem:key=>values.get(key)??null,setItem:(key,raw)=>values.set(key,raw),
  };
}
const locks = {request:(_key,_opts,fn)=>fn({})};

describe('VP1a • preserve local work across an offline restart',()=>{
  it.each([false,true])('reopens the visual rules, exact source, interface and replay (%s)',sample=>{
    const project = edited(sample);
    const raw = exportProject(project);
    const copy = importProject(raw);
    expect(copy.project).toEqual(project);
    expect(exportProject(copy.project)).toBe(raw);
    const data = JSON.parse(raw);
    expect(data.vectors.cases).toHaveLength(16);
    const build = buildModel(copy.project.source);
    expect(build.model).toEqual(data.visual);
    expect(build.manifest).toEqual(data.manifest);
    const trace = JSON.parse(exportTrace(copy.project));
    expect(verifyTrace(build,trace.ordered,trace.trace)).toEqual(replay(build,project.records,data.checkpoint));
    expect(trace.trace.state).toEqual({reserved:250,available:2750,processed:['edited']});
    expect(previewIntent(copy.project)).toBe('Simulator');
    copy.project.view.intent = 'inspect';
    expect(previewIntent(copy.project)).toBe('State Explorer');
  });
  it('retains the original v0 data after upgrading to a separate local project',()=>{
    const source = sourceText(treasury);
    const legacy = JSON.stringify({schema:'covex.vprog.project.v0',kind:'vprog',title:'old',source});
    const result = importProject(legacy);
    expect(result.original).toBe(legacy);
    expect(result.project.source).toBe(source);
    expect(importProject(exportProject(result.project)).project.source).toBe(source);
  });
  it('rolls back interrupted writes, protects competing edits and never adopts an imported ID',async()=>{
    const store = storage();
    const first = edited(false);
    const saved = await saveLocal(first,{},store,locks);
    const second = {...first,title:'Second revision'};
    const stale = readLocal(saved.id,store);
    const latest = await saveLocal(second,saved,store,locks);
    await expect(saveLocal(first,stale,store,locks)).rejects.toThrow(/another tab/);
    const copy = await saveLocal(importProject(exportProject(first)).project,{},store,locks);
    expect(copy.id).not.toBe(saved.id);
    expect(listLocal(store)).toHaveLength(2);
    const savedSet = store.setItem;
    store.setItem = (key,value) => { savedSet(key,value);throw new Error('forced interruption'); };
    await expect(saveLocal(first,latest,store,locks)).rejects.toThrow(/interrupted/);
    expect(readLocal(latest.id,store).project).toEqual(second);
    expect(store.getItem('covex:studio-draft:other')).toBe('earlier draft');
  });
});

describe('VP1b • preserve unknown projects without granting any capabilities',()=>{
  it('retains comments and unknown source fields without a guessed graph',()=>{
    for (const source of ['// exact comment\r\n'+sourceText(treasury), sourceText({...treasury,unknown:'new'})]) {
      const project = {...createLocalProject(),source};
      expect(importProject(exportProject(project)).project.source).toBe(source);
      expect(inspectProject(project)).toMatchObject({graph:null,trace:null,build:null});
      expect(() => exportTrace(project)).toThrow(/history/);
    }
    const raw = ' { "kind":"vprog", "schema":"v8", "program":{"custom":"wallet"} }\r\n';
    const result = importProject(raw);
    expect(result.opaque).toEqual(raw);
    expect(result.project).toBeUndefined();
  });
  it('has no code, message, relay, approval or publication action',()=>{
    const project = createLocalProject(true);
    for(const input of [{intent:'publish'},{intent:'wallet'},{intent:'approve'},{intent:'send'},{script:'custom'},{html:'custom'}]) {
      const edited = {...project,view:{...project.view,...input}};
      expect(()=>previewIntent(edited)).toThrow(/interface/);
      expect(()=>exportProject(edited)).toThrow(/interface/);
    }
    for (const scene of ['Pending','Rejected','Disputed','Settled','Stale','Recovery']) {
      expect(()=>previewIntent({...project,view:{...project.view,scene}})).toThrow(/Current/);
    }
    expect(()=>importProject('a'.repeat(LIMIT+1))).toThrow(/512/);
  });
  it('refuses substituted manifests, checkpoints and duplicate program fields',()=>{
    const raw = exportProject(edited(true));
    for (const key of ['manifest','visual','checkpoint','recovery','vectors']) {
      const data = JSON.parse(raw);
      data[key] = null;
      expect(()=>importProject(JSON.stringify(data))).toThrow(/does not match/);
    }
    expect(()=>importProject('{"kind":"vprog",'+raw.slice(1))).toThrow(/Duplicate/);
    const changed = edited(true);
    changed.source = sourceText(treasury);
    const stale = inspectProject(changed);
    expect(stale.trace.stale).toBe(true);
    expect(()=>previewIntent(changed)).toThrow(/Current/);
    expect(()=>exportTrace(changed)).toThrow(/history/);
  });
});
