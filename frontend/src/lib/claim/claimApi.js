// claimApi.js (grokbot3 CC-14, owner t99u). Network calls for the Claim page and claimed sites.
// Every read names where it came from. Writes are signed by the wallet; this file never holds a key.
import { apiUrl } from '../apiBase';
import { isNodeBusy, NODE_CATCHING_UP, pacedFetch } from '../edgeReadPace.js';
import { decodeState, parseClaimInput, p2shAddressOf, scriptHashOf } from './claimModel.js';

const KASPA_API = 'https://api.kaspa.org';

async function json(url, opts = {}) {
  const method = String(opts.method || 'GET').toUpperCase();
  const r = (method === 'GET' || method === 'HEAD')
    ? await pacedFetch(url, opts, { timeoutMs: 12000 })
    : await fetch(url, opts);
  let body = null;
  try { body = await r.json(); } catch { body = null; }
  return { status: r.status, ok: r.ok, body };
}

export async function lookupTarget(q) {
  const { body, status } = await json(apiUrl(`/claim/lookup?q=${encodeURIComponent(q)}`));
  if (!body) throw new Error(isNodeBusy(status) || status >= 500 ? NODE_CATCHING_UP : 'The lookup did not answer.');
  if (!body.ok) throw new Error(body.error || 'The lookup failed.');
  return body;
}

/** Event instances Covex lists, by covenant id or coin. */
async function eventRows() {
  const { body } = await json(apiUrl('/events/templates'));
  const out = [];
  for (const t of body?.templates || []) {
    for (const k of ['waiting', 'active', 'finished']) for (const row of t.instances?.[k] || []) out.push({ ...row, kind: row.kind || t.kind, title: t.title });
  }
  return out;
}

/**
 * Turn whatever was pasted into P2SH candidates: [{ address, hash, why, redeem? }].
 * A txid can carry several covenant outputs, so the caller lets the visitor pick.
 */
export async function resolveClaimInput(raw) {
  const p = parseClaimInput(raw);
  if (p.kind === 'empty') throw new Error('Paste a covenant address, transaction id or covenant id first.');
  if (p.kind === 'bad') throw new Error(p.error);
  if (p.kind === 'wallet') throw new Error('That is a wallet address. A covenant sits at a script address that starts with kaspa:p.');
  if (p.kind === 'address') return [{ address: p.address, hash: p.hash, why: 'the address you pasted' }];
  if (p.kind === 'redeem') return [{ address: p2shAddressOf(p.hash), hash: p.hash, redeem: p.redeem, why: 'the script you pasted' }];
  const tx = p.kind === 'outpoint' ? p.tx : p.hex;
  const found = [];
  const add = (address, why) => { if (address && /^kaspa:p/.test(address) && !found.some((f) => f.address === address)) found.push({ address, why }); };
  // 1. A Covex event: by covenant id, genesis or current coin.
  try {
    for (const r of await eventRows()) {
      if (r.covenant_id === tx || r.genesis_tx_id === tx || r.current_coin?.tx_id === tx) add(r.current_coin?.address, `${r.title || r.kind}, its current coin`);
    }
  } catch { /* the listing is optional here */ }
  // 2. Covex's chain index.
  if (!found.length) {
    try {
      const { body } = await json(apiUrl(`/covenants/${tx}`));
      const c = body?.covenant || body;
      add(c?.p2sh_address || c?.address, 'the Covex chain index');
    } catch { /* not indexed */ }
  }
  // 3. The transaction itself, from the public Kaspa API.
  if (!found.length) {
    try {
      const { body } = await json(`${KASPA_API}/transactions/${tx}?inputs=false&outputs=true`);
      for (const o of body?.outputs || []) {
        if (p.kind === 'outpoint' && Number(o.index) !== p.index) continue;
        add(o.script_public_key_address, `output ${o.index} of that transaction`);
      }
    } catch { /* not found */ }
  }
  // 4. A script hash.
  if (!found.length && p.kind === 'hex64') found.push({ address: p2shAddressOf(tx), hash: tx, why: 'a script hash', guess: true });
  return found.map((f) => ({ ...f, hash: f.hash || '' }));
}

/** The event row Covex holds for a covenant id: constructor values and state from the chain record. */
export async function eventRecord(covenantId) {
  if (!covenantId) return null;
  try { return (await eventRows()).find((r) => r.covenant_id === covenantId) || null; } catch { return null; }
}

export async function challenge(hash, purpose, digest) {
  const q = purpose === 'site' ? `?purpose=site&digest=${digest}` : '';
  const { body } = await json(apiUrl(`/claim/challenge/${hash}${q}`));
  if (!body?.ok) throw new Error(body?.error || 'Covex could not issue a challenge.');
  return body;
}

export async function prove(payload) {
  const { body, status } = await json(apiUrl('/claim/prove'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  if (!body) throw new Error(`The claim did not answer (${status}).`);
  return body;
}

export async function siteDigest(site) {
  const { body } = await json(apiUrl('/claim/site-digest'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(site) });
  if (!body?.ok) throw new Error(body?.error || 'These settings were refused.');
  return body;
}

export async function saveSite(hash, payload) {
  const { body } = await json(apiUrl(`/claim/site/${hash}`), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  if (!body) throw new Error('The save did not answer.');
  return body;
}

export async function getClaim(hash) {
  const { body, status } = await json(apiUrl(`/claims/${hash}`));
  if (status === 404) return { ok: false, notFound: true, error: body?.error };
  if (!body) throw new Error('Covex did not answer.');
  return body;
}

/** Tell Covex a stateful covenant moved: it finds the new coin by its address or script hash. No signature. */
export async function advanceClaim(covenantId, { address = '', scriptHash = '', scriptHex = '' } = {}) {
  if (!/^[0-9a-f]{64}$/i.test(String(covenantId || ''))) return { ok: false, error: 'no covenant id' };
  const payload = { ...(scriptHash ? { script_hash: scriptHash } : { address }), ...(scriptHex ? { script_hex: scriptHex } : {}) };
  try {
    const { body } = await json(apiUrl(`/claims/by-cid/${String(covenantId).toLowerCase()}/advance`), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    return body || { ok: false };
  } catch { return { ok: false }; }
}

/**
 * advanceClaim, tried again while the network has not shown the new coin yet (409). A bad script
 * (422) or a missing claim (404) is final. Resolves with the last answer.
 */
export async function advanceClaimWithRetry(covenantId, opts = {}, { tries = 8, waitMs = 3000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), call = advanceClaim } = {}) {
  let last = { ok: false };
  for (let i = 0; i < tries; i += 1) {
    last = await call(covenantId, opts);
    if (last?.ok) return last;
    if (['bad_script_hex', 'not_claimed', 'bad_target'].includes(last?.code) || last?.error === 'no covenant id') return last;
    if (i < tries - 1) await sleep(waitMs);
  }
  return last;
}

export async function listClaims({ listed = false, claimer = '' } = {}) {
  const q = new URLSearchParams();
  if (listed) q.set('listed', '1');
  if (claimer) q.set('claimer', claimer);
  const { body } = await json(apiUrl(`/claims${q.toString() ? `?${q}` : ''}`));
  return body?.claims || [];
}

export async function compileSource(source, constructorArgs) {
  const { body } = await json(apiUrl('/compile'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source, constructor_args: constructorArgs }) });
  if (!body?.success) throw new Error(String(body?.error || 'The source did not compile.').replace(/^COMPILE_FAILED_DIAG:/, ''));
  const hash = String(body.p2sh_script_hex || '').slice(4, 68) || scriptHashOf(body.script_hex);
  const contract = body.contract_name || body.contract;
  const span = body.abi?.contracts?.[contract]?.compiled?.state_span || null;
  // The ABI keeps the full parameter types (fixed_bytes length, array item) that `entries` flattens.
  const abiEntries = body.abi?.contracts?.[contract]?.entries || {};
  const entries = (body.entries || []).map((e) => (abiEntries[e.name]?.params ? { ...e, params: abiEntries[e.name].params } : e));
  return { redeemHex: body.script_hex, hash, contract, entries, span, result: body };
}

/**
 * Constructor values read from the covenant itself: compile the source once with blank values to
 * learn where its state sits, then decode those bytes from the script on chain. Every value still
 * has to pass the exact recompile check before a claim.
 */
export async function ctorValuesFromChain(source, spec, redeemHex) {
  const blank = (spec.params || []).map((p) => {
    if (p.type === 'int') return { kind: 'int', value: 0, data: 0 };
    if (p.type === 'bool') return { kind: 'bool', value: false, data: false };
    const n = Number((String(p.type).match(/\[(\d+)\]/) || [])[1] || 32);
    const z = Array(n).fill(0);
    return { kind: 'bytes', value: z, data: z };
  });
  const out = await compileSource(source, blank);
  const state = decodeState(redeemHex, out.span, spec.fields || []);
  const vals = {};
  for (const f of spec.fields || []) if (f.init && state[f.name] !== undefined) vals[f.init] = state[f.name];
  return vals;
}

/**
 * Covenants with coins for the picker: live event coins Covex recorded (their source is known),
 * then funded script locks from the chain index. Inscription commits (KNS, KRC) are left out.
 * Returns [{ address, kas, label }].
 */
export async function indexedFunded(limit = 12) {
  const out = [];
  const add = (address, kas, label) => { if (/^kaspa:p/.test(address || '') && !out.some((o) => o.address === address)) out.push({ address, kas: Number(kas) || 0, label }); };
  try {
    for (const r of await eventRows()) {
      const c = r.current_coin || {};
      if (r.placement === 'finished' || c.unspent === false) continue;
      add(c.address, c.value_sompi ? Number(c.value_sompi) / 1e8 : r.balance_kas || r.amount_kas, `${r.title || r.kind || 'Event'}`);
    }
  } catch { /* the event list is optional */ }
  try {
    const { body } = await json(apiUrl(`/covenants?limit=${limit * 3}`));
    for (const c of body?.covenants || []) {
      if (c.funding_state !== 'funded' || /KNS|KRC/i.test(c.category || '')) continue;
      add(c.address || c.p2sh_address, c.current_balance_kas ?? c.amount_kaspa, 'Script lock');
    }
  } catch { /* index offline */ }
  return out.slice(0, limit * 2);
}

/** Every source version on file for an event kind, newest first. */
export async function eventSources(kind) {
  const { body } = await json(`/covenant-spec/${encodeURIComponent(kind)}.json`, { cache: 'no-cache' });
  const vs = [...(body?.versions || [])].sort((a, b) => Number(!!a.legacy) - Number(!!b.legacy));
  const out = [];
  for (const v of vs) {
    if (!v?.source_url) continue;
    try { const r = await fetch(v.source_url); if (r.ok) out.push({ source: await r.text(), sha: v.source_sha256, legacy: !!v.legacy }); } catch { /* skip */ }
  }
  return out;
}

/** The source on file for an event kind, from the build time spec. */
export async function eventSource(kind) {
  const { body } = await json(`/covenant-spec/${encodeURIComponent(kind)}.json`, { cache: 'no-cache' });
  const v = (body?.versions || []).find((x) => !x.legacy) || body?.versions?.[0];
  if (!v?.source_url) return null;
  const r = await fetch(v.source_url);
  return r.ok ? { source: await r.text(), sha: v.source_sha256 } : null;
}

export async function tipDaa() {
  const { body } = await json(apiUrl('/events/templates'));
  return Number(body?.virtual_daa_score || 0);
}
