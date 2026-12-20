// siteData.js (runtime stream, 2026-12-10): live data for event sites and covers.
//
// Two kinds of sources, both read by name:
// Creator sources, declared in covex-data.json of the site files: any public HTTPS JSON API,
//   fields picked by JSON path, a refresh interval. Covex's server reads them (cached, rate
//   limited, size and time capped, public hosts only) at /api/site-data/<event>/<name>.
// Covex chain feeds, with no setup: chain.locked, chain.daa, chain.bps, chain.coins,
// chain.activity and chain.balance:<kaspa address>.
// What a site shows from here is information for visitors only. It never settles the covenant.
import { addressOutputs, instanceAmount } from './eventCoins.js';
import { inRequestWindow } from '../approvalWindow.js';
import { apiUrl } from '../apiBase.js';

export const DATA_FILE = 'covex-data.json';
export const DATA_NOTE = 'Information for visitors only. It never settles the covenant.';
export const CHAIN_FEEDS = Object.freeze(['chain.locked', 'chain.output', 'chain.daa', 'chain.bps', 'chain.coins', 'chain.activity', 'chain.balance:<address>']);
export const MIN_EVERY = 10;
export const MAX_EVERY = 86400;
export const MAX_SOURCES = 16;
export const MAX_FIELDS = 24;
const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const ADDRESS = /^kaspa(test)?:[a-z0-9]{40,100}$/;
/** A data name a site may ask for: a source, source.field, or a chain feed. */
export const DATA_NAME = /^(?:chain\.(?:locked|output|daa|bps|coins|activity)|chain\.balance:kaspa(?:test)?:[a-z0-9]{40,100}|[A-Za-z][A-Za-z0-9_-]{0,31}(?:\.[A-Za-z][A-Za-z0-9_-]{0,31})?)$/;
export const SOMPI = 100000000n;

/** Same JSON path rules as the server (site_data.rs parse_path). '' when fine. */
export function pathProblem(p) {
  const s0 = String(p ?? '');
  if (s0.length > 200) return 'A field path is at most 200 characters.';
  let s = s0.trim().replace(/^\$/, '').replace(/^\./, '');
  const bad = `The path ${s0} is not one Covex can read. Use names split by dots and [0] for list items, for example data.price.usd or items[0].value.`;
  while (s.length) {
    let m = /^\[(\d+|"[^"]*"|'[^']*')\]/.exec(s);
    if (!m) m = /^[^.[\]]+/.exec(s);
    if (!m) return bad;
    s = s.slice(m[0].length);
    if (s.startsWith('.')) { s = s.slice(1); if (!s.length) return bad; }
  }
  return '';
}

/** The value at a JSON path of a parsed answer (Studio's preview of a test fetch). */
export function pickPath(doc, p) {
  let s = String(p ?? '').trim().replace(/^\$/, '').replace(/^\./, '');
  let cur = doc;
  while (s.length) {
    let m = /^\[(\d+)\]/.exec(s);
    if (m) { cur = Array.isArray(cur) ? cur[Number(m[1])] : undefined; } else if ((m = /^\[("([^"]*)"|'([^']*)')\]/.exec(s))) { cur = cur && typeof cur === 'object' ? cur[m[2] ?? m[3]] : undefined; } else if ((m = /^[^.[\]]+/.exec(s))) { cur = cur && typeof cur === 'object' && !Array.isArray(cur) ? cur[m[0]] : undefined; } else return undefined;
    if (cur === undefined) return undefined;
    s = s.slice(m[0].length).replace(/^\./, '');
  }
  return cur;
}

/** The written rules for an API address (the server checks the host's addresses too). */
export function urlProblem(raw) {
  const t = String(raw ?? '').trim();
  if (!t || t.length > 600) return 'An API address is 1 to 600 characters.';
  let u;
  try { u = new URL(t); } catch { return 'That is not a web address.'; }
  if (u.protocol !== 'https:') return 'An API address starts with https://.';
  if (u.username || u.password) return 'An API address carries no user name or password. Covex sends no secrets.';
  if (u.port && u.port !== '443') return 'An API address uses the normal HTTPS port.';
  const h = u.hostname.toLowerCase().replace(/\.$/, '');
  if (h.startsWith('[') || /^[\d.]+$/.test(h)) return "Use the API's host name, not an IP address.";
  if (!h.includes('.') || h === 'localhost' || /\.(localhost|local|internal|lan|home|corp|intranet|arpa)$/.test(h) || h === 'covex.studio' || h.endsWith('.covex.studio')) return 'That host is not a public API Covex can read.';
  return '';
}

/** covex-data.json read the way the server reads it. { sources, problems }. */
export function readDataConfig(text) {
  const problems = [];
  let v;
  try { v = JSON.parse(String(text ?? '')); } catch { return { sources: [], problems: [`${DATA_FILE} is not valid JSON.`] }; }
  const list = Array.isArray(v?.sources) ? v.sources : null;
  if (!list) return { sources: [], problems: [`${DATA_FILE} needs a "sources" list.`] };
  if (list.length > MAX_SOURCES) problems.push(`An event has at most ${MAX_SOURCES} data sources.`);
  const sources = [];
  for (const s of list.slice(0, MAX_SOURCES)) {
    const name = String(s?.name ?? '').trim();
    if (!NAME.test(name) || /^chain/i.test(name)) { problems.push(`A data source name is 1 to 32 letters, digits, dashes or underscores, starting with a letter, and not starting with chain (Covex's own feeds): ${name}`); continue; }
    if (sources.some((o) => o.name === name)) { problems.push(`Two data sources are named ${name}.`); continue; }
    const up = urlProblem(s.url);
    if (up) { problems.push(`${name}: ${up}`); continue; }
    const every = s.every === undefined ? 60 : Number(s.every);
    if (!Number.isInteger(every) || every < MIN_EVERY || every > MAX_EVERY) { problems.push(`${name}: refresh every ${MIN_EVERY} to ${MAX_EVERY} seconds.`); continue; }
    let fields = [['value', '']];
    if (s.fields !== undefined) {
      if (!s.fields || typeof s.fields !== 'object' || Array.isArray(s.fields)) { problems.push(`${name}: fields is an object of name to JSON path.`); continue; }
      fields = Object.entries(s.fields);
      if (!fields.length || fields.length > MAX_FIELDS) { problems.push(`${name}: 1 to ${MAX_FIELDS} fields.`); continue; }
      const bad = fields.find(([k, p]) => !NAME.test(k) || typeof p !== 'string' || pathProblem(p));
      if (bad) { problems.push(`${name}.${bad[0]}: ${typeof bad[1] !== 'string' ? 'the path is text.' : pathProblem(bad[1]) || 'a field name is 1 to 32 letters, digits, dashes or underscores.'}`); continue; }
    }
    sources.push({ name, url: String(s.url).trim(), every, fields: Object.fromEntries(fields) });
  }
  return { sources, problems };
}

/** Writes covex-data.json text from a list of sources (Studio's data editor). */
export function writeDataConfig(sources) {
  return `${JSON.stringify({ sources: sources.map((s) => ({ name: s.name, url: s.url, every: s.every, fields: s.fields })) }, null, 2)}\n`;
}

function openCoins(rows) {
  if (!Array.isArray(rows)) throw new Error('Current event coins unavailable.');
  return rows.filter(r => {
    if (typeof r?.unspent !== 'boolean' || r.unspent_from) throw new Error('Refresh the event for current outputs.');
    return r.unspent;
  }).map(r => {
    const value = instanceAmount(r);
    if (!value || !Number.isInteger(r.index) || r.index < 0 || !r.txid) throw new Error('Incomplete event output.');
    return {...r, value:String(value)};
  });
}
export const kasOf = (sompi) => { const b = BigInt(sompi); const w = b / SOMPI; const f = (b % SOMPI).toString().padStart(8, '0').replace(/0+$/, ''); return f ? `${w}.${f}` : `${w}`; };

/**
 * The page side of Covex.data. emit(name, value) sends an update into the site. Creator sources
 * are read while the site watches them, at their own interval. Chain feeds follow the live
 * updates the page already has (tip and coin), so they cost no extra reads.
 */
export function createDataHub({ eventId = '', revalidate = false, preview = null, emit = () => {}, fetchJson = defaultFetchJson, readCoins = async () => [], readTip = null, readBalance = defaultBalance, now = () => Date.now(), setTimer = (f, ms) => setTimeout(f, ms), clearTimer = (t) => clearTimeout(t) } = {}) {
  const values = new Map();
  const timers = new Map();
  const watched = new Map();
  let tips = [];
  let activity = [];
  let coins = null;
  let coinsAt = 0;
  let reading;
  let generation = 0;
  let refresh;
  const balances = ['chain.coins','chain.locked','chain.output'];
  let stopped = false;
  const set = (name, v) => {
    if (stopped) return v;
    const before = values.get(name);
    values.set(name, v);
    if (JSON.stringify(before) !== JSON.stringify(v) && watched.get(name)) emit(name, v);
    return v;
  };
  const previewSource = (name) => (preview ? (readDataConfig(preview()).sources.find((s) => s.name === name) || null) : null);
  async function readSource(name) {
    if (preview) {
      const s = previewSource(name);
      if (!s) throw new Error(`No data source named ${name} in ${DATA_FILE}.`);
      const fields = Object.entries(s.fields).map(([k, p]) => `${k}=${p}`).join(',');
      const r = await fetchJson(apiUrl(`/site-data-test?url=${encodeURIComponent(s.url)}&fields=${encodeURIComponent(fields)}`));
      return { name, ok: !!r.ok, fields: r.fields || {}, at: r.at || 0, stale: !!r.stale, every: Math.max(60, s.every), error: r.error, note: DATA_NOTE };
    }
    if (!eventId) throw new Error('This event has no data sources yet.');
    const r = await fetchJson(apiUrl(`/site-data/${eventId}/${encodeURIComponent(name)}`));
    if (r.error && !r.fields) throw new Error(r.error);
    return { name, ok: !!r.ok, fields: r.fields || {}, at: r.at || 0, stale: !!r.stale, every: r.every || 60, error: r.error, note: DATA_NOTE };
  }
  function bps() {
    if (tips.length < 2) return 10;
    const a = tips[0]; const b = tips[tips.length - 1];
    const dt = (b.at - a.at) / 1000;
    const d = Number(BigInt(b.daa) - BigInt(a.daa));
    return dt > 4 && d > 0 ? Math.round((d / dt) * 100) / 100 : 10;
  }
  function unavailable(error) {
    for (const name of balances) {
      if (watched.get(name)) set(name, {name, ok:false, stale:true, error:String(error.message || error)});
    }
  }
  async function refreshCoins() {
    if (coins && now() >= coinsAt && now() - coinsAt < 20000) return coins;
    if (reading) return reading;
    const before = generation;
    reading = (async () => {
      const current = openCoins(await readCoins());
      if (before !== generation || stopped) throw new Error('Event state changed. Refresh the outputs.');
      coins = current;
      coinsAt = now();
      return current;
    })().catch(error => {
      if (before === generation) { coins = null; unavailable(error); }
      throw error;
    }).finally(() => { if (before === generation) reading = null; });
    return reading;
  }
  function invalidate() {
    generation++;
    reading = null;
    coins = null;
    unavailable(new Error('Updating event outputs.'));
    if (!refresh && balances.some(n => watched.get(n))) refresh = setTimer(() => {
      refresh = null;
      for (const n of balances) if (!stopped && watched.get(n)) get(n).catch(() => {});
    }, 400);
  }
  async function chainValue(name) {
    if (name === 'chain.daa' && !tips.length && readTip) { try { const t0 = await readTip(); if (t0 && t0.daa !== undefined) tips.push({ daa: String(t0.daa), at: Number(t0.at || now()) }); } catch { /* the live tip follows */ } }
    if (name === 'chain.daa') { const t = tips[tips.length - 1]; return t ? { daa: t.daa, at: t.at, utc: new Date(t.at).toISOString(), bps: bps() } : null; }
    if (name === 'chain.bps') return { bps: bps() };
    if (balances.includes(name) || name === 'chain.activity') {
      if (name === 'chain.activity') {
        const last=activity.at(-1);
        return { items: activity.slice(-100), lastKind:last?.kind ?? null, lastTransaction:last?.txid ?? null };
      }
      const open = await refreshCoins();
      // Never pick a participant or a successor by list position.
      if (name === 'chain.output') {
        if (open.length !== 1) return null;
        const [row]=open;
        if (!/^[0-9a-f]{64}$/.test(row.txid) || row.index > 0xffffffff) return null;
        return {transaction:row.txid,index:row.index,sompi:row.value,kas:kasOf(row.value),
          covenant:/^[0-9a-f]{64}$/.test(row.covenant_id)?row.covenant_id:null,
          contract:typeof row.contract==='string'?row.contract:null,
          state:typeof row.state_hex==='string' && /^(?:[0-9a-f]{2})+$/i.test(row.state_hex)?row.state_hex:null};
      }
      if (name === 'chain.coins') return { count: open.length, coins: open.slice(0, 200).map((r) => ({ covenant_id: r.covenant_id || null, contract: r.contract ?? null, txid: r.txid || r.genesis_txid || '', index: Number(r.index || 0), value: String(r.value ?? '0'), state_hex: r.state_hex ?? null })) };
      const s = open.reduce((sum,c) => sum + BigInt(c.value), 0n);
      return { sompi: s.toString(), kas: kasOf(s) };
    }
    const m = /^chain\.balance:(.+)$/.exec(name);
    if (m && ADDRESS.test(m[1])) { const s = await readBalance(m[1]); return { address: m[1], sompi: s.toString(), kas: kasOf(s) }; }
    throw new Error(`No Covex feed named ${name}.`);
  }
  async function get(name) {
    const n = String(name || '');
    if (!DATA_NAME.test(n)) throw new Error('A data name is a source, source.field or a chain feed.');
    if (n.startsWith('chain.')) return set(n, await chainValue(n));
    const [src, field] = n.split('.');
    const v = set(src, await readSource(src));
    return field ? (v.fields ? v.fields[field] ?? null : null) : v;
  }
  function schedule(src, every) {
    if (stopped || timers.has(src) || !watched.get(src)) return;
    timers.set(src, setTimer(async () => {
      timers.delete(src);
      if (!watched.get(src)) return;
      let e = every;
      try {
        if (!globalThis.document?.hidden) e = (await get(src))?.every || every;
      } catch (error) {
        set(src, {name:src, ok:false, fields:{}, stale:true, error:String(error.message || error)});
      }
      schedule(src, e);
    }, Math.max(MIN_EVERY, every) * 1000));
  }
  async function watch(name) {
    const n = String(name || '');
    if (!DATA_NAME.test(n)) throw new Error('A data name is a source, source.field or a chain feed.');
    const key = n.startsWith('chain.') ? n : n.split('.')[0];
    if (watched.size >= 40 && !watched.has(key)) throw new Error('An event follows at most 40 data names at once.');
    watched.set(key, (watched.get(key) || 0) + 1);
    let v;
    // get() already sends a changed value to the site; only a failure is sent here.
    try { v = await get(key); } catch (e) { v = { name: key, ok: false, fields: {}, stale: true, error: String(e.message || e) }; emit(key, v); }
    if (!key.startsWith('chain.')) schedule(key, v?.every || 60);
    else if (balances.includes(key)) schedule(key, 20);
    else if (key.startsWith('chain.balance:')) schedule(key, 30);
    return v;
  }
  function unwatch(name) {
    const n = String(name || '');
    const key = n.startsWith('chain.') ? n : n.split('.')[0];
    const c = (watched.get(key) || 0) - 1;
    if (c > 0) { watched.set(key, c); return true; }
    watched.delete(key);
    const t = timers.get(key); if (t) clearTimer(t); timers.delete(key);
    return true;
  }
  // From the page's live updates.
  function onTip(t) {
    if (!t || !/^[0-9]{1,20}$/.test(String(t.daa)) || (typeof t.daa === 'number' && !Number.isSafeInteger(t.daa))) return;
    tips.push({ daa: String(t.daa), at: Number(t.at || now()) });
    if (tips.length > 30) tips = tips.slice(-30);
    if (watched.get('chain.daa')) get('chain.daa').catch(() => {});
    if (watched.get('chain.bps')) set('chain.bps', { bps: bps() });
  }
  function onCoin(c) {
    if (!c) return;
    const t = tips[tips.length - 1];
    activity.push({ kind: c.unspent ? 'coin' : 'spent', covenant_id: c.covenant_id || null, contract: c.contract ?? null, txid: c.txid, index: c.index, value: String(c.value ?? '0'), state_hex: c.state_hex ?? null, daa: t ? t.daa : null, at: now() });
    if (activity.length > 500) activity = activity.slice(-500);
    if (revalidate) invalidate();
    else if (coins) {
      const k = (r) => String(r.covenant_id || `${r.txid}:${r.index}`);
      const i = coins.findIndex((r) => k(r) === k(c));
      if (c.unspent) { if (i >= 0) coins[i] = { ...coins[i], ...c }; else coins.push(c); } else if (i >= 0) coins.splice(i, 1);
    }
    for (const n of revalidate ? ['chain.activity'] : [...balances,'chain.activity']) {
      if (watched.get(n)) get(n).catch(() => {});
    }
  }
  async function list() {
    if (preview) {
      const own = readDataConfig(preview()).sources;
      return { sources: own.map((s) => ({ name: s.name, every: s.every, fields: Object.keys(s.fields) })), chain: CHAIN_FEEDS, note: DATA_NOTE };
    }
    let all = {};
    if (eventId) { try { all = (await fetchJson(apiUrl(`/site-data/${eventId}`))).sources || {}; } catch { all = {}; } }
    for (const [k, v] of Object.entries(all)) values.set(k, { ...v, note: DATA_NOTE });
    return { sources: Object.values(all).map((v) => ({ name: v.name, every: v.every, fields: Object.keys(v.fields || {}) })), chain: CHAIN_FEEDS, note: DATA_NOTE };
  }
  function stop() { stopped = true; if (refresh) clearTimer(refresh); for (const t of timers.values()) clearTimer(t); timers.clear(); watched.clear(); }
  return { get, watch, unwatch, onTip, onCoin, invalidate, list, stop, values };
}

async function defaultFetchJson(url) {
  const r = await fetch(url, { headers: { accept: 'application/json' } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok && !j.fields) throw new Error(j.error || `The data read failed (${r.status}).`);
  return j;
}

async function defaultBalance(address) {
  return inRequestWindow(async signal => {
    const r = await fetch(apiUrl(`/address/${encodeURIComponent(address)}/utxos`), { signal, cache:'no-store', headers: { accept:'application/json' } });
    if (!r.ok) throw new Error('Covex could not read that address.');
    const outputs = addressOutputs(await r.json());
    return outputs.reduce((n, coin) => n + BigInt(coin.amount), 0n);
  }, 15000, 'Balance check timed out. Refresh to try again.');
}

/** Bridge handlers for the event page and Studio's preview. */
export function dataHandlers(hub) {
  return {
    'data.get': async ({ name }) => ({ value: await hub.get(name) }),
    'data.watch': async ({ name }) => ({ value: await hub.watch(name) }),
    'data.unwatch': async ({ name }) => hub.unwatch(name),
    'data.list': async () => hub.list(),
  };
}

// Cards and covers read an event's data with one shared, cached request per event.
const eventDataCache = new Map();
/** { name: { fields, at, stale, ok } } for an event's data sources, cached for 30 seconds. */
export function readEventData(id, { fetchJson = defaultFetchJson, now = Date.now } = {}) {
  const key = String(id || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(key)) return Promise.resolve({});
  const hit = eventDataCache.get(key);
  if (hit && now() - hit.at < 30000) return hit.p;
  const p = fetchJson(apiUrl(`/site-data/${key}`)).then((r) => r.sources || {}, () => ({}));
  eventDataCache.set(key, { at: now(), p });
  if (eventDataCache.size > 500) eventDataCache.delete(eventDataCache.keys().next().value);
  return p;
}
