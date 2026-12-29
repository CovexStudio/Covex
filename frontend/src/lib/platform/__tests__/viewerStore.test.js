import { describe, it, expect } from 'vitest';
import { storeHandlers, storeKeyProblem, storeValueProblem, STORE_MAX_KEYS, STORE_MAX_VALUE } from '../viewerStore.js';
import { parseRequest } from '../bridge.js';

const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, _m: m }; };
const PID = 'a'.repeat(64);

describe('per viewer store for creator sites', () => {
  it('the bridge knows the four store methods and checks their params', () => {
    const ok = (method, params) => parseRequest({ cvx: 1, id: 'x', method, params }).ok;
    expect(ok('store.get', { key: 'look' })).toBe(true);
    expect(ok('store.set', { key: 'look', value: '{"a":1}' })).toBe(true);
    expect(ok('store.delete', { key: 'look' })).toBe(true);
    expect(ok('store.keys', {})).toBe(true);
    expect(ok('store.get', { key: 'bad key' })).toBe(false);
    expect(ok('store.set', { key: 'look', value: { a: 1 } })).toBe(false);
    expect(ok('store.set', { key: 'look', value: 'x'.repeat(STORE_MAX_VALUE + 1) })).toBe(false);
    expect(ok('store.set', { value: 'x' })).toBe(false);
  });
  it('checks keys and values', () => {
    expect(storeKeyProblem('look')).toBe('');
    expect(storeKeyProblem('a/b')).not.toBe('');
    expect(storeKeyProblem('')).not.toBe('');
    expect(storeValueProblem('ok')).toBe('');
    expect(storeValueProblem(5)).not.toBe('');
  });
  it('keeps a value for this project and viewer and gives it back', async () => {
    const s = mem(); let who = 'kaspa:one';
    const h = storeHandlers({ projectId: PID, getViewer: () => who, storage: s });
    expect(await h['store.get']({ key: 'look' })).toBeNull();
    await h['store.set']({ key: 'look', value: 'walnut' });
    expect(await h['store.get']({ key: 'look' })).toEqual({ value: 'walnut' });
    who = 'kaspa:two';
    expect(await h['store.get']({ key: 'look' })).toBeNull();
    who = '';
    await h['store.set']({ key: 'look', value: 'guest look' });
    expect((await h['store.get']({ key: 'look' })).value).toBe('guest look');
    who = 'kaspa:one';
    expect((await h['store.get']({ key: 'look' })).value).toBe('walnut');
  });
  it('is separate per project', async () => {
    const s = mem();
    const a = storeHandlers({ projectId: PID, getViewer: () => 'v', storage: s });
    const b = storeHandlers({ projectId: 'b'.repeat(64), getViewer: () => 'v', storage: s });
    await a['store.set']({ key: 'k', value: '1' });
    expect(await b['store.get']({ key: 'k' })).toBeNull();
  });
  it('lists, deletes and caps', async () => {
    const h = storeHandlers({ projectId: PID, getViewer: () => 'v', storage: mem() });
    await h['store.set']({ key: 'a', value: 'xx' });
    expect(await h['store.keys']()).toEqual([{ key: 'a', size: 2 }]);
    expect(await h['store.delete']({ key: 'a' })).toBe(true);
    expect(await h['store.delete']({ key: 'a' })).toBe(false);
    for (let i = 0; i < STORE_MAX_KEYS; i += 1) await h['store.set']({ key: `k${i}`, value: '1' });
    await expect(h['store.set']({ key: 'one-more', value: '1' })).rejects.toThrow('at most 64 keys');
    await h['store.set']({ key: 'k0', value: '2' });
  });
  it('caps the total size', async () => {
    const h = storeHandlers({ projectId: PID, getViewer: () => 'v', storage: mem() });
    for (let i = 0; i < 8; i += 1) await h['store.set']({ key: `big${i}`, value: 'x'.repeat(16 * 1024 - 8) });
    await expect(h['store.set']({ key: 'more', value: 'x'.repeat(100) })).rejects.toThrow('KB in all');
  });
  it('reports a blocked write when the viewer has no saved settings', async () => {
    const bad = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
    const h = storeHandlers({ projectId: PID, getViewer: () => 'v', storage: bad });
    expect(await h['store.get']({ key: 'k' })).toBeNull();
    await expect(h['store.set']({ key: 'k', value: 'v' })).rejects.toThrow('would not keep');
  });
  it.each([
    ['interrupted', '{"theme":"day"}'], ['truncated', '{"theme":'], ['empty', ''],
    ['array', '[]'], ['null', 'null'], ['non-text', '{"theme":"day","panel":7}'],
    ['invalid key', '{"bad key":"day"}'],
  ])('refuses to read or overwrite %s viewer settings', async (kind, initial) => {
    let record = initial;
    let interrupted = kind === 'interrupted';
    let writes = 0;
    const storage = {
      getItem() { if (interrupted) throw Error('Read interrupted'); return record; },
      setItem(_, value) { writes++; record = value; },
    };
    const h = storeHandlers({ projectId: PID, getViewer: () => '', storage });
    await expect(h['store.set']({ key: 'page', value: '2' })).rejects.toThrow(/read/i);
    await expect(h['store.get']({ key: 'theme' })).rejects.toThrow(/read/i);
    await expect(h['store.keys']()).rejects.toThrow(/read/i);
    await expect(h['store.delete']({ key: 'theme' })).rejects.toThrow(/read/i);
    expect(writes).toBe(0);
    expect(record).toBe(initial);
    if (interrupted) {
      interrupted = false;
      await expect(h['store.set']({ key: 'page', value: '2' })).resolves.toBe(true);
      expect(JSON.parse(record)).toEqual({ theme: 'day', page: '2' });
    }
  });
  it('does not acknowledge discarded writes or deletes', async () => {
    const storage = { getItem: () => '{"theme":"day"}', setItem() {} };
    const h = storeHandlers({ projectId: PID, getViewer: () => '', storage });
    await expect(h['store.set']({ key: 'theme', value: 'night' })).rejects.toThrow(/verify/i);
    await expect(h['store.delete']({ key: 'theme' })).rejects.toThrow(/verify/i);
  });
  it('distinguishes an interrupted verification from a blocked write', async () => {
    let record = '{"theme":"day"}';
    let interrupted = false;
    const storage = {
      getItem() { if (interrupted) throw Error('Read interrupted'); return record; },
      setItem(_, value) { record = value; interrupted = true; },
    };
    const h = storeHandlers({ projectId: PID, getViewer: () => '', storage });
    await expect(h['store.set']({ key: 'page', value: '2' })).rejects.toThrow(/verify/i);
    interrupted = false;
    await expect(h['store.get']({ key: 'page' })).resolves.toEqual({ value: '2' });
    expect(JSON.parse(record).theme).toBe('day');
  });
  it('leaves other page features available when browser storage access is denied', async () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    try {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw Error('blocked'); } });
      const h = storeHandlers({ projectId: PID, getViewer: () => '' });
      await expect(h['store.get']({ key: 'theme' })).rejects.toThrow(/read/i);
    } finally {
      if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
      else delete globalThis.localStorage;
    }
  });
});
