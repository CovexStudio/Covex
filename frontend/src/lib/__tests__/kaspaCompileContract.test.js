import { describe, expect, it } from 'vitest';
import ATLAS from '../../generated/covenant-atlas.json';
import { decodeKaspaScript, resolveKaspaScript } from '../opcodeScript.js';
import { compiledReceiverBound } from '../receiverBinding.js';

const table = ATLAS.opcodes.table;

const VAULT = `pragma silverscript ^0.1.0;

contract Vault() {
    entry release() {
        require(tx.outputs.length == 1);
    }
}
`;

/** The complete instruction opcodeFragment writes for this atlas row. */
function expectedHex(row) {
  const byte = row.byte;
  const hex = String(row.hex).toLowerCase();
  if (row.class === 'data-push-fixed') return hex + '00'.repeat(byte);
  if (byte === 0x4c) return '4c00';
  if (byte === 0x4d) return '4d0000';
  if (byte === 0x4e) return '4e00000000';
  return hex;
}

describe('Kaspa compile contract', () => {
  it('locks 256 names, 210 executable opcodes, and 46 refused bytes', () => {
    expect(table).toHaveLength(256);
    const executable = table.filter((row) => row.engine_executable === true);
    const refused = table.filter((row) => row.engine_executable !== true);
    expect(executable).toHaveLength(210);
    expect(refused).toHaveLength(46);
    expect(refused.filter((row) => row.class === 'disabled').map((row) => row.hex)).toEqual([
      '80', '81', '8d', '8e', '98', '99',
    ]);
    expect(refused.filter((row) => row.class === 'always-illegal').map((row) => row.hex)).toEqual([
      '65', '66',
    ]);
    expect(refused.filter((row) => row.class === 'reserved-unknown')).toHaveLength(38);
  });

  it('preserves every executable atlas name and only assembles current instructions', () => {
    for (const row of table) {
      if (row.engine_executable !== true) continue;
      expect(decodeKaspaScript(row.name), row.name).toEqual({ ok: true, hex: expectedHex(row) });
      const result = resolveKaspaScript(row.name);
      if (row.byte === 0xa6) {
        expect(result.ok).toBe(false);
        expect(result.hex).toBeUndefined();
        expect(result.error).toMatch(/historical/i);
        continue;
      }
      expect(result.ok, row.name).toBe(true);
      expect(result.hex, row.name).toBe(expectedHex(row));
    }
  });

  it('refuses disabled, reserved, and always-illegal names', () => {
    for (const row of table) {
      if (row.engine_executable === true) continue;
      const result = resolveKaspaScript(row.name);
      expect(result.ok, row.name).toBe(false);
      expect(result.hex, row.name).toBeUndefined();
    }
  });

  it('keeps a lone even-hex byte as that byte and keeps fund closed', () => {
    expect(resolveKaspaScript('17')).toEqual({ ok: true, hex: '17' });
    expect(compiledReceiverBound('')).toBe(false);
    expect(compiledReceiverBound(VAULT)).toBe(false);
    expect(compiledReceiverBound('require(tx.outputs[0].scriptPublicKey == byte[34](0x00));')).toBe(false);
  });
});
