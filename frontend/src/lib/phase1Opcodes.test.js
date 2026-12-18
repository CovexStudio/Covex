import { it, expect } from 'vitest';
import ATLAS from '../generated/covenant-atlas.json';
import { kaspaScriptArtifact } from './kaspaScript.js';
import { fragmentHex, resolveKaspaScript, walkOpcodes } from './opcodeScript.js';

it('admits complete custom instructions, rejects unsupported bytes and skips pushed data', () => {
  for (const row of ATLAS.opcodes.table) {
    const hex = fragmentHex(row);
    expect(resolveKaspaScript(hex).ok, row.name).toBe(row.engine_executable);
    expect(kaspaScriptArtifact(hex).ok, row.name).toBe(row.engine_executable);
    expect(kaspaScriptArtifact('01' + row.hex).ok).toBe(true);
  }
  expect(resolveKaspaScript('51ff').error).toMatch(/unsupported.*0xff/i);
  for (const bad of ['4effffffff', '4efbffffff', '4d0100', '4c02ff']) {
    expect(walkOpcodes(bad)).toBeNull();
    expect(kaspaScriptArtifact(bad).error).toMatch(/push/i);
  }
});
