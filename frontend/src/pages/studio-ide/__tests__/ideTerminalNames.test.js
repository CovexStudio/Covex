
import { describe, it, expect } from 'vitest';
import { isCommand, rememberJsNames } from '../ideTerminal.js';

describe('new with a name the terminal declared (pass 7)', () => {
  it('reads new x.map as the file command until x is a JavaScript name', () => {
    const names = new Set();
    expect(isCommand('new x.map', names)).toBe(true);
    rememberJsNames('const x = { map: function () { this.ok = 1; } }', names);
    expect(names.has('x')).toBe(true);
    expect(isCommand('new x.map', names)).toBe(false);
    expect(isCommand('new app.tsx', names)).toBe(true);
    expect(isCommand('new pages/x.map', names)).toBe(true);
  });
  it('remembers plain assignments and function names, not comparisons', () => {
    const names = rememberJsNames('y = 2; function f() {} if (z == 1) {}', new Set());
    expect([...names].sort()).toEqual(['f', 'y']);
  });
});

