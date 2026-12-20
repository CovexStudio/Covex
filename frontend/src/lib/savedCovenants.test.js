import { expect, it, vi } from 'vitest';
import { activityMatches, readCreatorEvents, reviewSchedule } from './activityCenter.js';
import { forgetMine } from './platform/myCovenants.js';
import { checkSavedScripts, readScriptBalances, balancePayload, sompiValue, savedScripts,
  findCovenants, localCovenants, workspaceRows } from './savedCovenants.js';
import { encodeKaspaAddress } from './multiparty/kaspaAddress.js';

const a = 'a'.repeat(64), b='b'.repeat(64);
const script = n => encodeKaspaAddress(new Uint8Array(32).fill(n),{version:8});
const first=script(1), other=script(2);
const wallet=encodeKaspaAddress(new Uint8Array(32).fill(1));
const storage = rows => ({localStorage:{getItem:()=>JSON.stringify(rows)}});
const payload = balances => ({network:'mainnet',balances});

it('matches aliases in a single record and keeps the newest saved revision independently of order',()=>{
  const local=localCovenants(storage([{covenant_id:a,contract:'Rapid Chess',owner:wallet,sompi:'123',saved_at:6},
    {covenant_id:a.toUpperCase(),contract:'Old',saved_at:4}]));
  const cloud=workspaceRows([{cid:a,rev:3,name:'Holiday special',updated:80},{id:a,rev:1,name:'First',updated:30},{cid:b,title:'Escrow'}]);
  const {localRows,remoteRows}=findCovenants(local,cloud,'chess holiday');
  expect(localRows).toHaveLength(1);
  expect(localRows[0]).toMatchObject({amount:123n,workspace:{rev:3}});
  expect(localRows[0]).not.toHaveProperty('owner');
  expect(remoteRows).toHaveLength(0);
  expect(findCovenants(local,cloud,'').remoteRows.map(x=>x.id)).toEqual([b]);
  expect(findCovenants(local,cloud,'Escrow').remoteRows[0].name).toBe('Escrow');
});
it('keeps damaged storage apart from empty, drops malformed amounts and transaction links',()=>{
  expect(localCovenants({})).toBeNull();
  expect(localCovenants(storage([{}]))).toBeNull();
  expect(localCovenants(storage([]))).toEqual([]);
  expect(localCovenants(storage([{covenant_id:a,txid:'not-a-link',sompi:'1e2'}]))[0]).toMatchObject({amount:null,txid:''});
  for (const n of ['18446744073709551616','0.5',-1,null,'',Number.MAX_SAFE_INTEGER+1]) expect(sompiValue(n)).toBeNull();
  expect(sompiValue('18446744073709551615')).toBe(18446744073709551615n);
});
it('reads exact numeric tokens on current engines instead of rounding sompi above 2^53',async()=>{
  const result=await balancePayload(new Response('{"balance":9007199254740993}'));
  expect(sompiValue(result.balance)).toBe(9007199254740993n);
});
it('only checks distinct valid mainnet script addresses and an explicitly requested matching network',async()=>{
  const addresses=savedScripts([wallet,first,first.toUpperCase(),first,other,'kaspa:bad',null].map(address=>({address})));
  expect(addresses).toEqual([first,other]);
  const fetchImpl=vi.fn(async()=>Response.json(payload([{address:first,balance:'9007199254740993'},{address:other,balance:7}])));
  for (const list of [[wallet],[],[first,first],[first,'kaspa:bad'],Array.from({length:51},(_,i)=>script(i))]) {
    await expect(checkSavedScripts(list,'mainnet',{fetchImpl})).rejects.toThrow();
  }
  await expect(checkSavedScripts(addresses,'testnet',{fetchImpl})).rejects.toThrow();
  expect(fetchImpl).not.toHaveBeenCalled();
  const result=await checkSavedScripts(addresses,'mainnet-1',{fetchImpl});
  expect(result.total).toBe(9007199254741000n);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  const [url,opts]=fetchImpl.mock.calls[0];
  expect(new URL(url,'https://fixture.invalid').searchParams.get('addresses')).toBe(first+','+other);
  expect(opts).toMatchObject({cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'});
});
it('never fills in a missing address, duplicate, malformed or wrong-network reading as zero',()=>{
  const row={address:first,balance:0};
  for (const reply of [payload([row,row]),payload([{address:other,balance:1}]),{network:'testnet',balances:[row]}]) {
    expect(()=>readScriptBalances([first],reply)).toThrow();
  }
  for(const partial of [[row],[row,{address:other,balance:9007199254740992}]]) {
    const data=readScriptBalances([first,other],payload(partial));
    expect(data.total).toBeNull();
    expect(data.rows.map(row=>row.amount)).toEqual([0n,null]);
  }
});
it('ends stalled or superseded address checks even if the request ignores cancellation',async()=>{
  const fetchImpl=()=>new Promise(()=>{});
  const controller=new AbortController();
  const active=checkSavedScripts([first],'mainnet',{signal:controller.signal,fetchImpl});
  controller.abort();
  await expect(active).rejects.toThrow();
  vi.useFakeTimers();
  try {
    const timed=expect(checkSavedScripts([first],'mainnet',{fetchImpl})).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(15001);
    await timed;
  } finally {vi.useRealTimers();}
});
it('filters index records by label and ID without presenting a resolution as final',()=>{
  const rows=readCreatorEvents({address:wallet,events:[
    {id:7,event_type:'resolution_signed',network:'mainnet',covenant_id:a},
    {id:3,event_type:'deployed',network:'mainnet',covenant_id:b}
  ]},wallet);
  expect(rows[0].label).toBe('Resolver signature indexed');
  expect(activityMatches(rows,rows[0].label,'AA')).toEqual([rows[0]]);
  expect(activityMatches(rows,rows[1].label,'AA')).toEqual([]);
});
it('schedules an opt-in warning only, removes expired requests and resumes in expiry order',()=>{
  const rows=[{id:b,expiry:1000000},{id:a,expiry:900000}];
  expect(reviewSchedule(rows,1,false)).toEqual({rows:[rows[1],rows[0]],soon:0,next:900000});
  expect(reviewSchedule(rows,1,true)).toMatchObject({soon:1,next:100000});
  expect(reviewSchedule(rows,900000,true)).toEqual({rows:[rows[0]],soon:1,next:1000000});
  expect(reviewSchedule(rows,1000000,true)).toEqual({rows:[],soon:0,next:0});
});

it('keeps damaged responses distinct from empty accounts',()=>{
  expect(()=>workspaceRows([{cid:'partial'}])).toThrow();
  expect(()=>workspaceRows(null)).toThrow();
  expect(workspaceRows([])).toEqual([]);
});

it('preserves same ID records in other accounts and refuses damaged storage on removal',()=>{
  let raw=JSON.stringify([{covenant_id:a,owner:wallet},{covenant_id:a,owner:'other'}]);
  const host={getItem:()=>raw,setItem:(_,v)=>{raw=v;}};
  forgetMine(a,host,wallet);
  expect(JSON.parse(raw)).toEqual([{covenant_id:a,owner:'other'}]);
  raw='[{}]';
  forgetMine(a,host,wallet);
  expect(raw).toBe('[{}]');
});
