// Per-route browser tab and share titles (owner t95u).
// Every title is "Page · Covex" (or more parts), using a middle dot, never a dash.
// Event sites pass their own name so a new event gets a title automatically.

export const SITE_NAME = 'Covex';
export const TITLE_DOT = ', ';

export function pageTitle(...parts) {
  const bits = [];
  for (const part of parts) {
    const s = part == null ? '' : String(part).trim();
    if (!s) continue;
    if (s === SITE_NAME && bits[bits.length - 1] === SITE_NAME) continue;
    bits.push(s);
  }
  if (!bits.length) return SITE_NAME;
  if (bits[bits.length - 1] !== SITE_NAME) bits.push(SITE_NAME);
  return bits.join(TITLE_DOT);
}

let override = null;
const listeners = new Set();

export function getPageTitleOverride() {
  return override;
}

export function subscribePageTitle(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Event sites, instance pages, Details and overlays call this. Pass parts without "Covex". */
export function setPageTitleOverride(parts, description) {
  const list = Array.isArray(parts) ? parts.filter((p) => p != null && String(p).trim()) : [];
  override = list.length || description ? { parts: list, description: description || '' } : null;
  listeners.forEach((fn) => fn(override));
}

export function clearPageTitleOverride() {
  override = null;
  listeners.forEach((fn) => fn(null));
}
