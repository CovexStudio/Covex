// Editor and deploy-form draft. Session storage only, and only the fields a
// reload is allowed to bring back. The wallet key, a seed, and a hashlock
// preimage are never written here. A compiled-lock selection is not restored:
// that target stays disarmed until a fresh engine pass.

const SANDBOX_KEY = 'covex.sandbox.draft.v1';
const STUDIO_KEY = 'covex.studio.draft.v1';
const MAX_SOURCE = 100000;

function box() {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function clip(value, max) {
  return (typeof value === 'string' ? value : '').slice(0, max);
}

export function readSandboxDraft() {
  const store = box();
  if (!store) return null;
  try {
    const parsed = JSON.parse(store.getItem(SANDBOX_KEY) || 'null');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const lockId = clip(parsed.lockId, 64);
    return {
      source: clip(parsed.source, MAX_SOURCE),
      stake: clip(parsed.stake, 24),
      lockId: lockId === 'compiled' ? '' : lockId,
    };
  } catch {
    return null;
  }
}

export function writeSandboxDraft(partial) {
  const store = box();
  if (!store || !partial || typeof partial !== 'object') return;
  const prev = readSandboxDraft() || { source: '', stake: '', lockId: '' };
  const lockId = partial.lockId !== undefined ? clip(partial.lockId, 64) : prev.lockId;
  const next = {
    source: partial.source !== undefined ? clip(partial.source, MAX_SOURCE) : prev.source,
    stake: partial.stake !== undefined ? clip(partial.stake, 24) : prev.stake,
    lockId: lockId === 'compiled' ? '' : lockId,
  };
  store.setItem(SANDBOX_KEY, JSON.stringify(next));
}

export function readStudioDraft(id) {
  const store = box();
  const key = clip(id, 240);
  if (!store || !key) return '';
  try {
    const parsed = JSON.parse(store.getItem(STUDIO_KEY) || 'null');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return '';
    return clip(parsed[key], MAX_SOURCE);
  } catch {
    return '';
  }
}

export function writeStudioDraft(id, source) {
  const store = box();
  const key = clip(id, 240);
  if (!store || !key) return;
  let parsed = {};
  try {
    const current = JSON.parse(store.getItem(STUDIO_KEY) || '{}');
    if (current && typeof current === 'object' && !Array.isArray(current)) parsed = current;
  } catch {
    parsed = {};
  }
  const text = clip(source, MAX_SOURCE);
  if (!text) delete parsed[key];
  else parsed[key] = text;
  store.setItem(STUDIO_KEY, JSON.stringify(parsed));
}
