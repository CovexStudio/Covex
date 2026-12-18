import { apiUrl } from '../../lib/apiBase.js';
import { compileFacts } from '../../lib/platform/workbench.js';
import { factsBody } from '../../lib/platform/myCovenants.js';

async function getJson(path, init) {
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
  const norm = (args || []).map((a) => (a && typeof a === 'object' && !Array.isArray(a) ? { ...a, value: a.value ?? a.data, data: a.data ?? a.value } : a));
  const b = await getJson('/compile', { signal, method: 'POST', body: JSON.stringify({ source, constructor_args: norm }) });
  return compileFacts(b);
}

export async function readTip() {
  const s = await getJson('/status');
  return { daa: String(s?.node_sync?.mainnet?.tip_daa ?? '0'), at: Date.now() };
}

export async function currentCoin(cid) {
  try {
    const b = await getJson(`/covenant-coin/${cid}`);
    return b?.current_coin || null;
  } catch (e) {
    // The IDE can be opened with an event id (a 64 hex project key), which is not a covenant id.
    // Resolve it to the root covenant of the event's first instance, then read that coin.
    if (e?.status !== 404 || !/^[0-9a-f]{64}$/i.test(String(cid || ''))) return null;
    try {
      const list = (await getJson(`/platform/projects/${cid}/instances`))?.instances || [];
      const root = list.find((i) => !i.parent_covenant_id && i.covenant_id) || list.find((i) => i.covenant_id);
      if (!root) return null;
      const b = await getJson(`/covenant-coin/${root.covenant_id}`);
      return b?.current_coin || null;
    } catch { return null; }
  }
}

export async function addressCoins(address) {
  if (!address) return [];
  try {
    const list = await getJson(`/address/${encodeURIComponent(address)}/utxos`);
    return (Array.isArray(list) ? list : []).map((u) => ({
      txid: u?.outpoint?.transactionId || '',
      index: Number(u?.outpoint?.index ?? 0),
      sompi: String(u?.utxoEntry?.amount ?? '0'),
      daa: String(u?.utxoEntry?.blockDaaScore ?? '0'),
      covenant_id: u?.utxoEntry?.covenantId || u?.utxoEntry?.covenant_id || '',
    }));
  } catch { return []; }
}

export async function readClaim(cid) {
  try {
    const b = await getJson(`/platform/by-claim/${cid}`);
    return b || null;
  } catch { return null; }
}

export function kasText(sompi) {
  try {
    const v = BigInt(String(sompi || '0'));
    const whole = v / 100000000n;
    const frac = (v % 100000000n).toString().padStart(8, '0').replace(/0+$/, '');
    return `${whole.toLocaleString('en-US')}${frac ? `.${frac.slice(0, 4)}` : ''} KAS`;
  } catch { return '0 KAS'; }
}
