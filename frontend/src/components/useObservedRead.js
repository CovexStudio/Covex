import { useEffect, useMemo, useState } from 'react';
import { watchObservedRead } from '../lib/observedRead.js';

/** Supply a stable read callback. Each enable or identity change starts a fresh observation. */
export function useObservedRead(read, enabled = true, interval = 8000, timeout = 12000) {
  const [last, setLast] = useState(null);
  const scope = useMemo(() => ({ read, enabled, interval, timeout }), [read, enabled, interval, timeout]);
  useEffect(() => {
    if (!scope.enabled) return;
    return watchObservedRead(scope.read, result => setLast({ scope, result }), scope);
  }, [scope]);
  return last?.scope === scope ? last.result : undefined;
}
