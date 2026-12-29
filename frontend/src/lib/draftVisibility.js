// Device-only presentation. Keep account tags out of the draft, gallery
// index, export, route and all server requests. Direct file access and
// existing editor links remain available independently of these filters.
import { useEffect, useState } from 'react';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { mainnetAddress, onMainnet, walletOnMainnet } from './personalDisplay.js';
import { notifyDesignChange } from './studioPresence.js';

const prefix='covex.draft.visibility.v1.';
const digest=text=>bytesToHex(sha256(new TextEncoder().encode(text)));
const slot=(kind,id)=>prefix+digest(kind+'/'+id);
const owner=(key,address)=>digest(key+'/mainnet/'+address.trim().toLowerCase());
const valid=(kind,id)=>typeof id==='string' && (
  (kind==='design' && /^local-[a-f0-9]{32}$/.test(id)) ||
  (kind==='workspace' && /^[a-f0-9]{64}$/.test(id))
);

export function draftViewer({address,appNetwork,network,networkMismatch}){
  if(networkMismatch || !mainnetAddress(address) || !onMainnet(appNetwork) ||
    (network!=null && !walletOnMainnet(network))) return null;
  return address.trim().toLowerCase();
}

export function draftList(kind,rows,address,storage){
  if(!Array.isArray(rows)) return null;
  try {
    const store=storage??globalThis.localStorage;
    if(!store)return null;
    const matched=mainnetAddress(address);
    const visible=[];
    for(const row of rows){
      if(!valid(kind,row?.id))continue;
      const key=slot(kind,row.id);
      const tag=store.getItem(key);
      // A damaged or unrecognized setting is never a shared listing.
      if(tag!==null && (!matched || tag!==owner(key,address)))continue;
      visible.push({...row,limited:tag!==null});
    }
    return visible;
  }catch{return null;}
}

export function setDraftVisibility(kind,id,address,limited,storage){
  if(!valid(kind,id)||!mainnetAddress(address)||typeof limited!=='boolean')throw Error('Reconnect the original wallet.');
  const store=storage??globalThis.localStorage;
  const key=slot(kind,id);
  const tag=owner(key,address);
  const previous=store.getItem(key);
  if(previous!==null && previous!==tag)throw Error('The draft visibility changed in another tab.');
  if(limited)store.setItem(key,tag);
  else store.removeItem(key);
  if(store.getItem(key)!==(limited?tag:null))throw Error('This browser did not save the setting.');
  if(kind==='design')notifyDesignChange();
}

// Trigger a fresh listing after a sibling tab changes a setting. A wallet
// switch is filtered directly in render so the previous list never flashes.
export function useDraftVisibility(){
  const [,bump]=useState(0);
  const refresh=()=>bump(n=>n+1);
  useEffect(()=>{
    const update=e=>{if(!e.key||e.key.startsWith(prefix)||e.key==='covex:studio-drafts')refresh();};
    window.addEventListener('storage',update);
    window.addEventListener('pageshow',update);
    return ()=>{
      window.removeEventListener('storage',update);
      window.removeEventListener('pageshow',update);
    };
  },[]);
  return refresh;
}
