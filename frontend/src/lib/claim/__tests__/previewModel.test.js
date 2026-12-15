import { describe, expect, it } from 'vitest';
import { detailLines, previewModel } from '../previewModel.js';
import vault from './fixtures/compile-vault.json';
import counter from './fixtures/compile-counter.json';
import { readFileSync } from 'node:fs';

const src = (n) => { try { return readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'); } catch { return ''; } };

const COUNTER = `pragma silverscript ^0.1.0;
contract Counter(int init_count, byte[32] init_owner) {
    int count = init_count;
    byte[32] owner = init_owner;
    entry bump(sig s, int step) {
        require(checkSig(s, pubkey(owner)));
        require(step >= 1 && step <= 10);
        validateOutputState(0, State { count: count + step, owner: owner });
    }
}`;

describe('previewModel', () => {
  it('gives the details and a site model from the source alone', () => {
    const m = previewModel({ source: COUNTER, result: { ...counter, constructor_args: null } });
    expect(m.ok).toBe(true);
    expect(m.name).toBe('Counter');
    expect(m.model.actions.map((a) => a.name)).toContain('bump');
    expect(m.lines.length).toBeGreaterThan(0);
    expect(m.lines.join(' ')).not.toMatch(/[\u2013\u2014]|template/i);
  });
  it('lists the constructor values still missing and reads given ones as readouts', () => {
    const none = previewModel({ source: COUNTER, result: { ...counter, constructor_args: null } });
    expect(none.missingValues.length).toBe(2);
    const some = previewModel({ source: COUNTER, result: { ...counter, constructor_args: [{ kind: 'int', value: 5, data: 5 }, { kind: 'bytes', value: Array(32).fill(1) }] } });
    expect(some.missingValues).toEqual([]);
    // The value shown is the one inside the compiled script, which wins over what was typed.
    expect(some.model.readouts.find((r) => r.name === 'count')?.value).toBe('0');
  });
  it('refuses text that is not a contract without throwing', () => {
    expect(previewModel({ source: 'not a contract', result: vault })).toMatchObject({ ok: false });
    expect(previewModel({ source: '', result: vault }).ok).toBe(false);
    expect(detailLines(null)).toEqual([]);
    expect(src('nope.sil')).toBe('');
  });
});
