import { describe, expect, it } from 'vitest';
import { eligiblePaidStatus } from '../paidStatus.js';

const address='kaspa:account-a';
const free={address,network:'mainnet',status:'free',highest_tier:null,validity_secs:60};
const anonymous={status:'unavailable',error:'missing address parameter',validity_secs:60};
const now=Math.floor(Date.now()/1000);
const active={...free,status:'active',highest_tier:'PRO',paid_at:now-10,expires_at:now+50,expires_in_secs:50};
const lapsed={...free,status:'lapsed',lapsed_tier:'BUILDER',paid_at:now-70,expires_at:now-10,expires_in_secs:0};

describe('Paid plan review eligibility',()=>{
  it('only accepts the exact account and a consistent mainnet plan',()=>{
    for(const record of [free,active,lapsed]){
      expect(eligiblePaidStatus(record,address)).toBe(true);
      expect(eligiblePaidStatus(record,'kaspa:account-b')).toBe(false);
      expect(eligiblePaidStatus({...record,network:'testnet'},address)).toBe(false);
      expect(eligiblePaidStatus({...record,network:undefined},address)).toBe(false);
      expect(eligiblePaidStatus({...record,address:undefined},address)).toBe(false);
      expect(eligiblePaidStatus(record,null)).toBe(false);
    }
  });
  it('keeps the public duration without treating it as a connected account status',()=>{
    expect(eligiblePaidStatus(anonymous,null)).toBe(true);
    expect(eligiblePaidStatus({status:'free',validity_secs:60},'')).toBe(true);
    expect(eligiblePaidStatus(anonymous,address)).toBe(false);
    expect(eligiblePaidStatus({...anonymous,error:'status unavailable'},null)).toBe(false);
    expect(eligiblePaidStatus({...anonymous,highest_tier:'PRO'},null)).toBe(false);
    expect(eligiblePaidStatus({...anonymous,success:false},null)).toBe(false);
  });
  it('refuses rounded, coerced, missing or unsafe durations',()=>{
    for(const validity_secs of [undefined,null,true,false,{valueOf:()=>60},60.1,'60',0,-1,Number.MAX_SAFE_INTEGER+1]){
      expect(eligiblePaidStatus({...free,validity_secs},address)).toBe(false);
      expect(eligiblePaidStatus({...anonymous,validity_secs},null)).toBe(false);
    }
  });
  it('rejects failures and contradictory tier, renewal or time evidence',()=>{
    for(const record of [
      null,{}, {...free,status:'unavailable'}, {...free,status:'other'}, {...free,tier_status:'active'},
      {...free,error:'lookup failed'}, {...free,ok:false}, {...free,success:false}, {...free,stale:true}, {...free,available:false}, {...free,highest_tier:'PRO'},
      {...free,lapsed_tier:'BUILDER'}, {...free,paid_at:now}, {...free,renewal:{prompt:'due',tier:'MAX'}},
      {...active,highest_tier:null}, {...active,highest_tier:'other'}, {...active,lapsed_tier:'MAX'},
      {...active,expires_at:now-1}, {...active,expires_in_secs:0}, {...active,expires_at_iso:'invalid'},
      {...active,renewal:{prompt:'due',tier:'MAX',ends_at:active.expires_at}},
      {...lapsed,lapsed_tier:null}, {...lapsed,highest_tier:'PRO'}, {...lapsed,expires_in_secs:10},
    ]) expect(eligiblePaidStatus(record,address)).toBe(false);
  });
});
