import { describe, expect, it, vi } from 'vitest';
import { createEventDispatch } from '../eventDispatch.js';
import { createEventReviews } from '../eventReviews.js';
import { readEventHoldings, rootLockMatch } from '../eventCoins.js';

const tx = () => ({ network: 'mainnet', transaction: {outputs: [{value:'500000000'}]} });
describe('trusted event transaction review', () => {
  it('only submits an exact approval once, even on parallel callbacks', async () => {
    const submit = vi.fn(async () => 'ok');
    const transport = createEventDispatch({submit});
    const {signal} = new AbortController();
    const body = tx();
    transport.release(body,signal);
    body.transaction.outputs[0].value = '500000001';
    await expect(transport.send({body},signal)).rejects.toThrow(/approval/);
    const first = transport.send({body:tx()},signal);
    await expect(transport.send({body:tx()},signal)).rejects.toThrow(/approval/);
    expect(await first).toBe('ok');
    expect(submit.mock.calls.map(([request])=>request)).toEqual([{...tx(),check_only:true},tx()]);
  });
  it.each(['expiry','account','cancel','cleared','simulation'])('rejects a stale permit after %s', async mode => {
    const session = new AbortController();
    let time = 0;
    const submit = vi.fn(async () => { if(mode==='expiry') time += 120000; });
    const dispatch = createEventDispatch({submit,now:()=>time});
    dispatch.release({...tx(),check_only:mode==='simulation'},session.signal);
    if(mode==='cleared')dispatch.clear();
    if(mode==='cancel')session.abort();
    await expect(dispatch.send({body:tx()},mode==='account'?new AbortController().signal:session.signal)).rejects.toThrow();
    expect(submit.mock.calls.every(([request])=>request.check_only===true)).toBe(true);
  });
  it('ignores a delayed approval after cancellation and checks the clock on resume',async()=>{
    let sheet, time=0;
    const host=new EventTarget();
    const gate=createEventReviews(x=>{sheet=x;},{now:()=>time,host});
    gate.start();
    const first=gate.ask('transaction',{});
    const late=sheet.answer;
    await expect(gate.ask('transaction',{})).rejects.toThrow(/Finish/);
    gate.close();
    await expect(first).rejects.toThrow(/changed/);
    gate.start();
    const second=gate.ask('transaction',{});
    const execute=vi.fn();
    late(true,execute);
    expect(execute).not.toHaveBeenCalled();
    time=120000;
    host.dispatchEvent(new Event('pageshow'));
    await expect(second).rejects.toThrow(/expired/);
    expect(sheet).toBeNull();
    gate.close();
  });
});
describe('event holdings',()=>{
  const coin={txid:'aa'.repeat(32),index:1,unspent:true,covenant_id:'bb'.repeat(32),value:'9007199254740993'};
  const children={checked_at:200,complete:true,count:1,sompi:'200000000',coins:[{txid:'cc'.repeat(32),index:0,value:'200000000'}]};
  const read=(changes,at=200000)=>readEventHoldings({instances:[coin],children,...changes},at);
  it('retains exact amounts and expires incomplete observations',()=>{
    expect(read({}).value).toBe(9007199454740993n);
    expect(read({},245001).value).toBeNull();
  });
  it.each([{node_read:false},{truncated:true},{instances:[coin,coin]}, {children:null},
    {children:{...children,count:0}}, {children:{...children,sompi:'0'}}, {children:{...children,complete:false}},
    {instances:[{...coin,value:Number(coin.value)}]}])('does not present a partial total %j',change=>{
    expect(read(change)).toEqual({complete:false,value:null,coins:[]});
  });
});

it('matches only the exact accepted funding output regardless of index ordering',()=>{
  const root={txid:'aa'.repeat(32),index:1};
  const match={index:1,script_public_key:'ab'};
  const other={index:3,script_public_key:'cd'};
  const tx={transaction_id:root.txid,is_accepted:true,outputs:[match,other]};
  expect(rootLockMatch(tx,root,'ab')).toBe(true);
  expect(rootLockMatch(tx,root,'cd')).toBe(false);
  for (const change of [{is_accepted:false},{outputs:[other]},{outputs:[match,match]},{transaction_id:'ff'.repeat(32)}]) {
    expect(rootLockMatch({...tx,...change},root,'ab')).toBeNull();
  }
});
