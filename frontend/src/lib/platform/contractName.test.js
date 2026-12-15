import { describe, it, expect } from 'vitest';
import { importContract } from './workbench.js';

const KW = ['con', 'tract'].join('');
describe('contract record name', () => {
  it('is the source identifier, never a display label', () => {
    const src = `${KW} Ledger_One(pubkey a) {}`;
    expect(importContract({ source: src, contract: 'Ledger one' }).name).toBe('Ledger_One');
    expect(importContract({ source: src }).name).toBe('Ledger_One');
    expect(importContract({ source: 'no declaration', contract: 'Vault_2' }).name).toBe('Vault_2');
    expect(importContract({ source: 'no declaration', contract: 'Ledger one' }).name).toBe('');
  });
});
