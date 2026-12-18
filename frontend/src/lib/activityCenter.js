import { apiUrl } from './apiBase.js';
import { pacedFetch } from './edgeReadPace.js';
import { boundedApproval } from './signingRequest.js';
import { ACTION_LABELS, actionLabel } from './actionLabels.js';
import { addressToXonlyPubkey, decodeKaspaAddress } from './multiparty/kaspaAddress.js';
import { getPending, slotLink } from './platform/pendingSlot.js';
import { slotIsFor } from './platform/partialSpend.js';
import { listDrafts } from './platform/studioDrafts.js';

const id64 = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const valid = ok => {if (!ok) throw new Error('Unverified response.');};
export const REVIEW_LIMIT=4;
const EVENT_LIMIT=8;

export function activityAccount({address,appNetwork,networkMismatch}) {
  if (!address) return {state:'disconnected'};
  if (networkMismatch || !['mainnet','mainnet-1'].includes(appNetwork)) return {state:'mismatch'};
  try {
    if (decodeKaspaAddress(address).prefix!=='kaspa') return {state:'mismatch'};
  } catch {return {state:'invalid'};}
  let signer=null;
  try {signer=addressToXonlyPubkey(address,appNetwork);} catch { /* No Schnorr signer on a script address. */ }
  return {state:'connected',address:address.trim().toLowerCase(),signer};
}

export function deviceDrafts(network,host=globalThis) {
  // Drafts have no account binding. Never surface their content under a wallet identity.
  let studio=null,logic=null;
  try {
    const store=host.localStorage;
    const saved=store.getItem('covex:studio-drafts');
    if (saved===null || Array.isArray(JSON.parse(saved))) {
      const ids=listDrafts(store).filter(x=>id64(x.id)&&typeof x.source==='string'&&x.source).map(x=>x.id);
      studio=new Set(ids).size;
    }
  } catch { /* blocked or malformed local data */ }
  try {
    const saved=host.sessionStorage.getItem('covex.logic.v1.'+network);
    if (!saved) logic=0;
    else if (saved.length<160000) {
      const data=JSON.parse(saved);
      if (data?.project?.network===network && data.project.schema===1 && id64(data.checksum)) logic=1;
    }
  } catch { /* blocked or malformed session data */ }
  return {studio,logic};
}

export function readActivityBalance(data,address) {
  valid(data?.address===address && data.network==='mainnet' && !data.error);
  const n=data.balance;
  valid((Number.isSafeInteger(n)&&n>=0) || (typeof n==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(n)));
  valid(BigInt(n)<=18446744073709551615n);
  return BigInt(n);
}

export function readCreatorEvents(data,address) {
  valid(data?.address===address && !data.error && Array.isArray(data.events) && data.events.length<=EVENT_LIMIT);
  const seen=new Set();
  return data.events.map(row=>{
    valid(row?.network==='mainnet' && id64(row.covenant_id) && Number.isSafeInteger(row.id) && row.id>0 && !seen.has(row.id));
    seen.add(row.id);
    const type=typeof row.event_type==='string' && Object.hasOwn(ACTION_LABELS,row.event_type)?row.event_type:'';
    const at=Number.isSafeInteger(row.timestamp)&&row.timestamp>0&&row.timestamp<1e11?row.timestamp*1000:null;
    return {id:row.id,label:actionLabel(type).t,contract:row.covenant_id,at};
  });
}

async function reviews(data,signer,fetchImpl) {
  valid(data?.ok===true && Array.isArray(data.spends) && data.spends.length<=REVIEW_LIMIT && Number.isSafeInteger(data.now_ms) && data.now_ms>0);
  const result={rows:[],incomplete:false};
  const seen=new Set();
  for (const candidate of data.spends) {
    try {
      valid(id64(candidate?.id) && Array.isArray(candidate.signers) && candidate.signers.includes(signer));
      if (seen.has(candidate.id)) continue;
      seen.add(candidate.id);
      // A server summary names a key but cannot prove who still needs to sign.
      // getPending recomputes the content id and verifies each existing signature.
      const spend=await getPending(candidate.id,{fetchImpl});
      valid(spend.id===candidate.id && !spend.dropped.length && spend.slots.some(slot=>slot.signed) &&
        spend.slots.some(slot=>slotIsFor(slot,signer)) && Number.isSafeInteger(spend.expires_ms) && spend.expires_ms<=Math.min(Date.now(),data.now_ms)+168*3600000+300000);
      if (spend.expires_ms<=Math.max(Date.now(),data.now_ms) || spend.complete) continue;
      const mine=spend.missing.filter(slot=>slotIsFor(slot,signer));
      if (!mine.length) continue;
      result.rows.push({id:spend.id,href:slotLink(spend.id,''),expiry:spend.expires_ms,
        optional:mine.every(slot=>slot.optional)});
    } catch {result.incomplete=true;}
  }
  return result;
}

// First-party, read-only snapshots. Each section has its own wall-clock budget,
// including queue time, response parsing and any per-spend verification reads.
export async function loadActivity(kind,account,{signal,fetchImpl=pacedFetch}={}) {
  const verified=activityAccount({...account,appNetwork:'mainnet'});
  valid(account?.state==='connected' && verified.state==='connected' &&
    verified.address===account.address && verified.signer===account.signer);
  const {address,signer}=account;
  const controller=new AbortController();
  const read=(url,init={})=>{
    controller.signal.throwIfAborted();
    return fetchImpl(url,{...init,signal:controller.signal,cache:'no-store',credentials:'omit',
      redirect:'error',referrerPolicy:'no-referrer'},{timeoutMs:10000});
  };
  const get=async path=>{
    const response=await read(apiUrl(path));
    valid(response.ok);
    return response.json();
  };
  try {
    return await boundedApproval(async()=>{
      const encoded=encodeURIComponent(address);
      if (kind==='balance') return readActivityBalance(await get('/address/'+encoded+'/balance?network=mainnet'),address);
      if (kind==='events') return readCreatorEvents(await get('/events?address='+encoded+'&network=mainnet&limit='+EVENT_LIMIT),address);
      valid(kind==='reviews' && id64(signer));
      return reviews(await get('/platform/pending?signer='+signer+'&limit='+REVIEW_LIMIT),signer,read);
    },15000,'The activity check timed out.',signal);
  } finally {controller.abort();}
}
