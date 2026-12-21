// Use the same reviewed table as scripts/check-phase1-opcodes.py. An observed
// compiler emission is not permission to insert an arbitrary standalone rule.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {RULE_OPS,choicesFor} from '../src/lib/opcodeAuthoring.js';
import atlas from '../../docs/opcode-capabilities.json' with {type:'json'};

export function instructionNames(script) {
  const b=Buffer.from(script);
  const names=[];
  for(let i=0;i<b.length;) {
    const byte=b[i++];
    if (byte>0 && byte<=78) {
      const size=byte<=75?0:1<<(byte-76);
      const n=size?b.readUIntLE(i,size):byte;
      i+=size+n;
      assert(i<=b.length,'Incomplete push');
    } else names.push(atlas.instructions[byte].name);
  }
  return names;
}

function build() {
  assert.equal(atlas.instructions.length,256);
  const instructions=atlas.instructions.map((row,index)=>{
    const {name,byte,hex,consensus,compiler,assembly,canSucceedWhenReached}=row;
    assert.equal(byte,index);
    const conditions=choicesFor(name).map(f=>({
      rule:f.id,parameterized:!!(f.fields?.length||f.ctor?.length||f.params?.length),
      construction:f.lines.length>1?'composite':'expression',
    }));
    if(name==='OpCheckSigFromStack')conditions.push({rule:'signed-outcome',parameterized:true,construction:'composite'});
    if (conditions.length) assert(canSucceedWhenReached && assembly,name);
    // The historical proof instruction can still be decoded, but the
    // catalogue no longer offers to append it to a new program.
    const rawInsertion = assembly && byte !== 0xa6;
    return {byte,hex,name,consensus,canSucceedWhenReached,rawInsertion,
      inspectionOnly:!rawInsertion,rawConfiguration:!rawInsertion?'inspection':!canSucceedWhenReached?'trap':index===215?'signed outcome':index>0&&index<=78?'hex payload':'instruction',
      conditions,argentConditions:conditions.map(c=>c.rule),compilerObserved:compiler.fixtures.build,argentObserved:compiler.fixtures.argent};
  });
  const targets=instructions.filter(row=>row.conditions.length);
  assert.deepEqual(new Set(targets.map(x=>x.name)),new Set([...Object.values(RULE_OPS).flat(),'OpCheckSigFromStack']));
  return {network:atlas.network,compilerDigests:JSON.parse(readFileSync(new URL('../src/lib/buildPaletteOpcodes.json', import.meta.url))).compiler_sha256_prefix,
    scope:'Boilerplate and fixture observations do not imply a source mapping. An empty conditions list means no contextual generator. See opcode-capabilities.json for activation, limits and execution evidence.',
    targets:targets.length,rules:Object.keys(RULE_OPS).length+1,instructions};
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url)console.log(JSON.stringify(build(),null,2));
