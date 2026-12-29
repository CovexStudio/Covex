import { describe, expect, it } from 'vitest';
import { bytesToHex, encodeState } from './platform/codec.js';
import { eventSchedule, lifecycle } from './listingSchedule.js';
import { eventFilters, eventFilterLink } from './eventDiscovery.js';

const rules = [
  ['PriceEvent','95417563d93413f88903bd0720282be4161e4d3735e89847513d301fde346225',105,20,2,3,4],
  ['Raffle','87a88bc237698e9c32f296bfe2f8a6d66f996096d517aac1873ff3a416cbc1ff',144,21,2,4,6],
  ['SnakePot','a6500455b4449aae1d841269efb084b685edba4fc247a6c8c2d5c79dea084ce7',69,11,3,5,6],
  ['KDPool','24aaf87debf14d24958a345858ee588fb6d7abb6c2646f5c8272b6d39c9b7b19',81,10,null,3,4],
];
const now = 1000000;
function listing([name,source_sha256,state_len,count,pos]=rules[0],phase=0) {
  const id='a'.repeat(64), covenant_id='b'.repeat(64);
  const fields = [{name:'phase',type:{kind:'int'}},{name:'rest',type:{kind:'bytes'}}];
  const bytes = state_len - (state_len > 85 ? 11 : 10);
  const state_hex = bytesToHex(encodeState(fields,{phase,rest:'00'.repeat(bytes)}));
  const ctor_args = Array(count).fill(null);
  if (pos !== null) ctor_args[pos] = {kind:'int',value:900,data:900};
  const root={contract:name,covenant_id};
  return {project:{id,record:{name:'Closed since 2001',roots:[root],contracts:[{name,ctor_args}]},
    compiled:{[name]:{source_sha256,state_len,state_fields:fields}}},
    instances:[{...root,project_id:id,unspent:true,state_hex}],snapshot:{project:id,received:now}};
}
const inspect = (item,tip=900,at=now) => lifecycle(eventSchedule(item),tip,at);
describe('Explore event status',()=>{
  for (const rule of rules) it(rule[0]+' follows the inclusive close score, then the actual phase',()=>{
    const close = rule[4]===null ? 631678465 : 900;
    expect(inspect(listing(rule),close-1)).toEqual({ended:false,label:''});
    expect(inspect(listing(rule),close)).toEqual({ended:true,label:'Awaiting closure'});
    expect(inspect(listing(rule),close+400).label).toBe('Awaiting closure');
    expect(inspect(listing(rule,rule[5]),null).label).toBe(rule[0]==='SnakePot'?'Prize paid':'Payout phase');
    expect(inspect(listing(rule,rule[6]),null)).toEqual({ended:true,label:'Refund phase'});
    expect(inspect(listing(rule,99)).label).toBe('Status unavailable');
  });
  it('distinguishes proposals, results and reveals from payment',()=>{
    expect(inspect(listing(rules[0],1)).label).toBe('Awaiting result');
    expect(inspect(listing(rules[0],2)).label).toBe('Result proposed');
    expect(inspect(listing(rules[1],3)).label).toBe('Awaiting reveal');
  });
  it('never promotes an unknown program from its name or date',()=>{
    const row=listing();
    row.project.compiled.PriceEvent.source_sha256='0'.repeat(64);
    expect(eventSchedule(row)).toBeNull();
    expect(inspect(row)).toEqual({ended:false,label:'Status unavailable'});
  });
  it('requires a current matching root and a valid state',()=>{
    for (const change of [
      r=>r.snapshot.problem='Cached',r=>r.coinsUnread=true,r=>r.snapshot.project='other',
      r=>r.instances[0].project_id='other',r=>r.instances[0].covenant_id='c'.repeat(64),
      r=>r.instances.push(r.instances[0]),r=>r.instances[0].unspent=false,r=>r.instances[0].state_hex='00',
      r=>r.project.compiled.PriceEvent.state_fields[0].type.kind='bool',
    ]) {
      const row=listing(rules[0],4);
      change(row);
      expect(inspect(row)).toEqual({ended:false,label:'Status unavailable'});
    }
    expect(inspect(listing(),900,now+120000).ended).toBe(false);
    for(const tip of [null,NaN,'900',Infinity,-1]) expect(inspect(listing(),tip).ended).toBe(false);
  });
  it('rejects ambiguous scores, unsafe numbers and timestamp lock times',()=>{
    for(const value of [0,null,'1',0.25,500_000_000_000,Number.MAX_SAFE_INTEGER+1]){
      const row=listing();
      row.project.record.contracts[0].ctor_args[2]={kind:'int',value,data:value};
      expect(inspect(row,Number.MAX_SAFE_INTEGER).label).toBe('Status unavailable');
    }
    const row=listing();
    row.project.record.contracts[0].ctor_args[2].data=1;
    expect(inspect(row).ended).toBe(false);
  });
  it('supports direct links without publishing private saved state',()=>{
    const filters = eventFilters('#events?view=ended&q=raffle&sort=name');
    expect(filters.ended).toBe(true);
    expect(eventFilterLink(filters)).toBe('/explore#events?view=ended&q=raffle');
    expect(eventFilterLink({...filters,saved:true})).toBeNull();
    expect(eventFilters('#events?view=unknown').ended).toBeUndefined();
  });
});
