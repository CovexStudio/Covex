// Studio draft persistence.
//
// WHY THIS EXISTS
// Publishing a Studio page costs ONE WALLET SIGNATURE (lib/ownership.js fetches a
// server challenge and asks the wallet to sign it), so the Studio cannot autosave to
// the server the way an ordinary page builder does: every keystroke would raise a
// wallet prompt. The consequence before this module existed was that the entire canvas
// lived in one in-memory ref until the creator pressed Publish, with no beforeunload
// guard and no dirty flag anywhere. Twenty minutes of design work, one click on "Back
// to covenant", and it was gone with no warning and no way back.
//
// So the draft is kept LOCALLY, on this device, and never sent anywhere. It costs no
// signature, survives a reload or a closed tab, and is dropped the moment the same
// content reaches the server through a real publish.
//
// PRIVACY: a draft is page layout and copy the creator typed. It never contains keys,
// secrets, signatures or the redeem script. It is written to this browser only.

const PREFIX = 'covex.studio.draft.';

// localStorage limits are per-origin and small (typically 5MB across the whole site).
// A Puck tree of ordinary size is a few KB; a tree carrying inlined data: URIs in image
// blocks can be far larger. Refuse to store past this ceiling rather than throwing a
// QuotaExceededError that would take the editor down with it.
const MAX_DRAFT_BYTES = 512 * 1024;
export const STUDIO_DRAFT_SCHEMA = 'covex-studio-draft-v1';

const key = (covenantId) => `${PREFIX}${covenantId}`;

/** localStorage, or null where it is unavailable (private mode, disabled storage, SSR). */
function store() {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

/** Stable JSON for comparing two Puck trees. Key order is preserved by JSON.stringify
 *  for objects built the same way, which is enough to answer "did this change?" without
 *  pulling in a deep-equal dependency. A false "changed" costs one harmless draft write. */
export function serializePage(data) {
  try {
    return JSON.stringify(data ?? null);
  } catch {
    return null;
  }
}

/** True when the editor tree differs from the tree currently published on the server. */
export function pageDiffers(a, b) {
  const sa = serializePage(a);
  const sb = serializePage(b);
  if (sa === null || sb === null) return false;
  return sa !== sb;
}

/**
 * Write a draft for this covenant. Returns true when it was stored.
 * Silently declines (returning false) when storage is unavailable, when the tree is
 * unserializable, or when it exceeds MAX_DRAFT_BYTES. A declined write is not an error
 * the creator needs to see on every keystroke; the caller surfaces the capability once.
 */
export function saveDraft(covenantId, data) {
  if (!covenantId) return false;
  const s = store();
  if (!s) return false;
  const body = serializePage(data);
  if (body === null) return false;
  const payload = `{"savedAt":${Date.now()},"data":${body}}`;
  if (payload.length > MAX_DRAFT_BYTES) return false;
  try {
    s.setItem(key(covenantId), payload);
    return true;
  } catch {
    // Quota exhausted or storage refused the write. The in-memory tree is unaffected.
    return false;
  }
}

/**
 * Read this covenant's draft, or null when there is none or it cannot be parsed.
 * A malformed entry is removed rather than left to fail on every mount.
 * @returns {{savedAt: number, data: object} | null}
 */
export function loadDraft(covenantId) {
  if (!covenantId) return null;
  const s = store();
  if (!s) return null;
  let raw;
  try {
    raw = s.getItem(key(covenantId));
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    // A draft is only usable when it carries a real content array. Anything else is
    // a stale shape from an older build and is dropped rather than loaded blind.
    if (!parsed || typeof parsed !== 'object' || !parsed.data || !Array.isArray(parsed.data.content)) {
      clearDraft(covenantId);
      return null;
    }
    return { savedAt: Number(parsed.savedAt) || 0, data: parsed.data };
  } catch {
    clearDraft(covenantId);
    return null;
  }
}

/** Drop this covenant's draft. Called after a successful publish, and when the creator
 *  explicitly discards the recovered draft. */
export function clearDraft(covenantId) {
  if (!covenantId) return;
  const s = store();
  if (!s) return;
  try {
    s.removeItem(key(covenantId));
  } catch {
    /* nothing to do; the draft is advisory */
  }
}

/** Short human phrasing of when a draft was written, for the recovery prompt.
 *  `now` is injectable so a test does not depend on the clock. */
export function draftAge(savedAt, now = Date.now()) {
  const ms = Math.max(0, now - (Number(savedAt) || 0));
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'} ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

/** Build a portable, versioned backup. It contains only the visual page tree and
 * descriptive metadata; wallet material and signatures never enter this module. */
export function createStudioDraftExport(covenantId, revision, data, exportedAt = Date.now()) {
  if (!covenantId || !data || !Array.isArray(data.content)) {
    throw new Error('There is no valid Studio page to export.');
  }
  const payload = {
    schema: STUDIO_DRAFT_SCHEMA,
    covenantId,
    baseRevision: Number.isSafeInteger(revision) && revision >= 0 ? revision : 0,
    exportedAt,
    data,
  };
  const body = serializePage(payload);
  if (body === null || body.length > MAX_DRAFT_BYTES) {
    throw new Error('This Studio page is too large to export safely.');
  }
  return body;
}

/** Parse a portable backup for this exact covenant. Import never changes the
 * server revision: the next publish still uses the freshly loaded revision and
 * therefore conflicts safely if another tab changed the page. */
const HISTORY_PREFIX = 'covex.studio.revision.';
const MAX_LOCAL_REVISIONS = 8;

export function snapshotPublishedRevision(covenantId, revision, data) {
  if (!covenantId || !data) return false;
  const s = store();
  if (!s) return false;
  try {
    const keyName = `${HISTORY_PREFIX}${covenantId}`;
    const existing = JSON.parse(s.getItem(keyName) || '[]');
    const next = Array.isArray(existing) ? existing.filter((row) => row.revision !== revision) : [];
    next.push({ revision, savedAt: Date.now(), data });
    const trimmed = next.slice(-MAX_LOCAL_REVISIONS);
    s.setItem(keyName, JSON.stringify(trimmed));
    return true;
  } catch {
    return false;
  }
}

export function listPublishedRevisionSnapshots(covenantId) {
  const s = store();
  if (!s || !covenantId) return [];
  try {
    const rows = JSON.parse(s.getItem(`${HISTORY_PREFIX}${covenantId}`) || '[]');
    return Array.isArray(rows) ? rows.slice().sort((a, b) => b.revision - a.revision) : [];
  } catch {
    return [];
  }
}

export function loadPublishedRevisionSnapshot(covenantId, revision) {
  const s = store();
  if (!s || !covenantId) return null;
  try {
    const rows = JSON.parse(s.getItem(`${HISTORY_PREFIX}${covenantId}`) || '[]');
    return (Array.isArray(rows) ? rows : []).find((row) => row.revision === revision) || null;
  } catch {
    return null;
  }
}

export function parseStudioDraftExport(text, expectedCovenantId) {
  if (typeof text !== 'string' || text.length > MAX_DRAFT_BYTES) {
    throw new Error('The selected Studio backup is invalid or too large.');
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('The selected file is not a valid Studio backup.');
  }
  if (
    !parsed
    || parsed.schema !== STUDIO_DRAFT_SCHEMA
    || parsed.covenantId !== expectedCovenantId
    || !parsed.data
    || !Array.isArray(parsed.data.content)
    || !parsed.data.root
    || typeof parsed.data.root !== 'object'
  ) {
    throw new Error('This backup does not belong to this covenant or has an unsupported format.');
  }
  return {
    data: parsed.data,
    baseRevision: Number.isSafeInteger(parsed.baseRevision) && parsed.baseRevision >= 0
      ? parsed.baseRevision
      : 0,
    exportedAt: Number(parsed.exportedAt) || 0,
  };
}
