import { describe, expect, it, vi } from 'vitest';
import { MAINNET_TREASURY_ADDRESS } from '../config/treasury.js';
import { encodeKaspaAddress } from './multiparty/kaspaAddress.js';
import { tierPaymentNote } from './tierIntent.js';
import { payWithCovexWallet } from './tierPayFlow.js';
import { markerMatchesWallet, confirmedTierMarker, reviewedTierNote } from './pendingTierPayment.js';

const beneficiary=encodeKaspaAddress(new Uint8Array(32).fill(1));
const payer=encodeKaspaAddress(new Uint8Array(32).fill(2));
const third='kaspa:qyp4ayk5gk6xay2eh7k9kxkzf6c8rflc3wwlkqcg5y6q8nl3s8nhqgszfsmssz';
const txid='ba'.repeat(32);
const scope={appNetwork:'mainnet',address:payer,activeWalletId:'CovexWeb'};
const plan={id:'PRO',price:'10'};
const intent={
  tier:'PRO',beneficiary,status:'waiting',required_confirmations:6,network:'mainnet',treasury_address:MAINNET_TREASURY_ADDRESS,
  price_kas:'10',amount_kas:'10.00001',
};
const note=tierPaymentNote(intent.tier,beneficiary);
const reviewed=reviewedTierNote(payer,scope,plan,intent,note);
const legacy={address:beneficiary,tier:'PRO',id:'pro',network:'mainnet',txid};
const marker={...legacy,provider:'CovexWeb',reviewed};
const now=Math.floor(Date.now()/1000);
const status={
  status:'active',highest_tier:'PRO',network:'mainnet',address:beneficiary,
  paid_at:now-5,expires_at:now+3595,expires_in_secs:3595,validity_secs:3600,
};
const receipt={
  ok:true,status:'confirmed',tx_id:txid,via:'note',network:'mainnet',tier:'PRO',
  payer,beneficiary,amount_sompi_exact:'1000000000',treasury_address:MAINNET_TREASURY_ADDRESS,
  confirmations:6,required_confirmations:6,
};
const service=(placement=status,payment=receipt)=>vi.fn(async path=>Response.json(
  path.includes('/tier-payments/') ? payment : placement,
));

describe('Review binds one Covex Wallet note to its payer and beneficiary',()=>{
  it('passes the payer returned by a new connection through the review step',async()=>{
    const send=vi.fn(async()=>({error:'Synthetic review only'}));
    await payWithCovexWallet({
      typed:beneficiary,covexAddress:null,
      connect:async()=>({success:true,address:payer}),ensureIntent:async()=>intent,send,
    });
    expect(send.mock.calls).toEqual([[{priceKas:'10',intent,note},payer]]);
    expect(reviewed).toEqual({via:'note',payer,intent:{tier:'PRO',beneficiary,price_kas:'10',required_confirmations:6}});
  });
  it('rejects a switched provider, payer, plan, network or altered note before dispatch',()=>{
    for(const patch of [{address:third},{activeWalletId:'Other'},{networkMismatch:true},{appNetwork:'testnet'}]){
      expect(reviewedTierNote(payer,{...scope,...patch},plan,intent,note)).toBeNull();
    }
    for(const patch of [{network:'testnet'},{treasury_address:third},{beneficiary:third},{tier:'MAX'},{price_kas:'9'},{status:'seen'},{required_confirmations:0}]){
      expect(reviewedTierNote(payer,scope,plan,{...intent,...patch},note)).toBeNull();
    }
    expect(reviewedTierNote(payer,scope,plan,intent,tierPaymentNote('PRO',third))).toBeNull();
  });
  it('binds polling to the original payer and provider even for a gift',()=>{
    expect(markerMatchesWallet(marker,payer,'CovexWeb','mainnet')).toBe(true);
    for(const args of [[beneficiary,'CovexWeb','mainnet'],[null,null,'mainnet'],
      [payer,'Other','mainnet'],[payer,'CovexWeb','testnet']]){
      expect(markerMatchesWallet(marker,...args)).toBe(false);
    }
    expect(markerMatchesWallet({...marker,reviewed:null},payer,'CovexWeb','mainnet')).toBe(false);
  });
});

describe('Pending notices require both status and the identified receipt',()=>{
  it('requires an active matching mainnet account and plan before even reading the transaction',async()=>{
    for(const patch of [
      {status:'unavailable'},{status:'lapsed'},{highest_tier:'MAX'},{address:third},
      {network:'testnet'},{address:null},{error:'retry'},{ok:false},{expires_at:now-2},
    ]){
      const read=service({...status,...patch});
      expect(await confirmedTierMarker(marker,beneficiary,read)).toBeNull();
      expect(read).toHaveBeenCalledTimes(1);
    }
  });
  it('never promotes an unverified, superseded or mismatched receipt',async()=>{
    for(const patch of [
      {status:'seen'},{status:'waiting'},{tx_id:'ab'.repeat(32)},{confirmations:5},{treasury_address:third},
      {tier:'MAX'},{payer:third},{beneficiary:third},{amount_sompi_exact:'999999999'},{network:'testnet'},
    ]){
      const read=service(status,{...receipt,...patch});
      const result=await confirmedTierMarker(marker,beneficiary,read).catch(()=>null);
      expect(result).toBeNull();
      expect(read).toHaveBeenCalledTimes(2);
    }
    expect(await confirmedTierMarker(marker,beneficiary,service())).toEqual(status);
    expect(await confirmedTierMarker(marker,payer,service())).toBeNull();
  });
  it('resolves a legacy marker only with the billed account and the exact confirmed transaction',async()=>{
    const original={...receipt,payer:beneficiary};
    expect(await confirmedTierMarker(legacy,beneficiary,service(status,original))).toEqual(status);
    for(const patch of [
      {status:'waiting'},{tx_id:'ab'.repeat(32)},{confirmations:5},{network:'testnet'},
      {payer:third},{tier:'MAX'},{beneficiary:third},{amount_sompi_exact:'0'},
    ]){
      const read=service(status,{...original,...patch});
      expect(await confirmedTierMarker(legacy,beneficiary,read).catch(()=>null)).toBeNull();
    }
  });
});
