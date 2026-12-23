import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  clearOldLocalDrafts,
  isProtectedStorageKey,
  isQuotaError,
  pruneOldStudioDrafts,
  setItemWithEviction,
  storageUsageChars,
} from '../storageQuota.js';
import { saveMine, readMine } from '../platform/myCovenants.js';

function makeQuotaStorage(maxChars) {
  const map = new Map();
  const total = () => {
    let n = 0;
    for (const [k, v] of map.entries()) n += k.length + v.length;
    return n;
  };
  return {
    get length() { return map.size; },
    key(i) { return Array.from(map.keys())[i] ?? null; },
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    removeItem(k) { map.delete(k); },
    setItem(k, v) {
      const val = String(v);
      const prev = map.has(k) ? k.length + map.get(k).length : 0;
      const next = total() - prev + k.length + val.length;
      if (next > maxChars) {
        const err = new Error('QuotaExceededError: storage limit exceeded');
        err.name = 'QuotaExceededError';
        err.code = 22;
        throw err;
      }
      map.set(k, val);
    },
    _map: map,
  };
}

describe('storageQuota eviction and recovery', () => {
  it('recognizes QuotaExceededError variants and protects auth/wallet/receipt keys', () => {
    const e = new Error('Exceeded');
    e.name = 'QuotaExceededError';
    expect(isQuotaError(e)).toBe(true);
    expect(isQuotaError({ code: 22 })).toBe(true);
    expect(isProtectedStorageKey('covex:studio-session')).toBe(true);
    expect(isProtectedStorageKey('covex.mainnet.genesis.v1:' + 'a'.repeat(64))).toBe(true);
    expect(isProtectedStorageKey('covex:my-covenants')).toBe(true);
    expect(isProtectedStorageKey('hosted_wallet_address')).toBe(true);
    expect(isProtectedStorageKey('covex:studio-draft:' + 'b'.repeat(64))).toBe(false);
  });

  it('evicts oldest local IDE draft caches on QuotaExceededError so saveMine succeeds without touching auth/wallet keys', () => {
    const storage = makeQuotaStorage(5000);
    const oldPublishedId = '1'.repeat(64);
    const newerPublishedId = '2'.repeat(64);
    const unfundedId = '3'.repeat(64);
    const newCid = '4'.repeat(64);

    // Protected keys that must never be evicted
    storage.setItem('covex:studio-session', JSON.stringify({ addr: { token: 't'.repeat(64), expires: 9999999999 } }));
    storage.setItem('connected_wallet_id', 'covex-hosted');
    storage.setItem('covex.mainnet.genesis.v1:' + 'a'.repeat(64), JSON.stringify({ txid: 'a'.repeat(64), amount: '100000000', binding: newCid }));

    // Fill almost all remaining quota with 3 large local IDE caches
    storage.setItem('covex:studio-draft:' + oldPublishedId, JSON.stringify({
      at: 1000, meta: { event_id: 'ev1' }, files: { 'index.html': 'A'.repeat(1200) },
    }));
    storage.setItem('covex:studio-draft:' + newerPublishedId, JSON.stringify({
      at: 2000, meta: { event_id: 'ev2' }, files: { 'index.html': 'B'.repeat(1200) },
    }));
    storage.setItem('covex:studio-draft:' + unfundedId, JSON.stringify({
      at: 500, meta: {}, files: { 'index.html': 'C'.repeat(1200) },
    }));

    const ok = saveMine({
      covenant_id: newCid,
      txid: newCid,
      index: 0,
      address: 'kaspa:pqtest',
      contract: 'GrandRaffle',
      source: 'contract GrandRaffle() { ' + 'x'.repeat(800) + ' }',
      constructor_args: [],
      sompi: '100000000',
      owner: 'kaspa:qpowner',
    }, storage);

    expect(ok).toBe(true);
    expect(readMine(newCid, storage)?.contract).toBe('GrandRaffle');
    // Oldest published workspace was evicted first; unfunded draft preserved!
    expect(storage.getItem('covex:studio-draft:' + oldPublishedId)).toBeNull();
    expect(storage.getItem('covex:studio-draft:' + unfundedId)).not.toBeNull();
    // Auth, wallet, and funding receipt keys untouched
    expect(storage.getItem('covex:studio-session')).not.toBeNull();
    expect(storage.getItem('connected_wallet_id')).toBe('covex-hosted');
    expect(storage.getItem('covex.mainnet.genesis.v1:' + 'a'.repeat(64))).not.toBeNull();
  });

  it('pruneOldStudioDrafts recovers storage on mount while protecting the active workspace', () => {
    const storage = makeQuotaStorage(10000);
    const activeId = 'a'.repeat(64);
    const oldId = 'b'.repeat(64);

    storage.setItem('covex:studio-session', '{"ok":true}');
    storage.setItem('covex:studio-draft:' + oldId, JSON.stringify({
      at: 100, meta: { event_id: 'ev-old' }, files: { 'app.js': 'Z'.repeat(3000) },
    }));
    storage.setItem('covex:studio-draft:' + activeId, JSON.stringify({
      at: 200, meta: { event_id: 'ev-active' }, files: { 'app.js': 'Y'.repeat(3000) },
    }));

    const res = pruneOldStudioDrafts(storage, {
      protectIds: [activeId],
      thresholdChars: 4000,
      targetChars: 3500,
    });
    expect(res.pruned).toContain('covex:studio-draft:' + oldId);
    expect(storage.getItem('covex:studio-draft:' + oldId)).toBeNull();
    expect(storage.getItem('covex:studio-draft:' + activeId)).not.toBeNull();
    expect(storage.getItem('covex:studio-session')).toBe('{"ok":true}');
    expect(storageUsageChars(storage)).toBeLessThan(res.beforeChars);
  });

  it('clearOldLocalDrafts removes local caches while keeping auth/wallet/covenants intact', () => {
    const storage = makeQuotaStorage(10000);
    const id1 = 'c'.repeat(64);
    storage.setItem('covex:studio-session', '{"token":"keep"}');
    storage.setItem('covex:my-covenants', '[]');
    storage.setItem('covex:studio-draft:' + id1, JSON.stringify({ at: 100, files: { 'a.js': 'X'.repeat(500) } }));
    storage.setItem('covex:compile-history', JSON.stringify([{ ok: true }]));

    const res = clearOldLocalDrafts(storage);
    expect(res.removedCount).toBe(2);
    expect(res.freedChars).toBeGreaterThan(500);
    expect(storage.getItem('covex:studio-draft:' + id1)).toBeNull();
    expect(storage.getItem('covex:compile-history')).toBeNull();
    expect(storage.getItem('covex:studio-session')).toBe('{"token":"keep"}');
    expect(storage.getItem('covex:my-covenants')).toBe('[]');
  });

  it('setItemWithEviction returns ok:false without touching protected keys when nothing evictable remains', () => {
    const storage = makeQuotaStorage(200);
    storage.setItem('covex:studio-session', 'S'.repeat(120));
    const res = setItemWithEviction(storage, 'covex:my-covenants', 'M'.repeat(150));
    expect(res.ok).toBe(false);
    expect(storage.getItem('covex:studio-session')).toBe('S'.repeat(120));
  });

  it('BuildCustomFund.jsx calls recordNow (recordGenesisDeploy) even when saveMine/acceptWorkspace fails', () => {
    const bcf = readFileSync(resolve(import.meta.dirname, '../../components/BuildCustomFund.jsx'), 'utf8');
    // In signAndSend: recordNow is invoked on stage === 'submitted' before checking workspace
    const sendBlock = bcf.slice(bcf.indexOf('const signAndSend'), bcf.indexOf('const confirm'));
    expect(sendBlock).toContain('recordNow({ txid: receipt.txid, redeemHex: run.plan.redeemHex })');
    expect(sendBlock.indexOf('recordNow(')).toBeLessThan(sendBlock.indexOf('enterStudio(receipt, workspace)'));

    // In confirm: recordNow is invoked before acceptWorkspace
    const confirmBlock = bcf.slice(bcf.indexOf('const confirm'), bcf.indexOf('if (run.receipt)'));
    expect(confirmBlock).toContain('recordNow({ txid: receipt.txid, redeemHex: facts.redeemHex })');
    expect(confirmBlock.indexOf('recordNow(')).toBeLessThan(confirmBlock.indexOf('acceptWorkspace('));
  });
});
