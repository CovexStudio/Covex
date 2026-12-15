import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { R0_SUCCINCT_CLOSED, compileSilverDocument, compilerTransportError, usesR0Succinct } from '../compileClient.js';

const TEMPLATE = 'contract K() {\n  #[covenant(binding = cov)]\n  function transfer() {}\n}';

describe('compileSilverDocument', () => {
  it('drops the lock on a covenant template and keeps it on a P2SH', async () => {
    const template = await compileSilverDocument({
      source: TEMPLATE,
      post: async () => ({
        data: {
          success: true,
          exec_verified: true,
          script_hex: '51',
          language: 'silverscript',
          p2sh_script_hex: 'aa20' + 'ab'.repeat(32) + '87',
          address: 'kaspa:qqtemplatedoesnotlock',
          lock_script_hex: 'aa2087',
        },
      }),
    });
    expect(template.ok).toBe(true);
    expect(template.result.covenant_template).toBe(true);
    expect(template.result.exec_verified).toBe(false);
    expect(template.result.script_hex).toBe('51');
    expect(template.result.p2sh_script_hex).toBe(null);
    expect(template.result.address).toBe(null);
    expect(template.result.lock_script_hex).toBe(null);

    const p2sh = await compileSilverDocument({
      source: 'contract Quiet() { entry spend() {} }',
      post: async () => ({
        data: {
          success: true,
          script_hex: '51',
          language: 'silverscript',
          p2sh_script_hex: 'aa20' + 'cd'.repeat(32) + '87',
          address: 'kaspa:qqrealp2sh',
        },
      }),
    });
    expect(p2sh.result.covenant_template).toBeUndefined();
    expect(p2sh.result.p2sh_script_hex.startsWith('aa20')).toBe(true);
    expect(p2sh.result.address).toBe('kaspa:qqrealp2sh');
  });

  it('forces a successful compiler body to stay unchecked', async () => {
    const calls = [];
    const out = await compileSilverDocument({
      source: 'contract Quiet() { entry spend() {} }',
      post: async (constructorArgs) => {
        calls.push(constructorArgs);
        return {
          data: {
            success: true,
            exec_verified: true,
            verification: 'exec-verified',
            preflight: 'on',
            script_hex: '51',
            language: 'silverscript',
          },
        };
      },
    });
    expect(calls).toEqual([null]);
    expect(out.ok).toBe(true);
    expect(out.result.exec_verified).toBe(false);
    expect(out.result.verification).toBe('unchecked');
    expect(out.result.script_hex).toBe('51');
  });

  it('does not post when the constructor value is missing', async () => {
    let posted = false;
    const out = await compileSilverDocument({
      source: 'contract Owned(pubkey owner) { entry spend(sig s) {} }',
      params: [{ type: 'pubkey', name: 'owner' }],
      values: {},
      post: async () => {
        posted = true;
        return { data: { success: true, script_hex: '51' } };
      },
    });
    expect(posted).toBe(false);
    expect(out.ok).toBe(false);
    expect(out.fieldErrors.owner).toBeTruthy();
    expect(out.result).toBe(null);
  });

  it('retries a dialect rejection and reports an unreachable compiler', async () => {
    const calls = [];
    const retried = await compileSilverDocument({
      source: 'contract Owned(pubkey owner) { entry spend(sig s) {} }',
      params: [{ type: 'int', name: 'n' }],
      values: { n: '3' },
      post: async (constructorArgs) => {
        calls.push(constructorArgs);
        if (calls.length === 1) {
          return { data: { success: false, compiler_message: 'unknown variant `bytes`, expected one of `int`, `bool`' } };
        }
        return { data: { success: true, script_hex: 'aa', exec_verified: true } };
      },
    });
    expect(calls).toHaveLength(2);
    expect(retried.ok).toBe(true);
    expect(retried.result.exec_verified).toBe(false);

    const down = await compileSilverDocument({
      source: 'contract Quiet() { entry spend() {} }',
      post: async () => ({ unreachable: 502 }),
    });
    expect(down.ok).toBe(false);
    expect(down.error).toContain('HTTP 502');
    expect(down.result).toBe(null);
  });

  it('names a 429 as a rate limit, including when the body looks like a compile error', async () => {
    expect(compilerTransportError(429)).toMatch(/rate limiting/);
    expect(compilerTransportError(429)).toMatch(/not a problem in the source/);

    const limited = await compileSilverDocument({
      source: 'contract Quiet() { entry spend() {} }',
      post: async () => ({
        status: 429,
        data: { success: false, compiler_message: 'parse error at line 1', error: 'compile failed' },
      }),
    });
    expect(limited.ok).toBe(false);
    expect(limited.error).toMatch(/rate limiting/);
    expect(limited.error).not.toMatch(/parse error/);
    expect(limited.diagnostic).toBeUndefined();
  });
});

describe('RISC Zero Succinct advisory', () => {
  const SUCCINCT = 'pragma silverscript ^0.1.0;\ncontract R(byte[32] imageId, byte[32] controlId) {\n  entry verify(byte[32] claim, byte[4] ci, byte[] cd, byte[] seal, byte[32] journal) {\n    r0.succinct.verify(claim, ci, cd, seal, journal, imageId, controlId);\n  }\n}\n';
  const G16 = 'pragma silverscript ^0.1.0;\ncontract R(byte[32] imageId) {\n  entry verify(byte[32] journalHash, byte[] proof) {\n    r0.g16.verify(journalHash, proof, imageId);\n  }\n}\n';

  it('refuses r0.succinct before any compile request', async () => {
    let posted = 0;
    const out = await compileSilverDocument({ source: SUCCINCT, post: async () => { posted += 1; return { data: { success: true, script_hex: '51' } }; } });
    expect(out.ok).toBe(false);
    expect(out.error).toBe(R0_SUCCINCT_CLOSED);
    expect(posted).toBe(0);
    expect(usesR0Succinct(SUCCINCT.replace('r0.succinct.verify', 'r0 . succinct . poseidon2 . verify'))).toBe(true);
    expect(R0_SUCCINCT_CLOSED).toContain('GHSA-g6qg-9j8p-7j87');
    expect(R0_SUCCINCT_CLOSED).not.toMatch(/[\u2013\u2014]/);
  });

  it('still compiles r0.g16.verify and ignores the name inside a comment', async () => {
    expect(usesR0Succinct(G16)).toBe(false);
    expect(usesR0Succinct(`// r0.succinct.verify(a) is closed\n${G16}`)).toBe(false);
    const out = await compileSilverDocument({ source: G16, post: async () => ({ data: { success: true, script_hex: '51', language: 'silverscript' } }) });
    expect(out.ok).toBe(true);
  });
});

describe('Build compile path', () => {
  it('refuses r0.succinct in the Build editor too', () => {
    const src = readFileSync(new URL('../../components/SilverTerminal.jsx', import.meta.url), 'utf8');
    expect(src).toContain('if (usesR0Succinct(code)) {');
    expect(src).toContain('error: R0_SUCCINCT_CLOSED');
  });
});
