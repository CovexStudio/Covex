import { useEffect, useState } from 'react';

// The indexed and cached placement windows include their final second.
// Wake on the next boundary even if the market catalogue cannot refresh.
export function usePlacementClock(rows) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  let next = Infinity;
  for (const row of rows) {
    const end = row?.placement_expires_at;
    if (Number.isSafeInteger(end) && end >= now && end < next) next = end;
  }
  useEffect(() => {
    if (!Number.isFinite(next)) return undefined;
    const wake = () => setNow(Math.floor(Date.now() / 1000));
    const delay = Math.min(2_147_483_647, (next + 1) * 1000 - Date.now());
    const timer = setTimeout(wake, Math.max(1, delay));
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('pageshow', wake);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('pageshow', wake);
    };
  }, [next, now]);
  return now;
}
