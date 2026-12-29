import { eventSchedule, lifecycle } from './listingSchedule.js';
import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { usePersonalDisplay } from './personalDisplay.js';
import { useEventMutes } from './eventProtection.js';
import { eventFilters, indexEvents, savedEvents, saveEvent, selectEvents, SAVED_EVENTS } from './eventDiscovery.js';

// Restore filters and position on browser Back. Never put a search in a URL,
// persistent storage or a fresh navigation. Always fetch the cards again.
const recent = new Map();
function remember(record) {
  recent.delete(record.key);
  recent.set(record.key,record);
  if (recent.size > 12) recent.delete(recent.keys().next().value);
}

export function useEventDiscovery(enabled, source, listed, tip, checkedAt, placementNow) {
  const display=usePersonalDisplay(enabled);
  const mutes=useEventMutes(enabled);
  const {hash,key} = useLocation();
  const [edited, setEdited] = useState(null);
  const initial = useMemo(() => enabled ? savedEvents() : null, [enabled]);
  const [changed, setChanged] = useState(null);
  const saved = changed?.initial === initial ? changed.ids : initial;
  const [message,setMessage] = useState('');
  const restored = useMemo(() => enabled ? recent.get(key) : null,[enabled,key]);
  const previous = edited?.key === key ? edited : restored;
  const visit = previous?.hash === hash ? previous : null;
  const filters = visit?.values ?? eventFilters(enabled ? hash : '');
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
  // A refresh may move the focused listing across the pagination boundary.
  const index = visit?.position ? visible.findIndex(item => item.id === visit.position.id) : -1;
  const shown = Math.max(visit?.shown || 200, Math.ceil((index+1)/200)*200);
  function edit(changes,depth=200) {
    const {query,creator,ended,saved:onlySaved} = {...filters,...changes};
    const record = {key,hash,shown:depth,values:{query,creator,ended,saved:onlySaved}};
    setEdited(record);
    remember(record);
    setMessage('');
  }
  function leaving(id,event) {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const link = event.target.closest('a[href]');
    if (!link || link.target === '_blank') return;
    const links = [...event.currentTarget.querySelectorAll('a[href]')];
    const position = {id,link:links.indexOf(link),top:link.getBoundingClientRect().top};
    remember({key,hash,shown,values:filters,position});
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
    display,mutes,hiddenHere,placementNow,leaving,position:visit?.position,
    savedHere:entries.filter(item => saved?.has(item.id)).length,
    matches:visible.length, more:visible.length>shown, showMore:()=>edit({},shown+200),
    rows:visible.slice(0,shown).map(item => item.row)};
}
