// Public site files are untrusted source. Keep a separate gate for each local
// draft so no preview, cloud session or old deployment is inherited on reload.
import { newDraftId, readDraftCovenant, saveDraftCovenant } from './studioDrafts.js';
import { sha256Hex } from './codec.js';
import { readMine } from './myCovenants.js';
import { checkBundle, pathOk, typeOk } from './bundle.js';

const key = id => 'covex:studio-remix:' + id;
const draft = id => 'covex:studio-draft:' + id;
const funding = id => 'covex:studio-funding:' + id;
const idOk = id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
const textFile = /\.(html|css|js|mjs|json|svg|txt|csv|tsv|glsl|vert|frag|wgsl|xml|md|gltf|map|webmanifest)$/i;

function validateDraftList(storage, existing = '') {
  const prior = JSON.parse(storage.getItem('covex:studio-drafts') ?? '[]');
  if (!Array.isArray(prior) || prior.some(d => !idOk(d?.id))) throw new Error('Existing drafts could not be read. No draft was changed.');
  if (prior.filter(d => d.id !== existing).length >= 50) throw new Error('This browser holds the maximum of 50 drafts. Export and remove an old draft before creating a copy.');
}

// Strip extra fields including display hints, and never let data disagree
// with value between what is shown, sent to /compile and later published.
export function remixArgs(args) {
  if (!Array.isArray(args) || args.length > 128) throw new Error('Expected up to 128 constructor arguments.');
  return args.map((a, i) => {
    const value = a?.value ?? a?.data;
    const valid = a?.kind === 'bytes' ? Array.isArray(value) && value.length <= 64000 && value.every(n => Number.isInteger(n) && n >= 0 && n <= 255)
      : a?.kind === 'int' ? Number.isSafeInteger(value) || (typeof value === 'string' && /^-?\d{1,20}$/.test(value))
        : a?.kind === 'bool' ? typeof value === 'boolean'
          : a?.kind === 'byte' ? Number.isInteger(value) && value >= 0 && value <= 255
            : a?.kind === 'text' && typeof value === 'string';
    if (!valid || (a.value != null && a.data != null && JSON.stringify(a.value) !== JSON.stringify(a.data))) {
      throw new Error('Unsupported or ambiguous constructor argument ' + (i + 1) + '. Check its kind and value.');
    }
    return { kind: a.kind, data: value, value };
  });
}

export function createRemixDraft({ contract, source, args, files, entry, name, originId }, storage = globalThis.localStorage) {
  if (!storage) throw new Error('Browser storage is required to save a local copy.');
  if (!idOk(originId) || typeof contract !== 'string' || !/^[a-zA-Z_]\w*$/.test(contract) ||
      typeof source !== 'string' || !source.trim() || source.length > 200000) {
    throw new Error('Remix requires one published contract with SilverScript source and an event ID.');
  }
  const normalized = remixArgs(args);
  if (JSON.stringify(normalized).length > 250000) throw new Error('The constructor arguments are too large for a local copy.');
  if (entry !== 'index.html' || !Object.hasOwn(files || {}, entry) || !files[entry]?.length) throw new Error('Remix needs an index.html entry page.');
  if (Object.keys(files).length > 128) throw new Error('Remix supports up to 128 text files.');
  const texts = Object.create(null);
  let total = 0;
  for (const [path, bytes] of Object.entries(files)) {
    if (!pathOk(path) || !typeOk(path) || !textFile.test(path) || path.split('/').some(part => ['.', '__proto__', 'prototype', 'constructor'].includes(part)) || !(bytes instanceof Uint8Array)) {
      throw new Error('Use UTF-8 page files with simple relative names. Binary assets cannot be remixed.');
    }
    total += bytes.byteLength;
    if (total > 1024 * 1024) throw new Error('The page exceeds the 1 MiB local remix limit.');
    if (path.toLowerCase() === 'covex-data.json') continue; // Creator-specific data provider configuration.
    texts[path] = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (texts[path].includes('\0')) throw new Error('Page files must contain text only.');
  }
  const problems = checkBundle(files, entry);
  if (problems.length) throw new Error(problems[0]);
  validateDraftList(storage);
  const id = newDraftId();
  if (id === originId || readMine(id, storage) || readDraftCovenant(id, storage) ||
      [key(id), draft(id), funding(id), 'covex:studio-sil:' + id].some(k => storage.getItem(k) !== null)) {
    throw new Error('Could not allocate a new draft. Please retry.');
  }
  const meta = { name: ('Remix of ' + String(name || contract)).slice(0, 80), summary: '', event_id: '' };
  try {
    const digests = Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, sha256Hex(bytes)]));
    storage.setItem(key(id), JSON.stringify({ originId, source, args: normalized, digests }));
    storage.setItem(draft(id), JSON.stringify({ at: Date.now(), files: texts, meta }));
    if (!saveDraftCovenant({ id, contract, source, constructor_args: normalized }, storage)) throw new Error();
  } catch {
    // Roll back only the two freshly allocated keys, never any older draft.
    storage.removeItem(draft(id));
    storage.removeItem(key(id));
    throw new Error('The copy could not be saved. Check available browser storage.');
  }
  return id;
}

export function remixOriginal(id, storage = globalThis.localStorage) {
  try {
    const original = JSON.parse(storage.getItem(key(id)));
    return original?.source && original?.digests && Array.isArray(original.args) ? original : null;
  } catch { return null; }
}

export function isRemix(id) {
  if (!idOk(id)) return false;
  try { return localStorage.getItem(key(id)) !== null; }
  catch { return false; } // The local draft and its files are also unavailable.
}

export function updateRemix(id, previous, source, args, contract, storage = globalThis.localStorage) {
  validateDraftList(storage, id);
  const current = readDraftCovenant(id, storage);
  if (!current || current.funded_as || current.source !== previous.source ||
      JSON.stringify(current.constructor_args) !== JSON.stringify(previous.constructor_args) ||
      !storage.getItem(key(id)) || storage.getItem(funding(id))) {
    throw new Error('The draft changed or funding started in another tab. Reopen it before continuing.');
  }
  if (!saveDraftCovenant({ id, source, contract, constructor_args: remixArgs(args) }, storage)) throw new Error('Could not save your rules in this browser.');
  storage.removeItem('covex:studio-sil:' + id);
}

// Funding is irreversible. Hold a cross-tab lock for the whole wallet request,
// plus a durable marker for interrupted or indeterminate submissions.
export async function fundRemixOnce(id, expected, fund, storage = globalThis.localStorage, locks = globalThis.navigator?.locks) {
  if (!locks?.request) throw new Error('This browser cannot lock funding across tabs. Use a browser with Web Locks support.');
  return locks.request(funding(id), { ifAvailable: true }, async lock => {
    const current = readDraftCovenant(id, storage);
    if (!lock || !current || current.funded_as || !storage.getItem(key(id)) || storage.getItem(funding(id))) {
      throw new Error('Funding may already have started. Check your wallet and My covenants before continuing.');
    }
    if (current.source !== expected.source || JSON.stringify(current.constructor_args) !== JSON.stringify(expected.constructor_args) || storage.getItem('covex:studio-sil:' + id) !== null) {
      throw new Error('The rules changed. Reopen the draft and review its compiled script.');
    }
    storage.setItem(funding(id), 'pending');
    let result;
    try { result = await fund(); }
    catch (err) {
      if (!err?.outcomeUnknown) storage.removeItem(funding(id));
      throw err;
    }
    try { storage.setItem(funding(id), result.covenant_id); } catch { /* The pending marker still blocks duplicate requests. */ }
    return result;
  });
}
