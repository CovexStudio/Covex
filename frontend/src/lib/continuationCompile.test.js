import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { applyBuildFunction } from './buildFunctions.js';
import { compileContinuation, DRAW_SOURCE } from './continuationCompile.js';
import { openPool, poolAddress } from './pool10k.js';

const TERMINAL = readFileSync(fileURLToPath(new URL('../components/SilverTerminal.jsx', import.meta.url)), 'utf8');
const SANDBOX = readFileSync(fileURLToPath(new URL('../pages/Sandbox.jsx', import.meta.url)), 'utf8');

describe('the 1,000 ticket draw compiles in Studio', () => {
  it('the Build rule inserts the continuation source', () => {
    expect(applyBuildFunction('contract Other() {\n    entry spend() {\n    }\n}\n', 'ticket-draw')).toBe(DRAW_SOURCE);
    expect(SANDBOX).toContain("fn.id !== 'ticket-draw'");
    expect(SANDBOX).toContain('data-build-rule={fn.id}');
    expect(SANDBOX).not.toContain('Write the draw into the editor');
    expect(SANDBOX).not.toContain('Compile uses the continuation bytes');
  });

  it('compiles to the live draw address', () => {
    const compiled = compileContinuation(DRAW_SOURCE);
    expect(compiled.language).toBe('continuation');
    expect(compiled.address).toBe(poolAddress(openPool()));
    expect(compiled.p2sh_script_hex.startsWith('aa20')).toBe(true);
    expect(compiled.p2sh_script_hex.endsWith('87')).toBe(true);
    expect(compiled.bytecode_len).toBeGreaterThan(100);
    expect(compiled.script_hex).toHaveLength(compiled.bytecode_len * 2);
  });

  it('leaves an ordinary contract for silverc', () => {
    expect(compileContinuation('pragma silverscript ^0.1.0;\ncontract Signed() { entry spend() {} }\n')).toBe(null);
  });

  // Owner t42u: no pre-made pages. The continuation result is described in
  // general terms and links nowhere.
  it('describes the continuation result without naming a product page', () => {
    expect(TERMINAL).toContain('data-continuation-engine="accepted"');
    expect(TERMINAL).toContain("data-compile-compiler={lane === 'script' ? 'script' : isContinuationSource(code) ? 'continuation' : 'silverc'}");
    expect(TERMINAL).toContain('These bytes come from the continuation compiler.');
    expect(TERMINAL).not.toContain('href="/raffle"');
    expect(TERMINAL).not.toContain('ticket draw');
    expect(TERMINAL).not.toContain('9,800 KAS prize');
    expect(TERMINAL).not.toContain('silverc compiles this');
    expect(TERMINAL).not.toContain('put tickets in');
  });
});
