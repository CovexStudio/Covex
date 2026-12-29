// A queue belongs to one open editor, account, network and workspace generation.
// A response from a previous mount can never advance the active editor.
import { LIMITS, fileLimit, pathOk, toBase64, typeOk } from '../../lib/platform/bundle.js';
import { sha256Hex } from '../../lib/platform/codec.js';
import { checkWorkspace, deleteFile, draftWriter, fromBase64, localFiles, putFile, putWorkspace, snapshot, validRevision } from './ideApi.js';
import { fundedIdentity } from './fundedWorkspace.js';
import { isText } from './ideFiles.js';

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const bytesOf = file => file.bytes || new TextEncoder().encode(file.text ?? '');
const projectChanged = () => new Error('The active workspace changed. Keep your local edits and reopen the correct project.');
const newerEdits = () => new Error('The files or settings changed. Review the current draft and save again.');
const validPath = path => pathOk(path) && typeOk(path) && !path.split('/').includes('.');
const sameDraft = (a, b) => a.files === b.files && a.meta === b.meta;

// A cached session, a lookup in progress or an empty draft is not evidence
// that this is a new project. Keep the editor empty until the source is known.
export function workspaceSource({ draft, problem, editable, published, session, discover, starter }) {
  if (!problem && draft?.files) {
    const files = localFiles(draft);
    if (Object.keys(files).length) return { files, generated: false, deferred: false, discover: false };
  }
  const recovering = !!(problem || draft || !editable || published || session);
  const deferred = recovering || !!discover;
  return { files: deferred ? {} : starter(), generated: true, deferred, discover: !recovering && !!discover };
}

// Discovering a published title or event ID provides no editable page bytes.
// Only an opened project or an explicit decision can adopt a replacement.
export function needsProjectFiles(initial, entry, meta, adopted, problem) {
  if (adopted) return false;
  return Boolean(problem || (initial.generated && (initial.deferred || entry?.published || meta?.event_id)));
}

// A suspended tab can resume with callbacks from before a restore. Check
// both provenance and the exact objects the editor still has open at write time.
export function workspaceWriter(cid, owner) {
  const write = draftWriter(cid, owner);
  return (open, id, files, meta, account) => open?.ready === true && sameDraft({ files, meta }, open) &&
    write(id, files, meta, account);
}

// A session may restore verified files into an untouched editor. Never
// replace edits or treat an empty response as permission to upload a starter.
export function shouldRestoreFiles({ initial, discovered, fresh, draft, saved, waiting, remix }) {
  const pristine = initial.generated && (initial.files === draft.files || fresh === draft.files) &&
    (initial.meta === draft.meta || discovered === draft.meta) && !draft.dirty.size;
  const restorable = pristine && Object.keys(saved).length > 0;
  if (waiting && !restorable) {
    throw new Error('No editable project could be opened. Check your saved files before continuing.');
  }
  return restorable && (waiting || !remix);
}

// Compare only the editable fields. Retain the saved covenant and any
// additional fields of legacy projects when an editor changes one setting.
const fields = ['name', 'summary', 'event_id', 'steps', 'feeds', 'fee_vault', 'kind'];
function editable(meta) {
  return Object.fromEntries(fields.filter(key => meta[key] !== undefined).map(key => [key, meta[key]]));
}

function metadataKey(meta) {
  return JSON.stringify(editable(meta), (_, value) => record(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
}

export function sameSettings(a, b) {
  return metadataKey(a) === metadataKey(b);
}

export function restoredSettings(meta, defaults) {
  const values = editable(meta);
  for (const key of ['steps', 'feeds']) {
    if (values[key] != null && !Array.isArray(values[key])) throw new Error('Review the saved workspace settings.');
  }
  for (const key of ['name', 'summary', 'event_id', 'fee_vault']) {
    if (values[key] != null && typeof values[key] !== 'string') throw new Error('Review the saved workspace settings.');
  }
  if (values.kind != null && !record(values.kind)) throw new Error('Review the saved workspace settings.');
  return {
    ...defaults, ...Object.fromEntries(Object.entries(values).filter(([, value]) => value != null)),
    kind: { ...defaults.kind, ...values.kind },
  };
}

export function verifyWorkspace(project, cid, owner) {
  const covenant = project?.meta?.covenant;
  if (!validRevision(project) || project.cid !== cid || project.owner !== owner ||
      (project.network && project.network !== 'mainnet') || !record(project.meta) ||
      (covenant?.owner && covenant.owner !== owner) ||
      (covenant?.network && covenant.network !== 'mainnet') ||
      (covenant && !covenant.draft && fundedIdentity(covenant) !== cid) ||
      (covenant?.draft && covenant.covenant_id && covenant.covenant_id !== cid)) {
    throw new Error('The saved workspace does not match this account, network or covenant.');
  }
}

export function decodeSavedFiles(project) {
  const fail = () => new Error('Studio could not verify all saved files. Keep this draft and review a different version.');
  if (!record(project?.files) || !record(project.data) || !record(project.meta)) throw fail();
  const names = Object.keys(project.files);
  if (names.length !== Object.keys(project.data).length || names.length > LIMITS.files) throw fail();
  const result = {};
  let total = 0;
  for (const name of names) {
    const file = project.files[name];
    const raw = project.data[name];
    if (!validPath(name) || !Number.isSafeInteger(file?.size) || file.size < 0 ||
        file.size > fileLimit(name) || typeof raw !== 'string' || raw.length !== Math.ceil(file.size / 3) * 4) throw fail();
    total += file.size;
    if (total > LIMITS.total) throw fail();
    try {
      const bytes = fromBase64(raw);
      if (bytes.length !== file.size || toBase64(bytes) !== raw || sha256Hex(bytes) !== file.sha256) throw fail();
      result[name] = isText(name)
        ? { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
        : { bytes };
    } catch { throw fail(); }
  }
  return result;
}

export function sameFile(a, b) {
  if (a === b) return true;
  if (!a || !b || Boolean(a.bytes) !== Boolean(b.bytes)) return false;
  if (!a.bytes) return a.text === b.text;
  return a.bytes.length === b.bytes.length && a.bytes.every((byte, i) => byte === b.bytes[i]);
}

export function fileChanges(saved, local) {
  return [...new Set([...Object.keys(saved), ...Object.keys(local)])].filter(name => !sameFile(saved[name], local[name]));
}

// A 404 after a previously verified open can mean deliberate deletion in
// another tab. A published event can also have no editable files on this
// account. Neither case authorizes reconstructing a workspace automatically.
export async function reviewCreation({ published, reopened, read, ask }) {
  if (!published && !reopened) return true;
  const reviewed = { ...read() };
  const accepted = await ask('prompt', {
    title: 'Create a new saved workspace?',
    text: published
      ? 'This account has no saved workspace for the published page. Save the files in this tab as a new draft? The published page will stay unchanged.'
      : 'The earlier workspace is no longer available. Save the files and settings in this tab as a new workspace?',
    ok: 'Create workspace', cancel: 'Keep local',
  });
  if (accepted !== true) return false;
  if (!sameDraft(read(), reviewed)) throw newerEdits();
  return true;
}

// A backup is a write. Obtain an affirmative choice before creating it,
// then bind it to the exact generation and the files the user compared.
export async function reviewReplacement({ project, saved, read, ask, session, cid, options }) {
  const reviewed = { ...read() };
  const changes = fileChanges(saved, reviewed.files);
  const removals = changes.filter(name => !Object.hasOwn(reviewed.files, name));
  const warning = removals.length
    ? ' This removes ' + removals.length + ' saved ' + (removals.length === 1 ? 'file' : 'files') + ' missing from this tab.'
    : '';
  const accepted = await ask('prompt', {
    title: 'The saved workspace differs',
    text: 'Keep both copies separate or save the current Covex revision as a version before replacing its files and settings with this draft.' + warning,
    ok: 'Keep a version and replace', cancel: 'Keep separate',
  });
  if (accepted !== true) return null;
  if (!sameDraft(read(), reviewed)) throw newerEdits();
  await snapshot(session.token, cid, 'Before syncing local edits', project, options);
  if (!sameDraft(read(), reviewed)) throw newerEdits();
  return { changes, removals };
}

function requireOwner({ cid, entry, owner, session, network }) {
  if (!owner || session?.address !== owner || network !== 'mainnet' || fundedIdentity(entry) !== cid ||
      (entry.owner && entry.owner !== owner)) throw projectChanged();
}

// The UI provides synchronous references to the latest edits. A file is
// cleared only after the commit is verified and the editor still holds the
// exact object that was sent. Changes made in flight require a further pass.
export function createStudioSync({ cid, entry, owner, network, session, project, baseMeta, read,
  current, signal, acceptFile, onRevision }) {
  requireOwner({ cid, entry, owner, network, session });
  if (project) verifyWorkspace(project, cid, owner);
  const options = { current, signal };
  const token = session.token;
  let revision = project ? { rev: project.rev, view: project.view } : { rev: 0 };
  let savedMeta = project ? metadataKey(baseMeta) : null;
  const known = new Map(Object.entries(project?.files || {}));
  let tail = Promise.resolve();
  let failed = 0;
  let failure;

  const ensure = () => {
    if (signal?.aborted || !current() || session.token !== token || session.address !== owner ||
        (session.expires && session.expires * 1000 <= Date.now())) throw projectChanged();
  };
  const commit = out => {
    ensure();
    revision = { view: out.view, rev: out.rev };
    onRevision(revision);
  };
  const pending = () => {
    const state = read();
    return state.dirty.size > 0 || savedMeta !== metadataKey(state.meta);
  };

  async function drain() {
    ensure();
    while (pending()) {
      const state = { ...read() };
      // Verify consent before sending even the first dependent write. Files
      // not present in the local view are never implicit deletion requests.
      for (const path of state.dirty) {
        if (!validPath(path)) throw new Error('Check the file name and type for ' + path + '.');
        if (!state.files[path] && known.has(path) && !state.removals.has(path)) {
          throw new Error('Confirm removal of ' + path + ' before saving the workspace.');
        }
      }
      const key = metadataKey(state.meta);
      if (savedMeta !== key) {
        const meta = { ...project?.meta, ...editable(state.meta),
          contract: project?.meta?.contract || entry.contract || '', covenant: project?.meta?.covenant || entry };
        commit(await putWorkspace(token, cid, meta, revision, { ...options, owner }));
        savedMeta = key;
      }
      // A replacement or rename saves the new contents before retiring files.
      const paths = [...state.dirty].sort((a, b) => Number(!state.files[a]) - Number(!state.files[b]));
      for (const path of paths) {
        ensure();
        const latest = read();
        const file = state.files[path];
        if (!latest.dirty.has(path) || latest.files[path] !== file) continue;
        if (file) {
          const prior = known.get(path);
          const bytes = bytesOf(file);
          if (!prior || prior.size !== bytes.length || prior.sha256 !== sha256Hex(bytes)) {
            commit(await putFile(token, cid, path, bytes, revision, options));
            known.set(path, null);
          }
        } else if (known.has(path)) {
          // A file or its replacement may have changed during an earlier PUT.
          // Leave every original in place until the latest uploads succeed.
          if ([...latest.dirty].some(name => latest.files[name])) break;
          if (!latest.removals.has(path)) throw newerEdits();
          commit(await deleteFile(token, cid, path, revision, { ...options, confirmed: true }));
          known.delete(path);
        }
        if (read().files[path] === file) {
          acceptFile(path, file);
          if (read().files[path] === file && read().dirty.has(path)) throw newerEdits();
        }
      }
    }
  }

  async function perform({ label, verify, exact }) {
    ensure();
    if (exact) {
      if (revision.view !== exact.view || revision.rev !== exact.rev || pending()) throw newerEdits();
    } else await drain();
    ensure();
    if (pending()) throw newerEdits();
    const reviewed = { ...read() };
    if (verify) {
      // Fetch the complete revision. A manifest can outlive a missing or
      // damaged file, even though its revision and view are unchanged.
      const currentProject = await checkWorkspace(token, cid, owner, revision, options);
      ensure();
      verifyWorkspace(currentProject, cid, owner);
      const files = decodeSavedFiles(currentProject);
      const meta = restoredSettings(currentProject.meta, baseMeta);
      if (fileChanges(files, reviewed.files).length || !sameSettings(meta, reviewed.meta)) {
        throw new Error('The saved project differs from this draft. Reopen it and compare both copies before publishing.');
      }
    }
    if (!sameDraft(reviewed, read()) || pending()) throw newerEdits();
    const version = label ? await snapshot(token, cid, label, revision, options) : null;
    ensure();
    if (!sameDraft(reviewed, read()) || pending()) throw newerEdits();
    return { ...revision, version: version?.n ?? null };
  }

  function flush(action = {}) {
    // Operations already queued when a save fails must reject too. A later
    // explicit retry uses the last acknowledged revision and remaining edits.
    const fence = failed;
    const queued = tail.then(async () => {
      if (failed !== fence) throw failure;
      try { return await perform(action); }
      catch (err) { failure = err; failed += 1; throw err; }
    });
    tail = queued.catch(() => undefined);
    return queued;
  }
  return { flush, pending, revision: () => ({ ...revision }) };
}

export async function saveMessage(flush, label) {
  const result = await flush({ label });
  if (result?.local === true) return 'Saved in this browser. Sign in to keep versions.';
  if (!Number.isSafeInteger(result?.version) || result.version < 1) throw new Error('Studio could not confirm the saved version.');
  return 'Saved version ' + result.version + '.';
}
