import { inRequestWindow } from '../../lib/approvalWindow.js';
import { readChainTip } from '../../lib/composer/nowDaa.js';
import { addressOutputs, bindCurrentCoin } from '../../lib/platform/eventCoins.js';
import { uint64 } from '../../lib/exactUint.js';
import { apiUrl } from '../../lib/apiBase.js';
import { compileFacts } from '../../lib/platform/workbench.js';
import { factsBody } from '../../lib/platform/myCovenants.js';

function getJson(path, init) {
  return inRequestWindow(signal => readJson(path, { ...init, signal }), path === '/compile' ? 60000 : 15000,
    'Studio did not get a reply in time. Try again.', init?.signal);
}

async function readJson(path, init) {
  const r = await fetch(apiUrl(path), { headers: { accept: 'application/json', ...(init?.body ? { 'content-type': 'application/json' } : {}) }, cache: 'no-store', ...init });
  const b = await r.json().catch(() => null);
  if (!r.ok) {
    const e = new Error(b?.error || b?.message || `The server answered ${r.status}.`);
    e.status = r.status;
    throw e;
  }
  return b;
}

export async function compileSource(source, args, artifact, signal) {
  if (artifact?.script_hex) return compileFacts(factsBody(artifact));
  return compileFacts(await compileForFunding(source, args, 'silverscript', signal));
}

export async function compileForFunding(source, args, language, signal) {
  if (language !== 'silverscript') throw new Error('Review this language in Build before funding. You can still download your saved design.');
  const norm = (args || []).map((a) => (a && typeof a === 'object' && !Array.isArray(a) ? { ...a, value: a.value ?? a.data, data: a.data ?? a.value } : a));
  const b = await getJson('/compile', { signal, method: 'POST', body: JSON.stringify({ source, constructor_args: norm }) });
  const facts = compileFacts(b);
  if (!facts.contract || !/^(?:[0-9a-f]{2})+$/.test(facts.scriptHex)) throw new Error('Compile a complete contract to review funding.');
  return { ...b, constructor_args: args || [] };
}

export const readTip = signal => readChainTip('mainnet', { signal });

export async function currentCoin(cid, signal) {
  try {
    const b = await getJson(`/covenant-coin/${cid}`, { signal });
    if (!b?.current_coin || b.covenant_id !== cid) return null;
    return { ...b.current_coin, covenant_id: cid };
  } catch (e) {
    // The IDE can be opened with an event id (a 64 hex project key), which is not a covenant id.
    // Resolve it to the root covenant of the event's first instance, then read that coin.
    if (e?.status !== 404 || !/^[0-9a-f]{64}$/i.test(String(cid || ''))) return null;
    try {
      const list = (await getJson(`/platform/projects/${cid}/instances`, { signal }))?.instances || [];
      const root = list.find((i) => !i.parent_covenant_id && i.covenant_id) || list.find((i) => i.covenant_id);
      if (!root) return null;
      const b = await getJson(`/covenant-coin/${root.covenant_id}`, { signal });
      if (!b?.current_coin || b.covenant_id !== root.covenant_id) return null;
      return { ...b.current_coin, covenant_id: root.covenant_id };
    } catch { return null; }
  }
}

export async function addressCoins(address, signal) {
  if (!address) throw new Error('No current address is available.');
  const rows = await getJson('/address/' + encodeURIComponent(address) + '/utxos', { signal });
  return addressOutputs(rows).map(row => ({ ...row, sompi: row.amount }));
}

export async function readWorkspaceCoin(cid, address, draft, signal) {
  const reading = readTip(signal).catch(() => null);
  if (draft) return { tip: await reading, coin: null, coins: [], checked: false };
  const claim = await currentCoin(cid, signal);
  signal.throwIfAborted();
  const target = claim?.address || address;
  // No known address yet (no coin record and the contract not compiled) is a real answer, not a failed read.
  if (!target) return { tip: await reading, coin: null, coins: [], checked: true, address: '' };
  const coins = await addressCoins(target, signal);
  const observed = bindCurrentCoin(claim, coins);
  // A stale record can be inspected. It cannot authorize a live step.
  const coin = observed ?? (claim ? { ...claim, observed: false, daa_score: null } : null);
  return { tip: await reading, coin, coins, checked: true, address: target };
}

export async function readClaim(cid) {
  try {
    const b = await getJson(`/platform/by-claim/${cid}`);
    return b || null;
  } catch { return null; }
}

export function kasText(sompi) {
  const v = uint64(sompi);
  if (v === null) return 'Unavailable';
  const whole = v / 100000000n;
  const frac = (v % 100000000n).toString().padStart(8, '0').replace(/0+$/, '');
  return whole.toLocaleString('en-US') + (frac ? '.' + frac : '') + ' KAS';
}
