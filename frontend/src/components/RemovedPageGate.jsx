// RemovedPageGate: a route whose covenant is fully spent, or that is not a
// Studio publish and is spent, shows the existing branded not found page. The server decides
// (GET /api/explore/removed-pages); while it has not answered, or cannot be read, the page shows as before.
import { Suspense, lazy } from 'react';
import { useParams } from 'react-router-dom';
import { isRemovedPage, useRemovedPages, TemplateRead } from '../lib/removedPages.js';

const NotFound = lazy(() => import('../pages/NotFound.jsx'));
const TemplateStatus = lazy(() => import('../sites/CovenantSite.jsx').then(m => ({ default:m.RemovedTemplateStatus })));
const closedTemplates = new Set(['tic_match', 'price_event', 'pool_event', 'guess_cent']);

export default function RemovedPageGate({ children, params = ['id'] }) {
  const p = useParams();
  const templateId = closedTemplates.has(p.kind) && /^[a-f0-9]{64}$/i.test(p.covenantId)
    ? p.covenantId.toLowerCase() : '';
  const state = useRemovedPages(templateId);
  if (templateId && state.checking) return <p className="p-6" role="status">Checking covenant status</p>;
  const ids = params.map((k) => p[k]).filter(Boolean);
  if (isRemovedPage(state, ids)) {
    // A direct link to a retired built-in output gets a read-only status.
    // Never render the removed page, its artwork, or creator content here.
    if (templateId) {
      return <Suspense fallback={null}><TemplateStatus kind={p.kind} covenantId={templateId} spent={state.spent} refresh={state.refresh} /></Suspense>;
    }
    return <Suspense fallback={null}><NotFound /></Suspense>;
  }
  return templateId ? <TemplateRead.Provider value={state.refresh}>{children}</TemplateRead.Provider> : children;
}
