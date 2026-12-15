// buildform G6: drafts open the site editor before any coin exists.
import { describe, it, expect } from 'vitest';
import { newDraftId, saveDraftCovenant, readDraftCovenant, markDraftFunded, listDrafts, forgetDraft, simulatedCoin } from '../studioDrafts.js';

function mem() { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; }

describe('studio drafts', () => {
  it('makes a 64 hex id and reads back as an entry with no coin', () => {
    const s = mem();
    const id = newDraftId();
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(newDraftId()).not.toBe(id);
    expect(saveDraftCovenant({ id, contract: 'Pot', source: 'contract Pot() {}', constructor_args: [{ kind: 'int', data: 1 }] }, s)).toBe(true);
    const e = readDraftCovenant(id, s);
    expect(e).toMatchObject({ covenant_id: id, txid: '', draft: true, contract: 'Pot', funded_as: '' });
    expect(listDrafts(s)).toHaveLength(1);
  });
  it('refuses a draft without source and remembers the funded covenant', () => {
    const s = mem();
    const id = newDraftId();
    expect(saveDraftCovenant({ id, source: '' }, s)).toBe(false);
    saveDraftCovenant({ id, source: 'x' }, s);
    markDraftFunded(id, 'ab'.repeat(32), s);
    expect(readDraftCovenant(id, s).funded_as).toBe('ab'.repeat(32));
    expect(listDrafts(s)).toHaveLength(0);
    forgetDraft(id, s);
    expect(readDraftCovenant(id, s)).toBe(null);
  });
  it('gives the preview a coin that says it is simulated', () => {
    const c = simulatedCoin({ address: 'kaspa:x', scriptHex: 'ab' }, 'cd'.repeat(32), '250000000');
    expect(c).toMatchObject({ covenant_id: 'cd'.repeat(32), amount: '250000000', unspent: true, simulated: true, redeem_hex: 'ab' });
  });
});
