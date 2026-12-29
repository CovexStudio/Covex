import { describe, expect, it } from 'vitest';
import { eventIsSpent, eventListNote, replacedByNewer } from '../creatorEvents.js';

const owner = 'kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm';
const proj = (id, name, created, hidden = false) => ({ id, owner_address: owner, created_at: created, hidden, unlisted: hidden ? { at: 1 } : null, record: { name } });

describe('Explore Open and Spent for Studio events', () => {
  it('is spent only when its coins were read and all are spent', () => {
    expect(eventIsSpent(null)).toBe(false);
    expect(eventIsSpent([])).toBe(false);
    expect(eventIsSpent([{ unspent: false }, { unspent: true }])).toBe(false);
    expect(eventIsSpent([{ unspent: false }, { unspent: false }])).toBe(true);
  });

  it('names the newer version only for an event an old unlist hid', () => {
    const oldK = proj('a'.repeat(64), 'Kasparov Chess', 10, true);
    const newK = proj('b'.repeat(64), 'Kasparov Chess', 20);
    expect(replacedByNewer(oldK, [oldK, newK])?.id).toBe(newK.id);
    const plain = proj('c'.repeat(64), 'Kasparov Chess', 10, false);
    expect(replacedByNewer(plain, [plain, newK])).toBe(null);
  });

  it('does not connect similar titles across publishers, incomplete history or missing identities', () => {
    const old = proj('a'.repeat(64), 'Night swim', 10, true);
    const next = proj('b'.repeat(64), 'Night swim', 20);
    const other = { ...next, id: 'c'.repeat(64), owner_address: 'kaspa:other', created_at: 21 };
    expect(replacedByNewer(old, [next, other])).toBe(next);
    expect(eventListNote({ project: old, sompi: 7 }, [other], false)).toBe('');
    for (const bad of [{ owner_address: '' }, { owner_address: null }, { owner_address: 'unverified' }, { id: '' }]) {
      expect(replacedByNewer({ ...old, ...bad }, [{ ...next, ...bad }])).toBeNull();
    }
    for (const bad of [{ unlisted: null }, { unlisted: {} }, { created_at: null }, { created_at: -1 }, { id: 'invalid' }]) {
      expect(replacedByNewer({ ...old, ...bad }, [next])).toBeNull();
    }
    expect(replacedByNewer(old, [{ ...next, id: 'broken' }])).toBeNull();
    expect(replacedByNewer(old, [{ ...next, created_at: Infinity }])).toBeNull();
  });

  it('says honestly what an older event still holds, with no dashes', () => {
    const oldK = proj('a'.repeat(64), 'Kasparov Chess', 10, true);
    const newK = proj('b'.repeat(64), 'Kasparov Chess', 20);
    const note = eventListNote({ project: oldK, sompi: 50000000 }, [oldK, newK], false);
    expect(note).toBe('Replaced by a newer version. Still holds 0.5 KAS until its own covenant rules release it.');
    expect(eventListNote({ project: oldK, sompi: 0 }, [oldK, newK], true)).toBe('Spent. Replaced by a newer version.');
    expect(eventListNote({ project: newK, sompi: 1 }, [oldK, newK], false)).toBe('');
    for (const n of [note]) expect(n).not.toMatch(/[\u2013\u2014\u2022]/);
  });
});
