import { apiUrl } from './apiBase.js';
import { pacedFetch } from './edgeReadPace.js';
import { ADDRESS_VERSION, decodeKaspaAddress } from './multiparty/kaspaAddress.js';
import { boundedApproval } from './signingRequest.js';

const HEX64 = /^[0-9a-f]{64}$/;
const text = v => typeof v === 'string' ? v.trim() : '';
const integer = v => Number.isSafeInteger(v) && v > 0 ? v : 0;
const byUpdate = (a,b) => b.updated - a.updated || b.rev - a.rev || a.id.localeCompare(b.id);
export const MAX_BALANCES = 50;
export const MAX_AGE_MS = 60_000;

export function sompiValue(n) {
  if (!(Number.isSafeInteger(n) && n >= 0) &&
      !(typeof n === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(n))) return null;
  const amount = BigInt(n);
  return amount <= 18446744073709551615n ? amount : null;
}

// Rust returns u64 JSON numbers. Use the original token where the browser
// supports it. Older engines must refuse an already rounded large number.
export async function balancePayload(response) {
  if (typeof response.text !== 'function') return response.json();
  const raw = await response.text();
  if (raw.length > 64_000) throw new Error('Invalid balance response.');
  return JSON.parse(raw,(key,value,context) =>
    key === 'balance' && typeof value === 'number' && context?.source ? context.source : value);
}

function distinct(records) {
  const unique = new Map();
  for (const row of records.sort(byUpdate)) if (!unique.has(row.id)) unique.set(row.id,row);
  return [...unique.values()];
}
export function localCovenants(host=globalThis, owner) {
  try {
    const raw = host.localStorage.getItem('covex:my-covenants');
    const data = raw === null ? [] : JSON.parse(raw);
    if (!Array.isArray(data)) return null;
    const records = [];
    for (const c of data) {
      if (owner!==undefined && c?.owner && c.owner!==owner) continue;
      const id = text(c?.covenant_id || c?.txid).toLowerCase();
      if (!HEX64.test(id)) return null;
      const txid = text(c.txid).toLowerCase();
      records.push({id,covenant_id:id,...(Object.hasOwn(c,'network') ? {network:text(c.network)} : {}),contract:text(c.contract),address:text(c.address),
        updated:integer(c.saved_at), rev:0,txid:HEX64.test(txid)?txid:'',
        claimed:c.claimed===true, unlinked:!c.owner, amount:sompiValue(c.sompi)});
    }
    return distinct(records);
  } catch { return null; }
}

export function workspaceRows(rows) {
  if (!Array.isArray(rows)) throw new Error('Missing workspaces.');
  const records = [];
  for (const w of rows) {
    const id = text(w?.cid || w?.covenant || w?.id).toLowerCase();
    if (!HEX64.test(id)) throw new Error('Invalid Studio project ID.');
    records.push({id,name:text(w.name)||text(w.title)||text(w.contract),contract:text(w.contract),
      rev:integer(w.rev),updated:integer(w.updated)});
  }
  return distinct(records);
}

export function findCovenants(local, remote, query) {
  const saved = new Map(remote.map(row=>[row.id,row]));
  const here = new Set(local.map(row=>row.id));
  const terms = query.toLowerCase().trim().split(/\s+/);
  const match = fields => {
    const searchable = fields.join(' ').toLowerCase();
    return terms.every(term=>searchable.includes(term));
  };
  return {
    localRows:local.map(row=>({...row,workspace:saved.get(row.id)}))
      .filter(c=>match([c.id,c.contract,c.address,c.txid,c.workspace?.name,c.workspace?.contract])),
    remoteRows:remote.filter(w=>!here.has(w.id)&&match([w.id,w.name,w.contract])),
  };
}

function scriptAddress(value) {
  try {
    if (typeof value !== 'string' || value.length > 120) return '';
    const decoded = decodeKaspaAddress(value);
    return decoded.prefix === 'kaspa' && decoded.version === ADDRESS_VERSION.SCRIPT_HASH
      ? value.trim().toLowerCase() : '';
  } catch { return ''; }
}
export function savedScripts(rows) {
  const scripts = new Set();
  for (const row of rows) {
    const address = scriptAddress(row.address);
    if (address) scripts.add(address);
  }
  return [...scripts];
}

// A script can back several records. A snapshot describes balances at distinct
// addresses, never individual outpoints, entitlement or the user's net worth.
export function readScriptBalances(addresses, data) {
  const expected = new Set(addresses);
  if (!expected.size || expected.size !== addresses.length || expected.size > MAX_BALANCES ||
      data?.network !== 'mainnet' || data.error || !Array.isArray(data.balances)) throw new Error('Invalid balance reply.');
  const amounts = new Map();
  for (const item of data.balances) {
    const address = item?.address;
    if (!expected.has(address) || amounts.has(address)) throw new Error('Unexpected or duplicate address.');
    amounts.set(address,sompiValue(item.balance));
  }
  const rows = addresses.map(address=>({address,amount:amounts.get(address)??null}));
  const complete = rows.every(row=>row.amount!==null);
  return {rows, total:complete ? rows.reduce((sum,row)=>sum+row.amount,0n) : null};
}

export async function checkSavedScripts(addresses,network,{signal,fetchImpl=pacedFetch}={}) {
  if (!['mainnet','mainnet-1'].includes(network) || !addresses.length ||
      addresses.length > MAX_BALANCES || new Set(addresses).size !== addresses.length ||
      addresses.some(a=>!a||scriptAddress(a)!==a)) throw new Error('Invalid address list.');
  const controller = new AbortController();
  const query = new URLSearchParams({network:'mainnet',addresses:addresses.join(',')});
  try {
    return await boundedApproval(async()=>{
      // GET is the only supported method. No history entry, credentials,
      // redirects, referrer or shared response cache.
      const res = await fetchImpl(apiUrl('/address/balances?'+query),{
        signal:controller.signal,credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer'
      },{timeoutMs:10000});
      if (!res.ok) throw new Error('Address check unavailable.');
      return {...readScriptBalances(addresses,await balancePayload(res)),at:Date.now()};
    },15000,'Address check timed out.',signal);
  } finally { controller.abort(); }
}
