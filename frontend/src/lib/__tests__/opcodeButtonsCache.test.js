// CS-17: opcode grouping is indexed once. It used to rebuild the whole button list for every
// opcode of a compiled script, on every render, and froze Build for tens of seconds.
import { describe, it, expect } from 'vitest';
import { compilingOpcodeButtons, opcodeGroupId, opcodeGroupLabel, opcodeIsEngineExecutable } from '../buildOpcodeButtons.js';

describe('opcode buttons cache', () => {
  it('returns the same buttons each time, in a fresh array', () => {
    const a = compilingOpcodeButtons();
    const b = compilingOpcodeButtons();
    expect(a).not.toBe(b);
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(0);
    a.length = 0;
    expect(compilingOpcodeButtons().length).toBe(b.length);
  });

  it('group ids match a direct search of the button list', () => {
    const buttons = compilingOpcodeButtons();
    for (const button of buttons) {
      expect(opcodeGroupId(button.name)).toBe(buttons.find((x) => x.name === button.name)?.fn.group || '');
      expect(opcodeIsEngineExecutable(button.name)).toBe(true);
    }
    expect(opcodeGroupId('NoSuchOpcode')).toBe('');
    expect(opcodeGroupLabel('NoSuchOpcode')).toBe('In this script');
  });

  it('labels thousands of opcodes quickly', () => {
    const names = compilingOpcodeButtons().map((b) => b.name);
    const t0 = Date.now();
    for (let i = 0; i < 20000; i++) opcodeGroupLabel(names[i % names.length]);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});
