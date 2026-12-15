// grokbot3 CS-30: the covenant kit against real silverc output (fixtures compiled on 2026-12-08) and
// witnesses the toccata engine accepted on the same day.
import { describe, it, expect } from 'vitest';
import FX from './covenantKit.fixtures.json';
import {
  contractOf, witness, signatureScript, readCall, decodeState, encodeState, stateOfRedeem, redeemWithState,
  scriptNum, num8, readNum, push, readPushes, typeOf, typeText, p2shLock, planInput, planOutput, fillSig, encodeArg,
} from '../covenantKit.js';

const state = (k) => {
  const c = contractOf(FX[k].compile);
  const h = FX[k].compile.script_hex;
  return { c, h, st: h.slice(c.stateOffset * 2, (c.stateOffset + c.stateLen) * 2) };
};

describe('covenantKit numbers and pushes', () => {
  it('encodes script numbers the shortest way', () => {
    expect(Array.from(scriptNum(0))).toEqual([]);
    expect(Array.from(scriptNum(2))).toEqual([2]);
    expect(Array.from(scriptNum(-5))).toEqual([0x85]);
    expect(Array.from(scriptNum(128))).toEqual([0x80, 0]);
    expect(Array.from(scriptNum(-128))).toEqual([0x80, 0x80]);
    expect(readNum(scriptNum(-300))).toBe(-300);
    expect(readNum(num8(-5))).toBe(-5);
  });
  it('pushes and reads back pushes of every size', () => {
    for (const n of [0, 1, 75, 76, 255, 256, 600]) {
      const data = new Uint8Array(n).fill(7);
      const [it0] = readPushes(push(data));
      expect(it0.data.length).toBe(n);
    }
  });
  it('reads type spellings', () => {
    expect(typeOf('byte[32]')).toEqual({ kind: 'fixed_bytes', len: 32 });
    expect(typeOf('int[3]').kind).toBe('fixed_array');
    expect(typeText({ kind: 'fixed_array', len: 2, item: { kind: 'int' } })).toBe('int[2]');
    expect(typeText('byte[]')).toBe('byte[]');
  });
});

describe('covenantKit state', () => {
  it('decodes and re-encodes every state type byte for byte', () => {
    for (const k of Object.keys(FX)) {
      const { c, st } = state(k);
      const vals = decodeState(c, st);
      expect(encodeState(c, vals)).toBe(st);
    }
  });
  it('reads the values silverc was given', () => {
    expect(decodeState(state('box').c, state('box').st)).toEqual({ count: 3, limit: 10 });
    const mix = decodeState(state('mix').c, state('mix').st);
    expect(mix).toEqual({ b: true, y: 7, f: '010203', k: '11'.repeat(32), n: -5 });
    expect(decodeState(state('kinds').c, state('kinds').st)).toEqual({ b: false, v: '0909090909', n: 0 });
    expect(decodeState(state('arr').c, state('arr').st)).toEqual({ a: [1, 2, 3], p: ['0102', '0304'] });
  });
  it('swaps the state inside a redeem and keeps the code around it', () => {
    const { c, h } = state('box');
    const next = redeemWithState(c, h, { count: 7 });
    expect(stateOfRedeem(c, next)).toEqual({ count: 7, limit: 10 });
    expect(next.slice(0, 2)).toBe(h.slice(0, 2));
    expect(next.slice(-40)).toBe(h.slice(-40));
    expect(next.length).toBe(h.length);
    const k = state('kinds');
    const grown = redeemWithState(k.c, k.h, { v: 'aabbccddeeff00' });
    expect(stateOfRedeem(k.c, grown).v).toBe('aabbccddeeff00');
  });
  it('makes the P2SH lock', () => {
    expect(p2shLock(FX.box.compile.script_hex)).toMatch(/^aa20[0-9a-f]{64}87$/);
  });
});

describe('covenantKit witnesses', () => {
  it('builds the witnesses the engine accepted', () => {
    expect(witness(contractOf(FX.box.compile), 'bump', { by: 2, loud: true }).hex).toBe('0102010104953f31cf');
    expect(witness(contractOf(FX.mix.compile), 'only', { x: false, m: -5 }).hex).toBe('0001850482709a3a');
    expect(witness(contractOf(FX.arr.compile), 'go', { xs: [1, 2] }).hex).toBe('10010000000000000002000000000000000456' + '2dfb47');
  });
  it('leaves an empty 65 byte slot for each signature and fills it', () => {
    const c = contractOf(FX.owned.compile);
    const w = witness(c, 'take', {});
    expect(w.sigSlots).toEqual([{ param: 's', offset: 1, filled: false }]);
    expect(w.hex).toBe(`41${'00'.repeat(65)}0451b72948`);
    expect(fillSig(w.hex, 1, 'ab'.repeat(65)).slice(2, 132)).toBe('ab'.repeat(65));
  });
  it('refuses a missing argument and a wrong size', () => {
    const c = contractOf(FX.box.compile);
    expect(() => witness(c, 'bump', { by: 1 })).toThrow(/loud/);
    expect(() => witness(c, 'nope', {})).toThrow(/no entry/);
    expect(() => encodeArg('pubkey', 'ab', 'who')).toThrow(/32 bytes/);
  });
  it('reads which entry a signature script called', () => {
    const c = contractOf(FX.box.compile);
    const s = signatureScript(c, 'bump', { by: 300, loud: true }, FX.box.compile.script_hex);
    expect(readCall(c, s.hex)).toEqual({ entry: 'bump', args: { by: 300, loud: true }, redeemHex: FX.box.compile.script_hex });
    const r = readCall(c, witness(c, 'reset', { code: '01020304' }).hex);
    expect(r.entry).toBe('reset');
    expect(r.args.code).toBe('01020304');
  });
});

describe('covenantKit plans', () => {
  it('builds a plan input and outputs in the shape Covex.tx.sign takes', () => {
    const c = contractOf(FX.owned.compile);
    const coin = { txid: 'ab'.repeat(32), index: 1, value: 150000000, redeem_hex: FX.owned.compile.script_hex, covenant_id: 'cd'.repeat(32) };
    const inp = planInput(c, coin, 'take', {}, { budget: 4 });
    expect(inp.previous_outpoint).toEqual({ transaction_id: 'ab'.repeat(32), index: 1 });
    expect(inp.sig_slots).toEqual([{ param: 's', witness_offset: 1 }]);
    expect(inp.signature_script_hex.endsWith(FX.owned.compile.script_hex)).toBe(true);
    const out = planOutput(FX.owned.compile.script_hex, 149000000, { redeem: true, covenantId: 'cd'.repeat(32), input: 0 });
    expect(out.script_public_key_hex).toBe(p2shLock(FX.owned.compile.script_hex));
    expect(out.covenant).toEqual({ authorizing_input: 0, covenant_id: 'cd'.repeat(32) });
  });
});
