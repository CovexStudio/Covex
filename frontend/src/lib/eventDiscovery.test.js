import { expect,it } from 'vitest';
import { listingCount,eventFilterLink,eventFilters,indexEvents,selectEvents,savedEvents,saveEvent,SAVED_EVENTS } from './eventDiscovery.js';
import { encodeKaspaAddress } from './multiparty/kaspaAddress.js';

const creator=encodeKaspaAddress(new Uint8Array(32).fill(1));
const other=encodeKaspaAddress(new Uint8Array(32).fill(2));
const id=i=>i.toString(16).padStart(64,'0');
const row=(i,name='League',created=1,owner=creator)=>({
  kind:'creator_event',project:{id:id(i),created_at:created,owner_address:owner,
    record:{name,kind:{title:'Chess'},summary:'Two-player match',description:'Blitz round'}}
});
const sample=[row(4,'Tournament',4),row(3),row(2,'First',7,other),row(1)];
const filter=overrides=>({...eventFilters(),...overrides});
const ids=(rows,opts)=>selectEvents(indexEvents(rows),filter(opts)).map(e=>e.id);

it('filters only listed public events by multiple terms, id and public creator, with no row mutation',()=>{
  const rows=[...sample,{...row(6),spent:true},{kind:'covenant'},row(3),row(8,'深夜の試合')];
  expect(ids(rows,{query:'  CHESS   League   player blitz '})).toEqual([id(3),id(1)]);
  expect(ids(rows,{query:'試合'})).toEqual([id(8)]);
  expect(ids(rows,{query:id(3)})).toEqual([id(3)]);
  expect(ids(rows,{creator:other})).toEqual([id(2)]);
  expect(ids(rows,{query:'match',creator})).toEqual([id(4),id(3),id(1),id(8)]);
  expect(rows).toHaveLength(8);
});
it('always preserves placement, including saved filters and old shared links',()=>{
  for(const order of ['name','recent','oldest','tvl','listed']) {
    expect(ids(sample,{order})).toEqual([4,3,2,1].map(id));
    expect(ids([...sample].reverse(),{order})).toEqual([1,2,3,4].map(id));
    expect(eventFilters('#events?scope=catalog&sort='+order+'&q=chess')).toEqual(filter({query:'chess'}));
    expect(eventFilterLink({query:'chess',order})).toEqual('/explore#events?q=chess');
    expect(ids(sample,{order,query:'league'})).toEqual([3,1].map(id));
  }
});
it('counts all eligible projects independently of the visible window',()=>{
  expect(listingCount(0,0,false)).toBe('0 live events');
  expect(listingCount(1,1,false)).toBe('1 live event');
  expect(listingCount(11,3,true)).toBe('3 of 11 live events');
  expect(listingCount(1,0,true)).toBe('0 of 1 live event');
  expect(listingCount(243,243,false)).toBe('243 live events');
  expect(listingCount(243,0,true)).toBe('0 of 243 live events');
});
it('links only user-selected public filters in a fragment, excluding saved results, routes and private state',()=>{
  const filters=filter({query:'日 & chess',creator});
  const link=eventFilterLink({...filters,account:other,token:'ignored'});
  expect(link.startsWith('/explore#events?')).toBe(true);
  expect(link).not.toContain('ignored');
  expect(eventFilters(link.slice(link.indexOf('#')))).toEqual(filters);
  expect(eventFilterLink({...filters,saved:true})).toBeNull();
  expect(eventFilters('#events?sort=price&by=bogus&saved=1')).toEqual(eventFilters());
  expect(eventFilters('#events?q='+'a'.repeat(140)).query).toHaveLength(140);
  expect(eventFilters(eventFilterLink({query:'試'.repeat(512)}).slice(8)).query).toBe('試'.repeat(512));
  expect(eventFilters('#events?q='+'a'.repeat(5000))).toEqual(eventFilters());
});
it('persists public ids only, respects other tabs and refuses untrusted or blocked storage',()=>{
  const store=new Map();
  const host={localStorage:{getItem:key=>store.get(key)??null,setItem:(key,val)=>store.set(key,val)}};
  expect(savedEvents(host).size).toBe(0);
  saveEvent(id(3),true,host);
  const bookmarks=saveEvent(id(1),true,host);
  expect(selectEvents(indexEvents(sample),filter({saved:true}),bookmarks).map(x=>x.id)).toEqual([id(3),id(1)]);
  expect([...saveEvent(id(3),false,host)]).toEqual([id(1)]);
  expect(JSON.parse(store.get(SAVED_EVENTS))).toEqual([id(1)]);
  expect(()=>saveEvent('bad',true,host)).toThrow();
  store.set(SAVED_EVENTS,'broken');
  expect(savedEvents(host)).toBeNull();
  expect(()=>saveEvent(id(1),true,host)).toThrow();
  expect(savedEvents({})).toBeNull();
});
it('reconciles an inserted and retired project across 10k synthetic rows without duplicates or lost matches',()=>{
  const rows=Array.from({length:10000},(_,i)=>row(i,i%100===0?'Weekend':'Daily',i+1));
  const options=filter({query:'blitz weekend',order:'recent'});
  const first=ids(rows,options);
  const next=ids([row(10000,'Weekend',10001),rows[100],...rows.slice(1).reverse()],options);
  expect(first).toHaveLength(100);
  expect(next).toEqual([id(10000),id(100),...first.slice(2).reverse()]);
});

it('matches external covenant and transaction IDs from a listed instance only',()=>{
  const listed={...row(7),instances:[{covenant_id:id(21),txid:id(22)}]};
  for(const query of [id(21),id(22),creator]){
    expect(ids([listed],{query})).toEqual([id(7)]);
    expect(ids([{...listed,spent:true}],{query})).toEqual([]);
  }
});

it('matches published root outpoints, creator addresses and full text with long search terms',()=>{
  const prefix='x'.repeat(170);
  const item=row(9,prefix+'Tail');
  item.project.record.roots=[{covenant_id:id(71),txid:id(72),address:other}];
  for(const query of [id(71),id(72),other,creator,prefix+'Tail']) expect(ids([item],{query})).toEqual([id(9)]);
  expect(ids([item],{query:prefix+'X'})).toEqual([]);
});
