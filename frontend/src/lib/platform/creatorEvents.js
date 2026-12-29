// creatorEvents.js. Events deployed from Studio join Explore's one events
// list as ordinary rows: the same tier rules (the creator's paid window), the same TVL (locked KAS
// in the event's coins) and the same newest first tie break as every other event. Nothing a
// creator sends sets a position, a slot or a URL: the URL comes from the event id Covex assigns.
import { kasText, phaseOf, stateOf } from './kindView.js';
import { instanceAmount } from './eventCoins.js';
import { safeUint, uint64 } from '../exactUint.js';
import { exactKasFromSompi } from '../deployQuote.js';

export const eventPath = (id, covenantId = '') => `/studio/c/${String(id).toLowerCase()}${covenantId ? `/${String(covenantId).toLowerCase()}` : ''}`;
export const isEventId = (v) => /^[0-9a-f]{64}$/.test(String(v || '').toLowerCase());

/** Locked sompi across the event's unspent coins. */
export function lockedSompi(instances) {
  if (!Array.isArray(instances)) return null;
  let total = 0n;
  const seen = new Set();
  for (const coin of instances) {
    if (!coin || coin.unspent_from || typeof coin.unspent !== 'boolean') return null;
    // Legacy preview data can lack both fields. Never guess a missing index.
    if ('txid' in coin || 'index' in coin) {
      const index = safeUint(coin.index);
      if (typeof coin.txid !== 'string' || !/^[a-f0-9]{64}$/i.test(coin.txid) ||
          index === null || index > 0xffffffff) return null;
      const key = coin.txid.toLowerCase() + ':' + index;
      if (seen.has(key)) return null;
      seen.add(key);
    }
    if (!coin.unspent) continue;
    const value = instanceAmount(coin);
    if (value === null) return null;
    total += value;
  }
  return uint64(total);
}

export function creatorBalanceFields(value) {
  const sompi = uint64(value);
  return sompi === null
    ? { sompi: null, tvl_kas: null, coinsUnread: true }
    : { sompi: String(sompi), tvl_kas: exactKasFromSompi(sompi) };
}

/** Open, live and done counts from the event's own declared phases. */
export function eventCounts(project, instances) {
  const counts = { open: 0, live: 0, done: 0 };
  const kind = project?.record?.kind;
  for (const inst of instances || []) {
    if (!inst || (kind?.instance && inst.contract !== kind.instance)) continue;
    const ph = phaseOf(kind, stateOf(project, inst), inst);
    if (ph) counts[ph] += 1;
  }
  return counts;
}

/** One Explore row, shaped like every other row the shared sort reads. */
export function creatorEventRow(project, instances) {
  const sompi = lockedSompi(instances);
  if (!Array.isArray(instances)) instances = [];
  return {
    kind: 'creator_event',
    project,
    instances,
    creator_address: String(project?.owner_address || ''),
    ...creatorBalanceFields(sompi),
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
  const value = row.coinsUnread ? null : uint64(row.sompi);
  const balance = value === null ? 'Balance unavailable' : `${kasText(value)} locked`;
  const status = line && count ? `${line}, ${count}` : line || count || balance;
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

/**
 * The newer event with the same name, if this one was replaced by it. Only an event that an old
 * signed unlist took off the list counts as replaced, so two unrelated events that share a name
 * are not called versions of each other.
 */
export function replacedByNewer(project, projects) {
  if (!project || !(project.hidden || project.unlisted)) return null;
  const name = eventName(project);
  if (!name) return null;
  const created = Number(project.created_at || 0);
  const newer = (projects || [])
    .filter((p) => p && p.id !== project.id && eventName(p) === name && Number(p.created_at || 0) > created && !(p.hidden || p.unlisted))
    .sort((a, b) => Number(b.created_at || 0) - Number(a.created_at || 0));
  return newer[0] || null;
}

/**
 * The honest line Covex adds to a card of an older or finished event, or '' for a current open event.
 * spent: the event is in the Spent tab.
 */
export function eventListNote(row, projects, spent) {
  const p = row?.project || {};
  const newer = replacedByNewer(p, projects);
  const held = row?.coinsUnread ? null : uint64(row?.sompi);
  if (spent) {
    if (newer) return 'Spent. Replaced by a newer version.';
    return 'Spent. Every coin of this event is spent.';
  }
  if (newer && held) return `Replaced by a newer version. Still holds ${kasText(held)} until its own covenant rules release it.`;
  if (newer) return 'Replaced by a newer version.';
  return '';
}
