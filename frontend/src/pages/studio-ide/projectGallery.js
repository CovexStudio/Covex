import { fingerprint } from '../../lib/platform/publication.js';

// The archive is a private display preference. It cannot change a listing,
// funding record, covenant condition or project file.
const key = (address, network) => 'covex.studio.archive.' + fingerprint(network + '/' + address);
const valid = id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);

export function readArchive(address, network) {
  try {
    const ids = JSON.parse(localStorage.getItem(key(address, network)) || '[]');
    return new Set(ids.filter(valid));
  } catch { return new Set(); }
}

export function changeArchive(address, network, id, archive) {
  if (!address || !network || !valid(id)) return null;
  try {
    const k = key(address, network);
    const current = JSON.parse(localStorage.getItem(k) || '[]');
    if (!Array.isArray(current) || !current.every(valid)) return null;
    const ids = new Set(current);
    if (archive) ids.add(id); else ids.delete(id);
    localStorage.setItem(k, JSON.stringify([...ids]));
    return ids;
  } catch { return null; }
}

export function selectProjects(rows, term, kind, sort, archived) {
  const query = term.trim().toLowerCase();
  const result = rows.filter(row => {
    if (archived.has(row.id) !== (kind === 'Archived')) return false;
    if (rows.length === 1) return true;
    const statuses = [row.kind, row.funding, archived.has(row.id) ? 'Archived' : ''].filter(Boolean);
    return (!kind || statuses.includes(kind)) &&
      [row.name, row.id, row.txid, row.event, ...statuses].some(s => s?.toLowerCase().includes(query));
  });
  const date = row => sort === 'created' ? row.created || row.published || 0 : row.at || 0;
  return result.sort((a,b) => Number(archived.has(a.id)) - Number(archived.has(b.id)) ||
    (sort === 'name' ? a.name.localeCompare(b.name) : date(b) - date(a)) || a.id.localeCompare(b.id));
}
