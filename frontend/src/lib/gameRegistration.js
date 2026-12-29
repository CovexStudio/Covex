import { postJson } from './gamePlay.js';

/** The ctor the /instances route takes: the request's named map. prep.ctor is the compiled argument array for price events (a 422). */
export function ctorMapOf(body, prep) {
  const isMap = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (isMap(body?.ctor)) return { ctor: body.ctor };
  if (isMap(prep?.ctor)) return { ctor: prep.ctor };
  return {};
}

/** Register a new instance; the node may not show the coin unspent for a few seconds (409), so retry. */
export async function registerInstance(kind, payload, { tries = 12, waitMs = 2500, post = postJson, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let last = null;
  for (let i = 0; i < tries; i += 1) {
    last = await post(`/events/templates/${kind}/instances`, payload);
    if (last.ok || last.status !== 409) return last;
    await sleep(waitMs);
  }
  return last;
}
