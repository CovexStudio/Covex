import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { opcodeLibrary } from './opcodeChoices.js';
import { opcodeLesson } from './opcodeLessons.js';
import lessons from './opcodeLessonsData.js';
import { opcodeFragment, resolveKaspaScript } from './opcodeScript.js';
import { listOpcodes } from './opcodeListing.js';
import { disassemble } from './scriptBench.js';
import { kaspaScriptArtifact } from './kaspaScript.js';
import { disassembly, inspectSource } from './sourceTools.js';
import { decodeSource, encodeSource, sourceDownload, readSourceFile } from './sourceProject.js';

const matrix=JSON.parse(readFileSync(new URL('../../../docs/opcode-capabilities.json',import.meta.url)));
const read=(input,suffix)=>readSourceFile(new File([input],'redeem.'+suffix),'mainnet');
const bytes=hex=>Uint8Array.from(Buffer.from(hex,'hex'));

it('pairs all 256 public rows with the live explorer, compiler evidence and exact VM vectors',()=>{
  expect(matrix).toMatchObject({schema:'covex.opcode-capabilities.v1',network:{id:'mainnet',node:'2.1.0'},referenceVm:lessons.vm});
  expect(matrix.instructions).toHaveLength(256);
  const gates={};
  for (const [i,r] of matrix.instructions.entries()) {
    const row=opcodeLibrary[i], {raw,support}=opcodeLesson(row);
    expect(r).toMatchObject({byte:i,hex:i.toString(16).padStart(2,'0'),name:row.name,consensus:row.gate,
      assembly:!!row.fragment,behavior:row.text,limits:row.constraints||'Global limits apply.',
      wallet:support.wallet,relay:support.relay,recovery:support.recovery,simulation:support.simulation,
      compiler:{fixtures:row.fixtures,compileOnly:lessons.compileOnly[i]?.id||null},
      evidence:{sdkP2sh:true,mode:raw.mode,accept:raw.yes,reject:raw.no,rejectedWith:raw.error}});
    expect(r.canSucceedWhenReached).toBe(!['Disabled','Illegal','Unassigned','Trap'].includes(r.consensus));
    expect(r.activation).toBe(r.canSucceedWhenReached ? row.gate : null);
    expect(r.stack.input===null).toBe(!r.canSucceedWhenReached);
    if(row.stack.includes('→')) expect([r.stack.input,r.stack.output]).toEqual(row.stack.split('→').map(x=>x.trim()));
    expect(r.compiler.lessons).toEqual(lessons.examples.filter(ex=>Object.hasOwn(ex.anchors,i)).map(ex=>({
      id:ex.id,actor:ex.actor||null,version:ex.binding?1:0,offset:ex.anchors[i]})));
    for(const key of ['construction','deployment','spending'])expect(r[key]).toBeTruthy();
    gates[row.gate]=(gates[row.gate]||0)+1;
  }
  expect(gates).toEqual({Base:154,Crescendo:7,Toccata:44,Disabled:6,Illegal:2,Unassigned:38,Trap:5});
  expect(matrix.instructions.filter(r=>r.name!==r.evidence.sdkEnum)).toHaveLength(43);
});

it('imports and inspects every byte without enabling refused instructions or rewriting operands', async()=>{
  for(const row of opcodeLibrary) {
    const payload=row.fragment?opcodeFragment(row.fragment):Uint8Array.of(row.byte);
    const hex=Buffer.from(payload).toString('hex');
    const file=await read(payload,'bin');
    expect(file.source).toBe(hex);
    expect(decodeSource(encodeSource(file),'mainnet').source).toBe(hex);
    expect(disassemble(hex).map(r=>r.hex)).toEqual([hex]);
    expect(inspectSource(hex,'script',0).bytes).toBe(hex);
    expect(kaspaScriptArtifact(file.source).ok).toBe(!!row.fragment && row.byte!==0xa6);
    if (!row.fragment) expect(inspectSource(hex,'script',0).note).toContain('Unsupported Kaspa opcode');
  }
});

it('preserves non-minimal prefixes, binary BOM, whitespace and opaque disabled payloads',async()=>{
  const text='  0X4D 0100\r\nFF\t75 51\n';
  const hex='4d0100ff7551';
  const file=await read(text,'hex');
  expect(file.source).toBe(text);
  expect(sourceDownload(file)).toEqual({base:'redeem',suffix:'.hex',text});
  expect(resolveKaspaScript(file.source)).toEqual({ok:true,hex});
  expect(inspectSource(file.source,'script',text.indexOf('FF')).bytes).toBe('4d0100ff');
  expect(disassemble(hex).map(r=>r.hex)).toEqual(['4d0100ff','75','51']);
  expect((await read(bytes('efbbbf00ff'),'bin')).source).toBe('efbbbf00ff');
  expect((await read(bytes(hex),'bin')).source).toBe(hex);
  expect(kaspaScriptArtifact('01ff7551').result.lock_script_hex).not.toBe(kaspaScriptArtifact(hex).result.lock_script_hex);
});

it('explains truncated length prefixes, invalid encodings, script limits and ambiguous assembly',async()=>{
  for (const hex of ['4c','4d01','4e020000','4effffffff']) {
    expect(listOpcodes(hex)).toMatchObject({rows:[],cut:true});
    expect(inspectSource(hex,'script',0).note).toContain('Incomplete data push');
    expect(kaspaScriptArtifact(hex).ok).toBe(false);
  }
  for(const bad of ['0','5 1','0xff 0x55','0x','01 zz'])await expect(read(bad,'hex')).rejects.toThrow(/complete/);
  for(const bad of ['1 2','42','0x01'])await expect(read(bad,'asm')).rejects.toThrow(/Ambiguous/);
  expect(resolveKaspaScript((await read('1 2 # assembly','asm')).source).hex).toBe('5152');
  await expect(read(new Uint8Array(10001),'bin')).rejects.toThrow(/10,000/);
  await expect(read(new Uint8Array(0),'bin')).rejects.toThrow(/10,000/);
  await expect(read('api_key=test','bin')).rejects.toThrow(/private/);
  const script=await read(bytes('51'.repeat(10000)),'bin');
  expect(kaspaScriptArtifact(script.source).ok).toBe(true);
});

it('pages disassembly from the caret with exact source links and explicit policy errors',()=>{
  const text='51 '.repeat(8)+'4d 0100 ff 75 ff';
  const view=disassembly(text,text.indexOf('0100'));
  expect(view.page).toBe(1);
  expect(view.note).toContain('Unsupported Kaspa opcode');
  expect(view.links).toHaveLength(11);
  const op=view.links[8];
  expect(op.label).toContain('4d0100ff');
  expect(text.slice(op.start,op.end)).toBe('4d 0100 ff');
  expect(disassembly('4d',0).links).toBeUndefined();
  expect(disassembly('Op2 Op3 OpAdd',0).links.map(r=>r.offset)).toEqual([0,1,2]);
});
