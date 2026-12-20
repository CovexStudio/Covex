import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { sourceExamples, exampleFile, exampleCases } from './sourceExamples.js';
import { resolveKaspaScript } from './opcodeScript.js';
import { caseRequest } from './scenarioLab.js';
import { replayBlob } from './replayBlob.js';
import { push } from './logicProject.js';
import { newSourceDraft, loadSourceDraft, saveSourceDraft } from './sourceProject.js';

const network = 'testnet';
const engine = process.env.COVEX_TOCCATA_EXEC || '../backend/toccata-engine/target/debug/toccata-exec';
const bytes = hex => Buffer.from(hex,'hex');

describe.each(sourceExamples)('$name', item => {
  it('assembles commented source and preserves all existing draft buffers',()=>{
    const sample=exampleCases(item,network);
    expect(sample.context.view.redeem).toEqual(resolveKaspaScript(item.source).hex);
    expect(sample.rows.map(row=>row.expected)).toEqual(['accepted','rejected']);
    expect(sample.costs.every(cost=>BigInt(cost.storage)>=0n && !cost.storageLimit)).toBe(true);
    const files=new Map();
    const storage={getItem:k=>files.get(k),setItem:(k,v)=>files.set(k,v)};
    const scratch='0'.repeat(32);
    const buffers={silverscript:'A',script:'B',argent:'C'};
    saveSourceDraft(network,scratch,{active:'script',buffers},storage);
    const link=newSourceDraft(network,exampleFile(item,network),storage);
    expect(loadSourceDraft(network,scratch,storage).buffers).toEqual(buffers);
    expect(loadSourceDraft(network,link.split('=')[1],storage).buffers.script).toBe(item.source);
  });

  it.skipIf(!existsSync(engine))('replays each exact positive and rejecting fixture on the local reference VM',()=>{
    const {context,rows}=exampleCases(item,network);
    for(const row of rows) {
      const req=caseRequest(context,row);
      const sigScript=bytes([...req.items,req.redeem].map(h=>push(bytes(h))).join(''));
      const wire=replayBlob({lockTime:req.lock,inputs:[{
        txid:Buffer.alloc(32),index:0,sequence:req.sequence,sigop:req.sigops,sigScript,
        amount:'100000000',spk:bytes(context.view.lock),daa:'1',
      }],outputs:[{value:req.value,spk:bytes(req.output)}]});
      const run=spawnSync(engine,['replay',Buffer.from(wire).toString('hex')],{timeout:5000,encoding:'utf8'});
      expect(run.stderr).not.toMatch(/^replay /);
      expect(run.status,row.name+' '+run.stderr).toBe(row.expected==='accepted'?0:1);
    }
  });
});
