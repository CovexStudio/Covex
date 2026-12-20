import { expect,it,vi } from 'vitest';
import { activityAccount, activityMatches, readActivityBalance, readCreatorEvents, reviewSchedule } from './activityCenter.js';
import { checkedAmount, portfolioRows, portfolioHistory } from './portfolio.js';
import { deadlineMillis, DISPLAY_KEY, displayOptions, mainnetAddress, personalFormat, readOptions, saveOptions, timestamp } from './personalDisplay.js';
import { encodeKaspaAddress } from './multiparty/kaspaAddress.js';

const address=encodeKaspaAddress(new Uint8Array(32).fill(12));
const id='ab'.repeat(32);
const reading={network:'mainnet',creator_addr:address,tx_id:id,funding_state:'funded',current_balance_kas:'90071992.54740993'};
const event={network:'mainnet',event_type:'deployed',id:1,covenant_id:id,timestamp:1780000000};
const format=region=>personalFormat({region,zone:'UTC'});

it('formats every sompi after grouping, including values above safe integer precision',()=>{
  const us=format('en-US');
  expect(us.kas(0n)).toBe('0');
  expect(us.kas(1n)).toBe('0.00000001');
  expect(us.kas('9007199254740993')).toBe('90,071,992.54740993');
  expect(us.kas(18446744073709551615n)).toBe('184,467,440,737.09551615');
  expect(us.kas(100500000n)).toBe('1.005');
  for(const n of [undefined,null,-1,-1n,1.1,'-0',Number.MAX_SAFE_INTEGER+1,'1e10'])expect(us.kas(n)).toBeNull();
});
it('supports regional group sizes, Arabic fractional digits and decimal separators',()=>{
  const n=9007199254740993n;
  expect(format('ar-EG-u-nu-arab').kas(n)).toBe('٩٠٬٠٧١٬٩٩٢٫٥٤٧٤٠٩٩٣');
  expect(format('de-DE').kas(n)).toBe('90.071.992,54740993');
  expect(format('hi-IN').kas(n)).toBe('9,00,71,992.54740993');
  expect(format('ja-JP').kas(n)).toBe('90,071,992.54740993');
  expect(format('fr-FR').kas(n).replace(/\s/g,'')).toBe('90071992,54740993');
});
it('uses explicit UTC when requested without changing stored timestamps',()=>{
  expect(timestamp(1780000000)).toBe(1780000000000);
  expect(format('en-GB').date(1780000000000)).toMatch(/28 May 2026.*20:26:40 UTC/);
  expect(format('ja-JP').date(1780000000000)).toContain('2026年');
  for(const t of [NaN,0,-1,'',Number.MAX_SAFE_INTEGER])expect(format('fr-FR').date(t)).toBeNull();
  expect(timestamp(1780000000000)).toBeNull();
});
it('stores only three allowlisted fields and fails safely on blocked or corrupt storage',()=>{
  const defaults={zone:'device',region:'device',lead:0};
  const setItem=vi.fn();
  expect(displayOptions({region:'unknown',lead:'60',zone:'remote'})).toEqual(defaults);
  const localStorage={getItem:()=>null,setItem};
  expect(readOptions({localStorage}).options).toEqual(defaults);
  saveOptions({region:'ja-JP',zone:'UTC',lead:60,address,filter:id},{localStorage});
  expect(setItem).toHaveBeenCalledWith(DISPLAY_KEY,JSON.stringify({region:'ja-JP',zone:'UTC',lead:60}));
  expect(readOptions({localStorage:{getItem:()=>'{invalid'}})).toEqual({options:defaults,temporary:true});
  expect(saveOptions({lead:5},{})).toEqual({options:{...defaults,lead:5},temporary:true});
});
it('uses wallet aliases without accepting a different network or unchecked read',()=>{
  const a={address,appNetwork:'mainnet'};
  expect(mainnetAddress('kaspa:bad')).toBe(false);
  for(const walletNetwork of ['mainnet-1','kaspa_mainnet',{networkId:'mainnet'}]){
    expect(activityAccount({...a,walletNetwork}).state).toBe('connected');
  }
  for(const walletNetwork of ['testnet-12','unknown','devnet','mainnet-2']){
    expect(activityAccount({...a,walletNetwork}).state).toBe('mismatch');
  }
  expect(()=>readCreatorEvents({address,network:'testnet-12',events:[event]},address)).toThrow();
  expect(()=>readActivityBalance({address,balance:0,network:'mainnet',network_unsupported:true},address)).toThrow();
});
it('separates indexed KAS display from exact wallet holdings and validates scope',()=>{
  const reply={address,offset:0,total_covenants:1,covenants:[reading]};
  const read=r=>portfolioRows(r,address,0,'mainnet');
  expect(read(reply)).toEqual(reply);
  expect(checkedAmount(reading,format('de-DE'))).toBe('90.071.992,54740993');
  expect(checkedAmount({...reading,current_balance_kas:null},format('ja-JP'))).toBeNull();
  for(const patch of [{network:'testnet-12'},{creator_addr:'other'},{tx_id:'bad'}]){
    expect(()=>read({...reply,covenants:[{...reading,...patch}]})).toThrow();
  }
  expect(()=>read({...reply,covenants:[reading,reading]})).toThrow();
  for(const value of [null,'','unknown',2]){
    const row=read({...reply,covenants:[{...reading,current_balance_kas:value,funding_state:'empty'}]}).covenants[0];
    expect(checkedAmount(row)).toBeNull();
  }
  for(const patch of [{network_unsupported:true},{offset:1},{address:null},{total_covenants:-1}])expect(()=>read({...reply,...patch})).toThrow();
});
it('checks history address, network, unique ids and safely declines malformed rows',()=>{
  const body={address,events:[event]};
  expect(portfolioHistory(body,address)).toEqual([event]);
  for(const patch of [{address:'other'},{events:[event,event]},{events:[{...event,network:'testnet-12'}]},
      {events:[{...event,detail:{}}]},{events:[{...event,covenant_id:'invalid'}]}]){
    expect(()=>portfolioHistory({...body,...patch},address)).toThrow();
  }
});
it('filters dates relative to the snapshot and keeps undated entries for all dates',()=>{
  const row=at=>({at,label:'Test',contract:id});
  const now=1780000000000, cutoff=now-86400000;
  const rows=[row(now),row(cutoff),row(cutoff-1),row(null),row(now+1)];
  expect(activityMatches(rows,'','')).toEqual(rows);
  expect(activityMatches(rows,'Test','ab',1,now)).toEqual(rows.slice(0,2));
  expect(activityMatches(rows,'Test','ab',7,now)).toEqual(rows.slice(0,3));
});
it('keeps reminders opt-in and resumes from current time after suspension',()=>{
  const minute=60000, rows=[{id:'one',expiry:12*minute},{id:'two',expiry:35*minute}];
  expect(reviewSchedule(rows,0,0)).toMatchObject({soon:0,next:12*minute});
  expect(reviewSchedule(rows,0,5)).toMatchObject({soon:0,next:7*minute});
  expect(reviewSchedule(rows,0,30)).toMatchObject({soon:1,next:5*minute});
  expect(reviewSchedule(rows,0,60)).toMatchObject({soon:2,next:12*minute});
  expect(reviewSchedule(rows,32*minute,5)).toMatchObject({soon:1,next:35*minute});
  expect(reviewSchedule(rows,35*minute,5)).toEqual({soon:0,next:0,rows:[]});
});
it('rejects ambiguous wall clocks and invalid calendar deadlines without adjusting the day',()=>{
  expect(deadlineMillis('2028-02-29T05:30:55+05:30')).toBe(Date.UTC(2028,1,29,0,0,55));
  expect(deadlineMillis('2028-02-29T00:00:55.991Z')).toBe(Date.UTC(2028,1,29,0,0,55,991));
  for(const value of [null,'','2026-02-29T00:01:00Z','2026-01-02','2026-07-14T05:00:00','2026-01-01T24:00:00Z','2026-07-14T05:00:00+28:00']){
    expect(deadlineMillis(value)).toBeNull();
  }
});
it('keeps the absolute deadline clear across a repeated daylight-saving hour',()=>{
  const ny=personalFormat({region:'en-US',zone:'America/New_York'});
  const first=deadlineMillis('2026-11-01T05:30:00Z');
  const second=deadlineMillis('2026-11-01T06:30:00Z');
  expect(ny.date(first)).toMatch(/1:30:00/);
  expect(ny.date(second)).toMatch(/1:30:00/);
  expect(ny.date(first)).not.toBe(ny.date(second));
  expect(displayOptions({zone:'../Asia/Tokyo'}).zone).toBe('device');
  expect(displayOptions({zone:'Asia/Tokyo'}).zone).toBe('Asia/Tokyo');
});
it('retains all sompi and an explicit UTC instant when Intl is unavailable',()=>{
  const fallback=personalFormat({region:'fr-FR',zone:'Europe/Paris'},null);
  expect(fallback.fallback).toMatch(/UTC/);
  expect(fallback.date(1780000000000)).toBe('2026-05-28 20:26:40 UTC');
  expect(fallback.kas('9007199254740993')).toBe('90071992.54740993');
  expect(fallback.kas(1n)).toBe('0.00000001');
  expect(fallback.kas(0n)).toBe('0');
  expect(fallback.count(100)).toBe('100');
});
it('falls back to UTC for absent zone data while keeping a supported region',()=>{
  function Limited(locale,options){
    if(options.timeZone!=='UTC')throw new RangeError();
    return new Intl.DateTimeFormat(locale,options);
  }
  Limited.supportedLocalesOf=Intl.DateTimeFormat.supportedLocalesOf;
  const display=personalFormat({region:'de-DE',zone:'Asia/Tokyo'},{NumberFormat:Intl.NumberFormat,DateTimeFormat:Limited});
  expect(display.fallback).toMatch(/time zone/);
  expect(display.zone).toBe('UTC');
  expect(display.kas(1n)).toBe('0,00000001');
});
