import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { draftWriter, readDraft } from '../ideApi.js';
import { runLine } from '../ideTerminal.js';
import {
  createStudioSync, decodeSavedFiles, fileChanges, restoredSettings, reviewCreation, reviewReplacement, sameSettings,
  saveMessage, verifyWorkspace, needsProjectFiles, workspaceSource, workspaceWriter, shouldRestoreFiles,
} from '../studioSync.js';

const cid = '31'.repeat(32);
const owner = 'synthetic-owner';
const view = '1c'.repeat(16);
const session = { address: owner, token: '62'.repeat(32) };
const entry = { txid: '32'.repeat(32), index: 0, covenant_id: cid, owner, network: 'mainnet', contract: 'Fixture' };
const settings = { name: 'North', steps: [], summary: '', kind: { title: 'North', enabled: false } };
const json = (body, status = 200) => ({ status, ok: status < 400, json: async () => body });
const digest = value => createHash('sha256').update(value).digest('hex');
const original = { 'index.html': 'before', 'extra.txt': 'notes' };
const bytes = value => Buffer.from(value);
const toRecord = (obj, convert) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, convert(v)]));
function project(content = original) {
  return {
    cid, owner, view, rev: 7, meta: { ...settings, covenant: entry, format: 'kept' },
    files: toRecord(content, value => ({ sha256: digest(bytes(value)), size: bytes(value).length })),
    data: toRecord(content, value => bytes(value).toString('base64')),
  };
}

function fixture({ existing = true, intercept } = {}) {
  const calls = [];
  const revisions = [];
  const state = {
    files: decodeSavedFiles(project()), meta: settings,
    dirty: new Set(existing ? [] : Object.keys(original)), removals: new Set(),
  };
  let active = true;
  let rev = existing ? 7 : 0;
  let inflight = 0;
  let version = 0;
  const server = vi.fn(async (url, options) => {
    const method = options.method;
    const body = JSON.parse(options.body || '{}');
    const path = String(url).endsWith('/studio/me') ? '/me' : String(url).split('/projects/')[1].slice(cid.length);
    const item = { method, path, body };
    calls.push(item);
    inflight += 1;
    try {
      expect(inflight).toBe(1);
      expect(options.headers['x-covex-studio']).toBe(session.token);
      if (intercept) {
        const response = await intercept(item, calls.length);
        if (response) return response;
      }
      if (path === '/me') return json({ ok: true, address: owner });
      if (method === 'GET') return json({ ok: true, project: { ...project(), rev } });
      expect(body.expected_rev).toBe(rev);
      expect(body.expected_view).toBe(rev ? view : undefined);
      if (path === '/snapshot') return json({ ok: true, view, rev, n: ++version });
      if (path.startsWith('/file/') && !body.delete) expect(body.sha256).toBe(digest(Buffer.from(body.data, 'base64')));
      rev += 1;
      return json({ ok: true, view, rev, ...(method === 'PUT' ? { project: { rev, cid } } : {}) });
    } finally { inflight -= 1; }
  });
  vi.stubGlobal('fetch', server);
  const scope = {
    cid, entry, owner, network: 'mainnet', session, project: existing ? project() : null, baseMeta: settings,
    read: () => state, current: () => active, onRevision: r => revisions.push(r.rev),
    acceptFile: (path, file) => {
      expect(state.files[path]).toBe(file);
      state.dirty.delete(path);
      state.removals.delete(path);
    },
  };
  const write = (name, value) => {
    state.files = { ...state.files, [name]: { text: value } };
    state.dirty.add(name);
  };
  const remove = (name, confirmed) => {
    state.files = { ...state.files };
    delete state.files[name];
    state.dirty.add(name);
    if (confirmed) state.removals.add(name);
  };
  return { calls, revisions, state, scope, write, remove, queue: createStudioSync(scope), retire() { active = false; } };
}

afterEach(() => vi.unstubAllGlobals());

it('treats a published name or event ID as metadata, never consent to use starter files', () => {
  const generated = { generated: true };
  for (const [source, meta] of [[{ ...entry, published: cid }, {}], [entry, { ...settings, event_id: cid }]]) {
    expect(needsProjectFiles(generated, source, meta, false, '')).toBe(true);
    expect(needsProjectFiles(generated, source, meta, true, '')).toBe(false);
    expect(needsProjectFiles({ generated: false }, source, meta, false, '')).toBe(false);
  }
  expect(needsProjectFiles(generated, entry, settings, false, 'Damaged local copy')).toBe(true);
  expect(needsProjectFiles(generated, entry, settings, false, '')).toBe(false);
});

it.each([
  { published: cid },
  { session },
  { discover: true },
  { editable: false },
  { problem: 'Unreadable browser data' },
  { draft: { files: {}, meta: { event_id: cid } } },
])('does not even generate starter bytes while identifying a source, case %#', state => {
  const starter = vi.fn(() => ({ 'index.html': { text: 'Placeholder' } }));
  const initial = workspaceSource({ editable: true, starter, ...state });
  expect(starter).not.toHaveBeenCalled();
  expect(initial.files).toEqual({});
  expect(needsProjectFiles(initial, entry, settings, false, '')).toBe(true);
  expect(initial.discover).toBe(!!state.discover);
  expect(needsProjectFiles(initial, entry, settings, true, '')).toBe(false);
});

it('distinguishes an existing design from a new funded page even if a session is available', () => {
  const starter = vi.fn(() => ({ 'index.html': { text: 'New design' } }));
  const restored = workspaceSource({
    draft: { files: original }, editable: true, published: cid, discover: true, session, starter,
  });
  expect(restored.files).toEqual(decodeSavedFiles(project()));
  expect(needsProjectFiles(restored, entry, { event_id: cid }, false, '')).toBe(false);
  expect(starter).not.toHaveBeenCalled();
  const fresh = workspaceSource({ editable: true, starter });
  expect(fresh.files['index.html'].text).toBe('New design');
  expect(needsProjectFiles(fresh, entry, settings, false, '')).toBe(false);
  expect(starter).toHaveBeenCalledTimes(1);
});

it('restores a signed-in published workspace only from verified saved files and without an upload', async () => {
  const initial = { ...workspaceSource({ editable: true, session }), meta: settings };
  const discovered = { ...settings, event_id: cid };
  const draft = { files: initial.files, meta: discovered, dirty: new Set(), removals: new Set() };
  const context = { initial, discovered, draft, waiting: true };
  const saved = decodeSavedFiles(project());
  expect(() => shouldRestoreFiles({ ...context, saved: {} })).toThrow('No editable project');
  expect(() => shouldRestoreFiles({ ...context, saved, draft: { ...draft, files: { ...initial.files } } })).toThrow();
  expect(() => shouldRestoreFiles({ ...context, saved, draft: { ...draft, meta: { ...discovered } } })).toThrow();
  expect(() => shouldRestoreFiles({ ...context, saved, draft: { ...draft, dirty: new Set(['app.js']) } })).toThrow();
  expect(shouldRestoreFiles({ ...context, saved })).toBe(true);
  const { calls, scope } = fixture();
  draft.files = saved;
  draft.meta = restoredSettings(scope.project.meta, discovered);
  const queue = createStudioSync({ ...scope, baseMeta: draft.meta, read: () => draft });
  expect(queue.pending()).toBe(false);
  await queue.flush();
  expect(calls).toEqual([]);
});

it('keeps discovery metadata and stale suspension callbacks out of the browser draft, then saves verified edits', () => {
  const storage = new Map();
  const setItem = vi.fn((k, v) => storage.set(k, v));
  vi.stubGlobal('localStorage', { getItem: key => storage.get(key) ?? null, setItem });
  const initial = { ...workspaceSource({ editable: false }), meta: settings };
  const discovered = { ...settings, event_id: cid };
  const current = { files: initial.files, meta: discovered };
  let adopted = false;
  const save = workspaceWriter(cid, owner);
  const write = (...args) => save({
    ...current, ready: !needsProjectFiles(initial, entry, current.meta, adopted, ''),
  }, ...args);
  const suspended = () => write(cid, initial.files, discovered, owner);
  expect(suspended()).toBe(false);
  current.files = decodeSavedFiles(project());
  expect(write(cid, current.files, current.meta, owner)).toBe(false);
  adopted = true;
  expect(suspended()).toBe(false);
  expect(setItem).not.toHaveBeenCalled();
  expect(write(cid, current.files, current.meta, owner)).toBe(true);
  current.meta = { ...current.meta, name: 'Owner update' };
  expect(write(cid, current.files, discovered, owner)).toBe(false);
  expect(write(cid, current.files, current.meta, owner)).toBe(true);
  expect(suspended()).toBe(false);
  expect(readDraft(cid, owner)).toMatchObject({ files: original, meta: current.meta });
});

it('restores only over an untouched default and leaves an adopted replacement for explicit comparison', () => {
  const initial = { ...workspaceSource({ editable: true, discover: true }), meta: settings };
  const fresh = { 'index.html': { text: 'Default design' } };
  const draft = { files: fresh, meta: settings, dirty: new Set() };
  const saved = decodeSavedFiles(project());
  expect(shouldRestoreFiles({ initial, draft, saved, fresh })).toBe(true);
  expect(shouldRestoreFiles({ initial, draft, saved, fresh, remix: true })).toBe(false);
  expect(shouldRestoreFiles({ initial, draft, saved })).toBe(false);
  draft.dirty.add('index.html');
  expect(shouldRestoreFiles({ initial, draft, saved, fresh })).toBe(false);
});

it('opens an identical legacy workspace without writing metadata or files', async () => {
  const { calls, state, queue } = fixture();
  state.meta = { ...settings, kind: { enabled: false, title: 'North' } };
  state.dirty.add('index.html');
  expect(await queue.flush()).toEqual({ view, rev: 7, version: null });
  expect(queue.pending()).toBe(false);
  expect(calls).toEqual([]);
  await queue.flush({ verify: true });
  expect(calls).toEqual([{ method: 'GET', path: '?files=1', body: {} }]);
  expect(sameSettings(settings, restoredSettings({ name: 'North' }, settings))).toBe(true);
});

it('creates at revision zero and serializes each subsequent save and snapshot', async () => {
  const { calls, queue, revisions } = fixture({ existing: false });
  const result = await queue.flush({ label: 'Updated' });
  expect(result).toEqual({ rev: 3, view, version: 1 });
  expect(revisions).toEqual([1, 2, 3]);
  expect(calls.map(c => [c.method, c.path, c.body.expected_rev])).toEqual([
    ['GET', '/me', undefined], ['PUT', '', 0], ['POST', '/file/index.html', 1], ['POST', '/file/extra.txt', 2], ['POST', '/snapshot', 3],
  ]);
});

it('preserves local edits when a stale token belongs to another account before creation', async () => {
  const { queue, calls, state } = fixture({ existing: false, intercept(item) {
    if (item.path === '/me') return json({ ok: true, address: owner + 'different' });
  } });
  await expect(queue.flush({ label: 'Save' })).rejects.toMatchObject({ status: 401, code: 'owner_mismatch' });
  expect(calls.map(c => [c.method, c.path])).toEqual([['GET', '/me']]);
  expect([...state.dirty]).toEqual(Object.keys(original));
});

it('retains the old file if a rename is edited during a settings save and the new upload fails',async()=>{
  let outage=true;
  const editor=fixture({intercept:item=>{
    if(item.method==='PUT')editor.write('renamed.txt','edited during save');
    if(outage&&item.path==='/file/renamed.txt')return json({error:'offline'},503);
  }});
  editor.state.meta={...settings,name:'Revised'};
  editor.remove('extra.txt',true);
  editor.write('renamed.txt','notes');
  await expect(editor.queue.flush({label:'Renamed'})).rejects.toThrow();
  expect(editor.calls.map(c=>c.path)).toEqual(['','/file/renamed.txt']);
  expect(editor.state.dirty.has('extra.txt')).toBe(true);
  outage=false;
  await editor.queue.flush({label:'Renamed'});
  expect(editor.calls.map(c=>c.path)).toEqual(['','/file/renamed.txt','/file/renamed.txt','/file/extra.txt','/snapshot']);
  expect(Buffer.from(editor.calls[2].body.data,'base64').toString()).toBe('edited during save');
});

it('commits settings and replacements before an explicitly removed file', async () => {
  const { calls, state, write, remove, queue, revisions } = fixture();
  state.meta = { ...settings, name: 'South' };
  remove('extra.txt', true);
  write('index.html', 'updated');
  await queue.flush({ label: 'Version' });
  expect(calls.map(c => [c.path, c.body.expected_rev])).toEqual([
    ['', 7], ['/file/index.html', 8], ['/file/extra.txt', 9], ['/snapshot', 10],
  ]);
  expect(calls[0].body.meta).toMatchObject({ name: 'South', covenant: entry, format: 'kept' });
  expect(calls[2].body.delete).toBe(true);
  expect(revisions).toEqual([8, 9, 10]);
  expect(queue.pending()).toBe(false);
});

it('requires deletion consent before any dependent metadata, snapshot or file request', async () => {
  const { calls, state, remove, queue } = fixture();
  state.meta = { ...state.meta, name: 'Changed' };
  remove('extra.txt', false);
  await expect(queue.flush({ label: 'Version' })).rejects.toThrow('Confirm removal');
  expect(calls).toEqual([]);
  expect(queue.pending()).toBe(true);
});

it('keeps new edits made while an acknowledgement is in flight and drains them before the queued snapshot', async () => {
  const start = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const { calls, queue, write, state } = fixture({ intercept: async (_, n) => {
    if (n === 1) { start.resolve(); await resume.promise; }
  } });
  write('index.html', 'first edit');
  const first = queue.flush();
  await start.promise;
  write('index.html', 'second edit');
  const second = queue.flush({ label: 'Second' });
  expect(calls).toHaveLength(1);
  resume.resolve();
  await first;
  expect(await second).toEqual({ rev: 9, view, version: 1 });
  expect(calls.slice(0, 2).map(c => Buffer.from(c.body.data, 'base64').toString())).toEqual(['first edit', 'second edit']);
  expect(calls[2].body.expected_rev).toBe(9);
  expect(state.dirty.size).toBe(0);
});

it('retains the unsaved suffix, rejects a dependent snapshot and resumes at the last confirmed revision', async () => {
  const { calls, queue, write, state } = fixture({ intercept: (_, n) => n === 2
    ? json({ ok: false, error: 'store', message: 'Keep your local files.' }, 500) : null });
  write('index.html', 'first');
  write('extra.txt', 'second');
  const result = await Promise.allSettled([queue.flush(), queue.flush({ label: 'Must not be created' })]);
  expect(result.map(r => r.status)).toEqual(['rejected', 'rejected']);
  expect(calls).toHaveLength(2);
  expect(queue.revision()).toEqual({ rev: 8, view });
  expect([...state.dirty]).toEqual(['extra.txt']);
  await queue.flush();
  expect(calls[2].path).toBe('/file/extra.txt');
  expect(calls[2].body.expected_rev).toBe(8);
  expect(queue.pending()).toBe(false);
});

it('never accepts a response after an account, wallet, network or project change', async () => {
  const { scope } = fixture();
  for (const change of [
    { owner: 'other' }, { cid: '23'.repeat(32) }, { network: 'testnet' },
    { session: { ...session, address: 'other' } }, { entry: { ...entry, owner: 'other' } },
    { entry: { ...entry, network: 'testnet' } }, { project: { ...project(), owner: 'other' } },
  ]) expect(() => createStudioSync({ ...scope, ...change })).toThrow();
  let active;
  const editor = fixture({ intercept() { active.retire(); } });
  active = editor;
  editor.write('index.html', 'edition');
  await expect(editor.queue.flush({ label: 'Denied' })).rejects.toThrow(/changed/);
  expect(editor.calls).toHaveLength(1);
  expect(editor.queue.revision().rev).toBe(7);
  expect(editor.queue.pending()).toBe(true);
});

it('verifies a non-mutating save barrier before publication and refuses to attach a version to newer files', async () => {
  const { calls, queue, write } = fixture({ intercept: item => item.method === 'GET'
    ? json({ ok: true, project: { cid, owner, rev: 8, view } }) : null });
  await expect(queue.flush({ verify: true })).rejects.toThrow();
  write('index.html', 'draft change');
  await expect(queue.flush({ exact: { rev: 7, view }, label: 'Published' })).rejects.toThrow(/changed/);
  expect(calls.map(c => c.method)).toEqual(['GET']);
});

it.each(['missing bytes','corrupt bytes','replaced file','different name','extra file'])(
  'refuses a publication check with an unchanged revision but %s', async fault=>{
    const remote=project();
    if(fault==='missing bytes')delete remote.data['index.html'];
    if(fault==='corrupt bytes')remote.data['index.html']=Buffer.from('change').toString('base64');
    if(fault==='replaced file')Object.assign(remote,project({...original,'index.html':'replaced'}));
    if(fault==='different name')remote.meta.name='Other';
    if(fault==='extra file')Object.assign(remote,project({...original,'other.js':'x'}));
    const {queue,calls}=fixture({intercept:item=>item.method==='GET'?json({ok:true,project:remote}):null});
    await expect(queue.flush({verify:true,label:'Preflight'})).rejects.toThrow();
    expect(calls.map(c=>c.method)).toEqual(['GET']);
  });

it('asks before a conflict backup and binds both the backup and removals to the reviewed draft', async () => {
  const { scope, state, calls, write, remove } = fixture();
  remove('extra.txt', false);
  const options = { current: scope.current };
  const props = { ...scope, saved: decodeSavedFiles(project()), options };
  expect(await reviewReplacement({ ...props, ask: async () => false })).toBeNull();
  await expect(reviewReplacement({ ...props, ask: async () => { write('index.html', 'concurrent change'); return true; } })).rejects.toThrow();
  expect(calls).toHaveLength(0);
  const ask = vi.fn(async () => true);
  expect(await reviewReplacement({ ...props, ask })).toEqual({ changes: ['index.html', 'extra.txt'], removals: ['extra.txt'] });
  expect(ask.mock.calls[0][1].text).toContain('removes 1 saved file');
  expect(calls[0]).toMatchObject({ path: '/snapshot', body: { expected_rev: 7, expected_view: view } });
  expect(state.removals.size).toBe(0);
});

it('does not replace a project when its conflict backup fails', async () => {
  const { scope, calls, write } = fixture({ intercept: () => json({ ok: false, message: 'Project changed' }, 409) });
  write('index.html', 'reviewed');
  await expect(reviewReplacement({
    ...scope, saved: decodeSavedFiles(project()), options: { current: scope.current }, ask: async () => true,
  })).rejects.toThrow('Project changed');
  expect(calls.map(c => c.path)).toEqual(['/snapshot']);
});

it('cannot recreate a previously deleted or published workspace from starter files without review', async () => {
  const { scope, write, calls } = fixture({ existing: false });
  const ask = vi.fn(async () => false);
  expect(await reviewCreation({ read: scope.read, ask })).toBe(true);
  expect(ask).not.toHaveBeenCalled();
  for (const reason of [{ reopened: true }, { published: true }]) {
    expect(await reviewCreation({ ...reason, read: scope.read, ask })).toBe(false);
    expect(await reviewCreation({ ...reason, read: scope.read, ask: async () => true })).toBe(true);
    await expect(reviewCreation({ ...reason, read: scope.read, ask: async () => {
      write('index.html', 'New draft');
      return true;
    } })).rejects.toThrow('changed');
  }
  expect(ask).toHaveBeenCalledTimes(2);
  expect(calls).toEqual([]);
});

it('confirms no version of a different draft when a snapshot response arrives after an edit', async () => {
  let editor;
  editor = fixture({ intercept: item => {
    if (item.path === '/snapshot') editor.write('extra.txt', 'Later');
  } });
  await expect(saveMessage(editor.queue.flush, 'Manual')).rejects.toThrow('changed');
  expect(editor.calls.map(c => c.path)).toEqual(['/snapshot']);
  expect(editor.queue.pending()).toBe(true);
});

it('does not advance an unchanged browser draft timestamp or block a separate tab that simply read it', () => {
  const storage = new Map();
  const setItem = vi.fn((k,v) => storage.set(k,v));
  vi.stubGlobal('localStorage', { getItem: key => storage.get(key) ?? null, setItem });
  const files = decodeSavedFiles(project());
  const first = draftWriter(cid, owner);
  expect(first(cid, files, settings, owner)).toBe(true);
  const other = draftWriter(cid, owner);
  expect(first(cid, files, settings, owner)).toBe(true);
  expect(other(cid, files, settings, owner)).toBe(true);
  expect(setItem).toHaveBeenCalledTimes(1);
  expect(other(cid, files, { ...settings, name: 'South' }, owner)).toBe(true);
  expect(first(cid, files, settings, owner)).toBe(false);
});

it('preserves empty files, binary equality and UTF-8 bytes including a legitimate leading BOM', () => {
  const source = project({ 'index.html': '\ufeffDesign', 'empty.txt': '', 'asset.bin': Uint8Array.of(0, 255) });
  const restored = decodeSavedFiles(source);
  expect(restored['index.html'].text).toBe('\ufeffDesign');
  expect(restored['asset.bin'].bytes).toEqual(Uint8Array.of(0, 255));
  const next = { ...restored, 'asset.bin': { bytes: Uint8Array.of(0, 1) } };
  delete next['empty.txt'];
  expect(fileChanges(restored, next)).toEqual(['empty.txt', 'asset.bin']);
  for (const bad of [
    { ...source, data: {} }, { ...source, files: {} }, { ...source, data: { ...source.data, 'empty.txt': 'YQ==' } },
    { ...source, data: { ...source.data, 'asset.bin': 'AAE=' } }, project({ 'app.js': Uint8Array.of(255) }),
    project({ './app.js': 'a' }), { ...source, data: { ...source.data, 'inject.html': '' } },
  ]) expect(() => decodeSavedFiles(bad)).toThrow();
  expect(() => verifyWorkspace({ ...source, meta: { covenant: { ...entry, network: 'testnet' } } }, cid, owner)).toThrow();
});

it('retains a newer browser draft when a second tab saves or removes the same workspace', () => {
  const storage = new Map();
  vi.stubGlobal('localStorage', { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) });
  const first = draftWriter(cid, owner);
  const other = draftWriter(cid, owner);
  const files = decodeSavedFiles(project());
  expect(first(cid, files, settings, owner)).toBe(true);
  expect(other(cid, files, { ...settings, name: 'Old tab' }, owner)).toBe(false);
  expect(readDraft(cid, owner).meta.name).toBe('North');
  storage.clear();
  expect(first(cid, files, settings, owner)).toBe(false);
  expect(storage.size).toBe(0);
});

it('waits for the terminal save result and never describes a rejected or missing version as saved', async () => {
  const gate = Promise.withResolvers();
  const ctx = { extra: { save: async (_, out) => [out.note(await saveMessage(() => gate.promise, 'Terminal'))] } };
  const waiting = runLine('save', ctx);
  gate.reject(new Error('Revision conflict.'));
  expect(await waiting).toEqual([{ kind: 'err', text: 'Revision conflict.' }]);
  await expect(saveMessage(async () => ({ rev: 8 }), 'Terminal')).rejects.toThrow();
  expect(await saveMessage(async () => ({ local: true }), 'Keyboard')).toMatch(/browser/);
  expect(await saveMessage(async () => ({ version: 2 }), 'Keyboard')).toBe('Saved version 2.');
});
