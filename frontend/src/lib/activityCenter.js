import { inspectCosign } from './platform/cosignReview.js';
import { reviewKey } from './activityReminders.js';
import { leads, onMainnet, walletOnMainnet, timestamp } from './personalDisplay.js';
import { apiUrl } from './apiBase.js';
import { balancePayload, sompiValue } from './savedCovenants.js';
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

export function activityAccount({address,appNetwork,networkMismatch,walletNetwork}) {
  if (!address) return {state:'disconnected'};
  if (networkMismatch || !onMainnet(appNetwork) || (walletNetwork!=null&&!walletOnMainnet(walletNetwork))) return {state:'mismatch'};
  try {
    if (decodeKaspaAddress(address).prefix!=='kaspa') return {state:'mismatch'};
  } catch {return {state:'invalid'};}
  let signer=null;
  try {signer=addressToXonlyPubkey(address,appNetwork);} catch { /* No Schnorr signer on a script address. */ }
  return {state:'connected',address:address.trim().toLowerCase(),signer};
}

export function workspaceListings(host=globalThis){
  try {
    const store=host.localStorage;
    const saved=store.getItem('covex:studio-drafts');
    if(saved!==null&&!Array.isArray(JSON.parse(saved)))return null;
    const names=new Map();
    for(const row of listDrafts(store)){
      if(!id64(row.id)||typeof row.source!=='string'||!row.source||names.has(row.id))continue;
      names.set(row.id,{id:row.id,name:typeof row.contract==='string'?row.contract.slice(0,80):''});
    }
    return [...names.values()];
  }catch{return null;}
}

export function deviceDrafts(network,host=globalThis) {
  const studio=workspaceListings(host)?.length??null;
  let logic=null;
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
  valid(data?.address===address && data.network==='mainnet' && !data.network_unsupported && !data.error);
  const amount=sompiValue(data.balance);
  valid(amount!==null);
  return amount;
}

export function readCreatorEvents(data,address) {
  valid(data?.address===address && (data.network==null||onMainnet(data.network)) && !data.network_unsupported && !data.error && Array.isArray(data.events) && data.events.length<=EVENT_LIMIT);
  const seen=new Set();
  return data.events.map(row=>{
    valid(row?.network==='mainnet' && id64(row.covenant_id) && Number.isSafeInteger(row.id) && row.id>0 && !seen.has(row.id));
    seen.add(row.id);
    const type=typeof row.event_type==='string' && Object.hasOwn(ACTION_LABELS,row.event_type)?row.event_type:'';
    const at=timestamp(row.timestamp);
    // A resolver record alone does not establish a final outcome.
    const label=type==='resolution_signed'?'Resolver signature indexed':actionLabel(type).t;
    return {id:row.id,label,contract:row.covenant_id,at};
  });
}

export function activityMatches(rows,label,query,days=0,asOf=0) {
  const match=query.trim().toLowerCase();
  const start=[1,7,30].includes(days)?asOf-days*86400000:null;
  return rows.filter(row=>(start===null || (row.at!=null && row.at>=start && row.at<=asOf))
    && (!label || row.label===label) && row.contract.includes(match));
}

// Only verified spend rows enter this schedule. Recalculate from the wall
// clock on return from suspension, without polling, background reads or pushes.
export function reviewSchedule(entries,now,remind) {
  const rows=entries.filter(row=>row.expiry>now).sort((a,b)=>a.expiry-b.expiry||a.id.localeCompare(b.id));
  const lead=(remind===true?15:leads.includes(remind)?remind:0)*60000;
  let soon=0, next=rows[0]?.expiry||0;
  if (lead) for (const row of rows) {
    if (row.expiry-now<=lead) soon++;
    else next=Math.min(next,row.expiry-lead);
  }
  return {rows,soon,next};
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
      // A verified partial can still be incompatible with the Co-sign page.
      // Show the request ID for recovery, without an unusable reminder.
      try { inspectCosign(spend); }
      catch {
        result.incomplete=true;
        (result.unavailable ??= []).push(spend.id);
        continue;
      }
      result.rows.push({id:spend.id,href:slotLink(spend.id,''),expiry:spend.expires_ms,
        reminderKey:reviewKey(signer,spend,mine), optional:mine.every(slot=>slot.optional)});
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
  const get=async (path,decode)=>{
    const response=await read(apiUrl(path));
    valid(response.ok);
    return decode?decode(response):response.json();
  };
  try {
    return await boundedApproval(async()=>{
      const encoded=encodeURIComponent(address);
      if (kind==='balance') return readActivityBalance(await get('/address/'+encoded+'/balance?network=mainnet',balancePayload),address);
      if (kind==='events') return readCreatorEvents(await get('/events?address='+encoded+'&network=mainnet&limit='+EVENT_LIMIT),address);
      valid(kind==='reviews' && id64(signer));
      return reviews(await get('/platform/pending?signer='+signer+'&limit='+REVIEW_LIMIT),signer,read);
    },15000,'The activity check timed out.',signal);
  } finally {controller.abort();}
}

// Snapshot remounts on identity changes. Only the balance may survive a
// same-account refresh. Never retain spend requests or activity as current.
export function refreshingActivity(parts) {
  const balance=parts.balance;
  return balance?.at ? {balance:{data:balance.data,at:balance.at,refreshing:true}} : {};
}
export function activityResult(parts,kind,part) {
  const previous=parts.balance;
  if (kind==='balance' && part.failed && previous?.at) {
    return {...parts,balance:{data:previous.data,at:previous.at,failed:true}};
  }
  return {...parts,[kind]:part};
}
