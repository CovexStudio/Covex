import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { exportProject, importProject, explanation } from './logicProject.js';
import { siteConfigOf, defaultDesign } from './siteDesign.js';

export const stages = {
  base: 'Default design', waiting: 'Waiting for participants', unfunded: 'Before funding',
  active: 'Active', action: 'Awaiting action', approval: 'Awaiting signature', pending: 'Awaiting confirmation',
  external: 'Awaiting a condition', completed: 'Completed', resolved: 'Resolved', refunded: 'Refunded', expired: 'Expired', cancelled: 'Cancelled', refund: 'Refund available',
};
const format = 'covex.application.v1';
export const maxBundle = 800000;
const sorted = (_, v) => v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v;
const stable = v => JSON.stringify(v, sorted);
const hash = v => bytesToHex(sha256(new TextEncoder().encode(stable(v))));
const guard = (condition, msg) => { if (!condition) throw new Error(msg); };

export function initialPages(project) {
  return { base: siteConfigOf({ name: project.name, design: defaultDesign() }) };
}
export function normalizePages(pages) {
  guard(pages && typeof pages === 'object' && Object.hasOwn(pages,'base'), 'An application needs a default design.');
  return Object.fromEntries(Object.entries(pages).map(([id, config]) => {
    guard(Object.hasOwn(stages,id) && config?.version === 1, 'Unknown view or design version. Keep your original file.');
    const clean = siteConfigOf(config);
    guard(!clean.design.links.some(link => {
      const url = new URL(link.url);
      return url.username || url.password;
    }), 'Remove credentials from public links.');
    return [id, clean];
  }));
}
export function exportBundle(project, pages) {
  const payload = { format, covenant: JSON.parse(exportProject(project)), pages: normalizePages(pages) };
  const out = JSON.stringify({ ...payload, sha256: hash(payload) }, null, 2);
  guard(new TextEncoder().encode(out).length <= maxBundle, 'The public application exceeds 800 KB.');
  return out;
}
export function importBundle(text, network) {
  guard(typeof text === 'string' && text.length <= maxBundle && new TextEncoder().encode(text).length <= maxBundle, 'Choose a JSON application up to 800 KB.');
  let obj;
  try { obj = JSON.parse(text); } catch { throw new Error('Choose a complete application JSON file.'); }
  guard(obj?.format === format, 'Expected a covex.application.v1 file. Use Import for a rules-only project.');
  const {sha256: checksum, ...payload} = obj;
  guard(Object.keys(payload).length === 3 && checksum === hash(payload), 'The application digest or fields changed. Check the original export.');
  const project = importProject(JSON.stringify(obj.covenant), network);
  const pages = normalizePages(obj.pages);
  guard(stable(pages) === stable(obj.pages), 'Unsupported fields or unrecognized presentation settings. Keep the original file.');
  return {project, pages};
}

// Path-specific overrides never migrate silently when the spender, branch order or terms change.
export function designModel(project, view) {
  const opaque = !!project.raw.trim();
  const actions = (opaque || view.error ? [] : project.paths).map((path, i) => ({
    name: 'path_' + i + '_' + hash({ path, actors: project.actors, network: project.network }).slice(0, 24),
    index: i, label: path.label || 'Path ' + (i + 1), args: [],
    who: path.rules.some(r => r.type === 'approve' || r.type === 'quorum') ? 'Signatures required' : 'Check spending conditions',
    description: path.rules.map(r => explanation(r, project)).join(' '),
  }));
  return {
    ok: true, name: project.name || 'Untitled', model: { actions, readouts: [] },
    lines: view.error ? [view.error] : opaque ? ['Raw instructions. No spending actions have been inferred.'] : actions.map(a => a.description),
    facts: view.redeem ? { redeemHex: view.redeem } : null,
  };
}

export function applicationKey(network, id) {
  if (!/^[a-f0-9]{32}$/.test(id || '')) throw new Error('Invalid local application identifier.');
  return 'covex.application.' + network + '.' + id;
}
export function localApplication(network, id, storage = sessionStorage) {
  const saved = storage.getItem(applicationKey(network,id));
  if (!saved) throw new Error('This local application is unavailable in this tab or network. Open the exported file from Studio.');
  return importBundle(saved,network);
}
export function saveApplication(network, id, bundle, storage = sessionStorage) {
  const key = applicationKey(network,id);
  storage.setItem(key,bundle);
  storage.setItem('covex.latest.application.' + network,id);
}
export const newLocalId = () => bytesToHex(crypto.getRandomValues(new Uint8Array(16)));

export function openProjectFile(text, network) {
  const project = importProject(text, network);
  return {project, pages:initialPages(project)};
}

// Only show validated, network-matching local files. A missing or damaged file
// must not prevent the user opening an unrelated project.
export function recentApplications(network, storage) {
  const out = [];
  try {
    storage ||= sessionStorage;
    const prefix = 'covex.application.' + network + '.';
    const ids = new Set([storage.getItem('covex.latest.application.' + network)]);
    for (let i=storage.length-1;i>=0;i--) {
      const key = storage.key(i);
      if (key?.startsWith(prefix)) ids.add(key.slice(prefix.length));
    }
    for (const id of ids) {
      if (!id) continue;
      try {
        const {project} = localApplication(network,id,storage);
        out.push({id, name:project.name || 'Untitled project'});
      } catch { /* Leave unverified data untouched. */ }
    }
  } catch { /* Session storage may be unavailable in private browsing. */ }
  return out;
}
