// Runtime stream increment 2: page routing with deep links. The state of a site that should survive
// a shared link or the back button lives in the event address as p.<key>=<value>, next to ?page=.
// The page opens its frame once per page; a change of values alone never reloads the frame.

export const PARAM_KEY = /^[A-Za-z0-9_-]{1,40}$/;
export const MAX_PARAMS = 16;
export const MAX_PARAM_VALUE = 200;

/** { ok, params, problem } for an object of route values. Values are kept as text. */
export function cleanParams(raw) {
  if (raw === undefined || raw === null) return { ok: true, params: {} };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, params: {}, problem: 'Route values are an object of names and text.' };
  const keys = Object.keys(raw);
  if (keys.length > MAX_PARAMS) return { ok: false, params: {}, problem: `A page keeps at most ${MAX_PARAMS} route values.` };
  const out = {};
  for (const k of keys) {
    if (!PARAM_KEY.test(k)) return { ok: false, params: {}, problem: 'A route name is 1 to 40 letters, digits, dashes or underscores.' };
    const v = raw[k];
    if (v === null || v === undefined || v === false) continue;
    const s = String(v);
    if (s.length > MAX_PARAM_VALUE) return { ok: false, params: {}, problem: `A route value is at most ${MAX_PARAM_VALUE} characters.` };
    out[k] = s;
  }
  return { ok: true, params: out };
}

/** The route values in an event address (the p.<key> entries). */
export function paramsFromSearch(search) {
  const out = {};
  let n = 0;
  for (const [k, v] of search.entries()) {
    if (!k.startsWith('p.')) continue;
    const name = k.slice(2);
    if (!PARAM_KEY.test(name) || v.length > MAX_PARAM_VALUE || n >= MAX_PARAMS) continue;
    out[name] = v;
    n += 1;
  }
  return out;
}

/** A copy of the address search with the route values replaced by `params`. */
export function withParams(search, params) {
  const next = new URLSearchParams(search);
  for (const k of [...next.keys()]) if (k.startsWith('p.')) next.delete(k);
  for (const [k, v] of Object.entries(params || {})) next.append(`p.${k}`, v);
  return next;
}

/** The query a site frame opens with: the route values, plain (?level=3), read by the site as location.search. */
export function frameQuery(params) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) q.append(k, v);
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** True when two sets of route values are the same. */
export const sameParams = (a, b) => {
  const ka = Object.keys(a || {});
  const kb = Object.keys(b || {});
  return ka.length === kb.length && ka.every((k) => (a || {})[k] === (b || {})[k]);
};

/** The shareable address of an event page with route values, from the event's own address. */
export function deepLink(origin, eventPath, page, params) {
  const q = new URLSearchParams();
  if (page) q.set('page', String(page).replace(/\.html$/, ''));
  for (const [k, v] of Object.entries(params || {})) q.append(`p.${k}`, v);
  const s = q.toString();
  return `${origin}${eventPath}${s ? `?${s}` : ''}`;
}

/**
 * The address to share for an event: /covenant/e/<id>, which link previews (X, Telegram) can read
 * and which sends a person on to the event page. The page and route values ride along.
 */
export function shareLink(origin, id, covenantId, page, params) {
  const q = new URLSearchParams();
  if (page) q.set('page', String(page).replace(/\.html$/, ''));
  for (const [k, v] of Object.entries(params || {})) q.append(`p.${k}`, v);
  const s = q.toString();
  return `${origin}/covenant/e/${String(id).toLowerCase()}${covenantId ? `/${String(covenantId).toLowerCase()}` : ''}${s ? `?${s}` : ''}`;
}

/** The share image of an event, generated from its cover. `path` is apiUrl('/og-event/<id>/card.png'). */
export const shareImageUrl = (origin, path) => (/^https?:/.test(path) ? path : `${origin}${path}`);

// Old kits sent identical requests for card previews and copies. An
// ambiguous request may read the addresses but cannot write the clipboard.
export async function shareEventCard({ url, image }, options, notify) {
  const result = { url, image, copied: false };
  if (options?.copy !== true) return result;
  if (!url) {
    notify('The address is available after publication.');
    return result;
  }
  try {
    await navigator.clipboard.writeText(url);
    result.copied = true;
  } catch {
    notify('Could not copy the event link. Copy the address from your browser.');
  }
  return result;
}

/** Where a shared event address /covenant/e/<id>[/<covenant id>]?... sends a person: the event page, same page and values. */
export function shareRedirectTarget(id, covenantId, search) {
  const hex = /^[0-9a-fA-F]{64}$/;
  if (!hex.test(String(id || '')) || (covenantId && !hex.test(String(covenantId)))) return '/explore';
  return `/studio/c/${String(id).toLowerCase()}${covenantId ? `/${String(covenantId).toLowerCase()}` : ''}${search || ''}`;
}
