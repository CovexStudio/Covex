// Safe localStorage quota management for Covex Studio.
// Evicts only rebuildable local IDE caches and old/published workspace drafts.
// Never touches auth/session, wallet-connection, funding receipts, or covex:my-covenants.

const DRAFT_PREFIX = 'covex:studio-draft:';
const EDITOR_PREFIX = 'covex.mainnet.editor.v1:';
const SIL_PREFIX = 'covex:studio-sil:';
const LEGACY_CODE_PREFIX = 'covex.studio.code.';
const LEGACY_SESSION_PREFIX = 'covex.studio.session.';
const DRAFTS_LIST_KEY = 'covex:studio-drafts';
const MY_COVENANTS_KEY = 'covex:my-covenants';
const COMPILE_HISTORY_KEY = 'covex:compile-history';

const PROTECTED_PATTERNS = [
  /^covex:studio-session$/i,
  /^covex\.mainnet\.genesis\.v1:/i,
  /^covex:studio-funding:/i,
  /^covex:my-covenants$/i,
  /wallet|hosted|connected|session|token|auth|secret|consent|legal/i,
];

export function isQuotaError(err) {
  if (!err) return false;
  const name = String(err.name || '');
  const msg = String(err.message || '');
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    err.code === 22 ||
    err.code === 1014 ||
    /quota|storage.*full|exceeded/i.test(msg)
  );
}

export function isProtectedStorageKey(key) {
  const k = String(key || '');
  if (!k) return true;
  // Legacy Studio code/session draft keys are explicitly evictable caches, not auth sessions.
  if (k.startsWith(LEGACY_CODE_PREFIX) || k.startsWith(LEGACY_SESSION_PREFIX)) return false;
  return PROTECTED_PATTERNS.some((re) => re.test(k));
}

function listKeys(storage) {
  if (!storage || typeof storage.length !== 'number' || typeof storage.key !== 'function') return [];
  const keys = [];
  for (let i = 0; i < storage.length; i += 1) {
    try {
      const k = storage.key(i);
      if (typeof k === 'string') keys.push(k);
    } catch { /* ignore */ }
  }
  return keys;
}

export function storageUsageChars(storage) {
  if (!storage || typeof storage.getItem !== 'function') return 0;
  let total = 0;
  for (const k of listKeys(storage)) {
    try {
      const v = storage.getItem(k);
      total += k.length + (typeof v === 'string' ? v.length : 0);
    } catch { /* ignore */ }
  }
  return total;
}

function readKnownIds(storage) {
  const funded = new Set();
  const mine = new Set();
  try {
    const rows = JSON.parse(storage.getItem(MY_COVENANTS_KEY) || '[]');
    if (Array.isArray(rows)) {
      for (const r of rows) {
        if (r?.covenant_id) { funded.add(String(r.covenant_id).toLowerCase()); mine.add(String(r.covenant_id).toLowerCase()); }
        if (r?.txid) { funded.add(String(r.txid).toLowerCase()); mine.add(String(r.txid).toLowerCase()); }
        if (r?.draft_id) funded.add(String(r.draft_id).toLowerCase());
      }
    }
  } catch { /* ignore */ }
  try {
    const drafts = JSON.parse(storage.getItem(DRAFTS_LIST_KEY) || '[]');
    if (Array.isArray(drafts)) {
      for (const d of drafts) {
        if (d?.funded_as) {
          if (d?.id) funded.add(String(d.id).toLowerCase());
          funded.add(String(d.funded_as).toLowerCase());
        }
      }
    }
  } catch { /* ignore */ }
  return { funded, mine };
}

function rankEvictable(storage, { protectKeys = [], protectIds = [], onlyPublishedOrFunded = false } = {}) {
  const pKeys = new Set(protectKeys);
  const pIds = new Set(Array.from(protectIds, (x) => String(x || '').toLowerCase()).filter(Boolean));
  const { funded, mine } = readKnownIds(storage);
  const out = [];

  for (const k of listKeys(storage)) {
    if (pKeys.has(k) || isProtectedStorageKey(k)) continue;
    let raw = '';
    try { raw = storage.getItem(k) || ''; } catch { continue; }
    const size = k.length + raw.length;

    if (k.startsWith(DRAFT_PREFIX)) {
      const id = k.slice(DRAFT_PREFIX.length).toLowerCase();
      if (pIds.has(id)) continue;
      let at = 0;
      let published = false;
      try {
        const parsed = JSON.parse(raw);
        at = Number(parsed?.at) || 0;
        published = Boolean(parsed?.meta?.event_id);
      } catch { /* corrupt draft cache is evictable */ }
      const isFunded = funded.has(id);
      if (onlyPublishedOrFunded && !published && !isFunded) continue;
      // Tier 1: already published/funded workspace file caches (recoverable from server/cloud)
      // Tier 3: unfunded local workspace file caches
      out.push({ key: k, tier: published || isFunded ? 1 : 3, at, size });
      continue;
    }

    if (k.startsWith(COMPILE_HISTORY_KEY)) {
      out.push({ key: k, tier: 0, at: 0, size });
      continue;
    }

    if (k.startsWith(SIL_PREFIX)) {
      const id = k.slice(SIL_PREFIX.length).toLowerCase();
      if (pIds.has(id)) continue;
      out.push({ key: k, tier: 0, at: 0, size });
      continue;
    }

    if (k.startsWith(LEGACY_CODE_PREFIX) || k.startsWith(LEGACY_SESSION_PREFIX)) {
      const id = k.slice(k.lastIndexOf('.') + 1).toLowerCase();
      if (pIds.has(id)) continue;
      out.push({ key: k, tier: 1, at: 0, size });
      continue;
    }

    if (k.startsWith(EDITOR_PREFIX)) {
      const txid = k.slice(EDITOR_PREFIX.length).toLowerCase();
      if (pIds.has(txid)) continue;
      const alreadyAccepted = mine.has(txid);
      if (onlyPublishedOrFunded && !alreadyAccepted) continue;
      let at = 0;
      try { at = Number(JSON.parse(raw)?.saved_at) || 0; } catch { /* ignore */ }
      // Tier 0 if already accepted in my-covenants; Tier 4 (last resort) if unresolved
      out.push({ key: k, tier: alreadyAccepted ? 0 : 4, at, size });
    }
  }

  out.sort((a, b) => (a.tier - b.tier) || (a.at - b.at) || (b.size - a.size));
  return out;
}

function pruneFundedDraftListEntries(storage, protectIds = []) {
  const pIds = new Set(Array.from(protectIds, (x) => String(x || '').toLowerCase()).filter(Boolean));
  try {
    const raw = storage.getItem(DRAFTS_LIST_KEY);
    if (!raw) return 0;
    const rows = JSON.parse(raw);
    if (!Array.isArray(rows)) return 0;
    const kept = rows.filter((d) => !d?.funded_as || pIds.has(String(d?.id || '').toLowerCase()));
    if (kept.length === rows.length) return 0;
    const next = JSON.stringify(kept);
    storage.setItem(DRAFTS_LIST_KEY, next);
    return Math.max(0, raw.length - next.length);
  } catch {
    return 0;
  }
}

export function setItemWithEviction(storage, key, value, { protectKeys = [], protectIds = [] } = {}) {
  if (!storage || typeof storage.setItem !== 'function') return { ok: false, evicted: [] };
  const text = String(value);
  try {
    storage.setItem(key, text);
    return { ok: true, evicted: [] };
  } catch (err) {
    if (!isQuotaError(err) && typeof storage.length !== 'number') {
      return { ok: false, evicted: [] };
    }
  }

  const evicted = [];
  const candidates = rankEvictable(storage, {
    protectKeys: [key, ...protectKeys],
    protectIds,
    onlyPublishedOrFunded: false,
  });

  for (const c of candidates) {
    if (typeof storage.removeItem !== 'function') break;
    try {
      storage.removeItem(c.key);
      evicted.push(c.key);
    } catch { continue; }
    try {
      storage.setItem(key, text);
      return { ok: true, evicted };
    } catch { /* keep evicting */ }
  }

  if (key !== DRAFTS_LIST_KEY) {
    const freed = pruneFundedDraftListEntries(storage, protectIds);
    if (freed > 0) {
      evicted.push(DRAFTS_LIST_KEY + ':funded');
      try {
        storage.setItem(key, text);
        return { ok: true, evicted };
      } catch { /* still full */ }
    }
  }

  return { ok: false, evicted };
}

export function pruneOldStudioDrafts(storage, { protectIds = [], thresholdChars = 2_600_000, targetChars = 1_800_000 } = {}) {
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.removeItem !== 'function') {
    return { pruned: [], freedChars: 0, beforeChars: 0, afterChars: 0 };
  }
  const beforeChars = storageUsageChars(storage);
  if (beforeChars <= thresholdChars) {
    return { pruned: [], freedChars: 0, beforeChars, afterChars: beforeChars };
  }

  let current = beforeChars;
  const pruned = [];

  const listFreed = pruneFundedDraftListEntries(storage, protectIds);
  if (listFreed > 0) {
    current = Math.max(0, current - listFreed);
    pruned.push(DRAFTS_LIST_KEY + ':funded');
  }

  const candidates = rankEvictable(storage, { protectIds, onlyPublishedOrFunded: true });
  for (const c of candidates) {
    if (current <= targetChars) break;
    try {
      storage.removeItem(c.key);
      current = Math.max(0, current - c.size);
      pruned.push(c.key);
    } catch { /* continue */ }
  }

  const afterChars = storageUsageChars(storage);
  return { pruned, freedChars: Math.max(0, beforeChars - afterChars), beforeChars, afterChars };
}

export function clearOldLocalDrafts(storage, { protectIds = [] } = {}) {
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.removeItem !== 'function') {
    return { removedCount: 0, freedChars: 0 };
  }
  const beforeChars = storageUsageChars(storage);
  let removedCount = 0;

  const listFreed = pruneFundedDraftListEntries(storage, protectIds);
  if (listFreed > 0) removedCount += 1;

  const candidates = rankEvictable(storage, { protectIds, onlyPublishedOrFunded: false });
  for (const c of candidates) {
    // Keep unresolved editor snapshots during manual draft cleanup so an in-flight funding recovery stays intact.
    if (c.key.startsWith(EDITOR_PREFIX) && c.tier >= 4) continue;
    try {
      storage.removeItem(c.key);
      removedCount += 1;
    } catch { /* continue */ }
  }

  const afterChars = storageUsageChars(storage);
  return { removedCount, freedChars: Math.max(0, beforeChars - afterChars) };
}
