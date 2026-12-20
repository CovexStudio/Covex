import { onMainnet, personalFormat } from './personalDisplay.js';
import { displayBalanceKas, fundingState } from './covenantFunding.js';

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
  const seen=new Set();
  return {...body,covenants:body.covenants.map(row=>{
    if(seen.has(row.tx_id))throw new Error('Duplicate portfolio row');
    seen.add(row.tx_id);
    // Reject contradictory or partial balance evidence without hiding the
    // rest of an otherwise valid contract listing.
    const empty=fundingState(row)==='empty';
    const value=row.current_balance_kas;
    if(empty && value!==0 && !(typeof value==='string' && /^0(?:\.0{1,8})?$/.test(value)))
      return {...row,funding_state:'unverified',current_balance_kas:null};
    return row;
  })};
}

function balanceValue(row) {
  const state = fundingState(row);
  if (state === 'empty') return '0';
  if (state !== 'funded' || !['string','number'].includes(typeof row.current_balance_kas)) return null;
  const amount = displayBalanceKas(row);
  if (!(amount >= 1e-8)) return null;
  // An index reading is an estimate, never a claimable wallet total.
  const value = Number.isFinite(row.current_balance_kas) ? amount : row.current_balance_kas;
  if (typeof value === 'string' && !/^\d{1,20}(?:\.\d{1,8})?$/.test(value)) return null;
  return value;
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
