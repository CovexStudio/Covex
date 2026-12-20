import { sompiValue } from './savedCovenants.js';
import { ADDRESS_VERSION, decodeKaspaAddress } from './multiparty/kaspaAddress.js';

const id=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const validIndex=n=>Number.isSafeInteger(n)&&n>=0&&n<=0xffffffff;

// The platform omits success flags. A reported failure, partial response
// or local cache fallback can never provide a new observation.
export function snapshotStatus(project,body,fromCache,received) {
  if(fromCache)return {problem:'Cached listing · KAS may be stale.'};
  if(!id(project)||body?.ok!==true||body.project!==project||!Array.isArray(body.instances)||
    body.error||body.instances.length>200||!Number.isSafeInteger(received)||received<=0||
    (body.node_read!==undefined&&body.node_read!==true)||
    (body.failed_reads!==undefined&&body.failed_reads!==0)||
    (body.truncated!==undefined&&body.truncated!==false)||
    body.instances.some(i=>typeof i?.unspent!=='boolean'||i.unspent_from!=null))
    return {problem:'Incomplete listing · KAS may be stale.'};
  return {received,project};
}

// No aggregate or child-coin inference. A matching address binds the
// observed P2SH script to the same followed output and public event.
function outputAmount(row) {
  const obs=row.observation;
  if(!obs||obs.txid!==row.txid||obs.index!==row.index||typeof obs.value_sompi!=='string')return null;
  const amount=sompiValue(obs.value_sompi);
  if(!amount||sompiValue(row.value)!==amount||typeof row.address!=='string'||row.address.length>128)return null;
  try {
    const {prefix,version,payload}=decodeKaspaAddress(row.address);
    if(prefix!=='kaspa'||version!==ADDRESS_VERSION.SCRIPT_HASH)return null;
    const hash=Array.from(payload,x=>x.toString(16).padStart(2,'0')).join('');
    return obs.script_public_key_hex==='aa20'+hash+'87'?amount:null;
  }catch{return null;}
}

export function sampleOutputs(item) {
  const project=item?.project?.id,rows=item?.instances;
  if(!id(project)||!item.snapshot?.received||item.snapshot.project!==project||item.snapshot.problem||item.coinsUnread||
    !Array.isArray(rows)||rows.length>200)return null;
  const seen=new Set(),outputs=[];
  for(const row of rows) {
    if(row?.project_id!==project||!id(row.txid)||!validIndex(row.index)||
       row.unspent_from!=null||typeof row.unspent!=='boolean')return null;
    const ref=row.txid+':'+row.index;
    if(seen.has(ref))return null;
    seen.add(ref);
    if(!row.unspent)continue;
    const amount=outputAmount(row);
    if(!amount)return null;
    if(outputs.length<3)outputs.push({ref,amount});
  }
  return outputs.length?outputs:null;
}
