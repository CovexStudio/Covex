import { describe, expect, it } from 'vitest';
import { NOW_DAA_MAX_AGE_MS } from './composer/nowDaa.js';
import { gameClockFrame, gameClockSample, gameClockEstimate } from './gameClock.js';

const sample = (value, time, previous) => gameClockSample({ success:true, virtual_daa_score:value }, time, previous);
describe('game time estimates', () => {
  it('uses the request start and never extends a frozen score, even across a failed poll', () => {
    const clock = sample('602700000', 1000);
    const expiry = 1000 + NOW_DAA_MAX_AGE_MS;
    expect(gameClockEstimate(clock, 1000)).toBe(602700000);
    expect(gameClockEstimate(clock, 999)).toBeNull();
    expect(gameClockEstimate(clock, expiry)).toBeGreaterThan(602700000);
    expect(gameClockEstimate(clock, expiry + 1)).toBeNull();
    expect(sample(1, -1)).toBeNull();
    expect(sample(null, expiry, clock)).toBeNull();
    const held = sample(602700000, expiry + 2, clock);
    expect(held).toBe(clock);
    expect(gameClockEstimate(held, expiry + 2)).toBeNull();
    expect(gameClockEstimate(sample(602700001, expiry + 3, held),expiry + 3)).toBe(602700001);
  });
  it('renders a new response at receipt without renewing a slow or repeated observation', () => {
    const start = 10_500;
    const fresh = sample(602700000, start);
    const first = gameClockFrame(fresh, start + 300);
    expect(gameClockEstimate(first, first.receivedAtMs)).toBeGreaterThan(602700000);
    const late = gameClockFrame(sample(602700000, start + 900, fresh), start + NOW_DAA_MAX_AGE_MS + 1);
    expect(late.fetchedAtMs).toBe(start);
    expect(gameClockEstimate(late, late.receivedAtMs)).toBeNull();
    expect(gameClockEstimate(first, start - 1)).toBeNull();
    expect(gameClockFrame(null, start)).toBeNull();
  });
  it('leaves invalid or unavailable scores unknown', () => {
    for(const value of [null,undefined,0,false,true,'0','',{},'1.2','1e3','133x',-1,Number.MAX_SAFE_INTEGER+1]){
      expect(sample(value,1000)).toBeNull();
    }
    expect(gameClockSample({success:false,virtual_daa_score:200},1000)).toBeNull();
    expect(gameClockSample({success:true,error:'offline',virtual_daa_score:200},1000)).toBeNull();
    expect(gameClockEstimate(sample(Number.MAX_SAFE_INTEGER, 1000), 2000)).toBeNull();
    expect(gameClockEstimate(null, 1000)).toBeNull();
  });
});
