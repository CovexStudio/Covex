import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { listingPage, mergeListingRows } from '../eventDiscovery.js';
import { sortPublicEvents } from '../eventOrder.js';
import { activePlacementRank } from '../explorerSort.js';
import { lifecycle } from '../listingSchedule.js';
import { cardData } from '../platform/cardFrame.js';
import { eventListing, rememberBalance, currentListing, addressEstimate } from '../platform/useCreatorEvents.js';
import { DiscoveryCard, DiscoveryTools } from '../../pages/DiscoveryTools.jsx';
import { personalFormat } from '../personalDisplay.js';

const id = n => n.toString(16).padStart(64,'0');
const now = 1780000000000;
const display = personalFormat({region:'en-US',zone:'UTC'});
const listing = (n,sompi='1') => ({
  kind:'creator_event',project:{id:id(n),record:{name:'Same name'}},sompi,
  snapshot:{project:id(n),received:now},timestamp:10+n,
});
const output = n => ({tx_id:id(n),network:'mainnet'});
const read = patch=>listingPage({offset:2,covenants:[output(1),output(2)],total:5,...patch},2,2,'mainnet');

it('uses raw offsets while merging repeated outputs within and across batches',()=>{
  const existing = [output(10)];
  const other = {...output(10),tx_id:id(10)+':1'};
  const alias = {...output(10),tx_id:id(10).toUpperCase()+':0'};
  expect(mergeListingRows(existing,[output(10),alias,other,other,output(4)])).toEqual([...existing,other,output(4)]);
  expect(read({covenants:[output(10),alias]})).toEqual({rows:[output(10)],more:true,total:5});
  expect(read({total:4})).toEqual({rows:[output(1),output(2)],more:false,total:4});
});
it('refuses stale pages and incomplete or wrong-network responses before advancing',()=>{
  expect(listingPage).toBeTypeOf('function');
  for (const patch of [{offset:0},{offset:'2'},{total:-1},{total:'5'},{covenants:[null]},
    {covenants:[]},{error:'partial'},{covenants:null},{covenants:[output(1),output(2),output(3)]},
    {network:'testnet'},{covenants:[{...output(1),network:'testnet'}]},{covenants:[output(1)]},
    {offset:undefined},{total:0},{covenants:[output(1),{tx_id:id(3)+':4294967296'}]}])
    expect(()=>read(patch)).toThrow();
});
it('ranks distinct projects sharing a title by one sompi even above the JS integer boundary',()=>{
  const larger = listing(1,'9007199254740993');
  const smaller = listing(2,'9007199254740992');
  const paid = {...smaller,placement_rank:100,placement_expires_at:20};
  const sort = (rows,at)=>sortPublicEvents(rows,r=>Number(r.sompi),at);
  expect(sort([paid,larger],20)).toEqual([paid,larger]);
  expect(sort([paid,larger],21)).toEqual([larger,paid]);
  expect(sort([{...larger,coinsUnread:true},smaller],21)[0]).toBe(smaller);
  expect(activePlacementRank(paid,21)).toBe(0);
  expect(lifecycle({received:now,close:5},5,now)).toEqual({ended:true,label:'Awaiting closure'});
});
it('uses the exact observed value, retaining it only as a timed stale reading on failure',()=>{
  const project = listing(1).project;
  const amount = '9007199254740993';
  const ref = {txid:id(2),index:0};
  const coin = {...ref,project_id:project.id,unspent:true,value:Number(amount),
    observation:{...ref,value_sompi:amount}};
  const reply = {ok:true,project:project.id,instances:[coin]};
  const fresh = eventListing(project,{got:reply,received:now},now);
  expect(fresh.sompi).toBe(amount);
  expect(cardData(fresh).assets[0].amount).toBe(amount);
  const unread = eventListing(project,{got:reply,fromCache:true},now);
  expect(unread.coinsUnread).toBe(true);
  expect(cardData(unread).assets[0].amount).toBeNull();
  const stale = rememberBalance(unread,fresh);
  expect(stale.prior).toEqual({sompi:amount,received:now});
  expect(rememberBalance(unread,listing(2)).prior).toBeUndefined();
  expect(rememberBalance(unread,stale).prior).toEqual(stale.prior);
  expect(eventListing(project,{got:{...reply,instances:[coin,coin]},received:now},now).coinsUnread).toBe(true);
});
const dir = {display,saved:null,filters:{query:'',creator:'',saved:false},mutes:{},placementNow:20,
  rows:[listing(1)],total:1,uncertain:true};
const card = (item,phase) => renderToStaticMarkup(<DiscoveryCard item={item}
  directory={{...dir,phases:new Map([[item.project.id,phase]])}}>{()=>null}</DiscoveryCard>);
it('exposes an exact estimate and discloses paid priority separately from an unexecuted close',()=>{
  const item = {...listing(1,'9007199254740993'),placement_rank:100,placement_expires_at:20};
  const awaiting = {ended:true,label:'Awaiting closure'};
  const html = card(item,awaiting);
  expect(html).toMatch(/sponsored/i);
  expect(html).toContain('9007199254740993 sompi');
  expect(html).toContain('90,071,992.54740993');
  expect(html).toMatch(/close transaction/i);
  expect(card({...item,placement_expires_at:19},awaiting)).not.toMatch(/sponsored/i);
  const stale = card({...item,coinsUnread:true,prior:{sompi:'1',received:now}},awaiting);
  expect(stale).toMatch(/stale/i);
  expect(stale).toContain('0.00000001');
  expect(stale).not.toContain('9007199254740993');
  const tools=renderToStaticMarkup(<DiscoveryTools directory={dir} ready/>);
  expect(tools).toMatch(/ranking/i);
  expect(tools).not.toContain('1 live event');
  expect(renderToStaticMarkup(<DiscoveryTools directory={{...dir,filters:{...dir.filters,ended:true}}} ready/>)).toContain('1 ended event');
});

it('expires stale readings and paid labels independently of settlement',()=>{
  const paid={...listing(2),placement_rank:100,creator_tier:'MAX',placement_expires_at:20};
  expect(currentListing(paid,now+1000,20)).toBe(paid);
  const expired=currentListing(paid,now+1000,21);
  expect(expired.creator_tier).toBeUndefined();
  expect(expired.coinsUnread).toBeFalsy();
  const stale=currentListing(paid,now+120000,20);
  expect(stale.coinsUnread).toBe(true);
  expect(stale.prior).toEqual({sompi:'1',received:now});
  expect(stale.creator_tier).toBe('MAX');
  expect(cardData(stale).assets[0].amount).toBeNull();
});

it('counts followed, child and address-only outputs once and rejects contradictory values',()=>{
  const base={...listing(1,'12'),instances:[{txid:id(10),index:0,unspent:true,value:'10'}],
    childRows:[{txid:id(10),index:1,unspent:true,value:'2'}]};
  const a={txid:id(10).toUpperCase(),index:0,amount:'10'};
  const b={txid:id(10),index:1,amount:'2'};
  const c={txid:id(10),index:2,amount:'3'};
  expect(addressEstimate(base,{A:[a,c],B:[b,c]})).toEqual({sompi:'15',extra_coins:1});
  for (const own of [null,{A:[{...a,amount:'11'}]},{A:[{...b,amount:'22'}]},
    {A:[c],B:[{...c,amount:'7'}]},{A:[{...c,amount:'18446744073709551615'}]}])
    expect(addressEstimate(base,own)).toBeNull();
});
