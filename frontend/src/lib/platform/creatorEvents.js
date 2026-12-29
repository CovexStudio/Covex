// creatorEvents.js. Events deployed from Studio join Explore's one events
// list as ordinary rows: the same tier rules (the creator's paid window), the same TVL (locked KAS
// in the event's coins) and the same newest first tie break as every other event. Nothing a
// creator sends sets a position, a slot or a URL: the URL comes from the event id Covex assigns.
import { decodeKaspaAddress } from '../multiparty/kaspaAddress.js';
import { kasText, phaseOf, stateOf } from './kindView.js';

export const eventPath = (id, covenantId = '') => `/studio/c/${String(id).toLowerCase()}${covenantId ? `/${String(covenantId).toLowerCase()}` : ''}`;
export const isEventId = (v) => /^[0-9a-f]{64}$/.test(String(v || '').toLowerCase());

/** Locked sompi across the event's unspent coins. */
export function lockedSompi(instances) {
  let n = 0n;
  for (const i of instances || []) if (i && i.unspent !== false) { try { n += BigInt(i.value ?? 0); } catch { /* skip */ } }
  return n;
}

/** Open, live and done counts from the event's own declared phases. */
export function eventCounts(project, instances) {
  const counts = { open: 0, live: 0, done: 0 };
  const kind = project?.record?.kind;
  for (const inst of instances || []) {
    if (kind?.instance && inst.contract !== kind.instance) continue;
    const ph = phaseOf(kind, stateOf(project, inst), inst);
    if (ph) counts[ph] += 1;
  }
  return counts;
}

/** One Explore row, shaped like every other row the shared sort reads. */
export function creatorEventRow(project, instances = []) {
  const sompi = lockedSompi(instances);
  return {
    kind: 'creator_event',
    project,
    instances,
    creator_address: String(project?.owner_address || ''),
    tvl_kas: Number(sompi) / 1e8,
    sompi: Number(sompi),
    timestamp: Number(project?.created_at || 0),
    counts: eventCounts(project, instances),
  };
}

/** The card's status line and action, from the creator's own words and the live counts. */
export function eventCardFacts(row) {
  const p = row.project || {};
  const c = row.counts || { open: 0, live: 0, done: 0 };
  const line = String(p.record?.summary || p.record?.kind?.title || '').trim();
  const parts = [];
  if (c.open) parts.push(`${c.open} open`);
  if (c.live) parts.push(`${c.live} live`);
  const count = parts.join(', ');
  const status = line && count ? `${line}, ${count}` : line || count || `${kasText(BigInt(row.sompi || 0))} locked`;
  return { status, action: String(p.record?.kind?.action || '').trim() || 'Open', to: eventPath(p.id) };
}

// Explore Open and Spent for Studio events.
// Every event published through Studio is always on the list: in Open while any of its coins is
// unspent, in Spent once every coin it ever had is spent. A stored hidden flag from an old unlist
// is ignored. An event whose coins could not be read stays in Open, so nothing drops off the list.

/** The server says this project is a Studio publish with a passed site (listed_now). */
export function isListedStudioEvent(project) {
  return !!project && project.listed_now !== false;
}

/**
 * True only when the event's coins were read and every one of them is spent.
 * instances === null means the read failed or has not finished.
 */
export function eventIsSpent(instances) {
  if (!Array.isArray(instances) || instances.length === 0) return false;
  return instances.every((i) => i && i.unspent === false);
}

/**
 * only events whose covenant still holds KAS are listed. True when the coins were read
 * and at least one of them is unspent. A failed read (null) keeps the event, so a live event is never
 * lost from the list because of a read error.
 */
export function eventHoldsKas(instances) {
  // No coin records at all is not proof that the coins are spent, so the event stays.
  if (!Array.isArray(instances) || instances.length === 0) return true;
  return instances.some((i) => i && i.unspent !== false);
}

const eventName = (p) => String(p?.record?.name || p?.record?.kind?.title || '').trim().toLowerCase();

// Only a historical signed unlisting and a newer listing from the same
// publisher can establish this relationship. Titles alone have no authority.
export function replacedByNewer(project, projects) {
  const owner = project?.owner_address;
  const created = project?.created_at;
  const unlisted = project?.unlisted?.at;
  if (!Number.isSafeInteger(unlisted) || unlisted <= 0 ||
      !Number.isSafeInteger(created) || created <= 0 || typeof project.id !== 'string' || !isEventId(project.id) ||
      !Array.isArray(projects) || typeof owner !== 'string') return null;
  try {
    if (decodeKaspaAddress(owner).prefix !== 'kaspa') return null;
  } catch { return null; }
  const name = eventName(project);
  if (!name) return null;
  let latest = null;
  for (const p of projects) {
    if (p?.owner_address !== owner || typeof p.id !== 'string' || !isEventId(p.id) || p.id.toLowerCase() === project.id.toLowerCase() ||
        p.hidden || p.unlisted || !Number.isSafeInteger(p.created_at) ||
        p.created_at <= (latest?.created_at ?? created) || eventName(p) !== name) continue;
    latest = p;
  }
  return latest;
}

/**
 * The honest line Covex adds to a card of an older or finished event, or '' for a current open event.
 * spent: the event is in the Spent tab.
 */
export function eventListNote(row, projects, spent) {
  const p = row?.project || {};
  const newer = replacedByNewer(p, projects);
  const holds = BigInt(row?.sompi || 0) > 0n;
  if (spent) {
    if (newer) return 'Spent. Replaced by a newer version.';
    return 'Spent. Every coin of this event is spent.';
  }
  if (newer && holds) return `Replaced by a newer version. Still holds ${kasText(BigInt(row.sompi || 0))} until its own covenant rules release it.`;
  if (newer) return 'Replaced by a newer version.';
  return '';
}
