// ClaimRoute.jsx (grokbot3 CC-54, owner D5). /studio/s/:hash keeps every claimed site working.
// When the claimer has published a project whose compiled script is this claim's script, the
// event page Covex assigned is the one place for it now, so the old address opens that page. Otherwise the
// claimed site renders exactly as before.
import { lazy, Suspense, useEffect, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { apiUrl } from '../lib/apiBase.js';
import { eventPath } from '../lib/platform/creatorEvents.js';

const ClaimedSite = lazy(() => import('./ClaimedSite.jsx'));

export async function projectForClaim(hash, fetcher = fetch) {
  if (!/^[0-9a-f]{64}$/i.test(String(hash || ''))) return '';
  try {
    const r = await fetcher(apiUrl(`/platform/by-claim/${String(hash).toLowerCase()}`), { headers: { accept: 'application/json' } });
    if (!r.ok) return '';
    const b = await r.json();
    return /^[0-9a-f]{64}$/.test(String(b?.project || '')) ? b.project : '';
  } catch {
    return '';
  }
}

export default function ClaimRoute() {
  const { hash } = useParams();
  const [to, setTo] = useState(null);
  useEffect(() => {
    let live = true;
    setTo(null);
    projectForClaim(hash).then((p) => { if (live) setTo(p); });
    return () => { live = false; };
  }, [hash]);
  if (to === null) return null;
  if (to) return <Navigate to={eventPath(to)} replace />;
  return <Suspense fallback={null}><ClaimedSite /></Suspense>;
}
