import { describe, expect, it } from 'vitest';
import { siteEntry, rowStats, templateSettlement, templateBalance } from '../siteKinds.js';

const kind = 'price_event';
const coin = { tx_id:'b'.repeat(64), index:0, value_sompi:'100000003', unspent:true };
const state = { phase:4, n_h:2, n_b:3, claimed:3 };
const row = { kind, placement:'finished', covenant_id:'a'.repeat(64), current_coin:coin, state };
const inspect = (patch, fresh = true) => templateSettlement(kind, { ...row, ...patch }, fresh);

describe('Indexed output and receipt settlement', () => {
  it('distinguishes refund, payout and remaining reserves without assuming a personal claim', () => {
    expect(inspect()).toEqual({state:'refund',outstanding:2});
    expect(inspect({state:{...state,phase:3}})).toEqual({state:'payout',outstanding:2});
    const reserve = {...row, state:{...state,claimed:5}};
    expect(templateSettlement(kind,reserve)).toEqual({state:'remaining',outstanding:0});
    expect(siteEntry(kind,reserve).action).toBe('Review balance');
    expect(templateBalance(kind,reserve)).toBe('1.00000003 KAS');
    expect(templateSettlement('pool_event',{...row,kind:'pool_event',state:{phase:4,n:5,claimed:4}}))
      .toEqual({state:'refund',outstanding:1});
  });

  it('does not infer a refund from an elapsed date, finished group or the wrong version', () => {
    expect(inspect({state:{phase:1},ctor_values:{close_daa:1,refund_daa:2}}).state).toBe('available');
    expect(inspect({state:{phase:5}}).state).toBe('unavailable');
    expect(inspect({kind:'pool_event'}).state).toBe('unavailable');
    expect(inspect({phase:3}).state).toBe('unavailable');
    expect(templateSettlement('guess_cent',{...row,kind:'guess_pips',state:{phase:5}}).state).toBe('refund');
    expect(templateSettlement('guess_cent',{...row,kind:'guess_cent',state:{phase:5}}).state).toBe('unavailable');
    expect(templateSettlement('tic_match',{...row,kind:'tic_match',state:{phase:3,amount:100}}).state).toBe('matchFee');
  });

  it('requires a current identity and a positive observation even after the clock advances', () => {
    for (const change of [{unspent:null},{unspent:undefined},{unspent:1},{unspent:'false'},
      {tx_id:''},{index:-1},{index:4294967296},{network:'testnet'},{value_sompi:null},
      {value_sompi:0},{value_sompi:true},{value_sompi:9007199254740992},{value_sompi:'1e8'}]) {
      expect(inspect({current_coin:{...coin,...change}}).state).toBe('unavailable');
    }
    const spent = {...row,current_coin:{...coin,unspent:false}};
    expect(templateSettlement(kind,spent).state).toBe('spent');
    expect(templateBalance(kind,spent)).toBe('Output spent');
    expect(templateBalance(kind,spent,false)).toBe('Unavailable');
    expect(inspect({},false).state).toBe('unavailable');
    expect(inspect({current_coin:{...coin,tx_id:null,unspent:false}}).state).toBe('unavailable');
  });

  it('rejects incoherent and rounded counters without substituting a zero', () => {
    for (const patch of [{claimed:null},{claimed:6},{n_h:false},{n_b:undefined},{n_b:Number.MAX_SAFE_INTEGER}]) {
      expect(inspect({state:{...state,...patch}}).state).toBe('unavailable');
    }
    const pool = {...row,kind:'pool_event',state:{phase:4,n:3,claimed:1,p0:2,p1:1,p2:1,p3:null}};
    expect(rowStats('pool_event',pool)[1]).toEqual(['In the pools','Unavailable']);
    expect(rowStats('pool_event',{...pool,state:{...pool.state,p3:0}})[1]).toEqual(['In the pools','0.04 KAS']);
  });
});
