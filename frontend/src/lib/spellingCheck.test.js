import { describe, expect, it } from 'vitest';
import { spellingAnswer, spellingCompileBodies, spellingIdle, spellingReading } from './spellingCheck.js';

describe('spelling check', () => {
  it('asks the pinned compiler and does not add a chip', () => {
    const bodies = spellingCompileBodies();
    expect(bodies.map((body) => body.name)).toEqual(['abs', 'min', 'max', 'nop']);
    for (const body of bodies) {
      const posted = { source: body.source, constructor_args: body.constructor_args };
      expect(posted.constructor_args).toEqual([]);
      expect(posted.source).toContain('pragma silverscript ^0.1.0;');
      expect(posted.source).toContain(`${body.name}(`);
      expect(posted).not.toHaveProperty('node_url');
      expect(JSON.stringify(posted)).not.toContain('covenant-submit');
    }
    const refused = spellingReading(bodies.map((body) => spellingAnswer(body.name, {
      success: false,
      compiler_message: `compile error: unsupported feature: function '${body.name}' not found`,
    })));
    expect(refused.checked).toBe(true);
    expect(refused.addedChip).toBe(false);
    expect(refused.fundable).toBe(false);
    expect(refused.submitted).toBe(false);
    expect(refused.broadcast).toBe(false);
    expect(refused.answers.map((row) => row.compiles)).toEqual([false, false, false, false]);
    expect(refused.answers.map((row) => row.opcode)).toEqual(['OpAbs', 'OpMin', 'OpMax', 'OpNop']);
    expect(refused.answers.every((row) => row.onChipList === false)).toBe(true);
    expect(refused.answers[0].message).toContain("function 'abs' not found");
    expect(refused.answers[3].message).toContain("function 'nop' not found");
    expect(refused.reason).toContain('stay off the chip list');
    expect(refused.reason).toContain('does not add them as chips');
    expect(refused.reason).toContain('does not fund');
    const compiled = spellingReading([
      spellingAnswer('abs', { success: true, script_hex: '51', exec_verified: false }),
    ]);
    expect(compiled.answers[0].compiles).toBe(true);
    expect(compiled.answers[0].addedChip).toBe(false);
    expect(compiled.addedChip).toBe(false);
    expect(compiled.fundable).toBe(false);
    expect(compiled.reason).toContain('does not add a chip');
    const verified = spellingAnswer('abs', { success: true, script_hex: '51', exec_verified: true });
    expect(verified.compiles).toBe(false);
    expect(verified.addedChip).toBe(false);
    const idle = spellingIdle();
    expect(idle.checked).toBe(false);
    expect(idle.addedChip).toBe(false);
    expect(idle.fundable).toBe(false);
    expect(idle.reason).toContain('does not fund');
    expect(JSON.stringify(refused)).not.toContain('covenant-submit');
    expect(JSON.stringify(refused)).not.toContain('node_url');
  });
});
