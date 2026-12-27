import { describe, expect, it } from 'vitest';
import ATLAS from '../generated/covenant-atlas.json';
import { kaspaScriptArtifact } from './kaspaScript.js';
import {
  EXECUTABLE_OPCODES,
  assembleOpcodes,
  fragmentHex,
  OPCODE_FAMILIES,
  opcodeFamily,
  opcodesInScript,
  walkOpcodes,
  highlightKaspaScript,
  resolveKaspaScript,
  writeOpcode,
} from './opcodeScript.js';

const table = ATLAS.opcodes.table;

describe('executable opcode scripts', () => {
  it('lists every engine-executable byte and leaves the rest unwired', () => {
    const executable = table.filter((row) => row.engine_executable === true);
    expect(EXECUTABLE_OPCODES).toHaveLength(executable.length);
    expect(EXECUTABLE_OPCODES).toHaveLength(210);
    const families = new Map(OPCODE_FAMILIES.map((name) => [name, 0]));
    for (const row of EXECUTABLE_OPCODES) {
      const family = opcodeFamily(row.byte);
      expect(OPCODE_FAMILIES, row.name).toContain(family);
      families.set(family, families.get(family) + 1);
    }
    expect([...families.values()].reduce((sum, n) => sum + n, 0)).toBe(210);
    expect(opcodeFamily(0xa6)).toBe('Proof byte');
    expect(opcodeFamily(0xac)).toBe('Signatures');
    expect(opcodeFamily(0x76)).toBe('Stack');
    const names = new Set(EXECUTABLE_OPCODES.map((row) => row.name));
    expect(names.has('OpCheckSig')).toBe(true);
    expect(names.has('OpCat')).toBe(true);
    expect(names.has('OpZkPrecompile')).toBe(true);
    expect(names.has('OpTxOutputSpk')).toBe(true);
    expect(names.has('OpTxInputSpk')).toBe(true);
    expect(names.has('OpChainblockSeqCommit')).toBe(true);
    expect(names.has('OpCheckSigFromStack')).toBe(true);
    expect(names.has('OpVerIf')).toBe(false);
    expect(names.has('OpVerNotIf')).toBe(false);
    expect(names.has('OpLeft')).toBe(false);
    expect(names.has('OpRight')).toBe(false);
    expect(names.has('Op2Mul')).toBe(false);
    expect(names.has('Op2Div')).toBe(false);
    expect(names.has('OpLShift')).toBe(false);
    expect(names.has('OpRShift')).toBe(false);
    expect(names.has('OpInvalidOpCode')).toBe(false);
    expect([...names].filter((name) => name.startsWith('OpUnknown'))).toEqual([]);
  });

  it('writes a complete instruction and compiles the bytes to a P2SH address', () => {
    expect(fragmentHex(EXECUTABLE_OPCODES.find((row) => row.name === 'OpFalse'))).toBe('00');
    expect(fragmentHex(EXECUTABLE_OPCODES.find((row) => row.name === 'OpData1'))).toBe('0100');
    expect(fragmentHex(EXECUTABLE_OPCODES.find((row) => row.name === 'OpPushData1'))).toBe('4c00');
    expect(fragmentHex(EXECUTABLE_OPCODES.find((row) => row.name === 'OpPushData2'))).toBe('4d0000');
    expect(fragmentHex(EXECUTABLE_OPCODES.find((row) => row.name === 'OpPushData4'))).toBe('4e00000000');
    expect(fragmentHex(EXECUTABLE_OPCODES.find((row) => row.name === 'OpCheckSig'))).toBe('ac');
    expect(fragmentHex(EXECUTABLE_OPCODES.find((row) => row.name === 'OpZkPrecompile'))).toBe('a6');

    expect(() => assembleOpcodes(EXECUTABLE_OPCODES)).toThrow(/0xa6/);
    const permitted = EXECUTABLE_OPCODES.filter(row => row.byte !== 0xa6);
    const script = assembleOpcodes(permitted);
    const walked = walkOpcodes(script);
    expect(walked).toEqual(permitted.map((row) => row.byte));
    const compiled = kaspaScriptArtifact(script);
    expect(compiled.ok).toBe(true);
    expect(compiled.result.language).toBe('script');
    expect(compiled.result.exec_verified).toBe(false);
    expect(compiled.result.bytecode_len).toBe(script.length / 2);
    expect(compiled.result.bytecode_len).toBeLessThanOrEqual(10000);
    expect(compiled.result.lock_script_hex.startsWith('aa20')).toBe(true);
    expect(compiled.result.lock_script_hex.endsWith('87')).toBe(true);
    expect(compiled.result.lock_script_hex).toHaveLength(70);
  });

  it('appends on the script lane and replaces a SilverScript buffer', () => {
    const check = EXECUTABLE_OPCODES.find((row) => row.name === 'OpCheckSig');
    const equal = EXECUTABLE_OPCODES.find((row) => row.name === 'OpEqual');
    expect(writeOpcode('', check, 'silver')).toBe('OpCheckSig\n');
    expect(writeOpcode('ac', equal, 'script')).toBe('ac87');
    expect(writeOpcode('contract Vault() {}', check, 'silver')).toBe('OpCheckSig\n');
    expect(writeOpcode('OP_DUP\n', equal, 'script')).toBe('OP_DUP\nOpEqual\n');
    expect(walkOpcodes('ac87')).toEqual([0xac, 0x87]);
    expect(opcodesInScript('a6')?.map((row) => row.name)).toEqual(['OpZkPrecompile']);
    expect(opcodesInScript('0100')?.map((row) => row.name)).toEqual(['OpData1']);
  });
});

describe('Kaspa script words', () => {
  it('assembles opcode names, pushes, numbers, and logic', () => {
    expect(resolveKaspaScript('OP_CHECKSIG').hex).toBe('ac');
    expect(resolveKaspaScript('OpEqual\nOP_CHECKSIG').hex).toBe('87ac');
    expect(resolveKaspaScript('<aabb>').hex).toBe('02aabb');
    expect(resolveKaspaScript('0').hex).toBe('00');
    expect(resolveKaspaScript('1').hex).toBe('51');
    expect(resolveKaspaScript('OP_1').hex).toBe('51');
    expect(resolveKaspaScript('2').hex).toBe('52');
    expect(resolveKaspaScript('-1').hex).toBe('4f');
    expect(resolveKaspaScript('87').hex).toBe('87');
    const drop = EXECUTABLE_OPCODES.find((row) => row.name === 'OpDrop');
    expect(resolveKaspaScript(`OP_DROP\n17`).hex).toBe(`${drop.hex}0111`);
    expect(resolveKaspaScript('OP_IF\nOP_ELSE\nOP_ENDIF').hex).toBe('636768');
    expect(resolveKaspaScript('OP_NOTIF\nOP_ELSE\nOP_ENDIF').hex).toBe('646768');
    expect(resolveKaspaScript('OP_TRUE').hex).toBe('51');
    expect(resolveKaspaScript('OP_FALSE').hex).toBe('00');
    expect(resolveKaspaScript('-2').hex).toBe('0182');
    expect(resolveKaspaScript('128').hex).toBe('028000');
    const multi = EXECUTABLE_OPCODES.find((row) => row.name === 'OpCheckMultiSig');
    expect(resolveKaspaScript(`2 <aa> <bb> 2 ${multi.name}`).hex).toBe(`5201aa01bb52${multi.hex}`);
    expect(resolveKaspaScript('ac87').hex).toBe('ac87');
    expect(resolveKaspaScript('// note\nOP_EQUAL').hex).toBe('87');
    expect(resolveKaspaScript('"ab"').hex).toBe('026162');
    expect(resolveKaspaScript('OpLeft').ok).toBe(false);
    expect(resolveKaspaScript('OpVerIf').ok).toBe(false);
    expect(resolveKaspaScript('OpInvalidOpCode').ok).toBe(false);
    expect(resolveKaspaScript('OpZkPrecompile').ok).toBe(false);
    const permitted = EXECUTABLE_OPCODES.filter(row => row.byte !== 0xa6);
    const named = permitted.map((row) => row.name).join('\n');
    const assembled = resolveKaspaScript(named);
    expect(assembled.ok).toBe(true);
    expect(walkOpcodes(assembled.hex)).toEqual(permitted.map((row) => row.byte));
    const coloured = highlightKaspaScript('OP_CHECKSIG <aa>');
    expect(coloured.map((part) => part.text).join('')).toBe('OP_CHECKSIG <aa>');
  });
});
