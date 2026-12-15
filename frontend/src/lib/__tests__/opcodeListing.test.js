import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { entryBranchLabels, listOpcodes, listingText, middleTruncate } from '../opcodeListing.js';

// OpDup, push 4 (aabbccdd), OpEqual, OpIf, OpDrop, push 32, OpCheckSig, OpElse, OpTrue, OpEndIf
const HEX = '7604aabbccdd8763' + '75' + '20' + '11'.repeat(32) + 'ac' + '67' + '51' + '68';

describe('opcode listing for Build', () => {
  it('lists offsets, pushes with data, and branch depth', () => {
    const l = listOpcodes(HEX);
    expect(l.bytes).toBe(HEX.length / 2);
    expect(l.rows.map((r) => r.offset)).toEqual([0, 1, 6, 7, 8, 9, 42, 43, 44, 45]);
    expect(l.rows[1]).toMatchObject({ kind: 'push', size: 4, data: 'aabbccdd' });
    expect(l.rows[3]).toMatchObject({ kind: 'flow', depth: 0 });
    expect(l.rows[4].depth).toBe(1);
    expect(l.rows[7]).toMatchObject({ kind: 'flow', depth: 0 });
    expect(l.rows[8]).toMatchObject({ kind: 'const', depth: 1 });
    expect(l.rows[9]).toMatchObject({ kind: 'flow', depth: 0 });
    expect(l.pushes).toBe(2);
    expect(l.opcodes).toBe(8);
    expect(l.cut).toBe(false);
  });
  it('stops at a cut push and rejects non-hex', () => {
    expect(listOpcodes('76' + '20aabb').cut).toBe(true);
    expect(listOpcodes('zz')).toBeNull();
    expect(listOpcodes('abc')).toBeNull();
  });
  it('labels entry branches in ABI order only when the counts match', () => {
    const { rows } = listOpcodes(HEX);
    expect(entryBranchLabels(rows, ['release']).get(0)).toBe('entry release');
    expect(entryBranchLabels(rows, ['a', 'b']).get(0)).toBe('branch 1');
  });
  it('shortens long hex in the middle and keeps the copy text whole', () => {
    const long = 'ab'.repeat(40);
    expect(middleTruncate(long)).toBe(`${long.slice(0, 12)}\u2026${long.slice(-12)}`);
    expect(middleTruncate('abcd')).toBe('abcd');
    expect(listingText(listOpcodes(HEX))).toContain('11'.repeat(32));
  });
  it('Build mounts the listing in place of the chip readout', () => {
    const src = readFileSync(new URL('../../components/SilverTerminal.jsx', import.meta.url), 'utf8');
    expect(src).toContain('<OpcodeListing hex={result.script_hex}');
    expect(src).not.toContain('Opcodes in this redeem');
    const comp = readFileSync(new URL('../../components/OpcodeListing.jsx', import.meta.url), 'utf8');
    expect(comp).toContain('data-opcode-listing');
    expect(comp).not.toMatch(/[\u2013\u2014]/);
  });
});
