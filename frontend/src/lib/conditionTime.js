import { daaOfMs, formatUtc, getDaaRate, LOCKTIME_THRESHOLD, msOfDaa } from './daa.js';
import { isNowDaaUsable } from './composer/nowDaa.js';

export const units = Object.freeze({ seconds:1, minutes:60, hours:3600, days:86400, weeks:604800 });

// No clock reads during conversion. The displayed anchor stays pinned until
// the author explicitly requests another reading. Expiry is checked on apply.
export function conditionTime(id, {mode,value,unit}, reading, now) {
  const relative=id==='age', timestamp=id==='timestamp';
  const live=isNowDaaUsable(reading,now);
  const anchor=live ? {daa:reading.nowDaa, ms:reading.fetchedAtMs} : null;
  let amount;
  if (mode==='manual') {
    if (!/^\d+$/.test(value)) return {error:'Enter a whole number.'};
    amount=Number(value);
  } else if (mode==='duration' && !timestamp) {
    const seconds=Number(value)*units[unit];
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(seconds) || seconds<1) return {error:'Enter a positive duration.'};
    if (!relative && !live) return {error:'A fresh node reading is required for an estimate.'};
    amount=(relative?0:anchor.daa)+Math.ceil(seconds*getDaaRate());
  } else if (mode==='utc' && !relative) {
    const ms=Date.parse(value+'Z');
    if (!Number.isFinite(ms) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(value) ||
        new Date(ms).toISOString().slice(0,value.length)!==value) return {error:'Choose a valid UTC date and time.'};
    if (!timestamp && !live) return {error:'A fresh node reading is required for an estimate.'};
    amount=timestamp ? ms : daaOfMs(ms,anchor);
  } else return {error:'Choose a supported time unit.'};
  if (!Number.isSafeInteger(amount)) return {error:'This value is too large.'};
  if (relative) {
    if (amount<1 || amount>0xffffffff) return {error:'Enter an age from 1 to 4294967295 DAA.'};
    return {input:{age:String(amount)},text:amount+' DAA after funding. About '+(amount/getDaaRate()).toFixed(1)+' seconds.'};
  }
  if (timestamp) {
    if (amount<LOCKTIME_THRESHOLD || amount>8640000000000000) return {error:'Use a timestamp from 500000000000 Unix milliseconds.'};
    return {input:{ms:String(amount)},text:new Date(amount).toISOString()+' (chain time)'};
  }
  if (amount<1 || amount>=LOCKTIME_THRESHOLD) return {error:'Enter a DAA score from 1 to 499999999999.'};
  const estimate=live ? ' Estimated '+formatUtc(msOfDaa(amount,anchor))+'.' : '';
  const past=live && amount<=anchor.daa ? ' This score has already been reached.' : '';
  return {input:{score:String(amount)},text:'Lock time '+amount+' DAA.'+estimate+past};
}
