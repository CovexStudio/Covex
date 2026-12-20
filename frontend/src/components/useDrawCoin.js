import { useEffect, useState } from 'react';
import { boardCoin } from '../lib/ticketBoard.js';
import { boundedApproval } from '../lib/signingRequest.js';

export function useDrawCoin(parsed, expected, readUtxos) {
  const { address, scriptHex, value }=parsed || {};
  const key=address ? [address,expected].join('/') : '';
  const [reading, setReading]=useState(null);
  useEffect(() => {
    if (!key) return;
    let active=true, timer, request;
    async function read() {
      if (!active || request) return;
      clearTimeout(timer);
      request=new AbortController();
      try {
        const rows=await boundedApproval(()=>readUtxos(address,'mainnet',request.signal),12000,'Board lookup timed out.',request.signal);
        const coin=boardCoin(rows,scriptHex,value,expected);
        if (active) setReading({ key,coin,status:coin ? coin.pending ? 'submitted':'confirmed' : 'absent' });
      } catch {
        if (active) setReading({ key,coin:null,status:'unavailable' });
      } finally {
        request.abort();
        request=null;
        if (active) timer=setTimeout(read,4000);
      }
    }
    function resume() { if (document.visibilityState !== 'hidden') read(); }
    read();
    document.addEventListener('visibilitychange',resume);
    window.addEventListener('pageshow',resume);
    return () => {
      active=false;
      clearTimeout(timer);
      request?.abort();
      document.removeEventListener('visibilitychange',resume);
      window.removeEventListener('pageshow',resume);
    };
  },[key,address,expected,scriptHex,value,readUtxos]);
  return key && key===reading?.key ? reading : { coin:null,status:key ? 'checking' : 'empty' };
}
