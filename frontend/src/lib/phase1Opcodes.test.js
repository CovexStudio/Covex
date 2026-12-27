import { it, expect } from 'vitest';
import ATLAS from '../generated/covenant-atlas.json';
import { kaspaScriptArtifact } from './kaspaScript.js';
import { fragmentHex, resolveKaspaScript, walkOpcodes } from './opcodeScript.js';

it('admits complete custom instructions, rejects unsupported bytes and skips pushed data', () => {
  for (const row of ATLAS.opcodes.table) {
    const hex = fragmentHex(row);
    expect(resolveKaspaScript(hex).ok, row.name).toBe(row.engine_executable && row.byte !== 0xa6);
    expect(kaspaScriptArtifact(hex).ok, row.name).toBe(row.engine_executable && row.byte !== 0xa6);
    expect(kaspaScriptArtifact('01' + row.hex).ok).toBe(true);
  }
  expect(resolveKaspaScript('51ff').error).toMatch(/unsupported.*0xff/i);
  for (const bad of ['4effffffff', '4efbffffff', '4d0100', '4c02ff']) {
    expect(walkOpcodes(bad)).toBeNull();
    expect(kaspaScriptArtifact(bad).error).toMatch(/push/i);
  }
});

it('preserves string contents, escaped bytes and Unicode before building the script hash', () => {
  const script = resolveKaspaScript(String.raw`"a,b//#" "\xff\x80" "é" OP_DROP # comment`);
  expect(script).toEqual({ ok: true, hex: '06612c622f2f2302ff8002c3a975' });
  expect(resolveKaspaScript('0Xff OP_DROP').hex).toBe('01ff75');
  expect(resolveKaspaScript('"abc').error).toMatch(/unclosed/i);
  expect(resolveKaspaScript('OP_DROP\n  OP_INVALID').error).toMatch(/line 2, column 3/i);
  expect(resolveKaspaScript('OP_DROP -9223372036854775808').error).toMatch(/eight signed-magnitude/i);
  expect(resolveKaspaScript('OP_DROP 9223372036854775807').ok).toBe(true);
});

it('limits raw artifacts separately from incomplete in-progress edits and reports byte offsets', () => {
  expect(resolveKaspaScript('5102aa').ok).toBe(true);
  expect(kaspaScriptArtifact('5102aa').error).toMatch(/push at byte 1.*expected 2 bytes/i);
  expect(kaspaScriptArtifact('4d00').error).toMatch(/2-byte/i);
  expect(kaspaScriptArtifact('01ff80').error).toMatch(/byte 2.*disabled/i);
  expect(kaspaScriptArtifact('65').error).toMatch(/always illegal/i);
  expect(kaspaScriptArtifact('db').error).toMatch(/unassigned/i);
  for (const parse of [kaspaScriptArtifact, resolveKaspaScript]) {
    expect(parse('51'.repeat(10_000)).ok).toBe(true);
    expect(parse('51'.repeat(10_001)).error).toMatch(/10,000/);
  }
  expect(resolveKaspaScript('OP_TRUE '.repeat(10_001)).error).toMatch(/10,000/);
});
