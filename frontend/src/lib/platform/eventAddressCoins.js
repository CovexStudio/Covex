// eventAddressCoins.js: coins at an event's contracts' own addresses that the registry does not
// follow (a stateless fee vault, for example), attributed to ONE event.
//
// Two events can compile to the same address (the same stateless contract, or the same compiled
// template), so an address read alone cannot say whose coin it is. Rules:
// - a coin that carries a covenant id belongs to the event whose roots or followed coins carry that
//   covenant id, and to no other event;
// - a coin with no covenant id belongs to the event only when no other listed event compiles a
//   contract to the same address (otherwise nobody can tell whose it is, so it is not counted);
// - companion contracts are never read here (their coins ride in the event's child coins).
// Explore cards and the Details "Locked now" figure both use this, so they agree.
import { addressOutputs } from './eventCoins.js';

const HEX64 = /^[a-f0-9]{64}$/i;

function companionNames(project) {
  return new Set((project?.record?.contracts || []).filter((c) => c && typeof c.companion_of === 'string' && c.companion_of.trim()).map((c) => c.name));
}

/** [contract name, address] pairs whose address coins may be counted for this event. */
export function addressTargets(project) {
  const companions = companionNames(project);
  return Object.entries(project?.compiled || {})
    .filter(([name, c]) => c?.address && !companions.has(name))
    .map(([name, c]) => [name, String(c.address)]);
}

/** Every covenant id this event is known by: its roots and its followed coins. */
export function eventCovenantIds(project, instances) {
  const ids = new Set();
  const add = (v) => { if (typeof v === 'string' && HEX64.test(v)) ids.add(v.toLowerCase()); };
  for (const r of project?.record?.roots || []) add(r?.covenant_id);
  for (const c of instances || []) add(c?.covenant_id);
  return ids;
}

/** Addresses that another listed event also compiles a contract to. */
export function sharedAddresses(project, projects) {
  const mine = new Set(addressTargets(project).map(([, a]) => a));
  const shared = new Set();
  for (const other of projects || []) {
    if (!other || other.id === project?.id) continue;
    for (const [, a] of addressTargets(other)) if (mine.has(a)) shared.add(a);
  }
  return shared;
}

const key = (txid, index) => String(txid || '').toLowerCase() + ':' + Number(index ?? 0);

/**
 * The address coins that belong to this event, as { name: [outputs] }, including ones that are also
 * followed coins. "at" maps contract name to parsed address outputs (null when the read failed).
 * "projects" is the listed events (to see shared addresses). Returns null when a needed read is
 * missing, so callers never show a partial total.
 */
export function ownAddressCoins(project, at, instances, projects) {
  if (!at || !Array.isArray(projects)) return null;
  const ids = eventCovenantIds(project, instances);
  const shared = sharedAddresses(project, projects);
  const out = {};
  for (const [name, address] of addressTargets(project)) {
    const list = at[name];
    if (!Array.isArray(list)) return null;
    out[name] = list.filter((u) => {
      const cid = u.covenant_id ? String(u.covenant_id).toLowerCase() : null;
      return cid ? ids.has(cid) : !shared.has(address);
    });
  }
  return out;
}

function extra(own, known, add) {
  const seen = new Set((known || []).map((c) => key(c.txid, c.index)));
  let n = add === 'sum' ? 0n : 0;
  for (const list of Object.values(own || {})) for (const u of list || []) {
    const k = key(u.txid, u.index);
    if (seen.has(k)) continue;
    seen.add(k);
    if (add === 'sum') { try { n += BigInt(u.amount); } catch { /* skip */ } } else n += 1;
  }
  return n;
}

/** Sompi of this event's own address coins that are not already among "known" (followed and child coins). */
export function extraAddressSompi(own, known) { return extra(own, known, 'sum'); }

/** How many of this event's own address coins are not already among "known". */
export function extraAddressCount(own, known) { return extra(own, known, 'count'); }

/** Reads the address outputs of every target, one request per distinct address. */
export async function readAddressTargets(projects, fetchJson, signal) {
  const byAddress = new Map();
  // The site API allows about 10 requests a second per visitor (burst 20), and Explore already
  // loads the bundle, covers and other reads, so address reads go two at a time, and a 429 is
  // retried after a pause instead of turning cards into "Balance unavailable".
  const queue = [];
  let active = 0;
  const pump = () => {
    while (active < 2 && queue.length) {
      const job = queue.shift();
      active += 1;
      job().finally(() => { active -= 1; pump(); });
    }
  };
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const once = (address) => new Promise((resolve) => {
    queue.push(async () => {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        if (signal?.aborted) return resolve(null);
        try { return resolve(addressOutputs(await fetchJson('/address/' + encodeURIComponent(address) + '/utxos', signal))); }
        catch (e) {
          if (String(e?.message) !== '429' || attempt === 3) return resolve(null);
          await pause(1200 * (attempt + 1));
        }
      }
      resolve(null);
    });
    pump();
  });
  const read = (address) => {
    if (!byAddress.has(address)) byAddress.set(address, once(address));
    return byAddress.get(address);
  };
  const result = new Map();
  await Promise.all((projects || []).map(async (p) => {
    const at = {};
    await Promise.all(addressTargets(p).map(async ([name, address]) => { at[name] = await read(address); }));
    result.set(p.id, at);
  }));
  return result;
}
