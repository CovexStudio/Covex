import { it, expect } from 'vitest';
import { participantTag, participation, deviceEvents } from './activityLibrary.js';
const a='ab'.repeat(32), b='14'.repeat(32), tx='7f'.repeat(32);
const record={covenant_id:b,tx_id:tx,index:1,network:'mainnet',participant:participantTag(a),redeem_hex:'private'};
const storage=rows=>({localStorage:{getItem:()=>JSON.stringify(rows)}});
it('keeps participation local, tied to the initiating mainnet account and independent of archived projects',()=>{
  const device=storage([record,record,{...record,network:'testnet'}, {...record,index:2,participant:null}]);
  expect(participation(a,device)).toEqual([{contract:b,outpoint:tx+':1'}]);
  for (const signer of [b,undefined,'bad']) expect(participation(signer,device)).toEqual([]);
  expect(participantTag(a)).not.toContain(a);
  expect(participation(a,storage([record,{...record,covenant_id:a}]))).toBeNull();
});
it('keeps saved public events separate from receipts, rejects bad links and distinguishes unavailable storage',()=>{
  expect(deviceEvents(storage([a,a,b]))).toEqual([b,a]);
  expect(deviceEvents(storage([a,'../invalid']))).toBeNull();
  expect(deviceEvents({})).toBeNull();
  expect(participation(a,{})).toBeNull();
  expect(participation(a,storage([{...record,index:1.5}]))).toBeNull();
  expect(participation(a,storage([{...record,covenant_id:'malformed'}]))).toBeNull();
});
