import { exploreMainnet, exploreRowId, matchesExploreOutput } from './explorePageKey.js';
// Work on the already-approved, loaded public rows. The index may be partial,
// so a miss here says nothing about the existence of a contract elsewhere.
import { decodeKaspaAddress } from './multiparty/kaspaAddress.js';

const id64 = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const field = s => typeof s === 'string' ? s.slice(0, 2048) : '';
const normalized = s => field(s).normalize('NFKC').toLowerCase().replace(/[_-]/g, ' ');
const QUERY_LIMIT = 512;
const MAX_SAVED = 250;

// An Explore filter carries only public text and an optional public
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
  const params = new URLSearchParams(hash.startsWith('#events?') && hash.length <= 6144 ? hash.slice(8) : '');
  const query = params.get('q') || '';
  if (query.length > QUERY_LIMIT) return {query:'', creator:'', saved:false};
  return {query:query.replace(/[\r\n\t]/g,' '),
    creator:mainnetCreator(params.get('by')),saved:false,
    ...(params.get('view')==='ended'?{ended:true}:{})};
}
export function eventFilterLink({query,creator,saved,ended}) {
  if (saved) return null;
  const params = new URLSearchParams();
  if (ended) params.set('view','ended');
  if (field(query).trim()) params.set('q',query.trim().slice(0,QUERY_LIMIT));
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
    const text = [name,rec?.summary,rec?.description,rec?.kind?.title,rec?.kind?.name,rec?.kind?.id,rec?.kind?.slug,p.id,creator,
      ...[...(Array.isArray(rec?.contracts)?rec.contracts:[]),...(Array.isArray(rec?.roots)?rec.roots:[])]
        .flatMap(c=>[c?.covenant_id,c?.tx_id,c?.txid,c?.address]),
      ...(Array.isArray(row.instances)?row.instances:[]).flatMap(c=>[c?.covenant_id,c?.txid,c?.address])]
      .map(normalized).join(' ');
    entries.push({row,creator,id:p.id,text});
  }
  return entries;
}
export function selectEvents(index, filters, saved) {
  const query = normalized(filters.query).trim();
  const tokens = query.split(/\s+/).filter(Boolean);
  const output = /^(?:0x)?[0-9a-f]{64}:/.test(query) ? query.replace(/^0x/, '') : '';
  return index.filter(x => (!filters.saved || saved?.has(x.id)) &&
    (!filters.creator || filters.creator === x.creator) &&
    (output ? matchesExploreOutput(x.row, output) : tokens.every(t => x.text.includes(t))));
}

// Count the complete public set before limiting the number of mounted cards.
export function listingCount(total, matches, filtered, count=String) {
  // Owner: next to the Explore search bar, show how many live events there are.
  const noun = total === 1 ? 'live event' : 'live events';
  return (filtered ? count(matches)+' of ' : '') + count(total)+' '+noun;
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

function listingRowKey(row) {
  const id = row?.tx_id;
  if (typeof id !== 'string' || !id.trim()) throw new Error('Missing covenant ID');
  const key = exploreRowId(row);
  if (!key || id !== id.trim()) throw new Error('Invalid covenant ID');
  return key;
}

// A page may overlap its predecessor when new entries arrive. De-duplicate
// both the previous slice and each received page by output, preserving order.
export function mergeListingRows(previous, incoming) {
  const seen = new Set();
  return [...previous,...incoming].filter(row => {
    const key = listingRowKey(row);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function listingPage(body, offset, limit, network) {
  const rows = body?.covenants, total = body?.total;
  if (body?.error || !Array.isArray(rows) || rows.length > limit ||
      ((offset > 0 || body.offset !== undefined) && body.offset !== offset) ||
      !Number.isSafeInteger(total) || total < 0 ||
      (body.network !== undefined && body.network !== network) ||
      rows.some(row=>row?.network !== undefined && row.network !== network &&
        !(network === 'mainnet' && exploreMainnet(row.network))) ||
      rows.length !== Math.min(limit, Math.max(0, total - offset)))
    throw new Error('Inconsistent listing page');
  return { rows:mergeListingRows([],rows), total, more:offset + rows.length < total };
}
