import {describe,it,expect} from 'vitest';
import {example,rule} from './logicProject.js';
import {bindPathRecovery,openPathRecovery} from './pathRecovery.js';

function setup(name='savings'){
  const base=example(name,'testnet-10');
  const next=structuredClone(base.paths);
  next[0].label='Custom path';
  next[0].rules.push(rule('amount'));
  const storage=new Map([['covex.logic.v1.testnet-10','unchanged']]);
  const box={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
  const open=(p=base,scope='project')=>openPathRecovery(p,scope,box);
  return {base,next,storage,box,open};
}

describe('unapplied typed paths',()=>{
  it('round-trips edits without applying them or touching the saved project',()=>{
    const {open,next,base,storage}=setup();
    expect(open().save(next)).toBe('saved');
    expect(open().paths).toEqual(next);
    expect(open({...base,network:'other'}).paths).toBeNull();
    expect(open({...base,name:'another'}).paths).toBeNull();
    expect(open(base,'other').paths).toBeNull();
    expect(base.paths[0].label).toBe('Withdraw');
    expect(open().clear()).toBe(true);
    expect([...storage]).toEqual([['covex.logic.v1.testnet-10','unchanged']]);
  });
  it('excludes the base project, witness values, opaque hashes, labels and participant fields',()=>{
    const {open,next,base,storage}=setup('escrow');
    base.name='not copied';
    base.actors[0].name='omitted';
    expect(open().save(next)).toBe('saved');
    const text=JSON.stringify([...storage]);
    for(const s of ['not copied','omitted','Recover',next[0].rules[0].value])expect(text).not.toContain(s);
    expect(open().paths).toEqual(next);
    next[0].rules[0].value='11'.repeat(32);
    expect(open().save(next)).toBe('private');
    expect(open({...base,witness:['bytes']}).save(next)).toBe('private');
    expect(open({...base,raw:'51'}).save(next)).toBe('private');
    expect(JSON.stringify([...storage])).toBe(text);
  });
  it('keeps the previous checkpoint when a new edit contains unsupported or private data',()=>{
    const {open,next}=setup();
    expect(open().save(next)).toBe('saved');
    for(const label of ['seed phrase','ab'.repeat(32),'one two three four five six','secret','pin 1234','pin 12345678']){
      expect(open().save([{...next[0],label}])).toBe('private');
    }
    expect(open().save([{...next[0],witness:'test'}])).toBe('private');
    expect(open().save([{...next[0],rules:[{type:'approve',who:'a',extra:true}]}])).toBe('private');
    expect(open().paths).toEqual(next);
  });
  it('moves a pending draft to a new application ID without replacing another draft',()=>{
    const {open,next,base,box}=setup();
    open().save(next);
    expect(bindPathRecovery(base,'project','application',box)).toBe(true);
    expect(open(base,'application').paths).toEqual(next);
    expect(open().paths).toBeNull();
    open().save(base.paths);
    expect(bindPathRecovery(base,'project','application',box)).toBe(false);
    expect(open().paths).toEqual(base.paths);
    expect(open(base,'application').paths).toEqual(next);
    box.setItem=()=>{throw Error('Quota');};
    expect(bindPathRecovery(base,'project','other',box)).toBe(false);
    expect(open().paths).toEqual(base.paths);
  });
  it('ignores a damaged or transplanted checkpoint, with explicit storage failure',()=>{
    const {open,next,box,base,storage}=setup();
    open().save(next);
    const [key,value]=[...storage].at(-1);
    open(base,'other').save(next);
    storage.set([...storage.keys()].at(-1),value);
    expect(open(base,'other').paths).toBeNull();
    storage.set(key,value.replace('Custom','Altered'));
    expect(open().paths).toBeNull();
    box.setItem=()=>{throw Error('Quota');};
    expect(open().save(next)).toBe('unavailable');
    const denied=openPathRecovery(base,'closed',new Proxy({},{get(){throw Error('Denied');}}));
    expect(denied.unavailable).toBe(true);
    expect(denied.clear()).toBe(false);
  });
});
