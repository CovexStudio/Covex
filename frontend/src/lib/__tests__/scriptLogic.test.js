import { describe, expect, it } from 'vitest';
import { resolveKaspaScript } from '../opcodeScript.js';
import { SCRIPT_LOGIC, appendScriptLogic } from '../scriptLogic.js';

describe('Kaspa script logic', () => {
  it('resolves every pattern to redeem bytes', () => {
    expect(SCRIPT_LOGIC.length).toBeGreaterThanOrEqual(10);
    const ids = new Set();
    for (const pattern of SCRIPT_LOGIC) {
      expect(ids.has(pattern.id), pattern.id).toBe(false);
      ids.add(pattern.id);
      const resolved = resolveKaspaScript(pattern.source);
      expect(resolved.ok, pattern.id).toBe(true);
      expect(resolved.hex.length % 2).toBe(0);
      expect(resolved.hex.length).toBeGreaterThan(0);
    }
  });

  it('keeps a lone even-hex 17 as byte 0x17 when a pattern is added', () => {
    const next = appendScriptLogic('17', 'OP_DROP');
    expect(next.startsWith('17')).toBe(true);
    expect(next).not.toContain('0111');
    expect(resolveKaspaScript(next).ok).toBe(true);
  });

  it('replaces a SilverScript buffer and stacks names onto a script', () => {
    expect(appendScriptLogic('', 'OP_TRUE')).toBe('OP_TRUE');
    expect(appendScriptLogic('pragma silverscript ^0.1.0;\ncontract V() {}', 'OP_TRUE')).toBe('OP_TRUE');
    expect(appendScriptLogic('OP_TRUE\n', 'OP_VERIFY')).toBe('OP_TRUE\nOP_VERIFY');
  });
});
