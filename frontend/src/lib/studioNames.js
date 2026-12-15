// Host-side .k reads for Studio NamesBoard and Covex.names.
// Lookup goes through same-origin /api/dotk. A 404 on a name is not proof it is free.

import { classifyDotk, DOTK_NOT_A_NAME } from './dotkName.js';
import { friendlyError, hallQuote, loadSnapshot, readClient } from './dotkHall.js';
import { POSTED_TIERS, venueLine } from './dotkVenue.js';

export function normalizeDotkInput(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return s.toLowerCase().endsWith('.k') ? s : `${s}.k`;
}

export function parseStudioName(raw) {
  const classified = classifyDotk(normalizeDotkInput(raw));
  if (!classified) return { ok: false, reason: DOTK_NOT_A_NAME };
  return classified;
}

export function nameKindLabel(kind) {
  if (kind === 'free') return 'Free';
  if (kind === 'pending') return 'Pending';
  if (kind === 'active' || kind === 0 || kind === 2) return 'Taken';
  if (kind === 'ownerUnknown') return 'Taken';
  if (kind === 1) return 'Pending';
  return '';
}

export function nameIsFree(kind) {
  return kind === 'free';
}

export function nameIsPending(kind) {
  return kind === 'pending' || kind === 1;
}

export function nameIsTaken(kind) {
  return Boolean(kind) && !nameIsFree(kind);
}

export async function readStudioName(raw, { creatorAddress, quote = true } = {}) {
  const classified = parseStudioName(raw);
  if (!classified.ok) return classified;
  if (classified.kind === 'subname') {
    return {
      ok: true,
      classified,
      lookup: null,
      quote: null,
      note: 'Look up the parent name to inscribe. Subnames are records the owner of that name sets.',
    };
  }
  const dotk = readClient();
  const lookup = await dotk.lookup(classified.parent);
  const kind = lookup?.kind;
  let quoted = null;
  if (quote && nameIsFree(kind)) {
    quoted = await dotk.quote(classified.parent);
  }
  return {
    ok: true,
    classified,
    lookup,
    quote: quoted ? hallQuote(quoted, creatorAddress) : null,
  };
}

export async function readStudioNameSafe(raw, opts) {
  try {
    return await readStudioName(raw, opts);
  } catch (error) {
    const classified = parseStudioName(raw);
    return {
      ok: false,
      classified: classified.ok ? classified : null,
      reason: friendlyError(error),
    };
  }
}

export function suggestStudioNames(query, deeds, limit = 8) {
  const q = String(query || '').trim().toLowerCase().replace(/\.k$/, '');
  if (!q) return [];
  const rows = Array.isArray(deeds) ? deeds : [];
  const hits = [];
  for (const row of rows) {
    const name = String(row?.name || '');
    if (!name.startsWith(q)) continue;
    hits.push({ name, kind: row.kind });
    if (hits.length >= limit) break;
  }
  return hits;
}

export function featuredStudioNames(raw, deeds) {
  const wanted = String(raw || '')
    .split(/[,\s]+/)
    .map((item) => item.trim().toLowerCase().replace(/\.k$/, ''))
    .filter(Boolean);
  const known = new Map(
    (Array.isArray(deeds) ? deeds : []).map((row) => [String(row?.name || ''), row]),
  );
  return wanted.map((name) => {
    const row = known.get(name);
    return {
      name,
      kind: row ? (row.kind ?? 'active') : '',
      taken: Boolean(row),
    };
  });
}

export async function readStudioDirectory() {
  const body = await loadSnapshot();
  const deeds = Array.isArray(body?.deeds) ? body.deeds : [];
  return {
    ok: true,
    registered: deeds.length,
    names: deeds.map((row) => String(row?.name || '')).filter(Boolean),
  };
}

export function studioPriceTable(creatorAddress) {
  return {
    ok: true,
    tiers: POSTED_TIERS,
    venue: venueLine(creatorAddress),
  };
}
