// grokbot3 CC-29: witness encoding of int[], string and byte[N] entry parameters.
import { describe, expect, it } from 'vitest';
import { encodeWitness } from '../claimCall.js';

const hex = (b) => Buffer.from(b).toString('hex');
const tag = '0a0b0c0d';
const entry = (params) => ({ name: 'f', dispatch_tag: tag, params });

describe('int[] parameters', () => {
  const e = entry([{ name: 'picks', type: { kind: 'dynamic_array', item: { kind: 'int' } } }]);
  it('is one push of 8 byte numbers, one per element', () => {
    const w = hex(encodeWitness(e, { picks: '1, 2,3' }).witness);
    expect(w).toBe(`18${'0100000000000000'}${'0200000000000000'}${'0300000000000000'}04${tag}`);
  });
  it('encodes a negative number with the sign in the top bit', () => {
    expect(hex(encodeWitness(e, { picks: '-5' }).witness)).toBe(`080500000000000080` + `04${tag}`);
  });
  it('sends an empty list as OP_0', () => {
    expect(hex(encodeWitness(e, { picks: '' }).witness)).toBe(`00` + `04${tag}`);
  });
  it('uses PUSHDATA1 for a long list and refuses text that is not whole numbers', () => {
    const w = hex(encodeWitness(e, { picks: Array.from({ length: 12 }, (_, i) => i).join(',') }).witness);
    expect(w.startsWith('4c60')).toBe(true);
    expect(() => encodeWitness(e, { picks: '1, x' }, () => 'Picks')).toThrow('Picks must be whole numbers separated by commas.');
  });
  it('refuses a list of anything but whole numbers', () => {
    const bytes = entry([{ name: 'xs', type: { kind: 'dynamic_array', item: { kind: 'bytes' } } }]);
    expect(() => encodeWitness(bytes, { xs: '1' }, () => 'Xs')).toThrow(/list of bytes/);
  });
});

describe('string parameters', () => {
  const e = entry([{ name: 'note', type: { kind: 'string' } }]);
  it('is its UTF-8 bytes in one push', () => {
    expect(hex(encodeWitness(e, { note: 'hi' }).witness)).toBe(`026869` + `04${tag}`);
    expect(hex(encodeWitness(e, { note: 'é' }).witness)).toBe(`02c3a9` + `04${tag}`);
    expect(hex(encodeWitness(e, { note: '' }).witness)).toBe(`00` + `04${tag}`);
  });
});

describe('byte[N] parameters', () => {
  it('pushes exactly N bytes and names the length when wrong', () => {
    const e = entry([{ name: 'tag', type: { kind: 'fixed_bytes', len: 4 } }]);
    expect(hex(encodeWitness(e, { tag: 'deadbeef' }).witness)).toBe(`04deadbeef` + `04${tag}`);
    expect(() => encodeWitness(e, { tag: 'dead' }, () => 'Tag')).toThrow('Tag must be 4 bytes of hex.');
    const s = entry([{ name: 'h', type: 'byte[2]' }]);
    expect(hex(encodeWitness(s, { h: 'abcd' }).witness)).toBe(`02abcd` + `04${tag}`);
  });
});
