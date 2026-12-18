import { describe, it, expect, vi } from 'vitest';
import { createRemixDraft, fundRemixOnce, remixArgs, updateRemix } from '../remixDraft.js';
import { listDrafts, readDraftCovenant, saveDraftCovenant, markDraftFunded } from '../studioDrafts.js';

function local() {
  const values = new Map();
  return {
    values, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
}
const originId = 'c'.repeat(64);
const bytes = s => new TextEncoder().encode(s);
const fixture = {
  source: 'contract Counter(int count) {}', contract: 'Counter', name: 'Counter',
  args: [{ kind: 'int', value: 3 }], entry: 'index.html', originId,
  files: { 'index.html': bytes('<main>Hello</main>'), 'app.js': bytes('throw new Error()'), 'covex-data.json': bytes('{}') },
};
const locks = { request: async (name, opts, fn) => fn({ name }) };

describe('local remixes', () => {
  it('creates independent copies without deployment, data providers, approvals or funding metadata', () => {
    const s = local();
    const id = createRemixDraft({ ...fixture, owner: 'other', funded_as: originId, artifact: { script_hex: '51' }, event_id: originId }, s);
    const next = createRemixDraft(fixture, s);
    expect(id).not.toBe(next);
    expect(listDrafts(s)).toHaveLength(2);
    expect(readDraftCovenant(id, s)).toMatchObject({ draft: true, owner: '', artifact: null, funded_as: '', txid: '', sompi: '' });
    const copy = JSON.parse(s.getItem('covex:studio-draft:' + id));
    expect(copy.meta).toEqual({ name: 'Remix of Counter', summary: '', event_id: '' });
    expect(copy.files).toEqual({ 'index.html': '<main>Hello</main>', 'app.js': 'throw new Error()' });
  });
  it('rejects invalid entries, unsafe paths, inline scripts, non-text and large assets before writing', () => {
    const s = local();
    for (const change of [
      { entry: 'about.html' }, { originId: 'abc' },
      { files: { ...fixture.files, '../app.js': bytes('') } },
      { files: { ...fixture.files, 'index.html': bytes('<script>alert(1)</script>') } },
      { files: { ...fixture.files, 'data.bin': bytes('unsupported') } },
      { files: { ...fixture.files, 'bad.js': new Uint8Array([0xff]) } },
      { files: { ...fixture.files, 'big.js': new Uint8Array(1024 * 1024) } },
    ]) expect(() => createRemixDraft({ ...fixture, ...change }, s)).toThrow();
    expect(s.values.size).toBe(0);
  });
  it('never evicts prior drafts at the storage cap or on a failed write', () => {
    const s = local();
    for (let i = 0; i < 50; i++) saveDraftCovenant({ id: String(i).padStart(64, '0'), source: 'contract Test() {}' }, s);
    const before = [...s.values];
    expect(() => createRemixDraft(fixture, s)).toThrow(/50/);
    expect([...s.values]).toEqual(before);
    const full = local();
    const save = full.setItem;
    full.setItem = (key, value) => { if (key === 'covex:studio-drafts') throw new Error('full'); save(key, value); };
    expect(() => createRemixDraft(fixture, full)).toThrow(/storage/);
    expect(full.values.size).toBe(0);
  });
  it('rejects ambiguous inputs and drops extraneous constructor properties', () => {
    expect(() => remixArgs([{ kind: 'int', data: 2, value: 3 }])).toThrow();
    expect(() => remixArgs([{ kind: 'int', data: Number.MAX_SAFE_INTEGER + 2 }])).toThrow();
    expect(() => remixArgs([{ kind: 'bytes', value: [300] }])).toThrow();
    expect(remixArgs([{ kind: 'byte', value: 3, owner: true }])).toEqual([{ kind: 'byte', value: 3, data: 3 }]);
  });
  it('blocks stale edits, stale funding and requests from a tab without the lock', async () => {
    const s = local();
    const id = createRemixDraft(fixture, s);
    const prior = readDraftCovenant(id, s);
    const fund = vi.fn();
    updateRemix(id, prior, 'contract Revised() {}', [], 'Revised', s);
    expect(() => updateRemix(id, prior, fixture.source, fixture.args, fixture.contract, s)).toThrow(/changed/);
    await expect(fundRemixOnce(id, prior, fund, s, locks)).rejects.toThrow(/changed/);
    await expect(fundRemixOnce(id, readDraftCovenant(id, s), fund, s, { request: (k, opts, fn) => fn(null) })).rejects.toThrow(/already/);
    expect(fund).not.toHaveBeenCalled();
  });
  it('allows explicit retry after decline, but blocks a second request after ambiguous or accepted funding', async () => {
    for (const mode of ['unknown', 'accepted']) {
      const s = local();
      const id = createRemixDraft(fixture, s);
      const entry = readDraftCovenant(id, s);
      const simulate = vi.fn().mockRejectedValueOnce(new Error('Declined'));
      if (mode === 'unknown') simulate.mockRejectedValueOnce(Object.assign(new Error('Check status'), { outcomeUnknown: true }));
      else simulate.mockResolvedValueOnce({ covenant_id: originId });
      const attempt = () => fundRemixOnce(id, entry, simulate, s, locks);
      await expect(attempt()).rejects.toThrow('Declined');
      if (mode === 'unknown') await expect(attempt()).rejects.toThrow('Check status');
      else {
        expect((await attempt()).covenant_id).toBe(originId);
        markDraftFunded(id, originId, s);
      }
      await expect(attempt()).rejects.toThrow(/already/);
      expect(simulate).toHaveBeenCalledTimes(2);
    }
  });
});
