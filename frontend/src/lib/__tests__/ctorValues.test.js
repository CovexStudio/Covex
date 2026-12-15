// buildform G1: constructor values of every type, in the form, the JSON box, More contracts and the
// bench. The expected documents are the ones the live compile service accepted on 2026-12-10
// (gap-fixes/buildform/g1-proof.json holds the script bytes it returned for each).
import { describe, it, expect } from 'vitest';
import { shapeOf, sourceContext, encodeValue, fromPortable, toPlain, blankValue, describeShape, listFromText, isBlank } from '../ctorValues.js';
import { parseContractSignature, buildConstructorArgs, inputKindFor, hintFor, encodeArg } from '../silverContract.js';
import { valuesFromJson, valuesToJson } from '../ctorJson.js';
import { ctorArg } from '../platform/workbench.js';
import { ctorArgs, ctorParamsOf, ctorText, testKey } from '../platform/testBench.js';

const strip = (a) => JSON.parse(JSON.stringify(a, (k, v) => (k === 'data' ? undefined : v)));
const PK = (n) => n.toString(16).padStart(2, '0').repeat(32);
const TREASURY = 'pragma silverscript ^0.1.0;\ncontract Treasury(pubkey[5] keys, int needed) {\n    entry spend(sig[5] sigs) { require(needed > 0); }\n}\n';
const BRACKET = 'pragma silverscript ^0.1.0;\ncontract Bracket(byte[32] referee, pubkey[8] players, int init_round, byte[8] init_alive) {\n int round = init_round;\n}\n';
const NESTED = 'contract C(Outer o, int[N] a, byte[N] b, int[2][3] m, byte[32][2] hs, int[] any) {\n int constant N = 3;\n struct In { int a; bool on; }\n struct Outer { In i; int[2] xs; string label; }\n}';

describe('shapes from type text', () => {
  it('reads byte strings, lists, nested lists and constant sizes the way the compiler does', () => {
    const ctx = sourceContext(NESTED);
    expect(shapeOf('pubkey')).toEqual({ k: 'bytes', of: 'pubkey', len: 32 });
    expect(shapeOf('byte[32]')).toEqual({ k: 'bytes', of: 'byte', len: 32 });
    expect(shapeOf('byte[]')).toEqual({ k: 'bytes', of: 'byte', len: null });
    expect(shapeOf('pubkey[5]')).toEqual({ k: 'array', of: { k: 'bytes', of: 'pubkey', len: 32 }, len: 5 });
    // int[2][3] is three lists of two (the compile service refuses two lists of three).
    expect(shapeOf('int[2][3]')).toEqual({ k: 'array', len: 3, of: { k: 'array', len: 2, of: { k: 'int' } } });
    expect(shapeOf('byte[32][2]')).toEqual({ k: 'array', len: 2, of: { k: 'bytes', of: 'byte', len: 32 } });
    expect(shapeOf('int[N]', ctx).len).toBe(3);
    expect(shapeOf('int[N]').sizeName).toBe('N');
    expect(shapeOf('Outer', ctx).k).toBe('struct');
    expect(shapeOf('Outer').k).toBe('unknown');
  });
});

describe('encoding every type', () => {
  it('encodes the M of N treasury and the 8 player bracket that Build refused before', () => {
    const t = parseContractSignature(TREASURY);
    expect(inputKindFor(t.params[0])).toBe('array');
    expect(hintFor(t.params[0])).toMatch(/^5 items, each a public key/);
    const r = buildConstructorArgs(t.params, { keys: [1, 2, 3, 4, 5].map(PK), needed: '3' });
    expect(r.errors).toBeUndefined();
    expect(strip(r.args)).toEqual([
      { kind: 'array', value: [1, 2, 3, 4, 5].map((n) => ({ kind: 'bytes', value: Array(32).fill(n) })) },
      { kind: 'int', value: 3 },
    ]);
    const b = parseContractSignature(BRACKET);
    const rb = buildConstructorArgs(b.params, { referee: PK(9), players: listFromText([1, 2, 3, 4, 5, 6, 7, 8].map(PK).join('\n')), init_round: '0', init_alive: 'ff'.repeat(8) });
    expect(rb.errors).toBeUndefined();
    expect(rb.args[1].value).toHaveLength(8);
  });
  it('names the item that is wrong', () => {
    const t = parseContractSignature(TREASURY);
    const bad = buildConstructorArgs(t.params, { keys: [PK(1), PK(2), 'abcd', PK(4), PK(5)], needed: '3' });
    expect(bad.errors.keys).toMatch(/item 3: pubkey is exactly 32 bytes/);
    const short = buildConstructorArgs(t.params, { keys: [PK(1)], needed: '3' });
    expect(short.errors.keys).toMatch(/needs exactly 5 items, this has 1/);
  });
  it('encodes structs, nested structs, constant sizes, nested lists and lists of any length', () => {
    const sig = parseContractSignature(NESTED);
    const r = buildConstructorArgs(sig.params, {
      o: { i: { a: '1', on: 'true' }, xs: ['1', '2'], label: 'hi' },
      a: '1, 2, 3', b: '010203', m: [['1', '2'], ['3', '4'], ['5', '6']], hs: [PK(1), PK(2)], any: [],
    });
    expect(r.errors).toBeUndefined();
    expect(strip(r.args[0])).toEqual({ kind: 'object', value: { i: { kind: 'object', value: { a: { kind: 'int', value: 1 }, on: { kind: 'bool', value: true } } }, xs: { kind: 'array', value: [{ kind: 'int', value: 1 }, { kind: 'int', value: 2 }] }, label: { kind: 'text', value: 'hi' } } });
    expect(strip(r.args[2])).toEqual({ kind: 'bytes', value: [1, 2, 3] });
    expect(strip(r.args[3]).value.map((x) => x.value.map((y) => y.value))).toEqual([[1, 2], [3, 4], [5, 6]]);
    expect(strip(r.args[5])).toEqual({ kind: 'array', value: [] });
    expect(buildConstructorArgs(sig.params, { o: { i: { a: '1' }, xs: ['1', '2'], label: '', extra: 1 } }).errors.o).toMatch(/no field named extra/);
  });
  it('keeps every scalar exactly as before, and the data twin on every level', () => {
    expect(encodeArg('temporal', '1000').arg).toEqual({ kind: 'int', value: 1000, data: 1000 });
    expect(encodeArg('byte', '255').arg).toEqual({ kind: 'byte', value: 255, data: 255 });
    expect(encodeArg('string', 'x').arg).toEqual({ kind: 'text', value: 'x', data: 'x' });
    const a = encodeValue(shapeOf('int[2]'), ['1', '2']).arg;
    expect(a.data).toEqual(a.value);
    expect(a.value[0]).toEqual({ kind: 'int', value: 1, data: 1 });
  });
  it('refuses a struct that is not declared, rather than inventing an encoding', () => {
    expect(encodeArg('Config', 'x').error).toMatch(/cannot encode a Config value/);
    expect(inputKindFor('Config')).toBe('unsupported');
  });
});

describe('the JSON box', () => {
  it('reads the compiler\u2019s own portable form for a list, which it refused before', () => {
    const t = parseContractSignature(TREASURY);
    const doc = JSON.stringify([{ kind: 'array', value: [1, 2, 3, 4, 5].map((n) => ({ kind: 'bytes', value: Array(32).fill(n) })) }, { kind: 'int', value: 3 }]);
    const r = valuesFromJson(t.params, doc);
    expect(r.errors).toEqual([]);
    expect(r.values.keys).toEqual([1, 2, 3, 4, 5].map(PK));
    expect(strip(buildConstructorArgs(t.params, r.values).args)).toEqual(JSON.parse(doc));
  });
  it('reads plain lists and objects and writes them back typed', () => {
    const sig = parseContractSignature(NESTED);
    const r = valuesFromJson(sig.params, JSON.stringify({ o: { i: { a: 1, on: true }, xs: [1, 2], label: 'x' }, m: [[1, 2], [3, 4], [5, 6]] }));
    expect(r.errors).toEqual([]);
    expect(r.values.o).toEqual({ i: { a: '1', on: 'true' }, xs: ['1', '2'], label: 'x' });
    expect(JSON.parse(valuesToJson(sig.params, r.values)).m).toEqual([[1, 2], [3, 4], [5, 6]]);
  });
  it('takes one bare list as the value of a single list parameter', () => {
    const one = parseContractSignature('contract A(pubkey[3] k) {}');
    expect(valuesFromJson(one.params, JSON.stringify([PK(1), PK(2), PK(3)])).values.k).toEqual([PK(1), PK(2), PK(3)]);
  });
});

describe('More contracts in this event', () => {
  it('saves temporal and byte as numbers, never as hex', () => {
    // Before: "1000" for a temporal became the two bytes 10 00 with no error.
    expect(ctorArg({ name: 't', type: 'temporal' }, '1000')).toEqual({ kind: 'int', value: 1000, data: 1000 });
    expect(ctorArg({ name: 'b', type: 'byte' }, '7')).toEqual({ kind: 'byte', value: 7, data: 7 });
    expect(ctorArg({ name: 's', type: 'string' }, 'hi')).toEqual({ kind: 'text', value: 'hi', data: 'hi' });
    expect(() => ctorArg({ name: 't', type: 'temporal' }, 'abc')).toThrow(/t: whole numbers only/);
  });
  it('saves a list as a list, not as one flat byte string', () => {
    const p = parseContractSignature(TREASURY).params[0];
    const a = ctorArg(p, [1, 2, 3, 4, 5].map(PK));
    expect(a.kind).toBe('array');
    expect(a.value).toHaveLength(5);
  });
});

describe('the test bench', () => {
  it('fills test keys inside a list and reads Build\u2019s list values back', () => {
    const ps = ctorParamsOf(TREASURY);
    const args = ctorArgs(ps, { keys: 'key:alice, key:bob, key:carol, key:dave, key:erin', needed: '3' });
    expect(args[0].value[1].value).toEqual(Array.from(Buffer.from(testKey('bob').pubkey, 'hex')));
    const text = ctorText(args[0]);
    expect(ctorArgs(ps, { keys: text, needed: '3' })[0]).toEqual(args[0]);
    const nested = ctorParamsOf(NESTED);
    const o = ctorArgs(nested.slice(0, 1), { o: '{"i":{"a":1,"on":true},"xs":[1,2],"label":"x"}' })[0];
    expect(ctorArgs(nested.slice(0, 1), { o: ctorText(o) })[0]).toEqual(o);
  });
});

describe('helpers', () => {
  it('starts fixed lists with one blank per item and knows when nothing is typed', () => {
    expect(blankValue(shapeOf('pubkey[3]'))).toEqual(['', '', '']);
    expect(isBlank(['', ''])).toBe(true);
    expect(isBlank(['', 'a'])).toBe(false);
    expect(describeShape(shapeOf('int[]'))).toBe('a list of any length, each a whole number');
    expect(toPlain(shapeOf('int[2]'), ['1', '2'])).toEqual([1, 2]);
    expect(fromPortable(shapeOf('byte[2]'), { kind: 'bytes', value: [10, 255] })).toBe('0aff');
  });
});
