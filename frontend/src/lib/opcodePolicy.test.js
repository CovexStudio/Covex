import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { compileProject, example, exportProject, importProject } from './logicProject.js';
import { kaspaScriptArtifact, walkOpcodes } from './kaspaScript.js';
import { resolveKaspaScript, assembleOpcodes } from './opcodeScript.js';
import { acceptScriptDeploy } from './scriptDeploy.js';

const net = 'mainnet';
const disabled = ['a6','db','dc','dd','e0','e1','e2','e3','e4','e5'];
const push = ['01','4c01','4d0100','4e01000000'];
const deploy = redeemHex => acceptScriptDeploy({kind:'redeem',redeemHex,entrypoints:'spend'});

describe('OP2a current releases preserve history without turning it into a new lock', () => {
  it.each(disabled)('denies instruction %s even on a skipped path, including imported logic', byte => {
    const raw = '0063'+byte+'6851';
    const project = {...example('custom',net),raw};
    const archive = exportProject(project);
    const opened = importProject(archive,net);
    expect(opened.raw).toBe(raw);
    expect(exportProject(opened)).toBe(archive);
    expect(walkOpcodes(raw)).toEqual([0,99,parseInt(byte,16),104,81]);
    expect(kaspaScriptArtifact(raw).ok).toBe(false);
    expect(resolveKaspaScript(raw).ok).toBe(false);
    expect(() => compileProject(opened,net)).toThrow();
    expect(deploy(raw)).toMatchObject({ok:false,deploy:null});
  });
  it('refuses new assembly of a historical proof opcode', () => {
    expect(resolveKaspaScript('OpZkPrecompile').ok).toBe(false);
    expect(() => assembleOpcodes([{byte:166,hex:'a6',name:'OpZkPrecompile'}])).toThrow();
  });
  it.each(disabled)('treats a pushed %s as opaque data for all four encodings', byte => {
    for (const prefix of push) {
      const raw = prefix+byte+'7551';
      expect(kaspaScriptArtifact(raw).result.script_hex).toBe(raw);
      expect(deploy(raw).ok).toBe(true);
    }
  });
  it('checks every active byte and every candidate without trusting client overrides',async () => {
    const {assertOpcodeOperation,opcodeReadiness} = await import('./opcodePolicy.js');
    const matrix = JSON.parse(readFileSync(new URL('../../../docs/opcode-capabilities.json',import.meta.url)));
    for (const row of matrix.instructions) {
      const blocked = disabled.includes(row.hex) || ['Disabled','Illegal','Unassigned'].includes(row.consensus);
      for (const operation of ['author','compile','assemble','attach','publish','construct','fund','sign','spend','recover']) {
        expect(opcodeReadiness(row.byte,operation).allowed).toBe(!blocked);
        if (blocked) expect(() => assertOpcodeOperation(row.hex,{operation,network:net,enabled:true})).toThrow();
      }
      expect(opcodeReadiness(row.byte,'inspect').allowed).toBe(true);
      expect(opcodeReadiness(row.byte,'reconcile').allowed).toBe(true);
    }
    for (const raw of ['','f','gh','4c','4d00','4e010000','4effffffff','4c0200']) {
      expect(() => assertOpcodeOperation(raw,{network:net,operation:'fund'})).toThrow();
    }
    for (const byte of disabled) for (const prefix of push) {
      expect(() => assertOpcodeOperation(prefix+byte+'7551',{network:net,operation:'sign'})).not.toThrow();
    }
    for (const patch of [{network:'other'},{operation:'unknown'},{policy:'future'}]) {
      expect(() => assertOpcodeOperation('51',{network:net,operation:'fund',...patch})).toThrow();
    }
  });
});

it('refuses a stale or externally supplied compile before any new workspace or funding request',async () => {
  const { fundingWorkspace } = await import('./genesisWorkspace.js');
  const { buildGenesisPlan, genesisSignRequest } = await import('./claim/genesisPlan.js');
  const { unsignedPlan } = await import('./unsignedLoop.js');
  const { opcodeLibrary, opcodeSuffix } = await import('./opcodeChoices.js');
  for (const byte of disabled) {
    const raw = '0063'+byte+'6851';
    const compile = {success:true,language:'silverscript',script_hex:raw,contract_name:'Example'};
    expect(() => fundingWorkspace({result:compile,source:'contract Example(){}'})).toThrow(/opcode/i);
    expect(() => buildGenesisPlan({compile,amountSompi:'100000000',coins:[]})).toThrow(/opcode/i);
    expect(() => genesisSignRequest({redeemHex:raw})).toThrow(/opcode/i);
    expect(unsignedPlan({compile,amountSompi:'100000000'})).toMatchObject({ok:false,redeem_hex:null});
    expect(opcodeSuffix('51',opcodeLibrary[parseInt(byte,16)])).toHaveProperty('error');
  }
});

it('refuses Studio proof snippets and aliases, while keeping constants and comments inert',async () => {
  const {insertOpcode,sourceProblems} = await import('./studioAuthoring.js');
  const {opcodeReadiness} = await import('./opcodePolicy.js');
  const {palette} = await import('./logicProject.js');
  for(const name of ['OpZkPrecompile','OpUnknown166','OpSphincs','OpUnknown219']) {
    expect(insertOpcode(name)).toMatchObject({ok:false,source:''});
  }
  expect(palette[166].usable).toBe(false);
  expect(opcodeReadiness(166,'author').reason).toMatch(/historical/i);
  expect(sourceProblems('g16.verify(key, proof, input);').join(' ')).toMatch(/historical/i);
  expect(sourceProblems('byte marker = 0xa6; // g16.verify(key, proof, input);')).toEqual([]);
});
