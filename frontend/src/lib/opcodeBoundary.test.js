// OP2a. scripts/check-opcode-boundaries.py uses the same fixed bytes and hashes
// for the isolated disassembly and unsigned preparation endpoints.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compileProject, importProject, exportProject } from './logicProject.js';
import { inspectWorkspace, readLogicWorkspace } from './logicWorkspace.js';
import { assessFunding } from './logicFunding.js';
import { structuralArms } from './logicXray.js';
import { instructionLocations } from './nativeInspection.js';
import { editProgram, inspectProgram, instructionHex } from './scriptBench.js';
import { decodeKaspaScript, resolveKaspaScript } from './opcodeScript.js';
import { acceptScriptDeploy } from './scriptDeploy.js';
import { buildAndSignCovenantDeploy, covenantAddressFromRedeem } from '../wallet/core/covenantDeploy.js';
import { buildAndSignCovenantSpend } from '../wallet/core/covenantSpend.js';

const corpus = JSON.parse(readFileSync(new URL('../../../scripts/opcode-boundaries.json', import.meta.url)));
const digest = hex => createHash('sha256').update(Buffer.from(hex, 'hex')).digest('hex');
const network = 'mainnet';

function restore(hex) {
  const values = new Map();
  const storage = { getItem:key=>values.get(key), setItem:(key,value)=>values.set(key,value) };
  const id = new URL(inspectWorkspace(hex, network, storage), 'https://fixture.invalid').searchParams.get('workspace');
  const project = readLogicWorkspace(id, network, storage);
  expect(project.raw).toBe(hex);
  const bytes = exportProject(project);
  expect(JSON.parse(bytes).artifact).toEqual({format:'raw',bytes:hex});
  const restored = importProject(bytes, network);
  expect(exportProject(restored)).toBe(bytes);
  expect(restored.raw).toBe(hex);
  return restored;
}

function checkWallet(hex, pushed) {
  // The fake address encoder only returns a digest for historical comparison.
  const commitment = covenantAddressFromRedeem(hex, hash => hash);
  expect(commitment).toMatch(/^[a-f0-9]{64}$/);
  for (const entry of [buildAndSignCovenantDeploy,buildAndSignCovenantSpend]) {
    let reads = 0;
    const request = {
      redeemHex:hex,
      get privateKey() {
        reads++;
        throw Error('Fixture boundary reached without a key');
      },
    };
    expect(() => entry(request)).toThrow(pushed ? /Fixture boundary/ : /Unsupported Kaspa opcode .* at byte 2/);
    expect(reads).toBe(pushed ? 1 : 0);
  }
  return commitment;
}

describe('OP2a common opcode bytes from the visual graph through offline review', () => {
  it('covers the historical proof byte and each proposal exactly once', () => {
    expect(corpus.map(row=>row.byte)).toEqual(['a6','db','dc','dd','e0','e1','e2','e3','e4','e5']);
  });
  it.each(corpus)('preserves $byte as data and rejects it as an instruction in a skipped arm', row => {
    const {byte,blocked,pushed} = row;
    expect(blocked).toBe('0063'+byte+'6851');
    expect(pushed).toBe('006301'+byte+'6851');
    expect(digest(blocked)).toBe(row.blocked_sha256);
    expect(digest(pushed)).toBe(row.pushed_sha256);
    const original = restore(blocked);
    const control = restore(pushed);
    const branch = inspectProgram(original.raw);
    const data = inspectProgram(control.raw);
    expect(branch.rows.map(r=>r.hex).join('')).toBe(blocked);
    expect(data.rows.map(r=>r.hex).join('')).toBe(pushed);
    expect(structuralArms(branch.rows,2).find(arm=>arm.selected).checks)
      .toContainEqual(expect.objectContaining({label:'Barrier',offset:2}));
    expect(structuralArms(data.rows,2).find(arm=>arm.selected).checks).toEqual([]);
    expect(instructionLocations(blocked,null,original.raw)[2]).toMatchObject({offset:2,byte:parseInt(byte,16)});
    expect(data.rows[2]).toMatchObject({offset:2,kind:'push',data:byte,length:2});
    expect(() => instructionHex(parseInt(byte,16))).toThrow(/reference only/);
    expect(() => editProgram(pushed,2,'replace',byte)).toThrow(/authorable/);
    expect(() => editProgram(blocked,2,'duplicate')).toThrow(/Reference-only/);
    expect(editProgram(blocked,2,'replace',instructionHex(1,byte))).toEqual({hex:pushed,index:2});

    expect(decodeKaspaScript(blocked)).toEqual({ok:true,hex:blocked});
    expect(resolveKaspaScript(blocked).ok).toBe(false);
    expect(() => compileProject(original,network)).toThrow(/Unsupported Kaspa opcode .* at byte 2/);
    expect(() => assessFunding(original,network)).toThrow(/Unsupported Kaspa opcode .* at byte 2/);
    expect(acceptScriptDeploy({kind:'redeem',redeemHex:blocked,entrypoints:'spend'}))
      .toMatchObject({ok:false,deploy:null,error:expect.stringMatching(/at byte 2/)});
    expect(resolveKaspaScript(pushed)).toEqual({ok:true,hex:pushed});
    expect(compileProject(control,network)).toMatchObject({opaque:true,redeem:pushed});
    expect(() => assessFunding(control,network)).toThrow(/Raw script inspection/);
    expect(acceptScriptDeploy({kind:'redeem',redeemHex:pushed,entrypoints:'spend'}))
      .toMatchObject({ok:true,deploy:{redeemHex:pushed,fundable:false,submit:false,sendsKas:false}});
    expect(checkWallet(blocked,false)).not.toBe(checkWallet(pushed,true));
    expect(restore(original.raw)).toEqual(original);
  });
});
