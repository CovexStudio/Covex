import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import {
  deleteWorkspace, deleteFile, draftWriter, localFiles, putWorkspace, putFile,
  readDraft, readDraftState, saveLocalFiles, snapshot, writeDraft,
} from '../ideApi.js';

const id = 'ab'.repeat(32);
const token = 'cd'.repeat(32);
const owner = 'synthetic-current-account';
const view = '18'.repeat(16);
const revision = { view, rev: 7 };
const guards = { expected_rev: 7, expected_view: view };
const digest = value => createHash('sha256').update(value).digest('hex');
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
function transport(reply) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    const body = JSON.parse(options.body || '{}');
    calls.push({ method: options.method, path: String(url), body });
    return reply(body, calls.length, options);
  }));
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

const draftKey = 'covex:studio-draft:' + id;
function browserDraft(raw) {
  const values = new Map([[draftKey, raw]]);
  const setItem = vi.fn((k, v) => values.set(k, v));
  vi.stubGlobal('localStorage', { getItem: k => values.get(k) ?? null, setItem });
  return { values, setItem };
}

it('keeps damaged asset encoding out of the editor initializer', () => {
  const raw = JSON.stringify({ files: { 'index.html': 'Keep' }, assets: { 'art.png': '!invalid' } });
  browserDraft(raw);
  const draft = readDraft(id, owner);
  expect(() => draft && localFiles(draft)).not.toThrow();
  expect(draft).toBeNull();
  expect(saveLocalFiles(id, {}, {}, owner)).toBe(false);
});

it('keeps an invalid project name out of the publication readiness check', () => {
  browserDraft(JSON.stringify({ files: { 'index.html': 'Keep' }, meta: { name: 7 } }));
  const draft = readDraft(id, owner);
  expect(() => draft && draft.meta.name.trim()).not.toThrow();
  expect(draft).toBeNull();
});

it('preserves the original browser bytes when a stored draft cannot be rendered safely', () => {
  const original = { owner, files: { 'index.html': 'Keep this file' } };
  for (const raw of [
    '{invalid', 'null', '[]',
    JSON.stringify({ ...original, meta: { name: 7 } }),
    JSON.stringify({ ...original, meta: { name: null } }),
    JSON.stringify({ ...original, files: { 'index.html': {} } }),
    JSON.stringify({ ...original, assets: { 'art.png': '!not base64' } }),
    JSON.stringify({ ...original, assets: { 'art.png': 'YQ=!' } }),
    JSON.stringify({ ...original, assets: { 'art.png': 'YR==' } }),
    JSON.stringify({ ...original, assets: { 'art.png': 7 } }),
    JSON.stringify({ ...original, assets: { 'index.html': 'YQ==' } }),
  ]) {
    const { values, setItem } = browserDraft(raw);
    expect(readDraft(id, owner)).toBeNull();
    const state = readDraftState(id, owner);
    expect(state.draft).toBeNull();
    expect(state.problem).toMatch(/browser draft/);
    expect(state.problem).not.toContain('Keep this file');
    const next = { 'index.html': { text: 'Replacement' } };
    expect(draftWriter(id, owner)(id, next, {}, owner)).toBe(false);
    expect(saveLocalFiles(id, next, {}, owner)).toBe(false);
    expect(writeDraft(id, original)).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    expect(values.get(draftKey)).toBe(raw);
  }
});

it('retains legacy text, empty files and binary bytes without reporting a missing or differently scoped draft', () => {
  const original = { files: { 'index.html': 'Old page', 'notes.txt': '' }, assets: { 'file.bin': 'AID/', 'empty.bin': '' } };
  const { values } = browserDraft(JSON.stringify(original));
  expect(readDraftState(id, owner)).toEqual({ draft: original, problem: '' });
  expect(localFiles(readDraft(id, owner))).toEqual({
    'index.html': { text: 'Old page' }, 'notes.txt': { text: '' },
    'file.bin': { bytes: Uint8Array.of(0, 128, 255) }, 'empty.bin': { bytes: new Uint8Array() },
  });
  values.set(draftKey, JSON.stringify({ ...original, owner: 'other' }));
  expect(readDraftState(id, owner)).toEqual({ draft: null, problem: '' });
  values.delete(draftKey);
  expect(readDraftState(id, owner)).toEqual({ draft: null, problem: '' });
});

it('binds creation, metadata, versions and explicit deletion to the reviewed generation', async () => {
  const replies = [
    { address: owner },
    { rev: 1, project: { rev: 1, cid: id } }, { rev: 8, project: { rev: 8, cid: id } },
    { rev: 7, n: 4 }, { rev: 8 }, { rev: 7 },
  ];
  const calls = transport((_, i, options) => {
    expect(options.headers['x-covex-studio']).toBe(token);
    if (i === 1) expect(options.body).toBeUndefined();
    return json({ ok: true, view, ...replies[i - 1] });
  });
  await putWorkspace(token, id, {}, { rev: 0 }, { owner });
  await putWorkspace(token, id, { name: 'Updated' }, revision);
  await snapshot(token, id, 'Reviewed', revision);
  await deleteFile(token, id, 'site/app.js', revision, { confirmed: true });
  await deleteWorkspace(token, id, revision, { confirmed: true });
  expect(calls.map(r => [r.method, r.body])).toEqual([
    ['GET', {}],
    ['PUT', { expected_rev: 0, meta: {} }], ['PUT', { ...guards, meta: { name: 'Updated' } }],
    ['POST', { ...guards, label: 'Reviewed' }], ['POST', { ...guards, delete: true }], ['DELETE', guards],
  ]);
  expect(calls[0].path).toMatch(/\/platform\/studio\/me$/);
  expect(calls.every(r => !r.path.includes(token) && !r.path.includes(view))).toBe(true);
});

it('keeps new workspace content local if the session belongs to another account or cannot be verified', async () => {
  const draft = { name: 'Private draft', covenant: { owner, source: 'local source' } };
  for (const response of [
    json({ ok: true, address: 'another-account' }),
    json({ address: owner }),
    json({ ok: true }),
    json({ ok: false, error: 'session_expired' }, 401),
    json({ ok: false }, 503),
  ]) {
    const calls = transport(() => response);
    await expect(putWorkspace(token, id, draft, { rev: 0 }, { owner })).rejects.toThrow();
    expect(calls).toEqual([{ method: 'GET', path: expect.stringMatching(/\/platform\/studio\/me$/), body: {} }]);
  }
});

it('stops creation when authority changes during a successful session check', async () => {
  let active = true;
  const calls = transport(() => { active = false; return json({ ok: true, address: owner }); });
  const options = { owner, current: () => active };
  await expect(putWorkspace(token, id, {}, { rev: 0 }, options)).rejects.toThrow(/workspace changed/);
  expect(calls.map(r => r.method)).toEqual(['GET']);
});

it('rejects unscoped creation and contradictory workspace owners before making any request', async () => {
  const calls = transport(() => json({ ok: true, address: owner }));
  for (const options of [{}, { owner: '' }, { owner, current: () => false }]) {
    await expect(putWorkspace(token, id, {}, { rev: 0 }, options)).rejects.toThrow();
  }
  for (const meta of [
    { owner: 'another-account' },
    { owner, covenant: { owner: 'another-account' } },
    { covenant: { owner: 123 } },
  ]) {
    await expect(putWorkspace(token, id, meta, { rev: 0 }, { owner })).rejects.toThrow();
  }
  expect(calls).toHaveLength(0);
});

it('binds single and multipart uploads to the digest of every byte', async () => {
  const bytes = new Uint8Array(384 * 1024 + 8).fill(17);
  const calls = transport(b => json(b.total && !b.offset
    ? { ok: true, next: 384 * 1024 } : { ok: true, rev: 8, view }));
  await putFile(token, id, 'site/app.js', new Uint8Array(), revision);
  await putFile(token, id, 'video.mp4', bytes, revision);
  expect(calls[0].body).toEqual({ ...guards, data: '', sha256: digest('') });
  const [a, b] = calls.slice(1).map(r => r.body);
  expect(a.upload_id).toMatch(/^[a-f0-9]{32}$/);
  for (const piece of [a, b]) {
    expect(piece).toMatchObject({ ...guards, sha256: digest(bytes), total: bytes.length, upload_id: a.upload_id });
  }
  expect([a.offset, b.offset]).toEqual([0, 384 * 1024]);
  expect(Buffer.concat([Buffer.from(a.data,'base64'), Buffer.from(b.data,'base64')]).equals(Buffer.from(bytes))).toBe(true);
});

it('stops before the next piece on a false acknowledgement or account change', async () => {
  let active = true;
  const bytes = new Uint8Array(384 * 1024 + 9);
  const calls = transport(() => json({ ok: true, next: 2 }));
  await expect(putFile(token, id, 'asset.bin', bytes, revision)).rejects.toThrow();
  expect(calls).toHaveLength(1);
  const changed = transport(() => { active = false; return json({ ok: true, next: 384 * 1024 }); });
  await expect(putFile(token, id, 'asset.bin', bytes, revision, { current: () => active })).rejects.toThrow();
  expect(changed).toHaveLength(1);
});

it('rejects missing guards, unsupported paths and unconfirmed deletion before any request', async () => {
  const calls = transport(() => json({ ok: true, view, rev: 8 }));
  for (const operation of [
    () => putWorkspace(token, id, {}), () => putWorkspace(token, id, {}, { rev: 1 }),
    () => putFile(token, id, '../a.txt', new Uint8Array(), revision),
    () => putFile(token, id, './a.txt', new Uint8Array(), revision),
    () => deleteFile(token, id, 'a.js', revision), () => deleteWorkspace(token, id, revision),
    () => snapshot(token, id, 'No revision'), () => snapshot(token, id, 'New', { rev: 0 }),
  ]) await expect(operation()).rejects.toThrow();
  expect(calls).toHaveLength(0);
});

it('never accepts a stale or malformed commit or a snapshot of another revision', async () => {
  for (const body of [
    { ok: true, rev: 7, view }, { ok: true, rev: 9, view }, { ok: true, rev: 8, view: 'f'.repeat(32) },
    { rev: 8, view }, { ok: true, view }, { ok: true, rev: 8, view, next: 7 },
  ]) {
    transport(() => json(body));
    await expect(putFile(token, id, 'a.txt', new Uint8Array(), revision)).rejects.toThrow();
  }
  transport(() => json({ ok:true, n:1, view, rev:8 }));
  await expect(snapshot(token, id, 'Current', revision)).rejects.toThrow();
  transport(() => json({ ok:true, rev:8, view, project:{ cid:'11'.repeat(32), rev:8 } }));
  await expect(putWorkspace(token, id, {name:'Draft'}, revision)).rejects.toThrow();
});
