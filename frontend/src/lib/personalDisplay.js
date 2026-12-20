import { useEffect, useMemo, useState } from 'react';
import { normalizeNetworkId } from './walletProviderCore.js';
import { kasText } from './platform/kindView.js';
import { sompiValue } from './savedCovenants.js';
import { decodeKaspaAddress } from './multiparty/kaspaAddress.js';

// Presentation only. All protocol amounts, dates and identifiers stay canonical.
export const DISPLAY_KEY = 'covex.personal.display.v1';
export const regions = [
  ['device','Device region'],['en-US','United States'],['en-GB','United Kingdom'],
  ['fr-FR','France'],['de-DE','Germany'],['pt-BR','Brazil'],['hi-IN','India'],
  ['es-ES','Spain'],['it-IT','Italy'],['ko-KR','South Korea'],['ja-JP','Japan'],['zh-CN','China'],['ar-EG-u-nu-arab','Egypt · Arabic digits'],
];
export const zones=[
  ['device','Device time'],['UTC','UTC'],
  ['America/Los_Angeles','Los Angeles'],['America/New_York','New York'],
  ['America/Sao_Paulo','São Paulo'],['Europe/London','London'],['Europe/Paris','Paris'],
  ['Africa/Cairo','Cairo'],['Asia/Kolkata','Kolkata'],['Asia/Shanghai','Shanghai'],
  ['Asia/Tokyo','Tokyo'],['Australia/Sydney','Sydney'],
];
export const leads=[0,5,15,30,60];

export function displayOptions(input){
  return {
    region:regions.some(([id])=>id===input?.region)?input.region:'device',
    zone:zones.some(([id])=>id===input?.zone)?input.zone:'device',
    lead:leads.includes(input?.lead)?input.lead:0,
  };
}

export function readOptions(host=globalThis){
  try{
    const raw=host.localStorage.getItem(DISPLAY_KEY);
    if(raw?.length>256)throw new Error();
    return {options:displayOptions(JSON.parse(raw)),temporary:false};
  }catch{return {options:displayOptions(),temporary:true};}
}

export function saveOptions(input,host=globalThis){
  const options=displayOptions(input);
  try{
    host.localStorage.setItem(DISPLAY_KEY,JSON.stringify(options));
    return {options,temporary:false};
  }catch{return {options,temporary:true};}
}

export function mainnetAddress(address){
  try{return typeof address==='string' && decodeKaspaAddress(address).prefix==='kaspa';}
  catch{return false;}
}
// Wallet providers use multiple spellings and sometimes return objects.
// Keep the stricter app and API network check separate.
export const walletOnMainnet=network=>normalizeNetworkId(network)==='mainnet';
export const onMainnet=network=>network==='mainnet'||network==='mainnet-1';

export function timestamp(seconds){
  return Number.isSafeInteger(seconds) && seconds>0 && seconds<1e11?seconds*1000:null;
}

// Expiries are absolute instants. A date without an explicit offset would
// silently move the deadline when two devices interpret the same response.
export function deadlineMillis(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value))return null;
  const at=Date.parse(value), wall=Date.parse(value.slice(0,19)+'Z');
  if(!Number.isFinite(wall)||new Date(wall).toISOString().slice(0,19)!==value.slice(0,19))return null;
  return Number.isSafeInteger(at)&&at>0?at:null;
}

export function personalFormat(input,intl=globalThis.Intl){
  const options=displayOptions(input);
  const locale=options.region==='device'?undefined:options.region;
  const requested=options.zone==='device'?undefined:options.zone;
  const spec={calendar:'gregory',day:'numeric',month:'short',year:'numeric',
    hour:'numeric',minute:'2-digit',second:'2-digit',timeZoneName:'short'};
  let instant,grouped,fallback='';
  try{
    if(locale&&(!intl.DateTimeFormat.supportedLocalesOf(locale).length||!intl.NumberFormat.supportedLocalesOf(locale).length))
      throw new RangeError();
    grouped=new intl.NumberFormat(locale,{maximumFractionDigits:8});
    grouped.format(1n);
    grouped.formatToParts(1.1);
    try {instant=new intl.DateTimeFormat(locale,{...spec,timeZone:requested});}
    catch {
      instant=new intl.DateTimeFormat(locale,{...spec,timeZone:'UTC'});
      fallback='This time zone is unavailable. Showing UTC.';
    }
  }catch{
    // Keep an unambiguous UTC clock and the complete atomic amount even in
    // browsers with missing locale data, partial Intl or no BigInt formatter.
    fallback='Regional formatting unavailable. Showing plain numbers and UTC.';
    instant={format:at=>new Date(at).toISOString().slice(0,19).replace('T',' ')+' UTC',
      resolvedOptions:()=>({locale:'en',timeZone:'UTC'})};
    grouped={format:n=>typeof n==='bigint'?n.toString():Number(n).toFixed(8).replace(/\.?0+$/,''),
      formatToParts:()=>[{type:'decimal',value:'.'}]};
  }
  const digits=Array.from({length:10},(_,i)=>grouped.format(i));
  const decimal=grouped.formatToParts(1.1).find(x=>x.type==='decimal')?.value || '.';
  // Older engines round large decimal *strings* passed to Intl. Group the
  // integer as a BigInt, then substitute each fractional digit directly.
  const decimalText=value=>{
    if(typeof value!=='string'||!/^\d{1,20}(?:\.\d{1,8})?$/.test(value))return null;
    const [whole,tail='']=value.split('.');
    const fraction=tail.replace(/0+$/,'');
    return grouped.format(BigInt(whole))+(fraction?decimal+fraction.replace(/\d/g,d=>digits[d]):'');
  };
  return {
    options,fallback,zone:requested&&!fallback?requested:instant.resolvedOptions().timeZone,
    lang:instant.resolvedOptions().locale,
    date:at=>Number.isSafeInteger(at)&&at>0&&at<=8640000000000000?instant.format(at):null,
    count:value=>grouped.format(value),
    // Indexed KAS values may already have been rounded by the server.
    indexed:value=>typeof value==='string'?decimalText(value):
      Number.isFinite(value)&&value>=0?grouped.format(value):null,
    kas:value=>{
      const amount=typeof value==='bigint'?value:sompiValue(value);
      if(amount===null || amount<0n)return null;
      return decimalText(kasText(amount).slice(0,-4));
    },
  };
}

export function usePersonalDisplay(enabled=true){
  // Home and Explore share a route component. Never read or subscribe to
  // personal preferences when the directory is disabled.
  const initial=useMemo(()=>enabled?readOptions():null,[enabled]);
  const [snapshot,set]=useState(null);
  const state=snapshot?.initial===initial?snapshot.state:initial;
  useEffect(()=>{
    if(!enabled)return;
    const sync=event=>{if(!event.key||event.key===DISPLAY_KEY)set({initial,state:readOptions()});};
    const restore=event=>{
      if(event.persisted)set(old=>old?.initial===initial&&old.state.temporary?old:{initial,state:readOptions()});
    };
    window.addEventListener('storage',sync);
    window.addEventListener('pageshow',restore);
    return ()=>{
      window.removeEventListener('storage',sync);
      window.removeEventListener('pageshow',restore);
    };
  },[enabled,initial]);
  const format=useMemo(()=>enabled?personalFormat(state?.options):null,[enabled,state?.options]);
  if(!enabled)return null;
  return {...format,temporary:state.temporary,
    change:patch=>set({initial,state:saveOptions(patch?{...state.options,...patch}:{})})};
}
