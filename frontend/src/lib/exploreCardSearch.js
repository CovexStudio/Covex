// exploreCardSearch.js (Covex.studio). Explore keyword search must find the cards the
// grid already shows. The grid is built from the live reads (templates, Studio events, the
// /api/explore/events allowlist), so this filters those same rows and keeps no list of its own.
// It reads each card's title, kind and description and nothing else.
import { explorePageKey, exploreRowId, matchesExploreOutput } from './explorePageKey.js';
import { SITE_COPY, kindLabel } from '../sites/siteKinds.js';

const words = (v) => String(v ?? '').toLowerCase().replace(/[_-]+/g, ' ').replace(/[^a-z0-9.$ ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** The words one grid row can be found by: title, kind and description. */
export function exploreCardText(item, { nameOf, descriptionOf } = {}) {
  if (!item) return '';
  const parts = [];
  if (item.kind === 'event_template') {
    const g = item.game || {};
    parts.push(g.title, g.key, kindLabel(g.key), g.lede, g.kicker, g.description, SITE_COPY[g.key]?.hero);
  } else if (item.kind === 'creator_event') {
    const rec = item.project?.record || {};
    parts.push(rec.name, rec.kind?.title, rec.kind?.id, rec.kind?.name, rec.summary, rec.description);
  } else if (item.kind === 'covenant') {
    const c = item.covenant || {};
    parts.push(nameOf ? nameOf(c) : '', descriptionOf ? descriptionOf(c) : '', c.covenant_type, c.redeem_kind);
  }
  return words(parts.filter(Boolean).join(' '));
}

const HEX_PREFIX = /^[0-9a-f]{4,64}$/;

export function exploreCardIds(item) {
  if (!item) return [];
  const out = [];
  const push = (v) => { const key = explorePageKey(v)?.key; if (key) out.push(key); };
  if (item.kind === 'creator_event') {
    const p = item.project || {};
    push(p.id);
    for (const r of p.record?.roots || p.roots || []) { push(r?.covenant_id); push(r?.txid); push(r?.tx_id); }
    for (const inst of item.instances || []) { push(inst?.covenant_id); push(inst?.genesis_covenant_id); push(inst?.tx_id); push(inst?.txid); push(inst?.current_coin?.tx_id); }
  } else if (item.kind === 'covenant') {
    const c = item.covenant || {};
    push(exploreRowId(c)); push(c.genesis_covenant_id); push(c.covenant_id);
  } else if (item.kind === 'event_template') {
    for (const inst of [...(item.game?.waiting || []), ...(item.game?.active || []), ...(item.game?.finished || [])]) push(inst?.covenant_id);
  }
  return [...new Set(out)];
}

export function exploreIdPrefix(query) {
  const t = String(query ?? '').trim().toLowerCase().replace(/^0x/, '');
  return HEX_PREFIX.test(t) ? t : '';
}

/** Every word the visitor typed must appear in the card's words, or the typed hex starts one of its ids. */
export function exploreCardMatches(item, query, helpers) {
  const raw = String(query ?? '').trim().toLowerCase().replace(/^0x/, '');
  if (/^[0-9a-f]{64}:/.test(raw) || (item?.kind === 'covenant' && /^[0-9a-f]{64}$/.test(raw))) {
    return matchesExploreOutput(item, raw);
  }
  const prefix = exploreIdPrefix(raw);
  if (prefix && exploreCardIds(item).some((id) => id.startsWith(prefix))) return true;
  const terms = words(query).split(' ').filter(Boolean);
  if (!terms.length) return false;
  const text = exploreCardText(item, helpers);
  return terms.every((t) => text.includes(t));
}

/** The shown cards that match, in grid order. Covenant cards the search already lists are left out. */
export function exploreCardHits(items, query, helpers, skipIds = new Set()) {
  return (Array.isArray(items) ? items : []).filter((item) => {
    if (item?.kind === 'covenant' && skipIds.has(exploreRowId(item.covenant))) return false;
    return exploreCardMatches(item, query, helpers);
  });
}
