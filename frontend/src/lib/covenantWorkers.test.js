import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SIBLING_SOURCE } from './covenantCatalog.js';
import { splitContract } from './covenantWorkers.js';

function workerFile(name) {
  return readFileSync(new URL(`./workers/sibling-${name}.sil`, import.meta.url), 'utf8');
}

describe('sibling worker split', () => {
  it('writes each entry as the contract the engine compiled', () => {
    const split = splitContract(SIBLING_SOURCE);
    expect(split.ok).toBe(true);
    expect(split.workers.map((row) => row.name)).toEqual(['touch', 'alone']);
    expect(split.workers[0].source).toBe(workerFile('touch'));
    expect(split.workers[1].source).toBe(workerFile('alone'));
    expect(split.workers[0].source).not.toContain('entry alone');
    expect(split.workers[1].source).not.toContain('entry touch');
  });

  it('leaves a one-entry contract alone', () => {
    const split = splitContract(workerFile('touch'));
    expect(split.ok).toBe(false);
    expect(split.workers).toEqual([]);
  });
});
