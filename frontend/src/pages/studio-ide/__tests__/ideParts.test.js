import { describe, it, expect } from 'vitest';
import FX from '../../../lib/platform/__tests__/covenantKit.fixtures.json';
import { contractOf } from '../../../lib/platform/covenantKit.js';
import { newPart, readParts, partsJson, partHtml, partsJs } from '../ideParts.js';

const contract = contractOf(FX[Object.keys(FX)[0]].compile);

describe('ideParts', () => {
  it('round trips the parts file', () => {
    const a = newPart('value', contract, []);
    const b = newPart('value', contract, [a]);
    expect(a.id).not.toBe(b.id);
    const back = readParts(partsJson([a, b]));
    expect(back.ok).toBe(true);
    expect(back.parts.map((p) => p.id)).toEqual([a.id, b.id]);
    expect(readParts('{').ok).toBe(false);
    expect(readParts('').parts).toEqual([]);
  });
  it('writes HTML and JS with no comments', () => {
    const parts = ['value', 'state', 'locked', 'action', 'when'].map((k, i, arr) => newPart(k, contract, []));
    const js = partsJs(parts);
    expect(js).not.toMatch(/^\s*\/\/|\/\*/m);
    expect(js).toContain("from './covex-kit.js'");
    expect(() => new Function(js.replace(/^import[^\n]*\n/, ''))).not.toThrow();
    for (const p of parts) expect(partHtml(p, contract)).toContain('data-part="' + p.id + '"');
  });
});
