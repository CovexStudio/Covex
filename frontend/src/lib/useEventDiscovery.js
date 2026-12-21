import { eventSchedule, lifecycle } from './listingSchedule.js';
import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { usePersonalDisplay } from './personalDisplay.js';
import { useEventMutes } from './eventProtection.js';
import { eventFilters, indexEvents, savedEvents, saveEvent, selectEvents, SAVED_EVENTS } from './eventDiscovery.js';

// Restore only typed filters on browser Back. Never put a search in a URL,
// persistent storage or a fresh navigation. Always fetch the cards again.
const recent = new Map();

export function useEventDiscovery(enabled, source, listed, tip, checkedAt) {
  const display=usePersonalDisplay(enabled);
  const mutes=useEventMutes(enabled);
  const {hash,key} = useLocation();
  const [edited, setEdited] = useState(null);
  const initial = useMemo(() => enabled ? savedEvents() : null, [enabled]);
  const [changed, setChanged] = useState(null);
  const saved = changed?.initial === initial ? changed.ids : initial;
  const [shown,setShown] = useState(200);
  const [message,setMessage] = useState('');
  const previous = edited?.key === key ? edited : recent.get(key);
  const filters = previous?.hash === hash ? previous.values : eventFilters(enabled ? hash : '');
  const metadata = useMemo(() => enabled
    ? new Map(indexEvents(source).map(item => [item.id,{...item,schedule:eventSchedule(item.row)}]))
    : null, [enabled,source]);
  useEffect(() => {
    if (!enabled) return;
    function update(event) {
      if (!event.key || event.key === SAVED_EVENTS) setChanged({initial,ids:savedEvents()});
    }
    window.addEventListener('storage',update);
    return () => window.removeEventListener('storage',update);
  },[enabled,initial]);
  if (!enabled) return null;
  // Metadata is cached independently of the live placement sort. Intersect
  // with the actual public order on each render, never widen eligibility.
  const entries = [];
  const seen = new Set();
  const phases = new Map();
  let total = 0, uncertain = false;
  for (const row of listed) {
    const item = metadata.get(row.project?.id);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    const phase = lifecycle(item.schedule, tip, checkedAt);
    phases.set(item.id,phase);
    if (!phase.ended && phase.label) uncertain = true;
    if (phase.ended === !!filters.ended) total++;
    entries.push({...item,row});
  }
  // Partition after ranking. Both views keep the exact order, saved
  // selection and current query, including when a card changes phase.
  const inView = item => phases.get(item.id).ended === !!filters.ended;
  const matches = selectEvents(entries,filters,saved);
  const visible = [];
  let hiddenHere = 0, otherMatches = 0;
  for (const item of matches) {
    if (mutes.ids?.has(item.id)) {
      if (inView(item)) hiddenHere++;
    } else if (inView(item)) visible.push(item);
    else otherMatches++;
  }
  function edit(changes) {
    const {query,creator,ended,saved:onlySaved} = {...filters,...changes};
    const record = {key,hash,values:{query,creator,ended,saved:onlySaved}};
    setShown(200);
    setEdited(record);
    recent.set(key,record);
    if (recent.size > 12) recent.delete(recent.keys().next().value);
    setMessage('');
  }
  function toggle(id) {
    try {
      const add = !saved?.has(id);
      setChanged({initial,ids:saveEvent(id, add)});
      setMessage(add ? 'Saved on this browser.' : 'Removed from saved events.');
    } catch (error) {
      setMessage(error.message);
    }
  }
  return {filters,edit,metadata,toggle,saved,message,phases,otherMatches,total,uncertain,
    display,mutes,hiddenHere,
    savedHere:entries.filter(item => saved?.has(item.id)).length,
    matches:visible.length, more:visible.length>shown, showMore:()=>setShown(n=>n+200),
    rows:visible.slice(0,shown).map(item => item.row)};
}
