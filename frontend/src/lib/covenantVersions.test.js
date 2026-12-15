import { describe, expect, it } from 'vitest';
import { exportProject } from './covenantProjectFile.js';
import { VERSION_LIMIT, listVersions, saveVersion } from './covenantVersions.js';

function memory() {
  const box = { value: '[]' };
  return {
    getItem() { return box.value; },
    setItem(_key, value) { box.value = value; },
  };
}

describe('family versions on this device', () => {
  it('keeps eight saves and drops the oldest', () => {
    const store = memory();
    const text = exportProject([{ title: 'Amount state', source: 'contract Amount() { entry main() { require(true); } }' }]);
    for (let i = 0; i < VERSION_LIMIT + 1; i += 1) {
      const saved = saveVersion(text, store, new Date(Date.UTC(2026, 10, 18, 8, i, 0)));
      expect(saved.ok).toBe(true);
    }
    const rows = listVersions(store);
    expect(rows).toHaveLength(VERSION_LIMIT);
    expect(rows[0].savedAt).toBe('2026-11-18T08:08:00.000Z');
    expect(importProjectText(rows[0].text)).toBe(true);
  });

  it('rejects a file that is not a family project', () => {
    const store = memory();
    const saved = saveVersion('{"kind":"other"}', store, new Date());
    expect(saved.ok).toBe(false);
    expect(listVersions(store)).toEqual([]);
  });
});

function importProjectText(text) {
  return text.includes('"deploys":false') && text.includes('"fundable":false');
}
