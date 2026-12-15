import { beforeEach, describe, expect, it } from 'vitest';
import { claimLockAddress, claimTxId, loadClaimSite, localCovenantFromClaim, saveClaimSite } from './claimSite.js';

beforeEach(() => {
  const map = new Map();
  globalThis.localStorage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
});

describe('claim site', () => {
  it('keeps a page for a funding transaction and does not invent an index row', () => {
    const tx = 'ab'.repeat(32);
    expect(claimTxId(`0x${tx}:0`)).toBe(tx);
    expect(claimTxId('zz')).toBe('');
    const saved = saveClaimSite({
      tx,
      name: 'Outside',
      description: 'Made somewhere else.',
      redeemHex: '51',
    });
    expect(saved.address.startsWith('kaspa:')).toBe(true);
    expect(saved.address).toBe(claimLockAddress('51'));
    expect(loadClaimSite(tx).name).toBe('Outside');
    const row = localCovenantFromClaim(saved);
    expect(row.local_only).toBe(true);
    expect(row.classification_source).toBe('local-claim');
    expect(row.creator_addr).toBe('');
    expect(row.custom_ui_config.description).toBe('Made somewhere else.');
  });
});
