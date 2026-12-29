import { it, expect, vi } from 'vitest';
import { blankDesign, exportDesign, importDesign } from '../../../lib/platform/studioDraftProject.js';
import { inspectProgram, inspectionQueue, localSignature, programFingerprint } from '../localProgram.js';

const program={language:'silverscript',source:'contract Example(int limit) {}',
  inputs:[{name:'limit',type:'int',value:'19'}]};
const other={...program,inputs:[{name:'limit',type:'int',value:'20'}]};
const answer={success:true,contract_name:'Example',script_hex:'51',abi:{contracts:{Example:{entries:{check:{}}}}}};

it('C3a refuses an older compile response after the newer one succeeds',async()=>{
  const results=[], replies=[];
  const job=inspectionQueue((source,args,language,signal)=>new Promise(resolve=>replies.push({resolve,signal})),r=>results.push(r));
  const first=job.run(program), second=job.run(other);
  expect(replies[0].signal.aborted).toBe(true);
  replies[1].resolve(answer);
  await second;
  replies[0].resolve({...answer,script_hex:'52'});
  await first;
  expect(results.filter(x=>x.script)).toHaveLength(1);
  expect(results.at(-1)).toMatchObject({fingerprint:programFingerprint(other),script:'51',entries:['check']});
});
it('C3b changes fingerprints when constructor values change and retains public values in an archive',()=>{
  expect(programFingerprint(other)).not.toBe(programFingerprint(program));
  expect(programFingerprint({...program,name:'Design changes'})).toBe(programFingerprint(program));
  const draft={...blankDesign(),program};
  expect(importDesign(exportDesign(draft))).toEqual(draft);
  for(const field of [{type:'sig'},{value:'1.01'},{name:'secret'},{witness:'fixture'}]){
    expect(()=>exportDesign({...draft,program:{...program,inputs:[{...program.inputs[0],...field}]}})).toThrow(/public/);
  }
  expect(localSignature({...program,source:'contract Demo(sig data) {}'})).toBeNull();
});
it('assembles raw script offline and never treats bytes as execution or approval',async()=>{
  const send=vi.fn();
  const result=await inspectProgram({language:'script',source:'51'},send);
  expect(result).toMatchObject({script:'51',lock:expect.stringMatching(/^aa20[0-9a-f]{64}87$/)});
  expect(result).not.toHaveProperty('approved');
  await expect(inspectProgram({language:'script',source:'4c'},send)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});
it('refuses a mismatch between compiler bytes and returned lock',async()=>{
  await expect(inspectProgram(program,async()=>({...answer,lock_script_hex:'00'}),new AbortController().signal)).rejects.toThrow(/lock/);
});
