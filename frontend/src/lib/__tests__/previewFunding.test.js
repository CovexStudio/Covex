import {describe,expect,it} from 'vitest';
import {previewFunding} from '../previewFunding.js';

const checked = {funding_state:'funded',balance_checked_at:1800000000,address:'origin'};
const read=(value, opts={})=>previewFunding({cov:{...checked,current_balance_kas:value},...opts});

describe('read-only covenant preview',()=>{
  it.each([[1e-8,'0.00000001'],[1.12345678,'1.12345678'],['184467440737.09551615','184467440737.09551615']])('shows every whole sompi of %s',(value,amount)=>{
    expect(read(value)).toMatchObject({amount,state:'funded'});
  });
  it.each([null,undefined,'',false,0,-1,'0.000000001','184467440737.09551616',1e12,Infinity])('refuses incomplete or invalid funded amount %s',value=>{
    expect(read(value)).toMatchObject({amount:null,state:'unverified'});
  });
  it('distinguishes a checked zero from a missing or contradictory reading',()=>{
    for(const [amount,state] of [[0,'empty'],[null,'unverified'],[1,'unverified']]){
      expect(read(null,{cov:{...checked,funding_state:'empty',current_balance_kas:amount}}).state).toBe(state);
    }
  });
  it('never promotes a creator-entered lock to verified funds',()=>{
    expect(read(null,{kitKas:10})).toMatchObject({state:'unverified',amount:null});
    expect(read(1,{kitKas:10,alternate:true})).toMatchObject({state:'unverified',amount:null});
    expect(read(1,{kitKas:10,alternate:true,live:{status:'ok',sompi:2}})).toMatchObject({state:'unverified',amount:'0.00000002',label:'Published address balance'});
  });
  it('uses only exact live sompi for the original address',()=>{
    expect(read(10,{live:{status:'ok',sompi:1,kas:100}})).toMatchObject({state:'funded',amount:'0.00000001'});
    expect(read(10,{live:{status:'ok',sompi:0,kas:100}})).toMatchObject({state:'empty',amount:'0'});
  });
  it('keeps historical deposits separate from verified funds',()=>{
    expect(previewFunding({cov:{amount_kaspa:'5.12340001'}})).toMatchObject({state:'unverified',amount:'5.12340001',label:'Value at deploy'});
  });
});
