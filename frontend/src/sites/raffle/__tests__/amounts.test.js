import { describe, it, expect } from 'vitest';
import { blake2b32, bytesToHex, hexToBytes, p2shSpkHex } from '../../../lib/platform/codec.js';
import { ticketQuote, checkTicketPlan } from './unsignedPlans.js';
import * as math from '../raffleMath.js';

const template='5ca114c2bb48d74b0060452f3dd63b3646473a70f62378a42de35484657a1b20';
const salt='78'.repeat(32);
const owner='c'.repeat(64);
const entropy='12'.repeat(32);
const mixed=bytesToHex(blake2b32(hexToBytes(entropy+salt+owner)));
const current={receipt_template:template,phase:0,tickets:2,receipts:1,prop_ts:0,round_hash:'00'.repeat(32),entropy,win:0};
const after={...current,tickets:5,receipts:2,entropy:mixed};
const stateHex=(tickets,receipts,seed)=>'20'+template+'080000000000000000'+'08'+tickets+'00'.repeat(7)+'08'+receipts+'00'.repeat(7)+'08'+'00'.repeat(8)+'20'+'00'.repeat(32)+'20'+seed+'08'+'00'.repeat(8);
const successor=stateHex('05','02',mixed);
const row = {
  network:'mainnet', covenant_id:'a'.repeat(64), redeem_hex:'6b'+stateHex('02','01',entropy)+'ab',
  ctor_values:{ticket:'100000001',fee_bps:101,close_daa:1000},
  state:current,
  current_coin:{unspent:true,tx_id:'b'.repeat(64),index:3,value_sompi:'250000002'},
};
const prefix='6b08020000000000000008030000000000000020';
const receipt={redeem_hex:prefix+owner+'ab',value_sompi:50000000};
const output=value=>({value_sompi:value,covenant:{covenant_id:row.covenant_id,authorizing_input:0}});
const plan={
  success:true,kind:'raffle',entry:'buy',tx_version:1,signed:false,broadcast:false,submit:false,
  funding_input_needed:true,payload_hex:'6376780100'+successor,
  inputs:[{sig_slots:[],previous_outpoint:{transaction_id:row.current_coin.tx_id,index:3},value_sompi:250000002,redeem_hex:row.redeem_hex}],
  outputs:[{...output(550000005),redeem_hex:'6b'+successor+'ab'},{...output(50000000),...receipt}],
  current_state:row.state,successor:{redeem_hex:'6b'+successor+'ab',state:after},
  receipt:{...receipt,side:2,amount:3,owner_pk:owner},
};

for (const item of plan.outputs) item.script_public_key_hex=p2shSpkHex(hexToBytes(item.redeem_hex));

describe('Exact raffle amounts and review',()=>{
  it('floors the share once in sompi and shows the remaining one-sompi digits',()=>{
    const f=math.raffleFacts(row);
    expect(math.kas(f.prize)).toBe('1.97980002 KAS');
    expect(math.kas(f.fee)).toBe('0.0202 KAS');
    expect(math.kas(1)).toBe('0.00000001 KAS');
    expect(math.kas(null)).toBe('Unavailable');
    expect(math.kas('9007199254740993')).toBe('90,071,992.54740993 KAS');
    expect(math.kas(9007199254740992)).toBe('Unavailable');
  });
  it('does not replace missing or invalid values with a default rate or zero',()=>{
    for(const ctor_values of [{ticket:100000001},{ticket:100000001,fee_bps:0},{ticket:1,fee_bps:101},{fee_bps:101}]){
      expect(math.raffleFacts({...row,ctor_values}).prize).toBeNull();
    }
    expect(math.raffleFacts({...row,state:{phase:0}}).prize).toBeNull();
    expect(math.raffleFacts({...row,state:{}}).phase).toBeNull();
  });
  it('rejects invalid quantities, stale rows and sales after close before requesting a review',()=>{
    expect(ticketQuote(row,'3',999)).toMatchObject({count:3,cost:300000003n,total:353500003n});
    for(const count of ['0','10001','1.5','2x','-1','1e2','',false])expect(ticketQuote(row,count,999).error).toBeTruthy();
    for(const now of [null,1000,1001]) expect(ticketQuote(row,3,now).error).toBeTruthy();
    for(const patch of [{unspent:false},{unspent:null},{unspent_from:'old'},{index:null},{network:'other'},{redeem_hex:'0123'},{value_sompi:200000001},{value_sompi:9007199254740992}]){
      expect(ticketQuote({...row,current_coin:{...row.current_coin,...patch}},3,999).error).toBeTruthy();
    }
    for(const state of [{receipts:0},{close_at:1001},{ticket_units:100000002},{event_fee_bps:200}]){
      expect(ticketQuote({...row,state:{...row.state,...state}},3,999).error).toBeTruthy();
    }
    expect(ticketQuote({...row,state:{phase:0,tickets:99999999,receipts:1}},3,999).error).toBeTruthy();
  });
  it('binds the wallet review to the current coin, exact successor, ticket range and owned receipt',()=>{
    const verify=p=>checkTicketPlan(row,ticketQuote(row,3,999),p,owner,salt);
    expect(()=>verify(plan)).not.toThrow();
    for(const change of [
      p=>p.inputs[0].previous_outpoint.index=0,p=>p.inputs[0].value_sompi++,
      p=>p.outputs[0].value_sompi--,p=>p.outputs[1].value_sompi++,
      p=>p.outputs[1].covenant.covenant_id='f'.repeat(64),p=>p.outputs.push(output(1)),
      p=>p.successor.state.tickets++,p=>p.successor.state.receipts--,p=>p.current_state.phase=5,
      p=>p.outputs[1].redeem_hex=prefix+'f'.repeat(64),p=>p.receipt.owner_pk='d'.repeat(64),
      p=>p.outputs[1].redeem_hex=p.receipt.redeem_hex=prefix.replace('0802','0801')+owner,
      p=>p.receipt.side=0,p=>p.current_state.ticket_units=100000000,
      p=>p.successor.state.event_fee_bps=200,p=>p.current_state.close_at=999,
      p=>p.inputs[0].sig_slots=[0],p=>p.broadcast=true,p=>p.submit=true,
      p=>p.inputs[0].covenant_id='f'.repeat(64),p=>delete p.payload_hex,p=>p.payload_hex+='ab',
      p=>p.successor.state.entropy=entropy,p=>p.successor.state.owner=owner,
      p=>p.signed=true,p=>p.outputs[0].script_public_key_hex='00',
      p=>p.outputs[1].script_public_key_hex='00',
    ]) {
      const wrong=structuredClone(plan);
      change(wrong);
      expect(()=>verify(wrong)).toThrow(/review/);
    }
  });
});

describe('Existing ticket records',()=>{
  const stub={...receipt,tx_id:'d'.repeat(64),index:1};
  const claims=rows=>math.receiptTickets(rows,row.covenant_id,null,template);
  it('checks the script template, amount and unambiguous outpoint before counting an indexed ticket',()=>{
    expect(claims([stub,{...stub,tx_id:stub.tx_id.toUpperCase()}])).toHaveLength(1);
    expect(claims([stub,{...stub,redeem_hex:prefix+'8'.repeat(64)+'ab'}])).toHaveLength(0);
    for(const patch of [{redeem_hex:prefix+owner},{redeem_hex:prefix+owner+'bb'},{tx_id:'x'},{index:null},{network:'other'},
      {participant:'wrong'},{value_sompi:1},{kind:'other'},{covenant_id:'0'.repeat(64)}]){
      expect(claims([{...stub,...patch}])).toHaveLength(0);
    }
    expect(math.ticketOf({...stub,redeem_hex:'00'+stub.redeem_hex.slice(2)})).toBeNull();
    expect(math.ticketOf({...stub,redeem_hex:stub.redeem_hex.slice(0,104)})).toBeNull();
  });
  it('preserves older local copies for their decoded owner even without a current index',()=>{
    expect(math.receiptTickets([stub],row.covenant_id,owner)).toMatchObject([{matches:false}]);
    expect(math.receiptTickets([stub],row.covenant_id,'9'.repeat(64))).toEqual([]);
    const late={...row,state:{...current,phase:6,tickets:1},receipts:[stub]};
    expect(math.raffleFacts(late).tks[0].first).toBe(2);
  });
  it('separates unavailable, spent and live outputs and rejects contradictory or stale terms',()=>{
    const check=(r,daa=42)=>math.ticketBalance(r,math.raffleFacts(r),daa);
    expect(check(row)).toBe('current');
    expect(check(row,null)).toBe('unavailable');
    for(const unspent of [null,false]){
      expect(check({...row,current_coin:{...row.current_coin,unspent}})).toBe(unspent===false?'spent':'unavailable');
    }
    for(const patch of [{ticket_units:100000000},{event_fee_bps:200},{close_at:900}]){
      const changed={...row,state:{...current,...patch}};
      expect(check(changed)).toBe('unavailable');
      expect(math.raffleFacts(changed).prize).toBeNull();
    }
  });
});

describe('Outstanding stubs and settlement amounts',()=>{
  const stub={...receipt,tx_id:'d'.repeat(64),index:1};
  const late={...row,state:{...current,tickets:3,phase:6},receipts:[stub],
    current_coin:{...row.current_coin,value_sompi:350000003}};
  const status=r=>math.ticketBalance(r,math.raffleFacts(r),42);
  it('keeps the original numbers as earlier tickets are returned and checks the remaining count',()=>{
    expect(status(late)).toBe('current');
    for(const patch of [
      {phase:5},{state:{...late.state,tickets:2}},{state:{...late.state,receipts:0}},
      {state:{...late.state,tickets:0}},{state:{...late.state,phase:4,win:3}},
      {state:{...late.state,phase:5,win:2}},
      {state:{...late.state,owner:'ab'.repeat(32)},ctor_values:{...row.ctor_values,init_owner:'cd'.repeat(32)}},
      {state:{...late.state,fee_vault:'ab'.repeat(32)},ctor_values:{...row.ctor_values,init_fee_vault:'cd'.repeat(32)}},
      {state:{...late.state,receipts:2},receipts:[stub,{...stub,index:2}]},
    ]) expect(status({...late,...patch})).toBe('unavailable');
  });
  it('keeps the exact fee after payout and accounts for the winning stub separately',()=>{
    const paid={...row,state:{...current,phase:5,receipts:0,win:0},current_coin:{...row.current_coin,value_sompi:2020000}};
    expect(status(paid)).toBe('current');
    expect(status({...paid,current_coin:{...paid.current_coin,value_sompi:2019999}})).toBe('unavailable');
    const t=math.ticketOf(stub);
    const outcome=(phase,win=0)=>math.stubReturn(math.raffleFacts({...late,state:{...current,phase,win,tickets:5}}),t);
    expect(outcome(0)).toBeNull();
    expect(outcome(4,1)).toBeNull();
    expect(outcome(4,2)).toEqual({gross:544950005n,minimum:539950005n});
    expect(outcome(5,2)).toBeNull();
    expect(outcome(5,1)).toEqual({gross:50000000n,minimum:45000000n});
    expect(outcome(6)).toEqual({gross:350000003n,minimum:345000003n});
  });
  it('exports only the matching public records, including the exact output indexes and redeem scripts',()=>{
    const record=math.stubRecord({...late,privateValue:'never'}, {...stub,participant:'not exported',other:'never'});
    expect(record.event).toEqual({tx_id:late.current_coin.tx_id,index:3,redeem_hex:row.redeem_hex,value_sompi:'350000003'});
    expect(record.stub).toEqual({...stub,value_sompi:'50000000'});
    expect(record.covenant_id).toBe(row.covenant_id);
    expect(JSON.stringify(record)).not.toMatch(/participant|never/);
    expect(math.stubRecord({...late,network:'other'},stub)).toBeNull();
    expect(math.stubRecord(late,{...stub,tx_id:'invalid'})).toBeNull();
    expect(math.stubRecord(late,{...stub,redeem_hex:prefix+owner+'ef'})).toBeNull();
  });
});

describe('Script integer range',()=>{
  const listing=(tickets,phase=4)=>({
    ...row,ctor_values:{ticket:1000000000,fee_bps:200,close_daa:1000},
    state:{phase,tickets,receipts:10000,win:0},
    current_coin:{...row.current_coin,value_sompi:String(BigInt(tickets)*1000000000n+50000000n)},
  });
  it('respects the signed product before division in both legacy pay scripts',()=>{
    const last=math.raffleFacts(listing(46116860));
    expect(last.fee).toBe(922337200000000n);
    expect(last.prize).toBe(45194522800000000n);
    const over=listing(46116861);
    const facts=math.raffleFacts(over);
    expect(facts.prize).toBeNull();
    expect(facts.fee).toBeNull();
    expect(facts.payoutOverflow).toBe(true);
    expect(math.ticketBalance(over,facts,2000)).toBe('unavailable');
    expect(math.stubReturn(facts,{count:3,first:0})).toBeNull();
  });
  it('keeps phase-six returns independent of the payout branch and refuses rounded balances',()=>{
    const refund=listing(46116861,6);
    const facts=math.raffleFacts(refund);
    expect(facts.prize).toBeNull();
    expect(facts.money).toBe(46116861000000000n);
    expect(math.ticketBalance(refund,facts,2000)).toBe('current');
    expect(math.stubReturn(facts,{count:3,first:0})).toEqual({gross:3050000000n,minimum:3045000000n});
    refund.current_coin.value_sompi=Number(refund.current_coin.value_sompi);
    expect(math.ticketBalance(refund,math.raffleFacts(refund),2000)).toBe('unavailable');
  });
});
