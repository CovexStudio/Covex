// useEventData.js (owner t307u): the data sources of an event for its card and cover, refreshed
// every 30 seconds while shown. Only asked for when the card or cover uses them.
import { useEffect, useState } from 'react';
import { readEventData } from './siteData.js';

export function useEventData(id, enabled) {
  const [data, setData] = useState(null);
  useEffect(() => {
    if (!enabled || !id) { setData(null); return undefined; }
    let live = true;
    const read = () => readEventData(id).then((d) => { if (live) setData(d); });
    read();
    const t = setInterval(() => { if (!document.hidden) read(); }, 30000);
    return () => { live = false; clearInterval(t); };
  }, [id, enabled]);
  return data;
}
