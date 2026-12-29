import { describe, expect, it } from 'vitest';
import { opcodeCapabilities } from './opcodeCapabilities.js';
import { compileProject, example, exportProject, importProject, palette, rule, simulationKeys } from './logicProject.js';
import { fragmentHex, walkOpcodes } from './opcodeScript.js';
import { blake2b } from '@noble/hashes/blake2b';
import { blake3 } from '@noble/hashes/blake3';
import { sha256 } from '@noble/hashes/sha256';
import vectors from './opcodeProbeIndex.js';
import sources from './opcodeFixtureIndex.js';
import { ARGENTC_COMMIT } from './argentProbe.js';

const net='mainnet';
const rows=palette.map(row=>opcodeCapabilities({...row,klass:row.class}));

describe('Kaspa instruction evidence v1',()=>{
  it('keeps a matched positive and negative vector with the right execution context for every row',()=>{
    expect(vectors).toHaveLength(256);
    for(const [i,[mode,accept,reject]] of vectors.entries()){
      expect(accept).not.toBe(reject);
      expect(accept).toMatch(/^(?:[0-9a-f]{2})+$/);
      expect(reject).toMatch(/^(?:[0-9a-f]{2})+$/);
      if(mode==='data') expect(walkOpcodes(accept)).not.toContain(i);
      else expect(walkOpcodes(accept)).toContain(i);
      if(mode==='push') expect(walkOpcodes(reject)).toBeNull();
      else expect(walkOpcodes(reject)).toContain(i);
      if(mode==='skip') expect(walkOpcodes(accept)).toEqual([0,99,i,104,81]);
      if(mode==='covenant') expect(rows[i].mode).toBe('covenant context');
    }
    const empty=new Uint8Array();
    for(const [i,digest] of [[0xd9,blake3(empty)],[0xda,blake3(empty,{key:new Uint8Array(32)})],
      [0xaa,blake2b(empty,{dkLen:32})],[0xa7,blake2b(empty,{dkLen:32,key:Uint8Array.of(1)})],[0xa8,sha256(empty)]]) {
      expect(vectors[i][1].slice(-66)).toBe(Buffer.from(digest).toString('hex')+'87');
    }
  });

  it('distinguishes stack requirements from invalid instructions and failure branches',()=>{
    expect(rows).toHaveLength(256);
    expect(rows.filter(s=>s.mainItems!==null)).toHaveLength(205);
    expect(rows.filter(s=>s.mode==='data push')).toHaveLength(78);
    expect(rows.filter(s=>s.mode==='forbidden even if skipped')).toHaveLength(8);
    expect(rows.filter(s=>s.mode==='invalid if reached')).toHaveLength(38);
    expect(rows.filter(s=>s.mode==='fails if reached')).toHaveLength(5);
    expect(rows[0x71].mainItems).toBe(6);
    expect(rows[0x6c]).toMatchObject({altItems:1,mainItems:0});
    expect(rows[0x79].mainItems).toBe('n + 2');
    expect(rows[0xa6]).toMatchObject({mainItems:'n + 4 or 9',mode:'proof verifier'});
    expect(rows[0xa6].simulation).toMatch(/refuses/);
    expect(rows[0xd4].simulation).toMatch(/no selected-chain accessor/);
    expect(rows[0xd1].simulation).toMatch(/no bindings/);
    expect(rows[0xad].mainItems).toBe(2);
    expect(rows[0xae].mainItems).toBe('m + n + 2');
    expect(rows[0xbc].mainItems).toBe(3);
    expect(rows[0x67].constraints).toContain('conditional');
    expect(rows[0xd8].constraints).toContain('33-byte');
    expect(rows[0xae].relay).toContain('15');
    for (const [i,row] of rows.entries()) {
      expect(row.mainItems!==null && i!==0xa6).toBe(palette[i].usable);
      expect(Object.values(row.fixtures).some(arr=>arr.length)&&!palette[i].engine_executable).toBe(false);
      for(const field of ['recovery','wallet','raw','simulation','relay']) expect(row[field]).toBeTruthy();
    }
  });

  it('ties coverage to compiled instruction boundaries including length prefixes',()=>{
    expect(sources.argentLowering).toBe(ARGENTC_COMMIT);
    expect(Object.keys(sources.build)).toHaveLength(97);
    expect(Object.keys(sources.studio)).toHaveLength(19);
    expect(Object.keys(sources.argent)).toEqual(['Counter','Account','Target']);
    for(const [family,total] of [['build',101],['studio',67],['argent',43],['visual',33]]) {
      expect(rows.filter(r=>r.fixtures[family].length)).toHaveLength(total);
    }
    expect(rows[0xa6].fixtures.build).toContain('groth16-byte');
    expect(rows[0xa6].fixtures.argent).toEqual([]);
    expect(rows[0x01].fixtures.build).toContain('signature');
    expect(rows[0xc3].fixtures.argent).toEqual(['Counter']);
    expect(rows[0xac].fixtures.visual).not.toContain('restricted'); // participant key check in *pushed* SPK
    expect(rows[0xc3].fixtures.visual).toContain('restricted');
  });

  it('recompiles all seven visual families with fresh sample identities',()=>{
    const fixture=simulationKeys();
    for(const name of ['savings','vault','escrow','restricted','successor','delay','guarded']){
      const p=example(name==='delay'?'custom':name,net);
      if(name==='delay')p.paths[0].rules=[rule('delay'),rule('approve')];
      if(name==='successor')p.paths[0].rules[0].value=compileProject(example('vault',net),net,fixture.pub).lock;
      const program=compileProject(p,net,fixture.pub);
      const ops=[...new Set(walkOpcodes(program.redeem))].sort((a,b)=>a-b);
      const documented=palette.filter(r=>rows[r.byte].fixtures.visual.includes(name)).map(r=>r.byte);
      expect(ops,name).toEqual(documented);
      expect(walkOpcodes(program.redeem+'4e')).toBeNull();
      p.paths[0].rules=[];
      expect(()=>compileProject(p,net,fixture.pub)).toThrow();
    }
  });

  it('round-trips every complete raw fragment and detects edited payloads without enabling refused opcodes',()=>{
    const p=example('custom',net);
    for(const row of palette) {
      const raw=fragmentHex(row);
      const data=exportProject({...p,raw});
      expect(importProject(data,net).raw).toBe(raw);
      const edited=JSON.parse(data);
      edited.artifact.bytes+='51';
      expect(()=>importProject(JSON.stringify(edited),net)).toThrow();
      expect(walkOpcodes('01'+row.hex)).toEqual([1]);
      if(!row.usable) expect(()=>compileProject({...p,raw},net)).toThrow();
    }
  });
});
