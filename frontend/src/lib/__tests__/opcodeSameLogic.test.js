import { describe, expect, it } from 'vitest';
import ATLAS from '../../generated/covenant-atlas.json';
import { compilingOpcodeButtons } from '../buildOpcodeButtons.js';
import { OPCODE_SAME_LOGIC, STACK_NOTE } from '../opcodeSameLogic.js';

function nameOf(row) {
  return row.covenant_era_overlay?.name || row.name;
}

describe('opcode same logic', () => {
  const chips = new Set(compilingOpcodeButtons().map((button) => button.name));
  const executable = (ATLAS.opcodes?.table || []).filter((row) => row.engine_executable === true).map(nameOf);

  it('covers only executable opcodes that have no Build rule', () => {
    for (const name of Object.keys(OPCODE_SAME_LOGIC)) {
      expect(executable, name).toContain(name);
      expect(chips.has(name), name).toBe(false);
    }
  });

  it('gives every row a source or a stack note, in plain copy', () => {
    for (const [name, row] of Object.entries(OPCODE_SAME_LOGIC)) {
      expect(['emits', 'same-logic', 'stack'], name).toContain(row.kind);
      if (row.kind === 'stack') {
        expect(row.source, name).toBeUndefined();
      } else {
        expect(row.source, name).toMatch(/^pragma silverscript \^0\.1\.0;\n\ncontract \w+\(/);
        expect(row.note.length, name).toBeGreaterThan(10);
      }
      if (row.kind === 'same-logic') expect(row.uses.length, name).toBeGreaterThan(0);
      const text = `${row.note || ''} ${row.source || ''}`;
      expect(text, name).not.toMatch(/[\u2013\u2014]/);
      expect(text.toLowerCase(), name).not.toContain('template');
      expect(text, name).not.toMatch(/Covex (built|builds|runs|generates|generated|decided)/);
    }
    expect(STACK_NOTE).not.toMatch(/[\u2013\u2014]/);
  });

  it('leaves no executable non-push opcode without a Build rule or a row here', () => {
    const fails = new Set(['OpReserved', 'OpVer', 'OpReserved1', 'OpReserved2']);
    const push = (name) => /^(OpData\d+|OpPushData[124]|Op\d+|OpFalse|OpTrue|Op1Negate)$/.test(name);
    const open = executable.filter((name) => !push(name) && !fails.has(name) && !chips.has(name) && !OPCODE_SAME_LOGIC[name]);
    expect(open).toEqual([]);
  });

  it('marks the covenant id bytes as compiled outside Build', () => {
    for (const name of ['OpInputCovenantId', 'OpOutputCovenantId', 'OpCovInputCount', 'OpCovInputIdx', 'OpCovOutputCount', 'OpCovOutputIdx']) {
      expect(OPCODE_SAME_LOGIC[name].kind).toBe('emits');
      expect(OPCODE_SAME_LOGIC[name].offBuild).toBe(true);
      expect(OPCODE_SAME_LOGIC[name].source).toContain(`${name}(`);
    }
    expect(OPCODE_SAME_LOGIC.OpOutputAuthorizingInput.kind).toBe('same-logic');
    expect(OPCODE_SAME_LOGIC.OpOutputAuthorizingInput.source).not.toContain('OpOutputAuthorizingInput(');
  });
});
