import {describe,it,expect} from 'vitest';
import {readFileSync,readdirSync} from 'node:fs';
import {exercises,childId,exerciseCases,exercisePath,exerciseFile,openExercise} from './studioExercises.js';
import {exportProject,importProject,compileProject,simulationKeys} from './logicProject.js';
import {caseIssue,caseRequest} from './scenarioLab.js';
import {openLogicSession} from './logicSession.js';

const network='mainnet';
const pack=new URL('../../../docs/studio-examples/',import.meta.url);
const params=(id,view='test')=>new URL(exercisePath(id,view),'http://localhost').searchParams;

describe('Studio guided examples',()=>{
  it('pins every original v1 file including the matching successor, with no personal signer or saved witness',()=>{
    const names=exercises.map(x=>x.id).concat(childId).sort();
    expect(exercises).toHaveLength(9);
    expect(names.map(name=>name+'.json')).toEqual(readdirSync(pack).filter(k=>k.endsWith('.json')).sort());
    for(const id of names){
      const text=readFileSync(new URL(id+'.json',pack),'utf8');
      const p=importProject(exerciseFile(id,network),network);
      expect(JSON.parse(exportProject(p))).toEqual(JSON.parse(text));
      expect(p.actors.every(a=>a.publicKey==='')).toBe(true);
    }
    const child=importProject(exerciseFile(childId,network),network);
    const parent=openExercise(params('05-successor'),network);
    const lock=compileProject(child,network).lock;
    expect(compileProject(parent.project,network,simulationKeys().pub).paths[0].dest).toBe(lock);
    expect(()=>exercisePath(childId,'test')).toThrow();
  });
  it('only opens explicit versioned starts and preserves stored project and workspace priority',()=>{
    for(const start of ['savings','vault','custom','']){
      expect(openExercise(new URLSearchParams({start}),network)).toBeNull();
    }
    expect(openExercise(new URLSearchParams({start:'exercise-v2-01-savings'}),network)).toHaveProperty('error');
    expect(openExercise(params('01-savings'),'testnet')).toHaveProperty('error');
    const q=params('02-vault');
    q.append('start','custom');
    expect(openExercise(q,network)).toHaveProperty('error');
    for(const name of ['project','workspace']){
      const saved=params('01-savings','design');saved.set(name,'missing');
      expect(openExercise(saved,network)).toBeNull();
      expect(openLogicSession(saved,network,{getItem:()=>null})).toHaveProperty('error');
    }
    for(const value of ['constructor','__proto__','../../foo','']){
      expect(()=>exerciseFile(value,network)).toThrow();
      expect(()=>exercisePath(value,'test')).toThrow();
      expect(()=>exercisePath('01-savings',value)).toThrow();
    }
  });
  it('creates independent editable copies and requires explicit consent for all raw exercise cases',()=>{
    const fixture=simulationKeys();
    let count=0;
    for(const x of exercises){
      for(const field of ['title','idea','who','when','fail','keep','edit'])expect(x[field].trim().length).toBeGreaterThan(5);
      const {project}=openExercise(params(x.id),network);
      for(const view of ['logic','code','design','test']){
        const copy=openExercise(params(x.id,view),network);
        expect(copy.project).toEqual(project);
        copy.project.paths[0].label='Another label';
        expect(copy.project).not.toEqual(project);
      }
      const view=compileProject(project,network,fixture.pub);
      const rows=exerciseCases(x,view);
      expect(new Set(rows.map(r=>r.expected))).toEqual(new Set(['accepted','rejected']));
      expect(new Set(rows.map(r=>r.index)).size).toBe(view.opaque?1:view.paths.length);
      const ctx={project,network,fixture,view,items:[]};
      for(const row of rows){
        expect(caseIssue(row,view,project.witness.length)).toBe('');
        if(view.opaque)expect(()=>caseRequest(ctx,row)).toThrow(/Confirm/);
        const req=caseRequest({...ctx,rawConsent:true},row);
        expect(req.redeem===view.redeem).toBe(true);
        count++;
      }
    }
    expect(count).toBe(26);
  });
});
