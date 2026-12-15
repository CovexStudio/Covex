// grokbot3 CC-14 claim gaps: the short /c/ links load directly now. /c alone goes to Explore,
// /c/:kind and /c/:kind/:id go to the same site under /studio/c/, which the server always serves.
// gb3final: the hash is kept with the search, so an anchored link is not cut short.
import { Navigate, useLocation, useParams } from 'react-router-dom';
import { shortSiteTarget } from '../lib/shortSiteRedirect.js';

export default function ShortSiteRedirect() {
  const { kind, covenantId } = useParams();
  const loc = useLocation();
  return <Navigate to={shortSiteTarget({ kind, covenantId, search: loc.search, hash: loc.hash })} replace />;
}
