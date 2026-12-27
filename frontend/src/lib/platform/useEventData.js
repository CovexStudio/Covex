// useEventData.js: the data sources of an event for its card and cover, refreshed
// every 30 seconds while shown. Only asked for when the card or cover uses them.
import { useEffect, useState } from 'react';
import { readEventData } from './siteData.js';

export function useEventData(id, enabled) {
  const [response, setResponse] = useState(null);
  useEffect(() => {
    if (!enabled || !id) return undefined;
    let live = true;
    let request = 0;
    const read = () => {
      const current = ++request;
      readEventData(id).then(data => {
        if (live && request === current) setResponse({ id, data });
      });
    };
    read();
    const t = setInterval(() => { if (!document.hidden) read(); }, 30000);
    return () => { live = false; clearInterval(t); };
  }, [id, enabled]);
  return enabled && id && response?.id === id ? response.data : null;
}
