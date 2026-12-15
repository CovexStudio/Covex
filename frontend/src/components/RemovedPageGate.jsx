// RemovedPageGate (owner t273u, t277u): a route whose covenant is fully spent, or that is not a
// Studio publish and is spent, shows the existing branded not found page. The server decides
// (GET /api/explore/removed-pages); while it has not answered, or cannot be read, the page shows as before.
import { Suspense, lazy } from 'react';
import { useParams } from 'react-router-dom';
import { isRemovedPage, useRemovedPages } from '../lib/removedPages.js';

const NotFound = lazy(() => import('../pages/NotFound.jsx'));

export default function RemovedPageGate({ children, params = ['id'] }) {
  const p = useParams();
  const state = useRemovedPages();
  const ids = params.map((k) => p[k]).filter(Boolean);
  if (isRemovedPage(state, ids)) return <Suspense fallback={null}><NotFound /></Suspense>;
  return children;
}
