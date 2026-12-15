import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readSandboxDraft, readStudioDraft, writeSandboxDraft, writeStudioDraft } from '../editorDraft';

function memoryStorage() {
  const data = new Map();
  return {
    getItem(key) { return data.has(key) ? data.get(key) : null; },
    setItem(key, value) { data.set(key, String(value)); },
    removeItem(key) { data.delete(key); },
    clear() { data.clear(); },
  };
}

beforeEach(() => {
  const store = memoryStorage();
  globalThis.window = { sessionStorage: store };
});

afterEach(() => {
  delete globalThis.window;
});

describe('editor draft', () => {
  it('keeps the editor, the amount, and the lock, and drops a key pasted beside them', () => {
    writeSandboxDraft({
      source: 'contract Vault() { entry spend() { require(tx.outputs.length == 1); } }',
      stake: '1',
      lockId: 'timelock',
      privateKeyHex: 'ab'.repeat(32),
      mnemonic: 'abandon abandon abandon',
      preimage: 'cd'.repeat(32),
    });
    const stored = globalThis.window.sessionStorage.getItem('covex.sandbox.draft.v1');
    expect(stored).not.toMatch(/privateKeyHex|mnemonic|preimage|abandon/);
    expect(readSandboxDraft()).toEqual({
      source: 'contract Vault() { entry spend() { require(tx.outputs.length == 1); } }',
      stake: '1',
      lockId: 'timelock',
    });
  });

  it('does not restore a compiled lock as an armed target', () => {
    writeSandboxDraft({ source: 'contract V() {}', stake: '2', lockId: 'compiled' });
    expect(readSandboxDraft().lockId).toBe('');
    expect(readSandboxDraft().source).toContain('contract V');
  });

  it('merges a later amount without erasing the source', () => {
    writeSandboxDraft({ source: 'contract Keep() { entry e() { require(1 == 1); } }', stake: '', lockId: 'singlesig' });
    writeSandboxDraft({ stake: '0.2' });
    expect(readSandboxDraft().source).toContain('contract Keep');
    expect(readSandboxDraft().stake).toBe('0.2');
    expect(readSandboxDraft().lockId).toBe('singlesig');
  });

  it('keeps an unsaved studio buffer for one covenant path', () => {
    writeStudioDraft('/covenant/abc/studio', 'contract Mine() { entry e() { require(1 == 1); } }');
    expect(readStudioDraft('/covenant/abc/studio')).toContain('contract Mine');
    expect(readStudioDraft('/covenant/other/studio')).toBe('');
    writeStudioDraft('/covenant/abc/studio', '');
    expect(readStudioDraft('/covenant/abc/studio')).toBe('');
  });
});
