// Work on the already-approved, loaded public rows. The index may be partial,
// so a miss here says nothing about the existence of a contract elsewhere.
import { decodeKaspaAddress } from './multiparty/kaspaAddress.js';

const id64 = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const field = s => typeof s === 'string' ? s.slice(0, 2048) : '';
const normalized = s => field(s).normalize('NFKC').toLowerCase().replace(/[_-]/g, ' ');
const compare = (a,b) => a < b ? -1 : a > b ? 1 : 0;
const sortMode = mode => ['name','recent'].includes(mode) ? mode : 'listed';
const QUERY_LIMIT = 96;
const MAX_SAVED = 250;

// An Explore filter carries only public text, order and an optional public
// creator. Bookmarks, the connected address and app query state stay private.
export function mainnetCreator(value) {
  try {
    if (typeof value === 'string' && value.length < 128 && decodeKaspaAddress(value).prefix === 'kaspa') {
      return value.trim().toLowerCase();
    }
  } catch { /* cannot offer a portfolio link for an invalid address */ }
  return '';
}
export function eventFilters(hash='') {
  const params = new URLSearchParams(hash.startsWith('#events?') && hash.length <= 2048 ? hash.slice(8) : '');
  return {query:(params.get('q') || '').slice(0, QUERY_LIMIT).replace(/[\r\n\t]/g,' '),
    order:sortMode(params.get('sort')),creator:mainnetCreator(params.get('by')),saved:false,
    ...(params.get('scope')==='catalog'?{catalog:true}:{})};
}
export function eventFilterLink({query,order,creator,saved,catalog}) {
  if (saved) return null;
  const params = new URLSearchParams();
  if (field(query).trim()) params.set('q',query.trim().slice(0,QUERY_LIMIT));
  if (catalog) params.set('scope','catalog');
  else if (sortMode(order) !== 'listed') params.set('sort',order);
  if (mainnetCreator(creator)) params.set('by',creator);
  return '/explore' + (params.size ? '#events?' + params : '');
}

// Preprocess metadata once per list refresh. Never sort in place or use a
// placement, "open" counter or stale balance as proof of funding.
export function indexEvents(rows) {
  const seen = new Set(), owners = new Map(), entries = [];
  for (const row of rows) {
    const p = row?.project;
    if (row?.kind !== 'creator_event' || !id64(p?.id) || row.spent === true || seen.has(p.id)) continue;
    seen.add(p.id);
    const rec = p.record;
    const owner = field(p.owner_address);
    if (!owners.has(owner)) owners.set(owner,mainnetCreator(owner));
    const creator = owners.get(owner);
    const name = field(rec?.name) || field(rec?.kind?.title);
    const text = [name,rec?.summary,rec?.description,rec?.kind?.title,rec?.kind?.name,rec?.kind?.id,p.id,creator,
      ...(Array.isArray(rec?.contracts)?rec.contracts:[]).flatMap(c=>[c?.covenant_id,c?.tx_id,c?.txid]),
      ...(Array.isArray(row.instances)?row.instances:[]).flatMap(c=>[c?.covenant_id,c?.txid])]
      .map(normalized).join(' ');
    const created = Number.isSafeInteger(p.created_at) && p.created_at > 0 ? p.created_at : 0;
    entries.push({row,creator,id:p.id,name:normalized(name),text,created});
  }
  return entries;
}
export function selectEvents(index, filters, saved) {
  const tokens = normalized(filters.query).trim().split(/\s+/).filter(Boolean);
  const hits = index.filter(x => (!filters.saved || saved?.has(x.id)) &&
    (!filters.creator || filters.creator === x.creator) && tokens.every(t => x.text.includes(t)));
  if (filters.order === 'recent') hits.sort((a,b) => b.created - a.created || compare(a.id,b.id));
  if (filters.order === 'name') hits.sort((a,b) => compare(a.name,b.name) || compare(a.id,b.id));
  return hits;
}

export const SAVED_EVENTS = 'covex.saved-events.v1.mainnet';
export function savedEvents(host=globalThis) {
  try {
    const raw = host.localStorage.getItem(SAVED_EVENTS);
    if (raw === null) return new Set();
    if (raw.length > MAX_SAVED * 70) return null;
    const ids = JSON.parse(raw);
    if (Array.isArray(ids) && ids.length <= MAX_SAVED && ids.every(id64)) return new Set(ids);
  } catch { /* disabled or unreadable browser storage */ }
  return null;
}
export function saveEvent(id, add, host=globalThis) {
  const ids = savedEvents(host);
  if (!ids || !id64(id)) throw new Error('Saved events are unavailable in this browser.');
  if (add) ids.add(id);
  else ids.delete(id);
  if (ids.size > MAX_SAVED) throw new Error('Remove a saved event before adding another.');
  try { host.localStorage.setItem(SAVED_EVENTS, JSON.stringify([...ids])); }
  catch { throw new Error('This browser could not save your change.'); }
  return ids;
}
