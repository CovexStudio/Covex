// Push encoding of claim call witnesses and state against the rusty-kaspa rules.
//
// Legacy rule: kaspa-txscript 0.15 check_minimal_data_push (empty -> OP_0, one byte 1..16 ->
// OP_1..OP_16, one byte 0x81 -> OP_1NEGATE, 1..75 bytes -> OP_DATA_N, 76..255 -> OP_PUSHDATA1,
// 256..65535 -> OP_PUSHDATA2). Kaspa dropped that check when covenants activated (rusty-kaspa
// #913, shipped with Toccata, kaspa-txscript 2.1.0 on mainnet): a push only has to fit
// MAX_SCRIPT_ELEMENT_SIZE (1,000,000). A kaspa-txscript 2.1.0 engine run of a silverc script with
// a byte argument accepted 01 05, OP_5, 01 00, 01 81 and OP_1NEGATE, and refused OP_0 for 0x00
// (an empty item fails the size check) and 01 06 for a script that wants 0x05.
// silverc itself writes byte constants as OP_DATA_1 pushes, so state keeps that explicit form.
import { describe, expect, it } from 'vitest';
import { encodeState, encodeWitness, pushBytes } from '../claimCall.js';
import { argControl } from '../claimModel.js';
import { pushData } from '../../redeemer/covenantRedeemer.js';

const hex = (b) => Buffer.from(b).toString('hex');
const MAX_SCRIPT_ELEMENT_SIZE_TOCCATA = 1_000_000;

/** One push at the start of a script: { opcode, data, size }. */
function readPush(script) {
  const op = script[0];
  if (op === 0x00) return { opcode: op, data: new Uint8Array(0), size: 1 };
  if (op >= 0x01 && op <= 0x4b) return { opcode: op, data: script.subarray(1, 1 + op), size: 1 + op };
  if (op === 0x4c) { const n = script[1]; return { opcode: op, data: script.subarray(2, 2 + n), size: 2 + n }; }
  if (op === 0x4d) { const n = script[1] | (script[2] << 8); return { opcode: op, data: script.subarray(3, 3 + n), size: 3 + n }; }
  if (op === 0x4f) return { opcode: op, data: Uint8Array.of(0x81), size: 1 };
  if (op >= 0x51 && op <= 0x60) return { opcode: op, data: Uint8Array.of(op - 0x50), size: 1 };
  throw new Error(`not a push: ${op}`);
}

/** kaspa-txscript 0.15 check_minimal_data_push, line for line. */
function legacyMinimalOk({ opcode, data }) {
  const n = data.length;
  if (n === 0) return opcode === 0x00;
  if (n === 1 && data[0] >= 1 && data[0] <= 16) return opcode === 0x51 + data[0] - 1;
  if (n === 1 && data[0] === 0x81) return opcode === 0x4f;
  if (n <= 75) return opcode === n;
  if (n <= 255) return opcode === 0x4c;
  if (n <= 65535) return opcode === 0x4d;
  return opcode === 0x4e;
}

/** kaspa-txscript 2.1.0: no minimal check, only the element size. */
function toccataOk({ data }) {
  return data.length <= MAX_SCRIPT_ELEMENT_SIZE_TOCCATA;
}

const fill = (n) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 0xff);

describe('push encoding against rusty-kaspa', () => {
  const sizes = [0, 2, 3, 74, 75, 76, 77, 254, 255, 256, 257, 519, 520, 521, 1000, 65535];
  for (const [name, fn] of [['claimCall pushBytes', pushBytes], ['covenantRedeemer pushData', pushData]]) {
    it(`${name} uses the shortest length form for every size`, () => {
      for (const n of sizes) {
        const data = fill(n);
        const push = readPush(fn(data));
        expect(hex(push.data)).toBe(hex(data));
        expect(push.size).toBe(fn(data).length);
        expect(legacyMinimalOk(push)).toBe(true);
        expect(toccataOk(push)).toBe(true);
      }
    });
  }

  it('heads at the size edges', () => {
    expect(hex(pushBytes(fill(0)))).toBe('00');
    expect(hex(pushBytes(fill(75))).slice(0, 2)).toBe('4b');
    expect(hex(pushBytes(fill(76))).slice(0, 4)).toBe('4c4c');
    expect(hex(pushBytes(fill(255))).slice(0, 4)).toBe('4cff');
    expect(hex(pushBytes(fill(256))).slice(0, 6)).toBe('4d0001');
    expect(hex(pushBytes(fill(520))).slice(0, 6)).toBe('4d0802');
    expect(() => pushBytes(fill(65536))).toThrow('A push is at most 65535 bytes.');
  });

  it('one byte values: explicit OP_DATA_1, valid under Toccata, legacy rule only differs for 1..16 and 0x81', () => {
    for (let v = 0; v < 256; v += 1) {
      const push = readPush(pushBytes(Uint8Array.of(v)));
      expect(push.opcode).toBe(0x01);
      expect(push.data[0]).toBe(v);
      expect(toccataOk(push)).toBe(true);
      const smallInt = (v >= 1 && v <= 16) || v === 0x81;
      expect(legacyMinimalOk(push)).toBe(!smallInt);
    }
    // The legacy minimal forms push the same one byte item, so both rules agree on the value.
    for (let v = 1; v <= 16; v += 1) {
      const p = readPush(Uint8Array.of(0x50 + v));
      expect(Array.from(p.data)).toEqual([v]);
      expect(legacyMinimalOk(p)).toBe(true);
    }
    expect(legacyMinimalOk(readPush(Uint8Array.of(0x4f)))).toBe(true);
    // 0x00 is a one byte item: OP_0 pushes an empty item instead, so OP_DATA_1 00 is right.
    expect(readPush(Uint8Array.of(0x00)).data.length).toBe(0);
    expect(legacyMinimalOk(readPush(Uint8Array.of(0x01, 0x00)))).toBe(true);
  });
});

describe('byte arguments and byte state', () => {
  const entry = { name: 'go', dispatch_tag: 'f25b0b45', params: [{ name: 'b', type: { kind: 'byte' } }] };
  it('encodes a byte argument as one explicit push before the dispatch tag', () => {
    expect(hex(encodeWitness(entry, { b: '05' }).witness)).toBe('0105' + '04f25b0b45');
    expect(hex(encodeWitness(entry, { b: '00' }).witness)).toBe('0100' + '04f25b0b45');
    expect(hex(encodeWitness(entry, { b: '81' }).witness)).toBe('0181' + '04f25b0b45');
    expect(hex(encodeWitness(entry, { b: '0xFF' }).witness)).toBe('01ff' + '04f25b0b45');
    expect(hex(encodeWitness(entry, { b: '10' }).witness)).toBe('0110' + '04f25b0b45');
  });
  it('refuses a byte argument that is not exactly one byte', () => {
    for (const b of ['', '0506', 'zz', '5']) expect(() => encodeWitness(entry, { b })).toThrow('b must be 1 byte of hex.');
  });
  it('checks fixed_bytes length from the compiler type', () => {
    const e = { name: 'go', dispatch_tag: 'f25b0b45', params: [{ name: 'h', type: { kind: 'fixed_bytes', len: 4 } }] };
    expect(hex(encodeWitness(e, { h: '01020304' }).witness)).toBe('0401020304' + '04f25b0b45');
    expect(() => encodeWitness(e, { h: '0102' })).toThrow('h must be 4 bytes of hex.');
  });
  it('writes byte state fields as one explicit push, like silverc', () => {
    expect(hex(encodeState([{ name: 'mark', type: 'byte' }], { mark: '05' }))).toBe('0105');
    expect(() => encodeState([{ name: 'mark', type: 'byte' }], { mark: '0506' })).toThrow('mark must be 1 byte of hex.');
    expect(hex(encodeState([{ name: 'tag', type: 'fixed_bytes(2)' }], { tag: 'abcd' }))).toBe('02abcd');
    expect(() => encodeState([{ name: 'tag', type: 'fixed_bytes(2)' }], { tag: 'ab' })).toThrow('tag must be 2 bytes of hex.');
  });
  it('gives a byte parameter a one byte hex control', () => {
    expect(argControl({ name: 'b', type: 'byte' })).toEqual({ control: 'hex', bytes: 1 });
  });
});
