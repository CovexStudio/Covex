import { mainnetAddress, onMainnet, personalFormat, timestamp } from './personalDisplay.js';
import { fundingState } from './covenantFunding.js';
import { legacyKasDecimal, lockedSompiFromKas } from './deployQuote.js';

const contractId=id=>typeof id==='string' && /^[a-f0-9]{64}(?::[0-9]{1,10})?$/i.test(id);
const scoped=(data,address)=>data?.address===address && !data.error && !data.network_unsupported &&
  (data.network==null||onMainnet(data.network));

export function portfolioHistory(data,address){
  const ids=new Set();
  if(!scoped(data,address)||!Array.isArray(data.events)||data.events.length>20)throw new Error('Activity unavailable');
  for(const row of data.events){
    if(!row||!onMainnet(row.network)||!Number.isSafeInteger(row.id)||row.id<=0||ids.has(row.id)||
        (row.covenant_id!=null&&!contractId(row.covenant_id))||typeof row.event_type!=='string'||
        (row.detail!=null&&typeof row.detail!=='string'))throw new Error('Activity unavailable');
    ids.add(row.id);
  }
  return data.events;
}

// Deployed records can identify output zero by either txid or txid:0.
function outputKey(row) {
  const [txid,index='0'] = row.tx_id.toLowerCase().split(':');
  if (Number(index) > 0xffffffff) throw new Error('Invalid portfolio output');
  return txid + ':' + Number(index);
}

// The index is consistent for one request. A later OFFSET request can read
// a different order. Track only canonical IDs from accepted pages, never a
// running balance. A discrepancy requires a new walk from page one.
export function portfolioWalk() {
  const owners = new Map(), sizes = new Map();
  let total, changed, revision;
  const standalone = offset => offset === 0 && sizes.size === 1 && sizes.has(0);
  // A refresh of page one alone starts a new reading. Navigation, including
  // Previous, must use the original order until the user restarts.
  function expected(offset) {
    return standalone(offset) ? undefined : revision;
  }
  function refuseRevision() {
    changed = 'revision';
    return changed;
  }
  function reset() {
    owners.clear();
    sizes.clear();
    total = undefined;
    revision = undefined;
    changed = null;
  }
  function remember(body) {
    const {offset,total_covenants:count,covenants,portfolio_revision:next} = body;
    if (changed) return changed;
    if (Object.hasOwn(body,'portfolio_revision') &&
        (typeof next !== 'string' || !/^[0-9a-f]{64}$/.test(next))) {
      if (total !== undefined) return refuseRevision();
      throw new Error('Invalid portfolio ordering revision');
    }
    if (standalone(offset)) reset();
    // Two legacy pages retain the local overlap checks. Never mix a
    // versioned list with a response from an older server in either order.
    if (total !== undefined && next !== revision) return refuseRevision();
    const keys = covenants.map(outputKey);
    if (total !== undefined && count !== total) changed = 'total';
    else if (keys.some(key => owners.has(key) && owners.get(key) !== offset)) changed = 'overlap';
    else if (sizes.has(offset) && (sizes.get(offset) !== keys.length || keys.some(key => !owners.has(key)))) {
      changed = 'membership';
    }
    if (changed) return changed;
    total = count;
    revision = next;
    sizes.set(offset, keys.length);
    for (const key of keys) owners.set(key, offset);
    return null;
  }
  return {remember, reset, expected, refuseRevision};
}

export function portfolioRows(body, address, offset, network) {
  if (!body || body.error || !Array.isArray(body.covenants) ||
      (body.address != null && body.address !== address) || (offset && body.offset !== offset) ||
      body.covenants.some(x => !x || typeof x.tx_id !== 'string' || !x.tx_id))
    throw new Error('Address data unavailable');
  if (network!==undefined && (!onMainnet(network) || !scoped(body,address) || body.offset!==offset ||
      !Number.isSafeInteger(body.total_covenants) || body.total_covenants<0 || body.covenants.length>100 ||
      body.covenants.some(x=>!contractId(x.tx_id) || x.creator_addr!==address || !onMainnet(x.network))))
    throw new Error('Address data unavailable');
  if (network===undefined) return body;
  if (body.covenants.length !== Math.min(100, Math.max(0, body.total_covenants - offset)))
    throw new Error('Incomplete portfolio page');
  const seen = new Map();
  for (const row of body.covenants) {
    const key = outputKey(row);
    const previous = seen.get(key);
    if (previous) {
      if (!row.address || row.address !== previous.address || row.balance_checked_at !== previous.balance_checked_at ||
          row.current_balance_kas !== previous.current_balance_kas || fundingState(row) !== fundingState(previous))
        throw new Error('Conflicting portfolio rows');
      continue;
    }
    const value = row.current_balance_kas;
    const inconsistent = fundingState(row) === 'empty' && value !== 0 &&
      !(typeof value === 'string' && /^0(?:\.0{1,8})?$/.test(value));
    seen.set(key, inconsistent ? {...row,funding_state:'unverified',current_balance_kas:null} : row);
  }
  return {...body,covenants:[...seen.values()]};
}

function balanceValue(row) {
  const state = fundingState(row);
  if (state === 'empty') return '0';
  if (state !== 'funded') return null;
  const raw = row.current_balance_kas;
  const text = typeof raw === 'number' ? legacyKasDecimal(raw) : raw;
  if (typeof text !== 'string' || text.trim() !== text || !lockedSompiFromKas(text)) return null;
  return text;
}

// The index reads the whole script address, so even distinct outputs may
// refer to the same balance. A partial sum would overstate what we know.
export function portfolioSubtotal(rows) {
  const byAddress = new Map();
  const unavailable = {sompi:null, addresses:0};
  for (const row of rows) {
    if (!timestamp(row.balance_checked_at) || !mainnetAddress(row.address)) return unavailable;
    const address = row.address.trim().toLowerCase();
    const amount = lockedSompiFromKas(balanceValue(row));
    if (amount === null || (byAddress.has(address) && byAddress.get(address) !== amount)) return unavailable;
    byAddress.set(address,amount);
  }
  if (!byAddress.size) return unavailable;
  let sompi = 0n;
  for (const amount of byAddress.values()) sompi += amount;
  return {sompi,addresses:byAddress.size};
}

export function checkedAmount(row, display=personalFormat()) {
  const value=balanceValue(row);
  return value==null?null:display.indexed(value);
}

export function matchPortfolio(rows, search, state) {
  const term = search.trim().toLowerCase();
  return rows.filter(row => {
    const status = balanceValue(row) === null ? 'unverified' : fundingState(row);
    return (!state || status === state) && (!term || [row.name,row.covenant_type,row.description,
      row.category,row.tx_id,row.address].some(field => String(field || '').toLowerCase().includes(term)));
  });
}
