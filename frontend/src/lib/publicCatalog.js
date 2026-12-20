import { apiUrl } from './apiBase.js';
import { pacedFetch } from './edgeReadPace.js';
import { mainnetCreator } from './eventDiscovery.js';
import { isRemovedPage } from './removedPages.js';
import { REMOVED_FLOOR } from './removedPagesFloor.js';

const FLOOR = new Set(REMOVED_FLOOR);
const ID = /^[0-9a-f]{64}$/;
const CURSOR = /^([0-9a-f]{64})\.(0|[1-9][0-9]{0,10})\.([0-9a-f]{64})$/;
const valid = ok => {if (!ok) throw new Error('incompatible');};
const follows = (a,b) => a.created_at>b.created_at || (a.created_at===b.created_at&&a.id<b.id);
const boundary = cursor => {
  const match=typeof cursor==='string' && CURSOR.exec(cursor);
  valid(match);
  return {tag:match[1],created_at:Number(match[2]),id:match[3]};
};

export function visibleCatalogItems(page,removed) {
  return page.items.filter(row=>!FLOOR.has(row.id)&&!isRemovedPage(removed,row.id));
}

// The continuation carries the first item's creation time and id. Check
// identity, ordering, and the next boundary before showing a forwarded page.
export function catalogPage(body,{creator='',cursor=null}={}) {
  valid(body?.ok===true && body.version===1 && body.network==='mainnet' && !body.error);
  valid(Array.isArray(body.items) && body.items.length<=40);
  const seen=new Set();
  const items=body.items.map(row=>{
    valid(typeof row?.id==='string' && ID.test(row.id) && !seen.has(row.id));
    seen.add(row.id);
    valid(typeof row.name==='string' && row.name.length<=256 && typeof row.summary==='string' && row.summary.length<=560);
    valid(Number.isSafeInteger(row.created_at)&&row.created_at>=0&&row.created_at<1e11);
    valid(row.creator && mainnetCreator(row.creator)===row.creator && (!creator||creator===row.creator));
    const {id,name,summary,creator:owner,created_at}=row;
    return {id,name,summary,creator:owner,created_at};
  });
  const first=cursor?boundary(cursor):null;
  if (first) valid(items[0]?.id===first.id && items[0].created_at===first.created_at);
  for (let i=1;i<items.length;i++) valid(follows(items[i-1],items[i]));
  if (body.next!==null) {
    const next=boundary(body.next);
    valid(items.length===40 && !seen.has(next.id) && follows(items.at(-1),next) && (!first || first.tag===next.tag));
  }
  return {items,next:body.next};
}

export async function searchCatalog({query='',creator='',cursor=null}, {signal,fetchImpl=pacedFetch}={}) {
  valid(typeof query==='string' && query.length<=96 && (!creator||mainnetCreator(creator)===creator));
  if (cursor!==null) boundary(cursor);
  if (signal?.aborted) throw new Error('cancelled');
  const controller = new AbortController();
  const abort=()=>controller.abort();
  let timer;
  const deadline = new Promise((_,reject)=>{
    controller.signal.addEventListener('abort',()=>reject(new Error(signal?.aborted?'cancelled':'timeout')),{once:true});
    timer=setTimeout(abort,12000);
  });
  signal?.addEventListener('abort',abort,{once:true});
  async function read() {
    // Whitelist the three public fields. No ambient account, saved filters,
    // cache key or query string, and no search until explicit submission.
    const response=await fetchImpl(apiUrl('/platform/catalog'),{
      method:'POST',credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
      signal:controller.signal,headers:{'content-type':'application/json',accept:'application/json'},
      body:JSON.stringify({q:query.trim(),creator,cursor}),
    },{timeoutMs:10000});
    if (response.status===409) throw new Error('changed');
    if ([404,405,501].includes(response.status)) throw new Error('legacy');
    if (!response.ok) throw new Error('unavailable');
    const data=await response.json().catch(()=>null);
    if (!data || !('version' in Object(data))) throw new Error('legacy');
    return catalogPage(data,{cursor,creator});
  }
  try {return await Promise.race([read(),deadline]);}
  finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',abort);
  }
}
