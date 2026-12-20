import { cardWindow } from './platform/useCreatorEvents.js';
import {expect,it,vi} from 'vitest';
import {catalogPage,searchCatalog,visibleCatalogItems} from './publicCatalog.js';
import {eventFilterLink,eventFilters} from './eventDiscovery.js';
import {REMOVED_FLOOR} from './removedPagesFloor.js';
import {encodeKaspaAddress} from './multiparty/kaspaAddress.js';

const creator=encodeKaspaAddress(new Uint8Array(32).fill(1));
const id=i=>i.toString(16).padStart(64,'0');
const row=n=>({id:id(n),creator,created_at:123456,name:'Event '+n,summary:'News'});
const tag='b'.repeat(64);
const next=n=>tag+'.123456.'+id(n);
const page=(start=1,count=40,more=true)=>({ok:true,version:1,network:'mainnet',
  items:Array.from({length:count},(_,i)=>row(i+start)),next:more?next(start+count):null});

it('carries only public filters in an opt-in link and never adds a cursor or saved state',()=>{
  const link=eventFilterLink({catalog:true,query:'Test & buy',creator,order:'name',cursor:next(41),private:'secret'});
  expect(link).toBe('/explore#events?q=Test+%26+buy&by='+encodeURIComponent(creator));
  expect(eventFilters(link.slice(8))).toEqual({query:'Test & buy',creator,saved:false});
  expect(eventFilterLink({catalog:true,saved:true})).toBeNull();
});
it('walks tied, explicitly ordered catalog pages beyond 200 with no duplicates',()=>{
  let cursor=null;
  const seen=new Set();
  for(let n=1;n<242;n+=40) {
    const data=catalogPage(n===241?page(241,3,false):page(n),{cursor,creator});
    cursor=data.next;
    for (const item of data.items) seen.add(item.id);
  }
  expect(cursor).toBeNull();
  expect(seen.size).toBe(243);
});
it('never accepts a mismatched anchor, ordering, creator, network, version or duplicate row',()=>{
  for(const body of [page(42),{...page(41),network:'testnet'},{...page(41),version:2},
    {...page(41),next:next(42)},{...page(41),next:'invalid'},page(41,42),page(41,1),
    {...page(41),items:[row(41),row(41)]},{...page(41),items:[row(41),row(40)]}]) {
    expect(()=>catalogPage(body,{cursor:next(41)})).toThrow();
  }
  for(const change of [{name:3},{id:'invalid'},{created_at:-1},{creator:'kaspa:bad'},{summary:'a'.repeat(567)}]) {
    expect(()=>catalogPage({...page(1,1,false),items:[{...row(1),...change}]})).toThrow();
  }
  expect(()=>catalogPage(page(1),{creator:'other'})).toThrow();
});
it('applies the initial retirement floor and live exclusions before rendering',()=>{
  const data={items:[row(1),row(2),{...row(3),id:REMOVED_FLOOR[0]}]};
  expect(visibleCatalogItems(data,{removed:new Set([id(2)])})).toEqual([row(1)]);
  expect(visibleCatalogItems(data,null)).toHaveLength(2);
});
it('never transmits saved ids or ambient account attributes and sends no text in a URL',async()=>{
  const fetchImpl=vi.fn(async()=>Response.json(page(41)));
  await searchCatalog({query:'Public search',cursor:next(41),creator,saved:[id(5)],address:'unknown'},{fetchImpl});
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  const [url,opts]=fetchImpl.mock.calls[0];
  expect(url.endsWith('/platform/catalog')).toBe(true);
  expect(opts).toMatchObject({method:'POST',credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer'});
  expect(JSON.parse(opts.body)).toEqual({q:'Public search',creator,cursor:next(41)});
});
it('distinguishes a rotated catalog from a legacy endpoint and bounds suspended reads',async()=>{
  for (const [status,reason] of [[409,'changed'],[404,'legacy'],[503,'unavailable']]) {
    await expect(searchCatalog({},{fetchImpl:async()=>new Response(null,{status})})).rejects.toThrow(reason);
  }
  await expect(searchCatalog({},{fetchImpl:async()=>Response.json({projects:[]})})).rejects.toThrow('legacy');
  const controller=new AbortController();
  const fetchImpl=()=>new Promise(()=>{});
  const pending=searchCatalog({},{fetchImpl,signal:controller.signal});
  controller.abort();
  await expect(pending).rejects.toThrow('cancelled');
  vi.useFakeTimers();
  try {
    const expired=expect(searchCatalog({},{fetchImpl})).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(12001);
    await expired;
  } finally {vi.useRealTimers();}
});

it('bounds eager cover and coin reads after excluding unlisted projects and reports uncertain legacy limits',()=>{
  for (const n of [199,200,243]) {
    const rows=Array.from({length:n},(_,i)=>({id:id(i)}));
    const input=[{id:'excluded',listed_now:false},...rows];
    const batch=cardWindow(input);
    expect(batch.projects).toEqual(rows.slice(0,200));
    expect(batch.remaining).toEqual(rows.slice(200));
    expect(batch.cardLimit).toBe(n>=200);
    expect(batch.truncated).toBe(n>200);
    expect(input).toHaveLength(n+1);
  }
});

it('counts reviewed projects once, before the eager 200-card window',()=>{
  const rows=Array.from({length:243},(_,i)=>({id:id(i)}));
  const result=cardWindow([...rows,rows[180],null,{id:'bad'},{id:id(400),listed_now:false}]);
  expect([...result.projects,...result.remaining]).toEqual(rows);
});
