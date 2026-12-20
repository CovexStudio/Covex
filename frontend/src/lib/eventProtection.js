import { useEffect, useMemo, useState } from 'react';

// Separate from saved IDs, manager preferences and platform retirement.
// A malformed set must never become an instruction to hide a whole list.
export const MUTED_EVENTS='covex:explore-muted:mainnet:v1';
const MAX_MUTED=100;
export const eventIdentifier=id=>typeof id==='string' && /^[a-f0-9]{64}$/.test(id);

export function mutedEvents(host=globalThis) {
  try {
    const raw=host.localStorage.getItem(MUTED_EVENTS);
    if(raw===null) return new Set();
    if(typeof raw!=='string'||raw.length>7000) return null;
    const ids=JSON.parse(raw);
    if(Array.isArray(ids)&&ids.length<=MAX_MUTED&&ids.every(eventIdentifier)) return new Set(ids);
  } catch { /* Browser storage is unavailable. Leave all listings visible. */ }
  return null;
}

export function changeMute(id,muted,host=globalThis) {
  const ids=mutedEvents(host);
  if(!ids||!eventIdentifier(id)||typeof muted!=='boolean') throw new Error('Muting is unavailable in this browser.');
  if(muted) ids.add(id);
  else ids.delete(id);
  if(ids.size>MAX_MUTED) throw new Error('Unmute an event in Explore before muting another.');
  try {
    if(ids.size) host.localStorage.setItem(MUTED_EVENTS,JSON.stringify([...ids]));
    else host.localStorage.removeItem(MUTED_EVENTS);
  } catch { throw new Error('This browser could not save the change.'); }
  return ids;
}

export function useEventMutes(enabled) {
  const initial=useMemo(()=>enabled?mutedEvents():null,[enabled]);
  const [snapshot,update]=useState(null);
  useEffect(()=>{
    if(!enabled)return;
    const refresh=e=>{
      if(!e.key||e.key===MUTED_EVENTS) update({initial,ids:mutedEvents()});
    };
    window.addEventListener('storage',refresh);
    window.addEventListener(MUTED_EVENTS,refresh);
    return ()=>{
      window.removeEventListener('storage',refresh);
      window.removeEventListener(MUTED_EVENTS,refresh);
    };
  },[enabled,initial]);
  const current=snapshot?.initial===initial?snapshot:null;
  function setMute(id,muted) {
    if(!enabled)return;
    try {
      const ids=changeMute(id,muted);
      window.dispatchEvent(new Event(MUTED_EVENTS));
      update({initial,ids,message:muted?'Muted in Explore on this browser.':'Unmuted in Explore on this browser.'});
      return true;
    } catch (error) {
      update({initial,ids:mutedEvents(),message:error.message});
      return false;
    }
  }
  return {ids:current?current.ids:initial,message:current?.message||'',setMute};
}

export const REPORT_REASONS=Object.freeze({
  impersonation:'Impersonation',
  wallet:'Suspicious wallet prompt',
  link:'Unsafe link',
  terms:'Misleading terms',
  media:'Media or attribution',
  spam:'Spam or duplicates',
});
const positive=value=>Number.isSafeInteger(value)&&value>0?value:null;

// Only data already visible in a public record. Never serialize the whole
// project, current URL, signature, creator text, or the viewer's account.
export function reportPreview(project,evidence,reason) {
  if(!eventIdentifier(project?.id)||typeof reason!=='string'||!Object.hasOwn(REPORT_REASONS,reason))return '';
  const ui=project.ui,cover=project.cover;
  const manifest=evidence?.files?.length && ui?.review==='passed' && positive(ui.version)
    &&eventIdentifier(ui.digest)&&ui.digest===project.record?.ui?.digest;
  const media=cover?.review==='passed'&&eventIdentifier(cover.sha256)&&cover.sha256===project.record?.cover?.sha256;
  return JSON.stringify({
    format:'covex-event-report-v1',reason,event_id:project.id,revision:positive(project.revision),
    creator_record_check:evidence?.proof===true?'matched':evidence?.proof===false?'mismatch':'unverified',
    signed_record_sha256:evidence?.proof===true&&eventIdentifier(project.digest)?project.digest:null,
    interface_version:manifest?ui.version:null,manifest_sha256:manifest?ui.digest:null,
    listed_cover_sha256:media?cover.sha256:null,
  },null,2);
}
