// Versions of a family project kept in this browser. They are not a chain record.

import { importProject } from './covenantProjectFile.js';

export const VERSION_KEY = 'covex-covenant-family-versions';
export const VERSION_LIMIT = 8;

function browserStore() {
  if (typeof localStorage === 'undefined') return null;
  return localStorage;
}

export function listVersions(store = browserStore()) {
  if (!store) return [];
  try {
    const data = JSON.parse(store.getItem(VERSION_KEY) || '[]');
    if (!Array.isArray(data)) return [];
    return data.filter((row) => row && typeof row.savedAt === 'string' && typeof row.text === 'string');
  } catch {
    return [];
  }
}

export function saveVersion(text, store = browserStore(), now = new Date()) {
  const loaded = importProject(text);
  if (!loaded.ok) return { ok: false, error: loaded.error, versions: listVersions(store) };
  if (!store) return { ok: false, error: 'This browser cannot store a version.', versions: [] };
  const next = [{ savedAt: now.toISOString(), text: String(text) }, ...listVersions(store)].slice(0, VERSION_LIMIT);
  store.setItem(VERSION_KEY, JSON.stringify(next));
  return { ok: true, versions: next };
}
