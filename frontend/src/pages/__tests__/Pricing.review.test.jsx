import { describe, expect, it, vi } from 'vitest';
import { readTierQuote, tierSaleDeadline } from '../../lib/tierQuote.js';

vi.mock('../../components/WalletContext',()=>({useWallet:()=>({})}));
vi.mock('../../components/LazyQRCode',()=>({default:()=>null}));
const {samePlanReview}=await import('../Pricing.jsx');

const now=Math.floor(Date.now()/1000);
const address='kaspa:account-a';
const status={status:'free',validity_secs:3600,address,network:'mainnet'};
const row={name:'PRO',currency:'EUR',price_eur:10,list_eur:12,price_kas_exact:'200',price_sompi_exact:'20000000000'};
const rate={status:'fresh',eur_per_kas:0.05,source:'local',stale:false,fetched_at:now-10};
const raw={on_sale:true,currency:'EUR',tiers:[row],rate,quote_valid_until:now+3600};
const quote=readTierQuote(raw);
const tier={id:'PRO',price:'200',currency:'EUR',priceEur:10,listEur:12,rateEurPerKas:0.05,quoteValidUntil:raw.quote_valid_until};
const review=(offer,body=status,at=now)=>samePlanReview(tier,address,quote,status,readTierQuote(offer),body,at);

describe('Pricing review after acceptance',()=>{
  it('honors an unchanged exact plan only while both offers are on sale',()=>{
    expect(review(raw)).toBe(true);
    const deadline=tierSaleDeadline(quote);
    expect(deadline).toBeLessThan(raw.quote_valid_until);
    expect(review(raw,status,deadline-1)).toBe(true);
    expect(review(raw,status,deadline)).toBe(false);
    expect(review(raw,status,raw.quote_valid_until)).toBe(false);
    expect(review(null)).toBe(false);
    expect(review({...raw,on_sale:false})).toBe(false);
    expect(review({...raw,tiers:[row,row]})).toBe(false);
  });
  it('requires an unchanged plan, price, exchange rate, source and quote window',()=>{
    for(const patch of [
      {name:'MAX'}, {currency:'KAS'}, {price_eur:11}, {list_eur:15},
      {price_kas_exact:'200.00000001',price_sompi_exact:'20000000001'},
    ])expect(review({...raw,tiers:[{...row,...patch}]})).toBe(false);
    for(const patch of [
      {source:'other'}, {fetched_at:now}, {eur_per_kas:0.06}, {stale:true}, {status:'unavailable'},
    ])expect(review({...raw,rate:{...rate,...patch}})).toBe(false);
    expect(review({...raw,quote_valid_until:raw.quote_valid_until+1})).toBe(false);
  });
  it('requires the same account, status, plan period and renewal terms',()=>{
    const active={...status,status:'active',highest_tier:'PRO',paid_at:now-10,expires_at:now+3590,expires_in_secs:3590};
    for(const updated of [
      active, {...status,address:'kaspa:account-b'}, {...status,network:'testnet'},
      {...status,validity_secs:7200}, {...status,error:'status unavailable'},
    ]) expect(review(raw,updated)).toBe(false);
    const current={...active,renewal:{prompt:'due',prompt_enabled:true,tier:'PRO',ends_at:active.expires_at}};
    const compare=next=>samePlanReview(tier,address,quote,current,quote,next,now);
    expect(compare({...current,expires_in_secs:3589})).toBe(true);
    expect(compare({...current,renewal:{...current.renewal,prompt_enabled:false}})).toBe(false);
    expect(compare({...current,expires_at:active.expires_at+1})).toBe(false);
  });
});
