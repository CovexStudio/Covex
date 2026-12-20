import { expect,it } from 'vitest';
import { eventFilterLink,eventFilters,indexEvents,selectEvents,savedEvents,saveEvent,SAVED_EVENTS } from './eventDiscovery.js';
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
it('preserves listing order by default and has deterministic ties for user-selected sorts',()=>{
  expect(ids(sample,{})).toEqual([4,3,2,1].map(id));
  expect(ids(sample,{order:'recent'})).toEqual([2,4,1,3].map(id));
  expect(ids(sample,{order:'name'})).toEqual([2,1,3,4].map(id));
  expect(ids([...sample].reverse(),{order:'name'})).toEqual(ids(sample,{order:'name'}));
});
it('links only user-selected public filters in a fragment, excluding saved results, routes and private state',()=>{
  const filters=filter({query:'日 & chess',creator,order:'name'});
  const link=eventFilterLink({...filters,account:other,token:'ignored'});
  expect(link.startsWith('/explore#events?')).toBe(true);
  expect(link).not.toContain('ignored');
  expect(eventFilters(link.slice(link.indexOf('#')))).toEqual(filters);
  expect(eventFilterLink({...filters,saved:true})).toBeNull();
  expect(eventFilters('#events?sort=price&by=bogus&saved=1')).toEqual(eventFilters());
  expect(eventFilters('#events?q='+'a'.repeat(140)).query).toHaveLength(96);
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
  expect(next).toEqual([id(10000),...first.slice(0,-1)]);
});

it('matches external covenant and transaction IDs from a listed instance only',()=>{
  const listed={...row(7),instances:[{covenant_id:id(21),txid:id(22)}]};
  for(const query of [id(21),id(22),creator]){
    expect(ids([listed],{query})).toEqual([id(7)]);
    expect(ids([{...listed,spent:true}],{query})).toEqual([]);
  }
});
