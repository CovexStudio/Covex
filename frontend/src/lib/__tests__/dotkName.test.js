import { describe, it, expect } from 'vitest';
import { classifyDotk, DOTK_BAD_LABEL, DOTK_BAD_PARENT, DOTK_NOT_A_NAME } from '../dotkName.js';

describe('.k search spelling', () => {
  it('accepts a name and a subname, and keeps .kas out', () => {
    expect(classifyDotk('kaspa.k')).toEqual({
      ok: true, kind: 'name', parent: 'kaspa', label: null, display: 'kaspa.k',
    });
    expect(classifyDotk('  Bob.Alice.K  ')).toEqual({
      ok: true, kind: 'subname', parent: 'alice', label: 'bob', display: 'bob.alice.k',
    });
    expect(classifyDotk('dev.team.alice.k').label).toBe('dev.team');
    expect(classifyDotk('alice.kas')).toBeNull();
    expect(classifyDotk('alice.KAS')).toBeNull();
    expect(classifyDotk('.k')).toBeNull();
    expect(classifyDotk('.kas')).toBeNull();
    expect(classifyDotk('kaspa:qr')).toBeNull();
  });

  it('refuses a spelling the name covenant would refuse', () => {
    expect(classifyDotk('alice.k.k').reason).toBe(DOTK_BAD_PARENT);
    expect(classifyDotk('-a.k').reason).toBe(DOTK_NOT_A_NAME);
    expect(classifyDotk('a-.k').reason).toBe(DOTK_NOT_A_NAME);
    expect(classifyDotk(`${'a'.repeat(33)}.k`).reason).toBe(DOTK_NOT_A_NAME);
    expect(classifyDotk(`${'b'.repeat(65)}.alice.k`).reason).toBe(DOTK_BAD_LABEL);
  });
});
