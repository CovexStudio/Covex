import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BUILD_FUNCTIONS, applyBuildFunction, paletteRuleInput } from '../buildFunctions.js';
import { SILVERC_FORBIDDEN_SURFACES, SILVERC_REFUSED } from '../silvercPolicy.js';
import FIXTURE from '../buildPaletteOpcodes.json';
import ATLAS from '../../generated/covenant-atlas.json';

const SANDBOX = readFileSync(new URL('../../pages/Sandbox.jsx', import.meta.url), 'utf8');

function rowFor(name) {
  return (ATLAS.opcodes?.table || []).find(
    (row) => row.name === name || row.covenant_era_overlay?.name === name,
  );
}

describe('build palette stays inside silverc and the atlas', () => {
  it('names the four constructs production silverc cannot emit', () => {
    expect(SILVERC_REFUSED.map((item) => item.id)).toEqual([
      'byte-concat',
      'check-data-sig',
      'locking-script-compare',
      'zk-precompile',
    ]);
    expect(SANDBOX).toContain('SILVERC_REFUSED');
    expect(SANDBOX).toContain('{listed.length} rules compile through silverc on Covex.');
    expect(SANDBOX).not.toContain('{BUILD_FUNCTIONS.length} rules.');
    expect(SANDBOX).toContain('Multiply and divide are rules on this page.');
    expect(SANDBOX).not.toContain('does not offer those as a rule yet');
    for (const item of SILVERC_REFUSED) {
      expect(BUILD_FUNCTIONS.some((fn) => fn.id === item.id)).toBe(false);
      expect(item.sentence).not.toContain('will not execute');
      expect(item.sentence).not.toContain('Kaspa refuses');
      expect(item.sentence).not.toContain('Kaspa will not');
    }
  });

  it('keeps refused surfaces out of every silverc rule', () => {
    for (const fn of BUILD_FUNCTIONS) {
      if (fn.id === 'ticket-draw') continue;
      const src = applyBuildFunction('', fn.id);
      for (const surface of SILVERC_FORBIDDEN_SURFACES) {
        expect(src.includes(surface), `${fn.id} contains ${surface}`).toBe(false);
      }
    }
  });

  it('matches the production compile and the executable atlas rows', () => {
    expect(FIXTURE.compiler_sha256_prefix).toBe('1548bbdd442ae3bc');
    const ids = BUILD_FUNCTIONS.map((fn) => fn.id).filter((id) => id !== 'ticket-draw');
    expect(Object.keys(FIXTURE.rules).sort()).toEqual([...ids].sort());
    for (const id of ids) {
      const fn = BUILD_FUNCTIONS.find((item) => item.id === id);
      const src = applyBuildFunction('', id, paletteRuleInput(fn));
      const hash = createHash('sha256').update(src).digest('hex');
      expect(hash, id).toBe(FIXTURE.rules[id].source_sha256);
      const names = FIXTURE.rules[id].opcodes;
      expect(names.length).toBeGreaterThan(0);
      if (id === 'append-one') expect(names).toContain('OpCat');
      if (id === 'output-script') expect(names).toContain('OpTxOutputSpk');
      if (id === 'input-script') expect(names).toContain('OpTxInputSpk');
      if (id === 'groth16-byte') expect(names).toContain('OpZkPrecompile');
      else expect(names).not.toContain('OpZkPrecompile');
      for (const name of names) {
        const row = rowFor(name);
        expect(row, `${id} ${name}`).toBeTruthy();
        expect(row.engine_executable, `${id} ${name}`).toBe(true);
        if (row.covenant_era_overlay?.name === name) {
          expect(row.covenant_era_overlay.mainnet_live, `${id} ${name}`).toBe(true);
        }
      }
    }
  });
});
