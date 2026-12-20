import { xonlyOfAddress } from '../claim/claimModel.js';
import { sha256Hex } from './codec.js';

const digest=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const title=value=>typeof value==='string'?value.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase():'';
function outpoint(root) {
  return digest(root?.txid)&&Number.isSafeInteger(root.index)&&root.index>=0&&root.index<=65535
    ? root.txid+':'+root.index : '';
}

// Mirrors platform.rs project_id(owner_xonly, first.txid, first.index).
// Subsequent updates keep that original ID even if today's roots changed.
export function newEventId(owner,first) {
  const point=outpoint(first);
  return digest(owner)&&point?sha256Hex(new TextEncoder().encode('covex-project:'+owner+':'+point)):'';
}

export function ownerHistory(rows,address) {
  const owner=xonlyOfAddress(address);
  if(!owner||!Array.isArray(rows))return [];
  const seen=new Set();
  return rows.filter(row=>{
    if(!digest(row?.id)||row.owner_address!==address||row.owner_xonly!==owner||seen.has(row.id))return false;
    seen.add(row.id);
    return true;
  });
}

// Compare only the connected account's already loaded history. Similar names
// and reused coins are hints. Neither determines ownership or availability.
export function publicationHints({rows,address,name,roots,projectId,loadedOwner}) {
  const owner=xonlyOfAddress(address);
  const mismatch=!!(projectId&&owner&&digest(loadedOwner)&&loadedOwner!==owner);
  const proposed=projectId?'':newEventId(owner,roots[0]);
  const points=new Set(roots.map(outpoint).filter(Boolean));
  const wanted=title(name);
  const matches=[];
  let exists=false;
  for(const row of ownerHistory(rows,address)) {
    if(row.id===projectId)continue;
    const reasons=[];
    if(row.id===proposed) {
      exists=true;
      reasons.push('same event ID');
    }
    const prior=row.record?.roots;
    if(Array.isArray(prior)&&prior.some(r=>points.has(outpoint(r))))reasons.push('shared coin');
    if(wanted&&wanted===title(row.record?.name))reasons.push('similar name');
    if(reasons.length)matches.push({id:row.id,reasons});
  }
  if(exists)matches.sort((a,b)=>Number(b.id===proposed)-Number(a.id===proposed));
  const conflict=mismatch?'This event belongs to another creator key. Switch to the publishing account before funding or updating.':
    exists?'This event ID already exists. Open the original under Your events and choose Update.':'';
  return {conflict,matches:matches.slice(0,3),total:matches.length};
}
