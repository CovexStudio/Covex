import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { opcodeLibrary } from './opcodeChoices.js';
import { opcodeLesson, witnessText } from './opcodeLessons.js';
import { disassemble } from './scriptBench.js';
import { walkOpcodes } from './kaspaScript.js';
import data from './opcodeLessonsData.js';
import silver from './opcodeFixtureIndex.js';
import probes from './opcodeProbeIndex.js';

const matrix = opcodeLibrary.map(opcodeLesson);
describe('Opcode authoring lessons', () => {
  it('distinguishes passing instructions from payload and skipped byte values for all 256 pairs', () => {
    expect(matrix).toHaveLength(256);
    expect(createHash('sha256').update(JSON.stringify(probes)).digest('hex')).toBe(data.probeDigest);
    const counts = {};
    for (const [i, { raw, support }] of matrix.entries()) {
      expect(raw.title).toBeTruthy();
      expect(raw.error).toMatch(/^[A-Z][A-Za-z0-9]+$/);
      expect(raw.yes).not.toEqual(raw.no);
      expect(raw.yes).toBe(probes[i][1]);
      expect(raw.no).toBe(probes[i][2]);
      expect(raw.mode === 'data').toBe(['Disabled', 'Illegal'].includes(support.gate));
      expect(raw.mode === 'skip').toBe(['Trap', 'Unassigned'].includes(support.gate) || [0xa6, 0xad, 0xd4, 0xd7, 0xd8].includes(i));
      expect(raw.mode === 'covenant').toBe(support.mode === 'covenant context');
      expect(walkOpcodes(raw.yes).includes(i)).toBe(raw.mode !== 'data');
      counts[raw.mode] = (counts[raw.mode] || 0) + 1;
    }
    expect(counts).toEqual({ execute: 95, push: 78, literal: 18, covenant: 9, data: 8, skip: 48 });
  });

  it('matches exact instruction offsets in the independently disassembled compiled contracts', () => {
    expect(data.vm).toBe('2.0.1');
    expect(data.silverc).toBe(silver.silverc);
    expect(data.examples).toHaveLength(167);
    expect(data.examples.filter(example => example.binding)).toHaveLength(7);
    expect(matrix.filter(lesson => lesson.silver)).toHaveLength(177);
    for (const example of data.examples) {
      const ops = disassemble(example.redeem);
      expect(example.yes.at(-1)).toMatch(/^[a-f0-9]{8}$/);
      expect(example.no.at(-1)).toBe(example.yes.at(-1));
      expect(example.yes).not.toEqual(example.no);
      expect(example.error).toMatch(/^[A-Z][A-Za-z0-9]+$/);
      for (const [code, offset] of Object.entries(example.anchors)) {
        const byte = Number(code);
        expect(ops.find(item => item.offset === offset)?.byte).toBe(byte);
        const lesson = matrix[byte];
        if (example.actor) expect(lesson.argent.some(actor => actor.id === example.actor)).toBe(true);
        else expect(lesson.silver.id).toBe(example.id);
        expect(['skip', 'data']).not.toContain(lesson.raw.mode);
        if (example.actor) {
          if (lesson.raw.mode === 'covenant') expect(byte).toBe(0xcb); // hold() checks for zero authorizations in v0.
        } else expect(lesson.raw.mode === 'covenant').toBe(Boolean(example.binding));
      }
    }
  });

  it('distinguishes dispatch tags, pushed data and empty witness items', () => {
    for (let n = 1; n <= 77; n++) {
      const { silver: item } = matrix[n];
      const width = n === 77 ? 256 : n;
      expect(item.id).toBe('Width' + width);
      const prefix = n === 77 ? '4d0001' : n === 76 ? '4c4c' : n.toString(16).padStart(2, '0');
      expect(item.redeem.slice(item.anchors[n] * 2)).toMatch(new RegExp('^' + prefix + 'ab'.repeat(width)));
    }
    expect(witnessText(matrix[0].silver.yes)).toMatch(/^-\n[0-9a-f]{8}$/);
    expect(witnessText(['', '00', '01'])).toBe('-\n00\n01');
    expect(matrix[0x4e].silver).toBeUndefined();
  });

  it('distinguishes real actor lowering from skipped branches', () => {
    expect(data.argent).toBe('39c4b06e7fd8b9bf24fa9238779836332006a4f8dba3b55e87a6f6b6095af1ad');
    const seen = new Set();
    for (const [i, { argent }] of matrix.entries()) {
      for (const entry of argent) {
        expect(entry.original).toContain('actor ' + entry.actor);
        expect(entry.source).toContain('entry hold(');
        expect(entry.yes).toEqual(['c5350aa3']);
        expect(entry.no).toEqual(['01', 'c5350aa3']);
        expect(opcodeLibrary[i].fixtures.argent).toContain(entry.actor);
        seen.add(entry.actor);
      }
    }
    expect([...seen].sort()).toEqual(['Account', 'Counter', 'Target']);
    expect(opcodeLibrary[0x93].fixtures.argent).toContain('Counter');
    expect(matrix[0x93].argent).toHaveLength(0);
  });

  it('keeps proofs, signed messages and selected blocks outside successful execution claims', () => {
    for (const i of [0xa6, 0xab, 0xac, 0xd4, 0xd7, 0xd8]) {
      const { emitted, silver, argent } = matrix[i];
      expect(silver).toBeUndefined();
      expect(argent).toHaveLength(0);
      expect(emitted.yes).toBeUndefined();
      expect(disassemble(emitted.redeem).find(row => row.offset === emitted.offset)?.byte).toBe(i);
    }
    expect(matrix[0xa6].emitted.source).toContain('g16.verify');
    expect(matrix[0xa6].raw.note).toMatch(/No proof/);
    for (const i of [0xab, 0xac, 0xa9, 0xae, 0xaf]) expect(matrix[i].raw.note).toContain('No signature');
    expect(matrix[0x8b].alternative.uses).toContain('OpAdd');
    expect(matrix[0x8b].silver).toBeUndefined();
    expect(matrix[0xd6].alternative.uses).toContain('OpAuthOutputCount');
  });
});
