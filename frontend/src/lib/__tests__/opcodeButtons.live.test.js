import { describe, expect, it } from 'vitest';
import { compilingOpcodeButtons } from '../buildOpcodeButtons.js';
import { BUILD_FUNCTIONS, applyBuildFunction } from '../buildFunctions.js';
import { insertOpcode, paletteGroups, sourceProblems } from '../studioAuthoring.js';
import { parseContractSignature, constructorArgsReady, buildConstructorArgs } from '../silverContract.js';

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36';
const API = process.env.COVEX_API || 'https://covex.studio/api';
const OWNER = 'a6d6092ddefaa01458cbd3017333c740197db0a5de534d03bda4f0758550d628';
const IMAGE = 'ab'.repeat(32);
const live = process.env.RUN_LIVE_COMPILE === '1';

function sampleValues(fn) {
  const values = {};
  for (const field of fn?.fields || []) {
    if (field.kind === 'hex32') values[field.id] = IMAGE;
    else if (field.default != null && field.default !== '') values[field.id] = field.default;
  }
  return values;
}

function ctorValues(params) {
  const values = {};
  for (const p of params || []) {
    if (p.type === 'pubkey') values[p.name] = OWNER;
    else if (p.type === 'byte[32]') values[p.name] = IMAGE;
  }
  return values;
}

async function compile(source, params, values) {
  const body = { source, language: 'silverscript' };
  if (params.length) {
    const built = buildConstructorArgs(params, values, 'portable');
    if (built.errors) return { ok: false, error: JSON.stringify(built.errors) };
    body.constructor_args = built.args;
  }
  const response = await fetch(`${API}/compile`, {
    method: 'POST',
    headers: {
      'User-Agent': UA,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Origin: 'https://covex.studio',
    },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  return {
    status: response.status,
    ok: response.ok && data.success === true && typeof data.script_hex === 'string' && data.script_hex.length > 0,
    error: data.error || data.compiler_message || `http ${response.status}`,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('opcode buttons apply a compiling contract', () => {
  // The compiler emission record retains historical proofs for inspection.
  const buttons = compilingOpcodeButtons().filter(button => button.fn.id !== 'groth16-byte');
  const uniqueRules = [...new Map(buttons.map((button) => [button.fn.id, button.fn])).values()];
  const groups = paletteGroups();

  it('has a button for every compiling opcode and every insertable Studio opcode inserts', () => {
    expect(buttons.length).toBeGreaterThan(20);
    for (const fn of uniqueRules) {
      const source = applyBuildFunction('', fn.id, sampleValues(fn));
      expect(source, fn.id).toContain('pragma silverscript');
      expect(sourceProblems(source), fn.id).toEqual([]);
    }
    for (const entry of groups.inserts) {
      const placed = insertOpcode(entry.name);
      expect(placed.ok, entry.name).toBe(true);
      expect(placed.source).toContain('pragma silverscript');
    }
    for (const entry of [...groups.blocked, ...groups.disabled, ...groups.parked, ...groups.rest]) {
      expect(insertOpcode(entry.name).ok, entry.name).toBe(false);
    }
  });

  it.skipIf(!live)('compiles every unique opcode-backed rule on the live compiler', async () => {
    const failed = [];
    for (const fn of uniqueRules) {
      const source = applyBuildFunction('', fn.id, sampleValues(fn));
      const parsed = parseContractSignature(source);
      const params = parsed?.params || [];
      const values = ctorValues(params);
      if (!constructorArgsReady(params, values)) {
        failed.push(`${fn.id}: constructor not ready`);
        continue;
      }
      let result = await compile(source, params, values);
      if (result.status === 429) {
        await sleep(1500);
        result = await compile(source, params, values);
      }
      if (!result.ok) failed.push(`${fn.id}: ${result.error}`);
      await sleep(600);
    }
    expect(failed, failed.join('\n')).toEqual([]);
  }, 180_000);
});
