import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The opcode table is seven columns. On a phone, class, engine executes,
// can drive a button, and the overlay sat past the right edge.
const SRC = readFileSync(fileURLToPath(new URL('../Atlas.jsx', import.meta.url)), 'utf8');

describe('opcode rows', () => {
  it('stacks every field on a phone and keeps the table from md up', () => {
    const start = SRC.indexOf('aria-label="Opcode bytes"');
    const end = SRC.indexOf('Every byte the disassembler classifies');
    const block = SRC.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(block).toContain('md:hidden');
    expect(block).toContain('engine executes');
    expect(block).toContain('can drive a button');
    expect(block).toContain('covenant-era overlay');
    expect(block).toContain('break-words');
    expect(block).toContain('md:block');
    expect(block).not.toContain('truncate');
  });
});
